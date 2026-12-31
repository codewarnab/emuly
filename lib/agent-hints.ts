import { createHash } from "node:crypto";

/**
 * Hints on success: advice when an agent works the slow way (docs/agent-experience-plan.md, Phase 2).
 *
 * A hint never changes the status, the body's own fields or the error code. It only adds:
 * - On a JSON reply to the slow call itself: a `hints` list, at once. The hint is about that call,
 *   so it is sent next to it (an `input tap X Y` through /adb).
 * - On a binary reply (a PNG): `X-Emuly-Hint` and `X-Emuly-Hint-Message` headers, at once.
 *   Agents save PNGs with `-o` and rarely read headers, so the hint is also owed and sent with
 *   the caller's next JSON object reply.
 *
 * Rules:
 * - Only agent keys get hints. The browser (session cookie) gets none.
 * - `X-Emuly-Hints: off` turns them off (some tools pay per token).
 * - The same hint goes into JSON at most once per caller per 10 minutes.
 *
 * Best effort: owed hints and the 10-minute limit live in a Map in memory, in this function instance.
 * That adds no network trip (no Turso read or write on the hot path). The cost is that the limit is not
 * exact: a cold start, or a call that lands on another Vercel instance, starts with an empty Map, so the
 * same hint can come back sooner than 10 minutes, and an owed hint can be missed. Both cost only a few
 * tokens. Do not move this state to the database to make it exact: the extra trip costs more than a hint.
 *
 * To add a hint: add its message to HINTS and its rule to RULES. A hint for another route than /adb has its own
 * function, for example timelineOf().
 *
 * Use: `const finish = hints.begin(request)` before the route runs (it may read a small JSON body
 * from a copy of the request), then `response = await finish(response)`.
 */

export const HINTS = {
  use_talkback_route: "TalkBack: POST /v1/phones/<id>/talkback {\"action\":\"on\"}, then next, previous, activate. "
    + "Taps through adb do not move TalkBack focus. Each reply gives what TalkBack said.",
  use_screenshot_route: "Screenshots: GET /v1/phones/<id>/screenshot?scale=0.5 - same screen, ~1/4 of the image tokens, "
    + "shared within 1 s. Drop scale for a full-size picture for the user. "
    + "Add format=webp if your image tool reads WebP: same pixels, about half the bytes.",
  use_webp: "Smaller screenshots: if your image tool reads WebP, add format=webp to GET /v1/phones/<id>/screenshot "
    + "(?format=webp, or &format=webp after scale). Same pixels, about half the bytes. Save it as .webp if Content-Type is image/webp.",
  tap_by_element: "Taps at guessed points miss when the layout moves. agent-device clicks real buttons by text and waits for them. "
    + "Setup: emuly-playbook references/tasks/agent-device.md (ask the user first). "
    + "Without it: GET /v1/phones/<id>/ui gives each element's tap point.",
  use_apps_open: "Opening apps: POST /v1/phones/<id>/apps/open {\"packageId\":\"com.app\"} finds the launcher activity for you; "
    + "add \"restart\":true to force-stop first or \"clear_data\":true to reset the app. The reply names the app in front. "
    + "GET /v1/phones/<id>/apps lists the packages.",
  use_app_installs: "For an APK: emuly install <phone> app.apk sends it straight to the phone. In a build-and-install loop, "
    + "run emuly dev <phone> once, then use local adb install (add --incremental on Android 11+): no upload through Emuly. "
    + "A public URL: POST /v1/phones/<id>/app-installs with source url. Chunks through Emuly have a daily limit; "
    + "direct chunks (?direct=1) and URL installs have none. emuly-playbook references/tasks/apps.md.",
  use_dev_loop: "You upload whole APKs again and again. Run emuly dev <phone> once, "
    + "then use local adb install (add --incremental on Android 11+): Gradle and Android Studio install from your machine, and the app opens before the last bytes arrive. "
    + "Or use emuly install <phone> app.apk. emuly-playbook references/tasks/apps.md.",
  use_pull: "Reading files: POST /v1/phones/<id>/adb {\"args\":[\"pull\",\"/path/on/phone\"]} returns the file itself (up to 100 MB), "
    + "with no base64 and no 5 MB text limit. Save it with curl -o.",
  use_ui_route: "Reading the screen: GET /v1/phones/<id>/ui returns each element with its text, id and tap point, "
    + "in one call, as JSON. No dump, pull or XML. It waits for the screen to settle and retries for you.",
  use_links: "To reach a server on your machine from the phone, use POST /v1/phones/<id>/links. "
    + "GET /v1/phones/<id>/net-check tests the route. emuly-playbook references/tasks/local-servers.md.",
  use_timeline: "Recording a test? Start it with {\"timeline\":true} (CLI: --timeline). The stop reply then lists what changed on the screen "
    + "after each tap, with times, so you need not watch the video. The app's text goes into that log; \"timeline_text\":false leaves it out. "
    + "Use it next time, no need to record again. emuly-playbook references/tasks/screenshots.md.",
  use_slower_poll: "This answer has not changed in your last 10 calls. Ask at most once a minute. "
    + "Once a phone is starting, GET /v1/phones/<id>?wait_for=ready&timeout_s=60 replies when it is ready. More equal calls get a 60 s wait (429).",
  use_live_feed: "You take many screenshots. If you must see each change fast, POST /v1/phones/<id>/stream-ticket gives the live screen as video, "
    + "with a new frame every 33 ms. emuly-playbook references/tasks/live-feed.md. For your own checks, ?scale=0.5 is smaller. For normal tests, continue as you are.",
} as const;
export type HintCode = keyof typeof HINTS;
export type Hint = { code: HintCode; message: string };

const RESEND_MS = 10 * 60_000;
/** Two chunked APK uploads within this time mean a build loop: use_dev_loop. */
const LOOP_MS = 10 * 60_000;
/** An upload whose chunks go straight to the phone (emuly install, APK over 16 MiB): Emuly sees only this create. */
const isDirectStart = (request: Request) => request.method === "POST" && new URL(request.url).searchParams.get("direct") === "1"
  && /^\/v1\/phones\/[^/]+\/app-installs\/?$/.test(new URL(request.url).pathname);
/** A direct upload falls back to relay chunks at once, so a relay start this soon after one is the same upload. */
const FALLBACK_MS = 2 * 60_000;
/** The first chunk of a chunked APK upload through Emuly, which sends the whole APK through Vercel. */
const isRelayStart = (request: Request) => request.method === "PUT" && request.headers.get("x-upload-offset") === "0"
  && /^\/v1\/phones\/[^/]+\/app-installs\/[^/]+\/content\/?$/.test(new URL(request.url).pathname);
const MAX_CALLERS = 5_000;
/** More screenshots than this in one minute: use_live_feed. It is only a tip, because an agent may need each picture. */
const SHOTS_PER_MINUTE = 20;
const isScreenshot = (request: Request) => request.method === "GET" && /^\/v1\/phones\/[^/]+\/screenshot\/?$/.test(new URL(request.url).pathname);
const BODY_LIMIT = 64 * 1024;

/**
 * `begin` runs before the route and returns `finish`, which adds hint headers or a `hints` field
 * to the reply. `finish` returns the same response when there is nothing to add.
 */
/** `extra` is a hint that the caller of `finish` found itself (lib/repeat-guard.ts). */
export type HintBox = { begin(request: Request): (response: Response, extra?: HintCode) => Promise<Response> };

export function createHintBox(now: () => number = Date.now): HintBox {
  // caller -> owed codes and when each code last went out in JSON.
  const callers = new Map<string, { owed: Set<HintCode>; sentAt: Map<HintCode, number>; uploads: number[]; shots: number[]; directAt?: number }>();

  function stateOf(caller: string) {
    let state = callers.get(caller);
    if (!state) {
      state = { owed: new Set(), sentAt: new Map(), uploads: [], shots: [] };
      callers.set(caller, state);
      if (callers.size > MAX_CALLERS) callers.delete(callers.keys().next().value!);
    }
    return state;
  }

  function owe(caller: string, code: HintCode) {
    const state = stateOf(caller);
    if (now() - (state.sentAt.get(code) ?? -Infinity) >= RESEND_MS) state.owed.add(code);
  }

  function take(caller: string): Hint[] {
    const state = callers.get(caller);
    if (!state?.owed.size) return [];
    const hints = [...state.owed].map(code => ({ code, message: HINTS[code] }));
    for (const { code } of hints) state.sentAt.set(code, now());
    state.owed.clear();
    return hints;
  }

  async function finish(caller: string, request: Request, response: Response, sent?: AdbBody, extra?: HintCode): Promise<Response> {
    // A 401 means the Bearer value is not a real key. Keep it out of the Map, so random values
    // cannot push real callers out (MAX_CALLERS) and reset their limit.
    if (response.status === 401) return response;
    let trigger = extra ?? triggerOf(request, response, sent) ?? loopOf(caller, request, response) ?? shotsOf(caller, request, response) ?? webpOf(request, response) ?? await timelineOf(request, response);
    // `emuly install` sends a small APK through /adb itself. Telling it to use `emuly install` is noise.
    if (trigger === "use_app_installs" && isCli(request.headers.get("x-emuly-client"))) trigger = undefined;
    if (trigger) owe(caller, trigger);
    // A binary reply cannot carry a hints field: send the hint in headers now. It stays owed for the next JSON reply.
    if (!isJson(response)) return trigger ? withHeaders(response, { code: trigger, message: HINTS[trigger] }) : response;
    return flushOwed(caller, response);
  }

  /**
   * A build loop: the second chunked APK upload by one caller within LOOP_MS. Each such upload sends the
   * whole APK through Vercel (Fast Origin Transfer); emuly dev with local adb sends none. Counts only the
   * first chunk (offset 0) of an accepted upload, so a retried chunk or a large APK counts once.
   */
  function loopOf(caller: string, request: Request, response: Response): HintCode | undefined {
    const direct = isDirectStart(request);
    if (!response.ok || !(direct || isRelayStart(request))) return undefined;
    const state = stateOf(caller);
    const at = now();
    if (direct) state.directAt = at;
    else if (state.directAt !== undefined && at - state.directAt < FALLBACK_MS) return undefined;
    state.uploads = [...state.uploads.filter(time => at - time < LOOP_MS), at];
    return state.uploads.length >= 2 ? "use_dev_loop" : undefined;
  }

  /** Many screenshots in one minute. */
  function shotsOf(caller: string, request: Request, response: Response): HintCode | undefined {
    if (!response.ok || !isScreenshot(request)) return undefined;
    const state = stateOf(caller), at = now();
    state.shots = [...state.shots.filter(time => at - time < 60_000), at];
    return state.shots.length > SHOTS_PER_MINUTE ? "use_live_feed" : undefined;
  }

  /** Adds the caller's owed hints to a JSON object reply. */
  async function flushOwed(caller: string, response: Response): Promise<Response> {
    if (!callers.get(caller)?.owed.size) return response;
    const body = await readObject(response);
    if (!body || "hints" in body) return response;
    return replaceBody(response, { ...body, hints: take(caller) });
  }

  return {
    begin(request) {
      const caller = callerKey(request);
      if (!caller) return async response => response;
      const sent = readAdbBody(request);
      return async (response, extra) => finish(caller, request, response, notedArgs.has(request) ? { args: notedArgs.get(request) } : await sent, extra);
    },
  };
}

type AdbBody = { args?: unknown };

/** Args the adb route parsed, by request. The route reads JSON and multipart; the hints need not parse again. */
const notedArgs = new WeakMap<Request, unknown[]>();

/**
 * The adb route calls this after it reads the body, so a multipart call (`install @file0`) gets its hint.
 * Without a note, the hints read a small JSON body themselves (readAdbBody).
 */
export function noteAdbArgs(request: Request, args: unknown[]) { notedArgs.set(request, args); }

const isAdb = (request: Request) => request.method === "POST" && /^\/v1\/phones\/[^/]+\/adb\/?$/.test(new URL(request.url).pathname);
/** The emuly CLI sends "cli/<version>", or "cli" when it cannot read its own version (bin/emuly.mjs). */
const isCli = (client: string | null) => client === "cli" || !!client?.startsWith("cli/");

/** What a hint rule sees: the /adb args, the shell commands in them, and the reply. */
type Call = { args: unknown[]; commands: string[]; response: Response };

/**
 * One row per hint, checked in order; the first match wins. `onErrors` rules also fire on a failed
 * reply, because a failed call is when the agent reads the reply most closely.
 *
 * Order matters: one call gives one hint, so `am start ...; screencap -p` gets only use_apps_open.
 * Rows that name a clear better route come first; the screenshot and tap rows come last because
 * the agent may still need that output. Put a new row where its advice should win.
 */
const RULES: { code: HintCode; onErrors: boolean; match(call: Call): boolean }[] = [
  // TalkBack the hard way (docs/talkback-plan.md, Phase 3b). Raw touch input fails or is refused, so it hints on errors too.
  { code: "use_talkback_route", onErrors: true, match: ({ args, commands }) => (args[0] === "emu" && args[1] === "event")
    || commands.some(c => /^(?:sendevent\s|hid\s)|\/dev\/(?:uhid|input\/)/.test(c)) },
  { code: "use_talkback_route", onErrors: false, match: ({ commands }) => commands.some(c =>
    /^settings\s+(?:put|get)\s+secure\s+(?:enabled_accessibility_services|accessibility_enabled)\b/.test(c)
    || /^cmd\s+accessibility\b/.test(c) || (/^am\s+(?:start|startservice|start-foreground-service)\b/.test(c) && /talkback/i.test(c))) },
  // Taps and swipes through adb while TalkBack is on: they do not move TalkBack focus (the runner says TalkBack is on).
  { code: "use_talkback_route", onErrors: false, match: ({ commands, response }) => response.headers.get("x-emuly-talkback") === "on"
    && commands.some(c => /^input\s+(?:touchscreen\s+)?(?:tap|swipe|draganddrop)\b/.test(c)) },
  { code: "use_apps_open", onErrors: true, match: ({ commands }) => commands.some(c =>
    /^(?:(?:am|cmd\s+activity)\s+start(?:-activity)?(?=\s|$)|monkey\s+.*-p\s)/.test(c)) },
  // `adb install`, not `shell pm install`, which reads a file already on the phone.
  { code: "use_app_installs", onErrors: true, match: ({ args }) => args[0] === "install" || args[0] === "install-multiple" },
  { code: "use_links", onErrors: true, match: ({ commands }) => commands.some(c => /^(?:(?:toybox\s+)?(?:nc|netcat)\s|cmd\s+connectivity\b)/.test(c)) },
  // base64 is always a binary read. cat only when the output was over 5 MB or not text (the runner says so).
  { code: "use_pull", onErrors: true, match: ({ commands, response }) => commands.some(c => /^base64\s+\S/.test(c))
    || (commands.some(c => /^cat\s+\S/.test(c)) && (response.status === 413 || response.headers.get("x-emuly-output") === "binary")) },
  // A UI dump through /adb (`shell uiautomator dump`, `exec-out uiautomator dump /dev/tty`): /ui does it in one call.
  { code: "use_ui_route", onErrors: true, match: ({ args, commands }) => commands.some(c => /^uiautomator\s+dump\b/.test(c))
    || (args[0] === "exec-out" && args.slice(1).join(" ").trim().startsWith("uiautomator dump")) },
  // `/adb` answers screencap with image/png; pull and bugreport answer octet-stream.
  { code: "use_screenshot_route", onErrors: false, match: ({ response }) => (response.headers.get("content-type") ?? "").startsWith("image/png") },
  { code: "tap_by_element", onErrors: false, match: ({ commands }) => commands.some(c => /^input\s+(?:touchscreen\s+)?tap\s+\d/.test(c)) },
];

/**
 * A recording that ended without a timeline. At the stop and not at the start, so no agent restarts a recording that runs.
 * An old runner has no timeline and says nothing about it: no hint then.
 */
async function timelineOf(request: Request, response: Response): Promise<HintCode | undefined> {
  if (request.method !== "POST" || !response.ok || !/^\/v1\/phones\/[^/]+\/recording\/stop\/?$/.test(new URL(request.url).pathname)) return undefined;
  const timeline = (await readObject(response))?.timeline as { mode?: unknown } | null | undefined;
  return timeline?.mode === "off" ? "use_timeline" : undefined;
}

/**
 * A PNG from the screenshot route when the caller named no format. An explicit format=png is a choice, and
 * format=webp can still give a PNG on an old runner: no hint for either.
 */
function webpOf(request: Request, response: Response): HintCode | undefined {
  if (!response.ok || !isScreenshot(request) || new URL(request.url).searchParams.get("format")) return undefined;
  return (response.headers.get("content-type") ?? "").startsWith("image/png") ? "use_webp" : undefined;
}

/** The slow call this reply answers, if any. */
function triggerOf(request: Request, response: Response, sent?: AdbBody): HintCode | undefined {
  if (!isAdb(request)) return undefined;
  const args = Array.isArray(sent?.args) ? sent.args : [];
  const call = { args, commands: shellCommands(args), response };
  return RULES.find(rule => (rule.onErrors || response.ok) && rule.match(call))?.code;
}

/**
 * The commands in a `shell` call, split at `;`, `&&`, `||` and `|` outside quotes, so
 * `sleep 1; am start ...` counts and `echo 'a;am start'` does not. `sh -c "..."` (or bash) is
 * opened one level, so the commands inside it count too.
 * Works for one shell string and for separate args. Empty for anything else.
 */
function shellCommands(args: unknown[]): string[] {
  if (args[0] !== "shell" || !args.every(arg => typeof arg === "string")) return [];
  return splitCommands((args.slice(1) as string[]).join(" ")).flatMap(command => {
    const inner = /^(?:sh|bash)\s+-c\s+(['"])(.*)\1$/.exec(command);
    return inner ? splitCommands(inner[2]!) : [command];
  });
}

/** Splits a shell line at `;`, `&&`, `||` and `|` that are not inside quotes or after a backslash. */
function splitCommands(line: string): string[] {
  const parts: string[] = [];
  let quote = "", part = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "\\" && quote !== "'") { part += c + (line[++i] ?? ""); continue; }
    if (quote) { if (c === quote) quote = ""; part += c; continue; }
    if (c === "'" || c === '"') { quote = c; part += c; continue; }
    if (c === ";" || c === "|" || (c === "&" && line[i + 1] === "&")) {
      if (line[i + 1] === c) i++;
      parts.push(part); part = ""; continue;
    }
    part += c;
  }
  parts.push(part);
  return parts.map(p => p.trim()).filter(Boolean);
}

/** The JSON body of an /adb call, read from a copy before the route reads it. Multipart uploads are skipped. */
async function readAdbBody(request: Request): Promise<AdbBody | undefined> {
  if (!isAdb(request) || !(request.headers.get("content-type") ?? "").includes("application/json")) return undefined;
  if (Number(request.headers.get("content-length") ?? 0) > BODY_LIMIT) return undefined;
  try {
    const text = await request.clone().text();
    return text.length > BODY_LIMIT ? undefined : JSON.parse(text) as AdbBody;
  } catch { return undefined; }
}

/** A hash of the agent key, used only as an in-memory map key. Undefined for sessions, no auth or hints off. */
function callerKey(request: Request): string | undefined {
  if (request.headers.get("x-emuly-hints")?.trim().toLowerCase() === "off") return undefined;
  const auth = request.headers.get("authorization") ?? "";
  if (!/^Bearer\s+\S/i.test(auth)) return undefined;
  return createHash("sha256").update(auth).digest("base64url").slice(0, 16);
}

const isJson = (response: Response) => (response.headers.get("content-type") ?? "").includes("application/json") && !!response.body
  && Number(response.headers.get("content-length") ?? 0) <= BODY_LIMIT;

/**
 * The JSON object of a reply, or undefined. Many replies have no content-length, so the read stops
 * after BODY_LIMIT bytes: a 5 MB /adb stdout costs no full read and parse just to skip the hint.
 */
async function readObject(response: Response): Promise<Record<string, unknown> | undefined> {
  const reader = response.clone().body?.getReader();
  if (!reader) return undefined;
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      bytes += part.value.byteLength;
      if (bytes > BODY_LIMIT) { void reader.cancel(); return undefined; }
      chunks.push(part.value);
    }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

function withHeaders(response: Response, hint: Hint): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Emuly-Hint", hint.code);
  headers.set("X-Emuly-Hint-Message", hint.message);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function replaceBody(response: Response, body: Record<string, unknown>): Response {
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(JSON.stringify(body), { status: response.status, statusText: response.statusText, headers });
}
