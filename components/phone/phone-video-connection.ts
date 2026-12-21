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
// The direct path (browser -> codespace port 8791) must open in this time, or the browser uses Vercel.
const DIRECT_OPEN_MS = 3_000;
// The direct socket's head start. When it is still not open after this, the Vercel relay starts beside it and
// the first socket to open carries the video. Before, the relay started only after DIRECT_OPEN_MS: 47% of direct
// tries timed out (19 to 21 Dec 2026), and those views painted at 5.7 s against 3.5 s. A shorter head start
// would ask for a relay ticket (two Turso writes, one Vercel function) in views where direct works.
const RELAY_AFTER_MS = 1_200;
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
};

/** The ticket route answers 409 with a distinct code once the phone row is no longer running. */
async function phoneStopped(response: Response) {
  if (response.status !== 409) return false;
  try {
    const body = await response.json() as { errorCode?: unknown };
    return body?.errorCode === "phone_stopped";
  } catch { return false; }
}

/** Starts one live session. dispose() is idempotent and prevents all later delivery.
 * Attempts move connecting -> streaming/retrying; visibility suspends and resumes them.
 * Unsupported browsers stay in fallback. Disposal is terminal for either path.
 */
export function createPhoneVideoConnection(options: VideoConnectionOptions) {
  if (!("VideoDecoder" in window)) return createFallback(options);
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
  // The newest frame decoded while the tab was hidden; see `held` in the decoder output and resume().
  // Rule: it exists only while the tab is hidden on a socket that already painted. resume() always
  // takes it (draws it, or drops it), and stop() drops it, so it never outlives that socket or that hide.
  let held: VideoFrame | undefined;
  const dropHeld = () => { held?.close(); held = undefined; };
  // The relay socket that races a slow direct socket. `socket` is the direct one until one of them opens.
  let backup: WebSocket | null = null;
  let relayTimer: ReturnType<typeof setTimeout> | undefined;
  const drop = (ws: WebSocket | null) => { if (ws) { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; ws.close(); } };
  let request: AbortController | undefined, frames = 0, tick = performance.now(), offset = 0, delay = 0;
  const sent = new Map<number, { sent: number; receivedAt: number; replay?: boolean }>();
  const stop = () => {
    request?.abort(); clearTimeout(timer); clearInterval(watchdog); clearTimeout(firstFrame); clearTimeout(resumeTimer);
    clearInterval(presence); clearInterval(renewal); clearTimeout(relayTimer);
    const ws = socket, spare = backup; socket = backup = null;
    drop(ws); drop(spare);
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
  function dispose() {
    if (state === "disposed") return;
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
      const open = (toDirect: boolean, pass: string) => {
        const url = toDirect ? new URL(`${direct!.url}/stream`) : new URL(`/app/phones/${encodeURIComponent(id)}/stream`, location.href);
        if (!toDirect) url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
        url.searchParams.set("ticket", pass);
        // The direct ticket carries the quality in its signed part.
        url.searchParams.set("quality", quality);
        // Always ask for audio: a recording keeps it even while the speaker is off. It costs 64 kbit/s.
        url.searchParams.set("audio", "1");
        const opened = new WebSocket(url); opened.binaryType = "arraybuffer";
        return opened;
      };
      const pass = viaDirect ? direct!.ticket : ticket;
      // Direct failed after this ticket was asked with relay=0: ask again now, which sends relay=1.
      if (!pass) { stop(); void connect(); return; }
      // The socket that carries this attempt. Only the relay that wins the race replaces it, before any frame.
      let ws = open(viaDirect, pass), usesDirect = viaDirect;
      socket = ws;
      let config = new Uint8Array(), needKey = true, lastMessage = Date.now(), lastVideo = lastMessage;
      let decoded = false, painted = false, opened = false;
      // A late viewer first gets a replay of the recent video, so its screen matches the phone at once.
      // Those frames are old on purpose: skip the age checks, and draw only the last one.
      let replayIncoming = 0, replayPaint = 0;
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
      // The direct path did not open: remember it, and tell the server and the page.
      const directFailedNow = (result: "blocked" | "slow") => {
        skippedDirect = true;
        markDirectFailed(id, result);
        // Show the network notice only after the server has checked the port, so a closed port
        // (our fault) never flashes DNS advice. A real block still shows it, a few seconds later.
        void reportDirect(id, result).then(reopened => {
          if (disposed()) return;
          if (reopened) directReopened(); else options.onDirect?.(result);
        });
        report?.("direct_path", result === "blocked" ? "connection_failed" : "timeout");
      };
      // The race of a slow direct socket and the relay. racing: a relay ticket or socket is on its way.
      let racing = false, directDead = false;
      /** Direct was refused, or it did not open in DIRECT_OPEN_MS. */
      const directLost = () => {
        directFailedNow(performance.now() - directStarted < DIRECT_BLOCKED_MS ? "blocked" : "slow");
        if (!racing) { report?.("reconnect", "socket_closed"); stop(); void connect(); return; }
        directDead = true; drop(ws); clearTimeout(firstFrame);
        firstFrame = setTimeout(() => { if (current(ws, attempt) && !opened) relayLost(); }, CONNECT_WAIT_MS);
      };
      /** The relay did not open. A direct socket that still tries keeps its full time. */
      const relayLost = () => {
        racing = false; drop(backup); backup = null;
        if (directDead) { report?.("reconnect", "socket_closed"); stop(); scheduleRetry(); }
      };
      /**
       * The relay opened first. Direct counts as slow, so a reconnect in the next minute goes to the relay
       * at once and does not race again.
       */
      const relayWins = (relay: WebSocket) => {
        if (!directDead) { directFailedNow("slow"); drop(ws); }
        ws = socket = relay; backup = null; usesDirect = false;
        listen(); ws.onopen!(new Event("open"));
      };
      const startRelay = async () => {
        const live = () => current(ws, attempt) && !opened;
        racing = true;
        try {
          const response = await fetch(streamTicketUrl(id, { quality, relay: true }), { method: "POST", signal: attempt.signal });
          const { ticket: relayTicket } = response.ok ? await readPhoneResponse(response, parseStreamTicket) : {};
          if (!live()) return;
          if (!relayTicket || document.hidden) { relayLost(); return; }
          const relay = backup = open(false, relayTicket);
          relay.onopen = () => { if (backup === relay && live()) relayWins(relay); };
          relay.onerror = () => { if (backup === relay) relay.close(); };
          relay.onclose = event => {
            if (backup !== relay || !live()) return;
            // The proxy says that the codespace stops (see ws.onclose below): a retry cannot work.
            if (event?.code === 4001) { report?.("reconnect", "phone_stopped"); stop(); transition("stopped"); return; }
            relayLost();
          };
        } catch { if (live()) relayLost(); }
      };
      if (viaDirect) relayTimer = setTimeout(() => { if (current(ws, attempt) && !opened) void startRelay(); }, RELAY_AFTER_MS);
      firstFrame = setTimeout(() => {
        if (!current(ws, attempt) || opened) return;
        if (viaDirect) directLost(); else stale();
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
                if (current(ws, attempt) && !document.hidden) report?.("first_painted");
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
      const listen = () => {
      ws.onopen = () => {
        if (!current(ws, attempt)) return;
        opened = true; lastMessage = lastVideo = Date.now();
        // Direct won, or there was no race: a relay that is still on its way must not open a second viewer.
        clearTimeout(relayTimer); drop(backup); backup = null;
        if (usesDirect) { options.onDirect?.("ok"); void reportDirect(id, "ok"); report?.("direct_path"); }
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
              return;
            }
            if (message.type === "replay" && Number.isSafeInteger(message.frames) && message.frames > 0) {
              replayIncoming = replayPaint = Math.min(message.frames, 120); return;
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
          if (decoder!.state !== "configured" || (needKey && !packet.key)) return;
          if (!replay && decoder!.decodeQueueSize > 5) {
            // The decoder is behind. Before, this closed the socket at once, so the viewer saw a
            // reconnect for a short slow moment. Now drop frames until the next keyframe (delta
            // frames need the frames before them) and ask the runner for one. Only when it falls
            // behind again within 10 s is the device too slow for this quality: then reconnect
            // as before, with saver quality on "auto".
            if (Date.now() - skippedAt > 10_000) {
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
        if (usesDirect && !opened) { directLost(); return; }
        report?.("reconnect", "socket_closed"); stop();
        scheduleRetry();
      };
      };
      listen();
    } catch {
      if (attempt === request && !attempt.signal.aborted) { stop(); scheduleRetry(); }
    }
  }
  const resume = () => {
    if (document.hidden || state === "disposed") return;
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
  return { send, reportFallback: () => report?.("screenshot_fallback"), dispose };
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
