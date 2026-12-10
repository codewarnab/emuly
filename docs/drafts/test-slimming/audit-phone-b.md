# Test audit: lib/phone/*.test.ts, install-events through phone-link (19 files)

Read-only audit. No repo file changed. Most files test real contracts (wire format, auth, Origin guard, adb allowlist, recovery). The waste is small and sits in a few places.

## install-events.test.ts
| test | verdict | reason |
|---|---|---|
| decideInstallEvent orders states by seq and operations by createdAt | MERGE -> "decideInstallEvent table" | One table with the same-ms test. Row "same createdAt, higher id" expects `OP_B > OP_A ? "apply" : "stale"`, which restates the comparator. Replace it with the explicit order check from the next test. |
| two operations of the same millisecond: one order wins both ways | MERGE | Real invariant, but it is one more row of the table above. |
| a signed install.state stores the row and raises only install_version | KEEP | Wire plus counter contract. Server clock is used. |
| a duplicate is already and does not bump; a lower seq is stale | KEEP | Overlaps the decide table but adds the "no counter bump" DB effect. |
| an older operation after a newer one is stale; a newer one replaces the row | KEEP | Row replacement in the DB. |
| a stopped, deleted or unknown codespace is stale and stores nothing | KEEP | Domain invariant. |
| a bad signature is 401 and stores nothing | DELETE | Duplicate of runner-events.test.ts "signature: another phone's key, a changed body or a bad header is refused". Signature is checked before any event type. |
| a bad body is 400 and stores nothing | KEEP | Install payload validation and size cap. |
| a boot body over 1024 bytes is still 400 | DELETE | Boot-event limit in the install file. Covered by runner-events.test.ts "the body limit counts bytes, not characters". |
| another user's phone is unaffected | KEEP | Asserts user 2's `install_version` is not bumped (tenancy). |
| a failed write answers 503 so the runner retries | KEEP | Runner retry contract. |

## install-notifier.test.ts (runner code)
| test | verdict | reason |
|---|---|---|
| five views during one slow send give exactly one more send | KEEP | Latest-wins contract. |
| the same operation and stage goes at most once per throttle | KEEP | Throttle contract. The `pauses == [4000]` check is a little mock-coupled but ok. |
| a stage change during a throttle wait goes at once | KEEP | |
| a failed send never throws, later views still send, isStale reports | KEEP | |
| two parallel installs: final state of one is kept | KEEP | Per-operation isolation. |
| progress of two parallel installs is throttled for each one | KEEP | |

## install-view.test.ts
| test | verdict | reason |
|---|---|---|
| install push needs runner 42 and an events URL | KEEP | Runner-version gate (compat contract). |
| dashboard message drops a bad install and keeps a good one | MERGE -> "parseDashboardMessage drops bad rows, keeps good" | Four parse tests share one shape (bad field dropped, good kept). Make one table keyed by field. |
| dashboard message keeps a good links summary and drops a bad one | MERGE | Same. |
| dashboard message keeps good agent actions and drops bad ones | MERGE | Same. |
| dashboard message keeps good log rows and drops bad ones | MERGE | Same. |
| only a new version after the first message is a change | KEEP | Small but it is the render rule. |
| panel install: no data, dismissed, new id | KEEP | |
| backstop runs only for an unfinished install after 60 s | KEEP | Restates the 60 s constant, but the boundary matters. |
| new log rows go on top, each id once, at most the limit | KEEP | |

## keep-awake.test.ts
| test | verdict | reason |
|---|---|---|
| first ping 210 min after start, not before | KEEP | Boundary 209/210. |
| after a ping, the next waits the full interval | KEEP | |
| a phone past its own idle time gets no ping | KEEP | |
| a kept phone gets pings with no use | DELETE | Duplicate of sim "a kept phone stays awake with no use" (adds the phone_keeps join). |
| a failed ping waits 2 min before the next try | DELETE | Duplicate of sim "a failed ping retries each 2 min" (asserts [210,212,214,216,426]). |
| older phones with a short GitHub timeout ping sooner | KEEP | Covers 15 and 5 min cases the sim does not. |
| no start time known: ping at once | KEEP | |
| 5 hours of steady use: pings at 210 and 420 only | KEEP | End to end through the DB. |
| a session that ends more than 15 min before 210 sends no ping | MERGE -> "use ends early: no ping" | Same shape as next test (different stop minute). Table over [100, 190]. |
| use stops at 100 min: no ping ever | MERGE | Same. |
| a failed ping retries each 2 min, then returns to the full interval | KEEP | Also proves logs never hold the error text (security). |
| a stopped phone gets no ping, and a restart starts a new GitHub timer | KEEP | |
| an older phone with 30 min idle time pings each 15 min | KEEP | |
| a kept phone stays awake with no use | KEEP | |

## links-events.test.ts
| test | verdict | reason |
|---|---|---|
| links push needs runner 43 and an events URL | KEEP | |
| parseLinksEvent rejects bad ports, routes, modes and types | KEEP | Wire validation. |
| decideLinksEvent: older seq is stale, same seq or body is already | KEEP | |
| a links event is stored once, raises install_version and keeps order | KEEP | |
| forged, bad, too large and stopped-phone events change nothing | KEEP | Auth plus validation. |
| the phone page gets the stored links of this run only | KEEP | |
| a damaged stored row reads as none | KEEP | |
| an unchanged push at a runner start marks the row current | KEEP | |
| an older seq does not mark the row current | KEEP | |

## links-notifier.test.ts (runner code)
| test | verdict | reason |
|---|---|---|
| linksSummary uses the panel's open rule and keeps only panel fields | KEEP | Wire shape. |
| sends only when the summary changed, with a rising seq kept on disk | KEEP | |
| during a slow send only the newest summary waits | KEEP | |
| a failed read or send never throws | KEEP | Assertion-free (fails only on throw or unhandled rejection). Acceptable. |
| a state that failed to send goes again after resendMs | KEEP | |

## mp4-mux.test.ts (runner code, 23 tests)
| test | verdict | reason |
|---|---|---|
| spsSize reads cropped and plain sizes | KEEP | Real SPS bytes. |
| nalUnits splits 3- and 4-byte start codes without copying | REWRITE | The split result is the contract. Drop the `buffer ===` identity check (private detail). |
| frames become length-prefixed samples with correct tables | KEEP | MP4 format. |
| a size change (rotation) adds a sample entry and a new chunk | KEEP | |
| the journal rebuilds the same tables, up to the bytes on disk | KEEP | Crash recovery. |
| a pts jump after an encoder restart uses arrival time | KEEP | |
| finish without frames fails | KEEP | Small error contract. |
| Opus packets become a second track | KEEP | |
| an audio pause longer than its pts gap gets silent frames | KEEP | |
| the last frame of a static screen lasts until the stop | KEEP | |
| readPacket reads the runner's 17-byte header | KEEP | Wire format. |
| recorder writes a finished MP4 from the shared stream | KEEP | |
| two starts at the same time make one recording | KEEP | |
| recorder stops on max bytes and when the stream closes | KEEP | |
| recorder rejects bad options | KEEP | |
| a new runner finishes a recording that a killed runner left | KEEP | |
| recovery drops a half-written sample and tables from a stop that did not finish | KEEP | |
| recovery without frames on disk fails and removes the files | KEEP | |
| recovery keeps only the newest recording and ignores a broken status file | KEEP | |
| close() writes the tables of a running recording (SIGTERM) | KEEP | |
| start returns when the first frame is on its way to disk | KEEP | Uses real 100 ms sleeps (flake risk). |
| start does not wait past a stream that closes before the first frame | KEEP | Same sleep risk. |
| recorder note times count from the first frame | KEEP | |

## network-hint.test.ts
| test | verdict | reason |
|---|---|---|
| a blocked report shows for 3 days, and a direct path that opens clears it | KEEP | Expiry plus per-user isolation. |
| the hint is plain text with https sources an agent can quote | REWRITE | Keep the `https://` source check. Drop the "20 words per sentence" lint: it tests copy style, not behavior, and breaks on any wording edit. |

## open-phone.test.ts
| test | verdict | reason |
|---|---|---|
| open_phone gives the full phone link and the window commands | MERGE -> one "open_phone shape" test | Exact command strings are a real user-facing wire format. |
| tell_user is one text with both commands, native first, then the browser link | MERGE | Drop `open.tell_user === tellUser(...)` (tautology: same function). Keep key order and order-in-text checks. |

## paste-text.test.ts (runner code)
| test | verdict | reason |
|---|---|---|
| SET_CLIPBOARD carries the sequence, the paste flag and the UTF-8 text | KEEP | scrcpy wire format. |
| paste text must be non-empty, without NUL, within the byte limit | KEEP | Input validation. |
| the ack reader waits for the matching sequence | KEEP | |

## phone-adb.test.ts
| test | verdict | reason |
|---|---|---|
| adb accepts the allowlisted commands and the file commands | KEEP | Security allowlist. |
| adb rejects device selectors, global options and host-level commands | KEEP | Security. |
| adb error messages name what to use instead | REWRITE | Five regexes on message copy. Keep two (route in `reboot` hint, `@file0` hint). The rest is wording. |
| file placeholders must be uploaded and referenced | KEEP | |
| push accepts only safe device paths and a single uploaded file | KEEP | Path traversal. |
| pull takes only a device path and bugreport takes no path | KEEP | |
| install accepts only the documented flags and uploaded APKs | KEEP | |
| emu accepts only the documented subset | KEEP | Console injection surface. |
| adb rejects malformed arguments and payloads | KEEP | |
| adb timeout defaults, caps and rejects fractional values | KEEP | |
| screenshot and download detection only match their exact calls | KEEP | Decides binary reply. |
| adb response parsing rejects malformed runner payloads | KEEP | |
| a line break in any adb argument cannot add an emulator console command | KEEP | Security. |
| text takes exactly one Unicode argument and no line breaks | KEEP | |
| the server and the runner check the same Idempotency-Key rule | KEEP | Cross-boundary parity. |

## phone-agent-api.test.ts (36 tests)
| test | verdict | reason |
|---|---|---|
| phone list and read require authentication, scope to the caller | KEEP | |
| a stop answers before Android saves, and wait_for holds a read | KEEP | |
| a wait_for read holds at most the hold time | KEEP | |
| start and stop answer 202; Origin guard | KEEP | Auth / CSRF. |
| start or stop at the target stage answers 200 | KEEP | |
| lifecycle errors keep the existing status mapping | KEEP | |
| adb requires a ready phone and the same Origin rule | KEEP | |
| agent-device returns the proxy URL only for the owner | KEEP | |
| agent-device hides every unavailable reason behind one 404 | KEEP | |
| adb validates args before the runner and returns raw PNG | KEEP | |
| multipart adb passes uploaded bytes and rejects missing files | KEEP | |
| pull and bugreport relay the runner's bytes and filename | KEEP | |
| a large bugreport streams through | KEEP | |
| the phone list carries a skill update hint only when not current | KEEP | |
| the phone list carries the network hint only when blocked | KEEP | |
| recording routes check the method, pass only known options | KEEP | Whitelist of body fields. |
| recording mark passes only the text, and notes?format=vtt | KEEP | |
| recording asks for a runner update when no routes | KEEP | |
| recording start needs Android ready | KEEP | |
| multipart adb over 4 MB answers JSON that names the limit | KEEP | |
| adb/upload checks the files and args, returns a direct PUT | KEEP | |
| recording grid passes the grid options, keeps X-Grid headers | KEEP | |
| screenshot checks scale and says which scale came back | KEEP | |
| ui passes all=1, keeps the runner's hint | KEEP | |
| a screenshot that times out says timeout and when to retry | KEEP | |
| an adb error says whether the command ran, and Idempotency-Key | KEEP | |
| the X-Emuly-Note header reaches the adb log and screenshot row | KEEP | |
| a screenshot from the browser session writes no agent row | KEEP | |
| a GitHub refusal names the GitHub account | KEEP | |
| agent commands give the runner helpers the codespace of the phone row | REWRITE | Asserts what args a mock receives (call shape). The real property is "one phone read per command". Keep `reads === 5`, drop the `seen` map, or count SELECTs on a fake DB. |
| each runner helper skips its own phone read when it gets the codespace | REWRITE | Passes only by overwriting `globalThis.__emulyAsyncDb/__emulyLinks/__emulyLinksVersion/__emulyActivity` and importing the real module. Same speed property as above. Make it one test with a counting DB, no private globals. |
| the screenshot and ui reads pass the known codespace on to the runner | DELETE | Mock mirror: asserts the exact arg array that `runnerReads` hands to a stub. Covered by the rewritten test above. |
| a ready wait ends as failed while the phone stops or a keep runs | MERGE -> "waitResult table" | Same pure function as the next test. |
| a stopped wait is not done while a keep is about to start | MERGE | Real regression ("seen live"). Keep the rows. |
| an adb input error names args or timeout_s | KEEP | |
| talkback checks the action and x, y | KEEP | |

## phone-apps-api.test.ts
| test | verdict | reason |
|---|---|---|
| rejects unauthenticated, foreign-owner, stopped and cross-origin requests | MERGE -> "Apps access guard" | One table with the origin-less session case below. |
| a wrong path gets a 404 on a stopped phone too | KEEP | Real regression. |
| rejects oversized streaming chunks without Content-Length | KEEP | |
| preserves runner conflicts and keeps responses private | KEEP | |
| validates success responses without changing valid records | KEEP | |
| returns safe 502 errors for malformed runner replies | KEEP | No leak of runner text. |
| gives an account admission back when the runner never accepts | KEEP | Quota leak regression. |
| applies the Origin guard: origin-less cookie session | MERGE | Add as a scenario in the first test. |
| checks update and launch acknowledgements | KEEP | |
| File fetch: bad input stops at Emuly | KEEP | SSRF and path rules. |
| an agent's file fetch writes an activity row with note and host only | KEEP | Privacy (no query string). |
| gives a direct chunk ticket only to a signed-in browser upload | KEEP | |
| gives an agent key a direct chunk ticket bound to no origin | KEEP | |
| input errors name the field the agent must fix | KEEP | |

## phone-apps-runner.test.ts (runner code)
| test | verdict | reason |
|---|---|---|
| APK downloads reject unsafe protocols and private destinations | KEEP | SSRF. |
| APK chunks are idempotent and produce the file digest | KEEP | |
| Runner restart expires incomplete uploads; cancel frees admission | KEEP | |
| Installation only succeeds after Android confirms its version | KEEP | |
| A URL install on empty staging is accepted | KEEP | Regression. |
| Each save raises seq, seq survives a restart, onChange cannot break installs | KEEP | |
| seq is stored, so a restart that expires an upload raises it | MERGE into "Runner restart expires incomplete uploads" | Same setup (create, recreate Apps, expect `expired`). Add the `seq + 1` assertion there. |
| apps/open finds the launcher activity | KEEP | |
| A repeat install with the same sha256 reuses the kept APK | KEEP | |

(The restart test above counts as the merge target for row 3; row 7 is the merged one.)

## phone-delete-api.test.ts
| test | verdict | reason |
|---|---|---|
| switch OFF points an agent DELETE at the approval flow and never deletes | KEEP | Security. |
| switch ON lets an agent DELETE once | KEEP | |
| a session deletes directly and a missing phone is 404 | KEEP | |
| a session DELETE without Origin is cross-origin | KEEP | |
| delete request creation returns an approval link and polling reports status | KEEP | |

## phone-delete-approval.test.ts
| test | verdict | reason |
|---|---|---|
| an agent key cannot approve or deny a deletion request | KEEP | Security. Drop the stray `requestId.length > 0` tautology line. |
| approval needs the exact phone name and deletes only once | KEEP | |
| a failed deletion reopens the request | KEEP | |
| denying keeps the phone and an expired request cannot be approved | KEEP | |

## phone-errors.test.ts
| test | verdict | reason |
|---|---|---|
| extra fields never replace the error code or message | KEEP | |
| a duplicate codespace asks the user and gets no fix | KEEP | |
| refusals that are not bad input get their own status and code | KEEP | |

## phone-lifecycle.test.ts
| test | verdict | reason |
|---|---|---|
| reconciled idle stops cannot close usage before its start or after the observation | KEEP | Billing/usage invariant. |
| a GitHub idle stop uses the idle time GitHub got | KEEP | |
| a phone leaves stopping after the stop grace | KEEP | Also asserts `STOP_GRACE_MS === 180_000` (restates a constant; minor). |
| GitHub's Unavailable state keeps the phone booting | KEEP | Regex on hint copy is mild coupling. |
| an Emuly start stays booting while GitHub still reports Shutdown | KEEP | |

## phone-link.test.ts
| test | verdict | reason |
|---|---|---|
| Apps transports binary chunks unchanged | KEEP | |
| private forwarding keeps tokens server-side, refuses redirects | KEEP | Security. |
| forwarded connections refresh credentials, isolate owners, never replay | KEEP | |
| idle bridges close and reconnect | KEEP | Uses real 20-40 ms sleeps. |
| closing a phone cancels a pending connection | KEEP | |
| a late failure from a closed connection cannot close its replacement | KEEP | |
| a slow screenshot does not close the stream's connection | KEEP | |
| a stream holds its lease until release | KEEP | Name says "Phase 0" (stale). Uses sleeps. |
| a rejected private WebSocket switches to the persistent bridge | KEEP | |
| the proxy relay streams the body and forwards message headers only | KEEP | |
| the proxy relay refuses paths outside the agent-device prefix | KEEP | Security. |
| a stream lease reports its route and can drop a dead bridge | MERGE -> "stream lease drop" | Same lease mechanics as next test. |
| closing a connection gives each stream the reason | MERGE | `signal.reason` strings are logging detail. One assertion in the test above is enough. Remove the 10 ms idle sleep. |
| forwarded calls reuse GitHub's relay cookie | KEEP | |
| every runner call carries x-phone-secret when a runner key is set | KEEP | Security. |

## Test-only seams (proved by grep; no production caller passes them)
- `lib/phone/phone-agent-api.ts`: options `waitStepMs`, `waitHoldS` on `createPhoneAgentApi`. Only the test passes them. `lib/api.ts` does not.
- `lib/phone/phone-agent-api.ts`: `export waitResult`. Only the test imports it. It is used inside the file.
- `lib/phone/install-events.ts`: `export decideInstallEvent`. Only the test imports it.
- `lib/phone/keep-awake.ts`: `export awakeDue`, and `createKeepAwake` params `clock`, `log`. `scheduler-parts.ts` passes only `database` and `ping`.
- `lib/phone/phone-lifecycle.ts`: `export STOP_GRACE_MS`, `START_GRACE_MS`. Only the test reads them outside the file.
- `lib/phone/phone-link.ts`: option `idleMs`. `phone-runner.ts` passes only token, tunnel, runnerKey, observations, activity.
- `phone/runner/install-notifier.mjs`: params `clock`, `pause`, `throttleMs`. `runner.mjs` passes only `send`.
- `phone/runner/links-notifier.mjs`: params `now`, `resendMs`, `file` (and `tickMs`). `runner.mjs` passes `read`, `send`, `log`.
- `phone/runner/recording.mjs`: options `now`, `firstFrameWaitMs`, `maxBytes`. `runner.mjs` passes `attach`, `qualities`, `dir`.
- Test code reaching into production globals: `globalThis.__emulyAsyncDb`, `__emulyLinks`, `__emulyLinksVersion`, `__emulyActivity` (phone-agent-api.test.ts, test "each runner helper skips its own phone read"). Also `f.hub.closeAll = () => {}` monkeypatch in mp4-mux.test.ts.
- Placement note: mp4-mux, install-notifier, links-notifier, paste-text, phone-apps-runner and the adb allowlist tests exercise `phone/runner/*.mjs` code from `lib/phone/`. This is fine for `node --test` but hides the runner ownership.

## Totals
- Tests audited: 190 (19 files)
- KEEP: 162
- DELETE: 5 (install-events 2, keep-awake 2, phone-agent-api 1)
- MERGE: 18 tests into 8 (install-events 2->1, install-view 4->1, keep-awake 2->1, open-phone 2->1, phone-agent-api 2->1, phone-apps-api 2->1, phone-apps-runner 2->1, phone-link 2->1)
- REWRITE: 5 (mp4-mux nalUnits, network-hint copy lint, phone-adb error messages, phone-agent-api 2 codespace-pass-through tests)
