"use client";
import { useEffect, useState } from "react";
import { browserSupportsWebAuthn, cancelled, passkeyMessage, PasskeyError, signInWithPasskey } from "./passkey-client";
import s from "@/components/console.module.css";

/** A small "Sign in with passkey" link under the GitHub button. Renders nothing where the browser has no WebAuthn. */
export function PasskeyLogin({ next }: { next: string | null }) {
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
  return <>
    <button type="button" className={s.passkeyLink} disabled={pending} onClick={() => void signIn()}>
      <KeyIcon />
      {pending ? "Waiting for passkey…" : "Sign in with passkey"}
    </button>
    {message && <p className={s.loginError} role="alert">{message}</p>}
  </>;
}

function KeyIcon() {
  return <svg width="13" height="13" viewBox="0 0 256 256" fill="currentColor" aria-hidden>
    <path d="M160 16a80.1 80.1 0 0 0-76.1 105.2l-55.6 55.5A8 8 0 0 0 26 182v40a8 8 0 0 0 8 8h40a8 8 0 0 0 8-8v-16h16a8 8 0 0 0 8-8v-16h16a8 8 0 0 0 5.7-2.3l7.1-7.2A80 80 0 1 0 160 16Zm20 76a20 20 0 1 1 20-20 20 20 0 0 1-20 20Z" />
  </svg>;
}
