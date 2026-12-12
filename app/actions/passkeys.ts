"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { getSession } from "../../lib/auth/session";
import { asyncDb } from "../../lib/data/async-db";
import { cookieName, cookieOptions } from "../../lib/auth/auth-cookies";
import { deletePasskey } from "../../lib/auth/passkeys.ts";

/** Only a browser session may remove a passkey, and only its own. The next sign-in with it fails at once. */
export async function removePasskey(credentialId: unknown) {
  const session = await getSession();
  if (!session || session.id === "self-host" || typeof credentialId !== "string") {
    return { ok: false, message: "Sign in again, then remove the passkey." };
  }
  const removed = await deletePasskey(asyncDb(), session.userId, credentialId);
  revalidatePath("/app/settings/passkeys");
  return removed ? { ok: true } : { ok: false, message: "This passkey is already removed." };
}

/** "Not now" or a saved passkey: the card does not show again until the next GitHub sign-in. */
export async function dismissPasskeyOffer() {
  (await cookies()).set(cookieName("passkey_offer"), "", cookieOptions(0));
}
