import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../data/async-database.ts";
import { migrateForTest } from "../data/test-database.ts";
import * as coordination from "../data/coordination.ts";
import * as github from "../github/github.ts";
import * as runnerErrors from "../phone/runner-errors.ts";
import { createSyncGate } from "../phone/sync-gate.ts";
import { syncError } from "./sync-error.ts";

/** A query string makes Node load a second copy of a module, as the bundles of Next do. */
const load = <T>(path: string) => import(path) as Promise<T>;
const otherCoordination = await load<typeof coordination>("../data/coordination.ts?copy=2");
const { GitHubError: OtherGitHubError } = await load<typeof github>("../github/github.ts?copy=2");
const { RunnerTimeoutError: OtherRunnerTimeoutError } = await load<typeof runnerErrors>("../phone/runner-errors.ts?copy=2");

test("a phone lock that another bundle reports is normal: the page sync stores no notice", async t => {
  const database = createClient({ url: "file::memory:" });
  t.after(() => database.close());
  await migrateForTest(database);
  await database.execute(`INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at)
    VALUES (1, 1, 'fixture', x'00', 'codespace', '2026-11-01', '2026-11-01')`);
  await coordination.claimLease(database, "phones:1", "another-request");
  const gate = createSyncGate({ database,
    sync: () => otherCoordination.withLease(database, "phones:1", async () => assert.fail("the lock is held")) });
  assert.equal(await gate.run(1, "due"), "synced");
  assert.equal(await gate.lastError(1), null);
});

test("an expired sign-in that another bundle reports still asks the user to sign in", () => {
  assert.deepEqual(syncError(new OtherGitHubError("Bad credentials", 401)), { kind: "signin", message: "GitHub sign-in expired." });
});

test("instanceof across bundles keeps other classes, plain values and subclasses apart", () => {
  const { GitHubError } = github;
  class Refused extends GitHubError {}
  class OtherRefused extends OtherGitHubError {}
  const own = new GitHubError("no", 403), other = new OtherGitHubError("no", 403);
  // error | is it a GitHubError | is it a Refused
  const rows: [unknown, boolean, boolean][] = [
    [own, true, false], [other, true, false],
    [new Refused("no", 403), true, true], [new OtherRefused("no", 403), true, false],
    [new coordination.CoordinationBusyError(), false, false], [new OtherRunnerTimeoutError("no"), false, false], [new Error("no"), false, false],
    [{ status: 403, message: "no" }, false, false], [null, false, false], ["no", false, false],
  ];
  for (const [error, isGitHub, isRefused] of rows) {
    assert.deepEqual([error instanceof GitHubError, error instanceof Refused], [isGitHub, isRefused], String(error));
  }
  assert.equal(own instanceof coordination.CoordinationBusyError, false);
  assert.equal(new OtherRunnerTimeoutError("no") instanceof runnerErrors.RunnerTimeoutError, true, "a runner that did not answer in time");
});
