// The simulator boots before the private runner starts. Screenshot and input
// stay available even when no viewer is connected and the encoder is idle.
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { readFile, glob } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import ws from "../runner/ws.cjs";
import { PORTS, RUNNER_VERSION } from "../runner/contracts.mjs";
import { createRunnerKey } from "../runner/runner-key.mjs";
import { createDirectServer } from "../runner/direct-server.mjs";
import { HttpError } from "../runner/screen-routes.mjs";
import { createHub } from "../runner/scrcpy-hub.mjs";
import { createIosScreenRoutes } from "./screen.mjs";
import { iosControl, openStream } from "./stream.mjs";

const root = process.env.X86SIM_ROOT;
const socket = join(process.cwd(), ".screen.sock");
const { value: hid } = await glob(join(root, "var/device*/data/simhid.sock")).next();
if (!hid) throw new Error("Simulator input unavailable");
const key = createRunnerKey({ file: ".runner-key" });
const scripts = (await readFile(".scripts-version", "utf8")).trim();
const capture = spawn("python3", ["-I", "ios/screenshot.py", "serve", socket], { stdio: "inherit" });
capture.on("exit", () => process.exit(1));
const hub = createHub({ open: () => openStream(hid), controlMessage: iosControl, capabilities: process.env.X86CODE_AUDIO === "1" ? ["iosKeys", "audioSwitch"] : ["iosKeys"] });
const attach = (client, _quality, options) => hub.attach(client, "auto", options);
let work = 0, last = Date.now(), stopping = false;
const ready = () => !stopping && existsSync(hid) && existsSync(socket) && existsSync(process.env.SIMFB_RING_LINUX);
const routes = {
  ...createIosScreenRoutes({ root, socket }),
  "POST /key": async ({ key }) => {
    if (key !== "home") throw new HttpError(400, "Unsupported key");
    await promisify(execFile)(join(root, "cli/x86sim"), ["home"], { cwd: root, timeout: 5000 });
    return { ok: true };
  },
  "POST /boot": async () => ({ booted: ready() }),
  "POST /direct/revoke": ({ userId, viewer }) => {
    if (userId !== undefined && !Number.isSafeInteger(userId)) throw new HttpError(400, "bad user");
    return { closed: direct.revoke(userId, { viewer: typeof viewer === "string" ? viewer : undefined }) };
  },
  "POST /stop": async () => {
    stopping = true;
    direct.revoke();
    hub.closeAll();
    try {
      await promisify(execFile)(join(root, "cli/x86sim"), ["stop"], { cwd: root, timeout: 15000 });
      return { stopped: true, booted: false, ok: true };
    } finally { setTimeout(() => capture.kill(), 500); }
  },
};

async function body(req) {
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw new HttpError(413, "Request too large");
    parts.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(parts).toString() || "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* malformed request */ }
  throw new HttpError(400, "Invalid request");
}

const server = createServer(async (req, res) => {
  const send = (status, data) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(data));
  };
  const route = req.method + " " + req.url.split("?")[0];
  if (route === "GET /health") {
    const booted = ready();
    return send(200, { ok: true, platform: "ios", version: RUNNER_VERSION, key: await key.fingerprint(), scripts,
      capabilities: ["sharedStream", "directStream", "agentStream", "directCall"], booted,
      device: { state: booted ? "ready" : stopping ? "stopping" : "booting" },
      busy: { viewers: hub.viewers(), links: 0, work, idle_ms: Date.now() - last } });
  }
  if (!await key.allows(req.headers["x-phone-secret"])) return send(401, { error: "unauthorized" });
  if (!Object.hasOwn(routes, route)) return send(404, { error: "Unsupported on iOS" });
  work++;
  last = Date.now();
  try {
    const result = await routes[route](req.method === "POST" ? await body(req) : {});
    if (result.png) {
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
      return res.end(result.png);
    }
    send(200, result);
  } catch (error) {
    if (error instanceof HttpError) send(error.status, { error: error.message });
    else send(500, { error: "Phone operation failed" });
  } finally { work--; }
});

const streams = new ws.WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
server.on("upgrade", async (req, client, head) => {
  client.on("error", () => {});
  if (!await key.allows(req.headers["x-phone-secret"])) return client.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
  let url;
  try { url = new URL(req.url, "http://localhost"); }
  catch { return client.destroy(); }
  if (url.pathname !== "/stream") return client.destroy();
  streams.handleUpgrade(req, client, head, viewer => attach(viewer, "auto", { audio: url.searchParams.get("audio") === "1", control: url.searchParams.get("control") !== "0" }));
});
server.listen(PORTS.RUNNER, "127.0.0.1");
const direct = createDirectServer({ ws, keyFile: ".direct-key", attach,
  call: { port: () => PORTS.RUNNER, secret: () => key.value() } });
void direct.start();
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  hub.closeAll();
  capture.kill();
});
