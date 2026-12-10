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
    E["GET /v1/phones/:id<br/>storage field"]
    K{{"EMULY_STORAGE_NOTICE<br/>off / shadow / on"}}
    K --> S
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
/** Free disk below this (in GB) shows a warning. It hides again above LOW_DISK_GB + 1. */
export const LOW_DISK_GB = 3;
```

Version history (keep this table in the same file as a comment):

| Version | Base image | Used disk | First phone |
|---|---|---|---|
| 1 | `universal:2` | ~20 GB | start |
| 2 | `base:3-ubuntu26.04` | ~9 GB | 8 Dec 2026 |

## 5. Detection on the phone (runner)

The runner decides the version in this order. The first rule that gives an answer wins.

1. **Version file.** `prebuild.sh` writes `PHONE_IMAGE_VERSION` to `~/.emuly-image-version`. The runner reads it as an integer.
2. **OS fingerprint.** If there is no file, the runner reads `VERSION_ID` from `/etc/os-release`. `26.04` means version 2. `20.04` (the `universal:2` image, verified) means version 1.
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
ALTER TABLE phones ADD COLUMN disk_total_mb INTEGER;   -- null: not reported yet
ALTER TABLE phones ADD COLUMN disk_checked_at TEXT;    -- ISO time of disk_free_mb
```

- All three columns are nullable with no default. Old rows stay valid.
- **Run the migration on production before the push** that reads the columns (AGENTS.md "Migrate production before you push").
- `runner-update.ts` already saves `runner_version` from `/health` "only on a change". Add the new values to the same write. Write `disk_free_mb` only when it changed by more than 256 MB, or when `disk_checked_at` is older than 10 min. This keeps Turso writes low.
- The start confirm in `phone-mutations.ts` also reads `/health`. Save the values there too, so a new phone has them at once.
- `image_version` never goes down. Use `max(coalesce(image_version, 0), ?)`, the same as `runner_version`. A broken read cannot mark a good phone as old.
- Add the columns to the `SELECT` in `lib/phone/phones.ts` and to the `Phone` type as `number | null`.

## 7. The decision function

The main rule: **show a message only when we are sure.** If anything is unknown, show nothing. A missed warning costs little, because the user still gets today's install error. A false warning makes the user delete a good phone, so it costs a lot.

One pure function in `lib/phone/storage-state.ts`, with no I/O and no clock (the caller passes `now`). It is table-driven and has a table test.

```ts
type Input = {
  imageVersion: number | null;   // from /health, null when not sure
  diskFreeMb: number | null;
  diskCheckedAt: string | null;  // ISO
  now: number;
};
type StorageState =
  | { kind: "none" }                     // show nothing (also every unknown case)
  | { kind: "old"; freeGb: number }      // old image and low disk: make a new phone
  | { kind: "full"; freeGb: number };    // current image and low disk: delete files or apps
```

Only three states. The earlier `outdated` badge and `android_full` state are removed: the badge nags users whose phone works, and Android storage already has its own clear error (`storage_full` from `INSUFFICIENT_STORAGE`).

| image_version | disk_free_mb | disk_checked_at | State |
|---|---|---|---|
| null | any | any | `none` |
| any | null | any | `none` |
| any | any | null or older than 30 min | `none` |
| 1 | < 3 GB | fresh | `old` |
| ≥ 2 | < 3 GB | fresh | `full` |
| any | ≥ 3 GB | fresh | `none` |

Rules:

- **Low threshold: 3 GB.** Lower than the first draft (5 GB). A user with 4 GB free can still work, so we do not warn them.
- **No hysteresis.** Free disk is saved only on a change of more than 256 MB or every 10 min, so the notice cannot flash. A second threshold would need stored state for little gain.
- **Fresh data only.** Values older than 30 min give `none`. A stopped phone shows nothing, because its disk cannot change while stopped and the user cannot act on it then.
- **Version above current** (an old server deploy) is treated as current. It never gives `old`.
- **Version 1 needs real proof.** The runner sends `1` only when `VERSION_ID` is exactly `20.04` and there is no version file. Any other case is `null`.

## 8. Error mapping for agents

Do **not** add a new error code. Agents and the CLI already know `storage_full`; a new code can break an agent that matches on codes.

Error bodies do not change. Many routes return `storage_full`, also install operations that fail later, so a field on each error would touch many paths. Instead, `GET /v1/phones/:id` gets one optional field (`storageView` in `lib/phone/phone-agent-api.ts`):

```json
{ "storage": { "state": "old", "free_gb": 2.1, "total_gb": 30 } }
```

- `storage` is present only when the switch is `on`, the phone is running, and `storageState()` gives `old` or `full`. Otherwise the phone body is the same as today.
- The skill text (`errors.md`, `## storage_full`) tells the agent to read `GET /v1/phones/:id` after a `storage_full` error. If `storage.state` is `"old"`, it tells the user and offers a new phone. `AGENT_RUNBOOK_VERSION` is `2026-12-10.1`.
- The agent must **ask the user** before it deletes a phone (product rule 2).

## 9. UI

Already built and hidden (`storage` is `null` in `app/(app)/app/phones/[id]/page.tsx`):

- `components/phone/storage-notice.tsx`: the notice above the tabs.
- `components/phone/host-specs.tsx`: the Disk tile shows "X GB free of Y GB" and turns amber.

To do:

1. Replace the `null` with `storageState(...)`, only when the flag is `on` (§10).
2. Use the real disk total from `/health`, not "32 GB".
3. Notice text must state facts only: "Only 2 GB left: older codespace image". It must not say "your phone is broken".
4. **Make a new phone** opens the create form with the old phone's settings. It never deletes the old phone. After the new phone is ready, the old phone shows a normal "Delete phone" link with the usual confirm dialog.
5. The user can close the notice. Closed means hidden for 7 days for that phone (a cookie, no DB write).

## 10. Kill switch, shadow mode and rollback

One server setting, `EMULY_STORAGE_NOTICE`, read in one place (`lib/phone/storage-state.ts`):

| Value | Effect |
|---|---|
| `off` (default when not set) | Values are saved. Nothing is computed for users. No UI, no `storage` field. |
| `shadow` | `storageState()` runs and its result is logged (§11). Users see nothing. |
| `on` | Notice, Disk tile and agent `storage` field are on. |

Rollback for each part:

| Part | How to roll back | User impact of rollback |
|---|---|---|
| UI and agent `storage` field | Set `EMULY_STORAGE_NOTICE=off` in Vercel and redeploy (about 2 min). | None. Pages look as today. |
| Server saves values | Revert the commit. | None. Columns stay, unused. |
| Runner `/health` fields | Revert and raise `RUNNER_VERSION`; the updater installs it. Or leave it: the server ignores fields it does not read. | None. |
| Prebuild version file | Leave it. Nothing reads it when the server code is reverted. | None. |
| Migration | Never roll back. Four nullable columns with no default do no harm. | None. |

Safety guards (why no user action can fail):

| Risk | Guard |
|---|---|
| Old runner has no new fields | All fields optional. Missing → `null` → `none`. |
| `statfs`, file or OS read throws | `try/catch` in the runner, `null` on failure. `/health` always answers `ok: true`. Test proves it. |
| `/health` gets slow | File and OS read once at start; `statfs` cached 60 s. Measure `/health` p50 before and after on one phone. |
| Migration not on production | Run it first (§11a step 1). |
| Old deploy writes a lower version | `max(coalesce(...))`. Version never goes down. |
| False "old" message | Needs exact `20.04` proof **and** fresh disk < 3 GB **and** flag `on` **and** shadow data checked first. |
| Create, start, stop, delete | No such path reads the new columns. The save in the start path is in its own `try/catch`, after the start succeeded; a failed save only logs. |
| Agent breaks on new error | No new code and no change to error bodies. `storage` is an extra optional field on the phone. |
| Turso writes | Write only on a real change: version change, or free disk change > 256 MB, or 10 min passed. |
| Play Store phones, self-host | Same code. Missing data shows nothing. |

## 11. Monitoring

Before `on`, and for 14 days after:

1. **Distribution query** (run daily in shadow, from Turso):
   ```sql
   SELECT image_version, count(*),
          sum(disk_free_mb < 3072) AS low,
          min(disk_free_mb), max(disk_free_mb)
   FROM phones WHERE state != 'deleted' AND disk_checked_at > datetime('now','-1 day')
   GROUP BY image_version;
   ```
   Expected: version 1 phones are made before 8 Dec 2026 14:47 IST; version 2 phones are made after. Any phone where `created_at` and `image_version` disagree is a detection bug. Fix it before `on`.
2. **Cross-check query**: phones with `image_version = 1` and `created_at` after 8 Dec 2026 14:47 IST must be 0. Phones with `image_version = 2` and `created_at` before that time must be 0, unless the user recreated the codespace.
3. **Shadow log**: in `shadow` and `on`, the runner updater logs one line when a phone's state changes: `[storage] <phone id>: <state> image=<v> free_mb=<n>`. No IP, no token. Read it on the VM: `ssh oci-vm journalctl --user -u emuly-scheduler --since today | grep storage`.
4. **Outcome**: count `storage_full` errors per day, split by `image_version`. After `on`, errors on version 1 phones should fall as users make new phones.
5. **Health latency**: runner `/health` p50 and p95 before and after the runner change.
6. **Stop rule**: if any false `old` is found (a version-2 phone shown `old`), set the flag to `off` at once, then fix.

## 11a. Rollout order

1. Migration on production. No code reads it yet.
2. Runner change (new `/health` fields) and the prebuild version file. Raise `RUNNER_VERSION`. The updater installs it on idle phones.
3. Server saves the values. Flag `off`. Check the §11 queries for 3 days.
4. Flag `shadow`. Check the shadow log for 3 days. The cross-check must be 0.
5. Flag `on`. Watch §11 for 14 days.
6. Skill text and `AGENT_RUNBOOK_VERSION`, together with step 5.

Each step works alone. If a step shows a problem, stop there or go back one step. No earlier step changes anything users see.

## 11b. Design review (design-principles)

| Principle | Finding | Change made |
|---|---|---|
| Functional core, imperative shell | Decision logic could spread into page, list and error code. | One pure `storageState()` with `now` passed in. Runner and DB are the shell. |
| Table-driven | First draft had 6 states and many branches. | 3 states, one table, one table test. |
| Information hiding | Callers could read raw columns and decide on their own. | Only `storage-state.ts` reads the columns and the flag. Callers get a state. |
| Fail safe at the boundary | `/health` input is external data. | Parse each field: integer in range or `null`. Never trust a string. |
| DRY of knowledge | Threshold and version would be in many places. | `LOW_DISK_GB`, `PHONE_IMAGE_VERSION` in one file. The UI imports them. |
| Reversibility | A new error code is a contract we cannot take back. | Optional `storage` field on the phone instead. Kill switch for all user-facing parts. |
| ETC | Next image change must be cheap. | Raise one number, add one OS mapping. No UI change. |
| Crash loud vs. fail safe | Here a silent `null` is correct: a wrong warning is worse than none. Every `null` is still logged in the runner log (not to users), so bugs stay visible. | Runner logs read failures once per start. |

## 12. Future image changes

To ship image version 3:

1. Change the devcontainer image.
2. Raise `PHONE_IMAGE_VERSION` to `3` and add a row to the version table.
3. If the OS release changes, add its mapping to runner rule 2.
4. Add a changelog line.

All version-2 phones then show the old-image notice when their disk is low. No new UI code.

Possible later work:

- An `image_reason` text per version (for example "Lighter image, 11 GB more free"), shown in the notice.
- A "required" flag for a version that must be recreated (for example a security fix). Then the notice shows for all older phones, not only on low disk. It still never blocks the phone.
- Copy apps or files from the old phone to the new one.

## 13. Verified in real codespaces (10 Dec 2026)

Test account `arnab-naalandaai`. One new phone was made from `main` with the prebuild. Both test codespaces are deleted.

| Assumption | Result | Evidence |
|---|---|---|
| A file in `~` written by `onCreateCommand` stays in the prebuild | **True** | `~/.emuly-image` and `~/.emuly-prebuild` have the prebuild time (8 Dec 19:26), not the create time |
| New image OS is Ubuntu 26.04 | **True** | `/etc/os-release`: `VERSION_ID="26.04"` |
| Old image OS differs | **True: Ubuntu 20.04** | Registry labels of `universal:2` (version 2.13.1): `org.opencontainers.image.version=20.04` |
| New phone free disk | **20.1 GB free of 30.5 GB** | `df`: 20588 MB free, 31182 MB total. Plan said "32 GB"; use the reported total, not a constant |
| `fs.statfsSync("/")` works | **True** | Node v26.14.0 gives 20587 / 31182 MB, the same as `df` |
| `/` and `/workspaces` share one disk | **True** | Same size and free space. So `/workspaces` files also fill `/` |
| `/tmp` is a separate disk | **True, 120 GB** | `/dev/sdb1`. Files in `/tmp` do not count in `/` free space |
| Play Store phones use the same base | **True** | `.devcontainer/phone-playstore/devcontainer.json` uses `base:3-ubuntu26.04` |
| Old image OS, user and Node (run in a Docker Sandboxes cloud sandbox, `docker run -u codespace universal:2`) | **Ubuntu 20.04.6, user `codespace`, `HOME=/home/codespace`, Node v22.15.0** | `VERSION_ID="20.04"`. `fs.statfsSync("/")` works. Image is 15.0 GB unpacked, which is why old phones had only about 8 GB free |
| We can make an old-image phone to test | **False** | `universal:2` now fails to build: "no space left on device" while it writes `torch` (layers 3.84 GB compressed). It falls back to an Alpine recovery container |
| We can start an existing old phone | **Not tested** | Old phones in `blacknut1803` and `ditipriya02` returned HTTP 402 "billing issue" on start |

New facts the plan must use:

1. **`~/.emuly-image` already exists.** It holds the Android system image name, and `setup.sh` reads it. Do not reuse it. Use a new file, `~/.emuly-image-version`.
2. **The home folder differs.** `universal:2` runs as user `codespace` (`/home/codespace`). The new image runs as `vscode` (`/home/vscode`). So the runner must read `$HOME`, never a fixed path. The user name is also a third signal for version 1.
3. **Version rule 2 is exact.** `VERSION_ID` `20.04` means version 1, and `26.04` means version 2. Any other value is `null`.
4. **Android has its own 6 GB data partition** (`disk.dataPartition.size = 6442450944`, `disk.dataPartition.path = <temp>`). On a new phone, Android fills before the codespace disk does. So `INSUFFICIENT_STORAGE` with plenty of disk is the common case. It keeps today's `storage_full` error and needs no new state.
5. **A failed create can give an Alpine recovery container.** It has `RECOVERY-REASON-FILE` in `/workspaces/.codespaces/.persistedshare/` and no Android. The runner never starts there. This is a separate issue, but the error is worth showing to the user.

Still open:

1. Where `<temp>` puts the Android data while the emulator runs: `/tmp` (the 120 GB disk) or `/`. This decides whether app installs reduce `disk_free_mb`. Check on a booted phone.
2. A real old phone is not tested: the test accounts with old phones have no Codespaces billing until next month. This is accepted. Image facts are verified in a sandbox, and free disk on old phones (about 8.5 GB) was measured before in `docs/play-store-storage.md`. Rollout step 3 (save values, no UI) checks the real values of users' old phones in Turso before any UI shows them.
4. No new version-1 phone can appear: without its old prebuild, `universal:2` no longer builds on a 32 GB phone. So the set of version-1 phones only gets smaller.
3. Decided: no badge for an old phone with enough disk (§7).
