"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { PasskeySummary } from "@/lib/auth/passkeys";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/ui-provider";
import { removePasskey } from "@/app/actions/passkeys";
import { addPasskey, addPasskeyMessage, cancelled } from "@/components/auth/passkey-client";
import s from "@/components/console.module.css";

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const when = (value: string) => DATE.format(new Date(value));

export function PasskeySettings({ passkeys }: { passkeys: PasskeySummary[] }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const notify = useToast();
  const router = useRouter();

  async function run(task: () => Promise<void>) {
    setPending(true); setMessage("");
    try { await task(); router.refresh(); }
    finally { setPending(false); }
  }
  return <div>
    <p>Sign in with one touch: Windows Hello, Touch ID, Face ID or your phone. GitHub still runs your phones.</p>
    {passkeys.length === 0 && <p>No passkeys yet.</p>}
    {passkeys.length > 0 && <ul className={s.passkeyList}>
      {passkeys.map(passkey => <li key={passkey.id}>
        <div>
          <strong>{passkey.name}</strong>
          <small>Added {when(passkey.createdAt)} · {passkey.lastUsedAt ? `Last used ${when(passkey.lastUsedAt)}` : "Not used yet"}</small>
        </div>
        <Button tiny variant="danger" disabled={pending} onClick={() => {
          if (!window.confirm(`Remove ${passkey.name}? You cannot sign in with it after this.`)) return;
          void run(async () => {
            const result = await removePasskey(passkey.id);
            if (result.ok) notify("Passkey removed"); else setMessage(result.message ?? "");
          });
        }}>Remove</Button>
      </li>)}
    </ul>}
    <Button disabled={pending} onClick={() => void run(async () => {
      try { await addPasskey(); notify("Passkey saved"); }
      catch (error) { if (!cancelled(error)) setMessage(addPasskeyMessage(error)); }
    })}>Add a passkey</Button>
    {message && <p className={s.webhookError} role="status">{message}</p>}
  </div>;
}
