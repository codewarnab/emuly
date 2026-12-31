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
# Refresh older prebuilds and restart archives too. The patch is idempotent.
python3 -I ios/patch-mksimdevice.py "$X86SIM_ROOT/cli/libexec/mksimdevice.py"
set -a
source device.env
set +a
export X86SIM_AUDIO_MIC=0 X86CODE_AUDIO_SOCKET="$PWD/.ios-audio.sock"
bash ios/boot.sh
nohup setsid node ios/runner.mjs > runner.log 2>&1 < /dev/null &
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:8790/health | grep -q '"booted":true'; then
    # The immutable runtime is optional on wake. Keep compression off the
    # boot path and let a stop interrupt it without losing device data.
    nohup setsid nice -n 15 bash ios/storage.sh cache > ios-cache.log 2>&1 < /dev/null &
    touch .setup-done
    exit 0
  fi
  sleep 1
done
exit 1
