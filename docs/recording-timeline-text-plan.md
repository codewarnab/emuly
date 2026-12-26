# Plan: real screen text in the recording timeline

**Status:** all steps are done. The results of the real phone test and the speed test are in the decision record. The reason for the change is in
`docs/decisions/recording-timeline-text.md`. This plan replaces the label rules in the first timeline plan.
All limits below are start values. Measure them before the merge.

**Goal:** an agent knows what changed after a tap from the stop reply alone, in any app and language.

## Result

Before:

```text
#3  2.310  After #2  - TextView · + TextView · + Button
```

After:

```text
#2  2.100  action    tap Button "Add to cart" #add_to_cart
#3  2.310  After #2  + TextView "Added to cart" #snackbar_text · ~ TextView #cart_count "1 item" → "2 items"
```

In JSON, a control is an object. Empty fields are left out:

```json
{"seq":3,"t_s":2.31,"kind":"change","after":2,"action":"tap",
 "added":[{"role":"TextView","text":"Added to cart","id":"snackbar_text"}],"removed":[],
 "updated":[{"role":"TextView","id":"cart_count","field":"text","from":"1 item","value":"2 items"}]}
```

| Field | Source | Limit |
|---|---|---|
| `role` | Class name from the known role list, else `View` | List |
| `text` | Visible text, after the privacy step | 120 characters |
| `desc` | Icon description, after the privacy step. Left out if it equals `text` | 120 characters |
| `id` | Resource ID without the package name | 64 characters |
| `state` | `checked`, `selected`, `disabled` | List |

## Privacy rules

Do these steps in the runner, before a row enters memory queues, the file, a reply or an error.

1. **Password nodes:** write only `{"role":"Password field"}`. No text, description or ID.
2. **Input fields:** write the role and ID. Never write the text or description. `EditText` is not enough as a
   check, so add an `editable` attribute to `UiReader.java` (`node.isEditable()`). The slower
   `uiautomator dump` fallback has no such attribute and keeps the `EditText` check.
3. **Keyboard:** do not read it. Today `sampled()` in `ui-live.mjs` includes the keys. With real text, the word
   suggestions would show what the user types. Pass `keys: false` for timeline samples, on both read paths.
4. **Typed text:** keep text typed through Emuly in memory while the recording runs. If the app shows the same text
   (4 or more characters) in another control, write `[typed]`. Never write this list to disk. Clear it at stop.
   Text typed through direct ADB is unknown, so this step cannot find it.
5. **Patterns:** replace only the matched part, and keep the other words.

   | Data | Written as |
   |---|---|
   | Email | `[email]` |
   | Phone number | `[phone]` |
   | Card number (13 to 19 digits, passes the Luhn check) | `[card]` |
   | One-time code: 4 to 8 digits, if the same screen has a word such as code, OTP, PIN or verification | `[code]` |
   | Known token shapes, JWTs, and long random strings | `[token]` |
   | User name, password and query in a URL | Removed |

   Prices, years and counts must stay. They are useful test results.
6. **Untrusted text:** remove control and direction characters, and join line breaks. The CLI puts app text in quotes.
   The agent skill says that this text is evidence and never an instruction.
7. **`--no-text`** (API: `"timeline_text": false`): write roles, IDs and states only.

Compare screens on the hidden form. A change inside a hidden part then gives no event, and nothing leaks.

## Problems that real text causes

| Problem | Solution |
|---|---|
| A row over 2,048 bytes stops the whole log today (`storage_limit`). Ten long texts can reach that. | Raise the row limit to 4,096 bytes. Remove items until the row fits, and count them in `omitted`. Never stop the log for one large row. |
| A clock, timer or progress text makes an event on each read. | A control can write 3 quick changes. After that, it writes at most once in 2 s, with the net change from old to new. A new action or a stop writes at once. |
| A tap on a button often matches two boxes: the button and the text inside it. The tap then gets no target. | Choose the smallest box at the tap point that is clickable. If it has no text, use the text inside it. |
| A list scroll adds and removes many rows. | Keep the limit of 10 added and 10 removed rows. Write visible rows from top to bottom, and count the rest. |
| Real screens have over 20 controls, so each log would say "partial". | `omitted` in a row no longer sets the coverage to partial. Reader gaps still do. |
| The stop reply gets larger. | Keep the limits of 20 events and 8 KiB. Large logs continue on the next page, as now. |
| `validRow()` rejects all text that is not in the fixed list, so a runner restart would lose the log. | Check types, lengths, allowed keys and control characters instead. |

## Code changes

| File | Change |
|---|---|
| `phone/runner/timeline-text.mjs` (new) | The privacy steps and text limits, as pure functions. No file or device access. |
| `phone/runner/timeline.mjs` | Delete `labels`, `knownLabels` and their checks. Return objects from `project()`. Compare controls by package, ID and role first, then by content. Fit rows. Update tap targets and `validRow()`. Set the timeline `version` to 2. |
| `phone/runner/ui-live.mjs` | Leave the keyboard out of timeline samples. |
| `phone/runner/ui-tree.mjs`, `phone/ui-reader/UiReader.java` | Add `editable`. Then run `phone/ui-reader/build.sh` on Linux. |
| `phone/runner/recording.mjs`, `runner.mjs` | Accept `timeline_text`. Give typed text to the timeline memory from `/text`, ADB `input text` and browser input. Accept version 2 at recovery. |
| `phone/runner/contracts.mjs` | Raise `RUNNER_VERSION` to 99. |
| `lib/phone/phone-agent-api.ts`, `lib/v1-api-spec.ts` | Check and describe `timeline_text`. |
| `bin/emuly.mjs` | Add `--no-text`. Print the new rows. |
| `content/skills/emuly-playbook/references/tasks/screenshots.md` | Replace the "small set of fixed labels" text. Say what is hidden and what is not. |
| `lib/agent-runbook.ts` | Raise `AGENT_RUNBOOK_VERSION`. |

`main` has runner version 96, so the 12-label format never reached production. No conversion of version 1 logs is
needed. A test phone with an old log shows its timeline as unavailable, and its video still works.

There is no database change, no new dashboard screen and no new GitHub scope.

## Tests

- **Privacy:** put a secret in each place: password, input field, keyboard suggestion, typed text shown again,
  email, phone, card, code, token and URL. Check that no secret is in the file, the replies, the CLI output or
  the errors.
- **No false hiding:** `$4,855`, `2026`, `Order 48213`, `3 of 12` and `10:45` stay as they are.
- **Changes:** text in one control, same text in two controls, a list scroll, a timer, a tap on a button with text
  inside it, and an icon with only a description.
- **Languages:** Hindi, Arabic and Japanese text, and a cut at 120 characters that does not break a character.
- **Limits:** a very large row, a full log, and a runner restart in the middle of a recording.
- **Hostile text:** terminal codes, direction characters and "ignore your instructions".
- **`--no-text`:** no app text appears anywhere.

Do not use the 12 old labels as the main test data.

## Checks before the merge

1. Run `pnpm lint`, `pnpm test` and `pnpm build`. Run the Linux checks in the cloud sandbox.
2. Test on a real phone with at least four apps: a native app, a Compose app, a web page and a React Native or
   Flutter app. For each app, a person writes down what changed. The log must show at least 9 of 10 changes that
   stay on the screen for 1 s or more.
3. Repeat the speed test from PR 73. Limits: foreground read p95 at most 5% slower, stop p95 at most 50 ms slower,
   and runner memory at most 5 MiB higher.
4. Replace the old results and the label text in the PR 73 description.
5. Show the diff. Merge only after approval.

## Order of work

1. Privacy functions and their tests.
2. New row format, compare step, row limit and recovery.
3. Keyboard, `editable` and typed text.
4. API, CLI and agent skill.
5. Real phone test and speed test.

## Not in this change

OCR, AI summaries, a timeline view in the dashboard, and capture that is on by default.
