import { test } from "node:test";
import assert from "node:assert/strict";
import { createPhoneAgentApi, waitResult } from "./phone-agent-api.ts";
import { PhoneInputError } from "./phone-mutations.ts";
import { RunnerTimeoutError } from "./runner-errors.ts";
import { AGENT_DEVICE_UNAVAILABLE } from "./agent-device.ts";
import { GitHubError } from "../github/github.ts";

const stored = { id: "phone-quiet-falcon", name: "Quiet Falcon", state: "running", android_state: "ready", idle_timeout_min: 240 };

function fixture(overrides: Partial<Parameters<typeof createPhoneAgentApi>[0]> = {}) {
  const calls: string[] = [];
  const api = createPhoneAgentApi({
    user: async () => ({ id: 7, authKind: "session" }),
    phones: async userId => { calls.push(`phones:${userId}`); return [stored]; },
    phone: async (userId, id) => { calls.push(`phone:${userId}:${id}`); return id === stored.id ? stored : undefined; },
    service: {
      start: async (userId, id) => { calls.push(`start:${userId}:${id}`); return id; },
      stop: async (userId, id) => { calls.push(`stop:${userId}:${id}`); return id; },
    },
    adb: async (userId, id) => { calls.push(`adb:${userId}:${id}`); return Response.json({ exit_code: 0, stdout: "", stderr: "" }); },
    agentDevice: async (userId, id) => { calls.push(`agent:${userId}:${id}`); return { ready: true, token: "proxy-token", version: "0.21.36" }; },
    baseUrl: () => "https://emuly.test/",
    ...overrides,
  });
  return { api, calls };
}

const get = (path = "/v1/phones") => new Request(`https://emuly.test${path}`);
const post = (path: string, body?: unknown, headers: Record<string, string> = {}) => new Request(`https://emuly.test${path}`, {
  method: "POST", headers: { "content-type": "application/json", ...headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
test("screen input requires an owner, a ready phone and integer coordinates", async () => {
  const calls: unknown[] = [];
  const { api } = fixture({
    user: async () => ({ id: 7, authKind: "agent" }),
    input: async (...args) => { calls.push(args); return Response.json({ ok: true }); },
  });
  const tap = { type: "tap", x: 5, y: 8 };
  const send = (data: unknown, id = stored.id) => api.input(post("/input", data), id);
  assert.equal((await fixture({ user: async () => null }).api.input(post("/input", tap), stored.id)).status, 401);
  assert.equal((await send(tap, "other")).status, 404);
  const stopped = fixture({ user: async () => ({ id: 7, authKind: "agent" }), phone: async () => ({ ...stored, state: "stopped" }),
    input: async () => assert.fail("must not forward to a stopped phone") });
  assert.equal((await stopped.api.input(post("/input", tap), stored.id)).status, 409);
  assert.equal((await api.input(post("/input", tap, { origin: "https://other.test" }), stored.id)).status, 403);
  assert.equal((await send({ ...tap, x: 1.5 })).status, 400);
  assert.equal((await send({ type: "swipe", ms: -1 })).status, 400);
  assert.equal((await send(tap)).status, 200);
  const swipe = { x1: 1, y1: 2, x2: 3, y2: 4, ms: 250 };
  assert.equal((await send({ type: "swipe", ...swipe })).status, 200);
  assert.deepEqual(calls, [[7, stored.id, "/tap", { x: 5, y: 8 }], [7, stored.id, "/swipe", swipe]]);
});

const multipart = (path: string, args: unknown, files: { name: string; body: string }[] = [],
  extra: Record<string, string> = {}) => {
  const form = new FormData();
  form.set("args", JSON.stringify(args));
  for (const [index, file] of files.entries()) form.set(`file${index}`, new File([file.body], file.name));
  return new Request(`https://emuly.test${path}`, { method: "POST", body: form, headers: { origin: "https://emuly.test", ...extra } });
};

test("phone list and read require authentication, scope to the caller and build browser links", async () => {
  let signedIn = false;
  const { api, calls } = fixture({ user: async () => signedIn ? { id: 7, authKind: "session" } : null });
  assert.equal((await api.list()).status, 401);
  signedIn = true;

  const list = await api.list();
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await list.json(), { phones: [{
    id: stored.id, name: stored.name, state: "running", android_state: "ready", idle_timeout_min: 240, idle_stop_at: null, device_preset: "generic", play_store: false, android_version: 16, location: null,
    boot: { stage: "ready", elapsed_s: null, stage_elapsed_s: null, ready_at: null },
    browser_url: `https://emuly.test/app/phones/${stored.id}`,
  }] });

  const one = await api.read(get(`/v1/phones/${stored.id}`), stored.id);
  assert.equal(one.status, 200);
  assert.equal((await one.json()).browser_url, `https://emuly.test/app/phones/${stored.id}`);
  assert.equal((await api.read(get("/v1/phones/phone-other"), "phone-other")).status, 404);
  assert.deepEqual(calls, [`phones:7`, `phone:7:${stored.id}`, "phone:7:phone-other"]);
});

test("a stop answers before Android saves, and wait_for holds a read until the phone stops", async () => {
  const phoneState = { ...stored };
  const { api, calls } = fixture({
    waitStepMs: 5,
    phone: async (_userId, id) => id === stored.id ? phoneState : undefined,
    service: {
      start: async (_u, id) => id,
      stop: async () => { throw new Error("the detached stop must be used"); },
      requestStop: async (userId, id) => { calls.push(`requestStop:${userId}:${id}`); return id; },
    },
  });
  const accepted = await api.stop(post(`/v1/phones/${stored.id}/stop`, undefined, { origin: "https://emuly.test" }), stored.id);
  assert.equal(accepted.status, 202);
  assert.deepEqual(calls, [`requestStop:7:${stored.id}`]);

  setTimeout(() => { phoneState.state = "stopped"; phoneState.android_state = "idle"; }, 30);
  const waited = await (await api.read(get(`/v1/phones/${stored.id}?wait_for=stopped&timeout_s=5`), stored.id)).json();
  assert.equal(waited.state, "stopped");
  assert.deepEqual(waited.wait, { for: "stopped", done: true, failed: false, timed_out: false });

  // A wait for ready ends at once when the phone is stopped: it cannot become ready by itself.
  const failed = await (await api.read(get(`/v1/phones/${stored.id}?wait_for=ready&timeout_s=5`), stored.id)).json();
  assert.deepEqual(failed.wait, { for: "ready", done: false, failed: true, timed_out: false });
  assert.equal((await api.read(get(`/v1/phones/${stored.id}?wait_for=gone`), stored.id)).status, 400);
  assert.equal((await api.read(get(`/v1/phones/${stored.id}?wait_for=stopped&timeout_s=999`), stored.id)).status, 400);
});

test("a wait_for read holds at most the hold time, then says when to call again", async () => {
  const { api } = fixture({ waitStepMs: 5, waitHoldS: 0.05 });
  const started = Date.now();
  const reply = await api.read(get(`/v1/phones/${stored.id}?wait_for=stopped&timeout_s=120`), stored.id);
  assert.ok(Date.now() - started < 2_000);
  assert.equal(reply.headers.get("retry-after"), "5");
  const body = await reply.json();
  assert.equal(body.done, false);
  assert.deepEqual(body.wait, { for: "stopped", done: false, failed: false, timed_out: true, retry_after: 5 });
});

test("start and stop answer 202 with a wait link; the Origin guard lets an agent key in and keeps a cookie out", async () => {
  let current: typeof stored = { ...stored, state: "stopped", android_state: "idle" };
  const { api, calls } = fixture({ user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }), phone: async () => current });
  const started = await api.start(post(`/v1/phones/${stored.id}/start`), stored.id);
  assert.equal(started.status, 202);
  const startBody = await started.json();
  assert.equal(startBody.status, "starting");
  assert.equal(startBody.wait, `/v1/phones/${stored.id}?wait_for=ready&timeout_s=60`);
  assert.deepEqual(calls, [`start:7:${stored.id}`]);
  current = stored;

  const stopped = await api.stop(post(`/v1/phones/${stored.id}/stop`, undefined, { origin: "https://emuly.test" }), stored.id);
  assert.equal(stopped.status, 202);
  const stopBody = await stopped.json();
  assert.equal(stopBody.status, "stopping");
  assert.equal(stopBody.wait, `/v1/phones/${stored.id}?wait_for=stopped&timeout_s=60`);

  const cookie = fixture({ user: async () => ({ id: 7, authKind: "session" }) });
  assert.equal((await cookie.api.start(post(`/v1/phones/${stored.id}/start`), stored.id)).status, 403);
  assert.deepEqual(cookie.calls, [], "a cookie request without Origin never reaches the service");
});

test("start or stop at the target stage answers 200 and calls no service", async () => {
  const { api, calls } = fixture({ phone: async () => stored });
  const ready = await api.start(post(`/v1/phones/${stored.id}/start`, undefined, { origin: "https://emuly.test" }), stored.id);
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).status, "ready");
  const idle = fixture({ phone: async () => ({ ...stored, state: "stopped", android_state: "idle" }) });
  const stopped = await idle.api.stop(post(`/v1/phones/${stored.id}/stop`, undefined, { origin: "https://emuly.test" }), stored.id);
  assert.equal(stopped.status, 200);
  assert.deepEqual(await stopped.json(), { id: stored.id, status: "stopped", wait: `/v1/phones/${stored.id}?wait_for=stopped&timeout_s=60`,
    message: "The phone is already stopped. Nothing changed." });
  assert.deepEqual([...calls, ...idle.calls].filter(call => /^(start|stop):/.test(call)), []);
});

test("lifecycle errors keep the existing status mapping", async () => {
  const { api } = fixture({ phone: async () => ({ ...stored, state: "stopped", android_state: "idle" }), service: {
    start: async () => { throw new PhoneInputError("Keep it is in progress."); },
    stop: async () => { throw new Error("tunnel closed"); },
  } });
  assert.equal((await api.start(post(`/v1/phones/${stored.id}/start`, undefined, { origin: "https://emuly.test" }), stored.id)).status, 400);
  assert.equal((await fixture({ service: { start: async (_u, id) => id, stop: async () => { throw new Error("tunnel closed"); } } })
    .api.stop(post(`/v1/phones/${stored.id}/stop`, undefined, { origin: "https://emuly.test" }), stored.id)).status, 502);
});

test("adb requires a ready phone and the same Origin rule as the other routes", async () => {
  const { api, calls } = fixture();
  const stoppedCalls: string[] = [];
  const stopped = fixture({ phone: async (userId, id) => {
    stoppedCalls.push(`phone:${userId}:${id}`);
    return { ...stored, state: "stopped", android_state: "idle" };
  } });
  const response = await stopped.api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["shell", "input", "tap", "1", "2"] }, {
    origin: "https://emuly.test" }), stored.id);
  assert.equal(response.status, 409);
  const notReady = await response.json();
  assert.match(notReady.hint, /Start it/);
  assert.deepEqual([notReady.fix.method, notReady.fix.path], ["POST", "/v1/phones/phone-quiet-falcon/start"]);
  assert.match(notReady.fix.then.path, /wait_for=ready/);
  assert.deepEqual(stoppedCalls, [`phone:7:${stored.id}`]);

  const cookie = await api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["shell", "input", "tap", "1", "2"] }), stored.id);
  assert.equal(cookie.status, 403);
  assert.deepEqual(calls, [], "cookie requests without Origin never reach the phone or runner");

  const agent = fixture({ user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }) });
  const run = await agent.api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["shell", "input", "tap", "1", "2"], timeout_s: 15 }), stored.id);
  assert.equal(run.status, 200);
  assert.deepEqual(await run.json(), { exit_code: 0, stdout: "", stderr: "" });
  assert.deepEqual(agent.calls, [`phone:7:${stored.id}`, `adb:7:${stored.id}`]);
});

test("agent-device returns the proxy URL only for the owner's running, ready phone", async () => {
  const { api, calls } = fixture({ user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }) });
  const response = await api.agentDevice(get(`/v1/phones/${stored.id}/agent-device`), stored.id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    base_url: `https://emuly.test/v1/phones/${stored.id}/agent-device-proxy/agent-device`,
    token: "proxy-token", version: "0.21.36", session: `emuly-${stored.id}`,
  });
  assert.deepEqual(calls, [`phone:7:${stored.id}`, `agent:7:${stored.id}`]);

  const anonymous = fixture({ user: async () => null });
  assert.equal((await anonymous.api.agentDevice(get(`/v1/phones/${stored.id}/agent-device`), stored.id)).status, 401);
  assert.deepEqual(anonymous.calls, [], "authentication comes before any phone lookup");

  const cookie = fixture({ user: async () => ({ id: 7, authKind: "session" }) });
  assert.equal((await cookie.api.agentDevice(get(`/v1/phones/${stored.id}/agent-device`), stored.id)).status, 403);
  assert.deepEqual(cookie.calls, [], "an origin-less cookie request is cross-site");
});

test("agent-device hides every unavailable reason behind one 404", async () => {
  const expected = AGENT_DEVICE_UNAVAILABLE;
  const agent = async () => ({ id: 7, authKind: "agent" as const, agentKeyId: 42 });
  const stopped = fixture({ user: agent, phone: async () => ({ ...stored, state: "stopped", android_state: "idle" }) });
  const waiting = fixture({ user: agent, agentDevice: async () => ({ ready: false, token: "proxy-token" }) });
  const failed = fixture({ user: agent, agentDevice: async () => { throw new Error("runner route missing"); } });
  const notOwner = fixture({ user: agent, phone: async () => undefined });
  for (const { api } of [stopped, waiting, failed, notOwner]) {
    const response = await api.agentDevice(get(`/v1/phones/${stored.id}/agent-device`), stored.id);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), expected);
  }
});

test("adb validates args before the runner and returns raw PNG for screenshots", async () => {
  const runnerCalls: { args: string[]; timeout_s: number; binary?: boolean }[] = [];
  const logCalls: { args: string[]; exitCode: number; agentKeyId?: number }[] = [];
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const { api } = fixture({
    user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }),
    adb: async (_userId, _id, input) => {
      runnerCalls.push(input);
      return input.binary ? new Response(png, { headers: { "content-type": "image/png" } })
        : Response.json({ exit_code: 1, stdout: "", stderr: "no device" });
    },
    log: call => { logCalls.push({ args: call.args, exitCode: call.exitCode, agentKeyId: call.agentKeyId }); },
  });

  const invalid = await api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["-s", "other", "shell", "id"] }, {
    origin: "https://emuly.test" }), stored.id);
  assert.equal(invalid.status, 400);
  assert.deepEqual(runnerCalls, [], "invalid args never reach the runner");

  const shot = await api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["exec-out", "screencap", "-p"] }, {
    origin: "https://emuly.test" }), stored.id);
  assert.equal(shot.status, 200);
  assert.equal(shot.headers.get("content-type"), "image/png");
  assert.deepEqual(new Uint8Array(await shot.arrayBuffer()), png);
  assert.deepEqual(runnerCalls[0], { args: ["exec-out", "screencap", "-p"], timeout_s: 30, binary: true });
  assert.deepEqual(logCalls[0], { args: ["exec-out", "screencap", "-p"], exitCode: 0, agentKeyId: 42 });

  const failure = await api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["shell", "id"], timeout_s: 5 }, {
    origin: "https://emuly.test" }), stored.id);
  assert.equal(failure.status, 200);
  assert.deepEqual(await failure.json(), { exit_code: 1, stdout: "", stderr: "no device" });
  assert.deepEqual(runnerCalls[1], { args: ["shell", "id"], timeout_s: 5, binary: false });
  assert.deepEqual(logCalls[1], { args: ["shell", "id"], exitCode: 1, agentKeyId: 42 });
});

test("multipart adb passes uploaded bytes and rejects missing or unreferenced files", async () => {
  const runnerCalls: { args: string[]; timeout_s: number; binary?: boolean; files?: { name: string; bytes: Uint8Array }[] }[] = [];
  const { api } = fixture({
    user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }),
    adb: async (_userId, _id, input) => {
      runnerCalls.push(input);
      return Response.json({ exit_code: 0, stdout: "Success", stderr: "" });
    },
  });
  const installed = await api.adb(multipart(`/v1/phones/${stored.id}/adb`,
    ["install", "-r", "@file0"], [{ name: "app.apk", body: "apk-bytes" }]), stored.id);
  assert.equal(installed.status, 200);
  assert.equal(runnerCalls[0]?.args[0], "install");
  assert.equal(runnerCalls[0]?.files?.length, 1);
  assert.equal(runnerCalls[0]?.files?.[0]?.name, "app.apk");
  assert.equal(Buffer.from(runnerCalls[0]!.files![0]!.bytes).toString(), "apk-bytes");
  assert.equal(runnerCalls[0]?.timeout_s, 30);

  const missing = await api.adb(multipart(`/v1/phones/${stored.id}/adb`, ["install", "-r", "@file0"]), stored.id);
  assert.equal(missing.status, 400);
  assert.match((await missing.json()).message, /not uploaded/);

  const unreferenced = await api.adb(multipart(`/v1/phones/${stored.id}/adb`, ["install", "-r", "@file0"],
    [{ name: "a.apk", body: "a" }, { name: "b.apk", body: "b" }]), stored.id);
  assert.equal(unreferenced.status, 400);
  assert.match((await unreferenced.json()).message, /file1 is not referenced/);
  assert.equal(runnerCalls.length, 1, "invalid multipart never reaches the runner");
});

test("pull and bugreport relay the runner's bytes and filename", async () => {
  const { api } = fixture({
    user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }),
    adb: async (_userId, _id, input) => new Response(new Uint8Array([1, 2, 3]), {
      headers: { "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${input.args[0] === "pull" ? "x.png" : "bugreport.zip"}"` },
    }),
  });
  const pulled = await api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["pull", "/sdcard/x.png"] }, {
    origin: "https://emuly.test" }), stored.id);
  assert.equal(pulled.status, 200);
  assert.equal(pulled.headers.get("content-type"), "application/octet-stream");
  assert.equal(pulled.headers.get("content-disposition"), 'attachment; filename="x.png"');
  assert.deepEqual(new Uint8Array(await pulled.arrayBuffer()), new Uint8Array([1, 2, 3]));

  const bug = await api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["bugreport"], timeout_s: 300 }, {
    origin: "https://emuly.test" }), stored.id);
  assert.equal(bug.status, 200);
  assert.equal(bug.headers.get("content-disposition"), 'attachment; filename="bugreport.zip"');
});

test("a large bugreport streams through instead of waiting for the whole file", async () => {
  let pulls = 0;
  const chunk = new Uint8Array(1024 * 1024);
  const { api } = fixture({
    user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }),
    adb: async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { pulls++; if (pulls > 20) controller.close(); else controller.enqueue(chunk); },
    }), { headers: { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="bugreport.zip"' } }),
  });
  const bug = await api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["bugreport"], timeout_s: 300 }, {
    origin: "https://emuly.test" }), stored.id);
  assert.equal(bug.status, 200);
  assert.ok(pulls < 5, "the reply starts before the 20 MB file is read");
  assert.equal((await bug.arrayBuffer()).byteLength, 20 * 1024 * 1024);
});

test("the phone list carries a skill update hint only when the skill is not current", async () => {
  const { api } = fixture({ skillUpdate: request => request?.headers.get("x-emuly-skill") === "abcdefabcdef" ? null : { latest: "abcdefabcdef" } });
  const current = await (await api.list(new Request("https://emuly.test/v1/phones", { headers: { "X-Emuly-Skill": "abcdefabcdef" } }))).json();
  assert.equal(current.skill_update, undefined);
  const old = await (await api.list(new Request("https://emuly.test/v1/phones"))).json();
  assert.deepEqual(old.skill_update, { latest: "abcdefabcdef" });
  assert.equal(old.phones.length, 1);
});

test("the phone list carries the network hint only when the user's browser saw a blocked network", async () => {
  const hint = { code: "direct_port_blocked", message: "m", fix: [], sources: [] };
  const none = await (await fixture({ networkHint: async () => null }).api.list(new Request("https://emuly.test/v1/phones"))).json();
  assert.equal(none.network_hint, undefined);
  const blocked = await (await fixture({ networkHint: async () => hint }).api.list(new Request("https://emuly.test/v1/phones"))).json();
  assert.deepEqual(blocked.network_hint, hint);
  // A failed lookup never breaks the list.
  const broken = await fixture({ networkHint: async () => { throw new Error("db"); } }).api.list(new Request("https://emuly.test/v1/phones"));
  assert.equal(broken.status, 200);
});

test("a runner error that names no cause keeps the route's own message, for old and new error codes", async () => {
  for (const errorCode of [1, "ENOENT", "runner_error"]) {
    const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent", agentKeyId: 1 }),
      recording: async () => Response.json({ error: "Phone operation failed.", errorCode }, { status: 500 }) });
    const body = await (await api.recording(post(`/v1/phones/${stored.id}/recording/start`), stored.id, "start")).json();
    assert.deepEqual([body.error, body.message], ["recording_failed", "The recording request failed. Retry."], String(errorCode));
  }
});

test("recording routes check the method, pass only known options and stream the MP4", async () => {
  const sent: unknown[] = [];
  const { api } = fixture({
    user: async () => ({ id: 7, authKind: "agent" }),
    recording: async (_userId, _id, action, body) => {
      sent.push([action, body]);
      if (action === "file") return new Response(new Uint8Array([0, 0, 0, 24]), { headers: { "content-type": "video/mp4", "content-length": "4", "content-disposition": 'attachment; filename="a.mp4"' } });
      if (action === "stop") return Response.json({ error: "No recording exists. Start one first.", errorCode: "no_recording" }, { status: 404 });
      return Response.json({ state: "recording", id: "r1" });
    },
  });
  const path = `/v1/phones/${stored.id}/recording`;
  const started = await api.recording(post(`${path}/start`, { quality: "saver", max_s: 60, path: "/etc/passwd" }), stored.id, "start");
  assert.equal(started.status, 200);
  assert.deepEqual(sent[0], ["start", { quality: "saver", max_s: 60 }]);
  assert.equal((await api.recording(post(`${path}/start`), stored.id, "start")).status, 200);
  assert.deepEqual(sent[1], ["start", {}]);

  const wrong = await api.recording(get(`${path}/start`), stored.id, "start");
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("allow"), "POST");
  assert.equal((await api.recording(get(`${path}/constructor`), stored.id, "constructor")).status, 404);

  const missing = await api.recording(post(`${path}/stop`), stored.id, "stop");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, "no_recording");

  const file = await api.recording(get(`${path}/file`), stored.id, "file");
  assert.equal(file.headers.get("content-type"), "video/mp4");
  assert.equal(file.headers.get("content-disposition"), 'attachment; filename="a.mp4"');
  assert.deepEqual(Array.from(new Uint8Array(await file.arrayBuffer())), [0, 0, 0, 24]);
});

test("recording mark passes only the text, and notes?format=vtt returns WebVTT", async () => {
  const sent: unknown[] = [];
  const { api } = fixture({
    user: async () => ({ id: 7, authKind: "agent" }),
    recording: async (_userId, _id, action, body) => {
      sent.push([action, body]);
      if (action === "notes") return Response.json({ state: "done", video_start_at: "2026-11-21T00:00:00.000Z", duration_ms: 3000,
        notes: [{ t_s: 1, text: "Tap Submit" }] });
      return Response.json({ t_s: 1, text: "Tap Submit" });
    },
  });
  const path = `/v1/phones/${stored.id}/recording`;
  assert.equal((await api.recording(post(`${path}/mark`, { text: "Tap Submit", t_s: 99 }), stored.id, "mark")).status, 200);
  assert.deepEqual(sent[0], ["mark", { text: "Tap Submit" }]);
  assert.equal((await api.recording(get(`${path}/mark`), stored.id, "mark")).status, 405);
  const json = await api.recording(get(`${path}/notes`), stored.id, "notes");
  assert.deepEqual((await json.json()).notes, [{ t_s: 1, text: "Tap Submit" }]);
  const vtt = await api.recording(get(`${path}/notes?format=vtt`), stored.id, "notes");
  assert.equal(vtt.headers.get("content-type"), "text/vtt; charset=utf-8");
  assert.equal(await vtt.text(), "WEBVTT\n\n1\n00:00:01.000 --> 00:00:03.000\nTap Submit\n");
});

test("recording asks for a runner update when the runner has no recording routes", async () => {
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    recording: async () => Response.json({ error: "not found" }, { status: 404 }) });
  const response = await api.recording(get(`/v1/phones/${stored.id}/recording/status`), stored.id, "status");
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "runner_update_required");
});

test("recording start needs Android ready", async () => {
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    phone: async () => ({ ...stored, android_state: "booting" }), recording: async () => Response.json({}) });
  const response = await api.recording(post(`/v1/phones/${stored.id}/recording/start`), stored.id, "start");
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "phone_not_ready");
});

test("multipart adb over 4 MB answers JSON that names the limit and the upload route", async () => {
  const { api } = fixture();
  const big = multipart(`/v1/phones/${stored.id}/adb`, ["push", "@file0", "/sdcard/x"], [{ name: "x", body: "a".repeat(4 * 1024 * 1024 + 1) }]);
  const response = await api.adb(big, stored.id);
  assert.equal(response.status, 413);
  const body = await response.json();
  assert.equal(body.error, "upload_too_large");
  assert.equal(body.limit_bytes, 4 * 1024 * 1024);
  assert.match(body.message, /adb\/upload/);
});

test("adb/upload checks the files and args, then returns a direct PUT with the ticket", async () => {
  const tickets: unknown[] = [];
  const { api } = fixture({ uploadTicket: async (userId, id, input) => { tickets.push({ userId, id, input });
    return { url: "https://space-8791.app.github.dev/adb", ticket: "t.sig", exp: 1_800_000_060_000 }; } });
  const path = `/v1/phones/${stored.id}/adb/upload`;
  const up = (body: unknown) => post(path, body, { origin: "https://emuly.test" });
  const file = { name: "a.apk", size: 16 * 1024 * 1024, sha256: "c".repeat(64) };
  const ok = await api.adbUpload(up({ args: ["install", "-r", "@file0"], files: [file] }), stored.id);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.url, "https://space-8791.app.github.dev/adb");
  assert.equal(body.method, "PUT");
  assert.equal(body.headers.Authorization, "Emuly-Ticket t.sig");
  assert.deepEqual(tickets, [{ userId: 7, id: stored.id, input: { args: ["install", "-r", "@file0"], timeout_s: 30, files: [file] } }]);

  assert.equal((await api.adbUpload(up({ args: ["shell", "ls"], files: [file] }), stored.id)).status, 400);
  assert.equal((await api.adbUpload(up({ args: ["install", "@file0"], files: [{ ...file, sha256: "x" }] }), stored.id)).status, 400);
  const huge = await api.adbUpload(up({ args: ["install", "@file0"], files: [{ ...file, size: 1024 * 1024 * 1024 + 1 }] }), stored.id);
  assert.equal(huge.status, 413);
  // Over 16 MiB GitHub's proxy refuses the PUT, so no ticket: the answer names the route that works.
  const big = await api.adbUpload(up({ args: ["install", "@file0"], files: [{ ...file, size: 16 * 1024 * 1024 + 1 }] }), stored.id);
  assert.equal(big.status, 413);
  const bigBody = await big.json();
  assert.equal(bigBody.error, "upload_too_large");
  assert.deepEqual(bigBody.fix, { method: "POST", path: `/v1/phones/${stored.id}/app-installs?direct=1` });
  const bigPush = await (await api.adbUpload(up({ args: ["push", "@file0", "/sdcard/x"], files: [{ ...file, size: 16 * 1024 * 1024 + 1 }] }), stored.id)).json();
  assert.match(bigPush.message, /file-fetches/);
  assert.equal(bigPush.fix, undefined);
  assert.equal((await api.adbUpload(up({ args: ["install", "@file0"], files: [file] }), "phone-other")).status, 404);
  assert.equal(tickets.length, 1);

  const off = fixture().api;
  const unavailable = await off.adbUpload(up({ args: ["install", "@file0"], files: [file] }), stored.id);
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).error, "direct_upload_unavailable");
});

test("recording grid passes the grid options, keeps the X-Grid headers and accepts file?format=grid", async () => {
  const sent: unknown[] = [];
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    recording: async (_userId, _id, action, body) => {
      sent.push([action, body]);
      return new Response(new Uint8Array([0xff, 0xd8]), { headers: { "content-type": "image/jpeg", "x-grid-pages": "2", "x-other": "no" } });
    } });
  const path = `/v1/phones/${stored.id}/recording`;
  const grid = await api.recording(get(`${path}/grid?fps=0.5&page=1&evil=1`), stored.id, "grid");
  assert.equal(grid.headers.get("content-type"), "image/jpeg");
  assert.equal(grid.headers.get("x-grid-pages"), "2");
  assert.equal(grid.headers.get("x-other"), null);
  assert.deepEqual(sent[0], ["grid", { fps: "0.5", page: "1" }]);
  assert.equal((await api.recording(get(`${path}/file?format=grid`), stored.id, "file")).status, 200);
  assert.deepEqual(sent[1], ["grid", {}]);
  assert.equal((await api.recording(get(`${path}/grid?fps=abc`), stored.id, "grid")).status, 400);
});

test("screenshot checks scale and says which scale came back", async () => {
  const scales: unknown[] = [];
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    screenshot: async (_userId, _id, scale) => {
      scales.push(scale);
      return new Response(png, { headers: { "content-type": "image/png", ...(scale ? { "x-screenshot-scale": String(scale) } : {}) } });
    } });
  const path = `/v1/phones/${stored.id}/screenshot`;
  const small = await api.screenshot(get(`${path}?scale=0.5`), stored.id);
  assert.equal(small.headers.get("content-type"), "image/png");
  assert.equal(small.headers.get("x-screenshot-scale"), "0.5");
  const full = await api.screenshot(get(path), stored.id);
  assert.equal(full.headers.get("x-screenshot-scale"), "1");
  assert.deepEqual(scales, [0.5, undefined]);
  assert.equal((await api.screenshot(get(`${path}?scale=3`), stored.id)).status, 400);
});

test("screenshot sends WebP only on request, and says PNG when an older runner ignores the format", async () => {
  const formats: unknown[] = [], commands: string[] = [];
  let runnerHasWebp = true;
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }),
    action: async entry => { commands.push(entry.command); },
    screenshot: async (_userId, _id, _scale, _codespace, format) => {
      formats.push(format);
      return new Response(new Uint8Array([1]), { headers: { "content-type": format && runnerHasWebp ? "image/webp" : "image/png" } });
    } });
  const path = `/v1/phones/${stored.id}/screenshot`;
  const type = async (query: string) => (await api.screenshot(get(`${path}${query}`), stored.id)).headers.get("content-type");
  assert.equal(await type(""), "image/png");
  assert.equal(await type("?format=png"), "image/png");
  assert.equal(await type("?scale=0.5&format=webp"), "image/webp");
  runnerHasWebp = false;
  assert.equal(await type("?format=webp"), "image/png");
  assert.deepEqual(formats, [undefined, undefined, "webp", "webp"]);
  assert.deepEqual(commands, ["GET screenshot", "GET screenshot", "GET screenshot?scale=0.5&format=webp", "GET screenshot?format=webp"]);
  const bad = await api.screenshot(get(`${path}?format=jpeg`), stored.id);
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).field, "format");
});

test("ui passes all=1, keeps the runner's hint, and asks an old runner to update", async () => {
  const calls: boolean[] = [];
  let reply = Response.json({ package: "com.example", count: 1, nodes: [{ text: "OK", tap: [1, 2] }] });
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    ui: async (_userId, _id, all) => { calls.push(all); return reply; } });
  const path = `/v1/phones/${stored.id}/ui`;
  assert.equal((await (await api.ui(get(`${path}?all=1`), stored.id)).json()).package, "com.example");
  assert.deepEqual(calls, [true]);
  assert.equal((await api.ui(get(`${path}?all=yes`), stored.id)).status, 400);
  reply = Response.json({ error: "uiautomator found no window. Wait 1 s and retry.", errorCode: "ui_unavailable" }, { status: 503 });
  const busy = await api.ui(get(path), stored.id);
  assert.equal(busy.status, 503);
  const transient = await busy.json();
  assert.match(transient.message, /no window/);
  assert.equal(transient.retry_after, 1);
  assert.equal(transient.max_retries, 1);
  reply = Response.json({ errorCode: "ui_unavailable", reason: "busy", owner: "agent-device",
    timings: { runner_ms: 90, queue_ms: 20, unwanted: "ignore" } }, { status: 503 });
  const conflict = await (await api.ui(get(path), stored.id)).json();
  assert.equal(conflict.max_retries, 0);
  assert.equal(conflict.retry_after, undefined);
  assert.match(conflict.message, /agent-device close/);
  assert.equal(conflict.fix.path, `/v1/phones/${stored.id}/screenshot`);
  assert.equal(conflict.timings.extraction_ms, 70);
  assert.equal(conflict.timings.unwanted, undefined);
  reply = Response.json({ error: "not found" }, { status: 404 });
  assert.equal((await (await api.ui(get(path), stored.id)).json()).error, "runner_update_required");
});

test("UI transport failures report the stage, elapsed time and safe next action", async () => {
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    ui: async (_userId, _id, _all, _name, read) => {
      read!.connecting = Date.now();
      throw new RunnerTimeoutError("connection timed out");
    } });
  const response = await api.ui(get(`/v1/phones/${stored.id}/ui`), stored.id);
  assert.equal(response.status, 504);
  const body = await response.json();
  assert.equal(body.stage, "connection");
  assert.ok(body.timings.total_ms >= body.timings.connection_ms);
  assert.equal(body.max_retries, 1);
  assert.match(body.next_action, /Discard previous tap targets/);
});

test("a screenshot that times out says timeout and when to retry", async () => {
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    screenshot: async () => { throw new RunnerTimeoutError("The phone did not answer /screenshot in time."); } });
  const response = await api.screenshot(get(`/v1/phones/${stored.id}/screenshot?scale=0.5`), stored.id);
  assert.equal(response.status, 504);
  assert.equal(response.headers.get("retry-after"), "5");
  const body = await response.json() as { error: string; retry_after: number; message: string };
  assert.equal(body.error, "timeout");
  assert.equal(body.retry_after, 5);
  assert.match(body.message, /Retry in 5 s\./);
});

test("an adb error says whether the command ran, and the Idempotency-Key reaches the runner", async () => {
  const keys: unknown[] = [];
  let reply: () => Response | Promise<Response> = () => Response.json({ exit_code: 0, stdout: "", stderr: "" });
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    adb: async (_userId, _id, input) => { keys.push(input.key); return reply(); } });
  const tap = (headers: Record<string, string> = {}) =>
    api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["shell", "input", "tap", "1", "2"] }, headers), stored.id);

  assert.equal((await tap({ "idempotency-key": "tap-1" })).status, 200);
  assert.deepEqual(keys, ["tap-1"]);
  assert.equal((await tap({ "idempotency-key": "bad key!" })).status, 400);

  reply = () => Response.json({ error: "Another adb command is running.", errorCode: "runner_error", ran: false }, { status: 409 });
  assert.deepEqual(await (await tap()).json(), { error: "phone_conflict", message: "Another adb command is running.", ran: false });

  reply = () => Response.json({ error: "adb timed out after 32 s. The command may have run.", ran: "unknown", replayed: true }, { status: 504 });
  const timeout = await (await tap()).json();
  assert.equal(timeout.error, "adb_timeout");
  assert.equal(timeout.ran, "unknown");
  assert.equal(timeout.replayed, true);

  // A reply that is not JSON (a proxy page) or a dropped connection may come after the tap.
  reply = () => new Response("<html>Bad gateway</html>", { status: 502 });
  const lost = await (await tap()).json();
  assert.equal(lost.ran, "unknown");
  assert.match(lost.message, /may have run/);
  // No `ran` from the runner: an old runner ignores the key, so even a keyed call checks the screen first.
  const lostKeyed = await (await tap({ "idempotency-key": "tap-2" })).json();
  assert.deepEqual(lostKeyed.fix, { method: "GET", path: `/v1/phones/${stored.id}/screenshot` });
  assert.deepEqual(lostKeyed.if_fix_fails, { same_request: true, same_idempotency_key: true });
  assert.equal(lostKeyed.max_retries, 1);
  reply = () => { throw new Error("socket hang up"); };
  const dropped = await tap();
  assert.equal(dropped.status, 502);
  assert.equal((await dropped.json()).ran, "unknown");
});

test("the X-Emuly-Note header reaches the adb log and the screenshot row", async () => {
  const logged: unknown[] = [];
  const acted: unknown[] = [];
  const { api } = fixture({
    user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }),
    log: call => { logged.push({ args: call.args, note: call.note }); },
    action: call => { acted.push(call); },
    screenshot: async () => new Response(new Uint8Array([0x89]), { headers: { "content-type": "image/png" } }),
  });
  await api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["shell", "input", "tap", "1", "2"] },
    { "x-emuly-note": "Open%20Wi-Fi%20settings\n" }), stored.id);
  assert.deepEqual(logged, [{ args: ["shell", "input", "tap", "1", "2"], note: "Open Wi-Fi settings" }]);
  await api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["shell", "id"] }), stored.id);
  assert.equal((logged[1] as { note: unknown }).note, null);

  await api.screenshot(new Request(`https://emuly.test/v1/phones/${stored.id}/screenshot?scale=0.5`,
    { headers: { "x-emuly-note": "Check the toast" } }), stored.id);
  assert.deepEqual(acted, [{ userId: 7, phoneId: stored.id, agentKeyId: 42, label: "Took a screenshot",
    command: "GET screenshot?scale=0.5", note: "Check the toast" }]);
});

test("adb and screenshot replies do not wait for the activity write, and a failed write is ignored", async () => {
  const background: Promise<unknown>[] = [];
  const fail: (() => void)[] = [];
  const stuck = () => new Promise<void>((_resolve, reject) => { fail.push(() => reject(new Error("database down"))); });
  const { api } = fixture({
    user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }),
    log: stuck, action: stuck, background: task => { background.push(task); },
    screenshot: async () => new Response(new Uint8Array([0x89]), { headers: { "content-type": "image/png" } }),
  });
  // Both writes are still open here. A reply that waits for its write never comes, and the test fails.
  const run = await api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["shell", "input", "tap", "1", "2"] }), stored.id);
  assert.equal(run.status, 200);
  assert.equal((await api.screenshot(get(`/v1/phones/${stored.id}/screenshot`), stored.id)).status, 200);
  assert.equal(background.length, 2, "each write is kept alive after the reply");
  for (const reject of fail) reject();
  await Promise.all(background);
});

test("a wm size change waits for its write, so the next tap never uses the old screen size", async () => {
  let finish = () => {};
  const { api } = fixture({
    user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }),
    log: () => new Promise<void>(resolve => { finish = resolve; }),
  });
  let replied = false;
  const reply = api.adb(post(`/v1/phones/${stored.id}/adb`, { args: ["shell", "wm", "size", "720x1280"] }), stored.id)
    .then(response => { replied = true; return response; });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(replied, false);
  finish();
  assert.equal((await reply).status, 200);
});

test("a screenshot from the browser session writes no agent row", async () => {
  const acted: unknown[] = [];
  const { api } = fixture({ action: call => { acted.push(call); },
    screenshot: async () => new Response(new Uint8Array([0x89]), { headers: { "content-type": "image/png" } }) });
  await api.screenshot(get(`/v1/phones/${stored.id}/screenshot`), stored.id);
  assert.deepEqual(acted, []);
});

test("a GitHub refusal names the GitHub account, so the agent can point at its billing", async () => {
  const { api } = fixture({
    phone: async () => ({ ...stored, state: "stopped", android_state: "idle" }),
    user: async () => ({ id: 7, login: "octo-cat", authKind: "agent", agentKeyId: 3 }),
    service: {
      start: async () => { throw new GitHubError("There is a billing issue that is preventing you from starting this codespace.", 403); },
      stop: async () => { throw new GitHubError("refused", 409); },
    },
  });
  const response = await api.start(post(`/v1/phones/${stored.id}/start`), stored.id);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "github_refused", reason: "billing", needs_user: true, user_url: "https://github.com/settings/billing/usage", hint: "GitHub refused for billing: the Codespaces hours or spending limit ran out. Ask the user to raise the limit or wait for next month.", 
    message: "There is a billing issue that is preventing you from starting this codespace.", github_login: "octo-cat" });
  const anonymous = fixture({ phone: async () => ({ ...stored, state: "stopped", android_state: "idle" }), service: { start: async () => { throw new GitHubError("refused", 403); }, stop: async (_userId, id) => id } });
  const without = await anonymous.api.start(post(`/v1/phones/${stored.id}/start`, undefined, { origin: "https://emuly.test" }), stored.id);
  assert.equal("github_login" in await without.json(), false);
});

test("each agent command reads the phone row once and hands its codespace to the runner helper", async () => {
  const known = { ...stored, codespace_name: "cs-quiet-falcon" };
  const png = () => new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { "content-type": "image/png" } });
  let reads = 0;
  const { api } = fixture({
    user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }),
    phone: async () => { reads += 1; return known; },
    adb: async () => Response.json({ exit_code: 0, stdout: "", stderr: "" }),
    agentDevice: async () => ({ ready: true, token: "proxy-token", version: "1" }),
    screenshot: async () => png(),
    ui: async () => Response.json({ nodes: [] }),
    recording: async () => Response.json({ recording: false }),
  });
  const base = `/v1/phones/${stored.id}`;
  assert.equal((await api.adb(post(`${base}/adb`, { args: ["shell", "id"] }), stored.id)).status, 200);
  assert.equal((await api.agentDevice(get(`${base}/agent-device`), stored.id)).status, 200);
  assert.equal((await api.screenshot(get(`${base}/screenshot`), stored.id)).status, 200);
  assert.equal((await api.ui(get(`${base}/ui`), stored.id)).status, 200);
  assert.equal((await api.recording(get(`${base}/recording/status`), stored.id, "status")).status, 200);
  assert.equal(reads, 5, "one phone read for each command");
});

test("each runner helper skips its own phone read when it gets the codespace", async () => {
  const sqls: string[] = [];
  const seen: string[] = [];
  const g = globalThis as Record<string, unknown>;
  const saved = { db: g.__emulyAsyncDb, links: g.__emulyLinks, version: g.__emulyLinksVersion, activity: g.__emulyActivity };
  g.__emulyAsyncDb = { execute: async (query: { sql: string }) => { sqls.push(query.sql); return { rows: [] }; } };
  const reply = (codespaceName: string) => { seen.push(codespaceName); return Response.json({ ready: false }); };
  g.__emulyLinksVersion = 14;
  g.__emulyLinks = { request: async (t: { codespaceName: string }) => reply(t.codespaceName),
    adb: async (t: { codespaceName: string }) => reply(t.codespaceName),
    recording: async (t: { codespaceName: string }) => reply(t.codespaceName) };
  g.__emulyActivity = { mark: () => {} };
  try {
    const { runnerRequest, runnerAdb, runnerRecording, runnerAgentDevice } = await import("./phone-runner.ts");
    await runnerRequest(7, "phone-aaaa", "/screenshot" as never, undefined, undefined, "cs-known");
    await runnerAdb(7, "phone-aaaa", { args: ["shell", "id"], timeout_s: 30 }, "cs-known");
    await runnerRecording(7, "phone-aaaa", "status" as never, undefined, "cs-known");
    await runnerAgentDevice(7, "phone-aaaa", "cs-known");
    assert.deepEqual(seen, ["cs-known", "cs-known", "cs-known", "cs-known"]);
    assert.ok(sqls.every(sql => !/SELECT/.test(sql)), "no helper reads the phone row again");
  } finally {
    Object.assign(g, { __emulyAsyncDb: saved.db, __emulyLinks: saved.links, __emulyLinksVersion: saved.version, __emulyActivity: saved.activity });
  }
});

test("waitResult: a ready wait fails while the phone stops or a keep runs; a stopped wait holds while a keep starts", () => {
  for (const stored of [{ state: "running", android_state: "stopping" }, { state: "stopping", android_state: "idle" },
    { state: "running", android_state: "idle", keeping: 1 }]) {
    assert.deepEqual(waitResult(stored, "ready"), { done: false, failed: true }, JSON.stringify(stored));
  }
  assert.deepEqual(waitResult({ state: "running", android_state: "booting" }, "ready"), { done: false, failed: false });
  assert.deepEqual(waitResult({ state: "running", android_state: "stopping" }, "stopped"), { done: false, failed: false });
  // Seen live: right after POST /keep the phone is still stopped. phone_not_ready's fix waits for
  // stopped, then starts, so an early done would start the phone in the middle of the keep.
  assert.deepEqual(waitResult({ state: "stopped", android_state: "idle", keeping: 1 }, "stopped"), { done: false, failed: false });
  assert.deepEqual(waitResult({ state: "stopped", android_state: "idle" }, "stopped"), { done: true, failed: false });
});

test("waitResult: ready needs the ready stage; running and stopped read only the codespace state", () => {
  const go = { done: false, failed: false }, done = { done: true, failed: false }, failed = { done: false, failed: true };
  const rows: [Parameters<typeof waitResult>[0], Record<"ready" | "running" | "stopped", { done: boolean; failed: boolean }>][] = [
    [{ state: "running", android_state: "ready" }, { ready: done, running: done, stopped: go }],
    [{ state: "running", android_state: "booting" }, { ready: go, running: done, stopped: go }],
    // A keep runs the codespace without Android, so a stale "ready" must not end a ready wait.
    [{ state: "running", android_state: "ready", keeping: 1 }, { ready: failed, running: done, stopped: go }],
    [{ state: "running", android_state: "idle", keeping: 1 }, { ready: failed, running: done, stopped: go }],
    [{ state: "booting", android_state: "idle", keeping: 1 }, { ready: failed, running: go, stopped: go }],
    [{ state: "stopped", android_state: "idle" }, { ready: failed, running: failed, stopped: done }],
  ];
  for (const [stored, expected] of rows) for (const target of ["ready", "running", "stopped"] as const) {
    assert.deepEqual(waitResult(stored, target), expected[target], `${target} ${JSON.stringify(stored)}`);
  }
});

test("a ready wait after a failed Android boot ends at once, with the reason and the next step", async () => {
  // A start changes nothing for this phone (phone-decisions.test.ts), so this reply must give the advice.
  const failed = { ...stored, state: "running", android_state: "failed", android_error: "Android boot failed. Retry boot." };
  const { api } = fixture({ phone: async () => failed, waitHoldS: 60, waitStepMs: 60_000 });
  const reply = await (await api.read(get(`/v1/phones/${stored.id}?wait_for=ready&timeout_s=60`), stored.id)).json();
  assert.deepEqual(reply.wait, { for: "ready", done: false, failed: true, timed_out: false });
  assert.deepEqual(reply.boot.failure, { reason: "Android boot failed. Retry boot.", retry: "user_action" });
  assert.match(reply.boot.hint, /^POST stop, wait_for=stopped, then POST start\./);
});

test("an adb input error names args or timeout_s", async () => {
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent", agentKeyId: 42 }) });
  for (const [body, field] of [[{ args: "shell ls" }, "args"], [{ args: ["shell", "ls"], timeout_s: "soon" }, "timeout_s"]] as const) {
    const response = await api.adb(post(`/v1/phones/${stored.id}/adb`, body), stored.id);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).field, field);
  }
});

test("talkback checks the action and x, y, passes only checked fields, and maps runner replies", async () => {
  const sent: Record<string, unknown>[] = [];
  let reply = Response.json({ action: "next", spoken: "Sign in. Button", ms: 400 });
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    talkback: async (_userId, _id, body) => { sent.push(body); return reply; } });
  const path = `/v1/phones/${stored.id}/talkback`;
  const call = (body: unknown) => api.talkback(post(path, body), stored.id);
  assert.equal((await (await call({ action: "next", extra: "x" })).json()).spoken, "Sign in. Button");
  assert.deepEqual(sent, [{ action: "next" }]);
  const bad = await call({ action: "swipe" });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).field, "action");
  assert.equal((await call({ action: "focus", x: 10 })).status, 400, "focus needs y");
  assert.equal((await call({ action: "focus", x: 1.5, y: 2 })).status, 400, "whole pixels only");
  await call({ action: "focus", x: 10, y: 20 });
  assert.deepEqual(sent.at(-1), { action: "focus", x: 10, y: 20 });
  assert.equal(sent.length, 2, "a refused body never reaches the runner");
  reply = Response.json({ error: "TalkBack is off. Send {\"action\":\"on\"} first.", errorCode: "runner_error" }, { status: 409 });
  const off = await (await call({ action: "next" })).json();
  assert.equal(off.error, "talkback_off");
  reply = Response.json({ error: "This phone has no TalkBack.", errorCode: "runner_error" }, { status: 501 });
  const none = await call({ action: "on" });
  assert.equal(none.status, 409);
  assert.equal((await none.json()).error, "talkback_unavailable");
  assert.deepEqual(off.fix.body, { action: "on" });
  reply = Response.json({ error: "x and y must be on the screen (720x1440).", errorCode: "runner_error" }, { status: 400 });
  assert.deepEqual(await (await call({ action: "focus", x: 9000, y: 1 })).json(), { error: "invalid_input", message: "x and y must be on the screen (720x1440)." });
  reply = Response.json({ error: "TalkBack step failed: console closed", errorCode: "runner_error" }, { status: 503 });
  assert.equal((await (await call({ action: "next" })).json()).error, "talkback_failed");
  reply = Response.json({ error: "not found" }, { status: 404 });
  assert.equal((await (await call({ action: "next" })).json()).error, "runner_update_required");
});

test("timeline pins continuations, enforces ownership and forwards frame evidence", async () => {
  const id = "31af141c-f7f9-4b2d-a5bf-7a8038b76dc1";
  const path = "/v1/phones/" + stored.id + "/recording/";
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    recording: async (_, __, action, body) => {
      assert.equal(body?.id, id);
      if (action === "stop") return Response.json({ id, timeline: { next_after: 20 } });
      if (action === "timeline") {
        assert.equal(body?.after, "20");
        return Response.json({ id, events: [{ seq: 21, kind: "gap" }] });
      }
      return new Response(new Uint8Array([255,216]), { headers: { "Content-Type": "image/jpeg",
        "X-Frame-Time-Ms": "123", "X-Recording-Id": id, "X-Secret": "CANARY" } });
    } });
  const stopped = await (await api.recording(post(path + "stop", { id }), stored.id, "stop")).json();
  const page = await (await api.recording(get(stopped.next_request.path), stored.id, "timeline")).json();
  const frame = await api.recording(get(page.next_request.path), stored.id, "frame");
  assert.equal(frame.headers.get("x-frame-time-ms"), "123");
  assert.equal(frame.headers.get("x-recording-id"), id);
  assert.equal(frame.headers.get("x-secret"), null);
  assert.match(frame.headers.get("cache-control")!, /no-store/);
  assert.equal((await api.recording(get(path + "frame?event=1&event=2"), stored.id, "frame")).status, 400);
  assert.equal((await api.recording(get(path + "timeline"), "other", "timeline")).status, 404);
  assert.equal((await api.recording(post(path + "discard", { id: "../" }), stored.id, "discard")).status, 400);
});

test("a start passes timeline_text on, and only together with a timeline", async () => {
  const sent: unknown[] = [];
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    recording: async (_, __, ___, body) => { sent.push(body); return Response.json({ state: "recording", first_frame_ms: 1 }); } });
  const start = (body: unknown) => api.recording(post("/v1/phones/" + stored.id + "/recording/start", body), stored.id, "start");
  assert.equal((await start({ timeline: true, timeline_text: false })).status, 200);
  assert.deepEqual(sent, [{ timeline: true, timeline_text: false }]);
  assert.equal((await start({ timeline_text: false })).status, 400);
  assert.equal((await start({ timeline: true, timeline_text: "no" })).status, 400);
  assert.equal(sent.length, 1);
});

test("recording stop takes an empty body of any form, and still reads an id", async () => {
  const id = "31af141c-f7f9-4b2d-a5bf-7a8038b76dc1", sent: unknown[] = [];
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    recording: async (_, __, ___, body) => { sent.push(body); return Response.json({ state: "done" }); } });
  // `curl -X POST` sends no length and no type. The server then gives a body stream with nothing in it.
  const stop = (body: string, headers: Record<string, string> = {}) => api.recording(new Request(`https://emuly.test/v1/phones/${stored.id}/recording/stop`,
    { method: "POST", headers, body: new Blob([body]).stream(), duplex: "half" } as RequestInit), stored.id, "stop");
  assert.equal((await stop("")).status, 200);
  assert.equal((await stop("", { "content-type": "application/json" })).status, 200);
  assert.equal((await stop(JSON.stringify({ id }), { "content-type": "application/x-www-form-urlencoded" })).status, 200);
  assert.deepEqual(sent, [undefined, undefined, { id }]);
  assert.equal((await stop("not json")).status, 400, "an id that we cannot read must not stop another recording");
  assert.equal((await stop("x".repeat(5000))).status, 413);
});

test("a recording request keeps the answer of GitHub, and only an unknown result is uncertain", async () => {
  let error: Error = new GitHubError("There is a billing issue that is preventing you from starting this codespace.", 403);
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }), recording: async () => { throw error; } });
  const path = `/v1/phones/${stored.id}/recording/`;
  const codes = async () => [await api.recording(get(path + "status"), stored.id, "status"), await api.recording(post(path + "stop"), stored.id, "stop")]
    .reduce(async (list, reply) => [...await list, (await reply.json()).error], Promise.resolve([] as string[]));
  assert.deepEqual(await codes(), ["github_refused", "github_refused"]);
  error = new RunnerTimeoutError("The phone did not answer.", 5);
  assert.deepEqual(await codes(), ["timeout", "recording_uncertain"]);
  error = new Error("socket closed");
  assert.deepEqual(await codes(), ["recording_uncertain", "recording_uncertain"]);
});

test("recording errors distinguish stale IDs, old runners and retryable pinned reads", async () => {
  const id = "31af141c-f7f9-4b2d-a5bf-7a8038b76dc1";
  const path = "/v1/phones/" + stored.id + "/recording/";
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }),
    recording: async (_, __, action) => {
      if (action === "start") return Response.json({ error: "not found" }, { status: 404 });
      if (action === "stop") return Response.json({ errorCode: "recording_changed", error: "Replaced" }, { status: 409 });
      return Response.json({ errorCode: "frame_busy", error: "Busy" }, { status: 429 });
    } });
  const old = await api.recording(post(path + "start", { timeline: true }), stored.id, "start");
  assert.equal((await old.json()).error, "runner_update_required");
  const stale = await api.recording(post(path + "stop", { id }), stored.id, "stop");
  assert.equal((await stale.json()).retryable, false);
  const frame = await api.recording(get(path + "frame?id=" + id + "&event=1"), stored.id, "frame");
  assert.equal(frame.status, 429);
  assert.equal(frame.headers.get("retry-after"), "1");
  const value = await frame.json();
  assert.equal(value.retryable, true);
  assert.equal(value.next_request.path, path + "frame?id=" + id + "&event=1");
});

test("a broken connection during a recording says to check the status before a repeat", async () => {
  const { api } = fixture({ user: async () => ({ id: 7, authKind: "agent" }), recording: async () =>
    Response.json({ error: "connection_unavailable", message: "Phone connection unavailable." }, { status: 502 }) });
  const path = `/v1/phones/${stored.id}/recording/`;
  const reply = await api.recording(post(path + "start", {}), stored.id, "start");
  assert.equal(reply.status, 502);
  const body = await reply.json();
  assert.equal(body.error, "connection_unavailable");
  assert.match(body.next_action, /Check status/);
  assert.equal(body.next_request.path, path + "status");
});
