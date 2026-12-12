"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, X } from "lucide-react";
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
  async function add() {
    setPending(true); setMessage("");
    try {
      await addPasskey();
      notify("Passkey saved");
      await close();
    } catch (error) {
      if (!cancelled(error)) setMessage(addPasskeyMessage(error));
    } finally { setPending(false); }
  }
  return <p className={s.passkeyOffer} role="status">
    <KeyRound size={14} aria-hidden />
    <span>{message || "Sign in faster with a passkey."}</span>
    <button type="button" className={s.passkeyOfferAdd} disabled={pending} onClick={() => void add()}>
      {pending ? "Waiting…" : "Add passkey"}
    </button>
    <button type="button" className={s.passkeyOfferClose} disabled={pending} aria-label="Dismiss" onClick={() => void close()}>
      <X size={14} aria-hidden />
    </button>
  </p>;
}
