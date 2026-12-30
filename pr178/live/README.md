# PR #178: live phone checks

30 December 2026. Branch `b6dada17`, `main` at `a41d3f91`. Windows, Node 24.18.0, two local self-host servers with new databases, one GitHub test account, default template `codewarnab/emuly` on `main`.
Rows: [results.jsonl](results.jsonl) (phone IDs replaced). Script: [live.mjs](live.mjs).

## Branch: all 12 combinations (#109 A6, #111 A5)

| Preset | Google Play | Size | Density | Android | `com.android.vending` APK | Prebuild | First ready | Boots |
|---|---|---|---|---|---|---|---|---|
| generic | Off | 720x1440 | 320 | 16 | `LicenseChecker.apk` | True | 156 s | 2 |
| generic | On | 720x1440 | 320 | 16 | `Phonesky.apk` | True | 139 s | 2 |
| pixel_9 | Off | 1080x2424 | 420 | 16 | `LicenseChecker.apk` | True | 166 s | 2 |
| pixel_9 | On | 1080x2424 | 420 | 16 | `Phonesky.apk` | True | 153 s, from the form | 1 |
| pixel_9_pro | Off | 1280x2856 | 495 | 16 | `LicenseChecker.apk` | True | 169 s | 2 |
| pixel_9_pro | On | 1280x2856 | 495 | 16 | `Phonesky.apk` | True | 294 s | 1 |
| small_phone | Off | 720x1280 | 320 | 16 | `LicenseChecker.apk` | True | 231 s | 1 |
| small_phone | On | 720x1280 | 320 | 16 | `Phonesky.apk` | True | 235 s | 1 |
| galaxy_size | Off | 1080x2340 | 425 | 16 | `LicenseChecker.apk` | True | 176 s | 1 |
| galaxy_size | On | 1080x2340 | 425 | 16 | `Phonesky.apk` | True | 166 s | 1 |
| pixel_tablet | Off | 2560x1600 | 320 | 16 | `LicenseChecker.apk` | True | 183 s | 1 |
| pixel_tablet | On | 2560x1600 | 320 | 16 | `Phonesky.apk` | True | 148 s | 2 |

Every row also has the matching `device.env` preset and image, the 4-core machine `standardLinux32gb`, and the standard or Play devcontainer path. Each phone reached `stopped`.
The package `com.android.vending` is on both images. The APK shows the difference: `Phonesky.apk` is the Play Store, `LicenseChecker.apk` is not.

![Screens of all 12 phones](all-12.png)

## `main`: the comparison phones (#111 A5)

| Preset | Google Play | Size | Density | Android | `com.android.vending` APK | Prebuild | First ready | Boots |
|---|---|---|---|---|---|---|---|---|
| generic | Off | 720x1440 | 320 | 16 | `LicenseChecker.apk` | True | 166 s | 2 |
| generic | On | 720x1440 | 320 | 16 | `Phonesky.apk` | True | 152 s | 2 |

The values, the prebuild, the machine and the devcontainer paths are the same as on the branch. Only the generic preset ran on `main`.

## Restart after a change of the default (#112 A4)

The branch server restarted with `DEFAULT_DEVICE_PRESET` set to `small_phone` and one comment line added to `phone/scripts/boot.sh`. Neither edit was committed.

| Phone and moment | `device.env` preset | Size | Density | Release |
|---|---|---|---|---|
| First, before | pixel_9 | 1080x2424 | 420 | 16 |
| First, first wake | pixel_9 | 1080x2424 | 420 | 16 |
| First, second wake | pixel_9 | 1080x2424 | 420 | 16 |
| Second (new, no preset sent) | small_phone | 720x1280 | 320 | 16 |

Setup ran again on the first wake: the phone had the new comment in `boot.sh`, and `device.env` was written at that time.

## New phone form (#113 A5)

Pixel 9, Google Play on and 15 min idle were chosen in the form. The row, the phone and its page agree. The live video ran in Chrome.

![Phone page](page-pixel_9-play.png)

## Limits

- The script first sent adb calls in parallel, and the runner refused some with 409. Those 7 phones (5 branch, 2 `main`) have two boots: the missing values come from the second one. The refused calls are in `results.jsonl`.
- Most screenshots show the home screen while it loads, on `main` too. On one phone it was complete 30 s after ready: [0, 15 and 30 s](home-0-15-30s.jpg).
- Three creates hit account limits: 2 running codespaces and 30 in total. GitHub refused them, and the phones were created after space was free.
- First ready times are single runs, not a speed comparison.
