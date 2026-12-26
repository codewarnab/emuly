import { test } from "node:test";
import assert from "node:assert/strict";
import { agentDeviceTyped, createTyped, hasCodeWord, isDigit, isSafeText, MAX_TEXT, safeId, safeText, shellTyped } from "../../phone/runner/timeline-text.mjs";

test("useful test results stay as they are, in any language", () => {
  for (const text of ["Add to cart", "$4,855", "2026", "Order 48213", "3 of 12", "10:45", "22/12/2026", "v1.3.32", "Total: ₹1,24,999.00",
    "2026-12-22 10:45", "कार्ट में जोड़ें", "أضف إلى السلة", "カートに入れる", "Ünï çode", "12345678901234567 km", "50% off", "shop.example.com/cart"])
    assert.equal(safeText(text), text);
  assert.equal(safeText("Enter code", { codes: true }), "Enter code");
  assert.equal(safeText("$4,855 due 10:45", { codes: true }), "$4,855 due 10:45");
});

test("secrets are hidden and the words around them stay", () => {
  for (const [text, expected] of [
    ["Signed in as qa.user+1@mail.example.com", "Signed in as [email]"],
    ["Call +91 98765 43210 now", "Call [phone] now"], ["(415) 555-2671", "[phone]"], ["98765 43210", "[phone]"], ["9876543210", "[phone]"],
    ["Paid with 4111 1111 1111 1111.", "Paid with [card]."], ["4111-1111-1111-1111", "[card]"],
    ["Key ghp_abcdefghijklmnop1234", "Key [token]"], ["Bearer abc.def-12345", "Bearer [token]"],
    ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc-DEF_1", "[token]"], ["id 9f8a7b6c5d4e3f2a1b0c9d8e7f6a", "id [token]"],
    ["https://user:hunter2@example.com/a?token=abc#x", "https://example.com/a"], ["example.com/reset?key=hunter2", "example.com/reset"],
  ]) assert.equal(safeText(text), expected);
  assert.equal(safeText("Your code is 482913", { codes: true }), "Your code is [code]");
  assert.equal(safeText("482 913", { codes: true }), "[code]");
  assert.equal(safeText("G-482913 is your Google code", { codes: true }), "G-[code] is your Google code");
  assert.equal(safeText("OTP:482913", { codes: true }), "OTP:[code]");
});

test("a screen with a code word is found, also from a control id", () => {
  for (const text of ["Enter the OTP", "otp_input", "Verification", "Your PIN", "Backup codes", "pinEntry", "verificationCode", "验证码", "ओटीपी"]) assert.ok(hasCodeWord(text), text);
  for (const text of ["Shopping", "Barcode", "Spinner", "Decode", undefined]) assert.ok(!hasCodeWord(text), String(text));
  assert.ok(isDigit("7") && isDigit("7 PQRS") && isDigit("0 +"));
  assert.ok(!isDigit("12") && !isDigit("7 days"));
});

test("hostile text becomes one short, visible line", () => {
  assert.equal(safeText("\ue900 Save \u{f02fd}"), "Save", "an icon font");
  assert.equal(safeText("\ue900"), undefined);
  assert.equal(safeText("\x1b[31mred\x1b[0m\nline\u202e two\u2066"), "red line two");
  assert.equal(safeText(" \n\t "), undefined);
  assert.equal(safeText(undefined), undefined);
  for (const text of ["x ".repeat(500), "👨‍👩‍👧‍👦".repeat(60), "नमस्ते ".repeat(60)]) {
    const short = safeText(text)!;
    assert.ok(short.length <= MAX_TEXT && short.endsWith("…") && isSafeText(short));
    assert.ok(text.startsWith(short.slice(0, -1)));
    assert.ok(short.isWellFormed());
  }
  assert.ok(!isSafeText("a\nb") && !isSafeText("") && !isSafeText("a\u202eb") && !isSafeText("x".repeat(MAX_TEXT + 1)));
  const started = performance.now();
  for (const text of ["a.".repeat(4000), "1 ".repeat(4000), "a-1".repeat(3000), "@".repeat(8000), "http://".repeat(1200)]) safeText(text, { codes: true });
  assert.ok(performance.now() - started < 500, "no pattern gets slow on long text");
});

test("ids lose the package name and any secret", () => {
  assert.equal(safeId("com.shop:id/add_to_cart"), "add_to_cart");
  assert.equal(safeId("row-qa@example.com"), "[email]");
  assert.equal(safeId(""), undefined);
});

test("typed text is found again, also when it came letter by letter", () => {
  const typed = createTyped();
  assert.equal(typed.pattern, null);
  for (const letter of "hunter2") typed.add(letter);
  assert.equal(safeText("Results for Hunter2", { typed: typed.pattern }), "Results for [typed]");
  assert.equal(safeText("hunter23", { typed: typed.pattern }), "hunter23");
  typed.end();
  typed.add("a.b (c)");
  assert.equal(safeText("x a.b (c) y hunter2", { typed: typed.pattern }), "x [typed] y [typed]");
  typed.end();
  typed.add("cat");
  assert.equal(safeText("cat", { typed: typed.pattern }), "cat", "short words are too common");
  typed.clear();
  assert.equal(safeText("hunter2", { typed: typed.pattern }), "hunter2");
});

test("typed text is found again after an edit, in part, and in a long message", () => {
  const typed = createTyped(), log = (text: string) => safeText(text, { typed: typed.pattern });
  typed.add("hunter3");
  typed.erase();
  typed.end(); // The Backspace key itself.
  typed.add("2");
  assert.equal(log("Results for hunter2"), "Results for [typed]");
  assert.equal(log("Results for hunter3"), "Results for [typed]", "the app can still show the text before the edit");
  assert.equal(log("Results for hunt"), "Results for [typed]", "a read can meet the text while the user types it");
  assert.equal(log("hunting"), "hunting");
  typed.end();
  const message = "My private diary says that I met Alice. ".repeat(80);
  typed.add(message);
  typed.end();
  assert.equal(log(message), "[typed]");
  assert.equal(log(`You: ${message.slice(0, 30)}…`), "You: [typed]…");
  typed.add("Settings for the office wifi");
  typed.end();
  typed.add("other words");
  assert.equal(log("Settings"), "Settings", "one word of an older text can be a label");
});

test("text that a combined shell command types is known", () => {
  assert.deepEqual(shellTyped(["shell", "input tap 5 5 && input text hunter2"]), ["hunter2"]);
  assert.deepEqual(shellTyped(["shell", "input", "keyboard", "text", "hunter2"]), ["hunter2"]);
  assert.deepEqual(shellTyped(["shell", "input -d 0 text 'my%spass'; input text two; input keyevent 66"]), ["my pass", "two"]);
  assert.deepEqual(shellTyped(["shell", "input tap 5 5"]), []);
});

test("a later part of a typed text is hidden, but not a label that shares a word with it", () => {
  const typed = createTyped(), log = (text: string) => safeText(text, { typed: typed.pattern });
  const check = () => {
    assert.equal(log("Dear Bob the vault word is falcon"), "[typed]");
    assert.equal(log("the vault word is falcon"), "[typed]", "the second line in its own control");
    assert.equal(log("Draft: …vault word is falcon"), "Draft: …[typed]", "a preview from the middle");
    assert.equal(log("line two"), "[typed]");
    assert.equal(log("My falcon"), "My falcon");
    assert.equal(log("vault"), "vault", "one word can be a label");
  };
  typed.add("Dear Bob\nthe vault word is falcon\nline one\nline two");
  check();
  typed.end();
  typed.add("another text");
  check();
  const started = performance.now();
  for (let i = 0; i < 100; i++) { typed.add(`${i} ab cd ef gh `.repeat(140)); typed.end(); }
  for (let i = 0; i < 50; i++) log("ab cd ef gh ij ".repeat(8));
  assert.ok(performance.now() - started < 1500, `took ${performance.now() - started} ms`);
});

test("a PIN pad shows no part of the PIN, and a code with spaces is hidden", () => {
  for (const text of ["4", "48", "482", "4829", "4 8 2", "48-2"]) assert.equal(safeText(text, { codes: true, pad: true }), "[code]", text);
  for (const text of ["4 8 2 9 1 3", "48 29 13"]) assert.equal(safeText(text, { codes: true }), "[code]", text);
  assert.equal(safeText("$4,855 due 10:45, 3 of 12", { codes: true }), "$4,855 due 10:45, 3 of 12");
});

test("text from letter keys, exec-out, ADB Keyboard and agent-device is known", () => {
  assert.deepEqual(shellTyped(["shell", "input", "keyevent", "36", "KEYCODE_I", "KEYCODE_SPACE", "KEYCODE_7", "7", "66"]), ["hi 70"]);
  assert.deepEqual(shellTyped(["shell", "input", "keyevent", "4"]), []);
  assert.deepEqual(shellTyped(["shell", "input", "keyevent", "67"]), []);
  assert.deepEqual(shellTyped(["exec-out", "input", "text", "hunter2"]), ["hunter2"]);
  assert.deepEqual(shellTyped(["shell", "am broadcast -a ADB_INPUT_TEXT --es msg 'my pass'"]), ["my pass"]);
  assert.deepEqual(shellTyped(["shell", "am", "broadcast", "-a", "ADB_INPUT_B64", "--es", "msg", Buffer.from("पासवर्ड").toString("base64")]), ["पासवर्ड"]);
  const rpc = (params: unknown) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "agent_device.command", params });
  assert.deepEqual(agentDeviceTyped(rpc({ command: "type", positionals: ["hunter2"] })), ["hunter2"]);
  assert.deepEqual(agentDeviceTyped(rpc({ command: "fill", positionals: ["@e3", "my", "pass"] })), ["my", "pass", "my pass"]);
  assert.deepEqual(agentDeviceTyped(rpc({ command: "find", positionals: ["Email", "fill", "hunter2"] })), ["hunter2"]);
  assert.deepEqual(agentDeviceTyped(rpc({ command: "find", positionals: ["Add to cart", "click"] })), []);
  assert.deepEqual(agentDeviceTyped(rpc({ command: "batch", flags: { batchSteps: [{ command: "fill", positionals: ["@e1", "hunter2"] }] } })), ["hunter2"]);
  assert.deepEqual(agentDeviceTyped("not json"), []);
});
