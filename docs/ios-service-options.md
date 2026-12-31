# iPhone boot options

In **New phone**, select **iPhone Beta** and expand **Optional features**. Select the features you need, then create the phone. Each starts off. Enabling features may increase memory use or startup time. Some apps use more CPU if you open them without their services.

The dashboard saves the selection for future boots. Existing phones with a null selection keep their original x86Sim job list. New API phones use the all-off default. The API does not accept feature selections.

## What changes

The observations below come from the December 25 slim-mode benchmarks on x86Sim v0.1.0-pre2 and iOS 26.5. They describe the individual services tested there. The new combinations still need live verification.

| Feature | Job or setting | Effect |
| --- | --- | --- |
| Audio | `X86CODE_AUDIO=1` | Enables playback through the browser sound button. Microphone input stays disabled. |
| Maps | `navd` | Enables navigation. After opening Maps, the phone at Home used 1.34 cores without it and 0.09 with it in one comparison. |
| Photos | `assetsd` | Photos closed twice without it and opened in five of five attempts with it. |
| Messages | `translationd` | With Messages open, CPU use fell from 1.23 cores to 0.05–0.08. This does not enable iMessage. |
| Search | `searchd`, `corespotlightservice` | Restores Spotlight app results and Files Recents. The benchmark measured 109 MB in use. |
| Contacts | `contactsd` | Provides the local address book. Adding and editing contacts still need verification. |
| App links | `swcd` | Checks site associations for supported links. Opening an installed app still needs verification. |
| Widgets | `chronod` | Enables widget refresh. Widgets may appear blank without it. |

Audio is experimental. The [x86Sim notes](https://github.com/x86sim/x86sim/blob/v0.1.0-pre2/docs/notebook/FINDINGS.md) for this release say that `AVAudioEngine.start` fails with -10851 before it plays a sound. Emuly's mixer passed a test with synthetic input only. No app sound has been heard yet.

App links has a visible effect only when an app with site associations is installed. The dashboard cannot install iPhone apps yet.

UI tests is not an option. `testmanagerd` and `dt.automationmode-writer` are in the runtime's `Developer/Library/LaunchDaemons`. The pinned `mksimdevice.py` does not look there and stops the boot. The job also needs its sockets repaired, or it uses more than one core. The benchmark's `ui-tests/on.sh` has that repair.

## Boot path

The service list in `lib/shared/ios-services.ts` maps stable IDs to permitted jobs. Setup regenerates `device.env` from those IDs. The patch in `phone/ios/patch-mksimdevice.py` adjusts the pinned runtime's launch list before boot. Wallpaper and launch screens remain available through PosterBoard and splashboardd. No Apple files are included in the prebuild.

Audio uses an output-only Unix socket and mixes 20 ms frames into the existing authenticated Opus stream. The viewer must opt in to hear it. Volume and sound controls require an audio-enabled runner.
