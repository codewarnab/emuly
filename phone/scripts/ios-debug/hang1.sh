# hang1.sh: cold `open URL` with Safari closed; then show which WebKit processes exist and where Safari waits.
cd /tmp/as; . ./env.sh; A=~/.local/bin/agent-sim
LOG=$(ls -d ~/.cache/x86sim/a64prefix-*/private/var/log/dserver.log | head -1)
$A terminate com.apple.mobilesafari >/dev/null 2>&1; sleep 3
echo "--- before"; ps -eo pid,stat,etime,args | grep -E "MobileSafari|WebKit|WebContent|Networking|GPU" | grep -v grep
mark=$(wc -l < $LOG)
$A open https://en.wikipedia.org/wiki/Cat >/dev/null 2>&1
for i in $(seq 1 40); do $A snapshot 2>/dev/null | grep -q 'heading "Cat"' && { echo "LOADED after $((i*1))s-ish"; break; }; sleep 1; done
echo "--- after 40 s"; ps -eo pid,stat,etime,wchan:32,args | grep -E "MobileSafari|WebKit|WebContent|Networking|GPU" | grep -v grep
echo "--- dserver.log new lines"; tail -n +$((mark+1)) $LOG | tail -20
S=$(pgrep -f MobileSafari | head -1)
echo "--- Safari threads (wchan)"; for t in /proc/$S/task/*; do echo "$(basename $t) $(cat $t/comm) $(cat $t/wchan)"; done | sort -k3 | uniq -c -f2 | head
echo "--- launchd services with WebKit"; $A snapshot 2>&1 | head -5
