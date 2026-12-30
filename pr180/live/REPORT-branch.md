# Live phone results on the branch (phase 2)

Final. All planned phone cases ran. "Not done" lists what is outside of this test.

| | Commit | Runner | Used for |
|---|---|---|---|
| `main` | `a41d3f9` | 124 | both phases (`REPORT-main.md`) |
| Branch, first session | `7100f04b` | 124, hash `9b22bb9f1300377f` | "Compared" and "Only on the branch" |
| Branch, last session | `7bb5f212` | 125, hash `a6aa7260be56728d` | "Last session" |

The branch has one newer commit, `8f19810b`. It changes 2 lines in `lib/phone/runner-capabilities.ts` and adds a test. It has no runner change, and **I did not run it on a phone.**

The same phone, scripts and APKs on both sides. Phone minutes: **194 of 300**, one phone. About 25 of them were lost, when my session stopped at a usage limit and the phone waited.
The phone is `Shutdown` on GitHub, both checkouts are clean, and nothing was deleted.

## Last session (`7bb5f212` against `main`)

### The CLI install stall: both sides have it

Each round has 4 CLI installs of 2.9 MB (`POST /adb`), each one just after a runner restart. Order of the rounds: branch 1, `main` 1, `main` 2, branch 2, branch 3, `main` 3. Before `main` 3 my phone was off for 5 minutes, because another codespace was on. The user then allowed the rest.

| | `main` | Branch |
|---|---|---|
| Round 1 | 12.2, 5.1, 10.1 s, **stall** | 12.6, 7.5, 6.5, 6.8 s |
| Round 2 | 18.4, 20.8, 16.8 s, **stall** | 7.2, 4.6, 8.1, 7.4 s |
| Round 3 | 22.8, 15.5, 6.9, 8.1 s | 7.8, 7.0, 6.7, 7.1 s |
| Stalls in this session | **2 of 12** | **0 of 12** |
| All `/adb` installs of both phases on the direct path | 2 of 21 | 3 of 20 (3 of 5 on `7100f04b`, 0 of 15 on `7bb5f212`) |

Where the two stalls on `main` stopped (`main/raw/A-round-1.json`, `A-round-2.json`, install 4 of each):
- The CLI gave up after 120.1 s. The server got no answer from port 8791.
- A watcher in the codespace looked once a second for more than 120 s. It saw no open connection and 0 bytes on port 8791, no APK file, `busy.work` 0 and no `adb install`.
- Later the runner logged `direct: call refused (expired)`. The log line has no time. It fits a request that came after its ticket ended.

So the request was held before it came to the runner, on the path that both sides share (this computer, GitHub's port proxy, the tunnel). The logs do not show which of these parts held it. The three stalls on `7100f04b` have no watcher data, so I cannot prove that they stopped at the same place. Their server log has the same form.

### Times in alternating rounds

p50 / p95 in ms. The probe runs in the codespace, so the network is not in these times.

| Round | Taps (50) | Taps over 1 s | Screenshots (20) | `/health` (50) | Boots |
|---|---|---|---|---|---|
| Branch 1 | 105.3 / 1,671 | 5 | 222 / 620 | 14.2 / 16.4 | 33.4, 33.3, 33.0 s |
| `main` 1 | 105.4 / 1,005 | 3 | 215 / 478 | 13.4 / 14.7 | 32.8, 33.7, 32.1 s |
| `main` 2 | 118.7 / 600 | 2 | 552 / 781 | 13.5 / 16.0 | 33.0, 32.0, 33.5 s |
| Branch 2 | 111.1 / 1,175 | 3 | 235 / 673 | 14.0 / 15.4 | 32.8, 33.0, 32.1 s |
| Branch 3 | 126.2 / 962 | 2 | 207 / 393 | 15.2 / 18.7 | 33.9, 32.8, 33.0 s |
| `main` 3 | 44.4 / 363 | 0 | 573 / 766 | 14.0 / 16.6 | 36.4, 33.2, 33.0 s |
| **`main`, all** | **95.0 / 697** (150) | **5 of 150** | 552 / 766 | 13.7 / 16.0 | mean 33.3 s |
| **Branch, all** | **117.4 / 1,175** (150) | **10 of 150** | 228 / 620 | 14.4 / 17.1 | mean 33.0 s |

Slow taps, number in the round, start time (UTC) and duration:
- `main` 1: #4 at 10:12:20, 1,096 ms, #35 at 10:12:27, 2,674 ms, #50 at 10:12:31, 1,005 ms
- Branch 1: #4 +0.3 s after the first tap, 1,043 ms, #27 +4.5 s after the first tap, 1,671 ms, #38 +7.4 s after the first tap, 1,070 ms, #40 +8.6 s after the first tap, 1,730 ms, #41 +10.3 s after the first tap, 5,902 ms
- `main` 2: #17 at 10:19:33, 2,086 ms, #27 at 10:19:37, 1,865 ms
- Branch 2: #3 at 10:24:53, 1,175 ms, #25 at 10:24:57, 1,663 ms, #34 at 10:25:00, 2,319 ms
- `main` 3: none
- Branch 3: #16 at 10:29:42, 1,607 ms, #23 at 10:29:45, 1,650 ms

Slow taps are 3.3 % on `main` and 6.7 % on the branch (Fisher test, two-sided: p = 0.29). **So this sample shows no proved difference, and it does not exclude a small one.**
- `main` 3 is less comparable. It ran after a new start of the codespace, and its taps were much faster (p50 44 ms against 105 to 126 ms in all other rounds). It moves the `main` numbers down. Rounds 1 and 2 alone give 5 of 100 on `main` and 8 of 100 on the branch.
- Screenshots point the other way: the branch is faster. Boots and `/health` are about the same.
- All raw tap times are in `raw/A-round-<n>.json` (`timing.tap.all`, with the clock times in `timing.tap.at` from `main` 1 on).

### Agent trial (#132-A5)

5 agents with the old reply (`main`) and 5 with the new reply (branch). The same model, the prompt text of the issue, phone, APK and link. The app was removed after each trial.

| | Old reply | New reply |
|---|---|---|
| Size of the reply | 503, 1,082 bytes | 422, 871 bytes |
| App installed | 5 of 5 | 5 of 5 |
| Requests | 5, 9, 10, 9, 5 | 8, 7, 8, 8, 9 |
| Runner updates that did not help | 1 in each | 0 |
| How it was installed | all by `/adb` | all by the link in the reply |
| Tokens | 66,847 / 64,443 / 70,889 / 69,659 / 69,156 | 63,303 / 63,279 / 66,586 / 75,557 / 62,626 |
| Time of the agent | 30, 37, 47, 59, 41 s | 27, 24, 23, 25, 26 s |

- Each prompt also had a short wrapper text: the work folder and the file with the key.
- Each new reply had its own install key. A used key would return the old install.
- **Do not read the times as a pure effect of the reply.** The old trials used the direct path. The new trials ran while DNS refused the phone's address, so the server used its second path. I did not repeat them, because only 10 agents were allowed.

### Cases that were open

| Case | Result |
|---|---|
| Start on the new version | version 124 at 09:40:43, no answer at 09:40:44, version 125 at 09:40:57 |
| `/health` on 125 | `device: {state: ready}`, `configuration: {play_store: false, api_level: 36}`, 28 capabilities |
| Agent upload: current runner, no `fileFetch`, no `appReset` | installed in 8.3, 7.4 and 15.3 s |
| CLI install on the same three | installed in 4.2, 3.9 and 5.9 s |
| Old runner (version 100, no `apkUpload`) | upload 503 `runner_update_required` with the update as `fix`. List and link install work. The update gives `ready` in 9.0 s. **The upload after it is installed** |
| New runner (125) with the `main` server | phone, list, tap, screenshot, link install, upload, file fetch, restart and stream work |
| 20 dashboard lists without `apkUpload` on `main` | 20 `/health` asks, 20 times 503 (branch: 1 ask) |
| Panel, runner does not answer | after 7.5 s: "Emuly could not check what this phone supports, so nothing was done. Try again in a few seconds." 4 pictures in `final/shots/` |
| Hosted mode, 12 routes, no phone needed (`hosted/raw/`) | another user 404, unknown key 401, no key 401, 0 requests to a phone. My own key got 200 for the phone |

### The DNS fault in this session

The name server of the Wi-Fi refused `app.github.dev`. The first failed request is at 09:40:56 UTC, and the last check that failed is at 09:53:57. I did not measure when it ended. The server then used the GitHub port bridge, and the CLI installs failed at once.
I added `scripts/dns.mjs`: only for that domain, and only in my test processes, it asks a public resolver. Both sides use it. No setting of the computer changed.
I repeated the matrix, the old runner, the new runner with the old server, the dashboard lists and round 1 of `main`. The first results are in `main/invalid/` and `final/invalid/`. An install that failed because of DNS is not in the stall counts.
Not repeated: the start on version 125 (read inside the codespace) and the 5 trials.
The earlier stalls are not DNS faults: they are timeouts of 90 to 300 s between good requests to the same address. A refused name fails in about 0.1 s, and no log shows one before 09:40.

## Compared (first session, `7100f04b`)

| Check | `main` | Branch |
|---|---|---|
| #127: 123 runner replies, two rounds, stopped and failed states | saved | **all the same** (without times, picture bytes, disk and idle values; `node scripts/compare.mjs main branch`) |
| `boot.sh` runs for two boots at once, `stop.sh` for two stops | 1, 1 | 1, 1 |
| Tap p50 / p95, settled | 88.7 / 412 ms | 105.1 / 310 ms |
| Tap p50 / p95, new boot | 97.6 / 343 ms | 77.7 / 330 ms |
| Screenshot p50 / p95, settled | 267 / 623 ms | 342 / 681 ms |
| Screenshot p50 / p95, new boot | 1,014 / 1,517 ms | 585 / 899 ms |
| Boots | 33.1, 31.7, 32.3 s | 33.0, 32.1, 32.1 s |
| `/health` p50 / p95, settled | 15.8 / 17.4 ms | 14.8 / 19.8 ms |
| adb calls for one `/health` | 1 | 1 |
| `/health` asks: 20 app lists, no `fileFetch` | 20, 20, 20 | 0, 1, 1 |
| 20 stream tickets, same runner | 20, 20, 20 | 0, 0, 0 |
| 113.9 MB upload, same runner | 38, 36, 37 | 0, 0, 1 |
| 20 app lists, current runner | 0, 0, 0 | 0, 0, 0 |
| 20 dashboard app lists, no `apkUpload` | 20 (last session) | **1** |
| Seconds until file fetch works after the update call | 8.5, 8.3, 8.8 | 8.4, 18.7, 12.3 |
| The same, after `ready` | 0.8, 0.7, 1.2 | 0.8, 0.7, 1.1 |
| Large upload and 20 actions, current runner | 0 and 0 | 1 and 0 |
| Another user, 12 routes | 404, 0 requests | 404, 0 requests |
| Read-only feed sends the home key | closed, no effect (2 of 2) | closed, no effect (2 of 2) |
| Tap, screenshot, small upload, live stream | work | work |

The times are one round for each side, not alternated, and they point in both directions. They show no clear slowdown, and nothing more. The longer update calls (18.7 and 12.3 s) are the `apps/update` step itself, which installs the runner.

### #129 `device` on a real phone

| State | `main` | Branch |
|---|---|---|
| Stopped | `booted: false` | also `device: stopped` |
| Booting | `booted: false` | `booting` |
| Ready | `booted: true` | `ready`, `configuration: {play_store: false, api_level: 36}` |
| Gone (qemu killed) | `booted: false` | `failed`, `android_not_answering` |
| After a failed boot | `booted: false` | `failed`, `emulator_exited` |
| After the next good boot | `booted: true` | `ready`, the reason is gone |

### #128

The seven cases match `main`. **Q4:** when the scrcpy session dies first, Android keeps the touch on both sides (one try each). The branch does not change this.

### #131 Matrix, API

| Action | No `apkUpload`: `main` / branch | No `fileFetch` | No `appReset` |
|---|---|---|---|
| App list, open | 503 / works | works / works | works / works |
| `restart`, `clear_data` | 503 / works | works / works | 503 / 422, no command to the phone |
| Link install | 503 / installed | installed / installed | installed / installed |
| Upload | 503 / 422 | installed / installed (last session) | installed / installed (last session) |
| File fetch | 503 / done | 503 / 422 | done / done |
| CLI, 17 MB | "update" / names the action and the link way | installed / installed | installed / installed |

## Only on the branch (first session, `7100f04b`)

| Case | Result |
|---|---|
| Upload refused, then its `fix` (link) | installed |
| Upload with `-g` refused, then its `fix` | installed, and all 9 runtime permissions are `granted=true` (without `-g`: all 9 false) |
| Link refused, then its `fix` (upload, direct chunk) | installed |
| `restart` refused, then `am force-stop` and open | new process, the data stays |
| `clear_data` refused, then `pm clear` and open | new process, the data is gone |
| `apkUpload` and `urlInstall` both missing | 422 for both, no suggestion |
| Old runner (version 100, no `apkUpload`) | upload: 503 `runner_update_required`. List and link install work. The rest is in "Last session" |
| Stopped phone, 8 routes | 409 `phone_not_ready`, 0 requests |
| Runner does not answer | 502 `connection_unavailable`, "Try again in a few seconds" |
| No `agentStream`: ticket, and the relay feed called directly | 422 for both. The feed is refused before the upgrade |
| CLI from `main` | The file `bin/emuly.mjs` is the same on both sides. Install (2.9 and 17 MB), links, recording, stream and update-runner work |
| Panel messages | 7 states, 375 and 1280 px, light and dark, in `branch/shots/`. Each refused control has its reason by `aria-describedby` |

## Not done

- `8f19810b` on a phone.
- `pnpm verify:phone`, a phone with Google Play, a second phone, a screen reader, and the hosted site.
- Which part of the shared path holds a stalled request.
- The 5 trials with the new reply on the direct path.

## Repeat

`bash scripts/session-4.sh` and `bash scripts/session-5.sh` run the last session, `node scripts/rounds.mjs` prints the rounds, `node scripts/compare.mjs main branch` compares the replies, and `node scripts/hosted.mjs --label hosted --repo <checkout> --db-from final` runs the key test.
