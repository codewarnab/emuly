import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

test("recording CLI prints controls with quoted app text, and sends --no-text", async t => {
  let sent = "";
  const events = [
    { seq: 1, t_s: 0, kind: "screen", controls: [{ role: "Button", text: "Add to cart", id: "add", state: ["disabled"] }], omitted: 3 },
    { seq: 2, t_s: 2.1, kind: "action", action: "tap", source: "adb", target: { role: "Button", text: "Add to cart" } },
    { seq: 3, t_s: 2.31, kind: "change", after: 2, action: "tap", added: [{ role: "ImageView", desc: 'Say "hi"' }], removed: [], omitted: 0, updated: [
      { role: "TextView", id: "count", field: "text", from: "1 item", value: "2 items" }, { role: "Button", id: "add", field: "enabled", value: true }] },
  ];
  const server = createServer((req, res) => {
    if (req.url === "/v1/cli") return res.writeHead(404).end();
    if (req.method === "POST") req.on("data", part => { sent += part; });
    req.on("end", () => res.end(JSON.stringify(req.url?.endsWith("/stop") ? { state: "done", timeline: { mode: "off", event_count: 0 }, hints: [{ code: "use_timeline", message: "Try --timeline." }] }
      : { state: "done", event_count: 3, events }))).resume();
  });
  t.after(() => { server.close(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const env = { ...process.env, EMULY_KEY: "fixture", EMULY_BASE_URL: "http://127.0.0.1:" + address.port, EMULY_CLI_AUTO_UPDATE: "0" };
  const cli = (...args: string[]) => promisify(execFile)(process.execPath, ["bin/emuly.mjs", "recording", "demo", ...args], { env });
  const { stdout } = await cli("timeline");
  assert.ok(stdout.includes('#1  0.000  screen  Button "Add to cart" #add (disabled) · 3 omitted'), stdout);
  assert.ok(stdout.includes('#2  2.100  action  tap Button "Add to cart"'), stdout);
  assert.ok(stdout.includes('#3  2.310  After #2  + ImageView "Say \\"hi\\"" · ~ TextView #count "1 item" → "2 items" · ~ Button #add enabled=true'), stdout);
  assert.match((await cli("stop")).stdout, /^Hint: Try --timeline\.$/m); sent = "";
  await cli("start", "--timeline", "--no-text");
  assert.deepEqual(JSON.parse(sent), { timeline: true, timeline_text: false });
  await assert.rejects(cli("start", "--no-text"), /together with --timeline/);
});

test("recording CLI keeps JSON and JPEG stdout clean and refuses to overwrite", async t => {
  const dir = await mkdtemp(join(tmpdir(), "emuly-frame-"));
  const frame = join(dir, "image.jpg");
  const bytes = Buffer.from([255,216,255,217]);
  const server = createServer((req, res) => {
    if (req.url === "/v1/cli") return res.writeHead(404).end();
    if (req.headers.authorization !== "Bearer fixture") return res.writeHead(401).end();
    if (req.url === "/v1/phones/demo/recording/frame?event=2") return res.writeHead(200, { "content-type": "image/jpeg" }).end(bytes);
    if (req.url === "/v1/phones/demo/recording/status") return res.writeHead(502).end("unknown");
    res.end(JSON.stringify({ state: "done", timeline: { events: [] } }));
  });
  t.after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const env = { ...process.env, EMULY_KEY: "fixture", EMULY_BASE_URL: "http://127.0.0.1:" + address.port, EMULY_CLI_AUTO_UPDATE: "0" };
  const cli = (...args: string[]) => promisify(execFile)(process.execPath, ["bin/emuly.mjs", "recording", "demo", ...args], { env, encoding: "buffer" });
  assert.equal(JSON.parse((await cli("stop", "--json")).stdout.toString()).state, "done");
  await assert.rejects(cli("status"), /HTTP 502 without JSON/);
  const save = (path: string) => cli("frame", "--event", "2", "--out", path);
  assert.deepEqual((await save("-")).stdout, bytes);
  await save(frame);
  await assert.rejects(save(frame), /EEXIST/);
  await assert.rejects(cli("frame", "--event", "3", "--out", frame, "--force"), /JPEG/);
  assert.deepEqual(await readFile(frame), bytes);
});
