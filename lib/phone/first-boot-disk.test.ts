import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scripts = join(process.cwd(), "phone", "scripts").replaceAll("\\", "/");

/**
 * Runs `command` with env.sh loaded. `free` is what df reports, one value for each 2 s of waiting (the last one
 * stays). sleep moves bash's own SECONDS clock, so a long wait takes no time.
 */
function run(t: { after: (fn: () => void) => void }, command: string, free: number[],
  { userdata = false, prebuild = false, server = true, age = 0 } = {}) {
  const home = mkdtempSync(join(tmpdir(), "emuly-disk-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const avd = join(home, ".android", "avd", "t.avd");
  mkdirSync(avd, { recursive: true });
  if (server) mkdirSync(join(home, "emuly"));
  if (userdata) writeFileSync(join(avd, "userdata-qemu.img"), "data");
  const output = execFileSync("bash", ["-c", `set -euo pipefail
    export HOME="$1"; source "$2/env.sh"
    frees=(${free.join(" ")}); tick=0; seen=
    free_disk_mb() { echo "\${frees[$(( tick < \${#frees[@]} ? tick : \${#frees[@]} - 1 ))]}"; }
    sleep() { tick=$((tick + 1)); SECONDS=$((SECONDS + $1)); [ ! -f "$HOME/emuly/.disk-state" ] || seen=$(cat "$HOME/emuly/.disk-state"); }
    qemu_running() { return 1; }
    creation_age_s() { echo $((${age} + tick * 2)); }
    status=0; ${command} || status=$?
    echo "status=$status waited=$((tick * 2)) seen=$seen"`, "_", home.replaceAll("\\", "/"), scripts],
  { encoding: "utf8", env: { ...process.env, EMULY_PREBUILD: prebuild ? "1" : "0", DISK_WAIT_S: "40" } });
  const state = join(home, "emuly", ".disk-state");
  return { output, state: existsSync(state) ? readFileSync(state, "utf8").trim() : "", home };
}

test("the first boot waits until the 14 GB data partition fits, and tells the server that it waits", t => {
  const result = run(t, "wait_for_userdata_space", [3520, 3520, 3520, 22514]);
  assert.match(result.output, /status=0 waited=6 seen=wait/);
  assert.equal(result.state, "");
});

test("14 GiB free is too little for a 14 GB partition: the emulator needs 1.2 times the size", t => {
  assert.match(run(t, "wait_for_userdata_space", [14336, 17461, 17462]).output, /status=0 waited=4/);
  assert.match(run(t, "data_partition_gb", [17461]).output, /^12\n/);
  assert.match(run(t, "data_partition_gb", [17462]).output, /^14\n/);
});

test("room for 12 GB ends the long wait, after a short one for 14 GB", t => {
  assert.match(run(t, "wait_for_userdata_space", [9000, 16770]).output, /status=0 waited=(1[0-9]|2[0-2]) /);
  assert.match(run(t, "data_partition_gb", [16770]).output, /^12\n/);
});

test("a disk that stays low gives 6 GB when that fits, and a clear failure when it does not", t => {
  assert.match(run(t, "wait_for_userdata_space", [9000]).output, /status=0 waited=(3[0-9]|40)/);
  const low = run(t, "wait_for_userdata_space", [5000]);
  assert.match(low.output, /FATAL: the codespace disk is too full.*5000 MB free, 7630 MB needed[^]*status=1 waited=(3[0-9]|40)/);
  assert.equal(low.state, "low");
});

test("after the cleanup time a check does not wait again", t => {
  assert.match(run(t, "wait_for_userdata_space", [14998], { age: 600 }).output, /status=0 waited=0/);
  assert.match(run(t, "data_partition_gb", [14998]).output, /^10\n/);
  assert.match(run(t, "wait_for_userdata_space", [14998], { age: 30 }).output, /status=0 waited=1[0-2] /);
});

test("a phone that has its Android data never waits, also on a full disk", t => {
  assert.match(run(t, "wait_for_userdata_space", [100], { userdata: true }).output, /status=0 waited=0/);
});

test("a prebuild does not wait or settle for 6 GB, and does not make ~/emuly", t => {
  const result = run(t, "wait_for_userdata_space", [9000], { prebuild: true, server: false });
  assert.match(result.output, /status=1 waited=0/);
  assert.equal(existsSync(join(result.home, "emuly")), false);
});

test("the image install asks for more room for Android 13 and 17", t => {
  const images = ["android-33;google_apis", "android-31;google_apis", "android-37.2;google_apis", "android-37.2;google_apis_playstore"];
  const { output } = run(t, images.map(image => `image_space_mb "system-images;${image};x86_64"`).join("; "), [1]);
  assert.match(output, /^11264\n7168\n12800\n8704\n/);
});

test("the empty blocks of an image go back to the disk, and a disk that cannot do that does not stop setup", t => {
  const ok = run(t, `fallocate() { tick=1; }; release_empty_blocks /sdk/system.img`, [7583, 12782]);
  assert.match(ok.output, /disk: 7583 MB free, 12782 MB after the empty blocks of system.img were released[^]*status=0/);
  assert.match(run(t, `fallocate() { return 1; }; release_empty_blocks /sdk/system.img`, [7583]).output, /stay on the disk\nstatus=0/);
});
