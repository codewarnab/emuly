import { test } from "node:test";
import assert from "node:assert/strict";
import { lastLogin } from "./last-login.ts";

test("lastLogin keeps a GitHub username and drops anything else", () => {
  for (const value of ["codewarnab", "a-b-1"]) assert.equal(lastLogin(value), value);
  for (const value of [undefined, null, "", "-a", "a-", "a--b", "a b", "<script>", "a".repeat(40)]) {
    assert.equal(lastLogin(value), null, String(value));
  }
});
