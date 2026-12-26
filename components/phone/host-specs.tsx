"use client";
import type { ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import { DEVICE_PRESETS } from "@/lib/shared/device-presets";
import { FACTS, MARKS, type Support } from "./version-preview";
import s from "./host-specs.module.css";

const icon = (d: ReactNode) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;

const ICONS: Record<string, ReactNode> = {
  CPU: icon(<><rect x="6" y="6" width="12" height="12" rx="2" /><rect x="9.5" y="9.5" width="5" height="5" rx=".5" /><path d="M9 2.5v3M15 2.5v3M9 18.5v3M15 18.5v3M2.5 9h3M2.5 15h3M18.5 9h3M18.5 15h3" /></>),
  RAM: icon(<><rect x="2.5" y="7" width="19" height="9" rx="1.5" /><path d="M6.5 10v3M10 10v3M14 10v3M17.5 10v3M5 16v2.5M19 16v2.5" /></>),
  Disk: icon(<><ellipse cx="12" cy="6" rx="8" ry="3" /><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></>),
  Screen: icon(<><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18.5h2" /></>),
  // The robot head from Material Icons (Apache 2.0). Solid, because thin lines do not read as Android at this size.
  Android: <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85-.29-.15-.65-.06-.83.22l-1.88 3.24c-2.86-1.21-6.08-1.21-8.94 0L5.65 5.67c-.19-.29-.58-.38-.87-.2-.28.18-.37.54-.22.83L6.4 9.48C3.3 11.25 1.28 14.44 1 18h22c-.28-3.56-2.3-6.75-5.4-8.52zM7 15.25c-.69 0-1.25-.56-1.25-1.25s.56-1.25 1.25-1.25 1.25.56 1.25 1.25-.56 1.25-1.25 1.25zm10 0c-.69 0-1.25-.56-1.25-1.25s.56-1.25 1.25-1.25 1.25.56 1.25 1.25-.56 1.25-1.25 1.25z" /></svg>,
  // System tiles pick the icon by value: full access (root) or Google Play.
  "Full access": icon(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.5-2" /></>),
  "Google Play": icon(<path d="M7 4.5v15l12-7.5z" />),
  "Idle stop": icon(<><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2M9.5 2.5h5" /></>),
};

type Line = [Support, string];

/** The limits of one Android version, one short line each. */
function androidLimits(version: number): Line[] | string {
  const facts = FACTS[version];
  if (!facts) return "Android version";
  const lines: Line[] = [];
  if (facts.talkback === "no") lines.push(["no", "No TalkBack"]);
  if (facts.talkback === "part") lines.push(["part", "Agents cannot read TalkBack"]);
  if (facts.arm === "no") lines.push(["no", "No ARM-only apps"]);
  if (version !== 16) lines.push(["no", "No Google Play"]);
  if (version === 11) lines.push(["part", "Sound can be missing"]);
  return lines.length ? lines : "No known limits";
}

function tip(name: string, value: string): Line[] | string {
  if (name === "Android") return androidLimits(Number(value.replace("Android ", "")));
  if (value === "Google Play") return [["yes", "Play Store"], ["no", "No root access"], ["part", "Some apps refuse emulators"]];
  if (value === "Full access") return [["yes", "Root access"], ["no", "No Play Store"]];
  if (name === "Screen") {
    const preset = DEVICE_PRESETS.find(item => item.short === value);
    return preset?.width ? `${preset.width} × ${preset.height} pixels` : "Screen";
  }
  return { CPU: "Processor", RAM: "Memory", Disk: "Storage", "Idle stop": "Stops when nobody uses it" }[name] ?? name;
}

function Tip({ name, value }: { name: string; value: string }) {
  const content = tip(name, value);
  if (typeof content === "string") return content;
  return <ul>
    {content.map(([support, text]) => <li key={text} data-support={support}>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={MARKS[support]} /></svg>
      {text}
    </li>)}
  </ul>;
}

/** The phone and its host codespace as icon tiles. Hover, click or tap a tile to read its limits.
    `warn` lists the row keys to show in amber, such as "Disk" when it is low. */
export function HostSpecs({ rows, label = "Host", warn = [] }: { rows: Array<[string, string]>; label?: string; warn?: string[] }) {
  return <section className={s.specs} aria-label="Host codespace">
    {label && <h5>{label}</h5>}
    {/* One popover for all tiles, so only one is open and it slides from tile to tile.
        The payload is a string: a new object on each render makes the trigger update forever. */}
    <Popover.Root<string>>
      {({ payload: name = "" }) => <>
        <dl>
          {rows.map(([k, v]) => <div key={k} className={warn.includes(k) ? `${s.tile} ${s.warn}` : s.tile}>
            <dt>{k}</dt>
            <dd><Popover.Trigger className={s.trigger} payload={k} openOnHover delay={120} closeDelay={80}>
              <span className={s.icon}>{ICONS[v] ?? ICONS[k]}</span>
              {k === "Idle stop" ? `${v} idle` : v}
            </Popover.Trigger></dd>
          </div>)}
        </dl>
        <Popover.Portal>
          <Popover.Positioner className={s.positioner} side="top" sideOffset={6} collisionPadding={12}>
            <Popover.Popup className={s.popup} aria-label={name}>
              {rows.filter(([k]) => k === name).map(([k, v]) => <Tip key={k} name={k} value={v} />)}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </>}
    </Popover.Root>
  </section>;
}
