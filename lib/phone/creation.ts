import { DEFAULT_DEVICE_PRESET, DEVICE_PRESETS, devicePreset } from "../shared/device-presets.ts";
import { DEFAULT_PLAY_STORE } from "../shared/phone-config.ts";
import { ANDROID_VERSIONS, androidVersion, DEFAULT_ANDROID_VERSION } from "../shared/phone-images.ts";
import { IDLE_MAX, IDLE_MIN, parseIdle, validIdle } from "../shared/idle.ts";
import { validIosServices } from "../shared/ios-services.ts";
import { PHONE_MACHINE } from "../github/github.ts";

export type Template = (playStore?: boolean, version?: number) => { repository: string; repositoryId: number; devcontainerPath?: string; ref?: string };

/** The iPhone uses a dedicated Codespace. Identity and infrastructure never come from the body. */
export function resolveCreation(body: Record<string, unknown>, defaultIdle: number | undefined, template: Template) {
  const idle = body.idle_timeout_min ?? defaultIdle;
  if (!validIdle(idle)) {
    return { issue: { error: "invalid_input", message: `Choose an idle timeout from ${IDLE_MIN} to ${IDLE_MAX} minutes.`,
      field: "idle_timeout_min", allowed: { min: IDLE_MIN, max: IDLE_MAX } } } as const;
  }
  const preset = body.device_preset ?? DEFAULT_DEVICE_PRESET;
  const device = devicePreset(preset);
  if (!device) {
    return { issue: { error: "invalid_input", message: `Choose device_preset from: ${DEVICE_PRESETS.map(p => p.id).join(", ")}.`,
      field: "device_preset", allowed: DEVICE_PRESETS.map(p => p.id) } } as const;
  }
  const playStore = body.play_store ?? DEFAULT_PLAY_STORE;
  if (typeof playStore !== "boolean") {
    return { issue: { error: "invalid_input", message: "play_store must be true or false. true makes a Google Play phone (no root).",
      field: "play_store", allowed: [true, false] } } as const;
  }
  const ios = device.id === "iphone";
  if (ios && playStore) {
    return { issue: { error: "invalid_input", message: "Google Play requires Android.", field: "play_store", allowed: [false] } } as const;
  }
  if (ios && body.android_version !== undefined) {
    return { issue: { error: "invalid_input", message: "An iPhone has no Android version. Leave out android_version.", field: "android_version", allowed: [] } } as const;
  }
  // Not ??: null is a wrong value here, not a missing one.
  const version = androidVersion(body.android_version === undefined ? DEFAULT_ANDROID_VERSION : body.android_version);
  if (!version) {
    const allowed = ANDROID_VERSIONS.map(item => item.version);
    return { issue: { error: "invalid_input", message: `Choose android_version from: ${allowed.join(", ")}.`, field: "android_version", allowed } } as const;
  }
  return { input: { ...template(playStore, version.version), ...(ios && { iosServices: "", devcontainerPath: ".devcontainer/ios/devcontainer.json" }), machine: PHONE_MACHINE.name, idleTimeoutMin: idle, devicePreset: device.id, playStore, androidVersion: version.version } };
}

const fields = ["devicePreset", "idleTimeoutMin", "playStore", "androidVersion", "iosServices"];

export function formCreation(form: FormData, defaultIdle: number | undefined, template: Template) {
  for (const key of form.keys()) {
    if (key === "operation" || key === "idleTimeoutMin-choice" || key.startsWith("$ACTION_")) continue;
    if (!fields.includes(key) || form.getAll(key).length !== 1) {
      return { issue: { message: `Unexpected or repeated field: ${key}.` } };
    }
  }
  const idle = form.get("idleTimeoutMin");
  const play = form.get("playStore");
  const version = form.get("androidVersion");
  const result = resolveCreation({
    idle_timeout_min: idle === null ? undefined : parseIdle(idle) ?? idle,
    device_preset: form.get("devicePreset"),
    play_store: play === "1" ? true : play,
    android_version: version === null ? undefined : Number(version),
  }, defaultIdle, template);
  if (!result.issue) {
    const services = form.get("iosServices");
    if (services === null) return result;
    if (result.input.devicePreset !== "iphone" || !validIosServices(services)) {
      return { issue: { message: "Choose valid iPhone services." } };
    }
    return { input: { ...result.input, iosServices: services } };
  }
  const messages = {
    idle_timeout_min: `Enter an idle timeout from ${IDLE_MIN} to ${IDLE_MAX} minutes.`,
    device_preset: "Choose a valid phone type.",
    play_store: "Choose whether to include Google Play.",
    android_version: "Choose a valid Android version.",
  };
  return { issue: { message: messages[result.issue.field] } };
}
