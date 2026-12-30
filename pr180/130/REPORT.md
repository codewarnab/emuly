# Issue #130: capability cache

Base `a41d3f9`. Branch `i126-cache`, commits `d5c05b21` and `677130c7`. The second adds the `incomplete` status.

Test command, used for all rows (run in the worktree):

```sh
node --expose-gc --conditions=react-server --test --experimental-strip-types lib/phone/runner-capabilities.test.ts lib/phone/agent-stream-api.test.ts
```

| ID | Result | Proof |
|---|---|---|
| 130-A1 | Pass. A runner with only streaming: 20 calls before, 1 after | `before.txt`, `after.txt` (`node --experimental-strip-types baseline.mjs <worktree>`). Tests `130-A1` |
| 130-A2 | Pass. Limit 1,000, oldest entry leaves. The key has the user id | Tests `130-A2` |
| 130-A3 | Pass. A failed, malformed or incomplete reply gives nothing and is not kept | 9 tests `130-A3` |
| 130-A4 | Pass in unit tests and in a small Next build. Longest delay for a removed feature: 5 minutes from the `/health` request | Tests `130-A4`, `bundle-sharing.txt` |
| 130-A5 | Pass. A new action works on the next call, with no `forget`. The upload chunk test passes unchanged | Tests `130-A5`, "the Apps runner call asks /health once over 3 upload chunks" |
| 130-A6 | **Not done here. The live chat does it.** | None |
| 130-A7 | `pnpm lint` exits 0. 93 tests in 6 files pass. Full test suite and `pnpm build`: **not run here, the orchestrator does them** | `lint.txt`, `tests.txt` |

I broke each fix once: 18 breaks, 18 caught. See `break-each-fix.txt`; repeat with `python break-each-fix.py` in the worktree.

## `/health` calls in fixture tests

| Case | Before | After |
|---|---|---|
| 20 `get` calls, current runner | 1 | 1 |
| 20 `get` calls, no `fileFetch` | 20 | 1 |
| 20 `get` calls, streaming only | 20 | 1 |
| 20 `get` calls, `{ "ok": true }` only | 20 | 20 |

By reading the code: a refused stream ticket on an empty cache asked twice before. It asks once now.

**One case costs more.** A runner with `apkUpload` and `fileFetch` but without `directChunk` was kept for 5 minutes. Each request for a direct upload ticket now asks `/health` again. This is one request for each ticket, not for each chunk. A current runner has `directChunk`, so it does not pay.

## Answers

- **Q1.** Before, `apps/update` cleared only the Apps cache. The stream cache was not cleared; it asked again when `agentStream` was missing. Now both use one instance, `runnerCapabilities` in `lib/phone/phone-runner.ts`, so one `forget` is enough.
- **Q2.** The scheduler cannot clear a cache in another process, and it does not try. The caller names the capabilities that it needs. If a kept report lacks one, the runner is asked again before the refusal. This also covers two Vercel instances.
- **Q3.** The same rule. An old runner's report is kept, but no refusal uses it without a new `/health` request.
- **Q4.** `{ "ok": true }` with no `capabilities` is incomplete: no permission, not kept. An empty list is valid: the runner says that it has no feature. It is kept and permits nothing. A list with an item that is not a string is malformed. `ok` must be `true`.

## Does Next share one instance?

I built a small Next 16.5.3 app with the real `runner-capabilities.ts` (`bundle-fixture/`), and ran it in production mode in one process.

- Two route handlers got the **same** module copy. So the two old caches existed because the code made two, not because of Next.
- A page got a **second** copy. With a store in the module, a `forget` in a route did not clear the page's entry. With the store on `globalThis`, it did.

Today only route handlers use the cache. The `globalThis` store keeps it correct if a page uses it later. Only data is shared, so a hot reload runs new code.
To repeat: copy `bundle-fixture/` to `<worktree>/.fixture130`, change `root` in `next.config.mjs`, then run `next build` and `next start` there. Delete the folder after.

## Limits that stay

- A removed feature passes for at most 5 minutes in each process. `apps/update` clears only the process that serves it. Vercel can have more than one.
- `forget` for one phone also stops the storage of answers that are on their way for other phones. This costs those phones one more `/health` each.
- If the new `/health` request fails, that call is refused, but the kept report stays until its 5 minutes end. Calls that need only its capabilities continue.
- `apps/update` now also clears the entry when setup fails or throws, because setup can fail after it replaced the runner. No unit test covers this line in the route.

## For #131

`runnerCapabilities.report(userId, id, needs)` returns `{ status: "ok" | "incomplete" | "failed", version, capabilities }`. `get` returns only the list.

| Case | How to see it |
|---|---|
| Try again | `status` is `failed`, or `incomplete` with a current `version`, or the call throws ("Phone is not available", network errors) |
| Update | `version` is less than `RUNNER_VERSION`. Also `incomplete` with an old or absent `version`: the first runners sent no list, and the very first sent no version (`907cf8e7`) |
| Unsupported | `status` is `ok`, `version` is current, and the capability is missing |

- `status: "ok"` can have `version: null`. #131 must choose the answer for that.
- The gate still says `runner_update_required` for a failed `/health`, as before. I did not change its rules.
- `appsRunnerGate` now has a list of needs with feature names. The refusals and their texts are the same.

## Not tested

- No real phone, no real `/health`, no real scheduler update (130-A6).
- The full test suite and `pnpm build` of the repository.
- The real Apps and stream routes together. The small Next app proves the sharing, not the route wiring.
- Two Vercel instances.
- No independent review pass.
