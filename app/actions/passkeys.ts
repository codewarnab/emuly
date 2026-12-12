"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { getSession } from "../../lib/auth/session";
import { asyncDb } from "../../lib/data/async-db";
import { cookieName, cookieOptions } from "../../lib/auth/auth-cookies";
import { PASSKEY_DEVICE_MAX_AGE } from "../../lib/auth/passkeys.ts";
import { deletePasskey, passkeyIds } from "../../lib/auth/passkeys.ts";

/** Only a browser session may remove a passkey, and only its own. The next sign-in with it fails at once. */
export async function removePasskey(credentialId: unknown) {
  const session = await getSession();
  if (!session || session.id === "self-host" || typeof credentialId !== "string") {
    return { ok: false as const, message: "Sign in again, then remove the passkey." };
  }
  const database = asyncDb();
  const removed = await deletePasskey(database, session.userId, credentialId);
  // This browser no longer asks for the removed passkey on the login page. "1" keeps the passkey link
  // while the account has another passkey; with none left the link goes away.
  const store = await cookies();
  const remaining = (await passkeyIds(database, session.userId)).map(key => key.id);
  const device = store.get(cookieName("passkey_device"))?.value;
  if (device && (device === credentialId || remaining.length === 0)) {
    store.set(cookieName("passkey_device"), remaining.length ? "1" : "", cookieOptions(remaining.length ? PASSKEY_DEVICE_MAX_AGE : 0));
  }
  revalidatePath("/app/settings/passkeys");
  if (!removed) return { ok: false as const, message: "This passkey is already removed." };
  // The full list of this user's passkeys, for the Signal API. A partial list would hide good passkeys.
  return { ok: true as const, accepted: remaining, userHandle: Buffer.from(`emuly:${session.userId}`).toString("base64url") };
}

/** "Not now" or a saved passkey: the card does not show again until the next GitHub sign-in. */
export async function dismissPasskeyOffer() {
  (await cookies()).set(cookieName("passkey_offer"), "", cookieOptions(0));
}
