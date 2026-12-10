import "server-only";
import { PORTS, runnerHost } from "../../phone/runner/contracts.mjs";
import { getAccessToken } from "../github/github-token.ts";
import { makeDirectPortPublic, reopenDirectPort } from "../github/codespace-tunnel.ts";
import { issueAgentTicket, issueChunkTicket, issueDirectTicket, type AgentTicketInput } from "./direct-ticket.ts";
import { claimLease, leaseHeld } from "../data/coordination.ts";
import { logError } from "../shared/log-error.ts";

/** EMULY_DIRECT_STREAM: "off" (default), "all", or a comma list of user ids. */
export function directStreamEnabled(userId: number) {
  const flag = process.env.EMULY_DIRECT_STREAM ?? "off";
  if (!process.env.EMULY_DIRECT_SECRET) return false;
  if (flag === "all") return true;
  return flag.split(",").map(item => item.trim()).includes(String(userId));
}

export const PUBLIC_WAIT_MS = 2_500;

// Why this cache exists, and why it is keyed by boot:
// Port 8791 must be public for the direct path. Making it public costs about 1.5 s of GitHub and
// tunnel calls, so we do it once and remember the result. But GitHub removes the port's public
// setting each time the codespace stops. A cache keyed only by codespace then said "public" for a
// closed port after the first Stop and Wake: every viewer failed fast on the direct path, the browser
// blamed the user's network ("blocked", with DNS advice), and video stayed on the slower Vercel path.
// So each entry also keeps the boot (phones.android_started_at). A new boot is a cache miss, and the
// first ticket after a start makes the port public again. That call happens anyway on a cold server,
// so normal use gets no extra trip. A caller with no boot (the app-install route) uses the entry as it is.
//
// Option we did not take (1 Dec 2026): declare port 8791 as public in the codespace config
// (devcontainer.json "portsAttributes"), so GitHub opens it at each start and the first ticket after
// a Wake skips the ~1.3 s publish call. Not done because: (1) it is not confirmed that GitHub accepts a
// public visibility from that file; (2) GitHub reads the file only when it creates a codespace, so
// existing phones would not get it; (3) an org policy that forbids public ports would ignore it.
// It could only be a speed gain on top of this cache, never a replacement: keep this code as the safety net.
type PortEntry = { boot: string | undefined; pending: Promise<boolean> };
const g = globalThis as unknown as { __directPorts?: Map<string, PortEntry>; __directPortMarks?: PortMarks };
const ports = () => g.__directPorts ??= new Map();
/** Old codespaces would stay in the map forever; a phone list is far smaller than this. */
const MAX_PORT_ENTRIES = 500;

/**
 * What one server instance tells the others, through coordination_leases (rows expire after 120 s).
 * On Vercel the boot (warmDirectPort) and the first ticket usually run in different instances, and each
 * has its own `ports()` map. Without a shared mark, the ticket instance would publish again and wait
 * ~1.3 s for GitHub. 120 s covers the first viewer after a Wake; a later viewer pays one publish, as before.
 */
export type PortMarks = {
  /** True when an instance made this boot's port public in the last 120 s. */
  known(codespaceName: string, boot: string): Promise<boolean>;
  mark(codespaceName: string, boot: string): Promise<void>;
  /**
   * True for the first recheck of this codespace and boot in 120 s. Bounds the GitHub calls that a
   * browser (or a script with the user's cookie) can cause through POST /direct-result.
   */
  claimRecheck(codespaceName: string, boot: string): Promise<boolean>;
};
// Lazy, so importing this file never opens the database. A database error only costs speed
// (one more publish) or keeps a reported block visible; it never opens a port or hides a block.
const db = async () => (await import("../data/async-db.ts")).asyncDb();
const databaseMarks: PortMarks = {
  known: (cs, boot) => db().then(database => leaseHeld(database, `direct-public:${cs}:${boot}`)),
  mark: (cs, boot) => db().then(database => claimLease(database, `direct-public:${cs}:${boot}`, "public")).then(() => {}),
  claimRecheck: (cs, boot) => db().then(database => claimLease(database, `direct-recheck:${cs}:${boot}`, "recheck")),
};
// Every call is guarded here too, so no marks object can fail a publish or a recheck.
const marks = (): PortMarks => {
  const m = g.__directPortMarks ?? databaseMarks;
  const guard = <T>(where: string, fallback: T) => (error: unknown) => { logError(where, error); return fallback; };
  return {
    known: (cs, boot) => m.known(cs, boot).catch(guard("direct_port_mark", false)),
    mark: (cs, boot) => m.mark(cs, boot).catch(guard("direct_port_mark", undefined)),
    claimRecheck: (cs, boot) => m.claimRecheck(cs, boot).catch(guard("direct_port_recheck", false)),
  };
};

/** In-memory marks for tests and for a single local server. */
export function memoryPortMarks(): PortMarks {
  const held = new Set<string>();
  const claim = (key: string) => { if (held.has(key)) return false; held.add(key); return true; };
  return {
    known: async (cs, boot) => held.has(`public:${cs}:${boot}`),
    mark: async (cs, boot) => { held.add(`public:${cs}:${boot}`); },
    claimRecheck: async (cs, boot) => claim(`recheck:${cs}:${boot}`),
  };
}
/** Tests swap the shared marks; undefined restores the database. */
export function setPortMarks(value: PortMarks | undefined) { g.__directPortMarks = value; }

function remember(codespaceName: string, entry: PortEntry) {
  const map = ports();
  map.delete(codespaceName);
  map.set(codespaceName, entry);
  // A Map keeps insertion order, so the first key is the least recently set.
  if (map.size > MAX_PORT_ENTRIES) map.delete(map.keys().next().value as string);
}

type PortOptions = { boot?: string | null; publish?: typeof makeDirectPortPublic; token?: typeof getAccessToken };

/**
 * One public-port call per codespace boot, shared across server instances for 120 s (PortMarks).
 * A failure is logged and forgotten, so a later ticket tries again.
 */
export function ensureDirectPort(userId: number, codespaceName: string, { boot, publish = makeDirectPortPublic, token = getAccessToken }: PortOptions = {}) {
  const known = ports().get(codespaceName);
  if (known && (!boot || known.boot === boot)) return known.pending;
  const shared = marks();
  const publishNow = () => token(userId).then(secret => publish(secret, codespaceName, AbortSignal.timeout(15_000)))
    .then(async ok => { if (ok && boot) await shared.mark(codespaceName, boot); return ok; });
  const entry: PortEntry = { boot: boot ?? known?.boot,
    pending: (boot ? shared.known(codespaceName, boot) : Promise.resolve(false))
      .then(hit => hit || publishNow())
      .catch(error => { logError("direct_port_publish", error); return false; }) };
  void entry.pending.then(ok => { if (!ok && ports().get(codespaceName) === entry) ports().delete(codespaceName); });
  remember(codespaceName, entry);
  return entry.pending;
}

/** ensureDirectPort, but false after `ms`: the caller then uses the Vercel path. The timer is always cleared. */
export async function waitForDirectPort(userId: number, codespaceName: string, boot: string | null | undefined, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([ensureDirectPort(userId, codespaceName, { boot }),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), ms); })]);
  } finally { clearTimeout(timer); }
}

/**
 * The browser said the direct path failed fast ("blocked"). That has two causes, and the browser
 * cannot tell them apart: the user's network refuses *.app.github.dev (DNS block), or our port is
 * not public (for example, a codespace restart that this server instance did not see).
 * We ask GitHub. "reopened": the port was closed and is public again, so it was our fault and the
 * caller must not save a network block. "public": the port was open, so the block is real and must
 * stay visible. "unknown": GitHub did not answer, or public ports are not allowed; the caller saves the
 * block, so a real block is never hidden. "limited": a check of this boot already ran in the last
 * 120 s. The caller saves nothing: that check may still be reopening the port (two tabs failing at
 * once), and saving a block then would show DNS advice for a port we were fixing. A real block was
 * saved by the first check.
 *
 * The 120 s limit (PortMarks.claimRecheck) matters: if GitHub's answer never showed the port as public,
 * every report would say "reopened", the browser would try direct again and report again, and a user
 * with a real block would loop through ~3 GitHub calls per round and never see the notice.
 */
export async function recheckDirectPort(userId: number, codespaceName: string, { boot, reopen = reopenDirectPort, token = getAccessToken }:
  { boot?: string | null; reopen?: typeof reopenDirectPort; token?: typeof getAccessToken } = {}): Promise<"reopened" | "public" | "unknown" | "limited"> {
  // A phone with no boot yet (null android_started_at) shares the key "none": it only costs a wait.
  const key = boot ?? ports().get(codespaceName)?.boot ?? "none";
  if (!await marks().claimRecheck(codespaceName, key)) return "limited";
  const state = await token(userId).then(secret => reopen(secret, codespaceName, AbortSignal.timeout(15_000)))
    .catch(error => { logError("direct_port_recheck", error); return "unknown" as const; });
  if (state === "unavailable") logError("direct_port_recheck", new Error("public ports are not allowed for this codespace"));
  if (state !== "reopened" && state !== "public") return "unknown";
  const known = boot ?? ports().get(codespaceName)?.boot;
  remember(codespaceName, { boot: known, pending: Promise.resolve(true) });
  if (known) await marks().mark(codespaceName, known);
  return state;
}

/**
 * Makes port 8791 public and wakes GitHub's tunnel for it while Android boots, before any viewer asks.
 *
 * Why (measured 1 Dec 2026 on Bright Fox, Stop then Wake): our runner listened on 8791 from 21:51:15 IST,
 * 42 s before the first viewer. The first ticket made the port public at about 21:51:57. For the next
 * ~4.5 s GitHub's tunnel held every request to the port (a curl took 4.46 s; DNS, TCP and TLS took 0.11 s,
 * and the request never reached the runner). The browser gives the direct socket 3 s (DIRECT_OPEN_MS), so
 * the first try after each Wake failed and the video started on the slower Vercel path. Later requests
 * took 0.2-0.3 s. A warm codespace does not have this stall: it comes only with the first publish after a boot.
 *
 * So the boot (performBoot) calls this at its start. The publish is the same call the first ticket made,
 * only ~40 s earlier, and the request below takes the tunnel stall while Android still boots. The viewer
 * then finds a public, warm port. We keep DIRECT_OPEN_MS at 3 s, so a real network block still shows fast.
 * The request carries no ticket: the runner answers 404 and starts nothing. Never put a secret in it.
 * Errors are ignored: the first ticket still makes the port public, as before.
 * The request waits at most WARM_REQUEST_MS: the stall lasted ~4.5 s, and performBoot waits for this
 * warm-up after "ready" is saved, so a hanging tunnel must not keep the boot function alive for long.
 */
const WARM_REQUEST_MS = 8_000;
export async function warmDirectPort(userId: number, codespaceName: string, boot: string,
  { ensure = ensureDirectPort, request = fetch }: { ensure?: typeof ensureDirectPort; request?: typeof fetch } = {}) {
  if (!directStreamEnabled(userId)) return false;
  if (!await ensure(userId, codespaceName, { boot })) return false;
  await request(`https://${runnerHost(codespaceName, PORTS.DIRECT)}/warm`, { method: "HEAD", signal: AbortSignal.timeout(WARM_REQUEST_MS) })
    .then(response => response.body?.cancel(), () => {});
  return true;
}

export type DirectStream = { url: string; ticket: string };

/** The direct URL and ticket, or undefined when the browser must use the Vercel path. */
export async function directStream(input: { userId: number; phoneId: string; codespaceName: string; sessionId: string; quality: string; origin: string; boot?: string | null }): Promise<DirectStream | undefined> {
  if (!directStreamEnabled(input.userId)) return undefined;
  // The first ticket waits a short time. If the port is not public yet, this view uses Vercel.
  if (!await waitForDirectPort(input.userId, input.codespaceName, input.boot, PUBLIC_WAIT_MS)) return undefined;
  const ticket = issueDirectTicket({ ...input });
  return ticket ? { url: `wss://${runnerHost(input.codespaceName, PORTS.DIRECT)}`, ticket } : undefined;
}

export type DirectChunks = { url: string; ticket: string; exp: number };

/**
 * The direct URL and chunk ticket for one browser APK upload, or undefined when the chunks must use Vercel.
 * The caller checks that the runner reports the `directChunk` capability.
 */
export async function directChunks(input: { userId: number; phoneId: string; codespaceName: string; operationId: string; origin: string; boot?: string | null }): Promise<DirectChunks | undefined> {
  if (!directStreamEnabled(input.userId)) return undefined;
  if (!await waitForDirectPort(input.userId, input.codespaceName, input.boot, PUBLIC_WAIT_MS)) return undefined;
  const issued = issueChunkTicket(input);
  return issued ? { url: `https://${runnerHost(input.codespaceName, PORTS.DIRECT)}`, ...issued } : undefined;
}

/**
 * The direct feed URL for an agent, with its one-time ticket in the query, or undefined when the
 * agent must use the Vercel relay (direct port off for this user, or not public in time).
 */
export async function directAgentStream(input: AgentTicketInput & { boot?: string | null }): Promise<{ url: string; exp: number } | undefined> {
  if (!directStreamEnabled(input.userId)) return undefined;
  if (!await waitForDirectPort(input.userId, input.codespaceName, input.boot, PUBLIC_WAIT_MS)) return undefined;
  const issued = issueAgentTicket(input);
  return issued ? { url: `wss://${runnerHost(input.codespaceName, PORTS.DIRECT)}/agent?ticket=${issued.ticket}`, exp: issued.exp } : undefined;
}
