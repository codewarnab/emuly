import type { Client } from "@libsql/client";
import { transaction } from "../data/async-database.ts";
import { bootStartedAt, type StoredBoot } from "./boot-start.ts";
import { BOOT_FAILED_DETAIL } from "./phone-stage.ts";

/**
 * What boot.sh's empty home screen check did (phone/scripts/boot.sh explains the race):
 * "restarted" when Android restarted once and the home screen came back, "still_missing" when it did not,
 * "not_repaired" when the home screen was empty but an agent started the phone, so boot.sh did not restart it.
 */
export type BootNote = "restarted" | "still_missing" | "not_repaired";
export const BOOT_NOTES: readonly BootNote[] = ["restarted", "still_missing", "not_repaired"];
export const BOOT_NOTE_MESSAGES: Record<BootNote, string> = {
  restarted: "Android restarted once during boot: SystemUI started too slowly on the busy first boot, so the home screen was empty. The restart fixed it.",
  still_missing: "The home screen may be empty: SystemUI started too slowly on the busy first boot, and one Android restart did not fix it. Stop and start the phone.",
  // An agent started the phone, so boot.sh did not restart Android (phones.home_repair is 0).
  not_repaired: "The home screen shows only the wallpaper: SystemUI started too slowly on the busy first boot. Emuly did not restart Android because an agent started this phone. adb, app installs, app starts, taps and screenshots of apps still work. To get the home screen back, stop and start the phone, or ask the user to start it from the dashboard.",
};
/** The agent API field: absent after a normal boot. */
export function bootNoteView(value: unknown) {
  const note = parseBootNote(value);
  return note ? { boot_note: { code: note, message: BOOT_NOTE_MESSAGES[note] } } : {};
}
export function parseBootNote(value: unknown): BootNote | undefined {
  return BOOT_NOTES.includes(value as BootNote) ? value as BootNote : undefined;
}

export type BootOutcome = {
  userId: number;
  id: string;
  /** The boot attempt: phones.android_started_at written when this attempt started. A sync that joins the boot begins a new attempt (boot-start.ts). */
  attempt: string;
  booted: boolean;
  /** From the runner; written as its own event so users and agents see why the boot took longer. */
  note?: BootNote;
};

/**
 * The one place that ends a boot. The boot call (phone-mutations.ts) and a runner push event
 * (runner-events.ts) both use it, so the state, the step event and the idle clock never drift.
 *
 * It changes the row only while the phone runs and is still `booting` for this attempt.
 * Returns "applied" when this call ended the boot, "already" when the same result is already
 * stored for this attempt (a duplicate, or the other path was first), else "stale".
 */
export async function finishBoot(database: Client, outcome: BootOutcome, now: number,
  redact: (message: string) => string = message => message): Promise<"applied" | "already" | "stale"> {
  const { userId, id, attempt, booted } = outcome;
  const state = booted ? "ready" : "failed";
  return transaction(database, async queries => {
    // Android ready starts the idle clock, so a new phone does not count as idle at once.
    const result = await queries.execute({ sql: `UPDATE phones SET android_state = ?, android_error = ?, boot_note = ?,
      last_activity_at = CASE WHEN ? THEN ? ELSE last_activity_at END,
      android_ready_at = CASE WHEN ? THEN ? ELSE android_ready_at END
      WHERE user_id = ? AND id = ? AND state = 'running' AND android_state = 'booting' AND android_started_at = ?
      RETURNING android_started_at, boot_started_at, boot_started_for, device_preset`,
    args: [state, booted ? null : BOOT_FAILED_DETAIL, outcome.note ?? null, booted ? 1 : 0, new Date(now).toISOString(),
      booted ? 1 : 0, new Date(now).toISOString(), userId, id, attempt] });
    const ended = result.rows[0];
    if (ended) {
      const took = Math.round((now - Date.parse(bootStartedAt(ended as StoredBoot) ?? attempt)) / 1000);
      const message = ended.device_preset === "iphone"
        ? (booted ? "iOS ready" : "Could not connect to iOS")
        : (booted ? `Android ready (took ${took} s)` : `Android boot failed: ${BOOT_FAILED_DETAIL}`);
      await queries.execute({ sql: "INSERT INTO events (user_id, phone_id, ts, kind, message) VALUES (?, ?, ?, ?, ?)",
        args: [userId, id, new Date(now).toISOString(), booted ? "step" : "error", redact(message)] });
      if (outcome.note) await queries.execute({ sql: "INSERT INTO events (user_id, phone_id, ts, kind, message) VALUES (?, ?, ?, ?, ?)",
        args: [userId, id, new Date(now).toISOString(), outcome.note === "restarted" ? "step" : "error", BOOT_NOTE_MESSAGES[outcome.note]] });
      return "applied";
    }
    const row = (await queries.execute({ sql: "SELECT 1 FROM phones WHERE user_id = ? AND id = ? AND android_state = ? AND android_started_at = ?",
      args: [userId, id, state, attempt] })).rows[0];
    return row ? "already" : "stale";
  });
}
