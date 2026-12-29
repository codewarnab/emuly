import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunnerCapabilities, CAPABILITIES_TTL_MS } from "./runner-capabilities.ts";
import { appsRunnerGate } from "./apps-runner-gate.ts";

const FULL = ["apkUpload", "fileFetch", "urlInstall"];

test("Apps calls ask the runner for /health once, not once per upload chunk", async () => {
  let clock = 0, calls = 0;
  let answer = () => Response.json({ ok: true, capabilities: FULL });
  const capabilities = createRunnerCapabilities(async () => { calls += 1; return answer(); }, () => clock);

  for (let chunk = 0; chunk < 3; chunk++) assert.deepEqual(await capabilities.get(7, "p1"), FULL);
  assert.equal(calls, 1, "three chunks, one /health");

  await capabilities.get(7, "p2");
  assert.equal(calls, 2, "each phone has its own entry");

  clock = CAPABILITIES_TTL_MS + 1;
  await capabilities.get(7, "p1");
  assert.equal(calls, 3, "after 5 minutes /health is asked again");

  capabilities.forget(7, "p1");
  await capabilities.get(7, "p1");
  assert.equal(calls, 4, "a runner upgrade clears the entry");

  answer = () => Response.json({ ok: true, capabilities: ["apkUpload"] });
  capabilities.forget(7, "p1");
  await capabilities.get(7, "p1");
  await capabilities.get(7, "p1");
  assert.equal(calls, 6, "an old runner is not kept, so its update works at once");

  answer = () => new Response("down", { status: 502 });
  capabilities.forget(7, "p1");
  assert.deepEqual(await capabilities.get(7, "p1"), [], "a failed /health gives no capabilities");
  answer = () => Response.json({ ok: true, capabilities: FULL });
  assert.deepEqual(await capabilities.get(7, "p1"), FULL, "a failed /health is not kept");
});

test("the Apps runner call asks /health once over 3 upload chunks", async () => {
  let health = 0;
  const paths: string[] = [];
  let answer = FULL;
  const capabilities = createRunnerCapabilities(async () => { health += 1; return Response.json({ ok: true, capabilities: answer }); }, () => 0);
  const runner = appsRunnerGate(capabilities, async (_userId, _id, path: string) => { paths.push(path); return new Response("ok"); });
  for (let chunk = 0; chunk < 3; chunk++) assert.equal((await runner(7, "p1", "/apks/u1", undefined)).status, 200);
  assert.equal(health, 1);
  answer = ["apkUpload"];
  const refused = await runner(7, "p2", "/file-fetches", undefined);
  assert.equal(refused.status, 503, "a runner without fileFetch is told to update");
  assert.equal((await refused.json()).errorCode, "runner_update_required");
  assert.deepEqual(paths, ["/apks/u1", "/apks/u1", "/apks/u1"]);
});

test("apps/open with restart or clear_data needs a runner with appReset", async () => {
  let answer = ["apkUpload"];
  const capabilities = createRunnerCapabilities(async () => Response.json({ ok: true, capabilities: answer }), () => 0);
  const paths: string[] = [];
  const runner = appsRunnerGate(capabilities, async (_userId, _id, path: string) => { paths.push(path); return new Response("ok"); });
  const refused = await runner(7, "p1", "/apps/open", { json: { packageId: "com.example.app", clear_data: true } });
  assert.equal(refused.status, 503, "an old runner would ignore clear_data and report success");
  assert.equal((await refused.json()).errorCode, "runner_update_required");
  assert.equal((await runner(7, "p1", "/apps/open", { json: { packageId: "com.example.app" } })).status, 200, "a plain open still works");
  answer = ["apkUpload", "appReset"];
  assert.equal((await runner(7, "p2", "/apps/open", { json: { packageId: "com.example.app", restart: true } })).status, 200);
  assert.deepEqual(paths, ["/apps/open", "/apps/open"]);
});

test("app-installs refuses flags before calling an old runner", async () => {
  const calls: string[] = [];
  const runner = appsRunnerGate({ get: async (_, id) => id === "old" ? ["apkUpload"] : ["apkUpload", "apkInstallFlags"] },
    async (_, id) => { calls.push(id); return new Response("ok"); });
  for (const json of [{ grantPermissions: true }, { abi: "x86_64" }]) {
    const refused = await runner(7, "old", "/app-installs", { json });
    assert.equal(refused.status, 503);
    const body = await refused.json();
    assert.equal(body.errorCode, "runner_update_required");
    assert.match(body.error, /APK not installed.*apps\/update/);
    assert.ok((await runner(7, "new", "/app-installs", { json })).ok);
  }
  assert.ok((await runner(7, "old", "/app-installs", { json: {} })).ok);
  assert.deepEqual(calls, ["new", "new", "old"]);
});
