import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { RUNNER_VERSION } from "../../phone/runner/contracts.mjs";

// The setup dependency uses TypeScript parameter properties, so this process needs transformation.
// Node 26 transforms types by default and dropped the flag; older releases need it.
const transform = execFileSync(process.execPath, ["--help"], { encoding: "utf8" }).includes("--experimental-transform-types")
  ? ["--experimental-transform-types"] : [];

let keyless: string | undefined;
/** The script without a runner key. The tests only read it, so one process makes it for all of them. */
const generatedScript = () => keyless ??= scriptWithRunnerKey();

test("the setup check reports ready, working or failed from the EMULY_* markers the script prints", () => {
  const result = execFileSync(process.execPath, ["--conditions=react-server", ...transform,
    "--input-type=module", "--eval", `
      const { createPhoneSetup } = await import(process.argv[1]);
      const run = (output, code = 0) => createPhoneSetup({ token: async () => "token", exec: async () => ({ output, code }) })(1, "space-a");
      process.stdout.write(JSON.stringify([
        (await run("EMULY_READY\\n")).state,
        (await run("EMULY_WORKING\\n")).state,
        (await run("EMULY_FAILED\\n", 1)).state,
        (await run("EMULY_READY\\n", 1)).state,
        (await run("nothing useful\\n")).state,
      ]));
    `, pathToFileURL(resolve("lib/phone/phone-setup.ts")).href], { encoding: "utf8", timeout: 10_000,
    env: { ...process.env, EMULY_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64") } });
  assert.deepEqual(JSON.parse(result), ["ready", "working", "failed", "failed", "failed"]);
});

test("setup packages an Apps runner that loads with plain Node outside the repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "emuly-package-"));
  try {
    // Decode the actual upload payload without executing its shell commands.
    const script = generatedScript();
    for (const [, body, name] of script.matchAll(/echo '([A-Za-z0-9+/=]+)' \| base64 -d > "([^"]+)"/g)) {
      const target = resolve(root, name);
      assert.ok(target.startsWith(root + sep));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(body, "base64"));
    }
    const output = execFileSync(process.execPath, ["--input-type=module", "--eval", `
      const { createApps } = await import("./runner/apps.mjs");
      console.log(typeof createApps);
    `], { cwd: root, encoding: "utf8", timeout: 10_000 });
    assert.equal(output.trim(), "function");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a runner with old files is replaced even when its version number did not change", () => {
  const script = generatedScript();
  const hash = script.match(/echo '([a-f0-9]{16})' > \.scripts-version/)?.[1];
  assert.ok(hash, "setup uploads a scripts version");
  // quickCheck compares the runner's /health "scripts" value with this hash.
  assert.ok(script.includes(`grep -q '"scripts":"${hash}"'`));
});

test("the quick check skips SSH only for a runner with this server's scripts", () => {
  const result = execFileSync(process.execPath, ["--conditions=react-server", ...transform,
    "--input-type=module", "--eval", `
      const { createPhoneSetup, scriptsVersion, RUNNER_VERSION } = await import(process.argv[1]);
      const seen = { opened: 0, closed: 0 };
      const setup = createPhoneSetup({ token: async () => "token", openPort: async (secret, name) => {
        if (secret !== "token" || name !== "space-a") throw new Error("bad open");
        if (++seen.opened === 1) throw new Error("no tunnel yet");
        return { url: "http://127.0.0.1:9", close: () => { seen.closed++; } };
      } });
      const reply = body => async (url, init) => {
        if (url !== "https://space-a-8790.app.github.dev/health" || init.headers["X-Github-Token"] !== "token") throw new Error("bad request");
        return Response.json(body);
      };
      const current = { ok: true, version: RUNNER_VERSION, scripts: scriptsVersion() };
      // A wake asks through the private bridge, so no GitHub token leaves with the request.
      const bridge = body => async (url, init) => {
        if (url !== "http://127.0.0.1:9/health" || init.headers["X-Github-Token"]) throw new Error("bad bridge request");
        return Response.json(body);
      };
      let asks = 0;
      const late = body => { asks = 0; return async (url, init) => { if (++asks < 3) throw new Error("ECONNREFUSED"); return bridge(body)(url, init); }; };
      const check = (name, wait, fetcher, pause) => { globalThis.fetch = fetcher; return setup.quickCheck(1, name, wait, pause); };
      process.stdout.write(JSON.stringify([
        await check("space-a", 0, reply(current)),
        await check("space-a", 0, reply({ ...current, scripts: "0000000000000000" })),
        await check("space-a", 0, reply({ ok: true, version: RUNNER_VERSION })),
        await check("space-a", 0, async () => { throw new Error("offline"); }),
        await check("bad name/..", 0, reply(current)),
        // A wake asks again until the autostarted runner answers; a create asks once.
        await check("space-a", 20_000, late(current), async () => {}),
        await check("space-a", 0, async () => new Response("", { status: 404 }), async () => {}),
        // An old runner sends the wake to SSH at the first answer, with no more asks.
        await check("space-a", 20_000, late({ ...current, scripts: "0000000000000000" }), async () => {}),
        asks, seen.closed,
      ]));
    `, pathToFileURL(resolve("lib/phone/phone-setup.ts")).href], { encoding: "utf8", timeout: 10_000 });
  assert.deepEqual(JSON.parse(result), [true, false, false, false, false, true, false, false, 3, 2]);
});

function scriptWithRunnerKey(runnerKey?: string) {
  return execFileSync(process.execPath, ["--conditions=react-server", ...transform,
    "--input-type=module", "--eval", `
      const { setupScript } = await import(process.argv[1]);
      process.stdout.write(setupScript(0, undefined, undefined, undefined, process.argv[2] || undefined));
    `, pathToFileURL(resolve("lib/phone/phone-setup.ts")).href, runnerKey ?? ""], {
    encoding: "utf8", timeout: 10_000, maxBuffer: 2 * 1024 * 1024,
  });
}

test("setup writes .runner-key with umask 077 when given a key and removes it otherwise", () => {
  const key = "c".repeat(64);
  const withKey = scriptWithRunnerKey(key);
  const encoded = Buffer.from(key).toString("base64");
  assert.ok(withKey.includes(`(umask 077 && echo '${encoded}' | base64 -d > .runner-key.next && mv -f .runner-key.next .runner-key)`));
  assert.ok(!withKey.includes("rm -f .runner-key"));
  assert.ok(!withKey.includes(key), "the key is never in plain text");
  const without = generatedScript();
  assert.ok(without.includes("rm -f .runner-key"));
  assert.ok(!without.includes(".runner-key.next"));
});

// These tests run the real setup script and launch scripts, with a stub run.sh. setsid and /proc need Linux.
const onLinux = { skip: process.platform !== "linux" && "needs setsid and /proc", timeout: 60_000 };
const FAILING_RUN = 'touch "$HOME/emuly/.failed"\n';

/** A temporary codespace home. The runner's /health is the file `health`: no file means that no runner answers. */
async function setupHome() {
  const home = await mkdtemp(join(tmpdir(), "emuly-setup-"));
  const write = (file: string, body = "", mode = 0o644) => writeFile(join(home, file), body, { mode });
  const shell = (input: string) => spawnSync("bash", ["--noprofile", "--norc", "-s"],
    { input, encoding: "utf8", timeout: 20_000, env: { ...process.env, HOME: home } }).stdout;
  await mkdir(join(home, ".local/bin"), { recursive: true });
  await cp(resolve("phone/scripts"), join(home, "emuly/scripts"), { recursive: true });
  await write(".local/bin/curl", '#!/bin/bash\ncat "$HOME/health" 2>/dev/null || exit 7\n', 0o755);
  await write(".local/bin/pkill", '#!/bin/bash\nrm -f "$HOME/health"\n', 0o755);
  const hash = generatedScript().match(/echo '([a-f0-9]{16})' > \.scripts-version/)?.[1];
  return {
    write, shell,
    /** A run.sh whose runner is the current one. It stays until the home is removed, so the check that starts it sees "ready". */
    readyRun: `{ echo '{"version":${RUNNER_VERSION},"scripts":"${hash}"}' > "$HOME/health"; while [ -d "$HOME" ]; do sleep 0.05; done; exit; }\n`,
    /** One server check with this run.sh. */
    check: (run: string) => {
      const script = generatedScript().replace(/echo '[A-Za-z0-9+/=]+'( \| base64 -d > "run\.sh")/,
        (_, rest) => `echo '${Buffer.from(run).toString("base64")}'${rest}`);
      return shell(script).match(/^EMULY_(READY|WORKING|FAILED)$/m)?.[1];
    },
    waitForFile: async (file: string) => {
      for (const end = Date.now() + 10_000; !existsSync(join(home, file)) && Date.now() < end;) await new Promise(next => setTimeout(next, 25));
      assert.ok(existsSync(join(home, file)), `${file} appeared`);
    },
    remove: () => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  };
}

test("a retry runs setup again when an older run.sh failed after the report", onLinux, async () => {
  const phone = await setupHome();
  try {
    // A wake after a deploy: autostart.sh starts the older run.sh, which still waits for Android when the server comes.
    // The braces make bash read it whole, because the server writes its own run.sh over this file.
    await phone.write("health", '{"version":1,"scripts":"old"}');
    await phone.write("emuly/.setup-done");
    await phone.write("emuly/run.sh", '{ touch "$HOME/old-started"; until [ -f "$HOME/android-booted" ]; do [ -d "$HOME" ] || exit; sleep 0.05; done; touch "$HOME/emuly/.failed"; exit; }\n');
    phone.shell('bash "$HOME/emuly/scripts/autostart.sh"');
    await phone.waitForFile("old-started");
    // The first check says "working" when run.sh ends before the check looks at it.
    const first = phone.check(FAILING_RUN);
    assert.equal(first === "WORKING" ? phone.check(FAILING_RUN) : first, "FAILED");

    await phone.write("android-booted");
    await phone.waitForFile("emuly/.failed");
    assert.equal(phone.check(phone.readyRun), "READY", "the retry ran setup and did not report the old failure");
  } finally { await phone.remove(); }
});

test("a setup failure that nobody read yet is reported one time", onLinux, async () => {
  const phone = await setupHome();
  try {
    // Setup failed between two checks, or after a check that lost its connection.
    await phone.write("emuly/run.sh", FAILING_RUN);
    phone.shell('cd "$HOME/emuly" && source scripts/launch-setup.sh');
    await phone.waitForFile("emuly/.failed");
    assert.equal(phone.check(phone.readyRun), "FAILED");
    assert.equal(phone.check(phone.readyRun), "READY");
  } finally { await phone.remove(); }
});

test("a check during a running setup does not start a second one", onLinux, async () => {
  const phone = await setupHome();
  try {
    const run = 'echo run >> "$HOME/launches"\n';
    await phone.write("emuly/run.sh", `{ ${run.trim()}; sleep 2; }; ${phone.readyRun}`);
    phone.shell('cd "$HOME/emuly" && source scripts/launch-setup.sh');
    await phone.waitForFile("launches");
    assert.equal(phone.check(run + phone.readyRun), "READY");
    assert.equal(phone.shell('cat "$HOME/launches"'), "run\n", "one launch");
  } finally { await phone.remove(); }
});
