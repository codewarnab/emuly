# Play Store image: codespace storage

Measured 7 Dec 2026 on `phone-velvet-osprey` (account `ditipriya02`, repo `codewarnab/emuly`, branch `main`).

## Disk now

The codespace disk is 31 GB. 21 GB is used. 8.5 GB is free. (`/tmp` is a separate 118 GB disk, which is wiped on stop.)

| Path | Size | What it is |
|---|---|---|
| `/usr` | 7.1 GB | Base devcontainer image: Python 0.8 GB, Java sdkman 0.8 GB, Go 0.3 GB, system libraries |
| `/opt/android-sdk` | 5.5 GB | Android SDK (details below) |
| `/home/codespace` | 3.9 GB | `.android/avd` 1.7 GB (the phone's data), `.local/lib` 1.7 GB (Python packages) |
| `/workspaces/emuly` | 1.0 GB | Repo and `node_modules` |
| Other | about 0.5 GB | `/go`, `/var`, `/root`, `/etc` |
| **Total** | **about 18 GB** of files | `df` shows 21 GB, which includes filesystem overhead |

### Android SDK

| Part | Size |
|---|---|
| `system-images/android-36/google_apis/x86_64` | 4.3 GB (`system.img` 4.2 GB) |
| `emulator` | 853 MB |
| `cmdline-tools` | 148 MB |
| `build-tools` | 147 MB |
| `platform-tools` | 22 MB |

## Play Store image

`system-images;android-36;google_apis_playstore;x86_64` (r07):

| | `google_apis` (now) | `google_apis_playstore` |
|---|---|---|
| Unpacked size | 4.3 GB | **2.3 GB** |
| `system.img` | 4.2 GB | 2.2 GB |
| `vendor.img` | 103 MB | 54 MB |

The Play Store image is about 2 GB **smaller**. Download and unpack, including a fresh emulator download, took 75 s.

## Effect of each choice

| Choice | SDK images | Free disk | Change |
|---|---|---|---|
| Now (`google_apis` only) | 4.3 GB | 8.5 GB | — |
| A: Play Store image only | 2.3 GB | about 10.5 GB | 2 GB more free, but no root |
| B: both images | 6.6 GB | about 6.2 GB | 2.3 GB less free |

The free space must also hold the phone's data growth (apps, snapshots) and pnpm installs.

## `/workspaces/emuly` (1.0 GB)

| Part | Size |
|---|---|
| `node_modules` | 913 MB |
| `.git` (full history, 488 commits) | 41 MB |
| `design` | 24 MB |
| Source (`lib`, `app`, `components`, `phone`, others) | about 6 MB |

The phone does not use this checkout. The server sends the runner and scripts to `~/emuly` (`lib/phone/phone-setup.ts`).

Cause (confirmed): the prebuild log shows `Running oryx...` right after `onCreateCommand`. Oryx ran `npm install, npm run build` (`/workspaces/.oryx/oryx-build-commands.txt`). Codespaces runs Oryx when `devcontainer.json` has no `postCreateCommand`.

Fix: `.devcontainer/phone/devcontainer.json` now has a no-op `postCreateCommand`. Saving: about 0.9 GB for each new phone, and the prebuild skips `npm install` and `npm run build`. Phones made before the fix keep their `node_modules`. A shallow clone saves only about 40 MB more, so it is not worth it.

Not yet verified: a new prebuild with the fix. Check that `/workspaces/.oryx` and `node_modules` are absent.

`~/.local/lib/python3.12/site-packages` (1.7 GB, 264 packages) was changed at 17:55, after Oryx finished. Its cause is unknown.

## Notes

- An earlier estimate in chat (+4 GB) was wrong. The real cost of a second image is 2.3 GB.
- Root: Play Store images are production builds, so `adb root` does not work. Check the runner for root use before choice A.
- Not measured: phone boot time on the Play Store image, and AVD size after a Google sign-in.
