# iOS phones on x86 codespaces: speed plan

Status (15 Dec 2026): steps 1, 2 and 4 are done and measured: iOS 26.5 x86_64 boots in about 50 s, touch works,
scroll is 25 to 32 fps at 2x with Metal on lavapipe (not the software renderer, which was slower). The phone is
not reliable yet: the screen stops changing after a few minutes. Numbers and the open problem:
[ios-evidence/x86-ios26-native/README.md](ios-evidence/x86-ios26-native/README.md). The text below is the
plan of 11 Dec; its gains were estimates.

## What we measured (x86sim 0.12.8, iOS 27.2, 4-core codespace, no GPU)

- Install: 21 s. Runtime download and AOT build: about 22 min.
- Boot: iOS starts and about 60 system processes run, but the home screen never shows.
- SpringBoard restarts about every 20 s (47 times in 30 min), with no crash report.
- Each iOS process loads a 2.4 GB translated-code cache (about 7.6 s). RAM peak: 14.4 GB of 16 GB.
- Host fixes needed: move away the fake `/usr/local/bin/systemctl`, and remove the default ACL on `/tmp`.

## Root cause

iOS 27 simulator runtimes are arm64 only. x86sim must translate every instruction to x86 (dynarmic), and the
codespace has no GPU. A rewrite on the same hardware cannot remove translation, but a different runtime can.

## Key finding

iOS 26 is the last iOS version with a "universal" simulator runtime that holds x86_64 code
(`xcodebuild -downloadPlatform iOS -architectureVariant universal`). Xcode 27 has no Intel simulators.
Darling runs x86_64 Mach-O code natively. x86sim sends code to its translator only when a program is arm64 only.

## Steps, biggest gain first

1. **Use the iOS 26 universal runtime (x86_64).** No translation, no 2.4 GB cache for each process,
   about 2 GB less RAM for each big process. Estimated CPU work: one third or less. Cost: we stay on iOS 26.
   x86sim supports only iOS 27, so we must make iOS 26 run under Darling. This is the main work.
2. **Write our own touch injector.** Send touch events straight into `backboardd`, as test tools do.
   No Apple ID, no Xcode download, less than 5 ms from host to iOS. Keep the 16 ms touch-message rule.
3. **Save a booted phone and restore it** (for example with CRIU) from the prebuild.
   Phone start: about 5–15 s, not 20 min. Risk: Darling processes may not restore cleanly.
4. **Render a smaller screen on the CPU.** Use the iOS software renderer (`X86SIM_METAL=0`), not Metal on
   lavapipe. Render at 2x (804×1748), not 3x (1206×2622): about 2.25 times fewer pixels.
   Estimated 2–3 times faster frames.
5. **Start only the daemons we need** (`A64_JOBS=min` or `slim`; drop Siri, Health, Maps, sharing).
   Estimated 30–50% less idle RAM and CPU.
6. **Reuse Emuly's streaming path.** Browser touches go straight to the codespace over the Android WebSocket.
   H.264 at ultrafast and zerolatency, nearest codespace region. About 20–40 ms of network and encode time.

## Expected result (estimates)

| Measure | Today (iOS 27, translated) | After steps 1–6 |
|---|---|---|
| Phone start | 20+ min, no home screen | 5–15 s (restore) |
| Touch to screen change | not possible (no touch) | about 80–150 ms |
| Frame rate | very low | 20–40 fps at 2x on 4 cores |
| RAM | 14 GB peak | about 6–9 GB |

## Limits

- Steps 1 and 2 take weeks, not days.
- Native feel (16 ms at 60 fps) is not possible on 4 CPU cores with no GPU.
- iOS 26 is the last version with x86_64 code. On x86 we stay on iOS 26.
- x86sim is GPL-3.0: a fork stays open source. simbox is non-commercial: do not use its code.

## Sources

- https://developer.apple.com/forums/thread/793256 (universal runtime download)
- https://developer.apple.com/forums/thread/796224 (Intel Macs and iOS 26 simulators)
- https://developer.apple.com/forums/thread/837071 (no Intel simulators in Xcode 27)
- x86sim `docs/ARCHITECTURE.md`, `docs/METAL.md`
