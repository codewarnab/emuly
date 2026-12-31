// The phone system images (docs/play-store-plan.md). A phone gets one when it is made,
// from its own devcontainer and prebuild, and keeps it. phone/scripts/setup.sh accepts these
// names only.
// Keep the devcontainer commands and valid_phone_image in phone/scripts/env.sh in sync.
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
} as const;

type PhoneImage = { image: string; devcontainerPath: string };

// `sdk` is the version in Google's image name. From Android 17 it has a minor number, such as 37.2.
function androidImages(version: number, api: number, sdk = String(api)) {
  const path = `.devcontainer/phone-android-${version}`;
  return {
    version, api,
    standard: {
      image: `system-images;android-${sdk};google_apis;x86_64`,
      devcontainerPath: `${path}/devcontainer.json`,
    },
    playStore: {
      image: `system-images;android-${sdk};google_apis_playstore;x86_64`,
      devcontainerPath: `${path}-playstore/devcontainer.json`,
    },
  };
}

/** The Android versions of a new phone, newest first. */
export const ANDROID_VERSIONS = [
  androidImages(17, 37, "37.2"),
  { version: 16, api: 36, standard: PHONE_IMAGES.standard, playStore: PHONE_IMAGES.playStore },
  androidImages(15, 35),
  androidImages(14, 34),
  androidImages(13, 33),
  androidImages(12, 31),
  androidImages(11, 30),
] as const;

export const DEFAULT_ANDROID_VERSION = 16;

/** Versions that the New phone dialog shows as "Coming soon". Their prebuilds are not ready.
    Remove a version when its prebuild is ready. The API and the CLI accept every version. */
export const COMING_SOON_VERSIONS: readonly number[] = [17, 15, 14, 13, 12, 11];

export function androidVersion(version: unknown) {
  return ANDROID_VERSIONS.find(item => item.version === version);
}

/** The image for a phone. An unknown version is a bug in the caller. */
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
