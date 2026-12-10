# Test audit: lib/*.test.ts (top level) and lib/shared/*.test.ts

Read-only audit. No repo file was edited. Counts are runtime tests (the `for` loop in emuly-cli-proxy makes 2).

## lib/agent-help.test.ts (12)
| test | verdict | reason |
|---|---|---|
| callerOf tells CLI, PowerShell, curl, skill, browser apart | KEEP | header contract that picks the fix text |
| unauthorized gets a reason and device sign-in | KEEP | auth reply contract |
| use_cli goes to every caller but CLI and browser | KEEP | wire contract, per-shell commands |
| known codes get a fix that is a real route | KEEP | `assertRoute` against V1_ROUTES stops fixes into 404 |
| withAgentHelp keeps status and headers | KEEP | wire format |
| a lost adb reply never gets a plain retry | KEEP | double-execution safety; key never echoed |
| refusals that are not bad input get a fitting fix | KEEP | uses real phoneInputReply |
| every error code has a section in errors page | KEEP | docs and code drift guard |
| Object method name code gets no helper | KEEP | prototype-key safety |
| every runner code is known or an alias | KEEP | source scan of phone/runner/*.mjs, but has a size floor and guards docs links; fragile regex noted |
| runner codes get a next step | KEEP | contract |
| failed jobs in 200 replies get docs | KEEP | wire format |

## lib/agent-hints.test.ts (19)
| test | verdict | reason |
|---|---|---|
| /adb PNG gets hint headers, next JSON once | KEEP | wire format |
| JSON hint once per 10 minutes | KEEP | rate rule |
| no hints for sessions, other keys, off, screenshot route | KEEP | scoping/privacy |
| status, arrays, existing hints stay | KEEP | wire format |
| /adb tap gets tap hint, once per 10 min | KEEP | rate rule for tap |
| no tap hint for other adb input, failed taps, off | MERGE | into one table `adb args + response -> hint code` (target: test "install/base64..." `hintOf`) |
| am start or monkey gets apps/open hint | MERGE | same table |
| install gets app-installs hint; base64/cat pull hint | MERGE | same table (already table-shaped: use it as the base) |
| nc or cmd connectivity gets links hint | MERGE | same table |
| large JSON with no content-length not read in full | KEEP | memory/DoS bound |
| shellCommands splits outside quotes and opens sh -c | REWRITE | tests a test-only export. Assert through createHintBox (for example `echo 'x;am start'` gives no use_apps_open, `sh -c "...; am start"` gives it), then un-export |
| a 401 gets no hint | KEEP | auth edge |
| multipart /adb install via noteAdbArgs | KEEP | noteAdbArgs has a real caller (phone-agent-api.ts:575) |
| emuly install itself gets no hint | KEEP | no self-nag |
| second chunked APK upload gets build-loop hint | MERGE | with the direct-upload test: one `uploadLoop` scenario table |
| direct uploads count for build-loop hint | MERGE | same |
| UI dump through /adb gets /ui hint | MERGE | same hint table |
| TalkBack hard way gets /talkback hint | MERGE | same hint table |
| tap/swipe while TalkBack on gets talkback hint | MERGE | same hint table |

## lib/agent-runbook.test.ts (2), client-outdated.test.ts (2), contracts.test.ts (3)
| test | verdict | reason |
|---|---|---|
| served skill pins agent-device version, tokens replaced | KEEP | supply-chain pin, template leak |
| unlisted file is null | KEEP | path traversal (`../package.json`) |
| clientVersions reads only well-formed | KEEP | header injection guard |
| keyOutdated rules | KEEP | public contract |
| shell port file matches contracts.mjs | KEEP | cross-language drift |
| links and egress refuse same reserved ports | KEEP | security (egress); literal list is the contract |
| runnerHost and close codes distinct | KEEP | small but real; host string is wire format |

## lib/emuly-cli*.test.ts, env-defaults, selfhost-guard
| test | verdict | reason |
|---|---|---|
| cli-dev: rejects bad args before network | KEEP | CLI contract |
| cli-dev: inside own codespace uses local emulator | KEEP | end-to-end output line |
| cli-link: reconnect on close 4012, no error line | KEEP | real regression, protocol |
| cli-proxy: checks args, no --via password in errors | KEEP | secret leak guard |
| cli-proxy: refuses loopback/LAN unless --allow-lan | KEEP | security (SSRF forms) |
| cli-proxy: only CONNECT | KEEP | security |
| cli-proxy: --via http Basic auth, 502 on wrong pass | KEEP | security |
| cli-proxy: --via socks5 auth | KEEP | security |
| cli-proxy: wrong --via fails before phone change | KEEP | ordering safety |
| cli-proxy: status and off call the proxy API | KEEP | CLI to API contract (fake server records real method/path, not a mock mirror) |
| cli-proxy: CLI and runner share ip-policy block | KEEP | drift guard for a security copy |
| cli-proxy: CLI and runner share contracts block | KEEP | same |
| cli-update: https or loopback only, backup kept | KEEP | security |
| cli-update: unparseable update leaves CLI | KEEP | safety |
| cli: doctor scopes and API errors | KEEP | CLI contract |
| env-defaults: entry points use same default port | KEEP | drift guard for a copied constant. It is a string grep, so it is brittle, but nothing else covers it |
| selfhost-guard | KEEP | security |

## lib/http.test.ts (7), ip-policy.test.ts (5)
| test | verdict | reason |
|---|---|---|
| json and apiError private, one shape | KEEP | wire format |
| errorResponse maps GitHub refusal to 409 | REWRITE | valuable; but asserts the full `hint` prose. Assert status, error, reason, needs_user, user_url, github_login; match `/billing/` for hint |
| rate limit to 429 with Retry-After | KEEP | contract |
| other error gets fallback and 502 | KEEP | no detail leak |
| readJsonObject accepts only a JSON object | KEEP | input validation |
| unknown body key is 400 naming key | KEEP | contract |
| requireString and withField | KEEP | contract |
| ip-policy: all ranges refused by both presets | KEEP | security |
| public addresses pass | KEEP | security |
| IPv6 forms carrying public IPv4 | KEEP | security |
| lanBlocked range edges | KEEP | security (table) |
| publicOnly special forms | KEEP | security (table) |

## lib/selfhost.test.ts (9)
| test | verdict | reason |
|---|---|---|
| selfHostUser insert then update same row | KEEP | identity |
| shares concurrent init, no repeated writes | KEEP | uses triggers as write counter, real behavior |
| derives initials | KEEP | small, real rules |
| upserts constant self-host session row | KEEP | contract with stream validators |
| rejects blocked user | KEEP | auth |
| selfHostTokenKey validate, memoize, repair, 0600 | KEEP | crypto key at rest. Skipped on win32, so it never runs on this laptop |
| createGhTokenSource coalesces in-flight reads | KEEP | behavior |
| asks gh for named login, caches per login | KEEP | account separation |
| caches hits and rejections within TTL | KEEP | behavior. Has stray `await assert.equal(...)` (no-op await) |

## lib/skill-update.test.ts (4), update-check.test.ts (5)
| test | verdict | reason |
|---|---|---|
| current skill no hint; old/missing/bad gets commands | KEEP | wire format, injection-safe parse |
| served skill names its own version | KEEP | contract |
| any /v1 reply tells old skill once | KEEP | wire format (key order is asserted on purpose: hint first) |
| every skill call sends version header | KEEP | doc lint, protects update path |
| newer compares date then number | KEEP | note: `newer` is exported for the test only (see seams) |
| hints only when GitHub has newer version | KEEP | contract |
| a no stays quiet until a newer version | MERGE | with "stays quiet after daily refetch": one dismiss-lifecycle test |
| off, offline, garbage never hints | KEEP | failure modes |
| a no stays quiet after daily refetch | MERGE | see above |

## lib/v1-api-spec.test.ts (12), v1-routes.test.ts (4)
| test | verdict | reason |
|---|---|---|
| spec entry has a route file exporting its method | MERGE | with "each route file has a spec entry": one two-way spec/route-files check (same FILES walk) |
| each spec entry listed once | MERGE | into one `spec integrity` test with next two |
| docs link points to skill file, errors known | MERGE | same |
| example bodies use only spec fields | MERGE | same |
| examples pass the handlers' checks | KEEP | contract with parseFeedback |
| findRoute takes ids, templates, choices | KEEP | contract |
| GET /v1 small and lists every route | KEEP | size budget |
| GET /v1 304, ?route= | KEEP | wire format |
| OpenAPI 3.1 structure | KEEP | contract |
| each route file has a spec entry per method | MERGE | see first row |
| body field types match handlers | REWRITE | regex-reads `lib/data/settings.ts` source (`const keys = [...]`). Export the key list from settings.ts and import it |
| CLI copies of server values stay equal | KEEP | drift guard (regex on bin/emuly.mjs is unavoidable, CLI is standalone) |
| v1-routes: list covers every method each route file exports | DELETE | duplicate of v1-api-spec "each route file has a spec entry". `V1_ROUTES` is `V1_API_SPEC.map(routeKey)` (v1-routes.ts:8), so it is the same check |
| v1-routes: wrong path names nearest routes | KEEP | contract |
| v1-routes: wrong method gets listed methods | MERGE | with the v1Refusal test (both assert `allowed` ["GET"] for /v1/me) |
| v1-routes: v1Refusal answers JSON | MERGE | see above |

## lib/shared (26)
| test | verdict | reason |
|---|---|---|
| codespace-name: allowed chars | KEEP | input validation, host injection |
| device-presets: unique shell-safe ids, deviceEnv | KEEP | shell injection guard |
| device-presets: boot.sh sets real screen | KEEP | runs real bash. Needs bash; slices boot.sh by comment markers (brittle) |
| display-settings: stream quality per account | KEEP | schema and isolation |
| event-stream: one speed without quiet interval | DELETE | weak (`gaps < 100` with 10 ms interval passes by default); wall-clock timing; speed rule covered by "first snapshot" fast gaps and "delay option" test |
| event-stream: first snapshot not a change | REWRITE | real-time gaps are flaky. Record the waits via the `delay` hook (base values) or an injected sleep instead of `Date.now` |
| event-stream: delay option | KEEP | asserts the production hook (events/route.ts uses it) |
| idle: awakeEveryMs per timeout | KEEP | literals are the contract. Last loop line restates the formula |
| idle: bad value falls back | KEEP | edge |
| keyboard: shortcuts leave typing alone | KEEP | behavior |
| keyboard: command search | KEEP | behavior |
| log-error: never the message | KEEP | secret leak guard |
| log-error file: redactSecrets removes tokens | KEEP | security. File is misplaced: move to redact.test.ts |
| machine-specs: RAM and disk | KEEP | small, real rules |
| machine-specs: fallbacks | KEEP | edge |
| phone-name: names stay stable | KEEP | persisted ids |
| phone-name: validation rejects paths | KEEP | path traversal |
| plans: 30 and 45 phone hours | DELETE | restates PLANS constants; only logic is one division |
| relative-time: timeAgo | KEEP | UI contract |
| relative-time: duration | DELETE | `duration` has no production caller (dead export): delete function and test |
| relative-time: utcLabel | KEEP | tooltip format, used in 4 places |
| star-prompt: cadence | KEEP | product rule |
| star-prompt: Star click ends, quality stays | KEEP | data isolation |
| sync-error: expired sign-in | KEEP | mapping |
| sync-error: billing and rate limit | KEEP | mapping |
| sync-error: shorten and redact | KEEP | secret guard |

## Test-only seams (grep proves no other production caller)
- `shellCommands` (lib/agent-hints.ts:218): exported, only the test imports it. Un-export after the rewrite.
- `duration` (lib/shared/relative-time.ts:11): dead production code, used by its test only.
- `newer` (lib/update-check.ts:17): export used only by the test; production calls it inside the same file. Low priority (cheap pure function).
- `createHintBox(now)` clock param (agent-hints.ts:77): only the test passes it (api-usage-route.ts calls `createHintBox()`).
- `createGhTokenSource(run, { ttlMs, clock })`: only the tests pass `ttlMs` and `clock` (selfhost.ts:66 passes none). `run` is a real production dependency.
- `createUpdateCheck({ clock })`: production (api.ts:70) passes no `clock`.
- `AWAKE_MARGIN_MIN` (shared/idle.ts:14): exported and used by the test; production only uses it inside idle.ts.
- `GAP_MS`, `MAX_SHOWS` (shared/star-prompt.ts): exported for the test only.
- `ERRORS_DOC`, `CODE_ALIASES`, `isErrorCode` are used in production (agent-help, phone-response): not seams.
- `candidatePhoneName`, `noteAdbArgs`, `HINTS`, `HEARTBEAT`: real production callers.
- Test helper `lib/fake-cli-tools.ts` is shared by two CLI tests: fine.

## Other notes
- `selfhost.test.ts` token key test is skipped on Windows (`skip: process.platform === "win32"`). The `boot.sh` test needs `bash`.
- `selfhost.test.ts` has `await assert.equal(...)` (3 places): harmless no-op await, lint noise.
- Wall-clock timing tests: event-stream (3), emuly-cli-link (reconnect under 1000 ms). The first is flaky-prone.

## Totals
- Tests audited: 127 (101 top-level lib, 26 in lib/shared)
- KEEP: 101
- DELETE: 4 (v1-routes list-coverage, event-stream one-speed, plans hours, relative-time duration)
- MERGE: 18 tests into 6 (agent-hints hint table 7->1, agent-hints upload-loop 2->1, update-check dismiss 2->1, v1-api-spec spec integrity 4->1 plus route-files two-way 2->1 (count: 1+10 and 2+3+4 as stated above), v1-routes refusal 2->1)
- REWRITE: 4 (shellCommands, http github refusal, v1-api-spec body types, event-stream timing)
