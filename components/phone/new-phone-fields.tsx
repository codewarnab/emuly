"use client";
import { useState } from "react";
import { InfoTip } from "@/components/ui/info-tip";
import { Select } from "@/components/ui/select";
import { DEFAULT_DEVICE_PRESET, DEVICE_PRESETS } from "@/lib/shared/device-presets";
import { IDLE_MAX, IDLE_MIN, IDLE_PRESETS, idleLabel } from "@/lib/shared/idle";
import { ANDROID_VERSIONS, COMING_SOON_VERSIONS, DEFAULT_ANDROID_VERSION } from "@/lib/shared/phone-images";
import { DEFAULT_PLAY_STORE, PHONE_HOST } from "@/lib/shared/phone-config";
import { DevicePreview } from "./device-preview";
import { androidLimits, VersionPreview } from "./version-preview";
import f from "./new-phone-fields.module.css";

const TYPES = DEVICE_PRESETS.map(item => ({ value: item.id, label: item.label, note: item.width ? `${item.width} × ${item.height}` : undefined }));
const VERSIONS = ANDROID_VERSIONS.map(item => {
  const soon = COMING_SOON_VERSIONS.includes(item.version);
  return { value: String(item.version), label: `Android ${item.version}`, disabled: soon, note: soon ? "Coming soon" : item.version === DEFAULT_ANDROID_VERSION ? "Default" : undefined };
});
const IDLE = [...IDLE_PRESETS.map(minutes => ({ value: String(minutes), label: idleLabel(minutes) })), { value: "custom", label: "Custom", note: `${IDLE_MIN}–${IDLE_MAX} min` }];

/** The choices of the New phone dialog: a settings list with one line for each choice. */
export function NewPhoneFields({ defaultIdle }: { defaultIdle: number }) {
  const [preset, setPreset] = useState(DEFAULT_DEVICE_PRESET);
  const [version, setVersion] = useState(DEFAULT_ANDROID_VERSION);
  const limits = androidLimits(version);
  const [play, setPlay] = useState(DEFAULT_PLAY_STORE);
  const [idle, setIdle] = useState((IDLE_PRESETS as readonly number[]).includes(defaultIdle) ? String(defaultIdle) : "custom");
  const [custom, setCustom] = useState(String(defaultIdle));
  return <>
    {/* Every phone uses the 4-core machine (PHONE_MACHINE in lib/github/github.ts). */}
    <p className={f.specs}>{PHONE_HOST.cores} cores<i />{PHONE_HOST.memoryGB} GB RAM<i />{PHONE_HOST.diskGB} GB disk</p>
    <div className={f.rows}>
      <div><label htmlFor="np-type">Phone type</label><span className={f.control}><Select id="np-type" value={preset} onChange={setPreset} options={TYPES} renderPreview={shown => <DevicePreview shown={shown} />} /></span></div>
      <div><label htmlFor="np-android">Android version</label><span className={f.control}><Select id="np-android" describedBy="np-limits" value={String(version)} onChange={value => setVersion(Number(value))} options={VERSIONS} renderPreview={shown => <VersionPreview shown={shown} />} /></span></div>
      <p id="np-limits" className={f.limits} role="status" aria-atomic="true">{limits.map(([, text]) => text).join(" ")}</p>
      {/* Fixed when the phone is made: a Google Play phone has its own image (docs/play-store-plan.md). */}
      <div>
        <span className={f.label}><label htmlFor="np-play">Google Play</label><InfoTip label="About Google Play phones">
          Sign in with Google to get apps. Google Play phones have no root access, so you cannot install a system CA certificate.
        </InfoTip></span>
        <span className={f.end}>
          {/* A button, not a checkbox: React resets the form after a refused create, which turned a checkbox off while `play` stayed on. */}
          <button id="np-play" type="button" role="switch" aria-label="Google Play" aria-checked={play} className={f.switch} onClick={() => setPlay(!play)} />
        </span>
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
    <input type="hidden" name="androidVersion" value={version} />
    {play && <input type="hidden" name="playStore" value="1" />}
    {idle !== "custom" && <input type="hidden" name="idleTimeoutMin" value={idle} />}
  </>;
}
