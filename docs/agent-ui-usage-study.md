# How agents use browsers and web UIs: a transcript study

Date: 3 Dec 2026. Source: 1,732 Claude Code transcripts under `C:\Users\ASUS\.claude\projects\` (superseded copies skipped). Subagent transcripts are included, so some calls appear two times. Treat the counts as approximate. The report contains no tokens, keys, cookies, emails or IPs.

## Summary

- Agents use two browsers: the built-in pane (`mcp__Claude_Browser__*`, about 3,000 calls) and Claude in Chrome (`mcp__claude-in-chrome__*`, about 1,560 calls). `phonelink` has 2,286 of these calls, more than any other project.
- `javascript_tool` is the most used action (1,445). Agents use it to read state, to call `fetch`, and to click. They use it because `find` and `read_page` do not show the data they need.
- Screenshots (1,371) and fixed waits (1,332) are almost as frequent as JavaScript. Agents wait and look because no tool tells them when the page is ready.
- Clicks by coordinate (695) are almost two times more frequent than clicks by ref (387). Stale refs, refs "outside the viewport", and "Detached" errors are the most frequent click failures.
- The Emuly phone page is hard to read for agents. Video state, the stream path (direct or relay), and upload progress live in canvas, WebSocket and `sessionStorage`. Agents read them with custom JavaScript each time. The site has 5 WebMCP tools, but agents seldom found or used them.

## Tool usage

Counts are actions. A `browser_batch` call is split into its actions.

| Action | Count | Note |
|---|---|---|
| `javascript_tool` (both browsers) | 1,445 | 454 use `querySelector`, 381 read `innerText`, 369 contain a wait loop, 121 call `fetch` (phonelink only for the last four) |
| `computer:screenshot` | 1,371 | Plus 144 `zoom` |
| `computer:wait` | 1,332 | Fixed sleeps; one failed with "Duration cannot exceed 10 seconds" |
| `computer:left_click` | 1,019 | 695 by coordinate, 387 by ref (all click types) |
| `navigate` | 961 | |
| `find` | 470 | |
| `computer:type` / `key` | 269 / 248 | |
| `get_page_text` | 253 | |
| `resize_window` | 164 | Mostly mobile-width checks |
| `preview_start` / `preview_stop` / `preview_logs` | 162 / 59 / 68 | |
| `read_console_messages` / `read_network_requests` | 78 / 61 | |
| `file_upload` | 66 | Chrome only; APK uploads |
| `left_click_drag` / `scroll` / `scroll_to` | 43 / 71 / 34 | |
| `form_input` | 36 | Seldom used; agents type instead |
| `read_page` | 31 | Seldom used; `find` and JavaScript are preferred |
| Tab tools (context, create, close, select) | about 120 | |

Browser work through the shell (Bash or PowerShell commands that contain the word):

| Word in command | Count |
|---|---|
| `curl -s http` | 217 |
| `playwright` | 118 |
| `puppeteer` | 98 |
| `chromium` | 70 |
| `camofox` | 56 |
| `verify:ui` | 33 |

Emuly phone control from the shell in phonelink sessions (`emuly`, `/v1/phones`, or `adb`): screenshot 315, key 214, launch 133, `/ui` tree 91, tap 82, swipe 70, text 31. Agents take about 3.5 screenshots for each `/ui` read.

Most visited pages in phonelink: `/app/phones/<id>` (95 local, 16 production), `/app` (35), `/app/settings/display` (11), `/compare` (12), `/link` (6), `/login` (6).

## Top failure patterns

Approximate error counts come from a keyword scan of tool results.

1. **Click target is gone or out of view (about 77).** Refs go stale after a re-render. Hidden menu items have center (0, 0).
   - `39f586ec`, 2 Dec 23:32 UTC: "ref is stale (element removed)" on `/app/settings`, then a ref "entirely outside the viewport" 30 s later.
   - `08fc2e50`, 27 Nov 15:12 UTC: a ref at center (0, 0) on the phone page. The agent then switched to JavaScript.
2. **JavaScript clicks on a missing element (33 script errors).** Agents guess selectors.
   - `5613f9e1`, 15 Nov 16:03-16:06 UTC: three failures in a row, "Cannot read properties of undefined (reading 'click')", on `/app`.
   - `3c47ad86`, 2 Dec 14:28 UTC: the same error two times in 30 s.
3. **Scripts and screenshots time out (about 30).** Long async scripts hit the 45 s limit. Screenshots fail when the pane is hidden.
   - `08fc2e50`, 27 Nov 15:16 UTC: an APK upload script "timed out after 45s".
   - `d743a849` and two other sessions, 2 Aug: "the Browser pane is not displayed".
4. **Tab and session loss (about 25).** Tabs close, preview servers stop, or the tab is outside Claude's tab group.
   - `5cd46b0b`, 25 Nov 18:43 UTC: "Preview tab tab-2 is no longer open."
   - `04f26009`, 2 Dec 22:30 UTC and `4ac02ee9`, 29 Nov 18:23 UTC: "not in Claude's tab group".
5. **Permission and approval stops (about 32).** Auto mode blocks some page actions. The user rejects some `preview_start` calls.
   - `2d894f1b`, 26 Nov 18:35 UTC: a click was blocked as "Undermining Oversight".
   - `18ec030a`, 25 Nov 13:09 UTC: the user stopped `preview_start` and said the dev server already ran.
6. **Sign-in walls.** The user had to sign in by hand many times ("Signed in" in `0db9ea5b`, `2d894f1b`, `3b901407`, `3f380ac4`). In `7e0e83be` (27 Nov) the browser had the wrong Vercel account.
7. **Streaming and canvas state is not visible to text tools.** The phone video is a canvas. Stream state is in WebSocket events and `sessionStorage` keys such as `emuly-direct-failed:<phone>`.
   - `0db9ea5b`, 1 Dec 15:34-16:02 UTC: about 6 custom scripts read storage keys and a WebSocket log to learn if the stream was direct or relay.
   - `04f26009`, 2 Dec 22:51 UTC: `/app/events` showed as "200 OK [FAILED: net::ERR_ABORTED]", which is confusing for an SSE stream.
8. **Page loading races.** `0db9ea5b`, 1 Dec 14:23 and 16:03 UTC: "The tab is loading a new page, so nothing was done".
9. **Wrong coordinate frame.** `04f26009`, 2 Dec 13:02 UTC: scroll at (600, 400) in a 544x910 frame. `8eb32f55`, 25 Nov: zoom "outside the coordinate frame".
10. **Clipboard and file inputs.** `writeText` failed with "Document is not focused" (`3f380ac4`, 1 Dec) and "Write permission denied" (`0db9ea5b`, 1 Dec). A `DataTransfer` file trick failed in `08fc2e50`.

## What the user corrected

- Do not use the browser when code reading is enough: "why are you using the browser" (`00104e6a`, 2 Aug). In another session the user asked for a rule to never use the Claude browser unless asked (`c4c3f5d5`, 2 Aug).
- Reuse the running dev server. Do not start a new one (`2d166eec`, 29 Jul; `710e116d`, 19 Nov; `18ec030a`, 25 Nov).
- Use the site's WebMCP tools: "we have web mcp in the codebase is it not working" (`3b901407`, 25 Nov).
- Verify that the phone runs the new runner (`3b901407`, 25 Nov).
- Stop testing when the user says it works (`3f380ac4`, 1 Dec; `372047af`, 24 Aug).
- The status was slow: "It's taking much time" (`2826aec8`, 2 Dec).

## Suggestions

### (a) New or better MCP and web tools

1. **`wait_for` tool.**
   - Problem: 1,332 fixed waits and 369 wait loops in scripts.
   - Proposal: a tool that waits for text, a selector, a URL, or a network-idle state, with a timeout up to 60 s.
   - Gain: fewer calls, fewer screenshots, fewer race errors.
   - Effort: M.
2. **Auto-refresh refs after a failed click.**
   - Problem: stale and off-screen refs cause about 77 failures.
   - Proposal: on a stale ref, find the same role and name again and click it. For an element at (0, 0), say which control opens it.
   - Gain: fewer retries and fewer fallbacks to JavaScript.
   - Effort: M.
3. **Extend Emuly WebMCP tools.**
   - Problem: agents write custom scripts for stream state, uploads and approvals. `lib/webmcp/tools.ts` has only `connect_agent`, `create_phone`, `manage_phone`, `get_status`, `update_settings`.
   - Proposal: add `get_phone_view_state` (stream path, fps, last frame time, errors), `install_apk` with progress, `approve_device_link`, and `get_events` (last SSE events).
   - Gain: one call replaces 3 to 6 scripts.
   - Effort: M.
4. **Tell agents that WebMCP tools exist.**
   - Problem: agents did not find the site tools.
   - Proposal: the browser `navigate` result lists the WebMCP tools of the page. Add a `list_page_tools` call.
   - Gain: agents use stable tools before they use clicks.
   - Effort: S (Emuly side: a note in `content/skills/emuly-playbook/`).
5. **Async script mode.**
   - Problem: long scripts time out at 45 s.
   - Proposal: start a script, get a handle, and poll its result.
   - Gain: no lost uploads and no blind reruns.
   - Effort: M.
6. **SSE and WebSocket reader.**
   - Problem: `read_network_requests` shows SSE as failed and shows no frames.
   - Proposal: show stream messages for a URL pattern, with time stamps.
   - Gain: agents debug the events stream and the video socket with no custom code.
   - Effort: M.
7. **Combined `/ui` tree plus screenshot on the phone.**
   - Problem: agents take 3.5 screenshots for each `/ui` read.
   - Proposal: an `observe` call that returns the compact `/ui` tree, the foreground app, and an optional small screenshot.
   - Gain: fewer calls and fewer image tokens.
   - Effort: S.

### (b) Guidelines for LLM agents

1. **Read code first.** Open a browser only when the user asks or when you must see rendered output. Effort: S.
2. **Reuse the running dev server.** Call `preview_list` or check port 4321 before `preview_start`. Effort: S.
3. **Use stable tools in this order:** WebMCP tool, then `/v1` API, then `find` and ref click, then coordinate click, then JavaScript. Effort: S.
4. **Take a new screenshot or `find` before each coordinate click.** Do not reuse coordinates after a page change. Effort: S.
5. **Ask for sign-in one time.** Say which account. Keep the pane open so the sign-in stays. Effort: S.
6. **Wait for a condition, not a fixed time.** Do not use `wait` above 10 s. Effort: S.
7. **Stop when the user says it works.** Do not test more. Effort: S.
8. **Confirm the runner version** with the phone status before you test a runner change. Effort: S.

### (c) Changes to the Emuly web UI

1. **Text status for the video.**
   - Problem: agents cannot read the canvas.
   - Proposal: a visible or screen-reader text region with stream path (direct or relay), state (connecting, live, failed), fps and last frame age. Use `role="status"` and `aria-live="polite"`.
   - Gain: `find` and `get_page_text` show the state.
   - Effort: S.
2. **Stable test ids.**
   - Problem: the app has 0 `data-testid` attributes, so scripts guess selectors.
   - Proposal: add `data-testid` to phone cards, start, stop, delete, install APK, approve link, and settings controls.
   - Gain: fewer null-click errors.
   - Effort: S.
3. **Accessible names on icon buttons.**
   - Problem: 114 `aria-label` attributes exist, but menu items and icon controls still give unnamed refs.
   - Proposal: name every icon button and menu item.
   - Gain: `find` works by name.
   - Effort: S.
4. **Upload progress as text.**
   - Problem: agents poll scripts to learn APK upload state.
   - Proposal: show stage and percent in text with `aria-valuenow` on a progress element.
   - Gain: one `find` call gives the state.
   - Effort: S.
5. **Keep menu items in the DOM visible when open.**
   - Problem: refs with center (0, 0) for closed menus.
   - Proposal: render menus only when open, or give the trigger an `aria-controls` link.
   - Gain: fewer off-screen click errors.
   - Effort: S.
6. **Device link approval page for agents.**
   - Problem: `/link` approval needs the user and a click.
   - Proposal: show a clear code, the device name, and one named "Approve" button. Keep the approval with the user (product rule 2).
   - Gain: the agent can guide the user and confirm the result with `find`.
   - Effort: S.
7. **Debug panel in the page.**
   - Problem: stream decisions live in `sessionStorage` keys.
   - Proposal: a hidden panel or `window.emulyDebug()` that returns the stream log and storage keys, with no secrets.
   - Gain: one call replaces many custom scripts.
   - Effort: M.
