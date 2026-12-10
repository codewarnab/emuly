"use client";
import { useEffect, useRef, useState } from "react";
import s from "@/components/interaction.module.css";
import { Button } from "@/components/ui/button";
import { copyText, useToast } from "@/components/ui/ui-provider";

const SETUP_COPY_TOAST = "Prompt copied. Paste it into your coding agent";
const DEVICE_COPY_TOAST = "Prompt copied. Paste it into your coding agent, and it will give you a sign-in link";

export async function freshPrompt() {
  const response = await fetch("/v1/agent/setup-code", { method: "POST", cache: "no-store" });
  const body = await response.json().catch(() => ({}));
  if (response.status === 401) {
    if (typeof body.prompt !== "string") throw new Error("Could not make the sign-in prompt. Try again.");
    return { prompt: body.prompt as string, device: true };
  }
  if (!response.ok) throw new Error(body.message ?? "Could not make a setup code. Try again.");
  return { prompt: body.prompt as string, device: false };
}

/** Starts the clipboard write inside the click, with the text as a promise. The browser then
    keeps the copy even if the user switches tabs while the prompt loads. */
export async function copyPending(text: Promise<string>) {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) return false;
  const blob = text.then(value => new Blob([value], { type: "text/plain" }));
  await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
  return true;
}

export function CopyButton({ text, label = "Copy", toast = "Copied to the clipboard", description, className, prepareSetupPrompt = false }: {
  text: string;
  /** Toast text after a plain copy. */
  toast?: string;
  label?: string;
  description?: string;
  className?: string;
  prepareSetupPrompt?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [pending, setPending] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const notify = useToast();
  useEffect(() => () => clearTimeout(timer.current), []);
  const done = () => { setCopied(true); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(false), 2500); };
  async function copyPlain() {
    if (await copyText(text, notify, toast)) done();
  }

  // The setup prompt carries a one-time setup code, so it asks the server for a fresh one on each click.
  async function copySetup() {
    setPending(true);
    const fresh = freshPrompt();
    fresh.catch(() => {});
    try {
      let early = false;
      try { early = await copyPending(fresh.then(f => f.prompt)); } catch { early = false; }
      const { prompt, device } = await fresh;
      if (early) { notify(`${device ? DEVICE_COPY_TOAST : SETUP_COPY_TOAST}.`); done(); }
      else if (await copyText(prompt, notify, device ? DEVICE_COPY_TOAST : SETUP_COPY_TOAST)) done();
     ;
    }
    catch (error) { notify(error instanceof Error ? error.message : "Could not make a setup code."); }
    finally { setPending(false); }
  }

  const state = pending ? "pending" : copied ? "copied" : "idle";
  // Icon and label swap with a short blur and slide (after fancy's and SmoothUI's copy buttons).
  // Both labels sit in one grid cell, so the button keeps its width when the text changes.
  return <Button tiny className={`${s.copyButton} ${className ?? ""}`} data-state={state} aria-label={description ?? label} aria-busy={pending || undefined} disabled={pending} onClick={prepareSetupPrompt ? copySetup : copyPlain}>
    <span className={s.copyIcons} aria-hidden="true">
      <svg className={s.copyIconIdle} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
      <svg className={s.copyIconDone} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path pathLength="1" d="M4 12.5 9 17.5 20 6.5" /></svg>
      <svg className={s.copyIconBusy} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M21 12a9 9 0 1 1-6.2-8.56" /></svg>
    </span>
    <span className={s.copyLabels} aria-live="polite">
      <span className={s.copyLabelIdle}>{label}</span>
      <span className={s.copyLabelDone}>{pending ? "Preparing…" : "Copied"}</span>
    </span>
  </Button>;
}
