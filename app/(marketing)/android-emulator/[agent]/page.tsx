import { notFound } from "next/navigation";
import { ArticlePage, articleMetadata } from "@/components/marketing/article-page";
import { agentGuides } from "../../../../lib/articles/coding-agents";
import { versionGuides } from "../../../../lib/articles/android-versions";

type Props = { params: Promise<{ agent: string }> };

/** /android-emulator/claude-code and /android-emulator/android-17 are both guides under one path. */
const guides = [...versionGuides, ...agentGuides];

export function generateStaticParams() {
  return guides.map(({ slug }) => ({ agent: slug }));
}

async function guide({ params }: Props) {
  const { agent } = await params;
  return guides.find(g => g.slug === agent)?.article ?? notFound();
}

export async function generateMetadata(props: Props) {
  return articleMetadata(await guide(props));
}

export default async function Page(props: Props) {
  return <ArticlePage article={await guide(props)} />;
}
