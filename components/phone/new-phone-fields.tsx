"use client";
import { ClockIcon, CpuIcon, DownloadSimpleIcon, HardDriveIcon } from "@phosphor-icons/react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Usage } from "@/lib/data/usage";
import s from "@/components/console.module.css";
import { InfoTip } from "@/components/ui/info-tip";
import { Select } from "@/components/ui/select";
import { DEFAULT_DEVICE_PRESET, DEVICE_PRESETS } from "@/lib/shared/device-presets";
import { IDLE_MAX, IDLE_MIN, IDLE_PRESETS, idleLabel } from "@/lib/shared/idle";
import { phoneSystemLabel, DEFAULT_PLAY_STORE, PHONE_HOST } from "@/lib/shared/phone-config";
import { DevicePreview } from "./device-preview";
import f from "./new-phone-fields.module.css";

const TYPES = DEVICE_PRESETS.filter(item => item.id !== "iphone").map(item => ({ value: item.id, label: item.label, note: item.width ? `${item.width} × ${item.height}` : undefined }));
const IDLE = [...IDLE_PRESETS.map(minutes => ({ value: String(minutes), label: idleLabel(minutes) })), { value: "custom", label: "Custom", note: `${IDLE_MIN}–${IDLE_MAX} min` }];

/** The choices of the New phone dialog: a settings list with one line for each choice. */
export function NewPhoneFields({ defaultIdle, usage, stopped, pending, children }: {
  defaultIdle: number; usage: Usage; stopped: number; pending: boolean; children: ReactNode;
}) {
  const [ios, setIos] = useState(false);
  const [androidPreset, setAndroidPreset] = useState(DEFAULT_DEVICE_PRESET);
  const [play, setPlay] = useState(DEFAULT_PLAY_STORE);
  const [idle, setIdle] = useState((IDLE_PRESETS as readonly number[]).includes(defaultIdle) ? String(defaultIdle) : "custom");
  const [custom, setCustom] = useState(String(defaultIdle));
  const preset = ios ? "iphone" : androidPreset;
  return <>
    <div className={f.rows}>
      <div>
        <span id="np-platform">Platform</span>
        <div role="group" aria-labelledby="np-platform" className={f.platforms}>
          <button type="button" aria-pressed={!ios} onClick={() => setIos(false)}>Android</button>
          <button type="button" aria-pressed={ios} onClick={() => setIos(true)}>iPhone <small>Beta</small></button>
        </div>
      </div>
      <div><span>Version</span><span className={f.version}>{phoneSystemLabel(preset)}</span></div>
      {!ios && <div><label htmlFor="np-type">Model</label><span className={f.control}><Select id="np-type" value={androidPreset} onChange={setAndroidPreset} options={TYPES} renderPreview={shown => <DevicePreview shown={shown} />} /></span></div>}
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
