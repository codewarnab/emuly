// A screenshot failure must never expose adb output, which can contain screen or host details.
export const SCREENSHOT_REASONS = Object.freeze(["timeout", "no_device", "empty_image", "scale_failed", "unknown"]);
export const isScreenshotReason = value => typeof value === "string" && SCREENSHOT_REASONS.includes(value);

export function screenshotReason(error) {
  if (error?.code === "SCREENSHOT_EMPTY_IMAGE") return "empty_image";
  const code = String(error?.code ?? "");
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (error?.killed || code === "ETIMEDOUT" || /\b(timed out|timeout)\b/i.test(message)) return "timeout";
  if (/no devices?\/emulators? found|device (?:offline|not found)|device ['"][^'"]+['"] not found|no device/i.test(message)) return "no_device";
  return "unknown";
}

/** A failed boot probe is conclusive only when adb itself reports no Android device. */
export function screenshotProbeState(error) {
  return screenshotReason(error) === "no_device" ? "not_ready" : "unknown";
}

function reply(reason) {
  const message = reason === "timeout" ? "Screenshot timed out. Retry."
    : reason === "empty_image" ? "Screenshot was empty. Retry."
      : reason === "scale_failed" ? "Screenshot could not be scaled. Retry without scale."
        : reason === "no_device" ? "Screenshot could not find Android. Retry."
          : "Screenshot could not be captured. Retry.";
  return { status: reason === "timeout" ? 504 : 502, code: "runner_error", reason, message };
}

/** A fixed, safe reply for a failed screenshot. `androidState` is checked only after that failure. */
export function screenshotFailure(error, androidState) {
  if (androidState === "not_ready") return { status: 409, code: "not_ready", reason: "no_device", message: "Android is not ready. Start the phone first." };
  return reply(screenshotReason(error));
}

/** Scaling happens after a full PNG arrived, so it never needs an Android readiness probe. */
export const screenshotScaleFailure = () => reply("scale_failed");
