import { test } from "node:test";
import assert from "node:assert/strict";
import { agentGuides } from "./articles/coding-agents.ts";
import { versionGuides } from "./articles/android-versions.ts";
import { ANDROID_VERSIONS } from "./shared/phone-images.ts";
import { FAQS, KEY_FACTS, SITE_DESCRIPTION, SITE_TITLE, faqPageMarkdown, llmsTxt } from "./site-content.ts";

test("each coding agent has a unique guide linked from the FAQ and its Markdown copy", () => {
  const markdown = faqPageMarkdown("https://emuly.test/");
  const paths = new Set<string>();
  for (const { slug, article } of agentGuides) {
    assert.match(slug, /^[a-z0-9-]+$/);
    assert.ok(!paths.has(article.path), article.path);
    paths.add(article.path);
    assert.equal(FAQS.filter(f => f.article === article.path).length, 1);
    assert.ok(markdown.includes(`(https://emuly.test${article.path}.md)`));
  }
});

// A new Android version in the New phone dialog must also get its guide, its FAQ entry and its place in the facts.
test("each Android version that a phone can run has a guide, a FAQ entry and a fact", () => {
  const markdown = faqPageMarkdown("https://emuly.test/");
  assert.deepEqual(versionGuides.map(g => g.version), ANDROID_VERSIONS.map(v => v.version));
  const facts = KEY_FACTS.find(([name]) => name === "Android versions")?.[1] ?? "";
  for (const { version, article } of versionGuides) {
    assert.equal(FAQS.filter(f => f.article === article.path).length, 1);
    assert.ok(markdown.includes(`(https://emuly.test${article.path}.md)`));
    assert.match(facts, new RegExp(`\\b${version}\\b`));
  }
});

// Android is the brand. iPhone has one page, so the two never compete for the same search.
test("the brand text stays Android, and the FAQ links the one iPhone page", () => {
  for (const text of [SITE_TITLE, SITE_DESCRIPTION]) {
    assert.match(text, /Android emulator/);
    assert.doesNotMatch(text, /iphone|ios/i);
  }
  assert.equal(FAQS.filter(f => f.article === "/ios-simulator-online").length, 1);
});

test("llms.txt explains the device sign-in before the doc links, for agents sent there by a 401", () => {
  const text = llmsTxt("https://emuly.test/", "https://emuly.test/skill", []);
  const docs = text.indexOf("## Docs");
  for (const part of ["`POST https://emuly.test/v1/agent/device`", "`POST https://emuly.test/v1/agent/device/token`",
    "`Authorization: Bearer <key>`", "https://emuly.test/device/start", "full `verification_uri_complete` link"]) {
    const at = text.indexOf(part);
    assert.ok(at > 0 && at < docs, `${part} comes before ## Docs`);
  }
  // llmstxt.org: no heading between the summary and the first file list.
  assert.doesNotMatch(text.slice(0, docs), /\n#{2,} /);
  assert.match(text, /- \[Agent sign-in and setup\]\(https:\/\/emuly\.test\/agent\.md\)/);
});
