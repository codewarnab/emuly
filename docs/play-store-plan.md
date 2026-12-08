# Google Play phones: implementation plan

Written 7 Dec 2026. Storage numbers are in `docs/play-store-storage.md`.

## Goal

A user or an agent picks "Google Play" when they make a phone. That phone runs the
`google_apis_playstore` image, so the Play Store app is there and the user can sign in with
their own Google account. Other phones stay on the `google_apis` image, with root.

Each phone has one image only. So each phone keeps its disk as it is now, or gets 2 GB more.

## Design

GitHub keys a prebuild to one repository, branch and `devcontainer.json`. So there are two files
and two prebuild configurations:

| Phone type | Devcontainer | Image | Root |
|---|---|---|---|
| Standard (default) | `.devcontainer/phone/devcontainer.json` | `system-images;android-36;google_apis;x86_64` | yes |
| Google Play | `.devcontainer/phone-playstore/devcontainer.json` | `system-images;android-36;google_apis_playstore;x86_64` | no |

The choice is fixed when the phone is made. A phone cannot change type later.

### How the image choice reaches `setup.sh`

Two paths. Each one is enough by itself:

1. The Play Store devcontainer runs `onCreateCommand` with `EMULY_IMAGE` set. `prebuild.sh` saves
   it in `~/.emuly-image`. This file wins: it is the codespace's own record, so a wrong
   `device.env` (an old server, a bug in a runner update) cannot add a second image.
2. The server writes `EMULY_IMAGE='...'` into `~/emuly/device.env`, next to the screen preset. It
   reads `phones.play_store`. `setup.sh` uses it when `~/.emuly-image` is missing.

If both are missing, `setup.sh` uses `google_apis`, as now.

## Steps

### 1. Codespace files

- `.devcontainer/phone-playstore/devcontainer.json`: a full copy of the phone file (no inheritance).
  `onCreateCommand` is `EMULY_IMAGE='system-images;android-36;google_apis_playstore;x86_64' bash phone/scripts/prebuild.sh`.
- `phone/scripts/prebuild.sh`: write `~/.emuly-image` when `EMULY_IMAGE` is set.
- `phone/scripts/setup.sh`:
  - Pick the image: `device.env`, then `~/.emuly-image`, then `google_apis`.
  - Check the image folder from the image name, not a fixed `google_apis` path (line 77).
  - After the AVD exists, set `PlayStore.enabled=true` in `config.ini` for a Play Store image.

### 2. Database

- New migration at the end of `MIGRATIONS`: `ALTER TABLE phones ADD COLUMN play_store INTEGER NOT NULL DEFAULT 0;`
- Migrate production before a push to `main` that reads the column.

### 3. Server

- `lib/shared/device-presets.ts`: `deviceEnv(id, playStore)` adds `EMULY_IMAGE`. Add the two image names and the two devcontainer paths in one place (`lib/shared/phone-images.ts`).
- `lib/phone/phone-control.ts`: `templateRepository(playStore)` returns the matching devcontainer path. A custom template (`EMULY_TEMPLATE_REPO`) keeps `EMULY_DEVCONTAINER_PATH`, and `EMULY_PLAYSTORE_DEVCONTAINER_PATH` for Play Store.
- `lib/phone/phone-mutations.ts`: `create()` takes `playStore` and stores it. The setup call passes it.
- `lib/phone/phone-setup.ts`: `setupPhone(user, codespace, preset, playStore)` and `setupScript(...)` pass it to `deviceEnv`.
- `lib/phone/runner-update.ts` and `lib/phone/scheduler-parts.ts`: read `play_store` and pass it.
- `lib/phone/phones.ts`: read `play_store`.

### 4. API, CLI, skill

- `POST /v1/phones` (`lib/phone/phone-api.ts`): optional `play_store` boolean. Default false. Reject a value that is not a boolean.
- Phone views (`lib/phone/phone-agent-api.ts`): add `play_store`.
- `lib/v1-api-spec.ts`: document the field.
- `bin/emuly.mjs`: `emuly phone create --play-store`.
- Skill (`content/skills/emuly-playbook/`): when to use a Play Store phone, and that it has no root. Raise `AGENT_RUNBOOK_VERSION`.

### 5. Dashboard

- New phone form (`components/phone/phone-mutations.tsx`): a "Google Play" switch, off by default, with one line of help: "Adds the Play Store. No root."
- `app/actions/phones.ts`: read the switch.
- Phone page: show "Google Play" in the host specs.

### 6. Runner (no root on Play Store phones)

Play Store images are `user` builds with no `su`. The runner uses `su 0` for:

| Feature | File | Effect without root |
|---|---|---|
| Writable system, CA certs | `phone/runner/system-write.mjs` | Must refuse with a clear error |
| UDP drop in laptop proxy mode | `phone/runner/runner.mjs` | Already logs "could not drop UDP"; UDP stays open |
| TalkBack voice setup | `phone/runner/talkback*.mjs` | Best effort; check later |

- Add `rootAvailable()` (one `adb shell which su`, cached per boot).
- `POST /system/writable` and the CA routes answer 409 `no_root` on a phone without root.
- `/health` reports `root: true|false`.
- Raise `RUNNER_VERSION`.

### 7. GitHub (by hand, later)

- Add a prebuild configuration for `.devcontainer/phone-playstore/devcontainer.json` on `main`, same regions as the phone prebuild.
- Prebuild storage cost about doubles.

## Tests

- `deviceEnv` writes `EMULY_IMAGE` for both types.
- `templateRepository(true)` returns the Play Store path.
- `POST /v1/phones` accepts `play_store: true`, rejects `"yes"`, and stores the column.
- A shell test runs the image-choice block of `setup.sh` with each source.

## Not in this change

- Prebuild triggers, measurements of boot time on the Play Store image.
- Google sign-in for the user. The user signs in on the phone screen. Emuly never sees the password.
- Play Integrity: emulators fail strong integrity, so some apps (banks, some games) refuse to run.

## Test without a prebuild (7 Dec 2026)

`phone-ivory-dolphin` (account `ditipriya02`, branch `dev`, Play Store devcontainer, no prebuild):

- The codespace was Available after 7 min, but in GitHub's **recovery container** (`base:alpine`, user `vscode`), with no Android.
- Cause, from `gh codespace logs`: with no prebuild, the host builds the `universal:2` image plus the
  Node feature into a new image layer. The build stopped with `no space left on device` while it wrote
  `/home/codespace/.local/lib/python3.12/site-packages/torch/lib/libtorch_cpu.so`.
- So the 1.7 GB in `~/.local` (see `docs/play-store-storage.md`) is PyTorch and other packages from the `universal` image.

Fix to test: remove the `features` block from the Play Store devcontainer. Then no image is built:
the host uses its cached `universal:2` image as it is, and the image's own Node runs the runner.
The phone devcontainer got the Node feature later; before that, phones were created without a prebuild.
