import test from "node:test";
import assert from "node:assert/strict";
import { bootClock, bootProgress } from "./boot-progress.ts";
import { SETUP_FAILURE_DETAIL, SETUP_GAVE_UP_DETAIL, SETUP_STUCK_DETAIL, START_PENDING_DETAIL } from "./phone-lifecycle.ts";
import { BOOT_FAILED_DETAIL, STOP_UNCONFIRMED } from "./phone-stage.ts";

const START = "2026-11-27T10:00:00.000Z";
const at = (seconds: number) => Date.parse(START) + seconds * 1000;
const phone = (fields: Partial<Parameters<typeof bootProgress>[0]>) =>
  ({ id: "p1", state: "running", android_state: "booting", created_at: "2026-11-01T00:00:00.000Z", last_started_at: START, ...fields });

test("the stage comes from phoneStage (its table is in phone-stage.test.ts), and only a start has a clock", () => {
  assert.equal(bootProgress(phone({ android_state: "stopping" }), at(10)).stage, "stopping");
  assert.deepEqual(bootProgress(phone({ keeping: 1 }), at(10)), { stage: "keeping", elapsed_s: null, stage_elapsed_s: null, ready_at: null });
});

test("a start counts from last_started_at; a new phone counts from created_at", () => {
  assert.equal(bootProgress(phone({}), at(95)).elapsed_s, 95);
  assert.equal(bootProgress(phone({ state: "pending", created_at: START, last_started_at: null }), at(30)).elapsed_s, 30);
  assert.equal(bootProgress(phone({ android_state: "ready" }), at(30)).elapsed_s, null, "no clock once ready");
});

test("the setup step shows only while setup runs", () => {
  assert.equal(bootProgress(phone({ state: "booting", state_detail: "Booting Android" }), at(10)).step, "Booting Android");
  assert.equal(bootProgress(phone({ state_detail: "old text" }), at(10)).step, undefined);
});

test("ready_at shows only while Android is ready, so an old value does not hide a new boot", () => {
  const readyAt = "2026-11-27T09:00:00.000Z";
  assert.equal(bootProgress(phone({ android_state: "ready", android_ready_at: readyAt }), at(1)).ready_at, readyAt);
  assert.equal(bootProgress(phone({ android_state: "booting", android_ready_at: readyAt }), at(1)).ready_at, null);
});

test("a quick boot has no note; a slow boot says it is normal; a very slow boot says what to do", () => {
  const quick = bootProgress(phone({}), at(4 * 60 + 59));
  assert.equal(quick.note, undefined);
  assert.equal(quick.hint, undefined);
  const slow = bootProgress(phone({}), at(6 * 60 + 10));
  assert.match(slow.note!, /after 6 min\. This is normal/);
  assert.match(slow.hint!, /wait_for=ready/);
  const stuck = bootProgress(phone({}), at(16 * 60));
  assert.match(stuck.note!, /after 16 min\. This is longer than normal/);
  assert.match(stuck.hint!, /POST stop/);
  assert.equal(bootProgress(phone({ android_state: "ready" }), at(60 * 60)).note, undefined, "no note once ready");
});

const MIN = 60;
/** The stored time `seconds` before `now` in these tests. */
const NOW = at(3 * 60 * MIN);
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

test("total time and stage time are separate, and an unknown time is null", () => {
  const boot = (start: number, started: number | null, fields = {}) =>
    ({ last_started_at: ago(start), android_started_at: started === null ? null : ago(started), ...fields });
  const setup = { state: "booting", android_state: "idle" };
  // name | stored row | elapsed_s | stage_elapsed_s | note
  const rows: [string, Parameters<typeof phone>[0], number | null, number | null, RegExp | null][] = [
    ["cold start: create", { state: "pending", created_at: ago(12), last_started_at: null }, 12, 12, null],
    ["cold start: GitHub starts it", { ...setup, created_at: ago(30), last_started_at: ago(25) }, 25, 25, null],
    ["cold start: setup has no stored start", { ...setup, state_detail: "Installing", last_started_at: ago(90) }, 90, null, null],
    ["cold start: slow setup", { ...setup, state_detail: "Installing", last_started_at: ago(7 * MIN) }, 7 * MIN, null, /after 7 min\. This is normal/],
    // A retry 21 min after the start is a new attempt: the total goes on, and the old advice goes away.
    ["setup retry", { ...setup, state_detail: "Installing", last_started_at: ago(21 * MIN), setup_retried_at: ago(2) }, 21 * MIN, 2, null],
    ["Android boots after a setup retry", boot(22 * MIN, 5, { setup_retried_at: ago(40) }), 22 * MIN, 5, null],
    ["a slow setup retry", { ...setup, state_detail: "Installing", last_started_at: ago(27 * MIN), setup_retried_at: ago(6 * MIN) }, 27 * MIN, 6 * MIN, /after 6 min\. This is normal/],
    ["a stuck setup retry", { ...setup, state_detail: "Installing", last_started_at: ago(37 * MIN), setup_retried_at: ago(16 * MIN) }, 37 * MIN, 16 * MIN, /after 16 min\. This is longer/],
    ["warm start: Android boots", boot(40, 15), 40, 15, null],
    // /boot ends after 240 s, and each sync that joins the boot writes a new android_started_at.
    ["a joined boot", boot(8 * MIN, 2, { boot_started_at: ago(7 * MIN), boot_started_for: ago(2) }), 8 * MIN, 7 * MIN, /after 8 min\. This is normal/],
    ["a boot joined long after the start", boot(90 * MIN, 2, { boot_started_at: ago(6 * MIN), boot_started_for: ago(2) }), 6 * MIN, 6 * MIN, /after 6 min\. This is normal/],
    ["Retry boot in the same start, with the start of the failed boot still stored",
      boot(40 * MIN, 30, { boot_started_at: ago(38 * MIN), boot_started_for: ago(25 * MIN) }), 40 * MIN, 30, /after 40 min\. This is longer/],
    ["just before slow", boot(5 * MIN - 1, 5), 5 * MIN - 1, 5, null],
    ["slow", boot(5 * MIN, 5), 5 * MIN, 5, /after 5 min\. This is normal/],
    ["just before very slow", boot(15 * MIN - 1, 5), 15 * MIN - 1, 5, /after 14 min\. This is normal/],
    ["very slow", boot(15 * MIN, 5), 15 * MIN, 5, /after 15 min\. This is longer/],
    ["a boot at the setup limit is from this start", boot(75 * MIN + 5, 5), 75 * MIN + 5, 5, /after 75 min\. This is longer/],
    ["a boot after the setup limit is its own start", boot(75 * MIN + 6, 5), 5, 5, null],
    ["Retry boot long after the start", boot(120 * MIN, 5), 5, 5, null],
    ["a new boot after this start was ready", boot(20 * MIN, 5, { android_ready_at: ago(18 * MIN) }), 5, 5, null],
    ["a wake after an older ready", boot(40, 15, { android_ready_at: ago(60 * MIN) }), 40, 15, null],
    ["a boot older than the stored start", boot(10, 20), 20, 20, null],
    ["Android has no boot yet; the old boot time is not used", { ...boot(120 * MIN, 119 * MIN), android_state: "idle" }, null, null, null],
    ["GitHub restarts a phone that was ready", { ...setup, ...boot(120 * MIN, 119 * MIN, { android_ready_at: ago(118 * MIN) }) }, null, null, null],
    ["no usable time", { created_at: undefined, last_started_at: null, android_started_at: "not a date" }, null, null, null],
  ];
  for (const [name, fields, elapsed_s, stage_elapsed_s, note] of rows) {
    const progress = bootProgress(phone(fields), NOW);
    assert.deepEqual([progress.elapsed_s, progress.stage_elapsed_s], [elapsed_s, stage_elapsed_s], name);
    if (note) assert.match(progress.note ?? "", note, name);
    else assert.deepEqual([progress.note, progress.hint], [undefined, undefined], name);
  }
});

test("a failure has a fixed reason, and says if Emuly retries", () => {
  const secret = "GitHub refused /user/codespaces/demo-name with token gho_FAKE";
  const setupFailed = { state: "booting", android_state: "idle", setup_failed: 1 };
  const bootFailed = { state: "running", android_state: "failed" };
  // stored row | reason | retry | hint
  const rows: [Parameters<typeof phone>[0], string, "automatic" | "user_action", RegExp][] = [
    [{ ...setupFailed, state_detail: SETUP_FAILURE_DETAIL }, SETUP_FAILURE_DETAIL, "automatic", /^Keep waiting with wait_for=ready\./],
    [{ ...setupFailed, state_detail: secret }, "Phone setup failed.", "automatic", /^Keep waiting with wait_for=ready\./],
    [{ state: "error", state_detail: SETUP_GAVE_UP_DETAIL }, SETUP_GAVE_UP_DETAIL, "user_action", /^POST start/],
    [{ state: "error", state_detail: SETUP_STUCK_DETAIL }, SETUP_STUCK_DETAIL, "user_action", /^POST start/],
    [{ state: "error", state_detail: secret }, "The phone could not start.", "user_action", /^POST start/],
    [{ state: "error", state_detail: secret, codespace_name: "pending:p1" }, "GitHub did not confirm a codespace for this phone.", "user_action", /^Do not start this phone\. Read it again in a few minutes/],
    [{ ...bootFailed, android_error: BOOT_FAILED_DETAIL }, BOOT_FAILED_DETAIL, "user_action", /^POST stop, wait_for=stopped, then POST start\./],
    [{ ...bootFailed, android_error: secret }, "Android did not start.", "user_action", /^POST stop, wait_for=stopped, then POST start\./],
    [{ ...bootFailed, android_error: STOP_UNCONFIRMED }, STOP_UNCONFIRMED, "user_action", /^POST stop again/],
  ];
  for (const [fields, reason, retry, hint] of rows) {
    const progress = bootProgress(phone(fields), NOW);
    assert.deepEqual(progress.failure, { reason, retry }, JSON.stringify(fields));
    assert.match(progress.hint ?? "", hint, JSON.stringify(fields));
    assert.doesNotMatch(JSON.stringify(progress), /gho_FAKE|demo-name/);
  }
});

test("a phone that is not starting has no clock, so the page shows no time that the API does not give", () => {
  const times = { last_started_at: ago(600), android_started_at: ago(500) };
  for (const fields of [{ state: "stopping", android_state: "idle" }, { android_state: "stopping" }, { state: "booting", keeping: 1 },
    { keeping: 1 }, { state: "booting", setup_failed: 1 }, { android_state: "failed" }, { android_state: "ready" }, { state: "stopped" }]) {
    assert.deepEqual(bootClock(phone({ ...times, ...fields }), NOW), { total: null, attempt: null, stage: null }, JSON.stringify(fields));
  }
});

test("a new attempt shows no old reason or hint", () => {
  // Each row is what a retry or a start writes over the failed row (phone-mutations.ts).
  for (const fields of [
    { state: "booting", android_state: "idle", setup_failed: 0, state_detail: "Installing Android and starting the runner." },
    { state: "booting", android_state: "idle", state_detail: START_PENDING_DETAIL },
    { state: "running", android_state: "booting", android_error: null, android_started_at: ago(5) },
    { state: "running", android_state: "ready", android_error: null },
  ]) {
    const { failure, hint, note } = bootProgress(phone({ last_started_at: ago(30), ...fields }), NOW);
    assert.deepEqual([failure, hint, note], [undefined, undefined, undefined], JSON.stringify(fields));
  }
});
