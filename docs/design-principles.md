# Design principles

Use this page when you define a task, plan a change or review one. The goal is
code that the next person can read, trust and change safely.

These principles are guidance, not extra acceptance criteria. Pick the ones that
have a real effect on your change, usually three to seven, and skip the rest.
If the code shows a better way, use it and say why in the PR.
The [product rules](../AGENTS.md#product-rules) come first when they conflict.

| Principle | Ask yourself |
| --- | --- |
| **One source of truth (DRY)** | Does this rule, limit, list or message already exist? Extend its owner. Keep similar code apart when it describes different rules that can change separately. |
| **Module boundary** | Which module owns this decision? Keep its interface small and its details hidden. Avoid wrappers that only pass arguments on. |
| **Pure logic apart from I/O** | Can the decision be a function that a test calls without mocks? Keep network, database, adb and clock work in the code around it. |
| **Fail fast, fail loud** | Is input checked where it enters? Does every failure reach the caller with its cause? An unknown result must not become `false`, `null` or a default. |
| **Contract** | What must be true before the call? What does the caller always get after it, including on failure? Consider order, cleanup and ownership. |
| **Right pattern** | Would a table replace a long `if` chain, or a state machine replace several flags? Add a pattern only when the code already has that shape. |
| **Small enough to read** | Is the function already long or deeply nested? Move the new decision out of it. Use early returns, and group parameters when there are more than four. |
| **Feature stays together** | Do the new code and its test live beside the code they belong to? |
| **Reversible choice** | Is a vendor, tool, limit or timeout likely to change? Keep it behind one adapter or constant. |
| **Comments say why** | Would a reader wonder why the code does this? Record the reason, not a description of the code. |
| **No dead code** | Which branch, flag, helper or text does this change make unused? Delete it after you check that no older client needs it. |
| **Old copies** | Does an installed CLI, a deployed runner, an installed skill or a saved phone affect this? See below. Skip this for server-only and dashboard-only changes. |

## Code that runs outside the server

A server deploy reaches every user at once. The CLI, the runner and the skill are
copies on other machines, so an old copy can keep calling for a long time.

- Put rules, limits and advice on the server when it has the facts it needs. Keep
  the CLI and runner for work that must happen there.
- Detect an optional runner feature through `CAPABILITIES` in
  [health.mjs](../phone/runner/health.mjs) and its entry in
  [PHONE_ACTIONS](../lib/phone/phone-actions.ts). Avoid new version comparisons.
- Make new fields optional. A missing field keeps its old meaning.
- Raise the existing version when its files change, as the
  [project rules](../AGENTS.md#rules) describe. Do not invent a new version number
  for something that only the server uses.

## How to write design guidance for an issue

Name real files and functions, and give the consequence for this task. Put the most
important principle first. Leave out any principle that you can only state in general.

- Too general: "Follow DRY and keep the code modular."
- Useful: "**One source of truth (DRY):** Add the new code to `ERROR_CODES` in
  `lib/error-codes.ts`. Do not keep a second list in the runner."
