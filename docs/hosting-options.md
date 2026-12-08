# Hosting options: what costs money and where to move it (5 Dec 2026)

## 0. Production data (Turso diagnostics, read 5 Dec 2026)

Function time per route, last 7 days (`diagnostic_api`, sum of `samples × bucket_ms`, an upper estimate):

| Route | Calls | Hours |
|---|---|---|
| `POST /v1/phones/{id}/adb` | 18,322 | 10.2 |
| `GET /v1/phones/{id}/ui` | 6,066 | 7.8 |
| `GET /v1/phones/{id}` (waits for a state) | 1,478 | 6.1 |
| `PUT .../app-installs/{op}/content` (APK upload) | 788 | 1.8 |
| `GET /v1/phones/{id}/links` | 3,932 | 1.8 |
| screenshot, apps, proxy | ~6,400 | 2.8 |

Bytes through Vercel, 4–5 Dec only (`diagnostic_api_bytes` starts on 4 Dec):

| Route | GB |
|---|---|
| APK upload (`app-installs/.../content`) | 0.69 in |
| `POST /v1/phones/{id}/adb` | 0.07 in, 0.40 out |
| `GET /app/phones/{id}/screen.png` | 0.24 out |
| Video relay (`relay_video`, 71 sessions, 0.7 h) | 0.03 |
| Frames relay (`relay_frames`, 100 sessions, 0.1 h) | 0.01 |

**Result: the agent API costs the most, not the video relay.** Agents call `adb` and `ui` thousands of times. Each call holds a function while the codespace answers. APK uploads and `adb` output carry most of the bytes. Most viewers already connect straight to the codespace, so the relay is small.

So the Worker must take the agent proxy routes too: `adb`, `ui`, `screenshot`, `apps`, APK `content` upload and `screen.png`. Better still, let large uploads go straight to the runner with a signed ticket, so no proxy carries them.

## 1. The long-lived routes

These routes hold a function open for a long time:

| Route | What it does | Why it is costly |
|---|---|---|
| `app/(app)/app/phones/[id]/stream/route.ts` | Video WebSocket relay | 1 function per viewer, up to 300 s. Every video byte is Fast Origin Transfer |
| `app/(app)/app/phones/[id]/frames/route.ts` | Frames WebSocket | Same pattern |
| `app/v1/phones/[id]/links/relay/route.ts` | Links relay WebSocket | Same pattern, 280 s |
| `app/(app)/app/events/route.ts`, `app/v1/phones/[id]/app-events/route.ts` | Event streams | Function open while the user waits |

Fluid compute bills memory time while a function waits. A relay waits all the time. More users means more open relays, so cost grows with viewing time, not with requests.

## 2. Options

| Option | Fixes the cost? | Work | Verdict |
|---|---|---|---|
| **Convex rewrite** | No | Very high | Convex is a reactive database plus functions. It does not proxy binary WebSocket video. You still need a relay somewhere. You also replace Turso, auth and all of `lib/data/`. Big rewrite, small gain |
| **Cloudflare Worker (or Durable Object) for the relays only** | Yes, for the biggest part | Low to medium | Worker billing counts CPU time, not wait time. No egress fees. Your own TODO in `stream/route.ts` already says this |
| **VM for the relays only** (for example the OCI VM) | Yes | Medium | Flat price, no limits on duration. But you own uptime, TLS, scaling and patches. One region adds latency for far users |
| **Whole app on a VM** (`deploy/selfhost/`) | Yes | Medium | Cheapest at scale. Loses Vercel previews, CDN and zero-ops. Single point of failure |
| **Stay on Vercel, cut use** | Partly | Low | Shorter `maxDuration`, close idle viewers, send users direct to `*.app.github.dev` when the network allows |

## 3. Recommendation

1. Keep the Next.js app on Vercel. Do not rewrite to Convex.
2. Serve the hot agent routes (section 0) from a Cloudflare Worker on the same URLs. The Worker checks the key in Turso and calls runner port 8791. Start with `adb` and `ui`. Full plan: `docs/worker-relay-plan.md`. Check the stream ticket with a signed ticket (HMAC), so the Worker makes no Turso call.
3. Use the direct codespace URL as the default. Use the relay only as the fallback for blocked networks (for example Jio DNS).
4. Measure Vercel usage one week before and after. Move the event streams next only if they still cost a lot.
5. Keep the VM as the fallback if Cloudflare WebSocket limits or latency from India are bad.

## 4. Web check (5 Dec 2026)

| Platform | What the docs say |
|---|---|
| Vercel Fluid | Provisioned Memory from $0.0106/GB-hr, billed until the last request ends. Active CPU from $0.128/hr. Fast Origin Transfer from $0.06/GB. A relay pays memory for the full 300 s, and pays for every video byte |
| Cloudflare Worker | Billed on CPU time only, never on idle I/O wait. $0.02 per extra million CPU ms. Max 5 min CPU per call. Fits a pass-through relay |
| Cloudflare Durable Object | Avoid for the relay. An outbound WebSocket keeps it in memory and bills duration for up to 15 min |
| Convex | No outbound WebSocket from backend code (community request, not official docs). HTTP action concurrency 16 (Free) or 128 (Pro). It cannot be the relay |

Use a plain Worker, not a Durable Object.

## 5. Check before you start

- Test latency from an Indian Cloudflare edge to `*.app.github.dev`.
- Check whether the regional `bom1` rate is higher than the base rate.
- That the Worker never logs tickets or user IPs (product rule 1).
