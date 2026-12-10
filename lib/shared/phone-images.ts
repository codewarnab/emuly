// The two phone system images (docs/play-store-plan.md). A phone gets one when it is made,
// from its own devcontainer and prebuild, and keeps it. phone/scripts/setup.sh accepts these
// two names only.
// The image is also named or read in: phone/scripts/setup.sh (IMAGE_STANDARD, IMAGE_PLAYSTORE),
// phone/scripts/prebuild.sh (the EMULY_IMAGE check), .devcontainer/phone-playstore/devcontainer.json
// (EMULY_IMAGE), and phone/runner/runner.mjs (playStoreImage reads the AVD config.ini).
// The phones.play_store column records the choice. Change all of them together.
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

export function phoneImage(playStore: boolean) {
  return playStore ? PHONE_IMAGES.playStore : PHONE_IMAGES.standard;
}

// Codespace image versions (docs/phone-image-versioning.md). Raise PHONE_IMAGE_VERSION when the
// devcontainer base image changes so much that users should make a new phone, and change the number
// that phone/scripts/prebuild.sh writes to ~/.emuly-image-version in the same commit.
//   1  mcr.microsoft.com/devcontainers/universal:2 (Ubuntu 20.04), about 20 GB used. Phones before 8 Dec 2026.
//   2  mcr.microsoft.com/devcontainers/base:3-ubuntu26.04, about 9 GB used. From 8 Dec 2026 (787a5b7).
export const PHONE_IMAGE_VERSION = 2;
/** Free codespace disk below this shows the storage notice. Low on purpose: a false warning costs more than a missed one. */
export const LOW_DISK_GB = 3;
