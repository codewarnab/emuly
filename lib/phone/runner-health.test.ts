import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { bootFailure, createDeviceState, DEVICE_FAILURES } from "../../phone/runner/device-state.mjs";
import { CAPABILITIES, healthReply, installedImage } from "../../phone/runner/health.mjs";
import { RUNNER_VERSION, setupScript } from "./phone-setup.ts";
import { keyMatches, runnerFit } from "./runner-compatibility.ts";
import { hostFields, runnerIdle } from "./runner-update.ts";
import { createRunnerCapabilities } from "./runner-capabilities.ts";

const SCRIPTS = "0123456789abcdef";
const reply = (over: Partial<Parameters<typeof healthReply>[0]> = {}) => healthReply({ version: 124, key: "00ff00ff", scripts: SCRIPTS, image: { apiLevel: 36, playStore: false }, booted: true,
  device: { state: "ready" }, host: { image_version: 2, disk_free_mb: 20000, disk_total_mb: 31182 }, busy: { viewers: 0, links: 0, work: 0, idle_ms: 60_000 }, ...over });
const up = async () => true, down = async () => false;

test("each device state has its own reply, and a failed boot is not a boot in progress", async () => {
  const device = createDeviceState();
  assert.deepEqual(await device.read(down), { booted: false, device: {} }, "a new runner does not guess");
  device.set("booting");
  assert.deepEqual(await device.read(down), { booted: false, device: { state: "booting" } });
  device.fail("emulator_exited");
  assert.deepEqual(await device.read(down), { booted: false, device: { state: "failed", reason: "emulator_exited" } });
  device.set("booting");
  assert.deepEqual((await device.read(down)).device, { state: "booting" }, "a new boot clears the failure");
  device.set("ready");
  assert.deepEqual(await device.read(up), { booted: true, device: { state: "ready" } });
  assert.deepEqual(await device.read(down), { booted: false, device: { state: "failed", reason: "android_not_answering" } }, "the emulator died");
  assert.deepEqual((await device.read(up)).device, { state: "ready" }, "one slow answer is not kept");
  device.set("stopping");
  assert.deepEqual((await device.read(up)).device, { state: "stopping" });
  device.fail("stop_failed"); device.set("stopped");
  assert.deepEqual((await device.read(down)).device, { state: "stopped" }, "a stop clears the failure");
});

test("Android that answers clears an old failure, and a new runner learns ready from it", async () => {
  const device = createDeviceState();
  device.fail("boot_timeout");
  await device.read(up);
  assert.deepEqual((await device.read(down)).device, { state: "failed", reason: "android_not_answering" }, "not the old boot_timeout");
});

test("an answer from before a stop does not make a stopped phone ready", async () => {
  const device = createDeviceState();
  device.set("ready");
  let answer: (up: boolean) => void = () => {};
  const slow = device.read(() => new Promise(done => { answer = done; }));
  device.set("stopping"); device.set("stopped");
  answer(true); await slow;
  assert.deepEqual((await device.read(down)).device, { state: "stopped" });
});

type DeviceState = ReturnType<typeof createDeviceState>;
/** One read whose answer comes only after `meanwhile`. */
async function readDuring(before: (device: DeviceState) => void, meanwhile: (device: DeviceState) => void, answer: boolean) {
  const device = createDeviceState();
  before(device);
  let reply: (up: boolean) => void = () => {};
  const read = device.read(() => new Promise(done => { reply = done; }));
  meanwhile(device);
  reply(answer);
  return { read: await read, device };
}
const ready = (device: DeviceState) => device.set("ready");

for (const [name, before, meanwhile, want] of [
  ["a stop begins", ready, d => d.set("stopping"), { state: "stopping" }],
  ["a stop begins and ends", ready, d => { d.set("stopping"); d.set("stopped"); }, { state: "stopped" }],
  ["a running stop ends", d => d.set("stopping"), d => d.set("stopped"), { state: "stopped" }],
  ["a stop fails", ready, d => { d.set("stopping"); d.fail("stop_failed"); }, { state: "failed", reason: "stop_failed" }],
  ["a boot begins", ready, d => d.set("booting"), { state: "booting" }],
  ["a boot begins after a failure", d => d.fail("boot_timeout"), d => d.set("booting"), { state: "booting" }],
  ["a running boot fails", d => d.set("booting"), d => d.fail("emulator_exited"), { state: "failed", reason: "emulator_exited" }],
  ["a boot begins and fails", ready, d => { d.set("booting"); d.fail("emulator_exited"); }, { state: "failed", reason: "emulator_exited" }],
  // The "no" is older than the good boot, so the reply must not say "ready" with booted: false, and not "failed".
  ["a running boot ends well", d => d.set("booting"), ready, { state: "booting" }],
  ["a boot begins and ends well", ready, d => { d.set("booting"); d.set("ready"); }, {}],
] as [string, (device: DeviceState) => void, (device: DeviceState) => void, object][]) {
  test(`Android does not answer, and meanwhile ${name}`, async () => {
    assert.deepEqual((await readDuring(before, meanwhile, false)).read, { booted: false, device: want });
  });
}

test("Android answers, and meanwhile a stop begins: the reply shows the stop", async () => {
  assert.deepEqual((await readDuring(ready, d => d.set("stopping"), true)).read, { booted: true, device: { state: "stopping" } });
});

test("Android answers, and meanwhile a running stop ends: the phone is not ready", async () => {
  assert.deepEqual((await readDuring(d => d.set("stopping"), d => d.set("stopped"), true)).read, { booted: true, device: { state: "stopping" } });
});

test("one good answer during a boot does not make a later bad one a failure", async () => {
  const device = createDeviceState();
  device.set("booting");
  await device.read(up);
  assert.deepEqual((await device.read(down)).device, { state: "booting" });
});

test("a good answer to another reader does not hide a dead emulator", async () => {
  const device = createDeviceState();
  ready(device);
  let answer: (up: boolean) => void = () => {};
  const slow = device.read(() => new Promise(done => { answer = done; }));
  await device.read(up);
  answer(false);
  assert.deepEqual((await slow).device, { state: "failed", reason: "android_not_answering" });
});

test("one health read asks Android one time", async () => {
  let asks = 0;
  for (const state of ["booting", "ready", "stopping", "stopped"] as const) {
    const device = createDeviceState(); device.set(state); asks = 0;
    await device.read(async () => { asks++; return false; });
    assert.equal(asks, 1, state);
  }
});

test("a boot failure becomes a code from the fixed list, never boot.sh output", () => {
  const secret = "SECRET /home/user token=abc TIMEOUT: FATAL: AVD";
  const cases: [string, object][] = [
    ["emulator_exited", { stdout: `emulator started\nEMULATOR DIED. Last log:\nTIMEOUT: ${secret}\n` }],
    ["emulator_exited", { stdout: "EMULATOR DIED while joining. Last log:\n" }],
    ["boot_timeout", { stdout: `TIMEOUT: no boot in 10 min. Last log:\n${secret}` }],
    ["boot_timeout", { killed: true, stdout: "" }],
    ["kvm_unavailable", { stdout: "FATAL: /dev/kvm missing on this codespace; KVM tier required\n" }],
    ["avd_missing", { stdout: "FATAL: AVD t missing. Run setup.sh first.\n" }],
    ["disk_full", { stdout: "FATAL: the codespace disk is too full for Android's data: 5000 MB free, 7630 MB needed\n" }],
    ["emulator_not_started", { stdout: "FATAL: another boot.sh did not start the emulator in 180 s\n" }],
    ["boot_failed", { stdout: secret, stderr: secret, message: secret }],
  ];
  for (const [code, error] of cases) assert.equal(bootFailure(error), code);
  for (const nothing of [undefined, null, new Error(secret)]) assert.equal(bootFailure(nothing), "boot_failed");
});

test("the failure lines are the ones that the boot scripts print", () => {
  const scripts = readFileSync("phone/scripts/boot.sh", "utf8") + readFileSync("phone/scripts/env.sh", "utf8");
  const printed = [...scripts.matchAll(/echo "((?:FATAL|TIMEOUT|EMULATOR DIED)[^"]*)"/g)].map(match => match[1]!.replace("$AVD_NAME", "t"));
  assert.ok(printed.length >= 9, `${printed.length} lines`);
  for (const line of printed) assert.notEqual(bootFailure({ stdout: line }), "boot_failed", line);
});

test("the reply gives the installed image, a phone that is not up and the boot note, in the old places and the new", () => {
  assert.deepEqual(reply({ image: { apiLevel: 34, playStore: true }, booted: false, device: { state: "booting" }, bootNote: "restarted" }), {
    ok: true, version: 124, key: "00ff00ff", scripts: SCRIPTS, capabilities: CAPABILITIES, play_store: true, api_level: 34, avd: "t", booted: false,
    image_version: 2, disk_free_mb: 20000, disk_total_mb: 31182, boot_note: "restarted", busy: { viewers: 0, links: 0, work: 0, idle_ms: 60_000 },
    device: { state: "booting" }, configuration: { play_store: true, api_level: 34 },
  });
});

test("the installed image comes from config.ini, and an unknown part stays out", () => {
  const image = (path: string) => installedImage(`hw.lcd.width=720\nimage.sysdir.1=${path}\ntag.id=x\n`);
  assert.deepEqual(image("system-images/android-36/google_apis/x86_64/"), { apiLevel: 36, playStore: false });
  assert.deepEqual(image("system-images/android-34/google_apis_playstore/x86_64/"), { apiLevel: 34, playStore: true });
  assert.deepEqual(image("system-images/android-36.1/google_apis/x86_64/"), { apiLevel: 36, playStore: false });
  assert.deepEqual(image("system-images/android-Baklava/google_apis/x86_64/"), { playStore: false });
  assert.deepEqual(installedImage("hw.lcd.width=720\n"), {});
  const unknown = reply({ image: {} });
  assert.ok(!("api_level" in unknown) && !("play_store" in unknown));
  assert.deepEqual(unknown.configuration, {});
});

test("old readers get the same answers from the new reply", async () => {
  const now = reply({ device: { state: "failed", reason: "emulator_exited" }, booted: false });
  assert.equal(runnerFit(now, 124, SCRIPTS), "current");
  assert.equal(keyMatches(now, "00ff00ff"), true);
  assert.equal(runnerFit(now, 124, "other"), "outdated");
  assert.equal(runnerFit(now, 123, SCRIPTS), "newer");
  assert.deepEqual(hostFields(now), { imageVersion: 2, diskFreeMb: 20000, diskTotalMb: 31182 });
  assert.equal(runnerIdle(now), true);
  for (const use of [{ viewers: 1 }, { links: 1 }, { work: 1 }, { idle_ms: 0 }]) {
    assert.equal(runnerIdle(reply({ busy: { viewers: 0, links: 0, work: 0, idle_ms: 60_000, ...use } })), false, JSON.stringify(use));
  }
  assert.deepEqual((await createRunnerCapabilities(async () => Response.json(now)).report(1, "p")).capabilities, [...CAPABILITIES]);
  // A reply from before this format: no device, no configuration, and before runner 17 no busy.
  const legacy = { ok: true, version: 16, scripts: SCRIPTS };
  assert.equal(runnerFit(legacy, 124, SCRIPTS), "outdated");
  assert.equal(runnerIdle(legacy), true);
  assert.deepEqual(hostFields(legacy), { imageVersion: null, diskFreeMb: null, diskTotalMb: null });
});

test("a caller without a key gets only numbers, booleans and known words", () => {
  const words = new Set(["00ff00ff", SCRIPTS, "t", "restarted", "ready", "booting", "failed", "stopping", "stopped", ...CAPABILITIES, ...DEVICE_FAILURES]);
  for (const reason of DEVICE_FAILURES) {
    JSON.stringify(reply({ device: { state: "failed", reason }, bootNote: "restarted" }), (key, value) => {
      if (typeof value === "string") assert.ok(words.has(value), `${key}: ${value}`);
      return value;
    });
  }
});

// The real script text of the setup, as the codespace gets it.
const script = setupScript();
const part = (name: string) => script.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}$`, "m"))?.[0] ?? assert.fail(name);
const wanted = { version: RUNNER_VERSION, scripts: script.match(/"scripts":"([a-f0-9]{16})"/)![1]! };
/** Runs the script's own version check and reason line on one reply. */
function setupReads(body: unknown) {
  const run = spawnSync("bash", ["--noprofile", "--norc", "-c", `curl() { printf '%s' "$BODY"; }; pgrep() { echo 1; }
${part("emuly_current")}
${part("emuly_reason")}
if emuly_current; then echo current; else echo replace; fi; emuly_reason x`], { encoding: "utf8", env: { ...process.env, BODY: JSON.stringify(body) } });
  const [current, reason] = run.stdout.trim().split("\n");
  return { current, health: reason?.match(/health=\[(.*?)\] want/)?.[1]?.trim() };
}

test("the setup script's grep reads the right version and scripts from every reply", () => {
  const fields = `"version":${wanted.version} "scripts":"${wanted.scripts}"`;
  const devices = [{}, { state: "ready" }, { state: "failed", reason: "emulator_exited" }] as const;
  for (const device of devices) assert.deepEqual(setupReads(reply({ ...wanted, device })), { current: "current", health: fields }, JSON.stringify(device));
  assert.equal(setupReads(reply({ ...wanted, version: wanted.version - 1 })).current, "replace");
  assert.equal(setupReads(reply({ ...wanted, version: Math.floor(wanted.version / 10) })).current, "replace", "a shorter number is another version");
  assert.equal(setupReads(reply({ ...wanted, scripts: "f".repeat(16) })).current, "replace");
  assert.equal(setupReads(reply({ ...wanted, version: wanted.version + 1, scripts: "f".repeat(16) })).current, "current", "a newer runner stays");
  // A runner from before this format, as version 124 sent it.
  const { device, configuration, ...legacy } = reply(wanted);
  assert.ok(device && configuration);
  assert.deepEqual(setupReads(legacy), { current: "current", health: fields });
  assert.equal(setupReads(reply({ ...wanted, scripts: "0".repeat(16) })).current, "replace");
  // No nested key may have these names: grep would read it as the runner's.
  const nested = (value: unknown): string[] => value && typeof value === "object" ? Object.entries(value).flatMap(([key, inner]) => [key, ...nested(inner)]) : [];
  const keys = nested(reply({ device: { state: "failed", reason: "boot_failed" }, bootNote: "restarted" }));
  for (const name of ["version", "scripts"]) assert.equal(keys.filter(key => key === name).length, 1, name);
});
