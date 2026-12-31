"""Patch x86sim v0.1.0-pre2's mksimdevice.py: pass SIMFB_RING and SIMFB_HZ to an x86_64 device too, and add X86SIM_SCALE=2.
pre2 copies them into the device environment only for arm64, so on x86_64 the frame ring never reaches the host
and SIMFB_HZ has no effect.   python3 -I patch-mksimdevice.py <path to mksimdevice.py>"""
import sys

path = sys.argv[1]
src = open(path).read()
edits = [
    ('    for job in jobs:\n',
     '    if "EMULY_IOS_SKIP" in os.environ:\n'
     '        skip = set(os.environ["EMULY_IOS_SKIP"].split(","))\n'
     '        jobs = [job for job in jobs if job not in skip]\n'
     '        for name in ["com.apple.splashboardd", *os.environ["EMULY_IOS_ADD"].split(",")]:\n'
     '            if name and name not in jobs:\n'
     '                jobs.append(name)\n'
     '    for job in jobs:\n'),
    ('os.getuid(), os.path.basename(device.rstrip("/")).removeprefix("device-"))} if ARM64 else {}),',
     'os.getuid(), os.path.basename(device.rstrip("/")).removeprefix("device-"))} if ARM64 else '
     '({"SIMFB_RING": os.environ["SIMFB_RING"]} if os.environ.get("SIMFB_RING") else {})),'),
    ('or k == "SIMFB_HZ"}\n           if ARM64 else {}),',
     'or k == "SIMFB_HZ"}\n           if ARM64 else '
     '({"SIMFB_HZ": os.environ["SIMFB_HZ"]} if os.environ.get("SIMFB_HZ") else {})),'),
    # X86SIM_SCALE=2: render 786x1704 at 2x, not 1179x2556 at 3x (same 393x852 points, 2.25 times fewer pixels).
    ('return dict(DEVTYPE, scale="3.000000", pitch="460.000000", suffix="iphone")',
     'return (dict(DEVTYPE, w="786", h="1704", scale="2.000000", pitch="307.000000", suffix="iphone")\n'
     '                if os.environ.get("X86SIM_SCALE") == "2" else\n'
     '                dict(DEVTYPE, scale="3.000000", pitch="460.000000", suffix="iphone"))'),
]
for old, new in edits:
    if new in src:
        continue
    if old not in src:
        sys.exit("patch-mksimdevice: text not found: " + old[:50])
    src = src.replace(old, new)
open(path, "w").write(src)
print("mksimdevice.py patched")
