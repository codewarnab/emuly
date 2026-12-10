# Phone image versions and low storage

Status: plan, not built. Written 10 Dec 2026.

## 1. The problem

- A phone is a GitHub codespace. Its disk and its base image are fixed when the codespace is created.
- On 8 Dec 2026 (commit `787a5b7`), `.devcontainer/phone/devcontainer.json` changed from `universal:2` to `mcr.microsoft.com/devcontainers/base:3-ubuntu26.04`.
- Used disk fell from about 20 GB to about 9 GB on the 32 GB disk. Old phones have about 8 GB free (`docs/play-store-storage.md`).
- No runner update and no restart can change the base image. Only a new phone gets the new image.
- Today nothing records which image a phone has, and nothing reads free disk. Users and agents see only a failed install.

## 2. Goals

1. Know the image version of each phone, with no guess where we can avoid one.
2. Know the free disk of each phone.
3. Tell the user and the agent the correct fix: make a new phone, delete files, or uninstall apps.
4. Next time the image changes, raise one number. No other code changes.
5. **No user action may fail because of this feature.** Create, start, stop, delete, install and stream work as before, also when every new value is missing.

## 3. Architecture

```mermaid
flowchart LR
  subgraph Codespace["Codespace (one phone)"]
    PB["prebuild.sh<br/>writes ~/.emuly-image-version"] --> F[("version file")]
    OS[("/etc/os-release")]
    R["runner.mjs<br/>GET /health"]
    F --> R
    OS --> R
    D[("statfs /")] --> R
    A["adb install / file write"] -->|ENOSPC / INSUFFICIENT_STORAGE| R
  end

  subgraph Server["Vercel bom1 + VM scheduler"]
    U["runner-update.ts<br/>(already reads /health)"]
    M["phone-mutations.ts<br/>(start confirm)"]
    S["storageState()<br/>pure function"]
    E["error mapper<br/>phone_image_outdated / storage_full"]
  end

  DB[("Turso phones<br/>image_version<br/>disk_free_mb<br/>disk_checked_at")]

  R -->|"/health JSON<br/>(optional fields)"| U
  R --> M
  U -->|write only on change| DB
  M --> DB
  DB --> S
  S --> UI["Phone page:<br/>Disk tile + StorageNotice<br/>Phone list badge"]
  R -->|error code| E
  E --> AG["Agent /v1 + CLI<br/>skill text"]
  S --> E
```

Data flow in words:

1. The prebuild writes the image version to a file on the phone.
2. The runner reads the file, the OS release and free disk, and adds them to `/health`.
3. The server already calls `/health` (runner updater and start confirm). It saves the new values in `phones`.
4. One pure function, `storageState()`, turns the saved values into a state. The page, the list and the agent errors all use it.

## 4. Version source

`lib/shared/phone-images.ts` gets one constant:

```ts
/** Raise when the phone base image changes in a way that users must recreate their phone for. */
export const PHONE_IMAGE_VERSION = 2;
/** Free disk below this (in GB) shows a warning. */
export const LOW_DISK_GB = 5;
```

Version history (keep this table in the same file as a comment):

| Version | Base image | Used disk | First phone |
|---|---|---|---|
| 1 | `universal:2` | ~20 GB | start |
| 2 | `base:3-ubuntu26.04` | ~9 GB | 8 Dec 2026 |

## 5. Detection on the phone (runner)

The runner decides the version in this order. The first rule that gives an answer wins.

1. **Version file.** `prebuild.sh` writes `PHONE_IMAGE_VERSION` to `~/.emuly-image-version`. The runner reads it as an integer.
2. **OS fingerprint.** If there is no file, the runner reads `VERSION_ID` from `/etc/os-release`. `26.04` means version 2. The `universal:2` image uses an older Ubuntu, so it means version 1.
3. **Unknown.** If both fail, the runner sends `image_version: null`. It never guesses.

Rule 2 covers phones made between 8 Dec and the release, which have the new image but no file. It is exact, so we do not need the old "more than 15 GB free" guess.

Free disk: the runner calls `fs.statfs("/")` and sends `disk_free_mb` and `disk_total_mb` (integers). On any error it sends `null`.

New `/health` fields (all optional):

```json
{ "image_version": 2, "image_source": "file", "disk_free_mb": 20480, "disk_total_mb": 32768 }
```

Rules for the runner code:

- Read the file and `os-release` once at start, and cache them. They do not change while the codespace runs.
- Read `statfs` at most once every 60 s, and cache it. `/health` is called often and must stay fast.
- Wrap each read in `try/catch`. A failure gives `null`, never an exception. `/health` must always answer.
- Raise `RUNNER_VERSION` in `phone/runner/contracts.mjs`.

Where the version file lives: check that a file in `~` written by `onCreateCommand` stays in the prebuild snapshot. If it does not, write it to `/workspaces/.emuly-image-version`. Rule 2 still works if this file is lost.

## 6. Storage on the server

New migration, at the end of `MIGRATIONS` in `lib/data/migrations.ts`:

```sql
ALTER TABLE phones ADD COLUMN image_version INTEGER;   -- null: not reported yet
ALTER TABLE phones ADD COLUMN disk_free_mb INTEGER;    -- null: not reported yet
ALTER TABLE phones ADD COLUMN disk_checked_at TEXT;    -- ISO time of disk_free_mb
```

- All three columns are nullable with no default. Old rows stay valid.
- **Run the migration on production before the push** that reads the columns (AGENTS.md "Migrate production before you push").
- `runner-update.ts` already saves `runner_version` from `/health` "only on a change". Add the new values to the same write. Write `disk_free_mb` only when it changed by more than 256 MB, or when `disk_checked_at` is older than 10 min. This keeps Turso writes low.
- The start confirm in `phone-mutations.ts` also reads `/health`. Save the values there too, so a new phone has them at once.
- `image_version` never goes down. Use `max(coalesce(image_version, 0), ?)`, the same as `runner_version`. A broken read cannot mark a good phone as old.
- Add the columns to the `SELECT` in `lib/phone/phones.ts` and to the `Phone` type as `number | null`.

## 7. The decision function

One pure function in `lib/phone/storage-state.ts`, with a table test.

```ts
type Input = { imageVersion: number | null; diskFreeMb: number | null; diskCheckedAt: string | null; androidFull?: boolean };
type StorageState =
  | { kind: "ok" }
  | { kind: "unknown" }
  | { kind: "old"; freeGb: number }        // old image and low disk: make a new phone
  | { kind: "full"; freeGb: number }       // current image and low disk: delete files
  | { kind: "android_full" }               // disk OK, Android data partition full: uninstall apps
  | { kind: "outdated"; freeGb: number };  // old image, disk OK: optional, quiet hint only
```

| image_version | disk free | Android full | State | UI | Agent error |
|---|---|---|---|---|---|
| null | any | no | `unknown` | nothing | unchanged |
| null | < 5 GB | no | `full` | "Storage is almost full" | `storage_full` |
| < current | < 5 GB | any | `old` | "Only X GB left: older codespace image" + **Make a new phone** | `phone_image_outdated` |
| < current | ≥ 5 GB | no | `outdated` | small "Update" badge in the list only | unchanged |
| = current | < 5 GB | any | `full` | "Storage is almost full" + **Open Apps** | `storage_full` |
| any | ≥ 5 GB | yes | `android_full` | "Android storage is full" + **Open Apps** | `storage_full` |
| = current | ≥ 5 GB | no | `ok` | nothing | unchanged |
| > current | any | any | treat as current | as current row | as current row |

Rules:

- Missing data never shows a warning. `unknown` shows nothing.
- `disk_checked_at` older than 24 h: show the value with "last checked" text, and do not use it for agent errors.
- A version higher than this server knows (an old deploy, for example the VM scheduler before its update) counts as current. It never shows "old".

## 8. Error mapping for agents

Today: ENOSPC is mapped in `phone/runner/runner.mjs:358`, and `INSUFFICIENT_STORAGE` in `phone/runner/apps.mjs:35`. Both give `storage_full`.

New: the server maps the runner error with `storageState()`:

- `storage_full` + state `old` → `phone_image_outdated`, with message: "This phone uses an older image with less free storage. Ask the user to make a new phone and delete this one."
- All other cases keep `storage_full`.
- The `/v1` response keeps the HTTP status it has today. Only the `code` and message change. Agents that do not know the new code still see an error with a clear message.
- Update the skill text in `content/skills/emuly-playbook/` (errors table) and raise `AGENT_RUNBOOK_VERSION` in `lib/agent-runbook.ts`.
- The agent must **ask the user** before it deletes a phone (product rule 2). It may create the new phone itself.

## 9. UI

Already built and hidden (`storage` is `null` in `app/(app)/app/phones/[id]/page.tsx`):

- `components/phone/storage-notice.tsx`: the notice above the tabs.
- `components/phone/host-specs.tsx`: the Disk tile shows "X GB free of 32 GB" and turns amber.

To do:

1. Replace the `null` with `storageState(phone)`.
2. Phone list: a small "Update" badge for states `old` and `outdated`.
3. **Make a new phone** opens the create form with the old phone's settings filled in (device preset, Play Store, location). After the new phone is ready, offer "Delete the old phone" with a confirm dialog. Never delete it without a click.
4. Text for state `android_full`: "Android storage is full" / "Uninstall apps you do not need."

## 10. How we make sure nothing breaks

| Risk | Guard |
|---|---|
| Old runner has no new fields | All fields optional. Missing → `null` → state `unknown` → no UI, no error change. |
| `statfs` or file read throws | `try/catch` in the runner. `/health` always answers with `ok: true`. |
| `/health` gets slow | Cache: file and OS once at start, `statfs` once per 60 s. Measure `/health` time before and after. |
| Migration not on production | Run it before the push. Code reads columns only through the `SELECT` list, which ships after. |
| Old deploy (VM scheduler) writes a lower version | `max(coalesce(...))` on write. Version never goes down. |
| Wrong "old" label scares a user | "old" needs a real version below current **and** low disk. Unknown never shows it. |
| Create or start depends on new data | It never does. No create, start, stop or delete path reads the new columns. They only feed the notice, the badge and the error code. |
| Agent does not know `phone_image_outdated` | Same HTTP status as `storage_full`. Message tells the agent what to do. |
| Too many Turso writes | Write only on a real change (§6). |
| Play Store image phones | Same detection. `.devcontainer/phone-playstore/devcontainer.json` uses the same base, and its prebuild writes the same file. Check both images. |
| Self-host (`deploy/selfhost/`) | Same columns and code. Missing data shows nothing. |
| Codespace deleted on GitHub | No `/health` answer. Values stay as last saved. No new warning. |

Test plan:

1. `lib/phone/storage-state.test.ts`: one table test for every row in §7, plus stale time and version above current.
2. Runner test: `/health` with no file, with a bad file (`abc`), with `statfs` failing. Each still returns `ok: true`.
3. `runner-update` test: writes on change only, never lowers `image_version`.
4. Error map test: `storage_full` + old → `phone_image_outdated`. Everything else unchanged.
5. Local, with `pnpm dev` on http://localhost:4321: one old phone (made before 8 Dec), one new phone. Check the Disk tile, the notice, the badge and an agent install that fills the disk.
6. Create, start, stop and delete a phone after the change, on both images. They must work as before.
7. `pnpm lint`, `pnpm test`, `pnpm build` before the push. Show the diff before the push to `main`.

## 11. Rollout order

1. Migration on production (no code reads it yet).
2. Push the runner change. The runner updater installs it on idle phones over time.
3. Push the server change that saves the values (no UI yet). Check the values in Turso for a few phones.
4. Push the UI and the error mapping, and the skill update.
5. Changelog line (already there: "delete your old phones and make new ones to free up storage").

Each step works alone. If a step fails, stop there. The earlier steps cause no change for users.

## 12. Future image changes

To ship image version 3:

1. Change the devcontainer image.
2. Raise `PHONE_IMAGE_VERSION` to `3` and add a row to the version table.
3. If the OS release changes, add its mapping to runner rule 2.
4. Add a changelog line.

All version-2 phones then show the old-image notice when their disk is low, and the "Update" badge always. No new UI code.

Possible later work:

- An `image_reason` text per version (for example "Lighter image, 11 GB more free"), shown in the notice.
- A "required" flag for a version that must be recreated (for example a security fix). Then the notice shows for all older phones, not only on low disk. It still never blocks the phone.
- Copy apps or files from the old phone to the new one.

## 13. Open questions

1. Does a file written to `~` in `onCreateCommand` stay in the prebuild? (Decides the path in §5.)
2. The exact `VERSION_ID` of `universal:2`. Check one old phone.
3. Should `outdated` (old image, disk OK) show a badge, or nothing until disk is low?
