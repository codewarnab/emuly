import type { Metadata } from "next";
import { GuideNav } from "@/components/marketing/guide-nav";
import { REPO_URL } from "../../../lib/site-content";
import s from "../faq/faq.module.css";
import p from "./privacy.module.css";

const TITLE = "Privacy policy — Emuly";
const DESCRIPTION = "What Emuly keeps about you, why, and how to remove it. Emuly is free and keeps only what it needs to run your phones.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/privacy" },
  openGraph: { type: "article", url: "/privacy", title: TITLE, description: DESCRIPTION, siteName: "Emuly" },
};

export default function PrivacyPage() {
  return <div className={s.root}>
    <GuideNav />
    <main id="main-content" tabIndex={-1} className={`${s.main} ${p.body}`}>
      <h1>Privacy policy</h1>
      <p className={p.updated}>Last updated: 24 December 2026</p>

      <p>Emuly is free. It has no ads and it does not sell data. It keeps only what it needs to run your phones.</p>

      <h2>Your phones run in your own GitHub account</h2>
      <p>Each phone is a codespace in your GitHub account. The apps, files and screen of the phone stay in that codespace. Emuly does not copy them to its servers. The video from the phone goes to your browser through a short-lived ticket.</p>

      <h2>What Emuly keeps</h2>
      <ul>
        <li><strong>Your GitHub profile:</strong> your GitHub user ID, username, name and avatar. Emuly uses them to sign you in and to show who you are.</li>
        <li><strong>Your GitHub access token:</strong> Emuly asks only for the <code>codespace</code> scope. It keeps the token encrypted and uses it only to create, start and stop your phones.</li>
        <li><strong>Your phones and settings:</strong> the name, state and settings of each phone, and the agent keys you create. Agent keys are kept as hashes.</li>
        <li><strong>Diagnostics:</strong> counts of errors, timings and which features work or fail. Emuly uses them to find and fix problems. They do not contain the screen, files or apps of your phone.</li>
        <li><strong>Feedback from your agent:</strong> when you approve a report, your agent sends its text to Emuly. Emuly keeps it with your user ID in its own database. It is not public. Emuly removes keys, tokens, emails and IP addresses that it finds in the text.</li>
      </ul>

      <h2>IP addresses</h2>
      <p>Emuly uses your IP address to choose the GitHub region nearest to you and to limit abuse. It does not log IP addresses. Rate-limit records are deleted after 1 minute.</p>

      <h2>Cookies and analytics</h2>
      <p>Emuly sets cookies only to sign you in and keep you signed in. It sets no tracking cookies. The site uses Vercel Web Analytics and Speed Insights, which count page views and page speed without cookies.</p>

      <h2>Who else gets data</h2>
      <ul>
        <li><strong>GitHub</strong> runs your codespaces and signs you in.</li>
        <li><strong>Vercel</strong> hosts the site.</li>
        <li><strong>Turso</strong> hosts the database.</li>
      </ul>
      <p>Emuly gives your data to nobody else.</p>

      <h2>Delete your data</h2>
      <p>Delete a phone in the dashboard to remove it. To remove your account and all its data, send an email to hi@codewarnab.in. You can also revoke Emuly in your GitHub settings under Applications.</p>

      <h2>Contact</h2>
      <p>Send an email to <a href="mailto:hi@codewarnab.in">hi@codewarnab.in</a>, send a message to <a href="https://x.com/codewarnab" target="_blank" rel="noopener noreferrer">@codewarnab on X</a>, or open an issue on <a href={`${REPO_URL}/issues`} target="_blank" rel="noopener noreferrer">GitHub</a>. Emuly is open source, so you can also read the <a href={REPO_URL} target="_blank" rel="noopener noreferrer">code</a> to see what it does.</p>
    </main>
  </div>;
}
