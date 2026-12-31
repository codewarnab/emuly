import { DEFAULT_ANDROID_VERSION } from "./phone-images.ts";

/** Public choices. The Android versions are in phone-images.ts. */
export function phoneSystemLabel(preset: string, version = DEFAULT_ANDROID_VERSION) {
  return preset === "iphone" ? "iOS 26.5" : `Android ${version}`;
}
export const DEFAULT_PLAY_STORE = false;
export const PHONE_HOST = { cores: 4, memoryGB: 16, diskGB: 32 } as const;
