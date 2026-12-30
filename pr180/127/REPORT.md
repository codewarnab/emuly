# Report for #127: Android commands out of the runner HTTP handlers

Branch `i126-android`, on top of `a41d3f9`.

- `ed402828` Move ADB calls into android-adb.mjs (#127)
- `bac38148` Move boot and stop into android-lifecycle.mjs (#127)

"Comparison" below means `characterize/characterize.mjs`. It starts the real `runner.mjs` with a stub in place of `node:child_process`.
It sends 38 groups of requests and saves each reply, each command with its limits, each long timer and each boot event.
The stub obeys `timeout` and `maxBuffer`. Only two timers are shorter: 80 s became 0.4 s, and 60 s became 0.7 s.
Times, temp paths and the scripts hash are masked.

| ID | Result | Proof | Command to repeat |
|---|---|---|---|
| 127-A1 | Done | List "What moved" below. `android-adb.test.ts` and `android-lifecycle.test.ts` import the modules and open no server. Importing each module opens 0 handles | Tests command below |
| 127-A2 | Done with a stub. **Live part: live chat** | `before.json` and `after.json` are byte-identical (176 commands). `before-limits.txt` and `after-limits.txt` too. Commit 1 alone gives the same file | Comparison commands below |
| 127-A3 | Done with a stub. **Script count on the phone: live chat** | Tests "two boots at once", "two stops at once", "a boot during a stop", "a restart shares the stop and the boot of a user", "one slot". The comparison has the same cases over HTTP, with the `busy.work` count | Tests command |
| 127-A4 | Done | 9 tests in `android-adb.test.ts`: success, failure, timeout, overflow, missing adb, rejected request. In the comparison, 9 requests with a wrong key and 19 bad requests start 0 commands. `break.txt` has 10 rules broken on purpose, 4 of them limits or the slot: each one fails a test | `bash characterize/break.sh <checkout>` |
| 127-A5 | **Live chat** | Not done here | |
| 127-A6 | `FILES` done. `RUNNER_VERSION`: **orchestrator** | `phone-setup-files.test.ts` and `runner-syntax.test.ts` pass (`tests.txt`) | Tests command |
| 127-A7 | `pnpm lint` passes (`lint.txt`). 13 related test files: 87 tests, 84 pass, 3 skipped, 0 fail (`tests.txt`). **Full `pnpm test` and `pnpm build`: orchestrator** | | |

```sh
# Tests, in the worktree
node --expose-gc --conditions=react-server --test --experimental-strip-types lib/phone/{android-adb,android-lifecycle,runner-syntax,phone-setup-files}.test.ts
# Comparison, about 24 s each. base/ is phone/ from a41d3f9. BASE_PORT uses 3 ports; the default is 18790
export WS_ROOT=<checkout with node_modules>
node characterize/characterize.mjs base before.json
node characterize/characterize.mjs <checkout> after.json
cmp before.json after.json
node characterize/show.mjs after.json   # readable
```

## What moved

| Module | Holds |
|---|---|
| `phone/runner/android-adb.mjs` | `createAndroidAdb`: `run`, `adb`, `adbCapture`, `script`, `booted`. `createAdbSlot`: the one busy flag, the wait of a file fetch, the count of uiautomator dumps |
| `phone/runner/android-lifecycle.mjs` | `createAndroidLifecycle`: the lock (`exclusive`), boot, stop, restart, the boot note, the last attempt ID, the work count |
| `phone/runner/routes.mjs` | `bootOptions`: reads the `/boot` body. It is request parsing, so it is not in an Android module |

These stay in `runner.mjs`: authentication, parsing, replies, `/adb` request handling, `paste`, `screenshot`, tap, swipe and key. #128 moves the basic operations.
`adb-protocol.mjs` and the scrcpy modules are reused and not changed.

## Answers

**Q1. Limits on the unchanged code** (read in the code, and recorded in `before-limits.txt` before the edit, except the marked row)

| Call | Timeout | Output limit | From a default |
|---|---|---|---|
| `run` | 60 s | 64 MB | Both. The runner's environment too |
| `adb` (tap, swipe, key, text) | 60 s | 64 MB | Both |
| `adbCapture` from `/adb` | Request limit + 2 s (30 s + 2 s with no `timeout_s`) | 5 MB | Neither. It passes no `env` |
| `adbCapture` for the size before a pull | 30 s | 5 MB | Neither |
| `adbCapture` in a file fetch (code only, not in the comparison) | 15 s check, 300 s push | 5 MB | Neither |
| `script` (`stop.sh`) | 600 s | 64 MB | Output limit |
| `boot.sh` | 600 s | 64 MB | Output limit |
| `booted` | 5 s | 64 MB | Output limit |
| `screenshot` | 15 s | 64 MB | Output limit |

A move can lose the 60 s of input calls and the 64 MB of all `run` calls. Node's own defaults are no timeout and 1 MB. A 1 MB limit would break large screenshots.

**Q2.** No subfolder. Both modules are at the top of `phone/runner/`, so `runner-syntax.test.ts` parses them.

**Q3.** `createAdbSlot()` in `android-adb.mjs` owns it. `runner.mjs` makes one slot, and `/adb`, the file fetch, `/health` and the UI reader use it.
With two copies, an agent command and a fetch push could overlap, and `/health` could report no work during a command. The server could then update the runner in the middle of it.

**Q4.** It uses the same lock and the same two promises. `lifecycle.restart()` calls the same `stop` and `boot` functions as the routes.
A user's `/stop` during the restart joins the same `stop.sh`. A user's `/boot` joins the same `boot.sh`, and its newer attempt ID is reported.

## Found besides (not changed)

- `POST /adb` with arguments that `adbArguments` refuses gets a 500 "Phone operation failed." with no `ran`. `AdbError` has no status. No command starts. Before and after are the same. I did not check what the server sends in this case.
- After a stop ends, `/health` counts 1 work for 60 s, because the join window counts. Before and after are the same.
- A failed boot with no new attempt ID reports the last known ID again. Before and after are the same.
- `oxlint` gives a warning (not an error) for the wait loop in `createAdbSlot`: `busy` changes in another function.

## Not tested

- No real phone, no real `adb`, no real `boot.sh` or `stop.sh`. The comparison ran on Windows, not in a codespace.
- No speed measurement.
- In the comparison: a file fetch, an app install during a stop, the direct port (8791), open video streams and links during a stop, a successful `pull`, `bugreport` and the Unicode paste. The code of these callers changed only where they take the slot or the lock.
- The full `pnpm test` and `pnpm build`.
- No independent review was run here.

Note, added during #128: the comparison tool now has 42 groups, so a new run does not equal `before.json` here. Use the files in `128/`.
