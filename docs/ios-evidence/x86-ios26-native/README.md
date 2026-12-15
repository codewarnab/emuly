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

## Update, 15 Dec 2026: touch works, 25 to 32 fps, still not reliable

New codespace (4 cores, 16 GB, kernel 6.8.0-1070-azure), set up with `phone/scripts/ios-x86/setup.sh`.

**Fixed**

- **Touch and Home.** pre2's `SimulatorHID` gives its touchscreen a `displayUUID` (added for iOS 27) and marks
  it built-in. iOS 26.5's backboardd drops every digitizer event from such a service. With os_log on it prints
  `[TouchEvents] ignoring digitizer event for display x86Code-main-display from unsupported service`. Fix: rename
  the key in the binary (file offset 0x260e, `displayUUID` to `displayUUIX`); `setup.sh` does it. The source fix is
  to leave out `displayUUID` in `host/simhid/simhid.m` for x86_64 iOS 26. Do not turn on os_log for backboardd:
  the first accepted touch then hangs its input thread.
- **The Maps location alert.** It shows about 2 min after boot and takes every touch. `IncidentalUseMode = 2` in
  the Maps entry of `locationd/clients.plist` answers it (`seed-location.py`; tested: no alert, the widget draws).
- **`SIMFB_HZ` had no effect on x86_64.** `mksimdevice.py` copied it only for arm64. Patched with the ring path.
- **A codespace start puts a default ACL back on `/tmp`**; Darling then cannot make its prefix. `setup.sh sysctl`
  removes it.

**Faster**

| Renderer | Size | Scroll |
|---|---|---|
| iOS software renderer (`X86CODE_METAL=0`) | 1179x2556, 3x | 12 to 17 fps |
| Metal on lavapipe (`X86CODE_METAL=all`) | 1179x2556, 3x | 15 to 19 fps |
| Metal on lavapipe | 786x1704, 2x (`X86SIM_SCALE=2`, our patch) | 25 to 32 fps |

Boot to home 48 to 71 s warm. First frame 95 to 320 ms after a swipe. About 3.9 GB RAM. The 2x size shows a few
striped columns at the right edge of the wallpaper.

**Still open: the screen stops changing**

- "1 frame every 25 s" is not constant. With the software renderer, 2 boots of 5 were fine (4,900 frames during
  the first boot) and 3 drew 19 to 28 frames and then nothing. With Metal, drawing goes on longer, but app
  launches and Home stop drawing. A boot that passes `boot.sh`'s check (Settings opens, Home draws) was stuck
  again 150 s later, with no alert on screen. So a retry at boot is not enough.
- In a stuck phone the machine is about 90% idle. `submits` equals `frames` in the ring, so CoreAnimation does
  not present; simfb drops nothing. SpringBoard's main thread (and a backboardd thread) sit in `recvmsg`: a
  synchronous XPC call that waits for a Mach reply. Services seen: `com.apple.accessibility.axassetsd.service`,
  `com.apple.appprotectiond.read` (then appprotectiond waits on `com.apple.dmd`), `com.apple.metal.simulator`,
  `com.apple.PowerManagement.control`, `com.apple.frontboard.systemappservices`. launchd logs "failed lookup" for
  most of them: pre2 does not start these daemons, and some have no job in the simulator runtime at all.
- Not the cause here: the VM clock (boot time minus monotonic is 0), a full socket, a busy process.

**Tried, did not fix it**

| Change | Result |
|---|---|
| Start `axassetsd` and `appprotectiond` | 2 good boots of 6 |
| Also start dmd, donotdisturbd, linkd, pointeruid | no home screen in 300 s |
| `X86CODE_METAL=refuse` (metalhostd holds the Metal names) | stuck |
| darlingserver `3b4de98` (pre2's pin) plus upstream fixes 757f254, 49d3107, 48e647f, d4f4c8b (lost reply after a signal) | 0 of 5 boots passed; no better than the stock binary |

**simbox / x86sim 0.15.2 with iOS 27.2 has the same failure (15 Dec)**

Same codespace, `phone/scripts/ios-simbox/`. With the sysctl fix iOS 27.2 does reach the home screen (the 11 Dec
attempt on 0.12.8 never did): first boot about 7 min, warm boot 106 s, scroll 2 to 6 fps, 3.4 to 7.4 GB RAM.
After about 5 min of app launches, scrolls and Home, no more frames came, the status bar clock stopped, the load
was 0.6, and `x86sim check` said "SpringBoard slow to answer now (busy: the main thread did not answer in time)".
So the stuck main thread is not special to pre2 or to iOS 26.5. What both runs share: this codespace (Linux
6.8.0-1070-azure, a Hyper-V guest, a privileged container with no systemd) and Darling. x86sim warns that Linux
6.8 has no `PROCMAP_QUERY`; a kernel of 6.11 or newer was not tried, because a codespace cannot change its kernel.

**Next**

1. Find the lost reply in darlingserver for one stuck call (trace the reply port, as in
   `docs/ios-upstream-notes.md` item 3a). The upstream RPC table changed after pre2, so a newer darlingserver
   needs a newer Darling userland too.
2. Or port the x86_64 path to a current x86sim (it has about 2,300 commits of Darling fixes after pre2).
3. Then: snapshot a booted phone, trim daemons, and connect Emuly's runner and stream.

## Files

- `phone/scripts/ios-x86/`: the current setup, boot and measuring scripts. The scripts below are the first run's.

- `x86setup.sh`, `boot.sh`, `fix*.sh`, `demo.sh`, `ringpatch.py`, `mksimdevice.patch`: scripts as run.
- `logs/`: setup log, boot output, darlingserver log, launchd_sim stacks, kept logs of the failed boots.
