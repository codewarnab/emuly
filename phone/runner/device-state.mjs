// @ts-check
// What the runner knows about the Android device. GET /health shows it without a key (health.mjs), so a failure is
// one word from a fixed list: never log text, a path or command output.

/** Why a boot failed: boot.sh prints one of these lines (phone/scripts/boot.sh, kvm_fix and wait_for_userdata_space in env.sh). */
const BOOT_LINES = /** @type {const} */ ([
  ["kvm_unavailable", "FATAL: /dev/kvm"],
  ["avd_missing", "FATAL: AVD "],
  ["disk_full", "FATAL: the codespace disk is too full"],
  ["emulator_not_started", "FATAL: another boot.sh"],
  ["emulator_exited", "EMULATOR DIED"],
  ["boot_timeout", "TIMEOUT: "],
]);
/** @typedef {typeof BOOT_LINES[number][0] | "boot_failed" | "android_not_ready" | "android_not_answering" | "stop_failed"} DeviceFailure */
/** @type {readonly DeviceFailure[]} */
export const DEVICE_FAILURES = Object.freeze([...BOOT_LINES.map(([code]) => code), "boot_failed", "android_not_ready", "android_not_answering", "stop_failed"]);
/** @typedef {{ state?: "booting" | "ready" | "stopping" | "stopped", reason?: undefined } | { state: "failed", reason: DeviceFailure }} Device */

/**
 * The code for a boot.sh that failed. The first known line wins: after it, boot.sh prints the emulator log, which can hold any text.
 * @param {any} error @returns {DeviceFailure}
 */
export function bootFailure(error) {
  if (error?.killed) return "boot_timeout"; // The runner's own limit (android-adb.mjs).
  for (const line of String(error?.stdout ?? "").split("\n")) {
    const known = BOOT_LINES.find(([, start]) => line.startsWith(start));
    if (known) return known[0];
  }
  return "boot_failed";
}

/**
 * Boot and stop (android-lifecycle.mjs) tell it each step, and one answer of Android does the rest. A new runner knows
 * nothing until Android answers or a boot or stop runs. Then `device` is empty: a guess would be wrong on a wake,
 * where run.sh starts boot.sh before the runner.
 */
export function createDeviceState() {
  /** @type {Device} */
  let last = {};
  return {
    /** @param {"booting" | "ready" | "stopping" | "stopped"} state */
    set(state) { last = { state }; },
    /** @param {DeviceFailure} reason */
    fail(reason) { last = { state: "failed", reason }; },
    /** Asks Android once. @param {() => Promise<boolean>} booted @returns {Promise<{ booted: boolean, device: Device }>} */
    async read(booted) {
      const at = last;
      const up = await booted();
      // A boot or a stop can begin or end while adb answers. Then the answer is old, and the newer step counts.
      const now = last;
      if (now.state === "stopping") return { booted: up, device: now };
      if (up) {
        if (at.state === "stopping") return { booted: up, device: at };
        // An Android that answers clears an old failure. During a boot, the end of the boot decides.
        if (at === now && now.state !== "booting" && now.state !== "ready") last = { state: "ready" };
        return { booted: up, device: { state: "ready" } };
      }
      if (now.state !== "ready") return { booted: up, device: now };
      if (at === now) return { booted: up, device: { state: "failed", reason: "android_not_answering" } };
      // Ready since the question: this "no" says nothing about Android now.
      return { booted: up, device: at.state === "booting" ? at : {} };
    },
  };
}
