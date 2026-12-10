"use client";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import s from "@/components/interaction.module.css";
import { Dialog } from "@/components/ui/dialog";
type ToastItem = { id: number; message: string };
type GhostItem = { id: number; message: string; top: number; left: number; width: number };
type Remove = (id: number, ghost?: Omit<GhostItem, "id">) => void;
const ToastContext = createContext<(message: string) => void>(() => {});
export const useToast = () => useContext(ToastContext);

// Sonner's toast timing: transform .4s, opacity .4s, height .4s, box-shadow .2s, all with `ease`.
const MOTION_MS = 400;
const EASE = "ease";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function UIProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [ghosts, setGhosts] = useState<GhostItem[]>([]);
  const stack = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<number, number>());
  const sequence = useRef(0);
  const notify = useCallback((message: string) => {
    setToasts(items => [...items.slice(-2), { id: ++sequence.current, message }]);
  }, []);
  const remove = useCallback<Remove>((id, ghost) => {
    setToasts(items => items.filter(item => item.id !== id));
    if (ghost) setGhosts(items => [...items.filter(item => item.id !== id), { id, ...ghost }]);
  }, []);
  const [manualCopy, setManualCopy] = useState<string | null>(null);
  useEffect(() => {
    const open = (event: Event) => setManualCopy((event as CustomEvent<string>).detail);
    window.addEventListener(MANUAL_COPY_EVENT, open);
    return () => window.removeEventListener(MANUAL_COPY_EVENT, open);
  }, []);
  const clearGhost = useCallback((id: number) => setGhosts(items => items.filter(item => item.id !== id)), []);

  useEffect(() => {
    const reset = () => positions.current.clear();
    window.addEventListener("resize", reset);
    return () => window.removeEventListener("resize", reset);
  }, []);

  // The toasts that stay move as one piece, in the same 400ms `ease` pass as the toast that left.
  useLayoutEffect(() => {
    const node = stack.current;
    if (!node) return;
    const slots = Array.from(node.children).filter(
      (element): element is HTMLElement => element instanceof HTMLElement && element.hasAttribute("data-toast-id")
    );
    const before = new Map<HTMLElement, number>();
    for (const slot of slots) before.set(slot, slot.getBoundingClientRect().top);
    for (const slot of slots) for (const animation of slot.getAnimations()) animation.cancel();
    const animate = !reducedMotion();
    const next = new Map<number, number>();
    for (const slot of slots) {
      const id = Number(slot.dataset.toastId);
      const top = slot.getBoundingClientRect().top;
      next.set(id, top);
      const previous = positions.current.get(id);
      if (!animate || previous === undefined) continue;
      const offset = (before.get(slot) ?? top) - top;
      if (Math.abs(offset) < 1) continue;
      slot.animate(
        [{ transform: `translateY(${offset}px)` }, { transform: "translateY(0)" }],
        { duration: MOTION_MS, easing: EASE }
      );
    }
    positions.current = next;
  }, [toasts]);

  // The stack is a manual popover, so it sits in the top layer above an open modal dialog and its backdrop.
  // The top layer stacks in show order, so it shows again after each dialog opens and when a toast arrives.
  const raise = useCallback(() => {
    const element = stack.current;
    if (!element?.showPopover) return;
    if (element.matches(":popover-open")) element.hidePopover();
    element.showPopover();
  }, []);
  useEffect(() => {
    const later = () => requestAnimationFrame(raise);
    raise();
    window.addEventListener(TOP_LAYER_EVENT, later);
    return () => window.removeEventListener(TOP_LAYER_EVENT, later);
  }, [raise]);
  useLayoutEffect(() => { if (toasts.length && document.querySelector("dialog[open]")) raise(); }, [toasts.length, raise]);
  return <ToastContext value={notify}>{children}<div className={s.toasts} ref={stack} popover="manual" aria-live="polite" aria-relevant="additions">
    {ghosts.map(ghost => <ToastGhost key={ghost.id} {...ghost} clear={clearGhost} />)}
    {toasts.map(item => <div className={s.toastSlot} key={item.id} data-toast-id={item.id}>
      <Toast {...item} remove={remove} />
    </div>)}
  </div>{manualCopy !== null && <ManualCopy text={manualCopy} close={() => setManualCopy(null)} notify={notify} />}</ToastContext>;
}

function Toast({ id, message, remove }: ToastItem & { remove: Remove }) {
  const node = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const remaining = useRef(4000);
  const dismiss = useCallback(() => {
    const element = node.current;
    if (!element || reducedMotion()) { remove(id); return; }
    const rect = element.getBoundingClientRect();
    remove(id, { message, top: rect.top, left: rect.left, width: rect.width });
  }, [id, message, remove]);
  useLayoutEffect(() => {
    const element = node.current;
    if (!element || reducedMotion()) return;
    const animation = element.animate([
      { opacity: 0, transform: "translateY(100%)" },
      { opacity: 1, transform: "translateY(0)" }
    ], { duration: MOTION_MS, easing: EASE });
    return () => animation.cancel();
  }, []);
  useEffect(() => {
    if (paused) return;
    const started = Date.now();
    const timer = setTimeout(dismiss, remaining.current);
    return () => { clearTimeout(timer); remaining.current -= Date.now() - started; };
  }, [paused, dismiss]);
  return <div className={s.toast} data-timed ref={node} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
    <ToastIcon message={message} /><span>{message}</span><button aria-label="Dismiss notification" onClick={dismiss}><CloseIcon /></button>
  </div>;
}

const PROBLEM = /\b(could not|couldn't|cannot|can't|unavailable|failed|error|denied|invalid|not )/i;
function ToastIcon({ message }: { message: string }) {
  const problem = PROBLEM.test(message);
  return <i className={s.toastIcon} data-problem={problem || undefined} aria-hidden="true"><svg viewBox="0 0 16 16">{problem
    ? <path d="M8 4.5v4.2M8 11.2v.1" />
    : <path d="m4.6 8.3 2.3 2.2 4.5-4.8" />}</svg></i>;
}
const CloseIcon = () => <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7" /></svg>;

// The toast that leaves is copied at its last position, so it can slide out while the stack closes at the same time.
function ToastGhost({ id, message, top, left, width, clear }: GhostItem & { clear: (id: number) => void }) {
  const node = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = node.current;
    if (!element) { clear(id); return; }
    const animation = element.animate([
      { opacity: 1, transform: "translateY(0)" },
      { opacity: 0, transform: "translateY(100%)" }
    ], { duration: MOTION_MS, easing: EASE });
    animation.finished.then(() => clear(id), () => {});
    return () => animation.cancel();
  }, [id, clear]);
  return <div className={s.toast} ref={node} aria-hidden="true" style={{ position: "fixed", top, left, width, boxSizing: "border-box", pointerEvents: "none" }}>
    <ToastIcon message={message} /><span>{message}</span><button tabIndex={-1}><CloseIcon /></button>
  </div>;
}

export const TOP_LAYER_EVENT = "emuly:top-layer";
const MANUAL_COPY_EVENT = "emuly:manual-copy";
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

/** Older copy path. It works in some embedded browsers that block navigator.clipboard. */
function copyWithSelection(text: string) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  area.remove();
  return ok;
}

/** Copies the text. When the browser blocks both copy paths, it opens a dialog with the text selected. */
export async function copyText(text: string, notify: (message: string) => void, label = "Copied") {
  try { await navigator.clipboard.writeText(text); notify(`${label}.`); return true; }
  catch {
    if (copyWithSelection(text)) { notify(`${label}.`); return true; }
    window.dispatchEvent(new CustomEvent(MANUAL_COPY_EVENT, { detail: text }));
    return false;
  }
}

function ManualCopy({ text, close, notify }: { text: string; close: () => void; notify: (message: string) => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const node = area.current; if (node) { node.focus(); node.select(); } }, []);
  return <Dialog title="Copy it yourself" close={close}>
    <p className={s.manualCopyNote}>This browser blocked the copy button. The text is selected. Press <kbd>{isMac() ? "⌘" : "Ctrl"}</kbd> + <kbd>C</kbd> to copy it.</p>
    <textarea ref={area} className={s.manualCopyText} readOnly value={text} aria-label="Text to copy" rows={Math.min(8, text.split("\n").length + 1)}
      onFocus={event => event.target.select()}
      onCopy={() => { notify("Copied."); setTimeout(close, 150); }} />
  </Dialog>;
}
