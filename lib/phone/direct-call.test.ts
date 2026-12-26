import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { createServer, request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";
import { directKeyFile, issueAgentTicket, issueCallTicket, issueChunkTicket, issueDirectTicket, issueUploadTicket, type CallTicketInput } from "./direct-ticket.ts";
import { createDirectServer } from "../../phone/runner/direct-server.mjs";
import { callAllowed, CALL_MAX_BYTES, CALL_REPLY_HEADER, CALL_TICKET_TTL_MS } from "../../phone/runner/direct-ticket.mjs";
import { createEmulyLinks } from "./phone-link.ts";

const ws = createRequire(import.meta.url)("next/dist/compiled/ws");
const SECRET = "s".repeat(40);
type Seen = { method?: string; url?: string; headers: IncomingHttpHeaders; body: string };

/** A direct port in front of a private runner that records what reached it. */
async function start() {
  const seen: Seen[] = [], logs: string[] = [];
  const runner = createServer(async (req, res) => {
    let body = ""; for await (const part of req) body += part;
    seen.push({ method: req.method, url: req.url, headers: req.headers, body });
    if (req.url === "/recording/status") { res.writeHead(409, { "content-type": "application/json" }); return res.end('{"error":"x"}'); }
    res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}');
  });
  runner.listen(0, "127.0.0.1"); await once(runner, "listening");
  const dir = await mkdtemp(join(tmpdir(), "emuly-call-"));
  const keyFile = join(dir, ".direct-key");
  await writeFile(keyFile, directKeyFile("phone-a", SECRET)!, { mode: 0o600 });
  const direct = createDirectServer({ ws, keyFile, port: 0, keyPollMs: 50, attach: () => {}, log: /** The runner file has no type for the line. */ ((line: string) => { logs.push(line); }) as () => void, badCallsPerMinute: 3,
    call: { port: () => (runner.address() as { port: number }).port, secret: async () => "runner-key" } });
  await direct.start();
  return { seen, logs, port: direct.port as number, async done() { direct.stop(); runner.close(); runner.closeAllConnections(); await rm(dir, { recursive: true, force: true }); } };
}
const ticket = (over: Partial<CallTicketInput> = {}, now?: number, secret = SECRET) =>
  issueCallTicket({ codespaceName: "phone-a", method: "POST", target: "/tap", headers: new Headers({ "content-type": "application/json" }), body: "{}", ...over }, { secret, now })!;
function call(port: number, value: string | undefined, { method = "POST", path = "/tap", body = "{}", headers = {} as Record<string, string> } = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers: { ...(value === undefined ? {} : { "x-emuly-call": value }), "content-length": String(Buffer.byteLength(body)), ...headers } }, async res => {
      let text = ""; for await (const part of res) text += part;
      resolve({ status: res.statusCode!, headers: res.headers, body: text });
    });
    req.on("error", reject); req.end(body);
  });
}

test("a call ticket runs its one request on the private runner, with the headers of the ticket only", async () => {
  const t = await start();
  try {
    const reply = await call(t.port, ticket({ headers: new Headers({ "content-type": "application/json", "idempotency-key": "k1", "x-github-token": "secret", cookie: "c" }) }),
      { headers: { "x-phone-secret": "attacker", "idempotency-key": "other", "x-extra": "1", cookie: "bad" } });
    assert.equal(reply.status, 200);
    assert.equal(reply.headers[CALL_REPLY_HEADER], "1");
    const [got] = t.seen;
    assert.deepEqual([got.method, got.url, got.body, got.headers["x-phone-secret"], got.headers["idempotency-key"]], ["POST", "/tap", "{}", "runner-key", "k1"]);
    for (const name of ["x-extra", "cookie", "x-github-token", "x-emuly-call"]) assert.equal(got.headers[name], undefined, name);
    // The runner's own error status passes unchanged, with the mark that says "it ran".
    const failed = await call(t.port, ticket({ method: "GET", target: "/recording/status", body: undefined }), { method: "GET", path: "/recording/status", body: "" });
    assert.deepEqual([failed.status, failed.headers[CALL_REPLY_HEADER]], [409, "1"]);
  } finally { await t.done(); }
});

test("a call that does not match its ticket never reaches the runner", async () => {
  const t = await start();
  try {
    const used = ticket();
    assert.equal((await call(t.port, used)).status, 200);
    const good = ticket();
    const [part, signature] = good.split(".");
    const changed = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(part, "base64url").toString()), target: "/adb" })).toString("base64url")}.${signature}`;
    const other = { codespaceName: "phone-a", phoneId: "p", userId: 1 };
    const cases: [string, string | undefined, Parameters<typeof call>[2]?][] = [
      ["second use", used],
      ["no ticket", undefined],
      ["empty ticket", ""],
      ["another path", ticket(), { path: "/adb" }],
      ["another query", ticket({ target: "/ui?all=1", method: "GET", body: "" }), { method: "GET", path: "/ui?all=0", body: "" }],
      ["another method", ticket(), { method: "PUT" }],
      ["another body", ticket(), { body: '{"x":1}' }],
      ["changed payload", changed, { path: "/adb" }],
      ["another phone", ticket({ codespaceName: "phone-b" })],
      ["another secret", ticket({}, undefined, "t".repeat(40))],
      ["expired", ticket({}, Date.now() - CALL_TICKET_TTL_MS - 11_000)],
      ["from the future", ticket({}, Date.now() + 60_000)],
      ["stream ticket", issueDirectTicket({ ...other, sessionId: "s", quality: "auto", origin: "https://emuly.xyz" }, { secret: SECRET })],
      ["agent ticket", issueAgentTicket({ ...other, keyId: 1, quality: "auto", control: true }, { secret: SECRET })!.ticket],
      ["upload ticket", issueUploadTicket({ ...other, args: ["push"], timeout_s: 5, files: [] }, { secret: SECRET })!.ticket],
      ["chunk ticket", issueChunkTicket({ ...other, operationId: "o", origin: "https://emuly.xyz" }, { secret: SECRET })!.ticket],
    ];
    for (const [name, value, options] of cases) {
      const reply = await call(t.port, value, options);
      assert.equal(reply.status, 404, name);
      assert.equal(reply.headers[CALL_REPLY_HEADER], undefined, name);
    }
    assert.equal(t.seen.length, 1);
    // A stranger cannot fill the log: 3 lines a minute for each address, plus one for the changed body.
    assert.ok(t.logs.filter(line => line.includes("refused")).length <= 4, t.logs.join("\n"));
    assert.ok(!t.logs.join("\n").includes(used));
    // Bad calls from an address do not stop a good one: many users share one Vercel address.
    assert.equal((await call(t.port, ticket())).status, 200);
  } finally { await t.done(); }
});

test("private-only routes, tricks with the path and large bodies get no ticket", () => {
  for (const path of ["/boot", "/stop", "/direct/revoke", "/stream", "/links/relay", "/egress", "/system", "/system/cert", "/links", "/", "//adb", "/adb/", "/adb#x", "/ADB",
    "/agent-device/../boot", "/agent-device/%2e%2e/boot", "/agent-device/.%2E/boot", "/agent-device/a%2fb", "/recording/../stop", "/tap\r\nx: y", "http://x/tap"]) {
    assert.equal(callAllowed("POST", path), false, path);
    assert.equal(ticket({ target: path }), undefined, path);
  }
  for (const path of ["/adb", "/ui?live=1", "/screenshot?scale=0.5", "/agent-device/rpc?x=1", "/recording/v1/start", "/apps/open"]) assert.equal(callAllowed("POST", path), true, path);
  assert.equal(callAllowed("CONNECT", "/adb"), false);
  assert.equal(ticket({ body: Buffer.alloc(CALL_MAX_BYTES + 1) }), undefined);
  assert.equal(ticket({ headers: new Headers({ "x-emuly-adb": "a".repeat(13_000) }) }), undefined);
  assert.equal(issueCallTicket({ codespaceName: "phone-a", method: "GET", target: "/ui", headers: new Headers() }, { secret: "" }), undefined);
});

// ---- the server side: which port a call uses
const phone = { userId: 1, id: "phone-aaaa", codespaceName: "owned-space" };
type Call = { url: string; ticket: boolean; token: boolean; method: string };
function links(answer: (call: Call, signal?: AbortSignal | null) => Response | Promise<Response>, options: { now?: () => number } = {}) {
  const calls: Call[] = [];
  return { calls, links: createEmulyLinks({ token: async () => "synthetic", now: options.now,
    callTicket: (owner, call) => issueCallTicket({ ...call, codespaceName: owner.codespaceName }, { secret: SECRET }),
    tunnel: async () => { throw new Error("no tunnel"); },
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      const call = { url: String(url).replace("https://owned-space-", ""), ticket: headers.has("x-emuly-call"), token: headers.has("x-github-token"), method: init?.method ?? "GET" };
      calls.push(call); return answer(call, init?.signal);
    } }) };
}
const ran = () => Response.json({ ok: true }, { headers: { [CALL_REPLY_HEADER]: "1" } });
const isDirect = (call: Call) => call.url.startsWith("8791");

test("calls use the direct port and never send the GitHub token there", async () => {
  const t = links(ran);
  assert.equal((await t.links.request(phone, "/tap", { x: 1 })).status, 200);
  assert.equal((await t.links.request(phone, "/ui", undefined, { all: "1" })).status, 200);
  assert.deepEqual(t.calls.map(call => call.url), ["8791.app.github.dev/health", "8791.app.github.dev/tap", "8791.app.github.dev/ui?all=1"]);
  assert.ok(t.calls.every(call => call.ticket && !call.token));
  t.links.close(phone);
});

test("a closed direct port falls back to the private port, and a refused tap runs once", async () => {
  let open = true, taps = 0;
  const t = links(call => {
    if (isDirect(call)) { if (!open) return new Response("closed", { status: 302 }); if (call.method === "POST") taps++; return ran(); }
    if (call.url.endsWith("/tap")) taps++;
    return Response.json({ ok: true });
  });
  await t.links.request(phone, "/tap", { x: 1 });
  open = false;
  assert.equal((await t.links.request(phone, "/tap", { x: 1 })).status, 200);
  assert.equal(taps, 2);
  const before = t.calls.length;
  await t.links.request(phone, "/tap", { x: 1 });
  assert.deepEqual(t.calls.slice(before).map(isDirect), [false], "it does not ask the closed port again");
  t.links.close(phone);
});

test("a gateway timeout after a tap does not replay it on the private port", async () => {
  const t = links(call => call.url.endsWith("/tap") ? new Response(null, { status: 504 }) : ran());
  await assert.rejects(t.links.request(phone, "/tap", { x: 1 }), /Phone connection failed/);
  assert.deepEqual(t.calls.filter(call => call.url.endsWith("/tap")).map(isDirect), [true]);
  t.links.close(phone);
});

test("a tap whose direct connection breaks is not sent again", async () => {
  let taps = 0;
  const t = links(call => { if (call.url.endsWith("/tap")) { taps++; throw new TypeError("fetch failed"); } return ran(); });
  await assert.rejects(t.links.request(phone, "/tap", { x: 1 }), /Phone connection failed/);
  assert.equal(taps, 1);
  t.links.close(phone);
});

test("a silent direct port costs 0.4 s, not its time limit", async () => {
  const t = links((call, signal) => isDirect(call)
    ? new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true })) : Response.json({ ok: true }));
  const started = Date.now();
  assert.equal((await t.links.request(phone, "/health")).status, 200);
  assert.ok(Date.now() - started < 2_000);
  t.links.close(phone);
});

test("after a long pause a health check goes first, so a tap never waits on a dead direct port", async () => {
  let time = 1_000_000;
  const t = links(ran, { now: () => time });
  await t.links.request(phone, "/tap", { x: 1 });
  time += 61_000;
  const before = t.calls.length;
  await t.links.request(phone, "/tap", { x: 1 });
  assert.deepEqual(t.calls.slice(before).map(call => call.url), ["8791.app.github.dev/health", "8791.app.github.dev/tap"]);
  t.links.close(phone);
});

test("private-only calls and large uploads use the private port with the token", async () => {
  const t = links(call => isDirect(call) ? ran() : Response.json({ ok: true }));
  await t.links.request(phone, "/stop", {});
  const [last] = t.calls.slice(-1);
  assert.deepEqual([last.url, last.token, last.ticket], ["8790.app.github.dev/stop", true, false]);
  await t.links.request(phone, "/tap", { x: 1 });
  assert.equal(isDirect(t.calls.at(-1)!), true, "the direct port stays in use");
  t.links.close(phone);
});
