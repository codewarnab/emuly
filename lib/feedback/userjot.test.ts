import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { signIdentity, userJotConfig } from "./userjot.ts";

const user = { id: 7, login: "octo", name: "Ada Lovelace", avatarUrl: "https://avatars.example/7" };
const config = { projectId: "proj_1", secret: "s3cret" };

test("no project id turns UserJot off", () => {
  assert.equal(userJotConfig({}), null);
  assert.equal(userJotConfig({ EMULY_USERJOT_PROJECT_ID: "p", EMULY_USERJOT_SECRET: " " })?.secret, undefined);
});

test("the identity token is a valid HS256 JWT with the claims UserJot needs", () => {
  const token = signIdentity(user, config, 1_700_000_000_000)!;
  const [head, body, sig] = token.split(".");
  assert.equal(sig, createHmac("sha256", "s3cret").update(`${head}.${body}`).digest("base64url"));
  const claims = JSON.parse(Buffer.from(body, "base64url").toString());
  assert.deepEqual({ sub: claims.sub, iss: claims.iss, aud: claims.aud, life: claims.exp - claims.iat },
    { sub: "emuly-7", iss: "proj_1", aud: "userjot", life: 3600 });
  assert.equal(claims.firstName, "Ada");
  assert.equal(signIdentity(user, { projectId: "p" }), null);
});
