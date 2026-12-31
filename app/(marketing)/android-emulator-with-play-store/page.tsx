import { ArticlePage, articleMetadata } from "@/components/marketing/article-page";
import { PLAY_STORE } from "../../../lib/articles/android-versions";

export const metadata = articleMetadata(PLAY_STORE);

export default function Page() {
  return <ArticlePage article={PLAY_STORE} />;
}
