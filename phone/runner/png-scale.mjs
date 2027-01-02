// Makes a screenshot PNG smaller without ffmpeg. After a codespace start, the first ffmpeg run reads many files
// from a slow disk, and a scaled screenshot then took up to 13 s. Node is already in memory.
// The work runs in a worker thread, so it never pauses the live video of the runner.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PIXELS = 32_000_000;
const WORKER_FLAG = "emuly-png-scale";

/** @param {string} type @param {Buffer} data */
function chunk(type, data) {
  const out = Buffer.allocUnsafe(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}

/** @typedef {{ width: number, height: number, channels: number, pixels: Uint8Array }} Image  8-bit RGB (3) or RGBA (4). */

/** Reads the PNG types that Android's screencap writes. Another type throws, and the caller uses ffmpeg. @param {Buffer} png @returns {Image} */
export function decodePng(png) {
  if (!png.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG");
  let width = 0, height = 0, channels = 0;
  const data = [];
  for (let at = 8; at + 12 <= png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = body[9] === 6 ? 4 : body[9] === 2 ? 3 : 0;
      if (body[8] !== 8 || !channels || body[12] !== 0) throw new Error("unsupported PNG type");
      if (!width || !height || width * height > MAX_PIXELS) throw new Error("unsupported PNG size");
    } else if (type === "IDAT") data.push(body);
    else if (type === "IEND") break;
    at += length + 12;
  }
  if (!width) throw new Error("no PNG header");
  const stride = width * channels;
  const size = (stride + 1) * height;
  const raw = inflateSync(Buffer.concat(data), { maxOutputLength: size });
  if (raw.length !== size) throw new Error("incomplete PNG");
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const from = y * (stride + 1) + 1;
    const to = y * stride;
    const filter = raw[from - 1];
    if (filter > 4) throw new Error("bad PNG filter");
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? pixels[to + i - channels] : 0;
      const up = y ? pixels[to + i - stride] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const corner = y && i >= channels ? pixels[to + i - stride - channels] : 0;
        const a = Math.abs(up - corner), b = Math.abs(left - corner), c = Math.abs(left + up - 2 * corner);
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[to + i] = raw[from + i] + guess;
    }
  }
  return { width, height, channels, pixels };
}

/** @param {Image} image */
export function encodePng({ width, height, channels, pixels }) {
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}

/** The source pixels behind each output pixel, with their share of it. @param {number} from @param {number} to */
function spans(from, to) {
  const step = from / to;
  return Array.from({ length: to }, (_, index) => {
    const start = index * step, end = Math.min(from, start + step);
    const first = Math.floor(start), last = Math.min(from - 1, Math.ceil(end) - 1);
    const weights = [];
    for (let at = first; at <= last; at++) weights.push((Math.min(end, at + 1) - Math.max(start, at)) / (end - start));
    return { first, weights };
  });
}

/** The same size as the ffmpeg filter: both sides even. @param {number} width @param {number} height @param {number} scale */
export function scaledSize(width, height, scale) {
  const w = Math.max(2, Math.trunc(width * scale / 2) * 2);
  return { width: w, height: Math.max(2, Math.round(height * w / width / 2) * 2) };
}

/** Each output pixel is the average of the source area behind it, so small text stays readable. @param {Image} image @param {number} scale @returns {Image} */
export function scaleImage({ width, height, channels, pixels }, scale) {
  const size = scaledSize(width, height, scale);
  const columns = spans(width, size.width), rows = spans(height, size.height);
  const stride = size.width * channels;
  const out = new Uint8Array(stride * size.height);
  const line = new Float64Array(stride);
  rows.forEach((row, y) => {
    line.fill(0);
    row.weights.forEach((rowWeight, offset) => {
      const source = (row.first + offset) * width * channels;
      for (let x = 0, to = 0; x < columns.length; x++) {
        const { first, weights } = columns[x];
        for (let c = 0; c < channels; c++, to++) {
          let sum = 0;
          for (let i = 0, at = source + first * channels + c; i < weights.length; i++, at += channels) sum += pixels[at] * weights[i];
          line[to] += sum * rowWeight;
        }
      }
    });
    for (let i = 0; i < stride; i++) out[y * stride + i] = Math.round(line[i]);
  });
  return { ...size, channels, pixels: out };
}

/** Scales a PNG in a worker thread. @param {Buffer} png @param {number} scale @param {{ timeoutMs?: number }} [options] @returns {Promise<Buffer>} */
export function scalePngInWorker(png, scale, { timeoutMs = 3_000 } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { kind: WORKER_FLAG, png, scale } });
    const timer = setTimeout(() => { reject(new Error("the resize took too long")); void worker.terminate(); }, timeoutMs);
    worker.once("message", bytes => { clearTimeout(timer); resolve(Buffer.from(bytes)); });
    worker.once("error", error => { clearTimeout(timer); reject(error); });
    worker.once("exit", () => { clearTimeout(timer); reject(new Error("the resize ended with no image")); });
  });
}

if (!isMainThread && workerData?.kind === WORKER_FLAG) {
  parentPort?.postMessage(encodePng(scaleImage(decodePng(Buffer.from(workerData.png)), workerData.scale)));
}
