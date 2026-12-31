import type { Article } from "./article";

/** The /alternatives and /vs index pages. They list every guide under that path, so a new one shows up by itself. */
function hub(prefix: "/alternatives" | "/vs", guides: Article[], page: Pick<Article, "title" | "description" | "answer" | "keywords">): Article {
  const items = guides.filter(g => g.path.startsWith(`${prefix}/`));
  return {
    ...page,
    path: prefix,
    published: "2026-12-06",
    updated: items.map(g => g.updated ?? g.published).sort().at(-1) ?? "2026-12-06",
    readMin: 1,
    sections: [
      { id: "pages", title: "All pages", blocks: [
        { list: items.map(g => [g.title, `${g.description} [Read it](${g.path}).`] as [string, string]) },
        { facts: true },
      ] },
    ],
    related: [{ href: "/compare", title: "Free Android emulators online, compared" }, { href: "/pricing", title: "Emuly pricing: free" }],
  };
}

export const alternativesHub = (guides: Article[]) => hub("/alternatives", guides, {
  title: "Alternatives to Android cloud emulators and device clouds",
  description: "Free and paid alternatives to Genymotion Cloud, Appetize and BrowserStack, with prices, free time and when each one fits.",
  answer: "Each page below lists the free and paid alternatives to one service, with a price table. [Emuly](/) is the free option in each list: an Android 11 to 17 emulator in your own GitHub Codespace, with about 30 hours a month on GitHub Free.",
  keywords: ["Android emulator alternatives", "Genymotion Cloud alternatives", "Appetize alternatives", "BrowserStack alternatives", "free device cloud alternative"],
});

export const vsHub = (guides: Article[]) => hub("/vs", guides, {
  title: "Emuly vs other Android cloud emulators",
  description: "Emuly compared side by side with Genymotion Cloud, Appetize and BrowserStack: price, platforms, adb, agent access and limits.",
  answer: "Each page below compares [Emuly](/) with one service, side by side, and says when to pick each one. Emuly is free and runs Android only. The others are paid after a trial or a few free minutes, and some run iOS or real phones.",
  keywords: ["Emuly vs", "Emuly comparison", "Emuly vs Genymotion Cloud", "Emuly vs Appetize", "Emuly vs BrowserStack"],
});
