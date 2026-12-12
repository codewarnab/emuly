"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Cloud, Fingerprint, KeyRound, Laptop, LockKeyhole, Plus, ScanFace, ShieldCheck, Smartphone, type LucideIcon } from "lucide-react";
import type { PasskeySummary } from "@/lib/auth/passkeys";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/ui-provider";
import { removePasskey } from "@/app/actions/passkeys";
import { addPasskey, addPasskeyMessage, cancelled, signalAccepted } from "@/components/auth/passkey-client";
import s from "@/components/console.module.css";

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const when = (value: string) => DATE.format(new Date(value));

/** One glyph and tint for each common passkey provider. */
const METHODS: Record<string, { icon: LucideIcon; tint: string }> = {
  "Windows Hello": { icon: ScanFace, tint: "#0a66c2" },
  "iCloud Keychain": { icon: Cloud, tint: "#5b6472" },
  "Google Password Manager": { icon: KeyRound, tint: "#1a73e8" },
  "Chrome on Mac": { icon: Laptop, tint: "#5b6472" },
  "1Password": { icon: LockKeyhole, tint: "#0572ec" },
  Bitwarden: { icon: ShieldCheck, tint: "#175ddc" },
  Dashlane: { icon: ShieldCheck, tint: "#0e353d" },
  NordPass: { icon: LockKeyhole, tint: "#2b6a5b" },
  "Samsung Pass": { icon: Fingerprint, tint: "#1428a0" },
};
const method = (name: string) => METHODS[name] ?? { icon: Smartphone, tint: "#5b6472" };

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
  const add = () => void run(async () => {
    try { await addPasskey(); notify("Passkey saved"); }
    catch (error) { if (!cancelled(error)) setMessage(addPasskeyMessage(error)); }
  });
  return <div className={s.passkeys}>
    <div className={s.passkeysHead}>
      <p>Sign in with your face, fingerprint or phone.</p>
      {passkeys.length > 0 && <button type="button" className={s.passkeyAdd} disabled={pending} onClick={add}><Plus size={14} aria-hidden="true" />Add</button>}
    </div>
    {passkeys.length === 0 ? <div className={s.passkeysEmpty}>
      <KeyRound size={20} aria-hidden="true" />
      <p>No passkeys yet.</p>
      <Button tiny disabled={pending} onClick={add}>Add a passkey</Button>
    </div> : <ul className={s.passkeyList}>
      {passkeys.map(passkey => { const { icon: Icon, tint } = method(passkey.name); return <li key={passkey.id}>
        <span className={s.passkeyIcon} style={{ "--tint": tint } as React.CSSProperties}><Icon size={16} strokeWidth={1.75} aria-hidden="true" /></span>
        <div>
          <strong>{passkey.name}</strong>
          <small>Added {when(passkey.createdAt)} · {passkey.lastUsedAt ? `Last used ${when(passkey.lastUsedAt)}` : "Not used yet"}</small>
        </div>
        <button type="button" className={s.passkeyRemove} disabled={pending} onClick={() => {
          if (!window.confirm(`Remove ${passkey.name}? You cannot sign in with it after this.`)) return;
          void run(async () => {
            try {
              const result = await removePasskey(passkey.id);
              if (!result.ok) { setMessage(result.message ?? ""); return; }
              notify("Passkey removed");
              void signalAccepted(result.userHandle, result.accepted);
            } catch {
              setMessage("The passkey was not removed. Check your connection and try again.");
            }
          });
        }}>Remove</button>
      </li>; })}
    </ul>}
    {message && <p className={s.webhookError} role="alert">{message}</p>}
  </div>;
}
