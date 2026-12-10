import { test } from "node:test";
import assert from "node:assert/strict";
import { githubApi, githubFetch } from "./github.ts";

function recordingFetch() {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response("{}");
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

test("githubFetch sends the token only to GitHub hosts over https", () => {
  const { calls, fetcher } = recordingFetch();
  for (const url of [
    "http://api.github.com/user",
    "https://evil.example/user",
    "https://api.github.com.evil.example/user",
    "https://api.github.com:8443/user",
    "https://raw.githubusercontent.com/x",
    "file:///etc/passwd",
  ]) {
    assert.throws(() => githubFetch(url, { headers: { Authorization: "Bearer secret" } }, fetcher), /Invalid GitHub URL/, url);
  }
  assert.equal(calls.length, 0, "a refused URL never reaches fetch");
  void githubFetch("https://api.github.com/user", {}, fetcher);
  void githubFetch("https://github.com/login/oauth/access_token", {}, fetcher);
  assert.equal(calls.length, 2);
});

test("githubFetch refuses redirects, skips the cache and stops after a timeout", () => {
  const { calls, fetcher } = recordingFetch();
  const caller = new AbortController();
  void githubApi("token", "/user", { signal: caller.signal }, fetcher);
  const { init } = calls[0]!;
  assert.equal(init.redirect, "error");
  assert.equal(init.cache, "no-store");
  assert.equal((init.headers as Record<string, string>).Authorization, "Bearer token");
  assert.equal(init.signal?.aborted, false);
  caller.abort();
  assert.equal(init.signal?.aborted, true, "the caller can still cancel");
  void githubFetch("https://api.github.com/user", {}, fetcher);
  assert.ok(calls[1]!.init.signal, "a call without a signal still has the 15 s timeout");
});
