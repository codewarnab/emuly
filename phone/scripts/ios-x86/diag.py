#!/usr/bin/env python3
"""Why does the screen redraw so rarely? Reads simfb's frame ring counters twice and prints what moved.
    python3 -I diag.py [seconds, default 30]
Read it like this:
  submits about equal to frames, both low  -> CoreAnimation presents rarely (not simfb): look at backboardd's timers
  submits high, superseded high, frames low -> simfb's pacing timer fires late: boot with SIMFB_HZ=0
  clock gap far from 0                      -> the VM was suspended; Darling treats boot time and monotonic as one clock
"""
import os, struct, subprocess, sys, time

RING = os.environ.get("SIMFB_RING_LINUX", "/tmp/x86code-simfb.ring")
NAMES = ("submits", "superseded", "watchdog", "copied", "ready_at_submit")


def read():
    with open(RING, "rb") as f:
        head = f.read(272)
    magic, _, _, _, width, height = struct.unpack_from("<6I", head, 0)
    if magic != struct.unpack("<I", b"SFBR")[0]:
        sys.exit(f"{RING}: not a simfb ring")
    seq, = struct.unpack_from("<Q", head, 32)
    stats = struct.unpack_from("<10Q", head, 192)
    return {"frames": seq, **dict(zip(NAMES, stats)), "pid": stats[9], "size": f"{width}x{height}"}


secs = float(sys.argv[1]) if len(sys.argv) > 1 else 30
print("kernel", os.uname().release, "| cores", os.cpu_count())
print("clock gap (boottime - monotonic): %.1f s" % (time.clock_gettime(time.CLOCK_BOOTTIME) - time.monotonic()))
a = read()
time.sleep(secs)
b = read()
print("ring", RING, b["size"], "simfb pid", b["pid"])
for k in ("frames",) + NAMES:
    d = b[k] - a[k]
    print(f"  {k:16} {b[k]:8}  +{d} in {secs:.0f} s ({d / secs:.2f}/s)")
top = subprocess.run(["ps", "-eo", "pcpu,rss,comm", "--sort=-pcpu"], capture_output=True, text=True).stdout
print("busiest processes:\n" + "\n".join(top.splitlines()[:9]))
