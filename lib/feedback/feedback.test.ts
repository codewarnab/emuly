import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateHosted } from "../data/hosted-migrations.ts";
import { RateLimitError } from "../data/rate-limit.ts";
import { FEEDBACK_DAILY_LIMIT, parseFeedback, redactFeedback, saveFeedback } from "./feedback.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");

async function fixture() {
  const client = createClient({ url: "file::memory:" });
  await migrateHosted(client);
  await client.execute(`INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at) VALUES
    (1, 11, 'user-a', X'00', 'codespace', '2026-01-01', '2026-01-01'), (2, 12, 'user-b', X'00', 'codespace', '2026-01-01', '2026-01-01')`);
  return client;
}

test("feedback input is checked field by field", () => {
  assert.deepEqual(parseFeedback({ title: " Crash ", kind: "bug" }), { title: "Crash", body: "", kind: "bug" });
  assert.throws(() => parseFeedback({ title: "" }), { field: "title" });
  assert.throws(() => parseFeedback({ title: "x", body: "y".repeat(10_001) }), { field: "body" });
  assert.throws(() => parseFeedback({ title: "x", kind: "rant" }), { field: "kind" });
});

test("known secrets, emails and IP addresses never reach the table", async () => {
  const client = await fixture();
  try {
    const secrets = ["emuly_key_abcdefghijklmnop123456", "ghp_abcdefghijklmnop1234", "sk-proj-abcdefghijklmnop", "opaqueBearerValue99",
      "eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl", "ada@example.com", "203.0.113.7", "cookieValue42"];
    await saveFeedback(client, 1, { kind: "bug", title: `Failed for ${secrets[0]}`,
      body: `${secrets[1]} ${secrets[2]}\ncurl -H "Authorization: Bearer ${secrets[3]}"\n${secrets[4]}\n${secrets[5]} at ${secrets[6]}\nCookie: a=${secrets[7]}` }, { now: NOW });
    const stored = JSON.stringify((await client.execute("SELECT title, body FROM agent_feedback")).rows);
    for (const secret of secrets) assert.ok(!stored.includes(secret), `${secret} was stored`);
  } finally { client.close(); }
});

test("redaction keeps the text that explains a bug", () => {
  const text = "GET /v1/phones/{id}/screenshot gave request_failed (502) after 4096 ms. The app calls 10.0.2.2:3000.";
  assert.equal(redactFeedback(text), text);
});

test("one idempotency key saves one report, for that user only", async () => {
  const client = await fixture();
  try {
    const input = parseFeedback({ title: "Slow", kind: "idea" });
    const first = await saveFeedback(client, 1, input, { idempotencyKey: "k", now: NOW });
    assert.deepEqual(await saveFeedback(client, 1, input, { idempotencyKey: "k", now: NOW }), first);
    assert.notEqual((await saveFeedback(client, 2, input, { idempotencyKey: "k", now: NOW })).id, first.id);
    assert.equal(Number((await client.execute("SELECT count(*) AS n FROM agent_feedback")).rows[0]!.n), 2);
  } finally { client.close(); }
});

test("a user over the daily limit is refused until the first report is a day old", async () => {
  const client = await fixture();
  try {
    const input = parseFeedback({ title: "Again" });
    for (let i = 0; i < FEEDBACK_DAILY_LIMIT; i++) await saveFeedback(client, 1, input, { now: NOW + i });
    await assert.rejects(saveFeedback(client, 1, input, { now: NOW + 1_000 }), RateLimitError);
    await saveFeedback(client, 2, input, { now: NOW + 1_000 });
    await saveFeedback(client, 1, input, { now: NOW + 86_400_000 });
  } finally { client.close(); }
});
