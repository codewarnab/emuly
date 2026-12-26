import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

// The setup dependency uses TypeScript parameter properties, so this process needs transformation.
// Node 26 transforms types by default and dropped the flag; older releases need it.
const transform = execFileSync(process.execPath, ["--help"], { encoding: "utf8" }).includes("--experimental-transform-types")
  ? ["--experimental-transform-types"] : [];

function generatedScript() {
  return execFileSync(process.execPath, ["--conditions=react-server", ...transform,
    "--input-type=module", "--eval", `
      const { setupScript } = await import(process.argv[1]);
      process.stdout.write(setupScript());
    `, pathToFileURL(resolve("lib/phone/phone-setup.ts")).href], {
    encoding: "utf8", timeout: 10_000, maxBuffer: 2 * 1024 * 1024,
  });
}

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
      const { createApps, MAX_APK, CHUNK_SIZE } = await import("./runner/apps.mjs");
      console.log(JSON.stringify({ createApps: typeof createApps, MAX_APK, CHUNK_SIZE }));
    `], { cwd: root, encoding: "utf8", timeout: 10_000 });
    assert.deepEqual(JSON.parse(output), { createApps: "function", MAX_APK: 1024 * 1024 * 1024, CHUNK_SIZE: 4 * 1024 * 1024 });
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
  const without = scriptWithRunnerKey();
  assert.ok(without.includes("rm -f .runner-key"));
  assert.ok(!without.includes(".runner-key.next"));
});
