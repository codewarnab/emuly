import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateHosted } from "../data/hosted-migrations.ts";
import { apiPatterns, apiUsageReport, createApiUsage, serverCliHash, type ApiPattern } from "./api-usage.ts";
import { skillVersion } from "../agent-runbook.ts";

const PHONE = "phone-private-otter", KEY = "Bearer emk_private_secret";

async function fixture() {
  const database = createClient({ url: "file::memory:" });
  await migrateHosted(database);
  return { database, usage: createApiUsage(() => database) };
}

/** Records one call and returns the stored row's route, client, client_version and auth. */
async function rowOf(method: string, pathname: string, headers: Record<string, string> = {}) {
  const { database, usage } = await fixture();
  try {
    usage.record({ method, pathname, headers: new Headers(headers), status: 200, durationMs: 1 });
    await usage.settled();
    const row = (await database.execute("SELECT route, client, client_version, auth FROM diagnostic_api")).rows[0]!;
    return { route: row.route, client: row.client, version: row.client_version, auth: row.auth };
  } finally { database.close(); }
}

test("stored rows hold route templates, never real ids", async () => {
  assert.equal((await rowOf("POST", `/v1/phones/${PHONE}/adb`)).route, "POST /v1/phones/{id}/adb");
  assert.equal((await rowOf("GET", `/v1/phones/${PHONE}/recording/grid`)).route, "GET /v1/phones/{id}/recording/{status|file|grid|notes|timeline|frame}");
  assert.equal((await rowOf("GET", "/v1/phones")).route, "GET /v1/phones");
  assert.equal((await rowOf("GET", `/v1/nope/${PHONE}`)).route, "GET unknown");
});

test("stored client and auth come from headers only", async () => {
  const client = async (headers: Record<string, string>) => { const r = await rowOf("GET", "/v1/me", headers); return [r.client, r.version]; };
  assert.deepEqual(await client({ "x-emuly-client": "cli" }), ["cli", "unknown"]);
  assert.deepEqual(await client({ "x-emuly-client": "cli/ab12cd3" }), ["cli", "ab12cd3"]);
  assert.deepEqual(await client({ "x-emuly-client": "cli/not-hex" }), ["cli", "unknown"]);
  assert.deepEqual(await client({ "x-emuly-skill": "2026-11-25.2" }), ["skill", "2026-11-25.2"]);
  assert.deepEqual(await client({ "x-emuly-skill": "private text" }), ["skill", "unknown"]);
  assert.equal((await rowOf("GET", "/v1/me", { "user-agent": "curl/8.4.0" })).client, "curl");
  assert.equal((await rowOf("GET", "/v1/me", { authorization: KEY })).auth, "agent_key");
  assert.equal((await rowOf("GET", "/v1/me", { cookie: "__Host-emuly_session=abc" })).auth, "session");
  assert.equal((await rowOf("GET", "/v1/me")).auth, "none");
});

test("counts are anonymous: no id, key, path or time of day is stored", async () => {
  const { database, usage } = await fixture();
  try {
    const headers = new Headers({ authorization: KEY, "x-emuly-client": "cli", "x-forwarded-for": "203.0.113.7" });
    for (let i = 0; i < 3; i++) usage.record({ method: "POST", pathname: `/v1/phones/${PHONE}/adb`, headers, status: 200, durationMs: 300 }, "caller-a");
    usage.record({ method: "POST", pathname: `/v1/phones/${PHONE}/adb`, headers, status: 409, durationMs: 5, error: "busy" }, "caller-a");
    usage.record({ method: "POST", pathname: `/v1/phones/${PHONE}/adb`, headers, status: 400, durationMs: 5, error: "free text from /home/me" }, "caller-a");
    await usage.settled();
    const rows = (await database.execute("SELECT * FROM diagnostic_api ORDER BY samples DESC")).rows;
    assert.equal(rows[0]!.samples, 3);
    assert.equal(rows[0]!.bucket_ms, 512);
    assert.deepEqual(rows.map(r => r.error_code).sort(), ["busy", "none", "other"]);
    const text = JSON.stringify(rows) + JSON.stringify((await database.execute("SELECT * FROM diagnostic_api_patterns")).rows);
    for (const secret of [PHONE, "emk_private_secret", "203.0.113.7", "caller-a", "/home/me", "T"]) {
      if (secret === "T") assert.ok(!/\d\dT\d\d:/.test(text), "time of day stored");
      else assert.ok(!text.includes(secret), `${secret} stored`);
    }
  } finally { database.close(); }
});

test("patterns: retry after failure, poll after a waiting call, screenshot burst, unknown route", async () => {
  const { database, usage } = await fixture();
  try {
    const headers = new Headers({ authorization: KEY });
    const at = (now: number, method: string, pathname: string, status = 200) => usage.record({ method, pathname, headers, status, durationMs: 1, now }, "caller-b");
    at(0, "POST", `/v1/phones/${PHONE}/adb`, 409); at(1_000, "POST", `/v1/phones/${PHONE}/adb`);
    at(2_000, "POST", `/v1/phones/${PHONE}/start`); at(2_500, "GET", `/v1/phones/${PHONE}`);
    for (let i = 0; i < 11; i++) at(10_000 + i * 100, "GET", `/v1/phones/${PHONE}/screenshot`);
    at(20_000, "GET", "/v1/wrong");
    await usage.settled();
    const found = Object.fromEntries((await database.execute("SELECT pattern, samples FROM diagnostic_api_patterns")).rows.map(r => [r.pattern, r.samples]));
    assert.deepEqual(found, { retry_same_route: 1, poll_after_wait: 1, screenshot_burst: 1, unknown_route: 1 });
  } finally { database.close(); }
});

test("screenshot failure reasons have fixed anonymous pattern names", () => {
  const patterns: readonly ApiPattern[] = ["screenshot_failed_timeout", "screenshot_failed_no_device", "screenshot_failed_empty_image",
    "screenshot_failed_scale_failed", "screenshot_failed_unknown"];
  for (const pattern of patterns) assert.ok(apiPatterns.includes(pattern));
});

test("time to update: first old call, then first newest call, per caller hash", async () => {
  const { database, usage } = await fixture();
  try {
    const call = (now: number, skill: string) => usage.record({ method: "GET", pathname: "/v1/phones",
      headers: new Headers({ authorization: KEY, "x-emuly-skill": skill }), status: 200, durationMs: 1, now }, "caller-c");
    call(60_000, "aaaaaaaaaaaa"); call(120_000, "bbbbbbbbbbbb"); call(180_000, skillVersion()); call(240_000, skillVersion());
    await usage.settled();
    const rows = (await database.execute("SELECT * FROM diagnostic_skill_updates")).rows;
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0]!.old_version, rows[0]!.old_at, rows[0]!.new_at], ["aaaaaaaaaaaa", 60_000, 180_000]);
    assert.ok(!String(rows[0]!.caller).includes("caller-c") && !String(rows[0]!.caller).includes("emk_"));
  } finally { database.close(); }
});

test("old_cli: a CLI call with a hash that is not this server's emuly.mjs", async () => {
  const { database, usage } = await fixture();
  try {
    const call = (cli: string) => usage.record({ method: "GET", pathname: "/v1/phones",
      headers: new Headers({ authorization: KEY, "x-emuly-client": cli }), status: 200, durationMs: 1 });
    call("cli/0000000"); call(`cli/${serverCliHash()}`);
    await usage.settled();
    const found = (await database.execute("SELECT pattern, samples FROM diagnostic_api_patterns")).rows.map(r => [r.pattern, r.samples]);
    assert.deepEqual(found, [["old_cli", 1]]);
  } finally { database.close(); }
});

test("reports hide groups with fewer than 10 samples", async () => {
  const { database, usage } = await fixture();
  try {
    const headers = new Headers({ authorization: KEY });
    for (let i = 0; i < 12; i++) usage.record({ method: "GET", pathname: "/v1/phones", headers, status: 200, durationMs: 100 });
    for (let i = 0; i < 9; i++) usage.record({ method: "GET", pathname: "/v1/me", headers, status: 200, durationMs: 100 });
    await usage.settled();
    const report = await apiUsageReport(database);
    assert.deepEqual(report.routes.map(r => [r.route, r.samples, r.p50Ms]), [["GET /v1/phones", 12, 128]]);
  } finally { database.close(); }
});

test("a slow or broken database never slows or breaks a request", async () => {
  // The write stays pending until the loop ends. record() must not wait for it.
  let fail!: (error: Error) => void;
  const pending = new Promise((_, reject) => { fail = reject; });
  const usage = createApiUsage(() => ({ batch: () => pending }) as never);
  for (let i = 0; i < 100; i++) assert.equal(usage.record({ method: "GET", pathname: "/v1/phones", headers: new Headers(), status: 200, durationMs: 1 }), undefined);
  fail(new Error("down"));
  await usage.settled();
});

test("bytes per day and route are summed and written with the call counts", async () => {
  const { database, usage } = await fixture();
  usage.bytes("PUT", "/v1/phones/abc/app-installs/op1/content", 4_000_000, 120, Date.parse("2026-12-04T10:00:00Z"));
  usage.bytes("PUT", "/v1/phones/xyz/app-installs/op2/content", 1_000_000, 80, Date.parse("2026-12-04T11:00:00Z"));
  usage.bytes("GET", "/app/events", 0, 5_000, Date.parse("2026-12-04T11:00:00Z"));
  await usage.settled();
  const rows = (await database.execute("SELECT route, bytes_in, bytes_out FROM diagnostic_api_bytes ORDER BY route")).rows.map(r => ({ ...r }));
  assert.deepEqual(rows, [
    { route: "GET /app/events", bytes_in: 0, bytes_out: 5_000 },
    { route: "PUT /v1/phones/{id}/app-installs/{operationId}/content", bytes_in: 5_000_000, bytes_out: 200 },
  ]);
});
