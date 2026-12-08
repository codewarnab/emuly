import { agentStreamApi } from "../../../../../lib/api";
import { withApiUsage } from "@/lib/diagnostics/api-usage-route";

type Context = { params: Promise<{ id: string }> };

/**
 * A WebSocket URL for the phone's live H.264 feed, for agents. See lib/phone/agent-stream-api.ts
 * and content/skills/emuly-playbook/references/tasks/live-feed.md.
 */
async function handlePOST(request: Request, context: Context) {
  const { id } = await context.params;
  return agentStreamApi().ticket(request, id);
}

// Each call is counted anonymously (docs/diagnostics-overhaul-plan.md, Part 3).
export const POST = withApiUsage(handlePOST);
