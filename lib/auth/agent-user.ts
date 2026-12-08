import type { ClientVersions } from "../client-outdated.ts";
import { asyncDb } from "../data/async-db.ts";
import { SELF_HOST, selfHostUser } from "../selfhost.ts";
import { resolveUser, type User } from "./identity.ts";

/**
 * The user of an `Authorization: Bearer <agent key>` header, or null. Needs no Next request,
 * so the Node server's WebSocket upgrades (bin/server.mjs) use it as well as getUser.
 */
export async function agentUser(authorization: string | null, versions?: ClientVersions): Promise<User | null> {
  const agent = await resolveUser({ authorization, session: null, versions });
  if (agent || !SELF_HOST) return agent;
  // Self-host: a key from another Emuly server (often emuly.vercel.app) is not in this
  // database. The gh account is the only user here, so the call acts as that user. A browser
  // cannot send a Bearer header cross-site (no route allows CORS), so this opens no CSRF path.
  return { ...await selfHostUser(await asyncDb()), authKind: "agent" as const };
}
