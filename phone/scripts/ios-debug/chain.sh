# chain.sh: wait for the FI=100 run, rebuild and install, FI=20 run (15 min), then a 2-h soak without FI.
cd /tmp/as
until grep -q STDONE stress-fi.out; do sleep 15; done
nice ninja -C /workspaces/oss/dbuild darlingserver > build.log 2>&1 || { echo BUILDFAIL >> chain.log; exit 1; }
B=$(readlink -f /opt/x86sim/darling)/bin
cp /workspaces/oss/dbuild/src/external/darlingserver/darlingserver $B/darlingserver.tmp && mv -f $B/darlingserver.tmp $B/darlingserver
cp $B/darlingserver /workspaces/oss/darlingserver.p4
echo "installed $(date)" >> chain.log
echo 20 > /tmp/x86sim-fi-stray
bash /tmp/as/stress2.sh 900 > stress-fi20.out 2>&1
rm -f /tmp/x86sim-fi-stray
echo "fi20 done $(date)" >> chain.log
bash /tmp/as/stress2.sh 7200 > stress-soak.out 2>&1
echo "soak done $(date) CHAINDONE" >> chain.log
