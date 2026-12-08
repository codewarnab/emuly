# Live feed for agents: implementation plan

Status: option A built on dev, 8 Dec 2026 (section 11). The B demo is not built yet.

## 1. Goal

An agent or bot sees an Emuly phone screen as a live video feed, and it sends input with low delay. The test case is Subway Surfers on a Play Store phone. That game needs a reaction in about 150 ms or less.

## 2. What we measured

These numbers come from tests on phone-cosmic-lynx (8 Dec 2026).

- `adb exec-out screencap` takes about 1.5 to 2 s for each frame. A bot that uses screenshots crashes into each barrier.
- The `/v1/.../screenshot` route adds a PNG encode, an optional ffmpeg rescale, and the Vercel → GitHub port-forward hops. The comment at `phone/runner/runner.mjs:533` gives about 2 s of phone CPU for each full PNG.
- `adb shell input swipe` starts a new Java process for each call. Sources give 300 to 1000 ms for each call.
- With `-gpu swiftshader`, the emulator segfaults (exit code 139) in the host RenderThread about 25 s after the game opens. With `-gpu guest`, the game runs. This problem is separate from the feed (see section 10).

## 3. What exists in the codebase

The browser already has a low-delay path. Agents do not have access to it.

| Part | Where | Reuse |
|---|---|---|
| scrcpy 5.0.1 server: H.264 video, Opus audio, control socket | `phone/runner/scrcpy.mjs:160-253` | Yes. It is the only encoder. |
| Quality table (`auto` 1080/30/4 Mb, `saver` 720/15/1.5 Mb) | `phone/runner/scrcpy-protocol.mjs:25-28` | Add a `bot` quality |
| Packet framing: 17-byte header (flags, pts, send time) + Annex-B | `scrcpy-protocol.mjs:84-105` | Yes, as is |
| Hub: one session for each quality, up to 8 viewers, keyframe replay, ack flow control, drop to keyframe | `phone/runner/scrcpy-hub.mjs:255-513` | Yes. An agent is one more viewer. |
| Control messages: touch with pointer ids, keys, text, keyframe request | `scrcpy-protocol.mjs:37-81`, hub `:446-477` | Yes. Input is JSON on the same WebSocket. |
| Recording joins the hub as a viewer | `phone/runner/recording.mjs:138` | It shows the viewer pattern |
| ffmpeg spawn helper | `phone/runner/grid.mjs:618` | For a runner-side decoder (option C) |
| Direct port 8791 with HMAC tickets (30 s, one-time nonce) | `phone/runner/direct-server.mjs`, `direct-ticket.mjs`, `lib/phone/direct-ticket.ts` | Yes. Add an agent ticket kind. |
| Relay WebSocket through Vercel (60 s ticket in Turso) | `app/(app)/app/phones/[id]/stream/route.ts`, `lib/phone/shared-stream-ticket.ts` | Fallback only (300 s `maxDuration`) |
| Screen epoch (`screenChanged`) on each input | `runner.mjs` | Mark the first fresh frame after an input |

Gaps:
- No `/v1` route mints a stream ticket. Tickets need a browser origin and a cookie.
- The playbook (`content/skills/emuly-playbook/references/tasks/screenshots.md`) tells agents about screenshots and recordings only.
- No client exists that decodes the stream outside a browser.

## 4. Options

| Option | How | Expected delay, screen to agent | Verdict |
|---|---|---|---|
| A. Raw H.264 over WebSocket | The agent gets the hub packets. It decodes with PyAV or ffmpeg on its own machine. | 50 to 150 ms + network RTT (estimate) | **Recommended.** No new encoder. Low bandwidth (1 to 2 Mb/s). |
| B. Native scrcpy over the adb tunnel | The agent runs `adb forward` and its own scrcpy server, for example with py-scrcpy-client | 35 to 70 ms on a LAN (scrcpy figures) | Power users only. Needs native adb and a second encoder. The emulator CPU cost doubles. |
| C. Decoded frames from the runner (MJPEG or raw gray) | A runner-side ffmpeg joins the hub, decodes, and sends JPEG or raw gray frames | 80 to 200 ms (estimate) | Second step, for agents that cannot decode H.264. It costs codespace CPU and 5 to 10 times the bandwidth. |
| D. `screenrecord --output-format=h264` piped to ffmpeg | Through `adb exec-out` | A few hundred ms or more. It stops after 180 s, so it needs a restart loop with a 0.5 to 1 s gap. It sends no frames on a still screen. | Lab fallback only |

Input options:

| Option | Delay for each action | Verdict |
|---|---|---|
| scrcpy control socket (JSON on the feed WebSocket) | about 5 ms on the phone + RTT | **Recommended** |
| Persistent `adb shell` that writes `input swipe` lines | 300 ms or more (the JVM starts each time) | No |
| `sendevent` or minitouch | 1 to 10 ms | Not needed when scrcpy control exists |

## 5. Decision (8 Dec 2026)

1. **B is for the demo.** The bot runs inside the codespace and reads the scrcpy video socket over localhost. It sends swipes on the scrcpy control socket. We record a Subway Surfers run with it. Expected delay: 35 to 70 ms. This is not a product feature.
2. **A is the product live feed.** Any agent can use it for any task, not only games. Build it next, with an automatic fallback to the Emuly relay for networks that block `*.app.github.dev`.
3. **E (WebRTC) is skipped.** WebRTC does not fix blocked domains, and many office networks block UDP. Add it only if real tests show stalls on mobile networks.
4. **C and D:** C is a later add-on for agents that cannot decode video. D is not used.

## 5a. Demo with option B

- Push the scrcpy server jar (as `phone/runner/scrcpy.mjs` does), `adb forward tcp:27183 localabstract:scrcpy_<scid>`, and start the server with `video_codec=h264 max_size=720 max_fps=60 control=true tunnel_forward=true`.
- A Python bot in `/workspaces/diag` opens the video socket and the control socket. It decodes with PyAV (low-delay flags) and keeps only the newest frame.
- Lane logic reads the frame and sends INJECT_TOUCH_EVENT swipes.
- Record with the runner recording route. Log the delay per frame: from the scrcpy pts to the decoded frame to the swipe.
- Use a second scrcpy session id, so the browser feed keeps working.

## 5b. Product design with option A

```
agent (Python/Node)
  │  1. POST /v1/phones/<id>/stream-ticket   (Bearer EMULY_KEY)
  │     ← { url: wss://<cs>-8791.app.github.dev/agent?ticket=…, relay: false,
  │         expires_in: 30, max_seconds: 1800, quality: "bot", control, protocol: 1 }
  │  2. WebSocket connect (direct port 8791, no Vercel in the path)
  │     ← config packet, last keyframe, live packets (17-byte header + H.264)
  │     → {"type":"touch",...} / {"type":"key",...} / {"type":"keyframe"} / acks
  ▼
runner scrcpy-hub (one encoder, shared with browser viewers)
```

1. A new `bot` quality: long side 720, 30 fps, 2 Mb/s, `i-frame-interval` 1 s. Optional `max_fps=60` for games, after a CPU test.
2. An agent ticket kind in `direct-ticket.mjs`. The HMAC label is `agent`, the payload has no `origin`, and it holds `keyId` and `phoneId`. The lifetime is 30 s and the nonce is one-time.
3. The ticket only opens the socket. The socket then lives until the agent closes it, or until the phone stops, or up to a maximum of 30 min. After that, the agent asks for a new ticket.
4. Flow control stays the same: the agent sends acks. A slow agent drops to the next keyframe, so it always sees a recent frame.
5. The client keeps only the newest decoded frame. The bot reads it when it needs a frame, and stale frames are dropped.

## 6. API shape

`POST /v1/phones/{id}/stream-ticket`

- Auth: the bearer agent key with the phone scope. The route returns 409 if the phone is not `ready`.
- Body (optional): `{ "quality": "bot" | "saver" | "auto", "control": true }`.
- Reply: `{ url, relay, expires_in, max_seconds, quality, control, protocol: 1 }`. The reply has no width and height: the decoder gives the frame size. When the direct port is off, the reply has `relay: true` and the URL `wss://<emuly>/v1/phones/{id}/stream`. The agent sends its key as a Bearer header there. That URL has the 280 s limit.

The WebSocket protocol is the one the browser uses today, version 1. It is documented for agents in `content/skills/emuly-playbook/references/tasks/live-feed.md`:

- Server → agent: binary packets with a 17-byte header. Byte 0 holds flags (1 = key, 2 = config, 4 = audio). Bytes 1-8 are the pts (u64). Bytes 9-16 are the send time (f64).
- Agent → server: JSON for touch, key, text, keyframe and ack.

Phase 2: `GET /v1/phones/{id}/frames?format=jpeg|gray&fps=15` returns a WebSocket of decoded frames (option C), from the same ticket.

## 7. Security

- Agent keys never go to the codespace. The runner sees only the HMAC ticket. The ticket is valid for 30 s and works once.
- The ticket key comes from `EMULY_DIRECT_SECRET` + the codespace name, as today. Use a separate `agent` label, so a browser ticket cannot work as an agent ticket and an agent ticket cannot work as a browser ticket.
- Bind the ticket to `phoneId`, `codespace` and `keyId`. When a key is revoked, the runner closes its sockets at the next ticket check or when the 30 min maximum ends.
- Rate limits stay: 20 upgrades per minute for each IP, 8 viewers for each session, and 240 input messages each second.
- Log the open and close events in the activity log with the key name. Never log the ticket or the URL query.
- Input control is a separate flag in the ticket (`control: true`). A read-only feed is possible for observers.

## 8. Steps

1. **Demo with option B (section 5a).** Play and record Subway Surfers in phone-cosmic-lynx. Target: less than 100 ms from screen to action.
1a. **Spike for A.** Connect a Python client from the laptop to the existing browser stream with a ticket minted by hand. Measure the delay on Jio, Airtel and office Wi-Fi.
2. Add the `bot` quality to `scrcpy-protocol.mjs`. Raise `RUNNER_VERSION` in `phone/runner/contracts.mjs`.
3. Add the agent ticket kind: `phone/runner/direct-ticket.mjs` and `lib/phone/direct-ticket.ts`, with tests.
4. Add the route `app/v1/phones/[id]/stream-ticket/route.ts` and its handler in `lib/phone/phone-agent-api.ts`. Wire it in `lib/api.ts`.
5. Add a small client: `emuly stream <phone> --frames` in `bin/emuly.mjs`, and a Python example in `content/skills/emuly-playbook/references/tasks/live-feed.md`. Raise `AGENT_RUNBOOK_VERSION`.
6. Optional: option C (decoded frames from the runner) as a hub viewer, built on `grid.mjs` `runFfmpeg`.
7. Separate track: the `-gpu guest` speed test, before any change to `phone/scripts/boot.sh`.

## 9. Tests

- Unit tests:
  - Agent ticket: signing, expiry, the one-time nonce, and that the wrong label fails.
  - Route: 401 with no key, 404 for the phone of another user, 409 when the phone is not ready.
- Runner test: a fake viewer gets the config packet, then a keyframe first, then deltas. A slow viewer drops to the next keyframe.
- End-to-end on a test account:
  - Delay probe: the runner draws a timestamp overlay with `screenrecord --bugreport`, or a test app shows the clock. The client compares it with the local time. Record p50 and p95.
  - Input probe: a tap on a test app that changes the screen color. Measure the time from the tap to the changed frame.
  - Soak: 30 min of feed with a browser viewer at the same time. Check the CPU and RAM in the codespace (host load and qemu RSS).
- Game test: Subway Surfers with a simple lane bot for 3 runs. Record the run with the recording route.

## 10. Risks and open points

- Emulator CPU: there are 4 cores in total. Software H.264 encode at 720p30 costs CPU, and the game costs more. Measure it at 30 fps and at 60 fps.
- The `-gpu swiftshader` crash in 3D games is a bug in Google's emulator. Report it to Google. `-gpu guest` works around it, but it is not tested for speed yet.
- The GitHub port forward adds RTT (India to the codespace region). Bots that must react fast should run in the same region or in the codespace itself.
- Networks that block `*.app.github.dev` (some ISPs block GitHub domains): the relay fallback covers them. The relay has a 300 s limit, so the client must reconnect smoothly.
- Open: scope of A (the `/v1` route and the CLI only, or the playbook guide too). The user reviews the rest of the plan.

## Sources

- scrcpy protocol: https://github.com/Genymobile/scrcpy/blob/master/doc/develop.md
- scrcpy control messages: `server/src/main/java/com/genymobile/scrcpy/control/ControlMessageReader.java`
- screenrecord limits: https://android.googlesource.com/platform/frameworks/av/+/main/cmds/screenrecord/screenrecord.cpp
- scrcpy latency: https://blog.rom1v.com/2018/03/introducing-scrcpy/
- ws-scrcpy (WebSocket + WebCodecs): https://github.com/NetrisTV/ws-scrcpy
- minitouch: https://github.com/openstf/minitouch
- Delay from a browser player buffer: https://dev.to/joduchan/we-switched-simulator-streaming-to-h264-and-it-felt-worse-heres-how-we-fixed-the-latency-pk9
- `adb input` cost: https://hackernoon.com/i-built-a-100x-faster-android-automation-tool-because-ai-agents-deserve-better

## 11. What was built (8 Dec 2026)

- Runner (`RUNNER_VERSION` 77, capability `agentStream`): the `bot` quality, the agent ticket (`verifyAgentTicket`, label `emuly-agent-ticket-v1`), `GET /agent` on port 8791 with a 30 min limit (close code 4002), and read-only viewers (`control: false`) in the hub. The hub now parses each message as JSON before it looks for an ack, because Python sends `{"type": "ack"}` with spaces.
- Server: `POST /v1/phones/{id}/stream-ticket` (`lib/phone/agent-stream-api.ts`) and the agent relay `GET /v1/phones/{id}/stream`. The browser relay and the agent relay share `lib/phone/stream-relay.ts`.
- Client: `emuly stream <phone>` (raw H.264 on stdout) and the Python example in the skill.
- Live test on phone-cosmic-lynx, from the laptop over the direct port: first frame 1.2 s after the ticket; ping round trip 54 to 58 ms; a swipe or key to a large screen change took 550 to 1290 ms (this includes the Android animation). A read-only feed closed on a key press.
- Not tested live yet: the agent relay and `emuly stream`. Both need an agent key for the local server.
