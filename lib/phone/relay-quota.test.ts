import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { addRelayBytes, recordInstallRoute, relayAllowance, relayBytesToday, relayDailyLimit, relayUploads, RELAY_DAILY_BYTES } from "./relay-quota.ts";

async function db() {
  const client = createClient({ url: ":memory:" });
  await client.executeMultiple(`CREATE TABLE users (id INTEGER PRIMARY KEY);
    INSERT INTO users (id) VALUES (1), (2);
    CREATE TABLE relay_upload_bytes (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY(user_id, day));`);
  return client;
}
const day = Date.parse("2026-12-13T12:00:00Z");

test("adds bytes per user and UTC day", async () => {
  const client = await db();
  assert.equal(await addRelayBytes(client, 1, 4_000_000, day), 4_000_000);
  assert.equal(await addRelayBytes(client, 1, 1_000_000, day), 5_000_000);
  assert.equal(await relayBytesToday(client, 2, day), 0);
  assert.equal(await relayBytesToday(client, 1, day + 86_400_000), 0);
});

test("deletes rows older than 7 days on write", async () => {
  const client = await db();
  await addRelayBytes(client, 1, 10, day - 8 * 86_400_000);
  await addRelayBytes(client, 2, 10, day);
  const rows = (await client.execute("SELECT day FROM relay_upload_bytes ORDER BY day")).rows.map(row => row.day);
  assert.deepEqual(rows, ["2026-12-13"]);
});

test("ignores zero and bad sizes", async () => {
  const client = await db();
  assert.equal(await addRelayBytes(client, 1, 0, day), 0);
  assert.equal(await addRelayBytes(client, 1, -5, day), 0);
});

test("allowance is 500 MB a day, shared by the user, and resets at UTC midnight", async () => {
  const client = await db();
  assert.equal(RELAY_DAILY_BYTES, 500 * 1024 * 1024);
  await addRelayBytes(client, 1, 200 * 1024 * 1024, day);
  const now = await relayAllowance(client, 1, day, RELAY_DAILY_BYTES);
  assert.deepEqual(now, { used: 200 * 1024 * 1024, limit: RELAY_DAILY_BYTES, left: 300 * 1024 * 1024, resetsAt: "2026-12-14T00:00:00.000Z" });
  await addRelayBytes(client, 1, 400 * 1024 * 1024, day);
  assert.equal((await relayAllowance(client, 1, day, RELAY_DAILY_BYTES)).left, 0);
  assert.equal((await relayAllowance(client, 1, day + 86_400_000, RELAY_DAILY_BYTES)).left, RELAY_DAILY_BYTES);
});

test("EMULY_RELAY_DAILY_MB changes the limit only when it is a positive whole number", () => {
  assert.equal(relayDailyLimit("1024"), 1024 * 1024 * 1024);
  for (const bad of [undefined, "", "0", "-5", "1.5", "abc"]) assert.equal(relayDailyLimit(bad), RELAY_DAILY_BYTES);
});

test("relayUploads counts only this user's relay installs of this UTC day", async () => {
  const client = await db();
  await client.execute("CREATE TABLE events (user_id INTEGER, kind TEXT, ts TEXT, meta TEXT)");
  const add = (user: number, ts: string, meta: string | null) => client.execute({ sql: "INSERT INTO events VALUES (?, 'action', ?, ?)", args: [user, ts, meta] });
  await add(1, "2026-12-13T00:00:00.000Z", '{"path":"relay"}');
  await add(1, "2026-12-13T11:00:00.000Z", '{"path":"relay"}');
  await add(1, "2026-12-12T23:59:59.999Z", '{"path":"relay"}');
  await add(2, "2026-12-13T11:00:00.000Z", '{"path":"relay"}');
  await add(1, "2026-12-13T11:00:00.000Z", '{"path":"direct","unasked_direct":true}');
  await add(1, "2026-12-13T11:00:00.000Z", '{"path":"direct","sent_via":"relay","unasked_direct":true}');
  for (const meta of ['{"path":"direct"}', '{"path":"direct","sent_via":"gh_ssh"}', '{"path":"cached"}', null, "not json"]) await add(1, "2026-12-13T11:00:00.000Z", meta);
  assert.deepEqual(await relayUploads(client, 1, day), { used: 4, limit: 10, resetsAt: "2026-12-14T00:00:00.000Z" });
});

test("an offered cache hit or direct upload counts once on the UTC day of its first relay chunk", async () => {
  const client = await db();
  await client.execute("CREATE TABLE events (user_id INTEGER, phone_id TEXT, kind TEXT, ts TEXT, meta TEXT)");
  for (const path of ["cached", "direct"]) {
    await client.execute({ sql: "INSERT INTO events VALUES (1, 'p', 'action', '2026-12-12T23:59:00.000Z', ?)",
      args: [JSON.stringify({ path, operation_id: path })] });
  }
  assert.equal((await relayUploads(client, 1, day)).used, 0);
  for (const operationId of ["cached", "direct"]) {
    const route = { phoneId: "p", operationId, sentVia: "relay" as const, directError: "not_reported" };
    await recordInstallRoute(client, route, day);
    await recordInstallRoute(client, route, day + 86_400_000);
  }
  assert.equal((await relayUploads(client, 1, day)).used, 2);
  assert.equal((await relayUploads(client, 1, day + 86_400_000)).used, 0);
});
