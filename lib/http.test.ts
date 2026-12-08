import test from "node:test";
import assert from "node:assert/strict";
import { apiError, errorResponse, InputError, inputReply, json, readJsonObject, requireString, unknownField, withField } from "./http.ts";
import { CREATE_FIELDS } from "./phone/phone-api.ts";
import { GitHubError } from "./github/github.ts";
import { RateLimitError } from "./data/rate-limit.ts";

const post = (body: string, type = "application/json") => new Request("https://emuly.dev/v1/x", { method: "POST", body, headers: { "Content-Type": type } });

test("json and apiError are private and use the one error shape", async () => {
  assert.equal(json({ a: 1 }).headers.get("cache-control"), "private, no-store");
  const error = apiError("not_found", "Phone not found.", 404, { "Retry-After": "5" });
  assert.equal(error.status, 404);
  assert.equal(error.headers.get("retry-after"), "5");
  assert.deepEqual(await error.json(), { error: "not_found", message: "Phone not found." });
});

test("errorResponse maps a GitHub refusal to 409 with the account", async () => {
  const response = errorResponse(new GitHubError("Your spending limit has been reached.", 403), "octo", "fallback");
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "github_refused", reason: "billing", needs_user: true, user_url: "https://github.com/settings/billing/usage", hint: "GitHub refused for billing: the Codespaces hours or spending limit ran out. Ask the user to raise the limit or wait for next month.", message: "Your spending limit has been reached.", github_login: "octo" });
});

test("errorResponse maps a rate limit to 429 with Retry-After", async () => {
  const response = errorResponse(new RateLimitError(7), null, "fallback");
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "7");
  assert.equal((await response.json()).error, "rate_limited");
});

test("errorResponse gives any other error the fallback message and 502", async () => {
  const response = errorResponse(new Error("secret detail"), null, "Try again.");
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "request_failed", message: "Try again." });
});

test("readJsonObject accepts only a JSON object body", async () => {
  assert.deepEqual((await readJsonObject(post('{"a":1}'))).value, { a: 1 });
  for (const [request, status] of [[post("{}", "text/plain"), 415], [post("{"), 400], [post("[]"), 400], [post("null"), 400]] as const) {
    const { response } = await readJsonObject(request);
    assert.equal(response?.status, status);
    const body = await response!.json();
    assert.equal(body.error, "invalid_input");
    assert.equal(typeof body.message, "string");
  }
});

test("an unknown body key is a 400 that names the key, and a refused key says why", async () => {
  assert.equal(unknownField({ idle_timeout_min: 30 }, CREATE_FIELDS), null);
  const bogus = unknownField({ bogus: 1 }, CREATE_FIELDS)!;
  assert.deepEqual(bogus.extra, { field: "bogus", allowed: ["idle_timeout_min", "device_preset", "play_store"] });
  const location = unknownField({ location: "WestEurope" }, CREATE_FIELDS)!;
  assert.equal(location.extra.field, "location");
  assert.match(location.message, /from your IP address/);
  const read = await readJsonObject(post(JSON.stringify({ location: "x" })), CREATE_FIELDS);
  assert.equal(read.response?.status, 400);
  assert.equal((await read.response!.json()).field, "location");
});

test("requireString and withField name the field; other errors pass through", async () => {
  assert.equal(requireString({ device_code: "abc" }, "device_code"), "abc");
  for (const value of [123, "", null]) {
    assert.throws(() => requireString({ device_code: value }, "device_code"), (error: InputError) => error.extra.field === "device_code");
  }
  class RunnerError extends Error {}
  assert.throws(() => withField("args", () => { throw new RunnerError("bad args"); }, RunnerError),
    (error: InputError) => error instanceof InputError && error.extra.field === "args" && error.message === "bad args");
  assert.throws(() => withField("args", () => { throw new TypeError("boom"); }, RunnerError), TypeError);
  const reply = inputReply(new InputError(413, "Too large.", { field: "files" }, "upload_too_large"));
  assert.equal(reply.status, 413);
  assert.deepEqual(await reply.json(), { error: "upload_too_large", message: "Too large.", field: "files" });
});
