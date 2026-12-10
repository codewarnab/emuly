# Test audit: lib/phone/ phone-links.test.ts .. phones.test.ts (18 files)

Read-only. No repo file edited. Verdicts: KEEP / DELETE / MERGE / REWRITE.
Rows with the same verdict and reason are grouped when the tests are alike.

## phone-links.test.ts (13)
| test | verdict | reason |
|---|---|---|
| all 13 (ports, targets, relay frames, /proc listening, logcat hints, net-check reply, APK scan, address classes, create, auth/origin, net-check route, remove, proxy) | KEEP | Input validation (shell text, reserved ports), wire frames, cookie-origin check, runner-update error. Public contract and security. |

## phone-mutations.test.ts (44)
| test | verdict | reason |
|---|---|---|
| GitHub lists only database-owned ids ... foreign phone IDs before HTTP | KEEP | Ownership check, security |
| create records intent before HTTP ... three phones | KEEP | Create contract and crash-safety order |
| create sends public IP as client_ip ... stores region | KEEP | Privacy (no private IP) and region |
| sync stores the codespace region and keeps it | KEEP | Domain rule. Note: the `f` fixture fetcher is unused in this test (dead setup). |
| GitHub refusal preserves message, records failure, no retry | KEEP | |
| creation reserves its operation before machine lookup | KEEP | Race guard |
| interrupted creation survives restart ... display name across pages | KEEP | Recovery invariant. Long but one story. |
| sync recovers pending creation after server error, refuses ambiguous names | KEEP | |
| a recovered creation lets the requested new phone be created | KEEP | Distinct from the one above (create after recovery). |
| unconfirmed creation with no Codespace expires | KEEP | |
| a phone deleted while its stop runs stays deleted | KEEP | Real race regression |
| start and stop are idempotent, reconcile ... | KEEP | Core lifecycle and usage. Kitchen sink (start, stop, runs, retention). Optional split. |
| rate limits share an account's mutation budget ... | KEEP | Security/abuse |
| invalid creation inputs and blocked users cannot call GitHub | KEEP | |
| a failed stop preserves state, records message without credentials | KEEP | Secret redaction |
| overlapping start and stop cannot race | KEEP | |
| runs accrue across restarts ... (billing + saveAllowance) | KEEP | Billing. Name mismatch (allowance tests belong in usage tests). |
| optional operator cap blocks creation, never stopping | KEEP | |
| Stop all handles more than six phones ... | KEEP | |
| phone HTTP API authenticates, rejects cross-site creation ... | KEEP | Auth, CSRF, wire format. Misplaced: it tests phone-api.ts, not phone-mutations. |
| reconciliation splits runs when cores change ... | KEEP | Billing |
| state poller avoids overlap, backs off, skips blocked users | KEEP | Misplaced: tests poller.ts. |
| setup still fails 1 hour after start -> error + stop | MERGE -> "setup deadline" | Same shape as the next one. One table: [setup result, age, expected message]. |
| setup still working 30 minutes after start -> error + stop | MERGE -> "setup deadline" | See above |
| Available codespace starts setup, checks until ready ... backoff | KEEP | Large but covers backoff, restart-safe failure, 12-chain limit, ready. Candidate to split. |
| pending start watches GitHub and starts setup | KEEP | |
| start watch stops at once on a GitHub rate limit | KEEP | |
| start watch stops when phone no longer booting | KEEP | |
| a working setup check re-checks at once and boots | KEEP | |
| a failed setup check does not re-call setup | DELETE | Duplicate. The "Available codespace starts setup ..." test already asserts `runs` has one entry after repeated syncs and `failed = 1`. |
| setup boots Android once, persists failures until Retry boot | KEEP | Runner wire body keys `attempt`, `repairHome` |
| a boot warms the direct port beside /boot ... | MERGE -> "warm-up" | Asserts the `warmDirect` mock's call args (mock call-shape). Merge with the joining-retry test. Better: assert through the real port cache keyed by `android_started_at`. |
| a broken /boot call still records ready when /health shows booted | KEEP | |
| a broken /boot logs only the error kind | KEEP | Security (no leak of runner text) |
| a broken /boot keeps booting while runner answers | KEEP | |
| a joining retry warms the port again with its own start time | MERGE -> "warm-up" | Same mock call-shape. |
| a runner that autostart.sh started skips SSH setup | KEEP | Also records `runner_version`. |
| Stop waits for the runner ... late boot completion | KEEP | |
| Stop asks the runner again while pending | KEEP | |
| a dead runner still stops the codespace ... | KEEP | Billing safety |
| a Keep it whose start always fails gives up after 30 minutes | KEEP | |
| delete of a pending phone finds and deletes its codespace | KEEP | |
| delete of a pending phone whose creation expired | KEEP | |
| per-phone lease lets one instance change a phone | KEEP | Last block (`holdLease` expired) is coordination.ts territory. |

## phone-not-ready.test.ts (1)
| test | verdict | reason |
|---|---|---|
| phone_not_ready gives the next step for each phone state | KEEP | Agent API contract. Every fix path is checked against `V1_ROUTES`. Already table-driven. |

## phone-recording.test.ts (4)
| test | verdict | reason |
|---|---|---|
| a recording that starts mid-stream keeps the phone's audio | DELETE | Duplicate. "the recorder keeps the OpusHead it saw before Record" covers the same path through the public `createRecorder` and checks real dOps values. |
| the recorder keeps the OpusHead it saw before Record ... | KEEP | |
| a new stream forgets the old OpusHead | KEEP | |
| finish with no recording is null, second start replaces, limits | KEEP | Several ideas, one setup. Optional split. |

## phone-response.test.ts (7)
| test | verdict | reason |
|---|---|---|
| all 7 (inventory, install stages, unsafe progress, errors, stream tickets, invalid JSON, legacy runner codes) | KEEP | Trust boundary parsers: runner reply validation, `__proto__` stage, old error code mapping. |

## phone-screen-api.test.ts (3)
| test | verdict | reason |
|---|---|---|
| all 3 (auth/ownership/origin/bounds before runner; PNG-only and no leak; thumb scale) | KEEP | Security and wire contract. |

## phone-setup-files.test.ts (1)
| test | verdict | reason |
|---|---|---|
| every local import of an uploaded runner file is uploaded too | KEEP | Reads source with a regex, but guards a real regression (runner fails on boot on every phone). |

## phone-setup.test.ts (7)
| test | verdict | reason |
|---|---|---|
| setup check loops 75 times and can report ready/working/failed | REWRITE | `seq 1 75` is a private-detail grep. Keep only the EMULY_* markers, and test them through the parser that reads them with fake exec output. |
| RUN starts an early emulator boot before setup when AVD exists | DELETE | Private detail: index-of order inside generated shell text. If the order matters, run it in the Linux sandbox. |
| run.sh and launcher export the pinned agent-device version | DELETE | Tautology. The script is built from `AGENT_DEVICE_VERSION`, and the test builds its expected line from the same constant. |
| setup packages an Apps runner that loads with plain Node outside the repo | KEEP | Real load of the uploaded payload. |
| setup uploads autostart.sh and a scripts version, run.sh marks finished | REWRITE | Mostly greps. Keep only the link between `.scripts-version` hash and the `"scripts":"<hash>"` grep (quickCheck contract). Drop the rest. |
| quick check skips SSH only for a runner with this server's scripts | KEEP | Auth header, version gate, wake retry. |
| setup writes .runner-key with umask 077 ... | KEEP | Security. String grep, but exact shell is the control. Better: run it in a temp dir and assert mode 600. |

## phone-stage.test.ts (5)
| test | verdict | reason |
|---|---|---|
| each stored state pair maps to one stage | MERGE -> table | Target for the next three. |
| a stop is stopping while Android saves | MERGE -> table | One row. |
| a failed stop is stop_failed, not a failed boot | MERGE -> table | Two rows. |
| a keep is keeping in every state | MERGE -> table | Four rows. |
| a start never goes back from android_setup to codespace_starting | KEEP | Ordering invariant. |


## phone-status.test.ts (1)
| test | verdict | reason |
|---|---|---|
| setup failure categories depend on the explicit field | KEEP | |

## phone-stream-api.test.ts (4)
| test | verdict | reason |
|---|---|---|
| ticket issuance enforces session, origin, ownership, readiness | KEEP | Security |
| ticket, observation and direct steps start together, direct failure keeps ticket | KEEP | Speed contract and fallback |
| route reads the session once | KEEP | Speed contract (one Turso read). Mock call count, but the count is the contract. |
| relay=0 skips the relay ticket ... | KEEP | |

## phone-stream-proxy.test.ts (5)
| test | verdict | reason |
|---|---|---|
| ShuttingDown codespace closes with 4001 | MERGE -> "codespace state decides fallback" | Same harness as the next test. One table: Available vs ShuttingDown. |
| Available codespace keeps tunnel fallback | MERGE -> same | |
| socket proxy forwards video and input privately, releases lease | KEEP | Includes ticket replay rejection (403). |
| browser reset during ticket lookup does not crash server | KEEP | Real crash regression. `listenerCount("error") === 1` is implementation-coupled but intended. |
| agent relay feed served here, needs agent key | KEEP | Auth |

## phone-system-api.test.ts (5)
| test | verdict | reason |
|---|---|---|
| read has no writable-system fields while flag is off | KEEP | |
| runner accepts one PEM, refuses keys/bundles/large text | KEEP | Security validation. Misplaced (tests runner `system-write.mjs`). The two `applyScript()` regex greps are private detail and could go. |
| writable on restarts Android under a new boot attempt | REWRITE | Asserts SQL text of a fake `database` (mock mirror). Use the real SQLite fixture and assert `android_state = 'booting'` and `android_started_at`. |
| writable off returns no warnings | KEEP | |
| system calls need a ready phone, and cert install needs pem | KEEP | |

## phone-text-input.test.ts (1)
| test | verdict | reason |
|---|---|---|
| text inserted without a key event goes to the phone | KEEP | |

## phone-transitions.test.ts (1)
| test | verdict | reason |
|---|---|---|
| every state and event pair has the expected result | KEEP | The table is the spec. |

## phone-video.test.ts (8)
| test | verdict | reason |
|---|---|---|
| stream tickets expire at 60 s, bind browser and phone, no replay | KEEP | Security. Misplaced: tests phone-stream-ticket.ts. |
| split and coalesced scrcpy packets | KEEP | Wire |
| scrcpy controls match big-endian fixtures | KEEP | Wire |
| clipboard requests and device replies | KEEP | Wire |
| screen coordinates use displayed bounds | KEEP | |
| native records at real screen size; live cannot ask for it | REWRITE | Keep `Object.hasOwn(liveQualities, "native") === false`. The `qualities.native` constant and key list are restatements. |
| scrcpy 5 session bit (63) never leaks | KEEP | Real regression |
| one scrcpy version: every spawn passes it, setup.sh downloads that release | REWRITE | Keep the cross-file check (setup.sh release equals `SCRCPY_VERSION`). Drop the `args.slice` restatement and the `source.includes("com.genymobile...")` greps of runner files. |

## phone-video-connection.test.ts (39 declarations: 36 plain + 3 loops)
Fake WebSocket, VideoDecoder and timers sit at the browser edge, not at the unit boundary. So these are KEEP in general.

| test | verdict | reason |
|---|---|---|
| live sessions decode, send controls, retry, reject previous-attempt callbacks | REWRITE | Four ideas in one test. Split (send/decode, retry delay, stale-attempt rejection). |
| close code 4001 stops without retry | MERGE -> "stopped, no retry" | Same assertion tail as the next two. |
| phone_stopped ticket response stops without retrying | MERGE -> same | |
| `${status}` ticket response stops without retrying (401, 403, 404) | MERGE -> same | Add as rows. |
| visibility keeps brief switches alive and suspends longer hidden sessions | KEEP | |
| slow socket open gets 20 s, then 15 s | MERGE -> "open and first-frame timeouts" | Asserts 15 s, never 20 s. Message says "6 s". Stale text; overlaps next test. |
| socket that never opens is retried after 20 s | MERGE -> same | |
| pongs do not hide a socket without a painted frame | KEEP | |
| resume reconnects a static screen; decoder skips to keyframe once, then saver | KEEP | Two ideas; optional split. |
| disposal ignores late video / fallback tickets (2 variants) | KEEP | |
| ticket failures use bounded retry delays | KEEP | |
| malformed stream tickets retry without opening a socket | KEEP | |
| screenshot fallback reports presence without sockets | KEEP | |
| live stream sends presence every 5 minutes, renews at 15, beacons once | REWRITE | Name mismatch: asserts 4-minute presence, not 5. Three ideas (presence, renew, beacon). Split and fix name. |
| two decoder failures switch to screenshot view | KEEP | |
| tab switch keeps a live socket streaming | MERGE -> "hidden-tab: newest frame ..." | Same assertions (streaming, one socket, no keyframe) as that test. |
| hidden-tab: newest frame decoded while hidden drawn on return | KEEP | Regression 1 Dec 2026 |
| hidden-tab: no frame from hidden time, return asks keyframe | KEEP | |
| hidden-tab: held frame released when hidden tab disconnects or view closes | REWRITE | Name mismatch: only the 60 s disconnect is tested, not view close. Add `dispose()` assertion or rename. |
| hidden-tab: frame that finishes decoding after return is drawn | KEEP | Regression (PR 55) |
| hidden-tab: tab hidden before first paint holds no frame | KEEP | |
| hidden-tab: canvas refuses / throws the held frame (2 variants) | KEEP | |
| hidden-tab: many hide and show cycles keep at most one frame | KEEP | Soak of the same invariant; low value but cheap. |
| old frames skipped to fresh keyframe; old video reconnects with saver | KEEP | |
| each video packet gets an ack with its pts | KEEP | Wire |
| replay burst decoded in full, last frame drawn | KEEP | |
| direct: direct ticket opens the codespace port | KEEP | Absorbs "no direct ticket uses Vercel" below. |
| direct: socket not open in 3 s falls back, retries after a minute | KEEP | |
| direct: socket closes before it opens falls back with no delay | DELETE | Duplicate. The "network change forgets a blocked note" test asserts the same fast-close fallback to the Vercel host. |
| direct: fast failure is a blocked network ... | KEEP | |
| direct: network change forgets a blocked note | KEEP | |
| direct: blocked note expires after 10 minutes | KEEP | |
| direct: socket that opens clears the blocked report | KEEP | |
| direct: socket closes mid-stream reconnects to direct | KEEP | |
| direct: no direct ticket uses Vercel as before | MERGE -> "direct ticket opens the codespace port" | One-line variant. |
| direct: report answered after view closed changes nothing | KEEP | |
| direct: reopened port switches back once per tab | KEEP | Regression (PR 55) |
| direct: after a direct socket opens, a later restart may reopen | KEEP | Regression |

## phones.test.ts (1)
| test | verdict | reason |
|---|---|---|
| lists, cards, detail share persisted setup failure | KEEP | Real DB read path. |

## Test-only seams (production code used only by tests)
Production callers checked by grep.
- `createPhoneService({ userLockWaitMs })` in `lib/phone/phone-mutations.ts:59`. The only non-test setter is a default. `phone-control.ts` does not pass it. Test-only.
- `createPhoneService({ sleep })` (`phone-mutations.ts:78`). `phone-control.ts` does not pass it. Test-only.
- `createPhoneService({ clock })`. Not passed by `phone-control.ts`. Test-only, but a normal clock seam.
- `createPhoneSystemApi({ clock })` (`phone-system-api.ts:37`). `lib/api.ts:64` does not pass it. Test-only.
- `issueStreamTicket(ticket, now)` and `takeStreamTicket(..., now)` (`phone-stream-ticket.ts:9,17`). `phone-stream-api.ts` passes no `now`. Test-only.
- `attachPhoneStreams(server, next, { snapshot, record })` (`phone-stream-proxy.mjs:32`). `bin/server.mjs:44` passes neither. Test-only.
- `createPhoneSetup().quickCheck(userId, name, waitMs, fetcher, pause)` (`phone-setup.ts:187`). The `fetcher` and `pause` params are used only by tests. The caller at `phone-mutations.ts:264` passes 3 args.
- `setupScript(root, cursor, preset, directKey, eventsFile, runnerKey, playStore)` and `scriptsVersion(root)`. The `root` param is passed as `undefined` by production (`phone-setup.ts:225`). Tests use positional `undefined` filler to reach `runnerKey`.
- `createRecorder(now)` / `createBrowserRecording(now, audioConfig)` in `components/phone/phone-recording.ts`. Production uses `createRecorder` with the default clock. The `now` param is test-only. `audioConfig` is used by `createRecorder` itself (real).
- `flushPhoneTiming` export (`components/phone/phone-timing.ts:17`). Used by production in `phone-video-connection.ts`; also used by tests. Not test-only.
- Not seams (real injection, production passes them): `user`, `phone`, `runner`, `issue`, `open`, `observation`, `direct`, `setup`, `warmDirect`, `maxPhones`, `database`, `encrypt`.

## Totals
- Tests audited: 150 (13 + 44 + 1 + 4 + 7 + 3 + 1 + 7 + 5 + 1 + 4 + 5 + 5 + 1 + 1 + 8 + 39 + 1 = 150). Some `for` loops count as one declaration.
- KEEP: 118
- DELETE: 5 (recording mid-stream, failed setup check, early-boot grep, pinned-version tautology, direct close-before-open)
- MERGE: 19 tests -> 8 (mutations 4->2, stage 4->1, stream-proxy 2->1, video-connection 9->4)
- REWRITE: 8 (setup loop-75, setup autostart/scripts-version, system-api writable-on, video native, video scrcpy-version, video-connection x3: live sessions split, presence name, held-frame name)

