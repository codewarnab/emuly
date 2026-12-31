# shellcheck shell=bash
# Source this file. Environment for the iOS 26.5 x86_64 experiment (x86sim v0.1.0-pre2) in a privileged codespace.
# Every path is on /tmp: it is ext4, and Darling cannot put its overlay on the container's overlayfs home.
export X86SIM_ROOT=/tmp/old/rt X86SIM_PREFIX=/opt/x86code/darling
export DPREFIX=/tmp/dprefix X86SIM_DPREFIX=/tmp/dprefix
export X86SIM_SCRATCH=/tmp/scratch X86SIM_CACHE_PREFIX=/tmp/cache-prefix
# limited.sh uses systemd-run when it exists, and a codespace has no systemd bus.
export X86SIM_IO_MAX=0
# all = Metal on lavapipe (CPU Vulkan): the fastest without a GPU. 0 = the iOS software renderer (slower, and more
# boots come up stuck).
export X86CODE_METAL="${X86CODE_METAL-all}"
# 2 = 786x1704 at 2x: about twice the frame rate of 1179x2556 at 3x. Set X86SIM_SCALE=3 for the full size.
export X86SIM_SCALE="${X86SIM_SCALE-2}"
# simfb's default ring path does not reach the host, so use one under /tmp.
export SIMFB_RING=/Volumes/SystemRoot/tmp/x86code-simfb.ring SIMFB_RING_LINUX=/tmp/x86code-simfb.ring
x86sim() { (cd "$X86SIM_ROOT" && cli/x86sim "$@"); }
