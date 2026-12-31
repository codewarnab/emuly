import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createPhoneSetup, RUNNER_VERSION } from "./phone-setup.ts";
import { scriptsVersion } from "./phone-setup-files.ts";
import { imageConflict, keyMatches, runnerFit, savedChoices, type PhoneChoices } from "./runner-compatibility.ts";
import { runnerKeyFingerprint, runnerSecret } from "./direct-ticket.ts";
import { createRunnerUpgrade } from "./runner-upgrade.ts";

process.env.EMULY_TOKEN_KEY ??= Buffer.alloc(32, 7).toString("base64");
// A secret in the shell would change the expected runner key.
delete process.env.EMULY_DIRECT_SECRET;
const SPACE = "space-a";
const STANDARD: PhoneChoices = { preset: "generic", playStore: false, androidVersion: 16 };

test("saved choices: legacy rows are standard generic phones, and a value of a newer deploy is unknown", () => {
  assert.deepEqual(savedChoices({}), STANDARD);
  assert.deepEqual(savedChoices({ device_preset: null, play_store: null }), STANDARD);
  assert.deepEqual(savedChoices({ device_preset: "pixel_9", play_store: 1 }), { preset: "pixel_9", playStore: true, androidVersion: 16 });
  assert.deepEqual(savedChoices({ android_version: 13 }), { ...STANDARD, androidVersion: 13 });
  for (const row of [{ device_preset: "pixel_12" }, { device_preset: "" }, { device_preset: "generic", play_store: 2 }, { android_version: 18 }]) assert.equal(savedChoices(row), null);
});

test("runner fit: a higher version is newer, whatever it says about its files", () => {
  const fit = (health: object | null, scripts: string | null = "mine") => runnerFit(health, 17, scripts);
  assert.equal(fit({ ok: true, version: 17, scripts: "mine" }), "current");
  assert.equal(fit({ ok: true, version: 17, scripts: "old" }), "outdated");
  assert.equal(fit({ ok: true, version: 17 }), "outdated", "a reply without scripts");
  assert.equal(fit({ ok: true, version: 16, scripts: "mine" }), "outdated");
  assert.equal(fit({ ok: true }), "outdated", "a legacy reply without a version");
  assert.equal(fit({ ok: true, version: 18 }), "newer");
  assert.equal(fit({ ok: true, version: 17, scripts: "old" }, null), "current", "unknown choices: only the version counts");
  assert.equal(fit({ ok: true, version: 16 }, null), "outdated");
  assert.equal(fit(null), "none");
  assert.equal(fit({ version: 17, scripts: "mine" }), "none");
});

test("the key and the Android image are compared only with what the runner reports", () => {
  assert.deepEqual([keyMatches({ key: "a" }, "a"), keyMatches({ key: "b" }, "a"), keyMatches({}, "a"), keyMatches({}, null), keyMatches({ key: "b" }, undefined)],
    [true, false, false, true, true]);
  const play = { ...STANDARD, playStore: true };
  assert.deepEqual([imageConflict({ play_store: true }, STANDARD), imageConflict({ play_store: false }, play), imageConflict({ play_store: true }, play), imageConflict({}, play)],
    [true, true, false, false]);
  const old = { ...STANDARD, androidVersion: 13 };
  assert.deepEqual([imageConflict({ api_level: 33 }, old), imageConflict({ api_level: 36 }, old), imageConflict({ api_level: 36 }, STANDARD), imageConflict({}, old)],
    [false, true, false, false]);
});

const realFetch = globalThis.fetch;
const realWarn = console.warn;
afterEach(() => { globalThis.fetch = realFetch; console.warn = realWarn; delete process.env.EMULY_DIRECT_SECRET; });

/** One wake check. The runner answers with `replies` in order, and the last one again and again. Null: no answer. */
async function wake(choices: PhoneChoices | null, ...replies: (object | null)[]) {
  let asks = 0; let ssh = 0;
  const warnings: string[] = [];
  console.warn = (line: string) => { warnings.push(line); };
  globalThis.fetch = async () => {
    const reply = replies[Math.min(asks++, replies.length - 1)];
    if (!reply) throw new Error("ECONNREFUSED");
    return Response.json(reply);
  };
  const setup = createPhoneSetup({ token: async () => "token", exec: async () => { ssh++; return { output: "", code: 0 }; },
    openPort: async () => ({ url: "http://127.0.0.1:9", close: () => {} }) as never });
  return { usable: await setup.quickCheck(1, SPACE, choices, 20_000, async () => {}), asks, ssh, warnings };
}

test("wake: a matching runner is used after one question and no SSH", async () => {
  for (const choices of [STANDARD, { ...STANDARD, preset: "pixel_9", playStore: true }]) {
    const health = { ok: true, version: RUNNER_VERSION, scripts: scriptsVersion(choices.playStore ? "playStore" : "standard"), play_store: choices.playStore };
    assert.deepEqual(await wake(choices, health), { usable: true, asks: 1, ssh: 0, warnings: [] });
  }
});

test("wake: a confirmed mismatch goes to SSH at the first answer; no answer is asked again", async () => {
  const health = { ok: true, version: RUNNER_VERSION, scripts: scriptsVersion("standard"), play_store: false };
  const result = async (...replies: (object | null)[]) => { const { usable, asks } = await wake(STANDARD, ...replies); return [usable, asks]; };
  assert.deepEqual(await result({ ...health, scripts: "0000000000000000" }), [false, 1], "same version, stale scripts");
  assert.deepEqual(await result({ ok: true, version: RUNNER_VERSION }), [false, 1], "no scripts in the reply");
  assert.deepEqual(await result({ ok: true }), [false, 1], "a legacy reply");
  assert.deepEqual(await result(null, null, health), [true, 3], "a network failure proves nothing");
  assert.deepEqual(await result({ ...health, version: RUNNER_VERSION + 1, scripts: "newer" }), [true, 1], "a newer runner");
});

test("wake: a rotated key goes to SSH, which writes the new key, also on a newer runner", async () => {
  process.env.EMULY_DIRECT_SECRET = "s".repeat(32);
  const key = runnerKeyFingerprint(runnerSecret(SPACE));
  const health = { ok: true, version: RUNNER_VERSION + 1, scripts: "newer" };
  assert.equal((await wake(STANDARD, { ...health, key })).usable, true);
  assert.equal((await wake(STANDARD, { ...health, key: "00000000" })).usable, false);
  assert.equal((await wake(STANDARD, health)).usable, false, "no key in the reply");
});

test("wake: unknown choices use a runner of this version or newer; another Android image is used and logged", async () => {
  assert.equal((await wake(null, { ok: true, version: RUNNER_VERSION, scripts: "other" })).usable, true);
  assert.equal((await wake(null, { ok: true, version: RUNNER_VERSION - 1 })).usable, false);
  const other = await wake(STANDARD, { ok: true, version: RUNNER_VERSION + 1, play_store: true });
  assert.equal(other.usable, true);
  assert.match(other.warnings.join(), /another Android image/);
});

test("setup blames newer files only when the script reports that they failed", async () => {
  const reason = async (output: string) => (await createPhoneSetup({ token: async () => "token", exec: async () => ({ output, code: 1 }) })(1, SPACE, STANDARD)).reason;
  assert.equal(await reason("EMULY_NEWER\nEMULY_FAILED\n"), "newer_files");
  assert.equal(await reason("EMULY_NEWER\n"), undefined, "the connection broke");
});

test("the Apps update writes the saved screen and Android image, and nothing for unknown choices", async () => {
  const run = async (row: object) => {
    let script = "";
    const setup = createPhoneSetup({ token: async () => "token", exec: async ({ stdin }) => { script = String(stdin); return { output: "EMULY_READY\n", code: 0 }; } });
    const upgrade = createRunnerUpgrade({ phone: async () => ({ codespace_name: SPACE, ...row }), setup, lease: (_id, work) => work(), changed: () => {}, ready: () => {} });
    assert.deepEqual(await upgrade(1, "phone-a"), { status: "ready" });
    const env = script.match(/echo '([A-Za-z0-9+/=]+)' \| base64 -d > "device\.env"/)?.[1];
    return env && Buffer.from(env, "base64").toString("utf8");
  };
  assert.match(await run({ device_preset: "pixel_9", play_store: 1 }) ?? "", /google_apis_playstore;x86_64'\nEMULY_PRESET=pixel_9\n/);
  assert.match(await run({ device_preset: "generic", play_store: 0 }) ?? "", /google_apis;x86_64'\nEMULY_PRESET=generic\n/);
  assert.match(await run({ android_version: 13 }) ?? "", /android-33;google_apis;x86_64/);
  assert.equal(await run({ device_preset: "pixel_12" }), undefined);

  const refused = createRunnerUpgrade({ phone: async () => ({ codespace_name: SPACE, device_preset: "pixel_12" }), setup: async () => ({ state: "working", reason: "unknown_choices" }),
    lease: (_id, work) => work(), changed: () => {}, ready: () => {} });
  await assert.rejects(refused(1, "phone-a"), { status: 409, code: "not_available" });
});
