import "server-only";
import { isCodespaceName } from "../shared/codespace-name.ts";
import { redactSecrets } from "../shared/redact.ts";
import { PORTS, RUNNER_VERSION, runnerHost } from "../../phone/runner/contracts.mjs";
import { deviceEnv } from "./device-env.ts";
import { DEFAULT_DEVICE_PRESET } from "../shared/device-presets.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { codespaceExec, openCodespacePort } from "../github/codespace-tunnel.ts";
import { directKeyFile, runnerKeyFingerprint, runnerSecret } from "./direct-ticket.ts";
import { AGENT_DEVICE_VERSION } from "../agent-device-version.ts";
import { collectProgress, measure, progressCursor, diagnosticHealth, diagnosticOperation } from "../diagnostics/diagnostics.ts";
import { validateStep, type Step } from "../diagnostics/diagnostic-contract.ts";
import type { RunnerHealth } from "./runner-update.ts";
import { imageConflict, keyMatches, runnerFit, type PhoneChoices } from "./runner-compatibility.ts";
import { runnerEventsBypass, runnerEventsFile } from "./runner-events.ts";
import { env } from "../env.ts";
import { filesVersion, phoneConfiguration, readSetupFiles, scriptsVersion, setupFiles } from "./phone-setup-files.ts";
// Must match the version that phone/runner/runner.mjs reports in GET /health.
export { RUNNER_VERSION };

/** The pinned version reaches shell scripts, so refuse anything that is not a plain release version. */
function agentDeviceExport() {
  if (!/^\d+\.\d+\.\d+$/.test(AGENT_DEVICE_VERSION)) throw new Error("Invalid AGENT_DEVICE_VERSION");
  return `export AGENT_DEVICE_VERSION=${AGENT_DEVICE_VERSION}`;
}

const QUICK_CHECK_PAUSE_MS = 1_000;

export class PhoneSetupError extends Error {}
export type SetupStatus = "ready" | "working";
export type SetupResult = { state: SetupStatus | "failed"; cursor: number; progress: Step[]; freshness: "observed" | "unavailable";
  /**
   * unknown_choices ("working"): this server does not know the phone's saved choices, and nothing usable is installed.
   * Another server may install it. newer_files ("failed"): the files of a newer server do not start, and they stay.
   */
  reason?: "unknown_choices" | "newer_files";
  /** "wait": setup waits for GitHub to free disk space. "low": setup failed because the disk stayed full (phone/scripts/env.sh). */
  disk?: "wait" | "low" };

/** Runs in the codespace in the background, so no connection stays open while Android installs. */
const RUN = `#!/usr/bin/env bash
builtin cd "$HOME/emuly"
source scripts/progress.sh
# issue #15 P3: warm the emulator while setup runs; POST /boot joins the boot.
if [ -d "$HOME/.android/avd/t.avd" ] && [ -x /opt/android-sdk/emulator/emulator ]; then
  nohup setsid bash scripts/boot.sh cold > early-boot.log 2>&1 < /dev/null &
  boot_pid=$!
fi
# A wake (autostart.sh sets EMULY_WAKE): an earlier setup finished with these same files, so the runner starts
# now and Emuly finds it in seconds. setup.sh checks the same things as before, but after boot.sh ends: the cold
# disk is full of Android's reads for 30 s, and one "agent-device --version" took 34 s there (22 Dec 2026).
if [ "\${EMULY_WAKE:-0}" = 1 ]; then
  bash scripts/start-runner.sh
  [ -z "\${boot_pid:-}" ] || wait "$boot_pid"
  bash scripts/setup.sh; started=$?
else bash scripts/setup.sh && bash scripts/start-runner.sh; started=$?; fi
if [ "$started" = 0 ]; then
  ph_begin runner_health
  for i in $(seq 1 60); do curl -fsS http://127.0.0.1:${PORTS.RUNNER}/health >/dev/null 2>&1 && { ph_end; touch .setup-done; exit 0; }; sleep 1; done
  ph_end failed timeout
fi
touch .failed
`;

/**
 * One short check-or-start step. It prints EMULY_READY when the runner answers,
 * EMULY_WORKING while setup runs (and starts setup when nothing runs), and
 * exits 1 with a fixed failure marker after a failed run, allowing a later retry.
 * It never writes over the files of a newer server (rules: runner-compatibility.ts). `preset` null: this server does not
 * know the phone's choices. The script then holds no files. It writes the keys, uses or starts what is installed,
 * and prints EMULY_UNKNOWN when nothing usable is installed.
 */
export function setupScript(cursor = 0, preset: string | null = DEFAULT_DEVICE_PRESET, directKey?: string, eventsFile?: string, runnerKey?: string, playStore = false, androidVersion?: number, iosServices?: string) {
  const known = preset !== null;
  const configuration = phoneConfiguration(playStore, preset);
  const uploads = known ? readSetupFiles(setupFiles(configuration)) : [];
  // The simulator and its build tools do not need the Codespace session environment.
  const run = configuration === "ios"
    ? 'cd "$HOME/emuly" && env -i HOME="$HOME" USER="$USER" PATH="$PATH" LANG=C.UTF-8 bash ios/run.sh || touch .failed\n'
    : RUN.replace('builtin cd', `export EMULY_DIAGNOSTICS=${diagnosticOperation() ? "1" : "0"}\nexport PH_OPERATION_ID=${diagnosticOperation() ?? "disabled"}\n${agentDeviceExport()}\nbuiltin cd`);
  const files: [string, string][] = !known ? [] : [...uploads.map(([file, text]) => [file, Buffer.from(text).toString("base64")] as [string, string]),
    ["runner/ws.cjs", readFileSync(join(process.cwd(), "node_modules/next/dist/compiled/ws/index.js")).toString("base64")],
    ["runner/ws.LICENSE", readFileSync(join(process.cwd(), "node_modules/next/dist/compiled/ws/LICENSE")).toString("base64")],
    ["device.env", Buffer.from(deviceEnv(preset, playStore, androidVersion, iosServices)).toString("base64")],
    ["run.sh", Buffer.from(run).toString("base64")]];
  const writes = files.map(([file, body]) => `mkdir -p "$(dirname "${file}")"\necho '${body}' | base64 -d > "${file}"`);
  const hash = known ? filesVersion(uploads) : "unknown";
  writes.push(`echo '${hash}' > .scripts-version`);
  // A plain shell, not a login shell: the image's rvm profile fails under bash and kills the run.
  // Node comes from the image's nvm, which the profile would add to PATH.
  return `export PATH="/usr/local/share/nvm/current/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
mkdir -p "$HOME/emuly" && builtin cd "$HOME/emuly"
${diagnosticOperation() ? `if [ -f scripts/read-progress.py ]; then python3 scripts/read-progress.py ${diagnosticOperation()} ${Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0}; fi` : ""}
${directKey ? `# The direct port key goes only through this private SSH input. The runner reads it every 5 s.
(umask 077 && echo '${Buffer.from(directKey).toString("base64")}' | base64 -d > .direct-key.next && mv -f .direct-key.next .direct-key)` : "rm -f .direct-key"}
${eventsFile ? `# Push events (runner/events.mjs): the Emuly URL and the phone key, through this private SSH input.
(umask 077 && echo '${Buffer.from(eventsFile).toString("base64")}' | base64 -d > .events.next && mv -f .events.next .events)` : "rm -f .events"}
${runnerKey ? `# The runner key (runner/runner-key.mjs) goes only through this private SSH input. The runner reads it every 5 s.
(umask 077 && echo '${Buffer.from(runnerKey).toString("base64")}' | base64 -d > .runner-key.next && mv -f .runner-key.next .runner-key)` : "rm -f .runner-key"}
# Current means the same runner version and the same file hash. A changed file without a
# version change still replaces the runner. A newer runner is ready too: a newer server installed it.
# The key is not compared: the runner reads the file written above again in 5 s, or at once when a call has another key.
emuly_current() {
  health=$(curl -fsS http://127.0.0.1:${PORTS.RUNNER}/health 2>/dev/null) || return 1
  answers=$(printf '%s' "$health" | grep -oE '"version":[0-9]+' | head -n 1 | cut -d: -f2)
  [ "\${answers:-0}" -le ${RUNNER_VERSION} ] || return 0
  [ "\${answers:-0}" = ${RUNNER_VERSION} ]${known ? ` && printf '%s' "$health" | grep -q '"scripts":"${hash}"'` : ""}
}
if emuly_current; then echo EMULY_READY; exit 0; fi
${known ? `# A runner from an older build answers health but must be replaced before files are uploaded.
# Only the answer that was compared counts: a runner that answers a moment later can be a newer one.
if [ -n "$health" ]; then
  pkill -f "^node (runner|ios)/runner[.]mjs$" 2>/dev/null || true
  if [ -f .pid ]; then kill "$(cat .pid)" 2>/dev/null || true; fi
  rm -f .pid
  for i in $(seq 1 10); do curl -fsS http://127.0.0.1:${PORTS.RUNNER}/health >/dev/null 2>&1 || break; sleep 1; done
  # A runner that pkill did not match (another command line) still holds the port: stop it by its port.
  if curl -fsS http://127.0.0.1:${PORTS.RUNNER}/health >/dev/null 2>&1; then
    for p in $(ss -ltnpH "sport = :${PORTS.RUNNER}" 2>/dev/null | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u); do kill "$p" 2>/dev/null || true; done
    for i in $(seq 1 5); do curl -fsS http://127.0.0.1:${PORTS.RUNNER}/health >/dev/null 2>&1 || break; sleep 1; done
  fi
fi` : ""}
# Why the runner is not current: the version and hash it reports. No secrets: health holds none of these.
emuly_reason() {
  h=$(curl -fsS -m 3 http://127.0.0.1:${PORTS.RUNNER}/health 2>/dev/null | grep -oE '"(version|scripts)":("[^"]*"|[0-9]+)' | tr '\\n' ' ')
  echo "EMULY_REASON $1 health=[$h] want_version=${RUNNER_VERSION} want_scripts=${hash} runners=$(pgrep -fc '^node (runner|ios)/runner[.]mjs$')"
}
emuly_disk() { [ ! -f .disk-state ] || echo "EMULY_DISK=$(cat .disk-state)"; }
# A newer server finished its setup here: use or start its files, never write over them.
# Without .setup-done that setup stopped half way, so its files do not count.
emuly_newer() {
  installed=$(sed -n 's/^const RUNNER_VERSION = \\([0-9]*\\);.*/\\1/p' runner/contracts.mjs 2>/dev/null | head -n 1)
  [ -f .setup-done ] && [ "\${installed:-0}" -${known ? "gt" : "ge"} ${RUNNER_VERSION} ] && echo EMULY_NEWER
}
emuly_newer
# Each launch writes .pid and a report removes it. So .failed without .pid is old: an earlier run.sh failed after the report.
[ -f .pid ] || rm -f .failed
if [ -f .failed ]; then rm -f .failed .pid; emuly_disk; echo EMULY_FAILED; exit 1; fi
# Wait up to 75 s, below the 90 s tunnel timeout, so this call can report readiness.
emuly_wait() {
  [ -f .pid ] && kill -0 "$(cat .pid)" 2>/dev/null || return 0
  for i in $(seq 1 75); do
    if [ -f .failed ]; then rm -f .failed .pid; emuly_disk; echo EMULY_FAILED; exit 1; fi
    if emuly_current; then echo EMULY_READY; exit 0; fi
    if ! kill -0 "$(cat .pid)" 2>/dev/null; then
      # Setup ended. Check once more: a runner that came up at the end is ready.
      if emuly_current; then echo EMULY_READY; exit 0; fi
      # After this server's own launch, an ended setup with no current runner is a failure, not "working".
      # Remove .failed too: run.sh may write it just after the check above, and the next call must not report it again.
      if [ "$1" = final ]; then emuly_reason ended; rm -f .pid .failed; emuly_disk; echo EMULY_FAILED; exit 1; fi
      return 0
    fi
    sleep 1
  done
  emuly_reason waiting; emuly_disk; echo EMULY_WORKING; exit 0
}
emuly_wait
# Look again: the newer setup may have finished during the wait.
if emuly_newer; then
  bash scripts/autostart.sh
  emuly_wait final
  # run.sh ended before the wait looked at it. The next try must not report its .failed again.
  if emuly_current; then echo EMULY_READY; exit 0; fi
  emuly_reason kept; rm -f .pid .failed; echo EMULY_FAILED; exit 1
fi
${known ? `# Not finished until run.sh ends: a stop in the middle must not let the next autostart trust these files.
rm -f .setup-done .disk-state
${writes[0]}
export EMULY_DIAGNOSTICS=${diagnosticOperation() ? "1" : "0"}
export PH_OPERATION_ID=${diagnosticOperation() ?? "disabled"}
${agentDeviceExport()}
source scripts/progress.sh
ph_begin setup_upload
${writes.slice(1).join("\n")}
ph_end
chmod +x scripts/*.sh run.sh
ph_begin setup_launch
source scripts/launch-setup.sh
ph_end
emuly_wait final
# Reached only when emuly_wait returns at once: launch-setup.sh left no live .pid to wait on.
emuly_reason launched
echo EMULY_WORKING` : `emuly_reason unknown_choices; echo EMULY_UNKNOWN`}
`;
}

/** Checks or starts phone setup over the codespace tunnel, as the phone's owner. Each call takes seconds. */
export function createPhoneSetup({ token, exec = codespaceExec, openPort = openCodespacePort }: {
  token: (userId: number) => Promise<string>;
  exec?: typeof codespaceExec;
  openPort?: typeof openCodespacePort;
}) {
  async function ingest(output: string): Promise<Omit<SetupResult, "state" | "disk">> {
    const progress = output.split("\n").find(line => line.startsWith("EMULY_PROGRESS="));
    if (progress) {
      try {
        const batch = JSON.parse(progress.slice("EMULY_PROGRESS=".length));
        await collectProgress(batch);
        if (batch && Number.isSafeInteger(batch.cursor) && batch.cursor >= 0 && batch.cursor <= 1048576
          && Array.isArray(batch.records) && batch.records.length <= 32) return {
          cursor: batch.cursor, progress: batch.records.flatMap((r: unknown) => {
            const record = validateStep(r);
            return record && ["setup", "boot", "runner"].includes(record.producer) ? [record] : [];
          }), freshness: "observed",
        };
      }
      catch { diagnosticHealth.collectorFailures++; }
    } else if (diagnosticOperation()) diagnosticHealth.collectorFailures++;
    return { cursor: await progressCursor(), progress: [], freshness: "unavailable" };
  }
  async function collect(userId: number, codespaceName: string) {
    const operationId = diagnosticOperation();
    if (!operationId || process.env.EMULY_DIAGNOSTICS !== "1") return;
    try {
      const secret = await token(userId);
      const result = await exec({ token: secret, codespaceName, command: "bash --noprofile --norc -s",
        stdin: `python3 "$HOME/emuly/scripts/read-progress.py" ${operationId} ${(await progressCursor())}\n`, timeoutMs: 90000, outputLimit: 32768 });
      await ingest(result.output);
    } catch { diagnosticHealth.collectorFailures++; }
  }
  /**
   * Asks the runner without SSH. True when a runner that autostart.sh started already answers with this
   * server's scripts. With no wait (a create, or a check of a running phone) it asks once, through GitHub's port forward.
   *
   * A wake asks through a private bridge (openCodespacePort). GitHub forgets port 8790 when a codespace stops, so
   * the port forward answers 404 until a client registers the port again and the codespace reads its port list.
   * No wake ever passed the old check for that reason (0 of 687, 14 to 21 Dec 2026). The bridge does both steps, and
   * it needs no GitHub sign-in check for each ask. Port 8790 stays private: only the owner's token opens it.
   */
  async function quickCheck(userId: number, codespaceName: string, choices: PhoneChoices | null, waitMs = 0,
    pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))) {
    if (!isCodespaceName(codespaceName)) return false;
    if (!waitMs) return canUse(await readHealth(userId, codespaceName), codespaceName, choices);
    const until = Date.now() + waitMs;
    const done = new AbortController();
    const limit = AbortSignal.any([done.signal, AbortSignal.timeout(waitMs)]);
    let bridge: Awaited<ReturnType<typeof openCodespacePort>> | undefined;
    try {
      for (;;) {
        try {
          bridge ??= await openPort(await token(userId), codespaceName, limit);
          const health = await healthOf(`${bridge.url}/health`, {});
          if (canUse(health, codespaceName, choices)) return true;
          // A runner with other scripts or an old key cannot become current by itself: only SSH replaces it.
          if (health?.ok === true) return false;
        } catch { /* The codespace has no tunnel yet, or the bridge broke. Ask again until the limit. */ }
        if (Date.now() + QUICK_CHECK_PAUSE_MS > until) return false;
        await pause(QUICK_CHECK_PAUSE_MS);
      }
    } finally { bridge?.close(); done.abort(); }
  }
  /** True when this server can use the runner as it is (rules: runner-compatibility.ts). */
  function canUse(health: RunnerHealth | null, codespaceName: string, choices: PhoneChoices | null) {
    // No answer yet: do not read and hash the files for each question of a wake.
    if (health?.ok !== true) return false;
    const fit = runnerFit(health, RUNNER_VERSION, choices && scriptsVersion(phoneConfiguration(choices.playStore, choices.preset)));
    // A changed EMULY_DIRECT_SECRET leaves the old key on disk; a mismatch sends setup over SSH, which writes the new one.
    if ((fit !== "current" && fit !== "newer") || !keyMatches(health, runnerKeyFingerprint(runnerSecret(codespaceName)))) return false;
    if (choices && imageConflict(health, choices)) console.warn(`[setup] ${codespaceName} has another Android image than the saved one; it starts as it is`);
    return true;
  }
  /** The runner's GET /health through GitHub's port forward, or null when it does not answer. */
  async function readHealth(userId: number, codespaceName: string): Promise<RunnerHealth | null> {
    if (!isCodespaceName(codespaceName)) return null;
    try {
      const secret = await token(userId);
      return await healthOf(`https://${runnerHost(codespaceName, PORTS.RUNNER)}/health`, { "X-Github-Token": secret });
    } catch { return null; }
  }
  async function healthOf(url: string, headers: Record<string, string>): Promise<RunnerHealth | null> {
    try {
      const response = await fetch(url, { headers, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(5000) });
      if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) { await response.body?.cancel(); return null; }
      const health = await response.json();
      return health && typeof health === "object" ? health as RunnerHealth : null;
    } catch { return null; }
  }
  return Object.assign(async function setupPhone(userId: number, codespaceName: string, choices: PhoneChoices | null): Promise<SetupResult> {
    const secret = await measure("credential_lookup", () => token(userId));
    const runnerKey = runnerSecret(codespaceName);
    const events = runnerEventsFile(codespaceName, { baseUrl: process.env.EMULY_BASE_URL, secret: env.tokenKeys[0], bypass: runnerEventsBypass() });
    let result;
    try {
      result = await exec({ token: secret, codespaceName, command: "bash --noprofile --norc -s", stdin: setupScript(await progressCursor(), choices?.preset ?? null, directKeyFile(codespaceName), events, runnerKey, choices?.playStore, choices?.androidVersion, choices?.iosServices), timeoutMs: 90_000, outputLimit: 32768 });
    } catch (error) {
      throw new PhoneSetupError("Could not reach the codespace. Emuly will retry setup.");
    }
    const directKey = directKeyFile(codespaceName)?.split("\n")[0];
    const eventsKey = events?.split("\n")[1];
    const output = redactSecrets(result.output, [secret, directKey, eventsKey, runnerKey]);
    const progress = await ingest(output);
    // Why setup is not ready yet (version and hash only), so a stuck setup names its cause in the logs.
    const reason = output.split("\n").find(line => line.startsWith("EMULY_REASON "));
    if (reason && !output.includes("EMULY_READY")) console.warn(`[setup] ${codespaceName} ${reason.slice(13, 240).replace(/[^\w .:=\[\]"-]/g, "_")}`);
    const disk = /^EMULY_DISK=(wait|low)$/m.exec(output)?.[1] as "wait" | "low" | undefined;
    if (result.code === 0 && output.includes("EMULY_READY")) return { state: "ready", ...progress };
    if (result.code === 0 && output.includes("EMULY_WORKING")) return { state: "working", ...progress, ...(disk ? { disk } : {}) };
    if (result.code === 0 && output.includes("EMULY_UNKNOWN")) return { state: "working", ...progress, reason: "unknown_choices" };
    return { state: "failed", ...progress, ...(disk ? { disk } : {}), ...(output.includes("EMULY_NEWER") && output.includes("EMULY_FAILED") ? { reason: "newer_files" as const } : {}) };
  }, { collect, quickCheck, readHealth });
}
