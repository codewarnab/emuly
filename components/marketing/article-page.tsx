import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { GuideNav } from "@/components/marketing/guide-nav";
import { KeyFacts } from "./key-facts";
import { CodeBlock } from "./code-block";
import { AUTHOR, articleJsonLd, formatDate, type Article, type Block } from "../../lib/articles/article";
import s from "../../app/(marketing)/compare/compare.module.css";
import { GuideCover } from "./guide-cover";
import guide from "./article-page.module.css";

// A page that sets openGraph loses the image of app/opengraph-image.png, so each guide names it.
const CARD = { url: "/opengraph-image.png", width: 1200, height: 630, alt: "Emuly: a free Android emulator in the cloud" };

export function articleMetadata(a: Article): Metadata {
  return {
    title: a.title,
    description: a.description,
    keywords: a.keywords,
    alternates: { canonical: a.path, types: { "text/markdown": `${a.path}.md` } },
    openGraph: { type: "article", url: a.path, title: a.title, description: a.description, siteName: "Emuly", publishedTime: a.published, modifiedTime: a.updated, images: [CARD] },
    twitter: { card: "summary_large_image", title: a.title, description: a.description, images: [CARD] },
  };
}

/** Turns **bold**, `code` and [text](/path) into elements. Nothing else is parsed. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g).map((part, i) => {
    const bold = /^\*\*(.+)\*\*$/.exec(part);
    if (bold) return <strong key={i}>{bold[1]}</strong>;
    const code = /^`(.+)`$/.exec(part);
    if (code) return <code key={i}>{code[1]}</code>;
    const link = /^\[(.+)\]\((.+)\)$/.exec(part);
    if (link) return link[2].startsWith("/") ? <Link key={i} href={link[2]}>{link[1]}</Link> : <a key={i} href={link[2]} rel="noopener noreferrer" target="_blank">{link[1]}</a>;
    return part;
  });
}

function BlockView({ block }: { block: Block }) {
  if ("p" in block) return <p>{inline(block.p)}</p>;
  if ("note" in block) return <p className={s.callout}>{inline(block.note)}</p>;
  // The facts line is in the header. The .md copy keeps the full list here.
  if ("facts" in block) return null;
  if ("shots" in block) return <div className={block.wide ? guide.wide : guide.shots}>{block.shots.map(x => {
    const picture = <><img src={x.src} alt={x.alt} width={x.width} height={x.height} loading="lazy" /><figcaption>{x.caption}</figcaption></>;
    return <figure key={x.src}>{x.href ? <Link href={x.href}>{picture}</Link> : picture}</figure>;
  })}</div>;
  if ("code" in block) return <CodeBlock code={block.code} title={block.title} plain={block.language === "text"} />;
  if ("steps" in block) return <ol>{block.steps.map((x, i) => <li key={i}>{inline(x)}</li>)}</ol>;
  if ("list" in block) return <ul>{block.list.map(([k, v]) => <li key={k}><strong>{k}:</strong> {inline(v)}</li>)}</ul>;
  const { head, rows, us, checked } = block.table;
  return <div className={s.tableWrap}>
    <table className={s.table}>
      <thead><tr>{head.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rows.map(r => <tr key={r[0]} className={r[0] === us ? s.us : undefined}>
        <th scope="row">{inline(r[0])}</th>{r.slice(1).map((c, i) => <td key={i} data-label={head[i + 1]} className={i === r.length - 2 ? s.wrapCell : undefined}><span>{inline(c)}</span></td>)}
      </tr>)}</tbody>
    </table>
    {checked && <p className={s.note}>Checked <time dateTime={checked}>{formatDate(checked)}</time> on each service&apos;s own page.</p>}
  </div>;
}

export function ArticlePage({ article: a, cover }: { article: Article; cover?: string }) {
  return <div className={`${s.root} ${guide.page}`}>
    <GuideNav />
    <main id="main-content" tabIndex={-1} className={s.article}>
      <header className={guide.hero}>
        <div className={guide.label}>{a.path.startsWith("/vs") || a.path.startsWith("/alternatives") ? "Comparisons" : "Emuly guides"}</div>
        <h1>{a.title}</h1>
        <p className={guide.intro}>{inline(a.answer)}</p>
        <p className={`${s.byline} ${guide.meta}`}>
          <img src={AUTHOR.image} alt="" width={28} height={28} loading="lazy" />
          <span>By <a href={AUTHOR.url} rel="author noopener" target="_blank">{AUTHOR.name}</a></span>
          <span>Updated <time dateTime={a.updated}>{formatDate(a.updated)}</time></span>
          <span>{a.readMin} min read</span>
        </p>
        {a.tested && <p className={s.tested}>Tested on {formatDate(a.updated)}, {a.tested}.</p>}
        {cover ? <img className={guide.cover} src={cover} alt="" width={360} height={280} /> : <GuideCover path={a.path} />}
      </header>
      <nav className={guide.contents} aria-label="On this page">
        <div className={guide.label}>On this page</div>
        <ul>
          {a.sections.map(x => <li key={x.id}><a href={`#${x.id}`}>{x.title}</a></li>)}
          {a.notFor && <li><a href="#not-for">Pick something else if</a></li>}
          {a.faq && <li><a href="#faq">FAQ</a></li>}
          <li><a href="#related">Related guides</a></li>
        </ul>
      </nav>
      <article className={guide.body}>
        {a.sections.map((x, i) => <section key={x.id} aria-labelledby={x.id}>
          <h2 id={x.id}>{x.title}</h2>
          {x.blocks.map((b, j) => <BlockView key={j} block={b} />)}
          {i === 0 && a.sections.length > 2 && <p className={s.midCta}><strong>Try it in your browser</strong> <Link href="/">Start a free phone →</Link></p>}
        </section>)}
        {a.notFor && <section aria-labelledby="not-for">
          <h2 id="not-for">Pick something else if</h2>
          <ul>{a.notFor.map(([k, v]) => <li key={k}><strong>{k}:</strong> {inline(v)}</li>)}</ul>
        </section>}
        {a.faq && <section aria-labelledby="faq">
          <h2 id="faq">FAQ</h2>
          <dl>{a.faq.map(([q, x]) => <div key={q}><dt><strong>{q}</strong></dt><dd>{inline(x)}</dd></div>)}</dl>
        </section>}
        <aside className={guide.related} aria-label="Related guides">
          <h2 id="related">Related guides</h2>
          <ul>{a.related.map(r => <li key={r.href}><Link href={r.href}>{r.title}</Link></li>)}</ul>
        </aside>
        <aside className={s.author} aria-label="About the author">
          <img src={AUTHOR.image} alt="" width={48} height={48} loading="lazy" />
          <div>
            <p><a href={AUTHOR.url} rel="author noopener" target="_blank">{AUTHOR.name}</a></p>
            <p>{AUTHOR.bio}</p>
            <p className={s.dates}>Published <time dateTime={a.published}>{formatDate(a.published)}</time> · Updated <time dateTime={a.updated}>{formatDate(a.updated)}</time></p>
          </div>
        </aside>
        <div className={s.end}>
          <p>Want to try it? <Link href="/">Start a free phone</Link>. It takes one prompt and a GitHub sign-in.</p>
          <KeyFacts />
        </div>
      </article>
    </main>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(articleJsonLd(a)).replace(/</g, "\\u003c") }} />
  </div>;
}
