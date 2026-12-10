import { test } from "node:test";
import assert from "node:assert/strict";
import { adbResult, inputTextArg, planInputText } from "../../phone/runner/adb-protocol.mjs";
import { createTextRoute } from "../../phone/runner/routes.mjs";

test("POST /text escapes shell characters and refuses control characters, so text cannot run a command", async () => {
  assert.equal(inputTextArg("a b;c|d$(e)"), "a%sb\\;c\\|d\\$\\(e\\)");
  for (const text of ["hi\nreboot", "hi\rreboot", "a\tb", "a\u0000b", "a\u007fb", "a" + String.fromCharCode(0x2028) + "b"])
    assert.throws(() => inputTextArg(text), /control characters/, JSON.stringify(text));
  for (const text of ["", "x".repeat(501)]) assert.throws(() => inputTextArg(text), /bad text/);
  const calls: string[][] = [];
  const route = createTextRoute({ adb: async (args: string[]) => { calls.push(args); } });
  assert.deepEqual(await route({ text: "a b;c" }), { ok: true });
  assert.deepEqual(calls, [["shell", "input", "text", "a%sb\\;c"]]);
  await assert.rejects(route({ text: "hi\nreboot" }), (error: any) => error.status === 400 && /control characters/.test(error.message));
  assert.equal(calls.length, 1, "adb does not run for refused text");
});

const shell = (text: string) => ["shell", "input", "text", text];

test("/adb input text: plain text runs as sent; spaces and shell characters are escaped, so nothing is lost or run", () => {
  assert.deepEqual(planInputText(shell("user@mail.com")),
    { run: { shell: shell("user@mail.com") }, report: { typed: "user@mail.com", typed_with: "input_text", fixed: [] } });
  const plan = planInputText(shell("P@ss w0rd!&$x"))!;
  assert.deepEqual(plan.run, { shell: shell("P@ss%sw0rd\\!\\&\\$x") });
  assert.equal(plan.report.typed, "P@ss w0rd!&$x");
  assert.deepEqual(plan.report.fixed, ["Spaces sent as %s.", "Escaped shell characters ! & $."]);
  assert.ok(plan.report.tip);
  assert.deepEqual(planInputText(["shell", "input", "text", "hello", "world"])!.run, { shell: shell("hello%sworld") });
  assert.deepEqual(planInputText(["shell", "input text it's"])!.run, { shell: shell("it\\'s") });
});

test("/adb input text: non-ASCII and long text are pasted", () => {
  const plan = planInputText(shell("café 👋"))!;
  assert.deepEqual(plan.run, { paste: "café 👋" });
  assert.equal(plan.report.typed_with, "paste");
  assert.deepEqual(planInputText(shell("x".repeat(501)))!.run, { paste: "x".repeat(501) });
  // Quoted non-ASCII or long text is pasted as what the quotes mean.
  const accented = planInputText(shell("'h\u00e9llo'"))!;
  assert.deepEqual(accented.run, { paste: "h\u00e9llo" });
  assert.equal(accented.report.typed_with, "paste");
  const long = planInputText(shell(`'${"x".repeat(600)}'`))!;
  assert.deepEqual(long.run, { paste: "x".repeat(600) });
});

test("/adb input text: hand-escaped text is sent as is, never escaped twice", () => {
  for (const [text, typed] of [["hello%sworld", "hello world"], ["'it'\\''s'", "it's"], ["'it'\"'\"'s'", "it's"], ["'a'\"b\"", "ab"], ["\"a b\"", "a b"], ["a\\&b", "a&b"],
    // Inside double quotes a backslash stays unless it escapes $ ` " or \.
    ['"C:\\path"', "C:\\path"], ['"a\\$b"', "a$b"], ['"say \\"hi\\""', 'say "hi"']]) {
    const plan = planInputText(shell(text))!;
    assert.deepEqual(plan.run, { shell: shell(text) }, text);
    assert.equal(plan.report.typed, typed, text);
    assert.deepEqual(plan.report.fixed, []);
  }
});

test("/adb input text: partly escaped text is escaped in full, so no part is lost", () => {
  for (const [text, arg, typed] of [["hello world\\!", "hello%sworld\\\\\\!", "hello world\\!"], ["'a' and 'b'", "\\'a\\'%sand%s\\'b\\'", "'a' and 'b'"],
    ["a%sb c", "a%sb%sc", "a b c"]]) {
    const plan = planInputText(shell(text))!;
    assert.deepEqual(plan.run, { shell: shell(arg) }, text);
    assert.equal(plan.report.typed, typed, text);
    assert.notEqual(plan.report.note, "Already escaped, sent as is.");
  }
});

test("/adb input text: other commands, empty quotes, chained one-string forms and control characters run untouched", () => {
  for (const args of [shell("''"), shell('""'), ["shell", "input", "tap", "1", "2"], ["shell", "input text a; input keyevent 66"], shell("a\nb"), ["text", "x"]])
    assert.equal(planInputText(args), null, JSON.stringify(args));
});

test("adbResult keeps a valid input_text report and drops unknown fields", () => {
  const report = { typed: "a b", typed_with: "input_text", fixed: ["Spaces sent as %s."], secret: 1 };
  assert.deepEqual(adbResult({ exit_code: 0, stdout: "", stderr: "", input_text: report }),
    { exit_code: 0, stdout: "", stderr: "", input_text: { typed: "a b", typed_with: "input_text", fixed: ["Spaces sent as %s."] } });
  assert.deepEqual(adbResult({ exit_code: 0, stdout: "", stderr: "", input_text: "x" }), { exit_code: 0, stdout: "", stderr: "" });
});
