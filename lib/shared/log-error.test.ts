import test from "node:test";
import assert from "node:assert/strict";
import { logError } from "./log-error.ts";

test("logError writes the place, name and code, never the message", () => {
  const lines: string[] = [];
  const error = Object.assign(new TypeError("token ghp_abcdefghijklmnop leaked at 10.0.0.1"), { code: "ECONNRESET",
    cause: { code: "ENOTFOUND" } });
  logError("background", error, line => lines.push(line));
  assert.deepEqual(lines, ["[error] where=background name=TypeError code=ECONNRESET cause=ENOTFOUND"]);
  logError("x", "a plain string with a secret", line => lines.push(line));
  assert.equal(lines[1], "[error] where=x name=string");
});
