import type { Metadata } from "next";
import Link from "next/link";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { Brand } from "@/components/shell/topbar";
import { CopyButton } from "@/components/ui/copy-button";
import { CHANGELOG } from "../../../lib/changelog";
import { ChangelogVideo } from "./changelog-video";
import { UpdateFloat } from "./update-float";
import { UPDATE_PROMPT } from "../../../lib/update-prompt";
import s from "./changelog.module.css";

const TITLE = "Changelog — Emuly";
const DESCRIPTION = "New features, fixes and improvements in Emuly, newest first.";
const PROMPT_INTRO = "Use the Emuly playbook (emuly-playbook) for this task. If Emuly is not set up for this agent, guide me to the setup prompt on https://emuly.xyz/ first.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/changelog" },
  openGraph: { type: "website", url: "/changelog", title: TITLE, description: DESCRIPTION, siteName: "Emuly" },
};

const fmt = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

function Section({ label, items }: { label: string; items?: string[] }) {
  if (!items?.length) return null;
  return <details className={s.acc}>
    <summary>{label}<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg></summary>
    <ul>{items.map(i => <li key={i}>{i}</li>)}</ul>
  </details>;
}

export default function ChangelogPage() {
  const entries = [...CHANGELOG].sort((a, b) => b.date.localeCompare(a.date));
  return <div className={s.root}>
    <header className={s.header}>
      <div className={s.bar}>
        <div className={s.brand}><Brand /><span className={s.sep} aria-hidden="true">/</span><h1>Changelog</h1></div>
        <div className={s.actions}>
          <Link href="/">Home</Link><ThemeToggle /></div>
      </div>
    </header>
    <UpdateFloat prompt={UPDATE_PROMPT} version={entries[0]?.version ?? ""} />
    <main id="main-content" tabIndex={-1} className={s.main}>
      {entries.map(e => <section key={e.date} id={e.date} className={s.entry} aria-labelledby={`t-${e.date}`}>
        <div className={s.side}>
          <div className={s.sticky}>
            <a href={`#${e.date}`} className={s.date}><time dateTime={e.date}>{fmt.format(new Date(`${e.date}T00:00:00Z`))}</time></a>
            <span className={s.version}>{e.version}</span>
          </div>
        </div>
        <div className={s.body}>
          <span className={s.dot} aria-hidden="true" />
          <h2 id={`t-${e.date}`}>{e.title}</h2>
          <ul className={s.tags} aria-label="Tags">{e.tags.map(t => <li key={t}>{t}</li>)}</ul>
          <p className={s.summary}>{e.summary}</p>
          <ul className={s.points}>
            {e.highlights.map(([lead, rest, tryPrompt]) => <li key={lead}><div className={s.point}>
              <span><strong>{lead}</strong> {rest}</span>
              {tryPrompt && <CopyButton
                className={s.tryButton}
                text={`${PROMPT_INTRO}\n\n${tryPrompt}`}
                label="Try now"
                toast="Prompt copied. Paste it into your coding agent to try it"
                description={`Try ${lead} now: copy a prompt for your agent`}
              />}
            </div></li>)}
          </ul>
          {e.video && <ChangelogVideo src={e.video} poster={e.poster} title={e.title} />}
          {(e.features?.length || e.fixes?.length) ? <div className={s.accs}>
            <Section label="Features" items={e.features} />
            <Section label="Bug fixes" items={e.fixes} />
          </div> : null}
        </div>
      </section>)}
    </main>
  </div>;
}
