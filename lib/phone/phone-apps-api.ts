import { apiError, InputError, inputReply, NO_STORE, type InputDetail } from "../http.ts";
import "server-only";
import type { PortTrace } from "../github/codespace-tunnel.ts";
import { logError } from "../shared/log-error.ts";
import { randomUUID } from "node:crypto";
import { phoneNotReady } from "./phone-not-ready.ts";
import { unknownRouteBody } from "../v1-routes.ts";
import { crossOrigin } from "../auth/origin.ts";
import { INSTALL_ABIS, APK_CHUNK_BYTES, APK_MAX_BYTES, installFinished } from "./phone-apps-contract.ts";
import type { AppsPath, AppsRequest } from "./phone-link.ts";
import type { AppsCaller } from "./apps-runner-gate.ts";
import type { sharedAppAdmission } from "./app-admission.ts";
import { readAgentNote } from "./agent-note.ts";
import { cleanHash } from "./clean-hash.ts";
import { DIRECT_DEFAULT_BYTES, directErrorOf, directRequiredBody, relayFallback, relayQuotaBody, type RelayAllowance, type RelayUploads } from "./relay-quota.ts";
import { PhoneResponseError, type FormattedPhoneError, type UnavailableControls, parseAppsResponse, parseFileFetch, parseFileFetches, parsePhoneError, parseRunnerUpdate, readPhoneResponse } from "./phone-response.ts";

type Phone = { state: string; android_state: string; codespace_name?: string | null; android_started_at?: string | null };
/** A direct chunk URL and ticket for a browser upload (lib/phone/direct-stream.ts). */
export type DirectChunkTicket = { url: string; ticket: string; exp: number };
/** No ticket, and why (DirectMissing in lib/phone/direct-stream.ts). */
export type NoChunkTicket = { missing: string };
const global = globalThis as unknown as { __appAdmission?: Map<string, { userId: number; key: string; expires: number }>; __appTransfers?: number };
const admission = global.__appAdmission ??= new Map();
const headers = { "Cache-Control": NO_STORE, "X-Content-Type-Options": "nosniff" };
/** The API code for each refusal status. */
const CODES: Record<number, string> = { 401: "unauthorized", 403: "forbidden", 404: "not_found", 408: "timeout", 409: "phone_not_ready",
  413: "upload_too_large", 415: "invalid_input", 429: "rate_limited" };
function bad(status: number, message: string, extra?: InputDetail): never {
  throw new InputError(status, message, extra, CODES[status] ?? "invalid_input");
}

/**
 * The `key` of an install or file fetch, in lowercase. `uuidgen` on macOS prints uppercase. The runner takes
 * only lowercase and compares keys as text, so one form here keeps old runners working and retries matched.
 */
function uuidKey(value: unknown): string {
  const key = typeof value === "string" ? value.toLowerCase() : "";
  if (!/^[0-9a-f-]{36}$/.test(key)) bad(400, "key must be a UUID.", { field: "key" });
  return key;
}

/** A body that works for one POST route. The key is new each time, so a copied example never meets an old job. */
function exampleBody(route: string, source: unknown): Record<string, unknown> | undefined {
  if (route === "apps/open") return { packageId: "com.example.app" };
  if (route === "file-fetches") return { key: randomUUID(), url: "https://example.com/data.json", dest: "/sdcard/Download/data.json" };
  if (route !== "app-installs") return undefined;
  return source === "upload" ? { source: "upload", key: randomUUID(), filename: "app.apk", totalBytes: 12345678 }
    : { source: "url", key: randomUUID(), url: "https://example.com/app.apk" };
}

async function readBounded(request: Request, limit: number) {
  if (Number(request.headers.get("content-length")) > limit) bad(413, "Request too large.");
  const reader = request.body?.getReader();
  if (!reader) bad(400, "Request body required.");
  const chunks: Uint8Array[] = []; let size = 0;
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; void reader.cancel(); }, 30_000);
  try {
    for (;;) {
      request.signal.throwIfAborted();
      const { done, value } = await reader.read(); if (done) break;
      size += value.length;
      if (size > limit) { await reader.cancel(); bad(413, "Request too large."); }
      chunks.push(value);
    }
  } finally { clearTimeout(timeout); reader.releaseLock(); }
  if (timedOut) bad(408, "The upload request timed out. Retry this chunk.");
  return Buffer.concat(chunks);
}

/**
 * POST file-fetches input. The runner checks it again (file-fetch.mjs) and also checks DNS;
 * this check only gives a quick, clear error. The URL is never logged in full.
 */
function fileFetchInput(input: unknown): Record<string, unknown> & { host: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) bad(400, "Send JSON {key, url, dest}.");
  const value: Record<string, unknown> = { ...input, sha256: cleanHash((input as Record<string, unknown>).sha256) };
  const key = uuidKey(value.key);
  if (typeof value.url !== "string" || value.url.length > 4096) bad(400, "Enter a direct HTTPS download URL.", { field: "url" });
  let url: URL;
  try { url = new URL(value.url); } catch { bad(400, "Enter a direct HTTPS download URL.", { field: "url" }); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash || (url.port && url.port !== "443")) bad(400, "Use HTTPS on port 443 without URL credentials or fragments.", { field: "url" });
  if (typeof value.dest !== "string" || value.dest.length > 255 || !/^\/(?:sdcard|data\/local\/tmp)\/[A-Za-z0-9._/-]+$/.test(value.dest)
    || value.dest.split("/").some(part => part === ".." || part === ".") || value.dest.includes("//") || value.dest.endsWith("/"))
    bad(400, "dest must be a file path under /sdcard/ or /data/local/tmp/ with letters, digits, '.', '_', '-' and '/' only.", { field: "dest" });
  if (value.sha256 !== undefined && (typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256))) bad(400, "sha256 must be 64 hex characters.", { field: "sha256" });
  if (value.overwrite !== undefined && typeof value.overwrite !== "boolean") bad(400, "overwrite must be true or false.", { field: "overwrite" });
  // Only these fields reach the runner. The caller logs `host` and does not send it.
  return { key, url: value.url, dest: value.dest, ...(value.sha256 ? { sha256: value.sha256 } : {}),
    ...(value.overwrite !== undefined ? { overwrite: value.overwrite } : {}), host: url.hostname };
}

/** The daily relay limit (lib/phone/relay-quota.ts). Without it, the relay has no byte limit (tests, self-host). */
export type RelayQuota = { allowance: (userId: number) => Promise<RelayAllowance>; add: (userId: number, bytes: number) => Promise<unknown>;
  /** Relay installs started today. Without it, their number has no limit. */
  uploads?: (userId: number) => Promise<RelayUploads | undefined> };
/** One row in the phone's activity log for an install start or a relay limit hit. */
export type InstallLog = (entry: { userId: number; phoneId: string; message: string; meta: Record<string, unknown> }) => Promise<void>;

/** The way the bytes of a direct install really came: written on its first relay chunk, or when the CLI used gh. */
export type InstallRouteLog = (entry: { phoneId: string; operationId: string; sentVia: "relay" | "gh_ssh"; directError: string }) => Promise<void>;

/** One authorization boundary for inventory, operations, binary upload and launch. */
export function createPhoneAppsApi({ user, phone, runner, check, upgrade, sharedAdmission, action, direct, relay, log, logRoute, logLateTicket }: {
  user: () => Promise<{ id: number; authKind?: "session" | "agent"; agentKeyId?: number } | null>;
  /** An activity row for an agent's file fetch, with its X-Emuly-Note. Agent keys only. */
  action?: (call: { userId: number; phoneId: string; agentKeyId: number; label: string; command: string; note: string | null }) => void | Promise<void>;
  phone: (userId: number, id: string) => Phone | undefined | Promise<Phone | undefined>;
  runner: (userId: number, id: string, path: AppsPath, options: AppsRequest) => Promise<Response>;
  /** The feature check (apps-runner-gate.ts). It runs nothing on the phone. Required: without it, a refused install takes the slot of the one that runs. */
  check: (userId: number, id: string, path: AppsPath, options: AppsRequest, caller: AppsCaller) => Promise<{ refused?: FormattedPhoneError; unavailable?: UnavailableControls }>;
  upgrade?: (userId: number, id: string) => Promise<{ status: string }>;
  sharedAdmission?: ReturnType<typeof sharedAppAdmission>;
  /**
   * A ticket so the client can PUT chunks straight to the codespace, or the reason to keep the Vercel path.
   * Asked only for a signed-in browser (session and Origin) and an upload still in the "uploading" stage.
   */
  direct?: (input: { userId: number; phoneId: string; codespaceName: string; operationId: string; origin: string; totalBytes: number; trace: PortTrace; boot?: string | null }) => Promise<DirectChunkTicket | NoChunkTicket>;
  relay?: RelayQuota;
  log?: InstallLog;
  logRoute?: InstallRouteLog;
  /** An install that started without a ticket got one before its first byte. */
  logLateTicket?: (entry: { phoneId: string; operationId: string }) => Promise<void>;
}) {
  /** A log write must never fail the request it describes. */
  const safeLog: InstallLog = async entry => { try { await log?.(entry); } catch (error) { logError("install_write", error); } };
  // Older clients report no error header. Any offset can be the first relay chunk.
  // This bounded set only saves writes. SQL handles concurrent requests and cold starts.
  const relayed = new Set<string>();
  async function routeUsed(phoneId: string, operationId: string, sentVia: "relay" | "gh_ssh", directError: string | null) {
    const key = `${phoneId}:${operationId}`;
    if (!logRoute || relayed.has(key)) return;
    try {
      await logRoute({ phoneId, operationId, sentVia, directError: directErrorOf(directError) });
      if (sentVia === "relay") {
        if (relayed.size >= 512) relayed.delete(relayed.values().next().value!);
        relayed.add(key);
      }
    }
    catch (error) { logError("install_route_write", error); }
  }
  /** The 429 for the relay limit. A refused create is logged, so abuse shows in one query. */
  async function quotaReply(userId: number, phoneId: string, allowance: RelayAllowance, directPossible: boolean, logEvent = true) {
    console.log(`[relay-quota] limit user=${userId} phone=${phoneId} used=${allowance.used} limit=${allowance.limit}`);
    // A refused chunk is retried by clients; only the refused create goes to the activity log.
    if (logEvent) await safeLog({ userId, phoneId, message: "Relay upload limit reached: APK upload refused, a direct upload still works",
      meta: { used_bytes: allowance.used, limit_bytes: allowance.limit } });
    return Response.json(relayQuotaBody(phoneId, allowance, directPossible), { status: 429, headers: { ...headers, "Retry-After": String(Math.max(60, Math.ceil((Date.parse(allowance.resetsAt) - Date.now()) / 1000))) } });
  }
  return async (request: Request, id: string, parts: string[]) => {
    let transfer = false;
    let fetchHost = "";
    /** The install source the caller sent, so the example in an input error fits it. */
    let source: unknown;
    /** The account admission this request took, so a failed request can give it back. */
    let claimed: { userId: number; key: string; previous?: string } | null = null;
    try {
      const identity = await user();
      if (!identity) bad(401, "Sign in again.");
      const stored = await phone(identity.id, id);
      if (!stored) bad(404, "Phone not found.");
      const route = parts.join("/");
      const known = appsRoute(request.method, route, Boolean(upgrade));
      // Route first, state second: a wrong path must get its 404 even on a stopped phone. A
      // phone_not_ready there would tell the agent to start a codespace for a call that cannot work.
      if (!known) {
        const body = unknownRouteBody(request.method, new URL(request.url).pathname);
        return Response.json({ ...body, error: "not_found" }, { status: 404, headers });
      }
      if (stored.state !== "running" || stored.android_state !== "ready") {
        // The next step depends on the state: a booting phone needs only a wait, not a start.
        const notReady = phoneNotReady(id, stored);
        return Response.json(notReady.body, { status: 409, headers: { ...headers, ...notReady.headers } });
      }
      if (request.method !== "GET") {
        // Non-browser clients such as an agent send no Origin. A cookie request without
        // Origin, or any foreign Origin, is still rejected.
        if (crossOrigin(request, identity.authKind)) bad(403, "Forbidden.");
      }
      if (known === "update") {
        return Response.json(parseRunnerUpdate(await upgrade!(identity.id, id)), { headers });
      }
      const { resource, fetchJob } = known;
      const options: AppsRequest = { method: request.method as AppsRequest["method"], signal: request.signal };
      const admissionId = `${identity.id}:${id}`;
      let admissionKey = route === "app-installs" || resource
        ? await sharedAdmission?.current(identity.id, id) : undefined;
      if (request.method === "PUT") {
        if (request.headers.get("content-type") !== "application/octet-stream") bad(415, "Expected binary APK content.");
        if ((global.__appTransfers ?? 0) >= 6) bad(429, "Uploads are busy. Retry this chunk shortly.");
        global.__appTransfers = (global.__appTransfers ?? 0) + 1; transfer = true;
        options.offset = Number(request.headers.get("x-upload-offset"));
        options.digest = String(cleanHash(request.headers.get("x-chunk-sha256") ?? ""));
        if (!/^\d+$/.test(request.headers.get("x-upload-offset") ?? "") || !Number.isSafeInteger(options.offset) || !/^[a-f0-9]{64}$/.test(options.digest)) bad(400, "Invalid upload offset or digest.");
      } else if (request.method === "POST" && route === "file-fetches") {
        if (!request.headers.get("content-type")?.startsWith("application/json")) bad(415, "Expected JSON.");
        let input;
        try { input = JSON.parse((await readBounded(request, 8192)).toString("utf8")); }
        catch (error) { if (error instanceof InputError) throw error; bad(400, "Invalid JSON."); }
        const { host, ...body } = fileFetchInput(input);
        options.json = body; fetchHost = host;
      } else if (request.method === "POST" && ["apps/open", "app-installs"].includes(route)) {
        if (!request.headers.get("content-type")?.startsWith("application/json")) bad(415, "Expected JSON.");
        let input;
        try { input = JSON.parse((await readBounded(request, 8192)).toString("utf8")); }
        catch (error) { if (error instanceof InputError) throw error; bad(400, "Invalid JSON."); }
        if (!input || typeof input !== "object" || Array.isArray(input)) bad(400, "Invalid request.");
        source = input.source;
        if (route === "apps/open") {
          if (typeof input.packageId !== "string" || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(input.packageId) || input.packageId.length > 255) bad(400, "packageId must be an Android package name such as com.example.app.", { field: "packageId" });
          for (const field of ["restart", "clear_data"]) if (field in input && typeof input[field] !== "boolean") bad(400, `${field} must be true or false.`, { field });
          options.json = { packageId: input.packageId, ...(input.restart ? { restart: true } : {}), ...(input.clear_data ? { clear_data: true } : {}) };
        } else {
          if (!["url", "upload"].includes(input.source)) bad(400, "source must be url or upload.", { field: "source", allowed: ["url", "upload"] });
          input.key = uuidKey(input.key);
          input.sha256 = cleanHash(input.sha256);
          if (input.source === "upload" && (!Number.isSafeInteger(input.totalBytes) || input.totalBytes < 1 || input.totalBytes > APK_MAX_BYTES)) {
            bad(400, "totalBytes must be the APK size in bytes, up to 1 GiB.", { field: "totalBytes" });
          }
          if (input.source === "upload" && (typeof input.filename !== "string" || input.filename.length > 255 || !/\.apk$/i.test(input.filename))) {
            bad(400, "filename must name a standalone .apk file.", { field: "filename" });
          }
          if (input.source === "url") {
            let url: URL;
            try { url = new URL(input.url); } catch { bad(400, "Enter a direct HTTPS download URL.", { field: "url" }); }
            if (typeof input.url !== "string" || input.url.length > 4096 || url.protocol !== "https:" || url.username || url.password || url.hash || (url.port && url.port !== "443")) bad(400, "Use HTTPS without URL credentials or fragments.", { field: "url" });
          }
          if (input.sha256 !== undefined && (input.source !== "upload" || typeof input.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(input.sha256))) {
            bad(400, "sha256 must be the SHA-256 of the APK in hex, for an upload only.", { field: "sha256" });
          }
          if (input.allowDowngrade !== undefined && typeof input.allowDowngrade !== "boolean") bad(400, "allowDowngrade must be true or false.", { field: "allowDowngrade" });
          if (input.grantPermissions !== undefined && typeof input.grantPermissions !== "boolean") bad(400, "grantPermissions must be true or false.", { field: "grantPermissions" });
          if (input.abi !== undefined && !INSTALL_ABIS.has(input.abi)) bad(400, "Unknown ABI.", { field: "abi", allowed: [...INSTALL_ABIS] });
          const flags = { ...(input.allowDowngrade ? { allowDowngrade: true } : {}),
            ...(input.grantPermissions ? { grantPermissions: true } : {}), ...(input.abi ? { abi: input.abi } : {}) };
          options.json = input.source === "upload" ? { source: "upload", key: input.key, filename: input.filename, totalBytes: input.totalBytes, ...(input.sha256 ? { sha256: input.sha256 } : {}), ...flags }
            : { source: "url", key: input.key, url: input.url, ...flags };
        }
      }
      // Before the claim and before the chunk is read: a refused request must change nothing, and must not touch the
      // slot of an install that runs.
      const { refused, unavailable } = await check(identity.id, id, `/${route}` as AppsPath, options,
        { agent: identity.authKind === "agent", panel: route === "apps" && identity.authKind !== "agent" });
      const controls = unavailable ? { unavailable } : {};
      if (refused) return Response.json({ ...refused.body, ...controls }, { status: refused.status, headers });
      if (request.method === "PUT") {
        // Only relay APK chunks count against the daily limit. Refuse before reading, so Vercel takes no more bytes.
        const allowance = await relay?.allowance(identity.id);
        // A refused chunk ends the install: an operation left in "uploading" would hold one of the two install slots.
        const refuse = async (allowed: RelayAllowance) => {
          try { await runner(identity.id, id, `/app-installs/${resource![1]}/cancel`, { method: "POST", signal: request.signal }); } catch {}
          if (sharedAdmission && admissionKey) { try { await sharedAdmission.release(identity.id, id, admissionKey); } catch {} }
          else admission.delete(admissionId);
          return quotaReply(identity.id, id, allowed, Boolean(direct && stored.codespace_name), false);
        };
        const declared = Number(request.headers.get("content-length")) || 1;
        if (allowance && allowance.left < declared) return await refuse(allowance);
        options.bytes = await readBounded(request, APK_CHUNK_BYTES);
        if (!options.bytes.length) bad(400, "Empty upload chunk.");
        if (allowance && allowance.left < options.bytes.length) return await refuse(allowance);
      } else if (request.method === "POST" && route === "app-installs") {
        const key = String(options.json!.key);
        if (sharedAdmission) {
          if (!await sharedAdmission.claim(identity.id, id, key)) bad(429, "Two installations are already active. Refresh their status first.");
          claimed = { userId: identity.id, key, previous: admissionKey };
          admissionKey = key;
        } else {
          for (const [phoneKey, item] of admission) if (item.expires < Date.now()) admission.delete(phoneKey);
          const previous = admission.get(admissionId);
          if ((!previous || previous.key !== key) && [...admission.values()].filter(item => item.userId === identity.id).length >= 2) bad(429, "Two installations are already active. Refresh their status first.");
          admission.set(admissionId, { userId: identity.id, key, expires: Date.now() + 1_800_000 });
        }
      }
      const response = await runner(identity.id, id, `/${route}` as AppsPath, options);
      if (request.method === "PUT" && response.ok && options.bytes && relay) {
        // The counter must not fail an upload the phone already took. A lost count only lets a few MB more through.
        // The first relay chunk of an install names why direct failed. Later chunks write nothing.
        const directError = request.headers.get("x-emuly-direct-error");
        await Promise.all([
          relay.add(identity.id, options.bytes.length).catch(error => logError("relay_quota_add", error)),
          routeUsed(id, resource![1]!, "relay", directError),
        ]);
      }
      if (route.startsWith("file-fetches")) {
        const fetched = response.ok
          ? await readPhoneResponse(response, value => route === "file-fetches" && request.method === "GET" ? parseFileFetches(value) : parseFileFetch(value))
          : await readPhoneResponse(response, parsePhoneError);
        // Host only: a query string can hold a token.
        if (request.method === "POST" && route === "file-fetches") console.log(`[file-fetch] user=${identity.id} phone=${id} host=${fetchHost} status=${response.status}`);
        if (request.method === "POST" && route === "file-fetches" && response.ok && identity.agentKeyId !== undefined) {
          // Host only, never the full URL: a query string can hold a token.
          try {
            await action?.({ userId: identity.id, phoneId: id, agentKeyId: identity.agentKeyId, label: "Started a file download to the phone",
              command: `POST file-fetches ${fetchHost} -> ${String((options.json as { dest?: unknown }).dest)}`, note: readAgentNote(request) });
          } catch {}
        }
        return Response.json(fetched, { status: response.ok && route === "file-fetches" && request.method === "POST" ? 202 : response.status, headers });
      }
      const payload = response.ok
        ? await readPhoneResponse(response, value => ({ ...parseAppsResponse(value, route, request.method), ...controls }))
        : await readPhoneResponse(response, parsePhoneError);
      const release = async () => {
        if (sharedAdmission && admissionKey) await sharedAdmission.release(identity.id, id, admissionKey);
        else admission.delete(admissionId);
      };
      if (response.ok && (resource || (route === "app-installs" && request.method === "POST"))
        && "stage" in payload && installFinished(payload.stage)) await release();
      if (response.ok && route === "app-installs" && request.method === "GET"
        && "operations" in payload && payload.operations.every(item => installFinished(item.stage))) await release();
      if (!response.ok && route === "app-installs" && request.method === "POST" && response.status !== 409) await release();
      // A browser upload gets a direct chunk ticket on create, and a new one on `GET app-installs/<id>?direct=1`.
      const wantsDirect = (route === "app-installs" && request.method === "POST")
        || (resource && !resource[2] && request.method === "GET" && new URL(request.url).searchParams.get("direct") === "1");
      // A same-origin GET carries no Origin header. Then Sec-Fetch-Site proves the page origin.
      // An agent key (the CLI) asks with ?direct=1 and sends no Origin: its ticket is bound to the empty origin, which
      // the runner matches only for a request with no Origin header, so no web page can use it. GitHub's proxy refuses
      // a body over 16 MiB, so large APKs go to the phone in 4 MiB direct chunks and skip the relay.
      // A big upload, or one larger than the relay bytes left today, gets the ticket without ?direct=1 too: raw API agents
      // that never heard of the flag then skip the relay. The extra `direct` field is harmless to a client that ignores it.
      const creating = route === "app-installs" && request.method === "POST" && options.json?.source === "upload";
      const totalBytes = creating ? Number(options.json!.totalBytes) : 0;
      const askedDirect = new URL(request.url).searchParams.get("direct") === "1";
      // An agent that did not ask for ?direct=1 may ignore the ticket and fill the relay.
      const mayIgnoreTicket = identity.authKind === "agent" && !askedDirect;
      const [createAllowance, uploads] = creating && response.ok && relay
        ? await Promise.all([relay.allowance(identity.id), identity.authKind === "agent" ? relay.uploads?.(identity.id) : undefined]) : [];
      const tooManyUploads = mayIgnoreTicket && uploads !== undefined && uploads.used >= uploads.limit;
      const agentDirect = identity.authKind === "agent" && !request.headers.get("origin") && (askedDirect
        || totalBytes > DIRECT_DEFAULT_BYTES || (createAllowance !== undefined && totalBytes > createAllowance.left) || tooManyUploads);
      const origin = request.headers.get("origin") && !crossOrigin(request, identity.authKind) ? request.headers.get("origin")
        : request.method === "GET" && request.headers.get("sec-fetch-site") === "same-origin" ? new URL(request.url).origin
        : agentDirect ? "" : null;
      let ticket: DirectChunkTicket | undefined;
      const trace: PortTrace = {};
      let direct_missing: string | undefined, direct_wait_ms: number | undefined;
      if (direct && wantsDirect && response.ok && (identity.authKind !== "agent" || agentDirect) && origin !== null && stored.codespace_name
        && "stage" in payload && payload.stage === "uploading" && "source" in payload && payload.source === "upload" && "id" in payload) {
        const asked = Date.now();
        try {
          const answer = await direct({ userId: identity.id, phoneId: id, codespaceName: stored.codespace_name, operationId: String(payload.id), origin,
            totalBytes: Number("totalBytes" in payload && payload.totalBytes || totalBytes), boot: stored.android_started_at, trace });
          if ("missing" in answer) direct_missing = answer.missing; else ticket = answer;
        } catch (error) { direct_missing = "error"; logError("direct_ticket", error); }
        direct_wait_ms = Date.now() - asked;
        if (ticket && request.method === "GET" && logLateTicket && "bytesReceived" in payload && payload.bytesReceived === 0) {
          try { await logLateTicket({ phoneId: id, operationId: String(payload.id) }); }
          catch (error) { logError("install_late_ticket_write", error); }
        }
      }
      if (response.ok && route === "app-installs" && request.method === "POST" && "id" in payload) {
        const cached = "cached" in payload && payload.cached === true;
        // Over the limit with no direct ticket: cancel now, so the client sends no chunk that the relay would refuse.
        if (createAllowance && (!ticket || mayIgnoreTicket) && !cached && totalBytes > createAllowance.left) {
          try { await runner(identity.id, id, `/app-installs/${String(payload.id)}/cancel`, { method: "POST", signal: request.signal }); } catch {}
          await release();
          return await quotaReply(identity.id, id, createAllowance, Boolean(direct && stored.codespace_name));
        }
        // After RELAY_DAILY_UPLOADS, an agent must ask for direct. Only when a ticket is possible: a phone that takes no
        // direct chunks keeps the relay. A client that asks and then fails (a blocked network) keeps the relay too.
        // Bytes on the phone mean a repeated create of an upload that runs: let it finish. A failed cancel lets it go on
        // too, because the direct request in the answer would only meet that open install.
        const started = "bytesReceived" in payload && Number(payload.bytesReceived) > 0;
        if (uploads && tooManyUploads && ticket && !cached && !started
          && await runner(identity.id, id, `/app-installs/${String(payload.id)}/cancel`, { method: "POST", signal: request.signal }).then(reply => reply.ok, () => false)) {
          await release();
          await safeLog({ userId: identity.id, phoneId: id, message: "Relay upload count reached: APK upload refused, a direct upload still works",
            meta: { uploads_today: uploads.used, upload_limit: uploads.limit } });
          // No Retry-After: a client must not sleep until midnight when the direct upload works now.
          return Response.json(directRequiredBody(id, uploads, { ...options.json, key: randomUUID() },
            Boolean(request.headers.get("x-emuly-client")?.startsWith("cli"))), { status: 429, headers });
        }
        const path = options.json?.source === "url" ? "url" : cached ? "cached" : ticket ? "direct" : "relay";
        const name = options.json?.source === "url" ? new URL(String(options.json.url)).hostname : String(options.json?.filename ?? "");
        await safeLog({ userId: identity.id, phoneId: id, message: `APK install started: ${name}${totalBytes ? ` (${Math.ceil(totalBytes / 1048576)} MB)` : ""} via ${path}`,
          meta: { operation_id: String(payload.id), source: options.json?.source, path, total_bytes: totalBytes || null, ...(direct_missing ? { direct_missing } : {}), ...(direct_wait_ms === undefined ? {} : { direct_wait_ms, direct_port: trace }), ...(path === "direct" && mayIgnoreTicket ? { unasked_direct: true } : {}) } });
      }
      if (response.ok && resource?.[2] === "complete" && request.headers.get("x-emuly-upload-path") === "gh_ssh") {
        await routeUsed(id, resource[1]!, "gh_ssh", request.headers.get("x-emuly-direct-error"));
      }
      const fallback = askedDirect && createAllowance && uploads ? { relay: relayFallback(createAllowance, uploads) } : {};
      return Response.json(ticket || fallback.relay ? { ...payload, ...(ticket ? { direct: ticket } : {}), ...fallback } : payload,
        { status: response.ok && route === "app-installs" && request.method === "POST" ? 202 : response.status, headers });
    } catch (error) {
      // The claim named an operation the runner never created. Holding it would block
      // every retry on this account until the lease expired.
      // The claim replaced this phone's earlier claim. That install may still run, so put its key back.
      if (claimed) try {
        if (claimed.previous && claimed.previous !== claimed.key) await sharedAdmission?.claim(claimed.userId, id, claimed.previous);
        else await sharedAdmission?.release(claimed.userId, id, claimed.key);
      } catch {}
      if (error instanceof PhoneResponseError) return apiError("invalid_response", error.message, 502, headers);
      if (error instanceof InputError) {
        const example = error.code === "invalid_input" && request.method === "POST" ? exampleBody(parts.join("/"), source) : undefined;
        return inputReply(example ? new InputError(error.status, error.message, { ...error.extra, example }, error.code) : error, headers);
      }
      return apiError("connection_unavailable", "Phone connection unavailable. Refresh status before retrying.", 502, headers);
    } finally { if (transfer) global.__appTransfers = Math.max(0, (global.__appTransfers ?? 1) - 1); }
  };
}

/**
 * Is `method route` one of this handler's routes? Pure, so the handler can answer a wrong path
 * before it looks at the phone's state. "update" is the runner update; otherwise the matched ids.
 */
function appsRoute(method: string, route: string, canUpdate: boolean) {
  if (route === "apps/update" && method === "POST" && canUpdate) return "update" as const;
  const resource = /^app-installs\/([0-9a-f-]{36})(?:\/(content|complete|cancel))?$/.exec(route);
  const fetchJob = /^file-fetches\/([0-9a-f-]{36})(?:\/(cancel))?$/.exec(route);
  const allowed = (method === "GET" && (["apps", "app-installs", "file-fetches"].includes(route) || (resource && !resource[2]) || (fetchJob && !fetchJob[2])))
    || (method === "POST" && (["apps/open", "app-installs", "file-fetches"].includes(route) || (resource && ["complete", "cancel"].includes(resource[2]!)) || fetchJob?.[2] === "cancel"))
    || (method === "PUT" && resource?.[2] === "content");
  return allowed ? { resource, fetchJob } : undefined;
}
