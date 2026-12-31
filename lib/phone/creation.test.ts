import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { DEFAULT_DEVICE_PRESET, DEVICE_PRESETS } from "../shared/device-presets.ts";
import { ANDROID_VERSION, DEFAULT_PLAY_STORE, PHONE_HOST } from "../shared/phone-config.ts";
import { PHONE_IMAGES, phoneImage } from "../shared/phone-images.ts";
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

test("the images, machine and Android release agree with setup, prebuild, devcontainers and runner", () => {
  const setup = read("phone/scripts/setup.sh");
  const prebuild = read("phone/scripts/prebuild.sh");
  assert.equal(setup.match(/^IMAGE_STANDARD="([^"]+)"/m)?.[1], PHONE_IMAGES.standard.image);
  assert.equal(setup.match(/^IMAGE_PLAYSTORE="([^"]+)"/m)?.[1], PHONE_IMAGES.playStore.image);
  const images = Object.values(PHONE_IMAGES).map(entry => entry.image).sort();
  for (const script of [setup, prebuild]) {
    assert.deepEqual([...new Set(script.match(/system-images;android-\d+;\w+;x86_64/g))].sort(), images);
  }
  assert.equal(ANDROID_VERSION, 16);
  for (const play of [false, true]) {
    const { image, devcontainerPath } = phoneImage(play);
    assert.equal(image, "system-images;android-36;google_apis" + (play ? "_playstore" : "") + ";x86_64");
    // The runner reads both values from the path of the installed image and sends them in /health.
    assert.deepEqual(installedImage(`image.sysdir.1=${image.replaceAll(";", "/")}/`), { apiLevel: 36, playStore: play });
    const container = JSON.parse(read(devcontainerPath).replace(/^\s*\/\/.*$/gm, ""));
    assert.ok(container.onCreateCommand.includes("EMULY_IMAGE='" + image + "'"));
    assert.deepEqual(container.hostRequirements, {
      cpus: PHONE_HOST.cores, memory: PHONE_HOST.memoryGB + "gb", storage: PHONE_HOST.diskGB + "gb",
    });
  }
  const skill = read("content/skills/emuly-playbook/SKILL.md");
  for (const { id } of DEVICE_PRESETS) assert.ok(skill.includes("`" + id + "`"));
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
  assert.match(deviceEnv("iphone", false, ""), /X86CODE_AUDIO=0/);
  assert.equal(deviceEnv("iphone"), "EMULY_PRESET=iphone\n");
  assert.deepEqual(savedChoices({ device_preset: "iphone", ios_services: null }), { preset: "iphone", playStore: false });
  form.set("iosServices", "maps,audio");
  const choices = savedChoices({ device_preset: "iphone", ios_services: services() });
  assert.ok(choices);
  const env = deviceEnv(choices.preset, choices.playStore, choices.iosServices);
  assert.match(env, /EMULY_IOS_ADD=com.apple.navd\nX86CODE_AUDIO=1/);
  assert.match(env, /EMULY_IOS_SKIP=.*com.apple.assetsd/);
  // "tests" named jobs outside LaunchDaemons, and mksimdevice.py then stopped each boot.
  for (const invalid of ["future", "tests", "maps,maps", "maps\nOTHER=1", "audio,"]) {
    form.set("iosServices", invalid);
    assert.ok(create().issue);
    assert.equal(savedChoices({ device_preset: "iphone", ios_services: invalid }), null);
    assert.throws(() => deviceEnv("iphone", false, invalid));
  }
  form.set("devicePreset", "generic");
  form.set("iosServices", "maps");
  assert.ok(create().issue);
});
