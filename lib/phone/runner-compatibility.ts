import { validIosServices } from "../shared/ios-services.ts";
import { DEFAULT_DEVICE_PRESET, devicePreset } from "../shared/device-presets.ts";
import { androidVersion, DEFAULT_ANDROID_VERSION } from "../shared/phone-images.ts";
import type { RunnerHealth } from "./runner-update.ts";

/**
 * One set of rules for a phone start (phone-setup.ts), the Apps update (runner-upgrade.ts) and the automatic
 * update (runner-update.ts): may this server use the runner that answers, and may it install its own files?
 *
 * | Runner that answers                      | Phone start and Apps update           | Automatic update |
 * |------------------------------------------|---------------------------------------|------------------|
 * | Same version, same scripts, same key     | Use it                                | Nothing to do    |
 * | Newer version, same key                  | Use it                                | Leave it         |
 * | Same or newer, other or no key           | SSH writes the key files only         | Newer: leave it. Same version: SSH writes the key files only |
 * | Same version, other or no scripts        | SSH installs                          | Install when quiet |
 * | Older version, or no version in /health  | SSH installs                          | Install when quiet |
 * | No answer                                | Ask again until the limit, then SSH   | Try at the next pass |
 *
 * - A server never writes its files over a finished setup with a higher RUNNER_VERSION, also when that runner does not
 *   answer: setupScript() then starts the installed files again. With equal versions, nothing tells which scripts are newer.
 *   After a rollback, a newer setup that cannot start any more stays broken for this server. To let this server replace
 *   it, delete ~/emuly/.setup-done in the codespace (gh codespace ssh) and start the phone again.
 * - Saved choices that this server does not know (null below) never cause an install. A start can still use a runner
 *   of this version or a newer one, because its files came from a server that knew the choices.
 * - /health `play_store` and `api_level` tell which Android image the phone really has. No setup can change it. The automatic update
 *   skips a phone whose image is not the saved one, because its runner works. A start does not refuse it: the user asked
 *   for the phone, and setup.sh leaves the existing Android and its data as they are.
 */

/** The choices of a phone row that decide what setup installs. */
export type PhoneChoices = { preset: string; playStore: boolean; androidVersion: number; iosServices?: string };

/**
 * The saved choices, or null when a newer deploy saved one that this server does not know.
 * A legacy row without a value is a standard Android 16 phone with the generic screen: that was the only kind.
 */
export function savedChoices(row: { device_preset?: unknown; play_store?: unknown; android_version?: unknown; ios_services?: unknown }): PhoneChoices | null {
  const preset = row.device_preset ?? DEFAULT_DEVICE_PRESET;
  const playStore = Number(row.play_store ?? 0);
  const version = androidVersion(Number(row.android_version ?? DEFAULT_ANDROID_VERSION));
  if (!version) return null;
  if (preset === "iphone" && playStore) return null;
  if (typeof preset !== "string" || !devicePreset(preset) || (playStore !== 0 && playStore !== 1)) return null;
  if (row.ios_services != null) {
    if (preset !== "iphone" || !validIosServices(row.ios_services)) return null;
    return { preset, playStore: false, androidVersion: version.version, iosServices: row.ios_services };
  }
  return { preset, playStore: playStore === 1, androidVersion: version.version };
}

/**
 * How the runner's version and files compare with this server's. `scripts` null: the choices are unknown, so only
 * the version counts. "none": no usable answer, which can be a network failure and proves nothing.
 */
export function runnerFit(health: RunnerHealth | null, version: number, scripts: string | null): "current" | "newer" | "outdated" | "none" {
  if (health?.ok !== true) return "none";
  if (typeof health.version !== "number") return "outdated";
  if (health.version > version) return "newer";
  return health.version === version && (scripts === null || health.scripts === scripts) ? "current" : "outdated";
}

/** `key`: the expected fingerprint. Undefined skips the check (callers without a key source). */
export function keyMatches(health: RunnerHealth, key: string | null | undefined) {
  return key === undefined || (health.key ?? null) === key;
}

/** True when the phone has another Android image than the saved one. A runner that does not report it proves nothing. */
export function imageConflict(health: RunnerHealth, choices: PhoneChoices) {
  return (typeof health.play_store === "boolean" && health.play_store !== choices.playStore)
    || (typeof health.api_level === "number" && health.api_level !== androidVersion(choices.androidVersion)?.api);
}
