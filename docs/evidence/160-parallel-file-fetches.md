# Issue 160 evidence: parallel file fetches

Base revision: `b3292c6` (`main`).
Environment: Linux sandbox, Node `v24.22.1`, dependencies installed with `pnpm`.
Focused test command:

```bash
node --expose-gc --conditions=react-server --test --test-timeout=5000 --experimental-strip-types lib/phone/file-fetch.test.ts
```

## Requirement results

| ID | Expected | Actual | Evidence | Command to reproduce |
| --- | --- | --- | --- | --- |
| 160-A1 | 1 starts, 9 get `operation_active` | Passed on branch. The same test fails on base `b3292c6` (base run: 13 pass, 2 fail). | `lib/phone/file-fetch.test.ts`: "Concurrent creates: one starts, the rest get operation_active" | Focused test command above |
| 160-A2 | Same key gives the same download; other input gets `key_conflict` | Passed on branch. The concurrent same-key test fails on base `b3292c6`. | `lib/phone/file-fetch.test.ts`: "Concurrent creates: the same key returns one fetch, another input gets key_conflict" | Focused test command above |
| 160-A3 | A failed check frees the place | Passed for each later check (`phone_not_ready`, `storage_full`, `dest_exists`) and when `exists` throws, including concurrent `storage_full` failures. | `lib/phone/file-fetch.test.ts`: "A failed check frees the place for the next create", "An exists error frees the place for the next create", "Concurrent storage_full failures stay storage_full, not operation_active" | Focused test command above |
| 160-A4 | 6 starts each minute still works | Passed. | `lib/phone/file-fetch.test.ts`: "Limits: input checks, a phone that is not ready, and 6 starts a minute" | Focused test command above |
| 160-A5 | Same results on a real phone through `/v1` | Not tested: no Android phone or Codespace was available in this environment. | — | Phone procedure in issue #160 |
| 160-A6 | `RUNNER_VERSION` raised and shown by `/health` | `RUNNER_VERSION` raised from 120 to 121 in `phone/runner/contracts.mjs`. The `/health` output on a phone was not checked. | `phone/runner/contracts.mjs` diff | — |
| 160-A7 | `pnpm lint`, `pnpm test`, `pnpm build` pass | `pnpm lint` passed with 0 errors. Full `pnpm test` passed on a rerun; the first run had one unrelated timing-sensitive failure. Focused test: 15 tests, 15 pass, 0 fail. `pnpm build` compiled but was interrupted during the TypeScript step by the environment resource limit; its exit code was not confirmed. | Focused test output above | `pnpm lint`, `pnpm test`, `pnpm build` |

## Change summary

`create` in `phone/runner/file-fetch.mjs` now runs through the existing `locked(...)` queue, so the active-download check and record save cannot interleave. A failed later check releases the lock before returning the error. `RUNNER_VERSION` in `phone/runner/contracts.mjs` is 121.
