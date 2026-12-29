export type StoredBoot = { android_started_at?: string | null; boot_started_at?: string | null; boot_started_for?: string | null };

/**
 * When this Android boot began. A sync that joins a boot writes a new android_started_at (the attempt id), so
 * that column tells only when the last attempt began.
 *
 * boot_started_at counts only for the attempt in boot_started_for. Every other write of android_started_at
 * begins a new boot, and needs no write of the two columns: their value then belongs to an older attempt. So a
 * stale start can never end a new boot, also when a server with older code writes the row during a deploy.
 * One exception: a join by older code during a deploy also looks like a new boot. The limit then starts again,
 * which is safe: the boot gets more time, never less.
 */
export function bootStartedAt(phone: StoredBoot): string | null {
  const current = phone.boot_started_for === phone.android_started_at;
  return (current ? phone.boot_started_at : null) ?? phone.android_started_at ?? null;
}
