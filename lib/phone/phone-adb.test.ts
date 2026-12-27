import { test } from "node:test";
import assert from "node:assert/strict";
import { adbArguments, adbResult, adbTimeout, adbTimeoutMessage, isDownload, isScreencap } from "./phone-adb-contract.ts";

test("adb accepts the allowlisted commands and the file commands", () => {
  const allowed: [string[], number?][] = [
    [["shell", "input", "tap", "540", "1200"]],
    [["shell", "input", "swipe", "900", "1800", "120", "600", "300"]],
    [["shell", "input", "text", "hello%sworld"]],
    [["shell", "input", "keyevent", "KEYCODE_HOME"]],
    [["exec-out", "screencap", "-p"]],
    [["exec-out", "cat", "/sdcard/Download/notes.txt"]],
    [["shell", "dumpsys", "battery"]],
    [["logcat", "-d", "-t", "200"]],
    [["logcat", "-c"]],
    [["get-state"]],
    [["get-serialno"]],
    [["get-devpath"]],
    [["uninstall", "com.example.app"]],
    [["wait-for-device"]],
    [["pull", "/sdcard/x.png"]],
    [["bugreport"]],
    [["install", "-r", "@file0"], 1],
    [["install", "-t", "-g", "-d", "--abi", "arm64-v8a", "@file0"], 1],
    [["install-multiple", "-r", "@file0", "@file1"], 2],
    [["push", "@file0", "/sdcard/Download/x.txt"], 1],
    [["push", "@file0", "/data/local/tmp/x.bin"], 1],
  ];
  for (const [args, files = 0] of allowed) assert.deepEqual(adbArguments(args, files), args);
});

test("adb rejects device selectors, global options and host-level commands", () => {
  const rejected = [
    ["-s", "emulator-5554", "shell", "id"],
    ["shell", "input", "tap", "-s"],
    ["-H", "127.0.0.1", "shell", "id"],
    ["-P", "5037", "shell", "id"],
    ["-L", "tcp:1234", "shell", "id"],
    ["-sfoo", "shell", "id"],
    ["connect", "127.0.0.1:5555"],
    ["disconnect"],
    ["kill-server"],
    ["start-server"],
    ["root"],
    ["unroot"],
    ["reboot"],
    ["remount"],
    ["disable-verity"],
    ["tcpip", "5555"],
    ["usb"],
    ["forward", "tcp:5555", "tcp:5555"],
    ["reverse", "tcp:5555", "tcp:5555"],
    ["sideload", "update.zip"],
    ["backup", "-f", "backup.ab"],
    ["restore", "backup.ab"],
    ["sync", "/sdcard/x"],
    ["keygen", "/tmp/key"],
    ["ppp", "10.0.0.1"],
    ["install-multi-package", "a.apk", "b.apk"],
    ["unknown-command"],
  ];
  for (const args of rejected) assert.throws(() => adbArguments(args), /not allowed|Start with/);
});

test("adb error messages point to the right route or file placeholder", () => {
  assert.throws(() => adbArguments(["sideload", "update.zip"]), /install.*@file0|app-installs/);
  assert.throws(() => adbArguments(["reboot"]), /POST \/v1\/phones\/<id>\/start/);
});

test("file placeholders must be uploaded and referenced", () => {
  assert.throws(() => adbArguments(["install", "-r", "@file0"]), /not uploaded/);
  assert.throws(() => adbArguments(["push", "@file1", "/sdcard/x"], 1), /not uploaded/);
  assert.throws(() => adbArguments(["push", "@file0", "/sdcard/x"], 2), /file1 is not referenced/);
  assert.throws(() => adbArguments(["shell", "echo", "@file0"], 1), /only supported for install/);
  assert.throws(() => adbArguments(["install-multiple", "-r", "@file0", "@file1"], 1), /not uploaded/);
  assert.throws(() => adbArguments(["push", "@file0", "/sdcard/x"], 21), /at most 20 files/);
});

test("push accepts only safe device paths and a single uploaded file", () => {
  assert.throws(() => adbArguments(["push", "/workspaces/app/secret", "/sdcard/x"], 1), /placeholder/);
  assert.throws(() => adbArguments(["push", "@file0", "/data/x"], 1), /\/sdcard\/ or \/data\/local\/tmp\//);
  assert.throws(() => adbArguments(["push", "@file0", "/sdcard/../data/x"], 1), /cannot contain \.\./);
  assert.throws(() => adbArguments(["push", "@file0", "/data/local/tmp/../x"], 1), /cannot contain \.\./);
  assert.throws(() => adbArguments(["push", "@file0", "/sdcard/x", "extra"], 1), /takes an uploaded/);
  assert.throws(() => adbArguments(["push", "@file0", "relative/x"], 1), /must start with/);
});

test("pull takes only a device path and bugreport takes no path", () => {
  assert.throws(() => adbArguments(["pull", "/sdcard/x", "/tmp/local"]), /only a device path/);
  assert.throws(() => adbArguments(["pull", "/data/x"]), /must start with/);
  assert.throws(() => adbArguments(["pull", "/sdcard/../x"]), /cannot contain \.\./);
  assert.throws(() => adbArguments(["bugreport", "/tmp/report.zip"]), /takes no arguments/);
});

test("install accepts only the documented flags and uploaded APKs", () => {
  assert.throws(() => adbArguments(["install", "-s", "@file0"], 1), /not allowed/);
  assert.throws(() => adbArguments(["install", "-x", "@file0"], 1), /install option is not allowed/);
  assert.throws(() => adbArguments(["install", "-r", "app.apk"], 1), /placeholders/);
  assert.throws(() => adbArguments(["install", "-r", "@file0", "@file1"], 2), /exactly one uploaded file/);
  assert.throws(() => adbArguments(["install", "-r", "--abi", "@file0"], 1), /--abi needs an ABI name/);
  assert.throws(() => adbArguments(["install", "-r"], 0), /needs an uploaded file/);
});

test("emu accepts only the documented subset and rejects everything else", () => {
  const allowed = [
    ["emu", "geo", "fix", "-122.084", "37.422"],
    ["emu", "geo", "fix", "-122.084", "37.422", "12"],
    ["emu", "sms", "send", "15551234567", "Your code is 123456"],
    ["emu", "gsm", "call", "15551234567"],
    ["emu", "gsm", "accept", "15551234567"],
    ["emu", "gsm", "cancel", "15551234567"],
    ["emu", "gsm", "busy", "15551234567"],
    ["emu", "gsm", "hold", "15551234567"],
    ["emu", "power", "capacity", "8"],
    ["emu", "power", "status", "charging"],
    ["emu", "power", "status", "not-charging"],
    ["emu", "power", "ac", "on"],
    ["emu", "power", "ac", "off"],
    ["emu", "network", "speed", "gprs"],
    ["emu", "network", "speed", "full"],
    ["emu", "network", "delay", "none"],
    ["emu", "finger", "touch", "0"],
    ["emu", "finger", "remove"],
    ["emu", "rotate"],
  ];
  for (const args of allowed) assert.deepEqual(adbArguments(args), args);

  const rejected = [
    ["emu", "kill"],
    ["emu", "avd", "name"],
    ["emu", "geo", "fix", "181", "0"],
    ["emu", "geo", "fix", "0", "91"],
    ["emu", "geo", "fix", "0"],
    ["emu", "sms", "send", "123"],
    ["emu", "gsm", "dial", "123"],
    ["emu", "power", "capacity", "101"],
    ["emu", "power", "status", "plugged"],
    ["emu", "power", "ac", "maybe"],
    ["emu", "network", "speed", "warp"],
    ["emu", "network", "delay", "instant"],
    ["emu", "finger", "touch", "-1"],
    ["emu", "finger", "remove", "1"],
    ["emu", "rotate", "left"],
  ];
  for (const args of rejected) assert.throws(() => adbArguments(args), /not allowed|must be|between|number/);
});

test("adb rejects malformed arguments and payloads", () => {
  for (const value of [undefined, null, "shell input tap 1 2", [], ["shell", 1], ["shell", ""], [""]])
    assert.throws(() => adbArguments(value));
  assert.throws(() => adbArguments(Array(65).fill("shell")), /at most/);
});

test("adb timeout defaults, caps and rejects fractional values", () => {
  assert.equal(adbTimeout(undefined), 30);
  assert.equal(adbTimeout(1), 1);
  assert.equal(adbTimeout(120), 120);
  assert.equal(adbTimeout(300, ["install", "-r", "@file0"]), 300);
  assert.equal(adbTimeout(300, ["bugreport"]), 300);
  for (const value of [0, -1, 121, 1.5, "30", null]) assert.throws(() => adbTimeout(value), /timeout_s/);
  assert.throws(() => adbTimeout(121, ["shell", "id"]), /timeout_s/);
  assert.throws(() => adbTimeout(301, ["install", "@file0"]), /timeout_s/);
});

test("adb timeout message names the asked limit and what to do next", () => {
  const shell = adbTimeoutMessage(30, ["shell", "sleep 60"]);
  assert.match(shell, /timed out after 30 s \(your timeout_s limit; max 120/);
  assert.doesNotMatch(shell, /32 s/);
  assert.match(shell, /runner stopped waiting; the work may be half-done and files it was writing may be incomplete/);
  assert.match(shell, /Check the phone for unfinished work/);
  assert.match(shell, /nohup sh -c '<command>' > \/data\/local\/tmp\/out\.txt 2>&1 &/);
  assert.match(shell, /read \/data\/local\/tmp\/out\.txt/);

  const input = adbTimeoutMessage(5, ["shell", "input", "tap", "1", "2"]);
  assert.match(input, /timed out after 5 s/);
  assert.match(input, /may have run\. Take a screenshot first/);
  assert.doesNotMatch(input, /nohup/);
  assert.match(adbTimeoutMessage(30, ["shell", "input tap 1 2"]), /screenshot first/);

  assert.match(adbTimeoutMessage(30, ["shell", "sleep 10 && input tap 1 2"]), /screenshot first/);
  assert.doesNotMatch(adbTimeoutMessage(30, ["shell", "sleep 10 && input tap 1 2"]), /nohup/);
  assert.doesNotMatch(adbTimeoutMessage(300, ["install", "-r", "@file0"]), /nohup/);
  assert.match(adbTimeoutMessage(300, ["install", "-r", "@file0"]), /max 300/);
  assert.match(adbTimeoutMessage(30, ["bugreport"]), /max 300/);
});

test("screenshot and download detection only match their exact calls", () => {
  assert.equal(isScreencap(["exec-out", "screencap", "-p"]), true);
  assert.equal(isScreencap(["shell", "screencap", "-p"]), false);
  assert.equal(isScreencap(["exec-out", "screencap", "-p", "extra"]), false);
  assert.equal(isDownload(["pull", "/sdcard/x"]), true);
  assert.equal(isDownload(["bugreport"]), true);
  assert.equal(isDownload(["exec-out", "cat", "/sdcard/x"]), false);
});

test("adb response parsing rejects malformed runner payloads", () => {
  assert.deepEqual(adbResult({ exit_code: 0, stdout: "ok", stderr: "" }), { exit_code: 0, stdout: "ok", stderr: "" });
  assert.deepEqual(adbResult({ exit_code: 0, stdout: "\u0000", stderr: "", binary_output: true }), { exit_code: 0, stdout: "\u0000", stderr: "", binary_output: true });
  assert.deepEqual(adbResult({ exit_code: 0, stdout: "", stderr: "", talkback_on: true }), { exit_code: 0, stdout: "", stderr: "", talkback_on: true });
  for (const value of [null, {}, { exit_code: "0", stdout: "", stderr: "" }, { exit_code: 0, stdout: 1, stderr: "" }])
    assert.throws(() => adbResult(value));
});

test("a line break in any adb argument cannot add an emulator console command", () => {
  for (const args of [["emu", "sms", "send", "5551234", "hi\nkill"], ["emu", "sms", "send", "5551234", "hi\rkill"],
    ["shell", "echo", "a\nb"], ["emu", "sms", "send", "5551234", "a\0b"]]) {
    assert.throws(() => adbArguments(args), /line break/);
  }
  assert.deepEqual(adbArguments(["emu", "sms", "send", "5551234", "hello", "there"]), ["emu", "sms", "send", "5551234", "hello", "there"]);
});

test("text takes exactly one Unicode argument and no line breaks", () => {
  assert.deepEqual(adbArguments(["text", "Grüße, नमस्ते 👋 & $(x)"]), ["text", "Grüße, नमस्ते 👋 & $(x)"]);
  assert.throws(() => adbArguments(["text"]), /text takes one argument/);
  assert.throws(() => adbArguments(["text", "a", "b"]), /text takes one argument/);
  assert.throws(() => adbArguments(["text", "line one\nline two"]), /line break/);
  assert.throws(() => adbArguments(["text", "@file0"], 1), /placeholders/);
});

test("the server and the runner check the same Idempotency-Key rule", async () => {
  const { IDEMPOTENCY_KEY } = await import("./phone-adb-contract.ts");
  const { idempotencyKey } = await import("../../phone/runner/routes.mjs");
  const good = ["a", "retry-1", "op:42.x_y", "k".repeat(100)];
  const bad = ["", "k".repeat(101), "a b", "a/b", "a\nb", "ключ", "a;b"];
  for (const key of good) assert.deepEqual([IDEMPOTENCY_KEY.test(key), idempotencyKey(key)], [true, key], key);
  for (const key of bad) assert.deepEqual([IDEMPOTENCY_KEY.test(key), idempotencyKey(key)], [false, undefined], key);
  assert.equal(idempotencyKey(["a"]), undefined, "a repeated header is not a key");
});
