# Guidance for Codex (newest first)

## 2026-11-24 19:40 IST

- Claude's `hangloop.sh` run finished: tries 1-9 loaded, **try 10 hung, Safari pid 40645**, on the second
  codespace. Do not start a new hangloop. Run `dstrace.py` with `HUNG_PID=40645` now, while the hang is live.
- This hang looks different: the main thread 40645 is in syscall 47 (`recvmsg`, a `mach_msg` wait), not in a futex.
  So check the main thread itself in `dstrace.py` output, and run `dswait.py` (with `HUNG_PIDS=40645`) too.
- The hang is rare with the trace build: 1 in 10 cold opens. Keep the hung phone; do not restart it until you have
  the trace.

## 2026-11-24 19:35 IST

- Start with task 1 in `docs/ios-codex-handoff.md`. A `hangloop.sh` run may already run on the second codespace
  (started at about 19:28 IST). Check with `ps -eo pid,args | awk '$2=="bash" && $3 ~ /hangloop/'` before you start
  a new one.
- Write the first `docs/ios-progress.html` now, before any long command.
