# Live feed: the screen as video, with fast touch

> Read this file only if the task needs the screen many times a second (a game, an animation, a
> bot that must react fast), or the user asks for a live feed. If not, stop reading now, and do not
> read the other files in this folder.

A screenshot takes about 2 s. The live feed gives a new frame every 33 ms and takes a touch in a
few milliseconds. Use screenshots and `GET /ui` for normal app tests. Use the live feed only when
that speed matters.

## 1. Get the feed URL

```
POST <base>/v1/phones/<id>/stream-ticket
Authorization: Bearer <key>
Content-Type: application/json

{"quality": "bot", "control": true}
```

The body is optional. The defaults are `bot` (720 px long side, 30 fps) and `control: true`.
`"control": false` gives a read-only feed. The reply:

```json
{"url": "wss://...", "relay": false, "expires_in": 30, "max_seconds": 1800, "quality": "bot", "control": true, "protocol": 1}
```

- `relay: false`: open `url` within `expires_in` seconds. It works once. Send no key to it.
- `relay: true`: the user's network or the phone has no direct path. Open `url` with the header
  `Authorization: Bearer <key>`. This path is slower.
- The socket closes after `max_seconds`, with code 4002 (direct) or 1012 (relay). Get a new URL
  and connect again.
- `409 phone_not_ready`: follow its `fix`. `503 runner_update_required`: follow its message.

## 2. What the socket sends

Binary messages are video. Each one has a 17-byte header, then H.264 in Annex-B format:

| Bytes | Meaning |
|---|---|
| 0 | Flags: 1 = keyframe, 2 = config (SPS and PPS) |
| 1-8 | pts in microseconds, unsigned 64-bit big endian |
| 9-16 | send time, 64-bit float big endian |
| 17- | H.264 data |

The first video message is a config packet, then a keyframe. Give each packet's H.264 data to
your decoder in order. Text messages are JSON notes. Ignore the ones you do not need.

`{"type":"replay","frames":N}` comes first when you join a running stream. The next N video
packets are old: the last keyframe and the frames after it, up to a few seconds back. Decode
them all (the decoder needs them), but do not act on them. Only the frame after the replay is live.

## 3. What you send (JSON text)

- After each packet that is not a config packet: `{"type":"ack","pts":<pts>}`. Send it after you
  decode the packet. If your bot is slow, the phone then skips to the next keyframe, so your
  frames stay fresh.
- A touch: `{"type":"touch","action":"down","pointer":0,"x":200,"y":900,"width":W,"height":H}`,
  then `"move"` steps, then `"up"`. `width` and `height` must be the size of the decoded frame,
  and `x`, `y` are pixels in that frame. A wrong size is ignored by the phone.
- A key: `{"type":"key","key":"back"}`. Keys: `home`, `back`, `recent`, `Enter`, `Backspace`,
  arrows (`ArrowUp` and others), letters (`KeyA`) and digits (`Digit1`).
- Text: `{"type":"text","text":"hello"}` (at most 300 bytes).
- A fresh keyframe: `{"type":"keyframe"}`.

At most 240 messages each second, acks not counted. More closes the socket. A read-only feed
closes on any input other than acks and keyframe requests.

## 4. Python example

Needs `pip install av websockets numpy`. It keeps only the newest frame, so the bot never works
on an old one. Save it to the scratchpad, not to the user's repository.

```python
import asyncio, json, os, struct, threading, time
import av, websockets
from urllib.request import Request, urlopen

BASE, KEY = os.environ["EMULY_BASE_URL"], os.environ["EMULY_KEY"]

def feed_url(phone_id, control=True):
    request = Request(f"{BASE}/v1/phones/{phone_id}/stream-ticket", method="POST",
                      data=json.dumps({"quality": "bot", "control": control}).encode(),
                      headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
    return json.load(urlopen(request, timeout=60))

class LiveFeed:
    """The newest frame as a numpy array (height x width x 3, RGB), and touch input."""
    def __init__(self, phone_id):
        self.phone_id, self.frame, self.socket = phone_id, None, None
        self.ready = threading.Event()
        self.loop = asyncio.new_event_loop()
        threading.Thread(target=self.loop.run_forever, daemon=True).start()
        asyncio.run_coroutine_threadsafe(self._run(), self.loop)

    async def _run(self):
        while True:
            try:
                await self._feed()
            except Exception as error:  # a network error or a refused ticket: say so, then retry
                print(f"live feed: {error!r}; retrying in 2 s")
                await asyncio.sleep(2)

    async def _feed(self):
        feed = await asyncio.to_thread(feed_url, self.phone_id)
        headers = {"Authorization": f"Bearer {KEY}"} if feed["relay"] else {}
        codec = av.CodecContext.create("h264", "r")
        codec.flags |= av.codec.context.Flags.low_delay
        async with websockets.connect(feed["url"], additional_headers=headers, max_size=None) as socket:
            self.socket = socket
            old = 0  # replay frames still to decode: they are seconds old, so the bot must not see them
            async for message in socket:
                if isinstance(message, str):
                    note = json.loads(message)
                    if note.get("type") == "replay":
                        old = note["frames"]
                    continue
                if len(message) < 17:
                    continue
                flags, pts = message[0], struct.unpack(">Q", message[1:9])[0]
                for packet in codec.parse(message[17:]):
                    for frame in codec.decode(packet):
                        if old > 1:
                            old -= 1
                            continue
                        old = 0
                        self.frame = frame.to_ndarray(format="rgb24")
                        self.ready.set()
                if not flags & 2:
                    await socket.send(json.dumps({"type": "ack", "pts": pts}))
        # The socket closed (time limit, or the phone stopped): _run gets a new URL.

    def send(self, message):
        asyncio.run_coroutine_threadsafe(self.socket.send(json.dumps(message)), self.loop).result()

    def swipe(self, x1, y1, x2, y2, steps=4, step_s=0.012):
        # Android drops a swipe whose moves all arrive at once: keep about 10 ms between moves.
        height, width = self.frame.shape[:2]
        touch = {"type": "touch", "pointer": 0, "width": width, "height": height}
        self.send({**touch, "action": "down", "x": x1, "y": y1})
        for i in range(1, steps + 1):
            time.sleep(step_s)
            self.send({**touch, "action": "move", "x": x1 + (x2 - x1) * i // steps, "y": y1 + (y2 - y1) * i // steps})
        self.send({**touch, "action": "up", "x": x2, "y": y2})

    def tap(self, x, y):
        self.swipe(x, y, x, y, steps=1, step_s=0.03)

feed = LiveFeed("<phone id>")
feed.ready.wait(30)
height, width = feed.frame.shape[:2]
feed.swipe(width // 2, height * 3 // 4, width // 2, height // 4)   # swipe up
```

## 5. From the command line

`emuly stream <phone> | ffplay -fflags nobuffer -flags low_delay -f h264 -` shows the read-only
feed. `--quality saver` uses less bandwidth, and `--seconds 10` stops after 10 s
(`emuly stream <phone> --seconds 10 > feed.h264` saves a short clip).

## Rules

- Tell the user in one line when a bot starts to touch the phone, and what it will do.
- Close the socket when the task ends. The feed costs phone CPU while it is open.
- Never print or log the feed URL. It holds a ticket.
