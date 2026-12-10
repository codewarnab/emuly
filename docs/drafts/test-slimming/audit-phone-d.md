# Audit: lib/phone/png-connection.test.ts .. view-version.test.ts (18 files, 105 tests)

Overall: this slice is healthy. No DELETE calls. Most tests cover wire format, auth, and domain rules.

## png-connection.test.ts
| test | verdict | reason |
|---|---|---|
| PNG preview asks no stream ticket while video tries direct | KEEP | Network-trip contract (product rule 4) |
| after direct failure asks relay ticket with relay=1 | KEEP | Wire URL contract |

## poller.test.ts
| test | verdict | reason |
|---|---|---|
| hours.low emits each threshold once per month | KEEP | Domain invariant. Side assertion `!JSON.stringify(outgoing).includes("secret-fixture")` is a tautology (nothing writes that string); drop that line |
| enabling auto-stop stops only owned phones once | KEEP | Cross-user isolation, resume |
| auto-stop retries failed, backs off rate limits | KEEP | Backoff invariant |
| auto-stop protects more than six phones | KEEP | Regression (mutation limit) |

## pull-size.test.ts
| test | verdict | reason |
|---|---|---|
| pullSize reads du total and shell-quotes path | KEEP | Shell injection guard |

## recording-notes.test.ts
| test | verdict | reason |
|---|---|---|
| notes become WebVTT cues | KEEP | Output format |
| spoken lines become SRT cues | KEEP | Output format |
| SRT skips blank/late lines | KEEP | Edge rules of the format |

## relay-meter.test.ts
| test | verdict | reason |
|---|---|---|
| ended relay session makes contract-valid step | KEEP | Validates against real contract |
| out-of-bounds values clamped | KEEP | Invariant, validates against contract |
| messageSize adds fragments | KEEP | Small but exact; used by stream-relay |

## runner-capabilities.test.ts
| test | verdict | reason |
|---|---|---|
| Apps calls ask /health once | KEEP | Cache rules: ttl, forget, old runner, failure |
| Apps runner call asks /health once over 3 chunks | KEEP | Gate refusal 503 runner_update_required is unique. First assert repeats test 1 (cheap overlap) |
| apps/open restart/clear_data needs appReset | KEEP | Prevents silent success on old runner |

## runner-events.test.ts
| test | verdict | reason |
|---|---|---|
| boot.ready marks ready after /health | KEEP | Core flow |
| boot that restarted Android notes it | KEEP | Also asserts unknown note not stored (input safety) |
| false boot.ready: nothing changes | KEEP | Trust boundary |
| late boot.failed from old attempt | KEEP | Race invariant |
| event before booting written is dropped | KEEP | Race invariant |
| second copy changes nothing | KEEP | Idempotence |
| boot.failed marks failed | KEEP | Core flow |
| push and boot call share one finish ("already") | MERGE -> "second copy changes nothing" | Same "already" path as the second-copy test; add the direct `finishBoot` call there |
| signature: wrong key, changed body, bad header refused | KEEP | Auth |
| body limit counts bytes | KEEP | Security |
| events URL from base URL | KEEP | Wire format, `runnerEventsUrl` used by app page |
| runner: retries network fault, follows new URL, stops on 401 | KEEP | Runner client contract |
| runner: boot/install events carry data, boot needs string attempt | KEEP | Wire format |
| runner: stale event stops retrying | KEEP | Contract |
| only preview deployment gets bypass, sent only to events URL | KEEP | Security (secret scoping) |

## runner-key.test.ts
| test | verdict | reason |
|---|---|---|
| no key file: every request passes | KEEP | Auth rule |
| right key passes; wrong/missing/array fails | KEEP | Auth |
| wrong key rereads at most once per retryMs | KEEP | Auth, DoS guard |
| reread after pollMs | KEEP | Rotation |
| deleted key file turns check off | KEEP | Documented behaviour |
| malformed key file fails closed | KEEP | Auth, fail-closed |

## runner-links.test.ts
| test | verdict | reason |
|---|---|---|
| list and prune lifecycle | KEEP | Domain rule (lost timeout, adb reverse --remove) |
| never-listened link stays until LINK_UNUSED_MS | KEEP | Domain rule |

## runner-syntax.test.ts
| test | verdict | reason |
|---|---|---|
| every runner file parses | KEEP | Real regression guard: runner.mjs is never imported and tsc does not parse .mjs. Slow (one process per file) but no other check covers it |

## runner-update.test.ts
| test | verdict | reason |
|---|---|---|
| version match (runnerCurrent) | KEEP | Domain rule. `key` fingerprint branch untested |
| safe time (runnerIdle) | KEEP | Domain rule |
| quiet old runner updated in place | KEEP | Core flow |
| old deploy never installs older runner | KEEP | Real regression (26 Nov 2026) |
| an update records the new runner version | MERGE -> "updated in place" | Same fixture and call; add one assertion |
| no update during boot/stop/Android not ready | KEEP | Safety |
| no update while lease held | KEEP | Safety |
| no update while someone uses phone | KEEP | Safety |
| failed update backoff 5 then 15 min | KEEP | Backoff rule |
| at most 2 phones at once | KEEP | Concurrency invariant |

## scheduler-health.test.ts
| test | verdict | reason |
|---|---|---|
| late / current / late again | KEEP | /api/health contract |

## scheduler.test.ts
| test | verdict | reason |
|---|---|---|
| sync tier intervals | KEEP | Domain rule |
| due users ordering | KEEP | Domain rule |
| sync wait floor and cap | KEEP | Domain rule |
| syncDue returns time to next due | KEEP | Contract |
| sync loop reads phones join only after a change | REWRITE | Counts `JSON.stringify(statement).includes("JOIN users")` through a Proxy on `execute`: coupled to SQL text. Keep the behavioural half (new phone syncs on next wake, block change takes effect). Drop the join counter or expose a cache counter |
| user synced by page visit not synced again | KEEP | Avoids double GitHub call |
| eachLimited limit and failure isolation | KEEP | Concurrency invariant |
| sync passes follow tiers, failure backs off only that user | KEEP | Integration. Tier part overlaps tests 1-2; the backoff isolation is unique |
| minute pass writes heartbeat, budget per user | KEEP | /api/health contract |
| slow GitHub for one user does not block others | KEEP | Isolation (uses 300 ms real wait) |
| only one scheduler holds lease, standby takes over | KEEP | Distributed invariant |
| stop waits for work, gives lease back | KEEP | Invariant |

## sync-gate.test.ts
| test | verdict | reason |
|---|---|---|
| page syncs once per interval, also concurrently | KEEP | Rate-limit invariant |
| scheduler always syncs, page right after skips | KEEP | Invariant |
| failed sync stores error, next good clears it | KEEP | Contract |
| scheduler gets errors back | KEEP | Contract |
| busy GitHub delays next sync | KEEP | Rule (could be table-driven, already 3 lines) |

## scrcpy-hub.test.ts
All 18 KEEP: late-viewer replay (1), no-keyframe join (2), replay cap (3), ack flow control (4), no-ack legacy (5), acks vs rate limit (6, 7), join together (8), slow viewer (9), linger (10, 11), session death/closeAll (12), pointer ids (13), clipboard routing (14), share=false (15), failed start (16), audio (17), read-only viewer (18, security: input closes viewer).
Notes: tests 10 and 11 use real `wait()` timers (20-50 ms), so they could flake on slow CI; convert to `t.mock.timers` like tests 4 and 5. Test 5 name says "old behaviour" but checks only that a non-acking viewer is not dropped.

## talkback.test.ts
| test | verdict | reason |
|---|---|---|
| toTouch maps edges and clamps | KEEP | Coordinate contract |
| every line is one event send, numbers only | KEEP | Console injection guard |
| next/previous swipes | KEEP | Gesture contract |
| activate / long_press / scroll | KEEP | Gesture contract |
| focus taps point; status/on/off send no touch | KEEP | Gesture contract |
| spokenText both log formats | KEEP | Parsing contract |
| the on script is fixed text | REWRITE | `onScript()===onScript()` is a tautology, `/pref_log_level/` and `doesNotMatch \n` grep the source. Keep only the Piper-before-eSpeak ordering check |
| console client auth once, OK/KO | KEEP | Protocol contract (real socket) |
| rate 0.5 to 4 to percent | KEEP | API validation |
| logcat epoch line | KEEP | Parsing |
| state read | KEEP | Parsing |
| failed Piper install tried once | REWRITE | Uses real repo files `package.json` and `tsconfig.json` as fake APKs, so it depends on cwd and on those files existing. Use temp files from `mkdtemp` |

## ui-tree.test.ts
| test | verdict | reason |
|---|---|---|
| parseUi keeps useful nodes, all=1 | KEEP | Agent-facing format |
| reader retries null root, fails with hint | KEEP | Error contract (503 ui_unavailable) |
| failed dump names its reason | KEEP | Error contract |
| single-quoted attributes | KEEP | Real regression (3 Dec 2026) |

## view-version.test.ts
| test | verdict | reason |
|---|---|---|
| ignores last_activity_at, key order, bigint | KEEP | Invariant (prevents refresh loop) |
| changes with state and sync error | KEEP | Invariant |

## Test-only seams (grep of non-test code)
- `lib/phone/runner-update.ts`: `runnerCurrent`, `runnerIdle` are exported but used only in the same file and by tests.
- `lib/phone/scheduler.ts`: `dueUsers`, `nextSyncWaitMs`, `syncIntervalFor`, `SYNC_TIERS` are exported but used inside scheduler.ts only (`eachLimited` is also used by runner-update.ts). Exports exist for tests.
- `createScheduler` params `leaseRetryMs`, `renewMs`, `clock`, `log`: production (`scripts/scheduler.ts`) passes only `database`, `parts`, `limit`.
- `createSyncGate` param `intervalMs` and `nextSyncAt` third param: no caller at all passes them (not even tests). Dead seam, remove.
- `createRunnerCapabilities` second param `now`: production passes only `health`; tests only.
- `runnerEventsBypass(env = process.env)`: production passes no env; tests only.
- `phone/runner/ui-tree.mjs createUiReader` params `now`, `sleep`: runner.mjs passes only `adb` and `adbDumping`; tests only.
- `phone/runner/scrcpy-hub.mjs createHub` params `now`, `lingerMs`, `switchLingerMs`, `share`: need checking against runner.mjs:740 call (not fully verified); `now`/linger look test-driven.
- `phone/runner/links.mjs createLinks` param `listening`: runner.mjs passes only `adb`, `booted`, `onChange`; scripts/verify/push.ts:250 may pass it (not verified). Mostly test-driven.
- `createRunnerUpdater` params `clock`, `pause`, `log`: test-driven defaults (acceptable DI).

## Totals
- Tests audited: 105
- KEEP: 98
- DELETE: 0
- MERGE: 4 tests -> 2 (runner-events finishBoot into second-copy; runner-update version-record into in-place update)
- REWRITE: 3 (scheduler join-count; talkback onScript; talkback Piper fixture files)
