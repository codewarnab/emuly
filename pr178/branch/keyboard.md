# New phone keyboard and accessibility checks

Chrome 159, isolated browser contexts, production builds at 7462ce5f and b6dada17. Local SQLite with seeded rows and simulated GitHub HTTP. No live account or phone. These are browser accessibility properties, not spoken screen reader output. Both viewport widths used the same keyboard sequence. Within each build, the 42 sampled states match across widths, including focus, descriptions and form data.

[375 px tree data](ax-375.json) · [1280 px tree data](ax-1280.json) · [Submissions before the billing fix](submissions-before-375.json) · [Submissions after](submissions-after-375.json)

## Before and after the focus change

| Check | 7462ce5f | b6dada17 |
|---|---|---|
| Idle radiogroup name | Empty | Stop after idle |
| Focus 650 ms after refusal appeared | Document body | Status named “Choose a valid phone type.” |
| Next Tab | Document body | Checked Generic radio |
| Second Tab | Close New phone | About Google Play phones |

Final [375 px tree](ax-after-375.json) · [1280 px tree](ax-after-1280.json) · [375 px focus](refusal-focus-375.png) · [1280 px focus](refusal-focus-1280.png) · [Final submission replay](submissions-final-375.json)

The final replay matches the responses, row counts and billing hint visibility after 9348b173. All three malformed requests still add zero rows.

## What Chrome exposed before the focus change

- The Phone type radio group describes Android 16 with or without Google Play. Each radio has a name and checked state.
- The Google Play switch describes Play Store installation. The separate About Google Play phones button describes the developer tool limitation. Enter expands and collapses the tip.
- The outer fieldset is named Stop after idle. Its inner radiogroup has no accessible name. Each radio has its own name. Idle minutes exposes a range of 5 to 240.
- Escape returned focus to New phone. Reopening reset Generic, Play off and 30 minutes.
- After submitting the injected preset, the status was polite. Focus was on the document body at the sample 650 ms after the status appeared and after one Tab. The next Tab reached Close New phone. No speech or automatic field focus is claimed.

## Submissions at 375 px

The exact form entries, replies and total SQLite row counts are in the linked files. Each of the three invalid requests left four seeded rows. A fourth, valid request exercised a simulated GitHub 422 billing refusal, leaving one additional error row. The billing link appeared on refusal in both builds. After closing and reopening it persisted on 7462ce5f and disappeared with the one-line UI change in 9348b173.

| Changed field | Reply | Rows before → after |
|---|---|---|
| androidVersion=10 | Unexpected or repeated field: androidVersion. | 4 → 4 |
| devicePreset=nope | Choose a valid phone type. | 4 → 4 |
| playStore=true | Choose whether to include Google Play. | 4 → 4 |

## Keyboard sequence before the focus change

Initial focus was placed on New phone. The invalid preset was injected before pressing Enter on Create phone. Blank values mean no separate accessible value was reported.

| Key | Focus | Role | Value or state |
|---|---|---|---|
| Enter on New phone | Close New phone | button |  |
| Tab | About storage | button | expanded=False |
| Tab | Generic | radio | checked=true |
| ArrowRight | Pixel 9 | radio | checked=true |
| ArrowRight | Pixel 9 Pro | radio | checked=true |
| ArrowRight | Small | radio | checked=true |
| ArrowRight | Galaxy | radio | checked=true |
| ArrowRight | Tablet | radio | checked=true |
| ArrowRight | Generic | radio | checked=true |
| ArrowRight | Pixel 9 | radio | checked=true |
| Tab | About Google Play phones | button | expanded=False |
| Enter | About Google Play phones | button | expanded=True |
| Enter | About Google Play phones | button | expanded=False |
| Tab | Google Play | switch | checked=false |
| Space | Google Play | switch | checked=true |
| Space | Google Play | switch | checked=false |
| Space | Google Play | switch | checked=true |
| Tab | 30 min | radio | checked=true |
| ArrowRight | 1 h | radio | checked=true |
| ArrowRight | 2 h | radio | checked=true |
| ArrowRight | 4 h | radio | checked=true |
| ArrowRight | Custom | radio | checked=true |
| Tab | Idle minutes | spinbutton | value=30 |
| Control+A then 47 | Idle minutes | spinbutton | value=47 |
| Shift+Tab | Custom | radio | checked=true |
| ArrowRight | 15 min | radio | checked=true |
| Tab | How hours are estimated | button | expanded=False |
| Tab | Create phone | button |  |
| Escape | New phone | button |  |
| Enter on New phone again | Close New phone | button |  |
| Tab | About storage | button | expanded=False |
| Tab | Generic | radio | checked=true |
| Tab | About Google Play phones | button | expanded=False |
| Tab | Google Play | switch | checked=false |
| Tab | 30 min | radio | checked=true |
| Tab | How hours are estimated | button | expanded=False |
| Tab | Create phone | button |  |
| Enter after injecting devicePreset=nope | BODY |  |  |
| Tab | BODY |  |  |
| Tab | Close New phone | button |  |
| Tab | About storage | button | expanded=False |
| Tab | Generic | radio | checked=true |
