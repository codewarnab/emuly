"""Checks screenshot.py against a fake frame ring. No phone needed (Linux): python3 screenshot_test.py"""
import http.client, io, os, socket, stat, struct, subprocess, sys, tempfile, time, unittest
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
W, H, STRIDE = 786, 1704, 3328
SIZE = (STRIDE * H + 4095) & ~4095


def ring(path, pixels, slot=2, seq=7, slot_seq=None):
    data = bytearray(4096 + 4 * SIZE)
    data[:4] = b"SFBR"
    struct.pack_into("<5I", data, 8, 4, SIZE, W, H, STRIDE)
    struct.pack_into("<QI", data, 32, seq, slot)
    struct.pack_into("<QQ4I", data, 64 + slot * 32, seq if slot_seq is None else slot_seq, 0, W, H, STRIDE, 0)
    rows = np.zeros((H, STRIDE), np.uint8)
    rows[:, :W * 4] = pixels.reshape(H, -1)
    data[4096 + slot * SIZE:4096 + slot * SIZE + STRIDE * H] = rows.tobytes()
    Path(path).write_bytes(data)


class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__("phone", timeout=10)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.connect(self.path)


class Screenshot(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.ring, self.sock = f"{self.dir.name}/ring", f"{self.dir.name}/s"
        self.env = {**os.environ, "SIMFB_RING_LINUX": self.ring}
        self.pixels = np.random.default_rng(1).integers(0, 256, (H, W, 4), np.uint8)
        self.pixels[200:900] = 240   # flat areas, like a real screen
        ring(self.ring, self.pixels)

    def tearDown(self):
        self.dir.cleanup()

    def run_tool(self, *args):
        return subprocess.run([sys.executable, "-I", str(HERE / "screenshot.py"), *args], env=self.env, capture_output=True, timeout=20)

    def test_png_file_has_the_exact_pixels(self):
        out = f"{self.dir.name}/a.png"
        self.assertEqual(self.run_tool(out).returncode, 0)
        with Image.open(out) as im:
            im.load()
            self.assertTrue(np.array_equal(np.asarray(im), self.pixels[:, :, 2::-1]))

    def test_half_written_or_missing_ring_gives_an_error_and_no_file(self):
        out = f"{self.dir.name}/a.png"
        ring(self.ring, self.pixels, slot_seq=0)
        self.assertNotEqual(self.run_tool(out).returncode, 0)
        Path(self.ring).write_bytes(b"SFBR")
        self.assertNotEqual(self.run_tool(out).returncode, 0)
        os.unlink(self.ring)
        self.assertNotEqual(self.run_tool(out).returncode, 0)
        self.assertFalse(os.path.exists(out))

    def test_server(self):
        p = subprocess.Popen([sys.executable, "-I", str(HERE / "screenshot.py"), "serve", self.sock], env=self.env)
        try:
            for _ in range(100):
                if os.path.exists(self.sock):
                    break
                time.sleep(.05)
            self.assertEqual(stat.S_IMODE(os.stat(self.sock).st_mode), 0o600)
            c = UnixHTTP(self.sock)

            def get(path):
                c.request("GET", path)
                r = c.getresponse()
                return r.status, r.getheader("X-Frame"), r.read()

            status, frame, body = get("/screen.png")
            self.assertEqual((status, frame), (200, "7"))
            self.assertTrue(np.array_equal(np.asarray(Image.open(io.BytesIO(body))), self.pixels[:, :, 2::-1]))
            self.assertEqual(Image.open(io.BytesIO(get("/screen.jpg")[2])).size, (W, H))
            self.assertEqual(get("/etc/passwd")[0], 404)
            os.unlink(self.ring)
            self.assertEqual(get("/screen.png")[0], 503)
            ring(self.ring, self.pixels, slot=0, seq=9)   # a new boot makes a new file
            self.assertEqual(get("/screen.png")[1], "9")
            self.assertEqual(get("/screen.png")[2], body)
            os.unlink(self.ring)
            changed = self.pixels ^ 255
            ring(self.ring, changed, slot=0, seq=9)
            updated = get("/screen.png")[2]
            self.assertTrue(np.array_equal(np.asarray(Image.open(io.BytesIO(updated))), changed[:, :, 2::-1]))
            c.close()
            self.assertNotEqual(self.run_tool("serve", self.sock).returncode, 0)   # a second server must not steal the socket
        finally:
            p.kill()
            p.wait()
        q = subprocess.Popen([sys.executable, "-I", str(HERE / "screenshot.py"), "serve", self.sock], env=self.env)
        try:   # the dead server's socket does not block a new one
            time.sleep(1)
            self.assertIsNone(q.poll())
        finally:
            q.kill()
            q.wait()


if __name__ == "__main__":
    unittest.main()
