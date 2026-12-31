"""One shared Annex B stream. Emit the same 12-byte headers the runner uses for Android."""
import mmap
import signal
import struct
import sys
import time
from fractions import Fraction
from pathlib import Path

import av

sys.path.insert(0, str(Path(__file__).resolve().parent))
from screenshot import grab, RING

reset = True


def request_frame(*_):
    global reset
    reset = True


def packet(flags, data):
    sys.stdout.buffer.write(struct.pack(">QI", flags, len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def stream():
    global reset
    codec = av.CodecContext.create("libx264", "w")
    codec.width, codec.height = 786, 1704
    codec.pix_fmt = "yuv420p"
    codec.time_base = Fraction(1, 1000000)
    codec.framerate = Fraction(60, 1)
    codec.options = {"preset": "ultrafast", "tune": "zerolatency", "crf": "17", "threads": "2",
                     "x264-params": "repeat-headers=1:annexb=1:keyint=120"}
    last = 0
    signal.signal(signal.SIGUSR1, request_frame)
    with open(RING, "rb") as fd, mmap.mmap(fd.fileno(), 4096, access=mmap.ACCESS_READ) as header:
        while True:
            if not reset and struct.unpack_from("<Q", header, 32)[0] == last:
                time.sleep(.005)
                continue
            last, pixels = grab()
            frame = av.VideoFrame.from_ndarray(pixels, format="bgra").reformat(format="yuv420p")
            frame.pts = time.monotonic_ns() // 1000
            if reset:
                frame.pict_type = av.video.frame.PictureType.I
                reset = False
            for encoded in codec.encode(frame):
                data = bytes(encoded)
                if encoded.is_keyframe:
                    # x264 puts SPS and PPS before the first SEI or IDR.
                    start = data.find(b"\0\0\1\x68")
                    split = data.find(b"\0\0\1", start + 4)
                    if start < 0 or split < 0:
                        raise ValueError("Missing H.264 parameter sets")
                    packet(1 << 62, data[:split])
                    data = data[split:]
                packet((int(encoded.is_keyframe) << 61) | encoded.pts, data)


if __name__ == "__main__":
    stream()
