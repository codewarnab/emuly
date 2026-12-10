import test from "node:test";
import assert from "node:assert/strict";
import { createRecorder, RECORDING_MAX_MS } from "../../components/phone/phone-recording.ts";

// Real SPS/PPS from x264, Constrained Baseline 720x1280.
const hex = (text: string) => Uint8Array.from(Buffer.from(text, "hex"));
const annexB = (...units: Uint8Array[]) => Buffer.concat(units.flatMap(unit => [Buffer.from([0, 0, 0, 1]), Buffer.from(unit)]));
const videoConfig = annexB(hex("6742c01fd900b40a1b0110000003001000000303c0f1832480"), hex("68cb83cb20"));
const frame = (key: boolean) => annexB(Uint8Array.from({ length: 40 }, (_, i) => i ? (i % 7) + 1 : key ? 0x65 : 0x41));
// OpusHead: magic, version 1, 2 channels, pre-skip 312, 48000 Hz, gain 0, mapping family 0.
const opusHead = Uint8Array.from([...Buffer.from("OpusHead"), 1, 2, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0]);
const sound = (pts: number) => ({ audio: true, config: false, key: false, pts, data: new Uint8Array(120).fill(9) });

// dOps body after the 4-byte type: version, channels, pre-skip u16, input rate u32 (ISO/IEC 14496-12 Opus mapping).
function dOps(file: Buffer) {
  const at = file.indexOf("dOps") + 4;
  assert.ok(at > 4, "the MP4 has a dOps box");
  return { channels: file[at + 1], preSkip: file.readUInt16BE(at + 2), rate: file.readUInt32BE(at + 4) };
}
const run = async (recorder: ReturnType<typeof createRecorder>, tick: () => number) => {
  recorder.observe({ config: true, key: false, pts: 5_000_000, data: videoConfig });
  recorder.observe({ config: false, key: true, pts: 5_000_000, data: frame(true) });
  for (let i = 1; i <= 10; i++) { tick(); recorder.observe(sound(5_000_000 + i * 20_000)); }
  return Buffer.from(await recorder.finish()!.arrayBuffer());
};

test("the recorder keeps the OpusHead it saw before Record, and the MP4 carries its real values", async () => {
  let clock = 1_000;
  const recorder = createRecorder(() => clock);
  recorder.observe({ audio: true, config: true, key: false, pts: 0, data: opusHead });
  for (let i = 0; i < 50; i++) { clock += 20; recorder.observe(sound(i * 20_000)); }
  recorder.start();
  const file = await run(recorder, () => clock += 20);
  assert.deepEqual(dOps(file), { channels: 2, preSkip: 312, rate: 48_000 });
});

test("a new stream forgets the old OpusHead, so a recording never starts with another stream's header", async () => {
  let clock = 1_000;
  const recorder = createRecorder(() => clock);
  recorder.observe({ audio: true, config: true, key: false, pts: 0, data: opusHead });
  recorder.streamStarted();
  recorder.start();
  const file = (await run(recorder, () => clock += 20)).toString("latin1");
  assert.ok(!file.includes("dOps"), "no audio config from the old stream");
  // The new stream's own head arrives after the socket opens and is used.
  const next = createRecorder(() => clock);
  next.streamStarted();
  const mono = Uint8Array.from(opusHead); mono[9] = 1;
  next.observe({ audio: true, config: true, key: false, pts: 0, data: mono });
  next.start();
  assert.equal(dOps(await run(next, () => clock += 20)).channels, 1);
});

test("the recorder: finish with no recording is null, a second start replaces the first, and limits are reported", async () => {
  let clock = 1_000;
  const recorder = createRecorder(() => clock);
  assert.equal(recorder.finish(), null);
  assert.equal(recorder.observe(sound(1)), false, "no recording: packets are only watched");
  recorder.start();
  recorder.start();
  assert.ok(await run(recorder, () => clock += 20));
  assert.equal(recorder.finish(), null, "finish ends it");
  recorder.start();
  recorder.observe({ config: true, key: false, pts: 0, data: videoConfig });
  clock += RECORDING_MAX_MS;
  assert.equal(recorder.observe({ config: false, key: true, pts: 1, data: frame(true) }), true, "the time limit tells the caller to stop");
});
