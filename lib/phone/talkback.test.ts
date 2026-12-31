import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TALKBACK_ACTIONS, talkbackRatePercent } from "../../phone/runner/contracts.mjs";
import { TALKBACK_PREFS, TALKBACK_SERVICE, TOUCH_MAX, createConsole, frame, gesture, logTime, onScript, readState, spokenText, toTouch } from "../../phone/runner/talkback.mjs";

const SCREEN = { width: 720, height: 1440 };
/** The [x, y] of each line that places finger `slot`, in touch units. */
type Step = { line: string; wait: number };
const points = (steps: Step[], slot = 0): number[][] => steps.flatMap(({ line }) => {
  const parts = line.split(" ");
  const at = parts.indexOf(`EV_ABS:ABS_MT_SLOT:${slot}`);
  if (at < 0) return [];
  const x = parts.slice(at).find(p => p.startsWith("EV_ABS:ABS_MT_POSITION_X:"));
  const y = parts.slice(at).find(p => p.startsWith("EV_ABS:ABS_MT_POSITION_Y:"));
  return x && y ? [[Number(x.split(":")[2]), Number(y.split(":")[2])]] : [];
});

test("toTouch maps the screen edges to the touch range and clamps", () => {
  assert.equal(toTouch(0, 720), 0);
  assert.equal(toTouch(719, 720), TOUCH_MAX);
  assert.equal(toTouch(9999, 720), TOUCH_MAX);
  assert.equal(toTouch(-5, 720), 0);
});

test("every line is one event send with numbers only, and ends with a sync", () => {
  for (const action of TALKBACK_ACTIONS) {
    for (const { line } of gesture(action, SCREEN, { x: 100, y: 200 })) {
      assert.match(line, /^event send( EV_(?:ABS|KEY|SYN):[A-Z_0-9]+:-?\d+)+$/, line);
      assert.ok(line.endsWith(" EV_SYN:0:0"));
    }
  }
  assert.equal(frame([{ slot: 1, up: true }], { up: true }), "event send EV_ABS:ABS_MT_SLOT:1 EV_ABS:ABS_MT_TRACKING_ID:-1 EV_KEY:BTN_TOUCH:0 EV_SYN:0:0");
});

test("next swipes right and previous swipes left, in about 150 ms, then lift the finger", () => {
  const next = gesture("next", SCREEN);
  const xs = points(next).map(([x]) => x);
  assert.ok(xs.at(-1)! > xs[0]! && xs.length >= 6);
  const back = points(gesture("previous", SCREEN));
  assert.ok(back.at(-1)![0]! < back[0]![0]!);
  const time = next.reduce((sum, step) => sum + step.wait, 0);
  assert.ok(time >= 100 && time <= 300, `swipe takes ${time} ms`);
  assert.match(next.at(-1)!.line, /TRACKING_ID:-1 .*BTN_TOUCH:0/);
});

test("activate is two taps 100 ms apart; long_press holds the second; scroll uses two fingers", () => {
  const taps = gesture("activate", SCREEN);
  assert.equal(taps.filter(s => s.line.includes("BTN_TOUCH:1")).length, 2);
  assert.ok(taps.some(s => s.wait === 100));
  assert.ok(gesture("long_press", SCREEN).some(s => s.wait >= 1000));
  const scroll = gesture("scroll_forward", SCREEN);
  assert.ok(points(scroll, 1).length > 1, "a second finger moves");
  assert.ok(points(scroll, 0).at(-1)![1]! < points(scroll, 0)[0]![1]!, "forward moves up");
});

test("focus taps the given screen point; status, on and off send no touch", () => {
  assert.deepEqual(points(gesture("focus", SCREEN, { x: 360, y: 720 })), [[toTouch(360, 720), toTouch(720, 1440)]]);
  for (const action of ["status", "on", "off"]) assert.deepEqual(gesture(action, SCREEN), []);
});

test("spokenText reads TalkBack's speech line in both log formats and nothing else", () => {
  const line = "TalkBackFeedbackProvider:  TYPE_VIEW_ACCESSIBILITY_FOCUSED:  ttsOutput= Sign in. Button    queueMode=9  ttsAddToHistory";
  assert.equal(spokenText(`V/talkback: ${line.replace(":", "( 5932):")}`), "Sign in. Button");
  assert.equal(spokenText(`12-05 18:16:24.970  5932  5932 V talkback: ${line}`), "Sign in. Button");
  assert.equal(spokenText("V/talkback: TalkBackFeedbackProvider( 1):  TYPE_WINDOW_CONTENT_CHANGED:  ttsOutput=     queueMode=0"), undefined);
  assert.equal(spokenText("V/talkback: TalkBackFeedbackProvider( 1):  EVENT_SPEAK_HINT:  ttsOutput= Double-tap to activate    queueMode=0"), undefined);
  assert.equal(spokenText("I/ActivityManager( 1): ttsOutput= x    queueMode=0"), undefined);
});

test("the on script prefers Piper and falls back to eSpeak", () => {
  // Piper is the engine when installed; eSpeak is the fallback.
  assert.ok(onScript().indexOf("com.k2fsa.sherpa.onnx.tts.engine") < onScript().indexOf("com.reecedunn.espeak"));
});

test("the console client sends auth once, waits for each OK, and fails on KO", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tb-"));
  const tokenFile = join(dir, "token");
  await writeFile(tokenFile, "secret\n");
  const got: string[] = [];
  const server = createServer(socket => {
    socket.write("Android Console: Authentication required\r\nOK\r\n");
    socket.setEncoding("utf8").on("data", (data: string) => {
      for (const line of data.split("\n").filter(Boolean)) {
        got.push(line);
        socket.write(line.includes("bad") ? "KO: invalid event code\r\n" : "OK\r\n");
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const link = createConsole({ port: (server.address() as { port: number }).port, tokenFile });
  try {
    await link.send("event send EV_SYN:0:0");
    await link.send("event send EV_SYN:0:0");
    await assert.rejects(link.send("event send bad"), /KO: invalid event code/);
    assert.deepEqual(got, ["auth secret", "event send EV_SYN:0:0", "event send EV_SYN:0:0", "event send bad"]);
  } finally { link.close(); server.close(); }
});

test("rate takes a number from 0.5 to 4 and gives Android's percent", () => {
  assert.equal(talkbackRatePercent(1), 100);
  assert.equal(talkbackRatePercent(1.256), 126);
  assert.equal(talkbackRatePercent(0.5), 50);
  assert.equal(talkbackRatePercent(4), 400);
  for (const bad of [0.49, 4.01, "2", null, undefined, Number.NaN, Infinity]) assert.equal(talkbackRatePercent(bad), undefined, String(bad));
});

test("a logcat -v epoch line gives its device time and its spoken text", () => {
  const line = "1796529291.123  4321  4350 V talkback: TalkBackFeedbackProvider:  TYPE_VIEW_ACCESSIBILITY_FOCUSED:  ttsOutput= Google search    queueMode=9  ttsAddToHistory";
  assert.equal(logTime(line), 1796529291123);
  assert.equal(spokenText(line), "Google search");
  assert.equal(logTime("V/talkback: no time"), undefined);
});

test("the state read gives on, engine, rate and pid, and a missing pid is undefined", () => {
  assert.deepEqual(readState(`${TALKBACK_SERVICE}\ncom.k2fsa.sherpa.onnx.tts.engine\n150\n4321\n1\n`),
    { on: true, speech_text: true, engine: "com.k2fsa.sherpa.onnx.tts.engine", rate: 1.5, pid: "4321" });
  assert.deepEqual(readState("null\nnull\nnull\n\n"), { on: false, speech_text: false, engine: null, rate: 1, pid: undefined });
});

const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
test("the on script checks the XML after Android restores a backup", {
  skip: process.platform === "win32" && !existsSync(bash), timeout: 15_000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), "tb-prefs-"));
  try {
    await writeFile(join(dir, "prefs.xml"), '<map><string name="keep">value</string></map>');
    // Simulate a write interrupted by force-stop. Android restores the backup during the restart.
    const script = `
      pm() { :; }
      settings() { if [ "$1" = get ]; then echo "${TALKBACK_SERVICE}"; fi; }
      logcat() { echo "TalkBackService: Enabling service gesture detection"; }
      pidof() { echo 4321; }
      su() { shift; if [ "$1" != chown ]; then "$@"; fi; }
      am() { if [ ! -e stopped ]; then touch stopped; cp prefs.xml prefs.xml.bak; fi; }
      sleep() { if [ "$1" = 1 ] && [ -f prefs.xml.bak ]; then mv prefs.xml.bak prefs.xml; fi; }
      ${onScript().replaceAll(TALKBACK_PREFS, "prefs.xml")}
      ${onScript(true).replaceAll(TALKBACK_PREFS, "prefs.xml")}
      grep -q 'name="keep"' prefs.xml
    `;
    const lines = execFileSync(bash, ["-c", script], { cwd: dir, encoding: "utf8" }).trim().split("\n");
    assert.equal(readState(lines.slice(0, 5).join("\n")).speech_text, false);
    assert.equal(readState(lines.slice(5).join("\n")).speech_text, true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("TalkBack retries a lost log setting once and reports when speech stays unavailable", async () => {
  const { createTalkback } = await import("../../phone/runner/talkback-route.mjs");
  const enabled = TALKBACK_SERVICE;
  const missing = `${enabled}\nengine\n100\n4321\n0`;
  const ready = `${enabled}\nengine\n100\n4321\n1`;
  for (const [first, second, expected] of [
    [missing, ready, true],
    [missing, missing, false],
    ["null\nengine\n100\n4321\n1", ready, true],
    [`${enabled}\nengine\n100\n\n1`, ready, true],
    [ready, ready, true],
  ] as const) {
    let attempts = 0;
    const adb = async (args: string[]) => {
      if (args[1].startsWith("pm path")) return "yes";
      if (args[1].startsWith("pm list packages")) return "package:android\npackage:com.google.android.marvin.talkback\n";
      if (args[1].startsWith("date")) return "1";
      if (attempts === 2) return ready; // A PID and level can appear after startup timed out.
      return ++attempts === 1 ? first : second;
    };
    const talkback = createTalkback({ adb, adbPath: process.execPath, espeakApk: undefined, piperApk: undefined, screenChanged: () => {} });
    try {
      const reply = await talkback.run({ action: "on" });
      assert.equal(attempts, first === ready ? 1 : 2);
      assert.equal(reply.on, true);
      assert.equal(reply.speech_text, expected);
      if (expected) assert.equal(reply.hint, undefined);
      else {
        assert.match(reply.hint, /off.*on/);
        assert.equal((await talkback.run({ action: "status" })).speech_text, false);
      }
    } finally { talkback.reset(); }
  }
});

test("a failed Piper install is tried once per runner; the next on goes straight to eSpeak", async () => {
  const { createTalkback } = await import("../../phone/runner/talkback-route.mjs");
  // Real temp files, so existsSync passes.
  const dir = await mkdtemp(join(tmpdir(), "talkback-apk-"));
  const PIPER = join(dir, "piper.apk"), ESPEAK = join(dir, "espeak.apk");
  await writeFile(PIPER, "");
  await writeFile(ESPEAK, "");
  const installs: string[] = [];
  const adb = async (args: string[]) => {
    if (args[0] === "install") {
      installs.push(args[2]);
      if (args[2] === PIPER) throw new Error("INSTALL_FAILED");
      return "Success";
    }
    if (args[1]?.includes("pm list packages")) return "package:android\npackage:com.google.android.marvin.talkback\n";
    if (args[1]?.includes("pm path")) return "no";
    return "level=1\nengine=com.reecedunn.espeak\npid=";
  };
  const talkback = createTalkback({ adb, adbPath: "adb", espeakApk: ESPEAK, piperApk: PIPER, screenChanged: () => {} });
  const first = await talkback.run({ action: "on" }) as { voice: { piper: string } };
  assert.equal(first.voice.piper, "failed");
  assert.deepEqual(installs, [PIPER, ESPEAK]);
  await talkback.run({ action: "on" });
  assert.deepEqual(installs, [PIPER, ESPEAK, ESPEAK], "Piper is not installed again; eSpeak is (the fake never reports it installed)");
});

test("a phone without TalkBack says so, and installs no voice", async () => {
  const { createTalkback } = await import("../../phone/runner/talkback-route.mjs");
  const calls: string[][] = [];
  const adb = async (args: string[]) => { calls.push(args); return "package:android\n"; };
  const talkback = createTalkback({ adb, adbPath: "adb", espeakApk: "e.apk", piperApk: "p.apk", screenChanged: () => {} });
  await assert.rejects(talkback.run({ action: "on" }), (error: { status?: number; message: string }) => error.status === 501 && /no TalkBack/.test(error.message));
  assert.equal(calls.length, 1);
});

test("a broken package manager is retryable, not a missing TalkBack package", async () => {
  const { createTalkback } = await import("../../phone/runner/talkback-route.mjs");
  for (const reply of ["", "Error: service unavailable", new Error("adb failed")]) {
    const adb = async () => { if (reply instanceof Error) throw reply; return reply; };
    const talkback = createTalkback({ adb, adbPath: "adb", espeakApk: "e.apk", piperApk: "p.apk", screenChanged: () => {} });
    await assert.rejects(talkback.run({ action: "on" }), { status: 503 });
  }
});
