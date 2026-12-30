# Final checks on the merged code (30 December 2026)

PR commit `686c24f0`, which includes `main` at `c748b443` (PR 178). Real phones in one GitHub account, local production builds on Windows 11, network in India.
Three server processes shared one database: `main` (old code), and A and B (this PR). The real `scripts/scheduler.ts` of this PR ran too.

| Phone | Made with | What it went through |
|---|---|---|
| A, standard | `main`, runner 124 | update in place to 125, two-server tests, back to 124 with the old server, stop, wake to 125 |
| B, Google Play | runner 124 (the old server did its setup, see below) | update in place to 125, stop, wake, `verify:phone` |
| C, standard | this PR, runner 125 | new phone, then stop |

Each suite has 11 steps: `/health` on the phone, app list, link install, APK upload, open, open with `clear_data`, tap, screenshot, file fetch, live video, and 20 app lists with 20 stream tickets. **All 7 suites passed 11 of 11** ([steps](phone-suites.txt)).

## Update from 124 to 125

- In place: after 5 quiet minutes the scheduler updated both phones. The Android process kept its process number, 1003 and 972 ([log](scheduler-update.txt)).
- On wake: phone A stopped with 124 and was ready with 125 after 78 s. Phone B woke in 59 s.
- `/health` of A: `device: ready`, `configuration: {play_store: false, api_level: 36}`. Of B: `play_store: true`.
- While old and new servers share a database, the old one can still set up a new phone with 124. This happened to phone B. It worked with the new servers, and the next scheduler pass updated it.

## Two servers, one database ([replies](two-servers.txt))

| Case | What the caller sees |
|---|---|
| B keeps the report of an old runner. A updates the phone | B's list works. B's upload works at once: B asks `/health` again first |
| A feature goes away. B still has the old report | B lets the action pass, for at most 5 minutes. A refuses with 422 and names adb |
| A runner that sends no feature list, version 12 | List, upload and ticket give 503 `runner_update_required`. After the update the upload works |
| The current version without a list (does not exist, made by hand) | 502 `connection_unavailable`, "Try again", and no update advice |

## `/health` calls, a runner without `fileFetch` ([log](health-counts.txt))

| Use | Calls |
|---|---|
| 20 app lists, three rounds | 2, 0, 0 |
| 20 dashboard lists, three rounds | 0, 0, 0 |
| 20 stream tickets, three rounds | 0, 0, 0 |
| One 133.5 MB upload with the CLI, 32 direct chunks | 3 |

Only one call of the first round, and one of the upload, asks for the features.

The other calls check the connection (`phone-link.ts`, not changed here): one for each new connection, and one before `complete`, when the server's own connection was idle for 73 s.

## `pnpm verify:phone` on the Google Play phone ([log](verify-phone.txt))

13 of 15 steps pass. Two steps fail, and neither is from this PR:
- "a URL that is not an APK fails": the script uses `<base>/llms.txt`, and a local base is `http`, which the API refuses. The same check with an `https` address gave `failed`, `invalid_apk`.
- "link: close, then the port is gone": the link closes, but the Links panel still shows the port after 30 s. `main` gives the same result on the same phone.

## Other checks

| Check | Windows | Linux (cloud sandbox) |
|---|---|---|
| Unit tests | 1,499 pass, 13 skipped, 0 fail | 1,495 pass, 9 skipped, 0 fail |
| `verify:push` | 23 of 23 | 24 of 24, with `--slow` and `turso dev` |
| `verify:ui` | 22 of 23, with the installed Chrome | 22 of 23, with Playwright's Chromium |

The failed page test is "the screen stays when the events read fails". It also fails on `main` at `c748b443` ([log](main-verify-ui-video.txt)).

## Faults during the test

- At 13:58 UTC, ssh, an upload and a stop call to two phones failed at the same moment. All of them worked again two minutes later. The internet connection of the test computer dropped several times: gh logged `error connecting to api.github.com`. The interrupted upload kept the install slot until I cancelled it, as designed.
- The local server then refused a relay upload: 10 a day is its limit. The later uploads used the CLI.
- One link run through the PR server failed in the open step, because another test script restarted the runner of that phone at the same time. The repeat passed.
- The page checks were not repeated after that, on the maintainer's word.
