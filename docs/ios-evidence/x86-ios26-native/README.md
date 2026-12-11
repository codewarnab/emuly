# iOS 26.5 x86_64 (no translation) in a codespace: findings, 12 Dec 2026

Plan: [docs/ios-x86-speed-plan.md](../../ios-x86-speed-plan.md), step 1.

## Setup

- Codespace: account asmitapramanick, repo `asmitapramanick/iossim-test`, 4 cores, 16 GB, devcontainer
  `"privileged": true` (Darling needs CAP_SYS_ADMIN). Stopped on 12 Dec, about 01:30 IST. `/tmp` is kept on stop
  only if the codespace is not rebuilt; re-run the setup if it is gone.
- x86sim release `v0.1.0-pre2` AppImage (tag bd478994, before commit 32c0e84 removed the x86_64 path). Its payload has
  every x86_64 helper (simhost, SimFramebuffer, SimulatorHID, iosurfaced, ...), Darling, `ipsw` and `7z`.
- Runtime: iOS 26.5 RC 23F73 **universal** (x86_64 + arm64), from Apple's catalogue, no login. 10.6 GB download in
  about 70 s, 24 GB unpacked. Setup script: `x86setup.sh` (patches `runtime-fetch.py` to pick 26.x and the x86_64
  asset).
- Boot: `boot.sh` (env), `fix3.sh` (stop + boot). Demo + recording: `demo.sh`.

## Fixes needed, in order

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 1 | `darling: Permission denied`, `ln: ... Permission denied` | `/opt/x86code` mode 700, tree owned by root | `chmod 755 /opt/x86code{,/darling}`, tree owned by the user, `bin/darling` root 4755 |
| 2 | mdnsresponder crash | no `dns` module | `apt install python3-dnspython` |
| 3 | `Cannot mount overlay: Invalid argument` | Darling prefix `~/.darling` is on the container overlay; overlay upper dir on overlay is not allowed | `DPREFIX=X86SIM_DPREFIX=/tmp/dprefix` (ext4) |
| 4 | dyld cache build fails the same way | its prefix is `~/scratch/...` | `X86SIM_SCRATCH=/tmp/scratch X86SIM_CACHE_PREFIX=/tmp/cache-prefix`; the command is `x86sim cache build` (not `dyldcache build`); 108 s, 4.4 GB |
| 5 | **Every boot hangs, no frame, launchd log stops at ~260 lines** | **Deadlock.** launchd_sim logs into the simulator syslog socket (`.../SimDevice.<udid>/syslogsock`, unix dgram). syslogd has not checked in yet, so nobody reads it. Send-Q fills at 213504 bytes (Linux default wmem), launchd_sim blocks in `sendto` (`sock_alloc_send_pskb`), and syslogd waits for launchd_sim to hand it the socket. Every other process waits on launchd. | `sysctl net.core.{w,r}mem_{default,max}=33554432 net.unix.max_dgram_qlen=100000`. The iOS 27 test (SpringBoard loop, launchd log stopping early) shows the same sign: retest it with this sysctl. |
| 6 | `framecheck` and `simrecord` see no frames | simfb's default ring path `/Volumes/SystemRoot/dev/shm/...` does not reach the host's `/dev/shm` | patch `mksimdevice.py` to pass `SIMFB_RING` for x86_64 too (`ringpatch.py`), `SIMFB_RING=/Volumes/SystemRoot/tmp/x86code-simfb.ring`, `SIMFB_RING_LINUX=/tmp/x86code-simfb.ring` |
| 7 | `Failed to connect to bus` | installing ffmpeg pulled in `systemd-run`; `limited.sh` then uses it | `X86SIM_IO_MAX=0` |

Note: `X86CODE_METAL=0` is the documented software-render switch. `X86CODE_METAL=` (empty) also works.

## Results

- **Boot to home screen: 66 s** (boot 10, warm dyld cache, CPU rendering). First good boot: 3 min 15 s. RAM about
  3.8 GB used.
- Home screen: `home.png`. Settings opens with `x86sim app com.apple.Preferences`: `c.png`.
- A "Allow widgets from Maps to use your location?" alert sits over everything. The software renderer draws it with
  no glass background, so the screen only looks dimmed. `seedperms` did not pre-answer it.

## Open problem: the screen almost never redraws

- The frame ring gets about **1 frame every 25 s** (49 frames in about 4 min). `demo.mp4`: 45 s, 6 frames.
- Touches reach SimulatorHID (`simhid: touch down/up` in backboardd's log), but nothing changes on screen, and the
  "Don't Allow" tap and Home press showed no effect.
- No socket is full, no process is busy (backboardd about 12% CPU), no crash.
- Guess: CoreAnimation's render server gets no regular vsync / display-link tick in the software-render path, so it
  commits only on rare timers. simfb's own pacing (`SIMFB_HZ`, default 60) is not the limit.
- Next steps:
  1. gdb backboardd threads (as for launchd_sim, `logs/launchd_sim-stacks.txt`), map addresses with the dyld cache
     (`ipsw dyld a2s`), find what the render thread waits on.
  2. Read simfb.c vsync / `SFBSwapchain` present path and x86sim `docs/METAL.md` "software renderer" notes.
  3. Try `X86CODE_METAL` unset with lavapipe (mesa-vulkan-drivers is installed) as a CPU Vulkan device for mtlvk.

## Files

- `x86setup.sh`, `boot.sh`, `fix*.sh`, `demo.sh`, `ringpatch.py`, `mksimdevice.patch`: scripts as run.
- `logs/`: setup log, boot output, darlingserver log, launchd_sim stacks, kept logs of the failed boots.
