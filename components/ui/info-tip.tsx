"use client";
import { useEffect, useId, useRef, useState } from "react";
import s from "@/components/console.module.css";

/** A small "i" button. Hover, focus or click shows a short explanation. */
export function InfoTip({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const body = useRef<HTMLSpanElement>(null);
  // The tip is centred on the button. On a small screen it opens to the left of it.
  // Near the edge of a dialog or a scroll box, that box clips it,
  // so shift it sideways to stay inside the nearest clipping ancestor (or the window).
  const place = () => {
    const tip = body.current, anchor = root.current;
    if (!tip || !anchor) return;
    let box = { left: 0, right: window.innerWidth };
    for (let el = anchor.parentElement; el; el = el.parentElement) {
      if (getComputedStyle(el).overflowX !== "visible") { const r = el.getBoundingClientRect(); box = { left: Math.max(box.left, r.left), right: Math.min(box.right, r.right) }; break; }
    }
    // Measure with no shift. Without the transition off, the rect would be mid-animation.
    tip.style.transition = "none";
    tip.style.setProperty("--tip-shift", "0px");
    const r = tip.getBoundingClientRect(), pad = 8;
    tip.style.transition = "";
    const shift = r.left < box.left + pad ? box.left + pad - r.left : r.right > box.right - pad ? box.right - pad - r.right : 0;
    tip.style.setProperty("--tip-shift", `${Math.round(shift)}px`);
  };
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", close); };
  }, [open]);
  return <span className={s.infoTip} ref={root} data-open={open || undefined} onPointerEnter={place} onFocus={place}>
    <button type="button" aria-label={label} aria-describedby={id} aria-expanded={open}
      onClick={event => { event.preventDefault(); event.stopPropagation(); place(); setOpen(value => !value); }}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.3"/><path d="M8 7v4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/><circle cx="8" cy="4.8" r=".9" fill="currentColor"/></svg>
    </button>
    <span role="tooltip" id={id} ref={body} className={s.infoTipBody}>{children}</span>
  </span>;
}
