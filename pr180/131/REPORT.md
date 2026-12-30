# Issue #131: one feature check for each action

Branch `i126-gate`, on `f752a87a`. Commits: `e1d126fd` (PR #166, author kept, needed first because #131 uses its code `unsupported_action` and its formatter), `27cc4592`, and `d963b807` (button color, made after the #132 commit).

Test command (worktree root):

```sh
node --expose-gc --conditions=react-server --test --experimental-strip-types lib/phone/phone-actions.test.ts lib/phone/runner-capabilities.test.ts lib/phone/agent-stream-api.test.ts lib/phone/phone-apps-api.test.ts
```

| ID | Result | Proof |
|---|---|---|
| 131-A1 | Pass. One map, `PHONE_ACTIONS` in `lib/phone/phone-actions.ts` | 12 tests `131-A1, A4`: each row passes with exactly its own capabilities, and is refused without each |
| 131-A2 | Pass. A runner without `apkUpload` lists apps | `before.txt` (refused), `after-131.txt` (ok). The test is in the new `phone-actions.test.ts`, not in `runner-capabilities.test.ts` |
| 131-A3 | Pass in tests. **The real call on a limited runner comes from the live chat** | Rows `restart`, `clear_data`, `install_flags`; test "apps/open with restart or clear_data needs a runner with appReset" |
| 131-A4 | Pass. A refused request: 1 `/health`, 0 runner calls, tickets, claims, releases and quota writes. Login and owner first, with 0 `/health` | Same 12 tests, and "login and owner come before the feature check" |
| 131-A5 | Pass with a fake runner. **Real phone: live chat** | Matrix below, `panel-131.txt`, 64 pictures in `panel/` (they show the final texts of #132), `stream-after.txt` |
| 131-A6 | Pass in a test: 20 lists, one create, 25 chunks and `complete` ask `/health` once. **Real phone: live chat** | Test `131-A6` |
| 131-A7 | `pnpm lint` exits 0 (`lint-131.txt`). 171 tests in 11 files pass (`tests-131.txt`). Full suite and `pnpm build`: orchestrator | |

`break-131.py` breaks 20 rules one at a time: 20 caught (`break-131.txt`). Run it at `27cc4592`: #132 moved some of the lines that it changes.
Repeat the tables with `node --conditions=react-server --experimental-strip-types baseline.mjs <worktree>`.

## Matrix (current runner that lacks the capability)

| Action | Needs | Dashboard | API | CLI |
|---|---|---|---|---|
| App list | `appsInventory` | text in the list area | 422 | no command |
| Open | `appLaunch` | control off, with the reason | 422 | no command |
| Open with `restart` / `clear_data` | also `appReset` | no control | 422 | no command |
| URL install | `urlInstall` | control off, with the reason | 422 | no command |
| Upload | `apkUpload` | control off, with the reason | 422 | prints the API text |
| `-g`, `--abi` | also `apkInstallFlags` | no control | 422 | prints the API text |
| File fetch | `fileFetch` | no control | 422 | no command |
| Read or cancel an install | nothing | works | works | works |
| Live feed | `agentStream` | own feed route, not changed | 422 | prints the API text |

An older runner, or one that gives no version with its list: 503 `runner_update_required`. A failed check: 502 `connection_unavailable`.

## Answers

- **Q1.** See the map. All four Apps names came in one commit, `3fc2932`, and none was removed in 93 commits (`history.txt`). Runner 3 had the list without a name. Two commits had `restart` without the name `appReset`. Both are refused as before.
- **Q2.** I tested no new caller. The read-only caller is an agent feed with `control: false`. The existing tests in `scrcpy-hub.test.ts`, `direct-server.test.ts` and `direct-ticket.test.ts` pass: input closes that socket. A new test proves that a refused `control: false` request gets no ticket. The key that opened the feed can still use the Apps API.
- **Q3.** Try again, with its own code. Before, a 502 said "update".
- **Q4.** `GET apps` has a new field, `unavailable`, for a browser session only and only when a control is off. It is in the refused list too. It adds no request.

## Changed on purpose

- Fixtures in `runner-capabilities.test.ts` changed: `get` is gone from the cache, refusals have the API shape `{error, message}`, and the fake runners name the capability that each action needs. The refusal rules in those tests are the same.
- One feature check runs before the claim. The runner call checks again from the kept report, which costs no request.

## Found besides

1. **Fixed: a refused create lost the slot of an install that still runs.** `before.txt` part 2 shows `LOST`. The check now runs before the claim.
2. **Fixed: the live feed also said "update" when `/health` failed.**
3. **Fixed: a refused control was not reachable by keyboard.** It now keeps the focus, with `aria-disabled` and `aria-describedby`.
4. `i126` with the status `incomplete` is merged (`9905cb2b`), and `9a986329` applies the decision below. The conflict was only in `runner-capabilities.test.ts`.

| Report | Older or no version | Current version |
|---|---|---|
| `ok`, capability missing | update | unsupported |
| `incomplete` (no list) | update | try again |
| `failed`, or no answer | try again | try again |

Proof: 10 test rows `131-A5: a report ...` and `no report at all` (c4396d82), test `131-A5: a failed, broken or missing /health`, 4 breaks caught (`break-merge.txt`), 342 tests (`tests-merge.txt`), lint 0 (`lint-merge.txt`).
`break-131.py` and `break-132.py` ran before this merge.

## Not tested

- A real phone, a real `/health`, the full phone page, a real screen reader. The panel ran alone in a small Next app (`panel-fixture/`), in headless Chromium, with fallback fonts.
- Two server processes. The test changes the answer of one fake runner.

## Review round 1

All fixes are on `e75a9089`. Each one has a test that failed first (`review1-failing.txt`, `panel-retry.txt`). `break-review1.py` breaks 12 parts: 12 caught. 25 test files: `tests-review1.txt`. Lint: `lint-review1.txt`.

| Point | Issue | Result | Commit |
|---|---|---|---|
| 1. `fix` lost `-g`, `--abi`, downgrade | #132 | Fixed in both directions | `4715431f` |
| 2. Relay feed had no check | #131 | Fixed in `openFeed`, used by the Vercel route and the Node server | `f33551e3` |
| 3. Only `apps/update` cleared the cache | #130 | Fixed: `closeRunner` forgets, and a finished or failed setup calls it | `dffe472b` |
| 4. `/health` for each ticket without `directChunk` | #130 | Fixed: 20 ticket requests, 1 `/health` | `0d557b7f` |
| 5. Retry button hidden | #131 | Fixed | `deb71bc3` |
| 6. Unused parameter, three control lists | #131 | Fixed: `PANEL_CONTROLS` in `phone-response.ts` | `38bd25b4` |

- **Point 2.** `openFeed` has three callers: the agent route on Vercel, the agent upgrade on Node, and the browser route on Vercel. Only the two agent callers name `live_feed`. The browser relay does not ask (tested). The order is key, owner, kept report, runner socket. The reply before the upgrade is 503, 422 or 502 with JSON. Another user's phone still gets the old empty 503.
- **Point 3.** The forget in the `apps/update` route stays. `closeRunner` also cuts the viewers' streams, so a failed or unfinished update must not call it, but it can have replaced the runner. The route line covers these cases and cuts no stream.
- **Point 3, limit.** A start or an update in another process still clears nothing here. A removed feature can pass for 5 minutes there.
- **Point 5** has no test in the repository: no unit test renders this panel, and `pnpm verify:ui` needs a build. The proof is `panel-fixture/retry.mjs`, run before and after the change.

**Rejected, no change:** 20 app lists in the dashboard ask `/health` 20 times when `urlInstall`, `appLaunch` or `apkUpload` is missing. No released runner lacks these names. The question lets a control come back at once after an update by another process.
