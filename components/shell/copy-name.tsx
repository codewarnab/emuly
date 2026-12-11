"use client";
import { useEffect, useState } from "react";
import { copyText, useToast } from "@/components/ui/ui-provider";
import s from "@/components/console.module.css";

/** The phone name in the breadcrumb. A copy button shows on hover or keyboard focus. */
export function CopyName({ name }: { name: string }) {
  const notify = useToast();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <span className={s.copyName}>
      <span className={s.on} aria-current="page">{name}</span>
      <button
        type="button"
        className={s.copyNameBtn}
        data-done={done || undefined}
        aria-label={done ? "Copied" : `Copy ${name}`}
        title={done ? "Copied" : "Copy name"}
        onClick={() => { void copyText(name, notify, "Copied phone name").then((ok) => { if (ok) setDone(true); }); }}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          {done
            ? <path d="M3.5 8.5l3 3 6-7" />
            : <><rect x="5.5" y="5.5" width="8" height="8" rx="1.8" /><path d="M10.5 3.5v-.2A1.8 1.8 0 0 0 8.7 1.5H4.3a1.8 1.8 0 0 0-1.8 1.8v4.4a1.8 1.8 0 0 0 1.8 1.8h.2" /></>}
        </svg>
      </button>
    </span>
  );
}
