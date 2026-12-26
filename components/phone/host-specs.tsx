import type { ReactNode } from "react";
import s from "./host-specs.module.css";

/** The host codespace as 4 icon tiles: CPU, RAM, disk and idle stop. */
const icon = (d: ReactNode) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;

const ICONS: Record<string, ReactNode> = {
  CPU: icon(<><rect x="6" y="6" width="12" height="12" rx="2" /><rect x="9.5" y="9.5" width="5" height="5" rx=".5" /><path d="M9 2.5v3M15 2.5v3M9 18.5v3M15 18.5v3M2.5 9h3M2.5 15h3M18.5 9h3M18.5 15h3" /></>),
  RAM: icon(<><rect x="2.5" y="7" width="19" height="9" rx="1.5" /><path d="M6.5 10v3M10 10v3M14 10v3M17.5 10v3M5 16v2.5M19 16v2.5" /></>),
  Disk: icon(<><ellipse cx="12" cy="6" rx="8" ry="3" /><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></>),
  Screen: icon(<><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18.5h2" /></>),
  Android: icon(<><path d="M3.5 17.5a8.5 8.5 0 0 1 17 0zM7 9.8 5.2 6.7M17 9.8l1.8-3.1" /><path d="M8.5 14v.01M15.5 14v.01" /></>),
  // System tiles pick the icon by value: full access (root) or Google Play.
  "Full access": icon(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.5-2" /></>),
  "Google Play": icon(<path d="M7 4.5v15l12-7.5z" />),
  "Idle stop": icon(<><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2M9.5 2.5h5" /></>),
};

const TIPS: Record<string, string> = {
  "Full access": "You can change any part of Android. No Play Store.",
  "Google Play": "Sign in with Google and install apps from the Play Store. Some system changes are locked.",
};

/** `bare` drops the top rule and margin, for use inside a dialog. */
/** `warn` lists the row keys to show in amber, such as "Disk" when it is low. */
export function HostSpecs({ rows, label = "Host", bare = false, warn = [] }: { rows: Array<[string, string]>; label?: string; bare?: boolean; warn?: string[] }) {
  return <section className={bare ? `${s.specs} ${s.bare}` : s.specs} aria-label="Host codespace">
    {label && <h5>{label}</h5>}
    <dl>
      {rows.map(([k, v]) => <div key={k} className={warn.includes(k) ? `${s.tile} ${s.warn}` : s.tile}>
        <span className={s.icon}>{ICONS[v] ?? ICONS[k]}</span>
        <dt>{k}</dt>
        <dd title={TIPS[v] ?? k}>{k === "Idle stop" ? `${v} idle` : v}</dd>
      </div>)}
    </dl>
  </section>;
}
