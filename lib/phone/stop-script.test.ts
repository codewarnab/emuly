import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const STOP = join(process.cwd(), "phone", "scripts", "stop.sh");
const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
const NEVER = 999;

/** All times are seconds on the script's own clock. */
type Phone = { bootRunning?: boolean; startsAtS?: number; refuseKills?: number; losesKill?: boolean; killHangs?: boolean; exitsAfterS?: number };

const FAKE_ADB = `#!/usr/bin/env bash
[ "$LIMITED" = yes ] || echo "adb without a time limit" >> "$FAKE/log"
case "$*" in
  "-s emulator-5554 emu kill")
    echo kill >> "$FAKE/log"
    [ "$KILL_HANGS" = false ] || exec sleep 60
    [ "$(grep -c '^kill$' "$FAKE/log")" -gt "$REFUSE_KILLS" ] || { echo "Connection refused" >&2; exit 1; }
    echo "OK: killing emulator, bye bye"
    [ "$LOSES_KILL" = true ] || touch "$FAKE/killed" ;;
  *) echo "adb $*" >> "$FAKE/log"; exit 1 ;;
esac`;

// Bash functions win over env.sh's PATH. pgrep and pkill match real command lines, so a wrong pattern finds nothing.
const FAKES = `
BOOT_COMMAND="bash scripts/boot.sh cold"
QEMU_COMMAND="/opt/android-sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64-headless -avd t -no-window"
pgrep() {
  [ "$1" = -f ] || return 1
  if [[ "$BOOT_COMMAND" =~ $2 ]]; then [ "$BOOT_RUNNING" = true ]
  elif [[ "$QEMU_COMMAND" =~ $2 ]]; then qemu_alive
  else return 1; fi
}
qemu_alive() {
  if [ ! -f "$FAKE/killed" ]; then [ "$SECONDS" -ge "$STARTS_AT_S" ]; return; fi
  [ -n "$gone_at" ] || gone_at=$((SECONDS + EXITS_AFTER_S))
  [ "$SECONDS" -lt "$gone_at" ]
}
pkill() {
  [ "$1 $2" = "-TERM -f" ] && [[ "$QEMU_COMMAND" =~ $3 ]] || return 1
  [ "$SECONDS" -le 40 ] || echo "SIGTERM only after $SECONDS s" >> "$FAKE/log"
  echo SIGTERM >> "$FAKE/log"; touch "$FAKE/killed"
}
sleep() { SECONDS=$((SECONDS + $1)); }
# A kill that hangs meets the real timeout, after 1 s.
timeout() {
  local limit=$1; shift
  [ "$limit" -le 20 ] || echo "a limit of $limit s" >> "$FAKE/log"
  case "$KILL_HANGS $*" in "true "*kill) limit=1 ;; esac
  LIMITED=yes command timeout "$limit" "$@"
}
export BOOT_COMMAND QEMU_COMMAND gone_at=
export -f pgrep pkill qemu_alive sleep timeout
bash "$0"`;

/** Runs the real stop.sh against a fake emulator. `sleep` moves SECONDS, so a wait of 120 s takes no real time. */
function stop({ bootRunning = false, startsAtS = 0, refuseKills = 0, losesKill = false, killHangs = false, exitsAfterS = 0 }: Phone) {
  const dir = mkdtempSync(join(tmpdir(), "emuly-stop-")), fakeAdb = join(dir, "adb"), log = join(dir, "log");
  try {
    writeFileSync(fakeAdb, FAKE_ADB, { mode: 0o755 });
    const run = spawnSync(bash, ["-c", FAKES, STOP], { encoding: "utf8", timeout: 20_000, env: { ...process.env, FAKE: dir, ADB: fakeAdb,
      BOOT_RUNNING: String(bootRunning), STARTS_AT_S: String(startsAtS), REFUSE_KILLS: String(refuseKills), LOSES_KILL: String(losesKill), KILL_HANGS: String(killHangs),
      EXITS_AFTER_S: String(exitsAfterS) } });
    const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    return { status: run.status, output: run.stdout + run.stderr, calls };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const options = { skip: process.platform === "win32" && !existsSync(bash) && "Git Bash is not installed", timeout: 30_000 };

test("a stop sends the kill until the new emulator accepts it, and waits while it shuts down", options, () => {
  const { status, output, calls } = stop({ refuseKills: 3, exitsAfterS: 5 });
  assert.equal(status, 0, output);
  assert.deepEqual(calls, ["kill", "kill", "kill", "kill"]);
});

test("a stop sends SIGTERM when a new emulator accepted the kill but did not act on it", options, () => {
  const { status, output, calls } = stop({ losesKill: true, exitsAfterS: 3 });
  assert.equal(status, 0, output);
  assert.deepEqual(calls, ["kill", "SIGTERM"]);
  assert.match(output, /did not act on the kill/);
});

test("a stop sends SIGTERM when the console of the emulator does not answer", options, () => {
  const { status, output, calls } = stop({ killHangs: true });
  assert.equal(status, 0, output);
  assert.deepEqual(calls, ["kill", "SIGTERM"]);
});

test("a stop waits for the emulator that a running boot.sh starts in a moment", options, () => {
  const { status, output, calls } = stop({ bootRunning: true, startsAtS: 8 });
  assert.equal(status, 0, output);
  assert.deepEqual(calls, ["kill"]);
});

test("a boot.sh that never starts the emulator is not a success", options, () => {
  const { status, calls } = stop({ bootRunning: true, startsAtS: NEVER });
  assert.equal(status, 2);
  assert.deepEqual(calls, []);
});

test("a stop of a phone that is off touches nothing", options, () => {
  const { status, output, calls } = stop({ startsAtS: NEVER });
  assert.equal(status, 0, output);
  assert.deepEqual(calls, []);
});

test("a stop waits 120 s for an emulator to exit, and no longer", options, () => {
  // More would pass the 240 s that the server waits.
  assert.equal(stop({ exitsAfterS: 90 }).status, 0);
  assert.equal(stop({ exitsAfterS: 200 }).status, 2);
});
