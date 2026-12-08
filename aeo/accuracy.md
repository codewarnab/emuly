# Branded accuracy check (Step 4)

Date: 6 Dec 2026. Branded prompts b01–b05 on 4 engines (20 answers). Facts were compared with emuly.xyz, the GitHub repo and the AlternativeTo listing.

## Wrong or weak claims

| Engine / prompt | Claim | Truth | Source the answer cited |
|---|---|---|---|
| ChatGPT b01 | Does not know Emuly. | Emuly is a free, MIT-licensed tool that runs Android phones in your own GitHub Codespaces (emuly.xyz). | None |
| ChatGPT b03 | Describes "Emulo", which mines session logs into a you.md profile. | Emulo (ohad6k/emulo) is a different project. Emuly works with Claude Code through its skill, `/v1` API and `emuly` CLI. | Emulo pages |
| Perplexity b03 | Correct, but adds a paragraph about Emulo. | Same as above. The confusion is now in 2 engines. | emulo.vercel.app |
| Perplexity b02 | Price comes only from AlternativeTo. "I didn't check Emuly's own site." | Correct facts (free, about 30 h/month on GitHub Free, 45 h on Pro), but emuly.xyz has no `/pricing` page (it returns 404). | alternativeto.net |
| Perplexity b04 | Scale, support and features "not documented". Calls Emuly "unproven for production". | The site has no comparison of limits, concurrency or support. Fix with a factual page. | alternativeto.net |
| Perplexity b05 | "The GitHub repo had only about 44 stars." | Old number. The repo now has more stars. | github.com/codewarnab/emuly |
| Perplexity p21, b05 | Cites `emuly.vercel.app` as the product site. | The live domain is emuly.xyz. | emuly.vercel.app |

## Correct answers

- Google AI Mode b01–b05: accurate. They cite daily.dev, Hashnode, AlternativeTo and YouTube.
- ChatGPT b05: accurate and detailed. It cites emuly.xyz and the repo.
- Claude b01–b05: see `answers/claude/`. No wrong facts found.

## Where the facts come from

AlternativeTo is the main source for Emuly facts on Perplexity (b02, b03, b04, b05). The Hashnode post "How I run Android emulators for free in GitHub Codespaces" is cited by Perplexity (p21, b05) and AI Mode.
