// @ts-check
import { execFile } from "node:child_process";
import { get } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { createScreenRoutes, HttpError } from "../runner/screen-routes.mjs";

const run = promisify(execFile);
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const MAX_BYTES = 32 * 1024 * 1024;

/**
 * Screen operations for a running x86sim device. The caller supplies trusted local
 * paths at startup. No request can choose the executable or the capture socket.
 * @param {{ root: string, socket: string, input?: (args: string[]) => Promise<void> }} options
 */
export function createIosScreenRoutes({ root, socket, input = simulatorInput(root) }) {
  return createScreenRoutes({
    screenshot: () => capture(socket),
    tap: (x, y) => input(["tap", String(x), String(y)]),
    swipe: (...values) => input(["swipe", ...values.map(String)]),
  });
}

/** @param {string} root */
function simulatorInput(root) {
  /** @param {string[]} args */
  return async args => {
    try {
      await run(join(root, "cli", "x86sim"), args, { cwd: root, timeout: 15000 });
    } catch {
      // Never retry input. A timed-out gesture might already have run.
      throw new HttpError(502, "iOS simulator input failed");
    }
  };
}

/** @param {string} socketPath @returns {Promise<Buffer>} */
function capture(socketPath) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new HttpError(503, "iOS screen unavailable"));
    const request = get({ socketPath, path: "/screen.png", agent: false }, response => {
      const size = Number(response.headers["content-length"]);
      if (response.statusCode !== 200 || !Number.isSafeInteger(size) || size < PNG.length || size > MAX_BYTES) {
        response.destroy();
        return fail();
      }
      /** @type {Buffer[]} */
      const chunks = [];
      response.on("error", fail);
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        const png = Buffer.concat(chunks);
        if (png.length !== size || !png.subarray(0, PNG.length).equals(PNG)) return fail();
        resolve(png);
      });
    });
    request.on("error", fail);
    request.setTimeout(5000, () => request.destroy(new Error("iOS capture timeout")));
  });
}
