import type { InStatement } from "@libsql/client";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateForTest } from "../data/test-database.ts";
import { withLease } from "../data/coordination.ts";
import type { PhoneChoices } from "./runner-compatibility.ts";
import { createScriptsCache } from "./phone-setup-files.ts";
import { createRunnerUpdater, runnerIdle, RUNNER_UPDATE, type RunnerHealth, type UpdatePhone } from "./runner-update.ts";

const NOW = Date.parse("2026-11-20T12:00:00Z");
const OLD = new Date(NOW - 10 * 60_000).toISOString();
const quietBusy = { viewers: 0, links: 0, work: 0, idle_ms: 60_000 };

test("safe time on the runner: no viewer, no link, no work, and no request in the last 30 s", () => {
  assert.equal(runnerIdle({ busy: quietBusy }), true);
  assert.equal(runnerIdle({ busy: { ...quietBusy, viewers: 1 } }), false, "a stream viewer or a recording");
  assert.equal(runnerIdle({ busy: { ...quietBusy, links: 1 } }), false);
  assert.equal(runnerIdle({ busy: { ...quietBusy, work: 1 } }), false, "an adb, apps or agent call in progress");
  assert.equal(runnerIdle({ busy: { ...quietBusy, idle_ms: RUNNER_UPDATE.runnerQuietMs - 1 } }), false);
  assert.equal(runnerIdle({}), true, "a v16 runner has no busy field; the server-side quiet time decides");
});

async function database(phones: [string, string, string | null][]) {
  const client = createClient({ url: ":memory:" });
  await migrateForTest(client);
  await client.execute("INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at) VALUES (1, 11, 'a', X'00', 'codespace', '2026-01-01', '2026-01-01')");
  for (const [id, state, android] of phones) await client.execute({ sql: `INSERT INTO phones (id, user_id, codespace_name, repo_full_name,
    machine, state, android_state, created_at, idle_timeout_min, last_activity_at) VALUES (?, 1, ?, 'r/t', 'm', ?, ?, '2026-11-01', 30, ?)`,
  args: [id, `space-${id}`, state, android, OLD] });
  return client;
}

/** A fake codespace: the runner reports `version` until install runs, then the new version. */
function harness(client: ReturnType<typeof createClient>, { start = 16, busy = quietBusy as RunnerHealth["busy"], android = 10 * 60_000 as number | null,
  installState = "ready", answers = true } = {}) {
  let now = NOW;
  const versions = new Map<string, number>();
  const installs: string[] = [];
  const installed: UpdatePhone[] = [];
  const updater = createRunnerUpdater({
    database: client, version: 17, scripts: () => "hash", clock: () => now, pause: async ms => { now += ms; }, log: () => {},
    health: async (phone: UpdatePhone) => ({ ok: true, version: versions.get(phone.id) ?? start, scripts: "hash", busy }),
    androidIdleMs: async () => android,
    install: async phone => { installed.push(phone); installs.push(phone.id); if (answers) versions.set(phone.id, 17); return { state: installState }; },
    withUserLease: (userId, work) => withLease(client, `phones:${userId}`, work),
  });
  return { updater, installs, installed, advance: (ms: number) => { now += ms; }, versions };
}

for (const legacy of [false, true]) test(`runner updates use ${legacy ? "legacy" : "saved"} screen and image`, async () => {
  const client = await database([["p1", "running", "ready"]]);
  try {
    if (!legacy) await client.execute("UPDATE phones SET device_preset='pixel_9', play_store=1, android_version=13");
    const { updater, installed } = harness(client);
    await updater.pass();
    assert.deepEqual(installed.map(p => p.choices), [{ preset: legacy ? "generic" : "pixel_9", playStore: !legacy, androidVersion: legacy ? 16 : 13 }]);
  } finally { client.close(); }
});

test("a quiet running phone with an old runner is updated in place and confirmed by /health", async () => {
  const client = await database([["p1", "running", "ready"]]);
  const { updater, installs } = harness(client);
  assert.deepEqual([...await updater.pass()], [["p1", "updated"]]);
  assert.deepEqual(installs, ["p1"]);
  // The phone stays running and ready: only the runner restarted.
  const row = (await client.execute("SELECT state, android_state FROM phones WHERE id = 'p1'")).rows[0]!;
  assert.deepEqual([row.state, row.android_state], ["running", "ready"]);
  assert.equal((await client.execute("SELECT runner_version FROM phones WHERE id = 'p1'")).rows[0]!.runner_version, 17, "the new version is recorded");
  assert.deepEqual([...await updater.pass()], [["p1", "current"]], "the next pass sees the new runner");
  client.close();
});

test("a script change updates only the phones whose file list has that script", async () => {
  // Both runners report the hash of before the change. The change is in the Google Play list only.
  const client = await database([["standard", "running", "ready"], ["play", "running", "ready"]]);
  await client.execute("UPDATE phones SET play_store = 1 WHERE id = 'play'");
  const scripts = createScriptsCache(files => files.includes("play-only.sh") ? "play-changed" : "before");
  const updated = new Set<string>();
  const expected = (choices: PhoneChoices | null) => scripts(choices?.playStore ? ["shared.sh", "play-only.sh"] : ["shared.sh"]);
  const updater = createRunnerUpdater({
    database: client, version: 17, scripts: expected, clock: () => NOW, pause: async () => {}, log: () => {},
    health: async phone => ({ ok: true, version: 17, scripts: updated.has(phone.id) ? expected(phone.choices) : "before", busy: quietBusy }),
    androidIdleMs: async () => null, install: async phone => { updated.add(phone.id); return { state: "ready" }; },
    withUserLease: (userId, work) => withLease(client, `phones:${userId}`, work),
  });
  assert.deepEqual(Object.fromEntries(await updater.pass()), { standard: "current", play: "updated" });
  client.close();
});

test("an old deploy never installs its older runner over a newer one, and the version is recorded", async () => {
  // 26 Nov 2026: a VM scheduler with runner 18 in its code replaced runner 25 with 18.
  const client = await database([["p1", "running", "ready"]]);
  const { updater, installs } = harness(client, { start: 25 });
  assert.deepEqual([...await updater.pass()], [["p1", "newer"]]);
  assert.deepEqual(installs, []);
  assert.equal((await client.execute("SELECT runner_version FROM phones WHERE id = 'p1'")).rows[0]!.runner_version, 25);
  client.close();
});

test("no update during a boot or a stop, or while Android is not ready", async () => {
  const client = await database([["boot", "booting", "idle"], ["stop", "stopping", "ready"], ["android", "running", "booting"], ["off", "stopped", "idle"]]);
  const { updater, installs } = harness(client);
  assert.equal((await updater.pass()).size, 0);
  assert.deepEqual(installs, []);
  client.close();
});

test("no update while the user's start or stop holds the phone lease", async () => {
  const client = await database([["p1", "running", "ready"]]);
  const { updater, installs } = harness(client);
  let results;
  await withLease(client, "phones:1", async () => { results = await updater.pass(); });
  assert.deepEqual([...results!], [["p1", "busy"]]);
  assert.deepEqual(installs, []);
  client.close();
});

test("no update while someone uses the phone: recent agent or browser use, Android input, or a stream viewer", async () => {
  const recent = await database([["p1", "running", "ready"]]);
  await recent.execute({ sql: "UPDATE phones SET last_activity_at = ?", args: [new Date(NOW - 60_000).toISOString()] });
  assert.deepEqual([...await harness(recent).updater.pass()], [["p1", "busy"]]);
  recent.close();
  const touch = await database([["p1", "running", "ready"]]);
  assert.deepEqual([...await harness(touch, { android: 30_000 }).updater.pass()], [["p1", "busy"]]);
  touch.close();
  const viewer = await database([["p1", "running", "ready"]]);
  const watched = harness(viewer, { busy: { ...quietBusy, viewers: 1 } });
  assert.deepEqual([...await watched.updater.pass()], [["p1", "busy"]]);
  assert.deepEqual(watched.installs, []);
  viewer.close();
});

test("a failed update waits 5 min, then 15 min, then retries and succeeds", async () => {
  const client = await database([["p1", "running", "ready"]]);
  const fake = harness(client, { answers: false });
  assert.deepEqual([...await fake.updater.pass()], [["p1", "failed"]], "the new runner never answers within 90 s");
  fake.advance(60_000);
  assert.deepEqual([...await fake.updater.pass()], [["p1", "waiting"]]);
  fake.advance(RUNNER_UPDATE.backoffMs[0]);
  assert.deepEqual([...await fake.updater.pass()], [["p1", "failed"]]);
  fake.advance(RUNNER_UPDATE.backoffMs[0]);
  assert.deepEqual([...await fake.updater.pass()], [["p1", "waiting"]], "the second wait is 15 min");
  fake.advance(RUNNER_UPDATE.backoffMs[1]);
  fake.versions.set("p1", 17);
  assert.deepEqual([...await fake.updater.pass()], [["p1", "current"]]);
  assert.equal(fake.installs.length, 2);
  client.close();
});

test("at most 2 phones update at the same time", async () => {
  const client = await database([["a", "running", "ready"], ["b", "running", "ready"], ["c", "running", "ready"], ["d", "running", "ready"]]);
  await client.executeMultiple(`INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at) VALUES
    (2, 12, 'b', X'00', 'codespace', '2026-01-01', '2026-01-01'), (3, 13, 'c', X'00', 'codespace', '2026-01-01', '2026-01-01'),
    (4, 14, 'd', X'00', 'codespace', '2026-01-01', '2026-01-01');
    UPDATE phones SET user_id = 2 WHERE id = 'b'; UPDATE phones SET user_id = 3 WHERE id = 'c'; UPDATE phones SET user_id = 4 WHERE id = 'd';`);
  let active = 0; let peak = 0; const done = new Set<string>();
  const updater = createRunnerUpdater({ database: client, version: 17, scripts: () => "hash", clock: () => NOW, log: () => {},
    health: async phone => ({ ok: true, version: done.has(phone.id) ? 17 : 16, scripts: "hash" }),
    androidIdleMs: async () => null,
    install: async phone => { active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 20));
      active--; done.add(phone.id); return { state: "ready" }; },
    withUserLease: (userId, work) => withLease(client, `phones:${userId}`, work), pause: async () => {} });
  await updater.pass();
  assert.equal(peak, 2);
  client.close();
});

test("image version and free disk are saved also on a busy phone; the version never goes down; bad values are ignored", async () => {
  const client = await database([["p1", "running", "ready"]]);
  await client.execute({ sql: "UPDATE phones SET last_activity_at = ? WHERE id = 'p1'", args: [new Date(NOW).toISOString()] });
  let now = NOW;
  let host: Record<string, unknown> = { image_version: 2, disk_free_mb: 20000, disk_total_mb: 31182 };
  const updater = createRunnerUpdater({
    database: client, version: 17, scripts: () => "hash", clock: () => now, log: () => {},
    health: async () => ({ ok: true, version: 16, scripts: "hash", busy: quietBusy, ...host }) as RunnerHealth,
    androidIdleMs: async () => 0, install: async () => ({ state: "ready" }),
    withUserLease: (userId, work) => withLease(client, `phones:${userId}`, work),
  });
  const row = async () => (await client.execute("SELECT image_version, disk_free_mb, disk_total_mb, disk_checked_at FROM phones WHERE id = 'p1'")).rows[0]!;
  assert.deepEqual([...await updater.pass()], [["p1", "busy"]]);
  assert.deepEqual(Object.values(await row()), [2, 20000, 31182, new Date(NOW).toISOString()]);

  // A small change within 10 min is not written; a lower version from an old deploy is never written.
  now += 60_000; host = { image_version: 1, disk_free_mb: 19900, disk_total_mb: 31182 };
  await updater.pass();
  assert.deepEqual(Object.values(await row()), [2, 20000, 31182, new Date(NOW).toISOString()]);

  // Bad types and impossible numbers count as unknown and change nothing.
  host = { image_version: "2", disk_free_mb: 50000, disk_total_mb: 31182 };
  await updater.pass();
  assert.equal((await row()).disk_free_mb, 20000);

  // A big change is written at once.
  host = { image_version: 2, disk_free_mb: 1000, disk_total_mb: 31182 };
  await updater.pass();
  assert.deepEqual(Object.values(await row()), [2, 1000, 31182, new Date(now).toISOString()]);
  client.close();
});

test("one health update keeps runner changes independent of disk freshness", async () => {
  const client = await database([["p1", "running", "ready"]]);
  try {
    let now = NOW;
    let reply: RunnerHealth = {};
    const writes: number[] = [];
    const db = new Proxy(client, { get(target, key) {
      if (key === "execute") return async (statement: InStatement) => {
        const result = await target.execute(statement);
        if (/UPDATE phones SET/i.test(typeof statement === "string" ? statement : statement.sql)) writes.push(result.rowsAffected);
        return result;
      };
      return Reflect.get(target, key);
    } });
    const updater = createRunnerUpdater({
      database: db, version: 17, scripts: () => "hash", clock: () => now, log: () => {},
      health: async () => ({ ...reply, busy: { viewers: 1 } }),
      androidIdleMs: async () => 0, install: async () => ({ state: "ready" }),
      withUserLease: (userId, work) => withLease(client, `phones:${userId}`, work),
    });
    async function check(health: RunnerHealth, affected: number[], expected: unknown[]) {
      reply = health;
      writes.length = 0;
      await updater.pass();
      assert.deepEqual(writes, affected);
      const row = (await client.execute("SELECT runner_version, image_version, disk_free_mb, disk_total_mb, disk_checked_at FROM phones")).rows[0]!;
      assert.deepEqual(Object.values(row), expected);
    }
    const first = new Date(now).toISOString();
    await check({ version: 16, image_version: 2, disk_free_mb: 2000, disk_total_mb: 4000 }, [1], [16, 2, 2000, 4000, first]);
    now += 10 * 60_000;
    const changed = { version: 17, image_version: 1, disk_free_mb: 1744, disk_total_mb: 4100 };
    await check(changed, [1], [17, 2, 2000, 4000, first]);
    await check(changed, [0], [17, 2, 2000, 4000, first]);
    now++;
    const refreshed = new Date(now).toISOString();
    await check(changed, [1], [17, 2, 1744, 4100, refreshed]);
    now++;
    const latest = new Date(now).toISOString();
    await check({ disk_free_mb: 1487, disk_total_mb: 4100 }, [1], [17, 2, 1487, 4100, latest]);
    await check({ version: 18 }, [1], [18, 2, 1487, 4100, latest]);
    await check({ image_version: 3 }, [1], [18, 3, 1487, 4100, latest]);
    await check({}, [], [18, 3, 1487, 4100, latest]);
  } finally { client.close(); }
});

/** One pass over phones that differ only in their row and their /health. `on` runs when the updater reads the Android idle time. */
async function onePass(phones: { id: string; row?: string; health?: RunnerHealth; after?: RunnerHealth }[], { version = 17, on = async (_client: ReturnType<typeof createClient>) => {}, key = undefined as string | undefined } = {}) {
  const client = await database([]);
  const installs: string[] = []; const chosen: unknown[] = []; const probes: string[] = []; const logs: string[] = [];
  let now = NOW;
  for (const [i, { id, row }] of phones.entries()) {
    // One user each: a user's phones wait for each other's lease.
    await client.execute({ sql: "INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at) VALUES (?, ?, 'x', X'00', 'codespace', '2026-01-01', '2026-01-01')", args: [i + 10, i + 100] });
    await client.execute({ sql: `INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state, android_state, created_at, idle_timeout_min, last_activity_at)
      VALUES (?, ?, ?, 'r/t', 'm', 'running', 'ready', '2026-11-01', 30, ?)`, args: [id, i + 10, `space-${id}`, OLD] });
    if (row) await client.execute({ sql: `UPDATE phones SET ${row} WHERE id = ?`, args: [id] });
  }
  const updater = createRunnerUpdater({
    database: client, version, scripts: choices => choices.playStore ? "play" : "standard", clock: () => now,
    pause: async ms => { now += ms; }, log: line => { logs.push(line); },
    health: async phone => {
      const { health, after } = phones.find(({ id }) => id === phone.id)!;
      if (installs.includes(phone.id)) return after ?? { ok: true, version, scripts: phone.choices?.playStore ? "play" : "standard" };
      // The Android check is a request to the runner, so idle_ms starts again.
      return { ok: true, version: 16, scripts: "old", ...health, busy: { ...quietBusy, ...(probes.includes(phone.id) ? { idle_ms: 5 } : {}), ...health?.busy } };
    },
    androidIdleMs: async phone => { probes.push(phone.id); await on(client); return null; },
    install: async phone => { installs.push(phone.id); chosen.push(phone.choices); return { state: "ready" }; },
    withUserLease: (userId, work) => withLease(client, `phones:${userId}`, work), keyFingerprint: () => key,
  });
  return { results: Object.fromEntries(await updater.pass()), installs, chosen, probes, logs, client, again: async () => Object.fromEntries(await updater.pass()) };
}

test("one pass installs only on the outdated phone: not on a current, newer, busy, unknown or conflicting one", async () => {
  const { results, installs, probes, client } = await onePass([
    { id: "current", health: { version: 17, scripts: "standard" } },
    { id: "outdated" },
    { id: "legacy", row: "device_preset = 'generic', play_store = 0", health: { version: 12, scripts: undefined } },
    { id: "play", row: "play_store = 1", health: { play_store: true } },
    { id: "newer", health: { version: 18 } },
    { id: "watched", health: { busy: { viewers: 1 } } },
    { id: "unknown", row: "device_preset = 'pixel_12'" },
    { id: "conflict", row: "play_store = 1", health: { play_store: false } },
  ]);
  assert.deepEqual(results, { current: "current", outdated: "updated", legacy: "updated", play: "updated", newer: "newer", watched: "busy", unknown: "skipped", conflict: "skipped" });
  assert.deepEqual(installs.sort(), ["legacy", "outdated", "play"]);
  assert.deepEqual(probes.sort(), ["legacy", "outdated", "play"], "a skipped phone gets no Android check");
  client.close();
});

test("a skipped phone logs one safe line, has no backoff and still saves its disk values", async () => {
  const { logs, again, client } = await onePass([{ id: "p1", row: "device_preset = 'pixel_12'", health: { image_version: 2, disk_free_mb: 9000, disk_total_mb: 30000 } }]);
  assert.deepEqual(await again(), { p1: "skipped" });
  assert.deepEqual(logs, ["[runner-update] p1 skipped (unknown saved settings)"]);
  assert.equal((await client.execute("SELECT disk_free_mb FROM phones")).rows[0]!.disk_free_mb, 9000);
  await client.execute("UPDATE phones SET device_preset = 'pixel_9'");
  assert.deepEqual(await again(), { p1: "updated" }, "no wait after the choice is known");
  client.close();
});

test("a stop, a use or an unknown choice that comes during the check wins over the update", async () => {
  for (const [change, result] of [["state = 'stopping'", "busy"], [`last_activity_at = '${new Date(NOW).toISOString()}'`, "busy"], ["device_preset = 'pixel_12'", "skipped"]] as const) {
    const { results, installs, client } = await onePass([{ id: "p1" }], { on: async db => { await db.execute(`UPDATE phones SET ${change}`); } });
    assert.deepEqual([results, installs], [{ p1: result }, []], change);
    client.close();
  }
  const phone = { id: "p1", health: {} as RunnerHealth };
  const { results, installs, client } = await onePass([phone], { on: async () => { phone.health = { busy: { viewers: 1 } }; } });
  assert.deepEqual([results, installs], [{ p1: "busy" }, []], "a viewer opened");
  client.close();
  const other = { id: "p1", health: {} as RunnerHealth };
  const newer = await onePass([other], { on: async () => { other.health = { version: 18 }; } });
  assert.deepEqual([newer.results, newer.installs], [{ p1: "newer" }, []], "another server installed a newer runner");
  newer.client.close();
});

test("the install gets the saved choices of that moment, and an old key alone is a reason to install", async () => {
  const changed = await onePass([{ id: "p1" }], { on: async db => { await db.execute("UPDATE phones SET device_preset = 'pixel_9', play_store = 1, android_version = 13"); } });
  assert.deepEqual([changed.results, changed.chosen], [{ p1: "updated" }, [{ preset: "pixel_9", playStore: true, androidVersion: 13 }]]);
  changed.client.close();
  const current = { ok: true, version: 17, scripts: "standard" };
  for (const [key, result] of [["old", "updated"], ["new", "current"]] as const) {
    const { results, client } = await onePass([{ id: "p1", health: { ...current, key }, after: { ...current, key: "new" } }], { key: "new" });
    assert.equal(results.p1, result, `${key} key`);
    client.close();
  }
});

test("the confirmation uses the same rules: another image or stale scripts is not updated, a newer runner stays", async () => {
  const confirm = async (after: RunnerHealth) => { const { results, client } = await onePass([{ id: "p1", after }]); client.close(); return results.p1; };
  assert.equal(await confirm({ ok: true, version: 17, scripts: "standard", play_store: true }), "skipped");
  assert.equal(await confirm({ ok: true, version: 17, scripts: "old" }), "failed");
  assert.equal(await confirm({ ok: true, version: 18 }), "newer");
  assert.equal(await confirm({ ok: true, version: 17, scripts: "standard", play_store: false }), "updated");
});
