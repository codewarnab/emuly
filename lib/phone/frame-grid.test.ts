import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeScreenshot, gridOptions, gridPage, makeGrid, preloadFfmpeg, resizePng, scalePng, screenshotFormat, screenshotScale, webpFromPng } from "../../phone/runner/grid.mjs";
import { decodePng, encodePng, scaledSize, scaleImage, scalePngInWorker } from "../../phone/runner/png-scale.mjs";

test("overlapping requests share an encode and report full scale if both encoders fail", async () => {
  const full = Buffer.from("png");
  let calls = 0;
  const fail = async () => { calls++; throw new Error("ffmpeg unavailable"); };
  const render = () => encodeScreenshot(full, "webp", 0.5, { webp: fail, resize: fail });
  const first = render();
  assert.equal(render(), first);
  assert.deepEqual(await first, { bytes: full, type: "image/png", scale: 1 });
  assert.equal(calls, 2);
  await render();
  assert.equal(calls, 4, "a later request retries");
});

const params = (query: string) => new URLSearchParams(query);

test("grid options use defaults and name the limits of a bad value", () => {
  assert.deepEqual(gridOptions(params("")), { fps: 2, cols: 6, width: 200, count: 36, page: 0 });
  assert.equal((gridOptions(params("fps=0.5&page=3")) as unknown as { fps: number }).fps, 0.5);
  assert.throws(() => gridOptions(params("fps=50")), /fps must be a number from 0.1 to 10/);
  assert.throws(() => gridOptions(params("cols=2.5")), /cols must be a whole number/);
  assert.throws(() => gridOptions(params("page=-1")), /page must be a whole number/);
});

test("a grid page covers its part of the recording and the last page is short", () => {
  // 25 s at 2 fps is 50 frames: page 0 has 36, page 1 has 14 from 18 s.
  const options = { fps: 2, cols: 6, count: 36, width: 200 };
  assert.deepEqual(gridPage(25_000, { ...options, page: 0 }), { startS: 0, frames: 36, pages: 2, cols: 6, rows: 6 });
  assert.deepEqual(gridPage(25_000, { ...options, page: 1 }), { startS: 18, frames: 14, pages: 2, cols: 6, rows: 3 });
  assert.throws(() => gridPage(25_000, { ...options, page: 2 }), (error: { code: string }) => error.code === "grid_page_out_of_range");
  // A 1-frame recording still gives one narrow sheet, not 6 empty columns.
  assert.deepEqual(gridPage(100, { ...options, page: 0 }), { startS: 0, frames: 1, pages: 1, cols: 1, rows: 1 });
});

test("screenshot scale accepts 0.1 to 1 and treats 1 as full size", () => {
  assert.equal(screenshotScale(params("")), null);
  assert.equal(screenshotScale(params("scale=1")), null);
  assert.equal(screenshotScale(params("scale=0.5")), 0.5);
  assert.throws(() => screenshotScale(params("scale=2")), /scale must be a number from 0.1 to 1/);
});

test("screenshot format is PNG unless the caller asks for WebP", () => {
  assert.equal(screenshotFormat(params("")), "png");
  assert.equal(screenshotFormat(params("format=webp")), "webp");
  assert.throws(() => screenshotFormat(params("format=jpeg")), /format must be png or webp/);
});

test("a missing ffmpeg gets ffmpeg_missing", async () => {
  await assert.rejects(scalePng(Buffer.from("x"), 0.5, { ffmpeg: "emuly-no-such-ffmpeg" }),
    (error: { code: string; status: number }) => error.code === "ffmpeg_missing" && error.status === 503);
});

test("the Node resize averages the source pixels, keeps alpha and gives even sides", async () => {
  // Two columns of 2 pixels: black and white average to gray, and red stays red.
  const pixels = Uint8Array.from([0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
  const image = { width: 4, height: 4, channels: 4, pixels: new Uint8Array(64) };
  for (let y = 0; y < 4; y++) image.pixels.set(pixels, y * 16);
  const small = decodePng(await scalePngInWorker(encodePng(image), 0.5));
  assert.deepEqual([small.width, small.height, small.channels], [2, 2, 4]);
  assert.deepEqual([...small.pixels.subarray(0, 8)], [128, 128, 128, 255, 255, 0, 0, 255]);
  assert.deepEqual(scaledSize(1080, 2400, 0.33), { width: 356, height: 792 });
  // A scale that does not divide the size: one flat color must stay the same color.
  const flat = scaleImage({ width: 7, height: 5, channels: 3, pixels: new Uint8Array(105).fill(200) }, 0.6);
  assert.ok(flat.pixels.every(value => value === 200));
});

test("a PNG that Node cannot read goes to ffmpeg", async () => {
  const fallback = async () => Buffer.from("from ffmpeg");
  assert.equal(String(await resizePng(Buffer.from("not a png"), 0.5, { fallback })), "from ffmpeg");
  const palette = encodePng({ width: 2, height: 2, channels: 3, pixels: new Uint8Array(12) });
  palette[25] = 3;
  assert.equal(String(await resizePng(palette, 0.5, { fallback })), "from ffmpeg");
});

test("a WebP request gets a PNG at once while ffmpeg loads, and a WebP after that", async () => {
  const full = Buffer.from("png");
  const webp = async () => Buffer.from("webp");
  assert.deepEqual(await encodeScreenshot(full, "webp", null, { webp, loading: () => true }), { bytes: full, type: "image/png", scale: 1 });
  assert.equal((await encodeScreenshot(full, "webp", null, { webp, loading: () => false })).type, "image/webp");
  // The real flag: on during the preload, off after it, also when the preload fails.
  let end = (_error: Error | null) => {};
  const run = ((_file: string, _args: string[], _options: unknown, done: typeof end) => { end = done; }) as unknown as typeof import("node:child_process").execFile;
  const preload = preloadFfmpeg({ run });
  assert.equal((await encodeScreenshot(full, "webp", null, { webp })).type, "image/png");
  end(new Error("missing"));
  await preload;
  assert.equal((await encodeScreenshot(full, "webp", null, { webp })).type, "image/webp");
});

test("the ffmpeg preload runs at low priority and ignores a failure", async () => {
  let command: string[] = [];
  const run = (error: Error | null) => ((file: string, args: string[], _options: unknown, done: (error: Error | null) => void) => {
    command = [file, ...args]; done(error); }) as unknown as typeof import("node:child_process").execFile;
  assert.equal(await preloadFfmpeg({ run: run(null) }), true);
  assert.deepEqual(command.slice(0, 3), ["nice", "-n", "19"]);
  assert.equal(await preloadFfmpeg({ run: run(new Error("missing")) }), false);
});

let ffmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { ffmpeg = false; }

test("ffmpeg makes a JPEG sheet and a smaller PNG", { skip: !ffmpeg && "ffmpeg is not installed" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "emuly-grid-"));
  try {
    const video = join(dir, "v.mp4");
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x640:rate=30:duration=3", "-pix_fmt", "yuv420p", video]);
    const { jpeg, layout } = await makeGrid({ path: video, durationMs: 3000, options: { fps: 2, cols: 3, width: 100, count: 36, page: 0 } });
    assert.equal(jpeg.subarray(0, 2).toString("hex"), "ffd8");
    assert.equal(layout.frames, 6);
    const png = execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=400x800", "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "pipe:1"]);
    const small = await scalePng(png, 0.5);
    // The Node decoder must read every PNG filter that a real encoder uses, and its resize must match ffmpeg's.
    for (const filter of ["none", "sub", "up", "avg", "paeth", "mixed"]) {
      const source = execFileSync("ffmpeg", ["-loglevel", "error", "-i", "pipe:0", "-pred", filter, "-f", "image2pipe", "-c:v", "png", "pipe:1"], { input: png });
      const ours = scaleImage(decodePng(source), 0.5), theirs = decodePng(small);
      assert.deepEqual([ours.width, ours.height, ours.channels], [theirs.width, theirs.height, theirs.channels]);
      assert.ok(ours.pixels.every((value, index) => Math.abs(value - theirs.pixels[index]!) <= 1), filter);
    }
    assert.equal(small.subarray(1, 4).toString(), "PNG");
    assert.equal(small.readUInt32BE(16), 200);
    assert.equal(small.readUInt32BE(20), 400);

    // WebP must keep every pixel: compare the decoded colors, at full size and after a scale.
    const pixels = (image: Buffer) => execFileSync("ffmpeg", ["-loglevel", "error", "-i", "pipe:0", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
      { input: image, maxBuffer: 16 * 1024 * 1024 });
    for (const [webp, same] of [[await webpFromPng(png), png], [await webpFromPng(png, 0.5), small]] as const) {
      assert.equal(webp.subarray(0, 4).toString() + webp.subarray(8, 12).toString(), "RIFFWEBP");
      assert.ok(pixels(webp).equals(pixels(same)));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
