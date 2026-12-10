"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { CornerDownLeft, Search, type LucideIcon } from "lucide-react";
import { visibleCommandGroups } from "@/lib/shared/keyboard";
import { useToast } from "@/components/ui/ui-provider";
import s from "@/components/shell/command-palette.module.css";

export type PaletteCommand = {
  id: string; label: string; hint: string; run: () => void; group: string; icon: LucideIcon;
  reason?: string; keywords?: string; more?: boolean;
};
export type PaletteContext = { name: string } | undefined;
const EXIT_MS = 140;

function Keys({ value }: { value: string }) {
  return <span className={s.keys}>{value.split(" ").map((key, i) => <kbd key={i}>{key === "Enter" ? "↵" : key}</kbd>)}</span>;
}

export function CommandPalette({ commands, context, close }: { commands: PaletteCommand[]; context: PaletteContext; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const glow = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [closing, setClosing] = useState(false);
  const [pressed, setPressed] = useState<string | null>(null);
  const notify = useToast();

  // Open before the layout effects below, so rows have a size when the highlight measures them.
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current!;
    dialog.showModal();
    window.dispatchEvent(new Event("emuly:top-layer"));
    input.current?.focus();
    return () => { dialog.close(); previous?.focus(); };
  }, []);

  const searching = query.trim() !== "";
  const { groups, ordered, hidden } = visibleCommandGroups(commands, query);
  const selected = ordered[Math.min(index, Math.max(0, ordered.length - 1))];

  // One highlight glides between rows instead of each row lighting up on its own.
  useLayoutEffect(() => {
    const highlight = glow.current;
    const row = selected && document.getElementById(`command-${selected.id}`);
    if (!highlight) return;
    if (!row) { highlight.style.opacity = "0"; return; }
    highlight.style.opacity = "1";
    highlight.style.transform = `translateY(${row.offsetTop}px)`;
    highlight.style.height = `${row.offsetHeight}px`;
    row.scrollIntoView({ block: "nearest" });
  }, [selected, query]);

  // The list grows and shrinks smoothly when results change.
  useLayoutEffect(() => {
    const box = list.current, content = inner.current;
    if (!box || !content) return;
    const fit = () => { box.style.height = `${content.offsetHeight}px`; };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  function dismiss(after?: () => void) {
    if (closing) return;
    setClosing(true);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(() => { close(); after?.(); }, reduce ? 0 : EXIT_MS);
  }
  function run(item: PaletteCommand) {
    if (item.reason) { notify(item.reason); return; }
    setPressed(item.id);
    dismiss(item.run);
  }
  function move(step: number) {
    setIndex(value => (value + step + ordered.length) % Math.max(1, ordered.length));
  }

  return <dialog ref={ref} className={s.palette} data-closing={closing || undefined} aria-label="Command menu"
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onClick={event => { if (event.target === ref.current) dismiss(); }}
    onKeyDown={event => {
      if (event.target !== input.current) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); move(event.key === "ArrowDown" ? 1 : -1); }
      if (event.key === "Tab") { event.preventDefault(); move(event.shiftKey ? -1 : 1); }
      if (event.key === "Enter" && selected) { event.preventDefault(); run(selected); }
    }}>
    <div className={s.panel}>
      <label className={s.searchRow}>
        <Search size={17} aria-hidden className={s.searchIcon} />
        {context && <span className={s.scope}>{context.name}</span>}
        <input ref={input} className={s.search} aria-label="Search commands" role="combobox" aria-expanded="true" aria-controls="command-options" aria-autocomplete="list"
          aria-activedescendant={selected ? `command-${selected.id}` : undefined} spellCheck={false} autoComplete="off"
          placeholder={context ? "Search commands or phones…" : "Type a command or search…"} value={query}
          onChange={event => { setQuery(event.target.value); setIndex(0); }} />
        <button type="button" className={s.esc} onClick={() => dismiss()} aria-label="Close command menu">esc</button>
      </label>
      <div ref={list} id="command-options" role="listbox" aria-label="Commands" className={s.list}>
        <div ref={inner} className={s.inner}>
          <div ref={glow} className={s.glow} aria-hidden />
          {groups.map(group => <div role="group" aria-labelledby={`group-${group.name}`} key={group.name} className={s.group}>
            <p id={`group-${group.name}`} className={s.groupName}>{group.name}</p>
            {group.items.map(item => {
              const Icon = item.icon;
              const order = ordered.indexOf(item);
              return <button type="button" tabIndex={-1} role="option" key={item.id} id={`command-${item.id}`}
                style={{ "--i": Math.min(order, 10) } as React.CSSProperties}
                aria-selected={item === selected} aria-disabled={!!item.reason} aria-describedby={item.reason ? `reason-${item.id}` : undefined}
                data-pressed={pressed === item.id || undefined}
                className={s.item} onMouseMove={() => { if (order !== index) setIndex(order); }} onClick={() => run(item)}>
                <span className={s.icon}><Icon size={16} strokeWidth={1.75} aria-hidden /></span>
                <span className={s.label}>{item.label}</span>
                {item.reason && <span id={`reason-${item.id}`} className={s.reason}>{item.reason}</span>}
                {item.hint && !item.reason && <Keys value={item.hint} />}
              </button>;
            })}
          </div>)}
          {!ordered.length && <div className={s.empty}>
            <span className={s.emptyIcon}><Search size={18} aria-hidden /></span>
            <p>No results for “{query.trim()}”</p><small>Try a phone name, a setting or “theme”.</small>
          </div>}
        </div>
      </div>
      <footer className={s.footer}>
        <span className={s.action} key={selected?.id ?? "none"}>
          {selected
            ? <>{selected.reason ? <span className={s.muted}>{selected.reason}</span> : <span>{selected.label}</span>}</>
            : <span className={s.muted}>{!searching && hidden > 0 ? `Type to search ${hidden} more` : "Nothing selected"}</span>}
        </span>
        <span className={s.legend}>
          {selected && !selected.reason && <span className={s.open}>Open <kbd><CornerDownLeft size={11} aria-hidden /></kbd></span>}
          <span className={s.sep} aria-hidden />
          <span>Move <kbd>↑</kbd><kbd>↓</kbd></span>
        </span>
      </footer>
    </div>
  </dialog>;
}
