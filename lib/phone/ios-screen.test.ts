import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createIosScreenRoutes } from "../../phone/ios/screen.mjs";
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
