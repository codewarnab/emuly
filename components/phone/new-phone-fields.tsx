"use client";
import { ClockIcon, CpuIcon, DownloadSimpleIcon, HardDriveIcon } from "@phosphor-icons/react";
import { AudioLines, MapPinned, Flower, MessageCircle, Search, ContactRound, Link2, LayoutGrid, Check, ChevronRight, Info } from "lucide-react";
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Usage } from "@/lib/data/usage";
import s from "@/components/console.module.css";
import { InfoTip } from "@/components/ui/info-tip";
import { Select } from "@/components/ui/select";
import { DEFAULT_DEVICE_PRESET, DEVICE_PRESETS } from "@/lib/shared/device-presets";
import { IDLE_MAX, IDLE_MIN, IDLE_PRESETS, idleLabel } from "@/lib/shared/idle";
import { ANDROID_VERSIONS, COMING_SOON_VERSIONS, DEFAULT_ANDROID_VERSION } from "@/lib/shared/phone-images";
import { phoneSystemLabel, DEFAULT_PLAY_STORE, PHONE_HOST } from "@/lib/shared/phone-config";
import { IOS_SERVICES } from "@/lib/shared/ios-services";
import { DevicePreview } from "./device-preview";
import { androidLimits, VersionPreview } from "./version-preview";
import f from "./new-phone-fields.module.css";

const TYPES = DEVICE_PRESETS.filter(item => item.id !== "iphone").map(item => ({ value: item.id, label: item.label, note: item.width ? `${item.width} × ${item.height}` : undefined }));
const VERSIONS = ANDROID_VERSIONS.map(item => {
  const soon = COMING_SOON_VERSIONS.includes(item.version);
  return { value: String(item.version), label: `Android ${item.version}`, disabled: soon, note: soon ? "Coming soon" : item.version === DEFAULT_ANDROID_VERSION ? "Default" : undefined };
});
/** True: the dialog shows the iPhone tab, but nobody can choose it. The API still accepts an iPhone. */
const IPHONE_SOON: boolean = true;
const IDLE = [...IDLE_PRESETS.map(minutes => ({ value: String(minutes), label: idleLabel(minutes) })), { value: "custom", label: "Custom", note: `${IDLE_MIN}–${IDLE_MAX} min` }];

/** The rows of the two platforms have different heights. The box goes from the old height to the new one, so the dialog does not jump. */
function useSmoothSwap(shown: unknown) {
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<number | null>(null);
  useLayoutEffect(() => {
    const from = before.current;
    before.current = null;
    if (from === null || !box.current || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const to = box.current.getBoundingClientRect().height;
    const timing = { duration: 260, easing: "cubic-bezier(.32, .72, 0, 1)" };
    const running = [
      // Clipped only while it moves: the tips of the rows open outside the box.
      box.current.animate([{ height: `${from}px`, overflow: "clip" }, { height: `${to}px`, overflow: "clip" }], timing),
      ...Array.from(box.current.children, row => row.animate([{ opacity: 0 }, { opacity: 1 }], timing)),
    ];
    return () => running.forEach(animation => animation.cancel());
  }, [shown]);
  /** Call before the change. During a move it gives the height of that moment, so a quick second press turns around there. */
  const hold = () => { before.current = box.current?.getBoundingClientRect().height ?? null; };
  return { box, hold };
}

/** The choices of the New phone dialog: a settings list with one line for each choice. */
export function NewPhoneFields({ defaultIdle, usage, stopped, pending, children }: {
  defaultIdle: number; usage: Usage; stopped: number; pending: boolean; children: ReactNode;
}) {
  const [ios, setIos] = useState(false);
  const [services, setServices] = useState<string[]>([]);
  const [androidPreset, setAndroidPreset] = useState(DEFAULT_DEVICE_PRESET);
  const [version, setVersion] = useState(DEFAULT_ANDROID_VERSION);
  const [play, setPlay] = useState(DEFAULT_PLAY_STORE);
  const [idle, setIdle] = useState((IDLE_PRESETS as readonly number[]).includes(defaultIdle) ? String(defaultIdle) : "custom");
  const [custom, setCustom] = useState(String(defaultIdle));
  const { box, hold } = useSmoothSwap(ios);
  const choosePlatform = (next: boolean) => { if (next !== ios) { hold(); setIos(next); } };
  const preset = ios ? "iphone" : androidPreset;
  return <>
    <div className={f.rows}>
      <div>
        <span id="np-platform">Platform{ios && <small className={f.system}>{phoneSystemLabel(preset)}</small>}</span>
        <div role="group" aria-labelledby="np-platform" className={f.platforms}>
          <button type="button" aria-pressed={!ios} onClick={() => choosePlatform(false)}>Android</button>
          <button type="button" aria-pressed={ios} disabled={IPHONE_SOON} onClick={() => choosePlatform(true)}>iPhone <small>{IPHONE_SOON ? "Soon" : "Beta"}</small></button>
        </div>
      </div>
      <div ref={box} className={f.swap}>
        {!ios && <div><label htmlFor="np-android">Version</label><span className={f.control}><Select id="np-android" describedBy="np-limits" value={String(version)} onChange={value => setVersion(Number(value))} options={VERSIONS} renderPreview={shown => <VersionPreview shown={shown} />} /></span></div>}
        {!ios && <p id="np-limits" className={f.limits} role="status" aria-atomic="true">{androidLimits(version).map(([, text]) => text).join(" ")}</p>}
        {!ios && <div><label htmlFor="np-type">Model</label><span className={f.control}><Select id="np-type" value={androidPreset} onChange={setAndroidPreset} options={TYPES} renderPreview={shown => <DevicePreview shown={shown} />} /></span></div>}
        {ios && <ServicePicker selected={services} onChange={setServices} />}
        {/* Fixed when the phone is made: a Google Play phone has its own image (docs/play-store-plan.md). */}
        {ios ? <div><p className={f.notice}>First setup takes about 25 minutes. Rebuilding may erase your data.</p></div> : <div>
          <span className={f.label}><label htmlFor="np-play">Google Play</label><InfoTip label="About Google Play phones">
            Sign in with Google to get apps. Google Play phones have no root access, so you cannot install a system CA certificate.
          </InfoTip></span>
          <span className={f.end}>
            {/* A button, not a checkbox: React resets the form after a refused create, which turned a checkbox off while `play` stayed on. */}
            <button id="np-play" type="button" role="switch" aria-label="Google Play" aria-checked={play} className={f.switch} onClick={() => setPlay(!play)} />
          </span>
        </div>}
      </div>
      <div>
        <label htmlFor="np-idle">Stop after idle</label>
        <span className={f.end}>
          {idle === "custom" && <span className={f.minutes}>
            <input type="number" name="idleTimeoutMin" min={IDLE_MIN} max={IDLE_MAX} step={1} required value={custom}
              onChange={event => setCustom(event.target.value)} aria-label={`Idle minutes, ${IDLE_MIN} to ${IDLE_MAX}`} />min
          </span>}
          <span className={f.control}><Select id="np-idle" value={idle} onChange={setIdle} options={IDLE} /></span>
        </span>
      </div>
    </div>
    <input type="hidden" name="devicePreset" value={preset} />
    {!ios && <input type="hidden" name="androidVersion" value={version} />}
    {!ios && play && <input type="hidden" name="playStore" value="1" />}
    {idle !== "custom" && <input type="hidden" name="idleTimeoutMin" value={idle} />}
    {children}
    <div className={s.createFoot}>
      <UsageDetails usage={usage} stopped={stopped} ios={ios} />
      <Button disabled={pending} aria-busy={pending || undefined}>{pending ? "Creating…" : usage.running.length ? "Start another" : "Create phone"}</Button>
    </div>
  </>;
}

function UsageDetails({ usage, stopped, ios }: { usage: Usage; stopped: number; ios: boolean }) {
  const left = Math.max(0, usage.allowance_core_hours - usage.used_core_hours);
  const nextRate = usage.running.reduce<number>((sum, phone) => sum + phone.cores, PHONE_HOST.cores);
  const count = usage.running.length + 1;
  return <details className={f.usage}>
    <summary><strong>{(left / nextRate).toFixed(1)} h left</strong>{count > 1 ? ` with ${count} running` : " this month"}</summary>
    <dl className={f.breakdown}>
      <div>
        <dt><ClockIcon aria-hidden="true" />After creation<InfoTip label="How hours are estimated">
          This estimate counts Emuly phones only. More running phones use your hours faster. Other Codespaces share the same hours.
        </InfoTip></dt>
        <dd>{count} {count === 1 ? "phone" : "phones"} running</dd>
      </div>
      <div>
        <dt><HardDriveIcon aria-hidden="true" />Storage<InfoTip label="About storage">
          GitHub bills for storage even when phones are stopped. Stopped phones are kept for 30 days. Delete phones you no longer need.
        </InfoTip></dt>
        <dd>{stopped ? `${stopped} stopped ${stopped === 1 ? "phone" : "phones"}` : "No stopped phones"}</dd>
      </div>
      {ios && <div>
        <dt><DownloadSimpleIcon aria-hidden="true" />First download</dt>
        <dd>11 GB</dd>
      </div>}
      <div>
        <dt><CpuIcon aria-hidden="true" />Codespace<InfoTip label="Codespace permissions">
          Both Android and iPhone use privileged Codespaces to run the emulator.
        </InfoTip></dt>
        <dd>{PHONE_HOST.cores} cores · {PHONE_HOST.memoryGB} GB RAM · {PHONE_HOST.diskGB} GB disk</dd>
      </div>
    </dl>
  </details>;
}

const artwork = {
  audio: [AudioLines, "#ff345f"], maps: [MapPinned, "#1184ec"], photos: [Flower, "#ff9026"],
  messages: [MessageCircle, "#13b765"], search: [Search, "#5967ed"], contacts: [ContactRound, "#b97441"],
  links: [Link2, "#9854e7"], widgets: [LayoutGrid, "#00a4ad"],
} as const;

function FeatureIcon({ service }: { service: keyof typeof artwork }) {
  const [Icon, color] = artwork[service];
  return <span aria-hidden="true" className={f.art} style={{ backgroundColor: color }}>
    <Icon size="62%" strokeWidth={2.2} />
  </span>;
}

/** Says the current state first, then what the switch gives and what happens without it. */
function FeatureHint({ service, on }: { service: (typeof IOS_SERVICES)[number]; on: boolean }) {
  const note = "note" in service ? ` ${service.note}` : "";
  return on ? <><strong>{service.name} is on.</strong> You can {service.gives}.{note}</>
    : <><strong>{service.name} is off.</strong> Turn it on to {service.gives}. While it is off, {service.without}{note}</>;
}

function ServicePicker({ selected, onChange }: { selected: string[]; onChange: (value: string[]) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<(typeof IOS_SERVICES)[number]>();
  const active = IOS_SERVICES.filter(item => selected.includes(item.id));
  return <div className={f.picker}>
    <input type="hidden" name="iosServices" value={selected.join(",")} />
    <button type="button" className={f.choose} aria-controls={id} aria-expanded={open}
      onClick={() => { setOpen(!open); setShown(undefined); }}>
      Optional features
      <span className={f.selection}>
        {!open && <span className={f.stack}>{active.slice(0, 3).map(item => <FeatureIcon key={item.id} service={item.id} />)}</span>}
        {selected.length ? `${selected.length} on` : "All off"} <ChevronRight size={15} aria-hidden="true" />
      </span>
    </button>
    <div className={f.features} id={id} inert={!open}>
      <div className={f.clip}>
        <div className={f.grid} role="group" aria-label="iPhone features">
          {IOS_SERVICES.map(item => {
            const enabled = selected.includes(item.id);
            return <button key={item.id} type="button" role="switch" aria-checked={enabled} aria-label={item.name}
              aria-describedby={id + item.id} className={f.feature}
              onPointerMove={() => setShown(item)} onFocus={() => setShown(item)}
              onClick={() => {
                setShown(item);
                onChange(enabled ? selected.filter(value => value !== item.id) : [...selected, item.id]);
              }}>
              <FeatureIcon service={item.id} />
              {item.name}
              <span hidden id={id + item.id}><FeatureHint service={item} on={enabled} /></span>
              <span className={f.tick} aria-hidden="true">{enabled && <Check size={12} strokeWidth={3} />}</span>
            </button>;
          })}
        </div>
        <div className={f.hint}><Info size={16} aria-hidden="true" />
          <span>{shown ? <FeatureHint service={shown} on={selected.includes(shown.id)} />
            : "These are off to keep the iPhone fast. Turn on only what you need. You cannot change them after you create the phone."}</span>
        </div>
      </div>
    </div>
  </div>;
}
