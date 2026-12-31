import "server-only";
import { isMachineName } from "../shared/codespace-name.ts";
import { logError } from "../shared/log-error.ts";
import { redactSecrets } from "../shared/redact.ts";
import { waitUntil } from "@vercel/functions";
import { holdLease, leaseHeld, withLease, independentWork, CoordinationBusyError, type HeldLease } from "../data/coordination.ts";
import type { SetupResult } from "./phone-setup.ts";
import { savedChoices, type PhoneChoices } from "./runner-compatibility.ts";
import { DEFAULT_DEVICE_PRESET, devicePreset } from "../shared/device-presets.ts";
import { androidVersion, DEFAULT_ANDROID_VERSION } from "../shared/phone-images.ts";
import { PROVIDER_IDLE_MIN, validIdle } from "../shared/idle.ts";
import { randomBytes } from "node:crypto";
import { transaction, type DatabaseQueries } from "../data/async-database.ts";
import { finishBoot, parseBootNote, type BootNote } from "./boot-finish.ts";
import { bootStartedAt, type StoredBoot } from "./boot-start.ts";
import { GitHubError, PHONE_MACHINE, type Codespace, type createGitHubClient } from "../github/github.ts";
import { assertMutationRate } from "../data/rate-limit.ts";
import { emitEvent, type EventEmitter } from "../data/events.ts";
import type { Client } from "@libsql/client";
import { createDefinitelyFailed, decideCreation, decideKeep, decidePhoneTransition, decideRequest, decideRunChanges, decideSetupRetry, decideStart, decideStop, DISK_WAIT_DETAIL, isStillBooting,
  KEEP_MAX_MS, phoneState, requestEvent, SETUP_CHECK_MS, SETUP_DISK_DETAIL, SETUP_FAILED_EVENT, SETUP_FAILURE_DETAIL, SETUP_NEWER_FILES_DETAIL, SETUP_RETRY_MS, setupDescription, SETUP_STARTED_EVENT, SETUP_UNKNOWN_CHOICES_DETAIL, START_PENDING_DETAIL, STOP_GRACE_MS, UNCONFIRMED_CREATION_EXPIRY_MS } from "./phone-lifecycle.ts";
import { candidatePhoneName, PHONE_ID } from "../shared/phone-name.ts";
import { createDiagnostics, measure, newDiagnosticId } from "../diagnostics/diagnostics.ts";
import { createStateCounts, stateErrorOf, type StateReason } from "../diagnostics/state-usage.ts";
import { publicAddress } from "../webhooks/webhook-security.ts";
import { RUNNER_VERSION } from "../../phone/runner/contracts.mjs";

type GitHub = ReturnType<typeof createGitHubClient>;
type StoredPhone = {
  id: string; codespace_name: string; state: string; state_detail: string | null;
  retention_min: number; last_started_at: string | null; last_stopped_at: string | null;
  cores: number | null; machine: string; idle_timeout_min: number; provider_idle_min?: number | null; device_preset?: string; play_store?: number; android_version?: number; ios_services?: string | null;
  retention_at: string | null;
  stop_reason: string | null; location: string | null;
  android_state: string; android_error: string | null;
};
import { PhoneInputError, PhoneStateError } from "./phone-errors.ts";
import { STOP_UNCONFIRMED } from "./phone-stage.ts";
export { PhoneInputError, PhoneStateError, UNCONFIRMED_CREATION_EXPIRY_MS };

/**
 * How often a pending start asks GitHub for the codespace state. A wake is Available about 10 s after the start
 * (measured 22 Dec 2026), but with a 5 s step Emuly saw it at 13.2 s (median of 679 wakes). So ask each 2 s in the
 * first minute, then each 5 s. One wake costs about 6 GitHub calls of the user's 5,000 each hour.
 */
export const START_WATCH_MS = 5_000;
export const START_WATCH_FAST_MS = 2_000;
const START_WATCH_FAST_FOR_MS = 60_000;
/** A pending start stops watching after this long; the poller continues as before. */
export const START_WATCH_DEADLINE_MS = 15 * 60_000;
/** How often a stop asks GitHub for the codespace state, until Shutdown. */
export const STOP_WATCH_MS = 3_000;
/** A stop stops watching after this long; the poller continues as before. */
export const STOP_WATCH_DEADLINE_MS = 5 * 60_000;

/** A user action waits this long for a sync or another action to release the phone lock. */
const USER_LOCK_WAIT_MS = 20_000;
/** Each runner /stop call answers within 80 s, so three calls cover stop.sh's 120 s qemu wait. */
const STOP_ATTEMPTS = 3;
/** How long a wake asks the autostarted runner before setup falls back to SSH. */
const WAKE_CHECK_MS = 20_000;

export function createPhoneService({ database, github, clock = Date.now, maxPhones, setup, collectProgress, runner, dispatchBoot, warmDirect, disconnect, userLockWaitMs = USER_LOCK_WAIT_MS, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), emit = (event, queries = database) => emitEvent(event, queries) }: {
  database: Client;
  /** How long a user action waits for the phone lock. Tests pass a short value; production uses the default. */
  userLockWaitMs?: number;
  /** Installs the emulator and runner in an Available codespace. Without it, phones stay booting. */
  /** Starts or checks phone setup. "working" means: ask again later. */
  setup?: ((userId: number, codespaceName: string, choices: PhoneChoices | null) => Promise<"ready" | "working" | SetupResult>) & {
    /** True when the runner already answers with current scripts, so setup over SSH can be skipped. */
    quickCheck?: (userId: number, codespaceName: string, choices: PhoneChoices | null, waitMs?: number) => Promise<boolean>;
  };
  collectProgress?: (userId: number, codespaceName: string) => Promise<void>;
  runner?: (userId: number, id: string, path: "/boot" | "/stop" | "/health", body?: Record<string, unknown>) => Promise<Response>;
  /** Runs `bootNow` in a separate request (on Vercel: a fresh function invocation). */
  dispatchBoot?: (userId: number, id: string) => Promise<void>;
  /** Opens and warms the direct video port during a boot; see warmDirectPort in direct-stream.ts. */
  warmDirect?: (userId: number, codespaceName: string, boot: string) => Promise<unknown>;
  disconnect?: (userId: number, id: string, codespaceName: string) => void;
  github: GitHub;
  /** Not used since phones stopped storing a runner secret. Callers may still pass it. */
  encrypt?: (value: string, context: string) => Uint8Array;
  clock?: () => number;
  maxPhones?: number;
  sleep?: (ms: number) => Promise<void>;
  emit?: EventEmitter;
}) {
  if (maxPhones !== undefined && (!Number.isSafeInteger(maxPhones) || maxPhones < 1)) {
    throw new Error("EMULY_MAX_PHONES must be a positive integer or unset");
  }
  /**
   * One request at a time for each phone, across every server instance: a database lease
   * `phone:<id>:busy`. acquire() is null when another request holds it.
   */
  const busy = {
    held: (id: string, queries: DatabaseQueries = database) => leaseHeld(queries, `phone:${id}:busy`),
    acquire: (id: string) => holdLease(database, `phone:${id}:busy`),
  };
  const background = (work: Promise<unknown>) => {
    // Reconciliation retries persisted state. Log the kind of failure, never its message.
    // A busy lease means another check already runs this work: expected, not an error.
    const settled = work.catch(error => { if (!(error instanceof CoordinationBusyError)) logError("background", error); });
    if (process.env.VERCEL) waitUntil(settled);
    else void settled;
  };
  const diagnostics = createDiagnostics(database);
  // Diagnostics (anonymous): state-change counts. record() never waits; on Vercel, waitUntil keeps the flush alive.
  const states = createStateCounts(() => database, task => { if (process.env.VERCEL) waitUntil(task); });
  // diagnostics.reconcile() and prune() run once a minute in the scheduler (scheduler-parts.ts, reconcile.ts), not here.
  const iso =() => new Date(clock()).toISOString();
  const setupWorking = new Map<string, number>();
  /** How often a start or a stop asks GitHub while the codespace is still in the state before it. */
  const SHUTDOWN_POLL_MS = 3_000;
  /** A boot holds the lease `boot:<id>` (startBoot). A boot that died leaves it to expire after 120 s. */
  const bootingNow = (id: string) => leaseHeld(database, `boot:${id}`);

  const startBoot = (userId: number, id: string) => independentWork(() => withLease(database, `boot:${id}`, () => performBoot(userId, id)));
  /** Start a boot in its own request when the host provides one, so it gets a full time budget. */
  const kickBoot = (userId: number, id: string) => background(dispatchBoot
    ? dispatchBoot(userId, id).catch(error => {
      console.error(`[boot] ${id}: dispatch failed, booting in this request`, error instanceof Error ? error.name : "unknown");
      return startBoot(userId, id);
    })
    : startBoot(userId, id));
  async function performBoot(userId: number, id: string) {
    // startBoot holds the boot lease, so only one boot runs for each phone.
    if (!runner || (await busy.held(id))) return;
    const started = iso();
    let operationId: string | undefined;
    let warming: Promise<unknown> | undefined;
    try {
      operationId = await diagnostics.current(userId, id);
      let firstStarted = started;
      let codespaceName: string | undefined;
      // Only a phone a person started from the dashboard may restart Android for an empty home screen.
      let repairHome = false;
      const claimed = await transaction(database, async queries => {
        if (await busy.held(id, queries)) return false;
        const before = (await queries.execute({ sql: "SELECT android_state, android_started_at, boot_started_at, boot_started_for, codespace_name, home_repair, device_preset FROM phones WHERE user_id = ? AND id = ?", args: [userId, id] })).rows[0];
        repairHome = Number(before?.home_repair) === 1;
        if (typeof before?.codespace_name === "string") codespaceName = before.codespace_name;
        // A retry joins a boot that is still running; keep its first start time for the limit and the total.
        const joined = before?.android_state === "booting" ? bootStartedAt(before as StoredBoot) : null;
        firstStarted = joined ?? started;
        const changed = await queries.execute({ sql: `UPDATE phones SET android_state = 'booting', android_started_at = ?, boot_started_at = ?, boot_started_for = ?,
          android_error = NULL, boot_note = NULL
          WHERE user_id = ? AND id = ? AND state = 'running' AND android_state != 'stopping'`, args: [started, firstStarted, started, userId, id] });
        if (!changed.rowsAffected) return false;
        if (!joined) await event(userId, id, "step", before?.device_preset === "iphone" ? "Connecting to iOS" : "Android starting", queries);
        return true;
      });
      if (!claimed) return;
      // Runs beside /boot, which waits ~40 s for Android, so it ends inside this request. It must
      // finish before the first viewer, so that viewer does not wait for GitHub's tunnel (warmDirectPort).
      // `started` is the new android_started_at: the ticket route then finds this boot in its port cache.
      // A joining retry warms again on purpose. It writes a new android_started_at (the attempt that
      // finishBoot and the runner's push event match on), and the ticket route looks up the port cache
      // by that column. Warming with firstStarted would make every ticket of this boot miss the cache.
      // The port is still public from the first attempt, so the second publish is short and harmless.
      if (codespaceName) warming = warmDirect?.(userId, codespaceName, started).catch(error => logError("direct_port_warm", error));
      let booted = false;
      let note: BootNote | undefined;
      let runnerAlive = false;
      // True when the runner answered /boot. Its answer is final; only a broken call may still be booting.
      let answered = false;
      try {
        await diagnostics.scope(operationId, () => measure("android_boot", async () => {
          // The attempt id lets the runner tag its push event with this boot (runner-events.ts).
          const result = await runner(userId, id, "/boot", { attempt: started, repairHome, ...(operationId ? { diagnosticOperation: operationId } : {}) });
          // Each failure carries a diagnosticCode, so android_boot records say why, not unknown_failure.
          const reply = await result.json().catch((error: unknown) => {
            throw Object.assign(error instanceof Error ? error : new Error("Bad /boot reply."), { diagnosticCode: "invalid_reply" });
          });
          answered = true;
          note = parseBootNote(reply.note);
          if (reply.booted !== true) throw Object.assign(new Error("Android boot was not confirmed."),
            { diagnosticCode: result.ok ? "boot_not_confirmed" : "runner_error" });
        }));
        booted = true;
      } catch (error) {
        // TODO: Preserve distinct boot failure codes for emulator exit, Android startup timeout
        // and connection loss. Capture only allowlisted diagnostics before reporting failure.
        // Show users and agents elapsed time and recovery steps. Investigate a bounded retry
        // only for confirmed transient failures after checking that no boot is still in progress.
        // Never expose runner output: log only the error kind and our own fixed message.
        const kind = !(error instanceof Error) ? "unknown"
          : error.message === "Android boot was not confirmed." ? `${error.name}: ${error.message}` : error.name;
        console.error(`[boot] ${id}: /boot did not confirm Android`, kind);
        // The /boot call can break while Android still boots (a closed tunnel, an ended function).
        // Ask the runner directly before saving a failure.
        try {
          const health = await (await runner(userId, id, "/health")).json();
          booted = health.booted === true;
          note = parseBootNote(health.boot_note);
          runnerAlive = true;
          if (booted) console.warn(`[boot] ${id}: /health shows Android ready after a failed /boot`);
        } catch (healthError) {
          console.error(`[boot] ${id}: /health check failed`, healthError instanceof Error ? healthError.name : "unknown");
        }
      }
      if (isStillBooting({ booted, answered, runnerAlive, firstStarted, now: clock() })) {
        console.warn(`[boot] ${id}: Android still booting; the next sync joins this boot`);
        return;
      }
      // A runner push event (runner-events.ts) may have ended this boot first; "already" is the same result.
      const ended = await finishBoot(database, { userId, id, attempt: started, booted, note }, clock(), redact);
      const changed = ended !== "stale";
      void diagnostics.finish(operationId, changed ? booted ? "succeeded" : "failed" : "cancelled");
    } finally {
      // Wait for the port warm-up only here, after the boot result is saved, so it never delays "ready".
      // On Vercel the function ends with this request; an unfinished warm-up would be cut off.
      // It is bounded: at most 15 s for the publish and WARM_REQUEST_MS for the tunnel request.
      await warming;
      // Progress collection is independent of the readiness transaction.
      if (operationId && collectProgress) {
        const target = (await database.execute({ sql: "SELECT codespace_name FROM phones WHERE id = ? AND user_id = ? AND state = 'running'", args: [id, userId] })).rows[0];
        if (target) background(collectProgress(userId, String(target.codespace_name)));
      }
    }
  }

  const startSetup = (userId: number, id: string, codespaceName: string, chained = false) => independentWork(async () => {
    const again = await withLease(database, `setup:${id}`, () => performSetup(userId, id, codespaceName, chained));
    // The lease is released here, so the next check cannot overlap the previous one.
    if (!again || (await busy.held(id))) return;
    const stored = await phone(userId, id).catch(() => undefined);
    if (stored?.state === "booting") background(startSetup(userId, id, codespaceName, true));
  });
  async function performSetup(userId: number, id: string, codespaceName: string, chained = false) {
    // startSetup holds the setup lease, so only one setup runs for each phone.
    if (!setup) return false;
    {
      const operationId = await diagnostics.current(userId, id);
      const attemptId = newDiagnosticId();
      // A phone that was stopped before had a finished setup, so autostart.sh starts its runner.
      let wake = false;
      // Null: a newer deploy saved a choice that this server does not know, so it installs nothing.
      let choices: PhoneChoices | null = null;
      const attempt = await transaction(database, async queries => {
        const current = await phone(userId, id, queries);
        if (current.state !== "booting" || current.codespace_name !== codespaceName) return;
        wake = current.last_stopped_at !== null;
        choices = savedChoices(current);
        const saved = (await queries.execute({ sql: "SELECT attempt, retry_at, failed FROM phone_setup_attempts WHERE phone_id = ?", args: [id] })).rows[0];
        if (!chained && Number(saved?.retry_at ?? 0) > clock()) return;
        const next = Number(saved?.attempt ?? 0) + 1;
        await queries.execute({ sql: `INSERT INTO phone_setup_attempts (phone_id, attempt, retry_at, operation_id, attempt_id) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(phone_id) DO UPDATE SET attempt = excluded.attempt, retry_at = excluded.retry_at,
            operation_id = excluded.operation_id, attempt_id = excluded.attempt_id, failed = 0`, args: [id, next, clock() + SETUP_CHECK_MS, operationId ?? null, attemptId] });
        // No attempt row: this is the first check of this setup, so show that it started.
        if (!saved || saved.failed) {
          await queries.execute({ sql: "UPDATE phones SET state_detail = ? WHERE user_id = ? AND id = ?", args: [setupDescription(current.device_preset), userId, id] });
          await event(userId, id, "step", SETUP_STARTED_EVENT, queries);
        }
        return next;
      });
      if (attempt === undefined) return false;
      let status: "ready" | "working" | "failed";
      // Setup can name why it did not finish. Any other failure, such as a broken connection, has the general text.
      let reason: string | undefined;
      let disk: SetupResult["disk"];
      try {
        status = await diagnostics.scope(operationId, () => measure("setup_check", async () => {
          // A runner that autostart.sh started answers without SSH; skip the SSH connect.
          if (await setup.quickCheck?.(userId, codespaceName, choices, wake ? WAKE_CHECK_MS : 0)) return "ready";
          const result = await setup(userId, codespaceName, choices);
          const state = typeof result === "string" ? result : result.state;
          if (typeof result !== "string") disk = result.disk;
          reason = typeof result === "string" ? undefined
            : result.reason && { unknown_choices: SETUP_UNKNOWN_CHOICES_DETAIL, newer_files: SETUP_NEWER_FILES_DETAIL }[result.reason];
          if (state === "failed") throw new Error("Phone setup failed.");
          return state;
        }, { attempt }));
      } catch {
        // measure() already stored the error class as a failed setup_check step. The message is not
        // logged: it can hold a token from the SSH output.
        status = "failed";
      }
      // Recheck the attempt and phone inside the transaction after the remote call.
      const committed = await transaction(database, async queries => {
        const current = (await queries.execute({ sql: `SELECT p.machine, p.last_started_at, p.android_state, p.state_detail, p.device_preset FROM phone_setup_attempts a JOIN phones p ON p.id = a.phone_id
          WHERE a.phone_id = ? AND a.attempt_id = ? AND p.state = 'booting' AND p.user_id = ? AND p.codespace_name = ?`, args: [id, attemptId, userId, codespaceName] })).rows[0];
        if (!current) return false;
        // A stop runs, and its state stays. If the stop fails, the next sync checks the setup again.
        if (current.android_state === "stopping" && await busy.held(id, queries)) return false;
        if (status !== "ready") {
          const { retryAt, giveUp } = decideSetupRetry({ status, ios: current.device_preset === "iphone", startedAt: current.last_started_at as string | null, now: clock() });
          await queries.execute({ sql: "UPDATE phone_setup_attempts SET retry_at = ?, failed = ? WHERE phone_id = ? AND attempt_id = ?", args: [retryAt, status === "failed" ? 1 : 0, id, attemptId] });
          if (giveUp) {
            await queries.execute({ sql: "DELETE FROM phone_setup_attempts WHERE phone_id = ? AND attempt_id = ?", args: [id, attemptId] });
            await queries.execute({ sql: "UPDATE phones SET state = 'error', state_detail = ? WHERE user_id = ? AND id = ?", args: [reason ?? giveUp.detail, userId, id] });
            states.record({ from: "booting", to: "error", reason: "error", since: current.last_started_at as string | null });
            // The next sync clears state_detail, so the activity log keeps the reason.
            // Its own row: the Log tab shortens a long text to the first sentence.
            if (reason) await event(userId, id, "error", reason, queries);
            await event(userId, id, "error", giveUp.event, queries);
            return "gave_up";
          }
          if (status === "failed") {
            await queries.execute({ sql: "UPDATE phones SET state_detail = ? WHERE user_id = ? AND id = ?", args: [reason ?? (disk === "low" ? SETUP_DISK_DETAIL : SETUP_FAILURE_DETAIL), userId, id] });
            // Its own row: phones.ts finds a retry by the exact text of SETUP_FAILED_EVENT.
            if (disk === "low") await event(userId, id, "error", "The codespace disk is too full to set up Android.", queries);
            await event(userId, id, "error", SETUP_FAILED_EVENT, queries);
          } else if ((disk === "wait") !== (current.state_detail === DISK_WAIT_DETAIL)) {
            await queries.execute({ sql: "UPDATE phones SET state_detail = ? WHERE user_id = ? AND id = ?", args: [disk === "wait" ? DISK_WAIT_DETAIL : setupDescription(current.device_preset as string), userId, id] });
          }
        } else {
          await queries.execute({ sql: "DELETE FROM phone_setup_attempts WHERE phone_id = ? AND attempt_id = ?", args: [id, attemptId] });
          // Mark Android as booting in the same write. A sync before the boot claim would read
          // running + idle as "needs setup" and set the phone back to booting.
          // Setup says ready only when the runner is this server's version or newer, so record it now.
          // The update loop records it only at a quiet time, and the Apps panel needs it for install push.
          await queries.execute({ sql: `UPDATE phones SET state = 'running', state_detail = NULL, android_state = 'booting', android_started_at = ?, android_error = NULL, boot_note = NULL,
            runner_version = max(coalesce(runner_version, 0), ?) WHERE user_id = ? AND id = ?`, args: [iso(), RUNNER_VERSION, userId, id] });
          // Diagnostics (anonymous): booting to running is the cold-start time, measured from the start request.
          states.record({ from: "booting", to: "running", reason: "user", since: current.last_started_at as string | null });
          await event(userId, id, "step", "Phone runner ready", queries);
          await event(userId, id, "step", current.device_preset === "iphone" ? "Connecting to iOS" : "Android starting", queries);
          await emit({ userId, type: "phone.ready", createdAt: iso(), data: {
            phone: { id, name: codespaceName, state: "running", machine: current.machine }, reason: "user" } }, queries);
        }
        return true;
      });
      if (!committed) return false;
      if (committed === "gave_up") {
        setupWorking.delete(id);
        void diagnostics.mark(operationId, "retry_wait", { retryDelayMs: 0, errorCode: "unknown_failure", outcome: "failed" });
        // Stop only while no start or stop holds the phone: a restart in flight must not be stopped late.
        const lock = await busy.acquire(id).catch(() => null);
        if (lock) {
          try { if ((await phone(userId, id)).state === "error") await github.stopCodespace(userId, id); }
          catch (error) { console.error("Stop after failed setup did not reach GitHub", (error as Error).name); }
          finally { await lock.release(); }
        }
        return false;
      }
      if (status === "ready") {
        setupWorking.delete(id);
        // Collect setup progress now; a boot that Vercel stops would otherwise skip it.
        if (operationId && collectProgress) background(collectProgress(userId, codespaceName));
        // This request has already spent time on setup; the boot gets a fresh request.
        kickBoot(userId, id);
        return false;
      }
      if (status === "failed") {
        setupWorking.delete(id);
        void diagnostics.mark(operationId, "retry_wait", { retryDelayMs: SETUP_RETRY_MS, errorCode: "unknown_failure", outcome: "failed" });
        return false;
      }
      // Nothing runs that this server could wait for. It asks again at a later sync. Until then, a server that knows the phone can set it up.
      if (reason) return false;
      const working = (setupWorking.get(id) ?? 0) + 1;
      setupWorking.set(id, working);
      return working < 12;
    }
  }

  /** True when a loop that reads GitHub must end. 403 and 429 mean GitHub refuses it; retrying cannot succeed soon. */
  const endsWatch = (error: unknown, errorsInARow: number) => errorsInARow >= 3
    || (error instanceof GitHubError && (error.status === 403 || error.status === 429));

  const watchStart = (userId: number, id: string) => independentWork(async () => {
    try {
      await withLease(database, `watch:${id}`, () => pollStart(userId, id));
    } catch { /* A busy lease or database failure is not fatal; the poller still reconciles. */ }
  });
  async function pollStart(userId: number, id: string) {
    const from = clock(), deadline = from + START_WATCH_DEADLINE_MS;
    let errors = 0;
    let seen = "";
    while (clock() < deadline) {
      await sleep(clock() - from < START_WATCH_FAST_FOR_MS ? START_WATCH_FAST_MS : START_WATCH_MS);
      if (clock() >= deadline) return;
      if (await busy.held(id)) continue;
      let stored: StoredPhone;
      try { stored = await phone(userId, id); } catch { return; }
      if (stored.state !== "booting") return;
      let reply: Codespace;
      try {
        reply = await github.getCodespace(userId, id);
      } catch (error) {
        if (endsWatch(error, ++errors)) return;
        continue;
      }
      errors = 0;
      if (reply.state !== seen || reply.state === "Available") await apply(userId, id, reply, "reconciled", { by: "watch" });
      seen = reply.state;
      if (reply.state === "Available") return;
    }
  }

  async function event(userId: number, phoneId: string | null, kind: string, message: string, queries: DatabaseQueries = database, meta?: object) {
    await queries.execute({ sql: "INSERT INTO events (user_id, phone_id, ts, kind, message, meta) VALUES (?, ?, ?, ?, ?, ?)",
      args: [userId, phoneId, iso(), kind, redact(message), meta ? JSON.stringify(meta) : null] });
  }

  /** An error event for a failed phone action. A GitHub error also keeps its status and request ID, so GitHub support can trace it. */
  async function failureEvent(userId: number, id: string, operation: string, error: unknown, message: string) {
    const github = error instanceof GitHubError ? { status: error.status, ...(error.request ? { request_id: error.request.id, method: error.request.method, path: error.request.path } : {}) } : undefined;
    await event(userId, id, "error", message, database, { operation, ...(github ? { github } : { error: error instanceof Error ? error.name : "unknown" }) });
  }

  async function phone(userId: number, id: string, queries: DatabaseQueries = database): Promise<StoredPhone> {
    if (!PHONE_ID.test(id)) throw new PhoneInputError("Invalid phone ID");
    const row = (await queries.execute({ sql: "SELECT * FROM phones WHERE user_id = ? AND id = ? AND state != 'deleted'", args: [userId, id] })).rows[0] as unknown as StoredPhone | undefined;
    if (!row) throw new PhoneStateError("not_found", "Phone not found");
    return row;
  }

  /** Random, readable ids such as `phone-quiet-falcon`, unique across all accounts. */
  async function newPhoneId(): Promise<string> {
    for (let attempt = 0; attempt < 50; attempt++) {
      const id = candidatePhoneName(randomBytes(4).readUInt32BE(0));
      if (!(await database.execute({ sql: "SELECT 1 FROM phones WHERE id = ?", args: [id] })).rows[0]) return id;
    }
    return `phone-${randomBytes(8).toString("hex")}`;
  }

  async function outgoing(userId: number, id: string, type: string, extra: Record<string, unknown> = {}, queries: DatabaseQueries = database) {
    const row = (await queries.execute({ sql: "SELECT codespace_name, state, machine FROM phones WHERE id = ? AND user_id = ?", args: [id, userId] })).rows[0]!;
    await emit({ userId, type, createdAt: iso(), data: {
      phone: { id, name: row.codespace_name, state: row.state, machine: row.machine }, ...extra,
    } }, queries);
  }

  async function claim(userId: number, id: string | null, operation: string, reserve?: (queries: DatabaseQueries) => Promise<void>, bulk = false) {
    await transaction(database, async queries => {
      const user = (await queries.execute({ sql: "SELECT id FROM users WHERE id = ? AND blocked = 0", args: [userId] })).rows[0];
      if (!user) throw new PhoneStateError("unauthorized", "Sign in again");
      if (!bulk) await assertMutationRate(queries, userId, operation === "create", clock);
      await reserve?.(queries);
      // Bulk and automatic actions must not use up the user's own rate limit.
      await event(userId, id, "action", requestEvent(operation, bulk), queries);
    });
  }

  async function trackRun(previous: StoredPhone, codespace: Codespace, state: string, source: string, queries: DatabaseQueries = database) {
    const open = (await queries.execute({ sql: "SELECT id, cores, started_at FROM runs WHERE phone_id = ? AND stopped_at IS NULL", args: [previous.id] })).rows[0] as unknown as { id: number; cores: number; started_at: string } | undefined;
    const changes = decideRunChanges({ previous, codespace, state, source, open, now: clock() });
    if (changes.close) await queries.execute({ sql: "UPDATE runs SET stopped_at = ? WHERE id = ?", args: [changes.close.stoppedAt, changes.close.id] });
    if (changes.create) await queries.execute({ sql: "INSERT INTO runs (phone_id, cores, started_at, source) VALUES (?, ?, ?, ?)", args: [previous.id, changes.create.cores, changes.create.startedAt, source] });
  }

  /**
   * Who applies a GitHub state. `android_state = 'stopping'` on a booting phone means that a stop runs, or that its server died.
   * - "lease" (default): it holds the phone lease and is not a stop, so that stop is dead. The phone starts again.
   * - "stop": the live stop itself. It leaves the mark and never starts setup.
   * - "watch": pollStart, without the lease. It changes only a booting phone that no stop holds. A stop can begin
   *   or end while its read is on its way, and the old reply must not start the phone again.
   */
  type ApplyOptions = { by?: "lease" | "stop" | "watch"; expectedState?: string };
  async function applyStored(userId: number, id: string, codespace: Codespace, source: string, queries: DatabaseQueries, { by = "lease", expectedState }: ApplyOptions = {}) {
    if (!PHONE_ID.test(id)) throw new PhoneInputError("Invalid phone ID");
    const now = clock();
    // CASE keeps the event search off the normal path. Only a booting observation can contradict a recent stop.
    const cutoff = phoneState(codespace.state) === "booting" ? new Date(now - STOP_GRACE_MS).toISOString() : null;
    const previous = (await queries.execute({ sql: `SELECT p.id, p.codespace_name, p.state, p.state_detail,
        p.retention_min, p.last_started_at, p.last_stopped_at, p.cores, p.machine, p.idle_timeout_min,
        p.provider_idle_min, p.retention_at, p.stop_reason, p.location, p.device_preset, p.android_state, p.android_error,
        EXISTS (SELECT 1 FROM phone_keeps WHERE phone_id = p.id) AS keeping,
        EXISTS (SELECT 1 FROM phone_setup_attempts WHERE phone_id = p.id AND failed = 1) AS failed_setup,
        CASE WHEN p.state = 'stopping' AND ?1 IS NOT NULL THEN (
          SELECT ts FROM events WHERE phone_id = p.id AND ts > ?1 AND kind = 'step'
            AND message = 'stop accepted' ORDER BY ts DESC LIMIT 1
        ) END AS stop_ts
      FROM phones p WHERE p.user_id = ?2 AND p.id = ?3 AND p.state != 'deleted'`,
      args: [cutoff, userId, id] })).rows[0] as unknown as
        (StoredPhone & { keeping: number; failed_setup: number; stop_ts: string | null }) | undefined;
    if (!previous) throw new PhoneStateError("not_found", "Phone not found");
    // A concurrent start or stop can make the GitHub snapshot stale before sync acquires the lease.
    if (expectedState !== undefined && previous.state !== expectedState) return;
    if (by === "watch" && (previous.state !== "booting" || previous.android_state === "stopping")) return;
    const isKeeping = previous.keeping === 1;
    // GitHub can end a failed setup with an error, which keeps its attempt row. A start from error is a new attempt.
    const failedSetup = previous.failed_setup === 1 && previous.state !== "error";
    const stopTs = previous.stop_ts ? Date.parse(previous.stop_ts) : NaN;
    const { state, detail, lastStarted, lastStopped, retention } = decidePhoneTransition({
      previous, codespace, androidState: previous.android_state,
      setupAvailable: Boolean(setup), setupFailure: failedSetup ? previous.state_detail ?? SETUP_FAILURE_DETAIL : undefined,
      stopRequestedAt: Number.isFinite(stopTs) ? stopTs : null, now,
    });
    await trackRun(previous, codespace, state, source, queries);
    const resetAndroid = ["stopped", "deleted", "stopping"].includes(state);
    if (resetAndroid) {
      await queries.execute({ sql: "DELETE FROM phone_setup_attempts WHERE phone_id = ?", args: [id] });
    } else if (previous.state === "error" && state === "booting") {
      // Only the failed row: a setup that still runs needs its row to save its result.
      await queries.execute({ sql: "DELETE FROM phone_setup_attempts WHERE phone_id = ? AND failed = 1", args: [id] });
    }

    // Compare the values we would persist, including metadata GitHub may omit on a later sync.
    const cores = codespace.machine?.cpus ?? previous.cores;
    const location = codespace.location || previous.location;
    const deadStop = by === "lease" && state === "booting" && previous.android_state === "stopping";
    const androidState = resetAndroid || deadStop ? "idle" : previous.android_state;
    const androidError = resetAndroid ? null : previous.android_error;
    const clearReason = (state === "stopped" && previous.state !== state)
      || (state === "booting" && ["stopped", "error"].includes(previous.state));
    const stopReason = clearReason ? null : previous.stop_reason;
    if (state !== previous.state || detail !== previous.state_detail || lastStarted !== previous.last_started_at
      || lastStopped !== previous.last_stopped_at || retention !== previous.retention_at || cores !== previous.cores
      || location !== previous.location || androidState !== previous.android_state || androidError !== previous.android_error) {
      await queries.execute({ sql: `UPDATE phones SET state = ?, state_detail = ?, last_started_at = ?, last_stopped_at = ?,
        retention_at = ?, cores = ?, location = ?, android_state = ?, android_error = ?, stop_reason = ?
        WHERE user_id = ? AND id = ?`,
        args: [state, detail, lastStarted, lastStopped, retention, cores, location, androidState, androidError, stopReason, userId, id] });
    }
    if (previous.state !== state) {
      // Diagnostics (anonymous): poller.ts and reconcile.ts change state only through apply(), so this counts their changes too.
      const reason: StateReason = state === "error" ? "error" : isKeeping ? "retention"
        : ["user", "hours_budget", "retention"].includes(previous.stop_reason ?? "") ? previous.stop_reason as StateReason
        : source === "reconciled" ? (state === "stopped" || state === "stopping" ? "idle" : "provider") : "user";
      states.record({ from: previous.state, to: state, reason, error: state === "error" ? stateErrorOf(detail) : "none", region: codespace.location,
        since: ["booting", "running"].includes(previous.state) ? previous.last_started_at : previous.last_stopped_at });
      await event(userId, id, "step", `Codespace ${codespace.state}`, queries);
      // A requested start already emitted before HTTP. Reconciliation catches external starts.
      const type = state === "booting" ? (source === "reconciled" ? "phone.starting" : undefined)
        : ({ running: "phone.ready", stopped: "phone.stopped", deleted: "phone.deleted", error: "phone.error" } as Record<string, string>)[state];
      if (type) await emit({ userId, type, createdAt: iso(), data: {
        phone: { id, name: previous.codespace_name, state, machine: previous.machine },
        reason: isKeeping ? "retention" : previous.stop_reason ?? (source === "reconciled" ? "github" : "user"),
        ...(state === "error" ? { message: detail } : {}),
      } }, queries);
    }
    return () => {
      if (["stopped", "error"].includes(previous.state) && state === "booting") void diagnostics.operation(userId, id, "resume");
      if (codespace.state === "Available" && previous.state !== "running") void diagnostics.providerAvailable(userId, id);
      if (resetAndroid) {
        if (["ShuttingDown", "Shutdown", "Deleted", "Failed"].includes(codespace.state)) {
          void diagnostics.observeStop(userId, id, { state: codespace.state, idleTimeoutMin: previous.provider_idle_min ?? previous.idle_timeout_min, lastUsedAt: codespace.last_used_at });
        }
        disconnect?.(userId, id, previous.codespace_name);
      }
      // Start setup only after the state and fan-out have committed.
      if (codespace.state === "Available" && state === "booting" && !isKeeping && by !== "stop") background(startSetup(userId, id, codespace.name));
      else if (state !== "booting") setupWorking.delete(id);
    };
  }

  async function apply(userId: number, id: string, codespace: Codespace, source = "emuly", options?: ApplyOptions) {
    const afterCommit = await transaction(database, queries => applyStored(userId, id, codespace, source, queries, options));
    if (!afterCommit) return false;
    afterCommit();
    return true;
  }

  /** After GitHub accepts a stop, watch until Shutdown, so "stopped" (and phone.stopped) comes in seconds, not at the next poller run. */
  const watchStop = (userId: number, id: string) => independentWork(async () => {
    // After a stop during a start, the start watch can hold the lease until its next step (START_WATCH_MS). So try again.
    for (let attempt = 1; ; attempt++) {
      try { return await withLease(database, `watch:${id}`, () => pollStop(userId, id)); }
      catch (error) {
        if (!(error instanceof CoordinationBusyError) || attempt === 3) return; // The poller still reconciles.
        await sleep(STOP_WATCH_MS);
      }
    }
  });
  async function pollStop(userId: number, id: string) {
    const deadline = clock() + STOP_WATCH_DEADLINE_MS;
    let errors = 0;
    while (clock() < deadline) {
      await sleep(STOP_WATCH_MS);
      if (await busy.held(id)) continue;
      let stored: StoredPhone;
      try { stored = await phone(userId, id); } catch { return; }
      if (stored.state !== "stopping") return;
      let reply: Codespace;
      try { reply = await github.getCodespace(userId, id); }
      catch (error) {
        if (endsWatch(error, ++errors)) return;
        continue;
      }
      errors = 0;
      if (reply.state === "Shutdown" || reply.state === "Deleted") {
        const lock = await busy.acquire(id);
        if (!lock) continue;
        try { await apply(userId, id, reply, "emuly"); } finally { await lock.release(); }
        return;
      }
    }
  }

  type Automatic = false | "auto-stop" | "idle stop";
  /** What a start or stop body needs from the shared guard. */
  type ChangeContext = { stored: StoredPhone; operationId: { value: string | undefined }; lock: HeldLease; handOff: () => void };

  /**
   * The guard that a start and a stop share: the transition check, the per-phone busy mark, the
   * claim, and the failure path. `work` does the provider calls. A body that calls `handOff` keeps
   * the busy mark and must clear it itself.
   */
  async function guardedChange(userId: number, id: string, operation: "start" | "stop", bulk: boolean, automatic: Automatic,
    work: (context: ChangeContext) => Promise<string>) {
    const stored = await phone(userId, id);
    const request = decideRequest(operation, { state: stored.state, codespaceName: stored.codespace_name, keeping: Boolean(await keeping(id)) });
    if (request.action === "refuse") throw new PhoneStateError("phone_conflict", request.reason, { reason: "state" });
    if (request.action === "done") return id;
    const lock = await busy.acquire(id);
    if (!lock) throw new PhoneStateError("busy", "A phone request is already in progress. Try again shortly.");
    let claimed = false;
    /** True when a detached stop owns `busy` and the rest of the work. */
    let handedOff = false;
    const operationId = { value: undefined as string | undefined };
    try {
      await claim(userId, id, automatic || operation, undefined, bulk);
      claimed = true;
      return await work({ stored, operationId, lock, handOff: () => { handedOff = true; } });
    } catch (error) {
      void diagnostics.finish(operationId.value, "unknown");
      if (claimed) {
        if (operation === "stop") await stopFailed(userId, id, error);
        else {
          const message = error instanceof GitHubError ? redact(error.message)
            : "The phone request could not be confirmed. Refresh to check its state before trying again.";
          await saveFailure(userId, id, message);
          await failureEvent(userId, id, operation, error, message);
          await outgoing(userId, id, "phone.error", { message });
        }
      }
      throw error;
    } finally { if (!handedOff) await lock.release(); }
  }

  /**
   * Show why a start or stop failed. Keep the text of a pending start: without it, the next sync takes
   * GitHub's Shutdown for the end of a phone that still starts.
   */
  const saveFailure = (userId: number, id: string, message: string) => database.execute({
    sql: "UPDATE phones SET state_detail = ? WHERE user_id = ? AND id = ? AND NOT (state = 'booting' AND state_detail IS ?)",
    args: [message, userId, id, START_PENDING_DETAIL] });

  const setHomeRepair = (userId: number, id: string, value: boolean) =>
    database.execute({ sql: "UPDATE phones SET home_repair = ? WHERE user_id = ? AND id = ?", args: [value ? 1 : 0, userId, id] });

  /** Start a stopped phone, or reconcile one that GitHub already runs. */
  /** homeRepair: true from the dashboard, false from an agent, undefined keeps the stored value (see home_repair). */
  function startPhone(userId: number, id: string, homeRepair?: boolean) {
    return guardedChange(userId, id, "start", false, false, async ({ stored, operationId }) => {
      if (homeRepair !== undefined) await setHomeRepair(userId, id, homeRepair);
      let current = await github.getCodespace(userId, id);
      let step = decideStart(current.state, 0);
      for (let waited = SHUTDOWN_POLL_MS; step === "wait"; waited += SHUTDOWN_POLL_MS) {
        await sleep(SHUTDOWN_POLL_MS);
        current = await github.getCodespace(userId, id);
        step = decideStart(current.state, waited);
      }
      let observed = current.state;
      if (step === "join") {
        await apply(userId, id, current);
      } else {
        await apply(userId, id, current, "reconciled");
        await outgoing(userId, id, "phone.starting", { reason: "user" });
        operationId.value = await diagnostics.operation(userId, id, "resume");
        const result = await diagnostics.scope(operationId.value, () => measure("github_start", () => github.startCodespace(userId, id)));
        // Show the start at once; the transition keeps "booting" while GitHub still reports Shutdown.
        const startedAt = iso();
        // In the same write, forget the setup of an old start: the new start must not show its failure, wait for its
        // retry, or get its late result. A booting phone can still have a valid setup, for example after a short Unavailable.
        const [, started] = await database.batch([
          { sql: `DELETE FROM phone_setup_attempts WHERE phone_id = ?
            AND (failed = 1 OR EXISTS (SELECT 1 FROM phones WHERE id = ? AND state = 'error'))`, args: [id, id] },
          { sql: `UPDATE phones SET state = 'booting', state_detail = ?, last_started_at = ?
            WHERE user_id = ? AND id = ? AND state IN ('stopped', 'error')`, args: [START_PENDING_DETAIL, startedAt, userId, id] },
        ], "write");
        if (started!.rowsAffected) {
          states.record({ from: stored.state, to: "booting", reason: "user", since: stored.last_stopped_at });
        } else {
          // Reconciliation may have moved the phone on while GitHub accepted the start.
          await database.execute({ sql: "UPDATE phones SET last_started_at = ? WHERE user_id = ? AND id = ?",
            args: [startedAt, userId, id] });
        }
        if (result) { observed = result.state; await apply(userId, id, result); }
      }
      await event(userId, id, "step", "start accepted");
      // GitHub has no webhook for codespace state; watch until setup can start.
      if (observed !== "Available" && (await phone(userId, id)).state === "booting") background(watchStart(userId, id));
      return id;
    });
  }

  /** Stop a phone and wait for Android to save and GitHub to accept the stop. */
  function stopPhone(userId: number, id: string, bulk = false, automatic: Automatic = false) {
    return stopWith(userId, id, bulk, automatic, false);
  }

  /** Accept a stop at once. The Android save and the GitHub stop run on in the background. */
  function detachStop(userId: number, id: string) {
    return stopWith(userId, id, false, false, true);
  }

  function stopWith(userId: number, id: string, bulk: boolean, automatic: Automatic, detach: boolean) {
    return guardedChange(userId, id, "stop", bulk, automatic, async ({ stored, operationId, lock, handOff }) => {
      operationId.value = await diagnostics.operation(userId, id, "stop");
      diagnostics.mark(operationId.value, "stop_intent", { initiator: automatic ? "hours_budget" : bulk ? "stop_all" : "owner" });
      const current = await github.getCodespace(userId, id);
      const step = decideStop(stored, current.state, clock());
      if (step === "already") {
        await apply(userId, id, current, "emuly", { by: "stop" });
      } else {
        // While a start is pending, the state on GitHub says nothing about the stop, so it is not applied.
        if (step === "request") await apply(userId, id, current, "reconciled", { by: "stop" });
        const finish = async () => {
          if (step === "request" || await pendingStartNeedsStop(userId, id, stored, lock)) {
            await finishStop(userId, id, stored, automatic, operationId.value, lock);
          }
        };
        if (runner) await database.execute({ sql: "UPDATE phones SET android_state = 'stopping' WHERE id = ?", args: [id] });
        if (detach) {
          // Answer now. The Android save and the GitHub stop run on; the state and the
          // phone.stopped event tell the caller when they finish.
          handOff();
          background(independentWork(async () => {
            try {
              await finish();
              await event(userId, id, "step", "stop accepted");
            } catch (error) {
              void diagnostics.finish(operationId.value, "unknown");
              await stopFailed(userId, id, error);
              return;
            } finally { await lock.release(); }
            await watchStop(userId, id);
          }));
          return id;
        }
        await finish();
      }
      await event(userId, id, "step", "stop accepted");
      if ((await phone(userId, id)).state === "stopping") background(watchStop(userId, id));
      return id;
    });
  }

  async function stopFailed(userId: number, id: string, error: unknown) {
    // phone-stage.ts reads this exact text as stop_failed, so agents get "stop again", not "start".
    await database.execute({ sql: `UPDATE phones SET android_state = 'failed',
      android_error = ? WHERE user_id = ? AND id = ? AND android_state = 'stopping'`, args: [STOP_UNCONFIRMED, userId, id] });
    const message = error instanceof GitHubError ? redact(error.message)
      : "The phone request could not be confirmed. Refresh to check its state before trying again.";
    await saveFailure(userId, id, message);
    await failureEvent(userId, id, "stop", error, message);
  }

  /**
   * GitHub accepted a start, but the codespace is not up yet. Wait until it is Available, then return true: it needs
   * a stop. After START_GRACE_MS, true also for a slow start, and false for Shutdown: GitHub did not start it. False
   * also when GitHub already stops it. The caller holds the phone lease.
   */
  async function pendingStartNeedsStop(userId: number, id: string, stored: StoredPhone, lock: HeldLease) {
    for (let errors = 0; ;) {
      await sleep(SHUTDOWN_POLL_MS);
      let current: Codespace;
      try { current = await github.getCodespace(userId, id); }
      catch (error) {
        if (endsWatch(error, ++errors)) throw error;
        continue;
      }
      errors = 0;
      const step = decideStop(stored, current.state, clock());
      if (step === "wait") continue;
      await lock.assertHeld();
      await apply(userId, id, current, step === "already" ? "emuly" : "reconciled", { by: "stop" });
      return step === "request";
    }
  }

  /** The states from which a finished stop may set `stopping`. Never a deleted or stopped phone. */
  const STOPPABLE = "('running', 'booting', 'error')";

  /** Save Android through the runner, then ask GitHub to stop the codespace. */
  async function finishStop(userId: number, id: string, stored: StoredPhone, automatic: false | "auto-stop" | "idle stop", diagnosticOperation: string | undefined, lock: HeldLease) {
        if (runner) {
          try {
            // The runner answers within 80 s; while the emulator still shuts down it says pending.
            let answer: { stopped?: unknown; pending?: unknown } = {};
            for (let attempt = 0; attempt < STOP_ATTEMPTS; attempt++) {
              answer = await (await runner(userId, id, "/stop", {})).json();
              if (answer.pending !== true) break;
            }
            if (answer.stopped !== true) throw new PhoneStateError("busy", "Android stop was not confirmed. Try Stop again.");
            await event(userId, id, "step", "Android graceful stop completed");
          } catch {
            // A dead runner must not keep the codespace (and the user's hours) running.
            // Stop the codespace anyway. Android loses only the unsaved snapshot.
            await event(userId, id, "error", "Android did not confirm a graceful stop; stopping the codespace without a snapshot.");
          }
        }
        // The runner wait can pass 120 s. If the lease was lost, a delete or sync may own the phone now.
        await lock.assertHeld();
        await diagnostics.scope(diagnosticOperation, () => measure("github_stop", () => github.stopCodespace(userId, id)));
        void diagnostics.finish(diagnosticOperation, "succeeded");
        void diagnostics.cancel(userId, id, true);
        await transaction(database, async queries => {
        await queries.execute({ sql: "DELETE FROM phone_setup_attempts WHERE phone_id = ?", args: [id] });
        // A delete or sync can change the phone while Android saves. Touch only a phone that still runs.
        await queries.execute({ sql: `UPDATE phones SET stop_reason = ? WHERE id = ? AND state IN ${STOPPABLE}`, args: [automatic ? "hours_budget" : "user", id] });
        // Diagnostics (anonymous): a requested stop, by the owner or by the hours budget.
        states.record({ from: stored.state, to: "stopping", reason: automatic ? "hours_budget" : "user", since: stored.last_started_at });
        await queries.execute({ sql: `UPDATE phones SET state = 'stopping', state_detail = ? WHERE user_id = ? AND id = ? AND state IN ${STOPPABLE}`, args: [runner ? "Android stopped. GitHub is stopping the codespace." : "GitHub is stopping the codespace. Runner snapshot saving is not connected yet.", userId, id] });
        });
        disconnect?.(userId, id, stored.codespace_name);
  }

  async function keeping(id: string) {
    return (await database.execute({ sql: "SELECT * FROM phone_keeps WHERE phone_id = ?", args: [id] })).rows[0] as unknown as
      { phase: string; requested_at: string; attempted_at: string | null } | undefined;
  }

  /** Durable stages avoid holding an HTTP request open while GitHub boots. */
  async function advanceKeep(userId: number, id: string, current: Codespace) {
    const request = await keeping(id);
    if (!request) return;
    const step = decideKeep({ phase: request.phase, requestedAt: request.requested_at, attemptedAt: request.attempted_at,
      codespaceState: current.state, now: clock() });
    if (step === "wait") return;
    if (step === "codespace_lost") {
      await database.execute({ sql: "DELETE FROM phone_keeps WHERE phone_id = ?", args: [id] });
      await event(userId, id, "error", `Keep it failed: GitHub reports ${current.state}.`);
      return;
    }
    if (step === "expired") {
      if (!Number.isFinite(Date.parse(request.requested_at))) logError("keep_requested_at", new Error("phone_keeps.requested_at does not parse"));
      const removed = await database.execute({ sql: "DELETE FROM phone_keeps WHERE phone_id = ? AND requested_at = ?", args: [id, request.requested_at] });
      if (removed.rowsAffected) await event(userId, id, "error", `Keep it stopped after ${KEEP_MAX_MS / 60_000} minutes without finishing.`);
      return;
    }
    if (step === "kept") {
      await transaction(database, async queries => {
        const deleted = await queries.execute({ sql: "DELETE FROM phone_keeps WHERE phone_id = ? AND phase = 'stopping'", args: [id] });
        if (!deleted.rowsAffected) return;
        const stored = await phone(userId, id, queries);
        await event(userId, id, "phone.kept", "Phone kept. GitHub retention countdown reset.", queries);
        await emit({ userId, type: "phone.kept", createdAt: iso(), data: {
          phone: { id, name: stored.codespace_name, state: stored.state, machine: stored.machine },
          retention_at: stored.retention_at,
        } }, queries);
        await queries.execute({ sql: "DELETE FROM phone_keeps WHERE phone_id = ?", args: [id] });
      });
      return;
    }
    const operation: "start" | "stop" = step;
    // Persist intent before HTTP; a failed/uncertain response can be reconciled next tick.
    const reserved = await transaction(database, async queries => {
      const changed = await queries.execute({ sql: `UPDATE phone_keeps SET phase = ?, attempted_at = ?
        WHERE phone_id = ? AND phase = ? AND attempted_at IS ?`,
        args: [operation === "stop" ? "stopping" : "starting", iso(), id, request.phase, request.attempted_at] });
      if (!changed.rowsAffected) return false;
      await event(userId, id, "action", `Keep it: ${operation} requested`, queries);
      return true;
    });
    if (!reserved) return;
    try {
      if (operation === "start") {
        await outgoing(userId, id, "phone.starting", { reason: "retention" });
        const result = await github.startCodespace(userId, id);
        if (result) await apply(userId, id, result);
      } else {
        const operationId = await diagnostics.operation(userId, id, "keep");
        void diagnostics.mark(operationId, "stop_intent", { initiator: "retention" });
        await diagnostics.scope(operationId, () => measure("github_stop", () => github.stopCodespace(userId, id)));
        void diagnostics.finish(operationId, "succeeded");
        await database.execute({ sql: "UPDATE phones SET stop_reason = 'retention' WHERE id = ?", args: [id] });
        await database.execute({ sql: "UPDATE phones SET state = 'stopping' WHERE user_id = ? AND id = ?", args: [userId, id] });
        // Diagnostics (anonymous): the Keep it stop after its short run.
        states.record({ from: "running", to: "stopping", reason: "retention" });
      }
      await event(userId, id, "step", `Keep it: ${operation} accepted`);
    } catch (error) {
      await event(userId, id, "error", error instanceof GitHubError ? error.message : "Keep it could not be confirmed. Retrying on the next tick.");
      if (operation === "start") await outgoing(userId, id, "phone.error", {
        message: error instanceof GitHubError ? redact(error.message) : "Keep it could not be confirmed.",
      });
      throw error;
    }
  }

  async function keep(userId: number, id: string, automatic = false) {
    const stored = await phone(userId, id);
    if ((await keeping(id))) return id;
    if (stored.state !== "stopped" || stored.codespace_name.startsWith("pending:")) {
      throw new PhoneStateError("phone_conflict", "Only a stopped phone can be kept.", { reason: "state" });
    }
    const lock = await busy.acquire(id);
    if (!lock) throw new PhoneStateError("busy", "A phone request is already in progress. Try again shortly.");
    try {
      await claim(userId, id, "keep", undefined, automatic);
      const current = await github.getCodespace(userId, id);
      await apply(userId, id, current, "reconciled");
      if (current.state !== "Shutdown") throw new PhoneStateError("phone_conflict", "This phone is no longer stopped. Refresh its state.", { reason: "state" });
      await database.execute({ sql: "INSERT OR IGNORE INTO phone_keeps (phone_id, phase, requested_at) VALUES (?, 'starting', ?)", args: [id, iso()] });
      await advanceKeep(userId, id, current);
      return id;
    } finally { await lock.release(); }
  }

  async function unconfirmed(userId: number, queries: DatabaseQueries = database) {
    return (await queries.execute({ sql: `SELECT c.phone_id, c.display_name, c.requested_at FROM phone_creations c
      JOIN phones p ON p.id = c.phone_id WHERE p.user_id = ? AND p.state != 'deleted'
      AND c.outcome = 'unconfirmed'`, args: [userId] })).rows as unknown as { phone_id: string; display_name: string; requested_at: string }[];
  }

  /** Identity and outcome commit together, so a restart can always resume reconciliation. */
  async function confirmCreation(userId: number, id: string, space: Codespace, source = "reconciled") {
    const afterCommit = await transaction(database, async queries => {
      if ((await queries.execute({ sql: "SELECT outcome FROM phone_creations WHERE phone_id = ?", args: [id] })).rows[0]?.outcome !== "unconfirmed") {
        return;
      }
      await queries.execute({ sql: `UPDATE phones SET codespace_name = ?, codespace_id = ?,
        machine = COALESCE(?, machine), cores = COALESCE(?, cores) WHERE user_id = ? AND id = ?`, args: [space.name, String(space.id), space.machine?.name ?? null, space.machine?.cpus ?? null, userId, id] });
      const afterCommit = await applyStored(userId, id, space, source, queries);
      await queries.execute({ sql: "UPDATE phone_creations SET outcome = 'confirmed' WHERE phone_id = ?", args: [id] });
      await outgoing(userId, id, "phone.created", undefined, queries);
      return afterCommit;
    });
    afterCommit?.();
  }

  async function recoverCreations(userId: number, spaces: Codespace[]) {
    for (const operation of (await unconfirmed(userId))) {
      if (await busy.held(operation.phone_id)) continue;
      const matches = spaces.filter(space => space.display_name === operation.display_name);
      const outcome = decideCreation({ matches: matches.length, requestedAt: operation.requested_at, now: clock() });
      // TODO: Set the phone to 'error' here too, in the same transaction, only while its state is 'pending'.
      // If the process dies during a create, only phone_creations becomes 'failed'. The phone then shows as
      // creating until the user deletes it, and it uses a phone slot. confirmBeforeDelete has the same gap.
      if (outcome === "failed") {
        await database.execute({ sql: "UPDATE phone_creations SET outcome = 'failed' WHERE phone_id = ? AND outcome = 'unconfirmed'", args: [operation.phone_id] });
        void diagnostics.cancel(userId, operation.phone_id, true);
        continue;
      }
      if (outcome !== "confirmed") continue;
      await confirmCreation(userId, operation.phone_id, matches[0]!);
    }
  }

  /**
   * A phone that is still `pending:` may already have a codespace on GitHub: the create POST can
   * succeed after its reply is lost. Find that codespace first, so the delete removes it too.
   * While Emuly cannot tell, refuse: a codespace that nothing points to runs and is kept for 30 days.
   */
  async function confirmBeforeDelete(userId: number, id: string) {
    const operation = (await unconfirmed(userId)).find(item => item.phone_id === id);
    if (!operation) return;
    const matches = (await github.listCodespaces(userId)).filter(space => space.display_name === operation.display_name);
    const outcome = decideCreation({ matches: matches.length, requestedAt: operation.requested_at, now: clock() });
    if (outcome === "confirmed") { await confirmCreation(userId, id, matches[0]!); return; }
    if (outcome === "failed") {
      await database.execute({ sql: "UPDATE phone_creations SET outcome = 'failed' WHERE phone_id = ? AND outcome = 'unconfirmed'", args: [id] });
      return;
    }
    if (outcome === "unconfirmed") throw new PhoneStateError("phone_conflict", "GitHub is still creating this phone. Try again in a few minutes.", { reason: "unconfirmed" });
    // Only the user can delete the extra codespace: reading the phone again never helps.
    throw new PhoneStateError("phone_conflict", "GitHub has more than one codespace with this phone's name. Delete the extra one on GitHub first.",
      { reason: "duplicate", needs_user: true, user_url: "https://github.com/codespaces" });
  }

  async function remove(userId: number, id: string) {
    await phone(userId, id);
    const lock = await busy.acquire(id);
    if (!lock) throw new PhoneStateError("busy", "A phone request is already in progress. Try again shortly.");
    try {
      await claim(userId, id, "delete");
      if ((await phone(userId, id)).codespace_name.startsWith("pending:")) await confirmBeforeDelete(userId, id);
      const operationId = await diagnostics.operation(userId, id, "delete");
      await lock.assertHeld();
      try {
        await diagnostics.scope(operationId, () => measure("github_delete", () => github.deleteCodespace(userId, id)));
      } catch (error) {
        // Before this, a failed delete left only "delete requested" and the user saw a bare 500.
        void diagnostics.finish(operationId, "unknown");
        await failureEvent(userId, id, "delete", error, error instanceof GitHubError ? redact(error.message)
          : "The delete could not be confirmed. Refresh to check the phone before trying again.").catch(() => {});
        throw error;
      }
      void diagnostics.finish(operationId, "succeeded");
      const previous = await transaction(database, async queries => {
        const previous = await phone(userId, id, queries);
        await trackRun(previous, { id: 0, name: previous.codespace_name, state: "Deleted" }, "deleted", "emuly", queries);
        await queries.execute({ sql: "UPDATE phones SET state = 'deleted', state_detail = NULL WHERE user_id = ? AND id = ?", args: [userId, id] });
        // Diagnostics (anonymous): a delete. The time counted is the phone's whole life since its last start or stop.
        states.record({ from: previous.state, to: "deleted", reason: "user", since: previous.last_stopped_at ?? previous.last_started_at });
        await event(userId, id, "step", "delete accepted", queries);
        await emit({ userId, type: "phone.deleted", createdAt: iso(), data: {
          phone: { id, name: previous.codespace_name, state: "deleted", machine: previous.machine },
          reason: "user",
        } }, queries);
        return previous;
      });
      disconnect?.(userId, id, previous.codespace_name);
      void diagnostics.cancel(userId, id);
      return id;
    } finally { await lock.release(); }
  }

  const service = {
    /** Boot Android and wait for the result. The dispatched boot request calls this. */
    bootNow: (userId: number, id: string) => startBoot(userId, id),
    /** Only the dashboard retries a boot, so a person is there: allow the home screen restart. */
    async retryBoot(userId: number, id: string) {
      const stored = await phone(userId, id);
      if (stored.state !== "running" || (await keeping(id)) || (await busy.held(id)) || (await bootingNow(id))) throw new PhoneStateError("phone_conflict", "Wait until the phone is running.", { reason: "state" });
      await claim(userId, id, "retry boot");
      await setHomeRepair(userId, id, true);
      void diagnostics.operation(userId, id, "boot_retry", true);
      kickBoot(userId, id);
      return id;
    },
    keep,
    remove,
    autoKeep: (userId: number, id: string) => keep(userId, id, true),
    machines: (userId: number, repository: string) => github.machines(userId, repository),
    async create(userId: number, input: { repository: string; repositoryId: number; machine?: string; idleTimeoutMin: number; devcontainerPath?: string; ref?: string; devicePreset?: string; playStore?: boolean; androidVersion?: number; iosServices?: string; clientIp?: string; homeRepair?: boolean }) {
      if (input.devicePreset !== undefined && !devicePreset(input.devicePreset)) throw new PhoneInputError("Choose a valid phone type.");
      const version = androidVersion(input.androidVersion === undefined ? DEFAULT_ANDROID_VERSION : input.androidVersion);
      if (!version) throw new PhoneInputError("Choose a valid Android version.");
      if (!/^[\w.-]+\/[\w.-]+$/.test(input.repository) || !Number.isSafeInteger(input.repositoryId)
        || input.repositoryId <= 0 || !validIdle(input.idleTimeoutMin)
        || (input.devcontainerPath !== undefined && !/^\.?[\w./-]+\.json$/.test(input.devcontainerPath))
        || (input.machine !== undefined && !isMachineName(input.machine))) {
        throw new PhoneInputError("Choose a valid repository, machine, and idle timeout.");
      }
      const interrupted = await unconfirmed(userId);
      if (interrupted.length) {
        if (!(await database.execute({ sql: "SELECT id FROM users WHERE id = ? AND blocked = 0", args: [userId] })).rows[0]) {
          throw new PhoneStateError("unauthorized", "Sign in again");
        }
        await recoverCreations(userId, await github.listCodespaces(userId));
        if ((await unconfirmed(userId)).length) {
          throw new PhoneStateError("phone_conflict", "Phone creation is unconfirmed. Refresh to reconcile it before creating another phone.", { reason: "unconfirmed" });
        }
      }
      const id = await newPhoneId();
      await claim(userId, id, "create", async queries => {
        if ((await unconfirmed(userId, queries)).length) throw new PhoneStateError("phone_conflict", "Phone creation is unconfirmed. Refresh before trying again.", { reason: "unconfirmed" });
        if (maxPhones !== undefined) {
          const count = (await queries.execute({ sql: `SELECT count(*) AS n FROM phones WHERE user_id = ? AND state != 'deleted'
            AND (state != 'error' OR codespace_name NOT LIKE 'pending:%')`, args: [userId] })).rows[0]!.n as number;
          if (count >= maxPhones) throw new PhoneStateError("limit_reached", `You can have up to ${maxPhones} ${maxPhones === 1 ? "phone" : "phones"} here. Delete a phone to make another.`);
        }
        await queries.execute({ sql: `INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state,
          created_at, idle_timeout_min, provider_idle_min, retention_min, device_preset, play_store, android_version, home_repair, ios_services) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, 43200, ?, ?, ?, ?, ?)`, args: [id, userId, `pending:${id}`, input.repository, input.machine ?? "Choosing machine", iso(), input.idleTimeoutMin, PROVIDER_IDLE_MIN, input.devicePreset ?? DEFAULT_DEVICE_PRESET, input.playStore ? 1 : 0, version.version, input.homeRepair ? 1 : 0, input.iosServices ?? null] });
        await queries.execute({ sql: `INSERT INTO phone_creations (phone_id, display_name, outcome, requested_at)
          VALUES (?, ?, 'unconfirmed', ?)`, args: [id, id, iso()] });
      });
      // A new id, so the lease is free. Null only if the database refused the claim.
      const lock = await busy.acquire(id);
      // The create goes on (the row exists), but a missing lease is a data bug worth a trace.
      if (!lock) logError("create_lease", new Error("busy lease for a new phone id was held"));
      const operationId = await diagnostics.operation(userId, id, "create");
      void diagnostics.mark(operationId, "request_accepted");
      let submitted = false;
      try {
        const machines = await github.machines(userId, input.repository);
        const machine = input.machine ? machines.find(m => m.name === input.machine)
          : machines.find(m => m.name === PHONE_MACHINE.name) ?? [...machines].sort((a, b) => b.cpus - a.cpus)[0];
        if (!machine) throw new PhoneInputError("The selected machine is unavailable for this repository.");
        await database.execute({ sql: "UPDATE phones SET machine = ?, cores = ? WHERE id = ?", args: [machine.name, machine.cpus, id] });
        submitted = true;
        const result = await diagnostics.scope(operationId, () => measure("github_create", () => github.createCodespace(userId, id, {
          repository_id: input.repositoryId, machine: machine.name, devcontainer_path: input.devcontainerPath, ...(input.ref ? { ref: input.ref } : {}),
          // GitHub's timer does not count API calls, so it gets the maximum. Emuly's idle check
          // enforces input.idleTimeoutMin (lib/phone/idle-stop.ts). See PROVIDER_IDLE_MIN.
          idle_timeout_minutes: PROVIDER_IDLE_MIN, retention_period_minutes: 43200,
          // Without it GitHub uses the IP of this server (Vercel bom1), so every phone lands in India.
          ...(input.clientIp && publicAddress(input.clientIp) ? { client_ip: input.clientIp } : {}),
        })));
        await database.execute({ sql: "UPDATE phones SET last_started_at = ? WHERE user_id = ? AND id = ?", args: [iso(), userId, id] });
        await confirmCreation(userId, id, result, "emuly");
        await event(userId, id, "step", "Phone created");
        return id;
      } catch (error) {
        const failed = createDefinitelyFailed({ submitted, status: error instanceof GitHubError ? error.status : undefined });
        const message = error instanceof GitHubError || error instanceof PhoneInputError ? redact(error.message)
          : "Phone creation is unconfirmed. Refresh to reconcile it before trying again.";
        // Known issue: after a definite rejection such as a billing limit, the phone list still
        // shows an error entry with a pending: placeholder and no Codespace. This entry is excluded
        // from the phone limit. How the dashboard should handle these entries is still open.
        await transaction(database, async queries => {
          if (failed) await queries.execute({ sql: "UPDATE phone_creations SET outcome = 'failed' WHERE phone_id = ?", args: [id] });
          await queries.execute({ sql: "UPDATE phones SET state = 'error', state_detail = ? WHERE user_id = ? AND id = ?", args: [message, userId, id] });
          // Diagnostics (anonymous): a failed create. Only a fixed error code is kept, never the message.
          states.record({ from: "creating", to: "error", reason: "error", error: stateErrorOf(error) });
          await event(userId, id, "error", message, queries);
          await outgoing(userId, id, "phone.error", { message }, queries);
        });
        if (failed) void diagnostics.finish(operationId, "failed");
        throw error;
      } finally { await lock?.release(); }
    },
    start: (userId: number, id: string, homeRepair?: boolean) => startPhone(userId, id, homeRepair),
    stop: (userId: number, id: string) => stopPhone(userId, id),
    /** Like stop, but answers once the stop is claimed. The phone state and phone.stopped report the end. */
    requestStop: (userId: number, id: string) => detachStop(userId, id),
    autoStop: (userId: number, id: string) => stopPhone(userId, id, true, "auto-stop"),
    /** Emuly's own idle rule: no human or agent action for the phone's idle time. */
    idleStop: (userId: number, id: string) => stopPhone(userId, id, true, "idle stop"),
    /** Record a codespace state observed outside the poller through the same transition code, without new SQL. */
    async observeCodespace(userId: number, id: string, codespace: Codespace) {
      const lock = await busy.acquire(id);
      if (!lock) return;
      try { await apply(userId, id, codespace, "reconciled"); }
      finally { await lock.release(); }
    },
    // Known gap (not built): sync reads only phones that have a database row. If a self-host user
    // deletes the database (docker compose down -v), the codespaces stay in GitHub and still use
    // hours, but Emuly no longer shows them (docs/SELF-HOST.md, "To start over").
    // Possible fix: from `spaces` below, find codespaces whose display name starts with "phone-",
    // whose repository is templateRepository(), and that have no row. Show them as "found" and let
    // the user adopt or delete them. Do not adopt them silently: a codespace from another project
    // can use the same name. Adopted phones lose their stored name, preset and idle timeout.
    async sync(userId: number) {
      const rows = (await database.execute({ sql: "SELECT id, codespace_name, state FROM phones WHERE user_id = ? AND state != 'deleted'", args: [userId] })).rows as unknown as { id: string; codespace_name: string; state: string }[];
      if (!rows.some(row => !row.codespace_name.startsWith("pending:")) && !(await unconfirmed(userId)).length) return;
      const spaces = await github.listCodespaces(userId);
      await recoverCreations(userId, spaces);
      for (const row of rows) {
        const space = spaces.find(item => item.name === row.codespace_name);
        // TODO: Save two lease writes when GitHub reports Shutdown for an unchanged stopped phone.
        // Keep the user lease. After the GitHub call, recheck ownership, state, metadata and retention.
        // Use the locked path for active leases, open runs, pending keeps, setup or connection cleanup,
        // missing stop diagnostics or any uncertainty. Test concurrent starts and detached stops,
        // then compare Turso reads, writes and sync latency before rolling out.
        const lock = space ? await busy.acquire(row.id) : null;
        if (space && lock) {
          try {
            if (!await apply(userId, row.id, space, "reconciled", { expectedState: row.state })) continue;
            // advanceKeep records its own error event. One failing keep must not stop the other phones' sync.
            await advanceKeep(userId, row.id, space).catch(error => {
              console.error(`[sync] ${row.id}: keep failed`, error instanceof Error ? error.name : "unknown");
            });
          }
          finally { await lock.release(); }
          const android = (await database.execute({ sql: "SELECT android_state FROM phones WHERE id = ? AND state = 'running'", args: [row.id] })).rows[0];
          // TODO: Recover a stop interrupted by a server restart too. If the process dies after requestStop answers,
          // the phone stays running with android_state 'stopping' and nothing finishes the stop: the codespace uses
          // hours until the idle stop or a second Stop. When android_state is 'stopping' and no busy lease is held
          // for about 3 min, finish the stop here. Test it against a stop that is still in progress.
          // Recover a boot interrupted by a server restart. /boot is idempotent on the runner.
          if (android && ["idle", "booting"].includes(String(android.android_state)) && !(await bootingNow(row.id))) kickBoot(userId, row.id);
        }
        else if (!space && !row.codespace_name.startsWith("pending:") && !(await busy.held(row.id))) {
          await apply(userId, row.id, { id: 0, name: row.codespace_name, state: "Deleted" }, "reconciled");
          await database.execute({ sql: "DELETE FROM phone_keeps WHERE phone_id = ?", args: [row.id] });
        }
      }
    },
    async stopAll(userId: number) {
      await claim(userId, null, "stop all");
      // Running phones first: a stop of a phone that starts can wait up to 120 s for GitHub.
      const rows = (await database.execute({ sql: "SELECT id FROM phones WHERE user_id = ? AND state IN ('running', 'booting') ORDER BY state = 'booting'", args: [userId] })).rows as unknown as { id: string }[];
      let stopped = 0;
      const errors: string[] = [];
      for (const row of rows) {
        try { await stopPhone(userId, row.id, true); stopped++; }
        catch (error) { errors.push(error instanceof Error ? redact(error.message) : "Stop could not be confirmed."); }
      }
      return { stopped, errors };
    },
  };
  return {
    ...service,
    create: (...args: Parameters<typeof service.create>) => withLease(database, `phones:${args[0]}`, () => service.create(...args), userLockWaitMs),
    start: (...args: Parameters<typeof service.start>) => withLease(database, `phones:${args[0]}`, () => service.start(...args), userLockWaitMs),
    stop: (...args: Parameters<typeof service.stop>) => withLease(database, `phones:${args[0]}`, () => service.stop(...args), userLockWaitMs),
    requestStop: (...args: Parameters<typeof service.requestStop>) => withLease(database, `phones:${args[0]}`, () => service.requestStop(...args), userLockWaitMs),
    remove: (...args: Parameters<typeof service.remove>) => withLease(database, `phones:${args[0]}`, () => service.remove(...args), userLockWaitMs),
    keep: (...args: Parameters<typeof service.keep>) => withLease(database, `phones:${args[0]}`, () => service.keep(...args), userLockWaitMs),
    sync: (...args: Parameters<typeof service.sync>) => withLease(database, `phones:${args[0]}`, () => service.sync(...args)),
    stopAll: (...args: Parameters<typeof service.stopAll>) => withLease(database, `phones:${args[0]}`, () => service.stopAll(...args), userLockWaitMs),
    autoStop: (...args: Parameters<typeof service.autoStop>) => withLease(database, `phones:${args[0]}`, () => service.autoStop(...args)),
    idleStop: (...args: Parameters<typeof service.idleStop>) => withLease(database, `phones:${args[0]}`, () => service.idleStop(...args)),
    observeCodespace: (...args: Parameters<typeof service.observeCodespace>) => withLease(database, `phones:${args[0]}`, () => service.observeCodespace(...args)),
    autoKeep: (...args: Parameters<typeof service.autoKeep>) => withLease(database, `phones:${args[0]}`, () => service.autoKeep(...args)),
    retryBoot: (...args: Parameters<typeof service.retryBoot>) => withLease(database, `phones:${args[0]}`, () => service.retryBoot(...args), userLockWaitMs),
  };
}

export function redact(message: string) {
  return redactSecrets(message);
}
