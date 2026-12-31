import { asyncDb } from "../data/async-db.ts";
import type { DatabaseQueries } from "../data/async-database.ts";
import "server-only";
import { phoneName } from "../shared/phone-name.ts";
import { devicePreset, isWide } from "../shared/device-presets.ts";
import { SETUP_FAILED_EVENT, SETUP_STARTED_EVENT } from "./phone-lifecycle.ts";
import { phoneStatus } from "./phone-status.ts";
import type { StoredEvent } from "./event-row.ts";

import type { PhoneRow } from "@/lib/shared/fixtures";
import { regionLabel } from "../shared/regions.ts";

export type Phone = {
  id: string;
  /** Friendly name for display only. Never use it in URLs or API calls. */
  name: string;
  codespace_name: string;
  machine: string;
  state: string;
  state_detail: string | null;
  /** Persisted setup attempt state; display messages never determine failure. */
  setup_failed: number;
  /** When Emuly tried a failed setup again in this start. Null when it did not. */
  setup_retried_at?: string | null;
  created_at: string;
  retention_at: string | null;
  idle_timeout_min: number;
  last_started_at: string | null;
  last_stopped_at: string | null;
  cores: number | null;
  retention_min: number;
  keeping: number;
  android_state: string;
  android_started_at: string | null;
  /** The start of the boot, and its attempt. Read them with bootStartedAt (lib/phone/boot-start.ts). */
  boot_started_at?: string | null;
  boot_started_for?: string | null;
  android_error: string | null;
  /** When Android last became ready (lib/phone/boot-finish.ts). */
  android_ready_at?: string | null;
  boot_note?: string | null;
  /** The last human or agent action (lib/phone/idle-stop.ts). */
  last_activity_at?: string | null;
  /** Screen preset id (lib/shared/device-presets.ts). */
  device_preset: string;
  /** 1 for a Google Play phone (lib/shared/phone-images.ts). Fixed at create. */
  play_store?: number;
  /** Android version, for example 16 (lib/shared/phone-images.ts). Fixed at create. */
  android_version?: number;
  /** GitHub region, for example "CentralIndia". NULL until the first sync after create. */
  location?: string | null;
  /** Runner version the codespace reported; decides install push (lib/phone/install-view.ts). */
  runner_version?: number | null;
  /** Codespace image version and free disk from /health (lib/phone/storage-state.ts). NULL: unknown. */
  image_version?: number | null;
  disk_free_mb?: number | null;
  disk_total_mb?: number | null;
  disk_checked_at?: string | null;
  /** 1 when the emulator boots with -writable-system (docs/writable-system-plan.md). */
  writable_system?: number;
  writable_system_at?: string | null;
};

/**
 * The newest setup attempt after a failed one in this start. A second attempt alone is no proof: GitHub can restart
 * a good setup. It runs only while the phone starts and Android was not ready in this start, so it reads few events.
 */
const setupRetriedAt = `CASE WHEN (state = 'booting' OR (state = 'running' AND android_state = 'booting'))
    AND coalesce(android_ready_at, '') < coalesce(last_started_at, created_at) THEN
    (SELECT CASE WHEN max(message = '${SETUP_FAILED_EVENT}') THEN max(CASE WHEN message = '${SETUP_STARTED_EVENT}' THEN ts END) END
      FROM events WHERE phone_id = phones.id AND ts >= coalesce(phones.last_started_at, phones.created_at)) END`;

const columns = `id, codespace_name, machine, state, state_detail, created_at, retention_at, idle_timeout_min,
  last_started_at, last_stopped_at, cores, retention_min, android_state, android_started_at, boot_started_at, boot_started_for, android_error, android_ready_at, boot_note, device_preset, play_store, android_version, ios_services, last_activity_at, location, runner_version, writable_system, writable_system_at,
  image_version, disk_free_mb, disk_total_mb, disk_checked_at,
  EXISTS(SELECT 1 FROM phone_keeps WHERE phone_id = phones.id) AS keeping,
  EXISTS(SELECT 1 FROM phone_setup_attempts WHERE phone_id = phones.id AND failed = 1) AS setup_failed,
  ${setupRetriedAt} AS setup_retried_at`;

export async function listPhones(userId: number, database: DatabaseQueries = asyncDb()): Promise<Phone[]> {
  const rows = (await database.execute({ sql: `SELECT ${columns} FROM phones WHERE user_id = ? AND state != 'deleted'
    ORDER BY CASE WHEN state = 'running' THEN 0 WHEN state IN ('booting', 'pending', 'stopping') THEN 1 ELSE 2 END,
      COALESCE(last_started_at, last_stopped_at, created_at) DESC, id`, args: [userId] })).rows as unknown as Omit<Phone, "name">[];
  return rows.map(row => ({ ...row, name: phoneName(row.id) }));
}

export async function findPhone(userId: number, id: string): Promise<Phone | undefined> {
  const row = (await asyncDb().execute({ sql: `SELECT ${columns} FROM phones WHERE user_id = ? AND id = ? AND state != 'deleted'`, args: [userId, id] })).rows[0] as unknown as Omit<Phone, "name"> | undefined;
  return row && { ...row, name: phoneName(row.id) };
}

export function phoneCard(phone: Phone): PhoneRow {
  const status = phoneStatus(phone);
  const region = regionLabel(phone.location);
  return {
    id: phone.id,
    name: phone.name,
    state: status.kind,
    statusLabel: status.label,
    thumbDim: status.kind !== "running",
    screenReady: status.kind === "running",
    screen: devicePreset(phone.device_preset)?.short ?? "Generic",
    wide: isWide(phone.device_preset),
    meta: [
      ["Status", status.title],
      ["Machine", "4-core · 16 GB"],
      ...(region ? [["Region", region] as [string, string]] : []),
      // Only while -writable-system is on (docs/writable-system-plan.md).
      ...(phone.writable_system ? [["System", "Writable"] as [string, string]] : []),
    ],
    foot: { ghost: "Stop", primary: "Open phone" },
  };
}

/** The newest activity of a phone, newest first. eventRow makes a Log tab row of each event. */
export async function phoneEvents(userId: number, id: string): Promise<StoredEvent[]> {
  return (await asyncDb().execute({ sql: `SELECT id, ts, kind, message, meta FROM events WHERE user_id = ? AND phone_id = ?
    ORDER BY ts DESC, id DESC LIMIT 50`, args: [userId, id] })).rows as unknown as StoredEvent[];
}
