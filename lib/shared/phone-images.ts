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
