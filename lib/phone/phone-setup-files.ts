import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PHONE_IMAGES } from "../shared/phone-images.ts";

/** The saved preset identifies iOS. Existing Android phones keep their play_store image choice. */
export type PhoneConfiguration = keyof typeof PHONE_IMAGES | "ios";
export const phoneConfiguration = (playStore: boolean, preset?: string | null): PhoneConfiguration => preset === "iphone" ? "ios" : playStore ? "playStore" : "standard";

/**
 * What a file is for:
 * - setup: starts setup in the codespace and reports its progress.
 * - runner: parts of the runner that are not about Android, such as keys, events, the direct port and the network.
 * - ios: simulator installation, boot, runner, capture and input.
 * - android: installs, boots and stops the emulator, and starts the runner with its Android SDK.
 * - androidRunner: the runner itself and its Android tools, such as adb, scrcpy, apps, links and recordings.
 * Files of the first two groups never need a file of the last two (phone-setup-files.test.ts).
 */
type SetupFileGroup = "setup" | "runner" | "android" | "androidRunner" | "ios";

/**
 * Every file that setup can copy into a codespace, relative to `phone/` in this repository.
 * The upload and the script hash use this order, so a new order gives every phone a new setup.
 * scripts/progress.sh stays first: setupScript() writes it and sources it before the other files.
 */
export const SETUP_FILES: readonly (readonly [SetupFileGroup, string])[] = [
  ["setup", "scripts/progress.sh"],
  ["setup", "scripts/node-path.sh"],
  ["setup", "scripts/read-progress.py"],
  ["setup", "scripts/bounded-log.py"],
  ["android", "scripts/preload.py"],
  ["android", "scripts/setup.sh"],
  ["android", "scripts/boot.sh"],
  ["android", "scripts/stop.sh"],
  ["android", "scripts/start-runner.sh"],
  ["setup", "scripts/autostart.sh"],
  ["androidRunner", "runner/runner.mjs"],
  ["androidRunner", "runner/android-adb.mjs"],
  ["androidRunner", "runner/android-lifecycle.mjs"],
  ["androidRunner", "runner/android-device.mjs"],
  ["androidRunner", "runner/device-state.mjs"],
  ["androidRunner", "runner/health.mjs"],
  ["androidRunner", "runner/agent-device-proxy.mjs"],
  ["androidRunner", "runner/apps.mjs"],
  ["androidRunner", "runner/apps-protocol.mjs"],
  ["androidRunner", "runner/adb-protocol.mjs"],
  ["androidRunner", "runner/adb-replay.mjs"],
  ["runner", "runner/screen-routes.mjs"],
  ["androidRunner", "runner/routes.mjs"],
  ["androidRunner", "runner/apk-download.mjs"],
  ["runner", "runner/safe-download.mjs"],
  ["androidRunner", "runner/file-fetch.mjs"],
  ["androidRunner", "runner/scrcpy.mjs"],
  ["runner", "runner/scrcpy-hub.mjs"],
  ["runner", "runner/scrcpy-protocol.mjs"],
  ["androidRunner", "runner/paste-text.mjs"],
  ["androidRunner", "runner/recording.mjs"],
  ["androidRunner", "runner/timeline.mjs"],
  ["androidRunner", "runner/timeline-text.mjs"],
  ["androidRunner", "runner/recording-frame.mjs"],
  ["androidRunner", "runner/grid.mjs"],
  ["androidRunner", "runner/png-scale.mjs"],
  ["androidRunner", "runner/ui-tree.mjs"],
  ["androidRunner", "runner/ui-session.mjs"],
  ["androidRunner", "runner/ui-live.mjs"],
  ["androidRunner", "runner/ui-reader-jar.mjs"],
  ["androidRunner", "runner/talkback.mjs"],
  ["androidRunner", "runner/talkback-route.mjs"],
  ["runner", "runner/mp4-mux.mjs"],
  ["androidRunner", "runner/links.mjs"],
  ["runner", "runner/links-protocol.mjs"],
  ["runner", "runner/direct-ticket.mjs"],
  ["runner", "runner/direct-server.mjs"],
  ["runner", "runner/events.mjs"],
  ["runner", "runner/latest-queue.mjs"],
  ["androidRunner", "runner/install-notifier.mjs"],
  ["runner", "runner/links-notifier.mjs"],
  ["runner", "runner/runner-key.mjs"],
  ["runner", "runner/egress.mjs"],
  ["runner", "runner/egress-dns.mjs"],
  ["runner", "runner/ip-policy.mjs"],
  ["androidRunner", "runner/system-write.mjs"],
  ["runner", "runner/host-info.mjs"],
  ["runner", "runner/contracts.mjs"],
  ["android", "scripts/ports.sh"],
  ["android", "scripts/env.sh"],
  ["setup", "scripts/launch-setup.sh"],
  ["ios", "ios/setup.sh"],
  ["ios", "ios/boot.sh"],
  ["ios", "ios/build-mldr.sh"],
  ["ios", "ios/mldr-fork-safe-bitmap.patch"],
  ["ios", "ios/env.sh"],
  ["ios", "ios/patch-mksimdevice.py"],
  ["ios", "ios/runtime-links.patch"],
  ["ios", "ios/seed-location.py"],
  ["ios", "ios/frames.py"],
  ["ios", "ios/screen.mjs"],
  ["ios", "ios/screenshot.py"],
  ["ios", "ios/run.sh"],
  ["ios", "ios/storage.sh"],
  ["ios", "ios/runner.mjs"],
  ["ios", "ios/video.py"],
  ["ios", "ios/audio.py"],
  ["ios", "ios/stream.mjs"],
];

/** The runner imports its Android tools, so both Android configurations need all four groups today. */
const GROUPS: Record<PhoneConfiguration, readonly SetupFileGroup[]> = {
  ios: ["setup", "runner", "ios"],
  standard: ["setup", "runner", "android", "androidRunner"],
  playStore: ["setup", "runner", "android", "androidRunner"],
};

/** The files of one configuration, in upload order. Throws for a configuration that has no list: a phone never gets a partial one. */
export function setupFiles(configuration: PhoneConfiguration): string[] {
  if (!Object.hasOwn(GROUPS, configuration)) throw new Error("This phone configuration has no setup files.");
  const groups = GROUPS[configuration];
  return SETUP_FILES.filter(([group]) => groups.includes(group)).map(([, file]) => file);
}

/** [path, text] of each file. Setup uploads these texts and hashes the same ones. */
export type SetupFile = [path: string, text: string];
export function readSetupFiles(files: readonly string[], root = join(process.cwd(), "phone")): SetupFile[] {
  // Windows checkouts and editors can add CRLF; bash on the codespace rejects it.
  return files.map(file => [file, readFileSync(join(/* turbopackIgnore: true */ root, file), "utf8").replace(/\r\n/g, "\n")]);
}

/** A short hash of the files and their order. Keys, operation ids, device.env and run.sh are not in it. */
export function filesVersion(files: readonly SetupFile[]) {
  const hash = createHash("sha256");
  for (const [file, text] of files) hash.update(file).update("\0").update(text);
  return hash.digest("hex").slice(0, 16);
}

/**
 * The hash of the files that this server uploads to a phone of this configuration. The runner reports the hash of
 * its own files in /health, so the server can tell that a runner started by autostart.sh runs these files.
 */
export const scriptsVersion = (configuration: PhoneConfiguration) => filesVersion(readSetupFiles(setupFiles(configuration)));

/**
 * For a process whose files do not change while it runs (the scheduler): reads each file list one time.
 * The key is the list with its order, so configurations with the same list share one result.
 */
export function createScriptsCache(version = (files: readonly string[]) => filesVersion(readSetupFiles(files))) {
  const versions = new Map<string, string>();
  return (files: readonly string[]) => {
    const key = files.join("\n");
    let known = versions.get(key);
    if (known === undefined) versions.set(key, known = version(files));
    return known;
  };
}
