// Route logic that runner.mjs wires to its real adb and replay cache. It has no side effects at import.
import { createScreenRoutes, HttpError } from "./screen-routes.mjs";
import { AdbError } from "./adb-protocol.mjs";

export { HttpError };

/** The Idempotency-Key header when it is valid, else undefined. The server (IDEMPOTENCY_KEY) checks the same rule. */
export function idempotencyKey(header) {
  return typeof header === "string" && /^[\w.:-]{1,100}$/.test(header) ? header : undefined;
}

/**
 * The valid fields of a POST /boot body. A bad field is ignored, so an older or newer server still boots the phone.
 * @param {{ diagnosticOperation?: unknown, attempt?: unknown, repairHome?: unknown }} body
 */
export function bootOptions({ diagnosticOperation, attempt, repairHome }) {
  return {
    attempt: typeof attempt === "string" && attempt.length <= 40 ? attempt : undefined,
    operation: typeof diagnosticOperation === "string" && /^[a-f0-9]{32}$/.test(diagnosticOperation) ? diagnosticOperation : undefined,
    repairHome: repairHome === true,
  };
}

/** The routes of the basic phone operations. A bad field is refused here, before the device. @param {import("./android-device.mjs").PhoneDevice} device */
export function createDeviceRoutes(device) {
  return {
    ...createScreenRoutes(device),
    "POST /boot": body => device.boot(bootOptions(body)),
    "POST /stop": () => device.stop(),
    "POST /key": async ({ key }) => {
      const name = String(key);
      if (name !== "home" && name !== "back") throw new HttpError(400, "bad key");
      await device.key(name);
      return { ok: true };
    },
    "POST /text": async ({ text }) => {
      try { await device.text(text); }
      catch (error) { throw error instanceof AdbError ? new HttpError(400, error.message) : error; }
      return { ok: true };
    },
  };
}

/**
 * Runs one parsed /adb request, through the replay cache when it has a key.
 * The replay key covers the uploaded bytes too, so a second push of a new file to the same path runs again.
 * @param {{ replay: { run: (key: string, args: string[], work: () => Promise<any>) => Promise<any> }, digest: (path: string) => Promise<string> }} deps
 */
export function createKeyedAdb({ replay, digest }) {
  return async (key, request, work) => {
    if (!key) return work();
    const replayArgs = request.paths.length ? [...request.args, ...await Promise.all(request.paths.map(digest))] : request.args;
    return replay.run(key, replayArgs, work);
  };
}
