import { ArticlePage, articleMetadata } from "@/components/marketing/article-page";
import { CLAUDE_DUET } from "../../../lib/articles/claude-duet";

export const metadata = articleMetadata(CLAUDE_DUET);

export default function Page() {
  return <ArticlePage article={CLAUDE_DUET} />;
}
