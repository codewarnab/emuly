# #81 adb timeout next step — evidence

## Code findings (read, not phone-tested)
- `adbCapture` kills the local `adb` process on timeout. That alone does not prove the
  process on Android stopped, so the message now says the runner stopped waiting and
  the work may be half-done / files incomplete, not "the command was stopped".
- File fetches use `adbCapture` only for an internal `test -e` check (15 s, no
  `limitSeconds`/`guideArgs`) and `push` (300 s); a timeout there surfaces as the
  fetch's own error handling, not the agent `/adb` 504 guidance. The new message is
  only attached on the agent `/adb` paths that pass the asked limit and args.
- Replay: `phone/runner/adb-replay.mjs` caches by Idempotency-Key + args hash for
  10 minutes and rethrows the first error with `replayed: true`. Repeating a shell
  timeout with the same key and args therefore returns the cached 504 even if
  `timeout_s` is raised (timeout is not part of the args hash). `lib/agent-help.ts`
  now says to check for unfinished work and start a new attempt with a new key.
- `nohup` quoting: the example wraps the command in single quotes, so a `'` inside
  the command ends the quote. It must be escaped as `'\''` (or the command rewritten
  without single quotes) — not verified on a phone here.
- Compound input: `sleep 10 && input tap 1 2` now gets screenshot-first advice
  (unit-tested), and the background example is only given for `shell` jobs.

## Tests run
- Unit: shell, input, one-string input, compound input, install/bugreport max,
  no `nohup` for input/install; full API help response for a shell timeout with
  and without an Idempotency-Key (no screenshot fix, new-key next attempt).

## Not tested
- Phone results table (loop/sleep/pipe/nohup/input after sleep, `ps -A` at 0 s/30 s,
  output-file completeness): no codespace phone available in this environment.
- `nohup` form end to end through `/adb`, reply time, and `'` quoting on device.
- 5 vs 5 agent comparison (old vs new reply on a 150 s job): not run.
- Independent review findings: see PR description.

## Independent review findings (fresh subagent, diff only)
Accepted and fixed in this update: "was stopped" overclaim; compound `input`
(`sleep 10 && input tap`) escaping screenshot advice; idempotency replay guidance
missing; background example given to non-shell commands.
Noted, not changed: at-max wording still says raise up to the max; fixed
`/data/local/tmp/out.txt` can hold stale/partial output with no completion marker;
internal `pullSize` probe timeout uses fallback text; paste-text path bypasses
`adbCapture`; message reports the asked limit, not the +2 s grace elapsed time.
