# stress2.sh DURATION_S OUTFILE: Safari page loads until DURATION_S; a failed page restarts Safari (the Safari hang
# is a separate bug); counts loads, fails, and whether darlingserver survives. Extra env (DSERVER_*) passes through.
D=${1:-1800}
cd /tmp/as; . ./env.sh; A=~/.local/bin/agent-sim; ulimit -c unlimited
L=$(sed -n "/^LEAN_JOBS=/,/\"$/p" src/scripts/phone.sh | tr -d "\"\t" | sed "s/LEAN_JOBS=//" | tr "\n" " ")
export AGENT_SIM_SERVICES=lean LP_NUM_THREADS=3 AGENT_SIM_EXTRA_JOBS="$L com.apple.geod com.apple.locationd com.apple.Maps.mapssyncd com.apple.pasteboard.pasted com.apple.calaccessd com.apple.usernotificationsd"
LOG=/home/vscode/.cache/x86sim/a64prefix-p/private/var/log/dserver.log
$A down >/dev/null 2>&1; sudo rm -rf share/x86sim/var/a64prefix-p/private/var/tmp/x86sim-a64*; : > $LOG 2>/dev/null
t=$(date +%s); $A up >/dev/null 2>&1; echo "boot $(( $(date +%s)-t ))s"
ds=$(pgrep -n -x darlingserver); echo "env DSERVER_FI_STRAY=$(tr '\0' '\n' < /proc/$ds/environ | grep FI_STRAY)"
rs() { $A terminate com.apple.mobilesafari >/dev/null 2>&1; sleep 2; $A launch com.apple.mobilesafari >/dev/null 2>&1; sleep 6; }
rs
ok=0; bad=0; st=$(date +%s)
pl() { t=$(date +%s.%N); $A open $1 >/dev/null 2>&1; for i in $(seq 1 60); do kill -0 $ds 2>/dev/null || return 2; $A snapshot 2>/dev/null | grep -qE "$2" && { printf "  %-40s %.1f s\n" $1 $(echo "$(date +%s.%N)-$t"|bc); return 0; }; sleep 0.3; done; echo "  $1: not loaded, Safari restart"; return 1; }
while [ $(( $(date +%s)-st )) -lt $D ]; do
  for p in Cat Tiger Horse Lion Dog; do
    pl https://en.wikipedia.org/wiki/$p "heading \"$p\""; r=$?
    [ $r = 2 ] && break 2
    [ $r = 0 ] && ok=$((ok+1)) || { bad=$((bad+1)); rs; }
  done
  rs
done
alive=$(kill -0 $ds 2>/dev/null && echo yes || echo NO)
echo "ran $(( $(date +%s)-st ))s; loaded $ok, failed $bad; darlingserver alive: $alive"
grep -E "x86sim|panic" $LOG | tail -15
ls /tmp/cores 2>/dev/null | grep -i darling; echo STDONE
