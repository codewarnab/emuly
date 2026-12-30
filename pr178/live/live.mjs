// Live creation checks for PR 178. Usage: node live.mjs <concurrency> <port>/<preset:play>...
// "wake=<id>:<moment>" starts an existing phone. Every phone is stopped after its checks.
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
const [concurrency, ...jobs] = process.argv.slice(2);
const LABEL = { 4331: "branch", 4332: "main" };
const out = new URL("./live/", import.meta.url);
mkdirSync(out, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const gh = (args, timeout = 90_000) => new Promise(done => execFile("gh", args, { timeout, encoding: "utf8" },
  (error, stdout, stderr) => done({ ok: !error, text: stdout, error: stderr })));

async function call(base, method, path, body, raw) {
  const res = await fetch(base + path, { method, headers: { Origin: base, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(120_000) });
  if (raw) return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()), type: res.headers.get("content-type") };
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
// The runner takes one adb call at a time for each phone, so calls to one phone form a queue.
const lines = {};
const adb = (base, id, ...args) => (lines[id] = (lines[id] ?? Promise.resolve()).then(() => adbOnce(base, id, ...args)));
async function adbOnce(base, id, ...args) {
  for (let i = 0; i < 8; i++) {
    const r = await call(base, "POST", `/v1/phones/${id}/adb`, { args });
    if (r.status === 200) return (r.body.stdout ?? r.body.output ?? JSON.stringify(r.body)).trim();
    if (i === 7) return `HTTP ${r.status} ${r.body.error}`;
    await sleep(4000);
  }
}
// One create per minute for each user, so creates form a queue.
// The account runs at most 2 codespaces at once, so each start also waits for a free slot.
let gate = Promise.resolve(); const lastAt = {};
async function slot() {
  for (let i = 0; i < 240; i++) {
    const r = await gh(["api", "user/codespaces?per_page=100", "--jq", '[.codespaces[]|select(.state!="Shutdown" and .state!="Failed" and .state!="Deleted")|.display_name]|join(" ")']);
    const busy = r.text.trim().split(" ").filter(Boolean);
    if (r.ok && busy.length < 2) return;
    if (i % 20 === 0) log("waiting for a slot:", busy.join(", ") || r.error.slice(0, 100));
    await sleep(6000);
  }
  throw new Error("no free codespace slot in 24 min");
}
const queued = work => { const mine = gate.then(work); gate = mine.then(() => sleep(4000), () => {}); return mine; };
function create(base, preset, play) {
  return queued(async () => {
    for (let i = 0; i < 12; i++) {
      await sleep(Math.max(0, (lastAt[base] ?? 0) + 62_000 - Date.now()));
      await slot();
      lastAt[base] = Date.now();
      const r = await call(base, "POST", "/v1/phones", { ...(preset === "default" ? {} : { device_preset: preset }), play_store: play });
      if (r.status === 201) return r.body.id;
      log("create refused", preset, play, r.status, r.body.error, r.body.message);
      if (![409, 429].includes(r.status)) throw new Error(`create ${r.status} ${r.body.error}: ${r.body.message}`);
    }
    throw new Error("create refused 12 times");
  });
}
async function ready(base, id) {
  for (const end = Date.now() + 14 * 60_000; Date.now() < end;) {
    const r = await call(base, "GET", `/v1/phones/${id}?wait_for=ready&timeout_s=60`);
    const p = r.body.phone ?? r.body;
    if (p.android_state === "ready" && p.state === "running") return p;
    if (p.state === "error" || p.android_state === "error") throw new Error(`phone error: ${p.state_detail ?? p.android_detail ?? JSON.stringify(p).slice(0, 300)}`);
    await sleep(1500);
  }
  throw new Error("not ready after 14 min");
}
async function run(spec) {
  const [port, job] = spec.split("/"), base = `http://localhost:${port}`, label = LABEL[port];
  const row = { label, job };
  const t0 = Date.now();
  let id;
  try {
    if (job.startsWith("wake=")) {
      const [phone, moment] = job.slice(5).split(":");
      id = phone; row.moment = moment;
      const r = await queued(async () => { await slot(); return call(base, "POST", `/v1/phones/${phone}/start`); });
      if (r.status >= 300) throw new Error(`start ${r.status} ${r.body.error}: ${r.body.message}`);
      await sleep(3000);
    } else if (job.startsWith("check=")) { id = job.slice(6);
    } else {
      const [preset, play] = job.split(":");
      row.preset = preset; row.play = play === "1";
      id = await create(base, preset, row.play);
    }
    row.id = id;
    const started = Date.now();
    log("started", job, id);
    const phone = await ready(base, id);
    row.ready_s = Math.round((Date.now() - started) / 1000);
    row.saved = { preset: phone.device_preset, play_store: phone.play_store };
    const [size, density, release, pkg, path, build, links] = await Promise.all([
      adb(base, id, "shell", "wm", "size"), adb(base, id, "shell", "wm", "density"),
      adb(base, id, "shell", "getprop", "ro.build.version.release"), adb(base, id, "shell", "pm", "list", "packages", "com.android.vending"),
      adb(base, id, "shell", "pm", "path", "com.android.vending"), adb(base, id, "shell", "getprop", "ro.build.fingerprint"),
      call(base, "GET", `/v1/phones/${id}/links`)]);
    const shot = await call(base, "GET", `/v1/phones/${id}/screenshot`, undefined, true);
    Object.assign(row, { size, density, release, pkg, path, build });
    writeFileSync(new URL(`${label}-${job.replace(/[^\w]/g, "_")}.${shot.type?.includes("webp") ? "webp" : "png"}`, out), shot.bytes);
    row.screenshot = `${shot.status} ${shot.bytes.length} bytes`;
    const name = links.body.codespace_name;
    const [info, env] = await Promise.all([
      gh(["api", `/user/codespaces/${name}`, "--jq", "{prebuild, machine: .machine.name, devcontainer_path, ref: .git_status.ref}"]),
      gh(["codespace", "ssh", "-c", name, "--", "cat emuly/device.env; echo ---; grep -hE '^(image.sysdir.1|hw.lcd|hw.device.name|PlayStore)' ~/.android/avd/*.avd/config.ini"])]);
    row.codespace = info.ok ? JSON.parse(info.text) : info.error.slice(0, 200);
    row.device_env = env.ok ? env.text.trim() : `ERR ${env.error.slice(0, 200)}`;
  } catch (error) { row.error = String(error.message ?? error); }
  if (id) {
    const s = await call(base, "POST", `/v1/phones/${id}/stop`).catch(e => ({ status: 0, body: { error: e.message } }));
    row.stop = s.status;
    for (let i = 0; i < 40; i++) {
      const p = (await call(base, "GET", `/v1/phones/${id}`)).body; row.end_state = (p.phone ?? p).state;
      if (row.end_state === "stopped") break; await sleep(4000);
    }
  }
  row.total_s = Math.round((Date.now() - t0) / 1000);
  appendFileSync(new URL("results.jsonl", out), JSON.stringify(row) + "\n");
  log("done", JSON.stringify(row));
}
const who = await gh(["api", "user", "--jq", ".login"]);
if (who.text.trim() !== "sutanukaa") throw new Error(`wrong account: ${who.text.trim()}`);
const queue = [...jobs];
await Promise.all(Array.from({ length: Number(concurrency) }, async () => { while (queue.length) await run(queue.shift()); }));
log("ALL DONE");
