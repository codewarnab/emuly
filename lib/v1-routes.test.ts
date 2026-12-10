import { test } from "node:test";
import assert from "node:assert/strict";
import { unknownRouteBody, v1Refusal, V1_ROUTES } from "./v1-routes.ts";

test("a wrong path names the nearest real routes", () => {
  const near = (path: string) => unknownRouteBody("GET", path).near;
  assert.equal(near("/v1/phones/phone-a1b2/screenshoot")[0], "GET /v1/phones/{id}/screenshot");
  assert.equal(near("/v1/phone")[0].split(" ")[1], "/v1/phones");
  assert.ok(near("/v1/phones/phone-a1b2/adb/uplod").includes("POST /v1/phones/{id}/adb/upload"));
  const body = unknownRouteBody("POST", "/v1/nope");
  assert.equal(body.error, "not_found");
  assert.equal(body.routes, V1_ROUTES);
  assert.equal(body.index, "/v1");
});

test("v1Refusal answers JSON where Next would send HTML or an empty body, and nothing else", () => {
  const encoded = v1Refusal("GET", "/v1/phones/%ZZ")!;
  assert.equal(encoded.status, 400);
  assert.equal(encoded.body.error, "invalid_input");
  const method = v1Refusal("PATCH", "/v1/me")!;
  assert.equal(method.status, 405);
  assert.deepEqual(method.body.allowed, ["GET"]);
  assert.equal(method.headers?.Allow, "GET");
  assert.equal(method.body.index, "/v1", "a wrong method points to the index");
  assert.equal(v1Refusal("GET", "/v1/me"), null);
  assert.equal(v1Refusal("HEAD", "/v1/me"), null, "Next answers HEAD itself");
  assert.equal(v1Refusal("POST", "/v1/nowhere"), null, "an unknown path goes on to the JSON 404");
  // A wrong method gets the methods that V1_ROUTES lists, with ids and fixed choices matched.
  const allowed = (path: string) => (v1Refusal("PATCH", path)?.body as { allowed?: string[] } | undefined)?.allowed?.sort();
  assert.deepEqual(allowed("/v1/phones/phone-a"), ["DELETE", "GET"]);
  assert.deepEqual(allowed("/v1/phones/phone-a/recording/stop"), ["POST"]);
  assert.deepEqual(allowed("/v1/phones/phone-a/recording/notes"), ["GET"]);
  assert.equal(allowed("/v1/phones/phone-a/agent-device-proxy/x"), undefined, "a catch-all path is not refused");
});
