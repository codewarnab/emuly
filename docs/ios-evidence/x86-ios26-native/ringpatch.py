p="/tmp/old/rt/cli/libexec/mksimdevice.py"; s=open(p).read()
old='os.getuid(), os.path.basename(device.rstrip("/")).removeprefix("device-"))} if ARM64 else {}),'
new='os.getuid(), os.path.basename(device.rstrip("/")).removeprefix("device-"))} if ARM64 else ({"SIMFB_RING": os.environ["SIMFB_RING"]} if os.environ.get("SIMFB_RING") else {})),'
assert old in s; open(p,"w").write(s.replace(old,new)); print("patched")
