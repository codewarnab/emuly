import type { Client, Row } from "@libsql/client";
import { eachLimited } from "./scheduler.ts";
import { CoordinationBusyError } from "../data/coordination.ts";
import { storageState } from "./storage-state.ts";
import { imageConflict, keyMatches, runnerFit, savedChoices, type PhoneChoices } from "./runner-compatibility.ts";

/** What GET /health on a runner returns. `busy` exists from runner version 17. */
export type RunnerHealth = {
  ok?: boolean; version?: number; scripts?: string;
  /** Fingerprint of the runner key the runner loaded (phone/runner/runner-key.mjs). Null or absent: no key. */
  key?: string | null;
  /** True when the phone's Android image is the Google Play one. */
  play_store?: boolean;
  /** The Android API level of that image. */
  api_level?: number;
  busy?: { viewers?: number; links?: number; work?: number; idle_ms?: number };
  /** From runner 81 (phone/runner/host-info.mjs). Null when the runner is not sure. */
  image_version?: number | null; disk_free_mb?: number | null; disk_total_mb?: number | null;
  /** Newer runners (phone/runner/health.mjs). Absent: unknown, never "not booted" or a default image. */
  device?: { state?: string; reason?: string }; configuration?: { play_store?: boolean; api_level?: number };
};

/** An integer in [min, max], else null. /health is external data: never trust its types. */
function int(value: unknown, min: number, max: number) {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;
}

/** The host fields of /health, checked (docs/phone-image-versioning.md). */
export function hostFields(health: RunnerHealth | null) {
  const total = int(health?.disk_total_mb, 1, 10_000_000);
  const free = total === null ? null : int(health?.disk_free_mb, 0, total);
  return { imageVersion: int(health?.image_version, 1, 999), diskFreeMb: free, diskTotalMb: free === null ? null : total };
}

export const RUNNER_UPDATE = {
  /** No agent or browser use (phones.last_activity_at) and no Android input for this long. */
  quietMs: 5 * 60_000,
  /** The runner had no request for this long, so a burst of calls is not cut. */
  runnerQuietMs: 30_000,
  /** Phones updated at the same time. */
  limit: 2,
  /** Wait for the new runner to answer /health with the new version. */
  confirmMs: 90_000,
  confirmPauseMs: 3_000,
  /** Wait before the next try after a failure: 5, 15, then 60 min. */
  backoffMs: [5 * 60_000, 15 * 60_000, 60 * 60_000],
} as const;

/**
 * The runner restarts only when nobody uses it: no stream viewer (a recording counts as one),
 * no link, no request in progress, and no request in the last RUNNER_UPDATE.runnerQuietMs.
 * A runner older than 17 does not report `busy`; then the server-side quiet time decides alone.
 */
export function runnerIdle(health: RunnerHealth) {
  return !runnerInUse(health) && (!health.busy || (health.busy.idle_ms ?? 0) >= RUNNER_UPDATE.runnerQuietMs);
}

/** A viewer, a link or a request right now. */
function runnerInUse({ busy }: RunnerHealth) {
  return Boolean(busy?.viewers || busy?.links || busy?.work);
}

/** `choices` null: a newer deploy saved a choice that this server does not know. */
export type UpdatePhone = { userId: number; id: string; codespaceName: string; lastActivityAt: string | null; choices: PhoneChoices | null };

export type RunnerUpdateDeps = {
  database: Client;
  version: number;
  /** The hash of the files that this server installs for these choices (phone-setup-files.ts). */
  scripts: (choices: PhoneChoices) => string;
  health: (phone: UpdatePhone) => Promise<RunnerHealth | null>;
  androidIdleMs: (phone: UpdatePhone) => Promise<number | null>;
  /** Writes the new files and restarts only the runner (setupPhone). Android keeps running. */
  install: (phone: UpdatePhone) => Promise<{ state: string }>;
  /** Expected runner key fingerprint for a codespace (direct-ticket.ts). Undefined: no key check. */
  keyFingerprint?: (codespaceName: string) => string | null | undefined;
  /** Runs work under the user's phone lease, so a start or a stop waits. Throws when the lease is busy. */
  withUserLease: <T>(userId: number, work: () => Promise<T>) => Promise<T>;
  clock?: () => number;
  pause?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
};

/**
 * Updates the runner of running phones in place after a deploy changes RUNNER_VERSION or a
 * phone file. Only phones that are running and ready, with no boot or stop in progress, and
 * only at a quiet time. A failure waits with a growing backoff.
 */
export function createRunnerUpdater({ database, version, scripts, health, androidIdleMs, install, withUserLease, keyFingerprint = () => undefined,
  clock = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), log = message => console.log(message) }: RunnerUpdateDeps) {
  const failures = new Map<string, { count: number; until: number }>();
  const active = new Set<string>();
  /** Last storage state logged per phone, so a change is logged once (docs/phone-image-versioning.md). */
  const storageSeen = new Map<string, string>();
  /** Last skip reason logged per phone, so a phone that stays skipped is logged once. */
  const skipSeen = new Map<string, string>();

  // TODO: Make updates safer with a staged rollout. Today a deploy gives a new RUNNER_VERSION to every quiet phone.
  // Give it to a few phones first, compare their failures with the old version, then continue or stop the rollout.
  // First step: add the runner version to the anonymous counts (lib/diagnostics), so the two can be compared.
  // A phone start installs the new runner too (phone-setup.ts), so the same check must apply there.
  async function candidates() {
    const rows = (await database.execute(`SELECT p.user_id, p.id, p.codespace_name, p.last_activity_at, p.device_preset, p.play_store, p.android_version, p.ios_services FROM phones p
      JOIN users u ON u.id = p.user_id WHERE u.blocked = 0 AND p.state = 'running' AND p.android_state = 'ready'
      AND p.codespace_name NOT LIKE 'pending:%'`)).rows;
    return rows.map(row => ({ userId: Number(row.user_id), id: String(row.id), codespaceName: String(row.codespace_name), ...savedFields(row) }));
  }

  /** The fields that can change while the updater checks a phone. */
  const savedFields = (row: Row) => ({ lastActivityAt: row.last_activity_at == null ? null : String(row.last_activity_at),
    choices: savedChoices({ device_preset: row.device_preset, play_store: row.play_store, android_version: row.android_version, ios_services: row.ios_services }) });

  function quiet(phone: UpdatePhone, now: number) {
    if (!phone.lastActivityAt) return true;
    const at = Date.parse(phone.lastActivityAt);
    return !Number.isFinite(at) || now - at >= RUNNER_UPDATE.quietMs;
  }

  function fail(phone: UpdatePhone, reason: string) {
    const count = (failures.get(phone.id)?.count ?? 0) + 1;
    const wait = RUNNER_UPDATE.backoffMs[Math.min(count, RUNNER_UPDATE.backoffMs.length) - 1]!;
    failures.set(phone.id, { count, until: clock() + wait });
    log(`[runner-update] ${phone.id} failed (${reason}); next try in ${Math.round(wait / 60_000)} min`);
    return "failed" as const;
  }

  /** The phone as it is saved now, or undefined when it does not run any more. */
  async function reread(phone: UpdatePhone) {
    const row = (await database.execute({ sql: `SELECT last_activity_at, device_preset, play_store, android_version, ios_services FROM phones WHERE id = ? AND user_id = ?
      AND state = 'running' AND android_state = 'ready' AND codespace_name = ?`, args: [phone.id, phone.userId, phone.codespaceName] })).rows[0];
    return row && { ...phone, ...savedFields(row) };
  }

  /**
   * What to do with a phone that answers, by the rules of a phone start (runner-compatibility.ts). A phone whose
   * saved choices are unknown, or are not the Android image it has, gets nothing: this server may have the wrong files for it.
   */
  function decide(phone: UpdatePhone, health: RunnerHealth): "current" | "newer" | "install" | "skipped" | "busy" {
    const { choices } = phone;
    if (!choices || imageConflict(health, choices)) {
      const reason = choices ? "another Android image than the saved one" : "unknown saved settings";
      if (skipSeen.get(phone.id) !== reason) {
        if (skipSeen.size >= 5000) skipSeen.clear();
        skipSeen.set(phone.id, reason);
        log(`[runner-update] ${phone.id} skipped (${reason})`);
      }
      return "skipped";
    }
    skipSeen.delete(phone.id);
    const fit = runnerFit(health, version, scripts(choices));
    if (fit === "none") return "busy";
    if (fit === "newer" || (fit === "current" && keyMatches(health, keyFingerprint(phone.codespaceName)))) return fit;
    return "install";
  }

  /** Keeps phones.runner_version at the last version /health reported. Writes only on a change. */
  async function record(phone: UpdatePhone, runnerVersion: number | undefined) {
    if (typeof runnerVersion !== "number") return;
    await database.execute({ sql: "UPDATE phones SET runner_version = ? WHERE id = ? AND runner_version IS NOT ?",
      args: [runnerVersion, phone.id, runnerVersion] }).catch(() => {});
  }

  // Preserve the host update rules even when only the runner version changed.
  const newerImage = "(?1 IS NOT NULL AND coalesce(image_version, 0) < ?1)";
  // To limit Turso writes and keep the notice from flickering, even a change across 3 GB
  // can wait for the next refresh after 10 minutes if the difference is at most 256 MB.
  const saveDisk = `(?2 IS NOT NULL AND (${newerImage} OR disk_free_mb IS NULL OR abs(disk_free_mb - ?2) > 256
    OR disk_checked_at IS NULL OR disk_checked_at < ?6))`;

  // TODO: Log why Android fails after it was ready. Today /health only says android_not_answering, so the cause is lost.
  // The runner should report what failed (the emulator process with its exit code, the Android system, or one app)
  // and the package in front, then save it as an event here. Never log screen text or app data.
  // Failures during a boot have their own TODO in phone-mutations.ts.
  // TODO: Restart Android when the emulator process dies. Today android_state stays "ready" and nothing starts it again,
  // so the phone looks fine but does not answer until someone stops and starts it. Restart once and tell the user.
  // If it dies again soon, stop and show the reason, so a crashing app cannot cause a restart loop.
  async function recordHealth(phone: UpdatePhone, health: RunnerHealth) {
    const { imageVersion, diskFreeMb, diskTotalMb } = hostFields(health);
    if (imageVersion === null && diskFreeMb === null) return record(phone, health.version);
    const runnerVersion = typeof health.version === "number" ? health.version : null;
    const now = clock();
    const at = new Date(now).toISOString();
    const stale = new Date(now - 10 * 60_000).toISOString();
    await database.execute({ sql: `UPDATE phones SET
        runner_version = coalesce(?7, runner_version),
        image_version = CASE WHEN ${newerImage} THEN ?1 ELSE image_version END,
        disk_free_mb = CASE WHEN ${saveDisk} THEN ?2 ELSE disk_free_mb END,
        disk_total_mb = CASE WHEN ${saveDisk} THEN ?3 ELSE disk_total_mb END,
        disk_checked_at = CASE WHEN ${saveDisk} THEN ?4 ELSE disk_checked_at END
      WHERE id = ?5 AND ((?7 IS NOT NULL AND runner_version IS NOT ?7) OR ${newerImage} OR ${saveDisk})`,
      args: [imageVersion, diskFreeMb, diskTotalMb, at, phone.id, stale, runnerVersion] })
      .catch(error => log(`[runner-update] ${phone.id}: health not saved (${error instanceof Error ? error.name : "unknown"})`));
    const state = storageState({ image_version: imageVersion, disk_free_mb: diskFreeMb, disk_total_mb: diskTotalMb, disk_checked_at: at }, clock());
    if ((storageSeen.get(phone.id) ?? "none") === state.kind) return;
    if (storageSeen.size >= 5000) storageSeen.clear();
    storageSeen.set(phone.id, state.kind);
    log(`[storage] ${phone.id}: ${state.kind} image=${imageVersion ?? "?"} free_mb=${diskFreeMb ?? "?"}`);
  }

  type Result = "current" | "newer" | "skipped" | "busy" | "updated" | "failed" | "waiting";
  async function updateOne(phone: UpdatePhone): Promise<Result> {
    const now = clock();
    const backoff = failures.get(phone.id);
    if (backoff && now < backoff.until) return "waiting";
    // /health only reads, so it is asked also on a busy phone: busy phones are the ones that fill
    // their disk, and the storage notice needs fresh values (docs/phone-image-versioning.md).
    const before = await health(phone).catch(() => null);
    // No answer: the phone may be booting or stopping; the sync and setup paths own that.
    if (!before) return "busy";
    await recordHealth(phone, before);
    if (!quiet(phone, now)) return "busy";
    const decision = decide(phone, before);
    if (decision === "busy") return decision;
    if (decision !== "install") { failures.delete(phone.id); return decision; }
    if (!runnerIdle(before)) return "busy";
    const android = await androidIdleMs(phone).catch(() => null);
    if (android !== null && android < RUNNER_UPDATE.quietMs) return "busy";
    let result: Result;
    try {
      result = await withUserLease(phone.userId, async () => {
        // A start, a stop, a viewer or another update may have come while we checked: decide again from the start.
        // Not runnerIdle(): the Android check above was a request, so idle_ms starts again from 0.
        const saved = await reread(phone);
        if (!saved || !quiet(saved, clock())) return "busy";
        const latest = await health(saved).catch(() => null);
        if (!latest || runnerInUse(latest)) return "busy";
        const again = decide(saved, latest);
        if (again !== "install") return again;
        log(`[runner-update] ${phone.id}: runner ${latest.version ?? "?"} -> ${version}`);
        const setup = await install(saved);
        if (setup.state === "failed") return fail(phone, "setup failed");
        const until = clock() + RUNNER_UPDATE.confirmMs;
        for (;;) {
          const answer = await health(saved).catch(() => null);
          const result = answer && decide(saved, answer);
          if (result === "current" || result === "newer") {
            failures.delete(phone.id);
            await record(phone, answer?.version);
            log(`[runner-update] ${phone.id}: runner ${answer?.version} answers; Android kept running`);
            return result === "newer" ? "newer" : "updated";
          }
          // Waiting cannot change the phone's Android image, and a stop waits for this lease.
          if (result === "skipped") return result;
          if (clock() >= until) return fail(phone, "new runner did not answer");
          await pause(RUNNER_UPDATE.confirmPauseMs);
        }
      });
    } catch (error) {
      // A busy lease means a start or a stop runs now: try at the next pass, without backoff.
      if (error instanceof CoordinationBusyError) return "busy";
      return fail(phone, error instanceof Error ? error.name : "unknown");
    }
    return result;
  }

  /** One pass over all running phones. Returns each phone's result, for tests and logs. */
  async function pass() {
    const results = new Map<string, Result>();
    const phones = (await candidates()).filter(phone => !active.has(phone.id));
    await eachLimited(phones, RUNNER_UPDATE.limit, async phone => {
      active.add(phone.id);
      try { results.set(phone.id, await updateOne(phone)); } finally { active.delete(phone.id); }
    });
    return results;
  }
  return { pass };
}
