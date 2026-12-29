import { test } from "node:test";
import assert from "node:assert/strict";
import type { StoredEvent } from "./event-row.ts";
import { CODESPACE, PHONE, phoneServiceFixture } from "./phone-service-fixture.ts";
import type { PhoneStage } from "./phone-stage.ts";
import { stageStart } from "./stage-start.ts";

const at = (minute: number) => `2026-12-29T10:${String(minute).padStart(2, "0")}:00.000Z`;
/** Stored events, newest first, as the page loads them. One minute lies between two events. */
const rows = (...messages: (string | Partial<StoredEvent>)[]) => messages.map((item, index): StoredEvent => ({ kind: "step", message: "", meta: null,
  ts: at(messages.length - index), ...(typeof item === "string" ? { message: item } : item) }));

test("the timer of a stop, a keep and a failed setup counts from the row that began it", () => {
  const cases: [string, PhoneStage, Parameters<typeof rows>, number | null][] = [
    ["rows during a stop", "stopping", ["stop accepted", "Android graceful stop completed", "stop requested", "start accepted"], 2],
    ["the second stop after a failed one", "stopping", ["stop requested", "Service unavailable", "stop requested"], 3],
    ["the hours budget", "stopping", ["Android graceful stop completed", "auto-stop requested (batch)", "stop requested"], 2],
    ["no use", "stopping", ["Android graceful stop completed", "idle stop requested (batch)"], 1],
    ["Stop all", "stopping", ["Android graceful stop completed", "stop requested (batch)"], 1],
    ["GitHub stops it, long after an older stop", "stopping", ["adb", "Codespace ShuttingDown", "Codespace Available", "Codespace Shutdown", "stop requested"], 4],
    ["rows during a keep", "keeping", ["Keep it: stop accepted", "Keep it: stop requested", "Codespace Available", "Keep it: start requested", "keep requested (batch)"], 1],
    ["a failed setup", "failed", ["Phone setup failed.", "Phone setup started", "Phone setup failed."], 3],
    ["an agent note with the same words", "stopping", [{ kind: "adb", message: "adb shell [agent key 1]", meta: '{"agent_key_id":1,"note":"stop requested"}' }, "stop requested"], 1],
    ["the row is not loaded", "stopping", ["stop accepted", "Android graceful stop completed"], null],
    ["no rows", "stopping", [], null],
    ["a stage with a stored time", "emulator_booting", ["stop requested"], null],
  ];
  for (const [name, stage, messages, minute] of cases) {
    assert.equal(stageStart(stage, rows(...messages)), minute === null ? null : at(minute), name);
  }
});

test("the service writes the event that begins a stop, a keep and a failed setup", async t => {
  t.mock.method(console, "error", () => {});
  // Each later step takes a second, so another event has another time.
  const later = () => { f.advance(1_000); };
  const f: ReturnType<typeof phoneServiceFixture> = phoneServiceFixture({
    setup: async () => ({ state: "failed", cursor: 0, progress: [], freshness: "observed" }),
    runner: async () => { later(); return Response.json({ stopped: true }); } });
  t.after(f.close);
  f.answers.get = f.answers.start = f.answers.stop = () => { later(); return undefined; };
  const running = { state: "running", android_state: "ready" };
  for (const [name, stage, columns, github, act] of [
    ["stop", "stopping", running, "Available", () => f.service.stop(1, PHONE)],
    ["autoStop", "stopping", running, "Available", () => f.service.autoStop(1, PHONE)],
    ["idleStop", "stopping", running, "Available", () => f.service.idleStop(1, PHONE)],
    ["stopAll", "stopping", running, "Available", () => f.service.stopAll(1)],
    ["GitHub", "stopping", running, "Available", () => f.service.observeCodespace(1, PHONE, { id: 41, name: CODESPACE, state: "ShuttingDown" })],
    ["keep", "keeping", { state: "stopped" }, "Shutdown", () => f.service.keep(1, PHONE)],
    ["autoKeep", "keeping", { state: "stopped" }, "Shutdown", () => f.service.autoKeep(1, PHONE)],
    ["setup", "failed", { state: "booting" }, "Available", () => f.service.sync(1)],
  ] as [string, PhoneStage, Record<string, string>, string, () => Promise<unknown>][]) {
    f.sqlite.exec("DELETE FROM phone_keeps; DELETE FROM events; DELETE FROM phones");
    f.add(github, columns);
    const began = new Date(f.now()).toISOString();
    await act();
    await f.settled();
    const events = f.sqlite.prepare("SELECT ts, kind, message, meta FROM events ORDER BY id DESC").all() as unknown as StoredEvent[];
    assert.equal(stageStart(stage, events), began, name);
  }
});
