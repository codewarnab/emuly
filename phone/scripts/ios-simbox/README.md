# iOS 27.2 in a codespace with simbox (experiment)

These scripts run an iOS 27.2 phone in a privileged x86 codespace with no GPU, through
[simbox](https://github.com/anshpay/simbox) (MIT). simbox is a Python tool that installs and drives
[x86sim](https://github.com/x86sim/x86sim) (GPL-3.0): Darling, Apple's arm64 simulator runtime, a translator from
arm64 to x86, and Metal on Vulkan. Nothing here is used by the Emuly app or API. No Apple ID is needed or used.

**Status (15 Dec 2026): works, slow, and not reliable.** The phone boots and answers touches at 2 to 6 frames per
second. After about 5 minutes of use SpringBoard stopped answering (the machine was idle), the same failure as on
the iOS 26.5 path in [`../ios-x86/`](../ios-x86/README.md).

## Use

Create the codespace from `.devcontainer/ios/devcontainer.json` (privileged, 4 cores, 16 GB). Then:

```sh
bash phone/scripts/ios-simbox/setup.sh    # once, 26 min: simbox, x86sim, iOS 27.2, first boot, saved translated code
bash phone/scripts/ios-simbox/boot.sh     # boot and print the phone's state
. phone/scripts/ios-simbox/env.sh
simbox native screenshot ios27 --out shot.png
simbox native tap ios27 --x 600 --y 1300       # or an element: simbox native snapshot ios27, then tap @e3
"$X86SIM" --phone ios27 fps 5                  # frames per second, from x86sim itself
```

Everything lives in `/tmp/sb` (the home disk has 27 GB free and the runtime needs about 45 GB). A codespace stop
deletes `/tmp`: run `setup.sh` again after a stop.

Pinned: simbox commit `e670ad7`, x86sim `v0.15.2` (simbox checks its SHA-256; simbox's own tested version is
v0.12.9), runtime `24B8117`.

## Measured (4 cores, 16 GB, no GPU, kernel 6.8, 15 Dec 2026)

| Measure | simbox: iOS 27.2, translated | For comparison: iOS 26.5 native (`../ios-x86/`) |
|---|---|---|
| Runtime download and unpack | 12 min | 11 to 18 min |
| First boot to home screen | about 7 min | 171 s |
| Saving translated code (`aot update`), once | 4.5 min | not needed |
| Warm boot to home screen | 106 s | 48 to 71 s |
| Scroll in Settings | 2 to 6 fps | 25 to 32 fps |
| Home, app launch | 2 to 4 fps, often more than 1 s to the first frame | first frame in 0.3 to 2.5 s |
| RAM in use | 3.4 to 7.4 GB | about 3.9 GB |
| Touch | works with no patch | needs the SimulatorHID patch |
| Stays usable | no: SpringBoard stopped answering after about 5 min | no: the screen stops changing after a few minutes |

What simbox adds over the iOS 26.5 path: a current x86sim, an accessibility snapshot of the screen as text, taps
on elements, a browser viewer (`simbox native serve`), saved device states, and pause and resume.

Not tried: the `fast` fidelity (2x and fewer effects; `simbox native fidelity ios27 fast` failed with "no x86sim
daemon"), the lean services preset, and Linux 6.11 or newer (x86sim warns that Linux 6.8 has no `PROCMAP_QUERY`,
which slows darlingserver).
