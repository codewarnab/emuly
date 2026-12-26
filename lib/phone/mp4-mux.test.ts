import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMp4Muxer, HEAD_SIZE, nalUnits, readPacket, restoreMp4Muxer, spsSize } from "../../phone/runner/mp4-mux.mjs";
import { createRecorder } from "../../phone/runner/recording.mjs";
import { createHub } from "../../phone/runner/scrcpy-hub.mjs";

// Real SPS/PPS from x264: High 1080x2400 (2400 is not a multiple of 16, so it needs cropping)
// and Constrained Baseline 720x1280.
const HIGH = { sps: "67640032acb20088025bcbe022000003000200000300781e306490", pps: "68ebc3cb22c0" };
const BASE = { sps: "6742c01fd900b40a1b0110000003001000000303c0f1832480", pps: "68cb83cb20" };
const hex = (text: string) => Uint8Array.from(Buffer.from(text, "hex"));
const annexB = (...units: Uint8Array[]) => Buffer.concat(units.flatMap(unit => [Buffer.from([0, 0, 0, 1]), Buffer.from(unit)]));
const config = (set: { sps: string; pps: string }) => annexB(hex(set.sps), hex(set.pps));
const slice = (key: boolean, size = 40) => Uint8Array.from({ length: size }, (_, i) => i ? (i % 7) + 1 : key ? 0x65 : 0x41);

/** Read the boxes the player uses: sizes, sync samples, durations, chunk offsets and sample entries. */
function parse(file: Uint8Array) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const type = (at: number) => String.fromCharCode(...file.subarray(at + 4, at + 8));
  const out: Record<string, number[]> & { mdat?: [number, number]; sizes?: [number, number][] } = {};
  const containers = new Set(["moov", "trak", "mdia", "minf", "stbl"]);
  function walk(start: number, end: number) {
    for (let at = start; at < end;) {
      let size = view.getUint32(at); const name = type(at); let header = 8;
      if (size === 1) { size = Number(view.getBigUint64(at + 8)); header = 16; }
      assert.ok(size >= 8 && at + size <= end, `box ${name} fits`);
      if (containers.has(name)) walk(at + 8, at + size);
      const body = at + header;
      const list = (from: number, step = 4) => Array.from({ length: view.getUint32(from) }, (_, i) => view.getUint32(from + 4 + i * step));
      if (name === "mdat") out.mdat = [body, size - header];
      if (name === "stsz") out.stsz = list(body + 8);
      if (name === "stss") out.stss = list(body + 4);
      if (name === "stts") out.stts = Array.from({ length: view.getUint32(body + 4) }, (_, i) => [view.getUint32(body + 8 + i * 8), view.getUint32(body + 12 + i * 8)]).flat();
      if (name === "stsc") out.stsc = Array.from({ length: view.getUint32(body + 4) * 3 }, (_, i) => view.getUint32(body + 8 + i * 4));
      if (name === "co64") out.co64 = Array.from({ length: view.getUint32(body + 4) }, (_, i) => Number(view.getBigUint64(body + 8 + i * 8)));
      if (name === "stsd") {
        out.sizes = [];
        for (let entry = body + 8, n = 0; n < view.getUint32(body + 4); n++, entry += view.getUint32(entry)) {
          out.sizes.push([view.getUint16(entry + 32), view.getUint16(entry + 34)]);
        }
      }
      at += size;
    }
  }
  walk(0, file.length);
  return out;
}

type Packet = { config: boolean; key?: boolean; pts: number; data: Uint8Array; at?: number };
function build(packets: Packet[], endAt: number) {
  const muxer = createMp4Muxer();
  const parts: Uint8Array[] = [new Uint8Array(HEAD_SIZE)];
  for (const packet of packets) { const sample = muxer.add(packet); if (sample) parts.push(sample); }
  const result = muxer.finish(endAt);
  parts[0] = result.head; parts.push(result.tail);
  return { file: new Uint8Array(Buffer.concat(parts)), result };
}

test("spsSize reads cropped and plain sizes", () => {
  assert.deepEqual(spsSize(hex(HIGH.sps)), { width: 1080, height: 2400 });
  assert.deepEqual(spsSize(hex(BASE.sps)), { width: 720, height: 1280 });
});

test("nalUnits splits 3- and 4-byte start codes", () => {
  const bytes = Uint8Array.from([0, 0, 0, 1, 0x67, 1, 0, 0, 1, 0x68, 2, 0, 0, 0, 1, 0x65, 3, 4]);
  assert.deepEqual(nalUnits(bytes).map(unit => Array.from(unit)), [[0x67, 1], [0x68, 2], [0x65, 3, 4]]);
});

test("frames become length-prefixed samples with correct tables", () => {
  const packets = [
    { config: false, key: false, pts: 0, data: annexB(slice(false)), at: 0 },     // before any config: dropped
    { config: true, key: false, pts: 0, data: config(HIGH), at: 0 },
    { config: false, key: false, pts: 0, data: annexB(slice(false)), at: 0 },     // before the keyframe: dropped
    { config: false, key: true, pts: 1_000_000, data: annexB(hex("09f0"), slice(true)), at: 1000 },
    { config: false, key: false, pts: 1_033_333, data: annexB(slice(false, 30)), at: 1033 },
    { config: false, key: false, pts: 1_066_666, data: annexB(slice(false, 20)), at: 1066 },
    { config: false, key: true, pts: 1_566_666, data: annexB(slice(true, 10)), at: 1566 },
  ];
  const { file, result } = build(packets, 2566);
  const boxes = parse(file);
  assert.deepEqual(boxes.stsz, [44, 34, 24, 14]);              // 4-byte length + NAL; the AUD is removed
  assert.deepEqual(boxes.stss, [1, 4]);
  assert.deepEqual(boxes.stts, [2, 3_000, 1, 45_000, 1, 90_000]); // 90 kHz ticks // last frame stays until stop
  assert.deepEqual(boxes.sizes, [[1080, 2400]]);
  assert.deepEqual(boxes.co64, [HEAD_SIZE, HEAD_SIZE + 44, HEAD_SIZE + 78, HEAD_SIZE + 102]); // one chunk per sample
  assert.deepEqual(boxes.mdat, [16 + 32, 116]);
  assert.equal(result.frames, 4);
  assert.equal(result.durationMs, 1567);
  assert.equal(result.bytes, file.length);
  assert.deepEqual(Array.from(file.subarray(HEAD_SIZE, HEAD_SIZE + 5)), [0, 0, 0, 40, 0x65]);
});

test("a size change (rotation) adds a sample entry and a new chunk", () => {
  const frame = (key: boolean, pts: number) => ({ config: false, key, pts, data: annexB(slice(key)), at: pts / 1000 });
  const packets = [
    { config: true, key: false, pts: 0, data: config(BASE), at: 0 }, frame(true, 0), frame(false, 33_333),
    { config: true, key: false, pts: 0, data: config(HIGH), at: 66 }, frame(true, 66_666),
    { config: true, key: false, pts: 0, data: config(BASE), at: 99 }, frame(true, 99_999), // same as the first: no new entry
  ];
  const boxes = parse(build(packets, 200).file);
  assert.deepEqual(boxes.sizes, [[720, 1280], [1080, 2400]]);
  assert.deepEqual(boxes.stsc, [1, 1, 1, 3, 1, 2, 4, 1, 1]);
  assert.deepEqual(boxes.co64, [HEAD_SIZE, HEAD_SIZE + 44, HEAD_SIZE + 88, HEAD_SIZE + 132]);
});

test("the journal rebuilds the same tables, up to the bytes on disk", () => {
  const frame = (key: boolean, pts: number) => ({ config: false, key, pts, data: annexB(slice(key, 30 + pts / 33_333)), at: pts / 1000 });
  const packets = [
    { config: true, key: false, pts: 0, data: config(BASE), at: 0 }, frame(true, 0), frame(false, 33_333),
    { config: true, key: false, pts: 0, data: config(HIGH), at: 66 }, frame(true, 66_666), frame(false, 99_999),
    { config: true, key: false, pts: 0, data: config(BASE), at: 133 }, frame(true, 133_332),
  ];
  const lines: string[] = [];
  const muxer = createMp4Muxer({ journal: (line: string) => lines.push(line) });
  let data = 0;
  for (const packet of packets) data += muxer.add(packet)?.length ?? 0;
  const text = lines.join("\n") + "\n";
  const whole = restoreMp4Muxer(text, data);
  assert.equal(whole.frames, 5);
  assert.deepEqual(whole.finish(300), muxer.finish(300));
  // The disk lost the end of the last sample: that sample goes. A cut last line also ends the replay.
  assert.equal(restoreMp4Muxer(text, data - 1).frames, 4);
  assert.equal(restoreMp4Muxer(text.slice(0, -3), data).frames, 4);
  assert.equal(restoreMp4Muxer(text.replace(/^c [0-9a-f]+$/m, "c 6742"), data).frames, 0);
  assert.equal(restoreMp4Muxer("", data).frames, 0);
});

test("a pts jump after an encoder restart uses arrival time", () => {
  const packets = [
    { config: true, key: false, pts: 0, data: config(BASE), at: 0 },
    { config: false, key: true, pts: 5_000_000, data: annexB(slice(true)), at: 100 },
    { config: false, key: true, pts: 0, data: annexB(slice(true)), at: 350 },
  ];
  assert.deepEqual(parse(build(packets, 400).file).stts, [1, 22_500, 1, 4_500]);
});

test("finish without frames fails", () => {
  const muxer = createMp4Muxer();
  muxer.add({ config: true, key: false, pts: 0, data: config(BASE), at: 0 });
  assert.throws(() => muxer.finish(), /No video frames/);
});

test("Opus packets become a second track that starts at its arrival time", () => {
  // OpusHead: magic, version 1, 2 channels, pre-skip 312, 48000 Hz, gain 0, mapping family 0.
  const head = Uint8Array.from([...Buffer.from("OpusHead"), 1, 2, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0]);
  const sound = (pts: number, at: number, size = 3) => ({ audio: true, config: false, pts, data: new Uint8Array(size).fill(9), at });
  const packets = [
    { audio: true, config: true, pts: 0, data: head, at: 0 },
    sound(0, 0),                                                   // before the first video sample: dropped
    { config: true, key: false, pts: 0, data: config(BASE), at: 0 },
    { config: false, key: true, pts: 0, data: annexB(slice(true)), at: 100 },
    sound(20_000, 150, 160), sound(40_000, 170, 150),
    { config: false, key: false, pts: 100_000, data: annexB(slice(false)), at: 200 },
  ];
  const { file, result } = build(packets, 1100);
  const boxes = parse(file);                                       // the audio trak comes last, so its tables win
  assert.equal(result.audioSamples, 2);
  assert.deepEqual(boxes.stsz, [160, 150]);
  assert.deepEqual(boxes.stts, [2, 960]);
  assert.deepEqual(boxes.co64, [HEAD_SIZE + 44, HEAD_SIZE + 44 + 160]);
  const text = Buffer.from(file).toString("latin1");
  assert.ok(text.includes("Opus") && text.includes("dOps") && text.includes("soun"));
  // Empty edit of 50 ms (audio arrived 50 ms after the first video sample), then 40 ms of audio.
  const elst = text.indexOf("elst");
  const view = new DataView(file.buffer, file.byteOffset + elst + 8);
  assert.deepEqual([view.getUint32(0), view.getUint32(4), view.getInt32(8), view.getUint32(16), view.getUint32(20)], [2, 50, -1, 40, 0]);

  // A crash: the journal rebuilds both tracks, the same as a normal stop.
  const lines: string[] = [];
  const muxer = createMp4Muxer({ journal: (line: string) => lines.push(line) });
  let data = 0;
  for (const packet of packets) data += muxer.add(packet)?.length ?? 0;
  const restored = restoreMp4Muxer(lines.join("\n") + "\n", data);
  assert.equal(restored.audioSamples, 2);
  assert.deepEqual(restored.finish(1100), muxer.finish(1100));
  // The disk lost part of the last video frame (44 bytes), then also part of the audio before it.
  const cut = (bytes: number) => { const m = restoreMp4Muxer(lines.join("\n") + "\n", bytes); return [m.frames, m.audioSamples]; };
  assert.deepEqual(cut(data - 1), [1, 2]);
  assert.deepEqual(cut(data - 45), [1, 1]);
});

test("an audio pause longer than its pts gap gets silent frames, so audio keeps arrival time", () => {
  const head = Uint8Array.from([...Buffer.from("OpusHead"), 1, 2, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0]);
  const sound = (pts: number, at: number) => ({ audio: true, config: false, pts, data: new Uint8Array(5).fill(9), at });
  const packets = [
    { audio: true, config: true, pts: 0, data: head, at: 0 },
    { config: true, key: false, pts: 0, data: config(BASE), at: 0 },
    { config: false, key: true, pts: 0, data: annexB(slice(true)), at: 0 },
    sound(0, 0), sound(20_000, 20),
    // Android paused the sound: the pts moves 8 s, but the packet arrives 16 s later.
    sound(8_040_000, 16_040), sound(8_060_000, 16_060),
  ];
  const lines: string[] = [];
  const muxer = createMp4Muxer({ journal: (line: string) => lines.push(line) });
  const parts = [new Uint8Array(HEAD_SIZE)];
  for (const packet of packets) { const sample = muxer.add(packet); if (sample) parts.push(sample); }
  const result = muxer.finish(16_080);
  const file = new Uint8Array(Buffer.concat([result.head, ...parts.slice(1), result.tail]));
  const boxes = parse(file);
  const fill = (16_040_000 - 40_000) / 20_000;                    // 800 frames of 20 ms
  assert.equal(result.audioSamples, 4);
  assert.equal(boxes.stsz.length, 4 + fill);
  assert.deepEqual(boxes.stsz.slice(2, 4), [3, 3]);
  // Every sample is 20 ms: audio ends at 16.08 s, with the video.
  assert.deepEqual(boxes.stts, [4 + fill, 960]);
  assert.equal(result.durationMs, 16_080);
  // A silent frame in the file is the stereo CELT silence packet.
  const at = boxes.co64[2];
  assert.deepEqual(Array.from(file.subarray(at, at + 3)), [0xfc, 0xff, 0xfe]);
  // The journal rebuilds the same tables, and a cut inside the silence drops the packet after it.
  const data = parts.slice(1).reduce((sum, part) => sum + part.length, 0);
  const journal = lines.join("\n") + "\n";
  assert.deepEqual(restoreMp4Muxer(journal, data).finish(16_080), result);
  assert.equal(restoreMp4Muxer(journal, data - 20).audioSamples, 2);
});

test("the last frame of a static screen lasts until the stop, even past 10 s", () => {
  const packets = [
    { config: true, key: false, pts: 0, data: config(BASE), at: 0 },
    { config: false, key: true, pts: 0, data: annexB(slice(true)), at: 0 },
  ];
  const { result } = build(packets, 22_900);
  assert.equal(result.durationMs, 22_900);
});

test("readPacket reads the runner's 17-byte header", () => {
  const packet = Buffer.alloc(19);
  packet[0] = 3; packet.writeBigUInt64BE(BigInt(123_456), 1); packet.writeDoubleBE(99, 9); packet[17] = 7; packet[18] = 8;
  const read = readPacket(packet, 5);
  assert.deepEqual({ ...read, data: Array.from(read.data) }, { audio: false, config: true, key: true, pts: 123_456, data: [7, 8], at: 5 });
});

// ---- runner recorder through the real hub ----

class FakeSession extends EventEmitter {
  writes: Buffer[] = [];
  closed = false;
  writableLength = 0;
  start() {}
  write(bytes: Buffer) { if (!this.closed) this.writes.push(bytes); }
  close() { if (this.closed) return; this.closed = true; this.emit("close"); }
  video(flags: number, pts: number, data: Uint8Array) {
    const header = Buffer.alloc(17); header[0] = flags; header.writeBigUInt64BE(BigInt(pts), 1);
    this.emit("packet", Buffer.concat([header, Buffer.from(data)]));
  }
}
const flush = () => new Promise(resolve => setImmediate(resolve));

async function recorderFixture(maxBytes?: number, reuse?: string, sample?: () => Promise<unknown>) {
  const dir = reuse ?? await mkdtemp(join(tmpdir(), "emuly-recording-test-"));
  const session = new FakeSession();
  let time = 1_000;
  const hub = createHub({ open: async () => session });
  const recorder = createRecorder({ attach: hub.attach, dir, now: () => time, firstFrameWaitMs: 0, qualities: { auto: [], saver: [] }, ...(maxBytes ? { maxBytes } : {}), ...(sample ? { sample } : {}) });
  return { dir, session, hub, recorder, tick: (ms: number) => { time += ms; } };
}

test("recorder writes a finished MP4 from the shared stream", async t => {
  const f = await recorderFixture();
  t.after(() => rm(f.dir, { recursive: true, force: true }));
  const started = await f.recorder.start({ quality: "auto", max_s: 60 });
  assert.equal(started.state, "recording");
  await assert.rejects(f.recorder.start({}), { status: 409, code: "recording_busy" });
  await assert.rejects(f.recorder.file(), { status: 409 });
  await flush();
  f.session.video(2, 0, config(BASE));
  f.session.video(1, 0, annexB(slice(true)));
  f.tick(33); f.session.video(0, 33_333, annexB(slice(false)));
  f.tick(500);
  const stopped = await f.recorder.stop() as Record<string, unknown>;
  assert.equal(stopped.state, "done");
  assert.equal(stopped.frames, 2);
  assert.equal(stopped.stop_reason, "stopped");
  const { path, bytes } = await f.recorder.file();
  const file = new Uint8Array(await readFile(path));
  assert.equal(file.length, bytes);
  const boxes = parse(file);
  assert.deepEqual(boxes.stsz, [44, 44]);
  assert.deepEqual(boxes.sizes, [[720, 1280]]);
  // The recorder left the hub, so the session lingers with no viewers.
  assert.equal(f.session.closed, false);
  await f.recorder.discard();
  await assert.rejects(readFile(path), { code: "ENOENT" });
  assert.equal((await f.recorder.status()).state, "none");
  f.hub.closeAll();
});

test("two starts at the same time make one recording; the second gets recording_busy", async t => {
  const f = await recorderFixture();
  t.after(() => rm(f.dir, { recursive: true, force: true }));
  const results = await Promise.allSettled([f.recorder.start({}), f.recorder.start({})]);
  assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  const failed = results.find(r => r.status === "rejected") as PromiseRejectedResult;
  assert.equal(failed.reason.code, "recording_busy");
  await f.recorder.stop().catch(() => undefined);
  await f.recorder.discard().catch(() => undefined);
  f.hub.closeAll();
});

test("recorder stops on max bytes and when the stream closes", async t => {
  const f = await recorderFixture(200);
  t.after(() => rm(f.dir, { recursive: true, force: true }));
  await f.recorder.start({});
  await flush();
  f.session.video(2, 0, config(BASE));
  for (let i = 0; i < 6; i++) f.session.video(i ? 0 : 1, i * 33_333, annexB(slice(!i)));
  await flush(); await flush();
  const { path } = await f.recorder.file();
  assert.equal((await f.recorder.status() as Record<string, unknown>).stop_reason, "max_bytes");
  assert.ok((await readFile(path)).length > 0);

  // A new config packet clears the saved replay, so the next recording joins with no frame to replay.
  f.session.video(2, 0, config(BASE));
  await f.recorder.start({});
  await flush();
  f.session.close();
  await flush(); await flush();
  // No frame arrived before the stream closed: the recording fails and leaves no file.
  await assert.rejects(f.recorder.file(), { status: 409, code: "recording_failed" });
  f.hub.closeAll();
});

test("recorder rejects bad options", async () => {
  const f = await recorderFixture();
  await assert.rejects(f.recorder.start({ quality: "ultra" }), { status: 400 });
  await assert.rejects(f.recorder.start({ max_s: 0 }), { status: 400 });
  await assert.rejects(f.recorder.start({ max_s: 1.5 }), { status: 400 });
  await assert.rejects(f.recorder.stop(), { status: 404 });
  await rm(f.dir, { recursive: true, force: true });
});

// A runner that dies while it records leaves the MP4 data, the journal and a "recording" status.
async function crashedRecording(frames: number) {
  const f = await recorderFixture();
  await f.recorder.start({ max_s: 60 });
  await flush();
  f.session.video(2, 0, config(BASE));
  for (let i = 0; i < frames; i++) { f.tick(33); f.session.video(i % 3 ? 0 : 1, i * 33_333, annexB(slice(!(i % 3), 40 + i))); }
  await new Promise(resolve => setTimeout(resolve, 50)); // the write streams reach the disk
  f.hub.closeAll = () => {}; // the process dies: nothing more runs
  return f.dir;
}

test("a new runner finishes a recording that a killed runner left without tables", async t => {
  const dir = await crashedRecording(5);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = await recorderFixture(undefined, dir);
  const status = await f.recorder.status() as Record<string, unknown>;
  assert.deepEqual([status.state, status.stop_reason, status.frames], ["done", "recovered", 5]);
  const { path, bytes } = await f.recorder.file();
  const file = new Uint8Array(await readFile(path));
  assert.equal(file.length, bytes);
  const boxes = parse(file);
  assert.deepEqual(boxes.stsz, [44, 45, 46, 47, 48]);
  assert.deepEqual(boxes.stss, [1, 4]);
  assert.equal((await readdir(dir)).some(name => name.endsWith(".journal")), false);
  // A third runner reads the finished recording from its status file.
  const g = await recorderFixture(undefined, dir);
  assert.deepEqual(await g.recorder.status(), status);
  assert.equal((await g.recorder.file()).bytes, bytes);
});

test("recovery drops a half-written sample and tables from a stop that did not finish", async t => {
  const dir = await crashedRecording(4);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mp4 = (await readdir(dir)).find(name => name.endsWith(".mp4"))!;
  // The journal lists one more sample than the disk holds, then a moov write stopped half way.
  await appendFile(join(dir, mp4.replace(".mp4", ".journal")), "s 0 999 200000 0 2000\n");
  await appendFile(join(dir, mp4), new Uint8Array(30).fill(9));
  const f = await recorderFixture(undefined, dir);
  const { path } = await f.recorder.file();
  assert.deepEqual(parse(new Uint8Array(await readFile(path))).stsz, [44, 45, 46, 47]);
});

test("recovery without frames on disk fails and removes the files", async t => {
  const dir = await crashedRecording(0);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = await recorderFixture(undefined, dir);
  await assert.rejects(f.recorder.file(), { status: 409, code: "recording_failed" });
  assert.deepEqual((await readdir(dir)).filter(name => !name.endsWith(".json")), []);
  // A new start replaces the failed recording.
  await f.recorder.start({});
  assert.equal((await f.recorder.status()).state, "recording");
  await f.recorder.discard();
  assert.deepEqual(await readdir(dir), []);
});

test("recovery keeps only the newest recording and ignores a broken status file", async t => {
  const dir = await crashedRecording(2);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const older = "00000000-0000-0000-0000-000000000000";
  await writeFile(join(dir, `emuly-recording-${older}.json`), JSON.stringify({ id: older, state: "done", started_at: "1969-01-01T00:00:00.000Z" }));
  await writeFile(join(dir, `emuly-recording-${older}.mp4`), "old");
  await writeFile(join(dir, "emuly-recording-11111111-1111-1111-1111-111111111111.json"), "{not json");
  const f = await recorderFixture(undefined, dir);
  assert.equal((await f.recorder.status() as Record<string, unknown>).frames, 2);
  assert.equal((await readdir(dir)).length, 2);
});

test("close() writes the tables of a running recording (SIGTERM)", async t => {
  const f = await recorderFixture();
  t.after(() => rm(f.dir, { recursive: true, force: true }));
  await f.recorder.start({});
  await flush();
  f.session.video(2, 0, config(BASE));
  f.session.video(1, 0, annexB(slice(true)));
  await f.recorder.close();
  const status = await f.recorder.status() as Record<string, unknown>;
  assert.deepEqual([status.state, status.stop_reason], ["done", "runner_stopped"]);
  assert.deepEqual((await readdir(f.dir)).sort().map(name => name.split(".").at(-1)), ["json", "mp4"]);
  f.hub.closeAll();
});

test("start returns when the first frame is on its way to disk", async t => {
  const dir = await mkdtemp(join(tmpdir(), "emuly-recording-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const session = new FakeSession();
  let time = 1_000;
  const hub = createHub({ open: async () => session });
  const recorder = createRecorder({ attach: hub.attach, dir, now: () => time, firstFrameWaitMs: 60_000, qualities: { auto: [] } });
  let returned = false;
  const starting = recorder.start({}).then(view => { returned = true; return view as Record<string, unknown>; });
  await new Promise(resolve => setTimeout(resolve, 100)); // start() attaches after its disk setup
  session.video(2, 0, config(BASE));
  await flush();
  assert.equal(returned, false, "a config packet is not a frame");
  time += 700;
  session.video(1, 0, annexB(slice(true)));
  const view = await starting;
  assert.deepEqual([view.state, view.frames, view.first_frame_ms], ["recording", 1, 700]);
  await recorder.discard();
  hub.closeAll();
});

test("start does not wait past a stream that closes before the first frame", async t => {
  const dir = await mkdtemp(join(tmpdir(), "emuly-recording-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const session = new FakeSession();
  let opened = () => {};
  const joined = new Promise<void>(resolve => { opened = resolve; });
  const hub = createHub({ open: async () => { opened(); return session; } });
  const recorder = createRecorder({ attach: hub.attach, dir, firstFrameWaitMs: 60_000, qualities: { auto: [] } });
  const starting = recorder.start({});
  await joined; // On a busy computer, the disk setup of start() takes longer than any fixed wait.
  await flush();
  session.close();
  const view = await starting as Record<string, unknown>;
  assert.equal(view.first_frame_ms, null);
  await assert.rejects(recorder.file(), { code: "recording_failed" });
  hub.closeAll();
});

test("recorder note times count from the first frame, not the start request, and survive a restart", async t => {
  const f = await recorderFixture();
  t.after(() => rm(f.dir, { recursive: true, force: true }));
  await f.recorder.start({});
  await assert.rejects(f.recorder.mark({ text: "" }), { status: 400 });
  // Before the first frame, a note is at 0.
  assert.deepEqual(await f.recorder.mark({ text: "early" }), { t_s: 0, text: "early" });
  // The first frame comes 1.07 s after the start request (the delay an agent saw).
  f.tick(1070);
  await flush();
  f.session.video(2, 0, config(BASE));
  f.session.video(1, 0, annexB(slice(true)));
  f.tick(1500);
  assert.deepEqual(await f.recorder.mark({ text: " Tap Submit " }), { t_s: 1.5, text: "Tap Submit" });
  const status = await f.recorder.status() as Record<string, unknown>;
  assert.equal(status.video_start_at, new Date(1000 + 1070).toISOString());
  assert.equal(status.notes, 2);
  f.tick(500);
  await f.recorder.stop();
  await assert.rejects(f.recorder.mark({ text: "late" }), { status: 409, code: "not_recording" });
  const notes = await f.recorder.notes();
  assert.deepEqual(notes.notes, [{ t_s: 0, text: "early" }, { t_s: 1.5, text: "Tap Submit" }]);
  assert.equal(notes.duration_ms, 2000);
  f.hub.closeAll();
  // A new runner loads the notes from the .json file.
  const again = await recorderFixture(undefined, f.dir);
  assert.deepEqual((await again.recorder.notes()).notes, notes.notes);
  assert.equal((await again.recorder.notes()).video_start_at, notes.video_start_at);
  again.hub.closeAll();
});

test("a timeline hides text from letter keys and from an agent-device request, and passes the request on whole", async t => {
  const words: string[] = [];
  const f = await recorderFixture(undefined, undefined, async () => ({ package: "a", nodes: words.map((text, i) => ({ class: "TextView", text, bounds: [0, i * 50, 100, i * 50 + 40] })) }));
  t.after(async () => { f.hub.closeAll(); await rm(f.dir, { recursive: true, force: true }); });
  await f.recorder.start({ timeline: true });
  await flush();
  f.session.video(2, 0, config(BASE));
  for (const code of ["36", "49", "42", "48"]) f.recorder.observeInput(["shell", "input", "keyevent", code])(); // h u n t
  const body = JSON.stringify({ method: "agent_device.command", params: { command: "fill", positionals: ["@e3", "falcon77"] } });
  const req = Object.assign(new PassThrough(), { method: "POST" }), sent: Buffer[] = [];
  f.recorder.observeAgentDevice(req as never);
  req.pipe(new PassThrough().on("data", (chunk: Buffer) => sent.push(chunk)));
  req.write(body.slice(0, 20));
  req.end(body.slice(20));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(Buffer.concat(sent).toString(), body);
  words.push("Results for hunt", "Hello falcon77", "Total");
  f.session.video(1, 0, annexB(slice(true)));
  await new Promise(resolve => setTimeout(resolve, 400));
  const stop = await f.recorder.stop();
  assert.ok("timeline" in stop);
  const log = JSON.stringify(stop.timeline.events);
  assert.match(log, /Results for \[typed\]/);
  assert.match(log, /Hello \[typed\]/);
  assert.match(log, /Total/);
});

test("timeline pins writes, pages successful actions and recovers only complete safe rows", async t => {
  const f = await recorderFixture();
  t.after(async () => { f.hub.closeAll(); await rm(f.dir, { recursive: true, force: true }); });
  const started = await f.recorder.start({ timeline: true });
  assert.ok("id" in started);
  const { id } = started;
  const stale = "00000000-0000-0000-0000-000000000000";
  await assert.rejects(f.recorder.stop({ id: stale }), { code: "recording_changed" });
  await assert.rejects(f.recorder.discard({ id: stale }), { code: "recording_changed" });
  await assert.rejects(f.recorder.timeline({ id }), { code: "recording_busy" });
  await flush();
  f.session.video(2, 0, config(BASE));
  f.session.video(1, 0, annexB(slice(true)));
  const observe = (input: string | string[]) => f.recorder.observeInput(input)();
  observe(["shell", "input tap 1 2"]);
  observe(["text", "CANARY"]);
  observe("/tap");
  f.recorder.observeInput(["shell", "input", "tap", "1", "2"]); // It failed, so nobody calls the result.
  for (let i = 0; i < 100; i++) observe(["shell", "input", "swipe", "1", "2", "3", "4"]);
  f.tick(1500);
  const stop = await f.recorder.stop({ id });
  assert.deepEqual(await f.recorder.stop({ id }), stop);
  assert.ok("timeline" in stop);
  assert.equal(stop.timeline.events.length, 20);
  assert.ok(Buffer.byteLength(JSON.stringify(stop.timeline)) <= 8192);
  assert.equal(stop.timeline.event_count, 102);
  const tail = await f.recorder.timeline({ id, after: 20, limit: 100 });
  assert.equal(tail.events.length, 82);
  assert.equal(tail.next_after, null);
  assert.equal((await f.recorder.timeline({ id, after: 102 })).events.length, 0);
  await assert.rejects(f.recorder.timeline({ id, after: 103 }), { status: 400 });
  await assert.rejects(f.recorder.frame({ id, event: 103, t_s: undefined }, undefined), { code: "event_out_of_range" });
  await assert.rejects(f.recorder.frame({ id, t_s: 999, event: undefined }, undefined), { code: "frame_out_of_range" });
  const path = join(f.dir, "emuly-recording-" + id + ".jsonl");
  assert.doesNotMatch(await readFile(path, "utf8"), /CANARY/);
  await appendFile(path, '{"seq":103');
  const restarted = await recorderFixture(undefined, f.dir);
  const page = await restarted.recorder.timeline({ id });
  assert.equal(page.coverage, "partial");
  assert.equal(page.event_count, 102);
  await restarted.recorder.discard({ id });
  await assert.rejects(readFile(path), { code: "ENOENT" });
  restarted.hub.closeAll();
});
