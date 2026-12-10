# Test audit: lib/phone/ adb-replay.test.ts .. input-text.test.ts (19 files)

Read-only. No repo file changed. MERGE = the test folds into the named target.

## adb-replay.test.ts
| test | verdict | reason |
|---|---|---|
| a retry key replays only the same adb command, and file bytes are not kept | KEEP | Idempotent retry contract of the runner. |
| a keyed /adb push ... replays the same bytes | KEEP | Distinct: digest-keyed push replay. |

## agent-action.test.ts
| test | verdict | reason |
|---|---|---|
| taps parse with or without a shell prefix | KEEP | Event-meta contract. |
| coordinates must be finite non-negative numbers | MERGE | Into "taps parse": same function, same table. |
| swipes parse both endpoints | KEEP | |
| key events map to navigation intents | KEEP | |
| typed text ... never retains its payload | KEEP | Privacy: typed text never stored. |
| a single joined shell string is split | KEEP | Wire variant. |
| installs and screenshots become labelled commands | KEEP | |
| event meta keeps the action only on success | KEEP | Table test of the stored meta format. |
| wm size prefers an override | KEEP | |
| wm size output without a usable size is null | MERGE | Into "wm size prefers an override". |
| unrelated adb commands are not agent actions | KEEP | False-positive guard. |
| adbCommandLabel keeps command names, never an argument | KEEP | Secret-leak guard in logs. |
| only a wm size with an argument clears the stored display size | KEEP | |

## agent-device-proxy.test.ts (runner)
| test | verdict | reason |
|---|---|---|
| daemon policy allows one emulator, denies lifecycle | KEEP | Security policy. |
| forwarding drops hop-by-hop and runner-credential headers | KEEP | Security. (Same denylist as agent-device.ts `proxyRequestHeaders`; two copies of one rule.) |
| proxy reports disabled before it is started | KEEP | Safe default (`token` null). |
| proxy gets its own daemon state directory | DELETE | Tautology: expected value `join(homedir(), ".emuly-agent-device")` restates the constant. |
| proxy is spawned with a private state dir and the runner token | REWRITE | Exact argv deepEqual. Assert only the loopback host and that the token is passed. |
| daemon sees the SDK on PATH ... no idle reap | KEEP | Env contract with the external daemon. |
| PATH lookup finds only executable files | KEEP | Real fs behavior. |

## agent-device.test.ts
| test | verdict | reason |
|---|---|---|
| activity log keeps only a short command name | KEEP | Privacy. |
| public base URL is the app's proxy route | KEEP | Wire format. |
| runner info becomes a proxy token only when ready | KEEP | |
| a stored digest matches only the token it came from | KEEP | Security. |
| a missing or malformed digest never matches | MERGE | Into the digest test above (one table). |
| unavailable is one 404 with no reason | KEEP | Info-leak guard. |
| catch-all segments are encoded, unsafe never reach the runner | KEEP | Path-traversal guard. |
| Vercel to runner hop: relayed headers | KEEP | Security. |

## agent-note.test.ts
| test | verdict | reason |
|---|---|---|
| a note is decoded, made one line and trimmed | KEEP | |
| an empty note is null | MERGE | Into the decode test. |
| a long note is cut with an ellipsis | KEEP | |
| a token in a note is redacted | KEEP | Security. |
| readAgentNote reads the X-Emuly-Note header | KEEP | Wire format. |

## agent-stream-api.test.ts
| test | verdict | reason |
|---|---|---|
| with no body, a ready phone gets a direct bot feed | KEEP | Response shape and ticket inputs. |
| when direct is unavailable, the reply is the relay URL | KEEP | |
| the route refuses: 401/403/400/404/409/503 | KEEP | Auth and error contract. |
| a cached answer from before a runner update is asked again once | KEEP | The 200 is the contract. The `health` counts are a perf rule. |
| relay URLs follow the server scheme; relay query falls back to safe defaults | KEEP | Safe-default parse. `relayUrl`/`relayOptions` exports are test-only (seams). |
| a JSON content type with an empty body still means the defaults | MERGE | Into the "no body" test as a body-variant case. |

## app-admission.test.ts
| test | verdict | reason |
|---|---|---|
| Install admission reclaims a phone's own claim ... | KEEP | Real DB. Quota invariant. |

## boot-progress.test.ts
| test | verdict | reason |
|---|---|---|
| stage comes from phoneStage; only a start has a clock | KEEP | |
| a start counts from last_started_at | KEEP | |
| the setup step shows only while setup runs | KEEP | |
| ready_at shows only while Android is ready | KEEP | Real regression guard. |
| quick/slow/very slow boot note | KEEP | Thresholds and the agent hints `wait_for=ready`, `POST stop` are API text. Note regexes also pin human copy. Low priority. |

## dashboard-events.test.ts (real in-memory DB)
| test | verdict | reason |
|---|---|---|
| dashboard sends changes and skips payload reads for irrelevant writes | REWRITE | Valuable but one 80-line test with exact query counts (`== 1`, `== 5`). Split by behavior. Keep the "quiet poll = 1 query" budget. Drop the magic `5`. |
| rereads after a committed write during the snapshot, ignores a rollback | KEEP | Race regression. |
| phone stream sends only new actions of its own phone | KEEP | Isolation. |
| another user's phone id gives no actions | KEEP | Auth isolation. |
| resumed stream sends newest recent batch after its cursor | KEEP | |
| a burst over the batch limit is read again on the next tick | KEEP | |
| reads fast while an agent acts, then 1.5 s for 5 min | KEEP | Timing contract. |
| display size read once, stored, retried at most each 60 s | KEEP | |
| storing the display size does not change the dashboard version | KEEP | |
| a failed snapshot keeps the last successfully read version | KEEP | The fault is injected by SQL substring. Fragile but fine. |
| an install push sends installs with the same version | KEEP | Cross-user isolation. |
| a links push sends links ... only this user's running phones | KEEP | Cross-user isolation. |
| an agent adb row keeps the version, comes once as a log row | KEEP | |
| two streams over the same data send the same version | KEEP | |
| a stopped phone's last install is not sent | KEEP | |
| the stream leaves out a links row from before the last start | KEEP | |

## direct-server.test.ts (runner, real sockets)
| test | verdict | reason |
|---|---|---|
| with no key file, the direct port does not listen | KEEP | Security default. |
| an invalid key file keeps the port closed | MERGE | Into the test above ("key file gates listening"). |
| every path except a ticketed GET /stream returns 404 | KEEP | Attack-surface guard. |
| a valid ticket opens the stream with the signed quality | KEEP | |
| no ticket, old, other phone, replayed, wrong Origin all fail | KEEP | End-to-end wiring. Overlaps direct-ticket.test.ts on the ticket rules, but this proves the server applies them. |
| revoke closes the user's open socket within 1 s | KEEP | Security. |
| at most 8 viewers and 20 upgrade tries a minute | REWRITE | Name mismatch: it uses 2 and 4 through test-only options. The real defaults 8 and 20 are never tested. Rename, or test the defaults. |
| PUT /adb runs the ticket's command once | KEEP | |
| PUT /app-installs/<id>/content with a chunk ticket | KEEP | Auth, origin, CORS, size. |
| GET /agent opens a feed with no Origin ... | KEEP | |
| an agent ticket opens only /agent, a browser ticket only /stream | KEEP | |
| an agent feed closes with 4002 at its limit; revoke closes it | KEEP | |

## direct-stream.test.ts
| test | verdict | reason |
|---|---|---|
| the flag is off by default, and needs the secret | KEEP | Security gate. |
| a public port gives a direct URL and a ticket the parser accepts | KEEP | |
| no public port, or a slow one, gives no direct stream ticket | MERGE | With the upload-chunks test. Same table over `directStream` and `directChunks`. |
| upload chunks: public port gives https URL; none/slow goes through Vercel | KEEP | Merge target. |
| the port call runs once per codespace boot, failure retried | KEEP | |
| a fast direct failure on a closed port reopens it | KEEP | |
| a recheck runs once per boot in the window | KEEP | GitHub call limit. |
| a recheck with no boot uses the cached boot | KEEP | |
| another server instance that saw the publish needs no GitHub call | REWRITE | Reaches into `globalThis.__directPorts` to fake a second instance. Use a fresh module instance or a reset hook. |
| a database error in the shared marks only costs a publish | KEEP | Fail-safe. Log count `>= 3` is loose coupling. |
| publish errors are logged without the message, then forgotten | KEEP | Secret-leak guard. |
| waitForDirectPort clears its timer when the port is ready first | DELETE | No assertion can fail on a leak. After `tick` nothing is asserted. The first half is covered by the "public port gives a direct URL" test. |
| the port cache forgets the oldest codespaces past its limit | REWRITE | Reads the private global map. Test through behavior: an evicted codespace publishes again. |
| the browser parser drops a direct part that points elsewhere | KEEP | Client-side URL allowlist. Belongs in a phone-response test file (misplaced). |
| warm-up: boot publishes the port, one ticketless request | KEEP | Also guards "no ticket in the warm URL". |
| warm-up: nothing with flag off; failed publish sends no request | KEEP | Merge target. |
| warm-up: a tunnel error is ignored | MERGE | Into the flag-off/failed-publish test. |
| two tabs failing at once: second waits, saves no block | KEEP | Concurrency, different from the sequential limit test. |

## direct-ticket.test.ts
All tests are security or crypto. None is deleted.
| test | verdict | reason |
|---|---|---|
| shared stream ticket: wrong cookie, single redeem | KEEP | Real DB race. Misfiled: tests shared-stream-ticket.ts. |
| a valid ticket passes and carries the user | KEEP | |
| an expired ticket fails | KEEP | Merge target. |
| a ticket with a far future expiry fails | MERGE | Into the expired test. |
| a ticket for another phone fails | KEEP | |
| a bad or changed signature fails | KEEP | Merge target. |
| a changed field fails | MERGE | Into the signature test. |
| a reused nonce fails | KEEP | |
| a wrong or missing Origin fails | KEEP | |
| malformed tickets fail with no throw | KEEP | |
| a full nonce store refuses new tickets | KEEP | |
| the rate limit allows 20 tries a minute per address | KEEP | Window reset and per-address isolation are not covered by the server test. |
| no secret or a short secret gives no key and no ticket | KEEP | |
| upload tickets: valid once, locked to kind, phone, time | KEEP | |
| runnerSecret is deterministic, separate from the direct key | KEEP | |
| the server's runner key fingerprint matches /health | KEEP | Cross-module contract. |
| an agent ticket checks signature, kind, expiry, phone, fields | KEEP | |

## egress.test.ts (runner)
| test | verdict | reason |
|---|---|---|
| parseHead reads CONNECT, IPv6 and the absolute http form | KEEP | Parser at a security boundary. |
| egressSetting checks the mode and the link port | KEEP | |
| direct mode: Emuly ports and private targets are refused | KEEP | SSRF / rebinding guard. Counter magic numbers (6, 7) are coupled. |
| plain http rewritten, Connection: close, survives half-close | KEEP | |
| laptop mode sends CONNECT, refuses Private DNS, fails closed | KEEP | |
| laptop mode: a refusal from the laptop closes the connection | KEEP | |
| the mode file survives a restart; a bad file means direct | KEEP | |
| a mode change ends the open connections | KEEP | |
| check() gets the exit IP through the gateway path | KEEP | |
| servfail and tcpFrame build valid DNS messages | DELETE | Private helpers. The forwarder test covers SERVFAIL bits and the frame length (fake laptop and `queryOverLink` use `tcpFrame`). |
| queryOverLink sends DNS over TCP inside a CONNECT | DELETE | Duplicate: the forwarder test's laptop-mode step asserts the same `CONNECT 1.1.1.1:53` and the same answer id. |
| the forwarder uses the codespace resolver in direct mode, the link in laptop mode, SERVFAIL when down | KEEP | |
| an unlocked laptop proxy with no laptop goes back to direct | KEEP | Uses a 300 ms real sleep. Flake risk. |

## event-row.test.ts
| test | verdict | reason |
|---|---|---|
| agent adb row shows note, command as detail | KEEP | |
| agent adb row with no note shows a label | KEEP | |
| agent command with no action and no note | KEEP | |
| agent screenshot row | KEEP | |
| other rows and bad meta stay as before | KEEP | Pins copy "Phone runner ready". Acceptable. |
| agent-device rows get plain words | KEEP | |

## file-fetch.test.ts (runner)
| test | verdict | reason |
|---|---|---|
| URL rules: HTTPS 443 only ... | KEEP | SSRF. |
| A blocked address fails before any socket | KEEP | SSRF and DNS rebinding. |
| Phone paths: shared storage or /data/local/tmp | KEEP | Shell-injection guard. |
| A fetch downloads, hashes, pushes, deletes temp, logs host only | KEEP | Secret-in-log guard. |
| A wrong sha256 pushes nothing | KEEP | |
| An existing dest is not replaced unless overwrite | KEEP | |
| A download error fails the job with its code | KEEP | Injected download throws. Tests job-state mapping. Dead local `error` object in the test. |
| Keys: same key same job; other input refused | KEEP | |
| Limits: input checks, not ready, 6 a minute | KEEP | |
| A runner restart deletes temp files | KEEP | |

## frame-grid.test.ts (runner grid)
| test | verdict | reason |
|---|---|---|
| grid options use defaults and name the limits | KEEP | |
| a grid page covers its part; last page short | KEEP | |
| screenshot scale accepts 0.1 to 1 | KEEP | |
| a missing ffmpeg gets ffmpeg_missing | KEEP | Error contract (503). |
| ffmpeg makes a JPEG sheet and a smaller PNG | KEEP | Real integration. Skips without ffmpeg. |

## hot-read-plans.test.ts
| test | verdict | reason |
|---|---|---|
| every stream read and push read uses an index | KEEP | Perf regression guard on a real schema. |
| a dropped events index is a fault | KEEP | Proves the guard can fail. |

## idle-stop.test.ts (real in-memory DB)
| test | verdict | reason |
|---|---|---|
| a phone with a recent action keeps running, Android not asked | KEEP | |
| no action and no Android input for its idle time stops | KEEP | |
| a recent Android input keeps the phone, moves stored time up | KEEP | Checks the stored value. |
| when Android cannot be read, grace time then stop | DELETE | Duplicate of "when Android cannot be read, the stop waits for the grace time" (the timeline test), which pins the exact stop minute. |
| Android failed: stops from codespace start, Android not asked | KEEP | |
| a phone still booting is left to the boot code | KEEP | |
| a phone with no recorded time keeps running | KEEP | |
| activity writes at most once each 30 s | KEEP | |
| androidIdleMs reads uptime and last input from the dump | KEEP | Real device formats. |
| 5 min before the idle stop, one phone.idle_warning | KEEP | |
| use after a warning starts a new idle period | KEEP | |
| a phone not yet in the warning window gets no warning | KEEP | |
| idleStopAt gives the stop time only for running, not booting, not kept | KEEP | Used by phone-agent-api. |
| 15 min timeout: use for 10 min, then stop at 25 | DELETE | Duplicate of "every idle choice stops at last use plus the chosen time" (covers 15). |
| every idle choice stops exactly at last use plus time | KEEP | Merge target. |
| use one minute before the stop starts a new full idle period | MERGE | Into the "every idle choice" test as a case `use [0, idle-1]`. |
| steady use keeps the phone running for hours | DELETE | Same formula as the "every idle choice" test. Runs about 1200 scheduler ticks. Slow for no new rule. |
| no use at all stops after idle time from the start | KEEP | |
| a click only Android sees also keeps the phone running | KEEP | |
| when Android cannot be read, the stop waits for grace | KEEP | |
| a kept phone never stops for idle | KEEP | |
| revoked GitHub access: a 401 expires the token | KEEP | Auth handling. Asserts the sentinel `1970-...` value (coupled). |
| another stop failure leaves the token alone | KEEP | |

## input-text.test.ts (runner)
| test | verdict | reason |
|---|---|---|
| POST /text escapes shell characters, refuses control characters | KEEP | Command-injection guard. |
| /adb input text: plain text runs as sent | MERGE | Into "spaces and shell characters are escaped" (planInputText table). |
| /adb input text: spaces and shell characters are escaped | KEEP | Merge target. |
| /adb input text: non-ASCII and long text are pasted | KEEP | Merge target for the quoted-paste test. |
| /adb input text: hand-escaped text is sent as is | KEEP | Merge target for the double-quote test. |
| /adb input text: empty quotes run as sent, half-quoted escaped | MERGE | Empty quotes go into the "other commands untouched" table. The half-quoted case duplicates a case in "partly escaped text". |
| /adb input text: partly escaped text is escaped in full | KEEP | |
| /adb input text: quoted non-ASCII or long text is pasted | MERGE | Into the non-ASCII paste test. |
| /adb input text: inside double quotes a backslash stays ... | MERGE | Into the hand-escaped test. |
| /adb input text: other commands ... run untouched | KEEP | Merge target for the empty-quotes cases. |
| adbResult keeps a valid input_text report, drops unknown fields | KEEP | Wire-format whitelist. |

## Test-only seams (grep checked; no non-test caller passes or imports them)
- `lib/phone/hot-read-plans.ts`: whole module is used only by its test and `scripts/verify/push.ts`. It is test support in the production tree.
- `lib/phone/direct-stream.ts`:
  - `setPortMarks`, `memoryPortMarks` exports (no production caller).
  - `PUBLIC_WAIT_MS` export (internal use plus tests).
  - Injection params `publish`, `token` on `ensureDirectPort` and `reopen`, `token` on `recheckDirectPort` (the only production callers pass `{ boot }`).
  - `directStreamEnabled(userId, flag)` second param (production never passes it).
  - Tests read `globalThis.__directPorts` directly.
  - `warmDirectPort` options `request`, `ensure`: the production call goes through the `warmDirect` dependency. Likely unused there. Not fully verified.
- `lib/phone/dashboard-events.ts`: `PhoneFeedOptions.now` (`app/(app)/app/events/route.ts` passes only `phoneId`, `readDisplay`, `afterActionId`).
- `lib/phone/agent-stream-api.ts`: `relayUrl` and `relayOptions` exports used only by the test.
- `phone/runner/direct-server.mjs`: `maxViewers`, `upgradesPerMinute`, `agentMaxMs`, `keyPollMs`, `port: 0` (runner.mjs passes none of them).
- `phone/runner/egress.mjs`: `orphanMs`, `watchMs`, `listenPort`, `lookup`, `file`, `upstreamHost` (runner.mjs passes only `log`).
- `phone/runner/egress-dns.mjs`: `createDnsForwarder` options `file`, `address`, `port`, `resolver`. Exports `servfail`, `tcpFrame`, `queryOverLink` are used only by the tests that are marked DELETE.
- `phone/runner/runner-key.mjs`: `read`, `now`, `pollMs`, `retryMs` (runner.mjs passes `file` only).
- `phone/runner/adb-replay.mjs`: `ttlMs`, `max`, `now` (runner.mjs and the tests pass none).
- `phone/runner/direct-ticket.mjs`: `createNonceStore(limit)` (production uses the default; the test passes 1).
- `phone/runner/grid.mjs`: `scalePng` option `ffmpeg` (production passes none; the test uses it for the missing-binary case).
- `phone/runner/file-fetch.mjs`: `createFileFetches` options `download`, `now`, `log`, `lookup` (runner.mjs passes `root`, `booted`, `exists`, `push`). Most are real dependency injection, so low concern.

## Totals
- Tests audited: 180
- KEEP: 153
- DELETE: 7 (proxy state dir; waitForDirectPort timer; egress servfail/tcpFrame; egress queryOverLink; idle-stop x3)
- MERGE: 15 (folds into other tests; result is about 165 tests before deletes)
- REWRITE: 5 (proxyArguments argv; dashboard god-test; direct-server viewer-limit name; direct-stream shared marks; direct-stream cache limit)
