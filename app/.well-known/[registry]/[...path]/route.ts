import type { NextRequest } from "next/server";
import { SKILL_NAME, skillFile, skillIndex, skillNotFound } from "../../../../lib/agent-runbook";
import { env } from "../../../../lib/env";
import { countSkillDownload } from "../../../../lib/diagnostics/api-usage-route";

const MD = { "content-type": "text/markdown; charset=utf-8" };
const REGISTRIES = ["skills", "agent-skills"];

/**
 * Agent Skills discovery, so `npx skills add <base url>` can install the skill:
 * /.well-known/skills/index.json and /.well-known/skills/emuly-playbook/<file>.
 * agent-skills is the newer name of the same folder.
 */
export async function GET(_request: NextRequest, ctx: RouteContext<"/.well-known/[registry]/[...path]">) {
  const { registry, path } = await ctx.params;
  if (!REGISTRIES.includes(registry)) return new Response("Not found", { status: 404 });
  if (path.length === 1 && path[0] === "index.json") {
    countSkillDownload();
    return Response.json(skillIndex(env.baseUrl));
  }
  const doc = path[0] === SKILL_NAME ? skillFile(path.slice(1).join("/"), env.baseUrl) : null;
  if (!doc) return new Response(skillNotFound(env.baseUrl, registry), { status: 404, headers: MD });
  return new Response(doc, { headers: MD });
}
