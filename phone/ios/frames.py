#!/usr/bin/env python3
"""Run one x86sim command and count the frames it causes.
    python3 -I frames.py SECONDS x86sim-args...      for example: frames.py 4 swipe 393 1300 393 500 300
Prints the time to the first new frame (it includes the CLI's own start, about 0.1 s), the frames in SECONDS and
the best 1 s window. Exit status 1 when no frame came: boot.sh uses that as its health check."""
import os, struct, subprocess, sys, time

RING = os.environ.get("SIMFB_RING_LINUX", "/tmp/x86code-simfb.ring")
ROOT = os.environ.get("X86SIM_ROOT", "/tmp/old/rt")


def seq():
    with open(RING, "rb") as f:
        return struct.unpack_from("<Q", f.read(40), 32)[0]


secs, cmd = float(sys.argv[1]), sys.argv[2:]
start_seq, start = seq(), time.time()
subprocess.Popen([os.path.join(ROOT, "cli/x86sim"), *cmd], cwd=ROOT,
                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
first, samples = None, []
while time.time() - start < secs:
    now = seq()
    if first is None and now != start_seq:
        first = time.time() - start
    samples.append((time.time() - start, now))
    time.sleep(0.005)
best, j = 0, 0
for t, s in samples:
    while j < len(samples) and samples[j][0] < t + 1:
        j += 1
    if j < len(samples):
        best = max(best, samples[j][1] - s)
frames = seq() - start_seq
print("%-34s first frame %s, %d frames in %.0f s, best 1 s: %d fps" % (
    " ".join(cmd)[:34], "none" if first is None else "%d ms" % (first * 1000), frames, secs, best))
sys.exit(0 if frames else 1)
