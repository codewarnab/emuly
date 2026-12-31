"use client";
import { useRef, useState, type ReactNode } from "react";
import { Select as Base } from "@base-ui/react/select";
import s from "./select.module.css";

export type SelectOption = { value: string; label: string; note?: string; disabled?: boolean };

/** A dropdown for a short, fixed list. `note` is a dim detail at the right of an option.
    `renderPreview` draws the option under the pointer or the arrow keys, beside the list. */
export function Select({ id, describedBy, value, onChange, options, renderPreview }: { id: string; describedBy?: string; value: string; onChange: (value: string) => void; options: readonly SelectOption[]; renderPreview?: (value: string) => ReactNode }) {
  const root = useRef<HTMLSpanElement>(null);
  const [highlighted, setHighlighted] = useState<string>();
  return <span className={s.root} ref={root}>
    <Base.Root items={options} value={value} modal={false} onItemHighlighted={(next: string | undefined) => setHighlighted(next)} onValueChange={next => { if (next !== null) onChange(next); }}>
      <Base.Trigger id={id} aria-describedby={describedBy} className={s.trigger}>
        <Base.Value className={s.value} />
        <Base.Icon className={s.icon}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="m5 6.2 3-3 3 3M5 9.8l3 3 3-3" /></svg>
        </Base.Icon>
      </Base.Trigger>
      {/* Not in <body>: a modal <dialog> covers and blocks everything outside it. Fixed, so the dialog does not clip the list. */}
      <Base.Portal container={root}>
        <Base.Positioner className={s.positioner} positionMethod="fixed" side="bottom" align="end" sideOffset={6} collisionPadding={8} alignItemWithTrigger={false}>
          <Base.Popup className={s.popup}>
            {renderPreview?.(highlighted ?? value)}
            <Base.List className={s.list}>
              {options.map(option => <Base.Item key={option.value} value={option.value} disabled={option.disabled} className={s.item}>
                <span className={s.check}><Base.ItemIndicator>
                  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3.2 3L13 4.5" /></svg>
                </Base.ItemIndicator></span>
                <Base.ItemText>{option.label}</Base.ItemText>
                {option.note && <small>{option.note}</small>}
              </Base.Item>)}
            </Base.List>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  </span>;
}
