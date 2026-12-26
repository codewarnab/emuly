# Recording timeline: 12 fixed labels, replaced by real screen text (December 2026)

Status: decided on 22 December 2026, built for PR 73. Runner 104 was tested on a real Emuly phone on 23 December 2026 and had wrong lines; see "Wrong lines that the video showed" for the fixes in runner 110. The build plan is `docs/recording-timeline-text-plan.md`.

## What we built first
The first timeline (PR 73, runner versions 97 and 98) logged screen changes for agents. It wrote text only if the
text was one of 12 English labels in `phone/runner/timeline.mjs`: Sign in, Log in, Email, Password, Invalid
credentials, Loading, Settings, Next, Cancel, OK, Back, Save. It wrote all other controls as their type only, such
as `Button` or `TextView`.

We did this for privacy. The first plan said: "If in doubt, omit the label."

## Why it was bad
- **It did not do its job.** The goal was to answer "What changed after I tapped Sign in?" from the stop reply
  alone. For most apps, the reply was only `+ TextView` or `+ Button`. The agent then had to get a picture.
- **It missed changes.** If one text replaced another in a control of the same type, both were `TextView`. The log
  showed no change at all. For example, "Cart: 1 item" to "Cart: 2 items" gave no event.
- **It worked only for English login screens.** Other languages and other apps got no text.
- **It gave little privacy.** With the same phone access, an agent can read all screen text from
  `GET /v1/phones/{id}/ui`. The MP4 and its frames show the same text.
- **The tests hid the problem.** They used labels from the list, so they passed.

## Why we did not see it earlier
- PR 73 got no correctness review. The codebase review is from 20 December, one day before the PR opened. The
  comments on the PR checked speed only.
- The real phone tests used the Settings app and a synthetic login app with the labels from the list.
- The first plan allowed it: hide a label when in doubt. Nobody then checked if the result was useful.

## Decision
Log the real text and hide only the sensitive parts:
- Log the visible text, the icon description and the control ID, for example `+ Button "Add to cart" #add_to_cart`.
- Never log passwords, text in input fields, typed text or the keyboard.
- Hide emails, phone numbers, card numbers, one-time codes and tokens.
- Keep `--timeline` as an opt-in. Add `--no-text` for private apps.
- Do not merge the 12-label version. PR 73 waits for this change.

## Where the text goes
- The timeline is a file next to the MP4, in the user's own codespace. Emuly does not save it in its database.
- Emuly's server passes a reply through when someone asks for it. It must not log the reply.
- Agents with a key for the phone can read it. Their AI service then gets the text too.

## What the real phone test found
Unit tests passed, but real apps showed more faults. All of these are fixed:

| Found with | Fault | Fix |
|---|---|---|
| Clock | An app that draws its screen again gave removed and added rows with no real change | Compare controls by owner and position first |
| Calculator | A new page was a long list of removed rows | Write a new `screen` row |
| Web login in Chrome | Chrome stops giving the page text after 5 s, so "Your username is invalid!" was missing | The sample wakes the page, at most once in 2 s |
| Calculator | A page opened and closed while reads failed, and the log said nothing | After 1.5 s without a good read, write a gap |
| Calculator | A small page (Unit converter) was held back as "still opening", and Back then closed it | Hold back only a nearly empty page, and write it before the next action |
| Joplin | Icons from an icon font were empty boxes | Remove private-use characters |
| Web login, React to-do | Chrome drew a change up to 0.95 s after the log row, so `frame --event` showed the old page | Take the picture up to 1 s later, but before the next row (runner 106, unit tests only) |
| Calculator | Late video frames moved the log time by up to 1 s | The frame with the shortest delay sets the clock |

## Wrong lines that the video showed
We first wrote here that the log agreed with the video. That was not true. A video with the log next to it (runner 104)
showed wrong lines. We then saved the raw screen reads on the phone and found these causes:

| What the log said | Cause | Fix (runner 112) |
|---|---|---|
| Calculator: ten keys removed and added again. The keys never left | The app stopped answering in the middle of a read. Android then returned `null` for each control that it had not fetched yet, and the reader skipped them | `UiReader.java` sees that the parent is gone, reads again, and marks a tree that stays incomplete (`lost="true"`). The timeline never uses such a tree |
| React to-do: the title and the input field removed and added again | The same. Also: Chrome turns its page off after 5 s, and after a wake-up it can leave out parts of the page, such as the items of a list | A recording wakes the page every 3 s, so it does not turn off |
| React to-do: "2 items left!" is not in the log | One read took 1.6 s, and the text came and went in that time | Not possible to read. The gap row now has `from_s`: from this time on, nobody looked |
| React to-do: the title "added" 6 s late (runner 111) | When Chrome starts to report a page, its first reads miss parts, repeat a text or have hidden texts, for under 1 s. The recording also took an empty page from another tool's read | A recording uses a new web page only when it stayed equal for 0.7 s, for at most 3 s, or after an input |
| Joplin: items of a closed side menu | The app draws the menu below the page, and Android calls it visible | Leave out a layer when its texts lie under the texts of a layer drawn later (`coveredNodes`) |
| Joplin: buttons of the page before | The app keeps the closed page at a height of 1 px | Leave out boxes thinner than 4 px |
| Joplin: note text that the video never showed | The app told Android its text, but the web view had not drawn it when Back closed it | Not possible to know from the screen tree. Known limit |

A separate review of the code then found more faults, each shown with a small script. These are fixed too:
- Typed text could stay in the log after a Backspace, when only a part of it was shown, or when it was very long.
- One-time codes such as `G-482913` and `OTP:482913` stayed.
- A change in the same moment as another tool's read could be lost.
- A held text (a control that changes often) could be missing before its control closed, or could be linked to the next tap.
- The second of two gaps with the same reason had no row.
- `frame --event` could show the next screen. Rows now have `from_s`, the time of the first picture that can show the change.
- A reader that cannot start was started again for each sample.

A second review, before the merge, found these. They are fixed in runner 113:
- A later part of a typed text stayed, for example its second line in a control of its own.
- A PIN pad that shows its digits gave the first digits of the PIN, because only 4 or more digits were hidden.
- Text from letter keys, `exec-out input text`, ADB Keyboard and agent-device was not known, so an app could show it.
- The reader started again every 16 s while a recording read a moving screen, and the log was blind for that time.
- Any request, also `recording/mark`, ended the wait for a web page. Now only a tap, a swipe, a key or a text does.

## Result
The tests in `lib/phone/timeline-captured.test.ts` use the screens that the phone gave. With the old code, four of the
five fail. The fifth one checks that a real removal stays in the log, and it passes with both.

On the phone, 23 December 2026:

| Check | Runner | Result |
|---|---|---|
| Calculator, 2 recordings with 9 key taps | 109 | All text changes agree with the video. No key was removed |
| Joplin, side menu closed and open | 108 | The closed menu is not in the list page log. The open one is |
| React to-do, 1 full recording | 109 | Title and input field still removed and added once: the sleep of Chrome. Fixed in 110 |
| Chrome page with a wake every 3 s, 21 s | probe | The page stayed complete. Without it, 1 of 2 wake-ups left out an item |
| Install of Bluesky 1.139.1 | 106 | Installed |
| React to-do, 3 recordings; web login; Calculator | 110 | All rows agree with the video. One of five `frame --event` pictures of the login was one step late |
| React to-do, 3 recordings; web login | 111 | In one to-do recording the title was "added" 6 s late. Fixed in 112. One `frame --event` picture of the login was one step early |
| React to-do, 5 complete recordings; web login; Calculator | 112 | The title and the input field never leave. No wrong row, and no typed text. In the last to-do recording all five `frame --event` pictures are right |
| React to-do, 3 recordings; web login; Calculator | 113 | No wrong row, and no typed text |

One more to-do recording with runner 112 stopped with `ui_unavailable`: Chrome was in its first start after a boot. In two of
the five, right after that, the first tap came before the page was ready. Its row has no target.

**Not done:** Settings, Clock, LocalSend and Joplin with runner 113, and the speed again. Joplin's search page is checked only
with the captured screen.

The last speed numbers are from runner 104, before these fixes:

| Speed on the same phone | Video only | With timeline |
|---|---|---|
| Foreground UI read, p50 / p95 (25 each) | 1135 / 1437 ms | 1059 / 1241 ms |
| Stop 0.7 s after a tap, median (19 and 18) | 156 ms | 294 ms |

The stop is slower because it waits up to 250 ms for the last change. This is over the planned limit of 50 ms.

## Known limits
- An app can tell Android its new screen before it draws it. The row is then earlier than the picture, up to about 1 s
  at an app start. If the page closes before that, the video never shows it.
- On a busy phone one read can take over 1 s. What comes and goes in that time is only in the video. The gap row says
  from when (`from_s`).
- A covered layer is found only when the page above has some text over it, or had it before in the same recording.
- A web page that needs over 0.7 s with no change while Chrome still builds its tree can miss parts in the first row.
- The first row of a web page comes about 1 s after the start. A tap before that has no target, and no screen row before it.
- When a phone already has a video viewer, the video starts with up to some seconds from before the start. The log has no rows for them.
- After a slow read, the picture of `frame --event` can be from just before or just after that row. A row whose read took
  over 0.25 s now has `from_s`, which makes this smaller. `frame --t-s` gives any other moment.
- Text that the user edits in the middle, with the arrow keys, is known only in its pieces.
- Two typed texts both show as `[typed]`.
- One word from the middle of a typed text stays, because it can also be a label of the app. So does a text that
  agent-device types from a script file on the phone.

## Risk that stays
Rules cannot find all private data. A person's name or a chat message can appear in the log. That is why the log
stays opt-in and why `--no-text` exists.

## Options we did not choose
| Option | Why not |
|---|---|
| More fixed labels | It never covers every app or language |
| Control IDs only | Many controls, web pages and Compose screens have no ID |
| Read text from the picture (OCR) | Slower, and needed only for games and custom drawing |
| An AI model writes a summary | It adds cost, delay and possible errors |

## Lesson
Put the video next to the log and check each line. A log that reads well can still be wrong.

Test a feature for agents on real apps, not only on sample text that matches the code. Get a correctness review of
each PR before the merge, and compare the result with the goal of the plan.

## References
- [Datadog session replay](https://docs.datadoghq.com/session_replay/privacy_options/): one mode shows text except passwords, emails and phone numbers.
- [Sentry session replay](https://docs.sentry.io/platforms/android/session-replay/privacy/): masks all text by default. It records real customers. Emuly records test phones.
- [agent-device snapshots](https://incubator.callstack.com/agent-device/docs/snapshots): `diff snapshot` shows added and removed lines.
- ["Not an A11y"](https://arxiv.org/pdf/2608.08939): app text can carry hidden instructions for agents.
