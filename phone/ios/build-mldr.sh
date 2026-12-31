#!/usr/bin/env bash
# Build Darling's mldr for x86sim v0.1.0-pre2 with mldr-fork-safe-bitmap.patch. setup.sh calls this.
#   bash build-mldr.sh WORKDIR      result: WORKDIR/out/mldr
# It fetches only the files mldr needs, each at the commit that pre2 pins, applies the patch and builds with clang
# and the flags of the release build (no CMake). Nothing of Darling is kept in this repo: Darling is GPL-3.0, and we
# ship only our patch, under the same licence.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
W=${1:?usage: build-mldr.sh WORKDIR}
RAW=https://raw.githubusercontent.com
DARLING=x86sim/darling/66904435527242a242d78e208b0a6a16f24b2059
DSERVER=x86sim/darlingserver/3b4de98e3e83d47f52a62402beb7b74d13f8171a
XNU=x86sim/darling-xnu/8d9efbfabe4e075120b41952af98646a45260ae9
CCTOOLS=darlinghq/darling-cctools/8777b6dc7c4de87087c028e17db075795b3684d3
ARCHITECTURE=darlinghq/darling-architecture/63162c4744e9bd07673d4c29f8825f105f670e44
MLDR_C_SHA256=09b13fc668e9   # first 12 digits of the unpatched mldr.c: the patch is made for this file

rm -rf "$W" && mkdir -p "$W"
get() {   # get REPO/COMMIT PATH-IN-REPO DESTINATION
  mkdir -p "$(dirname "$W/$3")"
  curl -fsSL --retry 5 -o "$W/$3" "$RAW/$1/$2" || { echo "build-mldr: cannot fetch $1/$2" >&2; exit 1; }
}
S=src/startup
for f in rtsig.c mldr/mldr.c mldr/loader.c mldr/loader.h mldr/stack.c mldr/commpage.c mldr/commpage.h \
  mldr/elfcalls/elfcalls.c mldr/elfcalls/elfcalls.h mldr/elfcalls/threads.c mldr/elfcalls/threads.h \
  mldr/elfcalls/dthreads.h mldr/resources/dserver-rpc-defs.h mldr/include/sys/_types.h \
  mldr/include/i386/_types.h mldr/include/mach/i386/vm_param.h mldr/include/mach/machine/thread_status.h; do
  get $DARLING "$S/$f" "$S/$f"
done
get $DSERVER scripts/generate-rpc-wrappers.py dserver/scripts/generate-rpc-wrappers.py
get $DSERVER include/darlingserver/rpc-supplement.h dserver/include/darlingserver/rpc-supplement.h
# In Darling these headers are links into its submodules. Fetch the files they point to.
I=$S/mldr/include
while read -r dst src; do get $XNU "$src" "$I/$dst"; done <<'EOF'
sys/commpage.h bsd/sys/commpage.h
sys/_types/_os_inline.h bsd/sys/_types/_os_inline.h
mach/vm_prot.h osfmk/mach/vm_prot.h
mach/machine.h osfmk/mach/machine.h
mach/boolean.h osfmk/mach/boolean.h
mach/machine/vm_types.h osfmk/mach/i386/vm_types.h
mach/machine/boolean.h osfmk/mach/machine/boolean.h
mach/i386/vm_types.h osfmk/mach/i386/vm_types.h
mach/i386/boolean.h osfmk/mach/i386/boolean.h
libkern/_OSByteOrder.h libkern/libkern/_OSByteOrder.h
libkern/OSByteOrder.h libkern/libkern/OSByteOrder.h
libkern/i386/_OSByteOrder.h libkern/libkern/i386/_OSByteOrder.h
libkern/i386/OSByteOrder.h libkern/libkern/i386/OSByteOrder.h
i386/cpu_capabilities.h osfmk/i386/cpu_capabilities.h
EOF
get $CCTOOLS include/mach-o/loader.h "$I/mach-o/loader.h"
get $CCTOOLS include/mach-o/fat.h "$I/mach-o/fat.h"
get $ARCHITECTURE byte_order.h "$I/architecture/byte_order.h"

sha256sum "$W/$S/mldr/mldr.c" | grep -q "^$MLDR_C_SHA256" || { echo "build-mldr: mldr.c is not the pinned file" >&2; exit 1; }
patch -d "$W" -p1 --no-backup-if-mismatch < "$HERE/mldr-fork-safe-bitmap.patch" \
  || { echo "build-mldr: the patch does not apply" >&2; exit 1; }

O=$W/out; mkdir -p "$O/include/darlingserver" "$O/internal" "$O/src" "$O/startup"
# The part of darling-config.h (made by CMake from src/include/darling-config.h.in) that mldr uses.
cat > "$O/include/darling-config.h" <<'EOF'
#include <unistd.h>
#include <stdint.h>
#define SYSTEM_ROOT "/Volumes/SystemRoot"
EOF
python3 "$W/dserver/scripts/generate-rpc-wrappers.py" "$O/include/darlingserver/rpc.h" "$O/internal/rpc.internal.h" \
  "$O/src/rpc.c" '"../include/darlingserver/rpc.h"'
# src/startup sets "-std=gnu11 -ggdb -O0"; CMake puts RelWithDebInfo's "-O2 -g -DNDEBUG" after it, so -O2 wins.
CF=(-std=gnu11 -ggdb -O0 -O2 -g -DNDEBUG -DDARLING -D_GNU_SOURCE -DMLDR_BUILD
  '-DINSTALL_PREFIX="/opt/x86code/darling"' -pthread
  -I"$W/$S/mldr/include" -I"$W/$S" -I"$O/include" -I"$W/dserver/include")
clang "${CF[@]}" -o "$O/startup/rtsig" "$W/$S/rtsig.c"
"$O/startup/rtsig" "$O/startup/rtsig.h"
cd "$W/$S/mldr"
clang "${CF[@]}" -I"$O/startup" -include resources/dserver-rpc-defs.h -c "$O/src/rpc.c" -o "$O/rpc.o"
for f in mldr.c commpage.c elfcalls/elfcalls.c elfcalls/threads.c; do
  clang "${CF[@]}" -c "$f" -o "$O/$(basename "$f" .c).o"
done
clang -pthread -o "$O/mldr" "$O/mldr.o" "$O/commpage.o" "$O/elfcalls.o" "$O/threads.o" "$O/rpc.o" -lrt -ldl -lm
nm "$O/mldr" | grep -q ' socket_bitmap_lock\| socket_bitmap_put' || { echo "build-mldr: built mldr looks wrong" >&2; exit 1; }
echo "build-mldr: $(sha256sum "$O/mldr")"
