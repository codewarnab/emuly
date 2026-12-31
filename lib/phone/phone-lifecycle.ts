import { retentionExpiry } from "../data/retention.ts";

/** Snapshot needed to reconcile provider state; contains no persistence handles. */
export function setupDescription(preset?: string) {
  return preset === "iphone" ? "Installing and booting iOS. First setup takes about 25 minutes."
    : "Installing Android and starting the runner. The first setup takes several minutes.";
}

type LifecyclePhone = {
  device_preset?: string;
  state: string; state_detail?: string | null; last_started_at: string | null; last_stopped_at: string | null;
  retention_at: string | null; retention_min: number;
};
type ProviderObservation = {
  state: string; last_used_at?: string; retention_expires_at?: string | null;
  machine?: { cpus: number } | null;
};

/** GitHub codespace states in which the machine runs and uses hours. */
export const ACTIVE_GITHUB_STATES: readonly string[] = ["Available", "Starting", "Creating", "Provisioning", "Rebuilding"];
/** GitHub states that end in a running codespace. Unavailable is a short host problem, not an error. */
const BOOTING_GITHUB_STATES: readonly string[] = [...ACTIVE_GITHUB_STATES, "Queued", "Awaiting", "Unavailable"];

export const PHONE_STATES = ["creating", "booting", "running", "stopping", "stopped", "error", "deleted"] as const;
export type PhoneState = typeof PHONE_STATES[number];
export const PHONE_EVENTS = ["start", "stop", "setup_ready", "setup_gave_up", "stopped", "delete"] as const;
export type PhoneEvent = typeof PHONE_EVENTS[number];
export type Transition = { ok: true; state: PhoneState } | { ok: false; reason: string };

const refuse = (reason: string): Transition => ({ ok: false, reason });
const to = (state: PhoneState): Transition => ({ ok: true, state });
const STILL_STOPPING = "The phone is still stopping. Start it again after it stops.";
const DELETED = "The phone was deleted.";
const NO_CODESPACE = "This phone has no codespace yet. Wait until it is created.";

/**
 * Every allowed change of persisted phone state, in one table. A refusal carries the reason for
 * the user. Provider observations go through `decidePhoneTransition`; this table is for requests
 * and for the results of Emuly's own work.
 */
const TRANSITIONS: Record<PhoneState, Record<PhoneEvent, Transition>> = {
  creating: { start: refuse(NO_CODESPACE), stop: refuse(NO_CODESPACE), setup_ready: refuse(NO_CODESPACE),
    setup_gave_up: to("error"), stopped: to("stopped"), delete: to("deleted") },
  booting: { start: to("booting"), stop: to("stopping"), setup_ready: to("running"), setup_gave_up: to("error"),
    stopped: to("stopped"), delete: to("deleted") },
  running: { start: to("running"), stop: to("stopping"), setup_ready: to("running"), setup_gave_up: refuse("Setup already finished."),
    stopped: to("stopped"), delete: to("deleted") },
  stopping: { start: refuse(STILL_STOPPING), stop: to("stopping"), setup_ready: refuse(STILL_STOPPING),
    setup_gave_up: refuse(STILL_STOPPING), stopped: to("stopped"), delete: to("deleted") },
  stopped: { start: to("booting"), stop: to("stopped"), setup_ready: refuse("The phone is stopped."),
    setup_gave_up: refuse("The phone is stopped."), stopped: to("stopped"), delete: to("deleted") },
  error: { start: to("booting"), stop: to("stopping"), setup_ready: refuse("Start the phone again."),
    setup_gave_up: to("error"), stopped: to("stopped"), delete: to("deleted") },
  deleted: { start: refuse(DELETED), stop: refuse(DELETED), setup_ready: refuse(DELETED), setup_gave_up: refuse(DELETED),
    stopped: refuse(DELETED), delete: to("deleted") },
};

/** The state after `event`, or the reason it is refused. An unknown state is refused. */
export function nextState(current: string, event: PhoneEvent): Transition {
  const row = (TRANSITIONS as Record<string, Record<PhoneEvent, Transition> | undefined>)[current];
  return row ? row[event] : refuse(`Unknown phone state ${current}.`);
}

/**
 * What a start or stop request does now. "done": the same stop already runs, so the request changes
 * nothing. "refuse" carries the reason for the user.
 */
export function decideRequest(operation: "start" | "stop", { state, codespaceName, keeping }: {
  state: string; codespaceName: string; keeping: boolean;
}): { action: "proceed" | "done" } | { action: "refuse"; reason: string } {
  if (keeping) return { action: "refuse", reason: "Keep it is in progress. Wait until the phone stops again." };
  if (operation === "stop" && state === "stopping") return { action: "done" };
  if (codespaceName.startsWith("pending:")) return { action: "refuse", reason: "This phone has no codespace yet. Create a new phone." };
  // A start now would reach GitHub before Shutdown and do nothing, so the phone would stop anyway.
  // Every refused cell of the table is refused here, not only the stopping row.
  const transition = nextState(state, operation);
  return transition.ok ? { action: "proceed" } : { action: "refuse", reason: transition.reason };
}

/** How long a start waits for GitHub to finish a shutdown. After that it asks for the start anyway. */
const SHUTDOWN_WAIT_MS = 120_000;
/**
 * The next step of an accepted start. GitHub refuses a start while the codespace is still shutting
 * down, so wait for Shutdown first. "join": GitHub already runs the codespace, so send no start.
 */
export function decideStart(codespaceState: string, waitedMs: number): "wait" | "join" | "request" {
  if (codespaceState === "ShuttingDown" && waitedMs < SHUTDOWN_WAIT_MS) return "wait";
  return ACTIVE_GITHUB_STATES.includes(codespaceState) ? "join" : "request";
}

/** How long after a stop request GitHub may still report a starting codespace. */
export const STOP_GRACE_MS = 180_000;
/** How long after a start request GitHub may still report a stopped codespace. */
export const START_GRACE_MS = 120_000;
/** Set by an Emuly start; only such a start may keep "booting" while GitHub still says Shutdown. */
export const START_PENDING_DETAIL = "GitHub is starting the codespace.";
export const SETUP_DETAIL = "Installing Android and starting the runner. The first setup takes several minutes.";
/** Setup waits while GitHub removes its old images from a new codespace's disk (phone/scripts/env.sh). */
export const DISK_WAIT_DETAIL = "Waiting for GitHub to free disk space on the new codespace. This takes about 2 minutes.";
/** GitHub answers a start before it leaves Shutdown. Until then, Shutdown does not mean that the phone is stopped. */
function startedRecently(phone: Pick<LifecyclePhone, "state" | "last_started_at">, now: number): boolean {
  return phone.state === "booting" && phone.last_started_at !== null
    && now - Date.parse(phone.last_started_at) < START_GRACE_MS;
}
/**
 * The states of a wake before Available. GitHub accepts a stop in Starting but ignores it (measured 29 Dec 2026, 3 of 3).
 * Not Provisioning, the first state of a new codespace: it takes longer, and the hours budget stops phones in turn.
 */
const NOT_UP_YET: readonly string[] = ["Shutdown", "Queued", "Starting"];
/**
 * The next step of an accepted stop. "wait": a start is on its way. A stop now would do nothing, and the
 * codespace would then start. "already": GitHub stops it, so send no stop.
 * It does not read state_detail: another write can replace that text while the start is still pending.
 */
export function decideStop(phone: Pick<LifecyclePhone, "state" | "last_started_at">, codespaceState: string, now: number): "wait" | "already" | "request" {
  if (NOT_UP_YET.includes(codespaceState) && startedRecently(phone, now)) return "wait";
  return ["Shutdown", "ShuttingDown"].includes(codespaceState) ? "already" : "request";
}
/** The state_detail of a failed setup that Emuly retries by itself. Shared, so a reader matches the writer. */
export const SETUP_FAILURE_DETAIL = "Phone setup failed. Emuly tries again in about 10 minutes.";
export const SETUP_DISK_DETAIL = "The codespace disk is too full to set up Android. Emuly tries again in about 10 minutes.";
export const SETUP_NEWER_FILES_DETAIL = "A newer version of Emuly set up this phone, and its phone runner did not start. This older version did not replace it.";
export const SETUP_UNKNOWN_CHOICES_DETAIL = "This version of Emuly does not know this phone's settings, so it installed nothing on the phone. The phone can start after Emuly is updated.";
/** The activity messages of a setup attempt. phones.ts finds the start of a retry with them. */
export const SETUP_STARTED_EVENT = "Phone setup started";
export const SETUP_FAILED_EVENT = "Phone setup failed.";
/** The activity message of a request. stage-start.ts finds the start of a stop or a keep with it. */
export const requestEvent = (operation: string, bulk = false) => `${operation} requested${bulk ? " (batch)" : ""}`;
/** The state_detail of a setup that failed until the give-up time. Only a new start continues. */
export const SETUP_GAVE_UP_DETAIL = "Phone setup failed for 1 hour. Emuly stopped the codespace. Start the phone to try again.";
/** The state_detail of a setup that never finished. Only a new start continues. */
export const SETUP_STUCK_DETAIL = "Phone setup did not finish in 30 minutes. Emuly stopped the codespace. Start the phone to try again.";

/** Decide persisted phone state from a provider observation at the supplied time.
 * The service retains responsibility for guards, writes, diagnostics and remote work.
 */
export function decidePhoneTransition({ previous, codespace, androidState, setupAvailable, setupFailure, stopRequestedAt, now }: {
  previous: LifecyclePhone; codespace: ProviderObservation; androidState: string;
  setupAvailable: boolean; setupFailure?: string; stopRequestedAt: number | null; now: number;
}) {
  const mapped = phoneState(codespace.state);
  const needsSetup = setupAvailable && androidState === "idle";
  // After a stop, GitHub can briefly report starting again. Past that window an Available
  // codespace means someone restarted it outside Emuly, so resume the normal setup path.
  const stillStopping = previous.state === "stopping" && (mapped === "stopping"
    || (mapped === "booting" && stopRequestedAt !== null && now - stopRequestedAt < STOP_GRACE_MS));
  // Keep showing the start until GitHub leaves Shutdown.
  const stillStarting = mapped === "stopped" && previous.state_detail === START_PENDING_DETAIL && startedRecently(previous, now);
  const state = codespace.state === "Available" && previous.state === "running" && !needsSetup ? "running"
    : stillStopping ? "stopping" : stillStarting ? "booting" : mapped;
  const started = ["Available", "Starting"].includes(codespace.state);
  const lastStarted = started && ["stopped", "error"].includes(previous.state) ? new Date(now).toISOString() : previous.last_started_at;
  const lastStopped = state === "stopped" && previous.state !== "stopped" ? new Date(now).toISOString() : previous.last_stopped_at;
  const retention = state === "stopped" ? retentionExpiry({ ...previous, last_stopped_at: lastStopped,
    retention_at: codespace.retention_expires_at ?? (previous.state === "stopped" ? previous.retention_at : null) }) : null;
  const detail = stillStarting ? START_PENDING_DETAIL : state === "running" ? null : codespace.state === "Available"
    ? (setupFailure ?? (setupAvailable ? (previous.state_detail === DISK_WAIT_DETAIL ? DISK_WAIT_DETAIL : setupDescription(previous.device_preset))
      : "Codespace available. Phone setup is not connected yet."))
    : codespace.state === "Unavailable" ? "GitHub reports the codespace as Unavailable. This is usually short. If it stays for 5 minutes, choose Stop, then Start."
    : state === "error" ? `GitHub reports ${codespace.state}. Check the codespace on GitHub.` : null;
  return { state, detail, lastStarted, lastStopped, retention };
}

/** Decide usage intervals without reading storage or consulting the system clock.
 * A core-count change closes the current interval and starts its replacement.
 */
export function decideRunChanges({ previous, codespace, state, source, open, now }: {
  previous: Pick<LifecyclePhone, "state" | "last_started_at" | "last_stopped_at"> & {
    cores: number | null; machine: string; idle_timeout_min: number; provider_idle_min?: number | null;
  };
  codespace: ProviderObservation; state: string; source: string;
  open?: { id: number; cores: number; started_at: string }; now: number;
}) {
  let close: { id: number; stoppedAt: string } | undefined;
  let create: { cores: number; startedAt: string } | undefined;
  const active = ACTIVE_GITHUB_STATES.includes(codespace.state);
  const cores = codespace.machine?.cpus ?? previous.cores ?? (previous.machine === "basicLinux32gb" ? 2 : 4);
  if (open && (state === "stopped" || state === "deleted" || (active && open.cores !== cores))) {
    // last_used_at is the start or connect time, not a stop timestamp and not the idle clock.
    // A keep-awake call does not move it. Add the idle window that GitHub got.
    const idleEnd = Date.parse(codespace.last_used_at ?? "") + (previous.provider_idle_min ?? previous.idle_timeout_min) * 60_000;
    const end = state === "stopped" && source === "reconciled" && previous.state !== "stopping" && Number.isFinite(idleEnd)
      ? Math.max(Date.parse(open.started_at), Math.min(now, idleEnd)) : now;
    close = { id: open.id, stoppedAt: new Date(end).toISOString() };
  }
  if (active && (!open || open.cores !== cores)) {
    const lastUsed = Date.parse(codespace.last_used_at ?? "");
    const knownStart = ["running", "booting"].includes(previous.state) ? Date.parse(previous.last_started_at ?? "") : lastUsed;
    const started = !open && source === "reconciled" && Number.isFinite(knownStart)
      ? Math.max(Date.parse(previous.last_stopped_at ?? "") || 0, Math.min(now, knownStart)) : now;
    create = { cores, startedAt: new Date(started).toISOString() };
  }
  return { close, create };
}

export function phoneState(state: string) {
  if (state === "Shutdown") return "stopped";
  if (state === "Deleted") return "deleted";
  // GitHub's API can report ShuttingDown for many minutes after its web page already shows
  // the codespace as stopped, while it saves the disk. Trust the API: stay "stopping" until
  // it reports Shutdown. A long "stopping" is not a poller fault.
  if (state === "ShuttingDown") return "stopping";
  // Unavailable is GitHub's short host problem while it creates or resumes a codespace. It
  // clears on its own or after a new start request, so it is not a phone error.
  if (BOOTING_GITHUB_STATES.includes(state)) return "booting";
  return "error";
}

/** After a failed setup, the wait before Emuly runs it again. */
export const SETUP_RETRY_MS = 10 * 60_000;
/** The wait before the poller checks a setup that is still working. */
export const SETUP_CHECK_MS = 20_000;
/** A setup that still fails this long after the start gives up and stops the codespace, so it uses no more hours. */
export const SETUP_GIVE_UP_MS = 60 * 60_000;
/** A setup that still says "working" this long after the start is stuck (2026-12-02: 6 phones looped for hours). */
const SETUP_WORKING_GIVE_UP_MS = 30 * 60_000;
/**
 * What follows a setup check that did not end in "ready": the time of the next try, and `giveUp` with
 * the texts for the user when no try follows. A start time that does not parse never gives up.
 */
export function decideSetupRetry({ status, startedAt, now, ios }: { ios?: boolean; status: "working" | "failed"; startedAt: string | null; now: number }): {
  retryAt: number; giveUp?: { detail: string; event: string };
} {
  const started = Date.parse(startedAt ?? "");
  const elapsed = Number.isFinite(started) ? now - started : 0;
  // A cold iPhone download, cache build and boot retry can exceed 30 minutes.
  // Keep polling at the working cadence until the same hard cap as a failed setup.
  if (status === "working" && ios && elapsed < SETUP_GIVE_UP_MS) return { retryAt: now + SETUP_CHECK_MS };
  if (status === "working" && !ios) {
    return { retryAt: now + SETUP_CHECK_MS, ...(elapsed >= SETUP_WORKING_GIVE_UP_MS
      ? { giveUp: { detail: SETUP_STUCK_DETAIL, event: "Phone setup did not finish in 30 minutes. Emuly stopped the codespace." } } : {}) };
  }
  return { retryAt: now + SETUP_RETRY_MS, ...(elapsed >= SETUP_GIVE_UP_MS
    ? { giveUp: { detail: SETUP_GAVE_UP_DETAIL, event: "Phone setup failed for 1 hour. Emuly stopped the codespace." } } : {}) };
}

/** A boot that has not finished after this long is a real failure, not a slow boot. */
const BOOT_GIVE_UP_MS = 15 * 60_000;
/**
 * True when a boot call ended but Android may still come up. `answered`: the runner answered /boot, so
 * its answer is final. Only a broken call may still be booting. `runnerAlive`: the runner then answered /health.
 */
export function isStillBooting({ booted, answered, runnerAlive, firstStarted, now }: {
  booted: boolean; answered: boolean; runnerAlive: boolean; firstStarted: string; now: number;
}): boolean {
  // The runner answers but Android is not up yet: boot.sh is still running. Keep "booting" so the
  // next sync joins this boot, instead of reporting a failure for a slow boot.
  return !booted && !answered && runnerAlive && now - Date.parse(firstStarted) < BOOT_GIVE_UP_MS;
}

/** A Keep it request (start, then stop) that has not finished after this long is dropped. A normal one takes a few minutes. */
export const KEEP_MAX_MS = 30 * 60_000;
/** The wait after one Keep it call to GitHub before the next one. */
const KEEP_RETRY_MS = 60_000;
/** The next step of a Keep it request: start the stopped codespace, then stop it, then it is "kept". */
export function decideKeep({ phase, requestedAt, attemptedAt, codespaceState, now }: {
  phase: string; requestedAt: string; attemptedAt: string | null; codespaceState: string; now: number;
}): "start" | "stop" | "wait" | "kept" | "codespace_lost" | "expired" {
  if (["Deleted", "Failed"].includes(codespaceState)) return "codespace_lost";
  // A keep that cannot finish (for example, every start gets a 402) must not block the phone forever.
  // Idle stop skips kept phones, so after this a running codespace is stopped as usual.
  // The negation also expires a requested_at that does not parse.
  if (!(now - Date.parse(requestedAt) < KEEP_MAX_MS)) return "expired";
  if (phase === "stopping" && codespaceState === "Shutdown") return "kept";
  const operation = codespaceState === "Available" ? "stop"
    : phase === "starting" && codespaceState === "Shutdown" ? "start" : "wait";
  return attemptedAt && now - Date.parse(attemptedAt) < KEEP_RETRY_MS ? "wait" : operation;
}

/** After this time with no matching Codespace on GitHub, an unconfirmed creation is treated as failed. */
export const UNCONFIRMED_CREATION_EXPIRY_MS = 30 * 60_000;
/** What an unconfirmed creation is, from the number of codespaces on GitHub with its display name. */
export function decideCreation({ matches, requestedAt, now }: {
  matches: number; requestedAt: string; now: number;
}): "confirmed" | "failed" | "unconfirmed" | "duplicate" {
  if (matches === 1) return "confirmed";
  if (matches > 1) return "duplicate";
  // No match is not proof that a timed-out POST failed. Never submit a replacement automatically.
  // GitHub lists a new Codespace within minutes, so a long absence does prove failure.
  return now - Date.parse(requestedAt) >= UNCONFIRMED_CREATION_EXPIRY_MS ? "failed" : "unconfirmed";
}

/**
 * True when a create that threw left no Codespace on GitHub. Only a definite rejection or a failure
 * before POST proves that. `status` is the HTTP status of a GitHub error, else undefined.
 */
export function createDefinitelyFailed({ submitted, status }: { submitted: boolean; status?: number }): boolean {
  return !submitted || (status !== undefined && status >= 400 && status < 500 && status !== 408);
}
