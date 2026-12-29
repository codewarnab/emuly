import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("install preserves flags through chunks and every single APK fallback", () => {
  const dir = mkdtempSync(join(tmpdir(), "install-flags-"));
  try {
    const apk = join(dir, "app.apk"), preload = join(dir, "server.cjs");
    writeFileSync(apk, "");
    writeFileSync(preload, `
      const mode = process.env.SCENARIO;
      global.fetch = async (url, init) => {
        const path = new URL(url).pathname;
        if (path.endsWith("/apps/update") && init.method === "POST") return Response.json({status:"ready"});
        if (path.endsWith("/adb/upload")) {
          if (mode === "unavailable") return Response.json({error:"direct_upload_unavailable"}, {status:503});
          return Response.json({url:"https://phone.example/put",headers:{}});
        }
        if (path === "/put") {
          if (mode === "413") return new Response("too large", {status:413});
          throw new TypeError("unreachable");
        }
        if (path.endsWith("/app-installs")) {
          const input = JSON.parse(init.body);
          console.error("CREATE " + init.body);
          if (mode === "old runner") return Response.json({error:"runner_update_required",message:"Update the phone runner."},{status:503});
          return Response.json({id:"op",cached:true,stage:"uploading",...(mode === "old server" ? {} : input)});
        }
        if (path.endsWith("/cancel")) {console.error("CANCEL"); return Response.json({});}
        if (path.endsWith("/complete")) {console.error("COMPLETE"); return Response.json({stage:"succeeded"});}
        throw new Error(path);
      };
    `);
    for (const mode of ["large", "unavailable", "failed PUT", "413", "old server", "old runner"]) {
      const size = (["unavailable", "failed PUT", "413"].includes(mode) ? 5 : 17) * 1024 * 1024;
      truncateSync(apk, size);
      const { status, stderr } = spawnSync(process.execPath,
        ["--require", preload, "bin/emuly.mjs", "install", "phone", apk, "-g", "-d", "--abi", "arm64-v8a"],
        { encoding: "utf8", env: { ...process.env, EMULY_BASE_URL: "http://localhost:4321", EMULY_KEY: "fixture", SCENARIO: mode } });
      const input = JSON.parse(stderr.match(/CREATE (.+)/)?.[1] ?? "null");
      assert.deepEqual([input?.totalBytes, input?.grantPermissions, input?.abi, input?.allowDowngrade],
        [size, true, "arm64-v8a", true], mode + stderr);
      if (mode.startsWith("old")) {
        assert.equal(status, 1);
        assert.match(stderr, /update/i);
        if (mode === "old server") assert.match(stderr, /CANCEL/);
        else {
          assert.match(stderr, /emuly update-runner phone/);
          const update = spawnSync(process.execPath, ["--require", preload, "bin/emuly.mjs", "update-runner", "phone"],
            { encoding: "utf8", env: { ...process.env, EMULY_BASE_URL: "http://localhost:4321", EMULY_KEY: "fixture" } });
          assert.equal(update.status, 0, update.stderr);
          assert.deepEqual(JSON.parse(update.stdout), { status: "ready" });
        }
        assert.doesNotMatch(stderr, /COMPLETE/);
      } else {
        assert.equal(status, 0, stderr);
        assert.match(stderr, /COMPLETE/);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
