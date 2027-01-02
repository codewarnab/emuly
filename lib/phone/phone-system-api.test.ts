import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "../data/db.ts";
import { asyncDb } from "../data/async-db.ts";
import { openDatabase } from "../data/database.ts";
import { createPhoneSystemApi, writableSystemView, WRITABLE_SYSTEM_WARNINGS } from "./phone-system-api.ts";
import { certFileName, checkPem } from "../../phone/runner/system-write.mjs";

const PEM = "-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUQ==\n-----END CERTIFICATE-----\n";

test("a phone read has no writable-system fields or warnings while the flag is off", () => {
  assert.deepEqual(writableSystemView({ writable_system: 0 }), {});
  assert.deepEqual(writableSystemView({}), {});
  const on = writableSystemView({ writable_system: 1, writable_system_at: "2026-12-04T10:00:00.000Z" });
  assert.equal(on.writable_system, true);
  assert.equal(on.writable_system_since, "2026-12-04T10:00:00.000Z");
  assert.deepEqual(on.warnings, [...WRITABLE_SYSTEM_WARNINGS]);
});

test("the runner accepts one PEM certificate and refuses keys, bundles and large text", () => {
  assert.equal(checkPem(PEM), undefined);
  assert.match(checkPem("") ?? "", /required/);
  assert.match(checkPem("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n") ?? "", /exactly one/);
  assert.match(checkPem(PEM + PEM) ?? "", /exactly one/);
  assert.match(checkPem(PEM.replace("Q==", "Q==\n" + "A".repeat(17_000))) ?? "", /larger/);
  assert.equal(certFileName("9a5ba575"), "9a5ba575.0");
  assert.throws(() => certFileName("../x"));
});

function setup(state = { state: "running", android_state: "ready" }, database: () => never = () => ({ execute: async () => ({ rowsAffected: 0 }) }) as never) {
  const calls: { path: string; body?: Record<string, unknown> }[] = [];
  let reply: Record<string, unknown> = { writable_system: true, changed: true, restarting: true };
  const api = createPhoneSystemApi({
    user: async () => ({ id: 1, authKind: "agent" }),
    phone: async (_user, id) => id === "p1" ? { id, ...state } : undefined,
    runner: async (_user, _id, path, body) => { calls.push({ path, body }); return { codespaceName: "c", response: Response.json(reply) }; },
    database,
    clock: () => Date.parse("2026-12-04T10:00:00.000Z"),
  });
  return { api, calls, setReply: (value: Record<string, unknown>) => { reply = value; } };
}

test("writable on restarts Android under a new boot attempt and returns the warnings", async () => {
  const directory = mkdtempSync(join(tmpdir(), "emuly-system-"));
  const previousPath = process.env.EMULY_DB;
  process.env.EMULY_DB = join(directory, "test.db");
  openDatabase(process.env.EMULY_DB).close();
  const database = db();
  try {
    database.exec(`INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at)
      VALUES (1, 1, 'fixture', X'00', 'codespace', '2026-12-04', '2026-12-04');
      INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state, android_state, android_error, created_at)
      VALUES ('p1', 1, 'fixture-space', 'fixture/template', 'fixture-machine', 'running', 'ready', 'old error', '2026-12-04');`);
    const { api, calls } = setup(undefined, () => asyncDb() as never);
    const response = await api.writableOn(new Request("https://emuly.test/v1/phones/p1/system/writable", { method: "POST" }), "p1");
    assert.equal(response.status, 202);
    const body = await response.json();
    assert.equal(body.restarting, true);
    assert.deepEqual(body.warnings, [...WRITABLE_SYSTEM_WARNINGS]);
    assert.deepEqual(calls[0], { path: "/system/writable", body: { on: true, attempt: "2026-12-04T10:00:00.000Z" } });
    const row = database.prepare("SELECT writable_system, writable_system_at, android_state, android_started_at, android_error FROM phones WHERE id = 'p1'").get();
    assert.deepEqual({ ...row }, { writable_system: 1, writable_system_at: "2026-12-04T10:00:00.000Z", android_state: "booting",
      android_started_at: "2026-12-04T10:00:00.000Z", android_error: null });
  } finally {
    asyncDb().close();
    database.close();
    globalThis.gc?.();
    if (previousPath === undefined) delete process.env.EMULY_DB;
    else process.env.EMULY_DB = previousPath;
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("writable off returns no warnings", async () => {
  const { api, setReply } = setup();
  setReply({ writable_system: false, changed: true, restarting: true });
  const body = await (await api.writableOff(new Request("https://emuly.test/v1/phones/p1/system/writable", { method: "DELETE" }), "p1")).json();
  assert.equal(body.writable_system, false);
  assert.equal("warnings" in body, false);
});

test("system calls need a ready phone, and a cert install needs pem", async () => {
  const stopped = setup({ state: "stopped", android_state: "idle" });
  assert.equal((await stopped.api.writableOn(new Request("https://emuly.test/x", { method: "POST" }), "p1")).status, 409);
  assert.equal(stopped.calls.length, 0);
  const { api, calls } = setup();
  assert.equal((await api.writableOn(new Request("https://emuly.test/x", { method: "POST" }), "nope")).status, 404);
  const bad = await api.certInstall(new Request("https://emuly.test/x", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ pem: 5 }) }), "p1");
  assert.equal(bad.status, 400);
  assert.equal(calls.length, 0);
  const removeBad = await api.certRemove(new Request("https://emuly.test/x?name=../etc", { method: "DELETE" }), "p1");
  assert.equal(removeBad.status, 400);
});

test("a broken connection stays connection_unavailable in the system reply", async () => {
  const api = createPhoneSystemApi({ user: async () => ({ id: 1, authKind: "agent" }),
    phone: async (_user, id) => ({ id, state: "running", android_state: "ready" }),
    runner: async () => ({ codespaceName: "c",
      response: Response.json({ error: "connection_unavailable", message: "Phone connection unavailable." }, { status: 502 }) }),
    database: () => { throw new Error("unexpected database call"); } });
  const reply = await api.status(new Request("https://emuly.test/v1/phones/p1/system"), "p1");
  assert.equal(reply.status, 502);
  assert.deepEqual(await reply.json(), { error: "connection_unavailable", message: "Phone connection unavailable." });
});
