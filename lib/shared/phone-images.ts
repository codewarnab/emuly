// The phone system images (docs/play-store-plan.md). A phone gets one when it is made,
// from its own devcontainer and prebuild, and keeps it. phone/scripts/setup.sh accepts these
// names only.
// The image is also named or read in: phone/scripts/setup.sh (IMAGE_STANDARD, IMAGE_PLAYSTORE, IMAGE_ANDROID_*),
// phone/scripts/prebuild.sh (the EMULY_IMAGE check), .devcontainer/phone-*/devcontainer.json
// (EMULY_IMAGE), and phone/runner/runner.mjs (phoneImage reads the AVD config.ini).
// The phones.play_store and phones.android_version columns record the choice. Change all of them together.
export const PHONE_IMAGES = {
  standard: {
    image: "system-images;android-36;google_apis;x86_64",
    devcontainerPath: ".devcontainer/phone/devcontainer.json",
  },
  playStore: {
    image: "system-images;android-36;google_apis_playstore;x86_64",
    devcontainerPath: ".devcontainer/phone-playstore/devcontainer.json",
  },
  android15: {
    image: "system-images;android-35;google_apis;x86_64",
    devcontainerPath: ".devcontainer/phone-android-15/devcontainer.json",
  },
  android14: {
    image: "system-images;android-34;google_apis;x86_64",
    devcontainerPath: ".devcontainer/phone-android-14/devcontainer.json",
  },
  android13: {
    image: "system-images;android-33;google_apis;x86_64",
    devcontainerPath: ".devcontainer/phone-android-13/devcontainer.json",
  },
  android12: {
    image: "system-images;android-31;google_apis;x86_64",
    devcontainerPath: ".devcontainer/phone-android-12/devcontainer.json",
  },
  android11: {
    image: "system-images;android-30;google_apis;x86_64",
    devcontainerPath: ".devcontainer/phone-android-11/devcontainer.json",
  },
} as const;

type PhoneImage = (typeof PHONE_IMAGES)[keyof typeof PHONE_IMAGES];

/** The Android versions of a new phone, newest first. playStore: null when there is no Google Play image for it. */
export const ANDROID_VERSIONS: readonly { version: number; standard: PhoneImage; playStore: PhoneImage | null }[] = [
  { version: 16, standard: PHONE_IMAGES.standard, playStore: PHONE_IMAGES.playStore },
  { version: 15, standard: PHONE_IMAGES.android15, playStore: null },
  { version: 14, standard: PHONE_IMAGES.android14, playStore: null },
  { version: 13, standard: PHONE_IMAGES.android13, playStore: null },
  { version: 12, standard: PHONE_IMAGES.android12, playStore: null },
  { version: 11, standard: PHONE_IMAGES.android11, playStore: null },
];

export const DEFAULT_ANDROID_VERSION = 16;

export function androidVersion(version: unknown) {
  return ANDROID_VERSIONS.find(item => item.version === version);
}

/** The image for a phone. An unknown version, or Google Play on a version without it, is a bug in the caller. */
export function phoneImage(playStore: boolean, version = DEFAULT_ANDROID_VERSION): PhoneImage {
  const found = androidVersion(version);
  const image = playStore ? found?.playStore : found?.standard;
  if (!image) throw new Error(`No ${playStore ? "Google Play " : ""}image for Android ${version}`);
  return image;
}

// Codespace image versions (docs/phone-image-versioning.md). Raise PHONE_IMAGE_VERSION when the
// devcontainer base image changes so much that users should make a new phone, and change the number
// that phone/scripts/prebuild.sh writes to ~/.emuly-image-version in the same commit.
//   1  mcr.microsoft.com/devcontainers/universal:2 (Ubuntu 20.04), about 20 GB used. Phones before 8 Dec 2026.
//   2  mcr.microsoft.com/devcontainers/base:3-ubuntu26.04, about 9 GB used. From 8 Dec 2026 (787a5b7).
export const PHONE_IMAGE_VERSION = 2;
/** Free codespace disk below this shows the storage notice. Low on purpose: a false warning costs more than a missed one. */
export const LOW_DISK_GB = 3;
