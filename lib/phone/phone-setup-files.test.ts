import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { PHONE_IMAGES } from "../shared/phone-images.ts";
import { createDiagnostics } from "../diagnostics/diagnostics.ts";
import { setupScript } from "./phone-setup.ts";
import { createScriptsCache, filesVersion, readSetupFiles, scriptsVersion, SETUP_FILES, setupFiles, type PhoneConfiguration } from "./phone-setup-files.ts";

const CONFIGURATIONS = Object.keys(PHONE_IMAGES) as PhoneConfiguration[];
/** These start or read setup files, and setup does not upload them from phone/. */
const STARTERS = ["lib/phone/phone-setup.ts", ...Object.values(PHONE_IMAGES).map(image => image.devcontainerPath)];
/** Setup makes this one from Next's compiled ws. */
const GENERATED = "runner/ws.cjs";

/** The files that `path` imports, sources or runs, relative to phone/. */
function needs(path: string, source: string) {
  const code = source.split("\n").filter(line => !/^\s*(#|\/\/|\*)/.test(line)).join("\n");
  const found = new Set<string>();
  // import ... from "./x.mjs", import("./x.mjs") and new URL("./x.mjs", ...).
  if (/^runner\/.*\.mjs$/.test(path)) for (const match of code.matchAll(/["'](\.{1,2}\/[\w./-]+\.[mc]js)["']/g)) found.add(posix.join("runner", match[1]!));
  // The runner starts scripts by name: script("stop.sh") and join(ROOT, "scripts", "boot.sh").
  for (const match of code.matchAll(/(?:script\(|"scripts", )"([\w-]+\.sh)"/g)) found.add(`scripts/${match[1]}`);
  // boot.sh: "$(cd "$(dirname "$0")/../runner" && pwd)/egress-dns.mjs".
  for (const match of code.matchAll(/\/runner" && pwd\)\/([\w-]+\.mjs)/g)) found.add(`runner/${match[1]}`);
  // source "$(dirname "$0")/env.sh", bash scripts/setup.sh and node runner/runner.mjs. Not phone/scripts/: that is the
  // repository copy, which the prebuild runs before setup uploads anything.
  for (const match of code.matchAll(/\$\(dirname "[^)]*\)\/([\w-]+\.(?:sh|py))/g)) found.add(`scripts/${match[1]}`);
  if (!path.endsWith(".mjs")) for (const match of code.matchAll(/(?<!phone\/)\b((?:scripts|runner)\/[\w-]+\.(?:sh|py|mjs))\b/g)) found.add(match[1]!);
  return found;
}

/** What is wrong with one resolved list. Empty: the phone gets every file that its files use. */
function problems(files: readonly string[]) {
  const uploaded = new Set([...files, GENERATED]);
  const found = files.filter((file, index) => files.indexOf(file) !== index).map(file => `${file} is in the list twice`);
  if (files[0] !== "scripts/progress.sh") found.push("setupScript() sources the first file, so it must be scripts/progress.sh");
  const present = files.filter(file => existsSync(`phone/${file}`));
  found.push(...files.filter(file => !present.includes(file)).map(file => `phone/${file} does not exist`));
  for (const [name, path] of [...STARTERS.map(path => [path, path]), ...present.map(file => [file, `phone/${file}`])] as [string, string][]) {
    for (const target of needs(name, readFileSync(path, "utf8"))) if (!uploaded.has(target)) found.push(`${name} needs ${target}, which is not in the list`);
  }
  return found;
}

for (const configuration of CONFIGURATIONS) {
  test(`${configuration}: every uploaded file exists once, and every file that it uses is uploaded too`, () => {
    assert.deepEqual(problems(setupFiles(configuration)), []);
  });

  test(`${configuration}: a duplicate, a file that does not exist and any file left out are found`, () => {
    const files = setupFiles(configuration);
    assert.notDeepEqual(problems([...files, files[5]!]), []);
    assert.notDeepEqual(problems([...files, "scripts/no-such-file.sh"]), []);
    const unnoticed = files.filter(left => !problems(files.filter(file => file !== left)).some(problem => problem.includes(` needs ${left},`)));
    assert.deepEqual(unnoticed, [], "the check does not notice that these are gone");
  });
}

test("setup and runner files need no Android file, so another configuration can use them alone", () => {
  const shared = new Set([...SETUP_FILES.filter(([group]) => group === "setup" || group === "runner").map(([, file]) => file), GENERATED]);
  for (const file of shared) if (file !== GENERATED) {
    assert.deepEqual([...needs(file, readFileSync(`phone/${file}`, "utf8"))].filter(target => !shared.has(target)), [], file);
  }
});

test("iPhone setup uploads the simulator and shared runner dependencies without the Android runtime", () => {
  const { files, hash } = uploadOf(setupScript(0, "iphone"));
  const paths = files.map(([path]) => path);
  for (const path of ["ios/runner.mjs", "ios/video.py", "ios/audio.py", "ios/boot.sh", "ios/storage.sh", "ios/runtime-links.patch", "ios/screenshot.py", "runner/runner-key.mjs", "runner/ws.cjs", "runner/scrcpy-hub.mjs"]) {
    assert.ok(paths.includes(path), path);
  }
  assert.equal(paths.includes("scripts/setup.sh"), false);
  assert.equal(paths.includes("runner/runner.mjs"), false);
  assert.equal(hash, scriptsVersion("ios"));
  assert.notEqual(hash, scriptsVersion("standard"));
});

test("a configuration without a list is refused, not given an empty or partial one", () => {
  for (const unknown of ["future", "", "toString"]) assert.throws(() => setupFiles(unknown as PhoneConfiguration), /no setup files/);
});

/** What the script writes: [path, text] of every file, and the hash in .scripts-version. */
function uploadOf(script: string) {
  return {
    files: [...script.matchAll(/echo '([A-Za-z0-9+/=]+)' \| base64 -d > "([^"]+)"/g)].map(match => [match[2]!, Buffer.from(match[1]!, "base64").toString("utf8")] as [string, string]),
    hash: script.match(/echo '([a-f0-9]{16})' > \.scripts-version/)?.[1],
  };
}

for (const configuration of CONFIGURATIONS) test(`${configuration}: setup hashes exactly the files that it uploads, and no key, preset or operation id`, () => {
  const playStore = configuration === "playStore";
  const { files, hash } = uploadOf(setupScript(0, undefined, undefined, undefined, undefined, playStore));
  const list = setupFiles(configuration);
  assert.deepEqual(files.slice(0, list.length).map(([file]) => file), list);
  // Not in the hash: they are the same for every phone of one build, or belong to one phone.
  assert.deepEqual(files.slice(list.length).map(([file]) => file), ["runner/ws.cjs", "runner/ws.LICENSE", "device.env", "run.sh"]);
  assert.equal(hash, filesVersion(files.slice(0, list.length)));
  assert.equal(hash, scriptsVersion(configuration), "the wake check and the updater expect the uploaded hash");
  const operation = "0123456789abcdef".repeat(2);
  const other = createDiagnostics({} as never).scope(operation, () => setupScript(7, "pixel_9", "direct-key", "events-file", "a".repeat(64), playStore));
  assert.ok(other.includes(operation));
  assert.equal(uploadOf(other).hash, hash);
});

/** Two lists that share one file, in a temporary phone folder. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "emuly-files-"));
  mkdirSync(join(root, "scripts"));
  const write = (file: string, text: string) => writeFileSync(join(root, file), text);
  const lists = { a: ["scripts/shared.sh", "scripts/only-a.sh"], b: ["scripts/shared.sh", "scripts/only-b.sh"] };
  for (const file of new Set([...lists.a, ...lists.b])) write(file, `echo ${file}\n`);
  const version = (files: readonly string[]) => filesVersion(readSetupFiles(files, root));
  return { lists, write, version, both: () => [version(lists.a), version(lists.b)], remove: () => rmSync(root, { recursive: true, force: true }) };
}

test("a shared file changes the hash of both lists, and a file of one list changes only that hash", () => {
  const { lists, write, version, both, remove } = fixture();
  try {
    const [a, b] = both();
    assert.notEqual(a, b);
    write("scripts/only-b.sh", "echo changed\n");
    const [sameA, newB] = both();
    assert.deepEqual([sameA === a, newB === b], [true, false]);
    write("scripts/shared.sh", "echo changed\n");
    assert.deepEqual([version(lists.a) === a, version(lists.b) === newB], [false, false]);
  } finally { remove(); }
});

test("a CRLF checkout gives the same upload and the same hash", () => {
  const { lists, write, version, remove } = fixture();
  try {
    const before = version(lists.a);
    write("scripts/shared.sh", "echo scripts/shared.sh\r\n");
    assert.equal(version(lists.a), before);
  } finally { remove(); }
});

test("the scheduler keeps one hash for each list: equal lists share it, another file or order does not", () => {
  const read: string[] = [];
  const version = createScriptsCache(files => { read.push(files.join()); return `hash-${read.length}`; });
  assert.deepEqual([version(["x", "y"]), version(["x", "z"]), version(["x", "y"]), version(["y", "x"])], ["hash-1", "hash-2", "hash-1", "hash-3"]);
  assert.deepEqual(read, ["x,y", "x,z", "y,x"]);
});
