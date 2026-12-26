import { test } from "node:test";
import assert from "node:assert/strict";
import { createHostInfo, diskMb, parseImageVersion, phoneImageOf } from "../../phone/runner/host-info.mjs";

test("image version: the prebuild file first, then the exact OS release, else null", () => {
  const cases: [unknown, unknown, number | null][] = [
    ["2\n", 'VERSION_ID="20.04"', 2],
    [null, 'PRETTY_NAME="Ubuntu 20.04.6 LTS"\nVERSION_ID="20.04"\n', 1],
    [null, 'VERSION_ID="26.04"', 2],
    [null, 'VERSION_ID="24.04"', null],
    [null, 'VERSION_ID="3.23.8"', null],
    ["abc", null, null],
    ["0", 'VERSION_ID="26.04"', 2],
    [null, null, null],
  ];
  for (const [file, os, want] of cases) assert.equal(parseImageVersion(file, os), want, `${file} / ${os}`);
});

test("disk sizes in MB, or null for impossible values", () => {
  assert.deepEqual(diskMb({ bavail: 5120, bsize: 4 * 1024 * 1024, blocks: 7795 }), { free: 20480, total: 31180 });
  for (const bad of [null, {}, { bavail: 10, bsize: 1, blocks: 0 }, { bavail: 20, bsize: 1, blocks: 10 }]) assert.deepEqual(diskMb(bad), { free: null, total: null });
});

test("/health fields never throw: failed reads give null, logged once; disk is cached for 60 s", async () => {
  const logs: string[] = [];
  let now = 0, stats = 0;
  const info = createHostInfo({ home: "/h", now: () => now, log: (line: string) => logs.push(line),
    read: async () => { throw new Error("ENOENT"); },
    stat: async () => { stats += 1; throw new Error("EIO"); } });
  assert.deepEqual(await info.fields(), { image_version: null, disk_free_mb: null, disk_total_mb: null });
  now = 30_000; await info.fields();
  assert.equal(stats, 1, "cached");
  now = 61_000; await info.fields();
  assert.equal(stats, 2);
  assert.deepEqual(logs.sort(), ["host info: no disk size", "host info: no image version"]);
});

test("the Android image comes from the AVD config, and a missing line is Android 16", () => {
  const image = (path: string) => phoneImageOf(`hw.lcd.width=720\nimage.sysdir.1=${path}\ntag.id=x\n`);
  assert.deepEqual(image("system-images/android-30/google_apis/x86_64/"), { apiLevel: 30, playStore: false });
  assert.deepEqual(image("system-images/android-36/google_apis_playstore/x86_64/"), { apiLevel: 36, playStore: true });
  assert.deepEqual(phoneImageOf(""), { apiLevel: 36, playStore: false });
});
