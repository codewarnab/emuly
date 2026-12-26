"use client";
import { useState } from "react";
import { InfoTip } from "@/components/ui/info-tip";
import { Select } from "@/components/ui/select";
import { DEFAULT_DEVICE_PRESET, DEVICE_PRESETS } from "@/lib/shared/device-presets";
import { IDLE_MAX, IDLE_MIN, IDLE_PRESETS, idleLabel } from "@/lib/shared/idle";
import { ANDROID_VERSIONS, androidVersion, DEFAULT_ANDROID_VERSION } from "@/lib/shared/phone-images";
import { DevicePreview } from "./device-preview";
import { VersionPreview } from "./version-preview";
import f from "./new-phone-fields.module.css";

const TYPES = DEVICE_PRESETS.map(item => ({ value: item.id, label: item.label, note: item.width ? `${item.width} × ${item.height}` : undefined }));
const VERSIONS = ANDROID_VERSIONS.map(item => ({ value: String(item.version), label: `Android ${item.version}`, note: item.version === DEFAULT_ANDROID_VERSION ? "Default" : undefined }));
const IDLE = [...IDLE_PRESETS.map(minutes => ({ value: String(minutes), label: idleLabel(minutes) })), { value: "custom", label: "Custom", note: `${IDLE_MIN}–${IDLE_MAX} min` }];

/** The choices of the New phone dialog: a settings list with one line for each choice. */
export function NewPhoneFields({ defaultIdle }: { defaultIdle: number }) {
  const [preset, setPreset] = useState(DEFAULT_DEVICE_PRESET);
  const [version, setVersion] = useState(DEFAULT_ANDROID_VERSION);
  const [wantsPlay, setPlay] = useState(false);
  const [idle, setIdle] = useState((IDLE_PRESETS as readonly number[]).includes(defaultIdle) ? String(defaultIdle) : "custom");
  const [custom, setCustom] = useState(String(defaultIdle));
  const canPlay = !!androidVersion(version)?.playStore;
  // An older Android turns Google Play off. The choice comes back with Android 16.
  const play = canPlay && wantsPlay;
  return <>
    {/* Every phone uses the 4-core machine (PHONE_MACHINE in lib/github/github.ts). */}
    <p className={f.specs}>4 cores<i />16 GB RAM<i />32 GB disk</p>
    <div className={f.rows}>
      <div><label htmlFor="np-type">Phone type</label><span className={f.control}><Select id="np-type" value={preset} onChange={setPreset} options={TYPES} renderPreview={shown => <DevicePreview shown={shown} />} /></span></div>
      <div><label htmlFor="np-android">Android version</label><span className={f.control}><Select id="np-android" value={String(version)} onChange={value => setVersion(Number(value))} options={VERSIONS} renderPreview={shown => <VersionPreview shown={shown} />} /></span></div>
      {/* Fixed when the phone is made: a Google Play phone has its own image (docs/play-store-plan.md). */}
      <div data-off={!canPlay || undefined}>
        <span className={f.label}><label htmlFor="np-play">Google Play</label><InfoTip label="About Google Play phones">
          Sign in with Google to get apps. Some developer tools do not work on this phone. Android 16 only.
        </InfoTip></span>
        <span className={f.end}>
          {!canPlay && <small>Android 16 only</small>}
          <input id="np-play" type="checkbox" role="switch" aria-checked={play} className={f.switch} disabled={!canPlay} checked={play} onChange={event => setPlay(event.target.checked)} />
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
