"use client";
import { useEffect, useState } from "react";
import { browserSupportsWebAuthn, cancelled, passkeyMessage, PasskeyError, signInWithPasskey } from "./passkey-client";
import s from "@/components/console.module.css";

export type PasskeyLook = "primary" | "secondary" | "link";

/** One passkey sign-in control. Renders nothing where the browser has no WebAuthn. */
export function PasskeyLogin({ next, look, label = "Sign in with passkey" }: { next: string | null; look: PasskeyLook; label?: string }) {
  const [supported, setSupported] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => { setSupported(browserSupportsWebAuthn()); }, []);

  async function signIn() {
    setMessage("");
    setPending(true);
    try {
      window.location.assign(await signInWithPasskey(next));
    } catch (error) {
      setPending(false);
      if (cancelled(error)) return;
      setMessage(passkeyMessage(error instanceof PasskeyError ? error.code : error instanceof Error ? error.name : ""));
    }
  }

  if (!supported) return null;
  const className = look === "primary" ? s.gh : look === "secondary" ? s.ghAlt : s.passkeyLink;
  return <>
    <button type="button" className={className} disabled={pending} onClick={() => void signIn()}>
      {look !== "link" && <KeyIcon />}
      {pending ? "Waiting for passkey…" : label}
    </button>
    {message && <p className={s.loginError} role="alert">{message}</p>}
  </>;
}

function KeyIcon() {
  return <svg width="16" height="16" viewBox="0 0 256 256" fill="currentColor" aria-hidden>
    <path d="M160 16a80.1 80.1 0 0 0-76.1 105.2l-55.6 55.5A8 8 0 0 0 26 182v40a8 8 0 0 0 8 8h40a8 8 0 0 0 8-8v-16h16a8 8 0 0 0 8-8v-16h16a8 8 0 0 0 5.7-2.3l7.1-7.2A80 80 0 1 0 160 16Zm20 76a20 20 0 1 1 20-20 20 20 0 0 1-20 20Z" />
  </svg>;
}
