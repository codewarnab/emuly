# Performance report, 22 December 2026

Branch: `codewarnab/performance-improvements-a651d1`, cut from `d2d5c68`. Nothing is pushed or deployed. Times are in IST.

## Summary

- **A phone wakes faster.** Android was ready after 69.5 s instead of 81.8 s (median, 6 runs each). The worst run fell from 106.1 s to 78.0 s. But one later wake took 114.2 s, and I do not know why.
- **The direct video port had a bug.** GitHub's host in the codespace did not learn about the port, so the socket hung. The old code opened 0 of 5 sockets after a wake. The new code opened 10 of 10, in 0.4 to 0.6 s. Production very likely has this bug now: 47% of its direct tries time out.
- **Agent calls after a pause** take about 0.38 s instead of 1.9 s, through the direct port (runner 100).
- **Agent calls 8 s apart** take 294 ms on average instead of 553 ms (50 calls each). The median does not improve.
- **A UI read** on a phone with a running video takes about 54 ms in the runner instead of 673 ms.
- **Not tested: the Emuly app itself with a real phone.** It needs a GitHub sign-in with the test account, and nobody signed in. The numbers come from the server's own functions, run from a laptop against real codespaces.
- Several ideas gave no gain, so they are not in the branch. The list with numbers: [performance-tried.md](../performance-tried.md).

## How I measured

- **Production** (read only): `SELECT` queries on the diagnostics tables with the Turso CLI, 14 to 21 Dec 2026. The rows hold no user, phone or address. No index, migration or write was made.
- **Real codespaces**: six new ones in all on the test account, `standardLinux32gb` (4 cores, 16 GB), region CentralIndia, `main` prebuild, generic 720x1440 phone. The five older phones on the account were not touched.
- **Cold wake**: stop, wait for `Shutdown`, start. Then the server's own functions (`openCodespacePort`, `codespaceExec`) run from a laptop in India. Time zero is the start request. The end is `sys.boot_completed`.
- **Same conditions**: each codespace ran both flows (old then new, or new then old), so a fast or slow machine cannot decide the result.
- Tables give the median, the worst run and the run count.

## Baseline from production

| Step | Median | p90 | Count |
|---|---|---|---|
| Wake: start request to Android ready | 88.1 s | 112.8 s | 706 |
| New phone: create request to Android ready | 156.4 s | 178.9 s | 194 |
| Wake: codespace seen as available | 13.2 s | 18.2 s | 679 |
| Wake: setup check | 33.6 s | 48.2 s | 669 |
| Wakes that skipped SSH setup | 0 of 713 | | |
| New server connection to a phone (`forwarded_probe`) | 2.0 s | 2.8 s | 7,345 |
| First video frame, direct path worked (19 to 21 Dec) | 3.5 s | 7.8 s | 642 |
| First video frame, no direct path (19 to 21 Dec) | 5.7 s | 10.0 s | 1,103 |
| Direct video tries that timed out after 3 s | 1,140 of 2,439 (47%) | | |
| One database read from Vercel (`credential_lookup`) | about 6 ms | 14 ms | 9,428 |

The 5.7 s does not include the lost 3 s: the timer starts again when the browser falls back.

### Network trips

| Path | Trips | What costs the time |
|---|---|---|
| Agent call (tap, screenshot, UI read) | 3 database reads (key, user, phone), 1 call to the codespace, 1 database write | Database: about 30 ms in all. A new connection: 2 s. A repeat call: about 0.2 s |
| Stream ticket | 1 session read, 1 phone read; the first after a boot adds 2 GitHub or tunnel calls | The direct socket |
| Wake | 1 GitHub start, polls until available, setup check, then `/boot` | 20 s of checks that could not succeed, then about 8 s of SSH |
| Dashboard load | Session read, then parallel reads | Nothing large. Earlier work already fixed it |
| Scheduler | 1 small read every 5 s when nothing changes | Leases: 52% of the row writes in the top queries |

## Ranked plan

| # | Problem | Evidence | Expected gain | Effort | Risk | Result |
|---|---|---|---|---|---|---|
| 1 | The autostart after a wake never leaves a runner, and the server cannot see one | 0 of 713 wakes skipped SSH; `setup.log` missing after a wake | 20 s or more of each wake | M | Medium | Built |
| 2 | GitHub's session cookie works for 30 s only, so each longer pause costs a token check of about 1.4 s | Cookie accepted until 29 s, then refused 54 of 54 times | About 1.5 s for one call in each 30 s | S | Low | Built |
| 2b | An unused connection closes after 2 min | 3,337 of 7,694 repeat probes come from it | Expected 2 s | S | Low | Reverted: no measured gain |
| 3 | The codespace does not see the published video port | 47% of direct tries time out; old code 0 of 5 | Direct video instead of the relay | S | Low | Built |
| 3b | The video fallback waits for 3 s | Same timeouts | Up to 1.8 s for those views | M | Medium | Built |
| 4 | UI reads wait 0.5 s for a still screen and restart the reader after 15 s | `/v1` UI reads: most take 1 to 4 s | 0.4 to 0.9 s | S | Low | Built |
| 5 | The server sees "available" late | Ready at about 10 s, seen at 13.2 s | 1 to 3 s of each wake | S | Low | Built |
| 6 | agent-device commands check the GitHub token each time | Most of about 240 calls a week take 1 to 2 s | about 1 s for each command | S | Low | Built |

## Results

### 1. Wake (`6d28855`)

Cause: GitHub ends the start command's processes as soon as `autostart.sh` exits, and the setup job was still among them. GitHub also forgets port 8790 at a stop, so the server's check through the port forward got 404. Every wake waited 20 s and then used SSH.

Change: `launch-setup.sh` waits until the job has its own session. On a wake the runner starts first, and `setup.sh` runs after Android is up. The server asks the runner through the private bridge it already had. `boot.sh` has a lock, so two boot calls cannot start two emulators.

| From the start request | Old: A | Old: B | New: A | New: B | Old median | New median |
|---|---|---|---|---|---|---|
| Runner answers (s) | 51.6, 43.2, 43.5 | 62.8, 46.7, 43.0 | 26.2, 15.0, 14.4 | 28.2, 20.0, 18.3 | 45.1 | 19.2 |
| Android ready (s) | 101.9, 79.0, 79.8 | 106.1, 83.7, 78.7 | 77.9, 70.1, 66.6 | 78.0, 68.9, 67.5 | 81.8 | 69.5 |

The first run after each change of files is the slowest in every series. One more wake, before the lock fix below, took 71.9 s.

**With the app's `/boot` call.** The runs above did not call `/boot`, but the app does. So I added the call and repeated the wakes. That found a bug in my first version: on both codespaces a second emulator started and died, because the lock ended after 10 s. The lock now holds until the emulator really runs. These are the wakes with the fix:

| Codespace | Android ready (s) | Emulators running |
|---|---|---|
| A | 114.2, 69.0, 67.1, 71.4 | 1 each time |
| B | 70.2, 69.6, 68.1, 68.3, 71.1 | 1 each time |

- The median is 69.6 s (9 runs), and `/boot` answered 200 each time. The runner answered after 16.8 s (median).
- **One wake took 114.2 s.** It was the first complete wake on A after the laptop had slept for more than two hours. The cause is not known. The five wakes on B and the next three on A were normal.
- A tenth wake has no time, because the test script lost its connection. That codespace also ran one emulator.
- I did not measure the old flow with this extra call. The first table is the fair comparison of old and new.

### 2. Direct video port (`ee4bc4e`)

| Socket opened after a publish | Result |
|---|---|
| Old code, after an old-flow wake (A) | 0 of 5, in about 65 s |
| Old code, after a new-flow wake (A) | 0 of 8, in about 2 min |
| Old code, then one refresh of the port list (B) | 0 of 5 before, 6 of 6 after |
| New code, after a new-flow wake (B) | 10 of 10: median 448 ms, worst 561 ms |

First keyframe with the new code: median 545 ms. The first viewer after a boot got it after 6.8 s, because the video encoder starts then. The publish takes 3.6 s instead of 1.9 s. It runs while Android boots, so a viewer does not wait for it. Without that warm-up, a ticket waits at most 2.5 s, as before, and uses the relay.

**Take this commit together with the wake commit.**

### 3. Earlier video fallback (`edd82cf`)

The relay starts 1.2 s after a direct socket that is still opening, not after 3 s. The relay plays while direct keeps trying. The existing handoff switches to direct once playback is smooth. With a fake clock, the relay starts at 1.2 s instead of 3.0 s. **There is no real browser timing.** With the port fix, direct opens in about 0.5 s, so this helps fewer views. It is still useful for networks that block the port slowly.

### 4. Agent calls

| Case | Old | New | Runs each |
|---|---|---|---|
| 8 s between calls: mean | 553 ms | 294 ms | 50 |
| 8 s between calls: median of the three series | 164, 331, 271 ms | 292, 225, 324 ms | 50 |
| 8 s between calls: worst | 1,992 ms | 1,271 ms | 50 |
| 45 s between calls: median | 1,936 ms | 1,902 ms | 6 |

`216bac9` renews the cookie in the background, so an active agent rarely waits for the token check. It costs at most one extra small request each 10 s for a phone in use. A call after a pause of more than 30 s is not faster with this commit. The direct port (section 7) solves that.

`4da383c` lets agent-device commands use the same cookie. Real calls took 61 to 210 ms (8 calls). There is no old measurement on the same phone; production shows 1 to 2 s for most of them.

**Reverted:** `32299ba` kept an unused connection for 15 min. My first test paused only 3 s and showed 1,712 ms against 179 ms. That was misleading, because the cookie was still valid. With a real pause there is no gain, so `b9ba5bd` takes it out.

### 5. UI reads (`220239a`, runner 99)

| Runner time for one read | Runner 98 (A) | Runner 99 (B) |
|---|---|---|
| No viewer, 2 s pause | 622, 624, 680 ms | 71, 636, 697 ms |
| No viewer, 18 s pause | 784, 788, 821 ms | 86, 600, 605 ms |
| Video running, 3 s pause | 640, 673, 694 ms | 43, 54, 133 ms |

Only 3 runs each, and on two codespaces. The 71 and 86 ms values probably come from a video session that was still open after an earlier test. After each of 24 screen changes, the read showed the new screen.

### 6. Start state (`89054c7`)

The server asks GitHub every 2 s in the first minute, not every 5 s. The gain is calculated, not measured: codespaces were available at about 11.8 s, and production saw it at 13.2 s.

### 7. Agent calls through the direct port (`bc59667`, runner 100)

GitHub checks the owner's token on each new visit to the private port. The server now sends its calls to the public port 8791, with a signed ticket for exactly one request: method, path, headers and body. The ticket works once, for 15 s. Only the Emuly server holds it, so login, access removal and event records stay the same. If the direct port is closed, the call uses the private port as before.

| Call | Private port | Direct port | Runs each |
|---|---|---|---|
| After a pause of 35 s: median (worst) | 1.93 s (2.53 s) | 0.38 s (1.90 s) | 6 |
| First call of a new process: median (worst) | 2.38 s (3.07 s) | 1.31 s (3.03 s) | 8 |
| Warm connection: median | 112 ms | 118 ms | 49 |

On the real phone: UI read, screenshots, adb, push and pull of a 3 MB file, home key, app list, network, recording and agent-device all work. Seven kinds of bad ticket (reused, for another request, body or phone, or with a wrong key) got 404 on the live port. Unit tests cover 16 bad cases.

**For your decision before a merge:** the public port now also accepts adb, screenshot and tap requests that carry a valid ticket. `/boot`, `/stop`, the laptop proxy and system settings stay private. `EMULY_DIRECT_CALLS=off` turns the new path off. It is on only where the direct stream is on.

### 8. Boot of a new phone: no improvement found

Android waits for the disk. A codespace disk is a network image: just after a start it gives about 6 to 35 MB/s, and one boot reads about 1.2 GB. With all files in memory, Android boots in about 31 s. Early reading, a new read order, more reads at once, larger memory pages and a compressed image gave no gain. They are not in the branch.

## Tests

| Check | Result |
|---|---|
| `pnpm lint` | Pass, warnings only |
| `pnpm test` | 1,037 pass, 0 fail, 10 skipped (baseline: 1,014 pass, 10 skipped) |
| `pnpm build` | Pass |
| `pnpm verify:push` | 23 of 23 pass |
| `verify:ui` | 19 of 19 pass. Playwright's own browser is missing on the laptop, so I used the installed Chrome |
| `shellcheck`, same settings as CI | Clean |
| Real phone, final code: UI read, screenshot (full and half), adb, home key, app list, network, recording, agent-device, video | 11 of 11 pass |

All results are from the final code, except the real phone checks. Those ran on runner 100, and after that only comments changed.

Failures on the way: my first emulator lock was too short (see the wake section). A unit test used a fixed cache number and needed an update. One function check failed because my request had no host name.

**Not tested:** the dashboard, phone create, start and stop through the Emuly app; app install; a real browser on the direct port; Google Play phones; TalkBack; other regions; Vercel; the Linux cloud sandbox (it needs a pushed branch). The measurements ran from a laptop in India, not from Vercel.

## Database and usage

- The test account has used 21.4 h of 4-core time this month (17.0 h before my tests). GitHub can add the last hours later. I deleted my six test codespaces. The five older phones remain.
- This month's counters show 52.7 M rows read, 2.35 M rows written and 145 MB stored. I could not read the plan limits: the CLI looked for another organization.
- Database reads from Vercel are fast (about 6 ms), so fewer reads would save little time.
- Leases make 52% of the row writes in the top queries (144,583 of 277,790).
- `events` has about 130,000 rows and grows with each agent call. Nothing trims it for live phones.
- 5,912 diagnostic writes were lost on 21 Dec, all with class `busy`. So the production counts here are too low.
- `PRAGMA foreign_keys` is 1 on the connection that I used.

## Commits

Oldest first. Hashes of earlier status messages changed when I folded small fixes into their commits. A trial merge on `d2d5c68` showed no conflict for each row.

| Commit | Topic | Gain | Risk | Cherry-pick alone |
|---|---|---|---|---|
| `edd82cf` | Earlier video fallback | Up to 1.8 s when direct is slow; not measured live | Medium: more relay tickets | Yes |
| `89054c7` | Faster start watch | 1 to 2 s of a wake, calculated | Low: about 6 GitHub calls for each wake | Yes |
| `220239a` | UI reads, runner 99 | 0.2 to 0.6 s for each read | Low | Yes |
| `32299ba`, `4da383c`, `216bac9`, `b9ba5bd` | Phone link | Mean agent call 553 to 294 ms | Low | Take all four, in this order |
| `ee4bc4e` | Direct video port | Direct video works after a wake | Low | Yes. **Best value for its size** |
| `6d28855` | Wake | 12 s median. Worst run: 106.1 to 78.0 s, but see the 114.2 s wake | Medium: changes the boot order | Take it with `ee4bc4e` |
| `bc59667` | Agent calls through the direct port, runner 100 | 1.9 s to 0.38 s after a pause | Medium: the public port accepts more kinds of request | No: take it after the phone link and UI read commits |
| `cfce77d` | The list of ideas that did not help | Saves time later | None | Yes, with the last documentation commit |

## Before a deploy

- **No migration is needed.**
- `RUNNER_VERSION` goes from 98 to 100. The scheduler then updates running phones in place, as after each runner change.
- The setup files change, so the first wake of each existing phone after the deploy still takes the old, slow way. The next wakes are fast.

## Ideas not built, ranked

1. **A faster first boot of a new phone.** Create takes 156 s in the median, and Android's boot is 99 s of it. The disk is the cause. A real test needs a GitHub prebuild with the change.
2. **The compressed image, for storage only.** It makes each saved phone copy 3 GB smaller, but a prebuild takes about 8 min longer.
3. **Boot data packed together in the image.** Not tested; a small gain at best.
4. **Fewer lease writes** for stopped phones (there is a `TODO` in `sync`). It saves database writes, not time.
5. **Diagnostics lost as `busy`.** A fix gives better numbers for the next report.
6. **Screenshots encoded on the host.** It saves about 0.3 s on photo-like screens and nothing on simple ones. Files grow by 5 to 15%.
7. **One read for an agent key and its user.** It saves about 6 ms.
