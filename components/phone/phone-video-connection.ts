import { avcCodec, retryDelays, videoPacket } from "../../lib/phone/phone-video.ts";
import { parseStreamTicket, readPhoneResponse } from "../../lib/phone/phone-response.ts";
import { flushPhoneTiming, phoneTiming } from "./phone-timing.ts";

const HIDDEN_DISCONNECT_MS = 60_000;
// Presence every 4 minutes. The server lease (PRESENCE_LEASE_MS, 330 s) then has a 90 s margin:
// Chrome can delay a background tab's timer by about 1 min, and a late report must not end the lease.
const PRESENCE_INTERVAL_MS = 240_000;
// A stream ticket is renewed after 15 minutes. A 60 s check keeps the renew within a minute of that.
const TICKET_RENEW_MS = 15 * 60_000;
const RENEW_CHECK_MS = 60_000;
const RESUME_FRAME_WAIT_MS = 5_000;
// A cold capture start measured 6.5 s to its first packet; 6 s dropped working streams.
const FIRST_FRAME_WAIT_MS = 15_000;
const STALE_FRAME_MS = 1_000;
const STALE_LIMIT_MS = 5_000;
// Browser -> Vercel -> GitHub port forward -> runner can take several seconds to open.
const CONNECT_WAIT_MS = 20_000;
// The direct path (browser -> codespace port 8791) must open in this time, or the browser starts the
// Vercel video. Do not raise it: the user sees no picture during this wait. A slow direct socket is not
// closed at this point; it keeps trying behind the Vercel video (see "The move to direct" below).
const DIRECT_OPEN_MS = 1_200;
// The move to direct: the limits. createPhoneVideoConnection explains them and has the measurements.
// 30 s from the start of the attempt: the direct ticket lives 30 s (TICKET_TTL_MS in
// phone/runner/direct-ticket.mjs), so the runner refuses a socket that arrives later.
const DIRECT_KEEP_MS = 30_000;
// An open direct stream that cannot take over in this time (not smooth, or a recording runs) is closed.
const MOVE_WAIT_MS = 15_000;
// The direct video is smooth after this many pictures in a row, for at least SMOOTH_MS, each at most
// SMOOTH_GAP_MS after the last. The time must be longer than one round trip: see "Why SMOOTH_MS".
const SMOOTH_FRAMES = 10;
const SMOOTH_MS = 500;
const SMOOTH_GAP_MS = 100;
// How far the direct picture may be behind the picture on the screen at the move, in phone time.
const MOVE_BEHIND_MS = 50;
// No new picture for this long: the phone's screen is still, so SMOOTH_FRAMES never comes.
const STILL_MS = 1_000;
// No input for this long before the move, so an input on the new socket cannot pass one on the old socket.
const INPUT_QUIET_MS = 500;
const directKey = (id: string) => `emuly-direct-failed:${id}`;
// A direct socket that fails before this time never reached a server: DNS refused the name or the
// network refused the connection. A slower failure is a timeout, which can be a passing problem.
const DIRECT_BLOCKED_MS = 1_500;
export type DirectResult = "ok" | "blocked" | "slow";
// A timeout is often a phone that is still booting, so a "slow" note expires after a minute.
// A fast refusal is the network, so a "blocked" note lasts longer. A network change clears both.
const DIRECT_RETRY_MS = { slow: 60_000, blocked: 10 * 60_000 } as const;
/** A failed direct path is remembered as "<result>:<time>", so reconnects go to Vercel at once until it expires. */
// Used only when sessionStorage throws (blocked or full): the failure must still hold. Otherwise each
// reconnect asks with relay=0, gets no relay ticket, and fails on direct again.
const failedInMemory = new Map<string, string>();
/**
 * The stream-ticket URL. `relay` is required: a relay ticket costs two Turso writes, so each caller decides.
 * relay=1 only when the direct port failed or the caller needs the relay socket itself.
 */
export function streamTicketUrl(id: string, { relay, quality }: { relay: boolean; quality?: string }) {
  return `/app/phones/${encodeURIComponent(id)}/stream-ticket?${quality ? `quality=${encodeURIComponent(quality)}&` : ""}relay=${relay ? 1 : 0}`;
}
export function directFailed(id: string): DirectResult | undefined {
  let value: string | null | undefined;
  try { value = sessionStorage.getItem(directKey(id)); } catch { /* read the copy in memory */ }
  value ??= failedInMemory.get(id);
  if (!value) return undefined;
  const [result, at] = value.split(":");
  if ((result === "slow" || result === "blocked") && Date.now() - Number(at) < DIRECT_RETRY_MS[result]) return result;
  forgetDirectFailed(id);
  return undefined;
}
function markDirectFailed(id: string, result: "blocked" | "slow") {
  const value = `${result}:${Date.now()}`;
  try { sessionStorage.setItem(directKey(id), value); failedInMemory.delete(id); }
  catch { failedInMemory.set(id, value); }
}
function forgetDirectFailed(id: string) {
  failedInMemory.delete(id);
  try { sessionStorage.removeItem(directKey(id)); } catch { /* nothing saved */ }
}
/**
 * Tells the server once per tab, so the agent API can pass the hint to the user's agent.
 * Resolves true when the server found our port closed and made it public again (see
 * app/(app)/app/phones/[id]/direct-result/route.ts): the failure was not the user's network.
 */
async function reportDirect(id: string, result: DirectResult): Promise<boolean> {
  if (result === "slow") return false;
  const key = `emuly-direct-reported:${id}`;
  // A direct socket opened, so the port works now. A later restart may close it again, and that
  // reopen is real: allow one more (see the once-per-tab guard below).
  if (result === "ok") try { sessionStorage.removeItem(`emuly-direct-reopened:${id}`); } catch { /* nothing saved */ }
  try { if (sessionStorage.getItem(key) === result) return false; sessionStorage.setItem(key, result); } catch { /* report anyway */ }
  try {
    const response = await fetch(`/app/phones/${encodeURIComponent(id)}/direct-result`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blocked: result === "blocked" }), keepalive: true });
    if (result !== "blocked" || response.status !== 200) return false;
    const reopened = (await response.json() as { portReopened?: unknown }).portReopened === true;
    if (!reopened) return false;
    // At most one reopen per tab. If the server answered "reopened" again, its check cannot see the
    // port as public, and trying direct again would loop forever for a user whose network really
    // blocks it. Keep the report (so no more are sent) and treat this failure as a block.
    const once = `emuly-direct-reopened:${id}`;
    try { if (sessionStorage.getItem(once)) return false; sessionStorage.setItem(once, "1"); } catch { return false; }
    // Not a real block: forget the report, so the next result ("ok", or a real "blocked") is sent.
    try { sessionStorage.removeItem(key); } catch { /* nothing saved */ }
    return true;
  } catch { return false; }
}

type NetworkInformation = { addEventListener?: (type: "change", listener: () => void) => void; removeEventListener?: (type: "change", listener: () => void) => void };
const networkInfo = () => (globalThis.navigator as { connection?: NetworkInformation } | undefined)?.connection;

export type VideoConnectionState = "connecting" | "streaming" | "retrying" | "suspended" | "fallback" | "stopped" | "disposed";
type VideoConnectionOptions = {
  id: string;
  quality: string;
  onState: (state: VideoConnectionState) => void;
  // Frames are borrowed for this synchronous callback and always closed afterward.
  onFrame: (frame: VideoFrame) => boolean;
  onStats: (stats: { fps: number; delay: number }) => void;
  onSaver: () => void;
  onCapabilities?: (capabilities: string[]) => void;
  /** The direct path opened ("ok"), the network seems to block it ("blocked"), or it timed out ("slow"). */
  onDirect?: (result: DirectResult) => void;
  onClipboard?: (clipboard: { text: string; at: number }) => void;
  /** The socket opened; video has not painted yet. */
  onOpen?: () => void;
  /** Every video and audio packet as it arrives, before any skip. The Record button uses it. */
  onPacket?: (packet: ReturnType<typeof videoPacket>) => void;
  /** Every audio (Opus) packet. The speaker button plays them. */
  onAudio?: (packet: ReturnType<typeof videoPacket>) => void;
  /** False while the stream must stay on its socket, for example during a recording. */
  canMove?: () => boolean;
  /** True while someone needs the sound: the speaker is on or a recording runs. See syncSound(). */
  wantsSound?: () => boolean;
};
type SessionOptions = VideoConnectionOptions & {
  /** Direct did not open in DIRECT_OPEN_MS. True: Vercel plays in another session, so keep this socket. */
  onDirectSlow: () => boolean;
  /** True while this session keeps trying direct behind the Vercel video. The user does not see it. */
  waiting: () => boolean;
  /** True while the user watches another session: do not decode the replay (see "The replay burst"). */
  skipReplay: () => boolean;
};

/** The ticket route answers 409 with a distinct code once the phone row is no longer running. */
async function phoneStopped(response: Response) {
  if (response.status !== 409) return false;
  try {
    const body = await response.json() as { errorCode?: unknown };
    return body?.errorCode === "phone_stopped";
  } catch { return false; }
}

type Slot = { session?: ReturnType<typeof createSession>; state: VideoConnectionState; pts: number };

/**
 * The live video of one phone. It shows one session, and it can move from Vercel to direct.
 *
 * The move to direct (measured 23 Dec 2026)
 * -----------------------------------------
 * Before: a direct socket that did not open in 3 s was closed, and the video stayed on Vercel until a
 * later reconnect, often for almost 5 minutes. All that video used Vercel traffic, also when direct
 * needed only 1 or 2 s more. Now: at 1.2 s the Vercel video starts. The direct socket
 * stays open behind it (`waiting`). When its video is smooth, the canvas changes to it and the Vercel
 * socket closes. Why not a longer wait: on a network that blocks direct, each user would wait longer
 * for the first picture.
 *
 * Test: this code and the real scrcpy-hub.mjs, in Chrome, with a 486x1080, 60 fps, 4 Mbit/s video that
 * always moves. The networks are simulated, no real phone: near = ticket 200 ms, RTT 80 ms direct and
 * 100 ms Vercel; far = ticket 600 ms, RTT 250 ms and 300 ms.
 *
 * Prototypes, longest time with no new picture around the move, 12 runs for each cell:
 *   How the video moves                       near             far
 *   No move (normal video)                    33-48 ms         32-46 ms
 *   Close Vercel, then connect to direct      638 ms to > 3 s  mostly > 4 s
 *   Move at the first direct picture          32-1273 ms       34-1395 ms
 *   Move after 10 smooth direct pictures      32-47 ms         33-50 ms
 * This code, 15 runs for each network, direct opens after about 5 s:
 *   Longest pause at or after the move        31-44 ms         35-48 ms
 *   Both videos run together                  0.6-1.7 s        0.9-2.0 s
 *   All 30 runs moved. The first picture came at the same time as with no direct (3.8 s and 5.3 s).
 *
 * The replay burst: a new viewer first gets a replay of up to 90 frames (scrcpy-hub.mjs). While the
 * decoder works on them, live frames wait. With more than 5 in its queue the page skips to a keyframe,
 * and the second time it reconnects ("queue_full"). So the first direct picture is a bad time to move.
 * The burst also slowed the Vercel video that the user saw (1 run of 12 had a 1.2 s gap). So the waiting
 * session skips a long replay and asks for a new keyframe.
 *
 * Why SMOOTH_MS: frames that waited in the decoder come out fast, and 10 of them can look smooth just
 * before a keyframe wait of one round trip.
 *
 * Known and not fixed here: the start of the Vercel video has a pause just after its first picture, from
 * the same burst: up to 1.3 s near (4 of 15 runs above 1 s), 0.3 s far. A control where direct never
 * opened had it too. When direct opened during that pause, 2 of 15 far runs had 0.8 s in place of 0.3 s.
 *
 * To measure again on localhost: give the two servers different IP addresses. Chrome opens one new
 * WebSocket at a time for each address, so the Vercel socket would wait for the direct one.
 *
 * Rules, and the problem that each one prevents:
 * - Only a timeout keeps its socket. A fast failure is a network block (DIRECT_BLOCKED_MS): no use to wait.
 * - The move waits while a finger or a key is down, and for INPUT_QUIET_MS after an input. The runner
 *   releases touches and keys when their socket closes, so a move in a swipe would cut the swipe.
 * - No move while canMove() is false (a recording): two sockets would give the file double or lost packets.
 * - The picture never goes back in time: after the move, direct frames that the user already saw on
 *   Vercel are skipped. Both sockets get the same encoder's frames, so their pts values compare.
 * - A still screen sends no frames. Then the move waits STILL_MS and needs the direct picture to be as
 *   new as the one on the screen.
 * - When the Vercel video has no picture or is reconnecting, there is nothing to protect: move at once.
 * - Any problem on the waiting socket closes only that socket. The user keeps the Vercel video.
 * - The waiting session sends no callbacks. Only its last audio header is kept and passed on at the move.
 */
export function createPhoneVideoConnection(options: VideoConnectionOptions) {
  if (!("VideoDecoder" in window)) return createFallback(options);
  const { id } = options;
  let shown: Slot = { state: "suspended", pts: -Infinity };
  let waiting: Slot | undefined;
  let delivered: VideoConnectionState | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined, still: ReturnType<typeof setTimeout> | undefined;
  let smooth = 0, smoothSince = 0, lastDirectAt = -Infinity, skipUntil = -Infinity, lastInput = -Infinity;
  let audioConfig: ReturnType<typeof videoPacket> | undefined;
  const down = new Set<string>();

  function deliver(state: VideoConnectionState) {
    // The Vercel session starts "suspended", like every session. The page is still connecting then.
    if (delivered === state || (delivered && state === "suspended" && !document.hidden)) return;
    delivered = state; options.onState(state);
  }
  function endWaiting() {
    clearTimeout(deadline); clearTimeout(still);
    const slot = waiting; waiting = undefined; audioConfig = undefined;
    return slot;
  }
  function drop() { endWaiting()?.session?.dispose(); }
  function keepTrying(slot: Slot) {
    // A hidden page connects again when it returns, so it needs no second socket.
    if (slot !== shown || document.hidden) return false;
    drop();
    waiting = slot; smooth = 0; lastDirectAt = -Infinity;
    deadline = setTimeout(drop, DIRECT_KEEP_MS - DIRECT_OPEN_MS);
    shown = { state: "suspended", pts: -Infinity };
    start(shown);
    return true;
  }
  /** Shows the waiting direct session and closes the Vercel one. */
  function move() {
    const old = shown, header = audioConfig, next = endWaiting()!;
    // Before the dispose, so the last callbacks of the old session reach nobody.
    shown = next; skipUntil = old.pts;
    old.session?.dispose(); down.clear();
    // Direct works, so a later reconnect must try it first.
    forgetDirectFailed(id);
    if (header) { options.onPacket?.(header); options.onAudio?.(header); }
    if (next.state === "streaming") deliver("streaming");
  }
  const canMove = () => !down.size && performance.now() - lastInput >= INPUT_QUIET_MS && options.canMove?.() !== false;
  /** No direct picture came for STILL_MS. */
  function checkStill() {
    if (!waiting) return;
    // An older direct picture means that frames were lost: wait for the next one, or for the deadline.
    if (waiting.pts < shown.pts) return;
    if (!canMove()) { still = setTimeout(checkStill, STILL_MS); return; }
    const newer = waiting.pts > shown.pts;
    move();
    // The canvas does not have this picture, and a still phone does not send it again.
    if (newer) shown.session?.send({ type: "keyframe" });
  }
  function directFrame(slot: Slot, frame: VideoFrame) {
    const now = performance.now();
    if (now - lastDirectAt <= SMOOTH_GAP_MS) smooth++; else { smooth = 0; smoothSince = now; }
    lastDirectAt = now; slot.pts = frame.timestamp;
    if (shown.state !== "streaming") {
      // The canvas may have a newer picture than this one: move() skips to it if it is close.
      if (options.canMove?.() !== false) move();
      return;
    }
    clearTimeout(still); still = setTimeout(checkStill, STILL_MS);
    if (smooth >= SMOOTH_FRAMES && now - smoothSince >= SMOOTH_MS && shown.pts - slot.pts <= MOVE_BEHIND_MS * 1000 && canMove()) move();
  }
  function start(slot: Slot) {
    const visible = () => slot === shown;
    slot.session = createSession({ ...options,
      waiting: () => slot === waiting,
      skipReplay: () => slot === waiting && shown.state === "streaming",
      onDirectSlow: () => keepTrying(slot),
      onState(state) {
        slot.state = state;
        if (slot === waiting) {
          // It did not open, it closed, or the page is hidden. The Vercel video goes on.
          if (state === "streaming") return;
          if (state !== "connecting") drop();
          return;
        }
        if (!visible()) return;
        if (state === "stopped" || state === "fallback" || state === "disposed") drop();
        if (state === "retrying" && waiting?.state === "streaming" && options.canMove?.() !== false) {
          // Vercel closed while direct already has a picture: use direct, and get the current picture.
          move(); shown.session?.send({ type: "keyframe" });
          return;
        }
        deliver(state);
      },
      onFrame(frame) {
        // True: the waiting session handles the frame as painted, so its checks work as usual.
        if (slot === waiting) { directFrame(slot, frame); if (slot === waiting) return true; }
        if (!visible()) return false;
        const behind = skipUntil - frame.timestamp;
        // The limit keeps the video alive if the phone's clock ever starts again from zero.
        if (behind >= 0 && behind <= MOVE_BEHIND_MS * 1000) return true;
        skipUntil = -Infinity;
        const drawn = options.onFrame(frame);
        if (drawn) slot.pts = frame.timestamp;
        return drawn;
      },
      onStats: stats => { if (visible()) options.onStats(stats); },
      // The waiting stream has a delay or a slow decoder: it is not good enough to move to.
      onSaver: () => { if (slot === waiting) drop(); else if (visible()) options.onSaver(); },
      onCapabilities: names => { if (visible()) options.onCapabilities?.(names); },
      onClipboard: clipboard => { if (visible()) options.onClipboard?.(clipboard); },
      onDirect(result) {
        if (slot === waiting && result === "ok") { clearTimeout(deadline); deadline = setTimeout(drop, MOVE_WAIT_MS); }
        // The Vercel session found direct itself (a network change): one direct stream is enough.
        else if (visible() && result === "ok") drop();
        options.onDirect?.(result);
      },
      onOpen: () => { if (visible()) options.onOpen?.(); },
      onPacket: packet => { if (visible()) options.onPacket?.(packet); },
      onAudio(packet) {
        if (slot === waiting && packet.config) audioConfig = packet;
        if (visible()) options.onAudio?.(packet);
      },
    });
  }
  function send(input: Record<string, unknown>) {
    // A hover changes nothing on the phone, so it does not hold the move.
    if (input.type !== "hover") lastInput = performance.now();
    const name = input.type === "touch" ? `touch:${String(input.pointer)}` : input.type === "key" && input.action ? `key:${String(input.key)}` : "";
    const sent = shown.session?.send(input) ?? false;
    if (name) { if (input.action === "up" || input.action === "cancel") down.delete(name); else if (sent) down.add(name); }
    return sent;
  }
  start(shown);
  return { send, soundChanged: () => shown.session?.syncSound(), reportFallback: () => shown.session?.reportFallback(), dispose() { drop(); shown.session?.dispose(); } };
}

/** One session on one socket at a time. dispose() is idempotent and prevents all later delivery.
 * Attempts move connecting -> streaming/retrying; visibility suspends and resumes them.
 * Unsupported browsers stay in fallback. Disposal is terminal for either path.
 */
function createSession(options: SessionOptions) {
  const { id, quality, onState, onFrame, onStats, onSaver, onCapabilities, onClipboard, onOpen, onPacket, onAudio } = options;
  let state: VideoConnectionState = "suspended";
  let socket: WebSocket | null = null;
  // The browser cannot decode this H.264 stream. Each retry starts a new scrcpy on the runner,
  // so after DECODE_LIMIT failures use the screenshot view instead.
  let decodeFailures = 0;
  // When the decoder fell behind the last time; see the queue check in onmessage.
  let skippedAt = -Infinity;
  // Stale-frame skip; see the age check in onmessage.
  let staleSince = 0, keyAskedAt = -Infinity;
  const DECODE_LIMIT = 2;
  let retry = 0, skippedDirect = false, timer: ReturnType<typeof setTimeout> | undefined, decoder: VideoDecoder | undefined;
  const transition = (next: VideoConnectionState) => {
    if (state === "disposed" || state === next) return;
    state = next; onState(next);
  };
  const disposed = () => state === "disposed";
  const animations = new Set<number>();
  const current = (ws: WebSocket, attempt: AbortController) => state !== "disposed" && socket === ws && request === attempt && !attempt.signal.aborted;
  let calibrated = false;
  let watchdog: ReturnType<typeof setInterval> | undefined;
  let firstFrame: ReturnType<typeof setTimeout> | undefined;
  let hiddenTimer: ReturnType<typeof setTimeout> | undefined;
  let resumeTimer: ReturnType<typeof setTimeout> | undefined;
  let presence: ReturnType<typeof setInterval> | undefined;
  let renewal: ReturnType<typeof setInterval> | undefined;
  let report: ReturnType<typeof phoneTiming> | undefined;
  let acceptFramesAfter = performance.now();
  let lastResume = -Infinity;
  // True once the current socket painted a frame. `frames` resets every second, so it cannot say this.
  let socketPainted = false;
  // What this Vercel socket last asked for; undefined on a direct socket, which always has sound.
  let soundSent: boolean | undefined, soundSwitch = false;
  // True after a direct socket passed DIRECT_OPEN_MS and stayed open for the move, until it opens.
  let directPending = false;
  // The newest frame decoded while the tab was hidden; see `held` in the decoder output and resume().
  // Rule: it exists only while the tab is hidden on a socket that already painted. resume() always
  // takes it (draws it, or drops it), and stop() drops it, so it never outlives that socket or that hide.
  let held: VideoFrame | undefined;
  const dropHeld = () => { held?.close(); held = undefined; };
  let request: AbortController | undefined, frames = 0, tick = performance.now(), offset = 0, delay = 0;
  const sent = new Map<number, { sent: number; receivedAt: number; replay?: boolean }>();
  const stop = () => {
    request?.abort(); clearTimeout(timer); clearInterval(watchdog); clearTimeout(firstFrame); clearTimeout(resumeTimer);
    clearInterval(presence); clearInterval(renewal);
    const ws = socket; socket = null;
    if (ws) { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; ws.close(); }
    if (decoder && decoder.state !== "closed") decoder.close();
    decoder = undefined; sent.clear(); dropHeld();
    for (const animation of animations) cancelAnimationFrame(animation);
    animations.clear();
  };
  function afterPaint(callback: () => void) {
    const handle = requestAnimationFrame(() => { animations.delete(handle); callback(); });
    animations.add(handle);
  }
  function scheduleRetry() {
    if (state === "disposed" || document.hidden) return;
    transition("retrying");
    timer = setTimeout(connect, retryDelays[Math.min(retry++, 2)]);
  }
  function decodeFailed() {
    if (++decodeFailures < DECODE_LIMIT) { socket?.close(); return; }
    stop(); transition("fallback");
  }
  function send(input: Record<string, unknown>) {
    if (state !== "streaming" || socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(input)); return true;
  }
  /**
   * Sound through Vercel only when someone needs it.
   *
   * Direct sockets always carry sound: they use no Vercel transfer, and the speaker then starts at once.
   * Through Vercel each byte costs money, so the socket gets sound only while wantsSound() is true. Opus is
   * 64 kbit/s, about 29 MB for each hour in which the phone plays sound (Android sends none in silence).
   *
   * History: until 23 Dec 2026 the Vercel route dropped the page's audio=1. The speaker did nothing there,
   * and recordings had no sound. A traffic report counted 2.2 GB of unused sound, but it was never sent.
   *
   * Measured 23 Dec 2026 with this code and the real scrcpy-hub.mjs in Chrome, simulated networks, no real
   * phone, 5 runs each (near = RTT 100 ms, far = RTT 300 ms):
   *   From the speaker click to sound     187-217 ms near, 400-481 ms far (one round trip plus the player's buffer)
   *   Longest video gap after the click   32-44 ms, as before it. The first click of a page: about 100 ms,
   *                                       and a control that never asked for sound had the same 104 ms.
   *   A new recording                     its sound arrives before its first keyframe, so none is lost.
   *   Sound packets with the speaker off  0
   *
   * A new socket asks in its URL (sound=1), so a reconnect keeps the sound. An open socket gets a message,
   * so the video does not restart. The runner must say "audioSwitch" first: an older one closes the socket
   * on this message. There the sound starts at the next reconnect.
   * Call this after each change of wantsSound(). Each pong calls it too, for a change before the first pong.
   */
  function syncSound() {
    const on = options.wantsSound?.() ?? false;
    if (soundSent === undefined || !soundSwitch || soundSent === on || socket?.readyState !== WebSocket.OPEN) return;
    soundSent = on; socket.send(JSON.stringify({ type: "audio", on }));
  }
  function dispose() {
    if (state === "disposed") return;
    // The server keeps only the first direct_path report of an attempt. So a waiting socket reports its
    // timeout here, at the end, when we dispose of the session: a socket that opens later must count as "ok".
    if (directPending) report?.("direct_path", "timeout");
    transition("disposed"); clearTimeout(hiddenTimer); stop();
    report = undefined; flushPhoneTiming();
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("focus", resume);
    window.removeEventListener("pagehide", pagehide);
    window.removeEventListener("online", networkChanged);
    networkInfo()?.removeEventListener?.("change", networkChanged);
  }
  /** The user changed network: the old note may be wrong now, so forget it and try direct again. */
  function networkChanged() {
    forgetDirectFailed(id);
    // The waiting socket belongs to the old network. The Vercel session below tries direct again.
    if (options.waiting()) { transition("retrying"); return; }
    if (state === "disposed" || document.hidden || !skippedDirect) return;
    retry = 0; void connect();
  }
  /**
   * The server found port 8791 closed (a restart) and made it public again. The fast failure was ours,
   * not the user's network: drop the "blocked" note and switch from Vercel to the faster direct path now.
   * The switch costs one reconnect (well under a second on a warm phone), once per restart.
   */
  function directReopened() {
    forgetDirectFailed(id);
    if (state === "disposed" || document.hidden || !skippedDirect) return;
    retry = 0; void connect();
  }
  async function connect() {
    if (state === "disposed" || document.hidden) return;
    stop(); transition("connecting");
    calibrated = false; frames = 0; tick = performance.now();
    request = new AbortController();
    const attempt = request;
    const attemptStart = performance.now();
    try {
      // relay=0 while this tab has no direct failure on record: direct comes first, so the relay ticket
      // (two Turso writes) would go unused. A fallback calls connect() again, and then asks with relay=1.
      const known = directFailed(id);
      const response = await fetch(streamTicketUrl(id, { quality, relay: Boolean(known) }), { method: "POST", signal: AbortSignal.any([request.signal, AbortSignal.timeout(90_000)]) });
      if (!response.ok) {
        // GitHub answers 401 on the forwarded port while a codespace shuts down. Retrying or switching
        // to the tunnel cannot work then, so we tell the page the phone stopped. Do not remove this check.
        // 401 (logged out), 403 (no access) and 404 (deleted) do not heal by retry. Stop, and let the
        // page refresh show the login, the error or "Phone stopped".
        if ([401, 403, 404].includes(response.status) || await phoneStopped(response)) {
          if (attempt === request && !attempt.signal.aborted) {
            report?.("reconnect", "phone_stopped");
            stop(); transition("stopped");
          }
          return;
        }
        throw new Error("Stream unavailable");
      }
      const { ticket, attemptId, direct } = await readPhoneResponse(response, parseStreamTicket);
      if (disposed() || document.hidden || attempt !== request || attempt.signal.aborted) return;
      report = phoneTiming(id, attemptId, attemptStart);
      report("presence");
      let issuedAt = performance.now(), renewing = false;
      presence = setInterval(() => {
        if (request === attempt && !attempt.signal.aborted) report?.("presence");
      }, PRESENCE_INTERVAL_MS);
      renewal = setInterval(() => {
        if (request !== attempt || attempt.signal.aborted) return;
        if (!attemptId || renewing || performance.now() - issuedAt < TICKET_RENEW_MS) return;
        renewing = true;
        const started = performance.now();
        // The renew only needs a new attemptId, never a relay ticket.
        void fetch(streamTicketUrl(id, { relay: false }), { method: "POST", signal: attempt.signal })
          .then(async response => {
            if (!response.ok) return;
            const { attemptId: renewed } = await readPhoneResponse(response, parseStreamTicket);
            if (state === "disposed" || request !== attempt || attempt.signal.aborted) return;
            report = phoneTiming(id, renewed, started); issuedAt = started;
            report("presence");
          }).catch(() => {}).finally(() => { renewing = false; });
      }, RENEW_CHECK_MS);
      // Read again: the direct-result check may have answered while this ticket was on its way.
      const earlier = direct ? directFailed(id) : undefined;
      if (earlier) options.onDirect?.(earlier);
      const viaDirect = Boolean(direct) && !earlier;
      skippedDirect = Boolean(direct) && !viaDirect;
      const directStarted = performance.now();
      const url = viaDirect ? new URL(`${direct!.url}/stream`) : new URL(`/app/phones/${encodeURIComponent(id)}/stream`, location.href);
      if (!viaDirect) url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      // The direct ticket carries the quality in its signed part.
      const pass = viaDirect ? direct!.ticket : ticket;
      // Direct failed after this ticket was asked with relay=0: ask again now, which sends relay=1.
      if (!pass) { stop(); void connect(); return; }
      url.searchParams.set("ticket", pass);
      url.searchParams.set("quality", quality);
      // Direct: always ask for sound. Vercel: only when someone needs it (see syncSound).
      soundSwitch = false; soundSent = viaDirect ? undefined : options.wantsSound?.() ?? false;
      if (viaDirect) url.searchParams.set("audio", "1"); else if (soundSent) url.searchParams.set("sound", "1");
      const ws = new WebSocket(url); socket = ws; ws.binaryType = "arraybuffer";
      let config = new Uint8Array(), needKey = true, lastMessage = Date.now(), lastVideo = lastMessage;
      let decoded = false, painted = false, opened = false;
      // A late viewer first gets a replay of the recent video, so its screen matches the phone at once.
      // Those frames are old on purpose: skip the age checks, and draw only the last one.
      let replayIncoming = 0, replayPaint = 0, dropReplay = false;
      socketPainted = false;
      // Do not remove or merge this check into the pong-based watchdog "for efficiency".
      // Pongs prove only that the socket is open, not that video works. When pongs counted as
      // liveness, a socket with no video stayed open for minutes. The page showed an old image
      // ("Reconnecting · showing last image") until the user pressed a key or reloaded.
      // Rule: no painted frame within FIRST_FRAME_WAIT_MS after the socket opens -> close and retry.
      // The socket itself gets CONNECT_WAIT_MS to open. Do not start the frame wait before open:
      // a slow open then always failed, and the page showed "Reconnecting" again and again.
      // After the first paint, a static screen may send no frames. That is normal, so do not close then.
      const stale = () => { report?.("reconnect", "stale"); ws.close(); };
      // The direct path did not open: remember it and use Vercel at once, with no retry delay.
      const directFallback = () => {
        // It waited behind the Vercel video and closed: end only this session.
        if (options.waiting()) { transition("retrying"); return; }
        const result = performance.now() - directStarted < DIRECT_BLOCKED_MS ? "blocked" : "slow";
        markDirectFailed(id, result);
        // Show the network notice only after the server has checked the port, so a closed port
        // (our fault) never flashes DNS advice. A real block still shows it, a few seconds later.
        void reportDirect(id, result).then(reopened => {
          if (disposed()) return;
          if (reopened) directReopened(); else options.onDirect?.(result);
        });
        report?.("direct_path", result === "blocked" ? "connection_failed" : "timeout");
        report?.("reconnect", "socket_closed"); stop(); void connect();
      };
      firstFrame = setTimeout(() => {
        if (!current(ws, attempt) || opened) return;
        if (!viaDirect) { stale(); return; }
        // Too slow, but maybe not broken. The note must come first: the Vercel session reads it and then
        // asks for a relay ticket. Without the note it would try direct itself.
        markDirectFailed(id, "slow");
        if (!options.onDirectSlow()) { directFallback(); return; }
        directPending = true; options.onDirect?.("slow");
      }, viaDirect ? DIRECT_OPEN_MS : CONNECT_WAIT_MS);
      watchdog = setInterval(() => {
        if (!current(ws, attempt) || !opened) return;
        if (!painted && Date.now() - lastVideo >= FIRST_FRAME_WAIT_MS) { stale(); return; }
        if (Date.now() - lastMessage > 15_000) { ws.close(); return; }
        // Heartbeats must continue even when Android's screen is static.
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping", time: Date.now() }));
      }, 5000);
      decoder = new VideoDecoder({
        output(frame) {
          try {
            if (!current(ws, attempt)) return;
            const timing = sent.get(frame.timestamp);
            if (!decoded) { decoded = true; report?.("first_decoded"); }
            sent.delete(frame.timestamp);
            if (!timing) return;
            // Hidden-tab freeze (found 1 Dec 2026). A hidden tab still decodes, but does not draw.
            // Before, those frames were dropped. On return, resume() keeps the live socket and says
            // "streaming", but the phone sends a frame only when its screen changes. So after the
            // phone changed while hidden and then stood still, the canvas showed the old screen for
            // 25 s on Bright Fox, and the user tapped on UI that was not there. Now we keep the newest
            // hidden frame (one frame, about 1 MB; each new one closes the one before, so the decoder
            // never runs out of buffers) and resume() draws it at once, with no network trip.
            // Only a socket that painted keeps one: resume() redraws only on such a socket, and any other
            // path reconnects and gets a fresh frame, so holding ~1 MB there would only waste memory.
            if (document.hidden) { if (socketPainted) { dropHeld(); held = frame.clone(); } return; }
            if (timing.receivedAt < acceptFramesAfter) return;
            if (timing.replay && --replayPaint > 0) return;
            if (!onFrame(frame)) return;
            if (!painted) {
              painted = true; socketPainted = true; clearTimeout(firstFrame);
              // Two animation callbacks observe a rendering opportunity after canvas submission.
              afterPaint(() => afterPaint(() => {
                // A waiting session draws nothing, so its frames are no first paint for the user.
                if (current(ws, attempt) && !document.hidden && !options.waiting()) report?.("first_painted");
              }));
            }
            if (!timing.replay) delay = calibrated ? Math.max(0, Date.now() + offset - timing.sent) : 0;
            clearTimeout(resumeTimer);
            transition("streaming"); retry = 0; decodeFailures = 0; frames++;
            const now = performance.now();
            if (now - tick >= 1000) {
              onStats({ fps: Math.round(frames * 1000 / (now - tick)), delay: Math.round(delay) });
              if (quality === "auto" && delay > 350) onSaver();
              frames = 0; tick = now;
            }
          } finally { frame.close(); }
        },
        error() { if (!current(ws, attempt)) return; report?.("reconnect", "decoder_failed"); decodeFailed(); },
      });
      ws.onopen = () => {
        if (!current(ws, attempt)) return;
        opened = true; directPending = false; lastMessage = lastVideo = Date.now();
        if (viaDirect) { options.onDirect?.("ok"); void reportDirect(id, "ok"); report?.("direct_path"); }
        onOpen?.();
        clearTimeout(firstFrame);
        firstFrame = setTimeout(() => { if (current(ws, attempt) && !painted) stale(); }, FIRST_FRAME_WAIT_MS);
        ws.send(JSON.stringify({ type: "ping", time: Date.now() }));
      };
      ws.onmessage = event => {
        if (!current(ws, attempt)) return;
        lastMessage = Date.now();
        try {
          if (typeof event.data === "string") {
            const message = JSON.parse(event.data);
            if (message.type === "pong") {
              offset = message.server - (Date.now() + message.time) / 2; calibrated = true;
              if (Array.isArray(message.capabilities)) onCapabilities?.(message.capabilities.filter((name: unknown): name is string => typeof name === "string"));
              soundSwitch = Array.isArray(message.capabilities) && message.capabilities.includes("audioSwitch");
              syncSound();
              return;
            }
            if (message.type === "replay" && Number.isSafeInteger(message.frames) && message.frames > 0) {
              replayIncoming = replayPaint = Math.min(message.frames, 120);
              // A short replay is no burst. For a long one, start from a new keyframe instead.
              dropReplay = message.frames > 5 && options.skipReplay();
              if (dropReplay) { keyAskedAt = Date.now(); ws.send(JSON.stringify({ type: "keyframe" })); }
              return;
            }
            if (message.type === "clipboard" && typeof message.text === "string") onClipboard?.({ text: message.text, at: Date.now() });
            return;
          }
          const packet = videoPacket(event.data);
          onPacket?.(packet);
          if (packet.audio) { onAudio?.(packet); return; }
          lastVideo = Date.now();
          // Ack each video packet on arrival. The runner then sees the real delay, including network
          // buffers it cannot see, and holds frames before they pile up.
          if (!packet.config && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ack", pts: packet.pts }));
          const replay = !packet.config && replayIncoming > 0;
          if (replay) replayIncoming--;
          if (packet.config) {
            config = new Uint8Array(packet.data);
            const decoderConfig = { codec: avcCodec(config), optimizeForLatency: true };
            void VideoDecoder.isConfigSupported(decoderConfig).then(result => {
              if (!result.supported && current(ws, attempt)) { report?.("reconnect", "decoder_failed"); decodeFailures = DECODE_LIMIT - 1; decodeFailed(); }
            }, () => {});
            try { decoder!.configure(decoderConfig); } catch { decodeFailed(); return; }
            needKey = true; return;
          }
          // Skip old video (speed report, fix 10). On a slow network the old frames wait in the
          // operating system's network buffers (several MB). The runner and the proxy cannot see
          // those buffers: a test with a viewer that stopped reading for 12 s showed 12 s old frames
          // and an empty runner queue. Only the browser sees each frame's age, from the runner's send
          // time in the packet. So when a frame is older than STALE_FRAME_MS, drop it and every frame
          // up to a fresh keyframe (delta frames need the frames before them; an old keyframe is old
          // too), and ask the runner for a keyframe. The old bytes must still arrive, so the picture
          // stops for a moment, but it then continues from the current screen and does not replay
          // the old video. If the frames stay old for STALE_LIMIT_MS, the network is slower than the
          // video: reconnect, with saver quality on "auto".
          const age = calibrated ? Date.now() + offset - packet.sent : 0;
          if (!replay && age > STALE_FRAME_MS) {
            needKey = true; staleSince ||= Date.now();
            if (Date.now() - staleSince > STALE_LIMIT_MS) {
              report?.("reconnect", "stale"); if (quality === "auto") onSaver(); ws.close(); return;
            }
            if (Date.now() - keyAskedAt >= 1000) { keyAskedAt = Date.now(); ws.send(JSON.stringify({ type: "keyframe" })); }
            return;
          }
          staleSince = 0;
          if (replay && dropReplay) { needKey = true; return; }
          // The runner ignores a keyframe request within 500 ms of another one (RESET_GAP_MS): ask again.
          if (dropReplay && needKey && !packet.key && Date.now() - keyAskedAt >= 1000) {
            keyAskedAt = Date.now(); ws.send(JSON.stringify({ type: "keyframe" }));
          }
          if (decoder!.state !== "configured" || (needKey && !packet.key)) return;
          if (!replay && decoder!.decodeQueueSize > 5) {
            // The decoder is behind. Before, this closed the socket at once, so the viewer saw a
            // reconnect for a short slow moment. Now drop frames until the next keyframe (delta
            // frames need the frames before them) and ask the runner for one. Only when it falls
            // behind again within 10 s is the device too slow for this quality: then reconnect
            // as before, with saver quality on "auto".
            // A waiting direct session never reconnects for this: the user sees Vercel, so it has time to
            // ask again. Before, 3 of 12 test runs stayed on Vercel because the replay burst filled the queue.
            if (Date.now() - skippedAt > 10_000 || options.waiting()) {
              skippedAt = Date.now(); needKey = true;
              ws.send(JSON.stringify({ type: "keyframe" }));
              return;
            }
            report?.("reconnect", "queue_full"); if (quality === "auto") onSaver(); ws.close(); return;
          }
          let data = packet.data;
          if (packet.key) { data = new Uint8Array(config.length + packet.data.length); data.set(config); data.set(packet.data, config.length); }
          needKey = false; sent.set(packet.pts, { sent: packet.sent, receivedAt: performance.now(), replay });
          if (sent.size > 120) { ws.close(); return; }
          decoder!.decode(new EncodedVideoChunk({ type: packet.key ? "key" : "delta", timestamp: packet.pts, data }));
        } catch { ws.close(); }
      };
      ws.onerror = () => { if (current(ws, attempt)) ws.close(); };
      ws.onclose = event => {
        if (!current(ws, attempt)) return;
        // The proxy classifies an upgrade failure against the codespace state and closes with 4001.
        // GitHub answers 401 on the forwarded port while a codespace shuts down; retrying or using
        // the tunnel cannot work then, so do not schedule a retry. Do not remove this check.
        if (event?.code === 4001) { report?.("reconnect", "phone_stopped"); stop(); transition("stopped"); return; }
        if (viaDirect && !opened) { directFallback(); return; }
        report?.("reconnect", "socket_closed"); stop();
        scheduleRetry();
      };
    } catch {
      if (attempt === request && !attempt.signal.aborted) { stop(); scheduleRetry(); }
    }
  }
  const resume = () => {
    // A window focus must not restart a direct socket that waits to open.
    if (document.hidden || state === "disposed" || options.waiting()) return;
    clearTimeout(hiddenTimer);
    // A window change while the stream still delivers frames needs no reconnect.
    if (state === "streaming" && socket?.readyState === WebSocket.OPEN) { dropHeld(); return; }
    if (performance.now() - lastResume < 250) return;
    lastResume = performance.now();
    const open = socket;
    // The socket painted frames before the tab switch and is still open. It is live, so input works
    // at once. A static screen sends no frames; the 15 s message watchdog catches a dead socket.
    if (open && open.readyState === WebSocket.OPEN && socketPainted) {
      open.send(JSON.stringify({ type: "ping", time: Date.now() }));
      // Draw the newest frame from the hidden time, so the screen is current at once (see `held`).
      // No held frame, or the canvas refused it: ask the runner for a keyframe, one round trip.
      // acceptFramesAfter stays as it is on this path. Decoding is asynchronous: a frame that arrived
      // while hidden can finish decoding just after this point. It is newer than `held`, so it must be
      // drawn. Moving the gate here dropped it, and a still phone then showed the older held frame.
      const frame = held; held = undefined;
      let drawn = false;
      if (frame) {
        try { drawn = onFrame(frame); } catch (error) {
          // A failed draw falls through to the keyframe request below, so the view still recovers.
          console.error("[video] drawing the held frame failed", error instanceof Error ? error.name : "unknown");
        } finally { frame.close(); }
      }
      if (!drawn) open.send(JSON.stringify({ type: "keyframe" }));
      report?.("presence"); transition("streaming"); return;
    }
    // This path waits for a new frame or reconnects; frames from before the hide are not current.
    dropHeld();
    acceptFramesAfter = lastResume;
    transition("connecting");
    report?.("presence");
    retry = 0;
    const ws = socket;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "ping", time: Date.now() }));
      // Keep the open socket. Reconnect only if no new frame arrives, for example on a static screen.
      clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => { void connect(); }, RESUME_FRAME_WAIT_MS);
    } else { void connect(); }
  };
  // Page close: one last presence that outlives the page, so the server sees the viewer leave.
  const pagehide = () => { if (!disposed()) report?.("presence", "hidden", true); };
  const visibility = () => {
    if (disposed()) return;
    if (!document.hidden) { resume(); return; }
    transition("suspended");
    report?.("presence", "hidden");
    clearTimeout(hiddenTimer);
    clearTimeout(resumeTimer);
    // Short absences keep the capture process and connection alive. Long ones free them.
    hiddenTimer = setTimeout(stop, HIDDEN_DISCONNECT_MS);
  };
  onState(state);
  document.addEventListener("visibilitychange", visibility); void connect();
  window.addEventListener("focus", resume);
  window.addEventListener("pagehide", pagehide);
  window.addEventListener("online", networkChanged);
  networkInfo()?.addEventListener?.("change", networkChanged);
  return { send, syncSound, reportFallback: () => report?.("screenshot_fallback"), dispose };
}

function createFallback({ id, onState }: VideoConnectionOptions) {
  const request = new AbortController();
  let report: ReturnType<typeof phoneTiming> | undefined, enabled = true;
  const issue = async () => {
    const started = performance.now();
    try {
      // Only the attemptId is used here, never the relay ticket.
      const response = await fetch(streamTicketUrl(id, { relay: false }), { method: "POST", signal: request.signal });
      if (!response.ok) {
        // A stopped phone never recovers on a timer; the page refresh shows its Wake control.
        if (await phoneStopped(response)) {
          enabled = false; clearInterval(presence); clearInterval(renewal); onState("stopped");
        }
        return;
      }
      const { attemptId } = await readPhoneResponse(response, parseStreamTicket);
      if (request.signal.aborted) return;
      enabled = typeof attemptId === "string";
      report = phoneTiming(id, attemptId, started);
      report("presence");
    } catch { /* Diagnostics cannot interrupt screenshot fallback. */ }
  };
  onState("fallback"); void issue();
  const presence = setInterval(() => report?.("presence"), PRESENCE_INTERVAL_MS);
  const renewal = setInterval(() => { if (enabled) void issue(); }, TICKET_RENEW_MS);
  const pagehide = () => report?.("presence", "hidden", true);
  window.addEventListener("pagehide", pagehide);
  const visibility = () => report?.("presence", document.hidden ? "hidden" : "none");
  document.addEventListener("visibilitychange", visibility);
  return {
    send: (_input: Record<string, unknown>) => false,
    soundChanged() {},
    reportFallback: () => report?.("screenshot_fallback"),
    dispose() {
      if (request.signal.aborted) return;
      request.abort(); clearInterval(presence); clearInterval(renewal);
      report = undefined; flushPhoneTiming(); onState("disposed");
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", pagehide);
    },
  };
}
