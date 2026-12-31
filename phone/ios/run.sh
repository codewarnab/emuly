#!/usr/bin/env bash
# Setup runs in the background under the same lease and bounded log as Android.
set -e
source scripts/node-path.sh
set -o pipefail
node --version
source ios/env.sh
if [ ! -f /tmp/old/.cache-done ]; then
  bash ios/storage.sh restore
  [ -f /tmp/old/.cache-done ] || bash ios/setup.sh
fi
if ! python3 -I -c 'import av' 2>/dev/null; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3-av
fi
bash ios/storage.sh prepare
# The archive excludes var, where boot writes device data. Finish both
# before advertising readiness, including when the first boot fails.
bash ios/storage.sh cache &
cache_pid=$!
boot_status=0
bash ios/boot.sh || boot_status=$?
wait "$cache_pid"
if [ "$boot_status" != 0 ]; then exit "$boot_status"; fi
nohup setsid node ios/runner.mjs > runner.log 2>&1 < /dev/null &
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:8790/health | grep -q '"booted":true'; then
    touch .setup-done
    exit 0
  fi
  sleep 1
done
exit 1
