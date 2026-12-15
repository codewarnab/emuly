#!/usr/bin/env bash
# iOS 27.2 in a privileged codespace with simbox (https://github.com/anshpay/simbox, MIT), which drives x86sim
# (GPL-3.0, downloaded by simbox and checked against its SHA-256). No Apple ID. Safe to run again.
#   bash setup.sh          26 min the first time (the runtime comes from Apple, about 30 GB unpacked)
#   bash setup.sh sysctl   only the kernel settings (lost when the codespace stops)
set -euo pipefail
umask 022
HERE=$(cd "$(dirname "$0")" && pwd)
SIMBOX_COMMIT=e670ad7d0a3680bfbbcc47ea3ab95ce5c099001a
X86SIM_TAG=v0.15.2      # simbox's own verified baseline is v0.12.9; 0.15.2 is the one we measured
RUNTIME=24B8117         # iOS 27.2
step() { echo "=== $1 $(date -u +%T)"; }

# launchd_sim logs to the simulator's syslog socket before syslogd reads it. With Linux's default 213 kB send
# queue it can block, and every iOS process then waits on launchd.
step sysctl
sudo sysctl -q -w net.core.wmem_default=33554432 net.core.wmem_max=33554432 \
  net.core.rmem_default=33554432 net.core.rmem_max=33554432 net.unix.max_dgram_qlen=100000
[ "${1:-}" = sysctl ] && exit 0

step packages
# A codespace has a fake systemctl that x86sim would call.
[ -e /usr/local/bin/systemctl ] && sudo mv /usr/local/bin/systemctl /usr/local/bin/systemctl.fake
sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq acl python3-venv git libvulkan1 mesa-vulkan-drivers >/dev/null
# A default ACL on /tmp makes the simulator's files world-writable, and launchd then refuses them.
sudo setfacl -b -k /tmp && sudo chmod 1777 /tmp

mkdir -p /tmp/sb && cd /tmp/sb
if [ ! -x venv/bin/simbox ]; then
  step simbox
  [ -d simbox ] || git clone -q https://github.com/anshpay/simbox.git
  git -C simbox checkout -q "$SIMBOX_COMMIT"
  python3 -m venv venv
  venv/bin/pip install -q -e simbox
fi
# shellcheck source=env.sh
. "$HERE/env.sh"
mkdir -p "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_CONFIG_HOME"
if [ -z "$X86SIM" ]; then
  step "engine $X86SIM_TAG"
  simbox engine install --backend x86sim --tag "$X86SIM_TAG"
  . "$HERE/env.sh"
fi
if [ ! -e /tmp/sb/.runtime-done ]; then
  step "runtime $RUNTIME"
  simbox native runtime fetch "$RUNTIME"
  touch /tmp/sb/.runtime-done
fi
if [ ! -e /tmp/sb/.phone-done ]; then
  step "phone $IOS_PHONE"
  # --gpu cpu: Metal on lavapipe. A codespace has no GPU.
  simbox native create "$IOS_PHONE" --preset iphone-18-pro --gpu cpu
  touch /tmp/sb/.phone-done
fi
if [ ! -e /tmp/sb/.aot-done ]; then
  # The first boot translates app code as it runs (about 7 min to the home screen). `aot update` then saves that
  # code, so later boots take under 2 min.
  step "first boot"
  simbox native boot "$IOS_PHONE" || "$X86SIM" --phone "$IOS_PHONE" wait home 600
  step "aot update"
  "$X86SIM" aot update
  touch /tmp/sb/.aot-done
fi
step done
