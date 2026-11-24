#!/usr/bin/env bash
# iOS experiment: restart the phone when darlingserver stops, and keep the evidence.
# darlingserver acts as the XNU kernel for every iOS process. When it aborts, the whole phone stops.
# This loop saves the panic lines from dserver.log and the core dump, then boots the phone again.
#
# Usage: ios-watchdog.sh [agent-sim binary]   (run it in the background after the first `agent-sim up`)
set -u
A=${1:-$HOME/.local/bin/agent-sim}
OUT=${IOS_WATCHDOG_DIR:-/workspaces/ios-crashes}
LOG=$(ls -d "$HOME"/.cache/x86sim/a64prefix-*/private/var/log/dserver.log 2>/dev/null | head -1)
mkdir -p "$OUT" /tmp/cores
# a file, not apport: apport drops the core when 100 processes die at once ("over core_pipe_limit")
[ "$(cat /proc/sys/kernel/core_pattern)" = "/tmp/cores/core.%e.%p" ] ||
  echo /tmp/cores/core.%e.%p | sudo tee /proc/sys/kernel/core_pattern >/dev/null

while true; do
  pid=$(pgrep -n -x darlingserver || true)
  if [ -z "$pid" ]; then sleep 5; continue; fi
  while kill -0 "$pid" 2>/dev/null; do sleep 2; done
  ts=$(date -u +%Y%m%dT%H%M%SZ)
  {
    echo "darlingserver $pid stopped at $ts"
    [ -n "$LOG" ] && grep -E "panic|x86sim: stray" "$LOG" | tail -20
  } > "$OUT/$ts.txt"
  for c in /tmp/cores/core.darlingserver.*; do [ -e "$c" ] && zstd -q -T0 --rm "$c" -o "$OUT/$ts.core.zst"; done
  echo "watchdog: darlingserver stopped ($OUT/$ts.txt); restarting the phone" >&2
  "$A" down >/dev/null 2>&1
  "$A" up >/dev/null 2>&1 || echo "watchdog: agent-sim up failed" >&2
done
