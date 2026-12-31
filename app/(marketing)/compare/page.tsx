import type { Metadata } from "next";
import Link from "next/link";
import { Caveat } from "next/font/google";
import { GuideNav } from "@/components/marketing/guide-nav";
import { COMPARE_CHECKED, COMPARE_DESCRIPTION, COMPARE_FAQS, COMPARE_TITLE, ROWS, SOURCES_CHECKED, VERSUS, compareJsonLd } from "../../../lib/compare-content";
import { KeyFacts } from "@/components/marketing/key-facts";
import { FreeHoursChart } from "./free-hours-chart";
import { GuideCover } from "@/components/marketing/guide-cover";
import guide from "@/components/marketing/article-page.module.css";
import s from "./compare.module.css";

export const metadata: Metadata = {
  title: COMPARE_TITLE,
  description: COMPARE_DESCRIPTION,
  keywords: ["free Android emulator online", "Android emulator in the cloud free", "BrowserStack alternative free", "Appetize alternative", "Genymotion cloud alternative", "Revyl alternative", "Limrun alternative", "run Android in browser"],
  alternates: { canonical: "/compare", types: { "text/markdown": "/compare.md" } },
  openGraph: { type: "article", url: "/compare", title: COMPARE_TITLE, description: COMPARE_DESCRIPTION, siteName: "Emuly" },
  twitter: { card: "summary_large_image", title: COMPARE_TITLE, description: COMPARE_DESCRIPTION },
};

// The hand-written font for the charts, as in the blog canvases.
const hand = Caveat({ subsets: ["latin"], variable: "--font-hand", display: "swap" });

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const TOC = [
  ["short-answer", "The short answer"],
  ["one-unit", "Why everything here is in hours"],
  ["side-by-side", "Side by side"],
  ["which-one", "Which one should you pick?"],
  ["why-free", "Why Emuly is free"],
  ["faq", "Questions"],
] as const;

export default function ComparePage() {
  return <div className={`${guide.page} ${hand.variable}`}>
    <GuideNav />
    <main id="main-content" tabIndex={-1} className={s.article}>
      <header className={guide.hero}>
        <p className={guide.label}><time>{COMPARE_CHECKED}</time> · 6 min read</p>
        <h1>{COMPARE_TITLE}</h1>
        <KeyFacts />
        <GuideCover path="/compare" />
      </header>

      <nav className={guide.contents} aria-label="On this page">
        <div className={guide.label}>On this page</div>
        <ul>{TOC.map(([id, t]) => <li key={id}><a href={`#${id}`}>{t}</a></li>)}</ul>
      </nav>

      <article className={guide.body}>
        <h2 id="short-answer">The short answer</h2>
        <p>If you want to use an Android emulator in the cloud for free, and for more than a quick look, pick Emuly or Revyl. They are the only two among the tools compared that give a large amount of time again every month. All the others give a one-time trial or a few minutes.</p>
        <p>The chart shows the free hours of each service. Switch to <em>First year</em> to see what happens after the trials run out.</p>
        <FreeHoursChart />

        <h2 id="one-unit">Why everything here is in hours</h2>
        <p>Pricing pages mix units. One service says 1,200 minutes, another says 30 hours, and a third says a 3-minute session. Side by side, these numbers are hard to compare. So this page converts every free tier to hours.</p>
        <p>The second trap is time. A one-time trial and a monthly allowance can look the same on day one. After a year they are very different. Revyl&apos;s 20 hours a month become 240 hours. A one-time trial stays the same size.</p>

        <h2 id="side-by-side">Side by side</h2>
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead><tr><th scope="col">Service</th><th scope="col">Free time</th><th scope="col">Monthly</th><th scope="col">Limit</th><th scope="col">Agent API</th></tr></thead>
            <tbody>
              {ROWS.map(r => <tr key={r.name} className={r.name === "Emuly" ? s.us : undefined}>
                <th scope="row">{r.source ? <a href={r.source} rel="noopener" target="_blank">{r.name}</a> : r.name}{r.vs && <> · <Link href={r.vs}>vs Emuly</Link></>}</th><td data-label="Free time"><span>{r.free}</span></td><td data-label="Monthly"><span>{r.repeats ? "Yes" : "No"}</span></td><td data-label="Limit"><span>{r.limit}</span></td><td data-label="Agent API"><span>{r.agent ? "Yes" : "No"}</span></td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <p className={s.note}>Checked {COMPARE_CHECKED}, from each service&apos;s own pricing or help page. A linked name opens that page. The linked rows were checked {SOURCES_CHECKED}. Free tiers change, so check them before you decide.</p>

        <h2 id="which-one">Which one should you pick?</h2>
        <p>Emuly is not the best choice for every job. It runs Android emulators, not real phones. Its <Link href="/ios-simulator-online">iPhone simulator</Link> is a beta that cannot install apps yet. Here is an honest look at each main option.</p>
        <div className={s.picks}>
          <div className={s.pickHead} aria-hidden="true"><span>Service</span><span>Where it is better</span><span>Where Emuly is better</span></div>
          {VERSUS.map(v => <section key={v.name} className={s.pick} aria-labelledby={slug(`vs ${v.name}`)}>
            <div>
              <h3 id={slug(`vs ${v.name}`)}>{v.name}</h3>
              <p className={s.tier}>{v.them}</p>
            </div>
            <p><span className={s.mobileLabel}>{v.name} is better at: </span>{v.theyWin}</p>
            <p><span className={s.mobileLabel}>Emuly is better at: </span>{v.emulyWins}</p>
          </section>)}
        </div>

        <h2 id="why-free">Why Emuly is free</h2>
        <p>Emuly does not host the phone. The emulator runs in a GitHub Codespace on your own account. GitHub includes <Link href="/pricing">Codespaces hours</Link> in every plan: about 30 hours a month on GitHub Free and about 45 hours on GitHub Pro, on a 4-core machine.</p>
        <p>Emuly only starts the codespace and streams the screen to your browser. Emuly never bills you. If you use up the hours, GitHub stops the codespace until next month. The code is open source under the MIT license.</p>


        <h2 id="faq">Questions</h2>
        {COMPARE_FAQS.map(f => <section key={f.q}><h3>{f.q}</h3><p>{f.a}</p></section>)}

        <p>Need a certain version? See the <Link href="/android-emulator">Android emulator for each version from 11 to 17</Link>, or <Link href="/test-app-on-different-android-versions">let your agent test several versions</Link>.</p>
        <p>More comparisons: <Link href="/alternatives">All alternatives</Link>, <Link href="/vs">all Emuly vs pages</Link>, <Link href="/alternatives/genymotion-cloud">Genymotion Cloud alternatives</Link>, <Link href="/vs/genymotion-cloud">Emuly vs Genymotion Cloud</Link>, <Link href="/alternatives/appetize">Appetize alternatives</Link>, <Link href="/vs/appetize">Emuly vs Appetize</Link>, <Link href="/alternatives/browserstack">BrowserStack alternatives</Link> and <Link href="/vs/browserstack">Emuly vs BrowserStack</Link>.</p>

        <p className={s.end}>Want to try it? <Link href="/">Start a free phone</Link>. It takes one prompt and a GitHub sign-in.</p>
      </article>
    </main>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(compareJsonLd()).replace(/</g, "\\u003c") }} />
  </div>;
}
