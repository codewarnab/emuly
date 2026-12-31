import { connection } from "next/server";
import { env } from "../../lib/env";
import { SELF_HOST } from "../../lib/selfhost";
import { articleMarkdown } from "../../lib/articles/article";
import { CLAUDE_DUET } from "../../lib/articles/claude-duet";

/** The guide as Markdown, for AI agents. */
export async function GET() {
  if (SELF_HOST) await connection();
  return new Response(articleMarkdown(CLAUDE_DUET, env.baseUrl), { headers: { "cache-control": "public, s-maxage=3600", "content-type": "text/markdown; charset=utf-8", vary: "Accept", link: `<${env.baseUrl.replace(/\/$/, "")}/claude-duet-android-emulator>; rel="canonical"` } });
}
