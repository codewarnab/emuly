import { test } from "node:test";
import assert from "node:assert/strict";
import { storageNoticeMode, storageState, visibleStorageState } from "./storage-state.ts";

const now = Date.parse("2026-12-10T12:00:00Z");
const fresh = new Date(now - 5 * 60_000).toISOString();
const base = { image_version: 2, disk_free_mb: 2048, disk_total_mb: 31182, disk_checked_at: fresh };

test("storageState shows a message only when every value is known, fresh and low", () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ["old image, low disk", { image_version: 1 }, "old"],
    ["current image, low disk", {}, "full"],
    ["version above this server's counts as current", { image_version: 3 }, "full"],
    ["enough disk", { disk_free_mb: 3072 }, "none"],
    ["old image with enough disk shows nothing", { image_version: 1, disk_free_mb: 8000 }, "none"],
    ["unknown version", { image_version: null }, "none"],
    ["unknown free disk", { disk_free_mb: null }, "none"],
    ["unknown total", { disk_total_mb: null }, "none"],
    ["never checked", { disk_checked_at: null }, "none"],
    ["checked 31 min ago", { disk_checked_at: new Date(now - 31 * 60_000).toISOString() }, "none"],
    ["checked in the future", { disk_checked_at: new Date(now + 5 * 60_000).toISOString() }, "none"],
    ["bad date", { disk_checked_at: "soon" }, "none"],
    ["free above total", { disk_free_mb: 40000, disk_total_mb: 31182 }, "none"],
  ];
  for (const [name, change, kind] of cases) assert.equal(storageState({ ...base, ...change }, now).kind, kind, name);
  assert.deepEqual(storageState({ ...base, image_version: 1, disk_free_mb: 1536 }, now), { kind: "old", freeGb: 1.5, totalGb: 30 });
});

test("the switch is off unless set exactly, and only on shows users anything", () => {
  assert.deepEqual([undefined, "", "ON", "true", "shadow", "on"].map(value => storageNoticeMode(value)), ["off", "off", "off", "off", "shadow", "on"]);
  const old = { ...base, image_version: 1 };
  assert.equal(visibleStorageState(old, now, "off").kind, "none");
  assert.equal(visibleStorageState(old, now, "shadow").kind, "none");
  assert.equal(visibleStorageState(old, now, "on").kind, "old");
});
