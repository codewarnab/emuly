# shellcheck shell=bash
# Shared setup for the phone scripts: the SDK path, the AVD name, the emulator serial, the SDK
# PATH and small helpers. boot.sh, setup.sh, stop.sh and start-runner.sh source it.
source "$(dirname "${BASH_SOURCE[0]}")/ports.sh"

SDK_DIR="${SDK_DIR:-/opt/android-sdk}"
# Always "t": a stray AVD_NAME in the codespace environment must not pick a missing AVD.
# shellcheck disable=SC2034 # the scripts that source this file read it
AVD_NAME=t
# shellcheck disable=SC2034 # the scripts that source this file read it
EMULATOR_SERIAL="emulator-$EMULATOR_CONSOLE_PORT"
export ANDROID_HOME="$SDK_DIR"
export PATH="$HOME/.local/bin:$SDK_DIR/platform-tools:$SDK_DIR/emulator:$SDK_DIR/cmdline-tools/latest/bin:$PATH"

# True while the emulator's qemu runs. The bracket keeps pgrep (and pkill over ssh) from matching itself.
qemu_running() { pgrep -f "qemu-system-x86_6[4]" >/dev/null 2>&1; }

# True when Android reports that it finished booting.
boot_completed() {
  [ "$(adb -s "$EMULATOR_SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '[:space:]')" = "1" ]
}

# KVM access resets on every codespace stop and start. Give this user read and write access.
# Fails (status 1, with a FATAL line) when /dev/kvm is missing or stays closed.
kvm_fix() {
  [ -e /dev/kvm ] || { echo "FATAL: /dev/kvm missing on this codespace; KVM tier required"; return 1; }
  sudo chgrp "$(id -gn)" /dev/kvm 2>/dev/null || true
  sudo chmod 660 /dev/kvm 2>/dev/null || true
  { test -r /dev/kvm && test -w /dev/kvm; } || { echo "FATAL: /dev/kvm not accessible even after fix"; return 1; }
}

# set_cfg <file> <key> <value>: one key=value line in an AVD config.ini.
set_cfg() { sed -i "/^$2[ ]*=/d" "$1"; echo "$2=$3" >> "$1"; }

# Match only the Android versions and image types offered in lib/shared/phone-images.ts.
valid_phone_image() {
  local pattern='^system-images;android-(30|31|33|34|35|36|37\.2);google_apis(_playstore)?;x86_64$'
  [[ "$1" =~ $pattern ]]
}

# --- Disk space on a new codespace (measured 29 Dec 2026, docs/first-boot-disk-space.md) ---
# GitHub's machine keeps about 19 GB of old Docker images on the disk that "/" uses. It removes them about
# 2 min AFTER the codespace finishes onCreateCommand. So a wait inside prebuild.sh never helps
# (EMULY_PREBUILD=1: no wait), and a wait in the server's setup does.
# The waits end DISK_WAIT_S after the creation, not after each check: later, no more space comes.
DISK_WAIT_S="${DISK_WAIT_S:-300}"
# The emulator refuses to make a data partition without 1.2 times its size free, and counts at least 6 GB.
# 256 MB more, for what other programs write between this check and the emulator's own.
userdata_space_mb() { echo $(( $1 * 1229 + 256 )); }

# Seconds since the codespace finished its creation (prebuild.sh writes ~/.emuly-prebuild last) or, for a phone
# from a prebuild, since its container started.
creation_age_s() {
  local age written
  age=$(ps -o etimes= -p 1 | tr -d ' ')
  if [ -f "$HOME/.emuly-prebuild" ]; then
    written=$(( $(date +%s) - $(stat -c %Y "$HOME/.emuly-prebuild") ))
    if [ "$written" -lt "$age" ]; then age=$written; fi
  fi
  echo "$age"
}

free_disk_mb() { df -Pm / | awk 'NR==2 {print $4}'; }

# The free space that an SDK install needs: the zip and the unpacked image are on the disk together.
# Android 13's standard image is 8.2 GB and used 9.9 GB at its peak. Android 12's is 4.3 GB.
# Android 17's zips are 2.5 GB. Unpacked, its standard image is 8.8 GB and its Google Play image is 4.9 GB, plus 1.3 GB
# for the emulator and tools (file sizes, measured on a PC). The other images were not measured.
image_space_mb() {
  case "$1" in
    *";android-37.2;google_apis;"*) echo 12800 ;;
    *";android-37.2;"*) echo 8704 ;;
    *";android-33;"*) echo 11264 ;;
    *) echo 7168 ;;
  esac
}

# Android 13's standard system.img is 8.2 GB, and 5 GB of it is empty blocks. This gives them back to the disk; the
# file reads the same. Without it, a codespace where GitHub kept an old Docker image had no room for the first boot.
release_empty_blocks() {
  local before; before=$(free_disk_mb)
  fallocate --dig-holes "$1" 2>/dev/null || { echo "disk: the empty blocks of $(basename "$1") stay on the disk"; return 0; }
  echo "disk: $before MB free, $(free_disk_mb) MB after the empty blocks of $(basename "$1") were released"
}

# What the server tells the user: "wait", "low" or nothing. Never makes ~/emuly: prebuild.sh reads its absence.
disk_state() {
  [ -d "$HOME/emuly" ] || return 0
  if [ -n "$1" ]; then echo "$1" > "$HOME/emuly/.disk-state"; else rm -f "$HOME/emuly/.disk-state"; fi
}

# wait_for_disk <MB> [command] [seconds]: waits until that much is free, at most until DISK_WAIT_S after the
# creation (or the given seconds, if shorter). Status 1 when it stays low. The command ends the wait early when it succeeds.
wait_for_disk() {
  local need="$1" free end limit
  limit=$((DISK_WAIT_S - $(creation_age_s)))
  if [ -n "${3:-}" ] && [ "$limit" -gt "$3" ]; then limit=$3; fi
  [ "${EMULY_PREBUILD:-0}" != 1 ] || limit=0
  free=$(free_disk_mb)
  [ "$free" -lt "$need" ] || return 0
  [ "$limit" -gt 0 ] || return 1
  echo "disk: $free MB free, $need MB needed; waiting up to $limit s for GitHub to free space"
  disk_state wait
  end=$((SECONDS + limit))
  while [ "$SECONDS" -lt "$end" ]; do
    sleep 2
    free=$(free_disk_mb)
    if [ "$free" -ge "$need" ] || { [ -n "${2:-}" ] && "$2"; }; then
      echo "disk: $free MB free"; disk_state ""; return 0
    fi
  done
  echo "disk: still $free MB free after $limit s"
  disk_state ""
  return 1
}

# True when the phone already has its Android data. That disk is never made again or resized.
has_userdata() {
  local avd="$HOME/.android/avd/${AVD_NAME}.avd"
  [ -e "$avd/userdata-qemu.img" ] || [ -e "$avd/userdata-qemu.img.qcow2" ]
}
userdata_or_qemu() { has_userdata || qemu_running; }

# The largest data partition, in GB, that the disk has room for now. Status 1 when not even 6 GB fits.
data_partition_gb() {
  local gb free; free=$(free_disk_mb)
  for gb in 14 12 10 8 6; do
    if [ "$free" -ge "$(userdata_space_mb "$gb")" ]; then echo "$gb"; return 0; fi
  done
  return 1
}

# Before the first boot: waits for room for the data partition. 14 GB is the goal, but 12 GB ends the wait: with
# Android 13's large image, 14 GB fits on some codespaces only (15.0, 16.8 and 18.7 GB free on three of them).
# In a prebuild less than 12 GB does not count: the size made there is the phone's size for ever.
wait_for_userdata_space() {
  if userdata_or_qemu; then return 0; fi
  if [ "$(free_disk_mb)" -ge "$(userdata_space_mb 14)" ]; then return 0; fi
  if wait_for_disk "$(userdata_space_mb 12)" userdata_or_qemu; then
    # GitHub's cleanup may still run: give it 20 s to reach 14 GB.
    wait_for_disk "$(userdata_space_mb 14)" userdata_or_qemu 20 || true
    return 0
  fi
  if [ "${EMULY_PREBUILD:-0}" = 1 ]; then
    echo "disk: too little space for the first boot now; the phone's setup does it later"; return 1
  fi
  if data_partition_gb >/dev/null; then return 0; fi
  echo "FATAL: the codespace disk is too full for Android's data: $(free_disk_mb) MB free, $(userdata_space_mb 6) MB needed"
  disk_state low
  return 1
}
