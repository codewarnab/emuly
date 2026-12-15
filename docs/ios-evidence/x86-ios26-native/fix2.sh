#!/usr/bin/env bash
cd /tmp/old/rt
kill $(cat var/run/boot.pid var/run/jetsam.pid var/run/mdns.pid 2>/dev/null) 2>/dev/null
pkill -f framecheck.py; pkill -f "tail -n .1 -F"
mkdir -p /tmp/dprefix
sed -i "2i export DPREFIX=/tmp/dprefix X86SIM_DPREFIX=/tmp/dprefix" /tmp/boot.sh
rm -f var/run/*
bash /tmp/boot.sh > /tmp/boot.out 2>&1
