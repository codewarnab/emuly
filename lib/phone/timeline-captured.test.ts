// Screens that an Emuly phone gave on 23 December 2026 (UiReader.java), without empty attributes and keyboard keys.
// Each one gave wrong rows in the recording timeline. See docs/decisions/recording-timeline-text.md.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLiveUi } from "../../phone/runner/ui-live.mjs";
import { createTimeline } from "../../phone/runner/timeline.mjs";

const load = (name: string) => readFileSync(new URL(`./fixtures/timeline-${name}.xml`, import.meta.url), "utf8");
type Item = { text?: string, desc?: string, role: string };
type Row = { kind: string, reason?: string, controls?: Item[], added?: Item[], removed?: Item[], updated?: (Item & { from?: string, value?: string })[] };
const names = (items: Item[] = []) => items.map(item => item.text ?? item.desc ?? item.role);

/** The rows of a recording in which the phone gives these screens, one after the other. The last one stays. */
async function record(t: { after: (work: () => Promise<void>) => void }, screens: string[]) {
  const dir = await mkdtemp(join(tmpdir(), "timeline-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let reads = 0;
  const live = createLiveUi({ adb: async (args: string[]) => args[1]?.startsWith("pidof") ? "" : "null\n", dump: async () => { throw new Error("not used"); },
    open: async () => ({ closed: false, close: async () => {}, read: async () => ({ width: 720, height: 1440, xml: screens[Math.min(reads++, screens.length - 1)]! }) }) });
  const log = createTimeline({ path: join(dir, "log"), sample: live.sample });
  const started = performance.now();
  for (let picture = 0; reads < screens.length + 1 && performance.now() - started < 5000; picture++) {
    log.video(performance.now() - started, picture);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await log.settle(500);
  await log.finish();
  await live.close();
  return log.page(0, 50, 60_000).events as Row[];
}

test("a read that the app did not finish gives no removed controls: React to-do in Chrome", async t => {
  const full = load("todo-full"); // A recording uses a new web page when it stayed equal for 0.7 s: about four reads.
  const rows = await record(t, [full, full, full, full, load("todo-lost"), load("todo-lost"), full]);
  assert.deepEqual(rows.map(row => row.kind), ["screen"], "nothing changed on the screen");
  assert.ok(names(rows[0]!.controls).includes("todos"));
});

test("a read that stops after one key gives no removed keys, and the new result is there: Calculator", async t => {
  const full = load("calculator"), after = full.replace(/text="0"([^>]*id\/result")/, 'text="7"$1');
  assert.notEqual(after, full);
  // Recorded on the same phone: the log lost each key after "4". The nodes that were already fetched stay.
  const lines = after.split("\n"), last = lines.findIndex(line => line.includes("id/btn_4\""));
  const cut = lines.filter((line, i) => i <= last || !line.includes("id/btn_")).join("\n").replace("<hierarchy", '<hierarchy lost="true"');
  const rows = await record(t, [full, cut, after]);
  assert.deepEqual(rows.map(row => row.kind), ["screen", "change"]);
  assert.deepEqual([rows[1]!.added, rows[1]!.removed, rows[1]!.updated!.map(item => [item.from, item.value])], [[], [], [["0", "7"]]]);
});

test("a control that really goes away is a removed one, and it is there again when it comes back", async t => {
  const full = load("calculator"), without = full.split("\n").filter(line => !line.includes("id/btn_9\"")).join("\n");
  const rows = await record(t, [full, without, full]);
  assert.deepEqual(rows.slice(1).map(row => [names(row.removed), names(row.added)]), [[["9"], []], [[], ["9"]]]);
});

test("a closed side menu below the page is not in the log, an open one is: Joplin", async t => {
  const rows = await record(t, [load("joplin-list"), load("joplin-search"), load("joplin-menu")]);
  const all = rows.map(row => names([...(row.controls ?? []), ...(row.added ?? [])]));
  assert.ok(all[0]!.includes("4. Tips") && !all[0]!.includes("Notebooks") && !all[0]!.includes("Trash"), String(all[0]));
  assert.ok(all[1]!.includes("Search") && !all[1]!.includes("Notebooks") && !all[1]!.includes("Trash"), `few texts lie over it here: ${all[1]}`);
  assert.ok(all.slice(2).flat().includes("Notebooks"), String(all[2]));
});

test("a page that the app keeps at a height of 1 px is not in the log: Joplin", async t => {
  const [row] = await record(t, [load("joplin-note")]);
  const seen = names(row!.controls);
  assert.ok(seen.includes("Back") && seen.includes("Web clipper"));
  assert.ok(!seen.includes("Sidebar") && !seen.includes("Search") && !seen.includes("Sort notes by"), String(seen));
});
