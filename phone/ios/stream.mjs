import { execFile, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { connect } from "node:net";
import { ScrcpyPackets, controlMessage } from "../runner/scrcpy-protocol.mjs";

// Keep the hub's validation and per-viewer pointer ranges. The simulator takes
// one finger, so another viewer cannot move or release an active touch.
export function iosControl(input, options) {
  controlMessage(input, options);
  return { ...input, pointer: input.pointer + (options?.pointerBase ?? 0) };
}

export function touchWriter(send) {
  let owner;
  return ({ type, pointer, action, x, y, width, height }) => {
    if (type !== "touch") return;
    if (action === "down" && owner === undefined) owner = pointer;
    if (owner !== pointer) return;
    const phase = action === "cancel" ? "up" : action;
    send(`touch ${phase} ${(x / width).toFixed(6)} ${(y / height).toFixed(6)}\n`);
    if (phase === "up") owner = undefined;
  };
}

export async function openStream(hid) {
  const session = new EventEmitter();
  const video = spawn("python3", ["-I", "ios/video.py"], { stdio: ["ignore", "pipe", "inherit"] });
  const parser = new ScrcpyPackets();
  let socket, home, started = false;
  const touch = touchWriter(line => {
    if (!socket || socket.destroyed) {
      socket = connect(hid);
      socket.on("error", () => session.close());
    }
    socket.write(line);
  });
  session.write = input => {
    if (input.type === "keyframe" && started) video.kill("SIGUSR1");
    else if (input.type === "key" && input.key === "home" && !input.action && !home) {
      const root = process.env.X86SIM_ROOT;
      home = execFile(join(root, "cli/x86sim"), ["home"], { cwd: root, timeout: 5000 }, error => {
        home = undefined;
        if (error) session.close();
      });
    } else touch(input);
  };
  Object.defineProperty(session, "writableLength", { get: () => socket?.writableLength ?? 0 });
  session.close = () => { socket?.end(); video.kill(); };
  video.on("error", () => session.emit("close"));
  video.on("close", () => session.emit("close"));
  session.start = () => video.stdout.on("data", chunk => {
    try {
      for (const packet of parser.push(chunk)) {
        started = true;
        session.emit("packet", packet);
      }
    } catch { session.close(); }
  });
  return session;
}
