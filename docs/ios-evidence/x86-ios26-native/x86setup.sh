#!/usr/bin/env bash
# iOS 26.5 x86_64 (no translation) on a privileged codespace, from x86Code v0.1.0-pre2.
set -x
umask 022
t() { local s=$(date +%s); echo "=== START $1 $(date -u +%T)"; shift; "$@"; local rc=$?; echo "=== END rc=$rc secs=$(( $(date +%s)-s ))"; return $rc; }
[ -e /usr/local/bin/systemctl ] && sudo mv /usr/local/bin/systemctl /usr/local/bin/systemctl.fake
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq acl python3 openssl libvulkan1 mesa-vulkan-drivers >/dev/null 2>&1
mkdir -p /tmp/old && sudo setfacl -R -b -k /tmp/old; cd /tmp/old
t appimage sh -c 'curl -fsSL -o x.AppImage https://github.com/x86sim/x86sim/releases/download/v0.1.0-pre2/x86code-0.1.0-pre2-x86_64.AppImage && chmod +x x.AppImage && ./x.AppImage --appimage-extract >/dev/null'
P=/tmp/old/squashfs-root/usr/share/x86code
mkdir -p rt/a/b/c && cp -a $P/payload/. rt/
cp $P/payload/cli/libexec/arm64/runtime-fetch.py $P/payload/cli/libexec/arm64/aaextract.py rt/a/b/c/
sed -i 's/startswith("27")/startswith("26")/; s/if a.get("Build") == build:/if a.get("Build") == build and "x86_64" in a.get("Architectures", []):/; s/-{build}-arm64/-{build}-universal/g' rt/a/b/c/runtime-fetch.py
sudo mkdir -p /opt/x86code && sudo cp -a $P/darling /opt/x86code/ && sudo chown -R root:root /opt/x86code && sudo chmod u+s /opt/x86code/darling/bin/darling
t fetch env PATH=$P/bin:$PATH python3 rt/a/b/c/runtime-fetch.py fetch 23F73 || exit 1
sudo setfacl -R -b /tmp/old; chmod -R go-w /tmp/old/rt
echo SETUPDONE
