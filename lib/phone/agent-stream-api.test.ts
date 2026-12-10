import { test } from "node:test";
import assert from "node:assert/strict";
import { createAgentStreamApi, runnerFeedQuery } from "./agent-stream-api.ts";

const READY = { id: "ph_a", state: "running", android_state: "ready", codespace_name: "phone-a", android_started_at: "2026-12-08T10:00:00Z" };
const AGENT = { id: 7, login: "fixture", authKind: "agent" as const, agentKeyId: 3 };

type Setup = { identity?: typeof AGENT | null; stored?: Record<string, unknown>; capabilities?: string[]; fresh?: string[]; direct?: boolean; base?: string };
function setup({ identity = AGENT, stored = READY, capabilities = ["agentStream"], fresh, direct = true, base = "https://emuly.example" }: Setup = {}) {
  const calls: { direct: unknown[]; actions: unknown[]; health: number } = { direct: [], actions: [], health: 0 };
  const api = createAgentStreamApi({
    user: async () => identity,
    phone: async (_userId, id) => stored && id === stored.id ? stored as never : undefined,
    capabilities: { get: async () => { calls.health++; return capabilities; }, forget: () => { capabilities = fresh ?? capabilities; } },
    direct: async input => { calls.direct.push(input); return direct ? { url: "wss://phone-a-8791.app.github.dev/agent?ticket=t" } : undefined; },
    baseUrl: () => base,
    action: call => { calls.actions.push(call); },
  });
  return { api, calls };
}

const post = (body?: unknown, headers: Record<string, string> = {}) => new Request("https://emuly.example/v1/phones/ph_a/stream-ticket", {
  method: "POST", headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
  body: body === undefined ? undefined : JSON.stringify(body) });

test("with no body, a ready phone gets a direct bot feed with control, and the call is logged", async () => {
  const { api, calls } = setup();
  const response = await api.ticket(post(), "ph_a");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { url: "wss://phone-a-8791.app.github.dev/agent?ticket=t", relay: false, expires_in: 30,
    max_seconds: 1800, quality: "bot", control: true, protocol: 1 });
  assert.deepEqual(calls.direct, [{ codespaceName: "phone-a", phoneId: "ph_a", userId: 7, keyId: 3, quality: "bot", control: true, boot: READY.android_started_at }]);
  assert.equal(calls.actions.length, 1);
});

test("when the direct port is not available, the reply is the relay URL with bearer auth", async () => {
  const { api } = setup({ direct: false });
  const response = await api.ticket(post({ quality: "saver", control: false }), "ph_a");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { url: "wss://emuly.example/v1/phones/ph_a/stream?quality=saver&control=0", relay: true,
    auth: "bearer", max_seconds: 280, quality: "saver", control: false, protocol: 1 });
});

test("the route refuses: no key 401, a cookie session 403, bad body 400, unknown phone 404, not ready 409, old runner 503", async () => {
  assert.equal((await setup({ identity: null }).api.ticket(post(), "ph_a")).status, 401);
  const session = { ...AGENT, authKind: "session" as const };
  const cookie = await setup({ identity: session as never }).api.ticket(post(), "ph_a");
  assert.equal(cookie.status, 403);
  assert.equal((await cookie.json()).error, "forbidden");
  const quality = await setup().api.ticket(post({ quality: "native" }), "ph_a");
  assert.equal(quality.status, 400);
  assert.equal((await quality.json()).field, "quality");
  assert.equal((await setup().api.ticket(post({ control: "yes" }), "ph_a")).status, 400);
  assert.equal((await setup().api.ticket(post({ fps: 60 }), "ph_a")).status, 400);
  assert.equal((await setup().api.ticket(post(), "ph_other")).status, 404);
  const booting = await setup({ stored: { ...READY, android_state: "booting" } }).api.ticket(post(), "ph_a");
  assert.equal(booting.status, 409);
  assert.equal((await booting.json()).error, "phone_not_ready");
  const old = await setup({ capabilities: ["directStream"] }).api.ticket(post(), "ph_a");
  assert.equal(old.status, 503);
  assert.equal((await old.json()).error, "runner_update_required");
});

test("a cached answer from before a runner update is asked again once; a current runner costs one read", async () => {
  const updated = setup({ capabilities: ["directStream"], fresh: ["directStream", "agentStream"] });
  assert.equal((await updated.api.ticket(post(), "ph_a")).status, 200);
  assert.equal(updated.calls.health, 2);
  const current = setup();
  await current.api.ticket(post(), "ph_a");
  assert.equal(current.calls.health, 1);
});

test("relay URLs follow the server scheme, and the relay query falls back to safe defaults", async () => {
  const { api } = setup({ direct: false, base: "http://localhost:4321" });
  assert.equal((await (await api.ticket(post({ quality: "bot", control: true }), "ph_a")).json()).url,
    "ws://localhost:4321/v1/phones/ph_a/stream?quality=bot");
  assert.equal(runnerFeedQuery(new URLSearchParams("quality=native&control=0")).toString(), "quality=bot&control=0");
  assert.equal(runnerFeedQuery(new URLSearchParams("quality=auto")).toString(), "quality=auto");
});

test("a missing body, or a JSON content type with an empty body, means the defaults", async () => {
  const { api } = setup();
  const request = new Request("https://emuly.example/v1/phones/ph_a/stream-ticket", { method: "POST", headers: { "content-type": "application/json" } });
  const response = await api.ticket(request, "ph_a");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).quality, "bot");
});
