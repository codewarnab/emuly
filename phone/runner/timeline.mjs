import { createWriteStream } from "node:fs";
import { open } from "node:fs/promises";
import { once } from "node:events";
import { createTyped, hasCodeWord, isDigit, isSafeText, safeId, safeText } from "./timeline-text.mjs";

const MAX_BYTES = 4 * 1024 * 1024, MAX_ROWS = 10000, MAX_QUEUE = 128 * 1024, MAX_ROW_BYTES = 4096;
const MAX_CONTROLS = 20, MAX_CHANGES = 10, MAX_UPDATES = 8;
/**
 * A reader that just connected can have no root window for a moment. Read again soon: after 300 ms with
 * no read it disconnects (UiReader.java), and the next read would meet the same problem.
 */
const ROOT_RETRY_MS = 70, ROOT_TRIES = 10;
/** A busy reader, or a web page that Chrome turns on again: look again soon, and log a gap only when that does not help. */
const BUSY_RETRY_MS = 300, BUSY_TRIES = 4, WEB_TRIES = 12;
/** An app that draws its screen again can have almost no controls for a moment. Look again this soon. */
const BLANK_RETRY_MS = 120;
/** After a read this long, the picture at its end can be newer than what it read. */
const SLOW_READ_MS = 250;
/** An app can keep a closed page at a height of 1 px (React Native). A box this thin shows no text. */
const THIN_PX = 4;
/** After this long without a good read, the log has a gap. */
const BLIND_MS = 1500;
/** The video clock is checked again over this long. */
const LEAD_WINDOW_MS = 3000;
/** Rows this close after the end of the video move to its end. */
const END_MS = 1500;
/** After TEXT_FREE quick changes, one control writes a new text at most this often (a clock, a timer, a progress text). */
const TEXT_EVERY_MS = 2000, TEXT_FREE = 3;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const PASSWORD = "Password field", INPUT = "Input field";
const roles = new Set(["Button", "Switch", "CheckBox", "ProgressBar", "RadioButton", "ToggleButton", "ImageButton", "ImageView", "Image", "TextView",
  "CheckedTextView", "Spinner", "RatingBar", "WebView", "SeekBar", "View"]);
const allRoles = new Set([...roles, PASSWORD, INPUT]);
/** These say something with no text and no id. */
const speaking = new Set(["ProgressBar", "SeekBar", "Switch", "CheckBox", "RadioButton", "ToggleButton", "ImageButton", "Button", "Spinner", "RatingBar", PASSWORD, INPUT]);
const STATES = ["checked", "selected", "disabled"];
const actions = new Map([["tap","tap"], ["swipe","swipe"], ["keyevent","key"], ["text","type"]]);

// No raw shell strings, key values or typed text reach the writer.
export function adbAction(args) {
  if (args[0] === "text") return "type";
  if (args[0] !== "shell" || args[1] !== "input") return;
  const kind = actions.get(args[2]);
  if (kind === "type") return kind;
  if (kind === "key") return args.length === 4 && /^\w+$/.test(args[3]) ? kind : undefined;
  if (kind && (kind === "tap" ? args.length === 5 : [7,8].includes(args.length)) &&
      args.slice(3).every(n => /^-?\d+$/.test(n))) return kind;
}

/** Leaves out empty fields, so a row stays short. */
const compact = item => Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined && value.length !== 0));

/**
 * The screen as the log may show it, from top to bottom. Everything later works on this result only, so the
 * private text of a control stops here.
 * @returns {{ item: any, sig: string, owner: string, bounds: number[], clickable: boolean, shown: boolean }[]}
 */
export function project(tree, { text: withText = true, typed = null } = {}) {
  const nodes = tree.nodes.slice(0, 256);
  const codes = nodes.some(node => node.flags?.includes("password") || [node.text, node.desc, node.id?.replace(/^.*:id\//, "")].some(hasCodeWord));
  // The keys of a PIN pad: a tap on "7" would show the PIN one digit at a time.
  const pad = codes && nodes.filter(node => isDigit(node.text) || isDigit(node.desc)).length >= 4;
  const rows = nodes.map(node => {
    const flags = node.flags ?? [], name = node.class ?? "";
    const password = flags.includes("password"), input = flags.includes("editable") || /(?:EditText|AutoCompleteTextView)$/.test(name);
    const role = password ? PASSWORD : input ? INPUT : roles.has(name) ? name : "View";
    const key = pad && (isDigit(node.text) || isDigit(node.desc));
    const options = { codes, pad, typed };
    const text = withText && !password && !input ? key ? "[code]" : safeText(node.text, options) : undefined;
    const desc = withText && !password && !input && !key ? safeText(node.desc, options) : undefined;
    const item = compact({ role, text, desc: desc === text ? undefined : desc, id: password || key ? undefined : safeId(node.id),
      state: STATES.filter(flag => flags.includes(flag)) });
    const clickable = flags.includes("clickable");
    const plain = role === "View" || role === "ImageView";
    const thin = node.bounds && Math.min(node.bounds[2] - node.bounds[0], node.bounds[3] - node.bounds[1]) < THIN_PX;
    const shown = !thin && Boolean(item.text || item.desc || speaking.has(role) || !plain && item.state);
    return { item, sig: JSON.stringify(item), owner: JSON.stringify([tree.package, role, item.id]), bounds: node.bounds ?? [0, 0, 0, 0], clickable, shown };
  });
  // A plain box with only an id is layout. Keep one that takes taps, when no text in it says what it is.
  for (const row of rows) {
    if (!row.shown && row.clickable && row.item.id) row.shown = !rows.some(other => other !== row && (other.item.text || other.item.desc) && inside(other.bounds, row.bounds));
  }
  return rows.map((row, i) => ({ row, i })).sort((a, b) => a.row.bounds[1] - b.row.bounds[1] || a.row.bounds[0] - b.row.bounds[0] || a.i - b.i).map(({ row }) => row);
}

// Multiset comparison keeps duplicate rows and ignores reorder and coordinate jitter.
function difference(a, b) {
  const counts = new Map();
  for (const { sig } of b) counts.set(sig, (counts.get(sig) ?? 0) + 1);
  return a.filter(({ sig }) => {
    if (!counts.get(sig)) return true;
    counts.set(sig, counts.get(sig) - 1);
    return false;
  });
}

function only(rows, key) {
  const found = new Map();
  for (const row of rows) { const k = key(row); if (k !== undefined) found.set(k, found.has(k) ? null : row); }
  return found;
}
const samePlace = (a, b) => Math.abs(a.bounds[1] - b.bounds[1]) <= 2 &&
  (Math.abs(a.bounds[0] - b.bounds[0]) <= 2 || Math.abs(a.bounds[0] + a.bounds[2] - b.bounds[0] - b.bounds[2]) <= 4);

/**
 * Finds the controls that changed and did not come or go. By id when only one control has it. A control
 * with no id (Compose, React Native, web) counts as the same one at the same place.
 * Takes the pairs out of `added` and `removed`.
 */
function pairs(before, next, added, removed) {
  const byId = row => row.item.id ? row.owner : undefined;
  const oldIds = only(before, byId), newIds = only(next, byId);
  const few = added.length <= 3;
  const result = [];
  for (let i = 0; i < added.length; i++) {
    const row = added[i];
    // The rows of a list share an id. A scroll changes many of them, so use the place only for a few.
    const old = newIds.get(row.owner) && oldIds.get(row.owner) || (!row.item.id || few) &&
      removed.find(other => other.owner === row.owner && samePlace(other, row));
    const j = removed.indexOf(old);
    if (j < 0) continue;
    added.splice(i--, 1);
    removed.splice(j, 1);
    result.push([old, row]);
  }
  return result;
}

function updates([old, row]) {
  const { state = [], ...item } = row.item, { state: was = [] } = old.item;
  const result = [];
  for (const field of ["text", "desc"]) {
    if (old.item[field] === row.item[field]) continue;
    const { [field]: value, ...rest } = item;
    result.push(compact({ ...rest, field, from: old.item[field], value }));
    if (field === "text") break; // A new description then says the same again.
  }
  for (const flag of STATES) {
    if (state.includes(flag) !== was.includes(flag))
      result.push(flag === "disabled" ? { ...item, field: "enabled", value: !state.includes(flag) } : { ...item, field: flag, value: state.includes(flag) });
  }
  return result;
}

const items = rows => rows.map(row => row.item);
const whole = rows => ({ kind: "screen", controls: items(rows.slice(0, MAX_CONTROLS)), omitted: Math.max(0, rows.length - MAX_CONTROLS) });
/** Most of the controls went away: another page, or an app that draws its screen again. */
function replaced(previous, next) {
  const before = previous.filter(row => row.shown), now = next.filter(row => row.shown);
  const gone = difference(before, now).length;
  return gone >= 8 && gone > before.length / 2 ? { blank: now.length < Math.max(4, before.length / 4) } : null;
}
/** The event between two screens, or undefined. `quiet` can hold back the text change of a control for now: `held` then gets it, with its old row. */
export function diff(previous, next, quiet = () => false, held = new Map()) {
  const now = next.filter(row => row.shown);
  // For a new page, what it shows says more than a list of what went away.
  if (!previous || replaced(previous, next)) return whole(now);
  const before = previous.filter(row => row.shown);
  const added = difference(now, before), removed = difference(before, now);
  const updated = [];
  for (const pair of pairs(before, now, added, removed)) {
    const changes = updates(pair);
    if (changes.every(change => ["text", "desc"].includes(change.field)) && quiet(pair[1])) {
      held.set(pair[1], pair[0]);
    } else updated.push(...changes);
  }
  if (added.length || removed.length || updated.length) return { kind: "change", added: items(added.slice(0, MAX_CHANGES)), removed: items(removed.slice(0, MAX_CHANGES)),
    ...(updated.length ? { updated: updated.slice(0, MAX_UPDATES) } : {}),
    omitted: Math.max(0, added.length - MAX_CHANGES) + Math.max(0, removed.length - MAX_CHANGES) + Math.max(0, updated.length - MAX_UPDATES) };
}

/** Takes items off the longest list until the row fits. One long row must not stop the log. */
function fit(row) {
  const lists = ["controls", "added", "removed", "updated"].filter(key => row[key]);
  let line = JSON.stringify(row);
  while (Buffer.byteLength(line) > MAX_ROW_BYTES) {
    const longest = lists.reduce((a, b) => row[b].length > row[a].length ? b : a);
    if (!row[longest].length) break;
    row[longest].pop();
    row.omitted = (row.omitted ?? 0) + 1;
    line = JSON.stringify(row);
  }
  return line;
}

const area = ([l, t, r, b]) => (r - l) * (b - t);
const inside = ([l, t, r, b], [L, T, R, B]) => l >= L && t >= T && r <= R && b <= B;
/** The control under a tap, as { role, text, desc, id }: the smallest one that takes taps, with the text in it. */
export function targetOf(rows, [x, y]) {
  const hits = rows.filter(({ bounds: [l, t, r, b] }) => x >= l && x < r && y >= t && y < b).sort((a, b) => area(a.bounds) - area(b.bounds));
  const hit = hits.find(row => row.clickable) ?? hits.find(row => row.shown);
  if (!hit) return;
  const { state: _, ...target } = hit.item;
  if (!target.text && !target.desc && ![INPUT, PASSWORD].includes(target.role)) {
    const label = rows.find(row => row !== hit && (row.item.text || row.item.desc) && inside(row.bounds, hit.bounds));
    if (label) target.text = label.item.text ?? label.item.desc;
  }
  return target.text || target.desc || target.id || speaking.has(target.role) ? target : undefined;
}

/** @param {{ path: string, sample?: () => Promise<any>, text?: boolean, clock?: () => number, mode?: string }} options text: false keeps app text out */
export function createTimeline({ path, sample, text = true, clock = () => performance.now(), mode = sample ? "sampled" : "actions_only" }) {
  // The bounded array doubles as a direct sequence index. Only projected rows are retained.
  const rows = [];
  let stream, pending = "", bytes = 0, flushTimer, sealed = false, partial = false, dropped = 0;
  // time = clock() + lead. The frame with the shortest delay gives the lead, because a late frame says nothing about now.
  let lead, leadWindow, blindSince, lastAction, lastBegan = Infinity, previous, timer, dirtyAt, reading = false, nextRead = 0, lastChange;
  let gaps = 0, misses = 0, blankAt = 0, rootTries = 0, busyTries = 0, busyReason, blockedUntil = 0, running, lastPicture;
  let screen = [], screenAt = -Infinity, held, recheck, blank, changedAt, readAfterGap = true;
  const typed = createTyped(), writtenAt = new Map();
  const time = () => Math.max(rows.at(-1)?.t_s ?? 0, Math.round(clock() + lead) / 1000);
  const fail = () => { partial = true; sealed = true; clearTimeout(timer); clearTimeout(recheck); clearTimeout(flushTimer); typed.clear(); };
  function flush() {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    if (pending && !stream.destroyed) stream.write(pending);
    pending = "";
  }
  function index(row) {
    rows.push(row);
    if (row.kind === "change") lastChange = row;
    if (row.kind === "gap") gaps++;
    if (row.kind === "gap") partial = true; // A row with `omitted` says itself what is missing.
  }
  function append(event) {
    if (sealed || lead === undefined) return;
    const row = { seq: rows.length + 1, t_s: time(), ...event };
    const line = fit(row) + "\n";
    const size = Buffer.byteLength(line);
    if (event.reason !== "storage_limit" && (rows.length >= MAX_ROWS - 1 ||
        bytes + size > MAX_BYTES - 256 || stream.writableLength + pending.length + size > MAX_QUEUE - 256)) {
      dropped++;
      gap("storage_limit");
      fail();
      return;
    }
    bytes += size;
    index(row);
    pending += line;
    if (pending.length >= 32768) flush();
    else flushTimer ??= setTimeout(flush, 250);
    return row;
  }
  /** With `keep`, the last screen that we read is still a good one to compare with. */
  function gap(reason, keep = false) {
    // The screen between from_s and this row was not read: what came and went there is only in the video.
    const from = blindSince === undefined || ["clock_shift", "storage_limit"].includes(reason) ? undefined : Math.min(time(), Math.max(0, Math.round(blindSince + lead) / 1000));
    misses++;
    if (!keep && reason !== "storage_limit") release();
    if (!keep) { previous = lastAction = blindSince = blank = held = undefined; screen = []; }
    if (rows.at(-1)?.reason !== reason || readAfterGap) append({ kind: "gap", reason, ...(from === undefined ? {} : { from_s: from }) });
    readAfterGap = false;
  }
  /** The held texts, as they were at the last read. Before a row that ends their control, or that did not cause them. */
  function release() {
    if (!held) return;
    const { rows: latest, at, from, cause } = held;
    held = undefined;
    const event = diff(previous, latest);
    previous = latest;
    write(event && { ...event, t_s: Math.max(rows.at(-1)?.t_s ?? 0, at), ...from }, cause);
  }
  function write(event, cause) {
    if (!event) return;
    if (cause && time() - cause.t_s <= 5) {
      event.after = cause.seq;
      event.action = cause.action;
    }
    append(event);
  }
  /** With `last`, nothing is held back: the recording ends. */
  async function observe(last = false) {
    timer = dirtyAt = undefined;
    reading = true;
    nextRead = clock() + 250;
    const action = lastAction, startedAt = clock();
    let changed = changedAt;
    changedAt = undefined;
    blindSince ??= startedAt;
    try {
      const tree = await sample();
      if (sealed) return;
      if (tree.nodes.length > 256) partial = true;
      rootTries = busyTries = 0;
      const next = project(tree, { text, typed: typed.pattern });
      if (!last && !blank && previous && replaced(previous, next)?.blank) {
        blankAt = time();
        changedAt = changed ?? changedAt;
        blank = next; // It can be a page that is still opening. Read it once more.
        dirtyAt ??= clock();
        nextRead = clock() + BLANK_RETRY_MS;
        return;
      }
      blank = undefined;
      const at = screenAt = clock();
      const quiet = row => {
        // A control that keeps changing waits, but not after a new action.
        const key = row.item.id ? row.owner : `${row.owner} ${row.bounds[0] + row.bounds[2]} ${row.bounds[1]}`;
        const written = writtenAt.get(key), same = written !== undefined && written.action === action, ago = at - written?.at;
        if (!last && same && written.count >= TEXT_FREE && ago < TEXT_EVERY_MS) return true;
        if (writtenAt.size > 512) writtenAt.clear();
        writtenAt.set(key, { at, action, count: same && ago < 2 * TEXT_EVERY_MS ? written.count + 1 : 1 });
        return false;
      };
      // A picture can show the change from here on.
      // A slow read with no picture before it, for example after a tap: the change came while it ran.
      changed ??= at - startedAt > SLOW_READ_MS ? startedAt : undefined;
      const from = changed === undefined ? {} : { from_s: Math.min(time(), Math.max(0, Math.round(changed + lead) / 1000)) };
      let waiting = new Map(), event = diff(previous, next, quiet, waiting);
      if (held && event && (event.kind === "screen" || event.removed.length)) { release(); waiting = new Map(); event = diff(previous, next, quiet, waiting); }
      // Screens can come and go while the reads are slow or fail. Say so.
      if (at - blindSince > BLIND_MS) gap("reader_busy", true);
      blindSince = undefined;
      clearTimeout(recheck);
      if (waiting.size) recheck = setTimeout(dirty, TEXT_EVERY_MS);
      // The log knows the old text of a held control. The next event then has the full change.
      previous = waiting.size ? next.map(row => waiting.has(row) ? { ...row, item: waiting.get(row).item, sig: waiting.get(row).sig } : row) : next;
      screen = next;
      readAfterGap = true;
      // An action gets its row when its command ends. A read that started after the command shows its result.
      const cause = action === lastAction || lastBegan <= startedAt ? lastAction : undefined;
      write(event && { ...event, ...from }, cause);
      held = waiting.size ? { rows: next, at: time(), from, cause } : undefined;
      if (tree.stale) dirtyAt ??= clock();
    } catch (error) {
      if (sealed) return;
      changedAt = changed ?? changedAt;
      // Look again even if Android has already stopped sending frames.
      const noRoot = error?.lost || error?.message === "UI reader: IllegalStateException";
      if (noRoot && ++rootTries < ROOT_TRIES) {
        dirtyAt ??= clock();
        return;
      }
      rootTries = 0;
      busyReason = error?.lost ? "reader_busy" : noRoot ? "no_window" : error?.reason === "accessibility" ? "accessibility" : error?.reason === "web" ? "web_page" : "reader_busy";
      if (["reader_busy", "web_page"].includes(busyReason) && ++busyTries < (busyReason === "web_page" ? WEB_TRIES : BUSY_TRIES)) {
        nextRead = clock() + BUSY_RETRY_MS;
        if (busyReason === "reader_busy") blockedUntil = nextRead;
        dirtyAt ??= clock();
        return;
      }
      busyTries = 0;
      gap(busyReason);
      nextRead = blockedUntil = clock() + 1000;
      // The screen can be still by then, and nobody has read it. A page that stays empty waits for a new picture.
      if (busyReason !== "web_page") dirtyAt ??= clock();
    } finally {
      reading = false;
      if (rootTries && !sealed) schedule(ROOT_RETRY_MS);
      else if (dirtyAt !== undefined) dirty();
    }
  }
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(() => { running = observe(); }, Math.max(0, ms));
  }
  function dirty() {
    if (!sample || sealed || lead === undefined) return;
    dirtyAt ??= clock();
    if (reading || rootTries) return; // A retry has its own, shorter time.
    clearTimeout(recheck);
    schedule(Math.max(nextRead, Math.min(clock() + 120, dirtyAt + 500)) - clock());
  }
  /**
   * Call before the video ends. A change just before the stop still waits for its read, so do that read
   * now, while the video can show it. With nothing to read, or a busy reader, it returns at once.
   */
  async function settle(ms) {
    const end = clock() + ms;
    const pending = () => !sealed && (reading || dirtyAt !== undefined || held) && clock() >= blockedUntil && clock() < end;
    for (let last = false; pending() && !last;) {
      if (!reading) {
        if (rootTries) await wait(Math.min(ROOT_RETRY_MS, end - clock()));
        if (!pending()) return;
        if (!reading) { clearTimeout(timer); running = observe(true); }
        last = true;
      }
      await Promise.race([running, wait(end - clock())]);
      if (rootTries) last = false;
    }
  }
  function video(ms, picture) {
    if (sealed) return;
    const seen = ms - clock();
    if (lead === undefined) {
      lead = seen;
      stream = createWriteStream(path, { flags: "wx", mode: 0o600 });
      stream.on("error", fail);
    }
    lead = Math.max(lead, seen);
    // Frames that are all late for this long are not late: the video lost time, for example at a restart of the encoder.
    if (!leadWindow) leadWindow = { from: clock(), lead: seen };
    leadWindow.lead = Math.max(leadWindow.lead, seen);
    if (clock() - leadWindow.from >= LEAD_WINDOW_MS) {
      const lost = lead - leadWindow.lead;
      lead = leadWindow.lead;
      if (lost > 500) { lastAction = undefined; gap("clock_shift", true); }
      leadWindow = undefined;
    }
    if (picture === undefined || picture !== lastPicture) {
      changedAt ??= clock();
      dirty();
    }
    lastPicture = picture;
  }
  /** The control at a point. Ask before the tap runs: after it, the screen can be another one. */
  function target(point) {
    // The last read is old, and the picture changed after it.
    if (sealed || clock() - screenAt > 1000 && (reading || dirtyAt !== undefined)) return;
    return targetOf(screen, point);
  }
  /**
   * @param {string | undefined} kind
   * @param {string} [source]
   * @param {any} [at] the control, see target()
   * @param {number} [began] clock() when the command started
   */
  function action(kind, source = "adb", at, began = clock()) {
    if (!["tap","swipe","key","type","touch"].includes(kind)) return;
    if (kind !== "type") typed.end();
    release(); // It changed before this action.
    if (blank?.some(row => row.shown)) { // This action can close the page before the second read.
      const event = diff(previous, blank);
      write(event && { ...event, t_s: blankAt }, lastAction); // Reads can hang since then.
      previous = blank;
    }
    blank = undefined;
    screen = [];
    lastAction = append({ kind: "action", action: kind, source, ...(at ? { target: at } : {}) });
    lastBegan = began;
    dirty();
  }
  /** Tell this before the text is typed, so no read can show it first. */
  const typing = value => { if (!sealed) typed.add(value); };
  /** Backspace. */
  const erasing = () => { if (!sealed) typed.erase(); };
  async function finish() {
    if (busyTries) gap(busyReason); // The last read failed, and no later one came.
    sealed = true;
    screen = [];
    typed.clear();
    clearTimeout(timer);
    clearTimeout(recheck);
    if (!stream) { partial = true; return; }
    if (reading || dirtyAt !== undefined || held) partial = true;
    flush();
    if (stream.closed) return;
    const timeout = setTimeout(() => { fail(); stream.destroy(); }, 150);
    try {
      const closed = once(stream, "close");
      stream.end();
      await closed;
    } catch { fail(); }
    finally { clearTimeout(timeout); }
  }
  function trim(ms) {
    // The last frames can still be on their way at the stop, so the video ends a moment before the log.
    for (const row of rows) if (row.t_s * 1000 > ms && row.t_s * 1000 <= ms + END_MS) row.t_s = Math.floor(ms) / 1000;
    while (rows.length && rows.at(-1).t_s * 1000 > ms + 0.001) {
      if (rows.pop().kind === "gap") gaps--;
      partial = true;
      dropped++;
    }
    if (lastChange?.seq > rows.length) lastChange = rows.findLast(row => row.kind === "change");
  }
  async function restore(meta, ms) {
    sealed = true;
    partial = meta.coverage !== "ok";
    misses = meta.misses ?? 0;
    dropped = meta.dropped ?? 0;
    let file;
    try {
      file = await open(path, "r");
      if ((await file.stat()).size > MAX_BYTES) return fail();
      const lines = (await file.readFile("utf8")).split("\n");
      if (lines.pop()) partial = true;
      for (const line of lines) {
        const row = JSON.parse(line);
        if (!validRow(row, rows) || Buffer.byteLength(line) > MAX_ROW_BYTES || rows.length >= MAX_ROWS) return fail();
        index(row);
      }
      if (rows.length !== meta.event_count) partial = true;
    } catch { fail(); }
    finally { await file?.close(); trim(ms); }
  }
  function status() {
    return { version: 2, mode, text, coverage: partial ? rows.length ? "partial" : "unavailable" : "ok", event_count: rows.length, gaps, misses, dropped };
  }
  function page(after, limit, cap) {
    const events = [];
    const result = { ...status(), events, next_after: null };
    if (lastChange && lastChange.seq > after) result.last_change = lastChange;
    for (const row of rows.slice(after, after + limit)) {
      events.push(row);
      result.next_after = row.seq < rows.length ? row.seq : null;
      const large = () => Buffer.byteLength(JSON.stringify(result)) > cap;
      if (events.length === 1 && large()) delete result.last_change; // The first event always fits alone.
      if (events.length > 1 && large()) {
        events.pop();
        result.next_after = events.at(-1).seq;
        break;
      }
    }
    if (result.next_after === null) delete result.last_change;
    return result;
  }
  return { video, action, now: clock, target, typing, erasing, settle, finish, restore, trim, status, page, event: seq => rows[seq - 1], after: seq => rows.slice(seq) };
}

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
/** A control as compact() writes it, with `extra` keys that the caller checks. */
const isControl = (item, extra = []) => isRecord(item) && allRoles.has(item.role) &&
  Object.keys(item).every(key => ["role", "text", "desc", "id", "state", ...extra].includes(key)) &&
  ["text", "desc", "id"].every(key => item[key] === undefined || isSafeText(item[key])) &&
  (item.state === undefined || Array.isArray(item.state) && item.state.every(flag => STATES.includes(flag)));
const isUpdate = item => isControl(item, ["field", "from", "value"]) && (["text", "desc"].includes(item.field)
  ? [item.from, item.value].every(value => value === undefined || isSafeText(value))
  : ["enabled", "checked", "selected"].includes(item.field) && item.from === undefined && typeof item.value === "boolean");
const isList = (value, check) => Array.isArray(value) && value.every(item => check(item));

/** An app tells its new text before it draws it. On a busy phone, Chrome drew it up to 0.95 s later. */
const DRAW_S = 1;
/** Just before the first picture of the next change. */
const BEFORE_S = 0.02;
/** The video time that shows a row: after the app drew it, and before the picture changes again (from_s of the next row). */
export function pictureTime(row, later, end) {
  if (row.kind !== "screen" && row.kind !== "change") return row.t_s;
  const next = later.find(item => item.kind !== "gap");
  const limit = next?.from_s === undefined ? next?.t_s ?? end : next.from_s - BEFORE_S;
  return Math.round(Math.max(Math.min(row.from_s ?? row.t_s, row.t_s), Math.min(row.t_s + DRAW_S, limit, end)) * 1000) / 1000;
}

/** Rows come back from a file in the codespace, so check them as input. */
function validRow(row, rows) {
  if (!isRecord(row) || row.seq !== rows.length + 1 || !Number.isFinite(row.t_s) || row.t_s < (rows.at(-1)?.t_s ?? 0)) return false;
  if (row.after !== undefined && (!Number.isSafeInteger(row.after) || rows[row.after - 1]?.kind !== "action")) return false;
  if (row.from_s !== undefined && !(Number.isFinite(row.from_s) && row.from_s >= 0 && row.from_s <= row.t_s && row.kind !== "action")) return false;
  if (row.omitted !== undefined && !Number.isSafeInteger(row.omitted)) return false;
  if (row.action !== undefined && !["type","tap","key","swipe","touch"].includes(row.action)) return false;
  const kinds = {
    screen: { keys: ["controls"], ok: () => isList(row.controls, isControl) },
    change: { keys: ["added", "removed", "updated"], ok: () => isList(row.added, isControl) && isList(row.removed, isControl) &&
      (row.updated === undefined || isList(row.updated, isUpdate)) },
    gap: { keys: ["reason"], ok: () => ["reader_busy","web_page","clock_shift","storage_limit","no_window","accessibility"].includes(row.reason) },
    action: { keys: ["source", "target"], ok: () => ["adb","stream"].includes(row.source) && (row.target === undefined || isControl(row.target)) },
  };
  if (typeof row.kind !== "string" || !Object.hasOwn(kinds, row.kind)) return false;
  const { keys, ok } = kinds[row.kind];
  return Object.keys(row).every(key => ["seq","kind","t_s","from_s","after","action","omitted", ...keys].includes(key)) && ok();
}
