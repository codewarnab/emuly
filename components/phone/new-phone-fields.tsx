"use client";
import { useState } from "react";
import { InfoTip } from "@/components/ui/info-tip";
import { Select } from "@/components/ui/select";
import { DEFAULT_DEVICE_PRESET, DEVICE_PRESETS } from "@/lib/shared/device-presets";
import { IDLE_MAX, IDLE_MIN, IDLE_PRESETS, idleLabel } from "@/lib/shared/idle";
import { ANDROID_VERSION, DEFAULT_PLAY_STORE, PHONE_HOST } from "@/lib/shared/phone-config";
import { DevicePreview } from "./device-preview";
import f from "./new-phone-fields.module.css";

const TYPES = DEVICE_PRESETS.map(item => ({ value: item.id, label: item.label, note: item.width ? `${item.width} × ${item.height}` : undefined }));
const IDLE = [...IDLE_PRESETS.map(minutes => ({ value: String(minutes), label: idleLabel(minutes) })), { value: "custom", label: "Custom", note: `${IDLE_MIN}–${IDLE_MAX} min` }];

/** The choices of the New phone dialog: a settings list with one line for each choice. */
export function NewPhoneFields({ defaultIdle }: { defaultIdle: number }) {
  const [preset, setPreset] = useState(DEFAULT_DEVICE_PRESET);
  const [play, setPlay] = useState(DEFAULT_PLAY_STORE);
  const [idle, setIdle] = useState((IDLE_PRESETS as readonly number[]).includes(defaultIdle) ? String(defaultIdle) : "custom");
  const [custom, setCustom] = useState(String(defaultIdle));
  const ios = preset === "iphone";
  return <>
    {/* Every phone uses the 4-core machine (PHONE_MACHINE in lib/github/github.ts). */}
    <p className={f.specs}>{ios ? "iOS 26.5" : `Android ${ANDROID_VERSION}`}<i />{PHONE_HOST.cores} cores<i />{PHONE_HOST.memoryGB} GB RAM<i />{PHONE_HOST.diskGB} GB disk</p>
    <div className={f.rows}>
      <div><label htmlFor="np-type">Phone type</label><span className={f.control}><Select id="np-type" value={preset} onChange={setPreset} options={TYPES} renderPreview={shown => <DevicePreview shown={shown} />} /></span></div>
      {/* Fixed when the phone is made: a Google Play phone has its own image (docs/play-store-plan.md). */}
      {ios ? <div><p className={f.notice}>This simulator uses a privileged Codespace. Allow about 25 minutes for the first setup and an 11 GB download. Rebuilding can erase simulator data.</p></div> : <div>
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
  </>;
}
