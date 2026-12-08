import { getUser } from "../../../../../lib/auth/auth";
import { relayOptions } from "../../../../../lib/phone/agent-stream-api";
import { relayStream } from "../../../../../lib/phone/stream-relay";

/**
 * The agent's live feed through Vercel, for networks that block the direct port. POST stream-ticket
 * returns this URL with `relay: true`. Agent keys only, as a Bearer header on the upgrade: a browser
 * cannot set that header, so a page on another site cannot open this socket with the user's cookie.
 */
export const maxDuration = 300;
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const identity = await getUser();
  if (!identity || identity.authKind !== "agent") return new Response(null, { status: 401 });
  const { quality, control } = relayOptions(new URL(request.url).searchParams);
  return relayStream({ userId: identity.id, id, query: new URLSearchParams({ quality, ...(control ? {} : { control: "0" }) }) });
}
