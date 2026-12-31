"""Mix x86Sim output into 20 ms Opus packets for Emuly's shared stream."""
import asyncio
from collections import deque
import os
from pathlib import Path
import struct
import sys
import time

import av
import numpy as np


def packet(flags, data):
    sys.stdout.buffer.write(struct.pack(">QI", flags, len(data)) + data)
    sys.stdout.buffer.flush()


async def receive(reader, writer, streams, ready):
    try:
        if len(streams) >= 16:
            return
        queue = streams[writer] = deque(maxlen=4)
        header = await asyncio.wait_for(reader.readexactly(16), 5)
        magic, direction, rate, channels = struct.unpack("<4sIII", header)
        if magic != b"x86A" or direction != 0 or rate not in (44100, 48000) or channels not in (1, 2):
            return
        count = rate // 50
        positions = np.arange(960) * count / 960
        while True:
            block = await reader.readexactly(count * channels * 4)
            samples = np.frombuffer(block, dtype="<f4").reshape(count, channels)
            if count != 960:
                samples = np.column_stack([np.interp(positions, np.arange(count), ch) for ch in samples.T])
            queue.append(samples)
            ready.set()
    except (asyncio.IncompleteReadError, ConnectionError, asyncio.TimeoutError):
        pass
    finally:
        writer.close()
        # Drain short sounds that ended between two mixer ticks.
        if not streams.get(writer):
            streams.pop(writer, None)


async def mix(streams, ready):
    codec = av.CodecContext.create("libopus", "w")
    codec.sample_rate = 48000
    codec.layout = "stereo"
    codec.format = "flt"
    codec.bit_rate = 64000
    codec.open()
    packet(1 << 62, codec.extradata)
    deadline = 0
    while True:
        await ready.wait()
        ready.clear()
        samples = np.zeros((960, 2), dtype=np.float32)
        for writer, queue in list(streams.items()):
            if queue:
                samples += queue.popleft()
            if queue:
                ready.set()
            elif writer.is_closing():
                del streams[writer]
        np.clip(np.nan_to_num(samples, copy=False), -1, 1, out=samples)
        frame = av.AudioFrame.from_ndarray(samples.reshape(1, -1), format="flt", layout="stereo")
        frame.sample_rate = 48000
        for encoded in codec.encode(frame):
            packet(time.monotonic_ns() // 1000, bytes(encoded))
        deadline = max(deadline, time.monotonic()) + 0.02
        await asyncio.sleep(deadline - time.monotonic())


async def main():
    streams, ready = {}, asyncio.Event()
    path = Path(os.environ["X86CODE_AUDIO_SOCKET"])
    if path.is_socket():
        path.unlink()
    os.umask(0o077)
    server = await asyncio.start_unix_server(lambda r, w: receive(r, w, streams, ready), str(path))
    async with server:
        await mix(streams, ready)


if __name__ == "__main__":
    asyncio.run(main())
