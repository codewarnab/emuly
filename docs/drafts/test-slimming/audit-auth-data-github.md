# Test audit: lib/auth, lib/data, lib/github

Scope: 27 test files. Read-only. Almost all tests protect security, schema, wire format or a domain invariant. Very few are deletable.
A `contract(...)` in hosted-auth.test.ts counts as one test.

## lib/auth

### agent.test.ts
| test | verdict | reason |
|---|---|---|
| setup codes exchange once, store only hashes... | KEEP | key/code hashing, single use, expiry, revoke by owner only |
| findAgentKey writes last_used_at in the background... | REWRITE | spies on SQL text (`startsWith("UPDATE agent_keys SET last_used_at")`). Assert on the stored `last_used_at` values in the real DB. Keep the "write is handed to background" check. |
| device codes start, poll slowly, approve and mint one key once | KEEP | auth flow |
| device codes can be denied or expire... | KEEP | auth flow |
| user codes are normalized and reject ambiguous characters | KEEP | input normalization for approval codes |
| getUser resolves a bearer key first, no fallback to session | KEEP | auth |
| agent keys are blocked from settings and webhook changes | KEEP | security boundary |
| key commands store the key in EMULY_KEY and refuse unsafe keys | KEEP | shell-injection guard |
| client IP ignores spoofed forwarded values | KEEP | rate-limit and security |
| database agent limits allow ten hits per bucket... | KEEP | rate limit |
| agent limits count one IPv6 /64 as one address... | KEEP | rate limit |
| device code cap refuses the 501st non-expired row | KEEP | abuse cap |
| console compares each key's last versions with live ones | KEEP | product contract (outdated-agent banner) |

### auth-storage.test.ts
| test | verdict | reason |
|---|---|---|
| encryption survives serialization, rejects tampered boxes and wrong keys | KEEP | crypto |
| a value copied into another row or column does not decrypt | KEEP | crypto context binding |
| legacy version 1 values without a context still decrypt | KEEP | migration compat |
| async sessions never persist raw cookies, reject expired or blocked users | KEEP | session security |

### bearer.test.ts
| test | verdict | reason |
|---|---|---|
| only a bearer authorization counts as an agent credential | KEEP | auth parsing |

### device-approval.test.ts
| test | verdict | reason |
|---|---|---|
| an agent key cannot approve/deny a device sign-in (parameterized x2) | KEEP | privilege escalation guard |

### last-login.test.ts
| test | verdict | reason |
|---|---|---|
| lastLogin keeps a GitHub username | MERGE -> 1 | trivial. Fold into the next test as one table. |
| lastLogin drops anything that is not a GitHub username | MERGE -> 1 | this is the real value (cookie/HTML injection). Target: one test with both lists. |

### oauth-scope.test.ts
| test | verdict | reason |
|---|---|---|
| sign-in asks GitHub for the codespace scope only | KEEP | product rule: no extra OAuth scope |

### origin.test.ts
| test | verdict | reason |
|---|---|---|
| crossOrigin: only an agent key may omit Origin... | KEEP | CSRF guard, table-driven |

### reencrypt.test.ts
| test | verdict | reason |
|---|---|---|
| rotation re-encrypts old-key and legacy values... | KEEP | key rotation. It also checks that every `*_cipher` column is covered, which guards the AGENTS.md rule. |

### session-reads.test.ts
| test | verdict | reason |
|---|---|---|
| a dashboard page load reads Turso once... | KEEP | speed rule. The spy counts `execute` calls, but the count is the contract. |
| the proxy checks only the cookie format and reads no database | REWRITE | `readFileSync("proxy.ts")` plus `doesNotMatch(/asyncDb\|readSession/)` and `match(/sessionCookieShape\(value\)/)` is a source grep. Keep only the `sessionCookieShape` asserts. For "proxy reads no DB", import the proxy with a throwing `asyncDb` or use an import-boundary lint rule. |

## lib/data

### async-database.test.ts
| test | verdict | reason |
|---|---|---|
| a slow Turso transaction does not block another | MERGE -> 1 | same setup as the file: test. Make a table over `protocol` (libsql: parallel, file: serial). |
| a transaction past the timeout is rolled back and fails | KEEP | rollback/timeout |
| local file: SQLite runs one transaction at a time | MERGE -> 1 | target: the table above |

### coordination.test.ts
| test | verdict | reason |
|---|---|---|
| leases exclude competing work and fence a worker after takeover | KEEP | concurrency invariant |
| released lease is free, row reused, purge removes day-old rows | KEEP | |
| lease completion rejects expired ownership | KEEP | |
| holdLease excludes a second owner until release or expiry | KEEP | |

### database.test.ts
| test | verdict | reason |
|---|---|---|
| request connections require explicit migrations | KEEP | schema gate |
| migrate upgrades a v11 schema to latest on same connection | KEEP | migration path via `migrate()` |
| migration 5 preserves saved allowances | KEEP | data migration |
| migrations preserve v1 phones, credentials, sessions... | KEEP | whole-chain migration. Long, but this is the core regression test. |

### hosted-auth.test.ts (7 contracts, each runs local and, if env set, Turso)
| test | verdict | reason |
|---|---|---|
| failed transaction rolls back, does not block independent write | KEEP | |
| migrations run again without change and keep sessions | KEEP | |
| session rotation in a transaction keeps the old session on failure | KEEP | |
| two token providers share one refresh; rejected refresh ends only that user's sessions | KEEP | partly overlaps github-token.test.ts (same refresh coalescing). The unique parts are the multi-instance lease and the other-user session check. Keep both. |
| webhook delivers once, concurrent tests let one through | KEEP | overlaps lib/webhooks tests. Kept as Turso parity. |
| creation intent commits before GitHub HTTP; failed fan-out rolls back stop | KEEP | |
| poller state and backoff persist across a fresh poller | KEEP | the only test of `poller_retries` |

### hosted-client.test.ts
| test | verdict | reason |
|---|---|---|
| hostedClientFromFiles refuses non-hosted URL or empty token | KEEP | config safety |

### import-database.test.ts
| test | verdict | reason |
|---|---|---|
| import copies users, sessions, ciphers byte for byte; refuses non-empty target | KEEP | |

### phone-deletions.test.ts
| test | verdict | reason |
|---|---|---|
| delete requests stay pending, claim once, finish as done | KEEP | approval flow. Calls `completePhoneDeleteRequest` (see seams). |
| a denied request stays denied | KEEP | |
| an expired request cannot be claimed | KEEP | |
| a failed deletion can be reopened until it expires | KEEP | |
| a request survives the phone row so the agent can see done | MERGE -> 1 | uses the unused `completePhoneDeleteRequest`. Merge with the next test, using `finishPhoneDeleteRequest`. |
| settling a missing phone marks the request done | MERGE -> 1 | target: merged test "request outlives the phone row; finish marks done" |
| agent deletions keep phone name and key name | KEEP | |
| another user's token cannot claim or deny | KEEP | authorization |

### purge-deleted-phones.test.ts
| test | verdict | reason |
|---|---|---|
| deleted phones and their rows go once their hours leave the billing month | KEEP | manual child-row delete (FK off) per AGENTS.md |

### retention.test.ts
| test | verdict | reason |
|---|---|---|
| countdown uses stop time, honors provider expiry... | KEEP | |
| sync honors provider dates, preserves when omitted... | KEEP | |
| Keep it waits for Available, resumes after restart... | KEEP | one weak line: `!JSON.stringify(outgoing).includes("sealed-runner")` can never fail (fixture phones have no runner secret). Delete that line. |
| retention warnings fire once each per stopped period | KEEP | |
| auto-keep starts only opted-in stopped phones... | KEEP | |
| keep API authenticates, rejects foreign phones and cross-site | KEEP | auth and CSRF. Some overlap with phone-api tests. Acceptable. |
| failed stop during Keep it retries... | KEEP | |
| keep refuses active phones and stale stopped state | KEEP | protects user's running codespace |
| manual keep shares interactive rate limit... | KEEP | |
| externally renewed provider expiry gets new warnings | KEEP | |
| GitHub failure or deletion during a keep clears the request | KEEP | |
| auto-stop and auto-keep coexist | KEEP | |

### settings.test.ts
| test | verdict | reason |
|---|---|---|
| settings default to Free... partial updates persist | REWRITE | name mismatch. It also tests the whole PATCH `/v1/settings` HTTP API (401/403/415/400) and the allowance-override rules. Split into data test, API test and `clearAllowanceOverride` test. Content is good. |
| onboarding plan choice sets allowance and replaces manual override | KEEP | |
| Hours field saves validate runtime input... | KEEP | partial overlap with the invalid table in test 1 (different entry point) |
| failed billing_settings write rolls back user_settings | KEEP | |

### usage.test.ts
| test | verdict | reason |
|---|---|---|
| readUsage counts open run, saved allowance, owner only | KEEP | |
| billing countdown adds live phone time once... | KEEP | |
| budget counts mixed cores, clips prior months... | KEEP | |
| UTC calendar months reset at midnight... | KEEP | |
| exhausted budgets clamp remaining hours to zero | KEEP | |
| quotaBlocked holds until a phone starts | KEEP | |

## lib/github

### account-usage.test.ts
| test | verdict | reason |
|---|---|---|
| a dashboard load with unchanged plan does no write, reads together | REWRITE | asserts on SQL fragments (`FROM billing_settings WHERE`, `startsWith("INSERT")`) and `maxPending >= 4`, which pins the exact query count. Keep intent: check `billing_settings` is unchanged (row, `changes()`), and that billing fetch starts before the DB reads finish. Drop the numeric pending threshold. |
| a changed plan is written, and the page shows the new allowance | KEEP | the SQL-count line is redundant with the stored-row check |

### codespace-keepalive.test.ts
| test | verdict | reason |
|---|---|---|
| the keep-alive request has the client id and one activity | KEEP | wire format |
| the keep-alive reply reads Result and Message | KEEP | wire format |

### codespace-tunnel-fetch.test.ts
| test | verdict | reason |
|---|---|---|
| codespace tunnel calls send the GitHub token only through githubApi | REWRITE | greps source of `codespace-tunnel.ts` (`fetch(` regex, count of `githubApi(token, \`/user/codespaces/` ). Brittle (breaks on reformat) but guards a security rule, so do not delete. No test of the `githubFetch` allowlist exists. Replace with a behavior test: `githubFetch` refuses non-GitHub hosts and redirects and times out. Enforce the "no plain fetch" rule with an oxlint `no-restricted-globals`/`no-restricted-syntax` rule on that file. |

### github-billing.test.ts
| test | verdict | reason |
|---|---|---|
| billing separates weighted compute, storage and costs | KEEP | |
| plans map to included compute and storage | KEEP | |
| quota has inclusive 20 percent warning, paid first | KEEP | |
| billing requests documented headers and month; cache... | KEEP | |
| missing scope and rejected billing fall back | KEEP | |

### github-reason.test.ts
| test | verdict | reason |
|---|---|---|
| githubReason sorts each kind of GitHub refusal | KEEP | |
| billing words match the stored-message SQL | KEEP | guards drift between a regex and a SQL string |
| ssoUrl keeps only github.com links | KEEP | security |
| githubRefused gives reason, steps, retry only when it helps | KEEP | lives in `phone/github-refused`. Move the test to lib/phone later. |
| githubRetryAfter uses GitHub's wait only when above 0 | MERGE -> 1 | 3 asserts that restate the code. Add the 0/undefined -> 60 cases to the githubRefused test. |

### github-token.test.ts
| test | verdict | reason |
|---|---|---|
| tokens refresh once, persist encrypted, keep sessions in outage... | KEEP | one very long test. Split by outage and rejection if it grows. It sets `process.env` and does not restore it. |

### github.test.ts
| test | verdict | reason |
|---|---|---|
| GitHub errors parse retry headers, keep rate-limit signals, redact tokens | KEEP | table-driven, includes secret redaction |

## Test-only seams (production code that only tests use)
- `completePhoneDeleteRequest` (lib/data/phone-deletions.ts:101): no caller outside phone-deletions.test.ts. `finishPhoneDeleteRequest` is the one the app uses. Delete the export, or the test should use `finish`.
- `OUTDATED_WINDOW_MS` (lib/data/agents.ts:40): exported, imported only by agent.test.ts. Used inside agents.ts itself. Export is test-only.
- `createAccessTokenProvider({ encrypt, decrypt })` params (lib/github/github-token.ts:29): the only caller that passes them is hosted-auth.test.ts. Production uses `createAccessTokenProvider({ database })` via `getAccessToken`.
- `getAccessToken(userId, { fetch, clock })` options (github-token.ts:133): production callers pass no options. Only tests inject.
- `transaction(client, work, timeoutMs)` third param (lib/data/async-database.ts:21): no production caller passes it. Only async-database.test.ts. Low cost, but test-only.
- `findAgentKey(..., background)` is used in production (lib/auth/agent.ts:29), so it is not a seam.
- Weak: `normalizeUserCode` is exported but used only inside agents.ts (and the test). Public-API coverage via `approveDeviceCode` already exists, so the direct test is a small duplicate. Kept because of the input-parsing edge cases.
- Not seams (have real callers): `importDatabase`, `hostedClientFromFiles`, `purgeOldLeases`, `leaseHeld`, `holdLease`, `independentWork`, `isLegacy`, `openWithKey`, `sessionCookieShape`, `noteClientVersion`, `encodeActivity`/`decodeActivity` (internal use only, export is for the test, but pure wire functions).

## Totals
- Tests audited: 94 (auth 26, data 51, github 17)
- KEEP: 82
- DELETE: 0
- MERGE: 7 tests -> 3 (last-login 2->1, async-database 2->1, phone-deletions 2->1) plus 1 test (githubRetryAfter) absorbed into github-reason's githubRefused test
- REWRITE: 5 (agent findAgentKey background-write, session-reads proxy grep, settings name mismatch/split, account-usage SQL spy, codespace-tunnel-fetch source grep)
