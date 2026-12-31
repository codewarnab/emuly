#!/usr/bin/env bash
# /tmp is fast ext4, but GitHub replaces it on every stop. Keep the immutable
# runtime compressed on the smaller persistent disk, separate from phone data.
set -euo pipefail
source "$(dirname "$0")/env.sh"
store=/workspaces/.emuly-ios
archive="$store/pre2-23F73-v1.tar.zst"
# Fresh containers do not have acl or zstd until setup.sh installs them.
if [ "$1" = restore ]; then
  [ -s "$archive" ] && [ -x "$X86SIM_PREFIX/bin/darling" ] || exit 0
fi
if [ ! -e "$store" ] && [ ! -L "$store" ]; then
  sudo mkdir -m 700 "$store"
  sudo chown "$(id -u):$(id -g)" "$store"
fi
[ -d "$store" ] && [ -O "$store" ] && [ ! -L "$store" ] || exit 1
# Codespaces adds a default ACL to /workspaces. Inheriting it makes
# LaunchDaemons world-writable, so launchd refuses to start them.
setfacl -b -k "$store"
chmod 700 "$store"
umask 022

case "$1" in
  restore)
    echo "Restoring iOS runtime"
    bash "$(dirname "$0")/setup.sh" sysctl
    mkdir -p "$X86SIM_ROOT"
    zstd -dc "$archive" | tar -xf - -C "$X86SIM_ROOT"
    bash "$(dirname "$0")/setup.sh" warm &
    warm_pid=$!
    # A restored cache refers to yesterday's inode numbers.
    x86sim cache localize "$X86SIM_ROOT/runtimes/dyld-cache-23F73-x86_64" \
      "$X86SIM_ROOT/runtimes/ios-26.5-23F73-universal/RuntimeRoot"
    wait "$warm_pid" || true
    touch /tmp/old/.payload-done /tmp/old/.runtime-done /tmp/old/.cache-done
    ;;
  cache)
    # A runner replacement can start another writer on this host.
    exec 9>"$store/cache.lock"
    flock -n 9 || exit 0
    if [ ! -s "$archive" ]; then
      echo "Caching the iOS runtime for later starts"
      trap 'rm -f "$archive.partial"' EXIT
      tar -C "$X86SIM_ROOT" --exclude='./var' --exclude='./runtimes/*/bundle' \
        --exclude='./runtimes/*/download' --exclude='./runtimes/*/decrypted' -cf - . |
        zstd -q -1 -T2 -o "$archive.partial" -f
      mv "$archive.partial" "$archive"
    fi
    ;;
  prepare)
    # Keep x86sim's device path stable for launchd and the input socket.
    device="$X86SIM_ROOT/var/device"
    if ! mountpoint -q "$device"; then
      mkdir -p "$device"
      if [ ! -d "$store/device" ]; then
        mkdir -m 700 "$store/device"
        cp -a "$device/." "$store/device/"
        setfacl -b -k "$store/device"
      fi
      sudo mount --bind "$store/device" "$device"
    fi
    ;;
  *) exit 2 ;;
esac
