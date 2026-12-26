// The real runner push modules on the laptop, wired as in phone/runner/runner.mjs. Only Android,
// adb and the APK tools are fake. Used by push.ts and by the two scenario CLIs next to it.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApps } from "../../phone/runner/apps.mjs";
import { createInstallNotifier } from "../../phone/runner/install-notifier.mjs";
import { createLinksNotifier, linksSummary } from "../../phone/runner/links-notifier.mjs";
import { createEvents, signEvent } from "../../phone/runner/events.mjs";
import { runnerEventKey } from "../../lib/phone/runner-events.ts";

export type LogEntry = Record<string, unknown>;
/** One push as the runner sent it, with the server answer. `status` 0: the network was down. */
export type Sent = { type: string; seq: number; key?: string; stage?: string; status: number; result?: string; at: number };

/** The repository root, so the scripts run from any folder. */
export const ROOT = new URL("../../", import.meta.url);

/** EMULY_TOKEN_KEY from .env.local, for the CLIs that post to the dev server. The value is never logged. */
export function devTokenKey(): string {
  const text = readFileSync(new URL(".env.local", ROOT), "utf8");
  const value = /^EMULY_TOKEN_KEY=(.*)$/m.exec(text)?.[1]?.trim().replace(/^"|"$/g, "");
  if (!value) throw new Error("EMULY_TOKEN_KEY is not set in .env.local");
  return value;
}

export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * One fake codespace network. `base` is the server origin (http). The runner accepts only an https
 * events URL, so the fetcher rewrites it, as a TLS proxy would. `down` makes each send fail.
 */
export function createSim({ base, secret, log = () => {} }: { base: string; secret: string; log?: (entry: LogEntry) => void }) {
  const network = { down: false };
  const sent: Sent[] = [];
  // The JS default `() => {}` types the runner's log option as taking no argument.
  const runnerLog = ((message: string) => log({ runnerLog: message })) as () => void;
  const eventsUrl = `${base.replace(/^http:/, "https:")}/api/runner/events`;

  const fetcher = async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const entry: Sent = { type: body.type, seq: body.seq, key: body.operation?.id, stage: body.operation?.stage, status: 0, at: Date.now() };
    sent.push(entry);
    if (network.down) { log({ send: entry.type, seq: entry.seq, stage: entry.stage, result: "network down" }); throw new TypeError("network down"); }
    const response = await fetch(url.replace(/^https:/, "http:"), init);
    const reply = await response.clone().json().catch(() => ({})) as { result?: string; error?: string };
    Object.assign(entry, { status: response.status, result: reply.result ?? reply.error });
    log({ send: entry.type, seq: entry.seq, stage: entry.stage, status: entry.status, result: entry.result });
    return response;
  };

  /** The runner's events.mjs for this codespace. Retry waits are cut to at most `maxPauseMs`. */
  function events(codespace: string, maxPauseMs = 1500) {
    const file = join(mkdtempSync(join(tmpdir(), "verify-events-")), ".events");
    writeFileSync(file, `${eventsUrl}\n${runnerEventKey(codespace, secret)}\n${codespace}\n`);
    return createEvents({ file, fetcher: fetcher as typeof fetch, pause: (ms: number) => sleep(Math.min(ms, maxPauseMs)),
      log: runnerLog });
  }

  /** install-notifier.mjs → events.mjs, as in runner.mjs. Views can come from apps.mjs or from a test. */
  function installNotifier(codespace: string, { throttleMs, maxPauseMs }: { throttleMs?: number; maxPauseMs?: number } = {}) {
    const runnerEvents = events(codespace, maxPauseMs);
    return createInstallNotifier({ throttleMs, pause: undefined, send: (view: { seq: number }, isStale: () => boolean) =>
      runnerEvents.send("install.state", { seq: view.seq, operation: view }, { stale: isStale }) });
  }

  /** The real apps.mjs with a fake SDK and adb. `install` runs as `adb install`; throw to fail it. */
  async function installRunner(codespace: string, { root = mkdtempSync(join(tmpdir(), "verify-apps-")), install = async () => { await sleep(300); } } = {}) {
    const notifier = installNotifier(codespace);
    const sdk = mkdtempSync(join(tmpdir(), "verify-sdk-"));
    mkdirSync(join(sdk, "build-tools", "34.0.0"), { recursive: true });
    let installed = false;
    const run = async (command: string, args: string[]) => {
      if (command === "readlink") return "/usr/lib/jvm/fake/bin/java";
      const text = args.join(" ");
      if (text.includes("dump badging")) { await sleep(200); return "package: name='com.example.verify' versionCode='7' versionName='7.0'\nminSdkVersion:'21'\n"; }
      return "";
    };
    const adb = async (args: string[]) => {
      if (args[0] === "install") { await install(); installed = true; return "Success"; }
      if (args.includes("--show-versioncode")) return installed ? "package:com.example.verify versionCode:7" : "";
      return "";
    };
    const apps = await createApps({ root, sdk, booted: async () => true, exclusive: async (work: () => Promise<unknown>) => work(),
      run, adb, onChange: (view: unknown) => notifier.notify(view) });
    return { apps, notifier, root };
  }

  /** links-notifier.mjs → events.mjs. `read` gives the GET /links and egress shapes; it may throw. */
  function linksRunner(codespace: string, read: () => Promise<{ links: unknown[]; egress: unknown }>, opts: { file?: string; tickMs?: number; resendMs?: number; now?: () => number } = {}) {
    const runnerEvents = events(codespace);
    const file = opts.file ?? join(mkdtempSync(join(tmpdir(), "verify-links-")), "links-state.json");
    return createLinksNotifier({ ...opts, file,
      read: async () => { const state = await read(); return linksSummary({ links: state.links }, state.egress); },
      send: (view: unknown, isStale: () => boolean) => runnerEvents.send("links.state", view, { stale: isStale }),
      log: runnerLog });
  }

  /** A signed POST of a body the real runner would never send. */
  async function raw(body: unknown, { codespace, key, sign = true, headers = {} }: { codespace: string; key?: string; sign?: boolean; headers?: Record<string, string | null> }) {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    const all: Record<string, string | null> = { "content-type": "application/json", "x-emuly-phone": codespace,
      "x-emuly-signature": sign ? signEvent(key ?? runnerEventKey(codespace, secret), text) : "0".repeat(64), ...headers };
    const response = await fetch(`${base}/api/runner/events`, { method: "POST", body: text,
      headers: Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== null)) });
    const reply = await response.json().catch(() => ({})) as { result?: string; error?: string };
    return { status: response.status, result: reply.result ?? reply.error, bytes: Buffer.byteLength(text) };
  }

  return { network, sent, events, installNotifier, installRunner, linksRunner, raw };
}
export type Sim = ReturnType<typeof createSim>;

/** Uploads `bytes` in chunks through the real apps.mjs. */
export async function upload(apps: Awaited<ReturnType<Sim["installRunner"]>>["apps"], { bytes, chunk, gapMs = 0, filename = "verify.apk" }: { bytes: number; chunk: number; gapMs?: number; filename?: string }) {
  const operation = await apps.create({ source: "upload", key: randomUUID(), filename, totalBytes: bytes });
  for (let offset = 0; offset < bytes; offset += chunk) {
    const part = Buffer.alloc(Math.min(chunk, bytes - offset), 65);
    await apps.content(operation.id, part, offset, createHash("sha256").update(part).digest("hex"));
    if (gapMs) await sleep(gapMs);
  }
  return operation;
}

/** A hand-made install operation for raw pushes and notifier-only scenarios. */
export const operation = (over: Record<string, unknown> = {}) => ({ id: randomUUID(), source: "url", filename: "verify.example.com",
  stage: "downloading", bytesReceived: 10, totalBytes: 100, canCancel: true, createdAt: new Date().toISOString(), ...over });

// The runner's own shapes: GET /links (links.mjs list()) and GET /egress (egressStatus() in runner.mjs).
const DIRECT = { mode: "direct", port: null, lock: false, laptop_connected: null, udp: "open" };
const ssh = (port: number, listening: boolean) => ({ port, route: "ssh", listening, relay_connected: false });
const relay = (port: number, connected: boolean) => ({ port, route: "relay", listening: false, relay_connected: connected });
const laptop = (lock: boolean, connected: boolean) => ({ mode: "laptop", port: 9050, lock, laptop_connected: connected, udp: "blocked" });
export const LINK_STATES = {
  empty: { links: [], egress: DIRECT },
  sshWait: { links: [ssh(8081, false)], egress: DIRECT },
  sshOpen: { links: [ssh(8081, true)], egress: DIRECT },
  relayOpen: { links: [ssh(8081, true), relay(3000, true)], egress: DIRECT },
  relayWait: { links: [ssh(8081, true), relay(3000, false)], egress: DIRECT },
  removed: { links: [relay(3000, false)], egress: DIRECT },
  proxyOn: { links: [ssh(9050, true)], egress: laptop(false, true) },
  proxyPaused: { links: [ssh(9050, false)], egress: laptop(false, false) },
  proxyLocked: { links: [], egress: laptop(true, false) },
  direct: { links: [], egress: DIRECT },
};
export type LinkState = keyof typeof LINK_STATES;
/** A links.state body for a raw push. */
export const linksBody = (seq: number, state: LinkState = "sshOpen") =>
  ({ type: "links.state", seq, ...linksSummary({ links: LINK_STATES[state].links }, LINK_STATES[state].egress) });
