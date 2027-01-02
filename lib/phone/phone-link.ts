import { waitUi, type UiRead } from "./ui-read.ts";
import "server-only";
import { NO_STORE } from "../http.ts";
import { assertCodespaceName } from "../shared/codespace-name.ts";
import { redactSecrets } from "../shared/redact.ts";
import { PORTS, runnerHost } from "../../phone/runner/contracts.mjs";
import { CALL_REPLY_HEADER } from "../../phone/runner/direct-ticket.mjs";
import type { CallTicketInput } from "./direct-ticket.ts";
import { measure } from "../diagnostics/diagnostics.ts";
import { ADB_DOWNLOAD_MAX_BYTES } from "./phone-adb-contract.ts";
import type { phoneObservations } from "./phone-observation.ts";
import { RunnerTimeoutError } from "./runner-errors.ts";

type Bridge = { url: string; close: () => void };
type Owner = { userId: number; id: string; codespaceName: string };
/** relayCookie: GitHub's port-forwarding session cookie. Memory only; never logged or stored. */
/** direct: the base URL of the public port when it answered a signed call. Undefined: every call uses `url`. */
type Connection = Bridge & { forwarded: boolean; direct?: string; directAt?: number; relayCookie?: string; cookieAt?: number; renewing?: boolean };
const RELAY_COOKIE = ".Tunnels.Relay.WebForwarding.Cookies";

/** The relay cookie from a forwarded reply, as name=value. Undefined when the reply sets none. */
export function relayCookie(response: Response): string | undefined {
  for (const line of response.headers.getSetCookie?.() ?? []) {
    const pair = line.split(";")[0].trim();
    if (pair.startsWith(`${RELAY_COOKIE}=`) && pair.length > RELAY_COOKIE.length + 1) return pair;
  }
  return undefined;
}
type Entry = { connection: Promise<Connection>; abort: AbortController; active: number; viewers: number; timer?: NodeJS.Timeout };
class RunnerResponseError extends Error {}

/** key=value only. Never log headers, tokens, ticket values, cookies, or URLs with query strings. */
function streamLog(event: string, fields: Record<string, string | number | undefined>) {
  const clean = (value: string | number) => redactSecrets(String(value))
    .replace(/[^\w.@:+-]/g, "_");
  console.warn(`[stream] ${event} ${Object.entries(fields).filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${clean(value!)}`).join(" ")}`);
}

/** A provider message may quote the credential or a ticket; strip both before it reaches a log. */
function safeErrorText(error: unknown, secret = "") {
  const message = error instanceof Error ? `${error.name}:${error.message}` : String(error);
  return redactSecrets(message, [secret]).slice(0, 120);
}
/**
 * The reply for a page that is not JSON. Every runner answers in JSON, also for a route it does not know, so such a
 * page comes from GitHub's port proxy: a runner update cannot help. The phone may or may not have done the work.
 */
function connectionUnavailable(route: string, response: Response) {
  // The route, the status and the media type only. Never the page, the URL, a header parameter or the codespace name.
  const type = /^[\w.+-]+\/[\w.+-]+/.exec(response.headers.get("content-type") ?? "")?.[0].slice(0, 60) ?? "none";
  console.warn(`[runner] ${route} reply is not JSON: status ${response.status}, type ${type}`);
  return Response.json({ error: "connection_unavailable", message: "Phone connection unavailable. Refresh status before retrying." }, { status: 502 });
}
/**
 * On Vercel a function stops after 300 s. End the /boot call well before that, so the result
 * (or the "still booting" check) is saved. Android keeps booting; the next sync joins the boot.
 */
const BOOT_REQUEST_MS = process.env.VERCEL ? 240_000 : 1_200_000;
export type RunnerPath = "/health" | "/boot" | "/stop" | "/screenshot" | "/ui" | "/talkback" | "/tap" | "/swipe" | "/key" | "/agent-device-info" | "/direct/revoke";
export type LinksPath = "/links" | "/links/remove" | "/net-check" | "/link-hints" | "/egress" | "/egress/check"
  | "/system" | "/system/writable" | "/system/cert" | "/system/cert/remove";
export type AppsPath = "/apps" | "/apps/open" | "/app-installs" | `/app-installs/${string}` | "/file-fetches" | `/file-fetches/${string}`;
export type AppsRequest = { method: "GET" | "POST" | "PUT"; json?: Record<string, unknown>; bytes?: Uint8Array; offset?: number; digest?: string; signal?: AbortSignal };
export type AdbRequest = { args: string[]; timeout_s: number; binary?: boolean; files?: { name: string; bytes: Uint8Array }[]; key?: string };
export type RecordingAction = "start" | "stop" | "status" | "file" | "discard" | "grid" | "mark" | "notes" | "timeline" | "frame";
export type ProxyRequest = { method: string; headers: Headers; body?: ReadableStream<Uint8Array> | null; signal?: AbortSignal };

/**
 * GitHub's session cookie works for 30 s after the token check that made it (measured 22 Dec 2026: valid until 29 s, then
 * refused each time). An older cookie only costs a refused trip, so use the token at once. A call that finds a
 * cookie older than COOKIE_RENEW_MS starts a token check in the background, so a working agent rarely waits for one.
 */
const COOKIE_MS = 27_000;
const COOKIE_RENEW_MS = 10_000;
/** An agent-device command body up to this size is read before it is sent. Larger bodies are file uploads: they stream. */
const PROXY_BUFFER_BYTES = 64_000;

/** Only buffered bodies can be signed and sent again after an explicit refusal. */
type BufferedRequest = RequestInit & { headers: Headers; body?: string | Uint8Array };

/**
 * The direct port (8791) needs no GitHub token check: a signed call ticket opens it for one request. A new visit to the
 * private port waits 1.4 to 2 s for that check, and again after each pause of 30 s. So a new connection asks the direct port
 * first, and asks the private port too when the direct port is not there within DIRECT_HEAD_START_MS.
 */
const DIRECT_HEAD_START_MS = 400;
const DIRECT_PROBE_MS = 5_000;
/** After this pause, check the direct port with /health before a call: a stopped or moved codespace must not hold a tap. */
const DIRECT_FRESH_MS = 60_000;
const DIRECT_RECHECK_MS = 1_500;

/** One connection per owned phone. Only a read-only probe may fall back; never replay a mutation. */
export function createEmulyLinks({ token, tunnel, activity, observations, fetch: request = fetch, idleMs = 120_000, now = Date.now, background = () => {}, runnerKey = () => undefined, callTicket = () => undefined }: {
  token: (userId: number) => Promise<string>;
  /** The runner key for a codespace, sent as `x-phone-secret` (phone/runner/runner-key.mjs). Undefined sends none. */
  runnerKey?: (codespaceName: string) => string | undefined;
  /** One signed request for the direct port (issueCallTicket). Undefined: use the private port. */
  callTicket?: (phone: Owner, call: Omit<CallTicketInput, "codespaceName">) => string | undefined;
  tunnel: (token: string, name: string, signal: AbortSignal) => Promise<Bridge>;
  /** Records human and agent actions, and says whether the phone had one within its idle time. */
  activity?: { mark(phone: Owner): void; recent(phone: Owner): Promise<boolean> };
  fetch?: typeof fetch;
  /** 2 min. 15 min gave no gain (22 Dec 2026): the wait is GitHub's token check, not the connection. See docs/performance-tried.md. */
  idleMs?: number;
  now?: () => number;
  /** Keeps the process alive for work after the response (waitUntil on Vercel). */
  background?: (task: Promise<unknown>) => void;
  observations?: ReturnType<typeof phoneObservations>;
}) {
  const entries = new Map<string, Entry>();
  const streamFallback = new Set<string>();
  const key = (phone: Owner) => `${phone.userId}:${phone.id}:${phone.codespaceName}`;
  // reason: why the shared connection closed. Every stream on it ends with "lease_abort", so the
  // proxy logs signal.reason to tell an idle timeout from a failed request or a phone stop.
  const close = (phone: Owner, reason = "phone_state_change") => {
    const entry = entries.get(key(phone));
    if (!entry) return;
    entries.delete(key(phone));
    clearTimeout(entry.timer);
    entry.abort.abort(reason);
    void entry.connection.then(connection => connection.close(), () => {});
  };
  /** Adds the runner key to every runner request. Never log it. */
  const withKey = <T extends Headers | Record<string, string>>(phone: Owner, headers: T): T => {
    const value = runnerKey(phone.codespaceName);
    if (value) { if (headers instanceof Headers) headers.set("x-phone-secret", value); else (headers as Record<string, string>)["x-phone-secret"] = value; }
    return headers;
  };
  /**
   * Fall back only for a private-only request or a known refusal. A gateway can time out
   * after the runner has already acted. Replaying a tap in that case would tap twice.
   */
  async function sendDirect(phone: Owner, base: string, target: string, init: { method?: string; headers?: Headers; body?: string | Uint8Array; signal?: AbortSignal | null }) {
    const method = init.method ?? "GET";
    const ticket = callTicket(phone, { method, target, headers: init.headers ?? new Headers(), body: init.body });
    if (!ticket) return "private";
    const response = await request(`${base}${target}`, { method, headers: { "x-emuly-call": ticket }, body: init.body as BodyInit | undefined,
      redirect: "manual", cache: "no-store", signal: init.signal });
    if (response.headers.get(CALL_REPLY_HEADER)) return response;
    await response.body?.cancel();
    if ([302, 401, 403, 404, 413].includes(response.status)) return "refused";
    throw new Error("Unconfirmed direct call");
  }
  async function directHealth(phone: Owner, base: string, signal: AbortSignal) {
    try {
      const response = await sendDirect(phone, base, "/health", { signal });
      return typeof response === "object" && response.ok && (await response.json() as { ok?: unknown }).ok === true;
    } catch { return false; }
  }
  async function connect(phone: Owner, signal: AbortSignal): Promise<Connection> {
    const forceTunnel = streamFallback.delete(key(phone));
    const base = `https://${runnerHost(phone.codespaceName, PORTS.DIRECT)}`;
    if (forceTunnel) return connectPrivate(phone, signal, true);
    const stop = new AbortController();
    const both = AbortSignal.any([signal, stop.signal]);
    // Not measured as "forwarded_probe": that step stays the time of GitHub's token check on the private port.
    const direct = directHealth(phone, base, AbortSignal.any([both, AbortSignal.timeout(DIRECT_PROBE_MS)]));
    let timer: NodeJS.Timeout | undefined;
    const early = await Promise.race([direct, new Promise<undefined>(resolve => { timer = setTimeout(resolve, DIRECT_HEAD_START_MS, undefined); })]);
    clearTimeout(timer);
    // The private address stays known: streams, relays, large uploads and a closed direct port use it.
    const url = `https://${runnerHost(phone.codespaceName, PORTS.RUNNER)}`;
    const open = (): Connection => ({ url, forwarded: true, direct: base, directAt: now(), close() {} });
    if (early) return open();
    const other = connectPrivate(phone, both, false);
    if (early === false) return other;
    // Both are on their way: take the first one that works.
    const viaDirect = async (): Promise<Connection | "direct"> => await direct ? "direct" : other;
    const viaPrivate = async (): Promise<Connection | "direct"> => {
      try { return await other; } catch (error) { if (await direct) return "direct"; throw error; }
    };
    const won = await Promise.race([viaDirect(), viaPrivate()]);
    if (won !== "direct") {
      // The direct port was only slow (a first visit after a boot can take some seconds). Use it for the next calls.
      if (won.forwarded) void direct.then(ok => { if (ok) { won.direct = base; won.directAt = now(); } });
      return won;
    }
    stop.abort();
    void other.then(connection => connection.close(), () => {});
    return open();
  }
  async function connectPrivate(phone: Owner, signal: AbortSignal, forceTunnel: boolean): Promise<Connection> {
    const secret = await measure("credential_lookup", () => token(phone.userId));
    const url = `https://${runnerHost(phone.codespaceName, PORTS.RUNNER)}`;
    try {
      if (forceTunnel) throw new Error("WebSocket forwarding unavailable");
      const probe = await measure("forwarded_probe", () => request(`${url}/health`, { headers: { "X-Github-Token": secret },
        redirect: "manual", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) }), { route: "forwarded" });
      if (probe.ok && probe.headers.get("content-type")?.includes("application/json") && (await probe.json()).ok === true) {
        return { url, forwarded: true, relayCookie: relayCookie(probe), cookieAt: now(), close() {} };
      }
      await probe.body?.cancel();
    } catch { signal.throwIfAborted(); }
    return { ...await tunnel(secret, phone.codespaceName, signal), forwarded: false };
  }

  function acquire(phone: Owner) {
    assertCodespaceName(phone.codespaceName);
    let entry = entries.get(key(phone));
    if (!entry) {
      const abort = new AbortController();
      const timeout = setTimeout(() => abort.abort(), 90_000);
      const opening = (observations ? observations.scope(phone, () => connect(phone, abort.signal)) : connect(phone, abort.signal)).then(connection => {
        if (abort.signal.aborted) { connection.close(); abort.signal.throwIfAborted(); }
        return connection;
      });
      let cancelled: () => void;
      const cancellation = new Promise<never>((_, reject) => {
        cancelled = () => reject(new Error("Connection cancelled"));
        abort.signal.addEventListener("abort", cancelled, { once: true });
      });
      entry = { abort, active: 0, viewers: 0, connection: Promise.race([opening, cancellation]).finally(() => {
        clearTimeout(timeout);
        abort.signal.removeEventListener("abort", cancelled);
      }) };
      entries.set(key(phone), entry);
    }
    clearTimeout(entry.timer);
    entry.active++;
    let released = false;
    return { entry, release() {
      if (released) return;
      released = true;
      entry.active--;
      if (!entry.active && entries.get(key(phone)) === entry) {
        entry.timer = setTimeout(() => { if (entries.get(key(phone)) === entry) close(phone, "idle_timeout"); }, idleMs);
        entry.timer.unref();
      }
    } };
  }
  /**
   * A call through GitHub port forwarding. GitHub checks X-Github-Token on each request, and that
   * check takes about 1.1 s. Its session cookie skips the check (about 0.2 s), so send the cookie
   * when we have it. A refused cookie (302/401/403) never reaches the runner, so one retry with the
   * token is safe. Only for bodies that can be sent twice (string or Buffer).
   */
  async function send(connection: Connection, phone: Owner, url: string, init: BufferedRequest) {
    if (connection.direct && url.startsWith(connection.url)) {
      const base = connection.direct;
      if (now() - (connection.directAt ?? 0) >= DIRECT_FRESH_MS
        && !await directHealth(phone, base, AbortSignal.any([AbortSignal.timeout(DIRECT_RECHECK_MS), ...(init.signal ? [init.signal] : [])]))) connection.direct = undefined;
      else {
        const response = await sendDirect(phone, base, url.slice(connection.url.length), init);
        if (typeof response === "object") { connection.directAt = now(); return response; }
        if (response === "refused") connection.direct = undefined;
      }
    }
    withKey(phone, init.headers);
    if (!connection.forwarded) return request(url, init);
    const cookie = connection.relayCookie, age = now() - (connection.cookieAt ?? -Infinity);
    if (cookie && age < COOKIE_MS) {
      const headers = new Headers(init.headers);
      headers.delete("X-Github-Token");
      headers.set("Cookie", cookie);
      const response = await request(url, { ...init, headers });
      if (![302, 401, 403].includes(response.status)) {
        if (!keepCookie(connection, response) && age >= COOKIE_RENEW_MS) renewCookie(connection, phone);
        return response;
      }
      await response.body?.cancel();
      if (connection.relayCookie === cookie) connection.relayCookie = undefined;
    }
    init.headers.set("X-Github-Token", await token(phone.userId));
    const response = await request(url, init);
    keepCookie(connection, response);
    return response;
  }
  function keepCookie(connection: Connection, response: Response) {
    const next = relayCookie(response);
    if (!next) return false;
    connection.relayCookie = next;
    connection.cookieAt = now();
    return true;
  }
  /** One token check beside the calls. It reads /health only, so it changes nothing. A failure only means that a later call pays. */
  function renewCookie(connection: Connection, phone: Owner) {
    if (connection.renewing) return;
    connection.renewing = true;
    background((async () => {
      try {
        const response = await request(`${connection.url}/health`, { headers: { "X-Github-Token": await token(phone.userId) },
          redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(5000) });
        keepCookie(connection, response);
        // Read the reply to its end: a cancelled body closes the socket, and the next call would open a new one.
        await response.arrayBuffer();
      } catch { /* The next call uses the token. */ } finally { connection.renewing = false; }
    })());
  }
  return {
    close,
    async apps(phone: Owner, path: AppsPath, options: AppsRequest): Promise<Response> {
      if (!/^\/(?:apps(?:\/open)?|app-installs(?:\/[0-9a-f-]{36}(?:\/(?:content|complete|cancel))?)?|file-fetches(?:\/[0-9a-f-]{36}(?:\/cancel)?)?)$/.test(path)) throw new Error("Invalid Apps route");
      activity?.mark(phone);
      const { entry, release } = acquire(phone);
      try {
        const connection = await entry.connection;
        const headers = new Headers({ "content-type": options.bytes ? "application/octet-stream" : "application/json" });
        if (options.bytes) { headers.set("X-Upload-Offset", String(options.offset)); headers.set("X-Chunk-Sha256", options.digest ?? ""); }
        const signals = [entry.abort.signal, AbortSignal.timeout(90_000)];
        if (options.signal) signals.push(options.signal);
        const response = await send(connection, phone, `${connection.url}${path}`, { method: options.method, headers,
          body: options.bytes ? Buffer.from(options.bytes) : options.json ? JSON.stringify(options.json) : undefined,
          redirect: "manual", cache: "no-store", signal: AbortSignal.any(signals) });
        if (!response.headers.get("content-type")?.includes("application/json")) {
          await response.body?.cancel();
          return connectionUnavailable("/apps", response);
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error("Empty Apps response");
        const chunks: Uint8Array[] = []; let size = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read(); if (done) break;
            size += value.length;
            if (size > 512 * 1024) { await reader.cancel(); throw new Error("Apps response too large"); }
            chunks.push(value);
          }
        } finally { reader.releaseLock(); }
        return new Response(Buffer.concat(chunks), { status: response.status, headers: { "content-type": "application/json", "cache-control": NO_STORE } });
      } finally { release(); }
    },
    async adb(phone: Owner, input: AdbRequest): Promise<Response> {
      const { entry, release } = acquire(phone);
      let released = false;
      const done = () => { if (!released) { released = true; release(); } };
      try {
        const connection = await entry.connection;
        const files = input.files ?? [];
        const headers = new Headers({ "content-type": files.length ? "application/octet-stream" : "application/json" });
        if (input.key) headers.set("Idempotency-Key", input.key);
        // The runner writes these bytes to its own temp directory; it never receives a path.
        if (files.length) headers.set("X-Emuly-Adb", JSON.stringify({ args: input.args, timeout_s: input.timeout_s,
          binary: input.binary === true, files: files.map(file => ({ name: file.name, size: file.bytes.length })) }));
        const { key: _key, ...sent } = input;
        const body = files.length ? Buffer.concat(files.map(file => Buffer.from(file.bytes))) : JSON.stringify(sent);
        const response = await send(connection, phone, `${connection.url}/adb`, { method: "POST", headers, body,
          redirect: "manual", cache: "no-store",
          // A file upload shares the same deadline as the command it feeds.
          signal: AbortSignal.any([entry.abort.signal, AbortSignal.timeout(input.timeout_s * 1000
            + (input.files?.length ? 180_000 : 20_000))]) });
        const reader = response.body?.getReader();
        if (!reader) throw new Error("Empty adb response");
        const type = response.headers.get("content-type") ?? "application/json";
        if (response.ok && !type.includes("application/json")) {
          // A pulled file or bugreport can pass the 4.5 MB Vercel response limit. Stream it, with the same cap.
          let sent = 0;
          const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const { done: end, value } = await reader.read();
                if (end) { controller.close(); done(); return; }
                sent += value.length;
                if (sent > ADB_DOWNLOAD_MAX_BYTES) { await reader.cancel(); throw new Error("adb response too large"); }
                controller.enqueue(value);
              } catch (error) { controller.error(error); done(); }
            },
            cancel(reason) { done(); return reader.cancel(reason); },
          });
          const forwarded = new Headers({ "content-type": type, "cache-control": NO_STORE });
          for (const name of ["content-length", "content-disposition"]) { const value = response.headers.get(name); if (value) forwarded.set(name, value); }
          return new Response(stream, { status: response.status, headers: forwarded });
        }
        const chunks: Uint8Array[] = []; let size = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read(); if (done) break;
            size += value.length;
            // JSON text can be larger than its decoded output; downloads have their own cap.
            if (size > ADB_DOWNLOAD_MAX_BYTES + 1024 * 1024) { await reader.cancel(); throw new Error("adb response too large"); }
            chunks.push(value);
          }
        } finally { reader.releaseLock(); }
        const relayed = new Headers({ "content-type": response.headers.get("content-type") ?? "application/json",
          "cache-control": NO_STORE });
        const disposition = response.headers.get("content-disposition");
        if (disposition) relayed.set("content-disposition", disposition);
        done();
        return new Response(Buffer.concat(chunks), { status: response.status, headers: relayed });
      } catch (error) { done(); throw error; }
    },
    /**
     * Raw relay for the agent-device proxy. Answers and large uploads stream. A small command body is read first, so
     * the call can use GitHub's session cookie like the other calls (see send): that saves about 1 s for each command.
     * A 401 or 403 can also come from the agent-device proxy itself. It ran nothing then, so one more try is safe.
     */
    async proxy(phone: Owner, path: string, init: ProxyRequest): Promise<Response> {
      if (!path.startsWith("/agent-device/") || /[\u0000-\u001f\u007f]/.test(path)) throw new Error("Invalid proxy route");
      activity?.mark(phone);
      const { entry, release } = acquire(phone);
      try {
        const connection = await entry.connection;
        const headers = withKey(phone, new Headers(init.headers));
        const signals = init.signal ? [entry.abort.signal, init.signal] : [entry.abort.signal];
        const options = { method: init.method, headers, redirect: "manual" as const, cache: "no-store" as const, signal: AbortSignal.any(signals) };
        const length = Number(headers.get("content-length") ?? NaN);
        let response: Response;
        if (connection.forwarded && (!init.body || length <= PROXY_BUFFER_BYTES)) {
          const body = init.body ? Buffer.from(await new Response(init.body).arrayBuffer()) : undefined;
          response = await send(connection, phone, `${connection.url}${path}`, { ...options, body });
        } else {
          if (connection.forwarded) headers.set("X-Github-Token", await token(phone.userId));
          response = await request(`${connection.url}${path}`, { ...options, body: init.body ?? undefined,
            // Node's fetch needs this for a streaming request body.
            duplex: init.body ? "half" : undefined,
          } as RequestInit & { duplex?: "half" });
        }
        const relayed = new Headers({ "content-type": response.headers.get("content-type") ?? "application/json",
          "cache-control": "no-store" });
        if (!response.body) { release(); return new Response(null, { status: response.status, headers: relayed }); }
        // Hold the connection lease until the CLI finishes reading, then return it to the idle timer.
        const reader = response.body.getReader();
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) { release(); controller.close(); return; }
              controller.enqueue(value);
            } catch (error) { release(); controller.error(error); }
          },
          async cancel(reason) { release(); await reader.cancel(reason).catch(() => {}); },
        });
        return new Response(body, { status: response.status, headers: relayed });
      } catch (error) {
        release();
        // A client walking away is not a tunnel failure; keep the reusable bridge for the next call.
        if (!init.signal?.aborted && entries.get(key(phone)) === entry) close(phone, "relay_failed");
        throw new Error("Phone connection failed. Try again.");
      }
    },
    async stream(phone: Owner) {
      const { entry, release } = acquire(phone);
      try {
        const connection = await entry.connection;
        const headers: Record<string, string> = withKey(phone, {});
        if (connection.forwarded) headers["X-Github-Token"] = await token(phone.userId);
        entry.abort.signal.throwIfAborted();
        entry.viewers++;
        // Opening the phone page moves last_activity_at once. Watching with no tap or key does not.
        // idle-stop.ts reads that time, so an open picture alone does not keep the phone running.
        activity?.mark(phone);
        observations?.mark(phone, "stream_attach", { count: entry.viewers });
        let released = false;
        const releaseStream = () => {
          if (released) return;
          released = true;
          observations?.mark(phone, "stream_detach", { count: Math.max(0, entry.viewers - 1) });
          entry.viewers--;
          release();
        };
        return { url: connection.url.replace(/^http/, "ws") + "/stream", headers, signal: entry.abort.signal, release: releaseStream,
          // The proxy needs to report which transport carried the stream and drop this bridge when GitHub stops the phone.
          route: connection.forwarded ? "forwarded" as const : "tunnel" as const,
          get viewers() { return entry.viewers; },
          drop() { if (entries.get(key(phone)) === entry) close(phone, "stream_dropped"); },
          acceptedInput() { observations?.input(phone); activity?.mark(phone); },
          failed() { if (connection.forwarded && entries.get(key(phone)) === entry) { close(phone, "stream_failed"); streamFallback.add(key(phone)); } } };
      } catch { release(); if (entries.get(key(phone)) === entry) close(phone, "stream_open_failed"); throw new Error("Stream unavailable"); }
    },
    /** Link and net-check calls. The runner's status and JSON error reach the caller unchanged. */
    async links(phone: Owner, path: LinksPath, body?: Record<string, unknown>): Promise<Response> {
      if (!["/links", "/links/remove", "/net-check", "/link-hints", "/egress", "/egress/check", "/system", "/system/writable", "/system/cert", "/system/cert/remove"].includes(path)) throw new Error("Invalid links route");
      // Reading the list is not an action: an open console tab polls it and must not keep the phone awake.
      if (body) activity?.mark(phone);
      const { entry, release } = acquire(phone);
      try {
        const connection = await entry.connection;
        const headers = new Headers({ "content-type": "application/json" });
        const response = await send(connection, phone, `${connection.url}${path}`, { method: body ? "POST" : "GET", headers,
          body: body ? JSON.stringify(body) : undefined, redirect: "manual", cache: "no-store",
          signal: AbortSignal.any([entry.abort.signal, AbortSignal.timeout(40_000)]) });
        const bytes = await response.arrayBuffer();
        if (!response.headers.get("content-type")?.includes("application/json")) return connectionUnavailable(path, response);
        return new Response(bytes, { status: response.status, headers: { "content-type": "application/json" } });
      } finally { release(); }
    },
    /**
     * Screen recording calls (phone/runner/recording.mjs). JSON replies keep the runner's status.
     * "file" streams the MP4 through without buffering it, and holds the lease until the body ends,
     * so the idle timer does not close the bridge during a long download.
     */
    async recording(phone: Owner, action: RecordingAction, body?: Record<string, unknown>): Promise<Response> {
      const routes: Record<RecordingAction, [string, string]> = { start: ["POST", "/recording/start"], stop: ["POST", "/recording/stop"],
        discard: ["POST", "/recording/discard"], status: ["GET", "/recording"], file: ["GET", "/recording/file"], grid: ["GET", "/recording/grid"],
        timeline: ["GET", "/recording/timeline"], frame: ["GET", "/recording/frame"],
        mark: ["POST", "/recording/mark"], notes: ["GET", "/recording/notes"] };
      const [method, route] = routes[action];
      // grid sends its options (fps, cols, width, count, page) as the query.
      // Older runners ignore new body fields. Version the write route so they reject
      // a guarded mutation before it can replace or discard an existing recording.
      const guarded = action === "start" ? body?.timeline === true : (action === "stop" || action === "discard") && body?.id !== undefined;
      const path = guarded ? `/recording/v1/${action}` : method === "GET" && body ? `${route}?${new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)]))}` : route;
      if (action === "start" || action === "stop") activity?.mark(phone);
      const { entry, release } = acquire(phone);
      let released = false;
      const done = () => { if (!released) { released = true; release(); } };
      try {
        const connection = await entry.connection;
        const headers = new Headers({ "content-type": "application/json" });
        const response = await send(connection, phone, `${connection.url}${path}`, { method, headers,
          body: method === "POST" ? JSON.stringify(body ?? {}) : undefined, redirect: "manual", cache: "no-store",
          // A 30-minute recording is up to ~1 GB; the download gets 10 minutes, every other call 40 s.
          signal: AbortSignal.any([entry.abort.signal, AbortSignal.timeout(action === "file" ? 600_000 : action === "grid" ? 120_000 : 40_000)]) });
        const type = response.headers.get("content-type") ?? "";
        if (action === "file" && response.ok && type.startsWith("video/mp4") && response.body) {
          const reader = response.body.getReader();
          const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const { done: end, value } = await reader.read();
                if (end) { controller.close(); done(); } else controller.enqueue(value);
              } catch (error) { controller.error(error); done(); }
            },
            cancel(reason) { done(); return reader.cancel(reason); },
          });
          const forwarded = new Headers({ "content-type": "video/mp4" });
          for (const name of ["content-length", "content-disposition"]) { const value = response.headers.get(name); if (value) forwarded.set(name, value); }
          return new Response(stream, { status: 200, headers: forwarded });
        }
        const bytes = await response.arrayBuffer();
        done();
        if ((action === "grid" || action === "frame") && response.ok && type.startsWith("image/jpeg")) {
          const forwarded = new Headers({ "content-type": "image/jpeg" });
          for (const [name, value] of response.headers) if (name.startsWith("x-grid-") || name === "x-frame-time-ms" || name === "x-recording-id") forwarded.set(name, value);
          return new Response(bytes, { status: 200, headers: forwarded });
        }
        if (!type.includes("application/json")) return connectionUnavailable(route, response);
        return new Response(bytes, { status: response.status, headers: { "content-type": "application/json" } });
      } catch (error) { done(); throw error; }
    },
    /** The runner end of a relay websocket. The caller opens it and calls release() when it closes. */
    async relay(phone: Owner, ports: number[]) {
      const { entry, release } = acquire(phone);
      try {
        const connection = await entry.connection;
        const headers: Record<string, string> = withKey(phone, {});
        if (connection.forwarded) headers["X-Github-Token"] = await token(phone.userId);
        entry.abort.signal.throwIfAborted();
        activity?.mark(phone);
        return { url: `${connection.url.replace(/^http/, "ws")}/links/relay?ports=${ports.join(",")}`, headers,
          signal: entry.abort.signal, release };
      } catch (error) { release(); throw error; }
    },
    /** query is only for GET /screenshot (scale, format) and GET /ui (all, live, seen, wait). */
    async request(phone: Owner, path: RunnerPath, body?: Record<string, unknown>, query?: Record<string, string>, read?: UiRead): Promise<Response> {
      assertCodespaceName(phone.codespaceName);
      if (!["/health", "/boot", "/stop", "/screenshot", "/ui", "/talkback", "/tap", "/swipe", "/key", "/agent-device-info", "/direct/revoke"].includes(path)) throw new Error("Invalid runner route");
      const { entry, release } = acquire(phone);
      try {
        if (read) read.connecting = Date.now();
        const connection = await (read ? waitUi(read, entry.connection) : entry.connection);
        const headers = new Headers({ "content-type": "application/json" });
        if (read) {
          read.signal.throwIfAborted();
          read.connected = Date.now();
          headers.set("x-emuly-ui-budget-ms", String(Math.max(1, read.deadline - read.connected - 500)));
        }
        const search = query && (path === "/screenshot" || path === "/ui") ? `?${new URLSearchParams(query)}` : "";
        const response = await send(connection, phone, `${connection.url}${path}${search}`, { method: body ? "POST" : "GET", headers,
          body: body ? JSON.stringify(body) : undefined, redirect: "manual", cache: "no-store",
          signal: AbortSignal.any([entry.abort.signal, read?.signal ?? AbortSignal.timeout(path === "/boot" ? BOOT_REQUEST_MS : path === "/stop" ? 180_000 : path === "/talkback" ? 60_000 : 20_000)]) });
        // Consume before releasing the lease: a slow image must not lose its bridge to the idle timer.
        const bytes = await response.arrayBuffer();
        // /ui errors are JSON with a hint for the agent (ui-tree.mjs): pass them through.
        const jsonError = (path === "/ui" || path === "/talkback") && response.headers.get("content-type")?.includes("application/json");
        if (!response.ok && !jsonError) throw new RunnerResponseError(`Runner ${path} returned ${response.status}.`);
        if (path === "/tap" || path === "/swipe" || path === "/key" || path === "/talkback") { observations?.input(phone); activity?.mark(phone); }
        const forwarded: Record<string, string> = { "content-type": response.headers.get("content-type") ?? "application/json" };
        const scale = response.headers.get("x-screenshot-scale");
        if (scale) forwarded["x-screenshot-scale"] = scale;
        return new Response(bytes, { status: response.status, headers: forwarded });
      } catch (error) {
        if (read?.signal.aborted) throw read.signal.reason;
        // Log the kind of failure (timeout, abort, network code, HTTP status) without any runner output.
        const cause = error instanceof Error ? (error as Error & { cause?: { code?: string } }).cause?.code : undefined;
        console.error(`[runner] ${phone.codespaceName} ${path} failed:`, error instanceof RunnerResponseError ? error.message
          : error instanceof Error ? `${error.name}${cause ? ` (${cause})` : ""}` : "unknown");
        // A timeout means the phone was slow (a screenshot during boot can take >20 s), not that the
        // connection is dead. Closing it would stop every viewer's video. A dead connection fails
        // the video stream too, and the stream closes it.
        const slow = error instanceof Error && error.name === "TimeoutError";
        if (!(error instanceof RunnerResponseError) && !slow && entries.get(key(phone)) === entry) close(phone, `request_failed:${path}`);
        if (slow) throw new RunnerTimeoutError(`The phone did not answer ${path} in time. It is often slow just after boot.`);
        throw new Error(`Phone connection failed (${path}). Try again.`);
      } finally {
        release();
      }
    },
  };
}
