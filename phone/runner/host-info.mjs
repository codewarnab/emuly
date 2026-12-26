// What the codespace itself reports in GET /health: its image version and free disk
// (docs/phone-image-versioning.md). Every read fails safe: an unknown value is null, never a
// guess, because a wrong "old image" message would make a user delete a good phone.
import { readFile, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const MB = 1024 * 1024;
const DISK_CACHE_MS = 60_000;

/**
 * The image version: the prebuild's ~/.emuly-image-version first, then the OS release.
 * Ubuntu 20.04 is universal:2 (version 1), 26.04 is base:3-ubuntu26.04 (version 2); both were
 * checked on real images (10 Dec 2026). Any other value gives null.
 */
export function parseImageVersion(fileText, osRelease) {
  const file = typeof fileText === "string" ? fileText.trim() : "";
  if (/^\d{1,3}$/.test(file) && Number(file) >= 1) return Number(file);
  const id = typeof osRelease === "string" ? osRelease.match(/^VERSION_ID="?([\d.]+)"?\s*$/m)?.[1] : undefined;
  if (id === "20.04") return 1;
  if (id === "26.04") return 2;
  return null;
}

/**
 * The Android image of the phone, from its AVD config.ini, for example
 * `image.sysdir.1=system-images/android-30/google_apis/x86_64/`. With no such line: Android 16, no Google Play.
 * @param {string} config
 */
export function phoneImageOf(config) {
  const [, level, kind] = config.match(/^image\.sysdir\.1\s*=.*android-(\d+)[^/\\]*[/\\](\w+)/m) ?? [];
  return { apiLevel: Number(level ?? 36), playStore: kind === "google_apis_playstore" };
}

/** Megabytes from a statfs result, or nulls when it is not a sane number. */
export function diskMb(stats) {
  const free = Number(stats?.bavail) * Number(stats?.bsize);
  const total = Number(stats?.blocks) * Number(stats?.bsize);
  if (!Number.isFinite(free) || !Number.isFinite(total) || total <= 0 || free < 0 || free > total) return { free: null, total: null };
  return { free: Math.floor(free / MB), total: Math.floor(total / MB) };
}

const safe = promise => promise.catch(() => null);

/** `log` gets one line per failed read, once per start, so a bug stays visible in the runner log. */
/** @param {{ home?: string, read?: Function, stat?: Function, now?: () => number, log?: (line: string) => void }} [options] */
export function createHostInfo({ home = homedir(), read = readFile, stat = statfs, now = Date.now, log = (/** @type {string} */ _line) => {} } = {}) {
  let version;
  let disk = { free: null, total: null };
  let diskAt = -Infinity;
  let diskReading;
  const logged = new Set();
  const note = (what, value) => { if (value == null && !logged.has(what)) { logged.add(what); log(`host info: no ${what}`); } return value; };

  async function imageVersion() {
    version ??= Promise.all([safe(read(join(home, ".emuly-image-version"), "utf8")), safe(read("/etc/os-release", "utf8"))])
      .then(([file, os]) => note("image version", parseImageVersion(file, os)));
    return version;
  }

  async function diskFree() {
    if (now() - diskAt < DISK_CACHE_MS) return disk;
    diskReading ??= safe(stat("/")).then(stats => {
      disk = diskMb(stats);
      diskAt = now();
      note("disk size", disk.free);
      return disk;
    }).finally(() => { diskReading = undefined; });
    return diskReading;
  }

  /** The /health fields. Never throws. */
  async function fields() {
    try {
      const [image, { free, total }] = await Promise.all([imageVersion(), diskFree()]);
      return { image_version: image, disk_free_mb: free, disk_total_mb: total };
    } catch {
      return { image_version: null, disk_free_mb: null, disk_total_mb: null };
    }
  }

  return { fields };
}
