import { agentPhoneApi } from "../../../../../lib/api";
import { withApiUsage } from "@/lib/diagnostics/api-usage-route";

type Context = { params: Promise<{ id: string }> };

export const POST = withApiUsage(async (request: Request, context: Context) =>
  agentPhoneApi().input(request, (await context.params).id));
