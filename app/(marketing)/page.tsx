import Link from "next/link";
import type { Metadata } from "next";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { Brand } from "@/components/shell/topbar";
import { CopyButton } from "@/components/ui/copy-button";
import { NavAuth } from "@/components/marketing/nav-auth";
import { KeyboardTools } from "@/components/shell/keyboard-tools";
import { SkillInstall } from "@/components/marketing/skill-install";
import { HeroPhone } from "@/components/marketing/hero-phone";
import { SmoothScroll } from "@/components/marketing/smooth-scroll";
import { AGENT_PROMPT } from "../../lib/agent-prompt-text";
import { SELF_HOST } from "../../lib/selfhost";
import { env } from "../../lib/env";
import { FAQS, LANDING_FAQ_COUNT, SITE_DESCRIPTION, SITE_TITLE, faqId, jsonLd } from "../../lib/site-content";
import s from "./landing.module.css";

const logo = (f: string) => `/agents/${f.includes(".") ? f : `${f}.svg`}`;

export const metadata: Metadata = {
  title: SITE_TITLE,
  description: SITE_DESCRIPTION,
  keywords: ["Android emulator in the cloud", "free Android emulator", "online Android emulator", "Android emulator for AI agents", "GitHub Codespaces Android", "cloud phone for testing"],
  alternates: { canonical: "/", types: { "text/markdown": "/index.md" } },
  openGraph: { type: "website", siteName: "Emuly", locale: "en_US", url: "/", title: SITE_TITLE, description: SITE_DESCRIPTION },
  twitter: { card: "summary_large_image", title: SITE_TITLE, description: SITE_DESCRIPTION },
  // Jam OpenAEO challenge: proves we own emuly.xyz. Remove after the challenge ends.
  other: { "jam-challenge": "jam-467c5bd17d" },
};

const AGENTS = [
  { name: "Claude Code", light: "claude-ai-icon", dark: "claude-ai-icon" },
  { name: "Claude Duet", light: "claude-duet", dark: "claude-duet" },
  { name: "Codex", light: "openai", dark: "openai_dark" },
  { name: "Grok Build (Cursor)", light: "cursor_light", dark: "cursor_dark" },
  { name: "T3 Code", light: "t3-dark", dark: "t3-light" },
  { name: "OpenCode", light: "opencode", dark: "opencode-dark" },
  { name: "Pi", light: "pi-light", dark: "pi-dark" },
  { name: "Amp", light: "amp", dark: "amp" },
  { name: "Devin", light: "devin", dark: "devin" },
  { name: "Cline", light: "cline", dark: "cline-dark" },
  { name: "Kiro", light: "kiro", dark: "kiro" },
  { name: "Goose", light: "goose", dark: "goose-dark" },
  { name: "OpenHands", light: "openhands", dark: "openhands" },
  { name: "Trae", light: "trae", dark: "trae" },
  { name: "OpenClaw", light: "openclaw", dark: "openclaw" },
  { name: "Hermes Agent", light: "hermes.png", dark: "hermes.png" },
  { name: "GitHub Copilot", light: "copilot", dark: "copilot_dark" },
  { name: "Devin Desktop (Windsurf)", light: "windsurf-light", dark: "windsurf-dark" },
  { name: "Zed", light: "zed-logo", dark: "zed-logo_dark" },
  { name: "Antigravity", light: "antigravity", dark: "antigravity" },
  { name: "Kilo Code", light: "kilocode-light", dark: "kilocode-dark" },
  { name: "Qwen Code", light: "qwen_light", dark: "qwen_dark" },
  { name: "Warp", light: "warp", dark: "warp" },
  { name: "VS Code", light: "vscode", dark: "vscode" },
  { name: "JetBrains", light: "jetbrains", dark: "jetbrains" },
  { name: "Replit", light: "replit", dark: "replit" },
];

const faqItem = (f: (typeof FAQS)[number]) => <details key={f.q} id={faqId(f.q)}><summary>{f.q}</summary><p>{f.a}{f.link && <> <Link href={f.link.href}>{f.link.text}</Link>.</>}{f.also && <> Guides: {f.also.map((l, i) => <span key={l.href}>{i > 0 && ", "}<Link href={l.href}>{l.text}</Link></span>)}.</>}</p></details>;

export default function LandingPage() {
  // Only self-host reads the base URL; with the flag off the page stays byte-for-byte as before.
  const base = SELF_HOST ? env.baseUrl : undefined;
  return <div className={s.root}>
    <SmoothScroll />
    <KeyboardTools />
    <nav className={s.nav} aria-label="Main"><Brand /><div><ThemeToggle /><NavAuth selfHost={SELF_HOST} /></div></nav>
    <main id="main-content" tabIndex={-1} className={s.wrap}>
      <section className={s.hero}>
        <div>
          <h1>Run an Android emulator in the cloud.<br />Free.</h1>
          <p className={s.lead}>It runs in your own GitHub Codespace, on the hours your GitHub plan already includes, so there is nothing to pay.</p>
          <div className={s.cta}><CopyButton text={AGENT_PROMPT} label="Copy prompt" prepareSetupPrompt /><a className={s.gh} href="https://github.com/codewarnab/emuly" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>Open source</a></div>
          <div className={s.note}>Paste it into any coding agent. <span className={s.links}><SkillInstall base={base} /> · <Link href="/free-cloud-android-emulator-for-ai-agents">API guide</Link></span></div>
          <div className={s.marquee} aria-label="Works with">
            <ul className={s.track}>
              {[...AGENTS, ...AGENTS].map((a, i) => <li key={i} aria-hidden={i >= AGENTS.length || undefined}>
                <img src={logo(a.light)} alt="" className={s.onLight} width={20} height={20} />
                <img src={logo(a.dark)} alt="" className={s.onDark} width={20} height={20} />
                {a.name}
              </li>)}
            </ul>
          </div>
        </div>
        <div className={s.device}><HeroPhone /></div>
      </section>
      <section className={s.facts} aria-label="The essentials">
        <div><strong><Link href="/pricing">Free</Link></strong><span>Uses your Codespaces hours. No card.</span></div>
        <div><strong>Safe to stop</strong><span>Keeps its data until you delete it, or GitHub does after 30 stopped days.</span></div>
        <div><strong><Link href="/test-apk-online">Your way</Link></strong><span>Use it in the browser, or with adb and scrcpy.</span></div>
      </section>
      <section className={s.faq} aria-label="Common questions">
        <div className={s.faqSide}>
          <h2>Questions</h2>
          <Link href="/faq">See all questions <span aria-hidden="true">→</span></Link>
        </div>
        <div className={s.faqList}>{FAQS.slice(0, LANDING_FAQ_COUNT).map(faqItem)}</div>
      </section>
    </main>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd(env.baseUrl)).replace(/</g, "\\u003c") }} />
    <footer className={s.footer}><span>Emuly — your codespace, your phone.</span>{/* Footer links: Changelog, FAQ, Privacy and Contact only. Do not add a Self-host link here; the owner removed it on purpose. */}<nav aria-label="Footer"><Link href="/changelog">Changelog</Link><Link href="/faq">FAQ</Link><Link href="/privacy">Privacy</Link><a href="mailto:hi@codewarnab.in">Contact</a></nav></footer>
  </div>;
}

