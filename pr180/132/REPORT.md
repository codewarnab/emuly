# Issue #132: refusal texts and alternatives

Commits on `i126-gate`: `e1d126fd` (PR #166, author `sumitkhond111-del` kept, without its runbook version line) and `ec47b707`.

**`AGENT_RUNBOOK_VERSION` must go up** (orchestrator). The skill files changed. `RUNNER_VERSION` does not: no file in `phone/` changed.

Test command (worktree root):

```sh
node --expose-gc --conditions=react-server --test --experimental-strip-types lib/phone/phone-actions.test.ts lib/phone/phone-response.test.ts lib/phone/phone-link.test.ts lib/agent-help.test.ts lib/emuly-cli-install-flags.test.ts
```

| ID | Result | Proof |
|---|---|---|
| 132-A1 | Pass. `422 unsupported_action`, with the action in plain words | 10 tests `132-A1, A2`. On `main` the same call says "update": `before.txt` part 4, `after-132.txt` part 4 |
| 132-A2 | Pass. A suggestion only when the runner has it and this caller can use it | Same 10 tests, with and without the alternative, for an agent and for the dashboard |
| 132-A3 | Pass. Old runner: `runner_update_required`. Failed check: `connection_unavailable`, also when the failed reply names an old version. A runner that sends no list and an old or no version: `runner_update_required`. 401 and 404 keep their codes and get no suggestion | Tests `132-A2: a caller without the right`, `132-A3`, `131-A5` |
| 132-A4 | Pass. `parsePhoneError` keeps the code and the message | Checked in each of the 10 tests |
| 132-A5 | **Not done here: the live chat runs the agent trial** | Reply bodies below |
| 132-A6 | **Not done here: the live chat tries each suggested way on a phone** | List below |
| 132-A7 | Pass in a test app with a fake runner, 375 and 1280 px, light and dark. **Phone page: live chat** | `panel/`, `panel-132.txt` |
| 132-A8 | `error-codes.ts`, `errors.md`, `apps.md`, `live-feed.md`, `notices.md` and the API spec are updated. `pnpm lint` exits 0. 332 tests in 18 files pass (`tests-132.txt`), 342 after the merge of `i126` (`tests-merge.txt`). Runbook version, full suite and `pnpm build`: orchestrator | `lint-132.txt` |

`break-132.py` breaks 13 rules one at a time: 13 caught (`break-132.txt`).

## Exact replies for the trial (upload create, agent key, runner without `apkUpload`)

These are the bodies before `agent-help.ts` adds its fields. The live chat must save the full replies.

Old, status 503:
```json
{"error":"runner_update_required","message":"Apps needs a newer phone runner. POST /v1/phones/p1/apps/update and repeat it until it returns {\"status\":\"ready\"}, then retry. If it fails, stop and start the phone."}
```
New, status 422:
```json
{"error":"unsupported_action","message":"Uploading an APK is not supported on this phone. Install the app from a public HTTPS link instead.","fix":{"method":"POST","path":"/v1/phones/p1/app-installs","body":{"source":"url","key":"<new uuid>","url":"<public HTTPS link to the APK>"}}}
```

## Suggested ways to try on a phone (132-A6)

| Refused | Suggested | Only when |
|---|---|---|
| Upload | `app-installs` with `source: url` | `urlInstall`. With `-g` or `--abi`, also `apkInstallFlags` |
| Link install | `app-installs?direct=1` with `source: upload` | `apkUpload` and `directChunk`, so the daily relay limit cannot refuse it. Flags as above |
| `clear_data` | `adb shell pm clear <package>`, then open | agent key, `adbPassthrough` |
| `restart` | `adb shell am force-stop <package>`, then open | agent key, `adbPassthrough` |
| All others | nothing | |

- The panel gets the text only. An agent also gets `fix`, the exact call. The CLI prints the text and the method and path of `fix`.
- With both `restart` and `clear_data`, the reply names `clear_data`, because `pm clear` also stops the app.
- A `fix` with a `<...>` value that is sent unchanged gets 400. It cannot install a wrong file (tested for the link).

## Answers

- **Q1.** On `main`, `apps/update` returns `ready`, the action is still missing, and the reply says "update" again: an agent can loop. Now the updated runner is current, so the second reply is `unsupported_action` with no `apps/update` in it. Test `132-A3`.
- **Q2.** `unsupported_action`. A failed check uses the present code `connection_unavailable`.
- **"URL access denied".** No policy here denies links to one caller. It can mean: no `urlInstall` (no suggestion), a refused request, 401, 403 or 404 (no suggestion), or `private_url` for one address, known only after the link is sent.

## PR #166

I used the code, its formatter, its test and its `errors.md` section. Its sentence form is kept. Its `unavailable` and `forbidden` reasons are gone: a failed check uses `connection_unavailable`, and permission errors never reach the formatter. Its second function is gone, because nothing needed it.

## Found besides

1. **Fixed: an HTML error page from GitHub's port proxy said "update".** `apps()` in `phone-link.ts` now gives `502 connection_unavailable`. `links()` and `recording()` keep the old form, as decided.
2. Other routes (adb, `ui`, TalkBack, system) still say `runner_update_required` for a current runner. They are not in this issue.
3. A runner whose number is current but whose files differ gets `unsupported_action`. An update could help only if somebody changed the runner without a new `RUNNER_VERSION`.

## Not tested

- A real phone, the agent trial, a real screen reader, the full phone page.
- An upload suggestion where the direct port is off on the server and the relay limit is used up. The upload then gets its own 429.
- No independent review pass.

## Review round 1

The suggested install dropped `grantPermissions`, `abi` and `allowDowngrade`, in both directions. `errors.md` tells an agent to send `fix`, so the app installed without them and the reply was a success. `4715431f` copies them. Two test rows with all three options failed first. The live chat should try one suggestion with `-g`.
