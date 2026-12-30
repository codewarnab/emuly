# Live phone results on `main` (phase 1)

Commit `a41d3f9`, runner version 124. 30 December 2026, 06:14 to 07:13 UTC. One new phone (4 cores, 720x1440), test account, own server on port 4351 (development server, self-host mode).
**Phone minutes used: 58 of 300.** The phone is off, and GitHub says `Shutdown`. `git status` of the checkout is clean.
Names are neutral (`phone-A`). Raw results: `main/raw/`. Pictures: `main/shots/`, `main/touch/`.

## Repeat

One command runs all cases. It makes no new phone when `.private/phones.json` has one, keeps finished cases, undoes its temporary edits and stops the phone.

```powershell
node <code>/emuly-i126-evidence/live/scripts/run.mjs --label <name> --repo <checkout> --db-from main
```

- `--guard-only`: server, account, browser and edits, with no phone. `--only <text>`: some cases. `--round <n>`: times only. `--keep`: do not stop the phone.
- Tables: `node scripts/matrix.mjs main` and `node scripts/cache.mjs main`.
- Temporary edits in the checkout: one log line where each capability cache asks `/health`, one count line in `boot.sh` and `stop.sh`, and the `capabilities` list. The script proves the running code: `scripts` in `/health` must equal the hash of the files in the checkout.
- APKs, F-Droid (open source): `de.baumann.browser_100` (2.9 MB, small), `org.schabi.newpipe_1017` (17 MB), `com.termux_1002` (113.9 MB, "large"), each at `https://f-droid.org/repo/<name>.apk`. SHA-256 starts: `9c467eb4`, `57622843`, `e6265a57`. The small one installs by link and by upload.

## #127 Replies, counts, times

52 replies on a ready phone and 7 on a stopped one are saved from `127.0.0.1:8790` (`1-probe-ready.json`, again in `6-probe-settled.json`; stopped phone in `2-probe-pair.json`). Two rounds gave the same status, type and body, except for two pictures (see "Noise").

| Case | Result |
|---|---|
| Bad number (text, negative, over 10000, fraction, missing) | 400 `bad number`, `errorCode: runner_error` |
| Wrong key, no key, on all 8 routes | 401 `unauthorized` |
| `/adb` two at once | second 409 `Another adb command is running`, `ran: false`; first 200 |
| `busy.work` before, during, after an `/adb` | 0, 2, 0 |
| `/adb` over its time / output over 5 MB / exit 3 | 504 `ran: unknown` / 413 `ran: true` / 200 with `exit_code: 3` |
| `/adb` bad or refused arguments | 500 `Phone operation failed.` |
| `/tap`, `/swipe`, `/key`, `/text` on a stopped phone | 500, **`errorCode: 1` (a number)**. `/screenshot`: 500, `errorCode: 255`. `/adb`: 409 |
| Two boots at once | both `booted: true` in 33 s, `boot.sh` ran **1** time |
| Two stops at once | both `stopped: true` in 2.4 s, `stop.sh` ran **1** time |
| Stop again within 60 s | same result in 1 ms, `stop.sh` ran 0 times |

| Time | p50 | p95 | Note |
|---|---|---|---|
| 50 taps, new boot | 97.6 ms | 342.7 ms | one tap 6,970 ms |
| 50 taps, settled | 88.7 ms | 412.3 ms | one tap 6,949 ms |
| 20 screenshots, new boot | 1,014 ms | 1,517 ms | 1.1 s between |
| 20 screenshots, settled | 267 ms | 623 ms | |
| Boot, all 3 | 33.1, 31.7, 32.3 s | | stops: 1.4, 1.1, 2.2 s |

**Noise.** In the first round the phone had just booted. `?scale=0.5` and `?format=webp` then gave the full PNG, the fallback in `grid.mjs`. On the settled phone they gave 360x720 and WebP. Compare the branch with the settled round.

## #128 Seven cases on a real phone

| Case | Real phone |
|---|---|
| Ready when stopped | `booted: false` |
| Ready when booted | `booted: true` |
| Two boots at once | one `boot.sh`, both callers get the result |
| Stop twice | one `stop.sh`, same result |
| Two screenshots within 1 s | same picture, second in 2 ms. Two at the same time also share one |
| Screenshot after a tap | new picture, 1,113 ms |
| Viewer leaves while it holds a touch | Android gets the release: `P:` goes from 1 to 0, and the next tap works. Same for a clean close and a lost connection |

**Q4, extra case: the scrcpy session dies first. Android does NOT get the release.** `P:` stays at 1, `dumpsys input` still shows the finger, and the next tap does not work: Android draws one drag from the held point (`touch/session-dies-3-after.png`, `-4-next-tap.png`). One try. It is on `main` today.

## #129 Health

| State | `booted` | `busy.work` | Other |
|---|---|---|---|
| Stopped | false | 1 (the finished stop is kept for 60 s) | |
| Booting | false | 3 to 4 | |
| Ready | true | 0 | |
| Gone (qemu killed) | false | 0 | |
| After a failed boot | false | 0 | `/boot` gave 500 `errorCode: 1` after 9.4 s |

- Nothing in the reply tells a failed boot, a dead emulator and a stopped phone apart. Full replies: `2-probe-pair.json`, `2-probe-failures.json`, `1-probe-ready.json`. The key fingerprint is removed.
- A boot after the failed one worked in 32 s.
- **1 adb call for each request** (`getprop sys.boot_completed`), 10 of 10, and 0 in 10 s with no request.
- 50 calls, settled: p50 15.8 ms, p95 17.4 ms. New boot: 115 and 257 ms. Stopped, 20 calls: 4.4 and 5.6 ms.

## #130 `/health` asks from the capability caches

| Case | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| 20 app lists, runner without `fileFetch` | 20 | 20 | 20 |
| 20 stream tickets, same runner | 20 | 20 | 20 |
| 113.9 MB upload, 28 chunks, same runner | 38 | 36 | 37 |
| 20 app lists, current runner | 0 | 0 | 0 |
| Seconds until file fetch works, from the update call | 8.5 | 8.3 | 8.8 |
| The same, from the `ready` answer | 0.8 | 0.7 | 1.2 |

- "0" for the current runner: the answer was already kept. The first call after an update costs 1.
- The upload count includes retried chunks (3, 1 and 2) and the status reads.
- The 3 runs came one after the other on `main`. The order was not alternated with the branch.

## #131 Matrix

| Action | Current | No `apkUpload` | No `fileFetch` | No `appReset` |
|---|---|---|---|---|
| App list | works | **503** | works | works |
| Open | works | **503** | works | works |
| Open, `restart` | works | **503** | works | 503, 0 requests to the phone |
| Open, `clear_data` | works | **503** | works | 503, 0 requests to the phone |
| Link install | installed | **503** | installed | installed |
| Upload | installed | 503 | installed | installed |
| File fetch | done | **503** | 503 | done |
| CLI, 2.9 MB (adb route) | installed | installed | installed | installed |
| CLI, 17 MB (Apps route) | installed | refused, says "update" | installed | installed |

Every 503 is `runner_update_required`. The CLI has no command for list, open or file fetch.
Dashboard without `apkUpload`: every install control is off, and a person sees the API text (`POST /v1/phones/.../apps/update`) two times. Without `appReset` the panel looks the same as the current one. 32 pictures: phone page and Apps panel, 4 runners, 375 and 1280 px, light and dark.

## #132 Old reply and agent trial

- `main/132-old-reply-upload.json`: status 503, 1,082 bytes with the real phone id. This copy has only the id replaced. The exact bytes are in `.private/`.
- **Q1:** `apps/update` answers `ready`, and the same upload is refused again with the same text.
- **An old runner (version 100, no `apkUpload`)** gets the same code as a current one without the feature. After the update the upload worked.

| Agent (old reply) | Server calls | `apps/update` | Loop | Installed, checked on the phone | Time | Tokens |
|---|---|---|---|---|---|---|
| 1 | 5 | 1 | no | yes | 30 s | 66,847 |
| 2 | 9 | 1 | no | yes | 37 s | 64,443 |
| 3 | 10 | 1 | no | yes | 47 s | 70,889 |
| 4 | 9 | 1 | no | yes | 59 s | 69,659 |
| 5 | 5 | 1 | no | yes | 41 s | 69,156 |

All 5 used `/adb` in the end, and 4 of them first tried the Apps API again after the update. Model `sonnet`. The prompt is the issue's text. I added the working folder, the key file, "use only this server and this key", a 10-minute limit and one closing line, because the user's own key and CLI are on this computer.

## #126 Integration, current runner

| Check | Result |
|---|---|
| Boot | ready 181 s after the create; later starts 142 and 151 s |
| Tap, screenshot, one APK upload | 200; PNG; installed |
| Live stream | first packet after 870 ms, 23 video packets |
| Stop | GitHub says Shutdown after 48 to 58 s |
| `/health` for one large upload (28 chunks) | 0 |
| `/health` for 20 actions (10 taps, 10 opens) | 0 |
| Another user's key, 12 routes | 404 each, 0 requests to the phone, no ticket |
| No key, unknown key, 12 routes (hosted mode) | 401 each, 0 requests, no ticket |
| Read-only feed sends the home key | the phone closes it after 1.1 s, Settings stays in front (2 of 2). With control, the launcher comes (2 of 2) |

In self-host mode an unknown key, or no key, acts as the local GitHub account. That is by design (`lib/auth/agent-user.ts`), so I tested these two in hosted mode.

## Found besides

1. **8 of 125 relay chunks got no answer for 90 s** (server to the phone's port 8791), then the retry worked at once. The 28 chunks to the current runner had none. 7 of the 8 came just after a `/health` request, but so did 86 good chunks. Cause not known.
2. On Windows, an unknown CLI command ends with exit code 3221226505 (a crash code), not 1.

## Mistakes of mine, corrected

- My first test keys had a wrong hash. In self-host mode they then acted as the owner. "Another user" got 200, and its `/stop` stopped the phone. This was not an owner bypass. The wrong result is in `main/invalid/`, and the case ran again. `4-matrix-current` and `7-integration` also ran with that key as the owner, with agent rights but no key id.
- My first read-only check could not see the app in front. It ran again with a better check.
- 4 pictures showed the phone name. They were taken again.

## Not done

- `pnpm verify:phone`. My integration case covers its main steps, but not a recording or links.
- 20 dashboard app lists on the runner without `apkUpload` were asked for later. The matrix shows 1 `/health` for each call, 7 of 7. The exact count comes with phase 2.
- Times that alternate with the branch: phase 2.
- A Google Play phone, a second phone, a phone on another network, a screen reader.
