"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import s from "@/components/console.module.css";

const ROWS = [
  { key: "loginDesign", label: "Design", options: ["swap", "quiet", "welcome"] },
  { key: "loginDevice", label: "Device", options: ["new", "passkey"] },
] as const;

/** Development only: switch between login designs and device states. */
export function LoginDevBar({ design, device }: { design: string; device: string }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const current: Record<string, string> = { loginDesign: design, loginDevice: device };
  function pick(key: string, value: string) {
    const query = new URLSearchParams(params);
    query.set(key, value);
    router.replace(`${path}?${query}`, { scroll: false });
  }
  return <div className={s.devBar}>
    {ROWS.map((row) => <span key={row.key}>
      <b>{row.label}</b>
      {row.options.map((option) => <button key={option} type="button" aria-pressed={current[row.key] === option}
        onClick={() => pick(row.key, option)}>{option}</button>)}
    </span>)}
  </div>;
}
