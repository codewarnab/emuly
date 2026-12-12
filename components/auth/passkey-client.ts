"use client";
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";

export { browserSupportsWebAuthn };

async function post(step: string, body?: unknown) {
  const response = await fetch(`/auth/passkey/${step}`, { method: "POST", cache: "no-store",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const result = await response.json().catch(() => ({ error: "failed" }));
  if (!response.ok) throw new PasskeyError(typeof result.error === "string" ? result.error : "failed");
  return result;
}

export class PasskeyError extends Error {
  constructor(readonly code: string) { super(code); }
}

/** The user closed the dialog or another request took its place. Show nothing. */
export function cancelled(error: unknown) {
  return error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError"
    || ("code" in error && error.code === "ERROR_CEREMONY_ABORTED"));
}

export async function addPasskey() {
  const optionsJSON = await post("register-options");
  const response = await startRegistration({ optionsJSON });
  await post("register-verify", { response });
}

export async function signInWithPasskey(next: string | null): Promise<string> {
  const optionsJSON = await post("login-options");
  let response;
  try {
    response = await startAuthentication({ optionsJSON });
  } catch (error) {
    // The browser asked for the one remembered passkey and found nothing usable. NotAllowedError means
    // both "not on this device" and "user closed it", so ask once more for every passkey. The server
    // forgets the remembered ID. A second close is a real cancel.
    if (!optionsJSON.allowCredentials?.length || !cancelled(error)) throw error;
    response = await startAuthentication({ optionsJSON: await post("login-options", { any: true }) });
  }
  try {
    return (await post("login-verify", { response, next })).redirect;
  } catch (error) {
    if (error instanceof PasskeyError && error.code === "passkey_removed") void signalUnknown(response.id);
    throw error;
  }
}

/** Signal API (Chrome 132 and later): passkey managers hide or delete passkeys that Emuly no longer has.
    The RP ID is the page host (passkeyRelyingParty uses the host). Other browsers skip it. */
type Signals = {
  signalUnknownCredential?: (options: { rpId: string; credentialId: string }) => Promise<void>;
  signalAllAcceptedCredentials?: (options: { rpId: string; userId: string; allAcceptedCredentialIds: string[] }) => Promise<void>;
};
const signals = () => (typeof PublicKeyCredential === "undefined" ? {} : PublicKeyCredential) as Signals;

async function signalUnknown(credentialId: string) {
  await signals().signalUnknownCredential?.({ rpId: location.hostname, credentialId }).catch(() => undefined);
}

export async function signalAccepted(userHandle: string, accepted: string[]) {
  await signals().signalAllAcceptedCredentials?.({ rpId: location.hostname, userId: userHandle, allAcceptedCredentialIds: accepted })
    .catch(() => undefined);
}

/** Each message says what to do next. */
export function passkeyMessage(code: string) {
  switch (code) {
    case "passkey_expired": return "Your GitHub access expired. Continue with GitHub.";
    case "passkey_removed": return "This passkey no longer works. Continue with GitHub.";
    case "blocked": return "This account is blocked.";
    default: return "Passkey sign-in failed. Try again or continue with GitHub.";
  }
}

export function addPasskeyMessage(error: unknown) {
  const code = error instanceof PasskeyError ? error.code : error instanceof Error ? error.name : "";
  if (code === "InvalidStateError" || code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") {
    return "This device already has a passkey for Emuly.";
  }
  if (code === "signed_out") return "Your session ended. Sign in again, then add the passkey.";
  return "The passkey was not saved. Try again.";
}
