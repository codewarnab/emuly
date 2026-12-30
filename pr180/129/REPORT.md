# #129 report

Branch `i126-health`, on top of `669b0570`:
- `0a9c8ccd` Report the device state, a safe failure reason and the installed image in /health (#129)
- `1cd57017` corrects comments only
- `f12f1716` Use the newer boot or stop when it changes during a /health question (#129)

"Laptop rig" below means: the real `runner.mjs` runs on Windows with a fake `adb`, `boot.sh` and `stop.sh`. It is not a phone.

| ID | Result | Proof | Repeat |
|---|---|---|---|
| 129-A1 | Done. `phone/runner/health.mjs` defines the reply. `phone/runner/device-state.mjs` holds the state. Availability, `device`, `configuration`, `capabilities` and `device.reason` are separate | The two files, and one sample for each state below | Rig |
| 129-A2 | Done. Old fields keep name, type and place. `api_level` and `play_store` are absent when unknown. An Android 34 setup says 34 (before: 36) | `lib/phone/runner-health.test.ts` feeds new and old replies to `runnerCurrent`, `runnerNewer`, `runnerIdle`, `hostFields`, the capability cache, and the real `emuly_current` and `emuly_reason` of `setupScript()` | T1 |
| 129-A3 | Done. A reply holds only numbers, booleans and known words, plus `key` and `scripts` as before | Sample `failed_boot` below: the fake boot log holds `SECRET-LOG-LINE`, a path and a token, and the reply has none. Tests with the same text | T1, rig |
| 129-A4 | Done. One adb call (`getprop sys.boot_completed`) for each request in all states, before and after | `before-step2-check.txt`, `after-check.txt` (A4 rows) | Rig |
| 129-A5 | Done on the laptop: ready, booting, failed, stopping, stopped, dead emulator, new runner. **The real phone replies come from the live chat** | Rig check: 17 fail before, 0 after | Rig |
| 129-A6 | Both modules are in `FILES`. **`RUNNER_VERSION` is still 124**: the orchestrator raises it | `phone-setup-files.test.ts` | T1 |
| 129-A7 | `pnpm lint`: exit 0, no warning in the new files. The full `pnpm test` and `pnpm build`: **not run here**, the orchestrator does it | `lint-after.txt`, `tests-after.txt` | |

T1: `node --expose-gc --conditions=react-server --test --experimental-strip-types lib/phone/runner-health.test.ts lib/phone/android-lifecycle.test.ts lib/phone/phone-setup-files.test.ts`

Rig (Git Bash, Windows, about 30 s): `node rig/replies.mjs <checkout> out.json && node rig/check.mjs out.json`

- Each fix was broken once: 17 breaks, 17 caught (`rig/break.py`). `break.txt` holds 14 on `1cd57017`. `break-race.txt` holds the 9 for `device-state.mjs` on the last commit: 6 repeated, 3 new.
- The comparison tool of #127 shows a difference only in the two `/health` replies (`characterize-before.json`, `characterize-after.json`).
- Time of 50 calls, old and new code at the same time, laptop rig: old p50 68 ms, p95 160 ms. New p50 66 ms, p95 101 ms. One run, with other work on the laptop, so this shows no clear slowdown and nothing more.

## Questions

- **Q1.** The table is in `PLAN.md`, section 1. No code reads `play_store`, `avd` or `api_level`.
- **Q2.** `busy` did not move. A test sets each of its four numbers alone and wants "not idle".
- **Q3.** A nested `version` key would be wrong: an old runner 123 with a nested `"version":124` reads as current (`q3-nested-version.txt`). No nested object has the key `version` or `scripts`. A test checks it.
- **Q4.** `boot.sh` prints one of a few fixed lines. The first known line becomes a code. The runner keeps only the code, in memory. A new boot, a stop or an Android that answers clears it.
- **Q5.** See the first extra finding.

## Device states

| State | Meaning |
|---|---|
| `booting` | `boot.sh` runs and Android does not answer |
| `ready` | Android answers and no stop runs. `booted` is then true |
| `failed` + `reason` | `kvm_unavailable`, `avd_missing`, `emulator_not_started`, `emulator_exited`, `boot_timeout`, `boot_failed`, `android_not_ready`, `android_not_answering`, `stop_failed` |
| `stopping` | `stop.sh` runs. `booted` can still be true |
| `stopped` | The stop ended well |
| `device: {}` | A new runner that has no answer yet. It is normal for a few seconds on a wake |

### A boot or stop that changes while Android is asked

`0a9c8ccd` said `failed` / `android_not_answering` for a normal stop during the question. The orchestrator found this. Now the newer step counts. 10 new tests failed before the fix (`race-before.txt`).

| Android's answer | Meanwhile | Reply |
|---|---|---|
| no | a stop begins, ends or fails | `stopping`, `stopped`, or `failed` / `stop_failed` |
| no | a boot begins or fails | `booting`, or `failed` with the reason of that boot |
| no | a boot ends well | The "no" is old: `booting` if that boot ran at the start, else `{}`. Never `ready` with `booted: false` |
| yes | a stop begins | `stopping` |
| yes | a stop begins and ends | `ready` with `booted: true`: the state when the question started. The next reply says `stopped` |

For #128: `lifecycle.readDevice()` is the one function that reads the state. It asks `booted()` once.

## Extra findings (this PR does not change them)

- **5037 ms against 5000 ms.** When adb hangs, the reply took 5037 ms on the laptop. `healthOf` in `phone-setup.ts` stops at 5000 ms and returns `null`. So the updater and the quick check see "no answer", never `android_not_answering`. `runnerRequest` waits 20 s and does get it. A dead emulator is fast, because adb refuses at once.
- `android_not_answering` can also be one slow answer. The next good answer gives `ready` again. A reader must not act on one reply.
- After a stop, `busy.work` stays 1 for 60 s, as before.
- No server code reads `device` or `configuration` yet.

## PR #99

- Trial merge of `0a9c8ccd` with `refs/i126/pr99`: `runner.mjs` has 4 conflict blocks: the `host-info.mjs` import, the `createApps` line, the image block, and `GET /health`. `contracts.mjs` and `apps.mjs` also conflict. The `runner.mjs` conflicts at `createApps` come from #127.
- Keep our `GET /health` and our `phoneImage`. Move that block above `createApps`, as #99 needs. #99 then uses `(await phoneImage()).apiLevel ?? 36` for its APK check and for scrcpy, and `phoneImageOf` is not needed.
- PR #172 conflicts only in `contracts.mjs` in the runner (the version).

## Not tested

- No real phone: real replies, times and a real wake.
- The full test suite and the build.
- The 3 Linux-only tests of `phone-setup.test.ts` (skipped on Windows).
- A real `boot.sh` failure. The test only checks that every fixed failure line of `boot.sh` and `env.sh` has a code.
- No independent review of this diff yet.

## One sample for each state (laptop rig, `after.json`)

**new_no_avd**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "avd": "t", "booted": false, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 0, "idle_ms": 722}, "device": {}, "configuration": {}}
```
**new_android_34**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": false, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 0, "idle_ms": 1257}, "device": {}, "configuration": {"play_store": false, "api_level": 34}}
```
**booting**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": false, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 3, "idle_ms": 311}, "device": {"state": "booting"}, "configuration": {"play_store": false, "api_level": 34}}
```
**ready**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": true, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 0, "idle_ms": 359}, "device": {"state": "ready"}, "configuration": {"play_store": false, "api_level": 34}}
```
**died_after_ready**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": false, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 0, "idle_ms": 871}, "device": {"state": "failed", "reason": "android_not_answering"}, "configuration": {"play_store": false, "api_level": 34}}
```
**adb_hangs**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": false, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 0, "idle_ms": 6322}, "device": {"state": "failed", "reason": "android_not_answering"}, "configuration": {"play_store": false, "api_level": 34}}
```
**booting_again**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": false, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 3, "idle_ms": 495}, "device": {"state": "booting"}, "configuration": {"play_store": false, "api_level": 34}}
```
**failed_boot**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": false, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 0, "idle_ms": 391}, "device": {"state": "failed", "reason": "emulator_exited"}, "configuration": {"play_store": false, "api_level": 34}}
```
**new_boot_after_failure**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": false, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 3, "idle_ms": 332}, "device": {"state": "booting"}, "configuration": {"play_store": false, "api_level": 34}}
```
**ready_after_failure**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": true, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 0, "idle_ms": 333}, "device": {"state": "ready"}, "configuration": {"play_store": false, "api_level": 34}}
```
**stopping**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": true, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 3, "idle_ms": 321}, "device": {"state": "stopping"}, "configuration": {"play_store": false, "api_level": 34}}
```
**stopped**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": false, "image_version": null, "disk_free_mb": 156231, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 1, "idle_ms": 330}, "device": {"state": "stopped"}, "configuration": {"play_store": false, "api_level": 34}}
```
**new_runner_ready**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": true, "image_version": null, "disk_free_mb": 156200, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 0, "idle_ms": 464}, "device": {"state": "ready"}, "configuration": {"play_store": false, "api_level": 34}}
```
**new_runner_down**
```json
{"ok": true, "version": 124, "key": null, "scripts": "0123456789abcdef", "capabilities": ["... 28 names"], "play_store": false, "api_level": 34, "avd": "t", "booted": false, "image_version": null, "disk_free_mb": 156222, "disk_total_mb": 487292, "busy": {"viewers": 0, "links": 0, "work": 0, "idle_ms": 428}, "device": {}, "configuration": {"play_store": false, "api_level": 34}}
```
