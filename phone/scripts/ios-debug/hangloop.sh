# hangloop.sh: repeat a cold `open URL` until Safari hangs (main thread in futex wait 40 s later); stop there.
cd /tmp/as; . ./env.sh; A=~/.local/bin/agent-sim
for n in $(seq 1 12); do
  $A terminate com.apple.mobilesafari >/dev/null 2>&1; sleep 3
  timeout 60 $A open https://en.wikipedia.org/wiki/Cat >/dev/null 2>&1
  ok=0
  for i in $(seq 1 20); do timeout 20 $A snapshot 2>/dev/null | grep -q 'heading "Cat"' && { ok=1; break; }; sleep 2; done
  S=$(pgrep -f MobileSafari | head -1)
  if [ $ok = 0 ]; then
    echo "try $n: HANG, Safari pid $S"
    for t in /proc/$S/task/*; do echo "  $(basename $t) $(sudo cut -d' ' -f1-4 $t/syscall)"; done
    exit 0
  fi
  echo "try $n: loaded"
done
echo "no hang in 12 tries"
