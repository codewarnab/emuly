"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/ui-provider";
import { dismissPasskeyOffer } from "@/app/actions/passkeys";
import { addPasskey, addPasskeyMessage, browserSupportsWebAuthn, cancelled } from "./passkey-client";
import s from "@/components/console.module.css";

/** Shows once after a GitHub sign-in, for a user with no passkey, in a browser that has passkeys. */
export function PasskeyOffer() {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const notify = useToast();
  const router = useRouter();
  useEffect(() => { setOpen(browserSupportsWebAuthn()); }, []);
  if (!open) return null;

  async function close() {
    setOpen(false);
    await dismissPasskeyOffer();
    router.refresh();
  }
  return <div className={s.passkeyOffer} role="region" aria-label="Add a passkey">
    <p><strong>Sign in faster next time.</strong>
      <span>{message || "Add a passkey. Use Windows Hello, Touch ID, Face ID or your phone."}</span></p>
    <div className={s.passkeyActs}>
      <Button variant="ghost" disabled={pending} onClick={() => void close()}>Not now</Button>
      <Button disabled={pending} onClick={() => void (async () => {
        setPending(true); setMessage("");
        try {
          await addPasskey();
          notify("Passkey saved");
          await close();
        } catch (error) {
          if (!cancelled(error)) setMessage(addPasskeyMessage(error));
        } finally { setPending(false); }
      })()}>{pending ? "Waiting…" : "Add passkey"}</Button>
    </div>
  </div>;
}
