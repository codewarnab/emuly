import type { Client } from "@libsql/client";
import { randomUUID } from "node:crypto";
import { transaction } from "../data/async-database.ts";
import { RateLimitError } from "../data/rate-limit.ts";
import { redactSecrets } from "../shared/redact.ts";

/**
 * Feedback that agents send with POST /v1/feedback. It stays private in Emuly's own database
 * (agent_feedback) and goes to no other service. Read it with the Turso CLI.
 */
export type FeedbackKind = "bug" | "idea" | "other";
export type FeedbackInput = { title: string; body: string; kind: FeedbackKind };

/** Reports one user can send in 24 hours, so a looping agent cannot fill the table. */
export const FEEDBACK_DAILY_LIMIT = 20;
const DAY_MS = 86_400_000;

/** Pure: check the agent's body. Throws a message that names the field. */
export function parseFeedback(value: Record<string, unknown>): FeedbackInput {
  const title = typeof value.title === "string" ? value.title.trim() : "";
  const body = typeof value.body === "string" ? value.body.trim() : "";
  const kind = value.kind ?? "other";
  if (!title || title.length > 200) throw Object.assign(new Error("title must be 1 to 200 characters."), { field: "title" });
  if (body.length > 10_000) throw Object.assign(new Error("body must be 10000 characters or fewer."), { field: "body" });
  if (kind !== "bug" && kind !== "idea" && kind !== "other") throw Object.assign(new Error("kind must be bug, idea or other."), { field: "kind" });
  return { title, body, kind };
}

/**
 * A safety net for an agent that did not follow the redaction rules: removes the secrets that have a
 * known shape, emails and IPv4 addresses. It cannot find names, code or screen text, so the skill
 * still tells the agent to leave those out.
 */
export function redactFeedback(text: string): string {
  // Whole keys and Bearer values go first: redactSecrets removes only the rest of a header line.
  return redactSecrets(text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted]")
    .replace(/\bBearer\s+[^\s"'<>]{8,}/gi, "Bearer [redacted]")
    .replace(/\bemuly_[A-Za-z0-9_-]{12,}/g, "[redacted]")
    .replace(/\b(?:sk-|uj_live_|xox[abpr]-|AKIA|AIza)[A-Za-z0-9_-]{12,}/g, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[redacted]")
    .replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+/g, "[email]")
    // Loopback and the emulator's own addresses are the same for everyone, and they help with a bug.
    .replace(/\b(?!127\.0\.0\.1\b|0\.0\.0\.0\b|10\.0\.2\.\d{1,3}\b)(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]"));
}

/** Saves one redacted report. The same idempotency key saves it once and gives the first id again. */
export async function saveFeedback(database: Client, userId: number, input: FeedbackInput,
  { idempotencyKey, now = Date.now() }: { idempotencyKey?: string; now?: number } = {}): Promise<{ id: string }> {
  return transaction(database, async queries => {
    if (idempotencyKey) {
      const saved = (await queries.execute({ sql: "SELECT id FROM agent_feedback WHERE user_id = ? AND idempotency_key = ?",
        args: [userId, idempotencyKey] })).rows[0];
      if (saved) return { id: String(saved.id) };
    }
    const recent = (await queries.execute({ sql: "SELECT count(*) AS n, min(created_at) AS first FROM agent_feedback WHERE user_id = ? AND created_at > ?",
      args: [userId, new Date(now - DAY_MS).toISOString()] })).rows[0]!;
    if (Number(recent.n) >= FEEDBACK_DAILY_LIMIT) {
      throw new RateLimitError(Math.max(1, Math.ceil((Date.parse(String(recent.first)) + DAY_MS - now) / 1000)));
    }
    const id = randomUUID();
    await queries.execute({ sql: "INSERT INTO agent_feedback (id, user_id, kind, title, body, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      args: [id, userId, input.kind, redactFeedback(input.title), redactFeedback(input.body), idempotencyKey ?? null, new Date(now).toISOString()] });
    return { id };
  });
}
