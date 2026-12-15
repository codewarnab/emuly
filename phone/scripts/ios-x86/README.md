# iOS 26.5 in a codespace (experiment)

These scripts run Apple's iOS 26.5 simulator runtime (x86_64, no translation) in a privileged x86 codespace with
no GPU, on [x86sim](https://github.com/x86sim/x86sim) release `v0.1.0-pre2` (Darling). Nothing here is used by
the Emuly app or API. Findings and logs: [docs/ios-evidence/x86-ios26-native/](../../../docs/ios-evidence/x86-ios26-native/README.md).

**Status (15 Dec 2026): not reliable.** A phone boots, draws and takes touches, but after a few minutes of use
the screen stops changing. The cause is open (see the findings page).

## Use

Create the codespace from `.devcontainer/ios/devcontainer.json` (privileged, 4 cores, 16 GB). Then:

```sh
bash phone/scripts/ios-x86/setup.sh     # once: about 25 min (10.6 GB runtime from Apple, 24 GB unpacked)
bash phone/scripts/ios-x86/boot.sh      # boots, checks that an app launch and Home draw, boots again if not
. phone/scripts/ios-x86/env.sh          # then: x86sim tap X Y | swipe X1 Y1 X2 Y2 MS | home | app BUNDLE | screenshot F.png
```

Everything lives in `/tmp` (118 GB, ext4). A codespace stop deletes `/tmp`: run `setup.sh` again after a stop.
No Apple ID is needed or used.

| File | What it does |
|---|---|
| `setup.sh` | Kernel settings, packages, the x86sim AppImage (SHA-256 pinned), three patches, the runtime, the dyld cache |
| `env.sh` | Paths and defaults: Metal on lavapipe (`X86CODE_METAL=all`), 786x1704 at 2x (`X86SIM_SCALE=2`) |
| `boot.sh` | Boot with a health check and retries. Answers the Maps widget location question first |
| `patch-mksimdevice.py` | Passes the frame ring path and `SIMFB_HZ` to an x86_64 device; adds `X86SIM_SCALE=2` |
| `seed-location.py` | Pre-answers "Allow widgets from Maps to use your location?" |
| `frames.py` | Runs one x86sim command and counts the frames it causes |
| `diag.py` | Frame ring counters, the clock gap and the busiest processes |

## Measured (4 cores, no GPU, 15 Dec 2026)

| Measure | Value |
|---|---|
| Boot to home screen, warm | 48 to 71 s (first boot after setup: 171 s) |
| Scroll, Metal on lavapipe at 2x | 25 to 32 frames per second |
| Scroll, Metal on lavapipe at 3x | 15 to 19 frames per second |
| Scroll, iOS software renderer at 3x | 12 to 17 frames per second |
| First frame after a swipe (includes about 0.1 s of CLI start) | 95 to 320 ms |
| RAM used after boot | about 3.9 GB |
