#!/usr/bin/env bash
export X86SIM_IO_MAX=0
export SIMFB_RING=/Volumes/SystemRoot/tmp/x86code-simfb.ring SIMFB_RING_LINUX=/tmp/x86code-simfb.ring
cd /tmp/old/rt
export X86SIM_ROOT=/tmp/old/rt X86SIM_PREFIX=/opt/x86code/darling DPREFIX=/tmp/dprefix X86SIM_DPREFIX=/tmp/dprefix
cli/x86sim stop > /tmp/stop.out 2>&1 || kill $(cat var/run/boot.pid) 
sleep 5
bash /tmp/boot.sh > /tmp/boot.out 2>&1
