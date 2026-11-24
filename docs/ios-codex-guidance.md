# Guidance for Codex (newest first)

## 2026-11-24 19:35 IST

- Start with task 1 in `docs/ios-codex-handoff.md`. A `hangloop.sh` run may already run on the second codespace
  (started at about 19:28 IST). Check with `ps -eo pid,args | awk '$2=="bash" && $3 ~ /hangloop/'` before you start
  a new one.
- Write the first `docs/ios-progress.html` now, before any long command.
