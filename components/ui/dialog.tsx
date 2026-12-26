"use client";
import { useEffect, useRef } from "react";
import s from "@/components/interaction.module.css";
export function Dialog({ title, close, children, className, drawer }: { title: string; close: () => void; children: React.ReactNode; className?: string; drawer?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = ref.current!;
    dialog.showModal();
    window.dispatchEvent(new Event("emuly:top-layer")); // ui-provider raises the toast stack above this dialog.
    dialog.querySelector<HTMLInputElement>("input")?.focus();
    return () => { dialog.close(); previous?.focus(); };
  }, []);
  // On phones a drawer follows the finger down from its top area and closes past a quarter of its height or on a fast flick.
  const drag = useRef<{ y: number; t: number; dy: number } | null>(null);
  const onPointerDown = (event: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = ref.current!;
    if (!drawer || !matchMedia("(max-width: 680px)").matches || (event.target as HTMLElement).closest("button, a, input, [role=listbox]")) return;
    if (event.clientY - dialog.getBoundingClientRect().top > 72) return;
    drag.current = { y: event.clientY, t: performance.now(), dy: 0 };
    dialog.setPointerCapture(event.pointerId);
    dialog.style.transition = "none";
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDialogElement>) => {
    if (!drag.current) return;
    const dy = event.clientY - drag.current.y;
    drag.current.dy = dy;
    ref.current!.style.transform = `translateY(${dy > 0 ? dy : dy / 6}px)`;
  };
  const onPointerUp = () => {
    const state = drag.current, dialog = ref.current!;
    if (!state) return;
    drag.current = null;
    const speed = state.dy / (performance.now() - state.t);
    const shut = state.dy > dialog.offsetHeight / 4 || (state.dy > 24 && speed > .5);
    dialog.style.transition = "transform .28s cubic-bezier(.32,.72,0,1)";
    dialog.style.transform = shut ? "translateY(100%)" : "";
    if (shut) setTimeout(close, 260);
  };
  return <dialog ref={ref} data-drawer={drawer || undefined} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} className={className ? `${s.dialog} ${className}` : s.dialog} aria-label={title} onKeyDown={event => {
    if (event.key !== "Tab") return;
    const controls = Array.from(ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), input, a[href], select, textarea, [tabindex="0"]'));
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }} onCancel={event => { event.preventDefault(); close(); }} onClick={event => { if (event.target === ref.current) close(); }}>
    <div className={s.dialogBody}><header><h2>{title}</h2><button onClick={close} aria-label={`Close ${title}`}>Esc</button></header>{children}</div>
  </dialog>;
}
