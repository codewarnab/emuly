import { DEFAULT_DEVICE_PRESET, devicePreset } from "../shared/device-presets.ts";
import { DEFAULT_ANDROID_VERSION, phoneImage } from "../shared/phone-images.ts";

/** Shell lines for $HOME/emuly/device.env. Values come only from the preset and image lists. */
export function deviceEnv(id: string, playStore = false, version = DEFAULT_ANDROID_VERSION): string {
  const preset = devicePreset(id) ?? devicePreset(DEFAULT_DEVICE_PRESET)!;
  return [
    // setup.sh picks the system image from this line. Quoted: boot.sh sources this file,
    // and the image name has semicolons.
    `EMULY_IMAGE='${phoneImage(playStore, version).image}'`,
    `EMULY_PRESET=${preset.id}`,
    `EMULY_DEVICE=${preset.device ?? ""}`,
    `EMULY_LCD_WIDTH=${preset.width ?? ""}`,
    `EMULY_LCD_HEIGHT=${preset.height ?? ""}`,
    `EMULY_LCD_DENSITY=${preset.density ?? ""}`,
    "",
  ].join("\n");
}
