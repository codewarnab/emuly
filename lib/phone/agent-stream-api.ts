import "server-only";
import { json, readJsonObject } from "../http.ts";
import { AGENT_FEED_MAX_MS, AGENT_TICKET_TTL_MS } from "../../phone/runner/direct-ticket.mjs";
import { readAgentNote } from "./agent-note.ts";
import { phoneNotReady } from "./phone-not-ready.ts";
import { runnerUpdateMessage } from "./phone-response.ts";
import type { PhoneFacts } from "./phone-stage.ts";
import type { AgentTicketInput } from "./direct-ticket.ts";

/**
 * The live feed for agents (docs/live-feed-plan.md, option A; protocol in content/skills/emuly-playbook/references/tasks/live-feed.md).
 *
 * POST /v1/phones/{id}/stream-ticket gives the agent a WebSocket URL for the phone's H.264 feed:
 * - direct: `wss://<codespace>-8791.app.github.dev/agent?ticket=…`. No Vercel hop. The one-time
 *   ticket opens it within 30 s; the socket then lives up to 30 min.
 * - relay: `wss://<emuly>/v1/phones/{id}/stream`, when the direct port is off or not public in time.
 *   The agent sends its key as a Bearer header on the upgrade. Vercel ends it after RELAY_MAX_S.
 */
export const AGENT_QUALITIES = ["bot", "saver", "auto"] as const;
export type AgentQuality = typeof AGENT_QUALITIES[number];
/** The relay route closes each socket before Vercel's 300 s function limit. */
export const RELAY_MAX_S = 280;
export const STREAM_PROTOCOL = 1;
const FIELDS = { keys: ["quality", "control"] } as const;

type Identity = { id: number; login?: string; authKind?: "session" | "agent"; agentKeyId?: number };
type StoredPhone = PhoneFacts & { id: string; codespace_name?: string | null; android_started_at?: string | null };
type AgentCall = { userId: number; phoneId: string; agentKeyId: number; label: string; command: string; note: string | null };

export function createAgentStreamApi({ user, phone, capabilities, direct, baseUrl, action }: {
  user: () => Promise<Identity | null>;
  phone: (userId: number, id: string) => Promise<StoredPhone | undefined>;
  /** The runner's capabilities: a cached /health (runner-capabilities.ts). */
  capabilities: { get(userId: number, id: string): Promise<string[]>; forget(userId: number, id: string): void };
  /** The direct URL with a ticket, or undefined when the agent must use the relay. */
  direct: (input: AgentTicketInput & { boot?: string | null }) => Promise<{ url: string } | undefined>;
  baseUrl: () => string;
  /** The activity row. Agent keys only. */
  action?: (call: AgentCall) => void | Promise<void>;
}) {
  return {
    /** POST stream-ticket. Body (optional): { quality?: "bot" | "saver" | "auto", control?: boolean }. */
    async ticket(request: Request, id: string) {
      const identity = await user();
      if (!identity) return json({ error: "unauthorized" }, 401);
      // Agent keys only. The relay URL accepts only a Bearer key (a cookie WebSocket would be open to
      // other sites), so a session would get a URL it cannot open. The phone page has its own feed route.
      if (identity.authKind !== "agent") {
        return json({ error: "forbidden", message: "The live feed needs an agent key as a Bearer header. The phone page in the browser has its own live view." }, 403);
      }
      const options = await readOptions(request);
      if (options instanceof Response) return options;
      const stored = await phone(identity.id, id);
      if (!stored) return json({ error: "not_found", message: "Phone not found." }, 404);
      if (stored.state !== "running" || stored.android_state !== "ready" || !stored.codespace_name) {
        const { body, headers } = phoneNotReady(id, stored);
        return json(body, 409, headers);
      }
      if (!await hasAgentStream(identity.id, id)) {
        return json({ error: "runner_update_required", message: runnerUpdateMessage(id, "The live feed") }, 503);
      }
      const feed = await direct({ codespaceName: stored.codespace_name, phoneId: id, userId: identity.id,
        keyId: identity.agentKeyId ?? 0, quality: options.quality, control: options.control, boot: stored.android_started_at });
      await record(identity, id, feed ? "direct" : "relay", options, request);
      const common = { quality: options.quality, control: options.control, protocol: STREAM_PROTOCOL };
      if (feed) return json({ url: feed.url, relay: false, expires_in: AGENT_TICKET_TTL_MS / 1000, max_seconds: AGENT_FEED_MAX_MS / 1000, ...common });
      return json({ url: relayUrl(baseUrl(), id, options), relay: true, auth: "bearer", max_seconds: RELAY_MAX_S, ...common });
    },
  };

  /**
   * The cache may hold the answer from before a runner update (POST apps/update), for up to 5 min.
   * So a missing capability asks the runner once more. Only old runners pay that second call.
   */
  async function hasAgentStream(userId: number, id: string) {
    if ((await capabilities.get(userId, id)).includes("agentStream")) return true;
    capabilities.forget(userId, id);
    return (await capabilities.get(userId, id)).includes("agentStream");
  }

  async function record(identity: Identity, id: string, path: "direct" | "relay", options: FeedOptions, request: Request) {
    if (identity.agentKeyId === undefined) return;
    try {
      await action?.({ userId: identity.id, phoneId: id, agentKeyId: identity.agentKeyId,
        label: `Opened the live feed (${path}${options.control ? "" : ", read-only"})`,
        command: `POST stream-ticket quality=${options.quality}`, note: readAgentNote(request) });
    } catch {}
  }
}

type FeedOptions = { quality: AgentQuality; control: boolean };

/** The body is optional: no body (or no content type) means the defaults, bot quality with control. */
async function readOptions(request: Request): Promise<FeedOptions | Response> {
  const hasBody = request.headers.get("content-type") !== null || (request.headers.get("content-length") ?? "0") !== "0";
  if (!hasBody) return { quality: "bot", control: true };
  const body = await readJsonObject(request, FIELDS);
  if (body.response) return body.response;
  const { quality = "bot", control = true } = body.value;
  if (typeof quality !== "string" || !(AGENT_QUALITIES as readonly string[]).includes(quality)) {
    return json({ error: "invalid_input", message: `quality must be one of: ${AGENT_QUALITIES.join(", ")}.`, field: "quality", allowed: AGENT_QUALITIES }, 400);
  }
  if (typeof control !== "boolean") return json({ error: "invalid_input", message: "control must be true or false.", field: "control" }, 400);
  return { quality: quality as AgentQuality, control };
}

/** The relay feed URL on this Emuly server: same host, ws(s) scheme. */
export function relayUrl(base: string, id: string, { quality, control }: FeedOptions) {
  const url = new URL(`/v1/phones/${encodeURIComponent(id)}/stream`, base);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  url.searchParams.set("quality", quality);
  if (!control) url.searchParams.set("control", "0");
  return url.toString();
}

/** Pure: the relay query, checked. Unknown values fall back to the defaults the ticket route uses. */
export function relayOptions(query: URLSearchParams): FeedOptions {
  const quality = query.get("quality") ?? "bot";
  return { quality: (AGENT_QUALITIES as readonly string[]).includes(quality) ? quality as AgentQuality : "bot", control: query.get("control") !== "0" };
}

/** Pure: the query for the runner's private /stream, from the client's relay query. */
export function runnerFeedQuery(query: URLSearchParams): URLSearchParams {
  const { quality, control } = relayOptions(query);
  return new URLSearchParams({ quality, ...(control ? {} : { control: "0" }) });
}
