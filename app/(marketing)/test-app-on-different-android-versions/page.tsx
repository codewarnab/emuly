import { ArticlePage, articleMetadata } from "@/components/marketing/article-page";
import { MULTI_VERSION } from "../../../lib/articles/android-versions";

export const metadata = articleMetadata(MULTI_VERSION);

export default function Page() {
  return <ArticlePage article={MULTI_VERSION} />;
}
