import "server-only";
import { transaction } from "../data/async-database.ts";
import { GitHubError } from "../github/github.ts";
import { githubReason } from "../github/github-reason.ts";
import { readUsageAndSettings, type Usage } from "../data/usage.ts";
import { userSettings } from "../data/settings.ts";
import { emitEvent, type EventEmitter } from "../data/events.ts";
import type { Client } from "@libsql/client";
import { retentionStatus } from "../data/retention.ts";
import { createDiagnostics } from "../diagnostics/diagnostics.ts";

/** A suspended GitHub account is checked again after 6 h, not every 5 min. */
export const SUSPENDED_RETRY_MS = 6 * 60 * 60_000;
export const SUSPENDED_DETAIL = "GitHub suspended this GitHub account, so the phone cannot start. Only GitHub Support can lift it.";

/** One loop owns sync, budget, retention policy and webhook delivery. */
export function createStatePoller({ database, sync, autoStop, autoKeep, deliver, emit = (event, queries = database) => emitEvent(event, queries), clock = Date.now }: {
  database: Client; sync: (userId: number) => Promise<void>; clock?: () => number;
  autoStop?: (userId: number, phoneId: string) => Promise<unknown>; emit?: EventEmitter;
  autoKeep?: (userId: number, phoneId: string) => Promise<unknown>;
  deliver?: () => Promise<void>;
}) {
  let running = false;
  const retryAt = new Map<number, number>();
  const diagnostics = createDiagnostics(database);

  async function notifyLow(userId: number, usage: Usage) {
    const left = Math.max(0, usage.allowance_core_hours - usage.used_core_hours);
    const thresholds = [
      ["20%", left <= usage.allowance_core_hours * 0.2],
      ["10%", left <= usage.allowance_core_hours * 0.1],
      ["30min", usage.hours_left_at_current_rate !== null && usage.hours_left_at_current_rate <= 0.5],
    ] as const;
    const reached = thresholds.filter(([, hit]) => hit).map(([threshold]) => threshold);
    if (!reached.length) return;
    // Once a threshold is reached, it stays reached for the rest of the month. One read finds the
    // notices already sent, so each minute does not open an empty INSERT OR IGNORE transaction for each.
    const sent = new Set((await database.execute({ sql: `SELECT kind FROM notices WHERE user_id = ? AND period = ?
      AND kind IN (${reached.map(() => "?").join(", ")})`, args: [userId, usage.month, ...reached.map(t => `hours.low.${t}`)] }))
      .rows.map(row => String(row.kind)));
    for (const threshold of reached) {
      if (sent.has(`hours.low.${threshold}`)) continue;
      // INSERT OR IGNORE still decides: a second poller can send the same notice after the read above.
      await transaction(database, async queries => {
        const notice = await queries.execute({ sql: "INSERT OR IGNORE INTO notices (user_id, kind, period) VALUES (?, ?, ?)", args: [userId, `hours.low.${threshold}`, usage.month] });
        if (notice.rowsAffected) await emit({ userId, type: "hours.low", createdAt: new Date(clock()).toISOString(),
          data: { threshold, month: usage.month, estimated: true, hours_left_at_current_rate: usage.hours_left_at_current_rate } }, queries);
      });
    }
  }

  async function protectBudget(userId: number) {
    // The settings come from the same read as the usage, so this costs no second settings query.
    const { usage, settings } = await readUsageAndSettings(database, userId, clock);
    await notifyLow(userId, usage);
    if (!autoStop || !settings.auto_stop_before_empty
      || usage.hours_left_at_current_rate === null || usage.hours_left_at_current_rate > 0.5) return;
    // Continue after an individual failure, but stop immediately on provider rate limits.
    let failure: unknown;
    let stopped = 0;
    try {
      for (const phone of usage.running) {
        // Keep it already owns the start/stop sequence and will stop at Available.
        if ((await database.execute({ sql: "SELECT 1 FROM phone_keeps WHERE phone_id = ?", args: [phone.id] })).rows[0]) continue;
        // Runs stay open while GitHub stops a phone; do not count those again.
        if (!(await database.execute({ sql: "SELECT 1 FROM phones WHERE id = ? AND state IN ('running', 'booting')", args: [phone.id] })).rows[0]) continue;
        try { await autoStop(userId, phone.id); stopped++; }
        catch (error) {
          if (error instanceof GitHubError && [403, 429].includes(error.status)) throw error;
          failure = error;
        }
      }
    } finally {
      // One event and one toast for each auto-stop run, not one for each phone.
      if (stopped) {
        const createdAt = new Date(clock()).toISOString();
        const message = `Auto-stop stopped ${stopped} ${stopped === 1 ? "phone" : "phones"} with about 30 minutes of estimated hours left. Your codespaces keep them.`;
        await transaction(database, async queries => {
          await queries.execute({ sql: "INSERT INTO events (user_id, ts, kind, message) VALUES (?, ?, 'hours.auto_stopped', ?)", args: [userId, createdAt, message] });
          await emit({ userId, type: "hours.auto_stopped", createdAt, data: { reason: "hours_budget", message } }, queries);
        });
      }
    }
    if (failure) throw failure;
  }

  async function protectRetention(userId: number) {
    const phones = (await database.execute({ sql: `SELECT id, codespace_name, machine, state, retention_at, last_stopped_at, retention_min
      FROM phones WHERE user_id = ? AND state = 'stopped'
      AND codespace_name NOT LIKE 'pending:%' AND id NOT IN (SELECT phone_id FROM phone_keeps)`, args: [userId] })).rows as unknown as {
        id: string; codespace_name: string; machine: string; state: string;
        retention_at: string | null; last_stopped_at: string | null; retention_min: number;
      }[];
    let failure: unknown;
    for (const phone of phones) {
      const retention = retentionStatus(phone, clock);
      if (!retention) continue;
      const remaining = Date.parse(retention.expiresAt) - clock();
      // Only the nearest threshold, so a phone first seen under 1 day gets one warning.
      const due = remaining <= 86_400_000 ? [1] : remaining <= 2 * 86_400_000 ? [2] : [];
      for (const days of due) {
        await transaction(database, async queries => {
          const notice = await queries.execute({ sql: "INSERT OR IGNORE INTO notices (user_id, kind, period) VALUES (?, ?, ?)", args: [userId, `retention.warning.${phone.id}.${days}`, retention.expiresAt] });
          if (notice.rowsAffected) {
            const createdAt = new Date(clock()).toISOString();
            await queries.execute({ sql: "INSERT INTO events (user_id, phone_id, ts, kind, message) VALUES (?, ?, ?, 'retention.warning', ?)", args: [userId, phone.id, createdAt, retention.message] });
            await emit({ userId, type: "retention.warning", createdAt, data: {
              phone: { id: phone.id, name: phone.codespace_name, state: phone.state, machine: phone.machine },
              days, retention_at: retention.expiresAt,
            } }, queries);
          }
        });
      }
      if (remaining > 86_400_000 || !autoKeep || !(await userSettings(database, userId)).auto_keep) continue;
      try { await autoKeep(userId, phone.id); }
      catch (error) {
        if (error instanceof GitHubError && [403, 429].includes(error.status)) throw error;
        failure = error;
      }
    }
    if (failure) throw failure;
  }

  /** Milliseconds until this user's backoff ends; 0 when the user may sync now. */
  async function backoffLeft(userId: number) {
    const saved = Number((await database.execute({ sql: "SELECT retry_at FROM poller_retries WHERE user_id = ?", args: [userId] })).rows[0]?.retry_at ?? 0);
    return Math.max(0, Math.max(saved, retryAt.get(userId) ?? 0) - clock());
  }
  async function clearBackoff(userId: number) {
    retryAt.delete(userId);
    await database.execute({ sql: "DELETE FROM poller_retries WHERE user_id = ?", args: [userId] });
  }
  /**
   * Back off 5 min on a GitHub rate limit, 6 h on a suspended account, else 60 s, and mark booting phones.
   * Never log provider errors.
   * A suspended account is not a rate limit. Before this, its 403 counted as one: a booting phone stayed
   * booting for 6 days, its create operation stayed running and got a poll_backoff step every 5 min, and the
   * diagnostics reconcile read all of those steps each minute (most of the Turso reads in Dec 2026).
   * So a suspension ends the booting phones (state error) and their operations (failed) at once.
   * The user is not blocked: a sign-in or a new action still works, and the 6 h retry sees a lifted suspension.
   */
  async function backOff(userId: number, error: unknown) {
    const suspended = error instanceof GitHubError && githubReason(error) === "account_suspended";
    const limited = !suspended && error instanceof GitHubError && [403, 429].includes(error.status);
    const delay = suspended ? SUSPENDED_RETRY_MS : limited ? 5 * 60_000 : 60_000;
    const code = suspended ? "account_suspended" : limited ? "rate_limited" : "unknown_failure";
    retryAt.set(userId, clock() + delay);
    await database.execute({ sql: "INSERT INTO poller_retries VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET retry_at = excluded.retry_at, error_code = excluded.error_code", args: [userId, clock() + delay, code] });
    for (const row of (await database.execute({ sql: "SELECT id FROM phones WHERE user_id = ? AND state = 'booting' LIMIT 50", args: [userId] })).rows) {
      const phoneId = String(row.id);
      const operation = await diagnostics.current(userId, phoneId);
      if (!suspended) {
        await diagnostics.mark(operation, "poll_backoff", { outcome: "failed", errorCode: code === "rate_limited" ? "rate_limited" : "unknown_failure", retryDelayMs: delay });
        continue;
      }
      await diagnostics.mark(operation, "poll_backoff", { outcome: "failed", errorCode: "github_suspended" });
      await diagnostics.finish(operation, "failed");
      await database.execute({ sql: "UPDATE phones SET state = 'error', state_detail = ? WHERE user_id = ? AND id = ? AND state = 'booting'",
        args: [SUSPENDED_DETAIL, userId, phoneId] });
    }
  }

  /** The /api/cron fallback: every part for every user, one after another. The VM scheduler calls the parts. */
  async function tick() {
    if (running) return;
    running = true;
    try {
      const users = (await database.execute({ sql: `SELECT DISTINCT p.user_id FROM phones p JOIN users u ON u.id = p.user_id
        WHERE u.blocked = 0 AND p.state != 'deleted' AND p.codespace_name NOT LIKE 'pending:%'`, args: [] })).rows;
      for (const user of users) {
        const id = Number(user.user_id);
        if (await backoffLeft(id)) continue;
        try {
          await sync(id);
          await protectBudget(id);
          await protectRetention(id);
          await clearBackoff(id);
        }
        catch (error) { await backOff(id, error); }
      }
      // Run even for users with no phones or a GitHub rate-limit backoff.
      await deliver?.();
    } finally { running = false; }
  }
  return Object.assign(tick, { protectBudget, protectRetention, backoffLeft, clearBackoff, backOff });
}
