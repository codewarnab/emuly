import { connection } from "next/server";
import { env } from "../../lib/env";
import { SELF_HOST } from "../../lib/selfhost";
import { articleMarkdown } from "../../lib/articles/article";
import { MULTI_VERSION } from "../../lib/articles/android-versions";

/** The guide as Markdown, for AI agents. */
export async function GET() {
  if (SELF_HOST) await connection();
  return new Response(articleMarkdown(MULTI_VERSION, env.baseUrl), { headers: { "cache-control": "public, s-maxage=3600", "content-type": "text/markdown; charset=utf-8", vary: "Accept", link: `<${env.baseUrl.replace(/\/$/, "")}/test-app-on-different-android-versions>; rel="canonical"` } });
}
