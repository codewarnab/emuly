import { cookies } from "next/headers";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { env } from "../../../../lib/env";
import { SELF_HOST } from "../../../../lib/selfhost";
import { asyncDb } from "../../../../lib/data/async-db.ts";
import { createSession, getSession } from "../../../../lib/auth/session";
import { cookieName, cookieOptions } from "../../../../lib/auth/auth-cookies";
import { crossOrigin } from "../../../../lib/auth/origin";
import { safeNext } from "../../../../lib/auth/next-path";
import {
  CHALLENGE_MAX_AGE, PASSKEY_DEVICE_MAX_AGE, consumeChallenge, findPasskey, insertPasskey, passkeyIds, passkeyRelyingParty, passkeySignInBlock,
  recordPasskeyUse, storeChallenge,
} from "../../../../lib/auth/passkeys.ts";

type Params = { params: Promise<{ step: string }> };
type RelyingParty = { rpID: string; origin: string };

/** Four steps: register-options, register-verify, login-options, login-verify.
    Do not log the request, the challenge or the assertion. */
export async function POST(request: Request, { params }: Params) {
  const rp = passkeyRelyingParty(env.baseUrl, SELF_HOST);
  if (!rp) return reply({ error: "unavailable" }, 404);
  if (crossOrigin(request, "session", { requireOrigin: true })) return reply({ error: "forbidden" }, 403);
  const { step } = await params;
  try {
    if (step === "register-options") return await registerOptions(rp);
    if (step === "register-verify") return await registerVerify(rp, await request.json());
    if (step === "login-options") return await loginOptions(rp, (await cookies()).get(cookieName("passkey_device"))?.value);
    if (step === "login-verify") return await loginVerify(rp, await request.json());
    return reply({ error: "not_found" }, 404);
  } catch {
    return reply({ error: "failed" }, 400);
  }
}

async function registerOptions(rp: RelyingParty) {
  const session = await getSession();
  if (!session?.user) return reply({ error: "signed_out" }, 401);
  const database = asyncDb();
  const options = await generateRegistrationOptions({
    rpName: "Emuly", rpID: rp.rpID, userName: session.user.login, userDisplayName: session.user.name ?? session.user.login,
    // Stable per user, so a second registration on the same device replaces the first.
    userID: new TextEncoder().encode(`emuly:${session.userId}`),
    attestationType: "none",
    excludeCredentials: (await passkeyIds(database, session.userId))
      .map(key => ({ id: key.id, transports: key.transports as AuthenticatorTransport[] | undefined })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  await storeChallenge(database, options.challenge, "register", session.userId);
  await setChallenge(options.challenge);
  return reply(options);
}

async function registerVerify(rp: RelyingParty, body: { response?: RegistrationResponseJSON }) {
  const session = await getSession();
  if (!session) return reply({ error: "signed_out" }, 401);
  const database = asyncDb();
  const challenge = await takeChallenge();
  if (!body.response || !challenge || !(await consumeChallenge(database, challenge, "register", session.userId))) {
    return reply({ error: "challenge" }, 400);
  }
  const result = await verifyRegistrationResponse({ response: body.response, expectedChallenge: challenge,
    expectedOrigin: rp.origin, expectedRPID: rp.rpID, requireUserVerification: true });
  if (!result.verified) return reply({ error: "failed" }, 400);
  const { credential, aaguid } = result.registrationInfo;
  await insertPasskey(database, { id: credential.id, userId: session.userId, publicKey: credential.publicKey,
    signCount: credential.counter, transports: credential.transports, aaguid });
  await markDevice(credential.id);
  return reply({ ok: true });
}

async function loginOptions(rp: RelyingParty, device: string | undefined) {
  // A browser that signed in with a passkey asks for that one passkey, so a password manager extension
  // without it hands the request to the device (Windows Hello). Other browsers offer every passkey (discoverable).
  const known = device && device !== "1" && CREDENTIAL_ID.test(device) ? device : null;
  const options = {
    ...await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: "required",
      allowCredentials: known ? [{ id: known }] : undefined }),
    ...(known ? { hints: ["client-device"] } : {}),
  };
  await storeChallenge(asyncDb(), options.challenge, "login", null);
  await setChallenge(options.challenge);
  return reply(options);
}

async function loginVerify(rp: RelyingParty, body: { response?: AuthenticationResponseJSON; next?: unknown }) {
  const database = asyncDb();
  const challenge = await takeChallenge();
  if (!body.response || !challenge || !(await consumeChallenge(database, challenge, "login", null))) {
    return reply({ error: "challenge" }, 400);
  }
  const passkey = await findPasskey(database, body.response.id);
  if (!passkey) { await markDevice(null); return reply({ error: "passkey_removed" }, 400); }
  const result = await verifyAuthenticationResponse({ response: body.response, expectedChallenge: challenge,
    expectedOrigin: rp.origin, expectedRPID: rp.rpID, requireUserVerification: true,
    credential: { id: passkey.id, publicKey: passkey.publicKey, counter: passkey.signCount,
      transports: passkey.transports as AuthenticatorTransport[] | undefined } });
  if (!result.verified) return reply({ error: "failed" }, 400);
  // The signature is checked first, so a stranger cannot learn whether an account is blocked.
  const block = passkeySignInBlock(passkey);
  if (block) return reply({ error: block }, 403);
  await recordPasskeyUse(database, passkey.id, result.authenticationInfo.newCounter);
  await createSession(passkey.userId);
  await markDevice(passkey.id);
  return reply({ ok: true, redirect: safeNext(typeof body.next === "string" ? body.next : null) ?? "/app" });
}

async function setChallenge(challenge: string) {
  (await cookies()).set(cookieName("passkey"), challenge, cookieOptions(CHALLENGE_MAX_AGE));
}

/** Reads the challenge cookie and clears it, so each challenge is tried once. */
async function takeChallenge() {
  const store = await cookies();
  const value = store.get(cookieName("passkey"))?.value;
  store.set(cookieName("passkey"), "", cookieOptions(0));
  return value;
}

const CREDENTIAL_ID = /^[A-Za-z0-9_-]{16,1024}$/;

/** "This browser has an Emuly passkey" and its credential ID, so the next sign-in asks for that passkey.
    A credential ID is public (the browser sends it with each sign-in) and holds no secret. */
async function markDevice(credentialId: string | null) {
  (await cookies()).set(cookieName("passkey_device"), credentialId ?? "", cookieOptions(credentialId ? PASSKEY_DEVICE_MAX_AGE : 0));
}

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
