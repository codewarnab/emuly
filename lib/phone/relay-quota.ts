import type { Client } from "@libsql/client";

/** Rows of relay_upload_bytes older than this many days are deleted on write. */
export const RELAY_KEEP_DAYS = 7;

/**
 * APK bytes one user may send through the Vercel relay each UTC day. Shared by the browser and every agent key.
 * Only relay APK chunks count: adb, screenshots, the UI tree, direct chunks and URL installs never do.
 * There is no size limit per file: a file larger than what is left goes straight to the phone instead.
 * EMULY_RELAY_DAILY_MB changes it (a positive whole number of MB).
 */
export const RELAY_DAILY_BYTES = 500 * 1024 * 1024;

/** The daily relay limit in bytes, from EMULY_RELAY_DAILY_MB when it is valid. */
export function relayDailyLimit(value = process.env.EMULY_RELAY_DAILY_MB): number {
  const mb = Number(value);
  return value && Number.isSafeInteger(mb) && mb > 0 ? mb * 1024 * 1024 : RELAY_DAILY_BYTES;
}

/** Relay bytes this user has left today. Never below 0. */
export async function relayAllowance(database: Client, userId: number, now = Date.now(), limit = relayDailyLimit()) {
  const used = await relayBytesToday(database, userId, now);
  return { used, limit, left: Math.max(0, limit - used), resetsAt: `${relayDay(now + 86_400_000)}T00:00:00.000Z` };
}

/** The UTC day of `now`, as YYYY-MM-DD. */
export function relayDay(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** APK bytes this user sent through the Vercel relay on the UTC day of `now`. */
export async function relayBytesToday(database: Client, userId: number, now = Date.now()): Promise<number> {
  const row = (await database.execute({ sql: "SELECT bytes FROM relay_upload_bytes WHERE user_id = ? AND day = ?",
    args: [userId, relayDay(now)] })).rows[0];
  return row ? Number(row.bytes) : 0;
}

/**
 * Adds `bytes` to this user's relay total for today, and deletes rows older than RELAY_KEEP_DAYS.
 * Returns the new total for today.
 */
export async function addRelayBytes(database: Client, userId: number, bytes: number, now = Date.now()): Promise<number> {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return relayBytesToday(database, userId, now);
  const day = relayDay(now);
  const oldest = relayDay(now - RELAY_KEEP_DAYS * 86_400_000);
  const [, total] = await database.batch([
    { sql: "DELETE FROM relay_upload_bytes WHERE day < ?", args: [oldest] },
    { sql: `INSERT INTO relay_upload_bytes (user_id, day, bytes) VALUES (?, ?, ?)
      ON CONFLICT(user_id, day) DO UPDATE SET bytes = bytes + excluded.bytes RETURNING bytes`, args: [userId, day, bytes] },
  ], "write");
  return Number(total!.rows[0]!.bytes);
}

export type RelayAllowance = Awaited<ReturnType<typeof relayAllowance>>;

/** An agent upload above this size gets a direct ticket even without ?direct=1 (GitHub's port proxy takes 16 MiB at most). */
export const DIRECT_DEFAULT_BYTES = 16 * 1024 * 1024;

/**
 * Relay APK installs one user may start each UTC day without asking for a direct link. A few small uploads stay easy;
 * after this many, an agent must ask for ?direct=1.
 */
export const RELAY_DAILY_UPLOADS = 10;
export type RelayUploads = { used: number; limit: number; resetsAt: string };

/** The first accepted transfer wins across retries and server instances. A cache offer can still receive chunks. */
export async function recordInstallRoute(database: Client, { phoneId, operationId, sentVia, directError }: {
  phoneId: string; operationId: string; sentVia: "relay" | "gh_ssh"; directError: string;
}, now = Date.now()) {
  await database.execute({ sql: `UPDATE events SET meta = json_set(meta, '$.sent_via', ?, '$.direct_error', ?, '$.sent_at', ?)
      WHERE phone_id = ? AND kind = 'action' AND CASE WHEN json_valid(meta) THEN json_extract(meta, '$.operation_id') = ?
        AND json_extract(meta, '$.path') IN ('direct', 'cached') AND json_extract(meta, '$.sent_via') IS NULL END`,
    args: [sentVia, directError, new Date(now).toISOString(), phoneId, operationId] });
}

/** Relay starts and unsolicited tickets count at create. Explicit fallbacks count on first use, even across midnight. */
export async function relayUploads(database: Client, userId: number, now = Date.now()): Promise<RelayUploads> {
  const row = (await database.execute({ sql: `SELECT count(*) AS n FROM events WHERE user_id = ? AND kind = 'action'
    AND CASE WHEN json_valid(meta) THEN CASE
      WHEN json_extract(meta, '$.path') = 'relay' OR json_extract(meta, '$.unasked_direct') = 1 THEN ts
      WHEN json_extract(meta, '$.sent_via') = 'relay' THEN coalesce(json_extract(meta, '$.sent_at'), ts)
    END END >= ?`, args: [userId, `${relayDay(now)}T00:00:00.000Z`] })).rows[0];
  return { used: Number(row?.n ?? 0), limit: RELAY_DAILY_UPLOADS, resetsAt: `${relayDay(now + 86_400_000)}T00:00:00.000Z` };
}

/** Why a client could not send straight to the phone, from X-Emuly-Direct-Error. */
const DIRECT_ERROR = /^(?:dns|timeout|refused|reset|tls|other|no_ticket|http_\d{3})$/;
export const directErrorOf = (header: string | null) => header === null ? "not_reported" : DIRECT_ERROR.test(header) ? header : "other";

/**
 * Pure: what a client that asked for ?direct=1 must know before it falls back to the relay. When `spent`, the CLI sends
 * through `gh codespace ssh` first. The relay stays open up to the daily bytes, because a client may have no gh.
 */
export function relayFallback(allowance: RelayAllowance, uploads: RelayUploads) {
  const spent = uploads.used >= uploads.limit;
  return { spent, uploads_today: uploads.used, upload_limit: uploads.limit, left_bytes: allowance.left, resets_at: uploads.resetsAt,
    ...(spent ? { next: "Send the chunks to direct.url. If blocked, keep this upload open and use the Emuly chunk URL within the remaining byte allowance. Only if switching to the CLI, POST <id>/cancel first, then run emuly install <phone> app.apk to try GitHub CLI (gh)." } : {}) };
}

/**
 * Pure: the 429 body after RELAY_DAILY_UPLOADS. Each client must understand it with no other page: `message` says what
 * to do (the CLI prints it), `fix` is the exact next request, and `steps` holds the rest of the direct upload.
 * The refused install is cancelled, so `fix.body` has a new key: the old key would return the cancelled install.
 */
export function directRequiredBody(phoneId: string, uploads: RelayUploads, body: Record<string, unknown>, isCli: boolean) {
  const path = `/v1/phones/${phoneId}/app-installs`;
  return {
    error: "direct_upload_required",
    message: `You started ${uploads.used} APK uploads through the Emuly relay today. The limit is ${uploads.limit} a day, and it resets at ${uploads.resetsAt}. `
      + "Do not wait: uploads straight to the phone still work now. "
      + (isCli ? "This emuly.mjs is old. It updates itself, so run the same command again. If the error comes back, download emuly.mjs again from /v1/cli."
        : `Send fix (POST ${path}?direct=1), then follow steps. Or run emuly install <phone> app.apk, which does all of this.`),
    uploads_today: uploads.used, upload_limit: uploads.limit, resets_at: uploads.resetsAt,
    fix: { method: "POST", path: `${path}?direct=1`, body },
    steps: [
      "Send fix. The answer has id and direct: {url, ticket}. If it has cached: true, skip to the last step.",
      "PUT each 4 MiB chunk to <direct.url>/app-installs/<id>/content with the headers Authorization: Emuly-Chunk <direct.ticket>, "
        + "Content-Type: application/octet-stream, X-Upload-Offset and X-Chunk-Sha256. Do not send your Emuly key there.",
      `If a direct chunk fails, GET ${path}/<id>?direct=1 once for a new ticket. If it fails again and you want to switch to the CLI, POST ${path}/<id>/cancel, then run emuly install <phone> app.apk, which can send through the GitHub CLI (gh). `
        + `For curl or without gh, keep the install open and PUT the remaining chunks to ${path}/<id>/content with X-Emuly-Direct-Error: dns, timeout, refused, reset, tls or http_<status>.`,
      `POST ${path}/<id>/complete, then poll GET ${path}/<id>.`,
    ],
  };
}

/**
 * Pure: the 429 body when an upload would pass the daily relay limit. It names the ways that cost the relay
 * nothing, so the agent or the user keeps working: direct chunks, emuly install, emuly dev with local adb, a URL.
 * Only the relay path for APKs stops. adb, screenshots and every other route keep working.
 */
export function relayQuotaBody(phoneId: string, allowance: RelayAllowance, directPossible: boolean) {
  const mb = (bytes: number) => Math.floor(bytes / (1024 * 1024));
  const path = `/v1/phones/${phoneId}/app-installs`;
  return {
    error: "relay_quota_exceeded",
    message: `You sent ${mb(allowance.used)} MB of APKs through the Emuly relay today. The limit is ${mb(allowance.limit)} MB a day, `
      + `and it resets at ${allowance.resetsAt}. Other phone actions still work. `
      + (directPossible
        ? `Send the APK straight to the phone: POST ${path}?direct=1, then PUT the chunks to the direct url in the answer, or run emuly install. `
        : `This phone cannot take direct uploads yet: POST /v1/phones/${phoneId}/apps/update first, then use ${path}?direct=1. `)
      + `If your network blocks that address, emuly install sends the APK through the GitHub CLI (gh). Other ways with no limit: emuly dev with local adb install, or POST ${path} with {"source":"url"} for an APK at an HTTPS URL.`,
    used_bytes: allowance.used, limit_bytes: allowance.limit, left_bytes: allowance.left, resets_at: allowance.resetsAt,
    fix: directPossible ? { method: "POST", path: `${path}?direct=1` } : { method: "POST", path: `/v1/phones/${phoneId}/apps/update` },
  };
}
