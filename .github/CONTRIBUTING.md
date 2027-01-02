# Contributing to Emuly

Thank you for your help. Issues and pull requests are welcome.

AI-assisted contributions are welcome. You are responsible for understanding the
changes, checking the results and explaining what you submit.

Only PRs opened by the GitHub account `codewarnab` are exempt from the contributor
review workflow below. Project checks, security and code rules still apply to everyone.

## Report a bug or ask for a feature

Open an [issue](https://github.com/codewarnab/emuly/issues). Tell us:

- what you did,
- what you expected,
- what happened instead (logs or screenshots help).

Do not report security problems in a public issue. Open a private
[security advisory](https://github.com/codewarnab/emuly/security/advisories/new) instead.

## Set up the project

Use Node 26 and pnpm. For local fixture tests, start with `pnpm install`.
For a trial on an Emuly phone, follow [Self-host Option B](../docs/SELF-HOST.md#option-b-local-without-docker).
It uses your own GitHub Codespaces hours. Stop the phone after the trial.

To run the development server with GitHub sign-in, use your own GitHub OAuth App.

```sh
pnpm install
cp .env.example .env.local   # set the OAuth client and EMULY_TOKEN_KEY
pnpm db:migrate
pnpm dev                     # http://localhost:4321
```

OAuth App: callback `http://localhost:4321/auth/callback`, expiring user tokens on, device flow off.

### API

- `GET /v1/usage`: remaining phone hours and storage.
- `POST /v1/phones` creates a phone. The [accepted fields](../lib/phone/phone-api.ts) are optional. Example body `{"idle_timeout_min":30,"device_preset":"generic","play_store":false}`.
- `POST /v1/webhooks`: register a webhook. See [docs/WEBHOOKS.md](../docs/WEBHOOKS.md).

### Key rotation

1. Set `EMULY_TOKEN_KEY` to a new key and `EMULY_TOKEN_KEY_OLD` to the old key. Deploy.
2. Run `pnpm db:rotate-key`.
3. At 0 failures, remove `EMULY_TOKEN_KEY_OLD` and deploy again.

## Contributor review workflow

1. **Before editing**, read [AGENTS.md](../AGENTS.md), the entire linked issue and its evidence requirements. Check the relevant code and existing tests. Pick the [design principles](../docs/design-principles.md) that affect your change, starting with any **Design guidance** in the issue. Plan how to verify each requirement.
2. **Make one focused change.** Fork the repository and branch from `main`. Capture a baseline before changing behavior. Add or update tests in `lib/**/*.test.ts` when behavior changes.
3. **Verify the result.** Run `pnpm lint`, `pnpm test` and `pnpm build`. Follow the [verification guide](../docs/contributor-verification.md) for the checks specific to your issue.
4. **Choose the [independent reviews](../docs/contributor-verification.md#independent-reviews) for your change.** Use fresh agents or independent human reviewers. Address findings, rerun affected checks and inspect the final diff yourself.
5. **Request maintainer review** when the work is complete. Link the issue, explain the change and show where each requirement was verified. Include review findings, link any [screenshots or recordings](../docs/contributor-verification.md#screenshots-and-recordings) and end with [Not tested](../docs/contributor-verification.md#not-tested).

**Blocked?** Keep the PR in draft and explain what you tried, what failed and what
decision you need. If you cannot finish, leave a handover with the remaining tasks
for another contributor or close the PR. If the issue welcomes evidence alone,
you can submit those findings separately.

### Link the work

- For each issue the PR completes, repeat the closing keyword, for example `Fixes #123, Fixes #456`. Map the checks to each issue separately.
- For partial or evidence-only work, use `Refs #123` and say what remains open.
- For a small unlinked fix, remove the issue section and explain the correction and how you checked it. Remove irrelevant template sections. A typo alone needs no phone trial.

When defining a task for contributors, use the **Contributor task** issue form.
Fill in the evidence section below the marker and state any allowed exceptions.
Add [design guidance](../docs/design-principles.md#how-to-write-design-guidance-for-an-issue)
when you know which files or rules the change should build on.

## Code rules

- Follow the [design principles](../docs/design-principles.md) that apply to your change.
- This project uses Next.js 16. Its APIs differ from older versions. Read the docs in
  `node_modules/next/dist/docs/` before you use a Next.js API.
- Put schema changes in a new migration in `lib/data/migrations.ts`. Never edit an old migration.
- Never log tokens, secrets or OAuth codes.
- Encrypt new secret columns with `seal` from `lib/auth/crypto.ts`, and add them to `lib/auth/reencrypt.ts`.
- Ask GitHub for no OAuth scope beyond `codespace` unless a feature needs it and the user opts in.

## License

By contributing, you agree that your work is licensed under the [MIT License](../LICENSE).
