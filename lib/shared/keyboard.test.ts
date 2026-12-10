import assert from "node:assert/strict";
import test from "node:test";
import { shortcutKey, filterCommands, visibleCommandGroups } from "./keyboard.ts";
const key = (value: string, extra = {}) => ({ key: value, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...extra });
test("shortcuts leave typing and unintended modifiers alone", () => {
  assert.equal(shortcutKey(key("s"), true), null);
  assert.equal(shortcutKey(key("s", { ctrlKey: true }), false), null);
  assert.equal(shortcutKey(key("s", { shiftKey: true }), false), null);
  assert.equal(shortcutKey(key("k", { ctrlKey: true, altKey: true }), false), null);
  assert.equal(shortcutKey(key("k", { ctrlKey: true, metaKey: true }), false), null);
  assert.equal(shortcutKey(key("k", { ctrlKey: true }), true), "command");
  assert.equal(shortcutKey(key("k", { metaKey: true }), false), "command");
  assert.equal(shortcutKey(key("?", { shiftKey: true }), false), "?");
  assert.equal(shortcutKey(key("w"), false), "w");
});
test("command search matches all words regardless of case or order", () => {
  const commands = [{label: "Open phone-7f2a"}, {label: "Theme: Dark", keywords: "appearance"}];
  assert.deepEqual(filterCommands(commands, "  7F2A open "), [commands[0]]);
  assert.deepEqual(filterCommands(commands, "appearance DARK"), [commands[1]]);
  assert.deepEqual(filterCommands(commands, ""), commands);
  assert.deepEqual(filterCommands(commands, "delete"), []);
});

test("command groups hide extra commands until a search, and keep first-seen group order", () => {
  const items = [
    { label: "Wake phone", group: "This phone" }, { label: "All phones", group: "Go to" },
    { label: "Stop phone", group: "This phone" }, { label: "Theme", group: "General", more: true },
  ];
  const idle = visibleCommandGroups(items, "");
  assert.deepEqual(idle.groups.map(group => group.name), ["This phone", "Go to"]);
  assert.deepEqual(idle.ordered.map(item => item.label), ["Wake phone", "Stop phone", "All phones"]);
  assert.equal(idle.hidden, 1);
  assert.deepEqual(visibleCommandGroups(items, "theme").ordered.map(item => item.label), ["Theme"]);
});
