#!/usr/bin/env python3
"""Disk pre-read for a cold boot (docs/cold-boot-disk-warmup-plan.md, option B).

Why: after a codespace start the page cache is empty. The emulator reads 400–700 MB of
system.img in small random reads, at about 19 MB/s, and SystemUI can miss its startup limit.
What: once, after a cold boot, we record which image pages the boot read (mincore). On the next
cold boots we ask the kernel to read the same pages (posix_fadvise WILLNEED) in offset order, in
large merged ranges, at idle I/O priority, while the emulator starts.

  preload.py start  AVD_DIR SDK_DIR MAP   replay the map in the background, or mark a record
  preload.py record AVD_DIR SDK_DIR MAP   after boot: save the resident pages of the images

Test results and the rejected options are in boot.sh (above the start call) and in
docs/cold-boot-disk-warmup-plan.md section 7. What the tests taught:
- Why record and not a fixed list: the pages a boot reads depend on the image and the device
  profile. Each phone records its own map, so a new image or profile needs no code change.
- Why only a cold record: a warm cache holds pages from earlier use, not only from boot. The map
  would grow and the replay would read pages that the boot does not need.
- Why offset order and large reads: the emulator's own reads are small and random. The same bytes
  read in order are much faster on this disk.
- Why idle I/O priority: the replay must never slow the emulator's own reads. It only fills the
  disk's idle time.
- Why a fork with /dev/null stdio: the runner waits for boot.sh's stdout to close. A child that
  keeps it open makes the boot look stuck.
- Emuly setup can upload these scripts again at any time. A test copy of boot.sh can be overwritten
  in the middle of a test run; check that the replay line is in the boot log.
"""
import ctypes
import json
import mmap
import os
import sys
import time

IMAGES = ("system.img", "vendor.img")
PAGE = mmap.PAGESIZE
GAP = 256 * 1024          # merge ranges closer than this, for larger reads
CHUNK = 8 * 1024 * 1024   # one fadvise call per 8 MB, so the reads stay in offset order
COLD_MAX = 0.05           # record only when less than 5% of the images was cached before boot
MAX_MAP = 1536 << 20      # a map larger than 1.5 GB is not a cold boot; do not save it
MEM_SPARE = 2 << 30       # skip the replay when MemAvailable minus the map is below 2 GB
FLAG = "/tmp/emuly-preload-record"
LOG = "/tmp/emuly-preload.log"


def images(avd_dir, sdk_dir):
    sysdir = None
    with open(os.path.join(avd_dir, "config.ini")) as f:
        for line in f:
            key, _, value = line.partition("=")
            if key.strip() == "image.sysdir.1":
                sysdir = value.strip()
    if not sysdir:
        return []
    base = sysdir if os.path.isabs(sysdir) else os.path.join(sdk_dir, sysdir)
    return [p for p in (os.path.join(base, n) for n in IMAGES) if os.path.isfile(p)]


def resident(path):
    """Return the byte ranges of the file that are in the page cache, merged."""
    size = os.path.getsize(path)
    if size == 0:
        return []
    libc = ctypes.CDLL(None, use_errno=True)
    libc.mmap.restype = ctypes.c_void_p
    libc.mmap.argtypes = (ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_long)
    libc.munmap.argtypes = (ctypes.c_void_p, ctypes.c_size_t)
    libc.mincore.argtypes = (ctypes.c_void_p, ctypes.c_size_t, ctypes.c_char_p)
    pages = (size + PAGE - 1) // PAGE
    vec = ctypes.create_string_buffer(pages)
    fd = os.open(path, os.O_RDONLY)
    try:
        addr = libc.mmap(None, size, mmap.PROT_READ, mmap.MAP_SHARED, fd, 0)
        if addr in (None, ctypes.c_void_p(-1).value):
            raise OSError(ctypes.get_errno(), "mmap failed")
        try:
            if libc.mincore(addr, size, vec) != 0:
                raise OSError(ctypes.get_errno(), "mincore failed")
        finally:
            libc.munmap(addr, size)
    finally:
        os.close(fd)
    raw = vec.raw
    ranges = []
    for i in range(pages):
        if raw[i] & 1:
            start = i * PAGE
            if ranges and start - ranges[-1][1] <= GAP:
                ranges[-1][1] = start + PAGE
            else:
                ranges.append([start, start + PAGE])
    if ranges:
        ranges[-1][1] = min(ranges[-1][1], size)
    return ranges


def cached_share(paths):
    total = sum(os.path.getsize(p) for p in paths)
    cached = sum(e - s for p in paths for s, e in resident(p))
    return cached / total if total else 1.0


def mem_available():
    with open("/proc/meminfo") as f:
        for line in f:
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) * 1024
    return 0


def load_map(path, paths):
    """Return the saved ranges, or None when the map is missing or the images changed."""
    try:
        with open(path) as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    files = data.get("files", {})
    if sorted(files) != sorted(paths):
        return None
    for p in paths:
        st = os.stat(p)
        if files[p].get("size") != st.st_size or files[p].get("mtime") != int(st.st_mtime):
            return None
    return files


def replay(files):
    try:
        os.nice(10)
        # ioprio_set(IOPRIO_WHO_PROCESS, self, class 3 idle): the emulator's own reads go first.
        # 251 is the x86_64 syscall number (codespaces are x86_64). On other CPUs it does nothing useful.
        ctypes.CDLL(None).syscall(251, 1, 0, 3 << 13)
    except OSError:
        pass
    t = time.monotonic()
    done = 0
    for path, info in files.items():
        fd = os.open(path, os.O_RDONLY)
        try:
            for start, end in info["ranges"]:
                pos = start
                while pos < end:
                    n = min(CHUNK, end - pos)
                    os.posix_fadvise(fd, pos, n, os.POSIX_FADV_WILLNEED)
                    pos += n
                    done += n
        finally:
            os.close(fd)
    return done, time.monotonic() - t


def start(avd_dir, sdk_dir, map_path):
    for old in (FLAG, LOG):
        try:
            os.unlink(old)
        except FileNotFoundError:
            pass
    paths = images(avd_dir, sdk_dir)
    if not paths:
        print("preload: skipped, no images found")
        return
    files = load_map(map_path, paths)
    if files is None:
        share = cached_share(paths)
        if share < COLD_MAX:
            open(FLAG, "w").close()
            print(f"preload: no map, will record after this cold boot ({share:.0%} cached)")
        else:
            print(f"preload: no map, cache not cold ({share:.0%} cached), no record")
        return
    want = sum(e - s for info in files.values() for s, e in info["ranges"])
    if mem_available() - want < MEM_SPARE:
        print(f"preload: skipped, low memory ({mem_available() >> 20} MB free, map {want >> 20} MB)")
        return
    print(f"preload: replay {want >> 20} MB in the background")
    sys.stdout.flush()
    if os.fork():
        return
    os.setsid()
    null = os.open(os.devnull, os.O_RDWR)
    for n in (0, 1, 2):
        os.dup2(null, n)  # do not keep boot.sh's stdout open (the runner waits for it to close)
    done, secs = replay(files)
    with open(LOG, "a") as log:
        log.write(f"preload: replayed {done >> 20} MB in {secs:.1f} s\n")
    os._exit(0)


def record(avd_dir, sdk_dir, map_path):
    if not os.path.exists(FLAG):
        return
    os.unlink(FLAG)
    paths = images(avd_dir, sdk_dir)
    files = {}
    for p in paths:
        st = os.stat(p)
        files[p] = {"size": st.st_size, "mtime": int(st.st_mtime), "ranges": resident(p)}
    total = sum(e - s for info in files.values() for s, e in info["ranges"])
    if total == 0 or total > MAX_MAP:
        print(f"preload: record skipped ({total >> 20} MB resident)")
        return
    tmp = map_path + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"version": 1, "files": files}, f)
    os.replace(tmp, map_path)
    count = sum(len(info["ranges"]) for info in files.values())
    print(f"preload: recorded {total >> 20} MB in {count} ranges")


if __name__ == "__main__":
    if len(sys.argv) != 5 or sys.argv[1] not in ("start", "record"):
        sys.exit(__doc__)
    try:
        (start if sys.argv[1] == "start" else record)(*sys.argv[2:])
    except Exception as e:  # never stop a boot for a pre-read
        print(f"preload: error {type(e).__name__}: {e}")
