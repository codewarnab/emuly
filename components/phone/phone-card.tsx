import { phoneHref } from "@/lib/shared/keyboard";
import Link from "next/link";
import { PhoneCardMenu } from "@/components/phone/phone-card-menu";
import { Button } from "@/components/ui/button";
import s from "@/components/console.module.css";
import { PILL_LABEL } from "@/components/ui/pill";
import c from "@/components/phone/phone-card.module.css";
import { ArrowRight, Clock, Cpu, MapPin, Smartphone, Wrench, type LucideIcon } from "lucide-react";
import type { PhoneRow } from "@/lib/shared/fixtures";
import { PhoneMutation, KeepPhone } from "@/components/phone/phone-mutations";
import type { Retention } from "@/lib/data/retention";
import { PhonePreview } from "@/components/phone/phone-preview";

export function Thumb({ dim, sbRight = "5G", id, ready, wide }: { dim?: boolean; sbRight?: string; id?: string; ready?: boolean; wide?: boolean }) {
  return (
    <PhonePreview id={id} ready={ready} wide={wide}>
      <div className={`${s.scr} ${dim ? s.scrDim : ""}`}>
        <div className={s.sb}>
          <span>9:41</span>
          <span>{sbRight}</span>
        </div>
        <div className={s.tm}>9:41</div>
        <div className={s.aps}>
          <i />
          <i />
          <i />
          <i />
          <i />
          <i />
          <i />
          <i />
        </div>
      </div>
    </PhonePreview>
  );
}


const META_ICONS: Record<string, LucideIcon> = { Machine: Cpu, Region: MapPin, System: Wrench };

/** One phone on the Phones page: a small device that shows the phone's state, its specs and its two main actions. */
export function PhoneCard({ phone, controlState, retention, codespace = null, showScreen = false }: { phone: PhoneRow; on?: boolean; showScreen?: boolean; controlState?: string; retention?: Retention | null; codespace?: string | null }) {
  const noCodespace = controlState === "error" && !codespace;
  const status = phone.meta.find(([key]) => key === "Status")?.[1];
  const facts = phone.meta.filter(([key]) => key !== "Status");
  return (
    <article className={c.card} data-state={phone.state} data-wide={phone.wide || undefined} aria-labelledby={`name-${phone.id}`}>
      <span className={c.aura} aria-hidden />
      <Link href={phoneHref(phone.id)} className={c.device} tabIndex={-1} aria-hidden>
        <span className={c.tilt}>
        <PhonePreview id={phone.id} ready={phone.screenReady} wide={phone.wide} className={c.frame} imageClassName={c.shot}>
          <span className={c.screen}>
            <span className={c.clock}>9:41</span>
            <span className={c.apps}>{Array.from({ length: 8 }, (_, i) => <i key={i} style={{ "--i": i } as React.CSSProperties} />)}</span>
          </span>
        </PhonePreview>
        <span className={c.island} />
        <span className={c.glare} />
        {phone.state === "stopped" && <span className={c.sleep}><i>z</i><i>z</i><i>z</i></span>}
        {(phone.state === "booting" || phone.state === "stopping") && <span className={c.scan} />}
        </span>
      </Link>
      <div className={c.main}>
        <div className={c.head}>
          <Link id={`name-${phone.id}`} href={phoneHref(phone.id)} className={c.name}>{phone.name}</Link>
          <PhoneCardMenu id={phone.id} codespace={codespace} />
        </div>
        <p className={c.status}><span className={c.dot} aria-hidden /><b>{phone.statusLabel ?? PILL_LABEL[phone.state]}</b>{status && <span>{status}</span>}</p>
        <ul className={c.facts}>
          {showScreen && phone.screen && <li><Smartphone size={13} aria-hidden />{phone.screen}</li>}
          {facts.map(([key, value]) => {
            const Icon = META_ICONS[key] ?? Cpu;
            return <li key={key} title={key}><Icon size={13} aria-hidden />{value}</li>;
          })}
        </ul>
        {retention && <div className={c.retention} data-warning={retention.warning || undefined}>
          <Clock size={13} aria-hidden /><span>{retention.message}</span>
          {retention.canKeep && controlState !== "keeping" && <KeepPhone id={phone.id} />}
        </div>}
        <p id={`controls-${phone.id}`} className={s.srOnly}>Phone controls are not connected yet. Your codespace keeps the phone when stopped.</p>
        <div className={c.foot}>
          {noCodespace ? <span className={c.hint}>Use ⋯ to delete it.</span>
            : controlState ? <PhoneMutation id={phone.id} state={controlState} /> : <Button tiny variant="ghost" disabled aria-describedby={`controls-${phone.id}`}>{phone.state === "stopped" ? "Wake" : "Stop"}</Button>}
          <Link href={phoneHref(phone.id)} className={c.open}>Open phone<ArrowRight size={15} aria-hidden /></Link>
        </div>
      </div>
    </article>
  );
}
