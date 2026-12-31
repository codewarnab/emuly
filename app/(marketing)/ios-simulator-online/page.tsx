import { ArticlePage, articleMetadata } from "@/components/marketing/article-page";
import { IOS_ONLINE } from "../../../lib/articles/ios-simulator-online";

export const metadata = articleMetadata(IOS_ONLINE);

export default function Page() {
  return <ArticlePage article={IOS_ONLINE} />;
}
