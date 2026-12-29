// TalkBack for agents (docs/talkback-plan.md). TalkBack ignores touches that `input` injects,
// so gestures go to the emulator console as `event send` multitouch lines, like real touches.
// The runner builds every console line from numbers it checked. Agent text never reaches the console.
import { connect } from "node:net";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { PORTS, TALKBACK_ACTIONS } from "./contracts.mjs";

export const TALKBACK_SERVICE = "com.google.android.marvin.talkback/com.google.android.marvin.talkback.TalkBackService";
export const TOUCH_MAX = 32767;
export const ACTIONS = TALKBACK_ACTIONS;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Pure: screen pixels to the touch range. */
export function toTouch(px, size) {
  return Math.max(0, Math.min(TOUCH_MAX, Math.round(px * TOUCH_MAX / Math.max(1, size - 1))));
}

/** Pure: one console line for the given fingers. A finger is {slot, id, x, y} or {slot, up: true}. */
export function frame(fingers, { down = false, up = false } = {}) {
  const events = [];
  for (const finger of fingers) {
    events.push(`EV_ABS:ABS_MT_SLOT:${finger.slot}`);
    if (finger.up) { events.push("EV_ABS:ABS_MT_TRACKING_ID:-1"); continue; }
    if (finger.id !== undefined) events.push(`EV_ABS:ABS_MT_TRACKING_ID:${finger.id}`);
    events.push(`EV_ABS:ABS_MT_POSITION_X:${finger.x}`, `EV_ABS:ABS_MT_POSITION_Y:${finger.y}`, "EV_ABS:ABS_MT_PRESSURE:50");
  }
  if (down) events.push("EV_KEY:BTN_TOUCH:1");
  if (up) events.push("EV_KEY:BTN_TOUCH:0");
  events.push("EV_SYN:0:0");
  return `event send ${events.join(" ")}`;
}

/**
 * Pure: a gesture as steps of {line, wait} (wait in ms after the line). Points are touch units.
 * `paths` holds one list of points per finger; all fingers move together.
 */
export function stroke(paths, { ms = 150, hold = 0, ids = paths.map((_, i) => 100 + i) } = {}) {
  const moves = Math.max(...paths.map(p => p.length));
  const gap = Math.max(5, Math.round(ms / Math.max(1, moves - 1)));
  const at = (path, i) => path[Math.min(i, path.length - 1)];
  const steps = [{ line: frame(paths.map((path, slot) => ({ slot, id: ids[slot], ...at(path, 0) })), { down: true }), wait: moves > 1 ? gap : hold }];
  for (let i = 1; i < moves; i++) steps.push({ line: frame(paths.map((path, slot) => ({ slot, ...at(path, i) }))), wait: i === moves - 1 ? hold : gap });
  steps.push({ line: frame(paths.map((_, slot) => ({ slot, up: true })), { up: true }), wait: 0 });
  return steps;
}

/** Pure: points from a to b, `count` of them. */
export function line(a, b, count = 8) {
  return Array.from({ length: count }, (_, i) => ({ x: Math.round(a.x + (b.x - a.x) * i / (count - 1)), y: Math.round(a.y + (b.y - a.y) * i / (count - 1)) }));
}

/** Pure: the console steps for one action on a screen of `width` x `height` pixels. */
export function gesture(action, { width, height }, point) {
  const p = (fx, fy) => ({ x: toTouch(width * fx, width), y: toTouch(height * fy, height) });
  const swipe = (from, to) => stroke([line(from, to)], { ms: 150 });
  const tap = (at, hold = 0) => stroke([[at]], { hold: hold || 40 });
  switch (action) {
    case "next": return swipe(p(0.2, 0.5), p(0.8, 0.5));
    case "previous": return swipe(p(0.8, 0.5), p(0.2, 0.5));
    case "activate": return [...tap(p(0.5, 0.5)).map((s, i, all) => i === all.length - 1 ? { ...s, wait: 100 } : s), ...tap(p(0.5, 0.5))];
    case "long_press": return [...tap(p(0.5, 0.5)).map((s, i, all) => i === all.length - 1 ? { ...s, wait: 100 } : s), ...tap(p(0.5, 0.5), 1200)];
    case "scroll_forward": return stroke([line(p(0.4, 0.7), p(0.4, 0.3)), line(p(0.6, 0.7), p(0.6, 0.3))], { ms: 200 });
    case "scroll_back": return stroke([line(p(0.4, 0.3), p(0.4, 0.7)), line(p(0.6, 0.3), p(0.6, 0.7))], { ms: 200 });
    case "back": return stroke([[...line(p(0.5, 0.3), p(0.5, 0.6), 5), ...line(p(0.5, 0.6), p(0.2, 0.6), 5).slice(1)]], { ms: 250 });
    case "home": return stroke([[...line(p(0.5, 0.7), p(0.5, 0.4), 5), ...line(p(0.5, 0.4), p(0.2, 0.4), 5).slice(1)]], { ms: 250 });
    case "focus": return tap({ x: toTouch(point.x, width), y: toTouch(point.y, height) });
    default: return [];
  }
}

/**
 * The emulator console, kept open. Reopened after an error or a new boot.
 * @param {{ port?: number, tokenFile?: string }} [options]
 */
export function createConsole({ port = PORTS.EMULATOR_CONSOLE, tokenFile = join(homedir(), ".emulator_console_auth_token") } = {}) {
  let socket, buffer = "", waiters = [], opening;
  const take = () => {
    // Each command ends with "OK" or "KO: ..." on its own line.
    const match = /(?:^|\n)(OK|KO:[^\n]*)\r?\n/.exec(buffer);
    if (!match || !waiters.length) return;
    buffer = buffer.slice(match.index + match[0].length);
    const { resolve, reject } = waiters.shift();
    if (match[1] === "OK") resolve(); else reject(new Error(`console: ${match[1]}`));
    take();
  };
  const close = () => { socket?.destroy(); socket = undefined; opening = undefined; buffer = ""; for (const w of waiters.splice(0)) w.reject(new Error("console closed")); };
  const command = text => new Promise((resolve, reject) => {
    waiters.push({ resolve, reject });
    socket.write(`${text}\n`);
  });
  async function open() {
    const token = (await readFile(tokenFile, "utf8")).trim();
    socket = connect(port, "127.0.0.1");
    socket.setEncoding("utf8");
    socket.on("data", data => { buffer += data; take(); });
    socket.on("error", close);
    socket.on("close", close);
    await new Promise((resolve, reject) => { waiters.push({ resolve, reject }); });
    await command(`auth ${token}`);
  }
  return {
    async send(text) {
      if (!socket) await (opening ??= open().catch(error => { close(); throw error; }));
      return command(text);
    },
    close,
  };
}

/**
 * Pure: the text TalkBack sends to speech, from one verbose log line. Undefined for other lines.
 * TalkBack's log tag is "talkback: TalkBackFeedbackProvider" (a space inside), so the reader filters by pid, not tag.
 */
export function spokenText(logLine) {
  const match = /TalkBackFeedbackProvider(?:\(\s*\d+\))?:\s+TYPE_[A-Z_]+:\s+ttsOutput=\s?(.*?)\s{2,}queueMode=/.exec(logLine);
  const text = match?.[1].trim();
  return text ? text : undefined;
}

export const TALKBACK_PREFS = "/data/user_de/0/com.google.android.marvin.talkback/shared_prefs/com.google.android.marvin.talkback_preferences.xml";
export const TALKBACK_PACKAGE = TALKBACK_SERVICE.split("/")[0];
const PACKAGE = TALKBACK_PACKAGE;
/** The Piper voice (sherpa-onnx, phone/scripts/setup.sh). Installed on the first TalkBack on, not at boot. */
export const PIPER_PACKAGE = "com.k2fsa.sherpa.onnx.tts.engine";
/** eSpeak NG, the fallback voice when Piper is missing, failed or still installs. */
export const ESPEAK_PACKAGE = "com.reecedunn.espeak";
export const ENABLE_SCRIPT = `settings put secure enabled_accessibility_services ${TALKBACK_SERVICE}; settings put secure accessibility_enabled 1`;
export const DISABLE_SCRIPT = "settings put secure enabled_accessibility_services ''; settings put secure accessibility_enabled 0";
// Android restores the .bak over our edit if a preferences write was interrupted.
const level = '<string name="pref_log_level">2</string>';
const logging = `! su 0 test -e ${TALKBACK_PREFS}.bak && su 0 grep -Fq '${level}' ${TALKBACK_PREFS} 2>/dev/null`;
/** Keep a blank line for a missing pid so the log flag cannot be mistaken for one. */
export const STATE_SCRIPT = `settings get secure enabled_accessibility_services; settings get secure tts_default_synth; settings get secure tts_default_rate; echo "$(pidof ${PACKAGE})"; if [ "$waiting" != 1 ] && ${logging}; then echo 1; else echo 0; fi`;

/** Pure: the STATE_SCRIPT output. */
export function readState(out) {
  const [services = "", engine = "", percent = "", pid = "", logged] = out.split("\n").map(s => s.trim());
  const on = services.split(":").includes(TALKBACK_SERVICE);
  const running = /^\d+$/.test(pid);
  return { on, speech_text: on && running && logged === "1", engine: engine && engine !== "null" ? engine : null,
    rate: /^\d+$/.test(percent) ? Number(percent) / 100 : 1, pid: running ? pid : undefined };
}

/** Pure: the device time (ms) of a `logcat -v epoch` line, or undefined. */
export function logTime(logLine) {
  const match = /^\s*(\d{9,}\.\d{3})\s/.exec(logLine);
  return match ? Math.round(Number(match[1]) * 1000) : undefined;
}

/**
 * Shell script for `on`. TalkBack logs what it says only at the verbose log level, a developer
 * setting in its own preferences. Root (`su`, userdebug image) writes it once; it stays in user data.
 * The Piper voice becomes the speech engine when installed, else eSpeak NG (phone/scripts/setup.sh).
 */
export function onScript(retry = false, budgetSeconds = 22) {
  const enable = ENABLE_SCRIPT, disable = DISABLE_SCRIPT;
  // Check again after force-stop. If it interrupted a write, let Android recover the backup on restart.
  const complete = `! su 0 test -e $F.bak && su 0 grep -q '<map>' $F 2>/dev/null && su 0 grep -q '</map>' $F 2>/dev/null`;
  return [
    `F=${TALKBACK_PREFS}; deadline=$((SECONDS + ${budgetSeconds})); waiting=${retry ? 1 : 0}`,
    ...(retry ? [disable] : []),
    `pm grant ${PACKAGE} android.permission.POST_NOTIFICATIONS 2>/dev/null`,
    `if pm path ${PIPER_PACKAGE} >/dev/null 2>&1; then settings put secure tts_default_synth ${PIPER_PACKAGE}; elif pm path ${ESPEAK_PACKAGE} >/dev/null 2>&1; then settings put secure tts_default_synth ${ESPEAK_PACKAGE}; fi`,
    `if ! ( ${logging} ); then waiting=1; ${enable};`
      + ` for i in $(seq 1 ${retry ? 4 : 24}); do [ "$SECONDS" -ge "$deadline" ] && break; ${complete} && break; sleep 0.5; done;`
      + ` ${disable}; am force-stop ${PACKAGE};`
      + ` if ${complete} && ! su 0 grep -q pref_log_level $F; then`
      + ` su 0 sed -i 's#<map>#<map>${level}#' $F; su 0 chown $(su 0 stat -c %u:%g $F) $F; fi;`
      + ` am force-stop ${PACKAGE}; fi`,
    'since=$(date +%s.%3N)',
    enable,
    "sleep 1",
    // The PID can survive off/on. Only a new gesture-ready event belongs to this attempt.
    // Filter on Android so no log text crosses adb. An interrupted write can still be restored here.
    `while [ "$waiting" = 1 ] && [ "$SECONDS" -lt "$deadline" ]; do`
      + ` settings get secure enabled_accessibility_services | grep -Fq '${TALKBACK_SERVICE}' || break;`
      + ` pid=$(pidof ${PACKAGE});`
      + ` if [ -n "$pid" ] && logcat -d -b main --pid="$pid" -T "$since" | grep -q 'TalkBackService: Enabling service gesture detection';`
      + ` then waiting=0; break; fi;`
      + ` sleep 0.25; done`,
    STATE_SCRIPT,
  ].join("; ");
}

/** Run console steps with their timing. */
export async function play(consoleLink, steps) {
  for (const step of steps) {
    await consoleLink.send(step.line);
    if (step.wait) await sleep(step.wait);
  }
}
