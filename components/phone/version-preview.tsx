import { ANDROID_VERSIONS } from "@/lib/shared/phone-images";
import p from "./device-preview.module.css";

export type Support = "yes" | "part" | "no";
/** What differs between the images. Keep in step with "Android version" in content/skills/emuly-playbook/SKILL.md. */
export const FACTS: Record<number, { year: number; arm: Support; talkback: Support }> = {
  16: { year: 2025, arm: "yes", talkback: "yes" },
  15: { year: 2024, arm: "yes", talkback: "part" },
  14: { year: 2023, arm: "yes", talkback: "yes" },
  13: { year: 2022, arm: "no", talkback: "yes" },
  12: { year: 2021, arm: "yes", talkback: "no" },
  11: { year: 2020, arm: "yes", talkback: "no" },
};
export const MARKS: Record<Support, string> = { yes: "m3 8.5 3.2 3L13 4.5", part: "M3.5 8h9", no: "m4.5 4.5 7 7m0-7-7 7" };

function Fact({ label, support }: { label: string; support: Support }) {
  return <li data-support={support}>
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={MARKS[support]} /></svg>
    {label}{support === "part" && <small>limited</small>}
  </li>;
}

/** The shown Android version: its number rolls into place, and the list says what works on it. */
export function VersionPreview({ shown }: { shown: string }) {
  const index = Math.max(0, ANDROID_VERSIONS.findIndex(item => String(item.version) === shown));
  const version = ANDROID_VERSIONS[index]!;
  const facts = FACTS[version.version];
  return <div className={p.preview} aria-hidden="true">
    <div className={p.number}>
      <div style={{ transform: `translateY(${-index * 100 / ANDROID_VERSIONS.length}%)` }}>
        {ANDROID_VERSIONS.map(item => <span key={item.version}>{item.version}</span>)}
      </div>
    </div>
    <p className={p.year}>{facts && `Released in ${facts.year}`}</p>
    <ul className={p.facts}>
      <Fact label="Google Play" support={version.playStore ? "yes" : "no"} />
      <Fact label="Apps with only ARM code" support={facts?.arm ?? "part"} />
      <Fact label="TalkBack" support={facts?.talkback ?? "part"} />
    </ul>
  </div>;
}
