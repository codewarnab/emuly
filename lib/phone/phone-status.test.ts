import { test } from "node:test";
import assert from "node:assert/strict";
import { bootProgress } from "./boot-progress.ts";
import { waitResult } from "./phone-agent-api.ts";
import { START_PENDING_DETAIL } from "./phone-lifecycle.ts";
import { STOP_UNCONFIRMED, type PhoneFacts } from "./phone-stage.ts";
import { controlState, phoneStatus } from "./phone-status.ts";

test("the dashboard, the API and a ready wait agree on every stored row", () => {
  // kind, title | boot.stage | wait_for=ready
  const rows: [PhoneFacts, string, string, string, "done" | "failed" | "waits"][] = [
    [{ state: "pending" }, "booting", "Creating the codespace", "codespace_creating", "waits"],
    [{ state: "booting", state_detail: START_PENDING_DETAIL }, "booting", "Starting the codespace", "codespace_starting", "waits"],
    [{ state: "booting", state_detail: null }, "booting", "Starting the codespace", "codespace_starting", "waits"],
    [{ state: "booting", state_detail: "Installing Android" }, "booting", "Setting up Android", "android_setup", "waits"],
    [{ state: "booting", state_detail: "Setup failed", setup_failed: 1 }, "needsyou", "Setup failed", "failed", "waits"],
    [{ state: "running", android_state: "idle" }, "booting", "Starting Android", "emulator_booting", "waits"],
    [{ state: "running", android_state: "booting" }, "booting", "Starting Android", "emulator_booting", "waits"],
    [{ state: "running", android_state: "ready" }, "running", "Live screen", "ready", "done"],
    [{ state: "running", android_state: "stopping" }, "stopping", "Stopping Android", "stopping", "failed"],
    [{ state: "stopping", android_state: "idle" }, "stopping", "Stopping the codespace", "stopping", "failed"],
    [{ state: "booting", android_state: "stopping", state_detail: "Installing" }, "stopping", "Stopping this phone", "stopping", "failed"],
    [{ state: "running", android_state: "failed", android_error: STOP_UNCONFIRMED }, "needsyou", "Stop not confirmed", "stop_failed", "failed"],
    [{ state: "running", android_state: "failed", android_error: "Android boot failed." }, "needsyou", "Android boot failed", "failed", "failed"],
    ...["stopped", "booting", "running", "stopping"].map((state): [PhoneFacts, string, string, string, "failed"] =>
      [{ state, android_state: "idle", keeping: 1 }, "booting", "Keeping this phone", "keeping", "failed"]),
    [{ state: "running", android_state: "ready", keeping: 1 }, "booting", "Keeping this phone", "keeping", "failed"],
    [{ state: "stopped", android_state: "idle" }, "stopped", "Phone stopped", "stopped", "failed"],
    [{ state: "error", state_detail: "GitHub reports Failed." }, "needsyou", "Phone unavailable", "failed", "failed"],
  ];
  const actual = rows.map(([stored]) => {
    const { kind, title } = phoneStatus(stored), wait = waitResult(stored, "ready");
    return [stored, kind, title, bootProgress({ id: "p1", ...stored }, 0).stage, wait.done ? "done" : wait.failed ? "failed" : "waits"];
  });
  assert.deepEqual(actual, rows);
});

test("a stop during a start does not blame GitHub: it also waits for Android", () => {
  assert.doesNotMatch(phoneStatus({ state: "booting", android_state: "stopping" }).description, /GitHub/);
});

test("an unconfirmed stop asks for Stop again and does not say that the boot failed", () => {
  const status = phoneStatus({ state: "running", android_state: "failed", android_error: STOP_UNCONFIRMED });
  assert.equal(status.label, "stop failed");
  assert.match(status.description, /Stop again/);
});

test("setup failure categories depend on the explicit field regardless of display wording", () => {
  for (const detail of ["Phone setup failed. Try again.", "Could not reach the codespace.", "Installation needs another attempt.", null]) {
    const failed = phoneStatus({ state: "booting", setup_failed: 1, state_detail: detail });
    assert.equal(failed.kind, "needsyou");
    assert.equal(failed.label, "setup failed");
    assert.ok(failed.description);
    assert.equal(phoneStatus({ state: "booting", setup_failed: 0, state_detail: detail }).kind, "booting");
    assert.equal(phoneStatus({ state: "booting", state_detail: detail }).kind, "booting");
  }
  assert.equal(phoneStatus({ state: "running", android_state: "ready", setup_failed: 1 }).kind, "running");
});

test("the description shows the stored detail where it says more, and never stays empty", () => {
  const detail = "Something that only the stored detail says.";
  for (const fields of [{ state: "booting" }, { state: "booting", setup_failed: 1 }, { state: "error" }]) {
    assert.equal(phoneStatus({ ...fields, state_detail: detail }).description, detail, JSON.stringify(fields));
  }
  for (const fields of [{ state: "booting", setup_failed: 1 }, { state: "error" }, { state: "running", android_state: "failed", state_detail: detail }]) {
    const { description } = phoneStatus(fields);
    assert.ok(description && description !== detail, JSON.stringify(fields));
  }
});

test("the Stop button is off while the phone stops or a keep runs, on the card, the list and the phone page", () => {
  const rows: [PhoneFacts, string][] = [
    [{ state: "booting", android_state: "stopping" }, "stopping"], [{ state: "running", android_state: "stopping" }, "stopping"],
    [{ state: "stopping" }, "stopping"], [{ state: "stopped", keeping: 1 }, "keeping"],
    // Else the stored state picks Wake or Stop.
    [{ state: "running", android_state: "failed", android_error: STOP_UNCONFIRMED }, "running"], [{ state: "running", android_state: "failed" }, "running"],
    [{ state: "booting", setup_failed: 1 }, "booting"], [{ state: "error" }, "error"], [{ state: "stopped" }, "stopped"],
  ];
  for (const [stored, expected] of rows) assert.equal(controlState(stored), expected, JSON.stringify(stored));
});
