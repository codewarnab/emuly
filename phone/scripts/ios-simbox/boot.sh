#!/usr/bin/env bash
# Boot the simbox iOS phone and print its state.   bash boot.sh
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=env.sh
. "$HERE/env.sh"
[ -n "$X86SIM" ] || { echo "run setup.sh first (a codespace stop deletes /tmp)" >&2; exit 2; }
bash "$HERE/setup.sh" sysctl
simbox native boot "$IOS_PHONE" || "$X86SIM" --phone "$IOS_PHONE" wait home 600 || exit 1
# "SpringBoard slow to answer" on an idle machine means the phone is stuck: stop it and boot again.
"$X86SIM" check 2>&1 | grep "phone $IOS_PHONE"
