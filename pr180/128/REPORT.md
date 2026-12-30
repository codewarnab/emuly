# Report for #128: a small interface for basic phone operations

Branch `i126-android`, on top of `61a9bd91`. The comparison "before" is `450e8363`: the one commit between them changes one test line only.
- `3ac6f4c7` Call the basic phone operations through one device interface (#128)
- `b61a4246` Hold a fake phone and the Android code to the same expectations (#128)

| ID | Result | Proof | Command to repeat |
|---|---|---|---|
| 128-A1 | Done. `PhoneDevice` in `phone/runner/android-device.mjs`: readiness, boot, stop, screenshot, tap, swipe, key, text, attach, viewers, closeViewers, screenChanged. Result and failure are written for each. One line covers cancellation for all | The file | |
| 128-A2 | Done. The arguments are numbers, text, a key name, boot options and a viewer socket (`ViewerClient`: send, close, on, readyState, bufferedAmount). No request, response, header, URL or key. Raw adb, installs, fetches, links and recording stay outside | The signatures. **No independent review was run here** | |
| 128-A3 | Done. `scrcpy-hub.test.ts` passes unchanged. In `scrcpy-hub.mjs` only one JSDoc type changed. Viewer counts come from the hub | `128/tests.txt`; tests for order, touches and screenshots in `phone-device.test.ts`; screenshot types in the comparison | T |
| 128-A4 | Done. 14 expectations run on the fake and on the Android code. 1 more test runs the routes on the fake. 11 rules broken on purpose (8 in the fake or its stream, 3 in the Android code): each one fails | `128/break.txt`, for example `fake-boots-twice` | `bash 128/break.sh <checkout>` |
| 128-A5 | First two columns below. **Real phone: live chat** | Table | T |
| 128-A6 | `android-device.mjs` is in `FILES`. The fake is not. **`RUNNER_VERSION`: orchestrator** | `phone-setup-files.test.ts` | T |
| 128-A7 | `pnpm lint`: exit 0, no warning in the new files. 12 related test files: 177 pass, 0 fail. **Full test and build: orchestrator** | `128/lint.txt`, `128/tests.txt` | |

T: `node --expose-gc --conditions=react-server --test --experimental-strip-types lib/phone/{phone-device,input-text,android-adb,scrcpy-hub,phone-setup-files,runner-syntax}.test.ts`

## Comparison with the code before

The tool of #127 has 4 new groups: screenshots after each input, a tap during a capture, scaled screenshots, and `/stream`. 42 groups, 199 commands.

- Merged `i126` before #128, and after #128: byte-identical replies, commands, limits, timers and events (`128/i126-before.json`, `128/i126-after.json`).
- `a41d3f9` and after #128: only the two `/health` replies differ, from #129 (`128/diff-to-a41d3f9.txt`). The limits are identical.

## The 7 cases

"Stubbed Android" is the real Android code with a stub in place of `execFile` and of the scrcpy session.

| Case | Fake | Stubbed Android | Real phone |
|---|---|---|---|
| Ready when stopped | `booted: false`, `stopped`. Before any boot or stop: `device: {}` | Same | live chat |
| Ready when booted | `booted: true`, `ready` | Same | live chat |
| Two boots at once | 1 start, same result for both | Same | live chat |
| Stop twice | 1 stop. The second call joins, also up to 60 s after the end. After that a new stop runs | Same | live chat |
| Two screenshots within 1 s | 1 capture, same picture | Same | live chat |
| Screenshot after a tap | New capture, also when the old capture still runs | Same | live chat |
| Viewer disconnects while it holds a touch | Touch released | Same | live chat |

## Answers

**Q1.** None of these operations can be cancelled. `run` and `adb` accept a `signal`, but boot, stop, input and screenshot do not pass one. The interface says so. A client that leaves does not end the work.

**Q2.** Inside. The shared boot and the cached stop stay in `android-lifecycle.mjs`, and the 1 s screenshot reuse moved into the device. Each caller needs them: `GET /screenshot` and `/adb` screencap share one picture. The fake has its own code for all three.
The runner still raises the screenshot epoch after each POST, as before. The device also raises it after its own input, so it is correct without the runner.

**Q3.** `{ stopped: false, pending: true }` means "the stop still runs". It is a result, not a failure. A second call waits for the same stop. The fake answers the same after 80 s.

**Q4.** The runner cannot send the release. In `scrcpy.mjs`, `close` first sets `closed = true`, then emits "close". The hub then closes each viewer and writes the cancel, but `session.write` drops bytes when `closed` is true.
The test "when the stream dies first" shows this at the hub, with a stub session that drops bytes in the same way. The viewers close and the count goes to 0.
Whether Android itself ends the touch when the scrcpy server dies: **not known, needs a phone**. The other order is safe: a boot, a stop and `closeViewers` write the cancel before they close the session.

## Where the fake is easier than a phone

- It uses the real scrcpy hub with a stream in memory. So the viewer cases do not compare two different viewer codes. They check the wiring and the hub.
- Its input is instant, and a refused input is always "offline". A real `adb` input can time out after 60 s, and then the phone may have taken it.
- `readiness` answers at once. The cases where a boot or stop changes during the question are in `runner-health.test.ts` and `android-lifecycle.test.ts`.
- It has no boot note and one failure reason, `boot_failed`. The Android code has more.
- It refuses screenshots and input until the boot ends. A real phone may answer earlier. Not known.
- It never writes a real PNG.

## Not tested

- No real phone, adb or scrcpy.
- No open stream with real video through the runner: in the comparison, scrcpy cannot start, so `/stream` opens and closes.
- Scaled and WebP screenshots of a real picture. The stub picture is not a PNG, so the runner sends it back as it is. `encodeScreenshot` did not change.
- No speed measurement. An input now goes through one more function and starts the same adb command.
- The full `pnpm test` and `pnpm build`, and an independent review.

## Review round 1

Finding 3 (no test protected the screenshot format) is fixed in `ee32b7f8`, tests only. The new test checks the exact `screencap` command, raw bytes and 15 s. Without the options, without `binary` or without `timeout` it fails: `128/break-screenshot.txt`.
