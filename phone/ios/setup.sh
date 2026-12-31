#!/usr/bin/env bash
# iOS 26.5 x86_64 (no translation) in a privileged codespace, from x86sim v0.1.0-pre2. Safe to run again: each
# finished step is skipped. See README.md for prerequisites and limits.
#   bash setup.sh          install, fetch the runtime (10.6 GB), build the dyld cache: about 25 min the first time
#   bash setup.sh sysctl   only the kernel settings (they are lost when the codespace stops)
set -euo pipefail
umask 022
HERE=$(cd "$(dirname "$0")" && pwd)
APPIMAGE=https://github.com/x86sim/x86sim/releases/download/v0.1.0-pre2/x86code-0.1.0-pre2-x86_64.AppImage
APPIMAGE_SHA256=7a5776486f9baaa9e7e79b46f64ff33509037baec1dadeea497265cefd185855
MLDR_ORIG_SHA256=6aca8c78998ad1f91ca1cc676ae0216bb9b4f623fb534f81a70afece088f0e3b   # the mldr in that AppImage
BUILD=23F73                            # iOS 26.5 RC, universal (x86_64 + arm64)
step() { echo "=== $1 $(date -u +%T)"; }

# A prebuilt disk took 67 s to load Vulkan, beyond x86sim's five-second
# startup deadline. Warm the driver while downloading or before a wake.
if [ "${1:-}" = warm ]; then
  warm=$(mktemp -d)
  trap 'rm -f "$warm/render.sock"; rmdir "$warm"' EXIT
  timeout -k 5 120 /tmp/old/rt/linux/mtlvk/target/release/mtlvk "$warm/render.sock" >/dev/null 2>&1 &
  renderer=$!
  for _ in $(seq 1 120); do
    if [ -S "$warm/render.sock" ]; then
      step "renderer warmed"
      kill "$renderer" 2>/dev/null || true
      break
    fi
    kill -0 "$renderer" 2>/dev/null || break
    sleep 1
  done
  wait "$renderer" || true
  exit 0
fi

# launchd_sim logs to the simulator's syslog socket before syslogd reads it. With Linux's default 213 kB send
# queue it blocks in sendto, and every iOS process waits on launchd: the boot hangs with no frame.
step sysctl
# WebKit reserves about 16 GB of address space at start. Without overcommit Linux refuses it and each web page crashes.
sudo sysctl -q -w vm.overcommit_memory=1
sudo sysctl -q -w net.core.wmem_default=33554432 net.core.wmem_max=33554432 \
  net.core.rmem_default=33554432 net.core.rmem_max=33554432 net.unix.max_dgram_qlen=100000
# A codespace start puts a default ACL back on /tmp. With it Darling cannot make its prefix there.
command -v setfacl >/dev/null && sudo setfacl -b -k /tmp && sudo chmod 1777 /tmp
[ "${1:-}" = sysctl ] && exit 0

install_base() {
step packages
# A codespace has a fake systemctl that x86sim would call.
[ -e /usr/local/bin/systemctl ] && sudo mv /usr/local/bin/systemctl /usr/local/bin/systemctl.fake
sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq acl python3 python3-dnspython python3-numpy python3-pil \
  openssl libvulkan1 mesa-vulkan-drivers ffmpeg python3-av zstd clang patch curl >/dev/null
sudo setfacl -b -k /tmp && sudo chmod 1777 /tmp   # setfacl was not there yet at the sysctl step

# A default ACL on /tmp makes LaunchDaemons world-writable, and launchd then refuses them.
mkdir -p /tmp/old && sudo setfacl -R -b -k /tmp/old
cd /tmp/old
P=/tmp/old/squashfs-root/usr/share/x86code
if [ ! -d "$P/payload" ]; then
  step appimage
  # A slow connection is dropped and resumed: one stalled at 80 kB/s for 10 min in a test.
  curl -fsSL -C - --retry 8 --speed-limit 500000 --speed-time 20 -o x.AppImage "$APPIMAGE"
  echo "$APPIMAGE_SHA256  x.AppImage" | sha256sum -c -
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
  # Touch: iOS 26.5's backboardd drops events from a touchscreen that has a displayUUID. Rename the key.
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
  sudo rm -rf /opt/x86code/darling
  sudo mkdir -p /opt/x86code && sudo cp -a "$P/darling" /opt/x86code/
  sudo chown -R "$(id -u):$(id -g)" /opt/x86code && sudo chmod 755 /opt/x86code /opt/x86code/darling
  sudo chown root:root /opt/x86code/darling/bin/darling && sudo chmod 4755 /opt/x86code/darling/bin/darling
fi
# pre2's mldr hangs a forked child on a mutex that another thread held at the fork. launchd_sim then never returns
# from a spawn and the phone stops answering after a few minutes. Build mldr with our patch and put it in place of
# the shipped one. mldr.orig is the marker: the "darling" step above makes a fresh copy without it.
MLDR=/opt/x86code/darling/libexec/darling/usr/libexec/darling/mldr
if [ ! -e "$MLDR.orig" ]; then
  step "mldr (fork fix)"
  echo "$MLDR_ORIG_SHA256  $MLDR" | sha256sum -c -
  bash "$HERE/build-mldr.sh" /tmp/old/mldr-build >/tmp/old/mldr-build.log 2>&1 \
    || { grep -E "error|build-mldr|FAILED|Hunk" /tmp/old/mldr-build.log | head -20; echo "mldr build failed: /tmp/old/mldr-build.log" >&2; exit 1; }
  tail -1 /tmp/old/mldr-build.log
  cp -p "$MLDR" "$MLDR.orig" && install -m 755 /tmp/old/mldr-build/out/mldr "$MLDR"
fi
}

# A normal create without a template can race the setup tunnel.
exec 9>"$HOME/.emuly-ios-install.lock"
flock 9
# Never save a runtime if the tunnel completed the install first.
if [ "${1:-}" = prebuild ] && [ -e /tmp/old/.runtime-done ]; then exit 0; fi
base="$HOME/.emuly-ios-pre2-base.tar.zst"
if [ -s "$base" ] && [ -x /opt/x86code/darling/bin/darling ]; then
  [ "${1:-}" != prebuild ] || exit 0
  step "restore x86sim base"
  mkdir -p /tmp/old
  if [ ! -e /tmp/old/.payload-done ]; then
    tar --zstd -xf "$base" -C /tmp/old
    touch /tmp/old/.payload-done
  fi
else
  install_base
  # Only cache tools. Each phone downloads its own Apple runtime.
  if [ "${1:-}" = prebuild ]; then
    step "save x86sim base"
    tar -C /tmp/old --exclude=rt/runtimes --exclude=rt/var -cf - rt squashfs-root/usr/share/x86code/bin | zstd -q -1 -T2 -f -o "$base.partial"
    mv "$base.partial" "$base"
    step "base ready"
    exit 0
  fi
fi
P=/tmp/old/squashfs-root/usr/share/x86code
if [ ! -e /tmp/old/.runtime-done ]; then
  # Read the image listing once alongside extraction. Both repair and
  # verification compare against that same listing of the immutable image.
  if [ ! -f /tmp/old/.links-patched ]; then
    patch --batch -d /tmp/old/rt -p0 < "$HERE/runtime-links.patch"
    touch /tmp/old/.links-patched
  fi
  bash "$HERE/setup.sh" warm 9>&- &
  step "fetch runtime $BUILD"
  PATH=$P/bin:$PATH python3 /tmp/old/rt/a/b/c/runtime-fetch.py fetch "$BUILD"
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
step "done"
