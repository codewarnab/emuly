import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Agents copy these scripts as they are. An earlier version never asked for the direct link, so every small APK
// went through Vercel. These tests run the real text of the playbook.
const MIB = 1024 * 1024, OP = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
const windows = process.platform === "win32";
const bash = windows ? "C:/Program Files/Git/bin/bash.exe" : "bash";
const skip = windows && !existsSync(bash) ? "Git Bash is not installed" : false;
const pages = ["tasks/apps.md", ...(windows ? ["machine/windows.md"] : [])];

type Setup = { directStatus?: number; relayStatus?: number; create?: Record<string, unknown>; noDirect?: boolean; failFirst?: boolean; cacheMissing?: boolean };

async function upload(page: string, { directStatus = 200, relayStatus = 200, create, noDirect, failFirst, cacheMissing }: Setup = {}) {
  let ticket = 1, missing = cacheMissing;
  const directory = mkdtempSync(join(tmpdir(), "emuly-script-"));
  const reasons: (string | undefined)[] = [], direct: string[] = [], relay: string[] = [], calls: string[] = [];
  const server = createServer(async (request, response) => {
    let size = 0;
    for await (const part of request) size += (part as Buffer).length;
    const { pathname, searchParams } = new URL(request.url!, "http://x");
    const reply = (value: unknown, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    const chunk = `${request.headers["x-upload-offset"]}+${size}`;
    if (pathname.startsWith("/phone/")) {
      direct.push(chunk);
      // The account key must never go to the phone, and a new ticket must replace the old one.
      if (request.headers.authorization !== `Emuly-Chunk t${ticket}`) return reply({}, 401);
      // Each ticket works for one chunk only: a long upload needs more than one new ticket.
      if (failFirst && direct.length > 1 && direct.at(-2) !== chunk) return reply({}, 401);
      return reply({}, directStatus);
    }
    if (request.method === "PUT") { relay.push(chunk); reasons.push(request.headers["x-emuly-direct-error"] as string | undefined); return reply(relayStatus === 200 ? {} : { error: "relay_quota_exceeded" }, relayStatus); }
    calls.push(`${request.method} ${pathname.split("/").at(-1)}${searchParams.get("direct") === "1" ? " direct" : ""}`);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/phone`;
    if (missing && pathname.endsWith("/complete")) { missing = false; return reply({ error: "cache_missing" }, 409); }
    if (searchParams.get("direct") === "1" && request.method === "GET") ticket++;
    if (create && request.method === "POST" && pathname.endsWith("/app-installs")) return reply(create, "error" in create ? 409 : 202);
    reply({ id: OP, stage: "uploading", source: "upload", bytesReceived: 0,
      ...(searchParams.get("direct") === "1" && !noDirect ? { direct: { url: base, ticket: `t${ticket}`, exp: Date.now() + 600_000 } } : {}) });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const apk = join(directory, "app.apk").replaceAll("\\", "/");
  writeFileSync(apk, Buffer.alloc(5 * MIB, 1));
  const text = readFileSync(new URL(`../content/skills/emuly-playbook/references/${page}`, import.meta.url), "utf8").replaceAll("\r", "");
  const script = [...text.matchAll(/~~~bash\n([\s\S]*?)\n~~~/g)].map(match => match[1]!).find(code => code.includes("x-chunk-sha256"))!;
  const setup = `base=http://127.0.0.1:${(server.address() as AddressInfo).port}\nid=one\nauth="Authorization: Bearer key"\nskill="X-Emuly-Skill: test"\n`;
  writeFileSync(join(directory, "run.sh"), setup + script.replace(/^file=.*$/m, `file="${apk}"`));
  try {
    const child = spawn(bash, [join(directory, "run.sh").replaceAll("\\", "/")]);
    let output = "";
    child.stdout.on("data", part => { output += part; }); child.stderr.on("data", part => { output += part; });
    await new Promise(done => child.on("close", done));
    return { direct, relay, calls, output, reasons };
  } finally { server.closeAllConnections(); server.close(); rmSync(directory, { recursive: true, force: true }); }
}

const CHUNKS = [`0+${4 * MIB}`, `${4 * MIB}+${MIB}`];

for (const page of pages) {
  test(`${page}: every chunk goes straight to the phone`, { skip }, async () => {
    const { direct, relay, calls, output } = await upload(page);
    assert.deepEqual(direct, CHUNKS, output); assert.deepEqual(relay, []);
    assert.deepEqual(calls, ["POST app-installs direct", "POST complete", `GET ${OP}`]);
  });
  test(`${page}: a failed direct chunk gets one new link, then the relay takes the rest`, { skip }, async () => {
    const { direct, relay, calls, reasons } = await upload(page, { directStatus: 500 });
    assert.deepEqual(reasons, ["http_500", undefined], "the first relay chunk says why direct failed");
    assert.deepEqual(direct, [CHUNKS[0], CHUNKS[0]]); assert.deepEqual(relay, CHUNKS);
    assert.deepEqual(calls, ["POST app-installs direct", `GET ${OP} direct`, "POST complete", `GET ${OP}`]);
  });
  test(`${page}: no direct link uses the relay`, { skip }, async () => {
    const { direct, relay } = await upload(page, { noDirect: true });
    assert.deepEqual(direct, []); assert.deepEqual(relay, CHUNKS);
  });
  test(`${page}: a refused relay chunk stops the upload and shows the reason`, { skip }, async () => {
    const { relay, calls, output } = await upload(page, { noDirect: true, relayStatus: 429 });
    assert.deepEqual(relay, [CHUNKS[0]]); assert.match(output, /relay_quota_exceeded/);
    assert.deepEqual(calls, ["POST app-installs direct", "POST cancel"]);
  });
  test(`${page}: each failed chunk gets a new link, so a long upload stays direct`, { skip }, async () => {
    const { direct, relay, output } = await upload(page, { failFirst: true });
    assert.deepEqual(relay, [], output); assert.deepEqual(direct, [CHUNKS[0], CHUNKS[1], CHUNKS[1]]);
  });
  test(`${page}: a lost cached copy sends the chunks of the same install`, { skip }, async () => {
    const { relay, calls } = await upload(page, { create: { id: OP, stage: "uploading", cached: true }, cacheMissing: true });
    assert.deepEqual(relay, CHUNKS); assert.equal(calls.filter(call => call === "POST complete").length, 2);
  });
  test(`${page}: a cached APK sends no chunks`, { skip }, async () => {
    const { direct, relay, calls } = await upload(page, { create: { id: OP, stage: "uploading", cached: true } });
    assert.deepEqual([...direct, ...relay], []); assert.deepEqual(calls.slice(1), ["POST complete", `GET ${OP}`]);
  });
  test(`${page}: an error that names another install touches nothing`, { skip }, async () => {
    const { direct, relay, calls, output } = await upload(page, { create: { error: "operation_active", active: { id: OTHER } } });
    assert.deepEqual([...direct, ...relay], []); assert.deepEqual(calls, ["POST app-installs direct"]);
    assert.match(output, /operation_active/);
  });
}
