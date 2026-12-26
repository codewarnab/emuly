import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";

const MIB = 1024 * 1024;
const HOST = "test-phone-8791.app.github.dev";
const listen = (server: Server) => new Promise<number>(done => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));

/**
 * Runs `emuly install` on a network with a chosen DNS. A preload stands in for the network only: `fetch` to the phone
 * fails as `dns` says, 1.1.1.1 answers with `answer`, and node:https reaches a local "phone".
 */
async function install(sizeMiB: number, network: { dns: string; answer?: string[]; phoneStatus?: number;
  /** The relay part of the create answer, and what a fake gh does: `owner` can open the codespace, `none` has no account that can. */
  relay?: { spent: boolean; left_bytes: number }; gh?: "owner" | "none" | "missing"; lostFinal?: boolean; portBusy?: boolean; explicitToken?: boolean }) {
  const directory = mkdtempSync(join(tmpdir(), "emuly-dns-"));
  const relayed: number[] = [], reasons: (string | undefined)[] = [], completed: Record<string, unknown>[] = [], direct: { size: number; authorization?: string; host?: string }[] = [];
  const read = async (request: AsyncIterable<Buffer>) => { let size = 0; for await (const part of request) size += part.length; return size; };
  let received = 0;
  const phone = createServer(async (request, response) => {
    direct.push({ size: await read(request), authorization: request.headers.authorization, host: request.headers.host });
    received += direct.at(-1)!.size;
    response.writeHead(network.phoneStatus ?? 200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, exit_code: 0 }));
  });
  const emuly = createServer(async (request, response) => {
    const size = await read(request);
    const reply = (value: unknown) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (request.url!.endsWith("/adb/upload")) return reply({ url: `https://${HOST}/adb`, headers: { authorization: "Emuly-Upload t" } });
    if (request.url!.endsWith("/content")) { relayed.push(size); reasons.push(request.headers["x-emuly-direct-error"] as string | undefined); return reply({}); }
    if (request.url!.endsWith("/complete")) { completed.push({ path: request.headers["x-emuly-upload-path"], why: request.headers["x-emuly-direct-error"] }); return reply({ id: "op", stage: "succeeded" }); }
    if (request.url!.includes("/app-installs")) return reply({ id: "op", stage: "uploading", bytesReceived: network.lostFinal ? received : 0, direct: { url: `https://${HOST}`, ticket: "t" }, ...(network.relay ? { relay: network.relay } : {}) });
    response.writeHead(404).end();
  });
  const [phonePort, emulyPort] = await Promise.all([listen(phone), listen(emuly)]);
  const preload = join(directory, "network.cjs"), apk = join(directory, "app.apk");
  writeFileSync(apk, Buffer.alloc(sizeMiB * MIB, 1));
  // Two accounts in gh: only the second one owns the phone. `codespace ssh` forwards its -L port to the local phone.
  writeFileSync(join(directory, "gh.cjs"), `const net = require("node:net"), args = process.argv.slice(2).join(" ");
if (args.startsWith("auth status")) { process.exitCode = 1; console.log("Logged in to github.com account first\\nLogged in to github.com account second"); }
else if (args.startsWith("auth token")) console.log(args.split(" ").pop());
else if (args.startsWith("codespace view")) process.exit(process.env.GH_TOKEN === "second" && ${network.gh === "owner"} && args.includes("-c test-phone ") ? 0 : 1);
else if (args.startsWith("codespace ssh")) {
  const [, port] = /-L 127\\.0\\.0\\.1:(\\d+):127\\.0\\.0\\.1:8791/.exec(args);
  net.createServer(client => { const phone = net.connect(${phonePort}, "127.0.0.1"); client.pipe(phone).pipe(client); client.on("error", () => {}); phone.on("error", () => {}); }).listen(Number(port), "127.0.0.1");
}
`);
  writeFileSync(preload, `const children = require("node:child_process"), spawnReal = children.spawn;
children.spawn = (file, args, options) => {
  if (file !== "gh") return spawnReal(file, args, options);
  console.error("GH " + args.slice(0, 2).join(" "));
  return ${network.gh === undefined || network.gh === "missing"} ? spawnReal("no-such-gh", args, options) : spawnReal(process.execPath, [${JSON.stringify(join(directory, "gh.cjs"))}, ...args], options);
};
if (${Boolean(network.portBusy)}) require("node:net").createServer = () => { throw Object.assign(new Error("port busy"), { code: "EADDRINUSE" }); };
require("node:module").syncBuiltinESMExports();
const http = require("node:http"), https = require("node:https");
let finalAttempts = 0;
const real = fetch, network = ${JSON.stringify(network)};
globalThis.fetch = async (url, init) => {
  const { hostname, searchParams } = new URL(url);
  if (hostname === "1.1.1.1") {
    console.error("ASKED " + searchParams.get("name"));
    if (!network.answer) throw new TypeError("fetch failed");
    return Response.json({ Answer: network.answer.map(data => ({ type: 1, data })) });
  }
  if (hostname !== ${JSON.stringify(HOST)}) return real(url, init);
  if (network.lostFinal && Number(init.headers["x-upload-offset"]) === 16 * 1024 * 1024) {
    if (++finalAttempts === 2) await real("http://127.0.0.1:${phonePort}/", init);
    throw new TypeError("lost reply", { cause: { code: "ECONNRESET" } });
  }
  if (network.dns !== "ok") throw new TypeError("fetch failed", { cause: { code: network.dns } });
  return real("http://127.0.0.1:${phonePort}/", init);
};
https.request = (url, options, reply) => {
  if (options.rejectUnauthorized === false || options.checkServerIdentity) throw new Error("The certificate check is off.");
  options.lookup(new URL(url).hostname, { all: true }, (error, found) => console.error("CONNECT " + found.map(x => x.address).join()));
  return http.request({ host: "127.0.0.1", port: ${phonePort}, method: options.method, signal: options.signal,
    headers: { ...options.headers, host: new URL(url).hostname } }, reply);
};
`);
  try {
    const env = { ...process.env };
    delete env.GH_TOKEN;
    delete env.GITHUB_TOKEN;
    if (network.explicitToken) env.GH_TOKEN = "fixture";
    const child = spawn(process.execPath, ["--require", preload, resolve("bin/emuly.mjs"), "install", "phone", apk],
      { env: { ...env, EMULY_BASE_URL: `http://127.0.0.1:${emulyPort}`, EMULY_KEY: "test-key" } });
    let stderr = "", stdout = "";
    child.stderr.on("data", data => { stderr += data; });
    child.stdout.on("data", data => { stdout += data; });
    const status = await new Promise(done => child.on("close", done));
    assert.equal(status, 0, stderr);
    const total = (sizes: number[]) => sizes.reduce((sum, size) => sum + size, 0) / MIB;
    return { route: JSON.parse(stdout).route, relayed: total(relayed), direct: total(direct.map(put => put.size)), puts: direct, reasons, completed,
      asked: stderr.split("ASKED ").length - 1, stderr };
  } finally {
    for (const server of [phone, emuly]) { server.closeAllConnections(); server.close(); }
    rmSync(directory, { recursive: true, force: true });
  }
}

test("install: when DNS refuses the phone's address, 1.1.1.1 gives it and nothing goes through the relay", async () => {
  for (const [size, dns] of [[5, "ENOTFOUND"], [18, "EAI_AGAIN"], [18, "EAI_FAIL"]] as const) {
    const result = await install(size, { dns, answer: ["203.0.113.7"] });
    assert.deepEqual([result.direct, result.relayed, result.asked], [size, 0, 1], result.stderr);
    assert.match(result.stderr, /CONNECT 203\.0\.113\.7/);
    assert.ok(result.puts.every(put => put.host === HOST && put.authorization?.startsWith("Emuly-")));
  }
});

test("install: when 1.1.1.1 does not help, the relay takes the whole APK and 1.1.1.1 is asked once", async () => {
  for (const answer of [undefined, []]) {
    const result = await install(18, { dns: "ENOTFOUND", answer });
    assert.deepEqual([result.direct, result.relayed, result.asked], [0, 18, 1], result.stderr);
  }
  // A 5 MiB APK tries /adb/upload first, then the chunks of the Apps endpoint.
  const small = await install(5, { dns: "ENOTFOUND" });
  assert.deepEqual([small.route, small.relayed, small.asked], ["app-installs", 5, 1], small.stderr);
});

test("install: 1.1.1.1 is never asked when DNS works, or after a failure that is not DNS", async () => {
  const normal = await install(18, { dns: "ok" });
  assert.deepEqual([normal.direct, normal.relayed, normal.asked], [18, 0, 0], normal.stderr);
  const reset = await install(18, { dns: "ECONNRESET", answer: ["203.0.113.7"] });
  assert.deepEqual([reset.direct, reset.relayed, reset.asked], [0, 18, 0], reset.stderr);
});

test("install: after the relay limit a blocked network sends through gh, with the account that owns the phone", { timeout: 30_000 }, async () => {
  const result = await install(18, { dns: "ECONNREFUSED", gh: "owner", relay: { spent: true, left_bytes: 400 * MIB } });
  assert.deepEqual([result.direct, result.relayed], [18, 0], result.stderr);
  assert.ok(result.puts.every(put => put.host?.startsWith("127.0.0.1:") && put.authorization === "Emuly-Chunk t"));
  assert.deepEqual(result.completed, [{ path: "gh_ssh", why: "refused" }]);
  // The relay has fewer bytes left than the APK needs: gh goes first too.
  const large = await install(18, { dns: "ECONNRESET", gh: "owner", relay: { spent: false, left_bytes: MIB } });
  assert.deepEqual([large.direct, large.relayed], [18, 0], large.stderr);
});

test("install: gh is not used before the relay limit, or when direct works", { timeout: 30_000 }, async () => {
  const before = await install(18, { dns: "ENOTFOUND", gh: "owner", relay: { spent: false, left_bytes: 400 * MIB } });
  assert.deepEqual([before.direct, before.relayed], [0, 18], before.stderr);
  assert.deepEqual(before.reasons, ["dns", ...Array(before.reasons.length - 1).fill(undefined)], "only the first relay chunk gives the reason");
  const works = await install(18, { dns: "ok", gh: "owner", relay: { spent: true, left_bytes: 400 * MIB } });
  assert.deepEqual([works.direct, works.relayed], [18, 0]);
  for (const { stderr } of [before, works]) assert.doesNotMatch(stderr, /GH codespace/);
});

test("install: with no gh, or no account that owns the phone, the relay still takes the APK and the user step is named", { timeout: 30_000 }, async () => {
  for (const gh of ["missing", "none"] as const) {
    const result = await install(18, { dns: "ECONNREFUSED", gh, relay: { spent: true, left_bytes: 400 * MIB } });
    assert.deepEqual([result.direct, result.relayed], [0, 18], result.stderr);
    assert.match(result.stderr, /Ask the user to (?:install gh .*)?run: gh auth login/);
    assert.doesNotMatch(result.stderr, /GH auth (?:login|switch)/);
  }
});

test("lost final reply uses runner progress before opening gh", { timeout: 30_000 }, async () => {
  const result = await install(18, { dns: "ok", lostFinal: true, gh: "owner", relay: { spent: true, left_bytes: 0 } });
  assert.equal(result.direct, 18);
  assert.doesNotMatch(result.stderr, /GH codespace/);
  assert.deepEqual(result.completed, [{ path: undefined, why: undefined }]);
});

test("a port failure or an explicit token without access keeps the relay available", { timeout: 30_000 }, async () => {
  for (const setup of [{ portBusy: true }, { explicitToken: true }]) {
    const result = await install(18, { dns: "ECONNREFUSED", gh: "owner", relay: { spent: true, left_bytes: 400 * MIB }, ...setup });
    assert.equal(result.relayed, 18, result.stderr);
    if (setup.portBusy) assert.match(result.stderr, /EADDRINUSE/);
    if (setup.explicitToken) assert.doesNotMatch(result.stderr, /GH auth token/);
  }
});
