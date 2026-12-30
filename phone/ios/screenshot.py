#!/usr/bin/env python3
"""Fast screenshots of the iOS phone for agents, read from the shared frame ring.
    python3 -I screenshot.py OUT.png|OUT.jpg     one picture
    python3 -I screenshot.py serve [SOCKET]      HTTP on a unix socket: GET /screen.png or /screen.jpg

The server is the fast way: Python and its libraries stay loaded. The socket is only for the user that started it
(mode 0600), and no network port opens. Example:
    curl -s --unix-socket /tmp/ios-screenshot.sock http://phone/screen.jpg -o screen.jpg
PNG is lossless. JPEG has quality 90. X-Frame is the frame number: the same number means the same picture."""
import io, mmap, os, socket, socketserver, struct, sys, time, zlib
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler

import numpy as np

RING = os.environ.get("SIMFB_RING_LINUX", "/tmp/x86code-simfb.ring")
SOCKET = "/tmp/ios-screenshot.sock"
HEADER, SLOTS, SLOT_INFO = 4096, 64, 32   # x86sim host/simfb/simfb.c: struct ring_hdr, then one ring_slot each
PARTS = 4
pool = ThreadPoolExecutor(PARTS)


class NoFrame(Exception):
    pass


def grab():
    """(frame number, BGRA pixels). Opens the ring each time: a boot makes a new file at the same path."""
    try:
        with open(RING, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as ring:
            if ring[:4] != b"SFBR":
                raise NoFrame("not a frame ring")
            slots, slot_bytes = struct.unpack_from("<2I", ring, 8)
            for _ in range(50):
                _, i = struct.unpack_from("<QI", ring, 32)
                at = SLOTS + i * SLOT_INFO
                if i < slots and at + SLOT_INFO <= HEADER:
                    seq, _, w, h, stride = struct.unpack_from("<QQ3I", ring, at)
                    start = HEADER + i * slot_bytes
                    if seq and w * 4 <= stride and stride * h <= slot_bytes and start + slot_bytes <= len(ring):
                        data = ring[start:start + stride * h]
                        # The phone clears the number while it writes a slot, so an equal number means a whole picture.
                        if struct.unpack_from("<Q", ring, at)[0] == seq:
                            return seq, np.frombuffer(data, np.uint8).reshape(h, stride)[:, :w * 4].reshape(h, w, 4)
                time.sleep(.002)
    except (OSError, ValueError, struct.error) as e:
        raise NoFrame(str(e)) from e
    raise NoFrame("no complete frame")


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def png(bgra):
    """Lossless. Each row is stored as the difference from the row above, and four threads compress."""
    h, w = bgra.shape[:2]
    flat = bgra[:, :, 2::-1].reshape(h, -1)
    rows = np.empty((h, 1 + w * 3), np.uint8)
    rows[:, 0] = 2   # PNG filter "up"
    rows[0, 1:] = flat[0]
    np.subtract(flat[1:], flat[:-1], out=rows[1:, 1:])

    def squeeze(k):
        z = zlib.compressobj(1, zlib.DEFLATED, -15, 9, zlib.Z_RLE)
        return z.compress(rows[h * k // PARTS:h * (k + 1) // PARTS]) + z.flush(zlib.Z_FINISH if k == PARTS - 1 else zlib.Z_FULL_FLUSH)

    body = b"\x78\x01" + b"".join(pool.map(squeeze, range(PARTS))) + struct.pack(">I", zlib.adler32(rows))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", body) + chunk(b"IEND", b""))


def jpeg(bgra):
    from PIL import Image
    out = io.BytesIO()
    Image.fromarray(bgra[:, :, 2::-1].copy()).save(out, "JPEG", quality=90)
    return out.getvalue()


KINDS = {".png": ("image/png", png), ".jpg": ("image/jpeg", jpeg)}


# One immutable result per format. A new ring can reuse a frame number after boot,
# so compare the actual snapshot too. Concurrent encodes can only evict a hit.
last_screen = {}


def encode(ext, seq, pixels):
    previous = last_screen.get(ext)
    if previous and previous[0] == seq and np.array_equal(previous[1], pixels):
        return previous[2]
    body = KINDS[ext][1](pixels)
    last_screen[ext] = (seq, pixels, body)
    return body


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        name, ext = os.path.splitext(self.path)
        if name != "/screen" or ext not in KINDS:
            return self.reply(404, "text/plain", b"use /screen.png or /screen.jpg\n")
        try:
            seq, pixels = grab()
        except NoFrame:
            return self.reply(503, "text/plain", b"the phone shows no picture yet\n")
        kind, _ = KINDS[ext]
        self.reply(200, kind, encode(ext, seq, pixels), seq)

    def reply(self, status, kind, body, seq=None):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if seq is not None:
            self.send_header("X-Frame", str(seq))
        self.end_headers()
        self.wfile.write(body)

    def address_string(self):
        return "local"

    def log_message(self, *_):
        pass


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def serve(path):
    if os.path.exists(path):
        with socket.socket(socket.AF_UNIX) as s:
            try:
                s.connect(path)
                sys.exit(f"a server already uses {path}")
            except ConnectionRefusedError:
                os.unlink(path)   # left behind by a server that stopped
    old = os.umask(0o177)
    try:
        server = Server(path, Handler)
    finally:
        os.umask(old)
    server.serve_forever()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    if sys.argv[1] == "serve":
        serve(sys.argv[2] if len(sys.argv) > 2 else SOCKET)
    else:
        kind = KINDS.get(os.path.splitext(sys.argv[1])[1])
        if not kind:
            sys.exit("the file name must end in .png or .jpg")
        try:
            data = kind[1](grab()[1])
        except NoFrame as e:
            sys.exit(f"no picture: {e}")
        with open(sys.argv[1], "wb") as f:
            f.write(data)
