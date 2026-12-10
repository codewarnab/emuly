import test from "node:test";
import assert from "node:assert/strict";
import { redactSecrets } from "./redact.ts";

test("redactSecrets removes every token type and the extra secrets", () => {
  const text = [
    "ghp_aaaaaaaaaaaaaaaaaaaa", "gho_bbbbbbbbbbbb", "ghs_cccccccccccc", "ghu_dddddddddddd", "github_pat_11AAAAAAAA_bbbb",
    "url?token=abc&ticket=def", "secret=xyz", "cookies=c1", "Authorization: Bearer emuly_key_1", "my-runner-key",
  ].join("\n");
  const out = redactSecrets(text, ["my-runner-key", "", undefined]);
  for (const secret of ["aaaa", "bbbbbbbb", "cccc", "dddd", "11AAAAAAAA", "abc", "def", "xyz", "c1", "emuly_key_1", "my-runner-key"]) {
    assert.ok(!out.includes(secret), `${secret} in ${out}`);
  }
});
