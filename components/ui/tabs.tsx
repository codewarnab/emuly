"use client";
import { useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PHONE_TABS, phoneTabHref } from "@/lib/shared/keyboard";
import s from "@/components/console.module.css";
export const TABS = PHONE_TABS;
export type Tab = (typeof TABS)[number];
const labels: Record<Tab, string> = { log: "Activity log", apps: "Apps", danger: "Danger" };
export function Tabs({ active, phoneId, apps = true }: { apps?: boolean; active: Tab; phoneId: string }) {
  const tabs: readonly Tab[] = apps ? TABS : TABS.filter(tab => tab !== "apps");
  const router = useRouter();
  const refs = useRef<(HTMLAnchorElement | null)[]>([]);
  return <nav role="tablist" className={s.tabs} aria-label="Phone" onKeyDown={event => {
    const index = tabs.indexOf(active);
    const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault(); refs.current[next]?.focus();
    router.push(phoneTabHref(phoneId, tabs[next]!), { scroll: false });
  }}>
    {tabs.map((value, index) => <Link ref={node => { refs.current[index] = node; }} key={value} role="tab" id={`tab-${value}`} aria-controls={`panel-${value}`} aria-selected={value === active} tabIndex={value === active ? 0 : -1} href={phoneTabHref(phoneId, value)} scroll={false} className={`${value === active ? s.on : ""} ${value === "danger" ? s.dangerTab : ""}`}>{labels[value]}</Link>)}
  </nav>;
}
