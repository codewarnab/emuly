"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { DEVICE_PRESETS, devicePreset } from "@/lib/shared/device-presets";
import { phoneSystemLabel, PHONE_HOST } from "@/lib/shared/phone-config";
import w from "./creating-phone.module.css";

/** Most creates take 2 to 4 s. After this long the text says that the wait is longer than normal. */
const SLOW_MS = 9_000;
const VIEW = { width: 380, height: 184 };
const parts = (preset: string, version: number) => [
  { label: `${PHONE_HOST.cores} cores`, side: -1, y: 48 },
  { label: phoneSystemLabel(preset, version), side: 1, y: 48 },
  { label: `${PHONE_HOST.memoryGB} GB RAM`, side: -1, y: 128 },
  { label: `${PHONE_HOST.diskGB} GB disk`, side: 1, y: 128 },
] as const;
const CHIP = { width: 92, height: 30 };

/** The waiting stage of the New phone dialog: the parts of the machine connect to the chosen phone while GitHub
    accepts the codespace. `href` is the page of the created phone, once there is one. */
export function CreatingPhone({ preset, version, href }: { preset: string; version: number; href?: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  return <div className={w.stage} data-done={href ? true : undefined}>
    <Drawing id={preset} version={version} />
    <div role="status" className={w.text}>
      <b>{href ? "Phone created" : "Making your phone"}</b>
      <span>{href ? <>Opening it now{/* A fallback: it shows only when the page does not open. */} <Link className={w.open} href={href}>Open phone</Link></> : slow ? "GitHub is slower than normal. Keep this page open." : "GitHub is preparing its codespace"}</span>
    </div>
  </div>;
}

function Drawing({ id, version }: { id: string; version: number }) {
  const preset = devicePreset(id) ?? DEVICE_PRESETS[0]!;
  const ratio = (preset.width ?? 1) / (preset.height ?? 2);
  // The shape of the chosen screen, as large as the space allows.
  const height = Math.min(164, 126 / ratio), width = height * ratio;
  const left = (VIEW.width - width) / 2, top = (VIEW.height - height) / 2;
  const columns = ratio > 1 ? 6 : 4, gap = width / (columns + .6);
  const rows = Math.max(2, Math.floor((height - 34) / gap));
  const icon = gap * .56;
  const startX = left + (width - (columns - 1) * gap) / 2, startY = top + (height - (rows - 1) * gap) / 2;
  const icons = Array.from({ length: columns * rows }, (_, index) => ({ column: index % columns, row: Math.floor(index / columns) }));
  const middle = VIEW.height / 2;
  return <svg className={w.art} viewBox={`0 0 ${VIEW.width} ${VIEW.height}`} aria-hidden="true">
    {parts(id, version).map((part, index) => {
      const chipX = part.side < 0 ? 6 : VIEW.width - 6 - CHIP.width;
      const from = part.side < 0 ? chipX + CHIP.width : chipX;
      const to = part.side < 0 ? left - 3 : left + width + 3;
      const end = middle + (part.y < middle ? -18 : 18);
      const bend = (from + to) / 2;
      const path = `M${from} ${part.y} C${bend} ${part.y} ${bend} ${end} ${to} ${end}`;
      return <g key={part.label} style={{ "--i": index, "--from": `${part.side * 14}px` } as React.CSSProperties}>
        <path className={w.wire} d={path} pathLength={1} />
        <path className={w.pulse} d={path} pathLength={1} />
        <g className={w.chip}>
          <rect x={chipX} y={part.y - CHIP.height / 2} width={CHIP.width} height={CHIP.height} rx={CHIP.height / 2} />
          <text x={chipX + CHIP.width / 2} y={part.y + 4} textAnchor="middle">{part.label}</text>
        </g>
      </g>;
    })}
    <rect className={w.glass} x={left} y={top} width={width} height={height} rx={14} />
    <rect className={w.track} x={left} y={top} width={width} height={height} rx={14} />
    <rect className={w.outline} x={left} y={top} width={width} height={height} rx={14} pathLength={1} />
    <g className={w.icons}>
      {icons.map(({ column, row }) => <rect key={`${column}-${row}`} style={{ "--i": column + row } as React.CSSProperties}
        x={startX + column * gap - icon / 2} y={startY + row * gap - icon / 2} width={icon} height={icon} rx={icon * .3} />)}
    </g>
    <g className={w.check}>
      <circle cx={VIEW.width / 2} cy={middle} r={21} />
      <path d={`M${VIEW.width / 2 - 8.5} ${middle + .5} l6 6 l11 -12`} pathLength={1} />
    </g>
  </svg>;
}
