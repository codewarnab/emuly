import { test } from "node:test";
import assert from "node:assert/strict";
import { eventStream, HEARTBEAT } from "./event-stream.ts";

test("the first snapshot does not count as a change, a later new value does", async () => {
  const values: unknown[] = [{ v: 1 }, HEARTBEAT, { v: 2 }, HEARTBEAT, HEARTBEAT, undefined];
  const asked: number[] = [];
  const response = eventStream(new Request("http://x/"), async () => values.shift(),
    { intervalMs: 10, quietIntervalMs: 120, quietAfterMs: 1_000, delay: base => { asked.push(base); return 1; } });
  const text = await response.text();
  assert.equal(text, 'data: {"v":1}\n\n: heartbeat\n\ndata: {"v":2}\n\n: heartbeat\n\n: heartbeat\n\n');
  // Quiet after the first snapshot and the heartbeat. Fast after {"v":2} changed the value.
  assert.deepEqual(asked, [120, 120, 10, 10, 10]);
});

test("a delay option changes the wait the rules chose", async () => {
  const values: unknown[] = [{ v: 1 }, HEARTBEAT, HEARTBEAT, undefined];
  const asked: number[] = [];
  const started = Date.now();
  await eventStream(new Request("http://x/"), async () => values.shift(),
    { intervalMs: 500, delay: base => { asked.push(base); return 1; } }).text();
  assert.deepEqual(asked, [500, 500, 500]);
  assert.ok(Date.now() - started < 400, "the stream used the delay hook, not the base wait");
});
