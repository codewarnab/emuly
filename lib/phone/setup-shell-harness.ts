/**
 * Test support: a temporary codespace home that runs the real setup shell code on Linux.
 *
 * Run the tests from the repository root. They need bash, python3 and Node, but no network, phone or key:
 *   node --conditions=react-server --test --experimental-strip-types lib/phone/setup-shell.test.ts
 *
 * Real: the script of setupScript(), run.sh, autostart.sh, launch-setup.sh, progress.sh, node-path.sh, bounded-log.py.
 * Stubs: SCRIPTS (they download, use sudo and /dev/kvm, or start the emulator) and COMMANDS.
 * The scripts put /usr/local/share/nvm/current/bin first on PATH and $HOME/.local/bin second, so a stub in COMMANDS
 * wins over /usr/bin. In a codespace it does not win over node, npm or a global npm package. run.sh names
 * /opt/android-sdk by its full path, but it looks for an AVD in $HOME first, and a test home has none.
 *
 * To add a fixture:
 * - A command: add it to COMMANDS. It must only read and write in $HOME.
 * - A script that must not run here: add it to SCRIPTS. A name that the upload does not have is an error.
 * - A state of the codespace: write its files with write() or unpack() in the test, before the call under test.
 * - A phone configuration: add it to the list in setup-shell.test.ts.
 * Write a line to $HOME/calls for each thing that a test must count.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { PORTS } from "../../phone/runner/contracts.mjs";
import { setupScript } from "./phone-setup.ts";
import type { PhoneConfiguration } from "./phone-setup-files.ts";

// The image comes from device.env, as in the real setup.sh. A held step waits about 15 s at most, so it also ends without a clean-up.
const STEP = `image=$(sed -n "s/^EMULY_IMAGE='\\(.*\\)'$/\\1/p" device.env)
hold() { for _ in $(seq 1 600); do [ -f "$HOME/hold-$1" ] || return 0; sleep 0.02; done; }
`;
const SCRIPTS: Record<string, string> = {
  "scripts/setup.sh": `${STEP}echo "setup $image" >> "$HOME/calls"\nhold setup\n`,
  "scripts/boot.sh": `echo boot >> "$HOME/calls"\n`,
  // As the real one, it returns at once and the runner answers later, with the version and hash that are on the disk.
  "scripts/start-runner.sh": `${STEP}echo "runner $image" >> "$HOME/calls"
{ hold runner
  version=$(sed -n 's/^const RUNNER_VERSION = \\([0-9]*\\);.*/\\1/p' runner/contracts.mjs)
  case "$image" in *playstore*) play_store=true ;; *) play_store=false ;; esac
  echo "{\\"ok\\":true,\\"version\\":$version,\\"scripts\\":\\"$(cat .scripts-version)\\",\\"play_store\\":$play_store}" > "$HOME/health.next"
  mv "$HOME/health.next" "$HOME/health"; } > /dev/null 2>&1 < /dev/null &
`,
};

const COMMANDS: Record<string, string> = {
  // The runner's /health is the file `health`: no file means that no runner answers. `asks` gets the command line of each caller.
  curl: `case "$*" in *http://127.0.0.1:${PORTS.RUNNER}/health*) ;; *) echo "curl $*" >> "$HOME/calls"; exit 7 ;; esac
mapfile -d '' -t caller < "/proc/$PPID/cmdline"; echo "\${caller[*]}" >> "$HOME/asks"
cat "$HOME/health" 2>/dev/null || exit 7`,
  // As the real pkill -f: the runner stops only when the pattern matches its command line.
  pkill: `[ "$1" != -f ] || ! echo "node runner/runner.mjs" | grep -qE -- "$2" || rm -f "$HOME/health"`,
  // The setup script kills each process that ss shows, so it must never see the real ones of this computer.
  ss: "",
  sudo: `echo "sudo $*" >> "$HOME/calls"; exit 1`,
  // 75 tries of 1 s become about 3 s.
  sleep: "exec /usr/bin/sleep 0.02",
};

const PAYLOAD = /echo '([A-Za-z0-9+/=]*)' \| base64 -d > "([^"]+)"\n/g;

/** The setup script with other file contents. A missing file is an error: the real setup.sh must never run on this computer. */
function withFiles(script: string, files: Record<string, string>) {
  const missing = new Set(Object.keys(files));
  const result = script.replace(PAYLOAD, (line, _, file) => {
    if (!missing.delete(file)) return line;
    return `echo '${Buffer.from(files[file]).toString("base64")}' | base64 -d > "${file}"\n`;
  });
  assert.deepEqual([...missing], [], "setup uploads each file that has a stub");
  return result;
}

/** Every process of this home. HOME finds them, because a name could match a program of someone else. */
function processes(home: string) {
  return readdirSync("/proc").filter(pid => {
    if (!/^\d+$/.test(pid)) return false;
    try { return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`HOME=${home}`); }
    catch { return false; } // It ended, or it belongs to another user.
  }).map(Number);
}

function killAll(home: string) {
  // Two empty scans in a row: a process can start another one during a scan.
  for (let empty = 0; empty < 2;) {
    const found = processes(home);
    empty = found.length ? 0 : empty + 1;
    for (const pid of found) try { process.kill(pid, "SIGKILL"); } catch { /* It ended. */ }
  }
}

const homes = new Set<string>();
function remove(home: string) {
  if (!homes.delete(home)) return;
  killAll(home);
  rmSync(home, { recursive: true, force: true });
}
// t.after() does not run when the whole test run is stopped.
process.on("exit", () => homes.forEach(remove));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => process.exit(1));

async function waitFor(what: string, done: () => boolean) {
  for (const end = Date.now() + 40_000; !done();) {
    assert.ok(Date.now() < end, `no ${what} in 40 s`);
    await new Promise(next => setTimeout(next, 25));
  }
}

/** A new home. The end of the test removes it and its processes, also after a failure or a timeout. */
export function setupHome(t: TestContext, configuration: PhoneConfiguration = "standard") {
  const script = withFiles(setupScript(0, undefined, undefined, undefined, undefined, configuration === "playStore"), SCRIPTS);
  const home = mkdtempSync(join(tmpdir(), "emuly-setup-"));
  homes.add(home);
  t.after(() => remove(home));

  const write = (file: string, body: string | Buffer = "", mode = 0o644) => {
    // A test goes on after its timeout. It must not make the home again.
    assert.ok(homes.has(home), "the test ended");
    mkdirSync(dirname(join(home, file)), { recursive: true });
    writeFileSync(join(home, file), body, { mode });
  };
  const read = (file: string) => existsSync(join(home, file)) ? readFileSync(join(home, file), "utf8") : "";
  const lines = (file: string) => read(file).split("\n").filter(Boolean);
  for (const [name, body] of Object.entries(COMMANDS)) write(`.local/bin/${name}`, `#!/bin/bash\n${body}\n`, 0o755);

  let sessions = 0;
  /**
   * One SSH session. It gets only these two variables, so no key of this computer reaches the scripts.
   * The input is a file, because bash reads a pipe one byte at a time and a setup script has 800,000.
   */
  const shell = (input: string) => new Promise<string>((done, fail) => {
    const file = `session-${++sessions}`;
    write(file, input);
    const stdin = openSync(join(home, file), "r");
    const child = spawn("bash", ["--noprofile", "--norc", "-s"],
      { cwd: home, env: { HOME: home, PATH: `${home}/.local/bin:${process.env.PATH}` } as unknown as NodeJS.ProcessEnv, stdio: [stdin, "pipe", "ignore"] });
    closeSync(stdin);
    let output = "";
    child.stdout!.setEncoding("utf8").on("data", text => { output += text; });
    child.on("error", fail).on("close", () => done(output));
  });
  /** A codespace stop: every process dies and the files stay. */
  const stop = () => { killAll(home); rmSync(join(home, "health"), { force: true }); };
  const hold = (step: "setup" | "runner") => write(`hold-${step}`);
  const release = (step: "setup" | "runner") => rmSync(join(home, `hold-${step}`), { force: true });
  /** Waits until a shell with this command line asked for /health this many times. */
  const waitForAsks = (caller: string, count = 1) =>
    waitFor(`${count} asks of ${caller}`, () => lines("asks").filter(line => line === caller).length >= count);
  const launchEnded = () => !existsSync(`/proc/${read("emuly/.pid").trim() || "none"}`);
  const ask = async (files: Record<string, string>) =>
    (await shell(withFiles(script, files))).match(/^EMULY_(READY|WORKING|FAILED)$/m)?.[1];
  /**
   * One server check. `files` replaces uploaded files. The script says "working" when run.sh ends before the script
   * looks at it, which quick stubs can do. The server then asks again, and so does this, but never while .pid is alive.
   */
  const check = async (files: Record<string, string> = {}) => {
    const answer = await ask(files);
    return answer === "WORKING" && launchEnded() ? ask(files) : answer;
  };

  return {
    write, read, shell, stop,
    /** One server check with no second question. */
    ask: (files: Record<string, string> = {}) => ask(files),
    /** GitHub ends every process of postStartCommand's session when autostart.sh exits, so run.sh needs its own session. */
    hasOwnSession: () => {
      const pid = read("emuly/.pid").trim();
      return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ")[3] === pid;
    },
    remove: (file: string) => rmSync(join(home, file)),
    hold, release, check,
    exists: (file: string) => existsSync(join(home, file)),
    waitForFile: (file: string) => waitFor(file, () => existsSync(join(home, file))),
    processes: () => processes(home),
    /** Each run of a stub, in order. */
    calls: () => lines("calls"),
    waitForAsks,
    /** Waits until the run.sh in .pid ends. */
    waitForEnd: () => waitFor("end of run.sh", launchEnded),
    /** Runs a script that the server made for this phone. A script without files (unknown choices) needs no stubs. */
    run: (made: string) => shell(made.includes('> "run.sh"') ? withFiles(made, SCRIPTS) : made),
    /** The files of a finished upload, without a run of setup. */
    unpack: (files: Record<string, string> = {}) => {
      write("emuly/.scripts-version", script.match(/echo '([a-f0-9]{16})' > \.scripts-version/)?.[1]);
      for (const [, body, file] of withFiles(script, files).matchAll(PAYLOAD)) write(`emuly/${file}`, Buffer.from(body, "base64"));
    },
    /** Starts run.sh as the last step of an upload does, with nobody that waits for it. */
    launch: () => shell('cd "$HOME/emuly" && source scripts/launch-setup.sh'),
    /** Puts the number of a live program that has nothing to do with setup in .pid. */
    reusePid: () => shell('/usr/bin/sleep 60 > /dev/null & echo $! > "$HOME/emuly/.pid"'),
    /** The postStartCommand of .devcontainer/phone/devcontainer.json. */
    autostart: () => shell('f="$HOME/emuly/scripts/autostart.sh"; [ -f "$f" ] && bash "$f"; exit 0'),
    /** A codespace stop in the middle of a server setup. */
    interrupt: async (step: "upload" | "setup.sh" | "runner start") => {
      if (step === "upload") {
        // The connection sent the script up to this file.
        const end = script.indexOf("\n", script.indexOf('base64 -d > "runner/contracts.mjs"')) + 1;
        void shell(`${script.slice(0, end)}touch "$HOME/cut"; /usr/bin/sleep 60\n`);
        await waitFor("half of the upload", () => existsSync(join(home, "cut")));
        rmSync(join(home, "cut"));
      } else {
        const held = step === "setup.sh" ? "setup" : "runner";
        const before = lines("calls").length;
        rmSync(join(home, "asks"), { force: true });
        hold(held);
        void check();
        await waitFor(step, () => lines("calls").slice(before).some(call => call.startsWith(held)));
        // run.sh asks for /health only after start-runner.sh ended.
        if (held === "runner") await waitForAsks("bash run.sh");
      }
      stop();
      release("setup");
      release("runner");
    },
  };
}
