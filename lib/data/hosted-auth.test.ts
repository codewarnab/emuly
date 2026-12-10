import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import type { Client } from "@libsql/client";
import { createClient, transaction } from "./async-database.ts";
import { migrateHosted } from "./hosted-migrations.ts";
import { MIGRATIONS } from "./migrations.ts";
import { insertSession, readSession, deleteSession } from "../auth/session-store.ts";
import { createWebhookService } from "../webhooks/webhooks.ts";
import { createWebhookOutbox } from "../webhooks/webhook-outbox.ts";
import { seal, open, contexts } from "../auth/crypto-core.ts";
import { createPhoneService } from "../phone/phone-mutations.ts";
import { createGitHubClient, GitHubError, type Codespace } from "../github/github.ts";
import { createStatePoller } from "../phone/poller.ts";
import { createAccessTokenProvider } from "../github/github-token.ts";

// Async parity: each test runs on local libSQL, and also on hosted Turso when
// EMULY_TEST_DATABASE_URL_FILE and EMULY_TEST_DATABASE_TOKEN_FILE name an empty test database.
// Session rules live in auth-storage.test.ts; other contracts live in their owner files.
const key = randomBytes(32).toString("base64");
const encrypt = (value: string, context: string) => seal(value, key, context);
const decrypt = (value: Uint8Array, context: string) => open(value, key, context);

function contract(name: string, body: (client: Client) => Promise<void>, localOnly = false) {
  for (const hosted of [false, true]) {
    test(`${name} (${hosted ? "hosted Turso" : "local libSQL"})`, {
      skip: hosted && (localOnly || !process.env.EMULY_TEST_DATABASE_URL_FILE),
    }, async () => {
      const url = hosted ? (await readFile(process.env.EMULY_TEST_DATABASE_URL_FILE!, "utf8")).trim() : "file::memory:";
      const authToken = hosted ? (await readFile(process.env.EMULY_TEST_DATABASE_TOKEN_FILE!, "utf8")).trim() : undefined;
      const client = createClient({ url, authToken });
      let ownsSchema = false;
      try {
        assert.equal((await client.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")).rows.length, 0,
          "Refusing a nonempty test database");
        ownsSchema = true;
        await migrateHosted(client);
        for (const [id, login] of [[1, "synthetic"], [2, "other"]] as const) {
          await client.execute({ sql: `INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at)
            VALUES (?, ?, ?, X'00', '', '2026-01-01', '2026-01-01')`, args: [id, id, login] });
        }
        await body(client);
      } catch (error) {
        // Provider exceptions can contain connection details; do not print them.
        if (!hosted || error instanceof assert.AssertionError) throw error;
        throw new Error("Async database integration failed; provider details suppressed");
      } finally {
        try {
          if (ownsSchema) {
            const names = MIGRATIONS.flatMap(sql => [...sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/g)].map(match => match[1]));
            await client.batch([...names.reverse().map(name => `DROP TABLE IF EXISTS "${name}"`), "DROP TABLE IF EXISTS schema_migrations"], "write");
          }
        } finally { client.close(); }
      }
    });
  }
}

const count = async (client: Client, sql: string) => Number((await client.execute(sql)).rows[0].n);

contract("a transaction that fails rolls back and does not block an independent write", async client => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const writing = transaction(client, async queries => {
    await queries.execute("UPDATE users SET login = 'rolled-back' WHERE id = 2");
    entered();
    await gate;
    throw new Error("synthetic rollback");
  });
  const failed = assert.rejects(writing, /synthetic rollback/);
  await started;
  const independent = client.execute("UPDATE users SET login = 'independent' WHERE id = 2");
  release();
  await failed;
  await independent;
  assert.equal((await client.execute("SELECT login FROM users WHERE id = 2")).rows[0].login, "independent");
}, true);

contract("migrations run again without change and keep sessions", async client => {
  const original = await insertSession(client, 1);
  await migrateHosted(client);
  assert.equal(await count(client, "SELECT count(*) AS n FROM schema_migrations"), MIGRATIONS.length);
  assert.equal((await readSession(client, original.value))?.userId, 1);
});

contract("session rotation in a transaction keeps the old session when the insert fails", async client => {
  const original = await insertSession(client, 1);
  await assert.rejects(transaction(client, async queries => {
    await deleteSession(queries, original.value);
    await insertSession(queries, 999);
  }));
  assert.equal((await readSession(client, original.value))?.userId, 1);
  const replacement = await transaction(client, async queries => {
    await deleteSession(queries, original.value);
    return insertSession(queries, 1);
  });
  assert.equal(await readSession(client, original.value), null);
  assert.equal((await readSession(client, replacement.value))?.userId, 1);
  await deleteSession(client, replacement.value);
  assert.equal(await readSession(client, replacement.value), null);
});

contract("two token providers share one refresh; a rejected refresh ends only that user's sessions", async client => {
  const previousClientId = process.env.EMULY_GITHUB_CLIENT_ID;
  const previousClientSecret = process.env.EMULY_GITHUB_CLIENT_SECRET;
  const previousTokenKey = process.env.EMULY_TOKEN_KEY;
  process.env.EMULY_TOKEN_KEY = key;
  process.env.EMULY_GITHUB_CLIENT_ID = "synthetic-client";
  process.env.EMULY_GITHUB_CLIENT_SECRET = "synthetic-secret";
  try {
    const now = Date.parse("2026-11-08T00:00:00.000Z");
    await client.execute({ sql: "UPDATE users SET token_cipher = ?, token_expires_at = ?, refresh_cipher = ?, refresh_expires_at = ? WHERE id = 2",
      args: [seal("synthetic-access", key, contexts.githubAccess(2)), new Date(now).toISOString(), seal("synthetic-refresh", key, contexts.githubRefresh(2)), new Date(now + 86_400_000).toISOString()] });
    const accessToken = createAccessTokenProvider({ database: client });
    const secondInstance = createAccessTokenProvider({ database: client });
    let exchanges = 0;
    const options = { clock: () => now, fetch: async (_url: unknown, init?: RequestInit) => {
      exchanges++;
      assert.equal((init!.body as URLSearchParams).get("refresh_token"), "synthetic-refresh");
      return Response.json({ access_token: "synthetic-rotated", refresh_token: "synthetic-next-refresh", expires_in: 28_800,
        refresh_token_expires_in: 15_552_000, scope: "codespace", token_type: "bearer" });
    } };
    assert.deepEqual(await Promise.all([accessToken(2, options), secondInstance(2, options), accessToken(2, options)]),
      ["synthetic-rotated", "synthetic-rotated", "synthetic-rotated"]);
    assert.equal(exchanges, 1);
    const storedTokens = (await client.execute("SELECT token_cipher, refresh_cipher FROM users WHERE id = 2")).rows[0];
    assert.equal(open(storedTokens.token_cipher as unknown as Uint8Array, key, contexts.githubAccess(2)), "synthetic-rotated");
    assert.equal(open(storedTokens.refresh_cipher as unknown as Uint8Array, key, contexts.githubRefresh(2)), "synthetic-next-refresh");
    assert.equal(await accessToken(2, options), "synthetic-rotated");
    assert.equal(exchanges, 1);
    await insertSession(client, 2);
    const otherSession = await insertSession(client, 1);
    await client.execute("UPDATE users SET token_expires_at = '2000-01-01' WHERE id = 2");
    await assert.rejects(accessToken(2, { clock: () => now, fetch: async () => Response.json({ error: "synthetic-private-error" }, { status: 400 }) }), /^Error: Sign in again$/);
    assert.equal((await client.execute("SELECT id FROM sessions WHERE user_id = 2")).rows.length, 0);
    assert.equal((await readSession(client, otherSession.value))?.userId, 1);
  } finally {
    if (previousTokenKey === undefined) delete process.env.EMULY_TOKEN_KEY;
    else process.env.EMULY_TOKEN_KEY = previousTokenKey;
    if (previousClientId === undefined) delete process.env.EMULY_GITHUB_CLIENT_ID;
    else process.env.EMULY_GITHUB_CLIENT_ID = previousClientId;
    if (previousClientSecret === undefined) delete process.env.EMULY_GITHUB_CLIENT_SECRET;
    else process.env.EMULY_GITHUB_CLIENT_SECRET = previousClientSecret;
  }
});

function webhooks(client: Client, send: () => Promise<number>) {
  const baseUrl = "https://emuly.example";
  const resolve = async () => [{ address: "93.184.216.34", family: 4 }];
  const deliver = createWebhookOutbox({ database: client, baseUrl, resolve, decrypt, send });
  return { deliver, hooks: createWebhookService({ database: client, baseUrl, resolve, deliver, encrypt }) };
}

contract("a webhook delivers once, two concurrent tests let one through, and another user cannot remove it", async client => {
  let sends = 0;
  const { deliver, hooks } = webhooks(client, async () => { sends++; return 204; });
  const hook = await hooks.create(1, { url: "https://receiver.example", events: ["phone.ready"] });
  await hooks.emit({ userId: 1, type: "phone.ready", createdAt: new Date().toISOString(), data: { message: "synthetic" } });
  assert.equal((await hooks.deliveries(1, hook.id)).length, 1);
  await deliver();
  assert.equal(sends, 1);
  assert.equal((await hooks.deliveries(1, hook.id))[0].status, 204);
  const competing = await Promise.allSettled([hooks.test(1, hook.id), hooks.test(1, hook.id)]);
  assert.equal(competing.filter(result => result.status === "fulfilled").length, 1);
  await assert.rejects(hooks.remove(2, hook.id), /not found/);
  await hooks.remove(1, hook.id);
});

contract("creation intent commits before GitHub HTTP, and a failed webhook fan-out rolls back the stop", async client => {
  const { hooks } = webhooks(client, async () => 204);
  let created: Codespace | undefined;
  let creates = 0;
  let phoneClock = Date.parse("2026-11-08T00:00:00.000Z");
  const machine = { name: "standardLinux32gb", display_name: "4-core", cpus: 4, memory_in_bytes: 16 * 1024 ** 3 };
  const github = createGitHubClient({ database: client, accessToken: async () => "synthetic-token",
    fetch: async (url, init) => {
      if (String(url).endsWith("/machines")) return Response.json({ machines: [machine] });
      if (init?.method === "POST") {
        creates++;
        const body = JSON.parse(String(init.body));
        const intent = (await client.execute({ sql: "SELECT outcome FROM phone_creations WHERE phone_id = ?", args: [body.display_name] })).rows[0];
        assert.equal(intent.outcome, "unconfirmed", "intent commits before provider HTTP");
        created = { id: 567, name: "hosted-owned", display_name: body.display_name, state: "Starting", machine };
        throw new Error("synthetic lost response");
      }
      return Response.json({ codespaces: created ? [created] : [] });
    } });
  const phones = createPhoneService({ database: client, github, encrypt, clock: () => phoneClock });
  await assert.rejects(phones.create(2, { repository: "fixture/template", repositoryId: 123, idleTimeoutMin: 30 }));
  await phones.sync(2);
  assert.equal(creates, 1, "reconciliation never resubmits an uncertain POST");
  const phoneId = created!.display_name!;
  assert.equal((await client.execute({ sql: "SELECT outcome FROM phone_creations WHERE phone_id = ?", args: [phoneId] })).rows[0].outcome, "confirmed");
  const phoneHook = await hooks.create(2, { url: "https://receiver.example", events: ["phone.stopped"] });
  const eventsBefore = await count(client, "SELECT count(*) AS n FROM events WHERE user_id = 2");
  await client.execute("CREATE TRIGGER reject_phone_fanout BEFORE INSERT ON webhook_deliveries WHEN NEW.type = 'phone.stopped' BEGIN SELECT RAISE(ABORT, 'synthetic fanout failure'); END");
  created!.state = "Shutdown";
  phoneClock += 60_000;
  await assert.rejects(phones.sync(2));
  assert.equal((await client.execute({ sql: "SELECT state FROM phones WHERE id = ?", args: [phoneId] })).rows[0].state, "booting");
  assert.equal(await count(client, "SELECT count(*) AS n FROM runs WHERE stopped_at IS NULL"), 1);
  assert.equal(await count(client, "SELECT count(*) AS n FROM events WHERE user_id = 2"), eventsBefore);
  await client.execute("DROP TRIGGER reject_phone_fanout");
  await phones.sync(2);
  await phones.sync(2);
  assert.equal((await hooks.deliveries(2, phoneHook.id)).length, 1);
  assert.equal(await count(client, "SELECT count(*) AS n FROM runs WHERE stopped_at IS NULL"), 0);
});

contract("poller state and rate-limit backoff persist in the database across a fresh poller", async client => {
  for (const user of [1, 2]) {
    await client.execute({ sql: `INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state, created_at)
      VALUES (?, ?, ?, 'fixture/template', 'fixture', 'running', '2026-11-01')`, args: [`synthetic-phone-${user}`, user, `space-${user}`] });
  }
  let phoneClock = Date.parse("2026-11-08T00:00:00.000Z");
  let syncs = 0;
  const tick = createStatePoller({ database: client, clock: () => phoneClock, sync: async () => { syncs++; } });
  await tick();
  assert.ok(syncs >= 2, "poller reads and persists its state asynchronously");
  const limited = createStatePoller({ database: client, clock: () => phoneClock,
    sync: async userId => { if (userId === 2) throw new GitHubError("synthetic limit", 429); } });
  await limited();
  assert.equal((await client.execute("SELECT error_code FROM poller_retries WHERE user_id = 2")).rows[0].error_code, "rate_limited");
  const retried: number[] = [];
  const restarted = createStatePoller({ database: client, clock: () => phoneClock, sync: async userId => { retried.push(userId); } });
  await restarted();
  assert.ok(!retried.includes(2), "a fresh poller respects persisted backoff");
  phoneClock += 300_001;
  await restarted();
  assert.ok(retried.includes(2));
  assert.equal((await client.execute("SELECT user_id FROM poller_retries WHERE user_id = 2")).rows.length, 0);
});
