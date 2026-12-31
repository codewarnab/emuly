#!/usr/bin/env bash
# Boot the Android emulator inside a Codespace, wait for boot.
# Run inside codespace: bash boot.sh [cold|resume] [AVD_NAME]
# Every boot is a cold boot. The raw emulator runs with -no-snapshot, which
# skips the snapshot load and stops the snapshot save on exit.
# Measured 2026-11-09 (issue #15): after a codespace restart a snapshot load
# costs 163-201 s while a cold boot costs 108-145 s, and the save costs ~20 s
# on every stop. The Android CLI path was removed because
# `android emulator start --cold` still saved a 1.76 GB snapshot.
# The first argument is accepted for compatibility and ignored.
# TODO: a cold boot loses running services, pending alarms and notifications.
# Tell agents and tests that the phone restarted (for example, a boot count or
# last-boot time in the /v1 phone status), so alarm and WorkManager tests can
# re-check their state instead of failing by surprise.
set -euo pipefail
# shellcheck disable=SC2034 # progress.sh reads it
PH_PRODUCER=boot
source "$(dirname "$0")/progress.sh"
source "$(dirname "$0")/env.sh"

MODE="${1:-cold}" # accepted for compatibility with POST /boot; every boot is cold
AVD_NAME="${2:-$AVD_NAME}"
LOG=/tmp/emulator.log
PORT=$EMULATOR_CONSOLE_PORT

# A cold boot starts every Google app at once on a cold disk, so some miss their
# startup limits and Android shows "isn't responding" dialogs. They recover by
# themselves; hide the dialogs so the first screen is usable (issue #15).
hide_anr_dialogs() {
  adb -s "emulator-$PORT" shell settings put global hide_error_dialogs 1 >/dev/null 2>&1 || true
}

# TalkBack speech is not set up at boot: the first TalkBack on installs Piper, or eSpeak NG when
# Piper fails (runner/talkback-route.mjs). Phones without TalkBack pay nothing.

# KVM access re-fix (resets on every codespace stop/start)
kvm_fix || exit 1

# A new phone needs room for its data disk first. Before the lock: this can take minutes, and a second boot.sh
# waits only 180 s for the lock. It returns at once when the data disk exists or qemu runs.
ph_begin disk_wait
wait_for_userdata_space || exit 1
ph_end

# One boot.sh at a time from here until qemu runs. On a wake the runner is up a few seconds after this
# script starts, and its POST /boot runs a second boot.sh before the first has started qemu. Without the lock, the
# second one would see no qemu, delete the first one's locks and start a second emulator on the same disk.
# flock -u frees it for every process that inherited the descriptor, so a daemon cannot keep it.
exec 7>/tmp/emuly-boot.lock
flock -w 180 7 || { echo "FATAL: another boot.sh did not start the emulator in 180 s"; exit 1; }

# Refuse to double-start (bracket trick so pkill via ssh can't kill itself).
# issue #15 P3: a wake can reach here while setup's early boot still runs, so join
# that boot instead of returning before Android is ready for POST /boot.
if qemu_running; then
  flock -u 7; exec 7>&-
  echo "ALREADY RUNNING. Attach with: adb connect localhost:$PORT"
  adb start-server >/dev/null 2>&1 || true
  joined=0
  # Check first, so an already booted phone returns at once. No ph_begin here: the
  # boot that owns qemu writes the boot progress records.
  # Check every second: the old 5 s step added up to 5 s to every ready time.
  for _ in $(seq 1 600); do
    if boot_completed; then
      joined=1; break
    fi
    qemu_running || { echo "EMULATOR DIED while joining. Last log:"; tail -20 "$LOG" 2>/dev/null || true; exit 1; }
    sleep 1
  done
  [ "$joined" = 1 ] || { echo "TIMEOUT: emulator did not finish booting."; exit 1; }
  hide_anr_dialogs
  echo "BOOTED (joined): adb -s emulator-$PORT"
  exit 0
fi

# Written only when the empty home screen check below acts. The runner reads it after boot.sh (runner.mjs).
BOOT_NOTE="$(dirname "$0")/../.boot-note"
rm -f "$BOOT_NOTE"

avd_dir="$HOME/.android/avd/${AVD_NAME}.avd"
[ -d "$avd_dir" ] || { echo "FATAL: AVD $AVD_NAME missing. Run setup.sh first."; exit 1; }

# A qemu process killed mid-snapshot leaves a lock behind. The next start then
# fails with: FATAL | A snapshot operation for '<avd>' is pending and timeout
# has expired. No qemu runs at this point (checked above), so every lock is stale.
mapfile -t stale_locks < <(
  find "$avd_dir" -maxdepth 3 -type f -name '*.lock' 2>/dev/null
  if [ -f "$avd_dir.lock" ]; then echo "$avd_dir.lock"; fi
)
if [ "${#stale_locks[@]}" -gt 0 ]; then
  echo "removing stale emulator locks: ${stale_locks[*]}"
  rm -f -- "${stale_locks[@]}"
fi

# Screen preset from the server (lib/shared/device-presets.ts), written by setup as device.env.
# Every boot is cold, so a config.ini edit here takes effect now. A missing device.env (a phone
# set up by an old server) gets the generic 720x1440 screen, not the 320x640 avdmanager default.
DEVICE_ENV="$HOME/emuly/device.env"
# shellcheck disable=SC1090
[ ! -f "$DEVICE_ENV" ] || source "$DEVICE_ENV"
# An old server wrote empty sizes for "generic": those also get 720x1440.
if [ -z "${EMULY_LCD_WIDTH:-}" ]; then
  EMULY_PRESET=generic EMULY_DEVICE="" EMULY_LCD_WIDTH=720 EMULY_LCD_HEIGHT=1440 EMULY_LCD_DENSITY=320
fi
cfg="$avd_dir/config.ini"
if [ -f "$cfg" ]; then
  # set_cfg (env.sh) for this one file. Self-contained: lib/shared/device-presets.test.ts runs this block alone.
  cfg_set() { sed -i "/^$1[ ]*=/d" "$cfg"; echo "$1=$2" >> "$cfg"; }
  cfg_set hw.lcd.width "$EMULY_LCD_WIDTH"
  cfg_set hw.lcd.height "$EMULY_LCD_HEIGHT"
  cfg_set hw.lcd.density "$EMULY_LCD_DENSITY"
  # A phone moved to a preset without a device id must not keep the old one.
  if [ -n "${EMULY_DEVICE:-}" ]; then cfg_set hw.device.name "$EMULY_DEVICE"; else sed -i '/^hw.device.name[ ]*=/d' "$cfg"; fi
  echo "preset: ${EMULY_PRESET:-generic} ${EMULY_LCD_WIDTH}x${EMULY_LCD_HEIGHT} ${EMULY_LCD_DENSITY}dpi"
fi

# 2 guest cores: cold boot 68 s -> 35 s and no startup ANRs (1 core before).
# 4 guest cores gave no further boot gain and left less CPU for SwiftShader and the encoder.
# 3 cores (tested 2026-12-01, 23 boots) saved under 1 s of boot but made scrolling pauses ~3x longer
# while the host was busy. Revisit only if the host CPU budget or the video pipeline changes.
if [ -f "$avd_dir/config.ini" ]; then
  set_cfg "$avd_dir/config.ini" hw.cpu.ncore 2
fi

# Larger memory pages (transparent_hugepage=always) gave no gain on 22 Dec 2026: qemu already uses them (docs/performance-tried.md).
# 8 GB guest RAM. avdmanager writes hw.ramSize=96M, and the emulator then gives Android ~3.8 GB.
# Measured 2026-11-15 on standardLinux32gb (16 GB host), 2560x1600, 2 cores, warm disk:
#   default: boot 32.9 s, Android free 2000 MB, 4 app kills, qemu 4519 MB, host free 10279 MB
#   8192:    boot 33.0 s, Android free 5938 MB, 0 app kills, qemu 4671 MB, host free 10097 MB
# The boot time does not change; the gain is that apps the user opens stay in memory.
# The host pays only for pages Android uses, so the cost at boot is ~150 MB.
if [ -f "$avd_dir/config.ini" ]; then
  set_cfg "$avd_dir/config.ini" hw.ramSize 8192
fi

# Android data partition: 14 GB, or the largest size that fits (avdmanager writes less). The partition file is on
# the "/" disk (~/.android/avd), so it shares the 30.5 GB codespace disk. Settings rounds the total to a power of 2:
# 14 GB shows "16 GB total"; 16 GB showed "32 GB total, 16 GB used" with 15 GB free. The size counts only when
# the data disk is made, so it is set only then. An existing 6 GB disk does not grow (encrypted ext4 that
# Android cannot grow while mounted; tested 11 Dec 2026), and its data stays safe.
# wait_for_userdata_space ran above. The emulator needs 1.2 times the size free (env.sh).
if [ -f "$avd_dir/config.ini" ] && ! has_userdata; then
  data_gb=$(data_partition_gb) || data_gb=6
  set_cfg "$avd_dir/config.ini" disk.dataPartition.size $((data_gb * 1024 * 1024 * 1024))
  echo "data partition: $data_gb GB, free disk $(free_disk_mb) MB"
fi

ph_begin adb_init
adb start-server >/dev/null 2>&1 || true
ph_end

# --- Raw emulator with verified headless flags (suite must stay explicit) ---
# No -no-audio: scrcpy captures Android's audio output inside the guest, so the phone needs an
# audio device. The host has no sound card; the emulator logs "Could not init 'pa' audio driver"
# and boots normally (2026-11-18: cold boot 51.5 s). With -no-audio, scrcpy sends only silence.
# Keep SwiftShader. On Bright Fox (2026-12-01, emulator 37.3.10, 2 guest cores,
# Auto stream), SwANGLE showed the first picture sooner in all four cold-boot pairs
# (median 36.7 s -> 31.4 s). Icons appeared sooner in only two pairs, and the median
# wait from picture to icons grew from 12.7 s to 16.8 s. The median 95th-percentile
# scrolling frame gap grew from 168 ms to 231 ms, with longer gaps in three pairs.

# Android 17's graphics driver aborts when it reads the screen and the emulator does not offer DMA reads
# ("Assertion failed: !...hasReadColorBufferDma"). A screenshot, the video and the launcher all read it, so Android
# restarted every 30 s. Emulator 37.3.10 offers DMA reads only with both features below; GLDirectMem alone still
# crashed (31 Dec 2026, android-37.2 rev 8, standard and Google Play). Other versions keep the emulator's defaults.
features=-Vulkan
if grep -qE '^image\.sysdir\.1[ ]*=.*/android-37\.' "$avd_dir/config.ini" 2>/dev/null; then
  features="$features,GLDirectMem,HasSharedSlotsHostMemoryAllocator"
fi
flags=(-no-window -no-boot-anim -gpu swiftshader -no-metrics
       -feature "$features" -camera-back none -camera-front none -port "$PORT"
       -no-snapshot)
# -no-snapshot skips the load AND stops the save on exit. The save is the 2.5 GB
# ram.bin write that made every stop take ~20 s and every wake load it again.
# Writable system (docs/writable-system-plan.md): off unless the runner wrote system.env
# (POST /system/writable). Separate from device.env, so setup never turns it off.
SYSTEM_ENV="$HOME/emuly/system.env"
EMULY_WRITABLE_SYSTEM=0
# shellcheck disable=SC1090
[ ! -f "$SYSTEM_ENV" ] || source "$SYSTEM_ENV"
if [ "$EMULY_WRITABLE_SYSTEM" = "1" ]; then
  flags+=(-writable-system)
  echo "system: writable"
fi
if [ "$MODE" = "resume" ]; then
  echo "note: resume requested; every boot is cold (issue #15)"
fi

# Egress (docs/phone-proxy-plan.md): every guest TCP connection goes to the runner gateway
# (egress.mjs on 127.0.0.1:8792), so `emuly proxy` can change the path with no restart.
# Gateway down = no internet for the phone (fail closed). It never goes direct.
# Phone has no internet? First check that the runner and egress.mjs run (runner.mjs needs ws.cjs).
flags+=(-http-proxy "http://127.0.0.1:$EGRESS_PORT")
# DNS goes to egress-dns.mjs on 127.0.0.77:53 (127.0.0.53 is systemd-resolved). Port 53 needs
# a copy of node with cap_net_bind_service. If that fails, DNS stays on the codespace resolver.
source "$(dirname "$0")/node-path.sh"
node53=/tmp/emuly-node53
if [ ! -x "$node53" ] && command -v node >/dev/null; then
  cp "$(command -v node)" "$node53" && sudo -n setcap cap_net_bind_service=+ep "$node53" 2>/dev/null || rm -f "$node53"
fi
if [ -x "$node53" ] && ! pgrep -f "emuly-node53 .*egress-dns.mj[s]" >/dev/null; then
  setsid nohup "$node53" "$(cd "$(dirname "$0")/../runner" && pwd)/egress-dns.mjs" >/tmp/emuly-dns.log 2>&1 </dev/null &
  for _ in $(seq 1 20); do grep -q "emuly dns on" /tmp/emuly-dns.log 2>/dev/null && break; sleep 0.1; done
fi
if pgrep -f "emuly-node53 .*egress-dns.mj[s]" >/dev/null; then
  flags+=(-dns-server 127.0.0.77)
else
  echo "note: egress dns did not start; the phone uses the codespace resolver"
fi

# Disk pre-read (docs/cold-boot-disk-warmup-plan.md, option B). After a codespace start the page
# cache is empty and the emulator reads 400–700 MB of system.img in small reads at ~19 MB/s. That slow
# disk made SystemUI miss its startup limit (the empty home screen below). preload.py reads the
# pages that a recorded cold boot used, in large reads in offset order, at idle I/O priority, while
# the emulator starts. No map yet: it marks this boot to record one. It never stops a boot.
# Tested on phone-jolly-panda (Pixel Tablet, 11 Dec 2026), one cold codespace start per boot:
#   without B: 28 boots, 3 empty home screens (11%), median boot 40.9 s, p90 49.5 s.
#   with B:    22 boots, 0 empty home screens,       median boot 38.3 s, p90 40.0 s.
#   22 clean boots in a row without B has about an 8% chance, so B is very likely the cause.
# The record boot saved 652 MB in 397 ranges. Each phone records its own map on its first cold
# boot with this script, so a new prebuild is not needed.
# Also no gain on 22 Dec 2026: reading in boot order, 64 reads at a time, a list made in the prebuild and read before Emuly
# connects, and a compressed system.img. Numbers: docs/performance-tried.md.
# Rejected: option A (read the whole image first) is too slow at 19 MB/s; option C (pre-read from
# inside Android) is blocked by SELinux. See the plan doc.
PRELOAD_MAP="$HOME/emuly/preload.map"
python3 "$(dirname "$0")/preload.py" start "$avd_dir" "$SDK_DIR" "$PRELOAD_MAP" || true

# Keep the previous boot's log so a bad boot can be compared with the last one.
mv -f "$LOG" "$LOG.cli" 2>/dev/null || true
# Phase code stays "fallback_boot": diagnostics map it to bootMethod=raw_fallback.
ph_begin fallback_boot
# The log reader's shell sends its own output to /dev/null first. Before, that shell kept boot.sh's
# stdout open, so the runner's POST /boot waited the full 10 min timeout after Android was ready.
setsid "$SDK_DIR/emulator/emulator" -avd "$AVD_NAME" "${flags[@]}" \
  > >(exec >/dev/null 2>&1; exec nohup setsid python3 "$(dirname "$0")/bounded-log.py" "$LOG") 2>&1 </dev/null &
EMU_PID=$!
ph_end
# The emulator program becomes qemu after a moment, and on a cold disk that took more than 10 s (22 Dec 2026). Keep the
# lock until then: with a 10 s limit, a waiting boot.sh saw no qemu and started a second emulator on the same disk.
for _ in $(seq 1 1500); do qemu_running && break; kill -0 "$EMU_PID" 2>/dev/null || break; sleep 0.1; done
flock -u 7; exec 7>&-
echo "emulator started pid=$EMU_PID avd=$AVD_NAME mode=cold port=$PORT"

booted=0
ph_begin boot_completed
for _ in $(seq 1 600); do
  sleep 1
  if boot_completed; then
    booted=1; break
  fi
  kill -0 "$EMU_PID" 2>/dev/null || { echo "EMULATOR DIED. Last log:"; tail -20 "$LOG"; exit 1; }
done
[ "$booted" = 1 ] || { echo "TIMEOUT: no boot in 10 min. Last log:"; tail -20 "$LOG"; exit 1; }
ph_end

# Writable system: -writable-system only allows a remount. `remount` turns off verity and sets up
# the overlay; the first time it asks for a reboot. Agents cannot do this (the adb proxy refuses
# remount and reboot, and `su 0 mount -o remount,rw` fails under verity), so boot does it here.
if [ "$EMULY_WRITABLE_SYSTEM" = "1" ]; then
  out=$(timeout 120 adb -s "emulator-$PORT" shell su 0 remount 2>&1 || true)
  if printf '%s' "$out" | grep -qi "reboot"; then
    echo "system: verity off, rebooting once"
    adb -s "emulator-$PORT" shell su 0 reboot >/dev/null 2>&1 || true
    # Wait for the old boot to end, then for the new one.
    for _ in $(seq 1 60); do boot_completed || break; sleep 1; done
    booted=0
    for _ in $(seq 1 600); do
      sleep 1
      if boot_completed; then booted=1; break; fi
      kill -0 "$EMU_PID" 2>/dev/null || { echo "EMULATOR DIED after the remount reboot. Last log:"; tail -20 "$LOG"; exit 1; }
    done
    [ "$booted" = 1 ] || { echo "TIMEOUT: no boot in 10 min after the remount reboot."; exit 1; }
    out=$(timeout 120 adb -s "emulator-$PORT" shell su 0 remount 2>&1 || true)
  fi
  if printf '%s' "$out" | grep -q "Remount succeeded"; then echo "system: /system is writable"
  else echo "system: remount failed: $(printf '%s' "$out" | tail -1)"; fi
fi

# Empty home screen check (seen 8 Dec 2026 on phone-eager-egret, on some boots only).
# Why: a cold boot starts many Google apps at once on 2 CPUs. If SystemUI does not finish its
# startup in time, Android records an ANR "failed to complete startup", kills SystemUI and starts
# it again. The screen can then show only the wallpaper while apps run. It is a race, so a quiet boot does not show it, and a
# SystemUI kill after boot does not cause it.
# What: we cannot stop the race, so we check the result: the launcher window must be visible. The
# old check (DefaultTaskDisplayArea in the layer list) showed only that the layer exists, not that
# the launcher shows. A healthy phone has the launcher at once and
# pays less than 1 s. A phone without it restarts Android once; the second boot is warm and passes.
# The marker file BOOT_NOTE tells the runner, which tells Emuly: the event log shows the restart
# to the user, and agents read it from the phone's events.
# No false restarts: only a clear answer counts. "missing" needs a dumpsys that worked and listed
# at least 10 layers and no visible launcher window. A failed, slow or empty adb call is "unknown" and
# never triggers a restart. We restart only after 5 "missing" answers and no "ok" in 30 s.
app_layer_state() {
  local list home
  # The home app that Android uses now (the user can pick another launcher). Before the user
  # unlocks, or with two home apps and no default, it is FallbackHome or ResolverActivity: then
  # match any window with "launcher" in its name.
  home=$(timeout 5 adb -s "emulator-$PORT" shell cmd package resolve-activity --brief \
    -a android.intent.action.MAIN -c android.intent.category.HOME 2>/dev/null | tr -d '\r' | tail -1)
  case "$home" in */*) home=${home%%/*} ;; *) home= ;; esac
  case "$home" in com.android.settings|android) home= ;; esac
  list=$(timeout 8 adb -s "emulator-$PORT" shell dumpsys SurfaceFlinger 2>/dev/null) || { echo unknown; return; }
  # The home window layer: "Layer [N] <package>/<activity>#<id>". Skip the
  # ActivityRecordInputSink layers: they always show "invisible reason=hidden by parent".
  # Why the package and not only "launcher" in the name: a user can set another home app. A name
  # match then never finds a visible launcher, and each cold boot restarts Android for nothing.
  # Tests (11 Dec 2026, phone-jolly-panda): home screen = ok; Settings in front = missing (2 of 2);
  # 3 s after the HOME key it said missing once (the switch animation), then ok 6 of 6; adb down =
  # unknown. So one "missing" means nothing: we need 5 and no "ok" in 30 s. A SystemUI kill early
  # in boot did not cause the empty screen (2 runs). D has not yet seen a real empty-screen boot.
  if printf '%s\n' "$list" | awk -v pkg="$home" '
    /^  Layer \[/ { if (h && !v) ok=1; h=0; v=0
      if ($0 !~ /InputSink/ && $0 ~ /#/ && (pkg != "" ? index($0, "] " pkg "/") : $0 ~ /[Ll]auncher.*(Activity|Launcher)#/)) h=1 }
    h && /invisible reason/ { v=1 }
    # Android 13 and older: "+ BufferQueueLayer (<package>/<activity>#<id>)", then "Region VisibleRegion (this=0 count=N)".
    # A layer that no one can see has count=0.
    /^\+ [A-Za-z]*Layer \(/ { o=0
      if ($0 !~ /InputSink/ && $0 ~ /#/ && (pkg != "" ? index($0, "(" pkg "/") : $0 ~ /[Ll]auncher.*(Activity|Launcher)#/)) o=1 }
    o && /Region VisibleRegion .*count=[1-9]/ { ok=1 }
    END { if (h && !v) ok=1; exit !ok }'; then
    echo ok
  elif [ "$(printf '%s\n' "$list" | grep -cE '^  Layer \[|^\+ [A-Za-z]*Layer \(')" -ge 10 ]; then echo missing
  else echo unknown; fi
}
app_layer_ok() { [ "$(app_layer_state)" = ok ]; }
layer_ok=0; missing=0; check_end=$((SECONDS + 30))
while [ "$SECONDS" -lt "$check_end" ]; do
  case "$(app_layer_state)" in ok) layer_ok=1; break ;; missing) missing=$((missing + 1)) ;; esac
  sleep 1
done
[ "$layer_ok" = 0 ] && [ "$missing" -lt 5 ] && { echo "display: check gave no clear answer ($missing missing), no restart"; layer_ok=1; }
if [ "$layer_ok" = 0 ] && [ "${EMULY_REPAIR_HOME:-0}" != 1 ]; then
  # An agent started this phone (EMULY_REPAIR_HOME is not 1). Agents do not need the home screen:
  # adb, installs and app starts work. So do not restart; tell the agent why the screen is empty.
  echo "display: app layer missing after a SystemUI restart, no restart (agent start)"
  echo not_repaired > "$BOOT_NOTE"
elif [ "$layer_ok" = 0 ]; then
  echo "display: app layer missing after a SystemUI restart, restarting Android once"
  # stop/start restarts only the framework (tested on phone-eager-egret). A user build (Google Play) has no su.
  if [ "$(adb -s "emulator-$PORT" shell getprop ro.build.type 2>/dev/null | tr -d '[:space:]')" = user ]; then
    adb -s "emulator-$PORT" reboot >/dev/null 2>&1 || true
  else
    adb -s "emulator-$PORT" shell su 0 sh -c "'stop; start'" >/dev/null 2>&1 || true
  fi
  for _ in $(seq 1 60); do boot_completed || break; sleep 1; done
  # The runner stops boot.sh after 600 s, so the second boot must end by 570 s of this script.
  while [ "$SECONDS" -lt 570 ]; do sleep 1; boot_completed && break; kill -0 "$EMU_PID" 2>/dev/null || break; done
  for _ in $(seq 1 20); do app_layer_ok && { layer_ok=1; break; }; sleep 1; done
  if [ "$layer_ok" = 1 ]; then echo "display: fixed"; echo restarted > "$BOOT_NOTE"; else echo "display: app layer still missing"; echo still_missing > "$BOOT_NOTE"; fi
fi

python3 "$(dirname "$0")/preload.py" record "$avd_dir" "$SDK_DIR" "$PRELOAD_MAP" || true
[ ! -f /tmp/emuly-preload.log ] || tail -1 /tmp/emuly-preload.log
hide_anr_dialogs
echo "BOOTED (cold): adb -s emulator-$PORT"
adb -s "emulator-$PORT" shell getprop ro.build.version.release | sed 's/^/android=/'
