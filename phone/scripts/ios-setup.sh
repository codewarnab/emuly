#!/usr/bin/env bash
# DRAFT, experiment only: set up an iOS phone (agent-sim, x86Sim) in a codespace made from
# .devcontainer/ios/devcontainer.json. See docs/ios-agent-sim.md for the numbers and the open risks.
#
# The codespace has no systemd, so this script installs small stand-ins for the parts that
# agent-sim's phone.sh uses (systemd-run, systemctl, loginctl). All data goes to /tmp, because
# / has only about 11 GB free and /tmp is a separate 118 GB disk.
set -euo pipefail

ROOT=${IOS_ROOT:-/tmp/as}
AGENT_SIM_REPO=${AGENT_SIM_REPO:-https://github.com/Developing-Gamer/agent-sim}
uid=$(id -u); gid=$(id -g)

sudo apt-get update -qq
sudo apt-get install -yqq dbus acl bc >/dev/null

# 1. /tmp has a default ACL (other::rw-). It makes new files world-writable, and iOS launchd then
#    refuses its plists ("Path had bad ownership/permissions"), so the first boot never shows a frame.
#    Remove it before anything is written (setfacl comes from the acl package above).
sudo setfacl -k /tmp
sudo mkdir -p "$ROOT" && sudo chown "$uid:$gid" "$ROOT"
sudo setfacl -R -b "$ROOT"
sudo chmod -R go-w "$ROOT"
umask 022

cat > "$ROOT/env.sh" <<EOF
export XDG_DATA_HOME=$ROOT/share AGENT_SIM_HOME=$ROOT/agent-sim
export XDG_RUNTIME_DIR=/run/user/$uid DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$uid/bus
export PATH=\$HOME/.local/bin:\$PATH
# Fastest settings measured on the 4-core codespace (docs/ios-agent-sim.md):
# only sleepd on top of x86Sim's slim services (Photos, Wallet and Watch do not open), and 3 lavapipe threads.
export AGENT_SIM_SERVICES=lean AGENT_SIM_EXTRA_JOBS=com.apple.sleepd LP_NUM_THREADS=3
EOF
mkdir -p "$ROOT/cache" "$ROOT/share" "$ROOT/units"
[ -L "$HOME/.cache" ] || { rm -rf "$HOME/.cache"; ln -s "$ROOT/cache" "$HOME/.cache"; }

# 2. systemd stand-ins.
sudo tee /usr/local/bin/systemd-run >/dev/null <<EOF
#!/usr/bin/env bash
# systemd-run --user stand-in: --unit, --setenv, --wait. Other flags are ignored.
U=$ROOT/units; unit=""; wait=0; envs=()
while [ \$# -gt 0 ]; do case \$1 in
  --user|--quiet|--collect|--property=*) ;;
  --unit=*) unit=\${1#--unit=} ;;
  --wait) wait=1 ;;
  --setenv=*) v=\${1#--setenv=}; [[ \$v == *=* ]] || v="\$v=\${!v}"; envs+=("\$v") ;;
  *) break ;;
esac; shift; done
[ \$wait = 1 ] && [ "\$*" = true ] && exit 1   # KSM property probe: not available
[ -n "\$unit" ] || unit=run-\$\$
setsid env "\${envs[@]}" "\$@" >"\$U/\$unit.log" 2>&1 < /dev/null &
echo \$! >"\$U/\$unit.pid"
EOF

sudo tee /usr/local/bin/systemctl >/dev/null <<EOF
#!/usr/bin/env bash
U=$ROOT/units; args=(); for a in "\$@"; do case \$a in --user|--quiet|-p|--value|CPUUsageNSec) ;; *) args+=("\$a");; esac; done
cmd=\${args[0]}; unit=\${args[-1]}; pid=\$(cat "\$U/\$unit.pid" 2>/dev/null)
alive() { [ -n "\$pid" ] && kill -0 "\$pid" 2>/dev/null; }
case \$cmd in
  stop) alive && { kill -TERM -- -"\$pid" 2>/dev/null; sleep 2; kill -KILL -- -"\$pid" 2>/dev/null; }; rm -f "\$U/\$unit.pid"; exit 0 ;;
  is-active) if alive; then [[ " \$* " == *" --quiet "* ]] || echo active; exit 0; else [[ " \$* " == *" --quiet "* ]] || echo inactive; exit 3; fi ;;
  show) alive || exit 0; cpu-total-ns ;;
  *) exit 0 ;;
esac
EOF

# The phone's processes leave the unit's process group, so phone.sh's stall check must count the CPU
# of all the user's processes. The count never goes down: it adds the CPU of processes that exited.
sudo tee /usr/local/bin/cpu-total-ns >/dev/null <<EOF
#!/bin/sh
S=$ROOT/units/cpu-state
now=\$(cat /proc/[0-9]*/stat 2>/dev/null | awk '{s += \$14 + \$15} END {printf "%d", s * 10000000}')
set -- \$(cat "\$S" 2>/dev/null || echo "0 0")
last=\$1; off=\$2
[ "\$now" -lt "\$last" ] && off=\$((off + last - now))
echo "\$now \$off" > "\$S"
echo \$((now + off))
EOF
printf '#!/bin/sh\nexit 0\n' | sudo tee /usr/local/bin/loginctl >/dev/null
sudo chmod +x /usr/local/bin/systemd-run /usr/local/bin/systemctl /usr/local/bin/loginctl /usr/local/bin/cpu-total-ns

sudo mkdir -p "/run/user/$uid" && sudo chown "$uid:$gid" "/run/user/$uid" && chmod 700 "/run/user/$uid"
[ -S "/run/user/$uid/bus" ] || dbus-daemon --session --address="unix:path=/run/user/$uid/bus" --fork --nopidfile

# shellcheck disable=SC1091
. "$ROOT/env.sh"

# 3. agent-sim. Its disk check wants 45 GB on the data disk. An existing runtimes/ folder skips it.
#    install.sh puts the CLI in ~/.local/bin and the scripts in $AGENT_SIM_HOME/src.
command -v agent-sim >/dev/null || curl -fsSL "$AGENT_SIM_REPO/raw/main/install.sh" | bash
mkdir -p "$ROOT/share/x86sim/runtimes"
(cd "$AGENT_SIM_HOME/src" && bash scripts/setup-vm.sh)

# setup-vm.sh can write files with the bad mode again. Fix the modes once more. Darling's root-owned
# prefix folders (*.workdir) are left alone.
sudo find "$ROOT" -path '*.workdir' -prune -o ! -type l -exec setfacl -b {} + 2>/dev/null || true
sudo find "$ROOT" -path '*.workdir' -prune -o ! -type l -exec chmod go-w,o+rX,g+rX {} +

# Apple's disk image (runtimes/*/bundle, 7.8 GB) is not used after the extract: the phone boots without it.
rm -rf "$ROOT"/share/x86sim/runtimes/*/bundle

# 4. Start. A root-owned temp folder from the last boot makes the phone stall on the Apple logo.
ios_clean_tmp() {
	sudo rm -rf "$HOME/.cache/x86sim/a64prefix-p/private/var/tmp/x86sim-a64" \
		"$HOME/.cache/x86sim/a64prefix-p/private/var/tmp/x86sim-a64.prev"
}
ios_clean_tmp
# Best settings on the 4-core codespace: see docs/ios-agent-sim.md.
agent-sim up
