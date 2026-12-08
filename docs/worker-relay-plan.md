# Plan: serve the hot agent routes from a Cloudflare Worker, same URLs (5 Dec 2026)

Data and options: `docs/hosting-options.md`.

## 1. Goal

In 7 days, `adb`, `ui`, `GET /v1/phones/{id}`, uploads, `screenshot` and `apps` used about 30 of 33 Vercel function-hours. APK uploads and `adb` output carried most bytes.

The goal: these calls skip Vercel. A Cloudflare Worker at the edge nearest the user checks the key and sends the command to the phone.

**Agents see no change.** The URLs, headers, request bodies and responses stay the same. There is no redirect, no new call and no skill change. The CLI does not change.

Targets:
- Vercel function-hours for the hot routes: down by 90 % or more.
- Latency per `adb` call: lower, because the `bom1` hop and the Dev Tunnels setup go away.

## 2. What already exists

| Piece | File | Today |
|---|---|---|
| Public direct port 8791 on each codespace | `phone/runner/direct-server.mjs` | Serves `/stream` (video), `PUT /adb` (big uploads), chunk uploads |
| HMAC tickets, nonce store, rate limiter | `phone/runner/direct-ticket.mjs` | Video, upload and chunk tickets |
| Per-codespace key from `EMULY_DIRECT_SECRET` | `lib/phone/direct-ticket.ts` (`phoneDirectKey`) | Emuly stores no key per phone |
| Make port 8791 public | `lib/phone/direct-stream.ts` (`waitForDirectPort`) | Used by video and uploads |
| Agent key check | `lib/auth/agent.ts` (`authenticateAgent` → `findAgentKey`, sha256 of the key) | Runs on Vercel |
| Private runner port 8790 over Dev Tunnels | `lib/phone/phone-runner.ts` | All `adb`, `ui`, `apps` calls go this way today. It needs the user's GitHub token and Node-only libraries |

## 3. Architecture

### Today

```mermaid
flowchart LR
  A[Agent / CLI] -- "every adb, ui call" --> V[Vercel bom1<br/>function waits]
  V -- "check key, find phone" --> T[(Turso<br/>ap-south-1)]
  V -- "Dev Tunnels + GitHub token" --> R8790[Runner :8790<br/>private]
  R8790 --> P[Android emulator]
```

### After

```mermaid
flowchart LR
  A[Agent / CLI<br/>same URL: emuly.../v1/...] --> CF{Cloudflare<br/>nearest edge}
  CF -- "hot routes with Bearer key" --> W[Worker]
  CF -- "all other routes,<br/>dashboard, cookies" --> V[Vercel bom1<br/>unchanged]
  W -- "cache miss only:<br/>key hash → phone → codespace" --> T[(Turso<br/>read-only token)]
  W -- "signed per-request ticket" --> R8791[Runner :8791<br/>public, checks ticket]
  R8791 --> P[Android emulator]
  W -- "phone not ready, port closed,<br/>or any doubt" --> V
  W -. "batched usage counts every 60 s" .-> V
```

How one `adb` call works:
1. The agent sends `POST /v1/phones/{id}/adb` with its key, as today.
2. Cloudflare matches the route and runs the Worker.
3. The Worker hashes the key and reads its cache. On a miss, it reads Turso once: key valid, phone owned by that user, phone `ready`, codespace name.
4. The Worker signs a 30 s ticket with the per-codespace key. It sends the same body to `<codespace>-8791.app.github.dev/adb`.
5. The runner checks the ticket and runs the command. The Worker streams the answer back unchanged.
6. **Fallback:** if anything is unsure (cache says not ready, port 8791 closed, runner refuses, Turso error), the Worker passes the original request to Vercel. The agent gets the same answer as today, only slower.

## 4. Routes the Worker takes

| Route | Phase |
|---|---|
| `POST /v1/phones/{id}/adb` | 1 |
| `GET /v1/phones/{id}/ui` | 1 |
| `GET /v1/phones/{id}/screenshot` | 2 |
| `GET /v1/phones/{id}/apps`, `POST /v1/phones/{id}/apps/open` | 2 |
| `PUT /v1/phones/{id}/app-installs/{op}/content` | 2 |
| `GET /app/phones/{id}/screen.png` (cookie auth) | 3 |

Requests with no Bearer key (dashboard cookies) go to Vercel until phase 3. Create, start, stop, delete, keys and approvals always stay on Vercel.

## 5. The Worker

Location: `workers/edge/` in this repo, deployed with `wrangler`.

**Secrets (Worker secrets, encrypted by Cloudflare):**
- `EMULY_DIRECT_SECRET`: to derive the per-codespace key and sign tickets. Same value as on Vercel.
- `TURSO_READ_TOKEN`: a read-only Turso token. The Worker never writes to Turso.

**Cache (in-memory per isolate, 30 s):**
- Key: sha256 of the agent key + phone id. Never the key itself.
- Value: user id, codespace name, phone state, key expiry.
- 30 s means a revoked key or a stopped phone works for at most 30 s. Delete and stop also tell the runner to drop tickets (see section 6), so a stopped phone refuses at once.

**Rules:**
- Builds the target host only from a valid codespace name (shared check from `lib/shared/codespace-name.ts`) and port 8791. It can never reach another host.
- Streams bodies; does not buffer uploads.
- Never logs keys, tickets or IPs.
- Runs at the edge nearest the user (default). Do **not** turn on Smart Placement.
- `last_used_at` for the key: the Worker does not write it. The runner usage batch (section 6) carries it to Vercel.

**Cost** (from the web check): the Worker bills CPU time only, not wait time. About 1–2 ms CPU per call. 20,000 calls/week is far below the 30 million CPU ms included. No Durable Objects.

## 6. Runner changes (`phone/runner/`)

1. `direct-ticket.mjs`: `signCommandTicket`, `verifyCommandTicket`. Payload: codespace, phone id, route, body sha256, `exp` = now + 30 s, nonce. One ticket per request, one use.
2. `direct-server.mjs`: add `POST /adb` (JSON), `GET /ui`, `GET /screenshot`, `GET /apps`, `POST /apps/open` on 8791. Each calls the same handler as on 8790, so the answers are byte for byte the same.
3. Revoke: a stop or delete on Vercel already calls `revokeDirect`; extend it to clear the command nonce store and refuse until a new start.
4. Usage counts: count calls, bytes and agent key hashes in memory; send one batch every 60 s to `POST /api/runner/events`. The server writes `diagnostic_api`, `diagnostic_api_bytes` (with `client = edge`) and `last_used_at`.
5. Raise `RUNNER_VERSION` in `phone/runner/contracts.mjs`.

## 7. Server and shared code changes

1. **One shared module** for the checks both sides use: key hash lookup SQL, phone-ready check, codespace name check, ticket signing. Put it in `lib/edge/` with no Node-only imports, so Vercel and the Worker run the same code. This stops the two copies drifting apart.
2. `/api/runner/events`: accept the usage batch.
3. Keep every Vercel route as it is. It is the fallback.
4. Rate limits: the per-key mutation limit stays on Vercel. The Worker adds a Cloudflare rate rule per key hash and IP for the hot routes.

## 8. DNS and routing

1. Move the emuly domain's DNS to Cloudflare, proxied, with Vercel as the origin. Vercel supports this setup; turn off Cloudflare caching for `/v1` and `/app`.
2. Worker routes only for the paths in section 4. All other paths go straight to Vercel.
3. Rollback: remove the Worker routes. Traffic returns to Vercel at once.

## 8b. Cloudflare KV mirror for far users

Turso has one region (`aws-ap-south-1`). Turso multi-region edge replicas (Data Edge) are deprecated for new users. Embedded replicas need a file system, which a Worker does not have. So the Worker reads a small mirror in Cloudflare KV, at the nearest edge.

**What KV holds** (namespace `emuly-edge`):

| KV key | Value | Written by |
|---|---|---|
| `k:<sha256 of agent key>` | user id, key expiry, scopes | Vercel on key create; deleted on revoke |
| `p:<phone id>` | owner user id, codespace name, state | Vercel on create, start, stop, delete, state change |

Never the key itself, no tokens, no IPs.

**Read order in the Worker:** isolate cache (30 s) → KV → Turso. A KV miss reads Turso and writes the result back to KV with a TTL of 1 h.

**Write rules:**
- One helper, `lib/edge/kv-mirror.ts`, writes and deletes KV records. Every code path that changes keys or phones calls it, so no path forgets.
- Vercel writes after the response with `waitUntil`. A failed write costs one slow call, never wrong data, because Turso stays the source of truth.
- The Vercel token is a Cloudflare API token with KV write on `emuly-edge` only. Store it as `CLOUDFLARE_KV_TOKEN` and never log it.

**Safety:**
- KV can take up to about 60 s to reach all regions. So a revoked key can still work for up to about 60 s on a running phone.
- Stop and delete also revoke at the runner (section 6), so a stopped or deleted phone refuses at once, whatever KV says.
- State in KV is a hint. If the runner refuses, the Worker falls back to Vercel.

**Measure:** cache miss rate, KV hit rate and p50/p95 latency by Cloudflare colo, before and after.

## 9. Separate fix: `GET /v1/phones/{id}` waits (6.1 h)

This route waits up to 150 s for a phone state. Phase 0: cap the wait at about 25 s and return the current state with `retry_after`. Check that the CLI and the skill already loop on this; if not, this one change needs a CLI update. Later, the Worker can answer this route from Turso.

## 10. Steps and order

| Step | Work | Size |
|---|---|---|
| 0 | Cap the wait in `GET /v1/phones/{id}` | S |
| 1 | Shared `lib/edge/` module, tests | M |
| 2 | Command ticket + `POST /adb`, `GET /ui` on 8791, runner usage batch | M |
| 3 | Worker for `adb` and `ui` with fallback to Vercel; test on a `workers.dev` URL first | M |
| 4 | DNS to Cloudflare; Worker routes for phase 1 | S |
| 5 | Phase 2 routes (`screenshot`, `apps`, uploads) | M |
| 6 | KV mirror (section 8b): helper, writes on every key and phone change, Worker read order | M |
| 7 | Phase 3: cookie routes (`screen.png`) and later video relays | M |

Each step ships alone. Until step 4, agents see nothing.

## 11. Testing

- Unit: ticket sign/verify (expired, reused nonce, wrong codespace, wrong route, body hash mismatch); Worker host check (refuse a name with dots or another host); same answer from 8790 and 8791 for the same command.
- Local: Worker in `wrangler dev` against `pnpm dev` and a real test phone; compare responses with the Vercel route.
- Fallback: close port 8791 and stop the phone; the agent must get the same answer as today.
- `pnpm verify:push` on a production build.
- Measure: `diagnostic_api` hours per route and the Vercel usage page, one week before and after.

## 12. Risks

| Risk | Mitigation |
|---|---|
| A secret now lives in the Worker | Cloudflare encrypted secrets; read-only Turso token; no logs; rotate with `lib/auth/reencrypt.ts` flow |
| Revoked key works up to 30 s | Short cache; stop/delete also revoke at the runner |
| Turso trip from far users (US → Mumbai ~200 ms) | KV mirror at the nearest edge (section 8b); Turso only on a KV miss |
| KV is late by up to ~60 s | Revoked key works up to ~60 s on a running phone; stop and delete revoke at the runner at once |
| Two copies of the auth logic | One shared `lib/edge/` module, one test suite |
| GitHub limits public port traffic | Watch errors; fallback to Vercel stays |
| Cloudflare in front of Vercel breaks something | Routes only on hot paths; rollback by removing routes |
| Diagnostics lose data | Runner usage batch |
| Self-host without `EMULY_DIRECT_SECRET` or without Cloudflare | No Worker; everything stays on the server as today |
