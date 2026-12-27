// @ts-check
// Shared by the dashboard and the standalone runner. No runtime dependencies.
import { INSTALL_FLAGS } from "./contracts.mjs";

/** Default wall-clock limit for one adb call. */
export const ADB_TIMEOUT_DEFAULT_S = 30;
/** Hard limit for ordinary commands and JSON output. */
export const ADB_TIMEOUT_MAX_S = 120;
/** Installs and bugreports may take longer. */
export const ADB_TIMEOUT_LONG_MAX_S = 300;
/** Bounds a normal JSON response held in memory on both sides of the tunnel. */
export const ADB_OUTPUT_MAX_BYTES = 5 * 1024 * 1024;
/** Pull and bugreport stream from the runner's temporary directory. */
export const ADB_DOWNLOAD_MAX_BYTES = 100 * 1024 * 1024;
/** Total size of files attached to one multipart adb call. */
export const ADB_UPLOAD_MAX_BYTES = 1024 * 1024 * 1024;
export const ADB_ARGS_MAX = 64;
export const ADB_ARG_MAX_CHARS = 4096;
export const ADB_FILES_MAX = 20;

/** The runner already pins `-s emulator-5554`; these would pick another target or server. */
const FORBIDDEN_OPTIONS = new Set(["-s", "-H", "-P"]);
/** Global adb options that must never appear before the command. */
const FORBIDDEN_OPTION_PREFIXES = ["-s", "-H", "-P", "-L"];
const FILE_COMMANDS = new Set(["install", "install-multiple", "push"]);
const ALLOWED_COMMANDS = new Set([
  "shell", "exec-out", "logcat", "get-state", "get-serialno", "get-devpath", "uninstall",
  "install", "install-multiple", "push", "pull", "bugreport", "emu", "wait-for-device",
  // Not an adb command: the runner pastes Unicode text through scrcpy (paste-text.mjs).
  "text",
]);
const COMMAND_LIST = [...ALLOWED_COMMANDS].join(", ");
const APPS_ENDPOINT = "POST /v1/phones/<id>/app-installs";
const GSM_ACTIONS = new Set(["call", "accept", "cancel", "busy", "hold"]);
const POWER_STATUS = new Set(["charging", "discharging", "not-charging", "full", "unknown"]);
const NETWORK_SPEED = new Set(["gsm", "hscsd", "gprs", "edge", "umts", "hsdpa", "lte", "full"]);
const NETWORK_DELAY = new Set(["gprs", "edge", "umts", "none"]);
const PLACEHOLDER = /^@file(0|[1-9]\d*)$/;
const EMU_USAGE = "Use geo fix, sms send, gsm call|accept|cancel|busy|hold, power capacity|status|ac, "
  + "network speed|delay, finger touch|remove, or rotate.";

export class AdbError extends Error {}

/** @param {string} value @returns {never} */
function fail(value) {
  throw new AdbError(value);
}

/** logcat options that write or rotate a file.
 * @param {string} item @returns {boolean} */
function forbiddenLogcatOption(item) {
  const name = item.split("=")[0];
  return name.startsWith("-f") || name === "--file"
    || name.startsWith("--rotate-") || /^-[rn]\d*$/.test(name);
}

/** @param {string} value @returns {number | null} */
function placeholder(value) {
  const match = PLACEHOLDER.exec(value);
  return match ? Number(match[1]) : null;
}

/** @param {string} value @param {number} min @param {number} max @returns {boolean} */
function numberInRange(value, min, max) {
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return false;
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max;
}

/** @param {string} value @param {number} min @param {number} max @returns {boolean} */
function integerInRange(value, min, max) {
  if (!/^\d+$/.test(value)) return false;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min && number <= max;
}

/** @param {string} value @returns {boolean} */
function phoneNumber(value) {
  return /^\+?\d{1,20}$/.test(value);
}

/** Device paths accepted by push and pull. The runner host is never exposed.
 * @param {string} value */
function devicePath(value) {
  if (!value.startsWith("/sdcard/") && !value.startsWith("/data/local/tmp/")) {
    fail("The device path must start with /sdcard/ or /data/local/tmp/.");
  }
  if (value.split("/").includes("..")) fail("The device path cannot contain ..");
  if (/[\0\r\n]/.test(value)) fail("The device path has an invalid character.");
}

/** @param {string[]} args */
function emuArguments(args) {
  const group = args[1];
  if (group === "geo") {
    if (args[2] !== "fix" || (args.length !== 5 && args.length !== 6)) fail(`emu geo must be "geo fix <lon> <lat> [alt]". ${EMU_USAGE}`);
    if (!numberInRange(args[3], -180, 180)) fail("Longitude must be between -180 and 180.");
    if (!numberInRange(args[4], -90, 90)) fail("Latitude must be between -90 and 90.");
    if (args.length === 6 && !numberInRange(args[5], -100000, 100000)) fail("Altitude must be a number.");
    return;
  }
  if (group === "sms" && args[2] === "send") {
    if (args.length < 5 || !phoneNumber(args[3])) fail(`emu sms must be "sms send <number> <text...>". ${EMU_USAGE}`);
    return;
  }
  if (group === "gsm" && GSM_ACTIONS.has(args[2] ?? "")) {
    if (args.length !== 4 || !phoneNumber(args[3])) fail(`emu gsm must be "${args[2]} <number>". ${EMU_USAGE}`);
    return;
  }
  if (group === "power") {
    if (args[2] === "capacity" && args.length === 4 && integerInRange(args[3], 0, 100)) return;
    if (args[2] === "status" && args.length === 4 && POWER_STATUS.has(args[3])) return;
    if (args[2] === "ac" && args.length === 4 && (args[3] === "on" || args[3] === "off")) return;
    fail(`emu power must be "capacity <0-100>", "status <${[...POWER_STATUS].join("|")}>" or "ac <on|off>". ${EMU_USAGE}`);
  }
  if (group === "network") {
    if (args[2] === "speed" && args.length === 4 && NETWORK_SPEED.has(args[3])) return;
    if (args[2] === "delay" && args.length === 4 && NETWORK_DELAY.has(args[3])) return;
    fail(`emu network must be "speed <${[...NETWORK_SPEED].join("|")}>" or "delay <${[...NETWORK_DELAY].join("|")}>". ${EMU_USAGE}`);
  }
  if (group === "finger") {
    if (args[2] === "touch" && args.length === 4 && integerInRange(args[3], 0, 32)) return;
    if (args[2] === "remove" && args.length === 3) return;
    fail(`emu finger must be "touch <id>" or "remove". ${EMU_USAGE}`);
  }
  if (group === "rotate" && args.length === 2) return;
  fail(`emu ${group ?? ""} is not allowed. ${EMU_USAGE}`.replace("emu  ", "emu "));
}

/** @param {string[]} args @param {number} fileCount */
function installArguments(args, fileCount) {
  const multiple = args[0] === "install-multiple";
  const files = [];
  for (let index = 1; index < args.length; index++) {
    const item = args[index];
    if (item === "--abi") {
      const abi = args[++index];
      if (!abi || abi.startsWith("-") || placeholder(abi) !== null) fail("--abi needs an ABI name.");
      continue;
    }
    if (item.startsWith("-")) {
      if (!INSTALL_FLAGS.has(item)) fail(`The ${item} install option is not allowed. Use only -r, -t, -g, -d and --abi.`);
      continue;
    }
    const file = placeholder(item);
    if (file === null) {
      fail(`${multiple ? "install-multiple" : "install"} needs uploaded file placeholders such as @file0, not a runner path.`);
    }
    files.push(file);
  }
  if (!files.length) fail(`${multiple ? "install-multiple" : "install"} needs an uploaded file. Attach it as file0 and pass @file0.`);
  if (!multiple && files.length !== 1) fail("adb install takes exactly one uploaded file. Use install-multiple for several.");
  if (files.length > fileCount) fail(`${multiple ? "install-multiple" : "install"} references a file that was not uploaded.`);
}

/**
 * Validate an argv-style adb call. The runner always prepends its own serial, and
 * a string is rejected so a shell never parses the arguments on the runner host.
 * `fileCount` is the number of `file0`, `file1`, … parts uploaded with a multipart call.
 * @param {unknown} value
 * @param {number} [fileCount]
 * @returns {string[]}
 */
export function adbArguments(value, fileCount = 0) {
  if (!Array.isArray(value) || value.length === 0) fail("Send args as a non-empty array of strings.");
  if (value.length > ADB_ARGS_MAX) fail(`Send at most ${ADB_ARGS_MAX} adb arguments.`);
  if (!Number.isInteger(fileCount) || fileCount < 0 || fileCount > ADB_FILES_MAX) {
    fail(`Attach at most ${ADB_FILES_MAX} files.`);
  }
  /** @type {string[]} */
  const args = [];
  for (const item of value) {
    if (typeof item !== "string" || !item || item.length > ADB_ARG_MAX_CHARS) {
      fail(`Each adb argument must be a non-empty string up to ${ADB_ARG_MAX_CHARS} characters.`);
    }
    // The emulator console reads one command per line. A CR or LF (for example in "emu sms send"
    // text) would run a second console command, such as "kill". Reject them in every argument.
    if (/[\0\r\n]/.test(item)) fail("An adb argument cannot contain a line break or a NUL character.");
    args.push(item);
  }
  const command = args[0];
  if (command.startsWith("-")) fail("Start with an adb command, not an option.");
  if (!ALLOWED_COMMANDS.has(command)) {
    if (command === "sideload") {
      fail(`adb sideload is not allowed. Install an uploaded APK with ["install","-r","@file0"] on this route, or use ${APPS_ENDPOINT}.`);
    }
    if (command === "backup" || command === "restore") {
      fail(`adb ${command} is not allowed. Read a device file with adb exec-out cat /sdcard/....`);
    }
    if (command === "sync") fail("adb sync is not allowed. Push one file at a time with [\"push\",\"@file0\",\"/sdcard/...\"].");
    if (command === "keygen") fail("adb keygen is not allowed. The runner manages its own adb keys.");
    if (command === "ppp") fail("adb ppp is not allowed. Use the phone's normal network through the app.");
    if (command === "forward" || command === "reverse") {
      fail(`adb ${command} is not allowed. The phone serial and adb server are fixed.`);
    }
    if (["root", "unroot", "reboot"].includes(command)) {
      fail(`adb ${command} is not allowed. The runner manages the emulator lifecycle. Use POST /v1/phones/<id>/start or /stop.`);
    }
    if (["connect", "disconnect", "kill-server", "start-server", "tcpip", "usb"].includes(command)) {
      fail(`adb ${command} is not allowed. The runner pins its own emulator serial and adb server.`);
    }
    if (["install-multi-package", "remount", "disable-verity"].includes(command)) {
      fail(`adb ${command} is not allowed. Use install-multiple for several uploaded APKs, or the Apps endpoint.`);
    }
    fail(`The ${command} command is not allowed. Use one of: ${COMMAND_LIST}.`);
  }
  for (let index = 0; index < args.length; index++) {
    const item = args[index];
    if (FORBIDDEN_OPTIONS.has(item)) fail(`The ${item} argument is not allowed. The phone serial is fixed.`);
    if (index < 1 && FORBIDDEN_OPTION_PREFIXES.some(prefix => item.startsWith(prefix))) {
      fail(`The ${item} argument is not allowed. The phone serial and adb server are fixed.`);
    }
  }
  if (command === "logcat") {
    for (const item of args.slice(1)) {
      if (forbiddenLogcatOption(item)) {
        fail("logcat file and rotation options (-f, --file, -r, -n, --rotate-*) are not allowed. Use logcat -d to read the current buffer.");
      }
    }
  }
  if (command === "install" || command === "install-multiple") installArguments(args, fileCount);
  if (command === "push") {
    if (args.length !== 3) fail('adb push takes an uploaded @file0 and one device path: ["push","@file0","/sdcard/Download/x.txt"].');
    const file = placeholder(args[1]);
    if (file === null) fail("adb push needs an uploaded file placeholder such as @file0, not a runner path.");
    devicePath(args[2]);
    if (file >= fileCount) fail(`${args[1]} was not uploaded. Attach it as file0.`);
  }
  if (command === "pull") {
    if (args.length !== 2) fail('adb pull takes only a device path: ["pull","/sdcard/x.png"]. The runner picks the temporary local path.');
    devicePath(args[1]);
  }
  if (command === "bugreport" && args.length !== 1) fail('adb bugreport takes no arguments; the runner writes and streams a temporary zip.');
  if (command === "wait-for-device" && args.length !== 1) fail("adb wait-for-device takes no arguments.");
  if (command === "emu") emuArguments(args);
  if (command === "text" && args.length !== 2) {
    fail('text takes one argument, the text to type: ["text","Grüße, नमस्ते 👋"]. Send each line separately and press Enter with ["shell","input","keyevent","KEYCODE_ENTER"].');
  }
  if (!FILE_COMMANDS.has(command) && args.some(item => placeholder(item) !== null)) {
    fail("File placeholders are only supported for install, install-multiple and push.");
  }
  const referenced = new Set(args.flatMap(item => { const index = placeholder(item); return index === null ? [] : [index]; }));
  for (const index of referenced) {
    if (index >= fileCount) fail(`@file${index} was not uploaded. Attach it as file${index} in the same multipart request.`);
  }
  for (let index = 0; index < fileCount; index++) {
    if (!referenced.has(index)) fail(`Uploaded file${index} is not referenced by args. Add @file${index} or remove the file.`);
  }
  return args;
}

/**
 * The 504 message for a timed-out adb call. `seconds` is the limit the agent asked for
 * (timeout_s, default 30), not the runner's internal grace period on top of it.
 * @param {number} seconds @param {string[]} [args] @returns {string}
 */
export function adbTimeoutMessage(seconds, args = []) {
  const long = ["install", "install-multiple", "bugreport"].includes(args[0] ?? "");
  const max = long ? ADB_TIMEOUT_LONG_MAX_S : ADB_TIMEOUT_MAX_S;
  const shellLine = args[0] === "shell" ? args.slice(1).join(" ") : "";
  const input = args[0] === "text" || /(^|[;&|]\s*)input\b/.test(shellLine);
  if (input) {
    return `adb timed out after ${seconds} s (your timeout_s limit; max ${max} for this command). `
      + "The input may have run. Take a screenshot first and send it again only if the change is not there.";
  }
  const background = args[0] === "shell"
    ? " For a longer shell command, raise timeout_s up to the max, or run it in the background: "
      + "[\"shell\", \"nohup sh -c '<command>' > /data/local/tmp/out.txt 2>&1 &\"], then read /data/local/tmp/out.txt."
    : " Raise timeout_s up to the max for a new attempt.";
  return `adb timed out after ${seconds} s (your timeout_s limit; max ${max} for this command). `
    + "The runner stopped waiting; the work may be half-done and files it was writing may be incomplete. "
    + "Check the phone for unfinished work before starting a new attempt." + background;
}

/**
 * @param {unknown} value
 * @param {string[]} [args]
 * @returns {number}
 */
export function adbTimeout(value, args = []) {
  const long = ["install", "install-multiple", "bugreport"].includes(args[0] ?? "");
  const max = long ? ADB_TIMEOUT_LONG_MAX_S : ADB_TIMEOUT_MAX_S;
  if (value === undefined) return ADB_TIMEOUT_DEFAULT_S;
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > max) {
    fail(`timeout_s must be a whole number from 1 to ${max} for this command.`);
  }
  return Number(value);
}

/**
 * The argument for `adb shell input text`, which runs through the device shell. Shell characters are
 * escaped and spaces become %s. Control and line-break characters are refused: a newline would end the
 * command and run the rest as a second one. Multi-line text goes through `adb text` (pasteText).
 * @param {unknown} text @returns {string}
 */
export function inputTextArg(text) {
  if (typeof text !== "string" || !text || text.length > 500) throw new AdbError("bad text");
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)) throw new AdbError("Text cannot have control characters such as a new line. Use `adb text` for multi-line text.");
  return text.replace(/[\\'"`$&|;<>()*?!#~{}[\]]/g, c => "\\" + c).replace(/ /g, "%s");
}

/**
 * Auto-fix for `["shell","input","text",…]` sent through /adb. Tested on Android 16 (2026-12-02):
 * raw `input text` loses everything after a space, runs `& ; |` and backticks as commands, expands
 * `$`, drops `\`, fails on quotes, `( )` and `< >`, and throws on any non-ASCII letter. Often the
 * exit code is still 0, so a password is typed wrong with no error.
 *
 * Returns how to type the text, or null to run the command as sent:
 * - `shell`: escaped args (inputTextArg). `paste`: non-ASCII or long text through pasteText.
 * - Text the agent already escaped in full runs as sent, so nothing is escaped twice (handEscaped).
 *   `%s` keeps meaning a space, as the skill teaches. Text that is only partly escaped, such as
 *   `hello world\!`, is escaped here, so no part of it is lost.
 * - A one-string shell form (`["shell","input text a b"]`) with `; | &` may chain commands on
 *   purpose, so it runs as sent.
 * `report` goes into the reply as `input_text`: what was typed and what was changed.
 * @param {string[]} args
 * @returns {{ run: { shell: string[] } | { paste: string }, report: InputTextReport } | null}
 */
export function planInputText(args) {
  const raw = inputTextOf(args);
  if (raw === null || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(raw)) return null;
  const typed = escapedTyped(raw);
  // `''` types nothing, and input text fails on it: run it as sent, with no report.
  if (typed === "") return null;
  if (typed !== null) {
    // input text cannot type non-ASCII, and long text is slow: paste what the escapes mean.
    if (/[^\x20-\x7e]/.test(typed) || typed.length > 500)
      return { run: { paste: typed }, report: { typed, typed_with: "paste", fixed: [pasteReason(typed)], tip: INPUT_TEXT_TIP } };
    return { run: { shell: args }, report: { typed, typed_with: "input_text", fixed: [], note: "Already escaped, sent as is." } };
  }
  const fixed = args.length > 4 && args[1] === "input" ? [`Joined ${args.length - 3} parts into one text, as adb would have typed only the first.`] : [];
  if (/[^\x20-\x7e]/.test(raw) || raw.length > 500) {
    fixed.push(pasteReason(raw));
    return { run: { paste: raw }, report: { typed: raw, typed_with: "paste", fixed, tip: INPUT_TEXT_TIP } };
  }
  if (raw.includes(" ")) fixed.push("Spaces sent as %s.");
  const special = [...new Set(raw.match(/[\\'"`$&|;<>()*?!#~{}[\]]/g) ?? [])];
  if (special.length) fixed.push(`Escaped shell characters ${special.join(" ")}.`);
  /** @type {InputTextReport} */
  // %s is not escaped, so the device still types it as a space: report that.
  const report = { typed: raw.replace(/%s/g, " "), typed_with: "input_text", fixed, ...(fixed.length ? { tip: INPUT_TEXT_TIP } : {}) };
  return { run: { shell: ["shell", "input", "text", inputTextArg(raw)] }, report };
}

/** @typedef {{ typed: string, typed_with: "input_text" | "paste", fixed: string[], note?: string, tip?: string }} InputTextReport */

/** @param {string} text */
const pasteReason = text => text.length > 500 ? "Long text: pasted in one step instead of one key per letter."
  : "Non-ASCII text: pasted, because input text types ASCII only.";

const INPUT_TEXT_TIP = 'Send the plain text as one argument, ["shell","input","text","your text"]: Emuly escapes it. ["text","…"] types any language.';

/** The text of an input text call, or null when the args are not one. @param {string[]} args */
function inputTextOf(args) {
  if (args[0] !== "shell") return null;
  if (args[1] === "input" && args[2] === "text" && args.length >= 4) return args.slice(3).join(" ");
  const one = args.length === 2 ? /^input\s+text\s+(.+)$/.exec(args[1]) : null;
  return one && !/[;|&]/.test(one[1]) ? one[1] : null;
}


/**
 * One part of a shell word: a single-quoted part (backslash literal), a double-quoted part with no
 * bare `$`, backtick or `"`, a backslash escape, or one plain character that the shell keeps as is.
 */
const WORD_PART = /'([^']*)'|"((?:[^"\\$`]|\\.)*)"|\\(.)|([^\s\\'"`$&|;<>()*?!#~{}[\]])/gy;

/**
 * What the device types when the agent escaped the text in full, or null when it did not.
 * Full means the device shell reads the text as one word, so `input text` gets all of it:
 * `'it'\''s'`, `'it'"'"'s'`, `"a b"`, `a\&b`, `hello%sworld`. A word that holds no quote,
 * `%s` or escape is plain text. `'a' and 'b'` and `hello world\!` are not one word: the shell
 * would split them or lose a part, so they are escaped here.
 * @param {string} raw
 * @returns {string | null}
 */
function escapedTyped(raw) {
  if (!/['"]|%s|\\[^A-Za-z0-9]/.test(raw)) return null;
  let typed = "";
  WORD_PART.lastIndex = 0;
  while (WORD_PART.lastIndex < raw.length) {
    const part = WORD_PART.exec(raw);
    if (!part) return null;
    // Inside double quotes sh removes a backslash only before $ ` " \; before anything else it stays.
    typed += part[1] ?? part[2]?.replace(/\\([$`"\\])/g, "$1") ?? part[3] ?? part[4];
  }
  return typed.replace(/%s/g, " ");
}

/** A screenshot is binary instead of JSON encoded.
 * @param {string[]} args @returns {boolean} */
export function isScreencap(args) {
  return args[0] === "exec-out" && args[1] === "screencap" && args[2] === "-p" && args.length === 3;
}

/** Pull and bugreport return file bytes and a Content-Disposition filename.
 * @param {string[]} args @returns {boolean} */
export function isDownload(args) {
  return args[0] === "pull" || args[0] === "bugreport";
}

/**
 * The size in bytes of a phone path, from `adb shell du -skL` (-L follows a symlink), so a pull that is too large is refused
 * before adb copies it to the codespace disk. Undefined when du gives no total; the check after the pull still runs.
 * @param {string} path @param {(args: string[]) => Promise<string>} run @returns {Promise<number | undefined>}
 */
export async function pullSize(path, run) {
  const quoted = `'${path.replace(/'/g, "'\\''")}'`;
  const output = await run(["shell", "du", "-skL", quoted]).catch(() => "");
  const total = /^(\d+)\s/.exec(output.trim().split("\n").at(-1) ?? "");
  return total ? Number(total[1]) * 1024 : undefined;
}

/** Validate the runner's JSON result before handing it to a client.
 * @param {unknown} value */
export function adbResult(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Invalid adb response.");
  const result = /** @type {Record<string, unknown>} */ (value);
  if (!Number.isInteger(result.exit_code) || typeof result.stdout !== "string" || typeof result.stderr !== "string") {
    fail("Invalid adb response.");
  }
  const out = { exit_code: /** @type {number} */ (result.exit_code), stdout: /** @type {string} */ (result.stdout), stderr: /** @type {string} */ (result.stderr) };
  // The runner saw bytes that are not text (a binary file read with cat).
  if (result.binary_output === true) Object.assign(out, { binary_output: true });
  // TalkBack was on when the command ran (talkback-route.mjs).
  if (result.talkback_on === true) Object.assign(out, { talkback_on: true });
  // The runner's input text report (planInputText). Only known fields pass.
  const report = /** @type {Record<string, unknown> | undefined} */ (result.input_text);
  if (report && typeof report === "object" && typeof report.typed === "string" && Array.isArray(report.fixed)) {
    return { ...out, input_text: { typed: report.typed, typed_with: report.typed_with === "paste" ? "paste" : "input_text",
      fixed: report.fixed.filter(item => typeof item === "string").slice(0, 5),
      ...(typeof report.note === "string" ? { note: report.note } : {}), ...(typeof report.tip === "string" ? { tip: report.tip } : {}) } };
  }
  return out;
}
