import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DEFAULT_DEVICE_PRESET, DEVICE_PRESETS } from "../shared/device-presets.ts";
import { DEFAULT_PLAY_STORE, PHONE_HOST } from "../shared/phone-config.ts";
import { ANDROID_VERSIONS, DEFAULT_ANDROID_VERSION, PHONE_IMAGES, phoneImage } from "../shared/phone-images.ts";
import { savedChoices } from "./runner-compatibility.ts";
import { deviceEnv } from "./device-env.ts";
import { formCreation, resolveCreation } from "./creation.ts";
import { templateRepository } from "./phone-template.ts";
import { installedImage } from "../../phone/runner/health.mjs";

const read = (file: string) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");

test("the form and API agree on supported phone and image combinations", () => {
  const defaults = resolveCreation({}, 45, templateRepository).input!;
  assert.equal(defaults.devicePreset, DEFAULT_DEVICE_PRESET);
  assert.equal(defaults.playStore, DEFAULT_PLAY_STORE);
  assert.equal(defaults.idleTimeoutMin, 45);
  assert.equal(defaults.androidVersion, DEFAULT_ANDROID_VERSION);
  assert.deepEqual(formCreation(new FormData(), 45, templateRepository), { input: defaults });
  for (const { id } of DEVICE_PRESETS) for (const play of [false, true]) {
    const form = new FormData();
    form.set("devicePreset", id);
    if (play) form.set("playStore", "1");
    const body = { device_preset: id, play_store: play };
    if (id === "iphone" && play) {
      assert.equal(resolveCreation(body, 45, templateRepository).issue?.field, "play_store");
      assert.ok(formCreation(form, 45, templateRepository).issue);
      continue;
    }
    const input = resolveCreation(body, 45, templateRepository).input!;
    if (id === "iphone") assert.equal(input.devcontainerPath, ".devcontainer/ios/devcontainer.json");
    assert.equal(input.devicePreset, id);
    assert.equal(input.playStore, play);
    assert.deepEqual(formCreation(form, 45, templateRepository), { input });
    form.append("devicePreset", "nope");
    assert.match(formCreation(form, 45, templateRepository).issue!.message, /devicePreset/);
  }
});

test("each Android version works in the form and API with its own devcontainer, and another value is refused", () => {
  for (const { version } of ANDROID_VERSIONS) for (const play of [false, true]) {
    const form = new FormData();
    form.set("devicePreset", "generic");
    form.set("androidVersion", String(version));
    if (play) form.set("playStore", "1");
    const input = resolveCreation({ android_version: version, play_store: play }, 45, templateRepository).input!;
    assert.equal(input.androidVersion, version);
    assert.equal(input.devcontainerPath, phoneImage(play, version).devcontainerPath);
    assert.deepEqual(formCreation(form, 45, templateRepository), { input });
  }
  for (const android_version of [10, 18, "13", null, 13.5]) assert.equal(resolveCreation({ android_version }, 45, templateRepository).issue?.field, "android_version");
  for (const value of ["", "10", "x"]) {
    const form = new FormData();
    form.set("devicePreset", "generic");
    form.set("androidVersion", value);
    assert.match(formCreation(form, 45, templateRepository).issue!.message, /Android version/);
  }
});

test("the images, machine and Android releases agree with setup, prebuild, devcontainers and runner", () => {
  assert.equal(read("phone/scripts/setup.sh").match(/^IMAGE_STANDARD="([^"]+)"/m)?.[1], PHONE_IMAGES.standard.image);
  // setup.sh and prebuild.sh both accept an image by this pattern of env.sh.
  const accepted = new RegExp(/local pattern='([^']+)'/.exec(read("phone/scripts/env.sh"))![1]!);
  for (const script of ["setup", "prebuild"]) assert.match(read(`phone/scripts/${script}.sh`), /if valid_phone_image /);
  for (const api of [29, 32, 37, "37.0", "37x2"]) assert.doesNotMatch(`system-images;android-${api};google_apis;x86_64`, accepted);
  assert.equal(DEFAULT_ANDROID_VERSION, 16);
  const devcontainer = (path: string) => JSON.parse(read(path).replace(/^\s*\/\/.*$/gm, ""));
  // Each devcontainer is a full copy of the standard one: only the name and the image command differ.
  const shared = (container: Record<string, unknown>) => ({ ...container, name: "", onCreateCommand: "" });
  const standard = shared(devcontainer(PHONE_IMAGES.standard.devcontainerPath));
  for (const { version, api } of ANDROID_VERSIONS) for (const play of [false, true]) {
    const { image, devcontainerPath } = phoneImage(play, version);
    // Android 17's image name has a minor version (37.2). The API level stays 37.
    const sdk = version === 17 ? "37.2" : api;
    assert.equal(image, `system-images;android-${sdk};google_apis${play ? "_playstore" : ""};x86_64`);
    assert.match(image, accepted);
    // The runner reads both values from the path of the installed image and sends them in /health.
    assert.deepEqual(installedImage(`image.sysdir.1=${image.replaceAll(";", "/")}/`), { apiLevel: api, playStore: play });
    const container = devcontainer(devcontainerPath);
    assert.deepEqual(shared(container), standard, devcontainerPath);
    assert.ok(container.onCreateCommand.includes("EMULY_IMAGE='" + image + "'"));
    assert.deepEqual(container.hostRequirements, {
      cpus: PHONE_HOST.cores, memory: PHONE_HOST.memoryGB + "gb", storage: PHONE_HOST.diskGB + "gb",
    });
  }
  const skill = read("content/skills/emuly-playbook/SKILL.md");
  for (const { id } of DEVICE_PRESETS) assert.ok(skill.includes("`" + id + "`"));
});

test("an iPhone takes no Android version, and its saved choices still give an iPhone", () => {
  const refused = resolveCreation({ device_preset: "iphone", android_version: 15 }, 30, templateRepository);
  assert.equal(refused.issue?.field, "android_version");
  const made = resolveCreation({ device_preset: "iphone" }, 30, templateRepository);
  assert.equal(made.input?.devcontainerPath, ".devcontainer/ios/devcontainer.json");
  assert.match(deviceEnv("iphone", false, 15, "maps"), /EMULY_PRESET=iphone\nEMULY_IOS_SKIP=/);
});

test("iPhone features default off and only listed jobs can reach the boot environment", () => {
  const form = new FormData();
  form.set("devicePreset", "iphone");
  const create = () => formCreation(form, 30, templateRepository);
  const services = () => {
    const result = create();
    assert.ok("input" in result);
    return result.input.iosServices;
  };
  assert.equal(services(), "");
  assert.match(deviceEnv("iphone", false, undefined, ""), /X86CODE_AUDIO=0/);
  assert.equal(deviceEnv("iphone"), "EMULY_PRESET=iphone\n");
  assert.deepEqual(savedChoices({ device_preset: "iphone", ios_services: null }), { preset: "iphone", playStore: false, androidVersion: DEFAULT_ANDROID_VERSION });
  form.set("iosServices", "maps,audio");
  const choices = savedChoices({ device_preset: "iphone", ios_services: services() });
  assert.ok(choices);
  const env = deviceEnv(choices.preset, choices.playStore, choices.androidVersion, choices.iosServices);
  assert.match(env, /EMULY_IOS_ADD=com.apple.navd\nX86CODE_AUDIO=1/);
  assert.match(env, /EMULY_IOS_SKIP=.*com.apple.assetsd/);
  // "tests" named jobs outside LaunchDaemons, and mksimdevice.py then stopped each boot.
  for (const invalid of ["future", "tests", "maps,maps", "maps\nOTHER=1", "audio,"]) {
    form.set("iosServices", invalid);
    assert.ok(create().issue);
    assert.equal(savedChoices({ device_preset: "iphone", ios_services: invalid }), null);
    assert.throws(() => deviceEnv("iphone", false, undefined, invalid));
  }
  form.set("devicePreset", "generic");
  form.set("iosServices", "maps");
  assert.ok(create().issue);
});
