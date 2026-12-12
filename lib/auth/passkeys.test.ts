import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateHosted } from "../data/hosted-migrations.ts";
import {
  CHALLENGE_MAX_AGE, consumeChallenge, deletePasskey, findPasskey, insertPasskey, listPasskeys, passkeyName,
  passkeyRelyingParty, passkeySignInBlock, recordPasskeyUse, storeChallenge,
} from "./passkeys.ts";

const CHALLENGE = "a".repeat(43);
const NOW = Date.parse("2026-12-12T10:00:00Z");

async function database() {
  const db = createClient({ url: "file::memory:" });
  await migrateHosted(db);
  for (const id of [1, 2]) await db.execute({ sql: `INSERT INTO users
    (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at, refresh_expires_at)
    VALUES (?, ?, 'fixture', ?, 'codespace', '2026-11-01', '2026-11-01', '2027-05-01T00:00:00Z')`, args: [id, id, Buffer.from("x")] });
  return db;
}
const key = (id: string, userId: number) => ({ id, userId, publicKey: new Uint8Array([1, 2, 3]), signCount: 0,
  transports: ["internal", "hybrid"], aaguid: "08987058-cadc-4b81-b6e1-30de50dcbe96" });

test("a challenge works once, for its purpose and user, and only for 5 minutes", async () => {
  const db = await database();
  await storeChallenge(db, CHALLENGE, "login", null, NOW);
  assert.equal(await consumeChallenge(db, CHALLENGE, "login", null, NOW + 1000), true);
  assert.equal(await consumeChallenge(db, CHALLENGE, "login", null, NOW + 1000), false, "second use");

  await storeChallenge(db, CHALLENGE, "login", null, NOW);
  assert.equal(await consumeChallenge(db, CHALLENGE, "login", null, NOW + CHALLENGE_MAX_AGE * 1000 + 1), false, "expired");

  await storeChallenge(db, CHALLENGE, "register", 1, NOW);
  assert.equal(await consumeChallenge(db, CHALLENGE, "register", 2, NOW), false, "other user");
  await storeChallenge(db, CHALLENGE, "register", 1, NOW);
  assert.equal(await consumeChallenge(db, CHALLENGE, "login", null, NOW), false, "other purpose");
  assert.equal(await consumeChallenge(db, "short", "login", null, NOW), false, "malformed");
  assert.equal(await consumeChallenge(db, undefined, "login", null, NOW), false, "missing");
});

test("a user lists and removes only their own passkeys", async () => {
  const db = await database();
  await insertPasskey(db, key("mine", 1), NOW);
  await insertPasskey(db, key("theirs", 2), NOW);
  assert.deepEqual((await listPasskeys(db, 1)).map(item => [item.id, item.name]), [["mine", "Windows Hello"]]);
  assert.equal(await deletePasskey(db, 1, "theirs"), false);
  assert.ok(await findPasskey(db, "theirs"));
  assert.equal(await deletePasskey(db, 1, "mine"), true);
  assert.equal(await findPasskey(db, "mine"), null, "a removed passkey stops at once");
});

test("findPasskey returns the key bytes, transports and the gate fields; use is recorded", async () => {
  const db = await database();
  await insertPasskey(db, { ...key("k", 1), backedUp: false, deviceType: "singleDevice" }, NOW);
  await recordPasskeyUse(db, "k", 7, true, NOW);
  const found = await findPasskey(db, "k");
  assert.deepEqual([...found!.publicKey], [1, 2, 3]);
  assert.deepEqual(found!.transports, ["internal", "hybrid"]);
  assert.equal(found!.signCount, 7);
  assert.equal(found!.blocked, false);
  assert.equal((await listPasskeys(db, 1))[0]!.lastUsedAt, new Date(NOW).toISOString());
  const flags = (await db.execute("SELECT backed_up, device_type FROM passkeys")).rows[0]!;
  assert.deepEqual([flags.backed_up, flags.device_type], [1, "singleDevice"], "a passkey that later syncs is marked backed up");
});

test("expired challenges are removed only on a cleanup call", async () => {
  const db = await database();
  await storeChallenge(db, "b".repeat(43), "login", null, NOW, false);
  const later = NOW + CHALLENGE_MAX_AGE * 1000 + 1;
  await storeChallenge(db, CHALLENGE, "login", null, later, false);
  const count = async () => (await db.execute("SELECT count(*) AS n FROM webauthn_challenges")).rows[0]!.n;
  assert.equal(await count(), 2);
  await storeChallenge(db, "c".repeat(43), "login", null, later, true);
  assert.equal(await count(), 2, "the expired row is gone and the new one is in");
});

test("blocked users and expired GitHub refresh tokens cannot sign in with a passkey", () => {
  assert.equal(passkeySignInBlock({ blocked: false, refreshExpiresAt: "2027-01-01T00:00:00Z" }, NOW), null);
  assert.equal(passkeySignInBlock({ blocked: true, refreshExpiresAt: "2027-01-01T00:00:00Z" }, NOW), "blocked");
  assert.equal(passkeySignInBlock({ blocked: false, refreshExpiresAt: "2026-12-01T00:00:00Z" }, NOW), "passkey_expired");
  assert.equal(passkeySignInBlock({ blocked: false, refreshExpiresAt: null }, NOW), "passkey_expired");
});

test("passkeys are on for emuly.xyz and localhost only, and never in self-host", () => {
  assert.deepEqual(passkeyRelyingParty("https://emuly.xyz", false), { rpID: "emuly.xyz", origin: "https://emuly.xyz" });
  assert.deepEqual(passkeyRelyingParty("http://localhost:4321", false), { rpID: "localhost", origin: "http://localhost:4321" });
  assert.equal(passkeyRelyingParty("https://emuly-git-dev.vercel.app", false), null);
  assert.equal(passkeyRelyingParty("http://localhost:4321", true), null);
  assert.equal(passkeyName("unknown"), "Passkey");
});
