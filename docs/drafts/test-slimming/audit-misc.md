# Audit: diagnostics, feedback, webhooks, webmcp tests (read-only)

## lib/diagnostics/state-usage.test.ts
| test | verdict | reason |
|---|---|---|
| state counts are anonymous: no id, message or time of day is stored | KEEP | privacy invariant, stored rows |
| GitHub failures map to fixed codes | KEEP | public `stateErrorOf` is used by phone-mutations; wire/error-code contract |
| state report hides groups with fewer than 10 samples | KEEP | k-anonymity invariant |
| a slow or broken database never slows a state change | REWRITE | wall-clock `< 50 ms` is flaky; assert `record()` returns synchronously and `settled()` does not reject, no timer |

## lib/diagnostics/meter-bytes.test.ts
| test | verdict | reason |
|---|---|---|
| response with content-length returned as is | KEEP | public contract |
| streamed body unchanged, counted once | KEEP | stream wrapper contract |
| client that cancels still counts bytes | KEEP | real regression class |
| no body counts zero out | KEEP | edge, tiny (could MERGE into first as table) |

## lib/diagnostics/api-usage.test.ts
| test | verdict | reason |
|---|---|---|
| stored rows hold route templates, never real ids | KEEP | privacy |
| stored client and auth come from headers only | KEEP | privacy / classification table |
| counts are anonymous (no id, key, path, time of day) | KEEP | privacy; the `"T"` sentinel inside the secrets loop is awkward, tidy only |
| patterns: retry, poll, screenshot burst, unknown route | KEEP | behaviour contract |
| time to update: first old call, first newest call | KEEP | metric semantics |
| old_cli: CLI hash not this server's | KEEP | contract. Name mismatch: stored pattern is `old_cli`, `apiPatterns` lists `old_client` (check which is real) |
| reports hide groups with fewer than 10 samples | KEEP | k-anonymity. Near duplicate of state-usage one but different module |
| a slow or broken database never slows or breaks a request | REWRITE | same flaky timer as state-usage; same fix. MERGE idea: share one helper across both files |
| bytes per day and route are summed | KEEP | aggregation contract |

## lib/diagnostics/diagnostics.test.ts
| test | verdict | reason |
|---|---|---|
| telemetry admission rejects unknown fields... | KEEP | security / admission schema |
| remote delivery commits cursor, dedupes, cannot overwrite terminal | KEEP | integrity invariant |
| a stop closes a startup booted as succeeded / cancelled | KEEP | domain rule |
| cursor write fail rolls back, concurrent deliveries count once | KEEP | transactional regression |
| measurement executes once, survives broken storage, disable stops writes | KEEP | resilience contract (uses `DROP TABLE`, acceptable) |
| browser ingestion binds milestones to owned attempt | KEEP | auth/origin/ownership. Long; could SPLIT, not delete |
| batch of browser reports stored in one request | KEEP | wire format |
| attempt issued on one instance accepted on another | KEEP | security (MAC, expiry). Uses `createPhoneObservations` seam |
| local exports omit private linkage | KEEP | privacy / schema invariant |
| slow diagnostics DB never slows request | REWRITE | `< 100 ms` wall clock with 300 ms proxy; flaky on loaded CI; assert ordering with a gate promise instead |
| quiet viewing session ends from stored steps | KEEP | state machine |
| health counters flush to total and today's row | KEEP | mutates global `diagnosticHealth`; fine but order-dependent |
| write failures map to a fixed class, never the message | REWRITE | tests an export used only by tests (see seams); cover via a failing write and read `diagnosticHealth.writeFailures_*`, or keep and accept as a security-relevant mapping |

## lib/feedback/userjot.test.ts
| test | verdict | reason |
|---|---|---|
| no project id turns UserJot off | KEEP | config gate |
| identity token is a valid HS256 JWT | KEEP | auth, wire format |
| feedback input is checked field by field | KEEP | input validation |
| submit syncs the member, then posts as that member | KEEP | wire contract; uses `fetchImpl` seam (see seams) |

## lib/webhooks/webhooks.test.ts
| test | verdict | reason |
|---|---|---|
| signatures match independent HMAC, reject tampering | KEEP | crypto |
| SSRF refuses private literals... | KEEP | security |
| fan-out honors ownership, encrypted secrets, no credentials in payloads | KEEP | security. Very long, 20+ asserts; SPLIT would help, not required |
| outbox persists five retry delays across restarts | KEEP | contract |
| only failures disable after three days | KEEP | domain rule |
| delivery rechecks DNS after registration | KEEP | SSRF / DNS rebinding |
| API enforces auth, origin, ownership, validation | KEEP | security |
| local receiver verifies signatures, refuses redirects, aborts stall | KEEP | real network, SSRF |
| poller flushes endpoints without phones, no overlap | KEEP | integration regression |
| phone operations enqueue lifecycle events once | KEEP | integration; big and coupled to GitHub mock call shapes (`path.endsWith`), fragile but valuable |
| synchronous tests sign, persist, rate limit | KEEP | contract |
| synchronous test reports HTTP/network failures, refuses rebinding | KEEP | security |
| sync test and outbox tick attempt delivery once | KEEP | race regression |
| delete removes rows, disable cancels pending, 30 day retention | KEEP | data lifecycle |

## lib/webmcp/tools.test.ts
| test | verdict | reason |
|---|---|---|
| connect_agent opens GitHub sign-in and returns | KEEP | auth flow |
| connect_agent opens link page, then waits for human click | KEEP | auth flow |
| connect_agent never approves | KEEP | security invariant |
| connect_agent asks for the plan on welcome page | KEEP | contract |
| create_phone creates and waits until ready | KEEP | contract. `calls.length === 4` is coupled to poll count; drop that line |
| create_phone stops waiting after 10 minutes | KEEP | contract; fake clock |
| manage_phone finds only phone and starts it | KEEP | contract |
| manage_phone asks which phone when several | KEEP | contract |
| get_status gets phones and usage in one call | KEEP (weak) | mostly mirrors the mocked route bodies; only value is the one-call aggregation shape |
| update_settings drops agent_delete_phones | KEEP | security rule |

## Test-only seams
- `writeFailureClass` (lib/diagnostics/diagnostics.ts:29) is exported. Only other use is inside diagnostics.ts. Export is test-only.
- `createPhoneObservations` (lib/phone/phone-observation.ts:23) is exported. Production calls `phoneObservations` only. Test uses it to build two instances that share no memory. Legitimate need, but test-only export.
- `signIdentity(..., now = Date.now())`: production (app/(app)/layout.tsx) never passes `now`. Test-only param.
- `submitFeedback` option `fetchImpl`: route passes only `client` and `idempotencyKey`. Test-only param.
- `serverCliHash(read = ...)`: no caller passes `read` (client-outdated.ts, api-usage.ts, test call with no args). Test-only default param, unused even by the test.
- `ApiCall.now` and `now` args on `usage.record`, `usage.bytes`: only tests pass them (routes use the wall clock). Test-only.
- `StateChange.now` / `since`: check production callers in phone-mutations.ts; the test passes `now`. Probable test seam (not fully proven).
- `createWebhookOutbox` options `send`, `resolve`, `timeoutMs`; `createWebhookService` options `resolve`, `deliver`, `clock`: webhook-control.ts passes none of `send`, `timeoutMs`. `send`/`timeoutMs` test-only; `resolve` serves SSRF test.
- `createTools` `ToolDeps` (fetch, sleep, now, navigate...): the whole object is injected, production builds it once. Reasonable DI, not a pure test seam.
- `createStateCounts` / `createApiUsage` `schedule` param: production passes it; not test-only.

## Totals
- Tests audited: 58 (state-usage 4, meter-bytes 4, api-usage 9, diagnostics 13, userjot 4, webhooks 14, webmcp 10)
- KEEP: 54 (get_status is weak but kept)
- DELETE: 0
- MERGE: 0 required (optional: meter-bytes "no body" into first test; two slow-database tests share one helper)
- REWRITE: 4 (three flaky wall-clock "slow database" tests, plus the writeFailureClass test on a test-only export)
