/** The phone_not_ready reply that every phone route gives when the phone cannot do the step yet. */
import { bootFailure, createUnconfirmed, type FailedPhone } from "./boot-failure.ts";
import { androidBootFailed, phoneStage, type PhoneFacts, type PhoneStage } from "./phone-stage.ts";

/** The fix shape these replies use. Same as Fix in lib/agent-help.ts. */
type Step = { method: "GET" | "POST"; path: string; then?: Step };

export const phonePath = (id: string) => `/v1/phones/${encodeURIComponent(id)}`;
export const waitReady = (id: string): Step => ({ method: "GET", path: `${phonePath(id)}?wait_for=ready&timeout_s=60` });
export const waitStopped = (id: string): Step => ({ method: "GET", path: `${phonePath(id)}?wait_for=stopped&timeout_s=60` });

type Reply = { body: Record<string, unknown>; headers?: Record<string, string> };

/**
 * The phone_not_ready reply. The stage (phone-stage.ts) picks the next step: a start needs only a
 * wait, a stop or a keep must finish before a start, and a start sent at the wrong time is wasted.
 */
export function phoneNotReady(id: string, stored: FailedPhone): Reply {
  const base = { error: "phone_not_ready", state: stored.state, android_state: stored.android_state ?? "unknown" };
  if (stored.state === "deleted") {
    return { body: { ...base, message: "This phone was deleted. Create a new phone.", fix: { method: "POST", path: "/v1/phones" } } };
  }
  const failed = bootFailure(stored);
  const reply: Reply = androidBootFailed(stored) ? bootAgain(id, failed?.hint)
    // A start is refused without a codespace. A later read shows if Emuly found it.
    : failed && createUnconfirmed(stored)
      ? { body: { message: failed.failure.reason, hint: failed.hint, fix: { method: "GET", path: phonePath(id) } } }
    // Emuly retries by itself, so wait as for any start.
    : failed?.failure.retry === "automatic" ? starting(id, stored)
    : REPLIES[phoneStage(stored)](id, stored);
  return { body: { ...base, ...reply.body }, ...(reply.headers ? { headers: reply.headers } : {}) };
}

/** Steps that end with the phone started and ready. */
export const startThenWait = (id: string): Step => ({ method: "POST", path: `${phonePath(id)}/start`, then: waitReady(id) });

/** Steps that end with a new codespace start, for a phone that runs now. */
export const stopThenStart = (id: string): Step =>
  ({ method: "POST", path: `${phonePath(id)}/stop`, then: { ...waitStopped(id), then: startThenWait(id) } });

/** After a failed Android boot, only a new codespace start boots Android again. The hint is boot.hint. */
const bootAgain = (id: string, hint: string | undefined): Reply => ({ body: {
  message: "Android did not start. A start does not boot it again while the codespace runs.", hint, fix: stopThenStart(id),
} });

/** A reply that only waits: Retry-After in the header and the body. */
const waitReply = (body: Record<string, unknown>, seconds = 10): Reply =>
  ({ body: { ...body, retry_after: seconds }, headers: { "Retry-After": String(seconds) } });

const starting = (id: string, stored: PhoneFacts): Reply => waitReply({
  message: "The phone is starting. Wait until it is ready.",
  hint: `The phone is ${stored.state} with ${stored.device_preset === "iphone" ? "iOS" : "Android"} ${stored.android_state ?? "unknown"}. Wait until ready, then retry. Do not start it again.`,
  fix: waitReady(id),
});

const startIt = (id: string, stored: PhoneFacts): Reply => ({ body: {
  message: "Start the phone to use this.",
  hint: `The phone is ${stored.state} with ${stored.device_preset === "iphone" ? "iOS" : "Android"} ${stored.android_state ?? "unknown"}. Start it, wait until ready, then retry.`,
  fix: startThenWait(id),
} });

const REPLIES: Record<PhoneStage, (id: string, stored: PhoneFacts) => Reply> = {
  codespace_creating: starting,
  codespace_starting: starting,
  android_setup: starting,
  emulator_booting: starting,
  // A route asked for more than ready, for example a newer runner. Reading the phone shows what is missing.
  ready: starting,
  keeping: id => waitReply({
    message: "Emuly is renewing this phone's storage. The phone stops again by itself. Start it after that.",
    hint: "A start now gets no Android and is stopped with the renewal. Wait until it is stopped, then start it.",
    fix: { ...waitStopped(id), then: startThenWait(id) },
  }, 30),
  stopping: id => waitReply({
    message: "The phone is stopping. Start it again when it has stopped.",
    hint: "Android saves its state, then GitHub stops the codespace. Wait until it is stopped, then start it.",
    fix: { ...waitStopped(id), then: startThenWait(id) },
  }),
  stop_failed: id => ({ body: {
    message: "The last stop was not confirmed. Stop the phone again.",
    hint: "Send stop, wait until it is stopped, then start it if you still need it.",
    fix: { method: "POST", path: `${phonePath(id)}/stop`, then: waitStopped(id) },
  } }),
  stopped: startIt,
  failed: startIt,
};
