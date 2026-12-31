import { test } from "node:test";
import assert from "node:assert/strict";
import { createHintBox, HINTS, noteAdbArgs } from "./agent-hints.ts";

const base = "https://emuly.test";
const key = { authorization: "Bearer emk_test" };
const req = (method: string, path: string, headers: Record<string, string> = key) => new Request(base + path, { method, headers });
const png = () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } });
const json = (body: unknown) => Response.json(body);

test("an /adb PNG gets hint headers, and the next JSON reply gets the hint once", async () => {
  const box = createHintBox();
  const shot = await box.begin(req("POST", "/v1/phones/p1/adb"))(png());
  assert.equal(shot.headers.get("x-emuly-hint"), "use_screenshot_route");
  assert.equal(shot.headers.get("x-emuly-hint-message"), HINTS.use_screenshot_route);
  assert.equal((await shot.arrayBuffer()).byteLength, 4);

  const tap = await box.begin(req("POST", "/v1/phones/p1/tap"))(json({ ok: true }));
  assert.deepEqual(await tap.json(), { ok: true, hints: [{ code: "use_screenshot_route", message: HINTS.use_screenshot_route }] });

  const again = await box.begin(req("POST", "/v1/phones/p1/tap"))(json({ ok: true }));
  assert.deepEqual(await again.json(), { ok: true });
});

test("the JSON hint is sent at most once per 10 minutes", async () => {
  let now = 0;
  const box = createHintBox(() => now);
  const cycle = async () => {
    await box.begin(req("POST", "/v1/phones/p1/adb"))(png());
    return (await (await box.begin(req("GET", "/v1/phones/p1"))(json({}))).json()) as { hints?: unknown };
  };
  assert.ok((await cycle()).hints);
  now += 60_000;
  assert.equal((await cycle()).hints, undefined);
  now += 10 * 60_000;
  assert.ok((await cycle()).hints);
});

test("no hints for sessions, other keys, hints off, or a screenshot that names its format", async () => {
  const box = createHintBox();
  const session = await box.begin(req("POST", "/v1/phones/p1/adb", { cookie: "emuly_session=x" }))(png());
  assert.equal(session.headers.get("x-emuly-hint"), null);
  const off = await box.begin(req("POST", "/v1/phones/p1/adb", { ...key, "x-emuly-hints": "off" }))(png());
  assert.equal(off.headers.get("x-emuly-hint"), null);
  const route = await box.begin(req("GET", "/v1/phones/p1/screenshot?format=png"))(png());
  assert.equal(route.headers.get("x-emuly-hint"), null);

  await box.begin(req("POST", "/v1/phones/p1/adb"))(png());
  const other = await box.begin(req("GET", "/v1/phones", { authorization: "Bearer emk_other" }))(json({}));
  assert.deepEqual(await other.json(), {});
});

test("status, arrays and existing hints stay as they are", async () => {
  const box = createHintBox();
  await box.begin(req("POST", "/v1/phones/p1/adb"))(png());
  const list = await box.begin(req("GET", "/v1/phones"))(json([1]));
  assert.deepEqual(await list.json(), [1]);
  const error = await box.begin(req("POST", "/v1/phones/p1/tap"))(Response.json({ error: "x" }, { status: 409 }));
  assert.equal(error.status, 409);
  assert.deepEqual(await error.json(), { error: "x", hints: [{ code: "use_screenshot_route", message: HINTS.use_screenshot_route }] });
});

const tapReq = (args: string[], headers: Record<string, string> = key) => new Request(base + "/v1/phones/p1/adb",
  { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ args }) });

test("an /adb tap gets the tap hint in the same reply, once per 10 minutes", async () => {
  let now = 0;
  const box = createHintBox(() => now);
  const tap = async (args: string[]) => (await (await box.begin(tapReq(args))(json({ exit_code: 0 }))).json()) as { hints?: unknown };
  assert.deepEqual((await tap(["shell", "input", "tap", "540", "1200"])).hints,
    [{ code: "tap_by_element", message: HINTS.tap_by_element }]);
  assert.equal((await tap(["shell", "input tap 540 1200"])).hints, undefined);
  now += 10 * 60_000;
  assert.ok((await tap(["shell", "input tap 540 1200"])).hints);
});

test("a large JSON reply with no content-length is not read in full, and the hint waits for the next reply", async () => {
  const box = createHintBox();
  await box.begin(req("POST", "/v1/phones/p1/adb"))(png());
  const chunk = new TextEncoder().encode(`{"stdout":"${"x".repeat(32 * 1024)}`);
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { pulled += 1; if (pulled > 160) controller.close(); else controller.enqueue(pulled === 1 ? chunk : new TextEncoder().encode("x".repeat(32 * 1024))); },
  });
  const big = new Response(stream, { headers: { "content-type": "application/json" } });
  const out = await box.begin(req("POST", "/v1/phones/p1/adb"))(big);
  assert.ok(pulled < 20, `read stopped early (${pulled} chunks)`);
  assert.equal(out.headers.get("content-type"), "application/json");
  const next = await box.begin(req("GET", "/v1/phones/p1"))(json({}));
  assert.ok(((await next.json()) as { hints?: unknown[] }).hints?.length, "the owed hint goes out on the next small reply");
});

test("a 401 gets no hint and adds no caller", async () => {
  const box = createHintBox();
  const denied = await box.begin(req("POST", "/v1/phones/p1/adb"))(new Response(new Uint8Array([1]), { status: 401, headers: { "content-type": "image/png" } }));
  assert.equal(denied.headers.get("x-emuly-hint"), null);
  assert.deepEqual(await (await box.begin(req("GET", "/v1/phones/p1"))(json({}))).json(), {});
});

test("a multipart /adb install gets the app-installs hint once the route notes its args", async () => {
  const form = new FormData();
  form.set("args", JSON.stringify(["install", "@file0"]));
  form.set("file0", new Blob([new Uint8Array(8)]), "a.apk");
  const request = new Request(base + "/v1/phones/p1/adb", { method: "POST", headers: key, body: form });
  const finish = createHintBox().begin(request);
  noteAdbArgs(request, ["install", "@file0"]); // what the adb route does after it reads the form
  const reply = await finish(json({ exit_code: 0 }));
  assert.deepEqual((await reply.json() as { hints?: { code: string }[] }).hints?.map(h => h.code), ["use_app_installs"]);
});

test("emuly install itself gets no app-installs hint", async () => {
  const reply = await createHintBox().begin(tapReq(["install", "@file0"], { ...key, "x-emuly-client": "cli/abcdef0" }))(json({ exit_code: 0 }));
  assert.equal((await reply.json() as { hints?: unknown[] }).hints, undefined);
});

const hintOf = async (args: string[], response: Response, headers: Record<string, string> = key) => {
  const reply = await createHintBox().begin(tapReq(args, headers))(response);
  return ((await reply.json()) as { hints?: { code: string }[] }).hints?.[0]?.code;
};
const refused = () => Response.json({ error: "invalid_input" }, { status: 400 });
const talkbackOn = () => Response.json({ exit_code: 0, talkback_on: true }, { headers: { "x-emuly-talkback": "on" } });

const adbHintCases: { name: string; args: string[]; response: () => Response; headers?: Record<string, string>; hint: string | undefined }[] = [
  // tap
  { name: "other adb input gets no tap hint", args: ["shell", "input swipe 1 2 3 4"], response: () => json({}), hint: undefined },
  { name: "a failed tap gets no tap hint", args: ["shell", "input tap 1 2"], response: () => Response.json({ error: "x" }, { status: 502 }), hint: undefined },
  { name: "hints off gets no tap hint", args: ["shell", "input tap 1 2"], response: () => json({}), headers: { ...key, "x-emuly-hints": "off" }, hint: undefined },
  // apps/open
  { name: "am start, even failed", args: ["shell", "am start -n com.app/.Main"], response: () => json({ exit_code: 1 }), hint: "use_apps_open" },
  { name: "monkey, even failed", args: ["shell", "monkey", "-p", "com.app", "1"], response: () => Response.json({ error: "x" }, { status: 502 }), hint: "use_apps_open" },
  { name: "am force-stop is not a launch", args: ["shell", "am force-stop com.app"], response: () => json({}), hint: undefined },
  { name: "am start after another command", args: ["shell", "sleep 1; am start -n com.app/.Main"], response: () => json({}), hint: "use_apps_open" },
  { name: "a service start is not an app launch", args: ["shell", "am start-service -n com.app/.Sync"], response: () => json({}), hint: undefined },
  // installs and pulls
  { name: "install", args: ["install", "@file0"], response: () => json({ exit_code: 0 }), hint: "use_app_installs" },
  { name: "base64 always", args: ["shell", "base64 /sdcard/a.png"], response: () => json({ stdout: "iVBO" }), hint: "use_pull" },
  { name: "cat with binary output", args: ["shell", "cat", "/sdcard/a.png"], response: () => Response.json({ stdout: "x" }, { headers: { "x-emuly-output": "binary" } }), hint: "use_pull" },
  { name: "cat that was too big", args: ["shell", "cat /sdcard/big"], response: () => Response.json({ error: "x" }, { status: 413 }), hint: "use_pull" },
  { name: "cat of small text", args: ["shell", "cat /sdcard/a.txt"], response: () => json({ stdout: "hello" }), hint: undefined },
  { name: "pm install", args: ["shell", "pm install /data/local/tmp/a.apk"], response: () => json({}), hint: undefined },
  // links
  { name: "nc", args: ["shell", "nc -z 10.0.2.2 3000"], response: () => json({ exit_code: 1 }), hint: "use_links" },
  { name: "nc after a pipe", args: ["shell", "echo hi | toybox nc 10.0.2.2 3000"], response: () => json({ exit_code: 1 }), hint: "use_links" },
  { name: "cmd connectivity", args: ["shell", "cmd", "connectivity", "airplane-mode"], response: () => json({ exit_code: 1 }), hint: "use_links" },
  { name: "ls is not connectivity", args: ["shell", "ls /sdcard/sync"], response: () => json({ exit_code: 1 }), hint: undefined },
  // /ui
  { name: "a UI dump", args: ["shell", "uiautomator dump /sdcard/ui.xml"], response: () => json({ exit_code: 0 }), hint: "use_ui_route" },
  { name: "a failed UI dump", args: ["exec-out", "uiautomator", "dump", "/dev/tty"], response: () => Response.json({ error: "x" }, { status: 503 }), hint: "use_ui_route" },
  // TalkBack the hard way
  { name: "raw touch events, also refused", args: ["emu", "event", "send", "EV_ABS:ABS_MT_SLOT:0"], response: refused, hint: "use_talkback_route" },
  { name: "sendevent", args: ["shell", "sendevent /dev/input/event2 3 57 1"], response: () => json({ exit_code: 1 }), hint: "use_talkback_route" },
  { name: "settings put for TalkBack", args: ["shell", "settings put secure enabled_accessibility_services com.google.android.marvin.talkback/.TalkBackService"], response: () => json({ exit_code: 0 }), hint: "use_talkback_route" },
  { name: "settings get only on success", args: ["shell", "settings get secure enabled_accessibility_services"], response: refused, hint: undefined },
  { name: "an app start that names TalkBack is about TalkBack", args: ["shell", "am start -n com.google.android.marvin.talkback/.TalkBackPreferencesActivity"], response: () => json({ exit_code: 0 }), hint: "use_talkback_route" },
  { name: "getevent -lp", args: ["shell", "getevent -lp"], response: () => json({ exit_code: 0 }), hint: undefined },
  // tap and swipe while TalkBack is on
  { name: "tap with TalkBack on", args: ["shell", "input tap 100 200"], response: talkbackOn, hint: "use_talkback_route" },
  { name: "swipe with TalkBack on", args: ["shell", "input swipe 1 2 3 4"], response: talkbackOn, hint: "use_talkback_route" },
  { name: "keyevent with TalkBack on", args: ["shell", "input keyevent 4"], response: talkbackOn, hint: undefined },
  // shell splitting: only commands outside quotes count, sh -c is opened one level
  { name: "a quoted separator is not a command split", args: ["shell", "echo 'x;am start' && ls | wc"], response: () => json({}), hint: undefined },
  { name: "sh -c is opened", args: ["shell", "sh -c \"sleep 1; am start -n a/.B\""], response: () => json({}), hint: "use_apps_open" },
  { name: "an escaped separator is not a split", args: ["shell", "echo a\\;am start"], response: () => json({}), hint: undefined },
];

for (const { name, args, response, headers, hint } of adbHintCases) {
  test(`/adb hint: ${name}`, async () => {
    assert.equal(await hintOf(args, response(), headers), hint);
  });
}

test("a second chunked APK upload within 10 minutes gets the build-loop hint; later chunks and failures do not count", async () => {
  let now = 0;
  const box = createHintBox(() => now);
  const chunk = (op: string, offset: number, response = json({ stage: "uploading" })) => box.begin(new Request(`${base}/v1/phones/p1/app-installs/${op}/content`,
    { method: "PUT", headers: { ...key, "x-upload-offset": String(offset) } }))(response);
  const loopHint = async (response: Response) => ((await response.json()) as { hints?: { code: string }[] }).hints?.[0]?.code;
  assert.equal(await loopHint(await chunk("a", 0)), undefined);
  assert.equal(await loopHint(await chunk("a", 4_194_304)), undefined, "a later chunk of the same upload does not count");
  assert.equal(await loopHint(await chunk("b", 0, Response.json({ error: "x" }, { status: 409 }))), undefined, "a refused chunk does not count");
  now += 60_000;
  assert.equal(await loopHint(await chunk("c", 0)), "use_dev_loop");
  now += 11 * 60_000;
  assert.equal(await loopHint(await chunk("d", 0)), undefined, "the first upload is too old, so this is not a loop yet");
});

test("direct uploads (POST app-installs?direct=1) count for the build-loop hint; their relay fallback does not count again", async () => {
  let now = 0;
  const box = createHintBox(() => now);
  const create = () => box.begin(new Request(`${base}/v1/phones/p1/app-installs?direct=1`, { method: "POST", headers: key }))(json({ stage: "uploading" }));
  const relay = () => box.begin(new Request(`${base}/v1/phones/p1/app-installs/a/content`, { method: "PUT", headers: { ...key, "x-upload-offset": "0" } }))(json({ stage: "uploading" }));
  const loopHint = async (response: Response) => ((await response.json()) as { hints?: { code: string }[] }).hints?.[0]?.code;
  assert.equal(await loopHint(await create()), undefined);
  now += 1_000;
  assert.equal(await loopHint(await relay()), undefined, "the direct chunks failed and fell back: still one upload");
  now += 60_000;
  assert.equal(await loopHint(await create()), "use_dev_loop");
});

test("a recording that ends without a timeline gets one hint, at the stop", async () => {
  const box = createHintBox();
  const codes = async (path: string, body: unknown, headers = key) =>
    ((await (await box.begin(req("POST", `/v1/phones/p1/recording/${path}`, headers))(json(body))).json()) as { hints?: { code: string }[] }).hints?.map(hint => hint.code);
  const off = { state: "done", timeline: { mode: "off" } };
  assert.equal(await codes("start", { state: "recording", timeline: { mode: "off" } }), undefined, "a start hint could make an agent restart it");
  assert.equal(await codes("stop", { state: "done", timeline: { mode: "sampled", events: [] } }), undefined);
  assert.equal(await codes("stop", { state: "done" }), undefined, "an old runner");
  assert.equal(await codes("stop", off, { ...key, "x-emuly-hints": "off" } as typeof key), undefined);
  assert.deepEqual(await codes("stop", off), ["use_timeline"]);
  assert.equal(await codes("stop", off), undefined, "once in 10 minutes");
});

test("the caller's own hint goes into the reply, and over 20 screenshots a minute get the live feed tip", async () => {
  let now = 0;
  const box = createHintBox(() => now);
  const listed = await box.begin(new Request(`${base}/v1/phones`, { headers: key }))(json({ phones: [] }), "use_slower_poll");
  assert.equal((await listed.json()).hints[0].code, "use_slower_poll");
  const shoot = async () => { now += 1_000; return (await box.begin(new Request(`${base}/v1/phones/p1/screenshot`, { headers: key }))(png())).headers.get("x-emuly-hint"); };
  for (let i = 0; i < 20; i++) assert.equal(await shoot(), "use_webp");
  assert.equal(await shoot(), "use_live_feed");
  now += 60_000;
  assert.equal(await shoot(), "use_webp");
});

test("a PNG screenshot with no format gets the WebP hint; a named format, an error or a session does not", async () => {
  const shot = async (query: string, response = png(), headers: Record<string, string> = key) => {
    const box = createHintBox();
    const reply = await box.begin(req("GET", `/v1/phones/p1/screenshot${query}`, headers))(response);
    const next = await (await box.begin(req("GET", "/v1/phones/p1", headers))(json({}))).json() as { hints?: { code: string }[] };
    return [reply.headers.get("x-emuly-hint"), next.hints?.map(hint => hint.code)];
  };
  assert.deepEqual(await shot(""), ["use_webp", ["use_webp"]]);
  assert.deepEqual(await shot("?scale=0.5"), ["use_webp", ["use_webp"]]);
  assert.deepEqual(await shot("?format="), ["use_webp", ["use_webp"]], "the route reads an empty format as PNG");
  const none = [null, undefined];
  assert.deepEqual(await shot("?format=webp", new Response("x", { headers: { "content-type": "image/webp" } })), none);
  assert.deepEqual(await shot("?format=webp"), none, "an old runner answers PNG");
  assert.deepEqual(await shot("?format=png"), none, "the caller chose PNG");
  assert.deepEqual(await shot("", Response.json({ error: "timeout" }, { status: 504 })), none);
  assert.deepEqual(await shot("", png(), { cookie: "emuly_session=x" }), none);
});
