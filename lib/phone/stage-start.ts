import type { StoredEvent } from "./event-row.ts";
import { requestEvent, SETUP_FAILED_EVENT } from "./phone-lifecycle.ts";
import type { PhoneStage } from "./phone-stage.ts";

const requested = (...operations: string[]) => operations.flatMap(name => [requestEvent(name), requestEvent(name, true)]);
/** The events that begin a stage with no stored start time. */
const BEGINS: Partial<Record<PhoneStage, readonly string[]>> = {
  // A stop that did not come from Emuly has only GitHub's report.
  stopping: [...requested("stop", "auto-stop", "idle stop"), "Codespace ShuttingDown"],
  keeping: requested("keep"),
  failed: [SETUP_FAILED_EVENT],
};

/**
 * When a stop, a keep or a failed setup began: the newest event that begins this stage. Events during the
 * stage do not move it. Null when no loaded event tells it; the page then shows no timer, as for every other
 * unknown start. `events` is newest first (phoneEvents).
 *
 * Known limit: when GitHub itself stops the codespace after a Stop during a start, the timer counts from
 * GitHub's report.
 */
export function stageStart(stage: PhoneStage, events: readonly StoredEvent[]): string | null {
  return events.find(event => BEGINS[stage]?.includes(event.message))?.ts ?? null;
}
