import { test } from "node:test";
import assert from "node:assert/strict";
import { openPhone } from "./open-phone.ts";

test("open_phone gives the full phone link, the one-line window commands and one tell_user text", () => {
  const open = openPhone("https://emuly.test/", "phone-copper-robin");
  assert.equal(open.browser_url, "https://emuly.test/app/phones/phone-copper-robin");
  assert.equal(open.window.unix, "curl -fsSL https://emuly.test/open/phone-copper-robin.sh | sh");
  assert.equal(open.window.windows, `powershell -ExecutionPolicy Bypass -c "irm https://emuly.test/open/phone-copper-robin.ps1 | iex"`);
  // tell_user comes first and holds both commands, native first, then the browser link.
  assert.equal(Object.keys(open)[0], "tell_user");
  const native = open.tell_user.indexOf(open.window.windows);
  assert.ok(native > 0 && open.tell_user.includes(open.window.unix));
  assert.ok(open.tell_user.indexOf(open.browser_url) > native);
});
