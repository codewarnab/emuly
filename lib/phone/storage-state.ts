import { LOW_DISK_GB, PHONE_IMAGE_VERSION } from "../shared/phone-images.ts";

/**
 * Whether a phone should show a low-storage message, and which one (docs/phone-image-versioning.md).
 * The rule: show a message only when we are sure. Every unknown gives "none", because a false
 * "old image" message makes a user delete a good phone, while a missed one leaves today's install error.
 *
 *   old   older codespace image and low disk: a new phone frees about 11 GB
 *   full  current image and low disk: the user's own files fill it
 */
export type StorageState = { kind: "none" } | { kind: "old" | "full"; freeGb: number; totalGb: number };

export type StorageInput = {
  image_version?: number | null;
  disk_free_mb?: number | null;
  disk_total_mb?: number | null;
  disk_checked_at?: string | null;
};

/** Values older than this give "none": the runner updater refreshes them every 10 min on a running phone. */
export const STORAGE_FRESH_MS = 30 * 60_000;

const NONE: StorageState = { kind: "none" };

/** Pure: no I/O and no clock. */
export function storageState(phone: StorageInput, now: number): StorageState {
  const version = phone.image_version;
  const free = phone.disk_free_mb;
  const total = phone.disk_total_mb;
  const at = phone.disk_checked_at ? Date.parse(phone.disk_checked_at) : NaN;
  if (typeof version !== "number" || typeof free !== "number" || typeof total !== "number") return NONE;
  if (!Number.isFinite(at) || now - at > STORAGE_FRESH_MS || at - now > 60_000) return NONE;
  if (free >= LOW_DISK_GB * 1024 || free < 0 || total <= 0 || free > total) return NONE;
  const sizes = { freeGb: Math.round(free / 1024 * 10) / 10, totalGb: Math.round(total / 1024) };
  // A version above this server's (an old deploy) counts as current: it never gives "old".
  return { kind: version < PHONE_IMAGE_VERSION ? "old" : "full", ...sizes };
}

/** EMULY_STORAGE_NOTICE: off (default), shadow (log only), on (users see it). The one kill switch. */
export type StorageNoticeMode = "off" | "shadow" | "on";

export function storageNoticeMode(value = process.env.EMULY_STORAGE_NOTICE): StorageNoticeMode {
  return value === "on" || value === "shadow" ? value : "off";
}

/** What users see: the state only when the switch is on, else "none". */
export function visibleStorageState(phone: StorageInput, now: number, mode = storageNoticeMode()): StorageState {
  return mode === "on" ? storageState(phone, now) : NONE;
}
