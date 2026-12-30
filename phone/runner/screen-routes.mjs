// @ts-check
export class HttpError extends Error {
  /** ran (adb errors only): false = adb did not start, true = it ran, "unknown" = it may have run. */
  /** @param {number} status @param {string} message @param {boolean | "unknown"} [ran] */
  constructor(status, message, ran) { super(message); this.status = status; if (ran !== undefined) this.ran = ran; }
}

/** @param {unknown} value */
function int(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 10000) throw new HttpError(400, "bad number");
  return n;
}

/**
 * Pixel coordinates and milliseconds on both platforms. The device owns capture and input.
 * @typedef {{ screenshot: () => Promise<Buffer>, tap: (x: number, y: number) => Promise<void>,
 *   swipe: (x1: number, y1: number, x2: number, y2: number, ms: number) => Promise<void> }} Screen
 */

/** @param {Screen} device */
export function createScreenRoutes(device) {
  return {
    "GET /screenshot": async () => ({ png: await device.screenshot() }),
    /** @param {{ x: unknown, y: unknown }} body */
    "POST /tap": async ({ x, y }) => {
      await device.tap(int(x), int(y));
      return { ok: true };
    },
    /** @param {{ x1: unknown, y1: unknown, x2: unknown, y2: unknown, ms?: unknown }} body */
    "POST /swipe": async ({ x1, y1, x2, y2, ms = 300 }) => {
      await device.swipe(int(x1), int(y1), int(x2), int(y2), int(ms));
      return { ok: true };
    },
  };
}
