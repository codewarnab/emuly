"use client";
import { useEffect, useRef, useState } from "react";
import { CopyButton } from "@/components/ui/copy-button";
import { DIRECT_BLOCKED_HINT, DIRECT_BLOCKED_UI as ui } from "@/lib/phone/network-hint";
import s from "@/components/phone/network-notice.module.css";
import { NetworkDiagram } from "@/components/phone/network-diagram";

/** A small tag on the side of the page. A click opens short fix steps and a prompt for the user's agent. */
export function NetworkNotice({ onDirect }: { onDirect?: () => void }) {
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return <>
    <div className={s.peek} role="status">
      <button type="button" className={s.open} onClick={() => setOpen(true)}><span aria-hidden="true">⚠</span> {ui.peek}</button>
      <button type="button" className={s.hide} aria-label="Hide network notice" onClick={() => setHidden(true)}>×</button>
    </div>
    {open && <Sheet close={() => setOpen(false)} onDirect={onDirect && (() => { setOpen(false); onDirect(); })} />}
  </>;
}

const CLOSE_MS = 260;

/** A centered card on wide screens; on phones, a bottom drawer that the user can drag down to close. */
function Sheet({ close, onDirect }: { close: () => void; onDirect?: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  const drag = useRef<{ y: number; dy: number; t: number } | null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current!;
    dialog.showModal();
    return () => { dialog.close(); previous?.focus(); };
  }, []);

  const dismiss = () => {
    if (closing) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { close(); return; }
    setClosing(true);
    setTimeout(close, CLOSE_MS);
  };

  const onDown = (event: React.PointerEvent) => {
    if (!matchMedia("(max-width: 640px)").matches) return;
    drag.current = { y: event.clientY, dy: 0, t: performance.now() };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    ref.current!.style.transition = "none";
  };
  const onMove = (event: React.PointerEvent) => {
    if (!drag.current) return;
    const dy = event.clientY - drag.current.y;
    // Pull up resists; pull down follows the finger.
    drag.current.dy = dy;
    ref.current!.style.transform = `translateY(${dy > 0 ? dy : dy / 6}px)`;
  };
  const onUp = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const dialog = ref.current!;
    const speed = d.dy / Math.max(1, performance.now() - d.t);
    dialog.style.transition = "";
    if (d.dy > dialog.offsetHeight * 0.3 || speed > 0.6) { dialog.style.transform = ""; dismiss(); return; }
    dialog.style.transform = "";
  };

  // A click on the backdrop closes it; keyboard users close it with Esc (onCancel).
  // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
  return <dialog ref={ref} className={s.sheet} data-closing={closing || undefined} aria-label={ui.title}
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onClick={event => { if (event.target === ref.current) dismiss(); }}>
    <div className={s.grab} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      <span className={s.handle} aria-hidden="true" />
      <div className={s.hero}><NetworkDiagram /></div>
    </div>
    <div className={s.body}>
      <header className={s.head}>
        <h2>{ui.title}</h2>
        <button type="button" className={s.x} aria-label="Close" onClick={dismiss}>×</button>
      </header>
      {onDirect && <p className={`${s.line} ${s.directStep}`}>Connect straight from your computer. No settings. <button type="button" className={s.link} onClick={onDirect}>Show me</button></p>}
      {onDirect && <div className={`${s.or} ${s.directStep}`} aria-hidden="true">or</div>}
      <p className={s.line}>Set your DNS to 1.1.1.1, turn on Secure DNS, or try another network.</p>
      <CopyButton className={s.copy} text={ui.agentPrompt} label="Copy prompt for your agent" toast="Prompt copied. Paste it into your coding agent" />
      <footer className={s.sources}>
        <span>Sources</span>
        {DIRECT_BLOCKED_HINT.sources.map(source => <a key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.title.split(":")[0]}</a>)}
      </footer>
    </div>
  </dialog>;
}
