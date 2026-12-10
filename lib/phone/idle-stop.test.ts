import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateHosted } from "../data/hosted-migrations.ts";
import { ANDROID_UNKNOWN_GRACE_MS, IDLE_WARNING_MS, idleStopAt, stopIdlePhones } from "./idle-stop.ts";
import type { OutgoingEvent } from "../data/events.ts";
import { createActivity, androidIdleMs, ACTIVITY_WRITE_MS } from "./last-activity.ts";

const NOW = Date.parse("2026-11-14T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

async function fixture(lastActivity: string | null, idleMin = 30, androidState = "ready", started: string | null = null) {
  const client = createClient({ url: "file::memory:" });
  await migrateHosted(client);
  await client.executeMultiple(`
    INSERT INTO users (id, github_id, login, token_cipher, refresh_cipher, token_scopes, created_at, last_seen_at)
      VALUES (1, 11, 'synthetic-user', X'00', X'00', 'codespace', '2026-01-01', '2026-01-01');
    INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state, android_state, created_at, idle_timeout_min)
      VALUES ('p1', 1, 'space-1', 'fixture/template', 'fixture', 'running', '${androidState}', '2026-11-01', ${idleMin});`);
  if (started) await client.execute({ sql: "UPDATE phones SET last_started_at = ?", args: [started] });
  if (lastActivity) await client.execute({ sql: "UPDATE phones SET last_activity_at = ?", args: [lastActivity] });
  return client;
}

async function run(client: ReturnType<typeof createClient>, android: number | null) {
  const stops: string[] = [];
  const stopped = await stopIdlePhones({ database: client, clock: () => NOW,
    androidIdleMs: async () => android, stop: async (_, id) => { stops.push(id); } });
  return { stopped, stops };
}

test("a phone with a recent action keeps running and Android is not asked", async () => {
  const client = await fixture(ago(10));
  try {
    const stops: string[] = []; let asked = false;
    await stopIdlePhones({ database: client, clock: () => NOW, androidIdleMs: async () => { asked = true; return 0; },
      stop: async (_, id) => { stops.push(id); } });
    assert.deepEqual(stops, []);
    assert.equal(asked, false);
  } finally { client.close(); }
});

test("a phone with no action and no Android input for its idle time stops", async () => {
  const client = await fixture(ago(31));
  try { assert.deepEqual((await run(client, 40 * 60_000)).stops, ["p1"]); }
  finally { client.close(); }
});

test("a recent Android input (a scrcpy click) keeps the phone and moves the stored time up", async () => {
  const client = await fixture(ago(45));
  try {
    assert.deepEqual((await run(client, 5 * 60_000)).stops, []);
    const row = (await client.execute("SELECT last_activity_at FROM phones")).rows[0];
    assert.equal(row.last_activity_at, ago(5));
  } finally { client.close(); }
});

test("a phone whose Android failed stops after its idle time from the codespace start, without asking Android", async () => {
  const client = await fixture(null, 30, "failed", ago(31));
  try {
    let asked = false;
    const stops: string[] = [];
    await stopIdlePhones({ database: client, clock: () => NOW, androidIdleMs: async () => { asked = true; return 0; },
      stop: async (_, id) => { stops.push(id); } });
    assert.deepEqual(stops, ["p1"]);
    assert.equal(asked, false);
  } finally { client.close(); }
});

test("a phone that is still booting is left to the boot code", async () => {
  const client = await fixture(null, 30, "booting", ago(90));
  try { assert.deepEqual((await run(client, null)).stops, []); }
  finally { client.close(); }
});

test("a phone with no recorded time at all keeps running", async () => {
  const client = await fixture(null);
  try { assert.deepEqual((await run(client, 99 * 60_000)).stops, []); }
  finally { client.close(); }
});

test("activity writes at most once each 30 s for a phone, and recent() follows the idle time", async () => {
  const client = await fixture(ago(60), 30);
  try {
    let now = NOW;
    const activity = createActivity(client, () => now);
    const phone = { userId: 1, id: "p1" };
    assert.equal(await activity.recent(phone), false);
    activity.mark(phone);
    await new Promise(resolve => setTimeout(resolve, 20));
    const first = (await client.execute("SELECT last_activity_at FROM phones")).rows[0].last_activity_at;
    assert.equal(first, new Date(NOW).toISOString());
    now += ACTIVITY_WRITE_MS - 1;
    activity.mark(phone);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await client.execute("SELECT last_activity_at FROM phones")).rows[0].last_activity_at, first);
    now += 1;
    activity.mark(phone);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal((await client.execute("SELECT last_activity_at FROM phones")).rows[0].last_activity_at, new Date(now).toISOString());
    assert.equal(await activity.recent(phone), true);
  } finally { client.close(); }
});

test("androidIdleMs reads uptime and the last input time from the dump", () => {
  assert.equal(androidIdleMs("1234.50 900.00\n  mLastUserActivityTime=1200000 (34s ago)\n"), 34_500);
  // Android 16 (API 36) adds a suffix; measured on a phone 2026-11-20.
  assert.equal(androidIdleMs("2383.86 4300.95\n mLastUserActivityTime(excludingAttention)=43582\n"), 2_340_278);
  assert.equal(androidIdleMs("no dump here"), null);
});

async function warnRun(client: ReturnType<typeof createClient>, android: number | null, now = NOW) {
  const events: OutgoingEvent[] = []; const stops: string[] = [];
  await stopIdlePhones({ database: client, clock: () => now, androidIdleMs: async () => android,
    stop: async (_, id) => { stops.push(id); }, emit: event => { events.push(event); } });
  return { events, stops };
}

test("5 min before the idle stop, the phone gets one phone.idle_warning with the stop time", async () => {
  const client = await fixture(ago(27));
  try {
    const first = await warnRun(client, 27 * 60_000);
    assert.deepEqual(first.stops, []);
    assert.equal(first.events.length, 1);
    assert.equal(first.events[0]!.type, "phone.idle_warning");
    assert.equal(first.events[0]!.data.idle_stop_at, new Date(NOW + 3 * 60_000).toISOString());
    // The next minute: the same idle period, so no second warning. Small Android read jitter is not use.
    assert.equal((await warnRun(client, 28 * 60_000 - 2_000, NOW + 60_000)).events.length, 0);
    // After the stop time the phone stops.
    assert.deepEqual((await warnRun(client, 31 * 60_000, NOW + 4 * 60_000)).stops, ["p1"]);
  } finally { client.close(); }
});

test("use after a warning starts a new idle period, which gets its own warning", async () => {
  const client = await fixture(ago(26));
  try {
    assert.equal((await warnRun(client, 26 * 60_000)).events.length, 1);
    await client.execute({ sql: "UPDATE phones SET last_activity_at = ?", args: [ago(0)] });
    assert.equal((await warnRun(client, 26 * 60_000, NOW + 26 * 60_000)).events.length, 1);
  } finally { client.close(); }
});

test("a phone not yet in the warning window gets no warning and Android is not asked", async () => {
  const client = await fixture(new Date(NOW - (30 * 60_000 - IDLE_WARNING_MS) + 1_000).toISOString());
  try {
    let asked = false;
    const events: OutgoingEvent[] = [];
    await stopIdlePhones({ database: client, clock: () => NOW, androidIdleMs: async () => { asked = true; return null; },
      stop: async () => {}, emit: event => { events.push(event); } });
    assert.equal(asked, false);
    assert.equal(events.length, 0);
  } finally { client.close(); }
});

test("idleStopAt gives the stop time only for a running, not booting, not kept phone", () => {
  const base = { state: "running", android_state: "ready", idle_timeout_min: 30, last_activity_at: ago(10), keeping: 0 };
  assert.equal(idleStopAt(base), new Date(NOW + 20 * 60_000).toISOString());
  assert.equal(idleStopAt({ ...base, last_activity_at: null, android_started_at: ago(5) }), new Date(NOW + 25 * 60_000).toISOString());
  assert.equal(idleStopAt({ ...base, keeping: 1 }), null);
  assert.equal(idleStopAt({ ...base, state: "stopped" }), null);
  assert.equal(idleStopAt({ ...base, android_state: "booting" }), null);
});

/**
 * Runs the scheduler once a minute over a timeline. `use` lists the minutes with a tap or an agent call.
 * Returns the minute of the stop, or null. Android reports the same last input, like a real phone.
 */
async function simulate({ idleMin, use, until, android = true, kept = false }: { idleMin: number; use: number[]; until: number; android?: boolean; kept?: boolean }) {
  const start = NOW;
  const client = await fixture(null, idleMin, "ready", new Date(start).toISOString());
  if (kept) await client.execute("INSERT INTO phone_keeps (phone_id, phase, requested_at) VALUES ('p1', 'starting', '2026-11-01')");
  const activity = createActivity(client, () => clock);
  let clock = start, lastInput = start;
  try {
    for (let minute = 0; minute <= until; minute++) {
      clock = start + minute * 60_000;
      if (use.includes(minute)) { activity.mark({ userId: 1, id: "p1" }); lastInput = clock; await new Promise(resolve => setImmediate(resolve)); }
      const stops: string[] = [];
      await stopIdlePhones({ database: client, clock: () => clock, emit: () => {},
        androidIdleMs: async () => android ? clock - lastInput : null, stop: async (_, id) => { stops.push(id); } });
      if (stops.length) return minute;
    }
    return null;
  } finally { client.close(); }
}

test("every idle choice stops exactly at the last use plus the chosen time, and use just before the stop starts a new period", async () => {
  for (const idleMin of [5, 15, 30, 60, 120, 240]) {
    assert.equal(await simulate({ idleMin, use: [0, 3], until: idleMin + 20 }), 3 + idleMin, `${idleMin} min`);
    // Use one minute before the stop starts a new full idle period.
    assert.equal(await simulate({ idleMin, use: [0, idleMin - 1], until: 2 * idleMin + 20 }), 2 * idleMin - 1, `${idleMin} min, late use`);
  }
});

test("no use at all stops the phone after its idle time from the start", async () => {
  assert.equal(await simulate({ idleMin: 15, use: [], until: 60 }), 15);
});

test("a click only Android sees (scrcpy) also keeps the phone running", async () => {
  // The stored time is from minute 0. Android saw input at minute 12, so the stop moves to 27.
  const client = await fixture(ago(0), 15);
  try {
    const at = (minute: number, androidIdle: number) => stopIdlePhones({ database: client, clock: () => NOW + minute * 60_000,
      emit: () => {}, androidIdleMs: async () => androidIdle * 60_000, stop: async () => {} });
    assert.equal(await at(15, 3), 0);
    assert.equal(await at(26, 14), 0);
    assert.equal(await at(27, 15), 1);
  } finally { client.close(); }
});

test("when Android cannot be read, the stop waits for the grace time", async () => {
  const graceMin = ANDROID_UNKNOWN_GRACE_MS / 60_000;
  assert.equal(await simulate({ idleMin: 15, use: [0, 10], until: 60, android: false }), 25 + graceMin);
});

test("a kept phone never stops for idle", async () => {
  assert.equal(await simulate({ idleMin: 5, use: [], until: 300, kept: true }), null);
});

test("a user whose GitHub access was revoked: a 401 expires the token, and with no refresh token the phone is skipped", async () => {
  const client = await fixture(ago(31));
  try {
    await client.execute("UPDATE users SET token_expires_at = '2099-01-01T00:00:00.000Z'");
    const revoked = Object.assign(new Error("Bad credentials"), { status: 401 });
    let calls = 0;
    const tick = () => stopIdlePhones({ database: client, clock: () => NOW, androidIdleMs: async () => 40 * 60_000,
      stop: async () => { calls++; throw revoked; } });
    assert.equal(await tick(), 0);
    assert.equal((await client.execute("SELECT token_expires_at FROM users")).rows[0]?.token_expires_at, "1970-01-01T00:00:00.000Z");
    // The refresh that follows is rejected, and github-token.ts clears refresh_cipher. Then no more retries.
    await client.execute("UPDATE users SET refresh_cipher = NULL");
    await tick();
    assert.equal(calls, 1);
  } finally { client.close(); }
});

test("another stop failure leaves the token alone and the phone is tried again", async () => {
  const client = await fixture(ago(31));
  try {
    await client.execute("UPDATE users SET token_expires_at = '2099-01-01T00:00:00.000Z'");
    let calls = 0;
    const tick = () => stopIdlePhones({ database: client, clock: () => NOW, androidIdleMs: async () => 40 * 60_000,
      stop: async () => { calls++; throw Object.assign(new Error("Server Error"), { status: 502 }); } });
    await tick(); await tick();
    assert.equal(calls, 2);
    assert.equal((await client.execute("SELECT token_expires_at FROM users")).rows[0]?.token_expires_at, "2099-01-01T00:00:00.000Z");
  } finally { client.close(); }
});
