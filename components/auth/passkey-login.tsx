"use client";
import { useEffect, useState } from "react";
import {
  browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, cancelled, passkeyMessage, PasskeyError, signInWithPasskey,
} from "./passkey-client";
import s from "@/components/console.module.css";

/** "Sign in with passkey" next to GitHub, plus autofill where the browser has it (WebAuthn conditional UI). */
export function PasskeyLogin({ next }: { next: string | null }) {
  const [support, setSupport] = useState<"none" | "button" | "autofill">("none");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let live = true;
    void (async () => {
      if (!browserSupportsWebAuthn()) return;
      const autofill = await browserSupportsWebAuthnAutofill();
      if (!live) return;
      setSupport(autofill ? "autofill" : "button");
      // The autofill request waits in the background until the user picks a passkey.
      if (autofill) void finish(signInWithPasskey(next, true));
    })();
    return () => { live = false; };
  }, [next]);

  async function finish(attempt: Promise<string>) {
    try {
      const destination = await attempt;
      setPending(true);
      window.location.assign(destination);
    } catch (error) {
      if (cancelled(error)) return;
      setMessage(passkeyMessage(error instanceof PasskeyError ? error.code : error instanceof Error ? error.name : ""));
    }
  }

  if (support === "none") return null;
  return <div className={s.passkeyLogin}>
    {support === "autofill" && <label className={s.passkeyField}>
      <span>Saved passkey</span>
      {/* "webauthn" is the WebAuthn autofill token from the HTML spec; the lint rule's list predates it. */}
      {/* oxlint-disable-next-line jsx-a11y/autocomplete-valid */}
      <input name="username" autoComplete="username webauthn" placeholder="Choose a passkey" readOnly={pending} />
    </label>}
    <button type="button" className={s.passkeyButton} disabled={pending} onClick={() => {
      setMessage("");
      void finish(signInWithPasskey(next));
    }}>
      <svg width="16" height="16" viewBox="0 0 256 256" fill="currentColor" aria-hidden>
        <path d="M160 16a80.1 80.1 0 0 0-76.1 105.2l-55.6 55.5A8 8 0 0 0 26 182v40a8 8 0 0 0 8 8h40a8 8 0 0 0 8-8v-16h16a8 8 0 0 0 8-8v-16h16a8 8 0 0 0 5.7-2.3l7.1-7.2A80 80 0 1 0 160 16Zm20 76a20 20 0 1 1 20-20 20 20 0 0 1-20 20Z" />
      </svg>
      {pending ? "Signing in…" : "Sign in with passkey"}
    </button>
    {message && <p className={s.loginError} role="alert">
      {message}
    </p>}
  </div>;
}
