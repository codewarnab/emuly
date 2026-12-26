// GET /ui?live=1: the elements for the phone page while an agent watches the live screen.
//
// snapshot() is the plain GET /ui for agents, with the same reader. It falls back to `uiautomator dump`.
//
// It keeps one UI reader open (ui-session.mjs) and answers when the screen changed and is still again.
// `uiautomator dump` takes 2 s, and fails on a moving screen. This takes milliseconds.
//
// Android lets one tool at a time use UiAutomation, and TalkBack stops while a tool holds it. So:
//  - the reader is open only while the page asks, and closes after IDLE_CLOSE_MS;
//  - a still screen gets few reads in each wait: the video shows when it changes. After 0.3 s with no read, the reader
//    leaves UiAutomation, and a tool that we do not know about (a direct adb connection) can use it;
//  - when such a tool holds it longer than BUSY_MS, the page gets no elements for PAUSE_MS;
//  - hold(work) closes it before TalkBack steps, `am instrument` and `uiautomator`;
//  - pause() yields to agent-device until its command and snapshot helper finish;
//  - it does not open when an accessibility service is on.
import { createHash } from "node:crypto";
import { UiError, hasWeb, parseUi, uiLost, uiRemaining, wakeWeb, webAsleep, webEmpty } from "./ui-tree.mjs";

/**
 * An agent often thinks longer than 15 s between two reads, and a new reader costs about 0.4 s. An idle reader does
 * not block other tools: it leaves UiAutomation after 0.3 s, and hold() and pause() still close it at once.
 */
const IDLE_CLOSE_MS = 60_000;
const PAUSE_MS = 15_000;
/** Another tool often holds UiAutomation for less than 1 s. Try again for this long before the pause. */
const BUSY_MS = 1_000;
const BUSY_RETRY_MS = 150;
/** For PAUSE_MS after a short busy, wait this long before each read, so that the other tool can connect again. */
const ROOM_MS = 1_000;
/** After a failed start, use `uiautomator dump` for this long. Each new failure doubles it, up to the maximum. */
const FAILED_MS = 5_000;
const FAILED_MAX_MS = 20_000;
/** A phone that opens an app or turns has no window for a moment. Try again for this long. */
const FAIL_MS = 3_000;
/** A read waits this long for hold(work) to end. */
const HOLD_WAIT_MS = 4_000;
/** The screen is still when two reads this far apart are equal. A screen that never stops is sent after MOVING_MS. */
const STILL_MS = 200;
const MOVING_MS = 1_200;
const FAST_MS = 70;
/**
 * In a long wait, each read that finds no change doubles the time to the next one. A new connection to UiAutomation
 * makes Android send video frames of the same picture (measured on Android 16), so each read would start the next
 * one, and a direct adb tool would find UiAutomation taken most of the time.
 */
const SLOW_MS = 500;
const SLOW_MAX_MS = 4_000;
/** A video frame after this long with none is a real change, not from our own connection: read at once. */
const QUIET_MS = 800;
const CHECK_MS = 2_000;
/** Keep reading this long after the last change: text can come after the picture. */
const ACTIVE_MS = 2_000;
/** Chrome's web page is missing (webAsleep). One that just opened comes by itself in this time. Else wake it. */
const WEB_OPEN_MS = 600;
/** When it does not come in this time, send the screen without it, and try again after WEB_RETRY_MS. */
const WEB_WAIT_MS = 1_800;
const WEB_RETRY_MS = 10_000;
/** Chrome's web page has nothing in it for WEB_OPEN_MS (webEmpty). Chrome turns it off in this time, then wake it. */
const WEB_RESTART_MS = 7_000;
/** A page that is really empty looks the same, so stop after this many. */
const WEB_RESTARTS = 3;
/** Longest wait for a change. The request deadline can shorten this wait. */
const WAIT_MAX_MS = 8_000;
/** A wait up to this long follows an input, so it reads fast. */
const AFTER_INPUT_MS = 2_000;

/** snapshot(): the screen is still after this long with no change. An agent has no older screen to compare with. */
const SNAP_STILL_MS = 500;
/** After an input, the old screen stays for a moment before the new one starts to open. */
const SNAP_INPUT_MS = 1_000;
/** Send a screen that never stops after this long. */
const SNAP_MOVING_MS = 3_000;
/** The longest snapshot: Chrome's web page can need two restarts. The request deadline also covers fallback. */
const SNAP_MAX_MS = 14_000;
/** What a recording sample reads: no keyboard (its word suggestions show what the user types), and marked input fields. */
const SAMPLE = { all: false, keys: false, inputs: true };
/** A recording sample wakes a sleeping web page at most this often. */
const SAMPLE_WAKE_MS = 2_000;
/**
 * While a recording samples a web page, wake it this often. Chrome turns the page off 5 s after the last wake, and after
 * the next one it can leave out parts of it, for example the items of a list (seen in Chrome 133). So do not let it sleep.
 */
const KEEP_AWAKE_MS = 3_000;
/**
 * When Chrome starts to report a web page, its first reads can miss a title, repeat a text or have the texts of a hidden
 * part (seen in Chrome 133, for under 1 s). A recording uses the page only when it stayed equal for this long.
 */
const WEB_SAME_MS = 700;
/** A page that keeps changing is used after this long. */
const WEB_SETTLE_MS = 3_000;
/** A recording sample waits this long for the next foreground read. */
const SHARE_WAIT_MS = 500;

/** An adb call that needs UiAutomation, or that changes accessibility services. */
export const usesUiAutomation = args => args.some(arg => /\b(uiautomator|am instrument|instrument)\b|accessibility/.test(String(arg)));

const busy = () => new UiError(503, "ui_unavailable", "Another tool is reading Android's UI. Use a screenshot until it releases UiAutomation, then request a fresh tree.", "busy");

const notYet = () => new UiError(503, "ui_unavailable", "The web page is not there yet.", "web");

/** A short name for one screen. The page sends it back to ask for the next, different screen. */
const versionOf = tree => createHash("sha256").update(JSON.stringify([tree.package, tree.rotation, tree.width, tree.height, tree.nodes])).digest("hex").slice(0, 16);

/**
 * open() starts a UI reader (ui-session.mjs). dump() is the slow way (ui-tree.mjs).
 * videoAt() is the time of the last new picture in the video, or undefined when no video runs.
 * inputAt() is the time of the last request that can change the screen. touchedAt() is the last tap, swipe, key or text only.
 * @param {{ adb: Function, videoAt?: () => number | undefined, inputAt?: () => number, touchedAt?: () => number, open: () => Promise<any>, dump: (options?: { all?: boolean }) => Promise<any>, now?: () => number, sleep?: (ms: number) => Promise<void> }} options
 */
export function createLiveUi({ adb, open, dump, videoAt = () => undefined, inputAt = () => -Infinity, touchedAt = inputAt, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let sampleWokeAt = -Infinity;
  let session, opening, idle, holds = 0, pausedUntil = 0, failedUntil = 0, failedFor = FAILED_MS, busyAt = -Infinity, checkedAt = 0, turn = 0, current, currentAt = 0, readAt = 0, gap = SLOW_MS, webGoneAt = 0, webWoken = false, webEmptyAt = 0, webRestartAt = -Infinity, webRestarts = 0;

  const restarting = () => now() - webRestartAt < WEB_RESTART_MS;
  let proxyCalls = 0, checkHelper = true, interrupt = new AbortController();

  async function available() {
    uiRemaining();
    if (proxyCalls) throw busy();
    if (!checkHelper) return;
    // A snapshot owns UiAutomation beyond the HTTP request. A proxy connection
    // or an open app alone does not. Do not stop another session's helper.
    let pid;
    try { pid = await adb(["shell", "pidof com.callstack.agentdevice.snapshothelper || true"], { timeout: 1000 }); }
    catch {
      uiRemaining();
      throw new UiError(503, "ui_unavailable", "Android did not report whether agent-device is active.", "helper_check");
    }
    uiRemaining();
    if (/^\d/.test(String(pid).trim())) {
      throw Object.assign(busy(), { owner: "agent-device",
        message: "agent-device is reading this phone. Use agent-device snapshot -i in your session, or run agent-device close there before retrying /ui. Otherwise use a screenshot." });
    }
    if (proxyCalls) throw busy();
    checkHelper = false;
  }

  /** Can the screen differ from the last read? Yes when a video frame came since then, or soon after a change. */
  const active = () => { const video = videoAt(); return video === undefined || video >= readAt || now() - currentAt < ACTIVE_MS || restarting(); };

  async function close() {
    clearTimeout(idle); idle = undefined;
    await opening?.catch(() => {});
    const old = session;
    session = undefined;
    await old?.close();
  }

  /** Is an accessibility service on? It can also start in Android Settings. */
  async function check() {
    if (checkedAt && now() - checkedAt < CHECK_MS) return;
    const services = String(await adb(["shell", "settings get secure enabled_accessibility_services"], { timeout: 5000 })).trim();
    if (services && services !== "null") {
      await close();
      throw new UiError(503, "ui_unavailable", "An accessibility service (such as TalkBack) is on, so the live elements are off.", "accessibility");
    }
    checkedAt = now();
  }

  async function connected() {
    uiRemaining();
    if (proxyCalls || checkHelper) throw busy();
    if (session?.closed) { // Another tool took the connection.
      session = undefined;
      pausedUntil = Math.max(pausedUntil, now() + PAUSE_MS);
    }
    const deadline = now() + HOLD_WAIT_MS;
    while (holds && now() < deadline) { uiRemaining(); await sleep(50); }
    if (proxyCalls || checkHelper || holds || now() < pausedUntil) throw busy();
    if (session) return session;
    opening ??= open().then(value => { session = value; }, error => { throw Object.assign(error, { start: true }); }).finally(() => { opening = undefined; });
    await opening;
    uiRemaining();
    if (proxyCalls || checkHelper || holds || now() < pausedUntil) return connected();
    return session;
  }

  /** True while a read must wait for Chrome's web page. */
  async function webMissing(xml) {
    if (!webAsleep(xml)) {
      webGoneAt = 0;
      if (!webEmpty(xml)) { webEmptyAt = webRestarts = 0; webRestartAt = -Infinity; return false; }
      webEmptyAt ||= now();
      if (now() - webEmptyAt >= WEB_OPEN_MS && !restarting() && webRestarts < WEB_RESTARTS) {
        webRestarts++;
        webRestartAt = now();
        gap = SLOW_MS;
        await wakeWeb(adb, now()).catch(() => {});
      }
      return false;
    }
    webEmptyAt = 0; webRestartAt = -Infinity;
    if (!webGoneAt || now() - webGoneAt > WEB_RETRY_MS) { webGoneAt = now(); webWoken = false; }
    const gone = now() - webGoneAt;
    if (gone > WEB_WAIT_MS) return false;
    if (gone >= WEB_OPEN_MS && !webWoken) {
      webWoken = true;
      await wakeWeb(adb, now()).catch(() => {}); // Then the page gets the screen with no web page, as before.
    }
    return true;
  }

  /** Chrome's web page is empty, and a restart can fill it. */
  const webRepairing = () => webEmptyAt > 0 && (restarting() || webRestarts < WEB_RESTARTS);

  /** One read, or null while Chrome's web page is missing. `recording` is set for a sample of a recording. */
  async function look(options, recording) {
    const background = recording !== undefined;
    await check();
    const reader = await connected();
    const startedAt = readAt = now();
    const screen = await reader.read(), { width, height, xml } = screen;
    uiRemaining();
    if (background) keepAwake(xml, recording);
    // The missing controls would look like removed ones.
    if (background && uiLost(xml)) throw Object.assign(new Error("UI reader: incomplete tree"), { lost: true });
    if (background && (webAsleep(xml) || webEmpty(xml))) {
      // Chrome sleeps again 5 s later. A recording asks only after the picture changed, so this stays rare.
      if (webAsleep(xml) && now() - sampleWokeAt >= SAMPLE_WAKE_MS) { sampleWokeAt = now(); await wakeWeb(adb, now()).catch(() => {}); }
      throw notYet();
    }
    if (!background && await webMissing(xml)) return null;
    const tree = parseUi(xml, options);
    if (!tree) throw new Error("No UI tree");
    if (!background && foreground) share(screen, startedAt);
    return background ? settled(xml, { ...tree, width, height }, startedAt, recording) : { ...tree, width, height };
  }

  async function once() {
    const full = await look();
    if (!full) return null;
    const version = versionOf(full);
    if (version !== current) { current = version; currentAt = now(); gap = SLOW_MS; }
    return { ...full, version };
  }

  async function slow() {
    await available();
    const tree = await hold(() => dump());
    return { ...tree, version: versionOf(tree), slow: true };
  }

  /**
   * The screen now, or with `seen` the first screen that is not `seen`. After waitMs with no change the
   * answer is { unchanged: true }. A newer read ends an older long wait, so old page requests do not pile up.
   * @param {{ seen?: string, waitMs?: number }} options
   */
  async function read({ seen, waitMs = 0 } = {}) {
    await available();
    if (now() < failedUntil) return slow();
    const mine = ++turn, end = now() + Math.min(WAIT_MAX_MS, Math.max(0, waitMs)), long = waitMs > AFTER_INPUT_MS;
    clearTimeout(idle); idle = undefined;
    if (now() - busyAt < PAUSE_MS) await sleep(ROOM_MS);
    checkedAt = 0;
    if (!long) gap = SLOW_MS;
    let last, checked = false, same = 0, changed = 0, failing = 0, busySince = 0, noWeb = false;
    try {
      for (;;) {
        uiRemaining();
        if (checked && long && current === seen && !failing && !busySince && !noWeb) {
          const from = now() + gap;
          let frame = videoAt(), frameAt = now(), fresh = false;
          gap = restarting() ? SLOW_MS : Math.min(SLOW_MAX_MS, gap * 2);
          const wait = () => current === seen && !fresh && (now() < from || !active());
          while (wait() && mine === turn && now() < end) {
            uiRemaining();
            if (proxyCalls || checkHelper) throw busy();
            await sleep(FAST_MS);
            if (videoAt() === frame) continue;
            fresh = now() - frameAt >= QUIET_MS;
            frame = videoAt(); frameAt = now();
          }
          if (wait()) return { version: seen, unchanged: true };
        }
        let tree;
        try { tree = await once(); }
        catch (error) {
          if (error instanceof UiError) throw error;
          if (error?.busy) {
            busySince ||= now();
            busyAt = now();
            if (now() - busySince < BUSY_MS) { await sleep(BUSY_RETRY_MS); continue; }
            pausedUntil = now() + PAUSE_MS;
            throw busy();
          }
          if (session?.closed) continue; // connected() answers "busy".
          // The reader did not start, or a read failed during a window change or a hold.
          failing ||= now();
          if (error?.start || now() - failing > FAIL_MS) {
            console.log(`[ui] live reader failed: ${String(error?.message ?? error).slice(0, 120)}`);
            failed();
            await close();
            return await slow();
          }
          await sleep(FAST_MS);
          continue;
        }
        failing = busySince = 0; noWeb = !tree;
        if (!tree) { await sleep(FAST_MS); continue; }
        checked = true; failedFor = FAILED_MS;
        const time = now();
        if (tree.version !== last?.version) same = time;
        last = tree;
        if (tree.version !== seen) {
          changed ||= time;
          // A window that opens has no nodes for a moment. That is not the new screen.
          if ((tree.count && time - same >= STILL_MS) || time - changed >= MOVING_MS) return tree;
        } else { changed = 0; if (time >= end || (long && mine !== turn)) return { version: tree.version, unchanged: true }; }
        if (changed || !long) await sleep(FAST_MS);
      }
    } finally { if (mine === turn) closeLater(); }
  }

  /**
   * The still screen now, for an agent. With `all`, every node, also behind the keyboard.
   * @param {{ all?: boolean }} options
   */
  async function snapshot({ all = false } = {}) {
    const started = now();
    await available();
    let last, version, same = 0, tries = 0, failing = 0;
    const answer = () => ({ ...last, tries, ms: now() - started });
    // A video that runs already shows whether the screen is still: no new picture for SNAP_STILL_MS before this read,
    // and none until the first tree. Then one read is enough. A new picture, also one that our own connection
    // causes, takes the normal way, which compares trees for SNAP_STILL_MS.
    const picture = videoAt();
    const quiet = picture !== undefined && started - picture >= SNAP_STILL_MS && started - inputAt() >= SNAP_INPUT_MS;
    if (started >= failedUntil) {
      clearTimeout(idle); idle = undefined;
      checkedAt = 0;
      try {
        while (now() - started < SNAP_MAX_MS) {
          uiRemaining();
          tries++;
          let tree;
          try { tree = await look({ all, keys: false }); failing = 0; failedFor = FAILED_MS; }
          catch (error) {
            if (error?.start) failed();
            failing ||= now();
            if (error instanceof UiError && error.reason !== "accessibility") throw error;
            if (error?.busy && now() - failing >= BUSY_MS) throw busy();
            if (error instanceof UiError || error?.start || now() - failing > FAIL_MS) break;
            await sleep(error?.busy ? BUSY_RETRY_MS : FAST_MS);
            continue;
          }
          const time = now();
          if (tree) {
            const next = versionOf(tree);
            if (next !== version) { version = next; same = time; }
            last = tree;
            const settled = time - same >= SNAP_STILL_MS || (quiet && tries === 1 && videoAt() === picture);
            const still = tree.count && settled && time - inputAt() >= SNAP_INPUT_MS;
            if (!webRepairing() && (still || time - started >= SNAP_MOVING_MS)) return answer();
          }
          await sleep(restarting() ? SLOW_MS : FAST_MS);
        }
        if (last) return answer();
      } finally { closeLater(); }
    }
    await available();
    return hold(() => dump({ all }));
  }

  function closeLater() { clearTimeout(idle); idle = setTimeout(() => void close(), IDLE_CLOSE_MS); idle.unref?.(); }

  function failed() {
    failedUntil = now() + failedFor;
    failedFor = Math.min(FAILED_MAX_MS, failedFor * 2);
  }

  /** Close the reader, and keep it closed until the work ends. */
  async function hold(work) {
    holds++;
    try { await close(); return await work(); }
    finally { holds--; }
  }

  let awake, recordings = 0;
  /** Keep the web page of a recording on. An empty one must turn off first, before a wake can fill it (webEmpty). */
  function keepAwake(xml, recording) {
    if (recording !== recordings || uiLost(xml)) return; // It ended while this read ran, or the read says nothing about the page.
    if (!hasWeb(xml) || webAsleep(xml) || webEmpty(xml)) return letSleep();
    if (awake) return;
    const wake = () => { if (!holds && !proxyCalls) void wakeWeb(adb, now()).catch(() => {}); };
    awake = setInterval(wake, KEEP_AWAKE_MS);
    awake.unref?.();
    wake();
  }
  /** The recording ends. */
  function sampleDone() { recordings++; letSleep(); }
  /** The web page that Chrome started to report: `done` when a recording can use it. */
  let opened;
  /** Throws while Chrome still builds the web page. After an input the screen changes, so do not wait. */
  function settled(xml, tree, startedAt, recording) {
    if (recording !== recordings) return tree; // It ended while this read ran.
    if (!hasWeb(xml)) { opened = undefined; return tree; }
    if (opened?.done) return tree;
    const version = versionOf(tree);
    opened ??= { from: startedAt, version, since: startedAt };
    if (opened.version !== version) Object.assign(opened, { version, since: startedAt });
    opened.done = startedAt - opened.since >= WEB_SAME_MS || startedAt - opened.from >= WEB_SETTLE_MS || touchedAt() >= opened.from;
    if (!opened.done) throw notYet();
    return tree;
  }
  function letSleep() { clearInterval(awake); awake = opened = undefined; }

  let foreground = 0, recent;
  const waiting = new Set();
  /** Give a foreground read to the recording. A read that started before the last input can show the old screen. */
  function share(screen, startedAt) {
    if (inputAt() >= startedAt || uiLost(screen.xml)) return;
    recent = { ref: new WeakRef(screen), at: now(), startedAt };
    for (const resolve of waiting) resolve(screen, startedAt);
    waiting.clear();
  }
  /** The next foreground read, or undefined when they end or after SHARE_WAIT_MS. It adds no read and never delays one. */
  function nextForeground() {
    return new Promise(resolve => {
      const done = (screen, startedAt) => { clearTimeout(timer); waiting.delete(done); resolve(screen && { screen, startedAt }); };
      const timer = setTimeout(() => done(), SHARE_WAIT_MS);
      waiting.add(done);
    });
  }
  const priority = work => async options => {
    foreground++;
    try { return await work(options); }
    finally {
      // No more foreground reads come: a waiting sample reads the screen itself, at once.
      if (!--foreground) for (const resolve of waiting) resolve();
    }
  };
  /** A page below another page is not on the screen. */
  const sampling = { ...SAMPLE, covered: new Set() };
  /** Parse with the options of a sample: an agent can ask for other nodes, and that is no change on the screen. */
  const sampled = ({ width, height, xml }, startedAt, recording) => (keepAwake(xml, recording), { ...settled(xml, { ...parseUi(xml, sampling), width, height }, startedAt, recording),
    // The picture changed after this read started, so it can be an old screen. The recording then reads once more.
    stale: videoAt() >= startedAt });
  async function sample() {
    const turn = recordings;
    const cached = recent?.ref.deref();
    if (cached && !holds && !proxyCalls && now() - recent.at < 120 && inputAt() < recent.at) return sampled(cached, recent.startedAt, turn);
    if (foreground && !holds && !proxyCalls) {
      const read = await nextForeground();
      if (read && !holds && !proxyCalls) return sampled(read.screen, read.startedAt, turn);
    }
    if (foreground || holds || proxyCalls || now() < Math.max(pausedUntil, failedUntil, busyAt + PAUSE_MS)) throw busy();
    await available();
    if (foreground || holds || proxyCalls) throw busy();
    try {
      const tree = await look(sampling, turn);
      if (!tree) throw busy();
      return tree;
    } catch (error) {
      if (error?.start) failed(); // Each start pushes the jar and opens a process: not again at once.
      throw error;
    } finally { if (!foreground) closeLater(); } // Each sample moves the time, else the reader restarts every 15 s.
  }

  return { read: priority(read), snapshot: priority(snapshot), sample, sampleDone, hold, close,
    get interrupt() { return interrupt.signal; },
    /** Yield before forwarding. The caller releases its hold when the response closes. */
    async pause() {
      proxyCalls++;
      interrupt.abort(busy());
      interrupt = new AbortController();
      try { await close(); }
      catch (error) { proxyCalls--; throw error; }
      return () => { proxyCalls--; checkHelper = true; };
    } };
}
