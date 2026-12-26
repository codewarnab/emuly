import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { createPhoneVideoConnection, type VideoConnectionState } from "../../components/phone/phone-video-connection.ts";
import { flushPhoneTiming } from "../../components/phone/phone-timing.ts";

function browser(t: TestContext, supported = true) {
  const cleanups: (() => void)[] = [], sessions: ReturnType<typeof createPhoneVideoConnection>[] = [];
  t.after(() => { for (const session of sessions) session.dispose(); for (const cleanup of cleanups) cleanup(); });
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1000 });
  t.mock.method(performance, "now", () => Date.now());
  const document = Object.assign(new EventTarget(), { hidden: false });
  const window = new EventTarget();
  const sockets: Socket[] = [], decoders: Decoder[] = [];
  // Frames copied with clone() and not closed yet: proves the hidden tab holds at most one.
  const clones = { open: 0 };
  const drawn: number[] = [];
  const requests: { url: string; signal?: AbortSignal | null; body?: string }[] = [];
  const animations = new Map<number, FrameRequestCallback>();
  let animation = 0;
  class Socket {
    static OPEN = 1;
    readyState = 1;
    binaryType = "";
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string | ArrayBuffer }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: ((event: { code: number }) => void) | null = null;
    messages: string[] = [];
    url: URL;
    constructor(url: URL) { this.url = url; sockets.push(this); }
    send(message: string) { this.messages.push(message); }
    close(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }
  }
  class Decoder {
    state = "unconfigured";
    decodeQueueSize = 0;
    automatic = true;
    callbacks: { output: (frame: VideoFrame) => void; error: () => void };
    constructor(callbacks: Decoder["callbacks"]) { this.callbacks = callbacks; decoders.push(this); }
    static async isConfigSupported() { return { supported: true }; }
    configure() { this.state = "configured"; }
    decoded: number[] = [];
    decode(chunk: { timestamp: number }) { this.decoded.push(chunk.timestamp); if (this.automatic) this.output(chunk.timestamp); }
    output(timestamp: number) {
      let closed = false;
      const clone = () => { clones.open++; let gone = false;
        return { timestamp, clone, close: () => { if (!gone) { gone = true; clones.open--; } } } as unknown as VideoFrame; };
      this.callbacks.output({ timestamp, clone, close: () => { closed = true; } } as unknown as VideoFrame);
      assert.equal(closed, true, "every decoder output releases its frame");
    }
    close() { this.state = "closed"; }
  }
  function replace(name: string, value: unknown) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    cleanups.push(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  if (supported) Object.assign(window, { VideoDecoder: Decoder });
  replace("window", window); replace("document", document);
  replace("location", new URL("https://phone.invalid/app"));
  replace("WebSocket", Socket); replace("VideoDecoder", Decoder);
  replace("EncodedVideoChunk", class { timestamp: number; constructor(chunk: { timestamp: number }) { this.timestamp = chunk.timestamp; } });
  replace("requestAnimationFrame", (callback: FrameRequestCallback) => { animations.set(++animation, callback); return animation; });
  replace("cancelAnimationFrame", (id: number) => animations.delete(id));
  const beacons: { url: string; type: string; body: Record<string, unknown>; parsed: Promise<void> }[] = [];
  replace("navigator", { sendBeacon: (url: string, data: Blob) => {
    const entry = { url, type: data.type, body: {} as Record<string, unknown>, parsed: Promise.resolve() };
    // Kept, so a test awaits the parse instead of hoping it ends within one tick.
    entry.parsed = data.text().then(text => { entry.body = JSON.parse(text); });
    beacons.push(entry); return true;
  } });
  let ticket: () => Promise<unknown> = async () => ({ ticket: "synthetic", attemptId: "attempt" });
  let failure: { status: number; body: unknown } | undefined;
  // What POST /direct-result answers; undefined keeps the old reply (no status, so not "reopened").
  let directResult: unknown;
  replace("fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, signal: init.signal, body: typeof init.body === "string" ? init.body : undefined });
    if (directResult !== undefined && url.endsWith("/direct-result")) return { ok: true, status: 200, json: async () => directResult };
    if (failure) {
      const current = failure;
      return { ok: false, status: current.status, json: async () => current.body };
    }
    return { ok: true, json: ticket };
  });
  const states: VideoConnectionState[] = [];
  let frames = 0, saver = 0;
  // How the canvas answers a draw: "ok", "refuse" (returns false, e.g. no 2d context) or "throw".
  let draw: "ok" | "refuse" | "throw" = "ok";
  const direct: string[] = [];
  let movable = true, sound = false;
  const start = () => {
    const connection = createPhoneVideoConnection({ id: "phone/a", quality: "auto", onDirect: result => direct.push(result), canMove: () => movable, wantsSound: () => sound,
      onState: state => states.push(state), onFrame: frame => {
        if (draw === "throw") throw new Error("canvas lost");
        if (draw === "refuse") return false;
        frames++; drawn.push(frame.timestamp); return true;
      },
      onStats: () => {}, onSaver: () => { saver++; } });
    sessions.push(connection);
    return connection;
  };
  function packet(socket: Socket, flags: number, pts = 100, sent = Date.now()) {
    const bytes = new ArrayBuffer(29), view = new DataView(bytes);
    view.setUint8(0, flags); view.setBigUint64(1, BigInt(pts)); view.setFloat64(9, sent);
    new Uint8Array(bytes, 17).set([0, 0, 0, 1, 0x67, 0x42, 0x80, 0x1f, 0, 0, 1, 0x68]);
    socket.onmessage?.({ data: bytes });
  }
  // Timing reports wait in a batch: send them now, then read every record sent so far.
  const timings = () => { flushPhoneTiming(); return requests.filter(r => r.url.endsWith("/timing") && r.body)
    .flatMap(r => (JSON.parse(r.body!) as { records: Record<string, unknown>[] }).records); };
  const beaconRecord = (i: number) => (beacons[i]!.body.records as Record<string, unknown>[]).at(-1)!;
  return { start, clones, drawn, direct, states, sockets, decoders, requests, beacons, timings, beaconRecord, document, window, animations, packet,
    frames: () => frames, saver: () => saver, ticket: (next: typeof ticket) => { ticket = next; },
    canMove: (value: boolean) => { movable = value; },
    sound: (value: boolean) => { sound = value; },
    fail: (status: number, body: unknown) => { failure = { status, body }; },
    drawMode: (mode: typeof draw) => { draw = mode; }, directResult: (value: unknown) => { directResult = value; } };
}

test("live sessions decode frames and send controls only while a socket is open", async t => {
  const b = browser(t), session = b.start();
  await setImmediate();
  const first = b.sockets[0];
  assert.equal(session.send({ type: "key" }), false);
  b.packet(first, 2); b.packet(first, 1);
  assert.equal(b.frames(), 1);
  assert.equal(b.states.at(-1), "streaming");
  assert.equal(session.send({ type: "key", key: "home" }), true);
  assert.deepEqual(JSON.parse(first.messages.at(-1)!), { type: "key", key: "home" });
  session.dispose(); session.dispose();
  assert.equal(b.states.at(-1), "disposed");
  assert.equal(first.readyState, 3);
  assert.equal(session.send({ type: "key" }), false);
});

test("a closed live socket retries after 1 s with a fresh socket and decoder", async t => {
  const b = browser(t), session = b.start();
  await setImmediate();
  const first = b.sockets[0];
  b.packet(first, 2); b.packet(first, 1);
  first.close();
  assert.equal(b.decoders[0].state, "closed");
  assert.equal(b.animations.size, 0);
  assert.equal(b.states.at(-1), "retrying");
  t.mock.timers.tick(999); await setImmediate(); assert.equal(b.sockets.length, 1);
  t.mock.timers.tick(1); await setImmediate(); assert.equal(b.sockets.length, 2);
  session.dispose();
});

test("callbacks from a previous attempt are rejected, and a disposed session stays quiet", async t => {
  const b = browser(t), session = b.start();
  await setImmediate();
  const first = b.sockets[0], staleMessage = first.onmessage!, staleError = b.decoders[0].callbacks.error;
  b.packet(first, 2); b.packet(first, 1);
  first.close();
  t.mock.timers.tick(1000); await setImmediate();
  b.packet(b.sockets[1], 2); b.decoders[1].automatic = false; b.packet(b.sockets[1], 1);
  staleError(); staleMessage({ data: "invalid" }); b.decoders[0].output(100);
  assert.equal(b.sockets[1].readyState, 1);
  assert.equal(b.frames(), 1);
  b.decoders[1].output(100); assert.equal(b.frames(), 2);
  session.dispose();
  const requests = b.requests.length;
  b.window.dispatchEvent(new Event("focus")); t.mock.timers.tick(120000); await setImmediate();
  assert.equal(b.requests.length, requests);
  assert.equal(b.states.at(-1), "disposed");
  assert.equal(b.sockets[1].readyState, 3);
});

// A stopped phone ends the session: a 4001 close, a phone_stopped ticket reply, or a 401, 403 or 404 ticket reply.
const stopped: [string, (b: ReturnType<typeof browser>) => void, (b: ReturnType<typeof browser>) => void][] = [
  ["close code 4001", () => {}, b => b.sockets[0].close(4001)],
  ["a phone_stopped ticket response", b => b.fail(409, { errorCode: "phone_stopped" }), () => {}],
  ...[401, 403, 404].map((status): [string, (b: ReturnType<typeof browser>) => void, (b: ReturnType<typeof browser>) => void] =>
    [`a ${status} ticket response`, b => b.fail(status, { error: "denied" }), () => {}]),
];
for (const [name, before, after] of stopped) test(`${name} stops without scheduling a retry`, async t => {
  const b = browser(t);
  before(b);
  const session = b.start(); await setImmediate();
  after(b); await setImmediate();
  assert.equal(b.states.at(-1), "stopped");
  const sockets = b.sockets.length, requests = b.requests.length;
  t.mock.timers.tick(60000); await setImmediate();
  assert.equal(b.sockets.length, sockets, "a stopped phone is not reconnected");
  // A closed socket may still send timing reports, so only a failed ticket is counted by requests.
  if (!name.startsWith("close")) assert.equal(b.requests.length, requests, "a stopped phone is not retried");
  assert.equal(b.states.at(-1), "stopped");
  session.dispose();
});

test("visibility keeps brief switches alive and suspends longer hidden sessions", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0]; b.packet(ws, 2); b.packet(ws, 1);
  b.window.dispatchEvent(new Event("focus"));
  t.mock.timers.tick(10000); await setImmediate(); assert.equal(b.sockets.length, 1, "focus on a healthy stream keeps it");
  b.document.hidden = true; b.document.dispatchEvent(new Event("visibilitychange"));
  // The server answers each heartbeat, so the watchdog keeps the socket open.
  for (let waited = 0; waited < 59999; waited += 4999) {
    t.mock.timers.tick(Math.min(4999, 59999 - waited));
    ws.onmessage?.({ data: JSON.stringify({ type: "pong", server: Date.now(), time: Date.now() }) });
  }
  assert.equal(ws.readyState, 1);
  b.document.hidden = false; b.document.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(1); b.packet(ws, 1, 101);
  t.mock.timers.tick(5000); await setImmediate(); assert.equal(b.sockets.length, 1);
  b.document.hidden = true; b.document.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(60000); assert.equal(ws.readyState, 3);
  t.mock.timers.tick(5000); await setImmediate(); assert.equal(b.sockets.length, 1);
  b.document.hidden = false; b.window.dispatchEvent(new Event("focus")); await setImmediate();
  assert.equal(b.sockets.length, 2);
  session.dispose();
});

test("a socket gets 20 s to open and 15 s after open for its first frame", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const never = b.sockets[0];
  t.mock.timers.tick(19999); await setImmediate();
  assert.notEqual(never.readyState, 3, "a socket that is still opening is not closed before 20 s");
  t.mock.timers.tick(1); await setImmediate();
  assert.equal(never.readyState, 3, "a socket that never opens is closed after 20 s");
  t.mock.timers.tick(1000); await setImmediate();
  assert.equal(b.sockets.length, 2, "and is retried");
  const ws = b.sockets[1];
  ws.onopen?.();
  t.mock.timers.tick(14000); await setImmediate();
  assert.notEqual(ws.readyState, 3);
  t.mock.timers.tick(1000); await setImmediate();
  assert.equal(ws.readyState, 3, "no frame 15 s after open closes the socket");
  session.dispose();
});

test("pongs do not hide a socket without a painted frame", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0];
  ws.onopen?.();
  for (let waited = 0; waited < 15000; waited += 1000) {
    ws.onmessage?.({ data: JSON.stringify({ type: "pong", server: Date.now(), time: Date.now() }) });
    t.mock.timers.tick(1000);
  }
  await setImmediate();
  assert.equal(ws.readyState, 3);
  assert.equal(b.states.at(-1), "retrying");
  t.mock.timers.tick(1000); await setImmediate();
  assert.equal(b.sockets.length, 2);
  session.dispose();
});

test("resume reconnects a static screen; the decoder skips to a keyframe once, then asks for saver quality", async t => {
  const b = browser(t); b.start(); await setImmediate();
  b.window.dispatchEvent(new Event("focus"));
  t.mock.timers.tick(4999); await setImmediate(); assert.equal(b.sockets.length, 1);
  t.mock.timers.tick(1); await setImmediate();
  assert.equal(b.sockets.length, 2);
  const ws = b.sockets[1]; b.packet(ws, 2); b.decoders[1].decodeQueueSize = 6; b.packet(ws, 1);
  // First time behind: keep the socket, drop frames, and ask the runner for a keyframe.
  assert.equal(b.saver(), 0); assert.notEqual(ws.readyState, 3);
  assert.ok(ws.messages.includes('{"type":"keyframe"}'));
  // Behind again within 10 s: the device is too slow for this quality, so reconnect with saver.
  b.packet(ws, 1);
  assert.equal(b.saver(), 1); assert.equal(ws.readyState, 3);
});

for (const supported of [true, false]) test(`disposal ignores late ${supported ? "video" : "fallback"} tickets`, async t => {
  const b = browser(t, supported);
  let resolve!: (value: unknown) => void;
  b.ticket(() => new Promise(done => { resolve = done; }));
  const session = b.start(); await setImmediate(); session.dispose();
  assert.equal(b.requests[0].signal?.aborted, true);
  resolve({ ticket: "late", attemptId: "late" }); await setImmediate();
  assert.equal(b.sockets.length, 0);
  assert.deepEqual(b.states, supported ? ["suspended", "connecting", "disposed"] : ["fallback", "disposed"]);
});

test("ticket failures use bounded retry delays and disposal cancels the next retry", async t => {
  const b = browser(t);
  b.ticket(async () => { throw new Error("offline"); });
  const session = b.start(); await setImmediate();
  for (const delay of [1000, 2000, 5000, 5000]) {
    const before = b.requests.length;
    t.mock.timers.tick(delay - 1); await setImmediate(); assert.equal(b.requests.length, before);
    t.mock.timers.tick(1); await setImmediate(); assert.equal(b.requests.length, before + 1);
  }
  session.dispose(); const before = b.requests.length;
  t.mock.timers.tick(10000); await setImmediate(); assert.equal(b.requests.length, before);
});

test("malformed stream tickets retry without opening a socket", async t => {
  const b = browser(t);
  b.ticket(async () => ({ ticket: 123, attemptId: {} }));
  b.start(); await setImmediate();
  assert.equal(b.sockets.length, 0);
  assert.equal(b.states.at(-1), "retrying");
  b.ticket(async () => ({ ticket: "valid-without-diagnostics" }));
  t.mock.timers.tick(1000); await setImmediate();
  assert.equal(b.sockets.length, 1);
});

test("screenshot fallback reports presence without sockets and stops after disposal", async t => {
  const b = browser(t, false), session = b.start(); await setImmediate();
  assert.equal(b.sockets.length, 0); assert.equal(b.states.at(-1), "fallback");
  session.reportFallback();
  const before = b.requests.length;
  const timing = () => b.timings().length;
  const reports = timing();
  t.mock.timers.tick(239_999); await setImmediate(); assert.equal(timing(), reports, "no presence before 4 minutes");
  t.mock.timers.tick(1); await setImmediate(); assert.equal(timing(), reports + 1, "presence every 4 minutes");
  assert.ok(b.requests.length > before);
  b.window.dispatchEvent(new Event("pagehide")); await setImmediate();
  assert.equal(b.beacons.length, 1); assert.equal(b.beacons[0].type, "application/json");
  await b.beacons[0].parsed; assert.equal(b.beaconRecord(0).reason, "hidden");
  session.dispose(); const after = b.requests.length;
  b.window.dispatchEvent(new Event("pagehide")); assert.equal(b.beacons.length, 1, "dispose removes the pagehide listener");
  session.reportFallback(); b.document.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(15 * 60000); await setImmediate();
  assert.equal(b.requests.length, after);
});

function liveStream(t: TestContext) {
  const b = browser(t), session = b.start();
  return { b, session, ready: async () => {
    await setImmediate();
    const ws = b.sockets[0]; ws.onopen?.(); b.packet(ws, 2); b.packet(ws, 1);
    const presence = () => b.timings().filter(r => r.code === "presence").length;
    const tickets = () => b.requests.filter(request => request.url.includes("/stream-ticket")).length;
    // The server answers each heartbeat, so the watchdog keeps the socket open.
    const wait = async (ms: number) => {
      for (let waited = 0; waited < ms; waited += 4999) {
        t.mock.timers.tick(Math.min(4999, ms - waited));
        ws.onmessage?.({ data: JSON.stringify({ type: "pong", server: Date.now(), time: Date.now() }) });
      }
      await setImmediate();
    };
    return { ws, presence, tickets, wait };
  } };
}

test("a live stream sends presence on start and every 4 minutes", async t => {
  const live = liveStream(t), { presence, wait } = await live.ready();
  const start = presence(); assert.ok(start >= 1, "presence on start");
  await wait(239_999); assert.equal(presence(), start, "no presence before 4 minutes");
  await wait(1); assert.equal(presence(), start + 1);
  await wait(479_999); assert.equal(presence(), start + 2, "presence at 8 minutes"); await wait(1); assert.equal(presence(), start + 3, "presence at 12 minutes");
  live.session.dispose();
});

test("a live stream renews its ticket at 15 minutes on its own timer and keeps the socket", async t => {
  const live = liveStream(t), { presence, tickets, wait } = await live.ready();
  const start = presence(); assert.equal(tickets(), 1);
  await wait(899_999); assert.equal(tickets(), 1, "no renew before 15 minutes");
  await wait(1); await setImmediate(); await setImmediate();
  assert.equal(tickets(), 2, "the ticket renews at 15 minutes");
  assert.equal(presence(), start + 4, "presence at 4, 8 and 12 minutes, and the renew sends one more");
  assert.equal(live.b.sockets.length, 1, "renew keeps the socket");
  live.session.dispose();
});

test("a live stream beacons once on page close, and dispose clears its timers and listener", async t => {
  const { b, session, ready } = liveStream(t); await ready();
  b.window.dispatchEvent(new Event("pagehide")); await setImmediate();
  assert.equal(b.beacons.length, 1); assert.equal(b.beacons[0].type, "application/json");
  await b.beacons[0].parsed;
  assert.match(b.beacons[0].url, /\/timing$/); assert.equal(b.beaconRecord(0).reason, "hidden");
  assert.equal(b.beaconRecord(0).code, "presence");
  session.dispose(); const after = b.requests.length;
  b.window.dispatchEvent(new Event("pagehide")); assert.equal(b.beacons.length, 1, "dispose removes the pagehide listener");
  t.mock.timers.tick(30 * 60_000); await setImmediate(); assert.equal(b.requests.length, after, "dispose clears both timers");
});

test("two decoder failures switch to the screenshot view instead of retrying for ever", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  b.decoders[0].callbacks.error();
  assert.equal(b.states.at(-1), "retrying");
  t.mock.timers.tick(1000); await setImmediate();
  assert.equal(b.sockets.length, 2);
  b.decoders[1].callbacks.error();
  assert.equal(b.states.at(-1), "fallback");
  t.mock.timers.tick(60000); await setImmediate();
  assert.equal(b.sockets.length, 2, "no new scrcpy stream after the fallback");
  session.dispose();
});

test("hidden-tab freeze: the newest frame decoded while hidden is drawn at once on return, with no network trip", async t => {
  // Regression (1 Dec 2026): the phone changed while the tab was hidden, then stood still. The tab came
  // back "streaming" but kept the old picture for 25 s, because a static phone sends no new frame.
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0];
  b.packet(ws, 2); b.packet(ws, 1, 100);
  assert.deepEqual(b.drawn, [100]);
  const hide = (hidden: boolean) => { Object.defineProperty(b.document, "hidden", { configurable: true, value: hidden }); b.document.dispatchEvent(new Event("visibilitychange")); };
  hide(true);
  assert.equal(b.states.at(-1), "suspended");
  b.packet(ws, 0, 200); b.packet(ws, 0, 300); b.packet(ws, 0, 400);
  assert.deepEqual(b.drawn, [100], "a hidden tab does not draw");
  assert.equal(b.clones.open, 1, "only the newest hidden frame is kept; older ones are released");
  const before = ws.messages.length;
  hide(false);
  assert.deepEqual(b.drawn, [100, 400], "the screen shows the phone's current picture at once");
  assert.equal(b.clones.open, 0, "the held frame is released after it is drawn");
  assert.equal(b.states.at(-1), "streaming");
  assert.ok(!ws.messages.slice(before).some(m => JSON.parse(m).type === "keyframe"), "no keyframe request: no network trip");
  assert.equal(b.sockets.length, 1, "the live socket is kept");
  assert.equal(session.send({ type: "key", key: "home" }), true, "input works at once");
  t.mock.timers.tick(10000); await setImmediate();
  assert.equal(b.sockets.length, 1, "no reconnect for a static screen");
  session.dispose();
});

test("hidden-tab freeze: with no frame from the hidden time, the return asks the runner for a keyframe", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0];
  b.packet(ws, 2); b.packet(ws, 1, 100);
  const hide = (hidden: boolean) => { Object.defineProperty(b.document, "hidden", { configurable: true, value: hidden }); b.document.dispatchEvent(new Event("visibilitychange")); };
  hide(true); hide(false);
  assert.ok(ws.messages.some(m => JSON.parse(m).type === "keyframe"));
  session.dispose();
});

for (const release of ["the 60 s hidden disconnect", "the view closing"]) test(`hidden-tab freeze: a held frame is released by ${release}`, async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0];
  b.packet(ws, 2); b.packet(ws, 1, 100);
  Object.defineProperty(b.document, "hidden", { configurable: true, value: true }); b.document.dispatchEvent(new Event("visibilitychange"));
  b.packet(ws, 0, 200);
  assert.equal(b.clones.open, 1);
  if (release === "the view closing") session.dispose(); else t.mock.timers.tick(60_000);
  assert.equal(b.clones.open, 0, `${release} frees the frame`);
  session.dispose();
});

const hideTab = (b: ReturnType<typeof browser>, hidden: boolean) => {
  Object.defineProperty(b.document, "hidden", { configurable: true, value: hidden }); b.document.dispatchEvent(new Event("visibilitychange"));
};

test("hidden-tab freeze: a frame that finishes decoding just after the return is drawn, not dropped as old", async t => {
  // Review of PR 55: decoding is asynchronous. Packet 300 arrived while hidden but decoded after the tab
  // came back. resume() used to move the frame gate to "now", so 300 was dropped and a still phone
  // showed the older held frame 200.
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0];
  b.packet(ws, 2); b.packet(ws, 1, 100);
  hideTab(b, true);
  b.packet(ws, 0, 200);
  b.decoders[0].automatic = false;
  t.mock.timers.tick(50);
  b.packet(ws, 0, 300);
  t.mock.timers.tick(50);
  hideTab(b, false);
  assert.deepEqual(b.drawn, [100, 200], "the held frame is drawn at once");
  b.decoders[0].output(300);
  assert.deepEqual(b.drawn, [100, 200, 300], "the newer frame still in the decoder is drawn too");
  assert.equal(b.clones.open, 0);
  session.dispose();
});

test("hidden-tab freeze: a tab hidden before its first paint holds no frame, and its return reconnects cleanly", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0];
  ws.onopen?.();
  b.packet(ws, 2);
  hideTab(b, true);
  b.packet(ws, 1, 100); b.packet(ws, 0, 200);
  assert.equal(b.clones.open, 0, "no ~1 MB frame is kept for a socket that never painted");
  hideTab(b, false);
  assert.equal(b.clones.open, 0);
  assert.deepEqual(b.drawn, []);
  session.dispose();
});

for (const mode of ["refuse", "throw"] as const) test(`hidden-tab freeze: a canvas that ${mode}s the held frame still asks for a keyframe and streams`, async t => {
  {
    const b = browser(t), session = b.start(); await setImmediate();
    const errors = t.mock.method(console, "error", () => {});
    const ws = b.sockets[0];
    b.packet(ws, 2); b.packet(ws, 1, 100);
    hideTab(b, true);
    b.packet(ws, 0, 200);
    b.drawMode(mode);
    const before = ws.messages.length;
    hideTab(b, false);
    assert.ok(ws.messages.slice(before).some(m => JSON.parse(m).type === "keyframe"), `${mode}: asks for a keyframe`);
    assert.equal(b.states.at(-1), "streaming", `${mode}: the view does not stay suspended`);
    assert.equal(b.clones.open, 0, `${mode}: the held frame is released`);
    if (mode === "throw") assert.equal(errors.mock.callCount(), 1, "the failed draw is logged, without its message");
    errors.mock.restore();
    session.dispose();
  }
});

test("hidden-tab freeze: many hide and show cycles never keep more than one frame", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0];
  b.packet(ws, 2); b.packet(ws, 1, 100);
  let pts = 100;
  for (let i = 0; i < 50; i++) {
    hideTab(b, true);
    for (let j = 0; j < 5; j++) { b.packet(ws, 0, pts += 10); assert.ok(b.clones.open <= 1); }
    t.mock.timers.tick(300);
    hideTab(b, false);
    assert.equal(b.drawn.at(-1), pts, `cycle ${i}: the newest frame is on screen`);
    assert.equal(b.clones.open, 0);
  }
  assert.equal(b.sockets.length, 1, "no reconnect in 50 cycles");
  session.dispose();
});

test("old frames are skipped up to a fresh keyframe, and video that stays old reconnects with saver", async t => {
  const b = browser(t); b.start(); await setImmediate();
  const ws = b.sockets[0];
  ws.onmessage?.({ data: JSON.stringify({ type: "pong", server: Date.now(), time: Date.now() }) });
  b.packet(ws, 2); b.packet(ws, 1, 100);
  // A 3 s old delta and a 3 s old keyframe: both dropped, and one keyframe request.
  b.packet(ws, 0, 101, Date.now() - 3000); b.packet(ws, 1, 102, Date.now() - 3000);
  assert.equal(ws.messages.filter(m => m === '{"type":"keyframe"}').length, 1);
  // A fresh delta still waits for a keyframe; a fresh keyframe decodes again.
  b.packet(ws, 0, 103); b.packet(ws, 1, 104);
  assert.deepEqual(b.decoders[0].decoded, [100, 104]);
  assert.equal(b.saver(), 0); assert.notEqual(ws.readyState, 3);
  // Old for more than 5 s: the network is slower than the video.
  b.packet(ws, 0, 105, Date.now() - 3000);
  t.mock.timers.tick(5001);
  b.packet(ws, 0, 106, Date.now() - 3000);
  assert.equal(b.saver(), 1); assert.equal(ws.readyState, 3);
});

test("each video packet gets an ack with its pts, so the runner sees the real delay", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0];
  ws.onopen?.(); b.packet(ws, 2, 0); b.packet(ws, 1, 101); b.packet(ws, 0, 102);
  const acks = ws.messages.map(message => JSON.parse(message)).filter(message => message.type === "ack");
  assert.deepEqual(acks, [{ type: "ack", pts: 101 }, { type: "ack", pts: 102 }], "no ack for the config packet");
  session.dispose();
});

test("a replay burst is decoded in full but only its last frame is drawn, and its age does not count as delay", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0];
  ws.onopen?.();
  ws.onmessage?.({ data: JSON.stringify({ type: "pong", time: Date.now(), server: Date.now() }) });
  b.packet(ws, 2, 0);
  ws.onmessage?.({ data: JSON.stringify({ type: "replay", frames: 3 }) });
  const old = Date.now() - 60_000;
  b.packet(ws, 1, 201, old); b.packet(ws, 0, 202, old); b.packet(ws, 0, 203, old);
  assert.equal(b.frames(), 1, "only the last replay frame is drawn");
  assert.equal(ws.messages.some(message => JSON.parse(message).type === "keyframe"), false, "old replay frames are not stale");
  assert.equal(b.states.at(-1), "streaming");
  b.packet(ws, 0, 204);
  assert.equal(b.frames(), 2, "live frames draw as before");
  session.dispose();
});

function storage(t: TestContext) {
  const items = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); } } });
  t.after(() => { Reflect.deleteProperty(globalThis, "sessionStorage"); });
  return items;
}
const DIRECT = { url: "wss://phone-a-8791.app.github.dev", ticket: "part.sig" };

test("direct: a direct ticket opens the codespace port, and the quality goes to the ticket route; no direct ticket uses Vercel", async t => {
  const b = browser(t); storage(t);
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt", direct: DIRECT }));
  const session = b.start(); await setImmediate();
  assert.match(b.requests[0].url, /stream-ticket\?quality=auto&relay=0$/, "no relay ticket while direct comes first");
  const ws = b.sockets[0];
  assert.equal(`${ws.url.origin}${ws.url.pathname}`, "wss://phone-a-8791.app.github.dev/stream");
  assert.equal(ws.url.searchParams.get("ticket"), "part.sig");
  ws.onopen?.(); b.packet(ws, 2); b.packet(ws, 1);
  assert.equal(b.states.at(-1), "streaming");
  session.dispose();
  // With no direct ticket, the stream uses Vercel as before.
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt" }));
  const plain = b.start(); await setImmediate();
  assert.equal(b.sockets.at(-1)!.url.host, "phone.invalid");
  plain.dispose();
});

test("direct: a direct socket that does not open in 1.2 s falls back to Vercel at once, and tries direct again after a minute", async t => {
  const b = browser(t); const items = storage(t);
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt", direct: DIRECT }));
  const session = b.start(); await setImmediate();
  t.mock.timers.tick(1199); await setImmediate();
  assert.equal(b.sockets.length, 1);
  t.mock.timers.tick(1); await setImmediate();
  assert.equal(b.sockets.length, 2, "the fallback starts at 1.2 s");
  assert.equal(b.sockets[1].url.host, "phone.invalid");
  assert.equal(b.sockets[1].url.searchParams.get("ticket"), "vercel");
  assert.match(items.get("emuly-direct-failed:phone/a") ?? "", /^slow:\d+$/);
  // A timeout can be a passing problem, so it is not reported as a blocked network.
  assert.equal(b.direct[0], "slow");
  assert.equal(b.requests.some(r => r.url.includes("direct-result")), false);
  // A reconnect within a minute stays on Vercel.
  b.sockets[1].close(); t.mock.timers.tick(1000); await setImmediate();
  assert.equal(b.sockets.at(-1)!.url.host, "phone.invalid");
  // A timeout is often a phone that is still booting, so a reconnect after a minute tries direct again.
  t.mock.timers.tick(60_000); b.sockets.at(-1)!.close(); t.mock.timers.tick(30_000); await setImmediate();
  assert.equal(b.sockets.at(-1)!.url.host, "phone-a-8791.app.github.dev");
  assert.equal(items.has("emuly-direct-failed:phone/a"), false);
  session.dispose();
});

test("direct: a fast failure is a blocked network: the UI hears it, the server hears it once, and a reload still shows it", async t => {
  const b = browser(t); const items = storage(t);
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt", direct: DIRECT }));
  const first = b.start(); await setImmediate();
  t.mock.timers.tick(200); b.sockets[0].close(1006); await setImmediate();
  assert.equal(b.direct[0], "blocked");
  assert.match(items.get("emuly-direct-failed:phone/a") ?? "", /^blocked:\d+$/);
  const reports = () => b.requests.filter(r => r.url === "/app/phones/phone%2Fa/direct-result");
  assert.equal(reports().length, 1);
  first.dispose();
  // A new page in the same tab goes to Vercel at once, shows the notice again, and does not report again.
  b.start(); await setImmediate();
  assert.equal(b.sockets.at(-1)!.url.host, "phone.invalid");
  assert.equal(b.direct.at(-1), "blocked");
  assert.equal(reports().length, 1);
});

test("direct: a network change forgets a blocked note and tries direct again, and the tag clears", async t => {
  const b = browser(t); const items = storage(t);
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt", direct: DIRECT }));
  b.start(); await setImmediate();
  t.mock.timers.tick(200); b.sockets[0].close(1006); await setImmediate();
  assert.equal(b.sockets.at(-1)!.url.host, "phone.invalid");
  assert.equal(b.direct.at(-1), "blocked");
  // The user moves to a network that does not block the direct port.
  b.window.dispatchEvent(new Event("online")); await setImmediate();
  assert.equal(items.has("emuly-direct-failed:phone/a"), false);
  const direct = b.sockets.at(-1)!;
  assert.equal(direct.url.host, "phone-a-8791.app.github.dev");
  direct.onopen?.();
  assert.equal(b.direct.at(-1), "ok");
});

test("direct: a blocked note expires after 10 minutes", async t => {
  const b = browser(t); const items = storage(t);
  items.set("emuly-direct-failed:phone/a", `blocked:${Date.now() - 10 * 60_000}`);
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt", direct: DIRECT }));
  b.start(); await setImmediate();
  assert.equal(b.sockets[0].url.host, "phone-a-8791.app.github.dev");
  assert.equal(items.has("emuly-direct-failed:phone/a"), false);
});

test("direct: a direct socket that opens clears the blocked report", async t => {
  const b = browser(t); storage(t);
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt", direct: DIRECT }));
  b.start(); await setImmediate();
  b.sockets[0].onopen?.();
  assert.deepEqual(b.direct, ["ok"]);
  assert.equal(b.requests.filter(r => r.url.endsWith("/direct-result")).length, 1);
});

test("direct: a direct socket that closes mid-stream reconnects to direct", async t => {
  const b = browser(t); const items = storage(t);
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt", direct: DIRECT }));
  const session = b.start(); await setImmediate();
  const ws = b.sockets[0];
  ws.onopen?.(); b.packet(ws, 2); b.packet(ws, 1);
  ws.close(1006); t.mock.timers.tick(1000); await setImmediate();
  assert.equal(b.sockets.length, 2);
  assert.equal(b.sockets[1].url.host, "phone-a-8791.app.github.dev");
  assert.equal(items.has("emuly-direct-failed:phone/a"), false);
  session.dispose();
});

test("direct: a report answered after the view closed changes nothing", async t => {
  const b = browser(t); storage(t);
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt", direct: DIRECT }));
  const session = b.start(); await setImmediate();
  t.mock.timers.tick(200); b.sockets[0].close(1006);
  session.dispose();
  await setImmediate(); await setImmediate();
  assert.deepEqual(b.direct, [], "no notice for a view that is gone");
});

test("direct: a reopened port switches back to direct once per tab; a second fast failure is a real block", async t => {
  // Review of PR 55: if the server always answered "reopened", the tab tried direct, failed and
  // reported again for ever, and a user with a real block never saw the notice.
  const b = browser(t); const items = storage(t);
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt", direct: DIRECT }));
  b.directResult({ portReopened: true });
  const reports = () => b.requests.filter(r => r.url === "/app/phones/phone%2Fa/direct-result").length;
  b.start(); await setImmediate();
  t.mock.timers.tick(200); b.sockets.at(-1)!.close(1006);
  for (let i = 0; i < 6; i++) await setImmediate();
  assert.equal(reports(), 1);
  assert.deepEqual(b.direct, [], "the first reopen shows no notice");
  assert.equal(b.sockets.at(-1)!.url.host, "phone-a-8791.app.github.dev", "and goes back to direct");
  t.mock.timers.tick(200); b.sockets.at(-1)!.close(1006);
  for (let i = 0; i < 6; i++) await setImmediate();
  assert.equal(reports(), 2);
  assert.equal(b.direct[0], "blocked", "the second one is treated as a real block");
  assert.equal(b.sockets.at(-1)!.url.host, "phone.invalid", "and stays on Vercel");
  assert.equal(items.get("emuly-direct-reported:phone/a"), "blocked", "so no more reports are sent");
  for (let i = 0; i < 5; i++) { t.mock.timers.tick(60_000); for (let j = 0; j < 4; j++) await setImmediate(); }
  assert.equal(reports(), 2, "no loop");
});

test("direct: after a direct socket opens, a later restart may reopen the port again in the same tab", async t => {
  // Review of the fix: the once-per-tab guard never cleared, so a tab open across Stop and Wake
  // showed DNS advice for a port the server had just reopened.
  const b = browser(t); const items = storage(t);
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt", direct: DIRECT }));
  b.directResult({ portReopened: true });
  b.start(); await setImmediate();
  t.mock.timers.tick(200); b.sockets.at(-1)!.close(1006);
  for (let i = 0; i < 6; i++) await setImmediate();
  assert.equal(items.get("emuly-direct-reopened:phone/a"), "1");
  b.sockets.at(-1)!.onopen?.();
  for (let i = 0; i < 4; i++) await setImmediate();
  assert.equal(items.get("emuly-direct-reopened:phone/a"), undefined, "a working direct socket clears the guard");
  b.sockets.at(-1)!.close(1006);
  t.mock.timers.tick(1000); for (let i = 0; i < 6; i++) await setImmediate();
  t.mock.timers.tick(200); b.sockets.at(-1)!.close(1006);
  for (let i = 0; i < 6; i++) await setImmediate();
  assert.ok(!b.direct.includes("blocked"), "the second restart's reopen is honoured too");
});

// The move from Vercel to a direct socket that opens after 1.2 s. The rules and the measurements are in
// the comment of createPhoneVideoConnection.
async function slowDirect(t: TestContext) {
  const b = browser(t), items = storage(t);
  b.ticket(async () => ({ ticket: "vercel", attemptId: "attempt", direct: DIRECT }));
  const session = b.start(); await setImmediate();
  t.mock.timers.tick(1200); await setImmediate();
  const [direct, vercel] = b.sockets as [typeof b.sockets[0], typeof b.sockets[0]];
  assert.equal(vercel.url.host, "phone.invalid", "Vercel starts at 1.2 s");
  assert.equal(direct.readyState, 1, "the direct socket stays open");
  vercel.onopen?.(); b.packet(vercel, 2); b.packet(vercel, 1, 1_000_000);
  /** Sends `count` frames, 16 ms apart, on the given sockets. Returns the pts of the last one. */
  let pts = 1_000_000;
  const play = (count: number, ...sockets: typeof b.sockets) => {
    for (let i = 0; i < count; i++) { t.mock.timers.tick(16); pts += 16_000; for (const ws of sockets) if (ws.readyState === 1) b.packet(ws, 0, pts); }
    return pts;
  };
  const openDirect = () => { direct.onopen?.(); b.packet(direct, 2); b.packet(direct, 1, pts); };
  return { b, items, session, direct, vercel, play, openDirect };
}

test("move: a direct socket that opens late takes over after 500 ms of smooth video; each picture is drawn once", async t => {
  const { b, items, session, direct, vercel, play, openDirect } = await slowDirect(t);
  play(100, vercel); openDirect();
  play(31, vercel, direct);
  assert.equal(vercel.readyState, 1, "496 ms are not enough");
  play(1, vercel, direct);
  assert.equal(vercel.readyState, 3, "Vercel closes at the move");
  play(20, direct);
  assert.deepEqual(b.drawn, Array.from({ length: 153 }, (_, i) => 1_000_000 + i * 16_000), "no picture is lost, repeated or older");
  assert.deepEqual(b.states, ["suspended", "connecting", "streaming"], "the page sees no reconnect");
  assert.equal(items.has("emuly-direct-failed:phone/a"), false, "a later reconnect tries direct first");
  assert.equal(session.send({ type: "key", key: "home" }), true);
  assert.match(direct.messages.at(-1)!, /home/);
  const records = b.timings();
  assert.deepEqual(records.filter(r => r.code === "direct_path").map(r => r.reason), ["none"], "a late open counts as ok, not as a timeout");
});

test("move: a direct picture that arrives in bursts does not take over", async t => {
  const { vercel, direct, play, openDirect } = await slowDirect(t);
  openDirect();
  for (let i = 0; i < 5; i++) { play(8, vercel, direct); play(10, vercel); }
  assert.equal(vercel.readyState, 1);
});

test("move: a waiting decoder that falls behind asks for keyframes and stays open; it moves when it is smooth", async t => {
  const { b, vercel, direct, play, openDirect } = await slowDirect(t);
  openDirect(); play(5, vercel, direct);
  const decoder = b.decoders[0]; // The direct session is the first one.
  for (let i = 0; i < 3; i++) {
    decoder.decodeQueueSize = 6; play(1, vercel, direct); // Skipped: the queue is full.
    decoder.decodeQueueSize = 0; play(12, vercel, direct); // Still no keyframe.
    b.packet(direct, 1, play(1, vercel));
  }
  assert.equal(direct.messages.filter(m => m.includes("keyframe")).length, 3);
  assert.equal(direct.readyState, 1); assert.equal(vercel.readyState, 1); assert.equal(b.saver(), 0);
  play(33, vercel, direct);
  assert.equal(vercel.readyState, 3);
});

test("move: the replay is not decoded while Vercel plays; a new keyframe starts the direct picture", async t => {
  const { b, vercel, direct, play } = await slowDirect(t);
  direct.onopen?.(); b.packet(direct, 2);
  direct.onmessage?.({ data: JSON.stringify({ type: "replay", frames: 6 }) });
  for (let i = 0; i < 6; i++) b.packet(direct, i ? 0 : 1, 900_000 + i);
  play(5, vercel, direct);
  assert.deepEqual(b.decoders[0].decoded, []);
  const asked = () => direct.messages.filter(m => m.includes("keyframe")).length;
  assert.equal(asked(), 1);
  play(63, vercel, direct); assert.equal(asked(), 2, "asks again after 1 s, because the runner can ignore a request");
  b.packet(direct, 1, play(1, vercel)); play(33, vercel, direct);
  assert.equal(vercel.readyState, 3);
});

test("move: it waits while a finger is down and for 500 ms after the last input", async t => {
  const { session, vercel, direct, play, openDirect } = await slowDirect(t);
  session.send({ type: "touch", action: "down", pointer: 1, x: 1, y: 1 });
  openDirect(); play(60, vercel, direct);
  assert.equal(vercel.readyState, 1, "a swipe is not cut");
  session.send({ type: "touch", action: "up", pointer: 1, x: 1, y: 1 });
  play(30, vercel, direct);
  assert.equal(vercel.readyState, 1);
  play(3, vercel, direct);
  assert.equal(vercel.readyState, 3);
  assert.equal(vercel.messages.filter(m => m.includes("touch")).length, 2, "the whole touch used one socket");
});

test("move: a direct socket that never opens closes at 30 s, and Vercel goes on", async t => {
  const { b, direct } = await slowDirect(t);
  t.mock.timers.tick(28_799); assert.equal(direct.readyState, 1);
  t.mock.timers.tick(1); assert.equal(direct.readyState, 3);
  // The mock Vercel socket sends no pong, so the watchdog may close it. Its picture arrived before that.
  assert.equal(b.states.includes("disposed"), false);
  assert.equal(b.timings().filter(r => r.code === "direct_path").map(r => r.reason).join(), "timeout");
});

test("move: a direct socket that fails while it waits changes nothing for the user", async t => {
  const { b, vercel, direct, play } = await slowDirect(t);
  direct.close(1006); await setImmediate();
  play(10, vercel);
  assert.equal(vercel.readyState, 1); assert.equal(b.sockets.length, 2);
  assert.deepEqual(b.states, ["suspended", "connecting", "streaming"]);
});

test("move: a still phone moves after 1 s when both sockets have the same picture", async t => {
  const { b, vercel, direct, openDirect } = await slowDirect(t);
  openDirect(); t.mock.timers.tick(999); assert.equal(vercel.readyState, 1);
  t.mock.timers.tick(1); assert.equal(vercel.readyState, 3);
  assert.equal(direct.readyState, 1); assert.equal(b.states.at(-1), "streaming");
});

test("move: when Vercel closes, a waiting direct picture is used at once, with no reconnect", async t => {
  const { b, vercel, direct, openDirect } = await slowDirect(t);
  openDirect(); vercel.close(1006);
  assert.equal(b.states.at(-1), "streaming"); assert.equal(b.states.includes("retrying"), false);
  assert.match(direct.messages.at(-1)!, /keyframe/);
  t.mock.timers.tick(5000); await setImmediate();
  assert.equal(b.sockets.length, 2);
});

test("move: a hidden page closes the waiting socket, and a window focus does not restart it", async t => {
  const { b, vercel, direct } = await slowDirect(t);
  b.window.dispatchEvent(new Event("focus")); await setImmediate();
  assert.equal(direct.readyState, 1); assert.equal(b.sockets.length, 2);
  b.document.hidden = true; b.document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(direct.readyState, 3); assert.equal(vercel.readyState, 1);
});

test("move: a stream that must stay (a recording) does not move, and the direct socket closes after 15 s", async t => {
  const { b, vercel, direct, play, openDirect } = await slowDirect(t);
  b.canMove(false); openDirect(); play(100, vercel, direct);
  assert.equal(vercel.readyState, 1);
  for (let i = 0; i < 850; i++) play(1, vercel, direct);
  assert.equal(direct.readyState, 3); assert.equal(vercel.readyState, 1);
});

test("move: dispose closes both sockets", async t => {
  const { b, session, vercel, direct } = await slowDirect(t);
  session.dispose();
  assert.equal(direct.readyState, 3); assert.equal(vercel.readyState, 3);
  assert.equal(b.states.at(-1), "disposed");
});


const pong = (ws: { onmessage: ((event: { data: string }) => void) | null }, capabilities: string[]) =>
  ws.onmessage?.({ data: JSON.stringify({ type: "pong", time: Date.now(), server: Date.now(), capabilities }) });
const soundMessages = (ws: { messages: string[] }) => ws.messages.map(text => JSON.parse(text) as { type: string; on?: boolean }).filter(m => m.type === "audio").map(m => m.on);

test("sound: Vercel gets none until someone needs it, then one message each way on the same socket", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0]!;
  assert.equal(ws.url.searchParams.has("sound") || ws.url.searchParams.has("audio"), false);
  ws.onopen?.(); pong(ws, ["audioSwitch"]); b.packet(ws, 2); b.packet(ws, 1);
  assert.deepEqual(soundMessages(ws), []);
  b.sound(true); session.soundChanged(); session.soundChanged(); pong(ws, ["audioSwitch"]);
  assert.deepEqual(soundMessages(ws), [true]);
  b.sound(false); session.soundChanged();
  assert.deepEqual(soundMessages(ws), [true, false]);
  assert.equal(b.sockets.length, 1, "the video does not reconnect");
});

test("sound: a click before the first pong is sent after it, and a reconnect keeps the sound", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0]!;
  ws.onopen?.(); b.sound(true); session.soundChanged();
  assert.deepEqual(soundMessages(ws), [], "the runner did not say yet that it knows the message");
  pong(ws, ["audioSwitch"]);
  assert.deepEqual(soundMessages(ws), [true]);
  ws.close(); t.mock.timers.tick(1000); await setImmediate();
  const next = b.sockets[1]!;
  assert.equal(next.url.searchParams.get("sound"), "1");
  next.onopen?.(); pong(next, ["audioSwitch"]);
  assert.deepEqual(soundMessages(next), [], "the URL asked already");
});

test("sound: an older runner never gets the message, because it would close the video", async t => {
  const b = browser(t), session = b.start(); await setImmediate();
  const ws = b.sockets[0]!;
  ws.onopen?.(); pong(ws, ["clipboard", "hover"]);
  b.sound(true); session.soundChanged(); pong(ws, ["clipboard", "hover"]);
  assert.deepEqual(soundMessages(ws), []);
});

test("sound: a direct socket always carries sound, also after a move from Vercel", async t => {
  const { b, session, direct, vercel, play, openDirect } = await slowDirect(t);
  assert.equal(direct.url.searchParams.get("audio"), "1");
  b.sound(true); pong(vercel, ["audioSwitch"]);
  assert.deepEqual(soundMessages(vercel), [true]);
  openDirect(); play(40, vercel, direct);
  assert.equal(vercel.readyState, 3, "moved");
  pong(direct, ["audioSwitch"]); b.sound(false); session.soundChanged();
  assert.deepEqual(soundMessages(direct), []);
});
