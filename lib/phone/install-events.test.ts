import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateHosted } from "../data/hosted-migrations.ts";
import { handleRunnerEvent, runnerEventKey } from "./runner-events.ts";
import { decideInstallEvent } from "./install-events.ts";
import { signEvent } from "../../phone/runner/events.mjs";

const SECRET = "s".repeat(48);
const NOW = Date.parse("2026-11-29T10:00:00.000Z");
const OP_A = "11111111-1111-4111-8111-111111111111";
const OP_B = "22222222-2222-4222-8222-222222222222";

async function database() {
  const client = createClient({ url: ":memory:" });
  await migrateHosted(client);
  await client.executeMultiple(`
    INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at) VALUES
      (1, 11, 'a', X'00', 'codespace', '2026-01-01', '2026-01-01'), (2, 22, 'b', X'00', 'codespace', '2026-01-01', '2026-01-01');
    INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state, created_at, idle_timeout_min) VALUES
      ('p1', 1, 'space-a', 'r/t', 'm', 'running', '2026-11-01', 30),
      ('p2', 2, 'space-b', 'r/t', 'm', 'running', '2026-11-01', 30),
      ('p3', 1, 'space-stopped', 'r/t', 'm', 'stopped', '2026-11-01', 30),
      ('p4', 1, 'space-deleted', 'r/t', 'm', 'deleted', '2026-11-01', 30);`);
  return client;
}

function operation(overrides: Record<string, unknown> = {}) {
  return { id: OP_A, source: "upload", filename: "app.apk", stage: "installing", bytesReceived: 10, totalBytes: 10,
    canCancel: false, createdAt: "2026-11-29T09:00:00.000Z", ...overrides };
}

function signed(text: string, codespace = "space-a", secret = SECRET) {
  return new Request("https://emuly.example/api/runner/events", { method: "POST", body: text,
    headers: { "x-emuly-phone": codespace, "x-emuly-signature": signEvent(runnerEventKey(codespace, secret), text) } });
}

const install = (seq: number, op = operation(), codespace = "space-a") =>
  signed(JSON.stringify({ type: "install.state", seq, operation: op }), codespace);

function deps(client: ReturnType<typeof createClient>) {
  return { database: client, secrets: [SECRET], baseUrl: "https://emuly.example", clock: () => NOW,
    confirmBooted: async () => true };
}

async function send(client: ReturnType<typeof createClient>, request: Request) {
  const response = await handleRunnerEvent(request, deps(client));
  return { status: response.status, body: await response.json() as { result?: string; error?: string } };
}

async function stored(client: ReturnType<typeof createClient>, phone = "p1") {
  return (await client.execute({ sql: "SELECT operation_id, seq, state, received_at FROM phone_app_installs WHERE phone_id = ?", args: [phone] })).rows[0];
}

async function counters(client: ReturnType<typeof createClient>, user = 1) {
  const row = (await client.execute({ sql: "SELECT version, install_version FROM user_changes WHERE user_id = ?", args: [user] })).rows[0];
  return { version: Number(row?.version ?? 0), install: Number(row?.install_version ?? 0) };
}

test("decideInstallEvent orders states by seq and operations by createdAt", () => {
  const at = "2026-11-29T09:00:00.000Z";
  const stored = { operationId: OP_A, seq: 5, createdAt: at };
  const cases: [string, typeof stored | undefined, { operationId: string; seq: number; createdAt: string }, string][] = [
    ["no stored row", undefined, { operationId: OP_A, seq: 1, createdAt: at }, "apply"],
    ["same operation, higher seq", stored, { ...stored, seq: 6 }, "apply"],
    ["same operation, same seq", stored, { ...stored }, "already"],
    ["same operation, lower seq (retry out of order)", stored, { ...stored, seq: 3 }, "stale"],
    ["newer operation, low seq", stored, { operationId: OP_B, seq: 1, createdAt: "2026-11-29T09:30:00.000Z" }, "apply"],
    ["older operation after newer", stored, { operationId: OP_B, seq: 9, createdAt: "2026-11-29T08:00:00.000Z" }, "stale"],
  ];
  for (const [name, before, incoming, expected] of cases) assert.equal(decideInstallEvent(before, incoming), expected, name);
  // Two operations of the same millisecond: exactly one order wins both ways, so retries cannot flip it.
  const a = { operationId: OP_A, seq: 1, createdAt: at };
  const b = { operationId: OP_B, seq: 1, createdAt: at };
  assert.notEqual(decideInstallEvent(a, b), decideInstallEvent(b, a));
});

test("a signed install.state stores the row and raises only install_version", async () => {
  const client = await database();
  const before = await counters(client);
  const { status, body } = await send(client, install(1));
  assert.equal(status, 200);
  assert.equal(body.result, "applied");
  const row = (await stored(client))!;
  assert.equal(row.operation_id, OP_A);
  assert.equal(Number(row.received_at), NOW, "the server clock, never the runner's");
  assert.equal(JSON.parse(String(row.state)).stage, "installing");
  const after = await counters(client);
  assert.equal(after.install, before.install + 1);
  assert.equal(after.version, before.version, "no full page render");
});

test("a duplicate is already and does not bump; a lower seq is stale", async () => {
  const client = await database();
  await send(client, install(5));
  const bumped = await counters(client);
  assert.equal((await send(client, install(5))).body.result, "already");
  assert.equal((await send(client, install(3, operation({ stage: "validating" })))).body.result, "stale");
  assert.deepEqual(await counters(client), bumped);
  assert.equal(Number((await stored(client))!.seq), 5);
});

test("an older operation after a newer one is stale; a newer one replaces the row", async () => {
  const client = await database();
  await send(client, install(4));
  const older = operation({ id: OP_B, createdAt: "2026-11-29T08:00:00.000Z" });
  assert.equal((await send(client, install(9, older))).body.result, "stale");
  assert.equal((await stored(client))!.operation_id, OP_A);
  const newer = operation({ id: OP_B, createdAt: "2026-11-29T09:30:00.000Z" });
  assert.equal((await send(client, install(1, newer))).body.result, "applied");
  assert.equal((await stored(client))!.operation_id, OP_B);
});

test("a stopped, deleted or unknown codespace is stale and stores nothing", async () => {
  const client = await database();
  for (const codespace of ["space-stopped", "space-deleted", "space-unknown"]) {
    assert.equal((await send(client, install(1, operation(), codespace))).body.result, "stale", codespace);
  }
  assert.equal((await client.execute("SELECT count(*) AS n FROM phone_app_installs")).rows[0]!.n, 0);
  assert.equal((await counters(client)).install, 0);
});

test("a bad body is 400 and stores nothing", async () => {
  const client = await database();
  const bodies = {
    "bad stage": { type: "install.state", seq: 1, operation: operation({ stage: "flying" }) },
    "3000-char message": { type: "install.state", seq: 1, operation: operation({ message: "m".repeat(3000) }) },
    "no createdAt": { type: "install.state", seq: 1, operation: operation({ createdAt: undefined }) },
    "seq 0": { type: "install.state", seq: 0, operation: operation() },
    "over 4096 bytes": { type: "install.state", seq: 1, operation: operation({ filename: "a".repeat(200), message: "m".repeat(2048), packageId: `com.${"x".repeat(250)}`, errorCode: "e".repeat(128) }), pad: "p".repeat(2000) },
  };
  for (const [name, body] of Object.entries(bodies)) {
    assert.equal((await send(client, signed(JSON.stringify(body)))).status, 400, name);
  }
  assert.equal(await stored(client), undefined);
  assert.equal((await counters(client)).install, 0);
});

test("another user's phone is unaffected", async () => {
  const client = await database();
  await send(client, install(1));
  assert.equal(await stored(client, "p2"), undefined);
  assert.equal((await counters(client, 2)).install, 0);
});

test("a failed write answers 503 so the runner retries", async () => {
  const client = await database();
  await client.execute("DROP TABLE phone_app_installs");
  assert.equal((await send(client, install(1))).status, 503);
});
