import type { DatabaseQueries } from "../data/async-database.ts";
import { sha256 } from "./crypto-core.ts";

/** A challenge lives 5 minutes, like the OAuth state cookie. */
export const CHALLENGE_MAX_AGE = 5 * 60;
/** The "Add a passkey" card shows on a dashboard view within 1 hour of a GitHub sign-in. */
export const PASSKEY_OFFER_MAX_AGE = 60 * 60;
/** 400 days, the browser cap for cookie lifetime. */
export const PASSKEY_DEVICE_MAX_AGE = 400 * 24 * 60 * 60;
export type ChallengePurpose = "register" | "login";

/** Passkeys bind to one domain (the RP ID). Self-host has no session cookie, and preview hosts
    would make passkeys that never work on emuly.xyz, so only production and localhost have them. */
export function passkeyRelyingParty(baseUrl: string, selfHost: boolean) {
  if (selfHost) return null;
  const url = new URL(baseUrl);
  const host = url.hostname;
  if (host !== "localhost" && host !== "emuly.xyz") return null;
  return { rpID: host, origin: url.origin };
}

/** Stores only the hash. The raw value goes to the browser in a cookie and to the authenticator.
    login-options needs no sign-in, so expired rows are cleaned on about 1 call in 10, not on each call:
    that keeps a scripted loop at one write per call. consumeChallenge checks expiry itself. */
export async function storeChallenge(db: DatabaseQueries, challenge: string, purpose: ChallengePurpose, userId: number | null,
  now = Date.now(), cleanup = Math.random() < 0.1) {
  if (cleanup) await db.execute({ sql: "DELETE FROM webauthn_challenges WHERE expires_at < ?", args: [new Date(now).toISOString()] });
  await db.execute({ sql: "INSERT INTO webauthn_challenges (hash, purpose, user_id, expires_at) VALUES (?, ?, ?, ?)",
    args: [sha256(challenge), purpose, userId, new Date(now + CHALLENGE_MAX_AGE * 1000).toISOString()] });
}

/** True once per challenge: the row is deleted in the same statement that reads it. */
export async function consumeChallenge(db: DatabaseQueries, challenge: string | undefined, purpose: ChallengePurpose,
  userId: number | null, now = Date.now()) {
  if (!challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return false;
  const row = (await db.execute({ sql: "DELETE FROM webauthn_challenges WHERE hash = ? RETURNING purpose, user_id, expires_at",
    args: [sha256(challenge)] })).rows[0] as unknown as { purpose: string; user_id: number | null; expires_at: string } | undefined;
  return !!row && row.purpose === purpose && row.user_id === userId && Date.parse(row.expires_at) > now;
}

export type PasskeySummary = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

export async function listPasskeys(db: DatabaseQueries, userId: number): Promise<PasskeySummary[]> {
  const rows = (await db.execute({ sql: `SELECT credential_id, name, created_at, last_used_at FROM passkeys
    WHERE user_id = ? ORDER BY created_at`, args: [userId] })).rows as unknown as
    { credential_id: string; name: string; created_at: string; last_used_at: string | null }[];
  return rows.map(row => ({ id: row.credential_id, name: row.name, createdAt: row.created_at, lastUsedAt: row.last_used_at }));
}

export async function passkeyIds(db: DatabaseQueries, userId: number) {
  const rows = (await db.execute({ sql: "SELECT credential_id, transports FROM passkeys WHERE user_id = ?", args: [userId] }))
    .rows as unknown as { credential_id: string; transports: string | null }[];
  return rows.map(row => ({ id: row.credential_id, transports: parseTransports(row.transports) }));
}

export async function insertPasskey(db: DatabaseQueries, passkey: { id: string; userId: number; publicKey: Uint8Array;
  signCount: number; transports: string[] | undefined; aaguid: string; backedUp?: boolean; deviceType?: string }, now = Date.now()) {
  await db.execute({ sql: `INSERT INTO passkeys (credential_id, user_id, public_key, sign_count, transports, aaguid, name, created_at,
    backed_up, device_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, args: [passkey.id, passkey.userId, Buffer.from(passkey.publicKey),
    passkey.signCount, passkey.transports ? JSON.stringify(passkey.transports) : null, passkey.aaguid, passkeyName(passkey.aaguid),
    new Date(now).toISOString(), passkey.backedUp === undefined ? null : Number(passkey.backedUp), passkey.deviceType ?? null] });
}

/** Deletes only a passkey that belongs to this user. */
export async function deletePasskey(db: DatabaseQueries, userId: number, credentialId: string) {
  const result = await db.execute({ sql: "DELETE FROM passkeys WHERE credential_id = ? AND user_id = ?", args: [credentialId, userId] });
  return result.rowsAffected > 0;
}

export type StoredPasskey = { id: string; userId: number; publicKey: Uint8Array<ArrayBuffer>; signCount: number; transports: string[] | undefined;
  blocked: boolean; refreshExpiresAt: string | null };

export async function findPasskey(db: DatabaseQueries, credentialId: string): Promise<StoredPasskey | null> {
  const row = (await db.execute({ sql: `SELECT p.credential_id, p.user_id, p.public_key, p.sign_count, p.transports,
    u.blocked, u.refresh_expires_at FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.credential_id = ?`,
    args: [credentialId] })).rows[0] as unknown as { credential_id: string; user_id: number; public_key: ArrayBuffer;
    sign_count: number; transports: string | null; blocked: number; refresh_expires_at: string | null } | undefined;
  if (!row) return null;
  return { id: row.credential_id, userId: row.user_id, publicKey: new Uint8Array(row.public_key.slice(0)), signCount: row.sign_count,
    transports: parseTransports(row.transports), blocked: !!row.blocked, refreshExpiresAt: row.refresh_expires_at };
}

/** backedUp can change: a device-bound passkey may later sync to a cloud account. */
export async function recordPasskeyUse(db: DatabaseQueries, credentialId: string, signCount: number, backedUp: boolean,
  now = Date.now()) {
  await db.execute({ sql: "UPDATE passkeys SET sign_count = ?, backed_up = ?, last_used_at = ? WHERE credential_id = ?",
    args: [signCount, Number(backedUp), new Date(now).toISOString(), credentialId] });
}

/** A passkey cannot renew GitHub access. Without a live refresh token the user must go through GitHub. */
export function passkeySignInBlock(passkey: Pick<StoredPasskey, "blocked" | "refreshExpiresAt">, now = Date.now()) {
  if (passkey.blocked) return "blocked" as const;
  if (!passkey.refreshExpiresAt || !(Date.parse(passkey.refreshExpiresAt) > now)) return "passkey_expired" as const;
  return null;
}

function parseTransports(value: string | null): string[] | undefined {
  if (!value) return undefined;
  try {
    const list: unknown = JSON.parse(value);
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : undefined;
  } catch { return undefined; }
}

/** Common providers from the community AAGUID list. Others get a plain name. */
const PROVIDERS: Record<string, string> = {
  "08987058-cadc-4b81-b6e1-30de50dcbe96": "Windows Hello",
  "9ddd1817-af5a-4672-a2b9-3e3dd95000a9": "Windows Hello",
  "6028b017-b1d4-4c02-b4b3-afcdafc96bb2": "Windows Hello",
  "fbfc3007-154e-4ecc-8c0b-6e020557d7bd": "iCloud Keychain",
  "dd4ec289-e01d-41c9-bb89-70fa845d4bf2": "iCloud Keychain",
  "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4": "Google Password Manager",
  "adce0002-35bc-c60a-648b-0b25f1f05503": "Chrome on Mac",
  "bada5566-a7aa-401f-bd96-45619a55120d": "1Password",
  "d548826e-79b4-db40-a3d8-11116f7e8349": "Bitwarden",
  "531126d6-e717-415c-9320-3d9aa6981239": "Dashlane",
  "b84e4048-15dc-4dd0-8640-f4f60813c8af": "NordPass",
  "53414d53-554e-4700-0000-000000000000": "Samsung Pass",
};

export function passkeyName(aaguid: string) {
  return PROVIDERS[aaguid.toLowerCase()] ?? "Passkey";
}
