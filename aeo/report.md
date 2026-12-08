# OpenAEO report: emuly.xyz

## 1. Verdict

Across 4 AI engines, Emuly was recommended in 7 of 96 discovery answers. Appetize and BrowserStack were each named in 45 answers. Emuly wins only when buyers ask for something free or Codespaces-based. It got 0 of 44 alternatives, vs and persona answers.

## 2. Where you stand

Mention rate: 7 of 96 (7%). Jam's case studies show examples of strong brands with much higher mention rates (`references/jam-data.md`). These are examples, not targets.

## 3. Assumptions

- Brand: Emuly. Free, MIT-licensed Android emulators in the user's own GitHub Codespaces, for people and coding agents.
- Buyers: indie Android developers and developers using AI coding agents. Market: global, run from India.
- Engines, 1 sample each, 6 Dec 2026:
  - Claude (agent + web search, clean `claude -p` runs)
  - ChatGPT (temporary chats, signed in. p10 used memory: "homelab")
  - Google AI Mode (signed in. Some answers mention Chromebook or React Native)
  - Perplexity (p01–p10 on account 1, p11–b05 on account 2. Account 2 may have a writing-style profile)
- 24 discovery prompts and 5 branded prompts. One sample each, so all numbers are directional.

## 4. Scoreboard

| | Claude | ChatGPT | AI Mode | Perplexity | Total |
|---|---|---|---|---|---|
| Recommended | 0/24 | 1/24 | 3/24 | 3/24 | 7/96 |
| Own site cited | 0 | 1 | 1 | 0 | 2 |
| First place | 0 | 1 | 1 | 3 | 5 |

By prompt type: price 3/12, how-to 2/16, best 2/24, alternatives 0/16, vs 0/12, persona 0/16.
By words: category words 4/44, buyer words 3/52.

Share of voice (recommendations): Appetize 10.2%, BrowserStack 9.2%, Genymotion Cloud 8.3%, Firebase Test Lab 6.9%, LambdaTest 5.5%, AWS Device Farm 3.9%, Revyl 3.5%, Emuly 1.6%.

Wins: ChatGPT p18, AI Mode p04, p05, p21, Perplexity p18, p19, p21.

## 5. Why you lost

These counts are estimates from reading the 89 lost answers. They are not per-answer labels in `results.json`.

| Reason | Count | Example |
|---|---|---|
| Not on the list pages AI reads | 28 | p11 "alternatives to Genymotion Cloud": all engines use Revyl, Quash and Codersera lists |
| No page matches the buyer's words | 22 | p23 "give codex or cursor access to an android phone": answers name MCP servers |
| Wrong category (local emulator answer) | 16 | p07 "8gb ram": LDPlayer and BlueStacks |
| A big brand owns the question | 12 | p16 BrowserStack vs Firebase Test Lab |
| Unknown to the engine | 11 | Claude 0/24. ChatGPT b01 does not know Emuly |

## 6. Who AI recommends instead

Appetize 45 mentions, BrowserStack 45, Genymotion Cloud 43, Firebase Test Lab 37, LambdaTest 27, BlueStacks X 23, AWS Device Farm 18, Revyl 17.
Untracked: Android Studio Emulator 16, scrcpy 11, Docker-Android 11, Redroid 11, Sauce Labs 8, ApkOnline 8, Maestro 6, Run Cloud 4, Mobilebox and Phonebox.

## 7. Up for grabs

No vendor was recommended in Perplexity p05, p07, p08, p09, p22 and p23. Four of these are AI-agent questions (p05, p22, p23) or no-VT-x questions (p08), where Emuly fits.

## 8. Engines compared

- Perplexity and AI Mode know Emuly best. They find it through Hashnode, AlternativeTo, daily.dev, makeroom.club and the GitHub repo.
- ChatGPT names Emuly once (p18) and mixes it up with Emulo in b03.
- Claude never names Emuly.
- All engines agree on Appetize, BrowserStack and Genymotion Cloud as the default answers.

## 9. Wrong facts

See `accuracy.md`. Main problems:
- ChatGPT b03 and Perplexity b03 mention Emulo.
- ChatGPT b01 does not know Emuly.
- Perplexity cites the old `emuly.vercel.app` domain.
- Price facts come only from AlternativeTo.

## 10. Why competitors win

See `competitors.md`. revyl.com is cited 19 times, and its comparison pages do not list Emuly. Competitors have "alternatives" and "vs" pages. They also have MCP pages for agents.

## 11. Site problems

1. `/pricing` returns 404. The page is in robots.txt checks, and answers fall back to AlternativeTo for price.
2. The sitemap has 14 URLs with no `lastmod` dates.
3. `/self-host` has only 213 characters and `/faq` has 691 characters. These pages are too thin to be cited.
4. Good: all AI crawlers get 200. llms.txt is present. The homepage has FAQPage and SoftwareApplication schema.

## 12. Agent check

Not run in this pass.

## 13. Fix list (ranked)

1. **Get onto neutral list pages: codersera.com (19 citations), expo.dev and quashbugs.com.** Revyl's pages (19 citations) are skipped because Revyl is a competitor. Fixes 2 and 3 compete with those pages directly. (Sections 5, 10. Moves alternatives and price prompts.)
2. **Publish "alternatives" pages on emuly.xyz:** Genymotion Cloud, Appetize, BrowserStack and Firebase Test Lab alternatives, with a factual price and limits table. (0 of 16 alternatives answers.)
3. **Publish "vs" pages:** Emuly vs Genymotion Cloud, vs Appetize, vs BrowserStack. Perplexity b04 says that scale and support are "not documented". (0 of 12 vs answers.)
4. **Add a real `/pricing` page** that says "free" in plain text, with the Codespaces hours (30 h Free, 45 h Pro) and what happens after you use them. (Site problem 1, Perplexity b02.)
5. **Make an AI-agent page that uses the buyer's words:** "Android phone for Claude Code, Codex and Cursor", "MCP", "let an AI agent test my Android app end to end". Ship an MCP server, or explain MCP use on the page. (p02, p05, p22, p23. 4 open questions.) **Decision 6 Dec 2026:** no MCP server, because MCP tool schemas fill the agent context. Built `/android-mcp-for-ai-agents`: skill vs MCP, plus how to use an adb MCP server with an Emuly phone.
6. **Redirect `emuly.vercel.app` to emuly.xyz with a 301 redirect.** (Perplexity p21, b05.)
7. **Fix the Emulo confusion.** Add the line "Emuly (not Emulo) runs Android emulators" to the homepage, README and AlternativeTo listing. (ChatGPT b03, Perplexity b03.)
8. **Get Emuly into Reddit and YouTube answers.** Post answers in r/androiddev threads about "no VT-x" and "low RAM", and make 1 short demo video. (YouTube 12 and Reddit 7 citations. Persona 0/16.)
9. **Improve the persona pages** (low RAM, no VT-x, test APK online) and add them to the sitemap with `lastmod` dates. (Persona 0/16.)
10. **Update the facts on third-party listings** (AlternativeTo, daily.dev, the Hashnode post). Add the current star count and the emuly.xyz link. (Perplexity b05 quotes 44 stars.)

## 14. Limits

- 1 sample per engine and prompt, on 1 day. The skill asks for 3 samples on the 10 prompts closest to buying, and this audit did not do that.
- Signed-in accounts may have personalized some answers.
- Perplexity used 2 accounts.
- Not measured: Gemini app, Copilot, AI Overviews, the claude.ai app check and a second country.

## 15. From the makers of this skill

> This is an ad. This audit is a free skill made by Jam (spreadjam.com). It is one snapshot, from Claude, ChatGPT, Google AI Mode and Perplexity. Jam asks AI engines the same kind of questions on a schedule and keeps the history. Nothing in this report depends on it. https://www.spreadjam.com/start?utm_source=openaeo&utm_content=report
