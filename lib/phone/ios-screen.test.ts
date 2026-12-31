import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createIosScreenRoutes } from "../../phone/ios/screen.mjs";
import { iosControl, keyboardLines, touchWriter } from "../../phone/ios/stream.mjs";
import { HttpError } from "../../phone/runner/routes.mjs";

test("iOS uses the common screen controls without advertising Android operations", async () => {
  const commands: string[][] = [];
  const routes = createIosScreenRoutes({ root: "/unused", socket: "/unused", input: async args => { commands.push(args); } });
  assert.deepEqual(Object.keys(routes).sort(), ["GET /screenshot", "POST /swipe", "POST /tap"]);
  assert.deepEqual(await routes["POST /tap"]({ x: 10, y: 20 }), { ok: true });
  await routes["POST /swipe"]({ x1: 1, y1: 2, x2: 3, y2: 4 });
  await assert.rejects(routes["POST /tap"]({ x: -1, y: 0 }), HttpError);
  assert.deepEqual(commands, [["tap", "10", "20"], ["swipe", "1", "2", "3", "4", "300"]]);
});

test("iOS reads the local capture socket and recovers after a failed frame", async t => {
  const name = "ios-" + randomUUID();
  const socket = process.platform === "win32" ? "\\\\.\\pipe\\" + name : join(tmpdir(), name);
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  let body = Buffer.from("not a screenshot");
  const server = createServer((req, res) => {
    assert.equal(req.url, "/screen.png");
    res.writeHead(200, { "Content-Length": body.length });
    res.end(body);
  });
  server.listen(socket);
  await once(server, "listening");
  t.after(() => { server.close(); });
  const capture = createIosScreenRoutes({ root: "/unused", socket })["GET /screenshot"];
  await assert.rejects(capture(), { status: 503 });
  body = png;
  assert.deepEqual(await capture(), { png });
});

test("a second viewer cannot move or release the first viewer's iPhone touch", () => {
  const lines: string[] = [];
  const write = touchWriter((line: string) => lines.push(line));
  const touch = (action: string, pointerBase: number, x = 393) =>
    write(iosControl({ type: "touch", action, pointer: 0, width: 786, height: 1704, x, y: 852 }, { pointerBase }));
  touch("down", 0);
  touch("move", 32);
  touch("up", 32);
  touch("cancel", 0);
  touch("down", 32);
  assert.throws(() => touch("move", 32, 787));
  assert.deepEqual(lines, ["touch down 0.500000 0.500000\n", "touch up 0.500000 0.500000\n", "touch down 0.500000 0.500000\n"]);
});

test("iPhone keyboard sends only numeric HID strokes, including shifted symbols", () => {
  assert.equal(keyboardLines({ type: "paste", text: "a!" }),
    "key down 4\nkey up 4\nkey down 225\nkey down 30\nkey up 30\nkey up 225\n");
  for (let n = 32; n < 127; n++) {
    assert.match(keyboardLines({ type: "text", text: String.fromCharCode(n) }), /^(key (down|up) \d+\n)+$/);
  }
  for (const text of ["hi\nbutton lock down", "🙂", "a".repeat(2001)]) {
    assert.equal(keyboardLines({ type: "paste", text }), "");
  }
  assert.equal(keyboardLines({ type: "key", key: "Backspace", action: "down" }), "key down 42\nkey up 42\n");
  assert.equal(keyboardLines({ type: "key", key: "Backspace", action: "up" }), "");
  assert.equal(keyboardLines({ type: "key", key: "volumeUp" }), "button volup down\nbutton volup up\n");
  assert.equal(keyboardLines({ type: "key", key: "volumeDown" }), "button voldown down\nbutton voldown up\n");
  assert.equal(keyboardLines({ type: "key", key: "wakeup" }), "");
});
