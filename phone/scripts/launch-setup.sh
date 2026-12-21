#!/usr/bin/env bash
# Starts run.sh in the background, in its own session, with a bounded setup.log, and writes its
# pid to .pid. Run it from ~/emuly. autostart.sh and the server's setup step both use it.
[ ! -f setup.log ] || mv -f setup.log setup.log.previous
nohup setsid bash -c 'bash run.sh 2>&1 | python3 scripts/bounded-log.py "$HOME/emuly/setup.log"' >/dev/null 2>&1 < /dev/null &
echo $! > .pid
# Wait until the job has its own session. GitHub ends every process of postStartCommand as soon as
# autostart.sh exits, and a job that is still in that session dies with it. Before this wait, the
# autostart left no runner on any wake (0 of 687, 14 to 21 Dec 2026): the server asked for 20 s, then used SSH.
for _ in $(seq 1 100); do
  [ "$(ps -o sid= -p "$!" 2>/dev/null | tr -d '[:space:]')" = "$!" ] && break
  kill -0 "$!" 2>/dev/null || break
  sleep 0.05
done
