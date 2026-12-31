/** Public text for /compare and /compare.md. One source, so the page and the Markdown never differ.
    Competitor numbers come from their own pricing or help pages. Check them again before you change CHECKED. */

import { REPO_URL, factsMarkdown } from "./site-content";

export const COMPARE_CHECKED = "December 2026";
export const COMPARE_TITLE = "Free Android emulators online, compared";
export const COMPARE_DESCRIPTION =
  "How much free Android emulator time you get in the cloud from Emuly, Revyl, Ramus, Phonebox, Limrun, Appetize, BrowserStack, Genymotion Cloud, TestingBot and Browserling, with no install.";

/** minutes: free minutes in one month, or the one-time trial. Leave it out when the service publishes no limit;
    the chart then skips the row. repeats: the free time comes back every month.
    `free` is always in hours, so every row uses the same unit. */
/** source: the page that states the free tier, checked on SOURCES_CHECKED. vs: our page that compares Emuly with it. */
export type Row = { name: string; minutes?: number; free: string; repeats: boolean; limit: string; agent: boolean; best: string; source?: string; vs?: string };

/** The date the rows with a `source` were checked on that page. */
export const SOURCES_CHECKED = "6 Dec 2026";

export const ROWS: Row[] = [
  { name: "Emuly", minutes: 1800, free: "about 30 h a month", repeats: true, limit: "Shared Codespaces quota, plan concurrency", agent: true, best: "Long sessions and AI agent testing" },
  { name: "Revyl", minutes: 1200, free: "20 h a month", repeats: true, limit: "2 devices at once", agent: true, best: "AI test runs on iOS and Android" },
  { name: "Ramus", minutes: 30, free: "0.5 h a month", repeats: true, limit: "1 device at a time", agent: true, best: "Agents that share a device link with a person", source: "https://ramus.dev/pricing" },
  { name: "Limrun", minutes: 120, free: "2 h, once", repeats: false, limit: "One-time trial credits", agent: true, best: "Fast-start iOS and Android for agents" },
  { name: "TestingBot", minutes: 100, free: "1.7 h", repeats: false, limit: "Free plan of 100 test minutes", agent: false, best: "Web and app testing in one account", source: "https://testingbot.com/pricing" },
  { name: "Genymotion Cloud", minutes: 60, free: "1 h, once", repeats: false, limit: "Trial on request", agent: false, best: "Many device profiles", source: "https://docs.genymotion.com/saas/", vs: "/vs/genymotion-cloud" },
  { name: "Phonebox", free: "None", repeats: false, limit: "From $20 a month, $0.06 per phone-minute", agent: true, best: "MCP access for Claude Code", source: "https://phonebox.dev/pricing" },
  { name: "Appetize", minutes: 30, free: "0.5 h a month", repeats: true, limit: "3-min sessions", agent: false, best: "Short demos embedded in a web page", source: "https://appetize.io/pricing" },
  { name: "BrowserStack App Live", free: "Trial, length not stated", repeats: false, limit: "One-time trial, then paid", agent: false, best: "Real phones from many brands", source: "https://www.browserstack.com/pricing?product=app-live" },
  { name: "Browserling", minutes: 3, free: "0.05 h, once", repeats: false, limit: "Websites only", agent: false, best: "A quick look at a website" },
];

/** Free hours in the first month, or in the first year (a monthly allowance counts 12 times, a trial once). */
export const freeHours = (r: Row, span: "month" | "year") => ((r.minutes ?? 0) * (r.repeats && span === "year" ? 12 : 1)) / 60;
/** Rows with a published free time, for the chart. */
export const CHART_ROWS = ROWS.filter(r => r.minutes !== undefined);

/** them: the free offer in a few words. theyWin: what the other service does better. emulyWins: why to pick Emuly. */
export type Vs = { name: string; them: string; theyWin: string; emulyWins: string };

export const VERSUS: Vs[] = [
  { name: "Revyl", them: "20 h a month, 2 devices at once", theyWin: "Runs iOS too, with AI test runs and reports built in.", emulyWins: "About 1.5x more free time, no device limit beyond your GitHub plan, and open source." },
  { name: "Ramus", them: "30 free minutes a month, 1 device at a time", theyWin: "Built for agents, with device links you can share with a person.", emulyWins: "About 30 free hours a month instead of 30 minutes, open source, and the phone runs on your own account." },
  { name: "Phonebox", them: "No free time. From $20 a month, $0.06 per phone-minute", theyWin: "A hosted MCP server, and parked phones keep their apps.", emulyWins: "About 30 free hours every month instead of a paid plan, with no per-minute price." },
  { name: "Appetize", them: "0.5 h a month, 3-min sessions", theyWin: "Runs iOS too. Good for short demos embedded on a website.", emulyWins: "About 30 hours a month with no session limit, and an API that agents can drive." },
  { name: "BrowserStack", them: "A one-time trial, then paid", theyWin: "Real phones from many brands, for tests on real hardware.", emulyWins: "Free every month. Good for daily development and agent testing." },
  { name: "TestingBot", them: "Free plan of 100 test minutes, then paid", theyWin: "Many device configurations and Appium or Espresso test runs.", emulyWins: "Free every month, and an API and skill made for coding agents." },
  { name: "Genymotion Cloud", them: "1 h trial on request, then $0.06 a minute (SaaS pay as you go, checked 8 Dec 2026)", theyWin: "Many Android versions and device profiles.", emulyWins: "Free every month, open source, and ready for coding agents." },
];

export type Faq = { q: string; a: string };

export const COMPARE_FAQS: Faq[] = [
  { q: "What is the best free Android emulator in the cloud?", a: "For long free use, Emuly. It runs in your own GitHub Codespace, so you get about 30 hours a month on GitHub Free and about 45 hours on GitHub Pro, with no card. Revyl comes next with 20 hours a month. Most other cloud emulators give a one-time trial or a few minutes a month." },
  { q: "Can I run an Android emulator in my browser for free?", a: "Yes. Emuly streams an Android emulator to your browser tab, and you choose Android 11 to 17. You sign in with GitHub, and the phone runs in your own codespace. Nothing installs on your computer." },
  { q: "Which free cloud emulator lets me choose the Android version?", a: "Emuly runs Android 11 to 17, free every month, with or without Google Play. TestingBot lists Android 4.4 to 17 and gives 100 free test minutes, so it is the better choice for Android 10 or older." },
  { q: "Is there a free alternative to BrowserStack for Android?", a: "Yes. Emuly is free and open source (MIT). It runs Android emulators, not real phones. If you need real hardware, BrowserStack is still the better choice." },
  { q: "How does Emuly compare to Revyl?", a: "Revyl gives 20 free hours a month, 2 devices at once, and supports iOS. Emuly gives about 30 hours a month on GitHub Free, is made for Android with an iPhone beta, and is open source." },
  { q: "Is there a free alternative to Appetize?", a: "Yes. Emuly has no session limit and gives about 30 hours a month on GitHub Free. Appetize gives half an hour a month with 3-minute sessions, but it also supports iOS." },
  { q: "Can I run Android apps on a low-RAM laptop or a Chromebook?", a: "Yes. With Emuly, the emulator runs on a 4-core cloud machine, not on your computer. Your browser only shows the screen. You can install your own APK." },
  { q: "Can an AI coding agent test my Android app on a cloud emulator?", a: "Yes. Emuly has an HTTP API, a CLI and a skill for coding agents such as Claude Code, Codex, Cursor and GitHub Copilot. The agent can start a phone, install an APK, tap, type, take screenshots and stop the phone." },
  { q: "Why is Emuly free?", a: "Emuly does not host the phone. The phone runs in a codespace on your GitHub account, on the Codespaces hours your GitHub plan includes. Emuly never bills you. If you use up the hours, GitHub stops the codespace until next month." },
];

const trim = (base: string) => base.replace(/\/$/, "");

/** GET /compare.md, or GET /compare with Accept: text/markdown. */
export function compareMarkdown(base: string) {
  const b = trim(base);
  const table = [
    "| Service | Free time | Every month? | Limit | Agent API | Good for |",
    "|---|---|---|---|---|---|",
    ...ROWS.map(r => `| ${r.source ? `[${r.name}](${r.source})` : r.name} | ${r.free} | ${r.repeats ? "Yes" : "No"} | ${r.limit} | ${r.agent ? "Yes" : "No"} | ${r.best} |`),
  ].join("\n");
  return `# ${COMPARE_TITLE}

${COMPARE_DESCRIPTION}

About Emuly:

${factsMarkdown()}

Checked ${COMPARE_CHECKED}. Rows with a link were checked ${SOURCES_CHECKED} on that page. Free tiers change, so check each service's pricing page.

${table}

Emuly is free because the phone runs in your own GitHub Codespace: about 30 hours a month on GitHub Free and about 45 hours on GitHub Pro.

${VERSUS.map(v => `## Emuly vs ${v.name}\n\n- ${v.name} free tier: ${v.them}\n- ${v.name} is better at: ${v.theyWin}\n- Pick Emuly for: ${v.emulyWins}`).join("\n\n")}

## Questions

${COMPARE_FAQS.map(f => `### ${f.q}\n\n${f.a}`).join("\n\n")}

## Links

- Start a free phone: ${b}
- Home: ${b}/index.md
- All alternatives: ${b}/alternatives.md
- All Emuly vs pages: ${b}/vs.md
- Source code: ${REPO_URL}
`;
}

export function compareJsonLd(base = "https://emuly.xyz") {
  const b = trim(base);
  return [
    { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: "Emuly", item: b },
      { "@type": "ListItem", position: 2, name: "Compare", item: `${b}/compare` } ] },
    { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: COMPARE_FAQS.map(f => ({
      "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) },
    { "@context": "https://schema.org", "@type": "ItemList", name: COMPARE_TITLE,
      itemListElement: ROWS.map((r, i) => ({ "@type": "ListItem", position: i + 1, name: `${r.name}: ${r.free} free` })) },
  ];
}
