import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { adbAction, createTimeline, diff, pictureTime, project, targetOf } from "../../phone/runner/timeline.mjs";
import { parseUi } from "../../phone/runner/ui-tree.mjs";
import { extractFrame } from "../../phone/runner/recording-frame.mjs";

type Row = { kind: string, controls?: any[], added?: any[], removed?: any[], updated?: any[], target?: any, omitted?: number, after?: number };
const shown = (tree: any, options?: any) => project(tree, options).filter(row => row.shown).map(row => row.item);
const at = (top: number, left = 0) => [left, top, left + 100, top + 40];
async function folder(t: { after: (work: () => Promise<void>) => void }) {
  const dir = await mkdtemp(join(tmpdir(), "timeline-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("a screen has text, icon descriptions, ids and states, from top to bottom", () => {
  const nodes = [
    { class: "TextView", text: "कुल: ₹4,855", id: "com.shop:id/total", bounds: at(200) },
    { class: "Button", text: "Add to cart", desc: "Add to cart", id: "com.shop:id/add_to_cart", flags: ["clickable", "disabled"], bounds: at(100) },
    { class: "ImageView", desc: "Search", bounds: at(0) },
    { class: "FrameLayout", id: "com.shop:id/content", bounds: [0, 0, 900, 900] },
    { class: "ProgressBar", bounds: at(300) },
  ];
  assert.deepEqual(shown({ nodes }), [
    { role: "ImageView", desc: "Search" },
    { role: "Button", text: "Add to cart", id: "add_to_cart", state: ["disabled"] },
    { role: "TextView", text: "कुल: ₹4,855", id: "total" },
    { role: "ProgressBar" },
  ]);
  assert.equal(diff(project({ nodes }), project({ nodes: nodes.toReversed() })), undefined, "a new order is no change");
  assert.equal(adbAction(["shell","input tap 4 5"]), undefined);
  assert.equal(adbAction(["shell","input","text","CANARY"]), "type");
  assert.equal(adbAction(["shell","input","keyevent","4"]), "key");
});

test("passwords, input fields, PIN pads and --no-text give no app text", () => {
  const secret = { text: "CANARY", desc: "CANARY", id: "a:id/field" };
  assert.deepEqual(shown({ nodes: [
    { ...secret, class: "TextView", flags: ["password"] },
    { ...secret, class: "android.x.CustomEditText" }, { ...secret, class: "View", flags: ["editable"] },
  ] }), [{ role: "Password field" }, { role: "Input field", id: "field" }, { role: "Input field", id: "field" }]);

  const pad = { nodes: [{ class: "TextView", text: "Enter PIN", bounds: at(0) }, ...[1, 2, 3, 4, 5].map(n =>
    ({ class: "Button", text: String(n), desc: String(n), id: "a:id/key" + n, flags: ["clickable"], bounds: at(n * 100) }))] };
  assert.deepEqual(new Set(shown(pad).slice(1).map(item => JSON.stringify(item))), new Set(['{"role":"Button","text":"[code]"}']));
  assert.deepEqual(targetOf(project(pad), [10, 310]), { role: "Button", text: "[code]" });
  const plain = { nodes: pad.nodes.slice(1) };
  assert.equal(targetOf(project(plain), [10, 310])!.text, "3", "a calculator keeps its keys");

  const cart = { nodes: [{ class: "Button", text: "CANARY", desc: "CANARY 2", id: "a:id/buy", flags: ["selected"] }] };
  assert.deepEqual(shown(cart, { text: false }), [{ role: "Button", id: "buy", state: ["selected"] }]);
});

test("a reader sample has no keyboard and no text from inside a field", () => {
  const node = (attributes: string, children = "") => `<node class="android.widget.TextView" bounds="[0,0][100,50]" ${attributes}>${children}</node>`;
  const xml = `<hierarchy rotation="0">${node('text="Title"')}${node('text="CANARY1" editable="true"', node('text="CANARY2"', node('text="CANARY3"')) +
    node('text="CANARY4" content-desc="Clear" clickable="true"'))}${node('text="After"')}<keyboard bounds="[0,100][100,200]">` +
    `<node class="android.widget.TextView" text="CANARY5" clickable="true" bounds="[0,100][50,120]"></node></keyboard></hierarchy>`;
  const tree = parseUi(xml, { all: false, keys: false, inputs: true })!;
  assert.deepEqual(shown(tree), [{ role: "TextView", text: "Title" }, { role: "Input field" }, { role: "TextView", desc: "Clear" }, { role: "TextView", text: "After" }]);
  assert.equal(parseUi(xml)!.nodes.length, 7, "GET /ui stays as it was");
  const dump = '<hierarchy rotation="0"><node class="android.widget.EditText" text="CANARY" bounds="[0,0][9,9]" /><node class="android.widget.TextView" text="After" bounds="[0,9][9,19]" /></hierarchy>';
  assert.deepEqual(shown(parseUi(dump, { inputs: true })!), [{ role: "Input field" }, { role: "TextView", text: "After" }]);
});

test("a changed control is an update with the old and new text", () => {
  const view = (text: string, id?: string, flags: string[] = [], top = 0) => ({ nodes: [{ class: "TextView", text, id, flags, bounds: at(top) }] });
  const change = (a: any, b: any) => diff(project(a), project(b)) as Row;
  assert.deepEqual(change(view("Cart: 1 item", "a:id/cart"), view("Cart: 2 items", "a:id/cart", ["checked"], 50)).updated, [
    { role: "TextView", id: "cart", field: "text", from: "Cart: 1 item", value: "Cart: 2 items" },
    { role: "TextView", text: "Cart: 2 items", id: "cart", field: "checked", value: true }]);
  // Compose, React Native and web controls often have no id: the place says it is the same one.
  assert.deepEqual(change(view("1 item"), view("2 items")).updated, [{ role: "TextView", field: "text", from: "1 item", value: "2 items" }]);
  assert.deepEqual(change(view("Email me"), view("Sent", undefined, [], 400)),
    { kind: "change", added: [{ role: "TextView", text: "Sent" }], removed: [{ role: "TextView", text: "Email me" }], omitted: 0 });
  assert.equal(change(view("a@example.com", "a:id/x"), view("b@example.com", "a:id/x")), undefined, "a hidden value changes silently");
  const list = (from: number) => ({ nodes: Array.from({ length: 15 }, (_, i) => ({ class: "TextView", text: "Item " + (from + i), id: "a:id/row", bounds: at(i * 50) })) });
  const scroll = change(list(0), list(15));
  assert.equal(scroll.kind, "screen", "a new page shows what it has, not what went away");
  assert.equal(scroll.controls![0].text, "Item 15");
  const row = (text: string) => ({ nodes: ["A", text, "C"].map((value, i) => ({ class: "TextView", text: value, id: "a:id/summary", bounds: at(i * 50) })) });
  assert.deepEqual(change(row("Off"), row("On")).updated, [{ role: "TextView", id: "summary", field: "text", from: "Off", value: "On" }]);
  const spoken = (n: number) => ({ nodes: [{ class: "TextView", text: String(n), desc: n + " seconds", id: "a:id/t" }] });
  assert.equal(change(spoken(4), spoken(3)).updated!.length, 1, "text and description give one line");
});

test("an app that draws its screen again gives only the real change, and a failed read is tried again", async t => {
  const path = join(await folder(t), "log");
  const page = (text: string) => ({ nodes: [text, ..."ABCDEFGHIJ"].map((value, i) => ({ class: "Button", text: value, id: "a:id/b" + i, bounds: at(i * 50) })) });
  const screens: any[] = [page("00s"), { nodes: [] }, page("05s"), new Error("busy"), page("06s")];
  const log = createTimeline({ path, sample: async () => { const next = screens.length > 1 ? screens.shift() : screens[0]; if (next instanceof Error) throw next; return next; } });
  log.video(0);
  await new Promise(resolve => setTimeout(resolve, 300));
  log.video(300, 1);
  await new Promise(resolve => setTimeout(resolve, 600));
  log.video(900, 2);
  await new Promise(resolve => setTimeout(resolve, 1400)); // The picture does not change again.
  await log.finish();
  const rows = log.page(0, 20, 32768).events as (Row & { reason?: string })[];
  assert.deepEqual(rows.map(row => row.kind), ["screen", "change", "change"], "one failed read is no gap");
  assert.deepEqual([rows[1]!.added, rows[1]!.removed, rows[1]!.updated!.length], [[], [], 1]);
  assert.equal(rows[1]!.updated![0].value, "05s");
  assert.equal(rows[2]!.updated![0].value, "06s");
});

test("a tap names the button, also when its text is a control inside it", () => {
  const rows = project({ nodes: [
    { class: "View", flags: ["clickable"], bounds: [0, 0, 1000, 1000] },
    { class: "View", flags: ["clickable"], id: "a:id/buy", bounds: [100, 100, 500, 200] },
    { class: "TextView", text: "Buy now", bounds: [200, 120, 400, 180] },
    { class: "View", flags: ["editable", "clickable"], text: "CANARY", id: "a:id/name", bounds: [100, 300, 500, 400] },
  ] });
  assert.deepEqual(targetOf(rows, [300, 150]), { role: "View", id: "buy", text: "Buy now" });
  assert.deepEqual(targetOf(rows, [150, 110]), { role: "View", id: "buy", text: "Buy now" });
  assert.deepEqual(targetOf(rows, [300, 350]), { role: "Input field", id: "name" });
  assert.equal(targetOf(rows, [2000, 2000]), undefined);
});

test("a result that is read before its tap has a row still belongs to the tap", async t => {
  const path = join(await folder(t), "log");
  let text = "7+5", release = () => {};
  const log = createTimeline({ path, sample: async () => { const value = text; await new Promise<void>(resolve => { release = resolve; }); return { nodes: [{ class: "TextView", text: value, id: "a:id/result" }] }; } });
  const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  log.video(0);
  await pause(180); release(); await pause(20);
  const began = log.now();
  text = "12";
  log.video(200, 1);
  await pause(300);
  log.action("tap", "adb", undefined, began);
  release(); await pause(20);
  const rows = log.page(0, 9, 8192).events as Row[];
  assert.deepEqual(rows.map(row => [row.kind, row.after]), [["screen", undefined], ["action", undefined], ["change", 2]]);
  await log.finish();
});

test("boxes that only hold a labelled control are left out", () => {
  const box = { class: "View", flags: ["clickable"], bounds: [0, 0, 100, 100] };
  assert.deepEqual(shown({ nodes: [{ ...box, id: "a:id/box" }, { class: "TextView", text: "Length", bounds: [10, 10, 90, 90] },
    { ...box, id: "a:id/add", bounds: [0, 200, 100, 300] }, { class: "ImageView", flags: ["selected"], id: "a:id/icon", bounds: [0, 400, 9, 409] }] }),
  [{ role: "TextView", text: "Length" }, { role: "View", id: "add" }]);
});

test("a very large row is cut, the log goes on, and a restart reads it back", async t => {
  const path = join(await folder(t), "log");
  const long = "नमस्ते दुनिया ".repeat(20);
  let screen = 0;
  const log = createTimeline({ path, sample: async () => ({ nodes: Array.from({ length: 40 }, (_, i) =>
    ({ class: "TextView", text: `${screen}-${i} ${long}`, desc: `d${screen}-${i} ${long}`, bounds: at(i * 50 + screen) })) }) });
  log.video(0);
  await log.settle(500);
  screen = 7;
  log.video(20, 1);
  await log.settle(500);
  await log.finish();
  const [first, second] = [log.event(1) as Row, log.event(2) as Row];
  assert.equal(first.kind, "screen");
  assert.equal(second.kind, "screen");
  assert.ok(first.controls!.length > 0 && first.controls!.length + first.omitted! === 40 && second.omitted! > 0);
  assert.ok((await readFile(path, "utf8")).split("\n").every(line => Buffer.byteLength(line) <= 4096));
  assert.equal(log.status().coverage, "ok");
  const small = log.page(0, 20, 4500);
  assert.equal(small.events.length, 1, "a full page keeps at least one event");
  assert.equal(small.next_after, 1);
  const again = createTimeline({ path, mode: "sampled" });
  await again.restore(log.status(), Infinity);
  assert.deepEqual(again.page(0, 20, 32768), log.page(0, 20, 32768));
  await writeFile(path, (await readFile(path, "utf8")).replace("TextView", "Bad\\u202erole"));
  const broken = createTimeline({ path, mode: "sampled" });
  await broken.restore(log.status(), Infinity);
  assert.equal(broken.status().coverage, "unavailable");
});

test("a timer writes few events, and the last value is there at the stop", async t => {
  const path = join(await folder(t), "log");
  let count = 0;
  const log = createTimeline({ path, sample: async () => ({ nodes: [{ class: "TextView", text: "Left: " + count, id: "a:id/timer" }] }) });
  for (; count < 9; count++) {
    log.video(count * 300, count);
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  log.video(count * 300, count);
  await log.settle(500);
  await log.finish();
  assert.equal(log.status().gaps, 0);
  const changes = (log.page(0, 50, 32768).events as Row[]).slice(1).map(row => row.updated![0]);
  assert.ok(changes.length >= 2 && changes.length <= 5, JSON.stringify(changes));
  assert.equal(changes.at(-1).value, "Left: 9");
  for (let i = 1; i < changes.length; i++) assert.equal(changes[i].from, changes[i - 1].value, "a held change starts at the last written text");
});

test("no secret reaches the file, the reply or an error", async t => {
  const path = join(await folder(t), "log");
  const log = createTimeline({ path, sample: async () => ({ nodes: [
    { class: "EditText", text: "CANARY-field" }, { class: "TextView", flags: ["password"], text: "CANARY-password" },
    { class: "TextView", text: "Results for CANARY typed" }, { class: "TextView", text: "canary@example.com" },
    { class: "TextView", text: "https://u:CANARY@example.com/?k=CANARY" }, { class: "TextView", text: "ghp_CANARYCANARY12345" },
    { class: "TextView", text: "Your code is 482913" }, { class: "CANARY", text: "Visible" },
  ] }) });
  log.video(0);
  log.typing("CANARY typed");
  log.action("type");
  await log.settle(500);
  await log.finish();
  const file = await readFile(path, "utf8");
  assert.match(file, /Results for \[typed\]/);
  assert.match(file, /Visible/);
  assert.doesNotMatch(file + JSON.stringify([log.page(0, 20, 8192), log.status()]), /canary|482913/i);
});

test("capture bounds the log, preserves same-time order and survives a failed writer", async t => {
  const dir = await mkdtemp(join(tmpdir(), "timeline-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "log");
  const log = createTimeline({ path, sample: undefined, clock: () => 1 });
  log.video(0);
  for (let i = 0; i < 10005; i++) log.action("tap");
  await log.finish();
  assert.equal(log.status().coverage, "partial");
  const page = log.page(0, 20, 8192);
  assert.equal(page.next_after, 20);
  assert.equal(page.events[0].t_s, 0);
  const first = await readFile(path, "utf8");
  assert.ok(first.length <= 4194304);
  const blocked = createTimeline({ path, sample: undefined });
  blocked.video(0);
  await blocked.finish();
  assert.notEqual(blocked.status().coverage, "ok");
  assert.equal(await readFile(path, "utf8"), first);
});

const decoder = ["ffmpeg","ffprobe"].every(command => spawnSync(command, ["-version"]).status === 0);
test("sparse MP4 selects the displayed frame, rejects parallel work and preserves the endpoint", { skip: !decoder }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "timeline-frame-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "fixture.mp4");
  execFileSync("ffmpeg", ["-loglevel","error","-f","lavfi","-i","testsrc2=s=96x96:r=10:d=6",
    "-vf","select=eq(n\\,0)+eq(n\\,3)+eq(n\\,59)","-fps_mode","vfr","-c:v","mpeg4","-bf","0","-video_track_timescale","90000",file]);
  const middle = extractFrame(file, 5.899, undefined);
  await assert.rejects(extractFrame(file, 0, undefined), { code: "frame_busy" });
  const result = await middle;
  assert.equal(result.time, 300);
  assert.equal((await extractFrame(file, 0, undefined)).time, 0);
  const end = await extractFrame(file, 6, undefined);
  assert.equal(end.time, 5900);
  assert.notDeepEqual(result.jpeg, end.jpeg);
});

test("sample after a tap records a delayed error and a gap breaks association", async t => {
  const dir = await mkdtemp(join(tmpdir(), "timeline-screen-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let now = 0;
  const states = ["Sign in", "Loading", "Invalid credentials", "", "", "", "", "Back"];
  const log = createTimeline({ path: join(dir, "log"), clock: () => now, sample: async () => {
    const label = states.shift();
    if (!label) throw new Error("CANARY");
    return { nodes: [{ class: "Button", text: label }] };
  } });
  for (let i = 0; i < 8; i++) { // Four failed reads in a row are a gap.
    now = i * 1000;
    log.video(now);
    if (i === 1) log.action("tap");
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  await log.finish();
  const page = log.page(0, 20, 8192);
  assert.deepEqual(page.events.map((row: { kind: string }) => row.kind), ["screen", "action", "change", "change", "gap", "screen"]);
  assert.equal(log.event(4).after, 2);
  assert.equal(log.event(6).after, undefined);
  assert.doesNotMatch(JSON.stringify(page), /CANARY/);
});

test("a stop reads a change that just happened, and does not wait for a still or busy screen", async t => {
  const dir = await mkdtemp(join(tmpdir(), "timeline-settle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let label = "Loading", reads = 0, error: Error | undefined;
  const log = createTimeline({ path: join(dir, "log"), sample: async () => {
    reads++;
    await new Promise(resolve => setTimeout(resolve, 20));
    if (error) throw error;
    return { nodes: [{ class: "Button", text: label }] };
  } });
  log.video(0);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(reads, 1);
  await log.settle(250);
  assert.equal(reads, 1, "a still screen needs no read");
  label = "Invalid credentials";
  log.video(200, 1);
  await log.settle(250);
  assert.equal(reads, 2);
  assert.deepEqual((log.event(2) as Row).updated, [{ role: "Button", field: "text", from: "Loading", value: "Invalid credentials" }]);
  error = Object.assign(new Error("busy"), { reason: "busy" });
  log.video(400, 2);
  await log.settle(250);
  log.video(410, 3);
  await log.settle(250);
  assert.equal(reads, 3, "a busy reader is left alone");
  await log.finish();
  assert.equal(log.event(3).reason, "reader_busy", "a change that nobody could read is a gap");
});

test("a reader with no window yet is read again before it disconnects", async t => {
  const dir = await mkdtemp(join(tmpdir(), "timeline-root-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const at: number[] = [];
  const log = createTimeline({ path: join(dir, "log"), sample: async () => {
    at.push(performance.now());
    if (at.length < 3) throw new Error("UI reader: IllegalStateException");
    return { nodes: [{ class: "Button", text: "Sign in" }] };
  } });
  log.video(0);
  await new Promise(resolve => setTimeout(resolve, 450));
  await log.finish();
  assert.equal(at.length, 3);
  assert.ok(at[1] - at[0] < 200 && at[2] - at[1] < 200, "each retry comes in the 300 ms before the reader disconnects");
  assert.deepEqual(log.page(0, 20, 8192).events.map((row: { kind: string }) => row.kind), ["screen"]);
});

test("late video frames do not move the log time, and a lost piece of video does", async t => {
  let now = 0;
  const log = createTimeline({ path: join(await folder(t), "log"), sample: undefined, clock: () => now });
  const frame = (at: number, ms: number) => { now = at; log.video(ms); };
  frame(100, 0); // The first frame came 100 ms late, the next one at once.
  frame(200, 200);
  frame(1900, 1000); // 900 ms late
  log.action("tap");
  frame(2000, 1950);
  now = 2100;
  log.action("key");
  for (let at = 5000; at <= 9000; at += 500) frame(at, at - 2000); // The video lost 2 s for good.
  now = 9100;
  log.action("tap");
  await log.finish();
  assert.deepEqual(log.page(0, 20, 8192).events.map((row: { kind: string, t_s: number }) => [row.kind, row.t_s]),
    [["action", 1.9], ["action", 2.1], ["gap", 6.5], ["action", 7.1]]);
  log.trim(7000);
  assert.equal(log.event(4).t_s, 7, "a row just after the last frame moves to the end of the video");
});

test("a screen that was missed during failed reads leaves a gap, and the next change keeps its tap", async t => {
  let now = 0;
  const states = ["Calculator", "", "", "Result"];
  const log = createTimeline({ path: join(await folder(t), "log"), clock: () => now, sample: async () => {
    const label = states.shift();
    if (!label) throw new Error("busy");
    return { nodes: [{ class: "Button", text: label }] };
  } });
  for (let i = 0; i < 4; i++) {
    now = i * 1000;
    log.video(now);
    if (i === 1) log.action("tap");
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  await log.finish();
  assert.deepEqual(log.page(0, 20, 8192).events.map((row: Row & { reason?: string }) => [row.kind, row.reason, row.after]),
    [["screen", undefined, undefined], ["action", undefined, undefined], ["gap", "reader_busy", undefined], ["change", undefined, 2]]);
});

test("a small page that the next action closes is in the log", async t => {
  const keys = Array.from({ length: 20 }, (_, i) => "Key " + i), states = [keys, ["Converter", "Length"], keys];
  let now = 0;
  const log = createTimeline({ path: join(await folder(t), "log"), clock: () => now, sample: async () =>
    ({ nodes: states.shift()!.map((text, i) => ({ class: "TextView", text, bounds: at(i * 50) })) }) });
  log.video(0);
  await new Promise(resolve => setTimeout(resolve, 150));
  now = 1000;
  log.action("tap");
  await new Promise(resolve => setTimeout(resolve, 170)); // The read of the small page is done, the second one is not.
  log.action("key");
  now = 2000;
  await new Promise(resolve => setTimeout(resolve, 150));
  await log.finish();
  const events = log.page(0, 20, 8192).events;
  assert.deepEqual(events.map((row: Row) => [row.kind, row.after]), [["screen", undefined], ["action", undefined], ["screen", 2], ["action", undefined], ["change", 4]]);
  assert.deepEqual(events[2].controls.map((item: any) => item.text), ["Converter", "Length"]);
});

test("the picture of a change is taken after the app drew it, and before the next event", () => {
  const change = { kind: "change", t_s: 5 };
  assert.equal(pictureTime(change, [], 20), 6);
  assert.equal(pictureTime(change, [], 5.4), 5.4);
  assert.equal(pictureTime(change, [{ kind: "gap", t_s: 5.1 }, { kind: "action", t_s: 5.3 }], 20), 5.3);
  assert.equal(pictureTime({ kind: "action", t_s: 5 }, [], 20), 5);
  // The next screen is drawn before its row is written: that picture is not the one of this row.
  assert.equal(pictureTime(change, [{ kind: "change", t_s: 5.9, from_s: 5.3 }], 20), 5.28);
  assert.equal(pictureTime({ ...change, from_s: 4.6 }, [{ kind: "change", t_s: 5.4, from_s: 4.9 }], 20), 4.88);
});

/** A recording with a clock that the test moves. Each step is a new picture; the read of it takes `reads` ms. */
async function steps(t: { after: (work: () => Promise<void>) => void }, list: { at: number, nodes: any[], takes?: number, tap?: number }[]) {
  let now = 0, step = list[0]!;
  const log = createTimeline({ path: join(await folder(t), "log"), clock: () => now, sample: async () => { now += step.takes ?? 0; return { nodes: step.nodes }; } });
  for (step of list) {
    now = Math.max(now, step.at);
    if (step.tap !== undefined) log.action("tap");
    else log.video(now, step.at);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  await log.finish();
  return log.page(0, 50, 32768).events as (Row & { t_s: number, from_s?: number, reason?: string })[];
}
const label = (text: string) => ({ class: "TextView", text, id: "a:id/status", bounds: at(0) });

test("a held text is in the log before its control goes away and before the next tap", async t => {
  const other = { class: "Button", text: "Other", bounds: at(200) };
  const quick = ["S0", "S1", "S2", "S3", "Failed"].map((text, i) => ({ at: i * 300, nodes: [label(text), other] }));
  const closed = await steps(t, [...quick, { at: 1500, nodes: [other] }]);
  assert.deepEqual(closed.slice(-2).map(row => row.updated?.[0].value ?? row.removed!.map(item => item.text)), ["Failed", ["Failed"]]);
  const tapped = await steps(t, [...quick, { at: 1500, nodes: quick[4]!.nodes, tap: 1 }]);
  const failed = tapped.find(row => row.updated?.[0].value === "Failed")!;
  assert.equal(failed.after, undefined, "the tap came later");
  assert.equal(tapped.at(-1)!.kind, "action");
});

test("each slow read gives its own gap, with the time from which nobody looked", async t => {
  const nodes = [label("Same")];
  const rows = await steps(t, [{ at: 0, nodes }, { at: 10_000, nodes, takes: 3000 }, { at: 20_000, nodes }, { at: 60_000, nodes, takes: 3000 }]);
  assert.deepEqual(rows.slice(1).map(row => [row.kind, row.reason, row.from_s, row.t_s]), [["gap", "reader_busy", 10, 13], ["gap", "reader_busy", 60, 63]]);
});

test("a slow read after a tap tells from when a picture can show its change", async t => {
  // A web login on a phone: the keyboard hid the password field, and the page moved before this read ended.
  const rows = await steps(t, [{ at: 0, nodes: [label("Password")] }, { at: 5000, nodes: [label("Keyboard")], tap: 1, takes: 3000 }, { at: 9000, nodes: [label("Moved")] }]);
  const row = rows.find(item => item.updated?.[0].value === "Keyboard")!;
  assert.deepEqual([row.from_s, row.t_s], [5, 8]);
  assert.equal(pictureTime(row, [{ kind: "change", t_s: 9, from_s: 6 }], 20), 5.98);
});

test("an almost empty page keeps the time of its read when the app hangs after it", async t => {
  const keys = Array.from({ length: 20 }, (_, i) => ({ class: "Button", text: "Key " + i, bounds: at(i * 50) }));
  let now = 0, reads = 0;
  const log = createTimeline({ path: join(await folder(t), "log"), clock: () => now, sample: async () => {
    if (++reads > 2) return new Promise(() => {}); // The app hangs.
    return { nodes: reads === 1 ? keys : [{ class: "Button", text: "Back", bounds: at(0) }] };
  } });
  for (const time of [0, 1000]) { now = time; log.video(now, now); await new Promise(resolve => setTimeout(resolve, 150)); }
  now = 8000;
  log.action("key");
  await log.finish();
  assert.deepEqual((log.page(0, 9, 8192).events as { kind: string, t_s: number }[]).map(row => [row.kind, row.t_s]), [["screen", 0], ["screen", 1], ["action", 8]]);
});
