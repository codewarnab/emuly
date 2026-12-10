import { test } from "node:test";
import assert from "node:assert/strict";
import { adbCommandLabel, adbEventMeta, parseAdbAction, parseWmSize, setsDisplaySize } from "./agent-action.ts";

test("taps parse with or without a shell prefix and round fractional coordinates; bad coordinates are refused", () => {
  assert.deepEqual(parseAdbAction(["shell", "input", "tap", "540", "1200"]), { type: "tap", x: 540, y: 1200 });
  assert.deepEqual(parseAdbAction(["input", "tap", "10.4", "20.6"]), { type: "tap", x: 10, y: 21 });
  assert.equal(parseAdbAction(["shell", "input", "tap", "540"]), null);
  assert.equal(parseAdbAction(["shell", "input", "tap", "540", "1200", "3"]), null);
  // Coordinates must be finite non-negative numbers.
  assert.equal(parseAdbAction(["input", "tap", "-5", "10"]), null);
  assert.equal(parseAdbAction(["input", "tap", "abc", "10"]), null);
  assert.equal(parseAdbAction(["input", "tap", "", "10"]), null);
  assert.equal(parseAdbAction(["input", "tap", "Infinity", "10"]), null);
  assert.equal(parseAdbAction(["input", "tap", "1e3", "10"]), null);
});

test("swipes parse both endpoints and ignore the optional duration", () => {
  assert.deepEqual(parseAdbAction(["shell", "input", "swipe", "900", "1800", "120", "600"]),
    { type: "swipe", from: { x: 900, y: 1800 }, to: { x: 120, y: 600 } });
  assert.deepEqual(parseAdbAction(["input", "swipe", "900", "1800", "120", "600", "300"]),
    { type: "swipe", from: { x: 900, y: 1800 }, to: { x: 120, y: 600 } });
  assert.equal(parseAdbAction(["input", "swipe", "900", "1800", "120"]), null);
  assert.equal(parseAdbAction(["input", "swipe", "900", "1800", "120", "bad"]), null);
});

test("key events map to navigation intents and everything else stays opaque", () => {
  for (const [token, key] of [["4", "back"], ["KEYCODE_BACK", "back"], ["3", "home"], ["KEYCODE_HOME", "home"],
    ["187", "recent"], ["KEYCODE_APP_SWITCH", "recent"]] as const)
    assert.deepEqual(parseAdbAction(["shell", "input", "keyevent", token]), { type: "key", key });
  assert.deepEqual(parseAdbAction(["shell", "input", "keyevent", "KEYCODE_ENTER"]), { type: "key", key: "other" });
  assert.equal(parseAdbAction(["shell", "input", "keyevent"]), null);
});

test("typed text is reported as a bare action and never retains its payload", () => {
  const action = parseAdbAction(["shell", "input", "text", "hello%sworld", "secret"]);
  assert.deepEqual(action, { type: "text" });
  assert.equal(action !== null && "text" in action, false);
  assert.equal(JSON.stringify(action).includes("secret"), false);
  assert.equal(parseAdbAction(["shell", "input", "text"]), null);
  const meta = adbEventMeta(["shell", "input", "text", "hello%sworld"], 0)!;
  assert.deepEqual(JSON.parse(meta), { action: { type: "text" } });
  assert.equal(meta.includes("hello"), false, "event meta never stores typed text");
});

test("a single joined shell string is split on whitespace", () => {
  assert.deepEqual(parseAdbAction(["shell", "input tap 1 2"]), { type: "tap", x: 1, y: 2 });
  assert.deepEqual(parseAdbAction(["shell input swipe 1 2 3 4"]),
    { type: "swipe", from: { x: 1, y: 2 }, to: { x: 3, y: 4 } });
  assert.deepEqual(parseAdbAction(["shell", "input keyevent KEYCODE_HOME"]), { type: "key", key: "home" });
});

test("installs and screenshots become labelled commands", () => {
  assert.deepEqual(parseAdbAction(["install", "-r", "@file0"]), { type: "command", label: "Installing app" });
  assert.deepEqual(parseAdbAction(["install-multiple", "-r", "@file0", "@file1"]), { type: "command", label: "Installing app" });
  assert.deepEqual(parseAdbAction(["shell", "screencap"]), { type: "command", label: "Taking screenshot" });
  assert.deepEqual(parseAdbAction(["exec-out", "screencap", "-p"]), { type: "command", label: "Taking screenshot" });
});

test("event meta keeps the action only on success, with the agent key and note", () => {
  const tap = ["shell", "input", "tap", "540", "1200"];
  const battery = ["shell", "dumpsys", "battery"];
  const cases: [string[], number, number | undefined, string | null | undefined, unknown][] = [
    [tap, 0, undefined, undefined, { action: { type: "tap", x: 540, y: 1200 } }],
    [tap, 0, 7, undefined, { agent_key_id: 7, action: { type: "tap", x: 540, y: 1200 } }],
    [tap, 0, 7, "Tap Save", { agent_key_id: 7, action: { type: "tap", x: 540, y: 1200 }, note: "Tap Save" }],
    [battery, 0, 7, undefined, { agent_key_id: 7 }],
    [battery, 0, undefined, "Read the battery", { note: "Read the battery" }],
    [battery, 0, undefined, undefined, null],
    [battery, 0, undefined, null, null],
    // A failed call keeps attribution but never claims an action.
    [tap, 1, undefined, undefined, null],
    [tap, 1, 7, undefined, { agent_key_id: 7 }],
  ];
  for (const [args, exit, key, note, want] of cases) {
    const meta = adbEventMeta(args, exit, key, note);
    assert.deepEqual(meta === null ? null : JSON.parse(meta), want, JSON.stringify([args, exit, key, note]));
  }
});

test("wm size prefers an override over the physical panel; no usable size is null", () => {
  assert.deepEqual(parseWmSize("Physical size: 1080x2400\n"), { width: 1080, height: 2400 });
  assert.deepEqual(parseWmSize("Physical size: 1080x2400\nOverride size: 720x1600\n"), { width: 720, height: 1600 });
  // The override can be listed before the physical size; it still wins.
  assert.deepEqual(parseWmSize("Override size: 720x1600\nPhysical size: 1080x2400"), { width: 720, height: 1600 });
  assert.deepEqual(parseWmSize("Physical size: 1080x2400\r\nOverride size: 720x1600\r\n"), { width: 720, height: 1600 });
  assert.deepEqual(parseWmSize("  Physical size: 1080x2400"), { width: 1080, height: 2400 });
  // Output without a usable size is null.
  assert.equal(parseWmSize(""), null);
  assert.equal(parseWmSize("Physical size: 0x0"), null);
  assert.equal(parseWmSize("Physical size: 1080x"), null);
  assert.equal(parseWmSize("Physical size: widex2400"), null);
  assert.equal(parseWmSize("Override size: 720x1600x2"), null);
});

test("unrelated adb commands are not agent actions", () => {
  for (const args of [[], ["shell"], ["shell", "dumpsys", "battery"], ["logcat", "-d"],
    ["exec-out", "cat", "/sdcard/x.png"], ["uninstall", "com.example.app"], ["get-state"], ["push", "@file0", "/sdcard/x"]])
    assert.equal(parseAdbAction(args), null, args.join(" "));
});

test("adbCommandLabel keeps command names and never an argument value", () => {
  const cases: [string[], string][] = [
    [["shell", "input text hunter2"], "shell input text"],
    [["shell", "input", "text", "hunter2"], "shell input text"],
    [["shell", "am start -a android.intent.action.VIEW -d https://x.test/?token=abc"], "shell am start"],
    [["shell", "cat /sdcard/secret.txt"], "shell cat"],
    [["shell", "echo hunter2"], "shell echo"],
    [["shell", "input", "Hunter2"], "shell input"],
    [["push", "/tmp/a", "/sdcard/a"], "push"],
    [["shell"], "shell"],
    [["shell", "/system/bin/sh -c x"], "shell command"],
    [["--secret"], "command"],
    [[], "request"],
  ];
  for (const [args, label] of cases) assert.equal(adbCommandLabel(args), label, args.join(" "));
  for (const [args] of cases) assert.doesNotMatch(adbCommandLabel(args), /hunter2|token|secret|sdcard/);
});

test("only a wm size with an argument clears the stored display size", () => {
  assert.equal(setsDisplaySize(["shell", "wm", "size", "720x1280"]), true);
  assert.equal(setsDisplaySize(["shell", "wm size reset"]), true);
  assert.equal(setsDisplaySize(["shell", "wm", "size"]), false);
  assert.equal(setsDisplaySize(["shell", "wm", "density", "320"]), false);
  assert.equal(setsDisplaySize(["shell", "input", "tap", "1", "2"]), false);
});
