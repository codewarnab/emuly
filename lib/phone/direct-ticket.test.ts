import { test } from "node:test";
import assert from "node:assert/strict";
import { directKeyFile, issueAgentTicket, issueDirectTicket, phoneDirectKey, runnerKeyFingerprint, runnerSecret } from "./direct-ticket.ts";
import { createNonceStore, createRateLimiter, signAgentTicket, signTicket, verifyAgentTicket, verifyTicket } from "../../phone/runner/direct-ticket.mjs";
import { createClient } from "../data/async-database.ts";
import { migrateHosted } from "../data/hosted-migrations.ts";
import { issueSharedStreamTicket, takeSharedStreamTicket } from "./shared-stream-ticket.ts";

test("a shared stream ticket refuses the wrong cookie and two concurrent redeems let only one through", async () => {
  const database = createClient({ url: "file::memory:" });
  try {
    await migrateHosted(database);
    await database.executeMultiple(`INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at)
        VALUES (1, 1, 'fixture', X'00', 'codespace', '2026-11-01', '2026-11-01');
      INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state, created_at)
        VALUES ('phone-aaaa', 1, 'space-a', 'fixture/template', 'fixture', 'running', '2026-11-01');`);
    const origin = "https://fixture.example";
    const ticket = await issueSharedStreamTicket(database, { userId: 1, phoneId: "phone-aaaa", sessionId: "synthetic-session", origin, cookie: "fixture-cookie" });
    assert.equal(await takeSharedStreamTicket(database, ticket, "phone-aaaa", origin, "wrong-cookie"), undefined);
    const redeemed = await Promise.all([0, 1].map(() => takeSharedStreamTicket(database, ticket, "phone-aaaa", origin, "fixture-cookie")));
    assert.equal(redeemed.filter(Boolean).length, 1, "a shared ticket can only be redeemed once");
  } finally { database.close(); }
});

const SECRET = "s".repeat(40);
const NOW = 1_800_000_000_000;
const input = { codespaceName: "phone-a", phoneId: "ph_a", userId: 7, sessionId: "sess", quality: "auto", origin: "https://emuly.xyz" };
const key = phoneDirectKey("phone-a", SECRET)!;
const check = (ticket: string | undefined, over: Partial<{ codespace: string; origin: string; now: number; nonces: ReturnType<typeof createNonceStore> }> = {}) =>
  verifyTicket(key, ticket, { codespace: "phone-a", origin: input.origin, nonces: createNonceStore(), now: NOW, ...over });

test("a valid ticket passes and carries the user", () => {
  const result = check(issueDirectTicket(input, { secret: SECRET, now: NOW }));
  assert.equal(result.ok, true);
  assert.equal(result.payload.userId, 7);
  assert.equal(result.payload.phoneId, "ph_a");
});

test("an expired ticket fails", () => {
  assert.deepEqual(check(issueDirectTicket(input, { secret: SECRET, now: NOW - 31_000 })), { ok: false, reason: "expired" });
});

test("a ticket with a far future expiry fails", () => {
  const ticket = signTicket(key, { codespace: "phone-a", origin: input.origin, nonce: "n".repeat(24), exp: NOW + 3_600_000 });
  assert.equal(check(ticket).reason, "expired");
});

test("a ticket for another phone fails on this phone", () => {
  const other = issueDirectTicket({ ...input, codespaceName: "phone-b" }, { secret: SECRET, now: NOW });
  assert.equal(check(other).reason, "signature");
  // Same key but a different codespace name in the signed payload.
  const ticket = signTicket(key, { codespace: "phone-b", origin: input.origin, nonce: "n".repeat(24), exp: NOW + 10_000 });
  assert.equal(check(ticket).reason, "phone");
});

test("a bad or changed signature fails", () => {
  const ticket = issueDirectTicket(input, { secret: SECRET, now: NOW })!;
  const [part, sig] = ticket.split(".");
  assert.equal(check(`${part}.${sig.slice(0, -2)}AA`).reason, "signature");
  assert.equal(check(`${part}.`).reason, "signature");
  const otherKey = issueDirectTicket(input, { secret: "t".repeat(40), now: NOW });
  assert.equal(check(otherKey).reason, "signature");
});

test("a changed field fails", () => {
  const ticket = issueDirectTicket(input, { secret: SECRET, now: NOW })!;
  const [part, sig] = ticket.split(".");
  const payload = JSON.parse(Buffer.from(part, "base64url").toString());
  payload.userId = 8;
  assert.equal(check(`${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${sig}`).reason, "signature");
});

test("a reused nonce fails", () => {
  const nonces = createNonceStore();
  const ticket = issueDirectTicket(input, { secret: SECRET, now: NOW });
  assert.equal(check(ticket, { nonces }).ok, true);
  assert.equal(check(ticket, { nonces }).reason, "replay");
});

test("a wrong or missing Origin fails", () => {
  assert.equal(check(issueDirectTicket(input, { secret: SECRET, now: NOW }), { origin: "https://evil.example" }).reason, "origin");
  assert.equal(check(issueDirectTicket(input, { secret: SECRET, now: NOW }), { origin: undefined as unknown as string }).reason, "origin");
});

test("malformed tickets fail with no throw", () => {
  for (const value of [undefined, "", "abc", "a.b.c", "x".repeat(3000), 42]) assert.equal(check(value as string).ok, false);
});

test("a full nonce store refuses new tickets", () => {
  const nonces = createNonceStore(1);
  assert.equal(nonces.claim("a".repeat(16), NOW + 1000, NOW), true);
  assert.equal(nonces.claim("b".repeat(16), NOW + 1000, NOW), false);
  assert.equal(nonces.claim("b".repeat(16), NOW + 1000, NOW + 2000), true);
});

test("the rate limit allows 20 tries a minute per address", () => {
  const allow = createRateLimiter({ max: 20, windowMs: 60_000 });
  for (let i = 0; i < 20; i++) assert.equal(allow("1.2.3.4", NOW), true);
  assert.equal(allow("1.2.3.4", NOW), false);
  assert.equal(allow("5.6.7.8", NOW), true);
  assert.equal(allow("1.2.3.4", NOW + 60_000), true);
});

test("no secret or a short secret gives no key and no ticket", () => {
  assert.equal(phoneDirectKey("phone-a", ""), undefined);
  assert.equal(phoneDirectKey("phone-a", "short"), undefined);
  assert.equal(issueDirectTicket(input, { secret: "" }), undefined);
  assert.equal(directKeyFile("bad name;rm", SECRET), undefined);
  assert.notEqual(phoneDirectKey("phone-a", SECRET), phoneDirectKey("phone-b", SECRET));
  assert.match(directKeyFile("phone-a", SECRET)!, /^[0-9a-f]{64}\nphone-a\n$/);
});

test("upload tickets: valid once, locked to their kind, phone and time", async () => {
  const { issueUploadTicket } = await import("./direct-ticket.ts");
  const { verifyUploadTicket } = await import("../../phone/runner/direct-ticket.mjs");
  const files = [{ name: "a.apk", size: 10, sha256: "a".repeat(64) }];
  const upload = { codespaceName: "phone-a", phoneId: "ph_a", userId: 7, args: ["install", "-r", "@file0"], timeout_s: 120, files };
  const nonces = createNonceStore();
  const issued = issueUploadTicket(upload, { secret: SECRET, now: NOW })!;
  const verify = (ticket: string | undefined, over = {}) => verifyUploadTicket(key, ticket, { codespace: "phone-a", nonces, now: NOW, ...over });
  const ok = verify(issued.ticket);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.payload.args, upload.args);
  assert.deepEqual(ok.payload.files, files);
  assert.equal(verify(issued.ticket).reason, "replay");
  assert.equal(verify(issueUploadTicket(upload, { secret: SECRET, now: NOW - 61_000 })!.ticket).reason, "expired");
  assert.equal(verify(issueUploadTicket({ ...upload, codespaceName: "phone-b" }, { secret: SECRET, now: NOW })!.ticket).reason, "signature");
  // A stream ticket never opens an upload, and an upload ticket never opens a stream.
  assert.equal(verify(issueDirectTicket(input, { secret: SECRET, now: NOW })).reason, "signature");
  assert.equal(check(issueUploadTicket(upload, { secret: SECRET, now: NOW })!.ticket).reason, "signature");
  // Changed args break the signature.
  const [part, sig] = issueUploadTicket(upload, { secret: SECRET, now: NOW })!.ticket.split(".");
  const payload = JSON.parse(Buffer.from(part, "base64url").toString());
  payload.args = ["shell", "rm", "-rf", "/sdcard"];
  assert.equal(verify(`${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${sig}`).reason, "signature");
  assert.equal(issueUploadTicket(upload, {}), undefined);
});

test("runnerSecret is deterministic per codespace, separate from the direct key, and absent without a secret", async () => {
  const { runnerSecret } = await import("./direct-ticket.ts");
  const a = runnerSecret("phone-a", SECRET)!;
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(runnerSecret("phone-a", SECRET), a);
  assert.notEqual(runnerSecret("phone-b", SECRET), a);
  assert.notEqual(runnerSecret("phone-a", "t".repeat(40)), a);
  assert.notEqual(phoneDirectKey("phone-a", SECRET), a);
  assert.equal(runnerSecret("phone-a", ""), undefined);
  assert.equal(runnerSecret("phone-a", "short"), undefined);
  assert.equal(runnerSecret("bad/name", SECRET), undefined);
});

test("the server's runner key fingerprint matches what the runner reports in /health", async () => {
  const { createRunnerKey } = await import("../../phone/runner/runner-key.mjs");
  const key = runnerSecret("space-a", "s".repeat(40))!;
  const runner = createRunnerKey({ file: "/k", read: async () => `${key}\n` });
  await runner.load();
  assert.equal(await runner.fingerprint(), runnerKeyFingerprint(key));
  assert.equal(runnerKeyFingerprint(undefined), null);
  assert.notEqual(runnerKeyFingerprint(runnerSecret("space-a", "t".repeat(40))), runnerKeyFingerprint(key));
});

test("an agent ticket checks signature, kind, expiry, phone and fields, and works once", () => {
  const secret = "s".repeat(40);
  const key = phoneDirectKey("phone-a", secret)!;
  const now = 1_000_000;
  const input = { codespaceName: "phone-a", phoneId: "ph_a", userId: 7, keyId: 3, quality: "bot", control: false };
  const { ticket, exp } = issueAgentTicket(input, { secret, now })!;
  assert.equal(exp, now + 30_000);
  const check = (value: string, at = now, codespace = "phone-a", nonces = createNonceStore()) => verifyAgentTicket(key, value, { codespace, nonces, now: at });

  const good = check(ticket);
  assert.equal(good.ok, true);
  if (good.ok) assert.deepEqual({ userId: good.payload.userId, keyId: good.payload.keyId, control: good.payload.control, quality: good.payload.quality }, { userId: 7, keyId: 3, control: false, quality: "bot" });
  const nonces = createNonceStore();
  assert.equal(check(ticket, now, "phone-a", nonces).ok, true);
  assert.deepEqual(check(ticket, now, "phone-a", nonces), { ok: false, reason: "replay" });
  assert.deepEqual(check(ticket, exp), { ok: false, reason: "expired" });
  assert.deepEqual(check(ticket, now, "phone-b"), { ok: false, reason: "phone" });

  // The labels keep the kinds apart: a browser ticket is not an agent ticket, and the reverse.
  const browser = issueDirectTicket({ codespaceName: "phone-a", phoneId: "ph_a", userId: 7, sessionId: "s", quality: "bot", origin: "https://emuly.xyz" }, { secret, now })!;
  assert.deepEqual(check(browser), { ok: false, reason: "signature" });
  assert.deepEqual(verifyTicket(key, ticket, { codespace: "phone-a", origin: "https://emuly.xyz", nonces: createNonceStore(), now }), { ok: false, reason: "signature" });

  // A changed payload breaks the signature; a signed payload with a missing field is refused.
  const [part, sig] = ticket.split(".");
  const flipped = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(part!, "base64url").toString()), control: true })).toString("base64url");
  assert.deepEqual(check(`${flipped}.${sig}`), { ok: false, reason: "signature" });
  const noControl = signAgentTicket(key, { codespace: "phone-a", phoneId: "ph_a", userId: 7, keyId: 3, quality: "bot", nonce: "n".repeat(24), exp });
  assert.deepEqual(check(noControl), { ok: false, reason: "format" });
  assert.equal(issueAgentTicket(input, { secret: "short", now }), undefined, "no ticket without the direct secret");
});
