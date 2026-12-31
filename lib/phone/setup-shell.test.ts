import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { PHONE_IMAGES } from "../shared/phone-images.ts";
import { setupHome } from "./setup-shell-harness.ts";

// These tests run the real setup script and launch scripts in a temporary home. setup-shell-harness.ts says what is a stub.
// The timeouts are their own, because `pnpm test` stops a test after 5 s. Two tests at a time keep the file under 15 s on 2 cores.
const onLinux = { skip: process.platform !== "linux" && "needs setsid and /proc", concurrency: 2, timeout: 300_000 };
const timeout = 60_000;
const FAILING = { "scripts/setup.sh": "exit 1\n" };
type Phone = ReturnType<typeof setupHome>;

/** A server check that finishes setup. */
async function finishSetup(phone: Phone) {
  assert.equal(await phone.check(), "READY");
  await phone.waitForEnd();
  assert.ok(phone.exists("emuly/.setup-done"), "setup is complete");
}

async function assertAutostartLaunchesNothing(phone: Phone) {
  const state = () => ({ calls: phone.calls(), pid: phone.read("emuly/.pid"), processes: phone.processes() });
  const before = state();
  await phone.autostart();
  assert.deepEqual(state(), before, "autostart launched nothing");
}

suite("setup shell scripts", onLinux, () => {
  test("a retry finishes when another program has the number in .pid", {
    timeout, todo: "issue #125, Q1: the check waits for this program and never uploads",
  }, async t => {
    const phone = setupHome(t);
    await phone.interrupt("setup.sh");
    await phone.reusePid();
    await finishSetup(phone);
  });

  for (const configuration of ["standard", "playStore"] as const) {
    const { image } = PHONE_IMAGES[configuration];
    const install = [`setup ${image}`, `runner ${image}`];
    // On a wake, run.sh starts the runner first.
    const wake = [`runner ${image}`, `setup ${image}`];

    test(`${configuration}: a cold start leaves the installation to the server`, { timeout }, async t => {
      const phone = setupHome(t, configuration);
      await assertAutostartLaunchesNothing(phone);
      // The files alone are not a finished setup.
      phone.unpack();
      await assertAutostartLaunchesNothing(phone);
      await finishSetup(phone);
      assert.deepEqual(phone.calls(), install);
    });

    test(`${configuration}: a warm start launches the saved configuration one time, also during a server check`, { timeout }, async t => {
      const phone = setupHome(t, configuration);
      await finishSetup(phone);
      phone.stop();
      // After a stop, the number in the old .pid can belong to another program.
      await phone.reusePid();
      phone.hold("runner");
      phone.write("asks");
      await phone.autostart();
      assert.ok(phone.hasOwnSession(), "run.sh lives on after postStartCommand");
      await phone.autostart();
      const check = phone.check();
      // More asks than before the wait loop, so the check now waits for the run.sh of autostart.
      await phone.waitForAsks("bash --noprofile --norc -s", 5);
      phone.release("runner");
      assert.equal(await check, "READY");
      await phone.waitForEnd();
      assert.deepEqual(phone.calls(), [...install, ...wake]);
      assert.ok(phone.exists("emuly/.setup-done"), "the next start is warm too");
    });

    // The upload case is an update of a finished setup, and the others are a first install.
    for (const step of ["upload", "setup.sh", "runner start"] as const) {
      test(`${configuration}: after a stop during ${step}, autostart launches nothing and a retry finishes`, { timeout }, async t => {
        const phone = setupHome(t, configuration);
        if (step === "upload") {
          phone.unpack();
          phone.write("emuly/.setup-done");
        }
        await phone.interrupt(step);
        const interrupted = phone.calls();
        await assertAutostartLaunchesNothing(phone);
        await finishSetup(phone);
        assert.deepEqual(phone.calls(), [...interrupted, ...install]);
      });
    }
  }

  test("a retry runs setup again when an older run.sh failed after the report", { timeout }, async t => {
    const phone = setupHome(t);
    // A wake after a deploy: autostart.sh starts the older run.sh, which still waits for Android when the server comes.
    // The braces make bash read it whole, because the server writes its own run.sh over this file.
    phone.unpack({ "run.sh": '{ touch "$HOME/old-started"; for _ in $(seq 600); do [ ! -f "$HOME/android-booted" ] || break; sleep 0.05; done; touch "$HOME/emuly/.failed"; exit; }\n' });
    phone.write("health", '{"ok":true,"version":1,"scripts":"old","play_store":false}\n');
    phone.write("emuly/.setup-done");
    await phone.autostart();
    await phone.waitForFile("old-started");
    assert.equal(await phone.check(FAILING), "FAILED");
    assert.ok(!phone.exists("health"), "the old runner was stopped");

    phone.write("android-booted");
    await phone.waitForFile("emuly/.failed");
    assert.equal(await phone.check(), "READY", "the retry ran setup and did not report the old failure");
  });

  test("a setup failure that nobody read yet is reported one time", { timeout }, async t => {
    const phone = setupHome(t);
    // Setup failed between two checks, or after a check that lost its connection.
    phone.unpack(FAILING);
    await phone.launch();
    await phone.waitForFile("emuly/.failed");
    assert.equal(await phone.check(), "FAILED");
    assert.equal(await phone.check(), "READY");
  });

  test("a setup that dies without a word is a failure in the same check, not working", { timeout }, async t => {
    const phone = setupHome(t);
    assert.equal(await phone.ask({ "run.sh": "/usr/bin/sleep 0.5\n" }), "FAILED");
  });

  test("a check during a running setup does not start a second one", { timeout }, async t => {
    const phone = setupHome(t);
    phone.unpack();
    phone.hold("setup");
    await phone.launch();
    const check = phone.check();
    await phone.waitForAsks("bash --noprofile --norc -s", 5);
    phone.release("setup");
    assert.equal(await check, "READY");
    await phone.waitForEnd();
    assert.equal(phone.calls().length, 2, "one setup and one runner");
  });
});
