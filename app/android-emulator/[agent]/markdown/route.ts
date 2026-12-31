import { connection } from "next/server";
import { env } from "../../../../lib/env";
import { SELF_HOST } from "../../../../lib/selfhost";
import { articleMarkdown } from "../../../../lib/articles/article";
import { agentGuides } from "../../../../lib/articles/coding-agents";
import { versionGuides } from "../../../../lib/articles/android-versions";

/** /android-emulator/claude-code and /android-emulator/android-17 are both guides under one path. */
const guides = [...versionGuides, ...agentGuides];

export function generateStaticParams() {
  return guides.map(({ slug }) => ({ agent: slug }));
}

export async function GET(_request: Request, { params }: { params: Promise<{ agent: string }> }) {
  const { agent } = await params;
  const guide = guides.find(g => g.slug === agent);
  if (!guide) return new Response(null, { status: 404 });
  if (SELF_HOST) await connection();
  const base = env.baseUrl.replace(/\/$/, "");
  return new Response(articleMarkdown(guide.article, base), { headers: {
    "cache-control": "public, s-maxage=3600",
    "content-type": "text/markdown; charset=utf-8",
    vary: "Accept",
    link: `<${base}${guide.article.path}>; rel="canonical"`,
  } });
}
