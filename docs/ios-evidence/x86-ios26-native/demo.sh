#!/usr/bin/env bash
export X86SIM_IO_MAX=0
export SIMFB_RING=/Volumes/SystemRoot/tmp/x86code-simfb.ring SIMFB_RING_LINUX=/tmp/x86code-simfb.ring
cd /tmp/old/rt
export X86SIM_ROOT=/tmp/old/rt X86SIM_PREFIX=/opt/x86code/darling DPREFIX=/tmp/dprefix X86SIM_DPREFIX=/tmp/dprefix X86SIM_SCRATCH=/tmp/scratch X86CODE_METAL=
S=cli/x86sim; R="python3 cli/libexec/simrecord.py"
rm -f /tmp/demo.frames
$R capture /tmp/demo.frames 42 2 > /tmp/cap.out 2>&1 &
sleep 2
t(){ echo "$(date +%s.%N) $*" >> /tmp/demo.times; }
: > /tmp/demo.times
t settings; $S tap 999 1239; sleep 4
t scroll;   $S swipe 590 2000 590 700 250; sleep 2
            $S swipe 590 800 590 2000 250; sleep 2
t home;     $S home; sleep 3
t safari;   $S tap 462 2358; sleep 5
t home2;    $S home; sleep 3
t photos;   $S tap 453 936; sleep 5
t home3;    $S home; sleep 3
wait
F=""; [ -f var/device/data/var/log/simhid.log ] && F="--touches var/device/data/var/log/simhid.log"
$R render /tmp/demo.frames /tmp/demo.mp4 $F --label "iOS 26.5 x86_64, 4-core codespace, CPU rendering" > /tmp/render.out 2>&1
echo DEMODONE >> /tmp/demo.times
