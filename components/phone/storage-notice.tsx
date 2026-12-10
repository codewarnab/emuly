import Link from "next/link";
import s from "../console.module.css";

/** Why a phone is low on disk. "old": made from the old, larger image, so a new phone frees about 20 GB. "full": the user's own files fill it. */
export type StorageState = { kind: "old" | "full"; freeGb: number };

/** Below this many GB free, the Disk tile turns amber and the notice shows. */
export const LOW_DISK_GB = 5;

/** The low-storage notice above the phone tabs. */
export function StorageNotice({ state, phoneId }: { state: StorageState; phoneId: string }) {
  const old = state.kind === "old";
  return <div role="status" className={s.syncNotice}>
    <svg className={s.syncIcon} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="7.5" width="19" height="9" rx="2.5" /><rect x="5" y="10" width="11" height="4" rx="1" fill="currentColor" stroke="none" />
    </svg>
    <span className={s.syncText}>
      {old ? `Only ${state.freeGb} GB left: older codespace image` : `Storage is almost full: ${state.freeGb} GB free`}
      <small>{old
        ? "New phones use a lighter image with 20 GB free."
        : "Delete apps or files that you do not need."}</small>
    </span>
    {old
      ? <Link className={s.syncAction} href="/app">Make a new phone</Link>
      : <Link className={s.syncAction} href={`/app/phones/${encodeURIComponent(phoneId)}?tab=apps`}>Open Apps</Link>}
  </div>;
}
