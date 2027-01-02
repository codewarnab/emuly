<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Emuly

Emuly runs Android phones (emulators) in each user's own GitHub Codespaces. People use them in the browser. Agents use them through the `/v1` API and the `emuly` CLI.

## Product rules

Judge every change by these rules, in this order:

1. **Security.** Never trade security for speed or ease. Keep secrets encrypted, keys scoped and tickets short-lived.
2. **The user decides. The agent does the work.** Ask the user only for real decisions and approvals, such as deleting a phone. Agents do every other step.
3. **Minimal user effort.** Use good defaults and detect what you can, such as the region from the IP. Each extra click, field or setup step needs a strong reason.
4. **Speed.** Low latency is a feature. Count the network trips (browser → Vercel `bom1` → Turso → codespace) and remove the ones you can. Measure before and after.

## Engineering standard

Do the hard, right thing. Reject workarounds, embrace the pain, and fix root causes. Caching, timeouts, limits, caps are a crutch until the code is fast. Limits that protect security, users' Codespaces hours or memory stay.

Push to the limits of physics. On hot paths and scale, never accept the first working result. Compute hardware limits in bandwidth, cycles, cores, or frame time, iterate hard until near them, and keep only measured gains. Leave cold bugfixes simple.

## Before changing behavior (everyone)

1. For issue work, read the whole issue, comments, linked PRs and review discussions. Compare the assumptions with the latest target branch. Distinguish merged changes and maintainer decisions from proposals.
2. Use the [architecture guide](docs/architecture.md) to find the code that owns the decision. Trace the affected dashboard, CLI or API request to the runner where applicable and back to the caller. Reuse existing rules.
3. Check compatibility with saved phones, older clients and deployed runners. During verification, confirm which revision and runner actually served the request and what the caller received.
4. Before pushing or requesting review, refresh the target branch. If it changed, revisit affected assumptions and rerun the relevant checks.

## Before requesting a PR review

Only PRs opened by the GitHub account `codewarnab` are exempt from this contributor workflow.
All other project rules still apply.

1. Before editing, read the [contributing guide](.github/CONTRIBUTING.md), the whole linked issue including its evidence section, and the relevant code and tests.
2. Map each requirement to a check. Identify existing coverage and capture the current behavior when a comparison is needed.
3. Keep the diff focused. Choose the [checks for your change](docs/contributor-verification.md#checks-by-change).
4. Follow the [independent review table](docs/contributor-verification.md#independent-reviews). For each required pass, give a fresh reviewer the matching prompt, the original issue and the final diff without your conclusions. Run passes in parallel where supported. Resolve findings and repeat affected reviews after material changes.
5. End the PR with [Not tested](docs/contributor-verification.md#not-tested). Keep missing mandatory evidence in draft unless the issue accepts a documented limitation or the maintainer explicitly waives it.

## Where things are

| Path | What it holds |
|---|---|
| `app/(app)/app/` | Signed-in dashboard: phones, settings, events stream |
| `app/(marketing)/` | Public pages |
| `app/v1/` | Agent API (bearer key or session) |
| `app/actions/` | Server actions for the dashboard |
| `lib/phone/` | Phone logic. Start with `phone-mutations.ts` (create, start, stop), `phones.ts` (reads), `phone-agent-api.ts` (`/v1` handlers) |
| `lib/github/github.ts` | GitHub Codespaces API client |
| `lib/data/` | Database: `migrations.ts` (schema), `async-db.ts` (client), `database.ts` (local SQLite) |
| `lib/auth/` | Sessions, agent keys, token encryption |
| `lib/api.ts` | Wires route handlers to their dependencies |
| `phone/runner/` | Node server that runs inside each codespace (adb, scrcpy video, links) |
| `phone/scripts/` | Codespace boot and prebuild shell scripts |
| `bin/emuly.mjs` | The `emuly` CLI. `bin/server.mjs` is the Node server entry |
| `content/skills/emuly-playbook/` | The skill that agents install to drive phones |
| `deploy/selfhost/` | Docker self-host |
| `docs/` | Guides and plans. Read `docs/performance-tried.md` before speed work: it lists the ideas that did not help, with numbers. Add new ones there |

## Commands

Use pnpm. The dev server is on http://localhost:4321.

```sh
pnpm dev        # local SQLite migrations, then the server
pnpm lint       # TypeScript 7 type check, then oxlint --type-aware (about 3 s). pnpm build still checks with TypeScript 5
pnpm lint:fix   # oxlint auto-fixes. Rules are in .oxlintrc.json; open TODOs in docs/oxlint-plan.md
pnpm test       # node --test, lib/**/*.test.ts
pnpm build
```

`pnpm verify:push` (runner pushes end to end) and `pnpm verify:ui` (the phone page in Chromium) run on a production build. When a check needs Linux (`turso dev`, before a merge), run them in a Docker Sandboxes cloud sandbox, size xl: `docs/verify-and-ci-plan.md` section 2.8.

Run one test file: `node --expose-gc --conditions=react-server --test --experimental-strip-types lib/phone/phones.test.ts`

## Rules

- **Worktrees:** use Worktrunk (`git-wt` on Windows where `wt` is Windows Terminal, `wt` on macOS/Linux) instead of raw `git worktree` commands. Create a worktree with `git-wt switch --create <branch>` (or `wt switch --create <branch>`), which runs `.config/wt.toml` to copy `.env` and `.env.local` (from `.worktreeinclude`) and run `pnpm install`. Clean up finished worktrees with `git-wt remove` (or `git-wt merge`). Keep worktree paths short on Windows so `node_modules/.pnpm` stays under the 260-character limit.
- Before you push, run `pnpm lint`, `pnpm test` and `pnpm build`. The pre-push hook (`.githooks/pre-push`, on after `pnpm install`) runs lint and test for you.
- Production is Vercel `bom1` with a Turso database in `aws-ap-south-1`. Pushes to `main` deploy.
- **Scheduler:** the OCI VM updates itself. The timers `emuly-scheduler-update@main` and `@dev` check every 3 min. After Vercel reports a successful deploy of the branch tip, they install that commit into `emuly-scheduler` (main) or `emuly-scheduler-beta` (dev). Do not deploy by hand. Check with `ssh oci-vm journalctl --user -u emuly-scheduler-update@main -n 5`. Manual steps, for a broken timer only: `deploy/vm/SCHEDULER.md` ("Update").
- **Schema:** add a new entry at the end of `MIGRATIONS` in `lib/data/migrations.ts`. Never edit an old entry.
- **Migrate production before you push** code that reads a new column. Vercel does not run migrations. Use the Turso CLI:
  ```sh
  turso db show emuly --url > url.txt
  turso db tokens create emuly --expiration 1d > token.txt
  node --experimental-strip-types scripts/migrate-database.ts url.txt token.txt
  ```
  Delete both files after. Check with `turso db shell emuly "SELECT max(version) FROM schema_migrations"`.
- Foreign keys can be off on a Turso connection. Code that deletes rows must delete child rows itself (see `lib/data/purge-deleted-phones.ts`). Phones are soft-deleted (`state = 'deleted'`).
- A test that needs a database uses `migrateForTest` or `openTestDatabase` from `lib/data/test-database.ts`. They copy a migrated schema, so each test does not run every migration again.
- Files that `node --test` loads must use relative imports with `.ts` extensions. The `@/` alias works only in Next.
- **Runner:** when you change `phone/runner/`, raise `RUNNER_VERSION` in `phone/runner/contracts.mjs` (the server and the runner both read it there). For a scrcpy upgrade, change `SCRCPY_VERSION` in `phone/runner/scrcpy-protocol.mjs` and the release and SHA in `phone/scripts/setup.sh`. After a change in `phone/ui-reader/UiReader.java`, run `phone/ui-reader/build.sh` (Linux, with `javac` and the Android SDK).
- **Skill:** when you change `content/skills/` or `content/agent/`, raise `AGENT_RUNBOOK_VERSION` in `lib/agent-runbook.ts`.
- Never log tokens, secrets, OAuth codes or user IPs. Encrypt new secret columns with `seal` from `lib/auth/crypto.ts` and add them to `lib/auth/reencrypt.ts`.
- Ask GitHub for no OAuth scope beyond `codespace`.
- **PR images and videos:** use only `pr-assets` in a folder `pr<number>/` (for example `pr66/demo.gif`). Never create per-PR branches for media or commit it to implementation branches, `dev` or `main`. Follow the [media instructions for direct and fork contributions](docs/contributor-verification.md#screenshots-and-recordings).
- **UI design choices: dev switch.** When the user must choose between designs, or check a UI state that is hard to reach, do not ask in words. Build each option and add a floating dev bar to switch between them:
  - Each option or state is a query parameter (for example `?appsDemo=off|empty|apps`). The page reads it only when `process.env.NODE_ENV === "development"`, so production never sees it.
  - The bar is a small client component fixed at the bottom of the screen, with a dashed amber border. It uses `router.replace` with `scroll: false`.
  - Add sample data for states the user cannot reach (phone off, empty list, full list), so each option can be judged with real-looking content.
  - Polish every option fully. A rough option is not a fair choice.
  - When the user picks one, delete the other options, their styles and their switch row in the same change. Keep only state previews that the user asks to keep.
