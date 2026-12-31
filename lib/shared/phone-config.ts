/** Public choices. Image IDs and devcontainer paths belong to the server. */
export const ANDROID_VERSION = 16;
export function phoneSystemLabel(preset: string) {
  return preset === "iphone" ? "iOS 26.5" : `Android ${ANDROID_VERSION}`;
}
export const DEFAULT_PLAY_STORE = false;
export const PHONE_HOST = { cores: 4, memoryGB: 16, diskGB: 32 } as const;
