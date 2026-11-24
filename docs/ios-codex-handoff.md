# iOS phone stability: handoff to Codex

You continue the work of an earlier agent. Read this file fully before you act.

## Goal

Run iOS phones (agent-sim: x86Sim 0.5.2, Darling `darlingserver`, dynarmic with AOT, Mesa lavapipe) in Emuly's
4-core GitHub Codespace. The targets, in this order:

1. Stability: no darlingserver crash in 2 hours.
2. Every built-in app draws.
3. Safari page load under 8 s.
4. App launch under 2 s.
5. Setup under 3 minutes.

Current phase: stability. The darlingserver crash fix is done (v3). The next problem is the **Safari hang**, which
can also hang other apps.

## Rules (from the user; obey all)

- Write the progress page and reports in ASD-STE100 Simplified Technical English: short sentences, active voice,
  one idea in each sentence. Give clock times in IST (UTC+5:30).
- **Progress page:** every 5 minutes, rewrite `docs/ios-progress.html` (see "Progress page" below). The user opens
  it in a browser and refreshes it. This is the only way the user sees your progress.
- GitHub CLI: run `export GH_TOKEN=$(gh auth token -u blacknut1803)` before each `gh` command. Never switch the
  active gh account. Never print, log or write a token or secret.
- You may commit locally on branch `ios-agent-sim`. **Never push. Never touch `main`. Open no PRs.**
- Ask the user only about the Apple license or paid machine sizes. Do not create, delete or resize codespaces.
- Keep patches for upstream projects in `phone/patches/` in this repo.

## Machines

| Codespace | Use | State |
|---|---|---|
| `ios-agent-sim-jj59549j955gfjg6j` | darlingserver source and build; crash soak test | 2-h soak runs until about 20:22 IST on 2026-11-24 (`/tmp/as/stress-soak.out`, `/tmp/as/chain.log` gets `CHAINDONE`) |
| `ios-setup-test-r4gwgrw4w4vp35p99` | Safari hang investigation | phone `p` runs with the **trace build** of darlingserver (below) |

Run commands with `gh codespace ssh -c <name> -- '<command>'`. Copy files with
`gh codespace cp -e -c <name> <local> remote:<path>` (and the reverse). Write scripts as local files and copy them;
do not use long heredocs through ssh (backslashes get lost).

Gotchas:
- `pkill -f` or `pgrep -f PATTERN` also matches your own ssh command line. Use exact names (`pgrep -x`) or awk.
- A command that starts a background job over ssh hangs the ssh. Use
  `setsid nohup bash script.sh > out 2>&1 < /dev/null &` and check it with a second ssh.
- `/tmp` on a codespace is lost when the codespace stops. Phone data lives in `/tmp/as` (`. /tmp/as/env.sh` sets
  the environment; `~/.local/bin/agent-sim` is the CLI).
- Adding `#include <stdio.h>` to duct-tape C files breaks the build.

## darlingserver build (main codespace)

- Source: `/workspaces/oss/x86sim/external/darling/src/external/darlingserver` (git; `git diff` is our patch).
- Build: `nice ninja -C /workspaces/oss/dbuild darlingserver` (about 1 min). Binary:
  `/workspaces/oss/dbuild/src/external/darlingserver/darlingserver` (has debug info).
- Install on a codespace: write to `$(readlink -f /opt/x86sim/darling)/bin/darlingserver.tmp` (sudo on the
  second codespace), then `mv -f` over `darlingserver`, then `agent-sim down; agent-sim up`.
- The original binary is `darlingserver.orig` in the same folder.
- `/workspaces/oss/v4.diff` is the clean fix (v3 plus error-level stray logs). The source tree now also has the
  **trace fields** (`x86sim_req_*` in `duct-tape/xnu/osfmk/ipc/ipc_port.h` and `ipc_kmsg.c`, added by
  `phone/scripts/ios-debug/trace1.py`). Do not ship the trace fields; remove them from the final patch.
- Copy a binary between codespaces through the laptop: gzip it, `gh codespace cp` down, then up.

## What is done

- **Crash fix v3** (`phone/patches/darlingserver/0001-thread-wait-stray-resume.patch`, README next to it, and
  `docs/ios-upstream-notes.md` item 4a). Root cause: `Thread::resume()` resumes any suspension; JavaScriptCore's GC
  suspend/resume made stray resumes that ended XNU waits early, which caused panics. Tests: original crashed in 25
  min; v3 survived 36 min, fault injection 1 in 100 (21 min) and 1 in 20 (19 min) with no panic.
- `phone/scripts/ios-watchdog.sh`: restarts the phone if darlingserver stops and keeps the evidence.
- `docs/ios-optimization-plan.md` has the iteration tracker. Item 2 is the Safari hang.

## Safari hang: what we know (item 3a in `docs/ios-upstream-notes.md`)

- About 1 page load in 5 does not finish; a cold `agent-sim open URL` (Safari closed) hangs often, but not always.
- gdb on darlingserver during a hang showed:
  1. Safari's main thread waits on a user-space lock (futex value `0x2102`).
  2. The owner is a Safari thread (thread port `0x2103`) that holds the lock and waits in `mach_msg` on its
     **special reply port** (`ip_specialreply = 1`, 0 messages queued).
  3. One send-once right to that port exists (`ip_sorights = 1`), but no task's port space holds it, and no queued
     message on any task port carries it. So the reply can never come.
- The trace build records on each reply port the last request that made the send-once right: destination port
  (`x86sim_req_dest`), `msgh_id` (`x86sim_req_id`) and a sequence number (`x86sim_req_seq`).

## Tools (in `phone/scripts/ios-debug/`, copies are in `/tmp/as/` on the second codespace)

- `hangloop.sh`: repeats a cold Safari `open` until it hangs (up to 12 tries); prints the Safari thread syscalls.
- `dstrace.py`: `HUNG_PID=<safari pid> sudo -E gdb -p $(pgrep -x darlingserver) -batch -x /tmp/as/dstrace.py`.
  Prints, for each Safari thread blocked on a special reply port, the request and where its destination lives
  (kernel kobject, which process, or no receiver).
- `dswait.py`, `dsport.py`, `dsfind.py`, `dsmsg.py`: other gdb walks (thread waits, port name to thread, find right
  holders and queued messages, dump queued messages). Filter gdb output with
  `grep -vE "^\[New LWP|^Reading|warning|libthread_db"`.
- `stress2.sh DURATION`: Safari page-load loop for soak tests. `chain.sh`: the running test chain.

## Your tasks, in order

1. Run `hangloop.sh` on the second codespace (it may already have been run; check `pgrep -x bash` output and
   `/tmp/as`). When Safari hangs, run `dstrace.py` with the Safari pid.
2. From the output, find where the request went:
   - Destination is a kernel kobject: find the darlingserver/duct-tape handler for that `msgh_id` (MIG subsystem)
     that does not send a reply or does not destroy the reply right.
   - Destination is in a process: check that process's threads (`dswait.py`) to see why it never replies.
   - Destination has no receiver or is dead: find why the send-once right was not turned into a send-once
     notification (process exit cleanup in darlingserver).
3. Fix the cause in darlingserver (smallest change), build, install on the second codespace, and run
   `hangloop.sh` again: success is 12 of 12 cold opens loaded. Then run `stress2.sh 1800` and compare the fail
   count with the soak (before: about 1 fail in 5 pages).
4. Also do a cold launch of other built-in apps (Maps, News, Mail, Settings, Photos) 5 times each and count hangs.
5. When the main codespace soak ends (`CHAINDONE` in `/tmp/as/chain.log`), read `/tmp/as/stress-soak.out`, fill the
   2-h row of the test table in `docs/ios-upstream-notes.md` item 4a, and check `dserver.log` for `x86sim:` and
   `panic` lines. Note: duct-tape `dtape_log_error` lines did not show in `dserver.log` during the fault-injection
   run; find out why (log category filter?) so stray resumes can be counted.
6. Regenerate `phone/patches/darlingserver/0001-thread-wait-stray-resume.patch` from the clean fix (no trace
   fields), plus a new `0002-...patch` for the hang fix. Update the README, notes items 3a and 4a, and the tracker in
   `docs/ios-optimization-plan.md`.
7. Commit locally on `ios-agent-sim` with a short STE message. Do not push.

## Progress page

Rewrite `docs/ios-progress.html` every 5 minutes, and at each milestone. Keep it one simple self-contained HTML
file (no external scripts), with `<meta http-equiv="refresh" content="60">`. Show:

- Time of the last update (IST) at the top, and a one-line state: "working", "blocked" or "done".
- The task list above, each with done / in progress / not started.
- The latest findings in short STE bullets, newest first, with times.
- Soak test numbers (pages loaded, failed, darlingserver alive).
- Any question for the user (only Apple license or paid machine size).

If you stop for any reason, write the reason on the page first.

**Write the page in simple words for a reader with ADHD:** lead with the one most important thing; short lines;
no jargon without a 3-to-6-word plain meaning next to it; say what changed since the last update and what is next.
Keep the full technical detail in the docs, not on the page.

## Guidance from the orchestrator

Claude checks your progress every 10 minutes and writes instructions to `docs/ios-codex-guidance.md`. Read that
file at each 5-minute update. Newer guidance there overrides this file. Write a short reply under each item
("done", or why not) in the progress page.
