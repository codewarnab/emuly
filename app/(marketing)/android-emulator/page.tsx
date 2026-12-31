import { ArticlePage, articleMetadata } from "@/components/marketing/article-page";
import { ANDROID_EMULATOR } from "../../../lib/articles/android-versions";

export const metadata = articleMetadata(ANDROID_EMULATOR);

export default function Page() {
  return <ArticlePage article={ANDROID_EMULATOR} />;
}
