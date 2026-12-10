import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateHosted } from "../data/hosted-migrations.ts";
import { validateStep, type Step } from "./diagnostic-contract.ts";
import { createDiagnostics, diagnosticHealth, measure, writeFailureClass } from "./diagnostics.ts";
import { diagnosticReport } from "./diagnostic-reports.ts";
import { createPhoneObservations, phoneObservations } from "../phone/phone-observation.ts";
import { createDiagnosticBrowserApi } from "./diagnostic-browser-api.ts";

const ts = "2026-11-08T00:00:00.000Z";
const record: Step = { stepId: "a".repeat(32), producer: "setup", producerRunId: "b".repeat(32), sequence: 1,
  code: "sdk_packages", attempt: 1, startedAt: ts, outcome: "running", errorCode: "none", quality: "exact" };

async function fixture() {
  const database = createClient({ url: "file::memory:" });
  await migrateHosted(database);
  await database.executeMultiple(`INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at)
    VALUES (1, 1, 'synthetic-private-login', X'00', '', '${ts}', '${ts}'), (2, 2, 'other', X'00', '', '${ts}', '${ts}');
    INSERT INTO phones (id, user_id, codespace_name, repo_full_name, machine, state, created_at)
    VALUES ('phone-aaaa', 1, 'synthetic-private-codespace', 'private/repo', 'machine', 'running', '${ts}');`);
  const previous = process.env.EMULY_DIAGNOSTICS;
  process.env.EMULY_DIAGNOSTICS = "1";
  process.env.EMULY_TOKEN_KEY ||= Buffer.alloc(32, 7).toString("base64");
  return { database, store: createDiagnostics(database), close() {
    if (previous === undefined) delete process.env.EMULY_DIAGNOSTICS; else process.env.EMULY_DIAGNOSTICS = previous;
    database.close();
  } };
}

test("telemetry admission rejects unknown fields, free text, malformed identifiers, and invalid bounds", async () => {
  assert.ok(validateStep(record));
  for (const patch of [
    { message: "Bearer synthetic-token https://private.invalid/home/person" }, { meta: { headers: { cookie: "private" } } },
    { code: "apt stdout /home/person" }, { stepId: "private/repository" }, { durationMs: -1 }, { sequence: 100001 },
    { producer: "private@example.invalid" }, { errorCode: "ghp_synthetic_private_token" },
    { finishedAt: "2025-01-01T00:00:00.000Z", outcome: "failed" }, { outcome: "succeeded" },
  ]) assert.equal(validateStep({ ...record, ...patch }), undefined);
  // Old steps carry a 75000 lease and new ones 330000; both stay valid, and a longer lease does not.
  for (const presenceLeaseMs of [75000, 330000]) assert.ok(validateStep({ ...record, presenceLeaseMs }));
  assert.equal(validateStep({ ...record, presenceLeaseMs: 330001 }), undefined);
});

test("remote delivery commits a cursor with validated records, deduplicates completion, and cannot overwrite terminal results", async () => {
  const f = await fixture();
  try {
    const op = (await f.store.operation(1, "phone-aaaa", "create"))!;
    await f.store.collect(op, { records: [record], cursor: 200, dropped: 0 });
    assert.equal(await f.store.cursor(op), 200);
    const terminal = { ...record, finishedAt: ts, durationMs: 17, outcome: "succeeded" };
    await f.store.collect(op, { records: [terminal], cursor: 500, dropped: 0 });
    await f.store.collect(op, { records: [terminal], cursor: 500, dropped: 0 });
    await f.store.collect(op, { records: [{ ...terminal, outcome: "failed" }], cursor: 500, dropped: 0 });
    assert.equal((await f.database.execute({ sql: "SELECT outcome FROM diagnostic_steps", args: [] })).rows[0]?.outcome, "succeeded");
    assert.equal((await f.database.execute({ sql: "SELECT sum(samples) AS n FROM diagnostic_daily", args: [] })).rows[0]?.n, 1);
    await f.store.collect(op, { records: [{ ...record, stepId: "c".repeat(32), sequence: 2 }, { ...record, message: "private" }], cursor: 900, dropped: 0 });
    assert.equal(await f.store.cursor(op), 900);
    assert.equal((await f.database.execute({ sql: "SELECT count(*) AS n FROM diagnostic_steps", args: [] })).rows[0]?.n, 2);
    await f.store.cancel(1, "phone-aaaa");
    assert.equal(await f.store.write(op, { ...record, stepId: "d".repeat(32), sequence: 3 }), false);
  } finally { f.close(); }
});

test("a stop closes a startup whose Android booted as succeeded, and one without a boot as cancelled", async () => {
  const f = await fixture();
  try {
    const outcome = async (id: string) => (await f.database.execute({ sql: "SELECT outcome FROM diagnostic_operations WHERE id = ?", args: [id] })).rows[0]?.outcome;
    const booted = (await f.store.operation(1, "phone-aaaa", "create"))!;
    await f.store.write(booted, { ...record, producer: "server", code: "android_boot", finishedAt: ts, durationMs: 9, outcome: "succeeded" });
    await f.store.write(booted, { ...record, stepId: "c".repeat(32), sequence: 2 });
    await f.store.cancel(1, "phone-aaaa", true);
    assert.equal(await outcome(booted), "succeeded");
    const pending = (await f.store.operation(1, "phone-aaaa", "resume"))!;
    await f.store.write(pending, { ...record, stepId: "d".repeat(32), sequence: 3 });
    await f.store.cancel(1, "phone-aaaa", true);
    assert.equal(await outcome(pending), "cancelled");
  } finally { f.close(); }
});

test("a cursor write that fails rolls back its steps, and two concurrent deliveries count once", async () => {
  const f = await fixture();
  try {
    const op = (await f.store.operation(1, "phone-aaaa", "create"))!;
    const done = { ...record, finishedAt: ts, durationMs: 17, outcome: "succeeded" };
    const count = async (table: string) => Number((await f.database.execute(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);
    await f.database.execute(`CREATE TRIGGER reject_cursor BEFORE INSERT ON diagnostic_cursors
      BEGIN SELECT RAISE(ABORT, 'synthetic cursor failure'); END`);
    await f.store.collect(op, { records: [done], cursor: 200, dropped: 0 });
    assert.equal(await count("diagnostic_steps"), 0);
    assert.equal(await count("diagnostic_daily"), 0);
    assert.equal(await f.store.cursor(op), 0);
    await f.database.execute("DROP TRIGGER reject_cursor");
    await Promise.all([f.store.collect(op, { records: [done], cursor: 200, dropped: 0 }),
      f.store.collect(op, { records: [done], cursor: 200, dropped: 0 })]);
    assert.equal(await f.store.cursor(op), 200);
    assert.equal(Number((await f.database.execute("SELECT sum(samples) AS n FROM diagnostic_daily")).rows[0].n), 1);
  } finally { f.close(); }
});

test("measurement executes work once, survives unavailable telemetry storage, and disabling collection stops writes", async () => {
  const f = await fixture();
  try {
    const op = (await f.store.operation(1, "phone-aaaa", "create"))!;
    let calls = 0;
    await f.store.settled();
    await f.database.executeMultiple("DROP TABLE diagnostic_steps");
    assert.equal(await f.store.scope(op, () => measure("github_create", async () => { calls++; return 42; })), 42);
    assert.equal(calls, 1);
    process.env.EMULY_DIAGNOSTICS = "0";
    assert.equal(await f.store.operation(1, "phone-aaaa", "resume"), undefined);
    assert.equal(await f.store.write(op, record), false);
    assert.equal((await f.database.execute({ sql: "SELECT count(*) AS n FROM diagnostic_operations", args: [] })).rows[0]?.n, 1);
  } finally { f.close(); }
});

test("browser ingestion binds milestones to an owned server attempt and exposes no diagnostic read method", async () => {
  const f = await fixture();
  try {
    const observations = phoneObservations(f.database), attemptId = await observations.issue({ userId: 1, id: "phone-aaaa" });
    let userId = 2;
    const api = createDiagnosticBrowserApi({ user: async () => ({ id: userId }),
      phone: async (owner, id) => (await f.database.execute({ sql: "SELECT state FROM phones WHERE user_id = ? AND id = ?", args: [owner, id] })).rows[0] as unknown as { state: string } | undefined,
      observations });
    const body = { attemptId, code: "first_painted", durationMs: 37, visible: true, reason: "none" };
    const request = (patch = {}, origin = "https://app.invalid") => new Request("https://app.invalid/app/phones/phone-aaaa/timing", {
      method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify({ ...body, ...patch }) });
    assert.equal((await api(request(), "phone-aaaa")).status, 404);
    userId = 1;
    assert.equal((await api(request({}, "https://other.invalid"), "phone-aaaa")).status, 403);
    assert.equal((await api(request({ attemptId: "f".repeat(32) }), "phone-aaaa")).status, 400);
    assert.equal((await api(request({ clipboard: "synthetic private contents" }), "phone-aaaa")).status, 400);
    assert.equal((await api(request(), "phone-aaaa")).status, 204);
    assert.equal((await api(request(), "phone-aaaa")).status, 204);
    assert.equal((await f.database.execute({ sql: "SELECT count(*) AS n FROM diagnostic_steps WHERE code = 'first_painted'", args: [] })).rows[0]?.n, 1);
    // direct_path: a failed open is stored as failed with its reason; direct reasons fit no other code.
    assert.equal((await api(request({ code: "reconnect", reason: "timeout" }), "phone-aaaa")).status, 400);
    assert.equal((await api(request({ code: "direct_path", reason: "stale" }), "phone-aaaa")).status, 400);
    assert.equal((await api(request({ code: "direct_path", reason: "timeout" }), "phone-aaaa")).status, 204);
    const direct = (await f.database.execute({ sql: "SELECT outcome, json_extract(record, '$.errorCode') AS error FROM diagnostic_steps WHERE code = 'direct_path'", args: [] })).rows;
    assert.deepEqual(direct.map(row => [row.outcome, row.error]), [["failed", "timeout"]]);
    assert.equal((await api(request({ code: "presence", reason: "hidden" }), "phone-aaaa")).status, 204);
    const lease = (await f.database.execute({ sql: "SELECT json_extract(record, '$.presenceLeaseMs') AS lease FROM diagnostic_steps WHERE code = 'presence'", args: [] })).rows;
    assert.deepEqual(lease.map(row => row.lease), [330000]);
    assert.equal((await api(new Request("https://app.invalid"), "phone-aaaa")).status, 405);
    await f.store.operation(1, "phone-aaaa", "resume", true);
    assert.equal((await api(request({ code: "first_decoded" }), "phone-aaaa")).status, 400);
  } finally { f.close(); }
});

test("a batch of browser reports is stored in one request, each step at the time it happened", async () => {
  const f = await fixture();
  try {
    const observations = phoneObservations(f.database), attemptId = await observations.issue({ userId: 1, id: "phone-aaaa" });
    const api = createDiagnosticBrowserApi({ user: async () => ({ id: 1 }), phone: async () => ({ state: "running" }), observations });
    const record = (patch = {}) => ({ attemptId, code: "presence", durationMs: 5, visible: true, reason: "none", ageMs: 0, ...patch });
    const post = (records: unknown[]) => api(new Request("https://app.invalid/app/phones/phone-aaaa/timing", {
      method: "POST", headers: { origin: "https://app.invalid", "Content-Type": "application/json" }, body: JSON.stringify({ records }) }), "phone-aaaa");
    // Two presences 50 s apart in one batch are both kept: the 10 s presence limit uses the time each one happened.
    assert.equal((await post([record({ ageMs: 55_000 }), record({ code: "first_painted", ageMs: 54_000 }), record({ ageMs: 5_000 })])).status, 204);
    const rows = (await f.database.execute({ sql: "SELECT code, json_extract(record, '$.startedAt') AS at FROM diagnostic_steps WHERE producer = 'browser' ORDER BY sequence", args: [] })).rows;
    assert.deepEqual(rows.map(row => row.code), ["presence", "first_painted", "presence"]);
    const age = Date.now() - Date.parse(String(rows[0]!.at));
    assert.ok(age >= 55_000 && age < 65_000, "the first step keeps its real time");
    assert.equal((await post([record({ ageMs: 700_000 })])).status, 400, "too old");
    assert.equal((await post([])).status, 400);
    assert.equal((await post(Array.from({ length: 25 }, () => record()))).status, 400, "too many");
  } finally { f.close(); }
});

test("a browser attempt issued on one server instance is accepted on another, and a changed id is refused", async () => {
  const f = await fixture();
  try {
    // Two instances share the database but no memory, as two Vercel Fluid instances do.
    const issuer = createPhoneObservations(f.database), other = createPhoneObservations(f.database);
    const attemptId = (await issuer.issue({ userId: 1, id: "phone-aaaa" }))!;
    assert.ok(attemptId.length <= 128, "the client accepts ids of at most 128 characters");
    const body = (patch = {}) => ({ attemptId, code: "first_painted", durationMs: 37, visible: true, reason: "none", ...patch });
    assert.equal(await other.ingest({ userId: 1, id: "phone-aaaa" }, body()), true);
    assert.equal(await other.ingest({ userId: 1, id: "phone-aaaa" }, body({ code: "presence" })), true);
    assert.equal(await issuer.ingest({ userId: 1, id: "phone-aaaa" }, body({ code: "presence" })), true, "each instance keeps its own presence clock");
    assert.equal(await other.ingest({ userId: 2, id: "phone-aaaa" }, body()), false, "another user");
    assert.equal(await other.ingest({ userId: 1, id: "phone-bbbb" }, body()), false, "another phone");
    const [nonce, operation, expires, mac] = attemptId.split(".");
    assert.equal(await other.ingest({ userId: 1, id: "phone-aaaa" }, body({ attemptId: [nonce, operation, (parseInt(expires!, 36) + 1).toString(36), mac].join(".") })), false, "changed expiry");
    assert.equal(await other.ingest({ userId: 1, id: "phone-aaaa" }, body({ attemptId: [nonce, operation, (Date.now() - 1).toString(36), mac].join(".") })), false, "expired");
    const steps = (await f.database.execute({ sql: "SELECT producer_run_id FROM diagnostic_steps WHERE producer = 'browser'", args: [] })).rows;
    assert.equal(steps.length, 3);
    assert.equal(new Set(steps.map(row => row.producer_run_id)).size, 2, "each instance writes with its own run id, so sequences never collide");
  } finally { f.close(); }
});

test("local exports omit private linkage, timestamps, and rejected content; shutdown causes stay unknown without evidence", async () => {
  const f = await fixture();
  try {
    const op = (await f.store.operation(1, "phone-aaaa", "create"))!;
    await f.store.mark(op, "request_accepted");
    await f.store.observeStop(1, "phone-aaaa", { state: "ShuttingDown", idleTimeoutMin: 30 });
    const report = await diagnosticReport(f.database, "timeline", op);
    const text = JSON.stringify(report);
    for (const privateValue of ["phone-aaaa", "synthetic-private-login", "synthetic-private-codespace", "private/repo", op, ts]) assert.ok(!text.includes(privateValue));
    assert.match(text, /"cause":"unknown"/);
    assert.match(text, /"firstFrame":"missing"/);
    // Anonymous: no diagnostic table has a user or phone column, and deleting the user removes the only link.
    for (const table of ["diagnostic_operations", "diagnostic_steps", "diagnostic_cursors", "diagnostic_daily", "diagnostic_states"]) {
      const columns = (await f.database.execute(`PRAGMA table_info(${table})`)).rows.map(row => String(row.name));
      assert.ok(!columns.some(c => /user|owner|phone|key|codespace|ip/.test(c)), `${table} has ${columns}`);
    }
    await f.database.executeMultiple("DELETE FROM users WHERE id = 1");
    assert.equal((await f.database.execute({ sql: "SELECT count(*) AS n FROM phones WHERE diagnostic_run_id IS NOT NULL", args: [] })).rows[0]?.n, 0);
  } finally { f.close(); }
});

test("a slow diagnostics database never slows the user or agent request", async () => {
  const f = await fixture();
  try {
    // Every diagnostic transaction stays shut until the request is done. If the request waited, it would hang.
    let open!: () => void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    const slow = new Proxy(f.database, { get(target, key) {
      if (key === "transaction") return async (...args: Parameters<typeof target.transaction>) => {
        await gate;
        return target.transaction(...args);
      };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const store = createDiagnostics(slow);
    const op = await store.operation(1, "phone-aaaa", "create");
    assert.equal(await store.scope(op, () => measure("github_create", async () => 7)), 7);
    open();
    await store.settled();
    assert.equal((await f.database.execute({ sql: "SELECT count(*) AS n FROM diagnostic_steps WHERE code = 'github_create' AND outcome = 'succeeded'", args: [] })).rows[0]?.n, 1);
  } finally { f.close(); }
});

test("a quiet viewing session ends from stored steps: succeeded, failed, or interrupted only when work was cut off", async () => {
  const f = await fixture();
  try {
    const old = new Date(Date.now() - 20 * 60000).toISOString();
    const outcome = async (id: string) => (await f.database.execute({ sql: "SELECT outcome FROM diagnostic_operations WHERE id = ?", args: [id] })).rows[0]?.outcome;
    const session = async (step?: Partial<Step>) => {
      const id = (await f.store.operation(1, "phone-aaaa", "viewing_session", true))!;
      if (step) await f.store.mark(id, "forwarded_probe", step);
      await f.database.execute({ sql: "UPDATE diagnostic_operations SET started_at = ? WHERE id = ?", args: [old, id] });
      await f.database.execute({ sql: "UPDATE diagnostic_steps SET observed_at = ? WHERE operation_id = ?", args: [old, id] });
      return id;
    };
    const quiet = await session({});
    const failed = await session({ outcome: "failed", errorCode: "provider_unavailable" });
    const cut = await session({ outcome: "running", finishedAt: undefined });
    const active = (await f.store.operation(1, "phone-aaaa", "viewing_session", true))!;
    await f.store.mark(active, "forwarded_probe", {});
    await f.database.execute({ sql: "UPDATE diagnostic_operations SET started_at = ? WHERE id = ?", args: [old, active] });
    await f.store.reconcile();
    assert.equal(await outcome(quiet), "succeeded");
    assert.equal(await outcome(failed), "failed");
    assert.equal(await outcome(cut), "interrupted");
    assert.equal(await outcome(active), "running");
    assert.equal((await f.database.execute({ sql: "SELECT count(*) AS n FROM diagnostic_steps WHERE code IN ('coverage_gap','observer_restart') AND operation_id = ?", args: [quiet] })).rows[0]?.n, 0);
  } finally { f.close(); }
});

test("health counters flush to the all-time total and to today's row, and the health report shows them by day", async () => {
  const f = await fixture();
  try {
    await f.store.prune();
    const total = async () => Number((await f.database.execute({ sql: "SELECT count FROM diagnostic_health WHERE code = 'collectorFailures'", args: [] })).rows[0]?.count ?? 0);
    const daily = async () => Number((await f.database.execute({ sql: "SELECT sum(count) AS n FROM diagnostic_health_daily WHERE code = 'collectorFailures' AND day = ?", args: [new Date().toISOString().slice(0, 10)] })).rows[0]?.n ?? 0);
    const before = await total(), beforeDaily = await daily();
    await f.database.execute({ sql: "INSERT INTO diagnostic_health_daily VALUES ('2000-01-01', 'collectorFailures', 9)", args: [] });
    diagnosticHealth.collectorFailures += 2;
    await f.store.prune();
    diagnosticHealth.collectorFailures += 1;
    await f.store.prune();
    const today = new Date().toISOString().slice(0, 10);
    assert.equal(await total(), before + 3);
    assert.equal(await daily(), beforeDaily + 3);
    // The 90-day prune removed the old row, so only today's row is left.
    const report = await diagnosticReport(f.database, "health") as { daily: { day: string; code: string; count: number }[] };
    assert.deepEqual(report.daily.filter(r => r.code === "collectorFailures").map(r => [r.day, Number(r.count)]), [[today, beforeDaily + 3]]);
  } finally { f.close(); }
});

test("write failures map database client errors to a fixed class, never the message", () => {
  const err = (message: string, code?: string, cause?: { code: string }) => Object.assign(new Error(message), { code, cause });
  assert.equal(writeFailureClass(err("SQLITE_CONSTRAINT: UNIQUE constraint failed", "SQLITE_CONSTRAINT")), "constraint");
  assert.equal(writeFailureClass(err("fetch failed", undefined, { code: "ECONNRESET" })), "network");
  assert.equal(writeFailureClass(err("Server returned HTTP status 503", "SERVER_ERROR")), "server");
  assert.equal(writeFailureClass(err("Server returned HTTP status 401", "SERVER_ERROR")), "auth");
  assert.equal(writeFailureClass(err("Server returned HTTP status 429", "SERVER_ERROR")), "limit");
  assert.equal(writeFailureClass(err("The client is closed", "CLIENT_CLOSED")), "closed");
  assert.equal(writeFailureClass(err("something else")), "other");
});

