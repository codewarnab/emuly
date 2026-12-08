import { upgradeWebSocket } from "@vercel/functions";
import { WebSocket } from "ws";
import type { RawData } from "ws";
import { runnerStream } from "./phone-runner.ts";
import { messageSize, relayMeter } from "./relay-meter.ts";

/**
 * The Vercel routes pass this: each socket closes before Vercel's 300 s function limit, and the
 * client reconnects (code 1012). The Node server (agent-feed-upgrade.ts) has no such limit and passes none.
 */
export const RELAY_DEADLINE_MS = 280_000;
/** Client messages are acks and input: text, small. */
export const FEED_CLIENT_MAX_PAYLOAD = 16_384;

type FeedTarget = { userId: number; id: string; sessionId?: string; query: URLSearchParams; deadlineMs?: number };

/**
 * Pipes one client WebSocket to the runner's private /stream through this Vercel function.
 * Used by the browser relay (app/(app)/app/phones/[id]/stream) and the agent relay (app/v1/phones/[id]/stream).
 * The caller checks who the client is first. Returns the upgrade response, or 503 when the runner
 * cannot be reached. The Node server (bin/server.mjs) calls openFeed itself: see agent-feed-upgrade.ts.
 */
export async function relayStream(target: FeedTarget) {
  let feed: Awaited<ReturnType<typeof openFeed>>;
  try { feed = await openFeed(target); }
  catch { return new Response(null, { status: 503 }); }
  try { return await upgradeWebSocket(socket => feed.attach(socket), { maxPayload: FEED_CLIENT_MAX_PAYLOAD }); }
  catch { feed.cancel(); return new Response(null, { status: 503 }); }
}

/**
 * Opens the runner end of a feed. `query` goes to the runner as is: quality, audio, control.
 * Throws when the runner cannot be reached. Then call attach(client) once, or cancel().
 *
 * Limits: client messages are text and at most 16 KiB (acks and input), and a client that falls
 * 4 MiB behind is closed, so a stuck client never holds video in this process's memory.
 */
export async function openFeed({ userId, id, sessionId, query, deadlineMs }: FeedTarget) {
  const lease = await runnerStream(userId, id, sessionId);
  const connection = new WebSocket(`${lease.url}?${query}`, { headers: lease.headers, followRedirects: false,
    handshakeTimeout: 15_000, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false });
  try { await new Promise<void>((resolve, reject) => { connection.once("open", resolve); connection.once("error", reject); }); }
  catch (error) { connection.terminate(); lease.release(); throw error; }
  let client: WebSocket | undefined;
  let closed = false;
  const meter = relayMeter({ userId, id }, "relay_video");
  const close = () => {
    if (closed) return;
    closed = true;
    if (deadline) clearTimeout(deadline);
    meter.end();
    connection.terminate();
    client?.close(1012, "Reconnect");
    lease.signal.removeEventListener("abort", close);
    lease.release();
  };
  const deadline = deadlineMs ? setTimeout(close, deadlineMs) : undefined;
  lease.signal.addEventListener("abort", close, { once: true });
  connection.on("error", close);
  connection.on("close", close);
  return {
    attach(socket: WebSocket) {
      client = socket;
      if (closed || lease.signal.aborted) { close(); socket.close(); return; }
      socket.on("error", close);
      socket.on("close", close);
      socket.on("message", (data: RawData, binary: boolean) => {
        const size = messageSize(data);
        if (binary || size > FEED_CLIENT_MAX_PAYLOAD || connection.bufferedAmount > 65_536) return close();
        meter.add(size);
        connection.send(data, { binary: false });
      });
      connection.on("message", (data, binary) => {
        if (socket.bufferedAmount > 4 * 1024 * 1024) return close();
        meter.add(messageSize(data));
        socket.send(data, { binary });
      });
    },
    cancel: close,
  };
}
