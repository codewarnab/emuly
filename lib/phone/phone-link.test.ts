import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { uiRead } from "./ui-read.ts";
import { createEmulyLinks } from "./phone-link.ts";

const phone = { userId: 1, id: "phone-aaaa", codespaceName: "owned-space" };

test("cancelling a UI read while connecting leaves the shared connection usable", async () => {
  let release!: (value: string) => void, opens = 0, requests = 0;
  const pending = new Promise<string>(resolve => { release = resolve; });
  const links = createEmulyLinks({ token: async () => pending,
    tunnel: async () => { throw new Error("unexpected tunnel"); },
    fetch: async (url, init) => {
      if (String(url).endsWith("/health")) { opens++; return Response.json({ ok: true }); }
      requests++;
      const ms = Number(new Headers(init?.headers).get("x-emuly-ui-budget-ms"));
      assert.ok(ms > 0 && ms <= 14_500);
      return Response.json({ reason: "busy" }, { status: 503 });
    } });
  try {
    const client = new AbortController();
    const first = links.request(phone, "/ui", undefined, undefined, uiRead(client.signal));
    const second = links.request(phone, "/ui", undefined, undefined, uiRead(new AbortController().signal));
    client.abort();
    await assert.rejects(first, { name: "AbortError" });
    release("synthetic");
    assert.equal((await second).status, 503);
    assert.equal(opens, 1);
    assert.equal(requests, 1);
  } finally { links.close(phone); }
});

test("Apps transports binary chunks unchanged through forwarding and bridge, preserving conflicts without replay", async () => {
  for (const forwarded of [true, false]) {
    let mutations = 0;
    const payload = Buffer.alloc(4 * 1024 * 1024, 0xa5);
    const server = createServer(async (req, res) => {
      mutations++;
      assert.equal(req.headers["x-github-token"], undefined);
      assert.equal(req.headers["x-upload-offset"], "4194304");
      const chunks: Buffer[] = [];
      for await (const bytes of req) chunks.push(bytes);
      assert.deepEqual(Buffer.concat(chunks), payload);
      res.writeHead(409, { "content-type": "application/json" });
      res.end(JSON.stringify({ errorCode: "offset_conflict" }));
    });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address() as { port: number };
    const links = createEmulyLinks({ token: async () => "synthetic-credential",
      tunnel: async () => ({ url: `http://127.0.0.1:${address.port}`, close() {} }),
      fetch: async (url, init) => {
        if (String(url).startsWith("https://")) {
          if (String(url).endsWith("/health")) return forwarded ? Response.json({ ok: true }) : new Response(null, { status: 403 });
          assert.equal(new Headers(init?.headers).get("x-github-token"), "synthetic-credential");
          assert.equal(init?.redirect, "manual");
          assert.deepEqual(init?.body, payload);
          mutations++;
          return Response.json({ errorCode: "offset_conflict" }, { status: 409 });
        }
        return fetch(url, init);
      } });
    try {
      const response = await links.apps(phone, "/app-installs/11111111-1111-1111-1111-111111111111/content", { method: "PUT", bytes: payload, offset: payload.length, digest: "a".repeat(64) });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).errorCode, "offset_conflict");
      assert.equal(mutations, 1);
    } finally { links.close(phone); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  }
});

test("an Apps reply that is not JSON is a connection fault, not an old runner", async () => {
  const links = createEmulyLinks({ token: async () => "synthetic", tunnel: async () => { throw new Error("unexpected tunnel"); },
    fetch: async url => String(url).endsWith("/health") ? Response.json({ ok: true })
      : new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }) });
  try {
    const response = await links.apps(phone, "/apps", { method: "GET" });
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error, "connection_unavailable");
  } finally { links.close(phone); }
});

test("links and recording: a page that is not JSON is a connection fault, and its log line holds no page text", async context => {
  const lines: string[] = [];
  context.mock.method(console, "warn", (...args: unknown[]) => { lines.push(args.join(" ")); });
  for (const [status, type] of [[404, "text/plain"], [502, "text/html; charset=utf-8"]] as const) {
    const links = createEmulyLinks({ token: async () => "synthetic-token", tunnel: async () => { throw new Error("unexpected tunnel"); },
      fetch: async url => String(url).endsWith("/health") ? Response.json({ ok: true })
        : new Response("<html>page-secret</html>", { status, headers: { "content-type": type } }) });
    try {
      for (const call of [() => links.links(phone, "/links", { ports: [3000], route: "relay" }), () => links.recording(phone, "status")]) {
        const response = await call();
        assert.equal(response.status, 502);
        assert.equal((await response.json()).error, "connection_unavailable");
      }
    } finally { links.close(phone); }
  }
  assert.deepEqual(lines, [
    "[runner] /links reply is not JSON: status 404, type text/plain",
    "[runner] /recording reply is not JSON: status 404, type text/plain",
    "[runner] /links reply is not JSON: status 502, type text/html",
    "[runner] /recording reply is not JSON: status 502, type text/html",
  ]);
});

test("links and recording: the JSON 404 of an old runner passes through unchanged", async () => {
  const links = createEmulyLinks({ token: async () => "synthetic-token", tunnel: async () => { throw new Error("unexpected tunnel"); },
    fetch: async url => String(url).endsWith("/health") ? Response.json({ ok: true }) : Response.json({ error: "not found" }, { status: 404 }) });
  try {
    for (const response of [await links.links(phone, "/links"), await links.recording(phone, "status")]) {
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), { error: "not found" });
    }
  } finally { links.close(phone); }
});

test("private forwarding keeps tokens server-side, refuses redirects, and falls back to one reusable bridge", async () => {
  let opens = 0, closes = 0, probes = 0, requests = 0;
  const server = createServer((req, res) => {
    requests++;
    assert.equal(req.headers["x-github-token"], undefined, "the local bridge needs no GitHub credential");
    res.setHeader("Content-Type", "application/json");
    res.end('{"ok":true}');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as { port: number };
  const links = createEmulyLinks({ token: async () => "synthetic-token",
    tunnel: async () => { opens++; return { url: `http://127.0.0.1:${address.port}`, close: () => { closes++; } }; },
    fetch: async (url, init) => {
      if (String(url).startsWith("https://")) {
        probes++;
        assert.equal(url, "https://owned-space-8790.app.github.dev/health");
        assert.equal(init?.redirect, "manual");
        assert.equal(new Headers(init?.headers).get("X-Github-Token"), "synthetic-token");
        return new Response(null, { status: 302, headers: { location: "https://login.invalid" } });
      }
      return fetch(url, init);
    } });
  try {
    await Promise.all([links.request(phone, "/health"), links.request(phone, "/health")]);
    await links.request(phone, "/tap", { x: 1, y: 2 });
    assert.equal(probes, 1);
    assert.equal(opens, 1);
    assert.equal(requests, 3);
    links.close(phone);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closes, 1);
  } finally { links.close(phone); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test("forwarded connections refresh credentials, isolate owners, and never replay failed input", async () => {
  let credential = "first", calls = 0, owner = 1;
  const links = createEmulyLinks({ token: async user => `${credential}-${user}`,
    tunnel: async () => { throw new Error("No fallback after a successful probe"); },
    fetch: async (url, init) => {
      calls++;
      assert.equal(new Headers(init?.headers).get("X-Github-Token"), `${credential}-${owner}`);
      if (String(url).endsWith("/tap")) throw new Error("transport lost after delivery");
      return Response.json({ ok: true });
    } });
  try {
    await links.request(phone, "/health");
    credential = "refreshed";
    await assert.rejects(links.request(phone, "/tap", { x: 1, y: 2 }), /Phone connection failed/);
    assert.equal(calls, 3, "an uncertain POST is never sent twice");
    // A new owner must probe with their own token, even for the same identifiers.
    owner = 2;
    await links.request({ ...phone, userId: 2 }, "/health");
    assert.equal(calls, 5);
  } finally { links.close(phone); links.close({ ...phone, userId: 2 }); }
});

test("idle bridges close and reconnect, while active requests retain their connection", async () => {
  let opens = 0, closes = 0;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const links = createEmulyLinks({ token: async () => "synthetic", idleMs: 20,
    tunnel: async () => { opens++; return { url: "http://bridge.invalid", close: () => { closes++; } }; },
    fetch: async url => {
      if (String(url).startsWith("https://")) return new Response(null, { status: 403 });
      entered.resolve();
      await release.promise;
      return Response.json({ ok: true });
    } });
  try {
    const pending = links.request(phone, "/health");
    await entered.promise;
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(closes, 0);
    release.resolve();
    await pending;
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(closes, 1);
    await links.request(phone, "/health");
    assert.equal(opens, 2);
  } finally { release.resolve(); links.close(phone); }
});

test("closing a phone cancels a pending connection and disposes a bridge that opens late", async () => {
  const entered = Promise.withResolvers<void>();
  const bridge = Promise.withResolvers<{ url: string; close: () => void }>();
  let closes = 0;
  const links = createEmulyLinks({ token: async () => "synthetic",
    fetch: async () => new Response(null, { status: 403 }),
    tunnel: async (_token, _name, signal) => {
      entered.resolve();
      const result = await bridge.promise;
      assert.equal(signal.aborted, true);
      return result;
    } });
  const pending = links.request(phone, "/health");
  await entered.promise;
  links.close(phone);
  await assert.rejects(pending, /Phone connection failed/);
  bridge.resolve({ url: "http://late.invalid", close: () => { closes++; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closes, 1);
});

test("a late failure from a closed connection cannot close its replacement", async () => {
  const entered = Promise.withResolvers<void>();
  const failed = Promise.withResolvers<Response>();
  let opens = 0, closes = 0;
  const links = createEmulyLinks({ token: async () => "synthetic",
    tunnel: async () => ({ url: `http://bridge-${++opens}.invalid`, close: () => { closes++; } }),
    fetch: async url => {
      if (String(url).startsWith("https://")) return new Response(null, { status: 403 });
      if (String(url).includes("bridge-1")) { entered.resolve(); return failed.promise; }
      return Response.json({ ok: true });
    } });
  const old = links.request(phone, "/health");
  await entered.promise;
  links.close(phone);
  await links.request(phone, "/health");
  failed.reject(new Error("old transport closed"));
  await assert.rejects(old, /Phone connection failed/);
  await links.request(phone, "/health");
  assert.equal(opens, 2);
  assert.equal(closes, 1);
  links.close(phone);
});

test("a slow screenshot does not close the connection that a video stream uses", async () => {
  let closes = 0;
  const links = createEmulyLinks({ token: async () => "synthetic",
    fetch: async url => {
      if (String(url).startsWith("https://")) return new Response(null, { status: 403 });
      if (String(url).endsWith("/screenshot")) throw new DOMException("The operation timed out.", "TimeoutError");
      return Response.json({ ok: true });
    },
    tunnel: async () => ({ url: "http://127.0.0.1:10002", close: () => { closes++; } }) });
  try {
    const stream = await links.stream(phone);
    await assert.rejects(links.request(phone, "/screenshot"), { name: "RunnerTimeoutError", retryAfter: 5 });
    assert.equal(stream.signal.aborted, false);
    assert.equal(closes, 0);
    stream.release();
  } finally { links.close(phone); }
});

test("a stream holds its lease until release and closes when the phone closes", async () => {
  let closes = 0;
  const links = createEmulyLinks({ token: async () => "synthetic", idleMs: 15,
    fetch: async () => new Response(null, { status: 403 }),
    tunnel: async () => ({ url: "http://127.0.0.1:10001", close: () => { closes++; } }) });
  try {
    const stream = await links.stream(phone);
    assert.equal(stream.url, "ws://127.0.0.1:10001/stream");
    assert.deepEqual(stream.headers, {});
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(closes, 0);
    stream.release(); stream.release();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(closes, 1); assert.equal(stream.signal.aborted, true);
    const next = await links.stream(phone);
    links.close(phone); assert.equal(next.signal.aborted, true); next.release();
  } finally { links.close(phone); }
});

test("a rejected private WebSocket switches the next connection to the persistent bridge", async () => {
  let tunnels = 0, token = "first";
  const links = createEmulyLinks({ token: async () => token,
    fetch: async () => Response.json({ ok: true }),
    tunnel: async () => { tunnels++; return { url: "http://127.0.0.1:10002", close() {} }; } });
  try {
    const first = await links.stream(phone);
    assert.equal(first.url, "wss://owned-space-8790.app.github.dev/stream");
    assert.deepEqual(first.headers, { "X-Github-Token": "first" });
    first.release(); token = "refreshed";
    const second = await links.stream(phone);
    assert.deepEqual(second.headers, { "X-Github-Token": "refreshed" });
    second.failed(); second.release();
    assert.equal(second.signal.aborted, true);
    const fallback = await links.stream(phone);
    assert.equal(fallback.url, "ws://127.0.0.1:10002/stream");
    assert.deepEqual(fallback.headers, {}); assert.equal(tunnels, 1); fallback.release();
  } finally { links.close(phone); }
});

test("the proxy relay streams the upstream body and forwards message headers only", async () => {
  let relayed: { url: string; init?: RequestInit } | undefined;
  const links = createEmulyLinks({ token: async () => "synthetic-credential",
    fetch: async (url, init) => {
      if (String(url).startsWith("https://")) return new Response(null, { status: 403 });
      relayed = { url: String(url), init };
      return new Response('{"ok":true}', { status: 201, headers: { "content-type": "application/json" } });
    },
    tunnel: async () => ({ url: "http://runner.test", close() {} }) });
  try {
    const response = await links.proxy(phone, "/agent-device/health?verbose=1", {
      method: "GET", headers: new Headers({ authorization: "Bearer proxy-token", cookie: "session=secret" }) });
    assert.equal(relayed?.url, "http://runner.test/agent-device/health?verbose=1");
    const forwarded = new Headers(relayed?.init?.headers);
    assert.equal(forwarded.get("authorization"), "Bearer proxy-token");
    assert.equal(forwarded.get("cookie"), "session=secret", "the caller drops cookies; the link relays what it is given");
    assert.equal(forwarded.get("x-github-token"), null, "the local bridge needs no GitHub credential");
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { ok: true });
  } finally { links.close(phone); }
});

test("the proxy relay refuses paths outside the agent-device prefix", async () => {
  const links = createEmulyLinks({ token: async () => "synthetic", fetch: async () => new Response(null, { status: 403 }),
    tunnel: async () => ({ url: "http://runner.test", close() {} }) });
  try {
    await assert.rejects(links.proxy(phone, "/health", { method: "GET", headers: new Headers() }), /Invalid proxy route/);
    await assert.rejects(links.proxy(phone, "/agent-device/a\nb", { method: "GET", headers: new Headers() }), /Invalid proxy route/);
  } finally { links.close(phone); }
});

test("a stream lease reports its route and can drop a dead bridge for the next start, with the reason on its signal", async () => {
  let opens = 0, closes = 0;
  const links = createEmulyLinks({ token: async () => "synthetic",
    fetch: async () => new Response(null, { status: 403 }),
    tunnel: async () => { opens++; return { url: `http://bridge-${opens}.invalid`, close: () => { closes++; } }; } });
  try {
    const first = await links.stream(phone);
    assert.equal(first.route, "tunnel");
    assert.equal(first.viewers, 1);
    first.drop(); first.release();
    assert.equal(first.signal.aborted, true);
    assert.equal(first.signal.reason, "stream_dropped");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closes, 1);
    // A new stream after the phone starts again must build a fresh bridge.
    const next = await links.stream(phone);
    assert.equal(opens, 2);
    next.release();
  } finally { links.close(phone); }
});

test("forwarded calls reuse GitHub's relay cookie, and a refused cookie falls back to the token once", async () => {
  const seen: { path: string; token: string | null; cookie: string | null }[] = [];
  let cookieValid = true, issued = 0;
  const setCookie = () => ({ "set-cookie": `.Tunnels.Relay.WebForwarding.Cookies=relay-${++issued}; path=/; secure` });
  const links = createEmulyLinks({ token: async () => "synthetic-token",
    tunnel: async () => { throw new Error("No fallback after a successful probe"); },
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      const path = new URL(String(url)).pathname;
      seen.push({ path, token: headers.get("x-github-token"), cookie: headers.get("cookie") });
      if (headers.get("cookie") && !cookieValid) return new Response(null, { status: 302, headers: { location: "https://github.com/login" } });
      if (headers.get("x-github-token")) return Response.json({ ok: true, exit_code: 0 }, { headers: setCookie() });
      return Response.json({ ok: true, exit_code: 0 });
    } });
  try {
    await links.adb(phone, { args: ["shell", "echo", "hi"], timeout_s: 5 });
    assert.deepEqual(seen.map(call => [call.path, call.token, call.cookie]), [
      ["/health", "synthetic-token", null],
      ["/adb", null, ".Tunnels.Relay.WebForwarding.Cookies=relay-1"],
    ], "the probe's cookie replaces the token on the next call");
    cookieValid = false;
    seen.length = 0;
    const response = await links.adb(phone, { args: ["shell", "echo", "hi"], timeout_s: 5 });
    assert.equal(response.status, 200);
    assert.deepEqual(seen.map(call => [call.token, call.cookie]), [
      [null, ".Tunnels.Relay.WebForwarding.Cookies=relay-1"],
      ["synthetic-token", null],
    ], "a refused cookie is never sent to the runner, so one retry with the token is safe");
    cookieValid = true;
    seen.length = 0;
    await links.request(phone, "/ui");
    assert.equal(seen[0].cookie, ".Tunnels.Relay.WebForwarding.Cookies=relay-2", "the new cookie is kept");
    assert.equal(seen[0].token, null);
  } finally { links.close(phone); }
});

test("a cookie renews in the background while calls continue, and an expired one is never sent", async () => {
  let time = 1000, issued = 0;
  const seen: { path: string; token: boolean; cookie: string | null }[] = [], tasks: Promise<unknown>[] = [];
  const links = createEmulyLinks({ token: async () => "synthetic-token", now: () => time, background: task => { tasks.push(task); },
    tunnel: async () => { throw new Error("No fallback after a successful probe"); },
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers), token = headers.has("x-github-token");
      seen.push({ path: new URL(String(url)).pathname, token, cookie: headers.get("cookie")?.split("=")[1] ?? null });
      return Response.json({ ok: true }, { headers: token ? { "set-cookie": `.Tunnels.Relay.WebForwarding.Cookies=c${++issued}; path=/` } : {} });
    } });
  const call = async () => { seen.length = 0; await links.request(phone, "/ui"); await Promise.all(tasks.splice(0)); return seen.map(item => [item.path, item.token, item.cookie]); };
  try {
    assert.deepEqual(await call(), [["/health", true, null], ["/ui", false, "c1"]]);
    time += 9_000;
    assert.deepEqual(await call(), [["/ui", false, "c1"]]);
    time += 6_000;
    assert.deepEqual(await call(), [["/ui", false, "c1"], ["/health", true, null]], "the call does not wait for the renewal");
    time += 20_000;
    assert.deepEqual((await call())[0], ["/ui", false, "c2"], "the first cookie would be too old here");
    time += 60_000;
    assert.deepEqual(await call(), [["/ui", true, null]], "no refused trip with an expired cookie");
  } finally { links.close(phone); }
});

test("agent-device commands reuse the relay cookie, and large uploads stream with the token", async () => {
  const seen: { path: string; token: string | null; cookie: string | null; body: string }[] = [];
  let refuse = false;
  const links = createEmulyLinks({ token: async () => "synthetic-token",
    tunnel: async () => { throw new Error("No fallback after a successful probe"); },
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers), cookie = headers.get("cookie");
      seen.push({ path: new URL(String(url)).pathname, token: headers.get("x-github-token"), cookie,
        body: init?.body ? await new Response(init.body).text() : "" });
      if (cookie && refuse) return new Response(null, { status: 302 });
      return Response.json({ ok: true }, { headers: headers.get("x-github-token") ? { "set-cookie": ".Tunnels.Relay.WebForwarding.Cookies=relay; path=/" } : {} });
    } });
  const send = (body: string, length = String(body.length)) => links.proxy(phone, "/agent-device/rpc", { method: "POST",
    headers: new Headers({ "content-type": "application/json", "content-length": length }), body: new Response(body).body }).then(response => response.text());
  try {
    await send("tap");
    assert.deepEqual(seen.map(call => [call.path, call.token !== null, call.cookie !== null, call.body]),
      [["/health", true, false, ""], ["/agent-device/rpc", false, true, "tap"]]);
    refuse = true; seen.length = 0;
    await send("tap 2");
    assert.deepEqual(seen.map(call => [call.token !== null, call.body]), [[false, "tap 2"], [true, "tap 2"]], "a refused cookie retries once with the same body");
    refuse = false; seen.length = 0;
    await send("big", "64001");
    assert.deepEqual(seen.map(call => [call.token !== null, call.cookie]), [[true, null]], "a large upload streams with the token");
  } finally { links.close(phone); }
});

test("every runner call carries x-phone-secret when a runner key is set, and none otherwise", async () => {
  for (const forwarded of [true, false]) for (const runnerKey of ["k".repeat(64), undefined]) {
    const seen: Record<string, string | null> = {};
    const links = createEmulyLinks({ token: async () => "synthetic", runnerKey: name => { assert.equal(name, "owned-space"); return runnerKey; },
      tunnel: async () => ({ url: "http://127.0.0.1:10009", close() {} }),
      fetch: async (url, init) => {
        const u = new URL(String(url));
        if (u.pathname === "/health" && u.protocol === "https:") return forwarded ? Response.json({ ok: true }) : new Response(null, { status: 403 });
        seen[u.pathname] = new Headers(init?.headers).get("x-phone-secret");
        return Response.json({ ok: true });
      } });
    try {
      await links.request(phone, "/screenshot");
      await links.request(phone, "/tap", { x: 1, y: 1 });
      await links.apps(phone, "/apps", { method: "GET" });
      await links.adb(phone, { args: ["shell", "true"], timeout_s: 5 });
      await links.links(phone, "/links");
      await links.recording(phone, "status");
      await links.recording(phone, "start", { timeline: true });
      await links.recording(phone, "discard", { id: "guarded" });
      assert.ok("/recording/v1/start" in seen && "/recording/v1/discard" in seen);
      assert.ok(!("/recording/start" in seen) && !("/recording/discard" in seen));
      await (await links.proxy(phone, "/agent-device/x", { method: "GET", headers: new Headers() })).arrayBuffer();
      for (const path of ["/screenshot", "/tap", "/apps", "/adb", "/links", "/recording", "/agent-device/x"]) {
        assert.equal(seen[path], runnerKey ?? null, `${path} forwarded=${forwarded}`);
      }
      const stream = await links.stream(phone);
      const relay = await links.relay(phone, [3000]);
      for (const ws of [stream, relay]) assert.equal(ws.headers["x-phone-secret"], runnerKey);
      if (!runnerKey) assert.ok(!("x-phone-secret" in stream.headers));
      stream.release(); relay.release();
    } finally { links.close(phone); }
  }
});
