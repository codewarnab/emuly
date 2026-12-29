import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { bootFailure } from "./boot-failure.ts";
import { bootProgress } from "./boot-progress.ts";
import { leaseHeld } from "../data/coordination.ts";
import { at, CODESPACE, PHONE, phoneServiceFixture, until } from "./phone-service-fixture.ts";
import type { SetupResult } from "./phone-setup.ts";
import { listPhones } from "./phones.ts";
import { phoneStage, type PhoneFacts } from "./phone-stage.ts";

/*
 * When the phone service starts, stops, retries or waits: repeated requests, late provider updates and
 * recovery after a failure. Each limit is a literal here on purpose, with one case on each side, so a
 * change of a limit or of `<` to `<=` fails a test.
 */
const SECOND = 1_000, MINUTE = 60_000;
type Options = Parameters<typeof phoneServiceFixture>[0];

function fixture(t: TestContext, options?: Options) {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  const f = phoneServiceFixture(options);
  t.after(f.close);
  return f;
}
const refusal = (status: number, message: string) => () => Response.json({ message }, { status });
const setupResult = (state: SetupResult["state"]): SetupResult => ({ state, cursor: 0, progress: [], freshness: "observed" });
/** GitHub accepts a start but still reports this state. */
const startsAs = (state: string) => () => Response.json({ id: 41, name: CODESPACE, state });

// Delayed provider updates

for (const [elapsed, expected] of [[2 * MINUTE - 1, "booting"], [2 * MINUTE, "stopped"]] as const) {
  test(`GitHub still reports Shutdown ${elapsed} ms after a start: the phone is ${expected}`, async t => {
    const f = fixture(t);
    f.add("Shutdown");
    f.answers.start = startsAs("Shutdown");
    await f.service.start(1, PHONE);
    f.advance(elapsed);
    await f.service.sync(1);
    assert.equal(f.phone().state, expected);
  });
}

for (const [elapsed, expected] of [[3 * MINUTE - 1, "stopping"], [3 * MINUTE, "booting"]] as const) {
  test(`GitHub reports Available ${elapsed} ms after a stop: the phone is ${expected}`, async t => {
    const f = fixture(t);
    f.add("Available", { state: "running", last_started_at: at(-MINUTE) });
    await f.service.stop(1, PHONE);
    f.advance(elapsed);
    await f.service.sync(1);
    assert.equal(f.phone().state, expected);
  });
}

const POLL = 3 * SECOND;
for (const [name, polls, github, state] of [
  ["ends after 120 s, so the start goes to a stopped codespace", 40, "Shutdown", "booting"],
  ["is longer than 120 s, so Emuly asks for the start anyway", 41, "ShuttingDown", "stopping"],
] as const) test(`a start while GitHub is shutting down: the shutdown ${name}`, async t => {
  let waits = 0;
  // Only the shutdown wait uses 3 s. The start watch that follows stays parked.
  const f = fixture(t, { sleep: ms => ms === POLL ? (waits++, Promise.resolve()) : new Promise(() => {}) });
  f.add("ShuttingDown");
  f.answers.get = () => { if (waits === polls) f.codespaces.get(CODESPACE)!.state = "Shutdown"; return undefined; };
  let startedFrom = "";
  f.answers.start = () => { startedFrom = f.codespaces.get(CODESPACE)!.state; return startsAs(startedFrom)(); };
  await f.service.start(1, PHONE);
  assert.equal(waits, 40);
  assert.equal(startedFrom, github);
  assert.equal(f.phone().state, state);
});

// A stop while GitHub still reports Shutdown after an accepted start

/**
 * A start that GitHub accepted but still reports as Shutdown. Each poll of the stop takes 3 s and moves
 * GitHub to the next state of `then`; the last state stays. The watch loops stay parked.
 */
async function pendingStart(t: TestContext, then: string[], options?: Options, reply = "Shutdown") {
  let polls = 0, stopEnded = false;
  const f = fixture(t, { sleep: async ms => {
    if (ms !== POLL || stopEnded || f.count("stop")) return new Promise(() => {});
    f.advance(POLL);
    polls++;
    f.codespaces.get(CODESPACE)!.state = then.shift() ?? f.codespaces.get(CODESPACE)!.state;
  }, ...options });
  f.add("Shutdown");
  f.answers.start = startsAs(reply);
  await f.service.start(1, PHONE);
  f.advance(SECOND);
  return { ...f, polls: () => polls,
    /** The stop, also its detached part, has ended: the phone lease is free. */
    async stopped() { await until(async () => !await leaseHeld(f.database, `phone:${PHONE}:busy`), "the stop to end"); stopEnded = true; } };
}

for (const [name, stop] of [
  ["stop", f => f.service.stop(1, PHONE)], ["requestStop", f => f.service.requestStop(1, PHONE)],
  ["stopAll", f => f.service.stopAll(1)], ["autoStop", f => f.service.autoStop(1, PHONE)], ["idleStop", f => f.service.idleStop(1, PHONE)],
] as [string, (f: Fixture) => Promise<unknown>][]) test(`${name} right after a start waits until the codespace is up, then stops it`, async t => {
  let setups = 0;
  const f = await pendingStart(t, ["Queued", "Starting", "Available"], { setup: async () => { setups++; return "working"; } });
  await stop(f);
  await f.stopped();
  assert.equal(f.count("stop"), 1, "GitHub got the stop");
  assert.equal(f.polls(), 3, "GitHub ignores a stop before Available");
  assert.equal(f.phone().state, "stopping");
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM runs").get()?.n, 1, "the hours of the short run count");
  assert.equal(f.events().filter(message => message === "stop accepted").length, 1);
  // GitHub still reports the start for a moment. The phone must not come back.
  f.codespaces.get(CODESPACE)!.state = "Available";
  await f.service.sync(1);
  await f.settled();
  assert.equal(f.phone().state, "stopping");
  assert.equal(setups, 0);
});

const START_PENDING = "GitHub is starting the codespace.";
const noStopYet = (f: Fixture) => assert.deepEqual([f.count("stop"), f.phone().state, f.phone().state_detail], [0, "booting", START_PENDING]);

test("a stop that waits for a start answers at once, blocks other requests, and starts no setup", async t => {
  const reads = Promise.withResolvers<undefined>();
  let setups = 0;
  const f = await pendingStart(t, ["Available"], { setup: async () => { setups++; return "ready"; }, runner: async () => Response.json({ stopped: true }) });
  let first = true;
  f.answers.get = () => { if (first) { first = false; return undefined; } return reads.promise; };
  assert.equal(await f.service.requestStop(1, PHONE), PHONE);
  noStopYet(f);
  assert.equal(f.phone().android_state, "stopping");
  await assert.rejects(f.service.stop(1, PHONE), /already in progress/);
  await assert.rejects(f.service.start(1, PHONE), /already in progress/);
  await f.service.sync(1);
  noStopYet(f);
  reads.resolve(undefined);
  await f.stopped();
  await f.settled();
  assert.equal(f.count("stop"), 1);
  assert.equal(f.phone().state, "stopping");
  assert.equal(setups, 0);
});

test("a start that GitHub never carries out ends as stopped, and a late reply does not bring it back", async t => {
  const late = Promise.withResolvers<Response>();
  let watched = false;
  const f = await pendingStart(t, [], { sleep: async ms => {
    if (ms === POLL) f.advance(POLL);
    else if (!watched) watched = true;
    else await new Promise(() => {});
  } });
  // The start watch has read GitHub before the stop, and its reply is slow.
  f.answers.get = () => { delete f.answers.get; return late.promise; };
  await until(() => !f.answers.get, "the start watch to ask GitHub");
  const reads = f.count("get"), from = f.now();
  await f.service.stop(1, PHONE);
  assert.equal(f.count("get") - reads, 41);
  assert.equal(f.now() - from, 40 * POLL, "until 120 s after the start");
  assert.equal(f.count("stop"), 0);
  assert.equal(f.phone().state, "stopped");
  late.resolve(Response.json({ id: 41, name: CODESPACE, state: "Available" }));
  await until(async () => !await leaseHeld(f.database, `watch:${PHONE}`), "the start watch to end");
  assert.equal(f.phone().state, "stopped");
});

for (const [github, stopsAt] of [["Queued", 120 * SECOND], ["Starting", 120 * SECOND], ["Unavailable", SECOND], ["Available", SECOND]] as const) {
  test(`GitHub stays in ${github} after a start: the stop is sent ${stopsAt} ms after the start`, async t => {
    const f = await pendingStart(t, []);
    f.codespaces.get(CODESPACE)!.state = github;
    let sentAt = 0;
    f.answers.stop = () => { sentAt = f.now(); return undefined; };
    await f.service.stop(1, PHONE);
    // The wait ends at the first 3 s poll at or after the limit.
    assert.ok(sentAt - Date.parse(at(0)) >= stopsAt && sentAt - Date.parse(at(0)) < stopsAt + POLL, String(sentAt - Date.parse(at(0))));
    assert.equal(f.phone().state, "stopping");
  });
}

test("a stop that waits for a start sends no stop when GitHub shuts the codespace down", async t => {
  const f = await pendingStart(t, ["ShuttingDown"]);
  await f.service.stop(1, PHONE);
  assert.equal(f.count("stop"), 0);
  assert.equal(f.phone().state, "stopping");
});

for (const { failures, status, stops } of [
  { failures: 2, status: 503, stops: 1 }, { failures: 3, status: 503, stops: 0 },
  { failures: 1, status: 403, stops: 0 }, { failures: 1, status: 429, stops: 0 },
]) test(`${failures} failed GitHub read(s) with status ${status} while a stop waits: ${stops ? "the stop goes on" : "it fails, keeps the start visible, and the next stop works"}`, async t => {
  const f = await pendingStart(t, ["Shutdown", "Shutdown", "Shutdown", "Available"], { runner: async () => Response.json({ stopped: true }) });
  let reads = 0;
  f.answers.get = () => ++reads > 1 && reads <= 1 + failures ? refusal(status, "Service unavailable")() : undefined;
  if (!stops) {
    await assert.rejects(f.service.stop(1, PHONE), /Service unavailable/);
    assert.equal(reads, 1 + failures);
    noStopYet(f);
    assert.equal(f.phone().android_state, "failed");
    assert.equal(f.events().at(-1), "Service unavailable");
    await f.service.sync(1);
    noStopYet(f);
  }
  await f.service.stop(1, PHONE);
  assert.equal(f.count("stop"), 1);
  assert.equal(f.phone().state, "stopping");
});

test("only failed reads in a row end the wait of a stop", async t => {
  const f = await pendingStart(t, ["Shutdown", "Shutdown", "Shutdown", "Shutdown", "Shutdown", "Available"]);
  let reads = 0;
  f.answers.get = () => [2, 3, 5, 6].includes(++reads) ? refusal(503, "Service unavailable")() : undefined;
  await f.service.stop(1, PHONE);
  assert.equal(reads, 7);
  assert.equal(f.count("stop"), 1);
});

test("a second start that GitHub refuses does not hide that the first start is pending", async t => {
  const f = await pendingStart(t, ["Available"]);
  f.answers.start = refusal(409, "Codespace is starting");
  await assert.rejects(f.service.start(1, PHONE), /Codespace is starting/);
  await f.service.sync(1);
  noStopYet(f);
  await f.service.stop(1, PHONE);
  assert.equal(f.count("stop"), 1);
  assert.equal(f.phone().state, "stopping");
});

test("a stop waits also when GitHub answered the start with Starting and then reports Shutdown", async t => {
  const f = await pendingStart(t, ["Shutdown", "Available"], {}, "Starting");
  assert.equal(f.phone().state_detail, null);
  const stopping = f.service.stop(1, PHONE);
  await stopping;
  assert.equal(f.polls(), 2);
  assert.equal(f.count("stop"), 1);
  assert.equal(f.phone().state, "stopping");
  assert.ok(!f.events().includes("Codespace Shutdown"), "the Shutdown before the start is not recorded");
});

test("setup cannot begin between the wait and the stop, and a late reply of the start watch changes nothing", async t => {
  const late = Promise.withResolvers<Response>(), save = Promise.withResolvers<Response>(), read = Promise.withResolvers<undefined>();
  let setups = 0, watched = false, saving = false;
  const f = await pendingStart(t, [], { setup: async () => { setups++; return "ready"; },
    runner: async () => { saving = true; return save.promise; },
    sleep: async ms => { if (saving || (ms !== POLL && watched)) await new Promise(() => {}); if (ms !== POLL) watched = true; } });
  f.answers.get = () => { delete f.answers.get; return late.promise; };
  await until(() => !f.answers.get, "the start watch to ask GitHub");
  let reads = 0;
  f.answers.get = () => ++reads === 2 ? read.promise : undefined;
  await f.service.requestStop(1, PHONE);
  await until(() => reads === 2, "the stop to wait");
  late.resolve(Response.json({ id: 41, name: CODESPACE, state: "Available" }));
  await until(async () => !await leaseHeld(f.database, `watch:${PHONE}`), "the start watch to end");
  noStopYet(f);
  assert.equal(f.phone().android_state, "stopping");
  f.codespaces.get(CODESPACE)!.state = "Available";
  read.resolve(undefined);
  await until(() => saving, "the Android save");
  await f.settled();
  assert.equal(phoneStage(f.phone() as unknown as PhoneFacts), "stopping");
  save.resolve(Response.json({ stopped: true }));
  await until(async () => !await leaseHeld(f.database, `phone:${PHONE}:busy`), "the stop to end");
  await f.settled();
  assert.equal(setups, 0);
  assert.equal(f.count("stop"), 1);
  assert.equal(f.phone().state, "stopping");
});

for (const github of ["Shutdown", "Available"]) for (const [name, touch] of [
  ["sync", f => f.service.sync(1)], ["start", f => f.service.start(1, PHONE)],
  ["observeCodespace", f => f.service.observeCodespace(1, PHONE, { id: 41, name: CODESPACE, state: f.codespaces.get(CODESPACE)!.state })],
] as [string, (f: Fixture) => Promise<unknown>][]) test(`a server that died during a stop of a starting phone: ${name} starts the phone again while GitHub reports ${github}`, async t => {
  let setups = 0;
  const f = fixture(t, { setup: async () => { setups++; return "working"; } });
  f.add(github, { state: "booting", android_state: "stopping", state_detail: START_PENDING, last_started_at: at(-SECOND) });
  f.answers.start = startsAs("Shutdown");
  // The slowest database: the release of the phone lease does not arrive before setup begins.
  f.sqlite.exec(`CREATE TRIGGER slow_release BEFORE UPDATE ON coordination_leases WHEN OLD.resource = 'phone:${PHONE}:busy' AND NEW.expires_at < OLD.expires_at
    BEGIN SELECT RAISE(IGNORE); END`);
  await touch(f);
  await f.settled();
  assert.equal(f.phone().state, "booting");
  assert.equal(f.phone().android_state, "idle");
  assert.equal(phoneStage(f.phone() as unknown as PhoneFacts), github === "Shutdown" ? "codespace_starting" : "android_setup");
  assert.equal(setups > 0, github === "Available");
});

test("a stop during a start shows stopped as soon as GitHub reports Shutdown, although the start watch still holds the watch", async t => {
  const startWatch = Promise.withResolvers<void>();
  let startWatchEnded = false;
  // The first poll after the stop lets the start watch see that the phone stops, and end.
  const f: Fixture = fixture(t, { sleep: async ms => {
    if (ms !== POLL) return startWatch.promise;
    if (!f.count("stop") || startWatchEnded) return;
    startWatchEnded = true;
    startWatch.resolve();
    await until(async () => !await leaseHeld(f.database, `watch:${PHONE}`), "the start watch to end");
  } });
  f.add("Shutdown");
  f.answers.start = startsAs("Shutdown");
  await f.service.start(1, PHONE);
  f.codespaces.get(CODESPACE)!.state = "Available";
  f.answers.stop = () => { f.codespaces.get(CODESPACE)!.state = "Shutdown"; return undefined; };
  await f.service.stop(1, PHONE);
  await until(() => f.phone().state === "stopped", "the watch to see the end of the stop, without a sync");
});

test("stopAll stops a running phone before it waits for a phone that starts", async t => {
  let polls = 0;
  // The stop watch of the running phone polls too, so let a few polls pass and park the rest.
  const f = await pendingStart(t, [], { sleep: async ms => { if (ms !== POLL || ++polls > 5) await new Promise(() => {}); } });
  f.add("Available", { state: "running", last_started_at: at(-MINUTE) }, "phone-bbbb", "space-bbbb");
  const order: string[] = [];
  f.answers.stop = () => { order.push(polls ? "after a wait" : "at once"); f.codespaces.get(CODESPACE)!.state = "Available"; return undefined; };
  assert.deepEqual(await f.service.stopAll(1), { stopped: 2, errors: [] });
  assert.deepEqual(order, ["at once", "after a wait"]);
});

test("a stop that loses the phone lease while it waits stops nothing", async t => {
  const f = await pendingStart(t, ["Available"]);
  let reads = 0;
  f.answers.get = () => {
    if (++reads === 2) f.sqlite.exec(`UPDATE coordination_leases SET owner = 'another server' WHERE resource = 'phone:${PHONE}:busy'`);
    return undefined;
  };
  await assert.rejects(f.service.stop(1, PHONE), /Another request is already in progress/);
  noStopYet(f);
});

test("a stop of a running phone asks GitHub for its state once", async t => {
  const f = fixture(t);
  f.add("Available", { state: "running", last_started_at: at(-SECOND) });
  await f.service.stop(1, PHONE);
  assert.deepEqual(f.calls, ["get", "stop"]);
});

// Repeated requests

for (const [github, starts, startedAt] of [
  ["Shutdown", 2, at(5 * SECOND)], ["Starting", 1, at(0)], ["Available", 1, at(0)],
] as const) test(`a second start while GitHub reports ${github} sends ${starts} start request(s) in total`, async t => {
  const f = fixture(t);
  f.add("Shutdown");
  f.answers.start = () => { f.codespaces.get(CODESPACE)!.state = github; return startsAs(github)(); };
  await f.service.start(1, PHONE);
  f.advance(5 * SECOND);
  await f.service.start(1, PHONE);
  assert.equal(f.count("start"), starts);
  assert.equal(f.phone().state, "booting");
  assert.equal(f.phone().last_started_at, startedAt);
  assert.equal(f.events().filter(message => message === "start accepted").length, 2);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM runs").get()?.n, github === "Shutdown" ? 0 : 1);
});

test("a second stop while the phone is stopping does nothing, and a start is refused until it stops", async t => {
  const f = fixture(t);
  f.add("Available", { state: "running", last_started_at: at(-MINUTE) });
  await f.service.stop(1, PHONE);
  const calls = f.calls.length, events = f.events();
  assert.equal(await f.service.stop(1, PHONE), PHONE);
  await assert.rejects(f.service.start(1, PHONE), /still stopping/);
  assert.equal(f.calls.length, calls, "no GitHub call");
  assert.deepEqual(f.events(), events);
  assert.equal(f.count("stop"), 1);
});

for (const github of ["Shutdown", "ShuttingDown"]) test(`a stop when GitHub already reports ${github} sends no stop request`, async t => {
  const f = fixture(t);
  f.add(github, { state: "running", last_started_at: at(-MINUTE) });
  await f.service.stop(1, PHONE);
  assert.equal(f.count("stop"), 0);
  assert.equal(f.phone().state, github === "Shutdown" ? "stopped" : "stopping");
  assert.equal(f.events().at(-1), "stop accepted");
});

test("start and stop are refused before GitHub for a phone with no codespace and for a phone in Keep it", async t => {
  const f = fixture(t);
  f.add("Shutdown", { state: "error" }, "phone-bbbb", "pending:phone-bbbb");
  f.add("Shutdown");
  f.sqlite.prepare("INSERT INTO phone_keeps (phone_id, phase, requested_at) VALUES (?, 'starting', ?)").run(PHONE, at(0));
  for (const request of [f.service.start, f.service.stop]) {
    await assert.rejects(request(1, "phone-bbbb"), /has no codespace yet\. Create a new phone/);
    await assert.rejects(request(1, PHONE), /Keep it is in progress/);
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual([...f.events(), ...f.events("phone-bbbb")], []);
});

test("a stop during the stop phase of a Keep it is refused, not taken as done", async t => {
  const f = fixture(t);
  f.add("ShuttingDown", { state: "stopping" });
  f.sqlite.prepare("INSERT INTO phone_keeps (phone_id, phase, requested_at) VALUES (?, 'stopping', ?)").run(PHONE, at(0));
  await assert.rejects(f.service.stop(1, PHONE), /Keep it is in progress/);
});

for (const github of ["Unavailable", "Queued"]) test(`a start while GitHub reports ${github} sends a start request`, async t => {
  const f = fixture(t);
  f.add(github);
  await f.service.start(1, PHONE);
  assert.equal(f.count("start"), 1);
});

// Setup

test("a failed setup runs again after 10 minutes, not before, and a success then clears the failure", async t => {
  let runs = 0;
  const f = fixture(t, { setup: async () => { if (++runs === 1) throw new Error("apt failed"); return "ready"; } });
  f.add("Available", { state: "booting", last_started_at: at(0) });
  const sync = async () => { await f.service.sync(1); await f.settled(); };
  await sync();
  f.advance(10 * MINUTE - 1);
  await sync();
  assert.equal(runs, 1);
  assert.match(String(f.phone().state_detail), /^Phone setup failed\..*10 minutes\.$/);
  f.advance(1);
  await sync();
  assert.equal(runs, 2);
  assert.equal(f.phone().state, "running");
  assert.equal(f.phone().state_detail, null);
  assert.deepEqual(f.events().filter(message => message.startsWith("Phone ")),
    ["Phone setup started", "Phone setup failed.", "Phone setup started", "Phone runner ready"]);
});

test("a setup retry is stored as a new attempt of the same start, so the old slow advice does not show", async t => {
  const seen: ReturnType<typeof bootProgress>[] = [];
  const read = async () => bootProgress((await listPhones(1, f.database))[0], f.now());
  const f = fixture(t, { setup: async () => {
    seen.push(await read());
    return setupResult(seen.length === 1 ? "failed" : "ready");
  } });
  f.add("Available", { state: "booting", last_started_at: at(0) });
  f.advance(MINUTE);
  await f.service.sync(1);
  await f.settled();
  f.advance(16 * MINUTE);
  await f.service.sync(1);
  await f.settled();
  seen.push(await read());
  assert.deepEqual(seen.map(({ stage, elapsed_s, stage_elapsed_s, note, hint }) => [stage, elapsed_s, stage_elapsed_s, note, hint]), [
    ["android_setup", 60, null, undefined, undefined],
    ["android_setup", 17 * 60, 0, undefined, undefined],
    ["emulator_booting", 17 * 60, 0, undefined, undefined],
  ]);
});

// The failed setup is at its 1 hour limit, so without the stop it gives up and the phone is in error.
for (const [result, startedAt] of [["ready", 0], ["failed", -60 * MINUTE]] as const) test(`a setup that ends as ${result} during a stop does not hide the stop`, async t => {
  const setup = Promise.withResolvers<SetupResult>(), stop = Promise.withResolvers<Response>();
  const paths: string[] = [];
  const f = fixture(t, { setup: () => setup.promise, runner: (_user, _id, path) => { paths.push(path); return stop.promise; } });
  f.add("Available", { state: "booting", last_started_at: at(startedAt) });
  await f.service.sync(1);
  await until(() => f.events().includes("Phone setup started"), "the setup to start");
  const stopped = f.service.stop(1, PHONE);
  await until(() => paths.includes("/stop"), "the runner to get the stop");
  assert.equal(phoneStage(f.phone() as unknown as PhoneFacts), "stopping");

  setup.resolve(setupResult(result));
  await f.settled();
  assert.equal(phoneStage(f.phone() as unknown as PhoneFacts), "stopping");
  assert.deepEqual(paths, ["/stop"], "nothing boots Android during the stop");

  stop.resolve(Response.json({ stopped: true }));
  await stopped;
  assert.equal(f.phone().state, "stopping");
  assert.equal(f.count("stop"), 1);
});

test("after a stop that failed during setup, the next sync checks the setup again and the phone runs", async t => {
  const first = Promise.withResolvers<SetupResult>(), stop = Promise.withResolvers<Response>();
  let runs = 0;
  const f = fixture(t, { setup: async () => ++runs === 1 ? first.promise : setupResult("ready"),
    runner: (_user, _id, path) => path === "/stop" ? stop.promise : Promise.resolve(Response.json({ booted: true })) });
  f.add("Available", { state: "booting", last_started_at: at(0) });
  await f.service.sync(1);
  await until(() => runs === 1, "the first setup check");
  const stopped = assert.rejects(f.service.stop(1, PHONE));
  await until(() => f.phone().android_state === "stopping", "the stop to begin");
  first.resolve(setupResult("ready"));
  await f.settled();
  f.answers.stop = refusal(500, "GitHub is down");
  stop.resolve(Response.json({ stopped: true }));
  await stopped;
  f.advance(20 * SECOND);
  await f.service.sync(1);
  await f.settled();
  assert.equal(runs, 2);
  assert.equal(f.phone().state, "running");
});

test("only an attempt after a failure in this start is a setup retry", async t => {
  const f = fixture(t);
  f.add("Available", { state: "booting", created_at: at(-MINUTE), last_started_at: at(0) });
  const started = "Phone setup started", failed = "Phone setup failed.";
  type Case = [name: string, events: [minute: number, message: string][], columns: Record<string, string | null>, retry: number | null];
  const cases: Case[] = [
    ["the first setup", [[1, started]], {}, null],
    ["the newest retry", [[1, started], [2, failed], [12, started], [13, failed], [23, started]], {}, 23],
    ["the start time moved after the first attempt began", [[1, started], [3, failed], [13, started]], { last_started_at: at(2 * MINUTE) }, 13],
    ["a recovered create has no start time", [[1, started], [2, failed], [12, started]], { last_started_at: null }, 12],
    ["GitHub restarted a good setup", [[1, started], [15, started]], {}, null],
    ["the failure is from the start before", [[1, started], [2, failed], [21, started]], { last_started_at: at(20 * MINUTE) }, null],
    ["Android was ready in this start", [[1, started], [2, failed], [12, started]], { android_ready_at: at(14 * MINUTE) }, null],
  ];
  for (const [name, events, columns, retry] of cases) {
    f.sqlite.exec("DELETE FROM events");
    for (const [minute, message] of events) {
      f.sqlite.prepare("INSERT INTO events (user_id, phone_id, ts, kind, message) VALUES (1, ?, ?, 'step', ?)").run(PHONE, at(minute * MINUTE), message);
    }
    const row = { last_started_at: at(0), android_ready_at: null, ...columns };
    f.sqlite.prepare("UPDATE phones SET last_started_at = ?, android_ready_at = ?").run(row.last_started_at, row.android_ready_at);
    assert.equal((await listPhones(1, f.database))[0].setup_retried_at, retry === null ? null : at(retry * MINUTE), name);
  }
});

test("a setup that still works is checked again after 20 seconds, not before", async t => {
  let runs = 0;
  const f = fixture(t, { setup: async () => { runs++; return "working"; } });
  f.add("Available", { state: "booting", last_started_at: at(0) });
  const sync = async () => { await f.service.sync(1); await f.settled(); };
  await sync();
  const chained = runs;
  f.advance(20 * SECOND - 1);
  await sync();
  assert.equal(runs, chained);
  f.advance(1);
  await sync();
  assert.equal(runs, chained + 1);
});

const STUCK = "Phone setup did not finish in 30 minutes. Emuly stopped the codespace. Start the phone to try again.";
const GAVE_UP = "Phone setup failed for 1 hour. Emuly stopped the codespace. Start the phone to try again.";
const INSTALLING = "Installing Android and starting the runner. The first setup takes several minutes.";
const RETRYING = "Phone setup failed. Emuly tries again in about 10 minutes.";
for (const { setup, startedAt, now, detail } of [
  { setup: "working", startedAt: at(0), now: 30 * MINUTE - 1, detail: INSTALLING },
  { setup: "working", startedAt: at(0), now: 30 * MINUTE, detail: STUCK },
  { setup: "failed", startedAt: at(0), now: 30 * MINUTE, detail: RETRYING },
  { setup: "failed", startedAt: at(0), now: 60 * MINUTE - 1, detail: RETRYING },
  { setup: "failed", startedAt: at(0), now: 60 * MINUTE, detail: GAVE_UP },
  // With no readable start time there is no age, so Emuly does not give up.
  { setup: "working", startedAt: null, now: 90 * MINUTE, detail: INSTALLING },
  { setup: "failed", startedAt: "not a time", now: 90 * MINUTE, detail: RETRYING },
] as const) test(`setup is ${setup} ${now} ms after a start at ${startedAt}: ${detail}`, async t => {
  const f = fixture(t, { setup: async () => setupResult(setup) });
  f.add("Available", { state: "booting", last_started_at: startedAt });
  f.advance(now);
  await f.service.sync(1);
  await f.settled();
  const gaveUp = detail === STUCK || detail === GAVE_UP;
  assert.equal(f.phone().state, gaveUp ? "error" : "booting");
  assert.equal(f.phone().state_detail, detail);
  assert.equal(f.count("stop"), gaveUp ? 1 : 0);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM phone_setup_attempts").get()?.n, gaveUp ? 0 : 1);
  if (gaveUp) assert.equal(f.events().at(-1), detail.replace(" Start the phone to try again.", ""));
});

test("a phone whose setup gave up starts again with a new setup", async t => {
  let result: "failed" | "ready" = "failed";
  const f = fixture(t, { setup: async () => setupResult(result) });
  f.add("Available", { state: "booting", last_started_at: at(0) });
  f.advance(60 * MINUTE);
  await f.service.sync(1);
  await f.settled();
  assert.equal(f.phone().state, "error");
  f.codespaces.get(CODESPACE)!.state = "Shutdown";
  result = "ready";
  await f.service.start(1, PHONE);
  await f.settled();
  assert.equal(f.phone().state, "running");
  assert.equal(f.phone().last_started_at, at(60 * MINUTE));
});

/** How GitHub reports the codespace when a new start begins, and who starts it. */
for (const { name, before, begin } of [
  { name: "a start while GitHub still reports Failed", before: "Failed", begin: "start" },
  { name: "a start after GitHub already runs it again", before: "Available", begin: "start" },
  { name: "a start of the stopped codespace", before: "Shutdown", begin: "start" },
  { name: "a restart outside Emuly that sync sees", before: "Available", begin: "sync" },
] as const) for (const old of ["a failed setup that GitHub ended", "a setup that gave up"]) test(`${name}, after ${old}, shows no old failure and runs setup at once`, async t => {
  let runs = 0, result: "failed" | "working" = "failed";
  const f = fixture(t, { setup: async () => { runs++; return setupResult(result); } });
  f.add("Available", { state: "booting", last_started_at: at(0) });
  if (old === "a setup that gave up") f.advance(60 * MINUTE);
  await f.service.sync(1);
  await f.settled();
  if (old === "a failed setup that GitHub ended") {
    f.codespaces.get(CODESPACE)!.state = "Failed";
    await f.service.sync(1);
  }
  assert.equal(f.phone().state, "error");

  f.advance(MINUTE);
  runs = 0;
  result = "working";
  f.codespaces.get(CODESPACE)!.state = before;
  const failure = () => bootFailure({ ...f.phone() as unknown as PhoneFacts,
    setup_failed: Number(f.sqlite.prepare("SELECT count(*) AS n FROM phone_setup_attempts WHERE failed = 1").get()?.n) });
  if (before !== "Available") {
    // GitHub answers the start before the codespace runs, so no setup can clear the old failure yet.
    f.answers.start = startsAs("Starting");
    await f.service.start(1, PHONE);
    assert.equal(f.phone().state, "booting");
    assert.equal(failure(), null);
    f.codespaces.get(CODESPACE)!.state = "Available";
    await f.service.sync(1);
  } else await (begin === "start" ? f.service.start(1, PHONE) : f.service.sync(1));
  await f.settled();
  assert.equal(failure(), null);
  assert.equal(f.phone().state_detail, INSTALLING);
  assert.ok(runs > 0, "the new setup does not wait for the old 10 minutes");
});

test("a setup that still runs keeps its result when GitHub reports an unknown state for a moment", async t => {
  const result = Promise.withResolvers<"ready">();
  let runs = 0;
  const f = fixture(t, { setup: async () => { runs++; return result.promise; } });
  f.add("Available", { state: "booting", last_started_at: at(0) });
  await f.service.sync(1);
  await until(() => runs, "the setup to begin");
  for (const [github, state] of [["Updating", "error"], ["Available", "booting"]] as const) {
    f.codespaces.get(CODESPACE)!.state = github;
    await f.service.sync(1);
    assert.equal(f.phone().state, state);
  }
  result.resolve("ready");
  await f.settled();
  assert.equal(f.phone().state, "running");
  assert.equal(runs, 1);
});

test("a second start during a short GitHub problem keeps the setup that still runs", async t => {
  const result = Promise.withResolvers<"ready">();
  let runs = 0;
  const f = fixture(t, { setup: async () => { runs++; return result.promise; } });
  f.add("Available", { state: "booting", last_started_at: at(0) });
  await f.service.sync(1);
  await until(() => runs, "the setup to begin");
  f.codespaces.get(CODESPACE)!.state = "Unavailable";
  f.answers.start = startsAs("Starting");
  await f.service.start(1, PHONE);
  result.resolve("ready");
  await f.settled();
  assert.equal(f.phone().state, "running");
  assert.equal(runs, 1);
});

test("a setup of the old start cannot write its failure into a new start", async t => {
  const old = Promise.withResolvers<"working">();
  let runs = 0;
  const f = fixture(t, { setup: async () => ++runs === 1 ? old.promise : "working" });
  f.add("Available", { state: "booting", last_started_at: at(0) });
  await f.service.sync(1);
  await until(() => runs, "the old setup to begin");
  f.codespaces.get(CODESPACE)!.state = "Failed";
  await f.service.sync(1);
  f.answers.start = startsAs("Starting");
  await f.service.start(1, PHONE);
  old.reject(new Error("the old codespace is gone"));
  await f.settled();
  assert.ok(!f.events().includes("Phone setup failed."));
  assert.equal(f.phone().state_detail, null);
  f.codespaces.get(CODESPACE)!.state = "Available";
  await f.service.sync(1);
  await f.settled();
  assert.ok(runs > 1, "the new start gets its own setup at once");
});

for (const reply of ["Starting", "Available", "refused"]) test(`a start of a phone that waits for its setup retry while GitHub reports Unavailable: ${reply}`, async t => {
  let runs = 0, result: "failed" | "working" = "failed";
  const f = fixture(t, { setup: async () => { runs++; return setupResult(result); } });
  f.add("Available", { state: "booting", last_started_at: at(0) });
  await f.service.sync(1);
  await f.settled();
  f.advance(MINUTE);
  runs = 0;
  result = "working";
  f.codespaces.get(CODESPACE)!.state = "Unavailable";
  f.answers.start = reply === "refused" ? refusal(402, "Payment required") : startsAs(reply);
  const failedRows = () => f.sqlite.prepare("SELECT count(*) AS n FROM phone_setup_attempts WHERE failed = 1").get()?.n;
  if (reply === "refused") {
    await assert.rejects(f.service.start(1, PHONE), /Payment required/);
    assert.equal(failedRows(), 1, "the automatic retry goes on");
    return;
  }
  await f.service.start(1, PHONE);
  assert.equal(failedRows(), 0);
  assert.doesNotMatch(String(f.phone().state_detail), /failed/, "boot.step shows this text");
  f.codespaces.get(CODESPACE)!.state = "Available";
  await f.service.sync(1);
  await f.settled();
  assert.equal(f.phone().state_detail, INSTALLING);
  assert.ok(runs > 0, "the new setup does not wait for the old 10 minutes");
});

test("a new start does not show the old error text while an older setup check still runs", async t => {
  const f = fixture(t, { setup: async () => "working" });
  f.add("Available", { state: "error", state_detail: "GitHub reports Failed. Check the codespace on GitHub.", last_started_at: at(0) });
  f.sqlite.prepare("INSERT INTO phone_setup_attempts (phone_id, failed, attempt_id) VALUES (?, 1, 'old')").run(PHONE);
  f.sqlite.exec(`INSERT INTO coordination_leases (resource, owner, expires_at) VALUES ('setup:${PHONE}', 'another server', 9e15)`);
  await f.service.sync(1);
  assert.equal(f.phone().state, "booting");
  assert.equal(f.phone().state_detail, INSTALLING);
});

test("a refused start leaves the phone stopped with GitHub's reason, and the next start works", async t => {
  const f = fixture(t);
  f.add("Shutdown");
  f.answers.start = refusal(402, "Payment required");
  await assert.rejects(f.service.start(1, PHONE), /Payment required/);
  assert.equal(f.phone().state, "stopped");
  assert.equal(f.phone().state_detail, "Payment required");
  delete f.answers.start;
  await f.service.start(1, PHONE);
  assert.equal(f.phone().state, "booting");
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM runs").get()?.n, 1);
});

// Android boot

for (const { boot, health, elapsed, expected } of [
  { boot: "breaks", health: { booted: false }, elapsed: 15 * MINUTE - 1, expected: "booting" },
  { boot: "breaks", health: { booted: false }, elapsed: 15 * MINUTE, expected: "failed" },
  { boot: "breaks", health: { booted: true }, elapsed: 15 * MINUTE, expected: "ready" },
  { boot: "breaks", health: undefined, elapsed: 0, expected: "failed" },
  { boot: "says no", health: { booted: false }, elapsed: 0, expected: "failed" },
]) test(`/boot ${boot}, /health ${health ? `says booted: ${health.booted}` : "breaks"}, ${elapsed} ms after the boot started: ${expected}`, async t => {
  const f = fixture(t, { runner: async (_user, _id, path) => {
    if (path === "/boot" && boot === "says no") return Response.json({ booted: false });
    if (path === "/health" && health) return Response.json(health);
    throw new Error("runner is gone");
  } });
  f.add("Available", { state: "running", android_state: "booting", android_started_at: at(0) });
  f.advance(elapsed);
  await f.service.bootNow(1, PHONE);
  assert.equal(f.phone().android_state, expected);
});

/** A runner whose /boot call is always cut after 4 minutes. It answers /health, but Android does not come up. */
const cutBoots = (f: () => Fixture): NonNullable<NonNullable<Options>["runner"]> => async (_user, _id, path) => {
  if (path === "/health") return Response.json({ booted: false });
  f().advance(4 * MINUTE);
  throw new Error("the call is cut");
};

test("a boot that each sync joins fails 15 minutes after its first start, and the log has one start", async t => {
  const f: Fixture = fixture(t, { runner: cutBoots(() => f) });
  f.add("Available", { state: "running", android_state: "idle" });
  const states: unknown[] = [];
  for (let call = 0; call < 4; call++) {
    await f.service.sync(1);
    await f.settled();
    states.push(f.phone().android_state);
  }
  assert.deepEqual(states, ["booting", "booting", "booting", "failed"]);
  assert.deepEqual(f.events().filter(message => message === "Android starting"), ["Android starting"]);
});

test("the start of an older boot never ends a new one", async t => {
  const old = { boot_started_at: at(-60 * MINUTE), boot_started_for: at(-50 * MINUTE) };
  // stored row | what begins the new boot
  const rows: [string, Record<string, string | null>, (f: Fixture) => Promise<unknown>][] = [
    ["Retry boot", { android_state: "failed", android_started_at: at(-50 * MINUTE) }, f => f.service.retryBoot(1, PHONE)],
    ["a server with older code begins a boot and writes only android_started_at", { android_state: "booting", android_started_at: at(0) }, f => f.service.sync(1)],
    ["GitHub restarts the codespace while Android boots", { android_state: "booting", android_started_at: at(-50 * MINUTE) }, async f => {
      for (const state of ["Unavailable", "Available"]) await f.service.observeCodespace(1, PHONE, { id: 41, name: CODESPACE, state });
    }],
  ];
  for (const [name, columns, begin] of rows) {
    const f: Fixture = fixture(t, { setup: async () => "ready", runner: cutBoots(() => f) });
    f.add("Available", { state: "running", ...old, ...columns });
    await begin(f);
    await f.settled();
    assert.equal(f.phone().android_state, "booting", name);
    for (let call = 0; call < 3; call++) { await f.service.sync(1); await f.settled(); }
    assert.equal(f.phone().android_state, "failed", `${name}: the new boot has its own limit`);
  }
});

test("a boot from before the new columns counts from its last attempt", async t => {
  const f: Fixture = fixture(t, { runner: cutBoots(() => f) });
  f.add("Available", { state: "running", android_state: "booting", android_started_at: at(-12 * MINUTE) });
  await f.service.sync(1);
  await f.settled();
  assert.equal(f.phone().android_state, "failed", "16 minutes after the attempt that the old code stored");
});

for (const [android, leaseHeld, boots] of [
  ["idle", false, 1], ["booting", false, 1], ["booting", true, 0], ["ready", false, 0], ["failed", false, 0], ["stopping", false, 0],
] as const) test(`sync of a running phone with Android ${android}${leaseHeld ? " and a boot in progress" : ""} starts ${boots} boot(s)`, async t => {
  let started = 0;
  const f = fixture(t, { runner: async () => { started++; return Response.json({ booted: true }); } });
  f.add("Available", { state: "running", android_state: android, last_started_at: at(-MINUTE) });
  if (leaseHeld) f.sqlite.exec(`INSERT INTO coordination_leases (resource, owner, expires_at) VALUES ('boot:${PHONE}', 'another server', 9e15)`);
  await f.service.sync(1);
  if (!leaseHeld) await f.settled();
  assert.equal(started, boots);
});

// Keep it

for (const [elapsed, starts] of [[MINUTE - 1, 1], [MINUTE, 2]] as const) {
  test(`${elapsed} ms after a refused Keep it start, a sync brings the start requests to ${starts}`, async t => {
    const f = fixture(t);
    f.add("Shutdown");
    f.answers.start = refusal(402, "Payment required");
    await assert.rejects(f.service.keep(1, PHONE), /Payment required/);
    f.advance(elapsed);
    await f.service.sync(1);
    assert.equal(f.count("start"), starts);
  });
}

for (const { requestedAt, elapsed, dropped } of [
  { requestedAt: at(0), elapsed: 30 * MINUTE - 1, dropped: false },
  { requestedAt: at(0), elapsed: 30 * MINUTE, dropped: true },
  { requestedAt: "not a time", elapsed: 0, dropped: true },
]) test(`a Keep it from ${requestedAt} is ${dropped ? "dropped" : "tried again"} after ${elapsed} ms`, async t => {
  const f = fixture(t);
  f.add("Shutdown");
  f.sqlite.prepare("INSERT INTO phone_keeps (phone_id, phase, requested_at) VALUES (?, 'starting', ?)").run(PHONE, requestedAt);
  f.advance(elapsed);
  await f.service.sync(1);
  assert.equal(f.count("start"), dropped ? 0 : 1);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM phone_keeps").get()?.n, dropped ? 0 : 1);
  assert.equal(f.events().includes("Keep it stopped after 30 minutes without finishing."), dropped);
});

for (const { phase, github, call, left, message } of [
  { phase: "starting", github: "Shutdown", call: "start", left: "starting", message: "Keep it: start accepted" },
  { phase: "starting", github: "Starting", call: undefined, left: "starting", message: undefined },
  { phase: "starting", github: "Available", call: "stop", left: "stopping", message: "Keep it: stop accepted" },
  { phase: "stopping", github: "Available", call: "stop", left: "stopping", message: "Keep it: stop accepted" },
  { phase: "stopping", github: "ShuttingDown", call: undefined, left: "stopping", message: undefined },
  { phase: "stopping", github: "Shutdown", call: undefined, left: undefined, message: "Phone kept. GitHub retention countdown reset." },
  { phase: "starting", github: "Failed", call: undefined, left: undefined, message: "Keep it failed: GitHub reports Failed." },
]) test(`Keep it in phase ${phase} while GitHub reports ${github}: ${call ?? (left ? "wait" : "end")}`, async t => {
  const f = fixture(t);
  f.add(github);
  f.sqlite.prepare("INSERT INTO phone_keeps (phone_id, phase, requested_at) VALUES (?, ?, ?)").run(PHONE, phase, at(0));
  await f.service.sync(1);
  assert.deepEqual(f.calls, call ? ["list", call] : ["list"]);
  assert.equal(f.sqlite.prepare("SELECT phase FROM phone_keeps").get()?.phase, left);
  assert.equal(f.events().filter(text => /^(Keep it.*(accepted|failed)|Phone kept)/.test(text)).at(-1), message);
});

for (const { phase, github, message } of [
  { phase: "stopping", github: "Shutdown", message: "Keep it stopped after 30 minutes without finishing." },
  { phase: "starting", github: "Failed", message: "Keep it failed: GitHub reports Failed." },
  { phase: "starting", github: "Deleted", message: "Keep it failed: GitHub reports Deleted." },
]) test(`Keep it in phase ${phase} after 30 minutes while GitHub reports ${github}: ${message}`, async t => {
  const f = fixture(t);
  f.add(github);
  f.sqlite.prepare("INSERT INTO phone_keeps (phone_id, phase, requested_at) VALUES (?, ?, ?)").run(PHONE, phase, at(0));
  f.advance(30 * MINUTE);
  await f.service.sync(1);
  assert.equal(f.events().at(-1), message);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM phone_keeps").get()?.n, 0);
});

// Creation

for (const { cause, answer, outcome } of [
  ...[400, 402, 422, 499].map(status => ({ cause: `status ${status}`, answer: refusal(status, "Refused"), outcome: "failed" })),
  ...[408, 500, 503].map(status => ({ cause: `status ${status}`, answer: refusal(status, "Refused"), outcome: "unconfirmed" })),
  { cause: "a broken connection", answer: () => { throw new Error("timed out"); }, outcome: "unconfirmed" },
]) test(`a create that ends with ${cause} is ${outcome}`, async t => {
  const f = fixture(t);
  f.answers.create = answer;
  await assert.rejects(create(f));
  assert.equal(creation(f), outcome);
  assert.equal(f.sqlite.prepare("SELECT state FROM phones").get()?.state, "error");
});

test("a create that fails before the request to GitHub is failed, even with a 500", async t => {
  const f = fixture(t);
  f.answers.machines = refusal(500, "Refused");
  await assert.rejects(create(f));
  assert.equal(f.count("create"), 0);
  assert.equal(creation(f), "failed");
});

for (const { elapsed, copies, outcome, removal } of [
  { elapsed: 30 * MINUTE - 1, copies: 0, outcome: "unconfirmed", removal: /still creating this phone/ },
  { elapsed: 30 * MINUTE, copies: 0, outcome: "failed", removal: undefined },
  { elapsed: 30 * MINUTE, copies: 1, outcome: "confirmed", removal: undefined },
  // Two codespaces with one name: only the user can say which one is right, at any age.
  { elapsed: 30 * MINUTE, copies: 2, outcome: "unconfirmed", removal: /more than one codespace/ },
]) for (const request of ["sync", "create", "remove"] as const) {
  test(`${request} ${elapsed} ms after an unconfirmed create, with ${copies} matching codespace(s): ${outcome}`, async t => {
    const f = fixture(t);
    f.answers.create = () => { throw new Error("timed out"); };
    await assert.rejects(create(f), /timed out/);
    delete f.answers.create;
    const id = String(f.sqlite.prepare("SELECT id FROM phones").get()!.id);
    f.codespaces.clear();
    for (let copy = 0; copy < copies; copy++) f.codespaces.set(`space-copy-${copy}`, { state: "Shutdown", display_name: id });
    f.advance(elapsed);
    const work = request === "sync" ? f.service.sync(1) : request === "create" ? create(f) : f.service.remove(1, id);
    const refused = request === "create" ? outcome === "unconfirmed" && /creation is unconfirmed/ : request === "remove" && removal;
    if (refused) await assert.rejects(work, refused); else await work;
    assert.equal(creation(f, id), outcome);
    if (request === "remove") assert.equal(f.count("delete"), copies === 1 ? 1 : 0);
  });
}

type Fixture = ReturnType<typeof phoneServiceFixture>;
function create(f: Fixture) {
  return f.service.create(1, { repository: "fixture/template", repositoryId: 123, idleTimeoutMin: 30 });
}
function creation(f: Fixture, id?: string) {
  return f.sqlite.prepare("SELECT outcome FROM phone_creations WHERE phone_id = coalesce(?, phone_id)").get(id ?? null)?.outcome;
}

// boot.hint, phone_not_ready and the start reply send an agent through a stop, because of this.
test("a start does not boot Android again when a boot failed on a running codespace", async t => {
  const runs: string[] = [];
  const f = fixture(t, { setup: async () => { runs.push("setup"); return "ready"; },
    runner: async (_user, _id, path) => { runs.push(path); return Response.json({ booted: true, stopped: true }); } });
  f.add("Available", { state: "running", android_state: "failed", android_error: "Android boot failed. Retry boot.",
    android_started_at: at(-MINUTE), last_started_at: at(-MINUTE) });
  await f.service.start(1, PHONE);
  await f.service.sync(1);
  await f.settled();
  assert.deepEqual([f.phone().state, f.phone().android_state, runs, f.count("start")], ["running", "failed", [], 0]);

  // Stop, wait for Shutdown, then start: this does boot Android again.
  await f.service.stop(1, PHONE);
  f.codespaces.get(CODESPACE)!.state = "Shutdown";
  await f.service.sync(1);
  await f.service.start(1, PHONE);
  await f.settled();
  assert.deepEqual([f.phone().state, f.phone().android_state, runs], ["running", "ready", ["/stop", "setup", "/boot"]]);
});
