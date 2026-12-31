import { DEVICE_PRESETS, devicePreset } from "@/lib/shared/device-presets";
import p from "./device-preview.module.css";

const HINTS: Record<string, string> = {
  generic: "A plain phone with no brand. Light and quick, good for most tests.",
  pixel_9: "The same screen as a Google Pixel 9.",
  pixel_9_pro: "As large as the Pixel 9, but sharper.",
  small_phone: "A short screen. Shows if your app fits.",
  galaxy_size: "The same screen size as a Samsung Galaxy.",
  iphone: "iOS 26.5 simulator. Supports screen sharing, taps and swipes.",
  pixel_tablet: "A wide screen, to test tablet layouts.",
};
/** Pixels in the drawing for one inch. One scale for all, so the sizes compare. The tablet is 8 inches wide. */
const SCALE = 19.5;
/** A bank card (ISO ID-1), upright. People know its size, so it shows how large each screen really is. */
const CARD = { width: 2.125 * SCALE, height: 3.37 * SCALE };

/** The shown phone type at real relative size, beside a bank card. */
export function DevicePreview({ shown }: { shown: string }) {
  const preset = devicePreset(shown) ?? DEVICE_PRESETS[0]!;
  const inches = (pixels: number | null) => (pixels ?? 0) / (preset.density ?? 160);
  const width = inches(preset.width), height = inches(preset.height);
  return <div className={p.preview} aria-hidden="true">
    <div className={p.stage}>
      <div className={p.card}><i style={CARD} /><span>Bank card</span></div>
      <div className={p.screen}><i style={{ width: width * SCALE, height: height * SCALE }} /><span>{Math.hypot(width, height).toFixed(1)} inch</span></div>
    </div>
    <b>{preset.label}</b>
    <small>{HINTS[preset.id]}</small>
  </div>;
}
