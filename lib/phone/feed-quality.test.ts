import test from "node:test";
import assert from "node:assert/strict";
import { browserFeedQuery } from "./feed-quality.ts";

test("the browser relay asks the runner for audio only with sound=1", () => {
  const query = (text: string) => browserFeedQuery(new URLSearchParams(text)).toString();
  assert.equal(query("quality=saver"), "quality=saver");
  assert.equal(query("quality=auto&sound=1"), "quality=auto&audio=1");
  assert.equal(query("quality=auto&audio=1"), "quality=auto", "a page from before the change asks always, also with the speaker off");
  assert.equal(query("quality=bad&control=0"), "quality=auto");
});
