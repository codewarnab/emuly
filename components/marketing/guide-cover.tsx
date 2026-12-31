import { Bot, Box, ChartColumn, Layers, Play, Cloud, Cpu, Laptop, Plug, Smartphone, Terminal, type LucideIcon } from "lucide-react";
import s from "./article-page.module.css";

const topics: Record<string, [LucideIcon, string]> = {
  "/free-cloud-android-emulator-for-ai-agents": [Bot, "Agent"],
  "/claude-duet-android-emulator": [Bot, "Duet"],
  "/android-mcp-for-ai-agents": [Plug, "MCP"],
  "/test-apk-online": [Box, "APK"],
  "/android-emulator-in-github-codespaces": [Terminal, "Codespaces"],
  "/android-emulator-for-low-ram-laptop": [Laptop, "RAM"],
  "/android-emulator-without-vt-x": [Cpu, "VT-x"],
  "/android-emulator": [Layers, "11 to 17"],
  "/test-app-on-different-android-versions": [Layers, "11 to 17"],
  "/android-emulator-with-play-store": [Play, "Play Store"],
  "/ios-simulator-online": [Smartphone, "iPhone"],
  "/run-android-emulator-in-the-cloud-free": [Cloud, "Cloud"],
};

export function GuideCover({ path }: { path: string }) {
  // A version guide shows its number in place of an icon.
  const version = /^\/android-emulator\/android-(\d+)$/.exec(path)?.[1];
  const [Icon, label] = version ? [null, "Android"] as const : path.startsWith("/android-emulator/") ? [Bot, "Agent"] as const : topics[path] ?? [ChartColumn, "Compare"];
  return <svg className={s.cover} viewBox="0 0 360 280" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="screen" x2="0.8" y2="1">
        <stop stopColor="#96ccff" /><stop offset=".46" stopColor="#487df9" /><stop offset="1" stopColor="#1836a6" />
      </linearGradient>
      <linearGradient id="badge" x2=".7" y2="1">
        <stop stopColor="#fff" /><stop offset="1" stopColor="#ccdaff" />
      </linearGradient>
    </defs>
    <g stroke="#759aff" opacity=".7" transform="rotate(-22 180 140)">
      <ellipse cx="180" cy="140" rx="170" ry="66" strokeDasharray="4 5" />
      <ellipse cx="180" cy="140" rx="153" ry="53" />
    </g>
    <g transform="translate(218 132) rotate(14)">
      <rect x="-52" y="-105" width="116" height="218" rx="24" fill="#2f54bc" stroke="#759aff" />
      <rect x="-58" y="-108" width="116" height="218" rx="24" fill="#203e84" stroke="#c4ddff" strokeWidth="2" />
      <rect x="-52" y="-102" width="104" height="206" rx="19" fill="url(#screen)" />
      <rect x="-17" y="-95" width="34" height="8" rx="4" fill="#19367e" />
      <path d="M-52 40Q-20-16 52-38V-8Q-24 21-52 90" fill="white" opacity=".12" />
      <path d="M0-42Q6-6 36 0Q6 6 0 42Q-6 6-36 0Q-6-6 0-42" fill="white" />
      <path d="M-18 96H18" stroke="white" strokeLinecap="round" strokeWidth="3" />
    </g>
    <g transform="translate(104 155) rotate(-10)">
      <rect x="-52" y="-48" width="108" height="108" rx="25" fill="#6185e4" />
      <rect x="-54" y="-54" width="108" height="108" rx="25" fill="url(#badge)" stroke="white" strokeWidth="2" />
      {Icon ? <Icon x="-27" y="-37" size="54" color="#284eb6" strokeWidth={1.7} />
        : <text y="13" textAnchor="middle" fill="#284eb6" fontSize="58" fontWeight="750" letterSpacing="-3">{version}</text>}
      <text y="36" textAnchor="middle" fill="#294ea7" fontSize="14" fontWeight="700">{label}</text>
    </g>
    <g transform="translate(279 186)">
      <circle r="24" fill="#157970" />
      <circle cy="-3" r="23" fill="#55e2bf" stroke="#baffea" strokeWidth="2" />
      <path d="M-10-3L-3 4L10-10" stroke="#145456" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
    </g>
    <path d="M112 35Q114 49 126 51Q114 53 112 67Q110 53 98 51Q110 49 112 35M323 109l3 8 8 3-8 3-3 8-3-8-8-3 8-3Z" fill="#709aff" />
  </svg>;
}
