"use client";
import { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, startAuthentication, startRegistration } from "@simplewebauthn/browser";

export { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill };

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

/** autofill: the browser offers saved passkeys in the field with autocomplete="webauthn". */
export async function signInWithPasskey(next: string | null, autofill = false): Promise<string> {
  const optionsJSON = await post("login-options");
  const response = await startAuthentication({ optionsJSON, useBrowserAutofill: autofill });
  const result = await post("login-verify", { response, next });
  return result.redirect;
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
