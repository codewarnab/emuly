#!/usr/bin/env bash
cd /tmp/old/rt
kill $(cat var/run/boot.pid var/run/jetsam.pid 2>/dev/null) 2>/dev/null
pkill -f "tail -n .1 -F" 
sudo apt-get install -y -qq python3-dnspython >/dev/null 2>&1 || pip3 install --break-system-packages dnspython
sudo chmod 755 /opt/x86code /opt/x86code/darling
sudo chown -R vscode:vscode /opt/x86code/darling
sudo chown root:root /opt/x86code/darling/bin/darling
sudo chmod 4755 /opt/x86code/darling/bin/darling
ls -l /opt/x86code/darling/bin/
python3 -c "import dns; print(\"dns ok\")"
rm -f var/run/*
bash /tmp/boot.sh > /tmp/boot.out 2>&1
