/** A guide page made of plain data: the HTML page and its Markdown copy come from the same object,
    so what people read and what agents read never differ.
    Inline text can use **bold** and [links](/path). */

import { factsMarkdown, markdownHref } from "../site-content";

export type Block =
  | { p: string }
  | { list: [string, string][] }
  | { steps: string[] }
  | { table: { head: string[]; rows: string[][]; us?: string; /** ISO date the numbers were checked. Link each number to its source in the cell. */ checked?: string } }
  | { code: string; title?: string; language?: "text" }
  | { note: string }
  /** Screenshots. Phone screens sit in a row; `wide` shows one large picture. `href` links the picture to a guide. */
  | { shots: Shot[]; wide?: boolean }
  | { facts: true };

/** `alt` says what the picture shows. It is also the image text in the Markdown copy. */
export type Shot = { src: string; alt: string; caption: string; width: number; height: number; href?: string };

/** The person who writes and tests the guides. */
export const AUTHOR = {
  name: "codewarnab",
  url: "https://github.com/codewarnab",
  image: "https://github.com/codewarnab.png?size=96",
  bio: "Builds Emuly. Runs every step in these guides on a real codespace before publishing.",
};

/** "2026-11-29" to "29 Nov 2026". Fixed to UTC so the server and the browser agree. */
export const formatDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export type Section = { id: string; title: string; blocks: Block[] };

export type Article = {
  path: string;
  title: string;
  description: string;
  /** The first paragraph: the direct answer that people and agents read first. */
  answer: string;
  /** ISO date the guide first went live. */
  published: string;
  /** ISO date of the last real change. Shown on the page, used for the sitemap lastmod and the schema. */
  updated: string;
  /** What the author ran the steps on, for example "Android 16 on a 4-core codespace". Shown as "Tested on <date>, <this>". */
  tested?: string;
  readMin: number;
  keywords: string[];
  sections: Section[];
  related: { href: string; title: string }[];
  /** When Emuly is the wrong tool: [case, what to use instead]. Rendered as "Pick something else if". */
  notFor?: [string, string][];
  /** What the guide is about, for the schema, such as "Android 17". */
  about?: string[];
  /** The guides that an index page lists, for the ItemList schema. */
  items?: { href: string; title: string }[];
  /** Questions and answers. Rendered as a section and as FAQPage schema. */
  faq?: [string, string][];
};

const trim = (base: string) => base.replace(/\/$/, "");
// Internal links point to the .md copy, so an agent stays in Markdown.
const mdLinks = (text: string, b: string) => text.replace(/\]\((\/[^)]*)\)/g, (_, href: string) => `](${b}${markdownHref(href)})`);

function blockMarkdown(block: Block, b: string): string {
  if ("p" in block) return mdLinks(block.p, b);
  if ("note" in block) return `> ${mdLinks(block.note, b)}`;
  if ("list" in block) return block.list.map(([k, v]) => `- **${k}:** ${mdLinks(v, b)}`).join("\n");
  if ("steps" in block) return block.steps.map((s, i) => `${i + 1}. ${mdLinks(s, b)}`).join("\n");
  if ("code" in block) return "```" + (block.language ?? "sh") + "\n" + block.code + "\n```";
  if ("facts" in block) return factsMarkdown();
  if ("shots" in block) return block.shots.map(x => `![${x.alt}](${b}${x.src})\n${mdLinks(x.href ? `[${x.caption}](${x.href})` : x.caption, b)}`).join("\n\n");
  const { head, rows, checked } = block.table;
  return [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map(r => `| ${r.join(" | ")} |`)].join("\n")
    + (checked ? `\n\nChecked ${formatDate(checked)} on each service's own page.` : "");
}

export function articleMarkdown(a: Article, base: string) {
  const b = trim(base);
  return `# ${a.title}

${mdLinks(a.answer, b)}

By ${AUTHOR.name} (${AUTHOR.url}). Published ${formatDate(a.published)}. Updated ${formatDate(a.updated)}.${a.tested ? ` Tested on ${formatDate(a.updated)}, ${a.tested}.` : ""}

${a.sections.map(s => `## ${s.title}\n\n${s.blocks.map(x => blockMarkdown(x, b)).join("\n\n")}`).join("\n\n")}
${a.notFor ? `\n## Pick something else if\n\n${a.notFor.map(([k, v]) => `- **${k}:** ${mdLinks(v, b)}`).join("\n")}\n` : ""}${a.faq ? `\n## FAQ\n\n${a.faq.map(([q, x]) => `### ${q}\n\n${mdLinks(x, b)}`).join("\n\n")}\n` : ""}
## Related

${a.related.map(r => `- [${r.title}](${b}${r.href}.md)`).join("\n")}
- Start a free phone: ${b}
`;
}

/** The screenshots of a guide, for the schema and the sitemap. */
export const articleImages = (a: Article) => [...new Set(a.sections.flatMap(s => s.blocks.flatMap(x => "shots" in x ? x.shots.map(i => i.src) : [])))];

/** The page above a guide in the breadcrumb, for paths such as /android-emulator/android-17. */
const PARENTS: Record<string, string> = { "/android-emulator": "Android emulator online", "/alternatives": "Alternatives", "/vs": "Comparisons" };

export function articleJsonLd(a: Article, base = "https://emuly.xyz") {
  const b = trim(base);
  const parent = Object.keys(PARENTS).find(p => a.path.startsWith(`${p}/`));
  const crumbs = [["Emuly", b], ...(parent ? [[PARENTS[parent]!, `${b}${parent}`]] : []), [a.title, `${b}${a.path}`]];
  return [
    { "@context": "https://schema.org", "@type": "TechArticle", headline: a.title, description: a.description,
      url: `${b}${a.path}`, datePublished: a.published, dateModified: a.updated,
      author: { "@type": "Person", name: AUTHOR.name, url: AUTHOR.url, image: AUTHOR.image },
      publisher: { "@type": "Organization", name: "Emuly", url: b, logo: `${b}/icon.svg` },
      mainEntityOfPage: `${b}${a.path}`, inLanguage: "en", isAccessibleForFree: true,
      image: ["/opengraph-image.png", ...articleImages(a)].map(src => `${b}${src}`),
      ...(a.about ? { about: a.about.map(name => ({ "@type": "Thing", name })) } : {}) },
    { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: crumbs.map(([name, item], i) => (
      { "@type": "ListItem", position: i + 1, name, item })) },
    ...(a.items ? [{ "@context": "https://schema.org", "@type": "ItemList", name: a.title, itemListElement: a.items.map((x, i) => (
      { "@type": "ListItem", position: i + 1, name: x.title, url: `${b}${x.href}` })) }] : []),
    ...(a.faq ? [{ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: a.faq.map(([q, x]) => ({
      "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: x.replace(/\*\*|\[|\]\([^)]*\)/g, "") } })) }] : []),
  ];
}
