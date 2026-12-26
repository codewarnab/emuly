import { errorResponse, NO_STORE } from "../../../lib/http";
import { asyncDb } from "../../../lib/data/async-db";
import { SELF_HOST } from "../../../lib/selfhost";
import { getUser } from "../../../lib/auth/auth";
import { crossOrigin } from "../../../lib/auth/origin";
import { parseFeedback, saveFeedback } from "../../../lib/feedback/feedback";
import { withApiUsage } from "@/lib/diagnostics/api-usage-route";

/** An agent or the user sends a bug report or an idea. It is saved privately in Emuly's database. */
async function handlePOST(request: Request) {
  const headers = { "Cache-Control": NO_STORE };
  const identity = await getUser();
  if (!identity) return Response.json({ error: "unauthorized" }, { status: 401, headers });
  if (crossOrigin(request, identity.authKind)) return Response.json({ error: "forbidden" }, { status: 403, headers });
  // A self-hosted database is the user's own, so the Emuly team would never see the report.
  if (SELF_HOST) return Response.json({ error: "feedback_off",
    message: "This Emuly server does not take feedback. File an issue: https://github.com/codewarnab/emuly/issues/new" },
    { status: 503, headers });
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return Response.json({ error: "invalid_input", message: "Expected JSON." }, { status: 415, headers });
  const text = await request.text();
  if (text.length > 16 * 1024) return Response.json({ error: "invalid_input", message: "Request too large." }, { status: 413, headers });
  let input;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
    input = parseFeedback(value as Record<string, unknown>);
  } catch (error) {
    return Response.json({ error: "invalid_input", message: (error as Error).message,
      ...((error as { field?: string }).field ? { field: (error as { field?: string }).field } : {}) }, { status: 400, headers });
  }
  try {
    const key = request.headers.get("idempotency-key")?.slice(0, 200) || undefined;
    const saved = await saveFeedback(asyncDb(), identity.id, input, { idempotencyKey: key });
    return Response.json({ sent: true, id: saved.id }, { status: 201, headers });
  } catch (error) {
    return errorResponse(error, identity.login, "The feedback could not be saved. Try again later.");
  }
}

// Each call is counted anonymously (docs/diagnostics-overhaul-plan.md, Part 3).
export const POST = withApiUsage(handlePOST);
