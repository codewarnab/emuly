#!/usr/bin/env bash
# Graceful emulator stop. No snapshot is saved: boot.sh runs with -no-snapshot.
# Run it on a phone from another computer:  gh codespace ssh -c <NAME> -- bash emuly/scripts/stop.sh
# Then stop the codespace from there:       gh codespace stop -c <NAME>
#
# Why `adb emu kill`: qemu closes its disk files before it exits, in about 2 s.
# It ends qemu, not Android: Android gets no time to write its data. Without the `sync` before it,
# files saved up to 30 s before the stop were empty and new apps were gone (measured 29 Dec 2026).
#
# Exit codes: 0 emulator stopped or not running; 2 qemu still alive, or a boot.sh that never started it.
set -uo pipefail

source "$(dirname "$0")/env.sh"
ADB="${ADB:-$SDK_DIR/platform-tools/adb}"
# No step starts after this limit. The last one can add about 31 s: a save, a kill and a pause.
# The server waits for up to three runner answers of 80 s (STOP_ATTEMPTS).
LIMIT_S=120
SYNC_LIMIT_S=20
# qemu exits 1 to 3 s after a kill that works.
EXIT_LIMIT_S=10

# Ask Android to write its data to the disk. No root needed. adb refuses at once while Android is not up:
# then there is nothing new to save. A frozen Android must not keep the phone on, so the wait has a limit.
save_data() {
  timeout "$SYNC_LIMIT_S" "$ADB" -s "$EMULATOR_SERIAL" shell sync
  case $? in
    0) echo "android: data saved" ;;
    124) echo "WARN: android did not save its data in ${SYNC_LIMIT_S} s; the last changes can be lost" ;;
    *) echo "android: data not saved (android is not up, or adb failed)" ;;
  esac
}
boot_running() { pgrep -f "scripts/boot\.s[h]" >/dev/null 2>&1; }

killed_at="" saved=0
while [ "$SECONDS" -lt "$LIMIT_S" ]; do
  running=no; if qemu_running; then running=yes; fi
  if [ "$running" = no ] && [ -n "$killed_at" ]; then
    # Do not wait for boot.sh here: its home screen check can still run for 30 s.
    echo "emulator: fully exited (no snapshot saved)"; exit 0
  elif [ "$running" = no ] && ! boot_running; then
    echo "emulator: not running (nothing to stop)"; exit 0
  elif [ "$running" = no ]; then
    # boot.sh starts qemu in a moment. An answer now would let the codespace stop under a new emulator
    # (seen in 2 of 6 early stops, 29 Dec 2026). Do not use its lock file here: an adb server can
    # inherit that lock and keep it after boot.sh died.
    :
  elif [ -z "$killed_at" ]; then
    if [ "$saved" = 0 ]; then save_data; saved=1; fi
    # The console port opens some seconds after qemu starts on a cold disk. Until then adb gets
    # "Connection refused" and exits with 1, so send the kill again. Every other code counts as sent, also
    # 124 (the console gave no answer in 10 s): SIGTERM below then ends the emulator.
    timeout 10 "$ADB" -s "$EMULATOR_SERIAL" emu kill
    [ $? = 1 ] || killed_at=$SECONDS
  elif [ $((SECONDS - killed_at)) -ge "$EXIT_LIMIT_S" ]; then
    # A console that has just opened can answer "OK" and still lose the kill, and then it loses every
    # later kill too (30 Dec 2026: 1 of 11 early stops; 8 minutes of kills did nothing). SIGTERM ended
    # such an emulator in about 2 s. On a ready phone with saved data, a new file and a new app were still
    # there after SIGTERM (2 of 2). Not known: what SIGTERM does while a slow exit already runs.
    # Android can be up by now, so save again.
    echo "WARN: the emulator did not act on the kill; sending SIGTERM"
    save_data
    pkill -TERM -f "qemu-system-x86_6[4]"
    killed_at=$SECONDS
  fi
  # Else the emulator shuts down: wait.
  sleep 1
done
echo "FATAL: the emulator did not stop in ${LIMIT_S} s"
exit 2
