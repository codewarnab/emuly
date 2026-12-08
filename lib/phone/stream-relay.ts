import { upgradeWebSocket, type WebSocket, type WebSocketData } from "@vercel/functions";
import { WebSocket as Upstream } from "ws";
import { runnerStream } from "./phone-runner.ts";
import { messageSize, relayMeter } from "./relay-meter.ts";

/** Each socket closes before Vercel's 300 s function limit; the client reconnects (code 1012). */
const RELAY_DEADLINE_MS = 280_000;

/**
 * Pipes one client WebSocket to the runner's private /stream through this Vercel function.
 * Used by the browser relay (app/(app)/app/phones/[id]/stream) and the agent relay (app/v1/phones/[id]/stream).
 * The caller checks who the client is first. `query` goes to the runner as is: quality, audio, control.
 * Returns the upgrade response, or 503 when the runner cannot be reached.
 *
 * Limits: client messages are text and at most 16 KiB (acks and input), and a client that falls
 * 4 MiB behind is closed, so a stuck client never holds video in this function's memory.
 */
export async function relayStream({ userId, id, sessionId, query }: { userId: number; id: string; sessionId?: string; query: URLSearchParams }) {
  let lease: Awaited<ReturnType<typeof runnerStream>> | undefined;
  let upstream: Upstream | undefined;
  try {
    lease = await runnerStream(userId, id, sessionId);
    const connection = upstream = new Upstream(`${lease.url}?${query}`, { headers: lease.headers, followRedirects: false,
      handshakeTimeout: 15_000, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false });
    await new Promise<void>((resolve, reject) => { connection.once("open", resolve); connection.once("error", reject); });
    let client: WebSocket | undefined;
    let closed = false;
    const meter = relayMeter({ userId, id }, "relay_video");
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(deadline);
      meter.end();
      connection.terminate();
      client?.close(1012, "Reconnect");
      lease!.signal.removeEventListener("abort", close);
      lease!.release();
    };
    const deadline = setTimeout(close, RELAY_DEADLINE_MS);
    lease.signal.addEventListener("abort", close, { once: true });
    connection.on("error", close);
    connection.on("close", close);
    try {
      return await upgradeWebSocket(socket => {
        client = socket;
        if (closed || lease!.signal.aborted) { close(); socket.close(); return; }
        socket.on("error", close);
        socket.on("close", close);
        socket.on("message", (data: WebSocketData, binary: boolean) => {
          const size = messageSize(data);
          if (binary || size > 16_384 || connection.bufferedAmount > 65_536) return close();
          meter.add(size);
          connection.send(data, { binary: false });
        });
        connection.on("message", (data, binary) => {
          if (socket.bufferedAmount > 4 * 1024 * 1024) return close();
          meter.add(messageSize(data));
          socket.send(data, { binary });
        });
      }, { maxPayload: 16_384 });
    } catch { close(); return new Response(null, { status: 503 }); }
  } catch { upstream?.terminate(); lease?.release(); return new Response(null, { status: 503 }); }
}
