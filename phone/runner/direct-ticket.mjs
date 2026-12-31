// Signed tickets for the direct (public) stream port. Emuly signs; the runner checks.
// The same file runs on the server (lib/phone/direct-ticket.ts) and in the codespace.
// Format: base64url(JSON payload) "." base64url(HMAC-SHA256(ticketKey, payload part)).
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const TICKET_TTL_MS = 30_000;
const KEY_LABEL = "emuly-direct-ticket-v1";
const MAX_TICKET_LENGTH = 2048;
/** A call ticket holds the request path and headers. */
const MAX_CALL_TICKET_LENGTH = 12_288;

/** The ticket key comes from the phone key, so a leaked ticket key does not give the phone key. */
export function ticketKey(phoneKey) { return labelKey(phoneKey, KEY_LABEL); }

/** One key per ticket kind, so a ticket of one kind never verifies as another kind. */
function labelKey(phoneKey, label) {
  if (typeof phoneKey !== "string" || !/^[0-9a-f]{64}$/.test(phoneKey)) throw new Error("invalid phone key");
  return createHmac("sha256", Buffer.from(phoneKey, "hex")).update(label).digest();
}

const mac = (key, part) => createHmac("sha256", key).update(part).digest();

/**
 * The shared first checks of every ticket kind: length, shape, signature, then a JSON object payload.
 * Returns { ok: true, payload } or { ok: false, reason }.
 */
function readSigned(key, ticket, maxLength) {
  if (typeof ticket !== "string" || ticket.length > maxLength) return { ok: false, reason: "format" };
  const dot = ticket.indexOf(".");
  if (dot < 1 || dot !== ticket.lastIndexOf(".")) return { ok: false, reason: "format" };
  const part = ticket.slice(0, dot);
  const given = Buffer.from(ticket.slice(dot + 1), "base64url");
  const expected = mac(key, part);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: "signature" };
  let payload;
  try { payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8")); }
  catch { return { ok: false, reason: "format" }; }
  if (!payload || typeof payload !== "object") return { ok: false, reason: "format" };
  return { ok: true, payload };
}

/** payload: { codespace, phoneId, userId, sessionId, quality, origin, nonce, exp } */
export function signTicket(phoneKey, payload) {
  const part = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${part}.${mac(ticketKey(phoneKey), part).toString("base64url")}`;
}

/**
 * Checks in a fixed order: signature, expiry, codespace, nonce, origin.
 * Returns { ok: true, payload } or { ok: false, reason }. Callers never show the reason to the client.
 */
export function verifyTicket(phoneKey, ticket, { codespace, origin, nonces, now = Date.now() }) {
  const read = readSigned(ticketKey(phoneKey), ticket, MAX_TICKET_LENGTH);
  if (!read.ok) return read;
  const { payload } = read;
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= now || payload.exp > now + TICKET_TTL_MS + 5_000) return { ok: false, reason: "expired" };
  if (payload.codespace !== codespace) return { ok: false, reason: "phone" };
  if (typeof payload.nonce !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(payload.nonce) || !nonces.claim(payload.nonce, payload.exp, now)) {
    return { ok: false, reason: "replay" };
  }
  if (typeof payload.origin !== "string" || payload.origin !== origin) return { ok: false, reason: "origin" };
  return { ok: true, payload };
}

/** Remembers each nonce until its ticket expires. A full store refuses new tickets (fail closed). */
export function createNonceStore(limit = 10_000) {
  const seen = new Map();
  return {
    claim(nonce, exp, now = Date.now()) {
      for (const [key, until] of seen) if (until <= now) seen.delete(key);
      if (seen.has(nonce) || seen.size >= limit) return false;
      seen.set(nonce, exp);
      return true;
    },
    get size() { return seen.size; },
  };
}

/** At most `max` tries per key in each window. */
export function createRateLimiter({ max = 20, windowMs = 60_000 } = {}) {
  const tries = new Map();
  return function allow(key, now = Date.now()) {
    if (tries.size > 10_000) for (const [k, v] of tries) if (v.until <= now) tries.delete(k);
    const entry = tries.get(key);
    if (!entry || entry.until <= now) { tries.set(key, { count: 1, until: now + windowMs }); return true; }
    return ++entry.count <= max;
  };
}

// Upload tickets: one adb file command on `PUT /adb` of the direct port. A separate key label,
// so a stream ticket never opens an upload and an upload ticket never opens a stream.
export const UPLOAD_TICKET_TTL_MS = 60_000;
const UPLOAD_KEY_LABEL = "emuly-upload-ticket-v1";
const MAX_UPLOAD_TICKET_LENGTH = 16_384;

const uploadKey = phoneKey => labelKey(phoneKey, UPLOAD_KEY_LABEL);

/** payload: { kind: "upload", codespace, phoneId, userId, args, timeout_s, files: [{ name, size, sha256 }], nonce, exp } */
export function signUploadTicket(phoneKey, payload) {
  const part = Buffer.from(JSON.stringify({ ...payload, kind: "upload" })).toString("base64url");
  return `${part}.${mac(uploadKey(phoneKey), part).toString("base64url")}`;
}

/**
 * Checks signature, kind, expiry, codespace, file list, then nonce (last, so a bad ticket does not use a nonce slot).
 * Returns { ok: true, payload } or { ok: false, reason }.
 */
export function verifyUploadTicket(phoneKey, ticket, { codespace, nonces, now = Date.now() }) {
  const read = readSigned(uploadKey(phoneKey), ticket, MAX_UPLOAD_TICKET_LENGTH);
  if (!read.ok) return read;
  const { payload } = read;
  if (payload.kind !== "upload") return { ok: false, reason: "format" };
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= now || payload.exp > now + UPLOAD_TICKET_TTL_MS + 5_000) return { ok: false, reason: "expired" };
  if (payload.codespace !== codespace) return { ok: false, reason: "phone" };
  if (!Array.isArray(payload.args) || !Array.isArray(payload.files) || !payload.files.length
    || !payload.files.every(file => file && typeof file.name === "string" && Number.isSafeInteger(file.size) && file.size >= 0
      && typeof file.sha256 === "string" && /^[0-9a-f]{64}$/.test(file.sha256))) return { ok: false, reason: "format" };
  if (typeof payload.nonce !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(payload.nonce) || !nonces.claim(payload.nonce, payload.exp, now)) {
    return { ok: false, reason: "replay" };
  }
  return { ok: true, payload };
}

// Chunk tickets: the browser PUTs APK chunks of one Apps installation to
// `PUT /app-installs/<operationId>/content` on the direct port. A separate key label, so a
// chunk ticket never opens a stream or an adb upload. One ticket covers every chunk of one
// operation, so it has no nonce. It is bound to the operation, the codespace and the page origin.
export const CHUNK_TICKET_TTL_MS = 600_000;
const CHUNK_KEY_LABEL = "emuly-chunk-ticket-v1";

const chunkKey = phoneKey => labelKey(phoneKey, CHUNK_KEY_LABEL);

/** payload: { codespace, phoneId, userId, operationId, origin, exp } */
export function signChunkTicket(phoneKey, payload) {
  const part = Buffer.from(JSON.stringify({ ...payload, kind: "chunk" })).toString("base64url");
  return `${part}.${mac(chunkKey(phoneKey), part).toString("base64url")}`;
}

/**
 * Checks signature, kind, expiry, codespace, operation and origin.
 * Returns { ok: true, payload } or { ok: false, reason }. Callers never show the reason to the client.
 */
export function verifyChunkTicket(phoneKey, ticket, { codespace, operationId, origin, now = Date.now() }) {
  const read = readSigned(chunkKey(phoneKey), ticket, MAX_TICKET_LENGTH);
  if (!read.ok) return read;
  const { payload } = read;
  if (payload.kind !== "chunk") return { ok: false, reason: "format" };
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= now || payload.exp > now + CHUNK_TICKET_TTL_MS + 5_000) return { ok: false, reason: "expired" };
  if (payload.codespace !== codespace) return { ok: false, reason: "phone" };
  if (typeof operationId !== "string" || payload.operationId !== operationId) return { ok: false, reason: "operation" };
  if (typeof payload.origin !== "string" || payload.origin !== origin) return { ok: false, reason: "origin" };
  return { ok: true, payload };
}

// Agent tickets: an agent with an Emuly key opens `GET /agent` on the direct port as a WebSocket
// and gets the live video (docs/live-feed-plan.md, option A). A separate key label, so a browser
// stream ticket never opens an agent feed and an agent ticket never opens a browser stream.
// An agent sends no page origin, so the ticket binds the agent key id instead. One-time, 30 s.
// The ticket only opens the socket. AGENT_FEED_MAX_MS bounds how long that socket lives.
export const AGENT_TICKET_TTL_MS = 30_000;
export const AGENT_FEED_MAX_MS = 30 * 60_000;
const AGENT_KEY_LABEL = "emuly-agent-ticket-v1";
const agentKey = phoneKey => labelKey(phoneKey, AGENT_KEY_LABEL);

/** payload: { codespace, phoneId, userId, keyId, quality, control, nonce, exp } */
export function signAgentTicket(phoneKey, payload) {
  const part = Buffer.from(JSON.stringify({ ...payload, kind: "agent" })).toString("base64url");
  return `${part}.${mac(agentKey(phoneKey), part).toString("base64url")}`;
}

/**
 * Checks signature, kind, expiry, codespace, fields, then nonce (last, so a bad ticket does not use a nonce slot).
 * Returns { ok: true, payload } or { ok: false, reason }. Callers never show the reason to the client.
 */
export function verifyAgentTicket(phoneKey, ticket, { codespace, nonces, now = Date.now() }) {
  const read = readSigned(agentKey(phoneKey), ticket, MAX_TICKET_LENGTH);
  if (!read.ok) return read;
  const { payload } = read;
  if (payload.kind !== "agent") return { ok: false, reason: "format" };
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= now || payload.exp > now + AGENT_TICKET_TTL_MS + 5_000) return { ok: false, reason: "expired" };
  if (payload.codespace !== codespace) return { ok: false, reason: "phone" };
  if (!Number.isSafeInteger(payload.userId) || !Number.isSafeInteger(payload.keyId) || typeof payload.control !== "boolean"
    || typeof payload.quality !== "string") return { ok: false, reason: "format" };
  if (typeof payload.nonce !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(payload.nonce) || !nonces.claim(payload.nonce, payload.exp, now)) {
    return { ok: false, reason: "replay" };
  }
  return { ok: true, payload };
}

// Call tickets: the Emuly server runs one private runner request (a tap, a screenshot, an adb command) through the
// direct port, because GitHub checks the owner's token on each new visit to the private port and that takes 1.4 to 2 s.
// Only the Emuly server makes and holds a call ticket: no browser, agent or CLI ever gets one, so each call still passes
// Emuly's own checks (key, user, phone, access removed). A separate key label, so no other ticket opens this door.
// One ticket allows exactly one request: it holds the method, the path with its query, the request headers and the hash of
// the body. The runner takes the headers from the ticket, never from the request. It works once and for a few seconds.
export const CALL_TICKET_TTL_MS = 15_000;
/** The runner's clock and Vercel's clock can differ a little. */
const CALL_SKEW_MS = 10_000;
/** The largest body of a call. A larger one uses the private port. */
export const CALL_MAX_BYTES = 5 * 1024 * 1024;
/** The direct port sets this on each reply of a call. Without it, the reply came from GitHub and the runner ran nothing. */
export const CALL_REPLY_HEADER = "x-emuly-direct";
/**
 * The private routes that a call may use. Not here, so only on the private port: /boot, /stop, /direct/revoke, the
 * sockets (/stream, /links/relay), and the laptop proxy and system settings.
 */
const CALL_PATHS = /^\/(?:health|screenshot|ui|tap|swipe|key|talkback|agent-device-info|adb|apps(?:\/open)?|recording(?:\/[a-z0-9/]+)?|app-installs(?:\/[0-9a-f-]{36}(?:\/(?:content|complete|cancel))?)?|file-fetches(?:\/[0-9a-f-]{36}(?:\/cancel)?)?|agent-device\/[\w./~%-]*)$/;
const CALL_METHODS = new Set(["GET", "POST", "PUT", "DELETE"]);
const CALL_KEY_LABEL = "emuly-call-ticket-v1";
const callKey = phoneKey => labelKey(phoneKey, CALL_KEY_LABEL);

/** True when a call may use this path (with its query). A dot segment is refused: a proxy could resolve it to another route. */
export function callAllowed(method, target) {
  if (!CALL_METHODS.has(method) || typeof target !== "string" || target.length > 4096 || /[^\x21-\x7e]|#|\\/.test(target)) return false;
  const path = target.split("?", 1)[0];
  return CALL_PATHS.test(path) && !/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)|%2f|%5c/i.test(path);
}

/** Headers with a meaning for the connection or the runner's own lock. A ticket that names one is refused. */
const CALL_HEADER_BLOCKED = new Set(["host", "connection", "content-length", "transfer-encoding", "upgrade", "expect", "te", "trailer",
  "keep-alive", "x-phone-secret", "x-github-token", "cookie", "x-emuly-call"]);
/** @param {unknown} headers */
function callHeadersAllowed(headers) {
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) return false;
  return Object.entries(headers).every(([name, value]) => /^[a-z0-9-]{1,64}$/.test(name) && !CALL_HEADER_BLOCKED.has(name)
    && typeof value === "string" && !/[^\t\x20-\x7e]/.test(value));
}

/** @param {string | Uint8Array | undefined} body */
export const callBodyHash = body => createHash("sha256").update(body ?? "").digest("base64url");

/** payload: { codespace, method, target, headers, body, nonce, exp }. `body` is callBodyHash of the body. */
export function signCallTicket(phoneKey, payload) {
  const part = Buffer.from(JSON.stringify({ ...payload, kind: "call" })).toString("base64url");
  const ticket = `${part}.${mac(callKey(phoneKey), part).toString("base64url")}`;
  // Node refuses request headers over 16 KB in all. The caller then uses the private port.
  return ticket.length <= MAX_CALL_TICKET_LENGTH ? ticket : undefined;
}

/**
 * Checks signature, kind, expiry, codespace, the exact request, then nonce. The caller must still compare the body
 * with `payload.body` before it runs anything. Returns { ok: true, payload } or { ok: false, reason }.
 */
export function verifyCallTicket(phoneKey, ticket, { codespace, method, target, nonces, now = Date.now() }) {
  const read = readSigned(callKey(phoneKey), ticket, MAX_CALL_TICKET_LENGTH);
  if (!read.ok) return read;
  const { payload } = read;
  if (payload.kind !== "call") return { ok: false, reason: "format" };
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= now - CALL_SKEW_MS || payload.exp > now + CALL_TICKET_TTL_MS + CALL_SKEW_MS) return { ok: false, reason: "expired" };
  if (payload.codespace !== codespace) return { ok: false, reason: "phone" };
  if (payload.method !== method || payload.target !== target || !callHeadersAllowed(payload.headers) || typeof payload.body !== "string"
    || !callAllowed(method, target)) return { ok: false, reason: "request" };
  // The nonce stays claimed until the ticket can no longer pass the expiry check above.
  if (typeof payload.nonce !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(payload.nonce) || !nonces.claim(payload.nonce, payload.exp + CALL_SKEW_MS, now)) {
    return { ok: false, reason: "replay" };
  }
  return { ok: true, payload };
}
