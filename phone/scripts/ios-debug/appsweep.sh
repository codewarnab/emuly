# appsweep.sh: cold-launch each built-in app N times; record draw time, element count, screenshot size, crash and
# hang evidence. Output: /tmp/as/sweep-<tag>/results.tsv and one folder per failure.
TAG=${1:-base}; N=${2:-3}
cd /tmp/as; . ./env.sh; A=~/.local/bin/agent-sim; L=/tmp/as/cache/x86sim/a64prefix-p/private/var/log/dserver.log
true
O=/tmp/as/sweep-$TAG; mkdir -p $O; R=$O/results.tsv
echo -e "app\ttry\tresult\tsecs\telements\tpng_bytes\tdserver" > $R
APPS="com.apple.Preferences com.apple.mobilesafari com.apple.Maps com.apple.news com.apple.mobilecal com.apple.reminders
com.apple.MobileAddressBook com.apple.MobileSMS com.apple.mobileslideshow com.apple.DocumentsApp com.apple.Health
com.apple.Fitness com.apple.Passbook com.apple.Passwords com.apple.shortcuts com.apple.Bridge com.apple.BarcodeScanner
com.apple.musicrecognition com.apple.Batteries com.apple.TVRemoteApp com.apple.SafetyMonitorApp"
for app in $APPS; do for t in $(seq 1 $N); do
  $A terminate $app >/dev/null 2>&1; sleep 3
  L0=$(wc -l < $L); s=$(date +%s.%N)
  timeout 60 $A launch $app > $O/launch.tmp 2>&1; lrc=$?
  res=hang; secs=-; el=0
  for i in $(seq 1 30); do
    timeout 20 $A snapshot > $O/snap.tmp 2>/dev/null; el=$(grep -c . $O/snap.tmp)
    if [ "$el" -gt 3 ]; then res=drew; secs=$(echo "$(date +%s.%N) - $s" | bc | cut -c1-5); break; fi
    sleep 1
  done
  [ $lrc != 0 ] && [ $res = hang ] && res=launchfail
  png=$O/$app-$t.png; timeout 30 $A screenshot -o $png >/dev/null 2>&1; pb=$(stat -c %s $png 2>/dev/null || echo 0)
  [ $res = drew ] && [ "$pb" -lt 30000 ] && res=blank
  pgrep -x darlingserver >/dev/null && ds=alive || ds=DEAD
  echo -e "$app\t$t\t$res\t$secs\t$el\t$pb\t$ds" | tee -a $R
  if [ $res != drew ]; then F=$O/fail-$app-$t; mkdir -p $F; cp $O/launch.tmp $O/snap.tmp $F/ 2>/dev/null
    timeout 30 $A logs $app 2>&1 | tail -80 > $F/applog.txt; tail -n +$L0 $L | tail -200 > $F/dserver.txt; fi
  grep -E "panic|stray" <(tail -n +$L0 $L) | head -3 >> $O/dserver-alerts.txt
  [ $ds = DEAD ] && { echo "darlingserver died; restarting"; $A down; $A up >/dev/null 2>&1; }
done; done
echo SWEEPDONE | tee -a $R
