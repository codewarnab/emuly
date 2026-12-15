#!/usr/bin/env bash
# iOS 26.5 x86_64 (no translation) in a privileged codespace, from x86sim v0.1.0-pre2. Safe to run again: each
# finished step is skipped. Findings and the reason for each fix: docs/ios-evidence/x86-ios26-native/README.md.
#   bash setup.sh          install, fetch the runtime (10.6 GB), build the dyld cache: about 25 min the first time
#   bash setup.sh sysctl   only the kernel settings (they are lost when the codespace stops)
set -euo pipefail
umask 022
HERE=$(cd "$(dirname "$0")" && pwd)
APPIMAGE=https://github.com/x86sim/x86sim/releases/download/v0.1.0-pre2/x86code-0.1.0-pre2-x86_64.AppImage
APPIMAGE_SHA256=${APPIMAGE_SHA256:-7a5776486f9baaa9e7e79b46f64ff33509037baec1dadeea497265cefd185855}
BUILD=23F73                            # iOS 26.5 RC, universal (x86_64 + arm64)
step() { echo "=== $1 $(date -u +%T)"; }

# launchd_sim logs to the simulator's syslog socket before syslogd reads it. With Linux's default 213 kB send
# queue it blocks in sendto, and every iOS process waits on launchd: the boot hangs with no frame.
step sysctl
sudo sysctl -q -w net.core.wmem_default=33554432 net.core.wmem_max=33554432 \
  net.core.rmem_default=33554432 net.core.rmem_max=33554432 net.unix.max_dgram_qlen=100000
# A codespace start puts a default ACL back on /tmp. With it Darling cannot make its prefix there.
command -v setfacl >/dev/null && sudo setfacl -b -k /tmp && sudo chmod 1777 /tmp
[ "${1:-}" = sysctl ] && exit 0

step packages
# A codespace has a fake systemctl that x86sim would call.
[ -e /usr/local/bin/systemctl ] && sudo mv /usr/local/bin/systemctl /usr/local/bin/systemctl.fake
sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq acl python3 python3-dnspython python3-numpy python3-pil \
  openssl libvulkan1 mesa-vulkan-drivers ffmpeg gdb strace >/dev/null
sudo setfacl -b -k /tmp && sudo chmod 1777 /tmp   # setfacl was not there yet at the sysctl step

# A default ACL on /tmp makes LaunchDaemons world-writable, and launchd then refuses them.
mkdir -p /tmp/old && sudo setfacl -R -b -k /tmp/old
cd /tmp/old
P=/tmp/old/squashfs-root/usr/share/x86code
if [ ! -d "$P/payload" ]; then
  step appimage
  # A slow connection is dropped and resumed: one stalled at 80 kB/s for 10 min in a test.
  curl -fsSL -C - --retry 8 --speed-limit 500000 --speed-time 20 -o x.AppImage "$APPIMAGE"
  if [ -n "$APPIMAGE_SHA256" ]; then echo "$APPIMAGE_SHA256  x.AppImage" | sha256sum -c -; fi
  echo "appimage sha256: $(sha256sum x.AppImage | cut -d' ' -f1)"
  chmod +x x.AppImage && ./x.AppImage --appimage-extract >/dev/null
fi
if [ ! -e /tmp/old/.payload-done ]; then
  step payload
  mkdir -p rt/a/b/c && cp -a "$P/payload/." rt/
  cp "$P/payload/cli/libexec/arm64/runtime-fetch.py" "$P/payload/cli/libexec/arm64/aaextract.py" rt/a/b/c/
  # pre2's fetcher takes only iOS 27 arm64. Take 26.x and the asset that holds x86_64.
  sed -i 's/startswith("27")/startswith("26")/; s/if a.get("Build") == build:/if a.get("Build") == build and "x86_64" in a.get("Architectures", []):/; s/-{build}-arm64/-{build}-universal/g' rt/a/b/c/runtime-fetch.py
  python3 -I "$HERE/patch-mksimdevice.py" rt/cli/libexec/mksimdevice.py
  # Touch: pre2's SimulatorHID gives its touchscreen a displayUUID (needed by iOS 27) and marks it built-in. iOS 26.5's
  # backboardd drops every digitizer event from such a service ("ignoring digitizer event ... from unsupported
  # service"). Rename the key in the binary so backboardd sees no displayUUID.
  python3 -I - rt/host/simhid/SimulatorHID.framework/SimulatorHID <<'EOF'
import sys
p = sys.argv[1]; d = bytearray(open(p, "rb").read())
if d[0x260e:0x261a] == b"displayUUID\0":
    open(p + ".orig", "wb").write(d); d[0x260e:0x261a] = b"displayUUIX\0"; open(p, "wb").write(d); print("SimulatorHID patched")
elif d[0x260e:0x261a] != b"displayUUIX\0":
    sys.exit("SimulatorHID: displayUUID not at the expected offset")
EOF
  touch /tmp/old/.payload-done
fi
if [ ! -u /opt/x86code/darling/bin/darling ]; then
  step darling
  sudo mkdir -p /opt/x86code && sudo cp -a "$P/darling" /opt/x86code/
  sudo chown -R "$(id -u):$(id -g)" /opt/x86code && sudo chmod 755 /opt/x86code /opt/x86code/darling
  sudo chown root:root /opt/x86code/darling/bin/darling && sudo chmod 4755 /opt/x86code/darling/bin/darling
fi
if [ ! -e /tmp/old/.runtime-done ]; then
  step "fetch runtime $BUILD"
  PATH=$P/bin:$PATH python3 rt/a/b/c/runtime-fetch.py fetch "$BUILD"
  sudo setfacl -R -b /tmp/old && chmod -R go-w /tmp/old/rt
  touch /tmp/old/.runtime-done
fi
# shellcheck source=env.sh
. "$HERE/env.sh"
if [ ! -e /tmp/old/.cache-done ]; then
  step "dyld cache"
  x86sim cache build
  touch /tmp/old/.cache-done
fi
step done
