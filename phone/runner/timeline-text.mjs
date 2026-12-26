// Which screen text the recording timeline may keep. Pure functions: no file, no device, no clock.
// Why real text and not a list of safe labels: docs/decisions/recording-timeline-text.md.
//
// The rules find common secrets, not all private data: a name or a chat message stays. So the timeline
// is opt-in, and a start with timeline_text=false keeps no app text at all.

export const MAX_TEXT = 120;
const MAX_ID = 64;
/** Longer input is cut before the patterns run. Only MAX_TEXT of it could stay anyway. */
const MAX_INPUT = 4000;

// Control characters (also terminal escapes), direction marks and other invisible characters. Also the icons of
// an icon font (\p{Co}): they are only empty boxes in a log.
const UNSAFE = /[\p{Cc}\p{Co}\u200b\u200e\u200f\u061c\u2028-\u202e\u2060-\u2069\ufeff]/u;
const UNSAFE_ALL = new RegExp(UNSAFE.source, "gu");

/** One line of visible characters. */
const clean = value => value.slice(0, MAX_INPUT).replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(UNSAFE_ALL, " ").replace(/\s+/g, " ").trim();

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** At most `max` UTF-16 units and "…", without cutting a character in two. */
function cut(value, max) {
  if (value.length <= max) return value;
  let end = 0;
  for (const { index, segment } of graphemes.segment(value.slice(0, max + 32))) {
    if (index + segment.length > max - 1) break;
    end = index + segment.length;
  }
  return `${value.slice(0, end)}…`;
}

/** A text the timeline can hold: used when a log is read back from the disk. */
export const isSafeText = value => typeof value === "string" && value.length > 0 && value.length <= MAX_TEXT && !UNSAFE.test(value);

const CODE_WORDS = /(?<![\p{L}\p{N}])(?:codes?|otps?|pin|passcodes?|passwords?|verification|verify|2fa|one[ -]time|código|codigo|kode|कोड|ओटीपी)(?![\p{L}\p{N}])|验证码|驗證碼|認証コード|確認コード|인증/iu;
/** Does the screen ask for or show a one-time code or PIN? Short numbers are hidden there. */
export const hasCodeWord = value => typeof value === "string" && CODE_WORDS.test(value.slice(0, MAX_INPUT).replaceAll("_", " ").replace(/(\p{Ll})(?=\p{Lu})/gu, "$1 "));
/** A key of a PIN pad, or one box of a code: "7", or "7 PQRS". */
export const isDigit = value => typeof value === "string" && /^\d(?:\s*[A-Z]{2,4}|\s*\+)?$/.test(value.trim());

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const n = Number(digits.at(-1 - i)) * (i % 2 ? 2 : 1);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
}

const TOKENS = [
  /\beyJ[\w-]{8,}(?:\.[\w-]*){1,2}/g, // JWT
  /\b(?:gh[pousr]_|github_pat_|glpat-|xox[a-z]-|sk-|sk_|pk_|rk_|AKIA|ASIA|AIza|ya29\.|emuly_)[\w./-]{8,}/g,
  /(?<=\bbearer\s)[\w.~+/=-]{8,}/gi,
];
/** Long and with both letters and digits: no word looks like that. */
const RANDOM = /(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{24,}(?![\w-])/g;
const PHONES = [
  /(?<![\w.])\+\d(?:[\s().-]{0,2}\d){7,14}(?!\d)/g,
  /(?<![\w.,$€£₹¥-])\(?\d{3}\)?[\s.-]{1,2}\d{3}[\s.-]\d{4}(?![\w-])/g,
  /(?<![\w.,$€£₹¥-])\d{5}[\s-]\d{5}(?![\w-])/g,
  /(?<![\w.,$€£₹¥-])\d{10,12}(?![\w-])/g,
];
/** The same with spaces between the digits: "4 8 2 9 1 3" or "48 29 13". */
const SPACED_CODE = /(?<![\w.,/$€£₹¥:-]|\d )(?:\d(?: \d){3,7}|\d{2}(?: \d{2}){1,3})(?![\w:/%-]|[.,]\d| \d)/g;
/** On a PIN pad, each number can be a part of the PIN that the user enters. */
const ANY_NUMBER = /\d(?:[ -]?\d)*/g;
const CODE = /(?<![\w.,/$€£₹¥]|\d[:-])(?:\d{4,8}|\d{3}[ -]\d{3})(?![\w:/%-]|[.,]\d)/g;

/**
 * @param {string} value
 * @param {{ codes?: boolean, pad?: boolean, typed?: ((text: string) => string) | null }} options codes: hide short numbers, see hasCodeWord(). pad: hide each number. typed: see createTyped()
 */
function hide(value, { codes = false, pad = false, typed = null } = {}) {
  let text = value;
  if (typed) text = typed(text);
  // The user name, password, query and fragment of a URL, also of one without "https://" (an address bar).
  text = text.replace(/\b([a-z][a-z0-9+.-]{1,15}:\/\/)[^\s/@?#]+@/gi, "$1")
    .replace(/((?:\b[a-z][a-z0-9+.-]{1,15}:\/\/|\b(?:[\w-]{1,63}\.){1,6}[a-z]{2,24}(?=[/?#:]))[^\s?#]*)[?#]\S*/gi, "$1");
  for (const pattern of TOKENS) text = text.replace(pattern, "[token]");
  text = text.replace(/[\w.%+-]{1,64}@(?:[\w-]{1,63}\.){1,6}[a-z]{2,24}/gi, "[email]").replace(RANDOM, "[token]");
  text = text.replace(/(?<![\w.,])\d(?:[ -]?\d){12,18}(?![\w-])/g, match => luhn(match.replace(/\D/g, "")) ? "[card]" : match);
  for (const pattern of PHONES) text = text.replace(pattern, "[phone]");
  if (pad) return text.replace(ANY_NUMBER, "[code]");
  return codes ? text.replace(CODE, "[code]").replace(SPACED_CODE, "[code]") : text;
}

/** Screen text or an icon description, ready for the log. undefined when nothing is left. */
export function safeText(value, options) {
  if (typeof value !== "string") return undefined;
  return cut(hide(clean(value), options), MAX_TEXT) || undefined;
}

/** "com.shop:id/add_to_cart" gives "add_to_cart". A web page can put any text in an id, so hide there too. */
export function safeId(value) {
  if (typeof value !== "string") return undefined;
  return cut(hide(clean(value).replace(/^[\w.]+:id\//, "")), MAX_ID) || undefined;
}

const LETTER = /[\p{L}\p{N}]/u;
/**
 * How much of `text` from `at` on is the start of a typed text, up to the end of a word. A screen can show only
 * a part of it: while the user still types, or in a short preview.
 */
function typedLength(text, at, { value, whole, latest }) {
  let same = 0, word = 0;
  const boundary = i => i === text.length || !LETTER.test(text[i]) || !LETTER.test(text[i - 1]);
  while (at + same < text.length && same < value.length && text[at + same].toLowerCase() === value[same].toLowerCase()) {
    same++;
    if (boundary(at + same)) word = same;
  }
  if (same === value.length && !whole) return text.length - at; // The rest was typed too, but is not kept.
  // One word of an older text can also be a label of the app.
  const enough = latest ? MIN_TYPED : Math.max(MIN_TYPED, Math.min(20, value.length / 2));
  return word >= enough ? word : 0;
}
/** A part from the middle of a typed text needs this many characters and two words, so it is no label of the app. */
const MIN_PART = 12;
const HEAD = 6;
/** Where each word of a typed text starts, by its first HEAD characters. */
function wordStarts(value) {
  const starts = new Map(), seen = new Set(), lower = value.toLowerCase();
  if (lower.length !== value.length) return starts; // A few letters get longer. The text from its start is still found.
  for (let i = 1; i + HEAD <= value.length; i++) {
    if (!LETTER.test(value[i]) || LETTER.test(value[i - 1])) continue;
    // In a repeated text, the first of equal parts gives the longest match. So one text never needs many compares.
    const head = lower.slice(i, i + HEAD), part = lower.slice(i, i + 40);
    if (seen.has(part)) continue;
    seen.add(part);
    if (starts.has(head)) starts.get(head).push(i);
    else starts.set(head, [i]);
  }
  return starts;
}
/** How much of `text` from `at` on is a part from the middle of a typed text, for example its second line or a preview. */
function partLength(text, at, { value, starts }) {
  let best = 0;
  for (const from of starts.get(text.slice(at, at + HEAD).toLowerCase()) ?? []) {
    let same = 0, word = 0;
    while (at + same < text.length && from + same < value.length && text[at + same].toLowerCase() === value[from + same].toLowerCase()) {
      same++;
      if (at + same === text.length || !LETTER.test(text[at + same]) || !LETTER.test(text[at + same - 1])) word = same;
    }
    if (word >= MIN_PART && word > best && /[^\p{L}\p{N}]+[\p{L}\p{N}]/u.test(text.slice(at, at + word))) best = word;
  }
  return best;
}
const MIN_TYPED = 4, MAX_TYPED = 100, MAX_TYPED_CHARS = 2000, MAX_LINES = 40;

/**
 * The text typed during one recording, in memory only. An app can show it again outside the input field.
 * The browser sends one letter at a time, so pieces that follow each other also count as one text.
 */
export function createTyped() {
  let entries = [], open = null, erased = false, hideTyped;
  const keepOne = (value, whole) => {
    const text = clean(value);
    if (text.length < MIN_TYPED || entries.some(entry => entry.value === text)) return;
    entries.push({ value: text, whole, starts: wordStarts(text) });
    if (entries.length > MAX_TYPED) entries.shift();
  };
  const linesOf = value => /[\r\n]/.test(value) ? value.split(/[\r\n]+/).filter(line => clean(line).length >= MIN_TYPED).slice(0, MAX_LINES) : [];
  /** An app can show each line in its own control. */
  const keep = value => {
    for (const line of linesOf(value)) keepOne(line, true);
    keepOne(value, value.length < MAX_TYPED_CHARS);
  };
  return {
    add(value) {
      if (typeof value !== "string" || !value) return;
      if (open) keep(value); // It can also be a text of its own.
      open = ((open ?? "") + value).slice(0, MAX_TYPED_CHARS);
      hideTyped = undefined;
    },
    /** Backspace: the text goes on without its last character. Call end() for the key after it, as for each key. */
    erase() {
      erased = true;
      if (!open) return;
      keep(open);
      open = open.slice(0, -1);
      hideTyped = undefined;
    },
    /** A tap or a key: the next text is a new one. */
    end() {
      if (erased) { erased = false; return; }
      if (open) { entries = entries.filter(entry => entry.value !== clean(open)); keep(open); }
      open = null;
    },
    clear() { entries = []; open = null; erased = false; hideTyped = undefined; },
    /** A function that hides the typed text in a clean text, or null. */
    get pattern() {
      if (hideTyped !== undefined) return hideTyped;
      const last = open && clean(open), all = entries.map((entry, i) => ({ ...entry, latest: !last && i === entries.length - 1 }));
      if (last?.length >= MIN_TYPED) all.push({ value: last, whole: open.length < MAX_TYPED_CHARS, latest: true, starts: wordStarts(last) },
        ...linesOf(open).map(line => ({ value: clean(line), whole: true, latest: true, starts: new Map() })));
      if (!all.length) return hideTyped = null;
      return hideTyped = text => {
        let result = "";
        for (let at = 0; at < text.length;) {
          const starts = at === 0 || !LETTER.test(text[at]) || !LETTER.test(text[at - 1]);
          const length = starts ? Math.max(...all.map(entry => Math.max(typedLength(text, at, entry), partLength(text, at, entry)))) : 0;
          result += length ? "[typed]" : text[at];
          at += length || 1;
        }
        return result;
      };
    },
  };
}

/**
 * The words that a shell command types with `input text`, for a command that planInputText() does not know: one with
 * more commands, or `input keyboard text`. Quotes and escapes are taken off roughly, which is enough to find the text again.
 * @param {string[]} args adb arguments
 */
export function shellTyped(args) {
  if (!["shell", "exec-out"].includes(args[0])) return [];
  const command = args.slice(1).join(" ");
  const unquote = value => value.trim().replace(/^(["'])(.*)\1$/, "$2");
  const texts = [...command.matchAll(/\binput\s+(?:[\w-]+\s+){0,4}?text\s+("[^"]*"|'[^']*'|[^;|&\n]+)/g)]
    .map(([, value]) => unquote(value).replace(/%s/g, " ").replace(/\\(.)/g, "$1"));
  // ADB Keyboard, an app that types what a broadcast says.
  for (const [, kind, rest] of command.matchAll(/\bADB_INPUT_(TEXT|B64)\b([^;|&\n]*)/g)) {
    const value = unquote(/--es\s+msg\s+("[^"]*"|'[^']*'|\S.*)/.exec(rest)?.[1] ?? "").replace(/\\(.)/g, "$1");
    if (value) texts.push(kind === "B64" ? Buffer.from(value, "base64").toString("utf8") : value);
  }
  const keys = [...command.matchAll(/\binput\s+(?:[\w-]+\s+){0,4}?keyevent\s+([^;|&\n]+)/g)].flatMap(([, list]) => list.trim().split(/\s+/)).map(keyLetter).join("");
  return keys ? [...texts, keys] : texts;
}

/** The letter, digit or space that an Android key types, or "". */
function keyLetter(key) {
  const name = String(key).replace(/^KEYCODE_/i, "").toUpperCase(), code = /^\d{2}$/.test(name) ? Number(name) : NaN;
  if (name === "SPACE" || code === 62) return " ";
  if (code >= 29 && code <= 54) return String.fromCharCode(97 + code - 29);
  if (code >= 7 && code <= 16) return String(code - 7);
  // "7" alone is key 7, which types 0.
  if (/^\d$/.test(name)) return /^KEYCODE_/i.test(String(key)) ? name : Number(name) >= 7 ? String(Number(name) - 7) : "";
  return /^[A-Z]$/.test(name) ? name.toLowerCase() : "";
}

/**
 * The texts that an agent-device request types: { method, params: { command: "fill", positionals: ["@e3", "text"] } },
 * also inside a batch. The first part of `fill` and `find` names the control.
 * @param {string} body
 */
export function agentDeviceTyped(body) {
  let value;
  try { value = JSON.parse(body); } catch { return []; }
  const texts = [], open = [value];
  for (let seen = 0; open.length && seen < 5000; seen++) {
    const item = open.pop();
    if (item === null || typeof item !== "object") continue;
    if (["type", "fill", "find"].includes(item.command)) {
      const words = Array.isArray(item.positionals) ? item.positionals.filter(word => typeof word === "string") : [];
      const from = item.command === "type" ? 0 : item.command === "fill" ? 1 : words.findIndex(word => word === "fill" || word === "type") + 1 || words.length;
      texts.push(...words.slice(from), words.slice(from).join(" "));
      for (const source of [item, item.input]) if (typeof source?.text === "string") texts.push(source.text);
    }
    open.push(...Object.values(item));
  }
  return [...new Set(texts)].filter(Boolean);
}
