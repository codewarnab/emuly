import { test } from "node:test";
import assert from "node:assert/strict";
import { addAgentHelp } from "../agent-help.ts";
import { createPhoneAppsApi } from "./phone-apps-api.ts";

type Deps = Parameters<typeof createPhoneAppsApi>[0];
/** The feature check has its own tests (phone-actions.test.ts). Here the phone can do everything. */
const createApi = (deps: Omit<Deps, "check">) => createPhoneAppsApi({ check: async () => ({}), ...deps });

const request = (method: string, body?: string, origin = "https://emuly.test") => new Request("https://emuly.test/v1/phones/one/apps", {
  method, headers: { origin, "content-type": "application/json" }, ...(body ? { body } : {}),
});
test("Apps rejects unauthenticated, foreign-owner, stopped, cross-origin and origin-less cookie requests before runner access", async () => {
  const expected: Record<string, number> = { anonymous: 401, foreign: 404, stopped: 409, "cross-site": 403, "no-origin": 403 };
  for (const scenario of Object.keys(expected)) {
    let reached = false;
    const api = createApi({ user: async () => scenario === "anonymous" ? null : { id: 1, ...(scenario === "no-origin" ? { authKind: "session" as const } : {}) },
      phone: () => scenario === "foreign" ? undefined : { state: scenario === "stopped" ? "stopped" : "running", android_state: "ready" },
      runner: async () => { reached = true; return Response.json({}); } });
    const input = scenario === "no-origin"
      ? new Request("https://emuly.test/v1/phones/one/apps/open", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packageId: "com.example.app" }) })
      : request("POST", JSON.stringify({ packageId: "com.example.app" }), scenario === "cross-site" ? "https://other.test" : undefined);
    const result = await api(input, "one", ["apps", "open"]);
    assert.equal(result.status, expected[scenario], scenario);
    assert.equal(reached, false, scenario);
  }
});
test("a wrong path gets a 404 on a stopped phone too, never a phone_not_ready that says start", async () => {
  // Seen live: POST /v1/phones/<id>/tap on a stopped phone told the agent to start a codespace.
  const api = createApi({ user: async () => ({ id: 1 }), phone: () => ({ state: "stopped", android_state: "idle" }),
    runner: async () => Response.json({}) });
  const wrong = await api(request("POST", "{}"), "one", ["tap"]);
  assert.equal(wrong.status, 404);
  assert.equal((await wrong.json()).error, "not_found");
  const real = await api(request("GET"), "one", ["apps"]);
  assert.equal(real.status, 409);
  assert.equal((await real.json()).error, "phone_not_ready");
});
test("Apps rejects oversized streaming chunks even without Content-Length", async () => {
  let reached = false;
  const api = createApi({ user: async () => ({ id: 8 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async () => { reached = true; return Response.json({}); } });
  const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1)); controller.close(); } });
  const input = new Request("https://emuly.test/upload", { method: "PUT", headers: { origin: "https://emuly.test", "content-type": "application/octet-stream", "x-upload-offset": "0", "x-chunk-sha256": "0".repeat(64) }, body, duplex: "half" } as RequestInit);
  const response = await api(input, "one", ["app-installs", "11111111-1111-1111-1111-111111111111", "content"]);
  assert.equal(response.status, 413); assert.equal(reached, false);
});
test("Apps preserves runner conflicts and missing-operation errors and keeps responses private", async () => {
  for (const status of [409, 404]) {
  const api = createApi({ user: async () => ({ id: 9 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async () => Response.json({ error: "Operation error", errorCode: status === 409 ? "offset_conflict" : "not_found" }, { status }) });
  const response = await api(request("POST"), "one", ["app-installs", "11111111-1111-1111-1111-111111111111", "complete"]);
  assert.equal(response.status, status); assert.equal((await response.json()).error, status === 409 ? "offset_conflict" : "not_found");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
});

test("Apps validates success responses without changing valid records or status codes", async () => {
  const operation = { id: "11111111-1111-4111-8111-111111111111", source: "upload", filename: "app.apk",
    stage: "failed", bytesReceived: 10, totalBytes: 10, canCancel: false, errorCode: "install_failed", message: "Choose another APK." };
  const scenarios = [
    { route: ["apps"], method: "GET", payload: { apps: [{ packageId: "com.example.app", versionCode: null, launchable: false }], fetchedAt: "2026-11-08" }, status: 200 },
    { route: ["app-installs"], method: "GET", payload: { operations: [operation] }, status: 200 },
    { route: ["app-installs", operation.id], method: "GET", payload: operation, status: 200 },
    { route: ["app-installs"], method: "POST", payload: operation, status: 202 },
    { route: ["app-installs", operation.id, "complete"], method: "POST", payload: operation, status: 200 },
    { route: ["app-installs", operation.id, "cancel"], method: "POST", payload: { ...operation, stage: "cancelled" }, status: 200 },
    { route: ["apps", "open"], method: "POST", payload: { ok: true }, status: 200 },
  ];
  for (const scenario of scenarios) {
    const api = createApi({ user: async () => ({ id: 51 }), phone: () => ({ state: "running", android_state: "ready" }),
      runner: async () => Response.json(scenario.payload) });
    const body = scenario.route.join("/") === "apps/open" ? { packageId: "com.example.app" }
      : { source: "upload", key: "11111111-1111-4111-8111-111111111111", filename: "app.apk", totalBytes: 10 };
    const response = await api(request(scenario.method, scenario.method === "POST" ? JSON.stringify(body) : undefined), "one", scenario.route);
    assert.equal(response.status, scenario.status);
    assert.deepEqual(await response.json(), scenario.payload);
  }
});

test("Apps returns safe 502 errors for malformed runner successes, errors, and JSON", async () => {
  const scenarios = [
    { route: ["apps"], body: JSON.stringify({ apps: [null] }), status: 200 },
    { route: ["app-installs"], body: JSON.stringify({ operations: [{}] }), status: 200 },
    { route: ["app-installs", "11111111-1111-4111-8111-111111111111"], body: "null", status: 200 },
    { route: ["apps"], body: JSON.stringify({ error: { private: "sensitive detail" } }), status: 503 },
    { route: ["apps"], body: "sensitive non-JSON detail", status: 200 },
  ];
  for (const scenario of scenarios) {
    const api = createApi({ user: async () => ({ id: 52 }), phone: () => ({ state: "running", android_state: "ready" }),
      runner: async () => new Response(scenario.body, { status: scenario.status }) });
    const response = await api(request("GET"), "one", scenario.route);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: "invalid_response", message: "Invalid phone response. Refresh status before retrying." });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
});

test("Apps gives an account admission back when the runner never accepts the operation", async () => {
  const calls: string[] = [];
  const key = "11111111-1111-4111-8111-111111111111";
  const api = createApi({ user: async () => ({ id: 61 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async () => { throw new Error("tunnel closed"); },
    sharedAdmission: { current: async () => undefined,
      claim: async () => { calls.push("claim"); return true; },
      release: async (_userId: number, _phoneId: string, operation: string) => { calls.push(`release:${operation}`); } } });
  const response = await api(request("POST", JSON.stringify({ source: "url", key, url: "https://example.com/app.apk" })), "one", ["app-installs"]);
  assert.equal(response.status, 502);
  assert.deepEqual(calls, ["claim", `release:${key}`]);
});

test("Apps checks update and launch acknowledgements before reporting success", async () => {
  for (const valid of [true, false]) {
    const api = createApi({ user: async () => ({ id: 53 }), phone: () => ({ state: "running", android_state: "ready" }),
      runner: async () => Response.json({ ok: valid ? true : "true" }), upgrade: async () => ({ status: valid ? "working" : "unknown" }) });
    const open = await api(request("POST", JSON.stringify({ packageId: "com.example.app" })), "one", ["apps", "open"]);
    const update = await api(request("POST"), "one", ["apps", "update"]);
    assert.equal(open.status, valid ? 200 : 502);
    assert.equal(update.status, valid ? 200 : 502);
  }
});

test("File fetch: bad input stops at Emuly; good input reaches the runner without the log host; the reply is checked", async () => {
  const sent: { path: string; json?: Record<string, unknown> }[] = [];
  const job = { id: "11111111-1111-4111-8111-111111111111", url_host: "files.example", dest: "/sdcard/Download/a.json", stage: "downloading",
    bytes_received: 0, total_bytes: null, created_at: "2026-11-20T00:00:00Z", updated_at: "2026-11-20T00:00:00Z", can_cancel: true, extra: "dropped" };
  const api = createApi({ user: async () => ({ id: 3 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async (_user, _id, path, options) => { sent.push({ path, json: options.json }); return Response.json(job); } });
  const key = "22222222-2222-4222-8222-222222222222";
  for (const bad of [{ key, url: "http://files.example/a", dest: "/sdcard/a" }, { key, url: "https://files.example/a", dest: "/system/a" },
    { key, url: "https://files.example/a", dest: "/sdcard/../data/a" }, { key, url: "https://files.example/a", dest: "/sdcard/a b" },
    { key, url: "https://u:p@files.example/a", dest: "/sdcard/a" }, { key: "x", url: "https://files.example/a", dest: "/sdcard/a" }]) {
    const response = await api(request("POST", JSON.stringify(bad)), "one", ["file-fetches"]);
    assert.equal(response.status, 400, JSON.stringify(bad));
  }
  assert.equal(sent.length, 0);
  const response = await api(request("POST", JSON.stringify({ key, url: "https://files.example/a.json?token=t", dest: "/sdcard/Download/a.json", extra: 1 })), "one", ["file-fetches"]);
  assert.equal(response.status, 202);
  assert.deepEqual(sent, [{ path: "/file-fetches", json: { key, url: "https://files.example/a.json?token=t", dest: "/sdcard/Download/a.json" } }]);
  assert.equal("extra" in await response.json(), false, "unknown runner fields do not reach the agent");
  const status = await api(request("GET"), "one", ["file-fetches", job.id]);
  assert.equal(status.status, 200);
  assert.equal((await api(request("PUT"), "one", ["file-fetches", job.id])).status, 404);
});
test("an agent's file fetch writes an activity row with its note and the host only", async () => {
  const acted: unknown[] = [];
  const job = { id: "11111111-1111-4111-8111-111111111111", url_host: "files.example", dest: "/sdcard/Download/a.json", stage: "downloading",
    bytes_received: 0, total_bytes: null, created_at: "2026-11-20T00:00:00Z", updated_at: "2026-11-20T00:00:00Z", can_cancel: true };
  const key = "22222222-2222-4222-8222-222222222222";
  const api = createApi({ user: async () => ({ id: 3, authKind: "agent", agentKeyId: 5 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async () => Response.json(job), action: call => { acted.push(call); } });
  const input = new Request("https://emuly.test/v1/phones/one/file-fetches", { method: "POST",
    headers: { "content-type": "application/json", "x-emuly-note": "Get the test JSON" },
    body: JSON.stringify({ key, url: "https://files.example/a.json?token=t", dest: "/sdcard/Download/a.json" }) });
  assert.equal((await api(input, "one", ["file-fetches"])).status, 202);
  assert.deepEqual(acted, [{ userId: 3, phoneId: "one", agentKeyId: 5, label: "Started a file download to the phone",
    command: "POST file-fetches files.example -> /sdcard/Download/a.json", note: "Get the test JSON" }]);
});

test("Apps gives a direct chunk ticket only to a signed-in browser upload, and a new one on GET ?direct=1", async () => {
  const operation = { id: "11111111-1111-4111-8111-111111111111", source: "upload", filename: "app.apk",
    stage: "uploading", bytesReceived: 0, totalBytes: 10, canCancel: true };
  const ticket = { url: "https://cs-a-8791.app.github.dev", ticket: "t.s", exp: 1 };
  const asked: { origin: string; operationId: string; codespaceName: string }[] = [];
  const make = (authKind?: "agent", payload: Record<string, unknown> = operation) => createApi({ user: async () => ({ id: 3, ...(authKind ? { authKind } : {}) }),
    phone: () => ({ state: "running", android_state: "ready", codespace_name: "cs-a", android_started_at: "boot-1" }),
    runner: async () => Response.json(payload),
    direct: async input => { asked.push(input); return ticket; } });
  const body = JSON.stringify({ source: "upload", key: "22222222-2222-4222-8222-222222222222", filename: "app.apk", totalBytes: 10 });

  const browser = await (await make()(request("POST", body), "one", ["app-installs"])).json();
  assert.deepEqual(browser.direct, ticket);
  assert.deepEqual(asked.at(-1), { userId: 3, phoneId: "one", codespaceName: "cs-a", operationId: operation.id, origin: "https://emuly.test", totalBytes: 10, boot: "boot-1", trace: {} });

  // An agent key uses its own upload path, and a URL install or a finished stage has no chunks.
  assert.equal((await (await make("agent")(request("POST", body), "one", ["app-installs"])).json()).direct, undefined);
  assert.equal((await (await make(undefined, { ...operation, source: "url", totalBytes: null })(request("POST", body), "one", ["app-installs"])).json()).direct, undefined);
  assert.equal((await (await make(undefined, { ...operation, stage: "validating" })(request("POST", body), "one", ["app-installs"])).json()).direct, undefined);

  // Renewal: a same-origin GET (no Origin header) with ?direct=1. A plain status GET asks for nothing.
  const count = asked.length;
  const get = (query: string, site = "same-origin") => new Request(`https://emuly.test/v1/phones/one/app-installs/${operation.id}${query}`, { headers: { "sec-fetch-site": site } });
  assert.equal((await (await make()(get(""), "one", ["app-installs", operation.id])).json()).direct, undefined);
  assert.equal(asked.length, count);
  assert.deepEqual((await (await make()(get("?direct=1"), "one", ["app-installs", operation.id])).json()).direct, ticket);
  assert.equal((await (await make()(get("?direct=1", "cross-site"), "one", ["app-installs", operation.id])).json()).direct, undefined);
});

test("Apps gives an agent key (the CLI) a direct chunk ticket bound to no origin, only when it asks with ?direct=1", async () => {
  const operation = { id: "11111111-1111-4111-8111-111111111111", source: "upload", filename: "app.apk",
    stage: "uploading", bytesReceived: 0, totalBytes: 10, canCancel: true };
  const ticket = { url: "https://cs-a-8791.app.github.dev", ticket: "t.s", exp: 1 };
  const asked: { origin: string }[] = [];
  const api = createApi({ user: async () => ({ id: 3, authKind: "agent" }),
    phone: () => ({ state: "running", android_state: "ready", codespace_name: "cs-a" }),
    runner: async () => Response.json(operation), direct: async input => { asked.push(input); return ticket; } });
  const body = JSON.stringify({ source: "upload", key: "22222222-2222-4222-8222-222222222222", filename: "app.apk", totalBytes: 10 });
  const post = (query: string, origin?: string) => new Request(`https://emuly.test/v1/phones/one/app-installs${query}`,
    { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body });

  assert.deepEqual((await (await api(post("?direct=1"), "one", ["app-installs"])).json()).direct, ticket);
  assert.equal(asked.at(-1)?.origin, "", "the runner accepts this ticket only from a request with no Origin header");
  // Without ?direct=1 the agent waits for no port check. A request with an Origin is a page, not the CLI.
  assert.equal((await (await api(post(""), "one", ["app-installs"])).json()).direct, undefined);
  assert.equal((await (await api(post("?direct=1", "https://evil.example"), "one", ["app-installs"])).json()).direct, undefined);
  assert.equal(asked.length, 1);
});

test("Apps input errors name the field the agent must fix", async () => {
  const api = createApi({ user: async () => ({ id: 1, authKind: "agent" }),
    phone: () => ({ state: "running", android_state: "ready" }), runner: async () => Response.json({ ok: true }) });
  const cases: [string[], unknown, string][] = [
    [["apps", "open"], { packageId: "nope" }, "packageId"],
    [["apps", "open"], { packageId: "com.example.app", restart: "yes" }, "restart"],
    [["app-installs"], { source: "disk", key: "00000000-0000-0000-0000-000000000000" }, "source"],
    [["app-installs"], { source: "url", key: "x" }, "key"],
    [["app-installs"], { source: "url", key: "00000000-0000-0000-0000-000000000000", url: "http://example.com/a.apk" }, "url"],
    [["file-fetches"], { key: "00000000-0000-0000-0000-000000000000", url: "https://example.com/a", dest: "/etc/x" }, "dest"],
  ];
  for (const [route, body, field] of cases) {
    const response = await api(request("POST", JSON.stringify(body)), "one", route);
    assert.equal(response.status, 400, field);
    const answer = await response.json();
    assert.equal(answer.error, "invalid_input");
    assert.equal(answer.field, field);
  }
});

const OP = "11111111-1111-4111-8111-111111111111";
const MB = 1024 * 1024;
function relayApi({ left, ticket = false, authKind = "agent" as "agent" | "session", uploads = 0, cached = false, bytesReceived = 0, cancelStatus = 200, released = [] as string[] }: { left: number; bytesReceived?: number; cancelStatus?: number; released?: string[]; uploads?: number; cached?: boolean; ticket?: boolean; authKind?: "agent" | "session" }) {
  const calls: string[] = []; const added: number[] = []; const logs: string[] = []; const metas: Record<string, unknown>[] = [];
  const routes: unknown[] = [], late: unknown[] = [];
  const allowance = { used: 500 * MB - left, limit: 500 * MB, left, resetsAt: "2026-12-14T00:00:00.000Z" };
  const api = createApi({ user: async () => ({ id: 7, authKind, agentKeyId: 1 }),
    phone: () => ({ state: "running", android_state: "ready", codespace_name: "cs" }),
    runner: async (_user, _id, path, options) => {
      calls.push(`${options.method} ${path}`);
      if (path.endsWith("/cancel") && cancelStatus !== 200) return Response.json({ error: "x", errorCode: "unavailable" }, { status: cancelStatus });
      return Response.json({ id: OP, source: "upload", filename: "app.apk", stage: "uploading", bytesReceived, totalBytes: 100 * MB, canCancel: true, ...(cached ? { cached } : {}) });
    },
    direct: async () => ticket ? { url: "https://cs-8000.app.github.dev", ticket: "t", exp: Date.now() + 600_000 } : { missing: "port_timeout" },
    relay: { allowance: async () => allowance, add: async (_user, bytes) => { added.push(bytes); },
      uploads: async () => ({ used: uploads, limit: 10, resetsAt: "2026-12-14T00:00:00.000Z" }) },
    sharedAdmission: { current: async () => undefined, claim: async () => true, release: async (_user: number, _phone: string, key: string) => { released.push(key); } },
    log: async entry => { logs.push(entry.message); metas.push(entry.meta); }, logRoute: async entry => { routes.push(entry); }, logLateTicket: async entry => { late.push(entry); } });
  return { api, calls, added, logs, metas, routes, late };
}
const create = (totalBytes: number, query = "") => new Request(`https://emuly.test/v1/phones/one/app-installs${query}`, { method: "POST",
  headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "upload", key: OP, filename: "app.apk", totalBytes }) });
const chunk = (size: number) => new Request(`https://emuly.test/v1/phones/one/app-installs/${OP}/content`, { method: "PUT",
  headers: { "content-type": "application/octet-stream", "x-upload-offset": "0", "x-chunk-sha256": "0".repeat(64), "content-length": String(size) }, body: new Uint8Array(size) });

test("an uppercase UUID key (uuidgen on macOS) reaches the runner in lowercase", async () => {
  const keys: unknown[] = [];
  const api = createApi({ user: async () => ({ id: 71 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async (_user, _id, _path, options) => { keys.push(options.json?.key); return Response.json({ error: "x", errorCode: "operation_active" }, { status: 409 }); } });
  const key = "6F1C2D1E-8A7B-4C4D-9E2F-0A1B2C3D4E5F";
  await api(request("POST", JSON.stringify({ source: "url", key, url: "https://example.com/app.apk" })), "one", ["app-installs"]);
  await api(request("POST", JSON.stringify({ key, url: "https://example.com/a.json", dest: "/sdcard/Download/a.json" })), "one", ["file-fetches"]);
  assert.deepEqual(keys, [key.toLowerCase(), key.toLowerCase()]);
});

test("uppercase SHA-256 values (Get-FileHash in PowerShell) reach the runner in lowercase", async () => {
  const seen: unknown[] = [];
  const api = createApi({ user: async () => ({ id: 74 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async (_user, _id, _path, options) => { seen.push(options.json?.sha256 ?? options.digest); return Response.json({ error: "x", errorCode: "not_found" }, { status: 404 }); } });
  const key = "11111111-1111-4111-8111-111111111111", sha256 = "AB".repeat(32);
  await api(request("POST", JSON.stringify({ source: "upload", key, filename: "a.apk", totalBytes: 3, sha256 })), "one", ["app-installs"]);
  await api(request("POST", JSON.stringify({ key, url: "https://example.com/a.json", dest: "/sdcard/Download/a.json", sha256 })), "one", ["file-fetches"]);
  await api(new Request("https://emuly.test/upload", { method: "PUT", body: "abc", headers: { origin: "https://emuly.test", "content-type": "application/octet-stream",
    "x-upload-offset": "0", "x-chunk-sha256": sha256 } }), "one", ["app-installs", key, "content"]);
  assert.deepEqual(seen, Array(3).fill(sha256.toLowerCase()));
});

test("a hash with the backslash that sha256sum adds for a Windows path is accepted", async () => {
  const seen: unknown[] = [];
  const api = createApi({ user: async () => ({ id: 76 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async (_user, _id, _path, options) => { seen.push(options.json?.sha256 ?? options.digest); return Response.json({ error: "x", errorCode: "not_found" }, { status: 404 }); } });
  const key = "11111111-1111-4111-8111-111111111111", sha256 = "ab".repeat(32);
  await api(request("POST", JSON.stringify({ source: "upload", key, filename: "a.apk", totalBytes: 3, sha256: `\\${sha256}` })), "one", ["app-installs"]);
  await api(new Request("https://emuly.test/upload", { method: "PUT", body: "abc", headers: { origin: "https://emuly.test", "content-type": "application/octet-stream",
    "x-upload-offset": "0", "x-chunk-sha256": `\\${sha256}` } }), "one", ["app-installs", key, "content"]);
  assert.deepEqual(seen, [sha256, sha256]);
});

test("a refused or lost create never frees the slot of the install that runs on the phone", async () => {
  const old = "22222222-2222-4222-8222-222222222222", key = "11111111-1111-4111-8111-111111111111";
  let slot: string | undefined = old;
  const api = createApi({ user: async () => ({ id: 75 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async () => { throw new Error("tunnel closed"); },
    sharedAdmission: { current: async () => slot, claim: async (_user: number, _phone: string, next: string) => { slot = next; return true; },
      release: async (_user: number, _phone: string, done: string) => { if (slot === done) slot = undefined; } } });
  const create = (extra: object) => api(request("POST", JSON.stringify({ source: "url", key, url: "https://example.com/app.apk", ...extra })), "one", ["app-installs"]);
  assert.equal((await create({ allowDowngrade: "yes" })).status, 400);
  assert.equal(slot, old);
  assert.equal((await create({})).status, 502);
  assert.equal(slot, old);
});

test("the two-install limit tells the agent to check installs on its other phones, not to wait for a phone", async () => {
  const api = createApi({ user: async () => ({ id: 73 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async () => { assert.fail("a refused install must not reach the runner"); },
    sharedAdmission: { current: async () => undefined, claim: async () => false, release: async () => {} } });
  const reply = await api(request("POST", JSON.stringify({ source: "url", key: "11111111-1111-4111-8111-111111111111", url: "https://example.com/app.apk" })), "one", ["app-installs"]);
  assert.equal(reply.status, 429);
  const context = { status: 429, pathname: "/v1/phones/one/app-installs", headers: new Headers(), baseUrl: "https://emuly.test" };
  const help = addAgentHelp(await reply.json(), context);
  assert.deepEqual(help.fix, { method: "GET", path: "/v1/phones" });
  assert.match(String(help.hint), /app-installs on each other running phone/);
  assert.match(String(addAgentHelp({ error: "rate_limited", message: "Too many requests." }, context).hint), /wait_for=ready/);
});

test("invalid_input holds an example body for the same source, and the route accepts that example", async () => {
  let reached = 0;
  const api = createApi({ user: async () => ({ id: 72 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async () => { reached++; return Response.json({ error: "x", errorCode: "operation_active" }, { status: 409 }); } });
  const cases: [string[], string, string | undefined][] = [
    [["app-installs"], JSON.stringify({ source: "upload", key: "no" }), "upload"], [["app-installs"], "{}", "url"], [["app-installs"], "not json", "url"],
    [["file-fetches"], "{}", undefined], [["apps", "open"], "{}", undefined]];
  for (const [route, body, source] of cases) {
    const refused = await api(request("POST", body), "one", route);
    assert.equal(refused.status, 400);
    const { error, example } = await refused.json();
    assert.equal(error, "invalid_input"); assert.equal(example.source, source);
    const before = reached;
    await api(request("POST", JSON.stringify(example)), "one", route);
    assert.equal(reached, before + 1, `${route.join("/")}: the example works`);
  }
});

test("relay chunks under the daily limit pass and are counted", async () => {
  const { api, added } = relayApi({ left: 10 * MB });
  const response = await api(chunk(MB), "one", ["app-installs", OP, "content"]);
  assert.equal(response.status, 200);
  assert.deepEqual(added, [MB]);
});

test("over the daily limit a relay chunk gets 429 with the direct fix, and the install is cancelled", async () => {
  const { api, calls, added } = relayApi({ left: MB / 2 });
  const response = await api(chunk(MB), "one", ["app-installs", OP, "content"]);
  assert.equal(response.status, 429);
  const body = await response.json();
  assert.equal(body.error, "relay_quota_exceeded");
  assert.deepEqual(body.fix, { method: "POST", path: "/v1/phones/one/app-installs?direct=1" });
  assert.equal(body.resets_at, "2026-12-14T00:00:00.000Z");
  // The chunk never reaches the phone; the cancel frees the install slot.
  assert.deepEqual(calls, [`POST /app-installs/${OP}/cancel`]); assert.deepEqual(added, []);
});

test("an agent upload over 16 MiB gets a direct ticket without ?direct=1", async () => {
  const { api, logs } = relayApi({ left: 400 * MB, ticket: true });
  const response = await api(create(100 * MB), "one", ["app-installs"]);
  assert.equal(response.status, 202);
  assert.equal((await response.json()).direct.url, "https://cs-8000.app.github.dev");
  assert.match(logs[0]!, /via direct/);
});

test("a create larger than the bytes left, with no direct ticket, is cancelled with 429", async () => {
  const { api, calls, logs } = relayApi({ left: 10 * MB, ticket: false });
  const response = await api(create(100 * MB), "one", ["app-installs"]);
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error, "relay_quota_exceeded");
  assert.deepEqual(calls, ["POST /app-installs", `POST /app-installs/${OP}/cancel`]);
  assert.match(logs[0]!, /limit reached/);
});

test("a small agent upload without ?direct=1 stays on the relay while bytes are left", async () => {
  const { api, logs } = relayApi({ left: 400 * MB, ticket: true });
  const response = await api(create(5 * MB), "one", ["app-installs"]);
  assert.equal(response.status, 202);
  assert.equal((await response.json()).direct, undefined);
  assert.match(logs[0]!, /via relay/);
});

test("with ?direct=1 the limit does not apply to an agent upload", async () => {
  const { api, logs } = relayApi({ left: 0, ticket: true });
  const response = await api(create(100 * MB, "?direct=1"), "one", ["app-installs"]);
  assert.equal(response.status, 202);
  assert.equal((await response.json()).direct.url, "https://cs-8000.app.github.dev");
  assert.match(logs[0]!, /via direct/);
});

test("an agent that did not ask for ?direct=1 and is over the bytes left is refused, even with a ticket", async () => {
  const { api, calls } = relayApi({ left: 10 * MB, ticket: true });
  const response = await api(create(100 * MB), "one", ["app-installs"]);
  assert.equal(response.status, 429);
  assert.deepEqual(calls, ["POST /app-installs", `POST /app-installs/${OP}/cancel`]);
});

test("a browser over the bytes left with a direct ticket keeps its upload", async () => {
  const { api } = relayApi({ left: 10 * MB, ticket: true, authKind: "session" });
  const request = create(100 * MB);
  request.headers.set("origin", "https://emuly.test");
  const response = await api(request, "one", ["app-installs"]);
  assert.equal(response.status, 202);
});

test("after 10 relay uploads, an agent that does not ask for direct gets the exact direct request, and that request works", async () => {
  const { api, calls, logs } = relayApi({ left: 400 * MB, ticket: true, uploads: 10 });
  const response = await api(create(5 * MB), "one", ["app-installs"]);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), null);
  const body = await response.json();
  assert.equal(body.error, "direct_upload_required");
  assert.equal(body.resets_at, "2026-12-14T00:00:00.000Z");
  assert.deepEqual(calls, ["POST /app-installs", `POST /app-installs/${OP}/cancel`]);
  assert.doesNotMatch(logs[0]!, /via/);
  // The old key names the cancelled install, so the fix must bring a new one.
  assert.notEqual(body.fix.body.key, OP);
  const next = await api(new Request(`https://emuly.test${body.fix.path}`, { method: body.fix.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(body.fix.body) }), "one", ["app-installs"]);
  assert.equal(next.status, 202);
  assert.equal((await next.json()).direct.ticket, "t");
});

test("a browser can switch to relay mid-upload without sending a diagnostic header", async () => {
  const { api, routes } = relayApi({ left: 400 * MB, authKind: "session" });
  const request = chunk(10);
  request.headers.set("origin", "https://emuly.test");
  request.headers.set("x-upload-offset", String(4 * MB));
  assert.equal((await api(request, "one", ["app-installs", OP, "content"])).status, 200);
  assert.deepEqual(routes, [{ phoneId: "one", operationId: OP, sentVia: "relay", directError: "not_reported" }]);
});

test("older clients need no error header and only the first relay chunk writes a route", async () => {
  const { api, routes } = relayApi({ left: 400 * MB });
  const send = async (offset: string, error?: string) => {
    const request = chunk(10);
    request.headers.set("x-upload-offset", offset);
    if (error) request.headers.set("x-emuly-direct-error", error);
    assert.equal((await api(request, "one", ["app-installs", OP, "content"])).status, 200);
  };
  await send("10"); await send("20", "http_502"); await send("10");
  const row = (directError: string) => ({ phoneId: "one", operationId: OP, sentVia: "relay", directError });
  assert.deepEqual(routes, [row("not_reported")]);
  for (const error of ["dns", "http_502", "http://10.0.0.1/"]) {
    const fresh = relayApi({ left: 400 * MB });
    const request = chunk(10);
    request.headers.set("x-emuly-direct-error", error);
    await fresh.api(request, "one", ["app-installs", OP, "content"]);
    assert.deepEqual(fresh.routes, [row(error.includes("/") ? "other" : error)]);
  }
});

test("an upload that the CLI sent through gh is recorded on complete", async () => {
  const { api, routes } = relayApi({ left: 400 * MB });
  const complete = (headers: Record<string, string>) => api(new Request(`https://emuly.test/v1/phones/one/app-installs/${OP}/complete`, { method: "POST", headers }), "one", ["app-installs", OP, "complete"]);
  await complete({}); await complete({ "x-emuly-upload-path": "gh_ssh", "x-emuly-direct-error": "timeout" });
  assert.deepEqual(routes, [{ phoneId: "one", operationId: OP, sentVia: "gh_ssh", directError: "timeout" }]);
});

test("a ?direct=1 create says when the relay uploads of today are used", async () => {
  const relay = async (uploads: number) => (await (await relayApi({ left: 40 * MB, ticket: true, uploads }).api(create(5 * MB, "?direct=1"), "one", ["app-installs"])).json()).relay;
  assert.deepEqual(await relay(9), { spent: false, uploads_today: 9, upload_limit: 10, left_bytes: 40 * MB, resets_at: "2026-12-14T00:00:00.000Z" });
  const noTicket = relayApi({ left: 40 * MB, uploads: 10 });
  const initial = await noTicket.api(create(20 * MB, "?direct=1"), "one", ["app-installs"]);
  assert.equal((await initial.json()).relay.spent, true, "keep SSH fallback advice for a late ticket");
  const spent = await relay(10);
  assert.equal(spent.spent, true); assert.match(spent.next, /emuly install/);
});

test("an old CLI over the count is told to run the command again", async () => {
  const request = create(5 * MB);
  request.headers.set("x-emuly-client", "cli/abc1234");
  const response = await relayApi({ left: 400 * MB, ticket: true, uploads: 10 }).api(request, "one", ["app-installs"]);
  assert.match((await response.json()).message, /run the same command again/);
});

test("the relay count does not stop the 10th upload, a phone with no direct path, a cached APK, a browser or ?direct=1", async () => {
  const status = async (options: Partial<Parameters<typeof relayApi>[0]>, query = "", origin?: string) => {
    const request = create(5 * MB, query);
    if (origin) request.headers.set("origin", origin);
    return (await relayApi({ left: 400 * MB, ticket: true, uploads: 10, ...options }).api(request, "one", ["app-installs"])).status;
  };
  assert.equal(await status({ uploads: 9 }), 202);
  assert.equal(await status({ bytesReceived: 4 * MB }), 202, "a repeated create does not cancel the upload that runs");
  assert.equal(await status({ cancelStatus: 503 }), 202, "a failed cancel lets the install go on");
  assert.equal(await status({ ticket: false }), 202);
  assert.equal(await status({ cached: true }), 202);
  assert.equal(await status({ authKind: "session" }, "", "https://emuly.test"), 202);
  assert.equal(await status({}, "?direct=1"), 202);
});

test("the relay count refusal frees the install slot, and a direct link nobody asked for is marked in the log", async () => {
  const released: string[] = [];
  assert.equal((await relayApi({ left: 400 * MB, ticket: true, uploads: 10, released }).api(create(5 * MB), "one", ["app-installs"])).status, 429);
  assert.deepEqual(released, [OP]);
  const { api, metas } = relayApi({ left: 400 * MB, ticket: true });
  await api(create(100 * MB), "one", ["app-installs"]);
  await api(create(100 * MB, "?direct=1"), "one", ["app-installs"]);
  assert.deepEqual(metas.map(meta => meta.unasked_direct), [true, undefined]);
});

test("the install log says why there was no direct ticket and how long the wait was", async () => {
  const none = relayApi({ left: 400 * MB });
  await none.api(create(40 * MB, "?direct=1"), "one", ["app-installs"]);
  assert.equal(none.metas[0]!.path, "relay");
  assert.equal(none.metas[0]!.direct_missing, "port_timeout");
  assert.equal(typeof none.metas[0]!.direct_wait_ms, "number");
  const given = relayApi({ left: 400 * MB, ticket: true });
  await given.api(create(40 * MB, "?direct=1"), "one", ["app-installs"]);
  assert.equal(given.metas[0]!.path, "direct");
  assert.equal("direct_missing" in given.metas[0]!, false);
});

test("a ticket from GET ?direct=1 is logged as late only before the first byte", async () => {
  const get = () => new Request(`https://emuly.test/v1/phones/one/app-installs/${OP}?direct=1`);
  for (const [setup, want] of [[{ ticket: true }, 1], [{ ticket: true, bytesReceived: 4 * MB }, 0], [{ ticket: false }, 0]] as const) {
    const { api, late } = relayApi({ left: 400 * MB, ...setup });
    assert.equal((await api(get(), "one", ["app-installs", OP])).status, 200);
    assert.equal(late.length, want, JSON.stringify(setup));
  }
});

test("app-installs validates flags before forwarding upload and URL requests", async () => {
  const calls: unknown[] = [];
  const api = createApi({ user: async () => ({ id: 1 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async (_, __, ___, options) => { calls.push(options.json); return Response.json({ error: "busy" }, { status: 503 }); } });
  const key = "11111111-1111-4111-8111-111111111111";
  const post = (body: object) => api(request("POST", JSON.stringify(body)), "one", ["app-installs"]);
  const upload = { source: "upload", key, filename: "app.apk", totalBytes: 100 };
  for (const flags of [{ abi: "arm64-v8a; id" }, { abi: "unknown" }, { grantPermissions: "yes" }]) {
    const response = await post({ ...upload, ...flags });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).field, Object.keys(flags)[0]);
  }
  assert.equal(calls.length, 0);
  for (const input of [upload, { source: "url", key, url: "https://example.com/app.apk" }]) {
    const body = { ...input, grantPermissions: true, abi: "arm64-v8a", allowDowngrade: true };
    await post(body);
    assert.deepEqual(calls.pop(), body);
  }
});

test("185-A1: apps, apps/open and file-fetches routes make 0 admission lookups", async () => {
  const op = "11111111-1111-4111-8111-111111111111";
  const openBody = JSON.stringify({ packageId: "com.example.app" });
  const fetchBody = JSON.stringify({ key: op, url: "https://example.com/a.txt", dest: "/sdcard/Download/a.txt" });
  const job = {
    id: op, url_host: "example.com", dest: "/sdcard/Download/a.txt", stage: "downloading",
    bytes_received: 0, total_bytes: null, created_at: "2026-11-20T00:00:00Z", updated_at: "2026-11-20T00:00:00Z", can_cancel: true,
  };
  const routes: [string, string[], string | undefined, unknown, number][] = [
    ["GET", ["apps"], undefined, { apps: [{ packageId: "com.example.app", versionCode: null, launchable: true }], fetchedAt: "2026-11-08" }, 200],
    ["POST", ["apps", "open"], openBody, { ok: true }, 200],
    ["GET", ["file-fetches"], undefined, { fetches: [job] }, 200],
    ["POST", ["file-fetches"], fetchBody, job, 202],
    ["GET", ["file-fetches", op], undefined, job, 200],
    ["POST", ["file-fetches", op, "cancel"], undefined, { ...job, stage: "cancelled", can_cancel: false }, 200],
  ];
  for (const [method, parts, body, payload, expectedStatus] of routes) {
    let lookups = 0, runnerCalls = 0;
    const api = createApi({
      user: async () => ({ id: 81 }),
      phone: () => ({ state: "running", android_state: "ready" }),
      sharedAdmission: {
        current: async () => { lookups++; return "22222222-2222-4222-8222-222222222222"; },
        claim: async () => { assert.fail("non-install route must not claim admission"); },
        release: async () => { assert.fail("non-install route must not release admission"); },
      },
      runner: async () => { runnerCalls++; return Response.json(payload); },
    });
    const response = await api(request(method, body), "one", parts);
    assert.equal(lookups, 0, `${method} ${parts.join("/")}`);
    assert.equal(runnerCalls, 1, `${method} ${parts.join("/")}`);
    assert.equal(response.status, expectedStatus, `${method} ${parts.join("/")}`);
  }
});

test("185-A3: when the admission lookup fails, apps, apps/open and file-fetches still reach the runner", async () => {
  const op = "11111111-1111-4111-8111-111111111111";
  const openBody = JSON.stringify({ packageId: "com.example.app" });
  const fetchBody = JSON.stringify({ key: op, url: "https://example.com/a.txt", dest: "/sdcard/Download/a.txt" });
  const job = {
    id: op, url_host: "example.com", dest: "/sdcard/Download/a.txt", stage: "downloading",
    bytes_received: 0, total_bytes: null, created_at: "2026-11-20T00:00:00Z", updated_at: "2026-11-20T00:00:00Z", can_cancel: true,
  };
  const routes: [string, string[], string | undefined, unknown, number][] = [
    ["GET", ["apps"], undefined, { apps: [{ packageId: "com.example.app", versionCode: null, launchable: true }], fetchedAt: "2026-11-08" }, 200],
    ["POST", ["apps", "open"], openBody, { ok: true }, 200],
    ["GET", ["file-fetches"], undefined, { fetches: [job] }, 200],
    ["POST", ["file-fetches"], fetchBody, job, 202],
    ["GET", ["file-fetches", op], undefined, job, 200],
    ["POST", ["file-fetches", op, "cancel"], undefined, { ...job, stage: "cancelled", can_cancel: false }, 200],
  ];
  for (const [method, parts, body, payload, expectedStatus] of routes) {
    let runnerCalls = 0;
    const api = createApi({
      user: async () => ({ id: 85 }),
      phone: () => ({ state: "running", android_state: "ready" }),
      sharedAdmission: {
        current: async () => { throw new Error("database down"); },
        claim: async () => true,
        release: async () => {},
      },
      runner: async () => { runnerCalls++; return Response.json(payload); },
    });
    const response = await api(request(method, body), "one", parts);
    assert.equal(response.status, expectedStatus, `${method} ${parts.join("/")}`);
    assert.equal(runnerCalls, 1, `${method} ${parts.join("/")}`);
  }
});

test("185-A2/A4: app-installs routes still look up admission once, and finished installs and refused chunks still release their key", async () => {
  const op = "11111111-1111-4111-8111-111111111111";
  const admissionKey = "22222222-2222-4222-8222-222222222222";
  const activeOp = {
    id: op, source: "upload", filename: "app.apk", stage: "uploading",
    bytesReceived: 4, totalBytes: 10, canCancel: true,
  };
  const finishedOp = {
    id: op, source: "upload", filename: "app.apk", stage: "failed",
    bytesReceived: 10, totalBytes: 10, canCancel: false,
    errorCode: "install_failed", message: "Choose another APK.",
  };
  const installBody = JSON.stringify({ source: "url", key: op, url: "https://example.com/app.apk" });
  const installRoutes: [string, string[], Request, unknown, number][] = [
    ["GET app-installs", ["app-installs"], request("GET"), { operations: [activeOp] }, 200],
    ["POST app-installs", ["app-installs"], request("POST", installBody), activeOp, 202],
    ["GET app-installs/<id>", ["app-installs", op], request("GET"), activeOp, 200],
    ["PUT app-installs/<id>/content", ["app-installs", op, "content"], new Request(`https://emuly.test/v1/phones/one/app-installs/${op}/content`, {
      method: "PUT",
      headers: { origin: "https://emuly.test", "content-type": "application/octet-stream", "x-upload-offset": "0", "x-chunk-sha256": "0".repeat(64) },
      body: new Uint8Array(4),
    }), activeOp, 200],
    ["POST app-installs/<id>/complete", ["app-installs", op, "complete"], request("POST"), activeOp, 200],
    ["POST app-installs/<id>/cancel", ["app-installs", op, "cancel"], request("POST"), { ...activeOp, stage: "cancelled", canCancel: false }, 200],
  ];
  for (const [label, parts, req, payload, expectedStatus] of installRoutes) {
    let lookups = 0, runnerCalls = 0;
    const api = createApi({
      user: async () => ({ id: 82 }),
      phone: () => ({ state: "running", android_state: "ready" }),
      sharedAdmission: {
        current: async () => { lookups++; return admissionKey; },
        claim: async () => true,
        release: async () => {},
      },
      runner: async () => { runnerCalls++; return Response.json(payload); },
    });
    const response = await api(req, "one", parts);
    assert.equal(lookups, 1, label);
    assert.equal(runnerCalls, 1, label);
    assert.equal(response.status, expectedStatus, label);
  }

  // 185-A4: finished install on GET app-installs/<id> and GET app-installs releases the looked-up admissionKey (not op)
  const finishedReleased: string[] = [];
  const finishedApi = createApi({
    user: async () => ({ id: 83 }),
    phone: () => ({ state: "running", android_state: "ready" }),
    sharedAdmission: {
      current: async () => admissionKey,
      claim: async () => true,
      release: async (_user, _phone, key) => { finishedReleased.push(key); },
    },
    runner: async (_user, _id, path) => Response.json(path === "/app-installs" ? { operations: [finishedOp] } : finishedOp),
  });
  assert.equal((await finishedApi(request("GET"), "one", ["app-installs", op])).status, 200);
  assert.equal((await finishedApi(request("GET"), "one", ["app-installs"])).status, 200);
  assert.deepEqual(finishedReleased, [admissionKey, admissionKey]);

  // 185-A4: refused relay chunk releases the looked-up admissionKey (not op)
  const chunkReleased: string[] = [];
  const chunkApi = createApi({
    user: async () => ({ id: 84, authKind: "agent" }),
    phone: () => ({ state: "running", android_state: "ready", codespace_name: "cs" }),
    relay: {
      allowance: async () => ({ used: 500 * MB, limit: 500 * MB, left: 0, resetsAt: "2026-12-14T00:00:00.000Z" }),
      add: async () => {},
    },
    sharedAdmission: {
      current: async () => admissionKey,
      claim: async () => true,
      release: async (_user, _phone, key) => { chunkReleased.push(key); },
    },
    runner: async () => Response.json({ ok: true }),
  });
  assert.equal((await chunkApi(chunk(MB), "one", ["app-installs", op, "content"])).status, 429);
  assert.deepEqual(chunkReleased, [admissionKey]);
});
