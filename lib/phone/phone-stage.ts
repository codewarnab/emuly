/**
 * The one place that reads a phone's stored state into a stage. A phone has two state columns:
 * `state` (the codespace) and `android_state` (the emulator). Their pairs are easy to misread:
 * a stop first saves Android with `state` still `running`, and a keep starts the codespace without
 * Android. So every reader (boot progress, phone_not_ready, wait_for) asks this function.
 * Pure: no database, no clock.
 */

import { START_PENDING_DETAIL } from "./phone-lifecycle.ts";

/** The stage an agent sees in `boot.stage`. The first five are a start, in order. */
export type PhoneStage = "codespace_creating" | "codespace_starting" | "android_setup" | "emulator_booting" | "ready"
  | "keeping" | "stopping" | "stop_failed" | "stopped" | "failed";

/** The stored facts a stage needs. Extra columns are optional, so a narrow caller still compiles. */
export type PhoneFacts = {
  device_preset?: string;
  state: string;
  android_state?: string | null;
  /** 1 while a Keep it runs: the codespace starts only to reset GitHub's retention, never Android. */
  keeping?: number | boolean | null;
  android_error?: string | null;
  setup_failed?: number | null;
  state_detail?: string | null;
};

/** The android_error a failed stop writes (phone-mutations.ts). Shared, so the reader matches the writer. */
export const STOP_UNCONFIRMED = "Stop could not be confirmed. Try Stop again.";
/** The android_error of a failed boot (boot-finish.ts). Shared for the same reason. */
export const BOOT_FAILED_DETAIL = "Android boot failed. Retry boot.";

/** Stages a ready wait cannot reach without a new start. */
export const NOT_HEADING_TO_READY = new Set<PhoneStage>(["keeping", "stopping", "stop_failed"]);

export function phoneStage(phone: PhoneFacts): PhoneStage {
  // A keep starts the codespace without Android and then stops it. A start sent meanwhile gets no
  // Android (setup is skipped while keeping) and is stopped with the keep. So keeping wins in any state.
  if (phone.keeping) return "keeping";
  switch (phone.state) {
    case "pending": return "codespace_creating";
    case "booting": return startingStage(phone);
    case "running": return runningStage(phone);
    case "stopping": return "stopping";
    case "stopped": return "stopped";
    default: return "failed";
  }
}

/** A codespace that starts. A stop writes android_state first: the codespace must start before GitHub can stop it. */
function startingStage(phone: PhoneFacts): PhoneStage {
  if (phone.android_state === "stopping") return "stopping";
  if (phone.setup_failed) return "failed";
  // A start writes START_PENDING_DETAIL before GitHub starts the codespace. Only a later detail means setup runs.
  return phone.state_detail && phone.state_detail !== START_PENDING_DETAIL ? "android_setup" : "codespace_starting";
}

/** A running codespace: the emulator decides. A stop saves Android before GitHub stops the codespace. */
function runningStage(phone: PhoneFacts): PhoneStage {
  switch (phone.android_state) {
    case "ready": return "ready";
    case "stopping": return "stopping";
    case "failed": return phone.android_error === STOP_UNCONFIRMED ? "stop_failed" : "failed";
    default: return "emulator_booting";
  }
}

/** Android failed to boot on a codespace that still runs. Not a failed setup, and not an unconfirmed stop. */
export const androidBootFailed = (phone: PhoneFacts) => phone.state === "running" && phoneStage(phone) === "failed";
