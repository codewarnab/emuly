import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import https from "node:https";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { adbResult } from "./phone-adb-contract.ts";
import { createApps } from "../../phone/runner/apps.mjs";
import { errorReply } from "../../phone/runner/routes.mjs";
import { apkUrl, downloadApk } from "../../phone/runner/apk-download.mjs";

const translationHint = "This app has only arm64-v8a code, so it runs translated on this x86_64 phone. Use an x86_64 or universal APK if available.";

/** Output of `aapt2 dump badging` (build-tools 36.0.0). `sdk` and `extra` are whole lines. */
const badging = ({ versionName = "1.1", sdk = "minSdkVersion:'23'\n", extra = "" } = {}) =>
  `package: name='com.example.fixture' versionCode='2' versionName='${versionName}' platformBuildVersionName='16' platformBuildVersionCode='36' compileSdkVersion='36' compileSdkVersionCodename='16'\n${sdk}targetSdkVersion:'36'\napplication: label='Fixture' icon=''\n${extra}feature-group: label=''\n`;

test("APK downloads reject unsafe protocols and private destinations before consuming bytes", async () => {
  for (const url of ["http://example.com/a.apk", "https://user:pass@example.com/a.apk", "https://example.com:8443/a.apk", "https://example.com/a.apk#fragment", "file:///tmp/a.apk"])
    assert.throws(() => apkUrl(url));
  assert.equal(apkUrl("https://example.com/download?token=private").protocol, "https:");
  for (const ip of ["127.0.0.1", "10.0.2.2", "169.254.169.254", "100.100.100.200", "192.168.0.1", "[::1]", "[::ffff:127.0.0.1]", "[2001:db8::1]", "[2002:7f00:1::]", "[fc00::1]"])
    await assert.rejects(downloadApk(`https://${ip}/app.apk`, { signal: new AbortController().signal, maxBytes: 100, write: async () => { assert.fail("Private targets cannot supply APK bytes"); } }), /public addresses/);
});
test("A link to a web page fails as web_page before any byte is written; an APK with a wrong type still downloads", async () => {
  const get = async (contentType: string, body: string, encoded = false, status = 200) => {
    let written = "";
    await downloadApk("https://example.com/app", { signal: new AbortController().signal, maxBytes: 1000,
      write: async (bytes: Buffer) => { written += bytes.toString(); },
      download: (async (_url: string, { onResponse, write }: { onResponse: (info: object) => void; write: (bytes: Buffer, total: null) => Promise<void> }) => {
        onResponse({ status, contentType, encoded }); await write(Buffer.from(body), null);
        return { url: "", bytes: body.length, contentType };
      }) as never }).catch(error => { assert.equal(written, "", "a refused page writes nothing"); throw error; });
    return written;
  };
  const webPage = { code: "web_page", message: "This link returned a web page. Download the APK, then upload it." };
  await assert.rejects(get("text/html; charset=utf-8", "<!-- store --><html>"), webPage);
  await assert.rejects(get("application/octet-stream", "\n<!DOCTYPE html><html>"), webPage);
  await assert.rejects(get("text/html", "\x1f\x8b", true), webPage, "a compressed page");
  for (const status of [401, 403, 406]) await assert.rejects(get("text/html", "PK", false, status), webPage, `a store page with ${status}`);
  assert.equal(await get("text/html", "PK", false, 404), "PK", "a 404 page goes on to the status check of safeDownload");
  assert.equal(await get("text/html", "PK\x03\x04apk"), "PK\x03\x04apk");
  assert.equal(await get("application/octet-stream", "PK\x03\x04apk"), "PK\x03\x04apk");
});
test("the real downloader: a store page is web_page for each status, and 1-byte chunks keep an APK", async () => {
  const real = https.request;
  const get = async (status: number, type: string, chunks: string[], encoding?: string) => {
    https.request = ((_url: unknown, _options: unknown, done: (response: unknown) => void) => {
      const response = Object.assign(Readable.from(chunks.map(chunk => Buffer.from(chunk))), { statusCode: status,
        headers: { "content-type": type, ...(encoding ? { "content-encoding": encoding } : {}) } });
      return Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {}, end: () => setImmediate(done, response) });
    }) as never;
    syncBuiltinESMExports();
    let written = "";
    await downloadApk("https://93.184.216.34/a", { signal: new AbortController().signal, maxBytes: 1000, write: async (bytes: Buffer) => { written += bytes.toString(); } });
    return written;
  };
  try {
    for (const status of [200, 401, 403, 406]) await assert.rejects(get(status, "text/html", ["<html>"]), { code: "web_page" }, String(status));
    await assert.rejects(get(200, "text/html", ["zipped"], "gzip"), { code: "web_page" });
    await assert.rejects(get(404, "text/html", ["<html>"]), { code: "download_failed" });
    await assert.rejects(get(200, "application/octet-stream", ["PK"], "gzip"), { code: "encoded_download" });
    await assert.rejects(get(200, "application/octet-stream", []), { code: "empty_apk" });
    await assert.rejects(get(200, "text/html", ["<", "html>"]), { code: "web_page" });
    assert.equal(await get(200, "text/html", ["P", "K", "rest"]), "PKrest");
    assert.equal(await get(200, "application/octet-stream", ["x"]), "x", "a 1-byte file still reaches the APK check");
  } finally { https.request = real; syncBuiltinESMExports(); }
});
test("APK chunks are idempotent, preserve byte order, reject conflicts and produce the actual file digest", async () => {
  const root = await mkdtemp(join(tmpdir(), "apps-test-"));
  try {
    const apps = await createApps({ root, sdk: "/unavailable-sdk", run: async () => { throw new Error("Inspection unavailable"); },
      adb: async () => "", booted: async () => true, exclusive: async (work: () => Promise<unknown>) => work() });
    const key = randomUUID();
    const created = await apps.create({ source: "upload", key, filename: "test.apk", totalBytes: 6 });
    assert.equal((await apps.create({ source: "upload", key, filename: "test.apk", totalBytes: 6 })).id, created.id);
    await assert.rejects(apps.create({ source: "upload", key, filename: "other.apk", totalBytes: 6 }));
    const record = JSON.parse(await readFile(join(root, created.id, "operation.json"), "utf8"));
    assert.equal(record.fingerprint, createHash("sha256").update(JSON.stringify(["upload", ["test.apk", 6], false])).digest("hex"));
    const retry = { source: "upload", key, filename: "test.apk", totalBytes: 6 };
    assert.equal((await apps.create({ ...retry, grantPermissions: false })).id, created.id);
    for (const flags of [{ grantPermissions: true }, { abi: "arm64-v8a" }])
      await assert.rejects(apps.create({ ...retry, ...flags }), { code: "key_conflict" });
    await assert.rejects(apps.create({ ...retry, abi: "x86; echo bad" }), { code: "invalid_input" });
    const put = (value: string, offset: number) => apps.content(created.id, Buffer.from(value), offset, createHash("sha256").update(value).digest("hex"));
    assert.equal((await put("abc", 0)).bytesReceived, 3);
    assert.equal((await put("abc", 0)).bytesReceived, 3);
    await assert.rejects(put("def", 0));
    await assert.rejects(apps.complete(created.id));
    assert.equal((await put("def", 3)).bytesReceived, 6);
    const completed = await apps.complete(created.id);
    assert.equal(completed.sha256, createHash("sha256").update("abcdef").digest("hex"));
    assert.equal(completed.stage, "validating");
    await apps.cancel(created.id);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("Runner restart expires incomplete uploads and raises seq; cancellation frees phone admission", async () => {
  const root = await mkdtemp(join(tmpdir(), "apps-restart-"));
  const deps = { root, sdk: "/unavailable-sdk", run: async () => "", adb: async () => "", booted: async () => true, exclusive: async (work: () => Promise<unknown>) => work() };
  try {
    const apps = await createApps(deps);
    const operation = await apps.create({ source: "upload", key: randomUUID(), filename: "test.apk", totalBytes: 5 });
    await assert.rejects(apps.create({ source: "upload", key: randomUUID(), filename: "next.apk", totalBytes: 5 }),
      (error: { code: string; active: Record<string, unknown> }) => {
        assert.equal(error.code, "operation_active");
        assert.deepEqual([error.active.id, error.active.stage, error.active.bytesReceived, error.active.key], [operation.id, "uploading", 0, undefined]);
        return true;
      });
    const recovered = await createApps(deps);
    assert.equal(recovered.status(operation.id).stage, "expired");
    assert.equal(recovered.status(operation.id).seq, operation.seq + 1, "seq is stored, so the expiry raises it past the old value");
    const next = await recovered.create({ source: "upload", key: randomUUID(), filename: "next.apk", totalBytes: 5 });
    assert.equal((await recovered.cancel(next.id)).stage, "cancelled");
    const final = await recovered.create({ source: "upload", key: randomUUID(), filename: "final.apk", totalBytes: 5 });
    await recovered.cancel(final.id);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Installation only succeeds after Android confirms its version; committed installs cannot be cancelled", { timeout: 30_000 }, async () => {
  for (const confirms of [true, false]) {
    const directory = await mkdtemp(join(tmpdir(), "apps-install-"));
    let release!: () => void;
    const installing = new Promise<void>(resolve => { release = resolve; });
    let installed = false;
    try {
      const sdk = join(directory, "sdk");
      await mkdir(join(sdk, "build-tools", "36.0.0"), { recursive: true });
      const apps = await createApps({ root: join(directory, "operations"), sdk,
        run: async (command: string, args: string[]) => {
          if (command === "readlink") return "/usr/lib/jvm/java-21-openjdk/bin/java\n";
          if (args.includes("badging")) return badging();
          return "";
        },
        adb: async (args: string[]) => {
          if (args[0] === "install") { await installing; installed = true; return "Success\n"; }
          return `package:com.example.fixture versionCode:${installed && confirms ? 2 : 1}\n`;
        }, booted: async () => true, exclusive: async (work: () => Promise<unknown>) => work() });
      const operation = await apps.create({ source: "upload", key: randomUUID(), filename: "fixture.apk", totalBytes: 3 });
      await apps.content(operation.id, Buffer.from("apk"), 0, createHash("sha256").update("apk").digest("hex"));
      await apps.complete(operation.id);
      const waitFor = async (done: () => boolean) => {
        for (let attempt = 0; attempt < 1000; attempt++) {
          if (done()) return;
          await new Promise(resolve => setTimeout(resolve, 1));
        }
        assert.fail("Installation did not reach the expected state");
      };
      await waitFor(() => apps.status(operation.id).stage === "installing");
      await assert.rejects(apps.cancel(operation.id), /cannot be cancelled/);
      release();
      await waitFor(() => ["succeeded", "interrupted"].includes(apps.status(operation.id).stage));
      assert.equal(apps.status(operation.id).stage, confirms ? "succeeded" : "interrupted");
      assert.equal(apps.status(operation.id).canCancel, false);
    } finally { release(); await rm(directory, { recursive: true, force: true }); }
  }
});
test("A URL install on empty staging is accepted: the staging quota holds one full-size APK", async () => {
  const root = await mkdtemp(join(tmpdir(), "apps-test-"));
  try {
    const apps = await createApps({ root, sdk: "/unavailable-sdk", run: async () => { throw new Error("Inspection unavailable"); },
      adb: async () => "", booted: async () => true, exclusive: async (work: () => Promise<unknown>) => work() });
    // Before the fix, this threw 507 staging_full on every phone, because MAX_APK (1 GiB) > the 512 MiB quota.
    const created = await apps.create({ source: "url", key: randomUUID(), url: "https://example.invalid/app.apk" });
    assert.equal(created.stage, "downloading");
    await apps.cancel(created.id).catch(() => {});
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Each save raises seq, seq survives a restart, and onChange gets each stage without breaking installs", async () => {
  const root = await mkdtemp(join(tmpdir(), "apps-seq-"));
  const seen: { stage: string; seq: number }[] = [];
  const deps = { root, sdk: "/unavailable-sdk", run: async () => { throw new Error("Inspection unavailable"); }, adb: async () => "",
    booted: async () => true, exclusive: async (work: () => Promise<unknown>) => work() };
  try {
    const apps = await createApps({ ...deps, onChange: (view: { stage: string; seq: number }) => { seen.push({ stage: view.stage, seq: view.seq }); } });
    const created = await apps.create({ source: "upload", key: randomUUID(), filename: "test.apk", totalBytes: 3 });
    assert.equal(created.seq, 1);
    await apps.content(created.id, Buffer.from("abc"), 0, createHash("sha256").update("abc").digest("hex"));
    assert.equal((await apps.complete(created.id)).stage, "validating");
    await apps.cancel(created.id);
    const seqs = seen.map(item => item.seq);
    assert.deepEqual(seqs, seqs.map((_, index) => index + 1), "seq rises by one on each save");
    assert.deepEqual([...new Set(seen.map(item => item.stage))].slice(0, 2), ["uploading", "validating"]);

    // A new runner on the same folder; restart seq is proved in the next test.
    const throwing = await createApps({ ...deps, onChange: () => { throw new Error("push broke"); } });
    const next = await throwing.create({ source: "upload", key: randomUUID(), filename: "next.apk", totalBytes: 3 });
    assert.equal(next.stage, "uploading", "an onChange that throws does not break create");
    await throwing.content(next.id, Buffer.from("abc"), 0, createHash("sha256").update("abc").digest("hex"));
    assert.equal((await throwing.complete(next.id)).stage, "validating", "nor complete");
    await throwing.cancel(next.id);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("apps/open finds the launcher activity, also for an app with two launcher activities", async () => {
  const google = "com.google.android.googlequicksearchbox";
  const launchers: Record<string, string> = {
    "com.one": "com.one/.Main\n",
    // Real output shape for the Google app: two launcher activities. resolve-activity returned the chooser here.
    [google]: `${google}/com.google.android.apps.gsa.searchnow.VoiceSearchActivity\n${google}/com.google.android.apps.gsa.searchnow.SearchActivity\n`,
    "com.none": "No activities found\n",
    "com.other": "com.elsewhere/.Main\n",
  };
  const started: string[] = [];
  const adb = async (args: string[]) => {
    const line = args.join(" ");
    if (line.includes("list packages")) return `package:${args.at(-1)} versionCode:1\n`;
    if (line.includes("query-activities")) return launchers[args.at(-1)!] ?? "";
    if (line.includes("am start")) { started.push(args.at(-1)!); return "Status: ok\n"; }
    return "";
  };
  const root = await mkdtemp(join(tmpdir(), "apps-open-"));
  try {
    const apps = await createApps({ root, sdk: "/unavailable-sdk", run: async () => "", adb, booted: async () => true,
      exclusive: async (work: () => Promise<unknown>) => work() });
    assert.equal((await apps.open("com.one")).component, "com.one/.Main");
    assert.equal((await apps.open(google)).component, `${google}/com.google.android.apps.gsa.searchnow.VoiceSearchActivity`);
    assert.deepEqual(started, ["'com.one/.Main'", `'${google}/com.google.android.apps.gsa.searchnow.VoiceSearchActivity'`]);
    await assert.rejects(apps.open("com.none"), (error: { status?: number; code?: string }) => error.status === 409);
    await assert.rejects(apps.open("com.other"), (error: { status?: number }) => error.status === 409);
  } finally { await rm(root, { recursive: true, force: true }); }
});

/** A failed child process, as android-adb.mjs rejects it. */
const adbFailure = (fields: object) => Object.assign(new Error("Command failed: adb -s emulator-5554 shell private.example"), { stdout: "", stderr: "", ...fields });
// Real output of Android 16 (API 36) for an app that does not export its launcher activity. Exit code 255.
const NOT_EXPORTED = `
Exception occurred while executing 'start':
java.lang.SecurityException: Permission Denial: starting Intent { flg=0x10000000 xflg=0x5 cmp=com.one/android.app.Activity (has extras) } from null (pid=5953, uid=2000) not exported from uid 10216
\tat com.android.server.wm.ActivityTaskSupervisor.checkStartAnyActivityPermission(ActivityTaskSupervisor.java:1211)
`;

/** Opens com.one with one adb step that fails. Returns the error that the runner would send, the steps and the log. */
async function openWith(step: string, failure: object | string, options = {}) {
  const calls: string[] = [], logs: string[] = [];
  const adb = async (args: string[]) => {
    const line = args.join(" ");
    calls.push(line);
    if (line.includes(step)) { if (typeof failure === "string") return failure; throw failure; }
    if (line.includes("list packages")) return "package:com.one versionCode:1\n";
    if (line.includes("query-activities")) return "com.one/.Main\n";
    return line.includes("pm clear") ? "Success\n" : "Status: ok\n";
  };
  const root = await mkdtemp(join(tmpdir(), "apps-open-fail-"));
  const log = console.log;
  console.log = (...args: unknown[]) => { logs.push(args.join(" ")); };
  try {
    const apps = await createApps({ root, sdk: "/unavailable-sdk", run: async () => "", adb, booted: async () => true,
      exclusive: async (work: () => Promise<unknown>) => work() });
    const error = await apps.open("com.one", options).then(() => undefined, (error: unknown) => error);
    return { reply: error ? errorReply(error) : undefined, started: calls.some(line => line.includes("am start")), log: logs.filter(line => line.startsWith("[app-open]")) };
  } finally { console.log = log; await rm(root, { recursive: true, force: true }); }
}

test("a start that Android refuses gives launch_failed for every exit code, and the log has no Android text", async () => {
  const cases: [string, object | string, RegExp, string][] = [
    ["not exported", adbFailure({ code: 255, stderr: NOT_EXPORTED }), /does not let Android open/, "exit=255 reason=not_exported"],
    ["own permission", adbFailure({ code: 255, stderr: NOT_EXPORTED.replace("not exported from uid 10216", "requires com.one.P") }), /does not let Android open/, "exit=255 reason=needs_permission"],
    ["error text, exit 1", adbFailure({ code: 1, stdout: "Error: Activity not started, you do not have permission to access it." }), /could not open/, "exit=1 reason=start_error"],
    ["the same text, exit 0", "Error: Activity not started, you do not have permission to access it.", /could not open/, "exit=0 reason=start_error"],
    ["an unknown text", adbFailure({ code: 7, stderr: "secret=hunter2" }), /could not open/, "exit=7 reason=unknown"],
    ["the phone left adb", adbFailure({ code: 1, stderr: "error: device offline" }), /could not open/, "exit=1 reason=adb_disconnected"],
    ["adb is missing", adbFailure({ code: "ENOENT" }), /could not open/, "exit=ENOENT reason=unknown"],
    ["the 30 s limit", adbFailure({ killed: true, code: null, signal: "SIGTERM" }), /did not finish opening this app in 30 s/, "exit=none reason=timeout"],
  ];
  for (const [name, failure, message, line] of cases) {
    const { reply, log } = await openWith("am start", failure);
    assert.deepEqual([reply?.status, reply?.body.errorCode], [409, "launch_failed"], name);
    assert.match(reply!.body.error, message, name);
    assert.deepEqual(log, [`[app-open] step=start ${line}`], name);
  }
});

test("a failed check before the start gives phone_check_failed, and the app is not started", async () => {
  for (const [step, name] of [["list packages", "package_check"], ["query-activities", "launcher_query"]] as const) {
    for (const code of [1, 255, "ENOENT", "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"]) {
      const { reply, started, log } = await openWith(step, adbFailure({ code, stderr: "secret=hunter2" }));
      assert.deepEqual([reply?.status, reply?.body.errorCode, started], [502, "phone_check_failed", false], `${step} ${code}`);
      assert.deepEqual(log, [`[app-open] step=${name} exit=${code} reason=unknown`]);
    }
  }
});

test("a failed stop or data clear before the start gives launch_failed, and the app is not started", async () => {
  const stop = await openWith("force-stop", adbFailure({ code: 255 }), { restart: true });
  assert.deepEqual([stop.reply?.status, stop.reply?.body.errorCode, stop.started], [409, "launch_failed", false]);
  assert.match(stop.reply!.body.error, /could not stop this app/);
  assert.deepEqual(stop.log, ["[app-open] step=force_stop exit=255 reason=unknown"]);
  for (const failure of [adbFailure({ code: 1 }), "Failed\n"]) {
    const clear = await openWith("pm clear", failure, { clearData: true });
    assert.deepEqual([clear.reply?.status, clear.reply?.body.errorCode, clear.started], [409, "launch_failed", false]);
    assert.match(clear.reply!.body.error, /could not clear/);
    assert.equal(clear.log.length, 1);
  }
});

test("the known results of apps/open stay the same, and write no log line", async () => {
  for (const [step, output, status, errorCode] of [["list packages", "", 404, "not_installed"], ["query-activities", "No activities found\n", 409, "no_launcher"]] as const) {
    const { reply, log } = await openWith(step, output);
    assert.deepEqual([reply?.status, reply?.body.errorCode, log], [status, errorCode, []]);
  }
  assert.deepEqual(await openWith("nothing fails", ""), { reply: undefined, started: true, log: [] });
  for (const options of [{ restart: true }, { clearData: true }]) assert.equal((await openWith("nothing fails", "", options)).started, true);
});

test("the runner sends only lowercase text codes, on every route", () => {
  for (const code of [1, 255, null, undefined, "ENOENT", "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", "", "a b"]) {
    assert.deepEqual(errorReply(Object.assign(new Error("adb private.example"), { code })),
      { status: 500, body: { error: "Phone operation failed.", errorCode: "runner_error" } }, String(code));
  }
  assert.deepEqual(errorReply(Object.assign(new Error("Wait."), { status: 409, code: "operation_active", active: { id: "x" } })),
    { status: 409, body: { error: "Wait.", errorCode: "operation_active", active: { id: "x" } } });
  assert.deepEqual(errorReply(Object.assign(new Error("Busy."), { status: 409, ran: false, replayed: true, reason: "adb_dump", owner: "agent-device", timings: { a: 1 }, valid_range_s: [0, 1] })),
    { status: 409, body: { error: "Busy.", errorCode: "runner_error", valid_range_s: [0, 1], owner: "agent-device", timings: { a: 1 }, ran: false, replayed: true, reason: "adb_dump" } });
});

test("A repeat install with the same sha256 reuses the kept APK; chunks still work, and a wrong sha256 fails", { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "apps-cache-"));
  try {
    const sdk = join(directory, "sdk");
    await mkdir(join(sdk, "build-tools", "36.0.0"), { recursive: true });
    let installs = 0;
    const installArgs: string[][] = [];
    const apps = await createApps({ root: join(directory, "operations"), sdk,
      run: async (command: string, args: string[]) => {
        if (command === "readlink") return "/usr/lib/jvm/java-21-openjdk/bin/java\n";
        if (args.includes("badging")) return badging();
        return "";
      },
      adb: async (args: string[]) => {
        if (args[0] === "install") { installs++; installArgs.push(args.slice(0, -1)); return "Success\n"; }
        return `package:com.example.fixture versionCode:${installs ? 2 : 1}\n`;
      }, booted: async () => true, exclusive: async (work: () => Promise<unknown>) => work() });
    const sha256 = createHash("sha256").update("apk").digest("hex");
    const settled = async (id: string) => {
      for (let attempt = 0; attempt < 2000 && !["succeeded", "failed", "interrupted"].includes(apps.status(id).stage); attempt++)
        await new Promise(resolve => setTimeout(resolve, 1));
      return apps.status(id);
    };
    const upload = async (declared?: string) => {
      const operation = await apps.create({ source: "upload", key: randomUUID(), filename: "fixture.apk", totalBytes: 3, ...(declared ? { sha256: declared } : {}) });
      return operation;
    };
    // The first install has no kept copy, so it sends chunks.
    const first = await upload(sha256);
    assert.equal(first.cached, undefined);
    const stored = JSON.parse(await readFile(join(directory, "operations", first.id, "operation.json"), "utf8"));
    assert.equal(stored.fingerprint, createHash("sha256").update(JSON.stringify(["upload", ["fixture.apk", 3], false, sha256])).digest("hex"));
    await apps.content(first.id, Buffer.from("apk"), 0, sha256);
    await apps.complete(first.id);
    assert.equal((await settled(first.id)).stage, "succeeded");
    // Same sha256: the answer offers the kept copy, and complete with no chunks installs it.
    const repeat = await apps.create({ source: "upload", key: randomUUID(), filename: "fixture.apk", totalBytes: 3, sha256,
      grantPermissions: true, abi: "arm64-v8a", allowDowngrade: true });
    assert.equal(repeat.cached, true);
    assert.match(repeat.hint, /complete/);
    await apps.complete(repeat.id);
    assert.equal((await settled(repeat.id)).stage, "succeeded");
    assert.equal(installs, 2);
    assert.deepEqual(installArgs, [["install", "-r"], ["install", "-r", "-d", "-g", "--abi", "arm64-v8a"]]);
    // The agent may still send the chunks.
    const again = await upload(sha256);
    assert.equal(again.cached, true);
    await apps.content(again.id, Buffer.from("apk"), 0, sha256);
    await apps.complete(again.id);
    assert.equal((await settled(again.id)).stage, "succeeded");
    const missing = await upload(sha256);
    await rm(join(directory, "operations", "cache", `${sha256}.apk`));
    await assert.rejects(apps.complete(missing.id), /kept APK is gone/);
    await apps.content(missing.id, Buffer.from("apk"), 0, sha256);
    await apps.complete(missing.id);
    assert.equal((await settled(missing.id)).stage, "succeeded");
    // No sha256: no offer. A sha256 that does not match the bytes fails.
    assert.equal((await upload()).cached, undefined);
    await apps.cancel(apps.list().operations[0].id);
    const wrong = await upload("0".repeat(64));
    await apps.content(wrong.id, Buffer.from("apk"), 0, sha256);
    assert.equal((await apps.complete(wrong.id)).errorCode, "digest_mismatch");
    await assert.rejects(apps.create({ source: "upload", key: randomUUID(), filename: "fixture.apk", totalBytes: 3, sha256: "ABC" }), /sha256/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("The phone keeps the last 5 APKs, drops the least recently used one, and a wrong size is never offered", { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "apps-kept-"));
  try {
    const sdk = join(directory, "sdk"), root = join(directory, "operations");
    await mkdir(join(sdk, "build-tools", "36.0.0"), { recursive: true });
    let installed: Buffer | undefined;
    const start = () => createApps({ root, sdk, run: async (command: string, args: string[]) => command === "readlink" ? "/usr/lib/jvm/java-21-openjdk/bin/java\n" : args.includes("badging") ? badging() : "",
      adb: async (args: string[]) => {
        if (args[0] === "install") {
          installed = await readFile(args.at(-1)!);
          return "Success\n";
        }
        return `package:com.example.fixture versionCode:${installed ? 2 : 1}\n`;
      },
      booted: async () => true, exclusive: async (work: () => Promise<unknown>) => work() });
    const now = Date.now;
    let clock = now();
    let apps = await start();
    /** Installs one build and says if the phone already had it. The clock moves on, past the limit of 6 installs a minute. */
    const install = async (build: string) => {
      clock += 61_000; Date.now = () => clock;
      const bytes = Buffer.from(build), sha256 = createHash("sha256").update(bytes).digest("hex");
      const operation = await apps.create({ source: "upload", key: randomUUID(), filename: "a.apk", totalBytes: bytes.length, sha256 });
      if (!operation.cached) await apps.content(operation.id, bytes, 0, sha256);
      await apps.complete(operation.id);
      while (!["succeeded", "failed", "interrupted"].includes(apps.status(operation.id).stage)) await new Promise(resolve => setTimeout(resolve, 1));
      assert.equal(apps.status(operation.id).stage, "succeeded");
      assert.deepEqual(installed, bytes, "adb must receive the exact build requested");
      await new Promise(resolve => setTimeout(resolve, 5));
      return Boolean(operation.cached);
    };
    try {
      assert.equal(await install("a1"), false);
      assert.equal(await install("b1"), false, "one changed byte misses despite identical filename, size and versionCode");
      for (const build of ["c1", "d1", "e1"]) assert.equal(await install(build), false);
      assert.equal(await install("a1"), true, "two builds in turn send each one once");
      assert.equal(await install("f1"), false);
      apps = await start();
      assert.equal(await install("a1"), true, "a1 was used after b1, and a runner restart keeps the copies");
      assert.equal(await install("b1"), false, "b1 was the oldest");
      const sha256 = createHash("sha256").update("a1").digest("hex");
      clock += 61_000;
      const wrong = await apps.create({ source: "upload", key: randomUUID(), filename: "a.apk", totalBytes: 3, sha256 });
      assert.equal(wrong.cached, undefined);
      assert.equal((await readdir(join(root, "cache"))).length, 5);
    } finally { Date.now = now; }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("Inline and direct adb installs inspect all splits in isolation and preserve successful results", async () => {
  const root = await mkdtemp(join(tmpdir(), "apps-adb-"));
  try {
    await mkdir(join(root, "build-tools", "36.0.0"), { recursive: true });
    let cpu = "x86_64,arm64-v8a";
    const calls: string[][] = [];
    const apps = await createApps({ root, sdk: root, booted: async () => true, exclusive: async () => {},
      adb: async () => cpu,
      run: async (command: string, args: string[]) => {
        if (command === "readlink") return "/usr/bin/java";
        calls.push(args);
        if (args.includes("broken.apk")) throw new Error("inspection unavailable");
        if (args.includes("base.apk")) return badging();
        if (args.includes("x86.apk")) return badging({ extra: "native-code: 'x86'\n" });
        return badging({ extra: args.includes("native.apk") ? "native-code: 'x86_64'\n" : "native-code: 'arm64-v8a'\n" });
      } });
    const success = { exit_code: 0, stdout: "Success", stderr: "" };
    const direct = { ...success, hint: await apps.adbInstallHint(["arm.apk"]) };
    assert.equal(direct.hint, translationHint);
    assert.deepEqual(adbResult(direct), direct);
    assert.deepEqual(adbResult({ ...success, hint: "x".repeat(513) }), success);
    assert.equal(await apps.adbInstallHint(["base.apk", "arm.apk"]), translationHint);
    assert.equal(await apps.adbInstallHint(["arm.apk", "native.apk"]), undefined);
    assert.equal(await apps.adbInstallHint(["base.apk"]), undefined);
    assert.equal(await apps.adbInstallHint(["arm.apk", "broken.apk"]), undefined);
    cpu = "x86_64,x86";
    assert.match(await apps.adbInstallHint(["x86.apk"]) ?? "", /phone prefers x86_64/);
    cpu = "";
    assert.equal(await apps.adbInstallHint(["arm.apk"]), undefined);
    assert.ok(calls.every(args => args.includes("bwrap") && args.includes("--unshare-all") && args.includes("badging")));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("The APK check reads package, version, min SDK and testOnly from aapt2, and never trusts lines the app adds", { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "apps-check-"));
  try {
    const sdk = join(directory, "sdk");
    for (const version of ["9.0.0", "36.0.0"]) await mkdir(join(sdk, "build-tools", version), { recursive: true });
    const check = async (name: string, output: string | Error, { signed = true, sdkPath = sdk, apiLevel = 36 } = {}) => {
      const tools: string[] = [];
      let installArgs: string[] | undefined;
      const apps = await createApps({ root: join(directory, name.replaceAll(" ", "-")), sdk: sdkPath, apiLevel: async () => apiLevel,
        run: async (command: string, args: string[]) => {
          if (command === "readlink") return "/usr/lib/jvm/java-21-openjdk/bin/java\n";
          const tool = args.find(arg => arg.startsWith("/sdk/"));
          if (tool) tools.push(tool);
          if (tool?.endsWith("/apkanalyzer")) throw new Error("SAXParseException; lineNumber: 450; columnNumber: 30");
          if (tool?.endsWith("/aapt2")) { if (output instanceof Error) throw output; return output; }
          if (tool?.endsWith("/apksigner") && !signed) throw new Error("DOES NOT VERIFY");
          return "";
        },
        adb: async (args: string[]) => {
          if (args[1] === "getprop") return "x86_64,arm64-v8a\n";
          if (args[0] === "install") { installArgs = args; return "Success\n"; }
          return "package:com.example.fixture versionCode:2\n";
        }, booted: async () => true, exclusive: async (work: () => Promise<unknown>) => work() });
      const { id } = await apps.create({ source: "upload", key: randomUUID(), filename: "fixture.apk", totalBytes: 3 });
      await apps.content(id, Buffer.from("apk"), 0, createHash("sha256").update("apk").digest("hex"));
      await apps.complete(id);
      for (let attempt = 0; attempt < 2000 && !["succeeded", "failed", "interrupted"].includes(apps.status(id).stage); attempt++)
        await new Promise(resolve => setTimeout(resolve, 1));
      const { stage, errorCode, packageId, versionCode, hint } = apps.status(id);
      return { stage, errorCode, packageId, versionCode, hint, testFlag: installArgs?.includes("-t"), tools };
    };
    const accepted = { stage: "succeeded", hint: undefined, errorCode: undefined, packageId: "com.example.fixture", versionCode: "2", testFlag: false,
      tools: ["/sdk/build-tools/36.0.0/aapt2", "/sdk/build-tools/36.0.0/apksigner"] };
    const native = (abis: string) => badging({ extra: `native-code: ${abis}\n` });
    assert.deepEqual(await check("arm", native("'arm64-v8a'")), { ...accepted, hint: translationHint });
    assert.deepEqual(await check("native", native("'x86_64'")), accepted);
    assert.deepEqual(await check("universal", native("'arm64-v8a' 'x86_64'")), accepted);
    assert.deepEqual(await check("ambiguous", native("'arm64-v8a'\nnative-code: 'x86_64'")), accepted);
    // A quote in meta-data broke apkanalyzer. aapt2 does not print meta-data, but it prints a quote in the name.
    assert.deepEqual(await check("quotes", badging({ versionName: `1.1 {"keyid":"main"}` })), accepted);
    assert.deepEqual(await check("test only", badging({ extra: "testOnly='-1'\n" })), { ...accepted, testFlag: true });
    assert.deepEqual(await check("no min sdk", badging({ sdk: "" })), accepted);
    assert.deepEqual(await check("newest sdk", badging({ sdk: "minSdkVersion:'36'\n" })), accepted);

    const code = async (...args: Parameters<typeof check>) => { const { stage, errorCode, testFlag } = await check(...args); assert.equal(stage, "failed"); assert.equal(testFlag, undefined, "adb install never ran"); return errorCode; };
    assert.equal(await code("too new", badging({ sdk: "minSdkVersion:'37'\n" })), "unsupported_sdk");
    assert.equal(await code("too new for Android 11", badging({ sdk: "minSdkVersion:'31'\n" }), { apiLevel: 30 }), "unsupported_sdk");
    assert.equal(await code("preview sdk", badging({ sdk: "minSdkVersion:'CinnamonBun'\n" })), "unsupported_sdk");
    assert.equal(await code("not an apk", new Error("error: failed opening zip: Invalid file.")), "invalid_apk");
    assert.equal(await code("not signed", badging(), { signed: false }), "invalid_apk");
    assert.equal(await code("no version code", badging().replace("versionCode='2'", "versionCode=''")), "invalid_apk");
    assert.equal(await code("bad package", badging().replace("com.example.fixture", "fixture;reboot")), "invalid_apk");
    assert.equal(await code("package not first", `x\n${badging()}`), "invalid_apk");
    // versionName with a line break: aapt2 prints the app's own minSdkVersion line before the real one.
    assert.equal(await code("added min sdk", badging({ versionName: "1'\nminSdkVersion:'1'\nx='", sdk: "minSdkVersion:'99'\n" })), "invalid_apk");

    const empty = join(directory, "empty-sdk");
    await mkdir(join(empty, "build-tools"), { recursive: true });
    assert.equal(await code("no tools", badging(), { sdkPath: empty }), "tools_unavailable");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
