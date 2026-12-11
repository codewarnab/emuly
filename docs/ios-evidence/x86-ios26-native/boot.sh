#!/usr/bin/env bash
export X86SIM_IO_MAX=0
export SIMFB_RING=/Volumes/SystemRoot/tmp/x86code-simfb.ring SIMFB_RING_LINUX=/tmp/x86code-simfb.ring
export X86SIM_SCRATCH=/tmp/scratch X86SIM_CACHE_PREFIX=/tmp/cache-prefix
export DPREFIX=/tmp/dprefix X86SIM_DPREFIX=/tmp/dprefix
cd /tmp/old/rt
export X86SIM_ROOT=/tmp/old/rt X86SIM_PREFIX=/opt/x86code/darling X86CODE_METAL=
: skip cache
echo "=== boot $(date -u +%T)"; time cli/x86sim boot; echo "rc=$?"
echo "=== BOOTCMDDONE $(date -u +%T)"
