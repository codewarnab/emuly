import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateHosted } from "../data/hosted-migrations.ts";
import { awakeDue, createKeepAwake } from "./keep-awake.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-12-02T12:00:00Z");
const at = (minute: number) => new Date(T0 + minute * MIN).toISOString();
const base = { now: T0, kept: false, since: T0, idleMin: 15, providerIdleMin: 240, startedAt: T0 };

test("a phone in use gets its first ping 210 min after the codespace start, not before", () => {
  assert.equal(awakeDue({ ...base, now: T0 + 209 * MIN, since: T0 + 200 * MIN }), false);
  assert.equal(awakeDue({ ...base, now: T0 + 210 * MIN, since: T0 + 200 * MIN }), true);
});

test("after a ping, the next one waits the full interval", () => {
  const lastPing = T0 + 210 * MIN;
  assert.equal(awakeDue({ ...base, now: T0 + 419 * MIN, since: T0 + 410 * MIN, lastPing }), false);
  assert.equal(awakeDue({ ...base, now: T0 + 420 * MIN, since: T0 + 410 * MIN, lastPing }), true);
});

test("a phone past its own idle time gets no ping; Emuly's idle stop ends it", () => {
  assert.equal(awakeDue({ ...base, now: T0 + 230 * MIN, since: T0 + 215 * MIN }), false, "15 min idle exactly");
  assert.equal(awakeDue({ ...base, now: T0 + 230 * MIN, since: T0 + 216 * MIN }), true);
  assert.equal(awakeDue({ ...base, now: T0 + 230 * MIN, since: null }), false, "no known use");
});

test("older phones with a short GitHub timeout ping sooner", () => {
  for (const [provider, every] of [[30, 15], [15, 7], [5, 2]] as const) {
    assert.equal(awakeDue({ ...base, providerIdleMin: provider, now: T0 + (every - 1) * MIN, since: T0 + (every - 2) * MIN }), false, `${provider}`);
    assert.equal(awakeDue({ ...base, providerIdleMin: provider, now: T0 + every * MIN, since: T0 + (every - 1) * MIN }), true, `${provider}`);
  }
});

test("no start time known: ping at once, the safe choice", () => {
  assert.equal(awakeDue({ ...base, startedAt: null }), true);
});

/** A database with one running phone, and a minute-by-minute scheduler run. */
async function world({ idleMin = 15, provider = 240 as number | null, kept = false } = {}) {
  const database = createClient({ url: "file::memory:" });
  await migrateHosted(database);
  await database.executeMultiple(`
    INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at)
      VALUES (1, 11, 'synthetic-user', X'00', 'codespace', '2026-01-01', '2026-01-01');
    INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state, android_state, created_at, idle_timeout_min, provider_idle_min, last_started_at, last_activity_at)
      VALUES ('p1', 1, 'space-1', 'fixture/template', 'fixture', 'running', 'ready', '2026-11-01', ${idleMin}, ${provider ?? "NULL"}, '${at(0)}', '${at(0)}');`);
  if (kept) await database.execute("INSERT INTO phone_keeps (phone_id, phase, requested_at) VALUES ('p1', 'starting', '2026-11-01')");
  let minute = 0, failing = false;
  const pings: number[] = [];
  const lines: string[] = [];
  const keepAwake = createKeepAwake({ database, clock: () => T0 + minute * MIN, log: line => lines.push(line),
    ping: async phone => { assert.deepEqual(phone, { userId: 1, id: "p1", codespaceName: "space-1" }); pings.push(minute); if (failing) throw new Error("gho_SECRET in message"); } });
  return {
    database, pings, lines,
    fail(value: boolean) { failing = value; },
    use: (m: number) => database.execute({ sql: "UPDATE phones SET last_activity_at = ?", args: [at(m)] }),
    async run(from: number, to: number, useEvery = 0) {
      for (minute = from; minute <= to; minute++) {
        if (useEvery && minute % useEvery === 0) await database.execute({ sql: "UPDATE phones SET last_activity_at = ?", args: [at(minute)] });
        await keepAwake();
      }
    },
  };
}

test("5 hours of steady use: pings at 210 and 420 min only", async () => {
  const w = await world();
  try { await w.run(0, 300, 10); assert.deepEqual(w.pings, [210]); await w.run(301, 430, 10); assert.deepEqual(w.pings, [210, 420]); }
  finally { w.database.close(); }
});

test("use ends early: no ping ever, so GitHub's own timer also ends the phone", async () => {
  for (const stop of [100, 190]) {
    const w = await world();
    try { await w.run(0, stop, stop === 100 ? 10 : 5); await w.run(stop + 1, 400); assert.deepEqual(w.pings, [], `use stops at ${stop}`); }
    finally { w.database.close(); }
  }
});

test("a failed ping retries each 2 min, then returns to the full interval", async () => {
  const w = await world();
  try {
    w.fail(true);
    await w.run(0, 214, 10);
    assert.deepEqual(w.pings, [210, 212, 214]);
    w.fail(false);
    await w.run(215, 430, 10);
    assert.deepEqual(w.pings, [210, 212, 214, 216, 426]);
    assert.ok(w.lines.every(line => !line.includes("gho_")), "logs never hold the error message");
  } finally { w.database.close(); }
});

test("a stopped phone gets no ping, and a restart starts a new GitHub timer", async () => {
  const w = await world();
  try {
    await w.run(0, 215, 10);
    assert.deepEqual(w.pings, [210]);
    await w.database.execute("UPDATE phones SET state = 'stopped'");
    await w.run(216, 500);
    assert.deepEqual(w.pings, [210]);
    await w.database.execute({ sql: "UPDATE phones SET state = 'running', last_started_at = ?, last_activity_at = ?", args: [at(501), at(501)] });
    await w.run(501, 720, 10);
    assert.deepEqual(w.pings, [210, 711]);
  } finally { w.database.close(); }
});

test("an older phone that gave GitHub its 30 min idle time pings each 15 min while in use", async () => {
  const w = await world({ idleMin: 30, provider: null });
  try { await w.run(0, 60, 5); assert.deepEqual(w.pings, [15, 30, 45, 60]); }
  finally { w.database.close(); }
});

test("a kept phone stays awake with no use", async () => {
  const w = await world({ kept: true });
  try { await w.run(0, 430); assert.deepEqual(w.pings, [210, 420]); }
  finally { w.database.close(); }
});
