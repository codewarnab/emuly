import { createHash } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import { asyncDb } from "../data/async-db";
import { apiPatterns, createApiUsage, errorOf, type ApiPattern } from "./api-usage";
import { meterBytes } from "./meter-bytes";
import { withAgentHelp } from "../agent-help";
import { createHintBox } from "../agent-hints";
import { env } from "../env";
import { skillUpdate, withSkillUpdate } from "../skill-update";
import { SKILL_NAME, skillVersion } from "../agent-runbook";

// One recorder per function instance. On Vercel, waitUntil keeps the instance alive for the flush
// after the response is sent, so a request never waits for it.
const usage = createApiUsage(asyncDb, task => { if (process.env.VERCEL) waitUntil(task); });
const hints = createHintBox();

/**
 * Wraps a /v1 route handler to count the call anonymously (see api-usage.ts).
 * The wrapper reads the status and the time, adds agent help to JSON errors (lib/agent-help.ts),
 * and for a JSON error it reads the `error` code from a copy of the body, in the background.
 */
export function withApiUsage<C>(route: (request: Request, context: C) => Response | Promise<Response>) {
  // Every JSON error also gets agent help (lib/agent-help.ts): a fix, retry limits and the CLI install.
  const handler = async (request: Request, context: C) => {
    let finishHints = async (response: Response) => response;
    try { finishHints = hints.begin(request); } catch { /* no hints */ }
    const response = await route(request, context);
    let helped = response;
    try { helped = await withAgentHelp(response, request, env.baseUrl); } catch { /* keep the reply */ }
    // Advice when the agent works the slow way (lib/agent-hints.ts).
    try { helped = await finishHints(helped); } catch { /* keep the reply */ }
    // An old skill that sends its version hears about the update on any /v1 call (lib/skill-update.ts).
    let final = helped;
    try { final = await withSkillUpdate(helped, request, skillVersion(), env.baseUrl, SKILL_NAME); } catch { /* keep the reply */ }
    try { countHints(request, helped, final); } catch { /* counting never changes the reply */ }
    return final;
  };
  return async (request: Request, context: C): Promise<Response> => {
    if (process.env.EMULY_DIAGNOSTICS !== "1") return handler(request, context);
    const started = performance.now();
    const { pathname } = new URL(request.url);
    // The caller hash only groups calls for the pattern detector, in memory. It is never stored.
    const credential = request.headers.get("authorization") ?? /emuly_session=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? "";
    const caller = credential ? createHash("sha256").update(credential).digest("base64url").slice(0, 16) : "";
    const count = (status: number, error?: unknown) => usage.record({ method: request.method, pathname, headers: request.headers,
      status, durationMs: performance.now() - started, error }, caller);
    let response: Response;
    try { response = await handler(request, context); }
    catch (error) { count(500); throw error; }
    try {
      if (response.status >= 400 && (response.headers.get("content-type") ?? "").includes("application/json") && response.body) {
        const durationMs = performance.now() - started;
        const read = response.clone().json().then((body: { error?: unknown; errorCode?: unknown; reason?: unknown }) => {
          const reason = `ui_unavailable_${String(body?.reason)}`;
          if (body?.error === "ui_unavailable" && (apiPatterns as readonly string[]).includes(reason)) usage.pattern(reason as ApiPattern);
          const screenshotReason = `screenshot_failed_${String(body?.reason)}`;
          if (/^\/v1\/phones\/[^/]+\/screenshot\/?$/.test(pathname) && (apiPatterns as readonly string[]).includes(screenshotReason)) {
            usage.pattern(screenshotReason as ApiPattern);
          }
          return errorOf(body?.errorCode ?? body?.error);
        }, () => "other")
          .then(error => usage.record({ method: request.method, pathname, headers: request.headers, status: response.status, durationMs, error }, caller));
        if (process.env.VERCEL) waitUntil(read);
      } else {
        count(response.status);
        if (response.ok && request.method === "POST" && pathname.endsWith("/talkback")) {
          const read = response.clone().json().then(countTalkback, () => {});
          if (process.env.VERCEL) waitUntil(read);
        }
      }
    } catch { /* Counting never changes the response. */ }
    return meterBytes(request, response, (bytesIn, bytesOut) => usage.bytes(request.method, pathname, bytesIn, bytesOut));
  };
}

/**
 * TalkBack use, counts only: each "on", and the Piper voice install that the first "on" of a phone
 * starts (installed, failed, or still running when the reply went).
 */
function countTalkback(body: { action?: unknown; voice?: { install?: unknown } }) {
  if (body?.action !== "on") return;
  usage.pattern("talkback_on");
  const install = body.voice?.install;
  if (install === "installed") usage.pattern("talkback_piper_installed");
  else if (install === "failed") usage.pattern("talkback_piper_failed");
  else if (install === "installing") usage.pattern("talkback_piper_slow");
}

/**
 * Counts the update hints that a reply carries, and CLI downloads. Counts only, no ids.
 * - skill_hint_sent: the reply got `skill_update`, from withSkillUpdate or from the phone list.
 * - cli_hint_sent: on the CLI's HEAD /v1/cli check, its hash differs from the server copy.
 * - cli_download: a GET /v1/cli, a fresh install or an update.
 */
function countHints(request: Request, before: Response, after: Response) {
  if (process.env.EMULY_DIAGNOSTICS !== "1") return;
  const { pathname } = new URL(request.url);
  const method = request.method.toUpperCase();
  const ok = after.status < 300;
  const list = method === "GET" && /^\/v1\/phones\/?$/.test(pathname) && ok
    && skillUpdate(request, skillVersion(), env.baseUrl, SKILL_NAME) !== null;
  if (after !== before || list) usage.pattern("skill_hint_sent");
  if (/^\/v1\/cli\/?$/.test(pathname) && ok) {
    if (method === "GET") usage.pattern("cli_download");
    const mine = /^cli\/([a-f0-9]{7})$/.exec(request.headers.get("x-emuly-client") ?? "")?.[1];
    const theirs = after.headers.get("x-emuly-cli-sha256")?.slice(0, 7);
    if (method === "HEAD" && mine && theirs && mine !== theirs) usage.pattern("cli_hint_sent");
  }
}

/** Counts one event of the GitHub star toast. No user id is stored. */
export function countStarPrompt(event: "shown" | "closed" | "starred") {
  if (process.env.EMULY_DIAGNOSTICS === "1") usage.pattern(`star_prompt_${event}`);
}

/** Counts the dashboard events stream (`events_*` in api-usage.ts). `amount` is seconds for events_seconds. */
export function countEvents(name: "open" | "seconds" | "idle_close" | "check" | "check_changed", amount = 1) {
  if (process.env.EMULY_DIAGNOSTICS === "1") usage.pattern(`events_${name}`, Date.now(), amount);
}

/** Counts one skill install or update: a fetch of /.well-known/skills/index.json. */
export function countSkillDownload() {
  if (process.env.EMULY_DIAGNOSTICS === "1") usage.pattern("skill_download");
}

/**
 * Counts the bytes of a route outside /v1, such as the dashboard's screen.png. `label` is a fixed
 * name with no ids, for example "GET /app/phones/{id}/screen.png".
 */
export function withBytes<A extends unknown[]>(label: string, route: (request: Request, ...rest: A) => Response | Promise<Response>) {
  return async (request: Request, ...rest: A): Promise<Response> => {
    const response = await route(request, ...rest);
    if (process.env.EMULY_DIAGNOSTICS !== "1") return response;
    const [method, path] = label.split(" ") as [string, string];
    return meterBytes(request, response, (bytesIn, bytesOut) => usage.bytes(method, path, bytesIn, bytesOut));
  };
}

/**
 * Counts one dashboard server action, such as the Delete button, in diagnostic_api with the route
 * "ACTION <name>". Server actions are not /v1 routes, so withApiUsage never sees them.
 */
export function countAction(name: string, headers: Headers, status: number, durationMs: number, error?: string) {
  if (process.env.EMULY_DIAGNOSTICS !== "1") return;
  usage.record({ method: "POST", pathname: "", route: `ACTION ${name}`, headers, status, durationMs, error });
}
