# Cold boot: blank home screen and slow boot (plan)

Status: B and D built and tested on 11 Dec 2026 (section 7), not pushed. Written 11 Dec 2026. Test account: the `arnab-naalandaai` GitHub account
(`GH_TOKEN=$(gh auth token -u arnab-naalandaai) gh codespace ...`). Do not switch the active `gh` account.

## 1. The problem

On some cold boots the home screen shows only the wallpaper, with no icons.

Evidence from `phone-jolly-panda` (Pixel Tablet, runner 81, image 2, boot at 14:19 UTC on 11 Dec 2026):

- SystemUI started at 14:19:31. At 14:19:50 Android logged
  `ANR in com.android.systemui ... failed to complete startup` and killed it (~19 s).
- The ANR report said: `98% TOTAL: 8.6% user + 46% kernel + 42% iowait`,
  `/proc/pressure/io some avg10=83.32 full avg10=30.17`, system_server `357 major` faults.
- Only ~10 processes had started by then. Play services, the Google app and Android System Intelligence
  started at 14:19:49 or later. So "too many apps at once" is not the cause. The disk is.
- After the SystemUI restart, `DefaultTaskDisplayArea#74` was attached to Display 0, and the launcher was
  the resumed activity. But SurfaceFlinger said the launcher layer was
  `invisible reason=hidden by parent or layer flag`. The icons came back by themselves some minutes later.

Why the existing repair (`f471b08`, `be56b8b`) did not act:

1. `app_layer_state` in `phone/scripts/boot.sh` only checks that a `DefaultTaskDisplayArea` layer exists.
   Here it existed, so the check said "ok" (`boot_note` stayed `NULL`).
2. `phones.home_repair` was `0` (an agent or API start), so boot would only write `not_repaired`.

Root cause: after a codespace starts, the host page cache is empty. `system.img` (4.4 GB) is read
page by page with random small reads. SystemUI waits on disk and misses the process start timeout.

## 2. Facts that the plan depends on

| Fact | Source | Status |
|---|---|---|
| The emulator reads images through the host page cache (no O_DIRECT) | `/proc/<qemu>/fdinfo`: flags `02100000` | Checked (T0) |
| `system.img` is 4.4 GB, at `/opt/android-sdk/system-images/android-36/google_apis/x86_64/` | phone-jolly-panda | Checked |
| Userdata is `~/.android/avd/t.avd/userdata-qemu.img.qcow2` (1.5 GB) | phone-jolly-panda | Checked |
| Host: 4 vCPU, 15 GB RAM. Guest: 2 cores, 8 GB (`hw.ramSize 8192`) | `boot.sh`, `free -g` | Checked |
| `ro.hw_timeout_multiplier` scales `PROC_START_TIMEOUT` and other AMS/ATMS timeouts. Javadoc says it is for slow software emulators | AOSP commit `37374c9b6b26` | Not verified on API 36 |
| `ro.hw_timeout_multiplier` is not set on our phones | `getprop` on phone-jolly-panda (empty) | Checked |
| `-prop ro.hw_timeout_multiplier=2` does not reach Android: qemu-props sets `vendor.ro.hw_timeout_multiplier`, and SELinux denies it | logcat `avc: denied { set } ... vendor_default_prop` | Checked (T0). Option C is blocked |
| Baseline: 15 successful `boot_completed` steps since 1 Dec: min 46.6 s, avg 93.7 s, max 131.2 s | Turso `diagnostic_steps` | Small sample |
| `vmtouch` is in apt (Ubuntu jammy 1.3.1). `fincore` (util-linux) is NOT installed in the codespace | apt, codespace | Checked |
| No standard tool records and replays only the pages a boot touches (systemd-readahead was removed) | research | Build it with `mincore` if needed |

## 3. Options

| | Option | What it does | Gain | Risk |
|---|---|---|---|---|
| A | Full pre-read | `cat system.img vendor.img > /dev/null` in the background, started just before the emulator | Fewer disk waits for SystemUI and boot | 4.4 GB of cache next to an 8 GB guest; the read competes with boot for the disk |
| B | Recorded pre-read | Record the pages one cold boot touches (mincore), save as ranges, replay them with `posix_fadvise(WILLNEED)` or `dd` per range | Same gain, much less data (likely < 1.5 GB) | More code; the list changes with each image version |
| C | Longer timeout | `-prop ro.hw_timeout_multiplier=2` (or 3) | SystemUI is not killed; no hidden launcher | Real ANRs show later; does not make boot faster; may not apply on API 36 |
| D | Better home check | `app_layer_state` also checks that the launcher layer is visible, waits up to 30 s, then restarts | Catches the case that we missed | Only a repair, not a cure; agent starts still do not restart |

Recommended order: test C (cheapest, one flag) and A together but measured apart. Ship D in any case,
because it fixes a real hole in the existing check. Do B only if A costs too much memory or time.

## 4. Implementation

### 4.1 Pre-read (option A) in `phone/scripts/boot.sh`

Place it before `setsid "$SDK_DIR/emulator/emulator" ...` (around line 201), after the stale lock cleanup.

```bash
# Warm the host page cache: the emulator reads system.img through it (cache=unsafe). After a codespace
# start the cache is empty, and SystemUI missed its start timeout on disk waits (42% iowait, 11 Dec 2026).
warm_images() {
  local img="$SDK_DIR/system-images/$(image_dir)"   # use the same path setup.sh uses
  local avail_kb; avail_kb=$(awk '/MemAvailable/ {print $2}' /proc/meminfo)
  # Guest takes 8 GB. Keep 2 GB spare after the warm-up, or skip it.
  [ "$avail_kb" -gt $(( (8 + 2 + 5) * 1024 * 1024 )) ] || { echo "warm: skipped, ${avail_kb} kB available"; return; }
  nice -n 10 ionice -c 2 -n 7 cat "$img/vendor.img" "$img/system.img" > /dev/null 2>&1
}
ph_begin warm_images
warm_images &
WARM_PID=$!
ph_end
```

Notes:
- Run it in the background so the emulator still starts at once. Then test a variant that waits for
  the first N seconds (for example `timeout 15 cat ...`) before starting the emulator.
- `ionice` lowers its disk priority so it does not starve the guest's own reads. Measure both with and
  without `ionice` (T3).
- Kill `$WARM_PID` when `boot_completed` is true, so it does not keep the disk busy after boot.
- Find the image path from `env.sh` / `setup.sh` (`EMULY_IMAGE`, `~/.emuly-image`). Do not hard-code `google_apis`.
  Play Store phones use `google_apis_playstore`.
- Add a log line with the time it took and the bytes read, so the phone log shows it.

### 4.2 Timeout multiplier (option C)

Add `-prop ro.hw_timeout_multiplier=2` to `flags=(...)` in `boot.sh`, behind an env switch for the test
(`EMULY_TIMEOUT_MULT`, unset = no flag). Check first (T0) that `getprop ro.hw_timeout_multiplier` shows it.

### 4.3 Better home check (option D)

In `app_layer_state` (`boot.sh` ~line 251), "ok" must also need a launcher layer that is visible:

- Read the home package: `adb shell cmd package resolve-activity --brief -c android.intent.category.HOME -a android.intent.action.MAIN | tail -1`.
- From `dumpsys SurfaceFlinger` (full dump, not `--list`), find the layer block of that activity and check
  that it has no `invisible reason=`. Confirm the exact text on a healthy phone and on a bad one first.
- Wait up to 30 s for "visible" before calling it "missing". The launcher on jolly-panda came back by itself.
- Keep the rule "only a clear answer counts": an adb error is "unknown", never "missing".
- Agent starts: keep `not_repaired`, no restart. Decided by the user on 11 Dec 2026: agents get the phone
  sooner, and the `boot_note` message tells them why the home screen is empty.

### 4.4 Version and docs

- Any change in `phone/runner/` needs a `RUNNER_VERSION` raise in `phone/runner/contracts.mjs`.
  `boot.sh` is in `phone/scripts/`: check how scripts reach existing phones (setup copies them) and whether
  that also needs a version raise.
- Update the comment block above `app_layer_state` with what you find.

## 5. Test plan

All tests on codespaces of the `arnab-naalandaai` account. Each test starts from a stopped codespace,
so the page cache is cold. A boot inside a running codespace is NOT cold (the cache is still warm).
To force cold without a stop, use `sync; echo 3 | sudo tee /proc/sys/vm/drop_caches` on the host, but
confirm once that it gives the same numbers as a real stop and start.

### T0. Checks before any change (one phone)

1. Cache mode: start the emulator with `-verbose` once, or read the QEMU args, and confirm `cache=unsafe`
   (or anything that is not `none`/`directsync`). `/proc/<qemu pid>/cmdline` did not show `-drive` on
   jolly-panda, so use `-verbose` or `-debug-init`.
2. Install `fincore` (util-linux) or `vmtouch`. After a cold boot, `vmtouch -v system.img` must show
   resident pages. If it shows ~0, the cache is bypassed and option A is useless: stop and report.
3. Note how much of `system.img` one cold boot reads (`vmtouch system.img` right after `boot_completed`).
   This decides between A and B.
4. Cold read speed: after a fresh start, `dd if=system.img of=/dev/null bs=4M status=progress`.
   Note MB/s and the total time. If it is much slower than the boot, A cannot help, go to B.
5. `-prop ro.hw_timeout_multiplier=2`: boot once, then `getprop ro.hw_timeout_multiplier`.

### T1. Baseline (no change)

- 10 cold boots (stop codespace, start, boot). Record for each:
  - `boot_completed` time (from the progress file / `diagnostic_steps`)
  - SystemUI ANR yes/no: `adb logcat -d | grep "ANR in com.android.systemui"`
  - All startup ANRs: `adb logcat -d | grep -c "ANR in"`
  - Hidden launcher yes/no (screenshot + the SurfaceFlinger check from 4.3)
  - Time from `boot_completed` to icons visible
  - iowait and `/proc/pressure/io` from the ANR report, if there is one
  - Host `MemAvailable` after boot
- Use one machine type and one preset (Pixel Tablet, 2560x1600, the size that showed the bug).

### T2. Option C alone (`-prop ro.hw_timeout_multiplier=2`)

- 10 cold boots, same records. Expect: no SystemUI ANR, same or slower boot.

### T3. Option A alone (pre-read in the background)

- 10 cold boots with `ionice` and 10 without. Same records, plus warm-up time and bytes.
- Expect: fewer SystemUI ANRs and a shorter `boot_completed`.

### T4. A + C together

- 10 cold boots. This is the likely ship candidate.

### T5. Option D (repair check)

- Reproduce a hidden launcher: run cold boots of T1 until one shows it, or force it by killing SystemUI
  during boot (`adb shell su 0 kill <systemui pid>` a few seconds after it starts; check it gives the same
  `hidden by parent` state).
- Check that the new check says "missing" there, and "ok" on 10 healthy boots (no false restarts).

### T6. Side effects

- Play Store image phone: 3 cold boots with A + C. Check the image path and that boot works.
- First minute after boot: open Settings, Chrome and Play Store. Note the time to first frame vs baseline.
- Memory: host `MemAvailable` and Android `free` 5 min after boot. No app kills in `logcat` (`lowmemorykiller`).
- Scrolling (see the 2026-12-01 notes in `boot.sh`): the warm-up must be done before a user scrolls.

### Pass rule

Ship A and/or C only if, against T1: SystemUI ANRs go down, the median `boot_completed` does not grow by
more than 2 s, and no new app kills appear. Write the numbers in a table in the commit message and in the
comment above the new code in `boot.sh`, like the other measured comments there.

## 6. Before you push

- `pnpm lint`, `pnpm test`, `pnpm build`.
- Test locally first; do not push to test (memory: test locally before push).
- Show the diff and wait for a yes before a push to `main`.

## 7. Results (11 Dec 2026, IST)

Test scripts ran one cold codespace start per boot (stop, wait for Shutdown, start, run `boot.sh`).
"Bug" means a SystemUI ANR, and the launcher window was not visible within 120 s after boot.
In every run, a SystemUI ANR came with a hidden launcher, and no other run had a hidden launcher.

### T0: checks (phone-eager-cobra, Generic, Play Store image, 20:22–20:36 IST)

| Check | Result |
|---|---|
| Page cache | Used: `system.img` opened without O_DIRECT |
| Cache after a codespace start | `system.img` 0% resident (vmtouch), so each start is a cold boot |
| Cold `dd` of `system.img` (2.3 GB) | 122.9 s, ~19 MB/s. Option A (read all) takes longer than a boot |
| Data one cold boot reads | 357–463 MB (Generic); 615–760 MB (Tablet), up to 1.1 GB on bad boots. Option B reads only this |
| Option C (`-prop`) | Blocked by SELinux (see section 2) |
| Generic phone, 3 cold boots | 36.1–38.9 s, no ANR. The bug did not show on the small phone |

### T1: baseline (phone-jolly-panda, Pixel Tablet, google_apis, 20:38–22:21 IST)

28 cold boots without B: 10 in T1 (20:38–21:03) and 18 more (21:41–22:21). The 18 more runs were meant
for B, but Emuly setup uploaded the production `boot.sh` again during them, so they ran without B.

| Measure | Result |
|---|---|
| Bug | 3 of 28 (11%): runs at 20:48, 20:56 and 21:41 IST |
| Boot time of the bad boots | 53.8 s, 64.9 s, 122.9 s |
| `boot_completed`, all 28 | median 40.9 s, mean 45.3 s |
| Host iowait during boot | 5–19%; 42% on the 122.9 s boot |
| Low memory kills | 0 |

### T3-B: with B (phone-jolly-panda, 21:06–21:08 and 22:22–23:05 IST)

One record boot at 21:03 IST saved 652 MB in 397 ranges (`~/emuly/preload.map`, 10 kB).
Then 22 cold boots with the replay (2 before the setup upload, 20 from a private copy of the scripts).

| Measure | No change (28) | With B (22) |
|---|---|---|
| Bug | 3 (11%) | 0 |
| `boot_completed` median | 40.9 s | 38.3 s |
| `boot_completed` mean | 45.3 s | 39.2 s |
| 90th percentile | 49.5 s | 40.0 s |
| D printed a line (false "missing") | - | 0 of 22 |

With an 11% rate, 22 clean boots occur by chance about 8% of the time (0.89^22). So B very likely helps,
but this is not strong proof. Watch `boot_note` and boot times in Turso after the push.
The "replayed in X s" log line shows the time to queue the reads, not to finish them (0.5–15.6 s).

### T5: D (phone-jolly-panda, 23:07–23:25 IST)

| Test | Result |
|---|---|
| `app_layer_state` with Settings in front of the launcher (twice) | `missing` both times |
| `app_layer_state` on the home screen (7 checks) | `ok` 7 times |
| 3 s after the HOME key | `missing` once (the switch animation), then `ok` 6 of 6 times. One short `missing` never restarts: a restart needs 5 `missing` and no `ok` in 30 s |
| adb not running | `unknown` (never restarts) |
| Healthy cold boots with the new check | 26 of 26 `ok`, no restart, no `boot_note` |
| SystemUI killed as soon as it started (2 boots) | No bug: the new SystemUI showed the launcher. This matches the `boot.sh` note: only a kill from the startup ANR causes it |
| Settings opened right after `boot_completed` (2 boots) | Not a valid test: Settings opened after D had already passed |

Not tested: D on a real bug boot. None of the 3 bug boots ran the new check (they ran without B and D).
The test script's own check (the same awk rule) said "not visible" on all 3 bug boots and "visible" on every other boot.
