import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { signEvent } from "../../phone/runner/events.mjs";
import { finishBoot } from "./boot-finish.ts";
import { STOP_UNCONFIRMED } from "./phone-stage.ts";
import { at, CODESPACE, PHONE, phoneServiceFixture, until } from "./phone-service-fixture.ts";
import { handleRunnerEvent, runnerEventKey } from "./runner-events.ts";

/*
 * Races between a boot result that is already being processed and a change of the phone. A test holds
 * the runner's /boot, /health or /stop answer with a promise, changes the phone, then releases it.
 */
const SECRET = "s".repeat(48);
/** From an earlier boot. A late result must not move them. */
const EARLIER = { last_activity_at: "2026-11-06T10:00:00.000Z", android_ready_at: "2026-11-06T09:00:00.000Z" };

type Path = "/boot" | "/stop" | "/health";
type Held = { answer: (body: object) => void; fail: () => void };

function raceFixture(t: TestContext) {
  t.mock.method(console, "error", () => {});
  /** Calls to the runner that wait for the test, oldest first. */
  const held: Record<Path, Held[]> = { "/boot": [], "/stop": [], "/health": [] };
  const runner = (_user: number, _id: string, path: Path) => {
    const call = Promise.withResolvers<Response>();
    held[path].push({ answer: body => call.resolve(Response.json(body)), fail: () => call.reject(new Error("runner is gone")) });
    return call.promise;
  };
  const f = phoneServiceFixture({ runner, setup: async () => "ready" });
  t.after(f.close);
  f.add("Shutdown", EARLIER);
  const next = async (path: Path) => {
    await until(() => held[path].length, `a held ${path} call`);
    return held[path].shift()!;
  };
  return {
    ...f, next,
    /** Start the phone and wait until the runner has the /boot call. */
    async start() {
      await f.service.start(1, PHONE);
      return { boot: await next("/boot"), attempt: String(f.phone().android_started_at) };
    },
    /** Deliver a signed boot.ready. Its /health check asks the held runner, as in the events route. */
    async ready(attempt: string, codespace = CODESPACE) {
      const body = JSON.stringify({ type: "boot.ready", attempt });
      const result = handleRunnerEvent(new Request("https://emuly.example/api/runner/events", { method: "POST", body,
        headers: { "x-emuly-phone": codespace, "x-emuly-signature": signEvent(runnerEventKey(codespace, SECRET), body) } }), {
        database: f.database, secrets: [SECRET], clock: f.now,
        confirmBooted: async (userId, id) => (await (await runner(userId, id, "/health")).json()).booted === true,
      }).then(async response => (await response.json()).result as string);
      return { health: await next("/health"), result };
    },
    async observe(state: string) {
      f.codespaces.get(CODESPACE)!.state = state;
      await f.service.observeCodespace(1, PHONE, { id: 41, name: CODESPACE, state });
    },
    /** The columns that a late result could change. */
    row() {
      const { state, android_state, android_started_at, last_activity_at, android_ready_at } = f.phone();
      return { state, android_state, android_started_at, last_activity_at, android_ready_at };
    },
    readyEvents: () => f.events().filter(message => message.startsWith("Android ready")),
  };
}

const stopMoments: { name: string; until: "saving" | "accepted" | "shutdown"; state: string; android: string }[] = [
  { name: "Android still saves", until: "saving", state: "running", android: "stopping" },
  { name: "GitHub accepted the stop", until: "accepted", state: "stopping", android: "stopping" },
  { name: "GitHub reports Shutdown", until: "shutdown", state: "stopped", android: "idle" },
];
for (const moment of stopMoments) test(`a ready whose /health check ends after Stop changes nothing: ${moment.name}`, async t => {
  const f = raceFixture(t);
  const { boot, attempt } = await f.start();
  const { health, result } = await f.ready(attempt);

  f.advance(30_000);
  const stopping = f.service.stop(1, PHONE);
  const save = await f.next("/stop");
  if (moment.until !== "saving") { save.answer({ stopped: true }); await stopping; }
  if (moment.until === "shutdown") await f.observe("Shutdown");
  const before = f.row();
  assert.deepEqual(before, { state: moment.state, android_state: moment.android, android_started_at: attempt, ...EARLIER });

  f.advance(1_000);
  health.answer({ booted: true });
  assert.equal(await result, "stale");
  assert.deepEqual(f.row(), before);
  save.answer({ stopped: true });
  await stopping;
  boot.fail();
  (await f.next("/health")).fail();
  await f.settled();
  assert.notEqual(f.row().android_state, "ready");
  assert.deepEqual(f.readyEvents(), []);
});

test("a ready that lands while Stop still asks GitHub is applied, and Stop then wins", async t => {
  const f = raceFixture(t);
  const { boot, attempt } = await f.start();
  const { health, result } = await f.ready(attempt);
  const asked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<undefined>();
  f.answers.get = () => { asked.resolve(); return release.promise; };
  const stopping = f.service.stop(1, PHONE);
  await asked.promise;
  health.answer({ booted: true });
  assert.equal(await result, "applied", "Android was up before Stop changed the phone");
  release.resolve(undefined);
  (await f.next("/stop")).answer({ stopped: true });
  await stopping;
  assert.equal(f.row().state, "stopping");
  assert.equal(f.row().android_state, "stopping");
  assert.equal(f.readyEvents().length, 1);
  boot.answer({ booted: true });
  await f.settled();
  assert.equal(f.row().android_state, "stopping");
});

test("a ready for start A that ends after start B does not change B, before or after B is ready", async t => {
  const f = raceFixture(t);
  const a = await f.start();
  const lateWhileBooting = await f.ready(a.attempt);
  const lateWhenReady = await f.ready(a.attempt);
  const stopping = f.service.stop(1, PHONE);
  (await f.next("/stop")).answer({ stopped: true });
  await stopping;
  await f.observe("Shutdown");
  // The codespace is gone, so the /boot call of A breaks and its own /health check fails.
  a.boot.fail();
  (await f.next("/health")).fail();
  await f.settled();

  f.advance(60_000);
  const b = await f.start();
  assert.notEqual(b.attempt, a.attempt);
  const booting = f.row();
  assert.deepEqual(booting, { state: "running", android_state: "booting", android_started_at: at(60_000), ...EARLIER });
  f.advance(5_000);
  lateWhileBooting.health.answer({ booted: true });
  assert.equal(await lateWhileBooting.result, "stale");
  assert.deepEqual(f.row(), booting);
  assert.deepEqual(f.readyEvents(), []);

  b.boot.answer({ booted: true });
  await f.settled();
  const ready = f.row();
  assert.deepEqual(ready, { state: "running", android_state: "ready", android_started_at: at(60_000),
    last_activity_at: at(65_000), android_ready_at: at(65_000) });
  f.advance(5_000);
  lateWhenReady.health.answer({ booted: true });
  assert.equal(await lateWhenReady.result, "stale");
  assert.deepEqual(f.row(), ready);
  assert.equal(f.readyEvents().length, 1);
});

for (const first of ["the push event", "the /boot answer", "neither"] as const) test(`polling and a signed ready for one boot make one transition; first: ${first}`, async t => {
  const f = raceFixture(t);
  const { boot, attempt } = await f.start();
  const { health, result } = await f.ready(attempt);
  f.advance(20_000);
  const order = [() => health.answer({ booted: true }), () => boot.answer({ booted: true })];
  if (first === "the /boot answer") order.reverse();
  order[0]!();
  if (first !== "neither") {
    await until(() => f.row().android_state === "ready", "the first result");
    f.advance(5_000);
  }
  order[1]!();
  const answer = await result;
  await f.settled();

  if (first !== "neither") assert.equal(answer, first === "the push event" ? "applied" : "already");
  assert.deepEqual(f.row(), { state: "running", android_state: "ready", android_started_at: attempt,
    last_activity_at: at(20_000), android_ready_at: at(20_000) });
  assert.deepEqual(f.readyEvents(), ["Android ready (took 20 s)"]);
});

test("a ready whose /health check ends after GitHub reports Failed does not restore the phone", async t => {
  const f = raceFixture(t);
  const { boot, attempt } = await f.start();
  const { health, result } = await f.ready(attempt);
  await f.observe("Failed");
  const before = f.row();
  assert.equal(before.state, "error");
  assert.equal(before.android_state, "booting", "only the phone state shows that this boot is over");
  health.answer({ booted: true });
  assert.equal(await result, "stale");
  boot.answer({ booted: true });
  await f.settled();
  assert.deepEqual(f.row(), before);
  assert.deepEqual(f.readyEvents(), []);
});

test("a ready whose /health check ends after a failed Stop does not hide the failure", async t => {
  const f = raceFixture(t);
  const { boot, attempt } = await f.start();
  const { health, result } = await f.ready(attempt);
  f.answers.stop = () => Response.json({ message: "Service unavailable" }, { status: 503 });
  const stopping = f.service.stop(1, PHONE);
  (await f.next("/stop")).answer({ stopped: true });
  await assert.rejects(stopping, /Service unavailable/);
  const before = f.row();
  assert.equal(before.state, "running");
  assert.equal(before.android_state, "failed");
  health.answer({ booted: true });
  assert.equal(await result, "stale");
  boot.answer({ booted: true });
  await f.settled();
  assert.deepEqual(f.row(), before);
  assert.equal(f.phone().android_error, STOP_UNCONFIRMED);
});

test("a late boot.failed of the first boot.sh does not end the boot that a sync joined, and the total counts from the first start", async t => {
  const f = raceFixture(t);
  const { boot, attempt: first } = await f.start();
  // The first boot.sh failed, but its answer was lost. The next sync joins, and the runner runs boot.sh again.
  boot.fail();
  (await f.next("/health")).answer({ booted: false });
  await f.settled();
  f.advance(10_000);
  await f.service.sync(1);
  const joined = await f.next("/boot");
  const second = String(f.phone().android_started_at);
  assert.equal(await finishBoot(f.database, { userId: 1, id: PHONE, attempt: first, booted: false }, f.now()), "stale");
  assert.equal(f.phone().android_state, "booting");
  f.advance(30_000);
  const { health, result } = await f.ready(second);
  health.answer({ booted: true });
  assert.equal(await result, "applied");
  assert.deepEqual(f.readyEvents(), ["Android ready (took 40 s)"]);
  joined.answer({ booted: true });
  await f.settled();
});

test("a failed boot does not move the idle clock or the ready time", async t => {
  const f = raceFixture(t);
  const { boot, attempt } = await f.start();
  f.advance(1_000);
  boot.answer({ booted: false });
  (await f.next("/health")).answer({ booted: false });
  await f.settled();
  assert.deepEqual(f.row(), { state: "running", android_state: "failed", android_started_at: attempt, ...EARLIER });
});

test("a boot result changes only the phone and the user that it names", async t => {
  const f = raceFixture(t);
  const attempt = at(0);
  const booting = { state: "running", android_state: "booting", android_started_at: attempt };
  f.sqlite.exec("DELETE FROM phones");
  f.add("Available", booting);
  // Two starts in the same millisecond have the same attempt.
  f.add("Available", booting, "phone-bbbb", "space-bbbb");
  assert.equal(await finishBoot(f.database, { userId: 2, id: PHONE, attempt, booted: true }, f.now()), "stale");
  assert.equal(f.phone().android_state, "booting");
  const { health, result } = await f.ready(attempt, "space-bbbb");
  health.answer({ booted: true });
  assert.equal(await result, "applied");
  assert.equal(f.phone("phone-bbbb").android_state, "ready");
  assert.equal(f.phone().android_state, "booting");
});
