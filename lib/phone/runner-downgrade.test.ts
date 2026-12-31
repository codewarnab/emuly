import { afterEach, suite, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClient } from "../data/async-database.ts";
import { migrateForTest } from "../data/test-database.ts";
import { runnerKeyFingerprint, runnerSecret } from "./direct-ticket.ts";
import { createPhoneSetup, RUNNER_VERSION } from "./phone-setup.ts";
import type { PhoneChoices } from "./runner-compatibility.ts";
import { createRunnerUpdater, type RunnerHealth } from "./runner-update.ts";
import { createRunnerUpgrade } from "./runner-upgrade.ts";
import { setupHome } from "./setup-shell-harness.ts";

// This server is the older one: the phone got its files from a server with a higher RUNNER_VERSION.
// The real setup script runs in a temporary home (setup-shell-harness.ts).
process.env.EMULY_TOKEN_KEY ??= Buffer.alloc(32, 7).toString("base64");
// A secret in the shell would change the expected runner key.
delete process.env.EMULY_DIRECT_SECRET;
const SPACE = "space-a";
const STANDARD: PhoneChoices = { preset: "generic", playStore: false, androidVersion: 16 };
const NEWER = RUNNER_VERSION + 1;
const contracts = (version: number) => ({ "runner/contracts.mjs":
  readFileSync("phone/runner/contracts.mjs", "utf8").replace(`const RUNNER_VERSION = ${RUNNER_VERSION};`, `const RUNNER_VERSION = ${version};`) });

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; delete process.env.EMULY_DIRECT_SECRET; });

/** A phone with a finished setup of this version, and the older server's three ways to reach it. */
async function installed(t: TestContext, version: number, runs = true) {
  const phone = setupHome(t);
  phone.unpack(contracts(version));
  phone.write("emuly/.scripts-version", "files-of-that-one");
  phone.write("emuly/.setup-done");
  if (runs) {
    await phone.autostart();
    await phone.waitForFile("health");
    await phone.waitForEnd();
  }
  globalThis.fetch = async () => {
    if (!phone.exists("health")) throw new Error("ECONNREFUSED");
    return Response.json(JSON.parse(phone.read("health")));
  };
  let ssh = 0;
  const setup = createPhoneSetup({ token: async () => "token", openPort: async () => ({ url: "http://127.0.0.1:9", close: () => {} }) as never,
    exec: async ({ stdin }) => { ssh++; const output = await phone.run(String(stdin)); return { output, code: /EMULY_(READY|WORKING|UNKNOWN)/.test(output) ? 0 : 1 }; } });
  return { phone, setup, ssh: () => ssh,
    /** A phone start: the check without SSH, then setup over SSH (performSetup in phone-mutations.ts). */
    start: async (choices: PhoneChoices | null = STANDARD) => await setup.quickCheck(1, SPACE, choices, 1, async () => {}) ? "ready" : (await setup(1, SPACE, choices)).state,
    files: () => [phone.read("emuly/runner/contracts.mjs").match(/RUNNER_VERSION = (\d+)/)?.[1], phone.read("emuly/.scripts-version").trim()],
    runner: () => JSON.parse(phone.read("health") || "{}").version };
}

suite("an older server and the runner of a newer one", { skip: process.platform !== "linux" && "needs setsid and /proc", concurrency: false, timeout: 300_000 }, () => {
  const kept = [String(NEWER), "files-of-that-one"];

  test("a start, the Apps update and the automatic update keep a newer runner", { timeout: 60_000 }, async t => {
    const { phone, setup, start, files, runner, ssh } = await installed(t, NEWER);
    const before = phone.calls();
    assert.equal(await start(), "ready");
    assert.equal(ssh(), 0, "no SSH for a newer runner with the right key");

    const upgrade = createRunnerUpgrade({ phone: async () => ({ codespace_name: SPACE }), setup, lease: (_id, work) => work(), changed: () => {}, ready: () => {} });
    assert.deepEqual(await upgrade(1, "phone-a"), { status: "ready" });

    const database = createClient({ url: ":memory:" });
    await migrateForTest(database);
    await database.executeMultiple(`INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at) VALUES (1, 11, 'a', X'00', 'codespace', '2026-01-01', '2026-01-01');
      INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state, android_state, created_at, idle_timeout_min) VALUES ('phone-a', 1, '${SPACE}', 'r', 'm', 'running', 'ready', '2026-11-01', 30)`);
    const updater = createRunnerUpdater({ database, version: RUNNER_VERSION, scripts: () => "mine", log: () => {}, androidIdleMs: async () => null,
      health: async () => JSON.parse(phone.read("health")) as RunnerHealth, install: ({ choices }) => setup(1, SPACE, choices), withUserLease: (_user, work) => work() });
    assert.deepEqual([...await updater.pass()], [["phone-a", "newer"]]);
    database.close();

    assert.deepEqual([files(), runner(), phone.calls()], [kept, NEWER, before], "nothing was written or started");
  });

  test("a rotated key is written, and the newer runner and its files stay", { timeout: 60_000 }, async t => {
    const { phone, start, files, runner, ssh } = await installed(t, NEWER);
    const before = phone.calls();
    process.env.EMULY_DIRECT_SECRET = "s".repeat(32);
    assert.equal(await start(), "ready");
    assert.equal(ssh(), 1);
    assert.equal(runnerKeyFingerprint(phone.read("emuly/.runner-key")), runnerKeyFingerprint(runnerSecret(SPACE)));
    assert.deepEqual([files(), runner(), phone.calls()], [kept, NEWER, before]);
  });

  test("a newer runner that does not answer is started again from its own files", { timeout: 60_000 }, async t => {
    const { phone, start, files, runner } = await installed(t, NEWER, false);
    assert.equal(await start(), "ready");
    assert.deepEqual([files(), runner(), phone.calls().map(call => call.split(" ")[0])], [kept, NEWER, ["runner", "setup"]]);
  });

  test("when the newer files cannot start, the start fails, says so and still writes nothing over them", { timeout: 60_000 }, async t => {
    const { phone, setup, files } = await installed(t, NEWER, false);
    phone.write("emuly/run.sh", 'echo try >> "$HOME/calls"; touch .failed\n');
    for (const tries of [1, 2]) {
      const { state, reason } = await setup(1, SPACE, STANDARD);
      assert.deepEqual([state, reason, files(), phone.calls().length], ["failed", "newer_files", kept, tries], "each try starts the files again");
    }
  });

  test("a newer setup that finishes while this server waits for it is kept too", { timeout: 60_000 }, async t => {
    const { phone, setup, files } = await installed(t, NEWER, false);
    phone.remove("emuly/.setup-done");
    phone.write("emuly/run.sh", "/usr/bin/sleep 0.5; touch .setup-done\n");
    await phone.launch();
    const { state, reason } = await setup(1, SPACE, STANDARD);
    assert.deepEqual([state, reason, files()], ["failed", "newer_files", kept], "its runner never answers here");
  });

  test("a newer setup that stopped half way does not count: this server installs its own files", { timeout: 60_000 }, async t => {
    const { phone, start, files, runner } = await installed(t, NEWER, false);
    phone.remove("emuly/.setup-done");
    assert.equal(await start(), "ready");
    assert.deepEqual([files()[0], runner()], [String(RUNNER_VERSION), RUNNER_VERSION]);
  });

  test("unknown choices: a runner of this version is used, an older one stays as it is", { timeout: 60_000 }, async t => {
    const same = await installed(t, RUNNER_VERSION, false);
    assert.equal(await same.start(null), "ready");
    assert.deepEqual([same.files(), same.runner()], [[String(RUNNER_VERSION), "files-of-that-one"], RUNNER_VERSION]);

    const empty = setupHome(t);
    const setup = createPhoneSetup({ token: async () => "token", exec: async ({ stdin }) => ({ output: await empty.run(String(stdin)), code: 0 }) });
    assert.equal((await setup(1, SPACE, null)).reason, "unknown_choices");
    assert.deepEqual([empty.calls(), empty.exists("emuly/run.sh"), empty.exists("emuly/device.env")], [[], false, false], "a first start installs nothing");

    const older = await installed(t, RUNNER_VERSION - 1);
    const before = older.phone.calls();
    assert.equal(await older.start(null), "working", "not a failure: a server that knows the choices can still install");
    assert.deepEqual([older.files()[0], older.runner(), older.phone.calls()], [String(RUNNER_VERSION - 1), RUNNER_VERSION - 1, before]);
  });
});
