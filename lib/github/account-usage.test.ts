import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateHosted } from "../data/hosted-migrations.ts";
import { loadAccountUsage } from "./account-usage.ts";
import type { BillingResult } from "./github-billing.ts";

async function seededDatabase(plan: string | null) {
  const client = createClient({ url: "file::memory:" });
  await migrateHosted(client);
  await client.execute(`INSERT INTO users (id, github_id, login, name, token_cipher, token_scopes, created_at, last_seen_at)
    VALUES (7, 123, 'octo', 'Octo', X'00', 'codespace', '2026-01-01', '2026-01-01')`);
  if (plan) await client.execute({ sql: "INSERT INTO billing_settings (user_id, plan_name) VALUES (7, ?)", args: [plan] });
  // Count every write to billing_settings after the seed, whatever SQL caused it.
  await client.execute("CREATE TABLE billing_writes (n INTEGER)");
  for (const event of ["INSERT", "UPDATE", "DELETE"]) {
    await client.execute(`CREATE TRIGGER count_${event} AFTER ${event} ON billing_settings BEGIN INSERT INTO billing_writes VALUES (1); END`);
  }
  let inFlight = 0;
  const counted = {
    async execute(query: { sql: string; args?: unknown[] } | string) {
      inFlight += 1;
      try { return await client.execute(query as never); } finally { inFlight -= 1; }
    },
  };
  const writes = async () => Number((await client.execute("SELECT count(*) AS n FROM billing_writes")).rows[0]!.n);
  return { client, database: counted as never, inFlight: () => inFlight, writes };
}

const billing = (plan: string | null): BillingResult => ({ usage: null, plan, checkedAt: 0, unavailable: null });
const user = { id: 7, login: "octo" };

test("a dashboard load with an unchanged plan does no Turso write and runs the reads together", async () => {
  const db = await seededDatabase("pro");
  try {
    let readsInFlightWhenBillingStarted = 0;
    const result = await loadAccountUsage(db.database, async () => {
      readsInFlightWhenBillingStarted = db.inFlight();
      return billing("pro");
    }, user, () => 0);
    assert.equal(await db.writes(), 0, "same plan, billing_settings is not written");
    assert.ok(readsInFlightWhenBillingStarted > 0, "the GitHub billing read does not wait for the other Turso reads");
    assert.equal(result.usage.plan, "pro");
  } finally {
    db.client.close();
  }
});

test("a changed plan is written, and this page already shows the new plan's allowance", async () => {
  const db = await seededDatabase("free");
  try {
    const result = await loadAccountUsage(db.database, async () => billing("pro"), user, () => 0);
    assert.equal(await db.writes(), 1, "one write for the new plan");
    assert.equal(result.usage.plan, "pro");
    assert.equal(result.usage.storage_included, 20);
    assert.equal(result.usage.allowance_core_hours, 180);
    const stored = await db.client.execute("SELECT plan_name FROM billing_settings WHERE user_id = 7");
    assert.equal(stored.rows[0]?.plan_name, "pro");
  } finally {
    db.client.close();
  }
});
