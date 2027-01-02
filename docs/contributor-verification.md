# Evidence and review

Use this guide with the [contributor review workflow](../.github/CONTRIBUTING.md#contributor-review-workflow).
Only PRs opened by `codewarnab` are exempt from that workflow. A commit by that
account or a maintainer reviewing someone else's PR does not qualify.

## Before editing

Read the whole issue, including any evidence section. For each requirement,
identify the existing test, the gap and the check you will run. Capture the
baseline on the target branch before editing when a comparison is required.
Record the commit, setup and inputs so someone else can repeat the check.

## Follow the caller

Start where the user starts. For a CLI flag, inspect the request it sends. For
a dashboard action, check which handler receives it. Follow the request through
the API and feature checks to the runner when relevant. Check the response the
caller sees, including errors. A passing helper test cannot show that the actual
route calls the helper.

## Checks by change

Use only the rows that apply, alongside the issue's evidence requirements.
Use the [architecture guide](architecture.md) to locate the relevant callers.

| Change | What to verify |
| --- | --- |
| Shared server logic | Compare the result for each affected dashboard, API and CLI caller. |
| Runner behavior | Check a current runner, an older runner and an unavailable runner. Record the version that answered each live trial. |
| Phone creation | Compare omitted fields, explicit choices and previously saved settings. |
| Async operations | Overlap requests, cancel one and deliver a late response. Check the final state and side effects. |
| Error handling | Trigger the failure and follow the recovery instructions from that state. |
| Streaming | Force direct and relay separately. Confirm which path carried frames, then check reconnects and multiple viewers. |
| Setup | Check fresh creation, wake and an update of an existing phone. Compare the saved configuration before and after. |
| Performance | Compare equivalent workloads and report resource costs and regressions alongside timings. |
| Documentation | Run changed commands as written in a suitable test environment and check the actual result. |
| Refactoring | Compare observable results before and after, including failures. |

## What counts as evidence

**Fixture tests** use controlled inputs, such as a temporary database or a fake
server. They can prove which request the CLI sends. They cannot prove that Android
installed an APK.

**Live trials** exercise the actual service. For a phone trial, an Emuly emulator
is sufficient. Follow [Self-host Option B](SELF-HOST.md#option-b-local-without-docker).
This uses your GitHub Codespaces hours. Stop each test phone when finished, even
if the trial fails.

1. **Match the issue.** Use the requested commands, sample sizes, environments
   and screenshot dimensions. If it asks for five fresh agents per version,
   record each agent's result separately. Disclose any deviations.
2. **Compare like with like.** Run the baseline and your change with the same
   inputs, environment and timeouts. Record both revisions, commands, exit codes,
   outputs and exact failures. Call a failure pre-existing only if you reproduced
   it on the baseline. If you cannot compare, mark the cause unknown.
3. **Prove the test catches the bug** when requested. Deliberately break one
   behavior locally, record the failing test name and error, undo only that
   deliberate change and rerun the same test. Record the final result. Keep
   the deliberate break out of your commits.
4. **Save the findings** at the exact path requested by the issue, usually
   `docs/evidence/<number>-<slug>.md`. When requested, make this file a separate
   first commit before committing the implementation. If the issue welcomes
   evidence alone, you can submit just that commit and describe what remains.

Never invent results. Before committing or uploading, redact secrets, personal
data and Codespace names from commands, logs, screenshots and every video frame.

## Screenshots and recordings

Use the existing [pr-assets branch](https://github.com/codewarnab/emuly/tree/pr-assets)
even when an older issue says to drag files into the PR. Open a draft first to
get the implementation PR number. For PR #123, put files in `pr123/`, for example
`pr123/before.png` and `pr123/after.png`. Keep them off the implementation branch,
`main` and `dev`.

**If you can push to the upstream branch**, add only the requested files to
`pr-assets`. Otherwise, use a separate media PR from your fork.

1. In a separate checkout, fetch the upstream `pr-assets` branch and check out
   that revision. Use the same `pr-assets` branch name on your fork. If your
   fork only has `main`, copy the upstream `pr-assets` branch to your fork first.
2. Commit only the redacted files under the implementation PR's folder. Push to
   your fork's `pr-assets` and open a PR targeting **codewarnab/emuly:pr-assets**.
   Check the base branch and changed files before submitting.
3. Link the media PR from the draft so the maintainer can merge the files.
   After that merge, verify each file opens and link it in the implementation
   PR using `https://raw.githubusercontent.com/codewarnab/emuly/pr-assets/pr<number>/<file>`.

## Worked examples

These examples show what to check. Record your own observations and follow the
full requirements of the issue you picked.

### Bug fix — an unsupported APK upload

For [#132](https://github.com/codewarnab/emuly/issues/132), try uploading when
the runner lacks `apkUpload` but supports `urlInstall`. Save the original API
status, error code and advice. Repeat on the branch. If the reply suggests a URL,
try it as the same caller and confirm the app installs. Repeat with URL access
denied to check the suggestion disappears. Include the actual replies and any
additional trials requested by the issue.

### Refactor — pointer tracking

For [#136](https://github.com/codewarnab/emuly/issues/136), keep the existing
captured-drag clamping test. On both branches, start a drag and move focus away.
Compare the outgoing messages in order. Each active pointer should receive a
cancel at `x: 0, y: 0`. Start another drag and check the released ID is available.
Record any pre-existing odd behavior separately so the refactor stays focused.

### Documentation — waiting for a phone

For [#145](https://github.com/codewarnab/emuly/issues/145), follow the example
in CLI help with a test phone ID. Check the requested URL. A request to
`/v1?route=...` fetches documentation. Waiting for readiness requires a request
to `/v1/phones/<id>?wait_for=ready`. Record the source line, command, exit code
and response. Run the corrected example exactly as a reader would.

### Evidence only — historical CLI requests

If submitting only findings for [#150](https://github.com/codewarnab/emuly/issues/150),
compare `bin/emuly.mjs` at `9268477` and `ed0b1c1`. Record the body for
`emuly create` with no flags, then show which version accepts `--play-store`
and what it sends. Compare the keys with [CREATE_FIELDS](../lib/phone/phone-api.ts).
Put the results in the requested evidence file. Use `Refs #150` and identify
the remaining implementation work so merging the findings leaves the issue open.

## Independent reviews

Choose the most demanding row that applies. Include any extra checks the
issue requests. The `codewarnab` PR exception above still applies.

| Change | Required passes |
| --- | --- |
| Typo or formatting only | None |
| Small documentation correction | Verification |
| Bug fix or other substantial change | Issue compliance, correctness and verification |
| Any production behavior change, even a small fix | Those three plus integration |
| Refactor with no behavior change | Issue compliance, correctness, verification and simplicity |
| Feature, or a refactor that changes production behavior | All five |
| Large, cross-layer or security-sensitive change | All five |

### Run the reviews

1. Compare the final diff with the issue and remove unrelated changes. Include
   new files, tests and evidence in the diff reviewers receive.
2. Give each pass to a fresh agent or an independent human reviewer. Supply the
   original issue, final diff and one prompt below. Leave out your conclusions
   and other reviewers' findings. Run passes in parallel where supported.
3. Ask reviewers to inspect relevant surrounding code and report file and line,
   impact and a reproducer where possible. Record what they checked even if
   they found no issues.

| Prompt | Focus |
| --- | --- |
| [Issue compliance](../.github/review-prompts/issue-compliance.md) | Missing requirements, tests or evidence |
| [Correctness](../.github/review-prompts/correctness.md) | Boundaries, compatibility and permissions |
| [Verification](../.github/review-prompts/verification.md) | Tests that can pass with broken code and results others cannot reproduce |
| [Simplicity](../.github/review-prompts/simplicity.md) | Unrelated edits, unnecessary abstractions, duplication and the [design principles](design-principles.md) |
| [Integration](../.github/review-prompts/integration.md) | Whether real callers reach the change and receive the expected result |

### Common causes of past bugs

We traced 17 bug issues to the commits that introduced them. Most bugs were in
the feature from its first commit. These five causes explain most of
them, and the prompts above ask about each one. Check your own diff for them
before you request a review.

| Cause | Prompt | Examples |
| --- | --- | --- |
| The real reason for a failure is lost or wrong | Integration | [#88](https://github.com/codewarnab/emuly/issues/88), [#183](https://github.com/codewarnab/emuly/issues/183), [#188](https://github.com/codewarnab/emuly/issues/188) |
| A change does not reach every reader | Integration | [#102](https://github.com/codewarnab/emuly/issues/102), [#103](https://github.com/codewarnab/emuly/issues/103), [#158](https://github.com/codewarnab/emuly/issues/158) |
| A weak sign counts as proof that a step finished | Correctness | [#161](https://github.com/codewarnab/emuly/issues/161), [#170](https://github.com/codewarnab/emuly/issues/170), [#179](https://github.com/codewarnab/emuly/issues/179) |
| Two requests pass the same check | Correctness | [#160](https://github.com/codewarnab/emuly/issues/160) |
| An assumption about a tool was never tested | Verification | [#49](https://github.com/codewarnab/emuly/issues/49), [#77](https://github.com/codewarnab/emuly/issues/77) |

Each issue has a comment with the cause, the commit and the prevention steps.

### Report the outcome

In the PR, list each pass, finding, decision and reason. For accepted findings,
link the fix and rerun affected checks. Explain rejected findings. After a
material change, repeat the affected passes on the updated diff and record the
new results. Link the supporting evidence.

Self-review does not count. If a required reviewer is unavailable, disclose
the missing pass under **Not tested**. Keep review results separate from
behavior experiments. Three code reviews cannot replace a requested trial
with five fresh agents on each version.

## Not tested

End the PR description with a **Not tested** section. Write **None** if you
verified everything applicable. For each gap, state what you skipped, why,
what you tried and whether it blocks review.

Keep the PR in draft while mandatory evidence is missing. Listing a gap does
not waive it. If the issue explicitly accepts a documented limitation, cite
that instruction. Otherwise, ask the maintainer for a decision with the exact
blocker. Keep the item visible until you supply the evidence or link an
explicit maintainer waiver.
