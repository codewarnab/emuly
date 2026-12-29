import { bootFailure, type BootFailure } from "./boot-failure.ts";
import { bootStartedAt, type StoredBoot } from "./boot-start.ts";
import { SETUP_GIVE_UP_MS, SETUP_RETRY_MS } from "./phone-lifecycle.ts";
import { phoneStage, type PhoneFacts, type PhoneStage } from "./phone-stage.ts";
import { slowStartNote, STUCK_BOOT_S } from "./slow-start.ts";

/** The boot stage an agent sees in GET /v1/phones/:id. It reads only stored columns: no extra network trip. */
export type BootStage = PhoneStage;

export type BootProgress = {
  stage: BootStage;
  /** Seconds since this start began (see bootClock). Null when the phone is not starting, or when the time is not known. */
  elapsed_s: number | null;
  /** Seconds in the current stage. Null when no stored time says when the stage began, as in the first android_setup. */
  stage_elapsed_s: number | null;
  /** When Android last became ready. Null until then, and while a new boot runs. */
  ready_at: string | null;
  /** The current setup step, for example "Booting Android". Only in android_setup. */
  step?: string;
  /** Only in failed and stop_failed. */
  failure?: BootFailure;
  note?: string;
  hint?: string;
};

type BootPhone = PhoneFacts & StoredBoot & {
  id: string;
  codespace_name?: string | null;
  created_at?: string;
  last_started_at?: string | null;
  android_ready_at?: string | null;
  setup_retried_at?: string | null;
};

/** The stages of a start, before ready. */
export const STARTING: ReadonlySet<BootStage> = new Set<BootStage>(["codespace_creating", "codespace_starting", "android_setup", "emulator_booting"]);

export function bootProgress(phone: BootPhone, now: number): BootProgress {
  const stage = phoneStage(phone);
  const ready_at = stage === "ready" ? phone.android_ready_at ?? null : null;
  const failed = bootFailure(phone);
  if (failed) return { stage, elapsed_s: null, stage_elapsed_s: null, ready_at, ...failed };
  const clock = bootClock(phone, now);
  const step = stage === "android_setup" && phone.state_detail ? { step: phone.state_detail } : {};
  const progress = { stage, elapsed_s: secondsSince(clock.total, now), stage_elapsed_s: secondsSince(clock.stage, now), ready_at, ...step };
  const waited = secondsSince(clock.attempt, now) ?? 0;
  const note = slowStartNote(waited);
  if (!note) return progress;
  return { ...progress, note, hint: waited < STUCK_BOOT_S
    ? "Keep waiting with wait_for=ready. The user can see each boot step at browser_url."
    : "If stage did not change for 5 min, POST stop, wait_for=stopped, then POST start. Tell the user if it fails again." };
}

/** Stored times (ISO) that a start counts from. Null: not known, or the phone is not starting. */
export type BootClock = {
  /** The start of the whole startup. */
  total: string | null;
  /** The start of this attempt: the total, or the last setup retry. It decides if the start is slow. */
  attempt: string | null;
  /** The start of the current stage. */
  stage: string | null;
};
const NO_CLOCK: BootClock = { total: null, attempt: null, stage: null };

/** A setup that fails for SETUP_GIVE_UP_MS gets one last try. This leaves 5 min for it, so a later boot is not from that start. */
const SETUP_LIMIT_MS = SETUP_GIVE_UP_MS + SETUP_RETRY_MS + 5 * 60_000;

/**
 * Where the clocks start. The API and the phone page both use this.
 *
 * The total counts from the start request, so it includes a slow setup. But last_started_at stays when
 * Android boots again on a running phone. The stored start is over when Android was ready after it, or
 * when the boot began later than any setup can take. Then the total counts from the boot alone, and
 * before a boot it is not known.
 *
 * A retry that joins a boot in progress keeps the start of that boot (bootStartedAt), so no time begins again.
 *
 * A failed setup that Emuly tries again is a new attempt in the same start. The total goes on, but the
 * slow note and hint count from the retry. If not, a retry of a few seconds gets the advice to stop it.
 *
 * Known limit: after a failed first boot, Retry boot within SETUP_LIMIT_MS of the start keeps the total of
 * that start, because its stored columns look like a first boot after a slow setup. So the slow note and
 * hint also count from the old start. The stage time is correct.
 */
export function bootClock(phone: BootPhone, now: number): BootClock {
  const stage = phoneStage(phone);
  if (!STARTING.has(stage)) return NO_CLOCK;
  if (stage === "codespace_creating") {
    const created = phone.created_at ?? null;
    return { total: created, attempt: created, stage: created };
  }
  const start = phone.last_started_at ?? phone.created_at ?? null;
  const startIsOver = ms(phone.android_ready_at) >= ms(start);
  const retried = phone.setup_retried_at ?? null;
  if (stage === "emulator_booting") {
    // Any other android_state keeps the time of an older boot.
    const boot = phone.android_state === "booting" ? bootStartedAt(phone) : null;
    const setupTook = (boot ? ms(boot) : now) - ms(start);
    const fromStart = !startIsOver && setupTook >= 0 && setupTook <= SETUP_LIMIT_MS;
    return { total: fromStart ? start : boot, attempt: fromStart ? retried ?? start : boot, stage: boot };
  }
  if (startIsOver) return NO_CLOCK;
  return { total: start, attempt: retried ?? start, stage: stage === "codespace_starting" ? phone.last_started_at ?? null : retried };
}

const ms = (time: string | null | undefined) => Date.parse(time ?? "");
/** Whole seconds, or null when the time is not known. */
function secondsSince(time: string | null, now: number) {
  const since = ms(time);
  return Number.isFinite(since) ? Math.max(0, Math.round((now - since) / 1000)) : null;
}
