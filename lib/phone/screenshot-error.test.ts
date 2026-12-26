import { test } from "node:test";
import assert from "node:assert/strict";
import { isScreenshotReason, screenshotFailure, screenshotProbeState, screenshotReason, screenshotScaleFailure } from "../../phone/runner/screenshot-error.mjs";

test("screenshot failures use fixed reasons without adb output", () => {
  const noDevice = screenshotFailure(new Error("error: no devices/emulators found"), "not_ready");
  assert.deepEqual(noDevice, { status: 409, code: "not_ready", reason: "no_device", message: "Android is not ready. Start the phone first." });

  assert.equal(screenshotReason(Object.assign(new Error("process timed out"), { killed: true })), "timeout");
  assert.deepEqual(screenshotFailure(new Error("process timed out"), "ready"),
    { status: 504, code: "runner_error", reason: "timeout", message: "Screenshot timed out. Retry." });

  assert.deepEqual(screenshotFailure(new Error("private adb output"), "ready"),
    { status: 502, code: "runner_error", reason: "unknown", message: "Screenshot could not be captured. Retry." });
  assert.deepEqual(screenshotFailure(Object.assign(new Error("empty"), { code: "SCREENSHOT_EMPTY_IMAGE" }), "ready"),
    { status: 502, code: "runner_error", reason: "empty_image", message: "Screenshot was empty. Retry." });
  assert.deepEqual(screenshotScaleFailure(),
    { status: 502, code: "runner_error", reason: "scale_failed", message: "Screenshot could not be scaled. Retry without scale." });
  for (const message of ["error: no devices/emulators found", "error: device offline", "adb: device 'emulator-5554' not found"]) {
    assert.equal(screenshotProbeState(new Error(message)), "not_ready");
  }
  assert.equal(screenshotProbeState(new Error("process timed out")), "unknown");
  assert.equal(screenshotFailure(new Error("timed out"), "unknown").reason, "timeout", "an inconclusive probe is not no_device");
  assert.equal(isScreenshotReason("timeout"), true);
  assert.equal(isScreenshotReason("adb serial from output"), false);
});
