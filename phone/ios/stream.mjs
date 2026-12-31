import { execFile, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { connect } from "node:net";
import { AUDIO, ScrcpyPackets, controlMessage } from "../runner/scrcpy-protocol.mjs";

// Keep the hub's validation and per-viewer pointer ranges. The simulator takes
// one finger, so another viewer cannot move or release an active touch.
export function iosControl(input, options) {
  controlMessage(input, options);
  return { ...input, pointer: input.pointer + (options?.pointerBase ?? 0) };
}

// USB HID keyboard page, US layout. Only numeric usages reach simhid, never
// user text. Each stroke releases its modifiers before the next viewer types.
const strokes = new Map();
for (const [first, plain, shifted] of [
  [4, "abcdefghijklmnopqrstuvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ"],
  [30, "1234567890", "!@#$%^&*()"],
  [44, " -=[]\\", " _+{}|"],
  [51, ";'`,./", ":\"~<>?"],
]) {
  for (const [i, char] of [...plain].entries()) {
    strokes.set(char, [first + i, false]);
    if (char !== shifted[i]) strokes.set(shifted[i], [first + i, true]);
  }
}
const navigation = new Map(Object.entries({
  Enter: 40, Escape: 41, Backspace: 42, Tab: 43, Home: 74, PageUp: 75,
  Delete: 76, End: 77, PageDown: 78, ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82,
}));
function stroke(code, shift) {
  const key = `key down ${code}\nkey up ${code}\n`;
  return shift ? `key down 225\n${key}key up 225\n` : key;
}

export function keyboardLines(input) {
  if (input.type === "text" || input.type === "paste") {
    if (input.text.length > 2000 || /[^ -~]/.test(input.text)) return "";
    return [...input.text].map(char => stroke(...strokes.get(char))).join("");
  }
  if (input.type !== "key" || input.action === "up") return "";
  const button = input.key === "volumeUp" ? "volup" : input.key === "volumeDown" ? "voldown" : null;
  if (button) return `button ${button} down\nbutton ${button} up\n`;
  const code = navigation.get(input.key);
  return code ? stroke(code, input.meta & 1) : "";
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
  const send = line => {
    if (!socket || socket.destroyed) {
      socket = connect(hid);
      socket.on("error", () => session.close());
    }
    socket.write(line);
  };
  const touch = touchWriter(send);
  // Swipe from the bottom and pause. A separate pointer keeps the gesture
  // from taking over a finger already on screen.
  let gesture;
  function switchApps() {
    if (gesture) return;
    const pointer = Symbol();
    const move = (action, y) => touch({ type: "touch", pointer, action, x: 50, y, width: 100, height: 100 });
    move("down", 99.7);
    let step = 0;
    gesture = setInterval(() => {
      move("move", 99 - ++step * 4);
      if (step === 11) {
        clearInterval(gesture);
        gesture = setTimeout(() => { move("up", 55); gesture = undefined; }, 350);
      }
    }, 18);
  }
  session.write = input => {
    if (input.type === "keyframe" && started) video.kill("SIGUSR1");
    else if (input.type === "key" && input.key === "recent" && !input.action) switchApps();
    else if (input.type === "key" && input.key === "home" && !input.action && !home) {
      const root = process.env.X86SIM_ROOT;
      home = execFile(join(root, "cli/x86sim"), ["home"], { cwd: root, timeout: 5000 }, error => {
        home = undefined;
        if (error) session.close();
      });
    } else if (input.type === "touch") touch(input);
    else {
      const lines = keyboardLines(input);
      if (lines) send(lines);
    }
  };
  Object.defineProperty(session, "writableLength", { get: () => socket?.writableLength ?? 0 });
  let audio;
  if (process.env.X86CODE_AUDIO === "1") {
    const packets = new ScrcpyPackets();
    audio = spawn("python3", ["-I", "ios/audio.py"], { stdio: ["ignore", "pipe", "inherit"] });
    audio.on("error", () => console.warn("iPhone audio unavailable"));
    audio.stdout.on("data", chunk => {
      try {
        for (const packet of packets.push(chunk)) {
          packet[0] |= AUDIO;
          session.emit("packet", packet);
        }
      } catch { audio.kill(); }
    });
  }
  session.close = () => {
    clearTimeout(gesture);
    socket?.end();
    audio?.kill();
    video.kill();
  };
  video.on("error", () => session.close());
  video.on("close", () => { session.close(); session.emit("close"); });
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
