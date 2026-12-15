#!/usr/bin/env bash
# Boot the iOS phone and check that it answers. Some boots come up "stuck": SpringBoard waits for ever on a call
# to another process (a Mach reply that never arrives under Darling), so app launches and Home draw nothing. The
# cause is not fixed yet, so this script tests each boot and boots again when the test fails.
#   bash boot.sh [tries, default 5]      exit 0: a phone that passed the check is running
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=env.sh
. "$HERE/env.sh"
TRIES=${1:-5}
SETTLE=${IOS_BOOT_SETTLE:-60}   # seconds after the home screen before the check: first-run work is still busy
check() { python3 -I "$HERE/frames.py" "$@"; }

[ -x "$X86SIM_ROOT/cli/x86sim" ] || { echo "run setup.sh first (a codespace stop deletes /tmp)" >&2; exit 2; }
bash "$HERE/setup.sh" sysctl
for try in $(seq 1 "$TRIES"); do
  x86sim stop >/dev/null 2>&1
  sleep 8
  # A ring from the last boot still shows a home screen, and x86sim would report "home screen up" at once.
  rm -f "$SIMFB_RING_LINUX"
  for plist in "$X86SIM_ROOT"/var/device*/data/Library/Caches/locationd/clients.plist; do
    [ -f "$plist" ] && python3 -I "$HERE/seed-location.py" "$plist"   # no file before the first boot
  done
  started=$(date +%s)
  if x86sim boot >/tmp/ios-boot.out 2>&1; then
    echo "boot $try: home screen after $(( $(date +%s) - started )) s"
    sleep "$SETTLE"
    if check 12 app com.apple.Preferences && sleep 2 && check 8 home; then
      echo "boot $try: ok"
      exit 0
    fi
    echo "boot $try: stuck (no frame for an app launch or Home)"
  else
    echo "boot $try: no home screen"; tail -3 /tmp/ios-boot.out
  fi
done
echo "no good boot in $TRIES tries" >&2
exit 1
