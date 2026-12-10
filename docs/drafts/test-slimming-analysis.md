# Test slimming analysis

Date: 10 Dec 2026. Branch `dev`. Analysis only. No code changed.

## Summary

- The suite has 914 tests: 903 pass and 11 are skipped.
- 7 Sonnet agents audited every `lib/**/*.test.ts` file. Each agent read the tests and the code they test.
- The suite is mostly good. Most tests guard auth, wire formats, races and schema.
- The finding is not "many AI tests to delete". It is "some duplicates, many small tests that should be tables, and many test-only seams".
- Estimated count after: about **840 tests** (−75, about −8%). Coverage must stay at or above the baseline.
- The larger win is quality: about 34 rewrites, flaky timing tests, and about 50 test-only parameters and exports.

Per-file tables (test name, verdict, reason) are in `docs/drafts/test-slimming/audit-*.md`.

## 1. Research summary

- **Audit each test. Do not bulk-delete.** Do not delete by similar names or shared line coverage. Ask: "Does this assertion catch a real defect, or only what the mock returns?" ([Typemock](https://www.typemock.com/ai-generated-unit-tests-review/), [DEV: are unit tests still valuable](https://dev.to/kstoyanovai/are-unit-tests-still-valuable-4p0j))
- **Typical AI-test faults:** redundancy (same branch, other input data), high coupling to the implementation, and edge cases with no value. ([ProAndroidDev: AI-generated tests, the hidden cost](https://proandroiddev.com/ai-generated-tests-the-hidden-cost-983e22743f70))
- **Line coverage does not prove a test has value.** Mutation testing does. A test is redundant when its killed-mutant set is inside another test's set. In one Express.js study, 821 of 1,145 tests killed the same mutants as another test. Removing the 13 zero-kill tests did not change the mutation score. ([Lakitna: automatically detecting redundant tests](https://lakitna.medium.com/automatically-detecting-redundant-tests-be9151fdd855), [Property-based mutation testing, arXiv 2301.13615](https://arxiv.org/pdf/2301.13615))
- **Reduction has a risk.** A reduced suite can lose fault detection. Remove in small batches and check the mutation score after each batch. ([Change-based test suite reduction, arXiv 1412.3726](https://arxiv.org/pdf/1412.3726))
- **When unsure, keep the test and write a note.**

The local `test-audit` and `design-principles` skills give the same rules. Each contract has one owner test at its public boundary. Do not keep seams that only tests use. Test the functional core without mocks.

## 2. Baseline coverage

Command (Node built-in coverage):

```sh
node --expose-gc --conditions=react-server --test --test-timeout=5000 --experimental-strip-types --experimental-test-coverage --test-coverage-include='lib/**' --test-coverage-exclude='lib/**/*.test.ts' "lib/**/*.test.ts"
```

| Metric | Before |
|---|---|
| Tests | 914 (903 pass, 11 skipped) |
| Lines | 87.50% |
| Branches | 84.29% |
| Functions | 80.74% |

Rule for each batch: lines and branches must not fall below these numbers. Functions may go up when dead test-only code goes away.

## 3. Per-area findings

Counts: a `for` loop of tests counts as 1, so the audited total is 904, not 914.

| Area | Audited | Keep | Delete | Merge | Rewrite | Net cut |
|---|---|---|---|---|---|---|
| `lib/phone` A (adb-replay … input-text) | 180 | 153 | 7 | 15 fold in | 5 | −22 |
| `lib/phone` B (install-events … phone-link) | 190 | 162 | 5 | 18 → 8 | 5 | −15 |
| `lib/phone` C (phone-links … phones) | 150 | 118 | 5 | 19 → 8 | 8 | −16 |
| `lib/phone` D (png-connection … view-version) | 105 | 98 | 0 | 4 → 2 | 3 | −2 |
| `lib/auth`, `lib/data`, `lib/github` | 94 | 82 | 0 | 7 → 3 | 5 | −4 |
| `lib/*.test.ts`, `lib/shared` | 127 | 101 | 4 | 18 → 6 | 4 | −16 |
| diagnostics, feedback, webhooks, webmcp | 58 | 54 | 0 | 0 | 4 | 0 |
| **Total** | **904** | **768** | **21** | **−54** | **34** | **about −75** |

### Delete (21), main items

- `idle-stop.test.ts`: 3 duplicates of the timeline tests. One runs about 1,200 scheduler ticks.
- `egress.test.ts`: `servfail`/`tcpFrame` and `queryOverLink`. The forwarder test covers both.
- `direct-stream.test.ts`: "waitForDirectPort clears its timer" cannot fail.
- `phone-setup.test.ts`: early-boot order grep, and the pinned version check that restates a constant.
- `phone-recording`: mid-stream audio test, covered by `createRecorder`.
- `phone-mutations`: "a failed setup check does not re-call setup", covered by the Available test.
- `phone-agent-api`: `runnerReads` passes the codespace to a stub (mock mirror).
- `install-events`, `keep-awake`: duplicates of `runner-events` and of the scheduler simulations.
- `v1-routes.test.ts` first test: same data walk as `v1-api-spec.test.ts`.
- `plans.test.ts`: restates the `PLANS` constants.
- `event-stream` first test: "gaps under 100 ms" passes by default.
- `relative-time` `duration`: no production caller. Delete the function and its test.

### Merge into tables (−54)

- `agent-hints`: 7 tests → 1 table. 2 upload-loop tests → 1.
- `phone-video-connection`: no-retry stops (4001, `phone_stopped`, 401/403/404) → 1 table.
- `phone-stage`: 4 → 1. `install-view` `parseDashboardMessage`: 4 → 1.
- Pairs in `phone-link`, `open-phone`, `phone-apps-runner`, `runner-events`, `runner-update`, `last-login`, `async-database`, `phone-deletions`, `phone-stream-proxy`, `v1-api-spec`.

### Rewrite (34), main items

- **Source greps:** `codespace-tunnel-fetch` (no plain `fetch(`), `session-reads` (reads `proxy.ts`), `scheduler` (counts `JOIN users` in SQL), `talkback` `onScript`, `phone-setup` `seq 1 75`. Replace them with behavior tests or an oxlint rule. The `githubFetch` host allowlist has no behavior test yet. Add one.
- **Mock mirrors:** `phone-agent-api` global mocks → one test that counts reads on a fake DB. `phone-system-api` "writable on" → the real SQLite fixture. `warmDirect` hook tests → one test.
- **Name mismatches:** `phone-video-connection` ("5 minutes" asserts 4, "20 s" never asserted), `direct-server` ("8 viewers" uses 2), `settings.test.ts`.
- **Flaky wall-clock tests:** `state-usage`, `api-usage`, `diagnostics` (<50/100 ms), `scrcpy-hub` linger, `phone-link` idle, `mp4-mux`, `event-stream`. Use a gate promise or the injected `delay`/clock.
- **Environment leaks:** `github-token` does not restore `process.env`. `talkback` uses `package.json` as a fake APK.
- **Copy lint:** `network-hint` (20 words per sentence) and `phone-adb` (5 wording regexes). Keep 1 or 2 checks.

### Test-only seams in production code (about 50)

Examples: `clock`/`now`/`sleep`/`log` options on `createScheduler`, `createPhoneService`, `createKeepAwake`, `createRecorder` and the notifiers. Exports used only by tests: `runnerCurrent`, `runnerIdle`, `dueUsers`, `waitResult`, `decideInstallEvent`, `shellCommands`, `writeFailureClass`, `OUTDATED_WINDOW_MS`. Dead code: `completePhoneDeleteRequest`, `createSyncGate(intervalMs)`, `serverCliHash(read)`, and possibly all of `hot-read-plans.ts`.

Not every injected clock is bad. A `clock` that makes a time rule deterministic is a fair seam. Remove a seam only when (a) no caller uses it and (b) the test can reach the behavior through the public entry point. Dead parameters and dead functions go first.

### Must stay

All tests for security, auth, crypto, tickets (`direct-ticket` 15/15), ip-policy, SSRF, HMAC webhooks, migrations, retention, race and lease rules, and wire formats (scrcpy, mp4 mux, `/v1` spec). No agent proposed deleting any of them.

## 4. Coverage impact

- Deletes: each delete names a covering test, so line and branch coverage should not change.
- Merges: the cases stay in a table, so coverage does not change.
- Seam removal: dead code leaves the denominator, so line and function coverage goes up a little.
- Rewrites: these can add coverage, for example the `githubFetch` allowlist.
- Expected after: lines ≥ 87.50%, branches ≥ 84.29%. Prove it per batch with the command in section 2.
- Optional, stronger proof: run Stryker mutation testing on the touched files before and after. Line coverage cannot show lost assertions. A mutation score can.

## 5. Ranked step plan

One commit per step. After each step, run `pnpm lint`, `pnpm test` and the coverage command. Stop if lines or branches fall.

1. **Fix flaky and broken tests.** Wall-clock asserts, the `process.env` leak, the `talkback` fake APK, name mismatches. Highest value, lowest risk.
2. **Delete the 21 duplicate and trivial tests.** Check the named covering test first. For each, break the code briefly and confirm the covering test fails.
3. **Merge into tables (−54).** Start with `agent-hints`, `phone-video-connection` and `phone-stage`.
4. **Remove dead production code and unused params.** `duration`, `completePhoneDeleteRequest`, `intervalMs`, `serverCliHash(read)`. Check `hot-read-plans.ts` with `scripts/verify/push.ts` first.
5. **Rewrite source-grep and mock-mirror tests.** Add the `githubFetch` allowlist behavior test before you remove the `fetch(` grep.
6. **Unexport test-only exports** where a public entry point covers the behavior.
7. **Optional:** a Stryker baseline on `lib/phone/` to find zero-kill tests that this review did not see.

Result: about 840 tests, the same or better coverage, fewer flaky tests and a smaller production surface.

## 6. Result after the slimming (10 Dec 2026)

| Metric | Before | After |
|---|---|---|
| Tests (runtime count) | 914 (903 pass, 11 skip) | 891 (881 pass, 10 skip) |
| Covered lines (lcov LH/LF) | 12,962 / 14,992 | 13,246 / 14,966 or more |
| Covered branches (lcov BRH/BRF) | 5,255 / 6,241 | 5,307 / 6,300 |
| Covered functions | 1,348 / 1,667 | 1,355 / 1,665 |

- The runtime count fell less than the plan said. Table tests now run each row as its own test (the `agent-hints` table has 33 rows), and some god-tests were split.
- No file lost real coverage. Covered lines fell only where dead code was removed: `completePhoneDeleteRequest`, `duration`, and the `encrypt`/`decrypt` params. `agent-feed-upgrade.ts` shows one less V8 branch count, but its source did not change and the same 401 test still covers it.
- Two agent changes were reverted after the coverage check. `plans.test.ts` stays because it tests the `phoneHours` math. The `phone-stream-proxy` merge stays undone because it dropped the case of a URL with no `quality`.
- Seams removed: `completePhoneDeleteRequest`, `duration`, the `OUTDATED_WINDOW_MS` export, `createAccessTokenProvider` encrypt/decrypt, `createSyncGate`/`nextSyncAt` `intervalMs`, the `setupScript`/`scriptsVersion` `root`, the `quickCheck` `fetcher`, the `directStreamEnabled` flag, the `relayUrl`/`relayOptions` exports and the `shellCommands` export. `SETTINGS_KEYS` was added in place of a source grep.
- Kept on purpose: injected clocks and sleeps that make time rules deterministic, and all seams in `phone/runner/` (no `RUNNER_VERSION` bump).
- Open follow-ups:
  - The proxy "reads no database" check is gone because `proxy.ts` cannot load under `node --test`.
  - Add an oxlint rule that bans plain `fetch` in `lib/github/codespace-tunnel.ts`. It replaces the removed source grep.
  - The `phone-agent-api` global-singleton test still mocks `globalThis` values.
