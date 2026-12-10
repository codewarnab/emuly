import { test } from "node:test";
import assert from "node:assert/strict";
import { createPhoneAppsApi } from "./phone-apps-api.ts";

const request = (method: string, body?: string, origin = "https://emuly.test") => new Request("https://emuly.test/v1/phones/one/apps", {
  method, headers: { origin, "content-type": "application/json" }, ...(body ? { body } : {}),
});
test("Apps rejects unauthenticated, foreign-owner, stopped, cross-origin and origin-less cookie requests before runner access", async () => {
  const expected: Record<string, number> = { anonymous: 401, foreign: 404, stopped: 409, "cross-site": 403, "no-origin": 403 };
  for (const scenario of Object.keys(expected)) {
    let reached = false;
    const api = createPhoneAppsApi({ user: async () => scenario === "anonymous" ? null : { id: 1, ...(scenario === "no-origin" ? { authKind: "session" as const } : {}) },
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
  const api = createPhoneAppsApi({ user: async () => ({ id: 1 }), phone: () => ({ state: "stopped", android_state: "idle" }),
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
  const api = createPhoneAppsApi({ user: async () => ({ id: 8 }), phone: () => ({ state: "running", android_state: "ready" }),
    runner: async () => { reached = true; return Response.json({}); } });
  const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1)); controller.close(); } });
  const input = new Request("https://emuly.test/upload", { method: "PUT", headers: { origin: "https://emuly.test", "content-type": "application/octet-stream", "x-upload-offset": "0", "x-chunk-sha256": "0".repeat(64) }, body, duplex: "half" } as RequestInit);
  const response = await api(input, "one", ["app-installs", "11111111-1111-1111-1111-111111111111", "content"]);
  assert.equal(response.status, 413); assert.equal(reached, false);
});
test("Apps preserves runner conflicts and missing-operation errors and keeps responses private", async () => {
  for (const status of [409, 404]) {
  const api = createPhoneAppsApi({ user: async () => ({ id: 9 }), phone: () => ({ state: "running", android_state: "ready" }),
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
    const api = createPhoneAppsApi({ user: async () => ({ id: 51 }), phone: () => ({ state: "running", android_state: "ready" }),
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
    const api = createPhoneAppsApi({ user: async () => ({ id: 52 }), phone: () => ({ state: "running", android_state: "ready" }),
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
  const api = createPhoneAppsApi({ user: async () => ({ id: 61 }), phone: () => ({ state: "running", android_state: "ready" }),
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
    const api = createPhoneAppsApi({ user: async () => ({ id: 53 }), phone: () => ({ state: "running", android_state: "ready" }),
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
  const api = createPhoneAppsApi({ user: async () => ({ id: 3 }), phone: () => ({ state: "running", android_state: "ready" }),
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
  const api = createPhoneAppsApi({ user: async () => ({ id: 3, authKind: "agent", agentKeyId: 5 }), phone: () => ({ state: "running", android_state: "ready" }),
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
  const make = (authKind?: "agent", payload: Record<string, unknown> = operation) => createPhoneAppsApi({ user: async () => ({ id: 3, ...(authKind ? { authKind } : {}) }),
    phone: () => ({ state: "running", android_state: "ready", codespace_name: "cs-a" }),
    runner: async () => Response.json(payload),
    direct: async input => { asked.push(input); return ticket; } });
  const body = JSON.stringify({ source: "upload", key: "22222222-2222-4222-8222-222222222222", filename: "app.apk", totalBytes: 10 });

  const browser = await (await make()(request("POST", body), "one", ["app-installs"])).json();
  assert.deepEqual(browser.direct, ticket);
  assert.deepEqual(asked.at(-1), { userId: 3, phoneId: "one", codespaceName: "cs-a", operationId: operation.id, origin: "https://emuly.test" });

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
  const api = createPhoneAppsApi({ user: async () => ({ id: 3, authKind: "agent" }),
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
  const api = createPhoneAppsApi({ user: async () => ({ id: 1, authKind: "agent" }),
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
