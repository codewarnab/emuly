import { getUser } from "../../../../../lib/auth/auth";
import { runnerFeedQuery } from "../../../../../lib/phone/agent-stream-api";
import { relayStream, RELAY_DEADLINE_MS } from "../../../../../lib/phone/stream-relay";

/**
 * The agent's live feed through Vercel, for networks that block the direct port. POST stream-ticket
 * returns this URL with `relay: true`. Agent keys only, as a Bearer header on the upgrade: a browser
 * cannot set that header, so a page on another site cannot open this socket with the user's cookie.
 * The Node server (bin/server.mjs) takes this path before Next: lib/phone/agent-feed-upgrade.ts.
 */
export const maxDuration = 300;
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const identity = await getUser();
  if (!identity || identity.authKind !== "agent") return new Response(null, { status: 401 });
  return relayStream({ userId: identity.id, id, query: runnerFeedQuery(new URL(request.url).searchParams), deadlineMs: RELAY_DEADLINE_MS });
}
