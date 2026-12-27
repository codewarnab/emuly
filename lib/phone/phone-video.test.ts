import { test } from "node:test";
import assert from "node:assert/strict";
import { issueStreamTicket, takeStreamTicket } from "./phone-stream-ticket.ts";
import { avcCodec, createPointerTracker, MAX_TOUCH_POINTERS, screenPoint, videoPacket } from "./phone-video.ts";
import { readFileSync } from "node:fs";
import { controlMessage, DeviceMessages, liveQualities, SCRCPY_VERSION, ScrcpyPackets } from "../../phone/runner/scrcpy-protocol.mjs";

const binding = { userId: 7, phoneId: "phone-a", origin: "http://localhost:4321", cookie: "session=synthetic",
  open: async () => { throw new Error("not used"); } };
test("stream tickets expire at 60 seconds, bind browser and phone, and cannot be replayed", () => {
  const ticket = issueStreamTicket(binding, 100);
  assert.equal(takeStreamTicket(ticket, "phone-b", binding.origin, binding.cookie, 101), undefined);
  assert.equal(takeStreamTicket(ticket, binding.phoneId, "https://evil.invalid", binding.cookie, 101), undefined);
  assert.equal(takeStreamTicket(ticket, binding.phoneId, binding.origin, "session=other", 101), undefined);
  assert.equal(takeStreamTicket(ticket, binding.phoneId, binding.origin, binding.cookie, 60_099)?.userId, 7);
  assert.equal(takeStreamTicket(ticket, binding.phoneId, binding.origin, binding.cookie, 60_099), undefined);
  const expired = issueStreamTicket(binding, 100);
  assert.equal(takeStreamTicket(expired, binding.phoneId, binding.origin, binding.cookie, 60_100), undefined);
});
test("split and coalesced scrcpy packets preserve config, keyframe, PTS, and payload", () => {
  const config = Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0x80, 0x1f, 0, 0, 1, 0x68]);
  function packet(flags: bigint, data: Buffer) {
    const b = Buffer.alloc(12); b.writeBigUInt64BE(flags); b.writeUInt32BE(data.length, 8); return Buffer.concat([b, data]);
  }
  const stream = Buffer.concat([packet(BigInt(1) << BigInt(62), config), packet((BigInt(1) << BigInt(61)) | BigInt(12345), Buffer.from([0x65, 1, 2]))]);
  const parser = new ScrcpyPackets();
  assert.deepEqual(parser.push(stream.subarray(0, 7)), []);
  const result = parser.push(stream.subarray(7)).map(b => videoPacket(Uint8Array.from(b).buffer));
  assert.equal(result.length, 2); assert.equal(result[0].config, true);
  assert.equal(avcCodec(result[0].data), "avc1.42801f");
  assert.equal(result[1].key, true); assert.equal(result[1].pts, 12345);
  assert.deepEqual([...result[1].data], [0x65, 1, 2]);
  const bad = Buffer.alloc(12); bad.writeUInt32BE(9 * 1024 * 1024, 8);
  assert.throws(() => new ScrcpyPackets().push(bad), /Invalid video/);
  assert.throws(() => videoPacket(new ArrayBuffer(17)), /Invalid video/);
  assert.throws(() => avcCodec(new Uint8Array([1, 2, 3])), /configuration/);
});
test("scrcpy packets are equal for every split of the stream", () => {
  const packets = [1, 12, 300].map((size, index) => {
    const b = Buffer.alloc(12 + size, index + 1);
    b.writeBigUInt64BE(BigInt(index + 1)); b.writeUInt32BE(size, 8);
    return b;
  });
  const stream = Buffer.concat(packets);
  for (let size = 1; size <= stream.length; size++) {
    const parser = new ScrcpyPackets(), result: Buffer[] = [];
    for (let at = 0; at < stream.length; at += size) {
      const chunk = Buffer.from(stream.subarray(at, at + size));
      result.push(...parser.push(chunk));
      chunk.fill(0xff); // A packet must not share memory with the socket's chunk.
    }
    assert.deepEqual(result.map(b => videoPacket(Uint8Array.from(b).buffer).pts), [1, 2, 3], `chunks of ${size}`);
    assert.ok(result.every((b, index) => b.subarray(17).equals(packets[index].subarray(12))), `chunks of ${size}`);
  }
});
test("scrcpy controls match independent big-endian wire fixtures and reject unsafe inputs", () => {
  assert.equal(controlMessage({ type: "key", key: "home" }).toString("hex"), "00000000000300000000000000000001000000030000000000000000");
  const wakeup = controlMessage({ type: "key", key: "wakeup" });
  assert.equal(wakeup.length, 28); assert.equal(wakeup[1], 0); assert.equal(wakeup[15], 1);
  assert.equal(wakeup.readUInt32BE(2), 224); assert.equal(wakeup.readUInt32BE(16), 224);
  const touch = controlMessage({ type: "touch", action: "down", pointer: 1, x: 10, y: 20, width: 720, height: 1280 });
  assert.equal(touch.toString("hex"), "020000000000000000010000000a0000001402d00500ffff0000000000000000");
  assert.equal(controlMessage({ type: "touch", action: "up", pointer: 1, x: 10, y: 20, width: 720, height: 1280 }).readUInt16BE(22), 0);
  // scrcpy forgets a finger only after an "up", so a cancel is a "cancel" (3) and then an "up" (1).
  const cancel = controlMessage({ type: "touch", action: "cancel", pointer: 1, x: 10, y: 20, width: 720, height: 1280 }, { pointerBase: 32 });
  assert.equal(cancel.toString("hex"), "020300000000000000210000000a0000001402d0050000000000000000000000"
    + "020100000000000000210000000a0000001402d0050000000000000000000000");
  const hover = controlMessage({ type: "hover", action: "move", x: 10, y: 20, width: 720, height: 1280 }, { pointerBase: 32 });
  assert.equal(hover.toString("hex"), "0207ffffffffffffffff0000000a0000001402d0050000000000000000000000");
  // The action button (2) makes scrcpy take the exit for a mouse. Without it, a finger stays down.
  assert.equal(controlMessage({ type: "hover", action: "exit", x: 10, y: 20, width: 720, height: 1280 }).toString("hex"),
    "020affffffffffffffff0000000a0000001402d0050000000000000200000000");
  assert.throws(() => controlMessage({ type: "hover", action: "down", x: 10, y: 20, width: 720, height: 1280 }), /Invalid hover/);
  assert.equal(controlMessage({ type: "paste", text: "你好" }).toString("hex"), "0900000000000000000100000006e4bda0e5a5bd");
  assert.equal(controlMessage({ type: "rotate" }).toString("hex"), "0b");
  assert.equal(controlMessage({ type: "keyframe" }).toString("hex"), "11");
  assert.equal(controlMessage({ type: "wheel", x: 1, y: 2, width: 720, height: 1280, dx: 0, dy: -16 }).readInt16BE(15), -32767);
  for (const input of [ { type: "key", key: "__proto__" }, { type: "text", text: "a".repeat(301) },
    { type: "touch", action: "down", pointer: -1, x: 0, y: 0, width: 720, height: 1280 },
    { type: "wheel", x: 720, y: 0, width: 720, height: 1280, dx: 0, dy: 0 } ]) assert.throws(() => controlMessage(input));
});
test("clipboard requests and device clipboard replies use scrcpy framing", () => {
  assert.equal(controlMessage({ type: "get-clipboard", copyKey: 0 }).toString("hex"), "0800");
  assert.equal(controlMessage({ type: "get-clipboard", copyKey: 1 }).toString("hex"), "0801");
  assert.equal(controlMessage({ type: "get-clipboard" }).toString("hex"), "0800");
  assert.throws(() => controlMessage({ type: "get-clipboard", copyKey: 3 }), /Invalid clipboard/);
  const text = Buffer.from("https://example.com/你好");
  const clipboard = Buffer.alloc(5); clipboard[0] = 0; clipboard.writeUInt32BE(text.length, 1);
  const ack = Buffer.alloc(9); ack[0] = 1; ack.writeBigUInt64BE(BigInt(42), 1);
  const stream = Buffer.concat([clipboard, text, ack]);
  const parser = new DeviceMessages();
  assert.deepEqual(parser.push(stream.subarray(0, 4)), []);
  assert.deepEqual(parser.push(stream.subarray(4, 12)), []);
  assert.deepEqual(parser.push(stream.subarray(12)), [
    { type: "clipboard", text: "https://example.com/你好" },
    { type: "clipboard-ack", sequence: 42 },
  ]);
  assert.throws(() => new DeviceMessages().push(Buffer.from([9, 0, 0, 0, 0])), /Unknown device message/);
});
test("screen coordinates use the displayed image bounds and clamp captured drags", () => {
  const rect = { left: 10, top: 20, width: 180, height: 320 };
  assert.deepEqual(screenPoint(100, 180, rect, 720, 1280), { x: 360, y: 640, width: 720, height: 1280 });
  assert.deepEqual(screenPoint(-1, 900, rect, 720, 1280), { x: 0, y: 1279, width: 720, height: 1280 });
});

test("pointer tracker handles two simultaneous pointers, cancelled drags, ID reuse, ten-pointer limit, scaled margins, and tap fallback", () => {
  const tracker = createPointerTracker();
  // Scaled 720x1280 screen displayed at 180x320 with margins (left: 40, top: 60).
  const bounds = { rect: { left: 40, top: 60, width: 180, height: 320 }, width: 720, height: 1280 };

  // Tap fallback when video is inactive.
  assert.deepEqual(tracker.down(101, 130, 220, bounds, false), { type: "tap", x: 360, y: 640 });
  assert.equal(tracker.size(), 0);
  assert.deepEqual(tracker.tap(130, 220, bounds, false), [{ type: "tap", x: 360, y: 640 }]);

  // Two simultaneous pointers get distinct touch IDs (0 and 1) and clamp outside margins.
  assert.deepEqual(tracker.down(101, 40, 60, bounds, true), {
    type: "touch", action: "down", pointer: 0, x: 0, y: 0, width: 720, height: 1280,
  });
  assert.deepEqual(tracker.down(102, 130, 220, bounds, true), {
    type: "touch", action: "down", pointer: 1, x: 360, y: 640, width: 720, height: 1280,
  });
  assert.deepEqual(tracker.move(101, 20, 500, bounds), {
    type: "touch", action: "move", pointer: 0, x: 0, y: 1279, width: 720, height: 1280,
  });

  // A cancelled drag emits cancel for that pointer and frees its ID for reuse.
  assert.deepEqual(tracker.cancel(101, 50, 70, bounds), {
    type: "touch", action: "cancel", pointer: 0, x: 40, y: 40, width: 720, height: 1280,
  });
  assert.equal(tracker.move(101, 60, 80, bounds), undefined);
  assert.deepEqual(tracker.down(103, 130, 220, bounds, true), {
    type: "touch", action: "down", pointer: 0, x: 360, y: 640, width: 720, height: 1280,
  });

  // Releasing pointer 102 and filling up to the 10-pointer limit.
  assert.deepEqual(tracker.up(102, 130, 220, bounds), {
    type: "touch", action: "up", pointer: 1, x: 360, y: 640, width: 720, height: 1280,
  });
  for (let id = 200; id < 200 + MAX_TOUCH_POINTERS - 1; id++) {
    const down = tracker.down(id, 130, 220, bounds, true);
    assert.equal(down?.type, "touch");
  }
  assert.equal(tracker.size(), MAX_TOUCH_POINTERS);
  assert.equal(tracker.down(999, 130, 220, bounds, true), undefined);
  assert.deepEqual(tracker.tap(130, 220, bounds, true), []);

  // cancelAll cancels every active pointer and clears the tracker.
  const cancelled = tracker.cancelAll(720, 1280);
  assert.equal(cancelled.length, MAX_TOUCH_POINTERS);
  assert.ok(cancelled.every(m => m.action === "cancel" && m.width === 720 && m.height === 1280));
  assert.equal(tracker.size(), 0);
});

test("live viewers cannot ask for the native quality", () => {
  assert.equal(Object.hasOwn(liveQualities, "native"), false);
});

test("scrcpy 5 session bit (63) never leaks into the key flag, the config flag or the PTS", () => {
  const B = BigInt;
  const head = (flags: bigint, data: Buffer) => { const b = Buffer.alloc(12); b.writeBigUInt64BE(flags); b.writeUInt32BE(data.length, 8); return Buffer.concat([b, data]); };
  const [key, config] = new ScrcpyPackets().push(Buffer.concat([
    head((B(1) << B(63)) | (B(1) << B(61)) | B(7), Buffer.from([0x65])),
    head((B(1) << B(63)) | (B(1) << B(62)), Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0x80, 0x1f])),
  ])).map(b => videoPacket(Uint8Array.from(b).buffer));
  assert.deepEqual([key.key, key.config, key.pts], [true, false, 7]);
  assert.deepEqual([config.key, config.config], [false, true]);
});

test("setup.sh downloads the scrcpy release the runner is pinned to", () => {
  // The server refuses a client with another version, so a missed copy would break video or paste.
  const setup = readFileSync(new URL("../../phone/scripts/setup.sh", import.meta.url), "utf8");
  const release = SCRCPY_VERSION.replaceAll(".", "\\.");
  assert.match(setup, new RegExp(`/download/v${release}/scrcpy-server-v${release}\\b`), "setup.sh downloads the same scrcpy release");
});
