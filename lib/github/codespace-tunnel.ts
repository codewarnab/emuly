import "server-only";
import { assertCodespaceName } from "../shared/codespace-name.ts";
import { PORTS } from "../../phone/runner/contracts.mjs";
import net from "node:net";
import { Client as GrpcClient, credentials, Metadata } from "@grpc/grpc-js";
import { TunnelRelayTunnelClient } from "@microsoft/dev-tunnels-connections";
import { TunnelAccessControlEntryType, type Tunnel } from "@microsoft/dev-tunnels-contracts";
import { ManagementApiVersions, TunnelManagementHttpClient } from "@microsoft/dev-tunnels-management";
import ssh2 from "ssh2";
import { measure } from "../diagnostics/diagnostics.ts";
import { githubApi } from "./github.ts";

/**
 * Runs a shell command in a codespace without the gh binary. Same path as `gh codespace ssh`:
 *   GET /user/codespaces/{name}?internal=true  -> Dev Tunnels keys (undocumented flag)
 *   Dev Tunnels relay -> forward port 16634     -> gRPC StartRemoteServerAsync starts sshd
 *   forward the sshd port                       -> ssh exec
 * Every step uses the owner's token, so it only reaches the owner's codespaces.
 * Terminal output over ssh does NOT reset GitHub's idle timer. codespaceKeepAlive sends the gRPC
 * NotifyCodespaceOfClientActivity call that does. The VM scheduler sends it: lib/phone/keep-awake.ts.
 */
export class CodespaceTunnelError extends Error {
  // Node loads this file with type stripping only, which rejects parameter properties.
  readonly diagnosticCode: "connection_failed" | "timeout";
  constructor(message: string, diagnosticCode: "connection_failed" | "timeout" = "connection_failed") {
    super(message);
    this.diagnosticCode = diagnosticCode;
  }
}

const AGENT_PORT = 16634;
const API_VERSION = ManagementApiVersions.Version20230927preview;
const SSH_METHOD = "/Codespaces.Grpc.SshServerHostService.v1.SshServerHost/StartRemoteServerAsync";

type TunnelProperties = {
  connectAccessToken: string; managePortsAccessToken: string; serviceUri: string;
  tunnelId: string; clusterId: string; domain: string;
};

/** The codespace's connection details from GitHub and a tunnel manager for them. */
async function loadCodespaceTunnel(token: string, codespaceName: string, signal?: AbortSignal) {
  assertCodespaceName(codespaceName, () => new CodespaceTunnelError("Invalid codespace name"));
  const res = await measure("metadata_fetch", () => githubApi(token, `/user/codespaces/${codespaceName}?internal=true&refresh=true`, signal ? { signal } : {}));
  if (!res.ok) throw new CodespaceTunnelError(`GitHub returned ${res.status} for the codespace connection.`);
  const body = await res.json() as { state?: string; runtime_constraints?: { allowed_port_privacy_settings?: string[] };
    connection?: { tunnelProperties?: TunnelProperties } };
  const tp = body.connection?.tunnelProperties;
  if (!tp) throw new CodespaceTunnelError(`The codespace has no connection yet (state: ${body.state ?? "unknown"}).`);
  const accessTokens = { connect: tp.connectAccessToken, "manage:ports": tp.managePortsAccessToken };
  const manager = new TunnelManagementHttpClient("emuly", API_VERSION, undefined, tp.serviceUri);
  /** The tunnel with its ports, ready for a relay client. */
  const lookup = async () => {
    const tunnel = await measure("tunnel_lookup", () => manager.getTunnel({ ...tp, accessTokens } as Tunnel, { includePorts: true }));
    if (!tunnel) throw new CodespaceTunnelError("The codespace tunnel was not found.");
    tunnel.accessTokens = accessTokens;
    return tunnel;
  };
  return { body, tp, accessTokens, manager, lookup };
}

/** A reusable TCP bridge to the runner; no SSH process or command per request. */
export async function openCodespacePort(token: string, codespaceName: string, signal: AbortSignal) {
  const { manager, lookup } = await loadCodespaceTunnel(token, codespaceName, signal);
  const tunnel = await lookup();
  const client = new TunnelRelayTunnelClient();
  client.acceptLocalConnectionsForForwardedPorts = false;
  const sockets = new Set<net.Socket>();
  let bridge: net.Server | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    for (const socket of sockets) socket.destroy();
    bridge?.close();
    void client.dispose().catch(() => {});
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    await measure("relay_connect", () => client.connect(tunnel));
    try {
      await manager.createTunnelPort(tunnel, { portNumber: PORTS.RUNNER, protocol: "http", labels: ["InternalPort"] }, {});
    } catch (error) {
      if (!/409|conflict|already exists/i.test(String((error as { response?: { status?: number } }).response?.status ?? error))) throw error;
    }
    await client.refreshPorts();
    await measure("port_wait", () => client.waitForForwardedPort(PORTS.RUNNER));
    signal.throwIfAborted();
    bridge = net.createServer(socket => {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      client.connectToForwardedPort(PORTS.RUNNER).then(stream => {
        if (closed || socket.destroyed) { stream.destroy(); return; }
        socket.pipe(stream).pipe(socket);
        socket.on("error", () => stream.destroy());
        stream.on("error", () => socket.destroy());
        socket.on("close", () => stream.destroy());
        stream.on("close", () => socket.destroy());
      }, () => socket.destroy());
    });
    await new Promise<void>((resolve, reject) => bridge!.once("error", reject).listen(0, "127.0.0.1", resolve));
    signal.throwIfAborted();
    return { url: `http://127.0.0.1:${(bridge.address() as net.AddressInfo).port}`, close };
  } catch (error) {
    close();
    // A relay connect may settle after cancellation; dispose that late session too.
    await client.dispose().catch(() => {});
    throw error;
  }
}

type AgentSession = {
  /** Calls one unary method on the codespace agent (port 16634). */
  call<Req, Res>(method: string, encode: (value: Req) => Buffer, decode: (buffer: Buffer) => Res, value: Req): Promise<Res>;
  /** Forwards one more codespace port and returns a stream to it. */
  open(port: number): ReturnType<TunnelRelayTunnelClient["connectToForwardedPort"]>;
};

/**
 * Opens the relay and a gRPC connection to the codespace agent, runs `use`, then closes all of it.
 * The ssh exec and the keep-alive both go through here, so setup and cleanup live in one place.
 */
async function withCodespaceAgent<T>(token: string, codespaceName: string, timeoutMs: number,
  use: (agent: AgentSession, onClose: (close: () => void) => void) => Promise<T>): Promise<T> {
  const { manager, lookup } = await loadCodespaceTunnel(token, codespaceName);
  const tunnel = await lookup();

  const client = new TunnelRelayTunnelClient();
  client.acceptLocalConnectionsForForwardedPorts = false;
  let bridge: net.Server | undefined;
  let rpc: GrpcClient | undefined;
  const closers: (() => void)[] = [];
  const forward = async (port: number) => {
    try {
      await manager.createTunnelPort(tunnel, { portNumber: port, protocol: "http", labels: ["InternalPort"] }, { includePorts: true });
    } catch (error) {
      if (!/409|conflict|already exists/i.test(String((error as { response?: { status?: number } }).response?.status ?? error))) throw error;
    }
    await client.refreshPorts();
    await measure("port_wait", () => client.waitForForwardedPort(port));
  };

  const work = (async () => {
    await measure("relay_connect", () => client.connect(tunnel));
    await forward(AGENT_PORT);

    // grpc-js dials a TCP address, so bridge a loopback socket to the forwarded agent port.
    bridge = await new Promise<net.Server>(resolve => {
      const server = net.createServer(socket => {
        socket.on("error", () => {});
        client.connectToForwardedPort(AGENT_PORT).then(stream => {
          socket.pipe(stream).pipe(socket);
          // Streams close in any order when the tunnel is disposed; errors here are expected.
          socket.on("error", () => stream.destroy());
          stream.on("error", () => socket.destroy());
          socket.on("close", () => stream.destroy());
          stream.on("close", () => socket.destroy());
        }, () => socket.destroy());
      }).listen(0, "127.0.0.1", () => resolve(server));
    });
    const address = bridge.address() as net.AddressInfo;
    rpc = new GrpcClient(`127.0.0.1:${address.port}`, credentials.createInsecure());
    const metadata = new Metadata();
    // The tunnel already checked the token; the agent expects this fixed value.
    metadata.add("Authorization", "Bearer token");
    return await use({
      call: (method, encode, decode, value) => new Promise((resolve, reject) =>
        rpc!.makeUnaryRequest(method, encode, decode, value, metadata, (error, reply) =>
          error || reply === undefined ? reject(error ?? new Error("empty reply")) : resolve(reply))),
      open: async port => { await forward(port); return client.connectToForwardedPort(port); },
    }, close => { closers.push(close); });
  })();

  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new CodespaceTunnelError("The codespace connection timed out.", "timeout")), timeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
    for (const close of closers) close();
    rpc?.close();
    bridge?.close();
    await client.dispose().catch(() => {});
    work.catch(() => {});
  }
}

export async function codespaceExec({ token, codespaceName, command, stdin, pty = false, timeoutMs = 60_000, outputLimit = 4000 }: {
  token: string; codespaceName: string; command: string; stdin?: string; pty?: boolean; timeoutMs?: number; outputLimit?: number;
}): Promise<{ code: number; output: string }> {
  return withCodespaceAgent(token, codespaceName, timeoutMs, async (agent, onClose) => {
    const keys = ssh2.utils.generateKeyPairSync("ed25519");
    const started = await measure("ssh_server", () => agent.call(SSH_METHOD, encodeRequest, decodeResponse, keys.public));
    if (!started.ok || !started.port) throw new CodespaceTunnelError(`The codespace could not start SSH: ${started.message}`);

    const sock = await agent.open(started.port);
    sock.on("error", () => {});
    const ssh = new ssh2.Client();
    onClose(() => ssh.end());
    await measure("ssh_auth", () => new Promise<void>((resolve, reject) => ssh.on("ready", resolve).on("error", reject)
      .connect({ sock, username: started.user, privateKey: keys.private, readyTimeout: 30_000 })));
    return await measure("command", () => new Promise<{ code: number; output: string }>((resolve, reject) => ssh.exec(command, { pty }, (error, channel) => {
      if (error) return reject(error);
      let output = "";
      const limit = Number.isSafeInteger(outputLimit) ? Math.max(4000, Math.min(65536, outputLimit)) : 4000;
      const keep = (chunk: Buffer) => { output = (output + chunk.toString("utf8")).slice(-limit); };
      channel.on("data", keep);
      channel.stderr.on("data", keep);
      channel.on("close", (code: number | null) => resolve({ code: code ?? 1, output }));
      channel.end(stdin ?? "");
    })));
  });
}

/**
 * Resets GitHub's idle timer for a codespace. This is the call `gh codespace ssh` sends each minute
 * (cli/cli internal/codespaces/rpc/invoker.go). Terminal output over ssh does NOT reset the timer:
 * on 2 Dec 2026 a 5 min codespace that got an echo each 2 min stopped at 5 min, like one with no
 * ping, and one that got `gh codespace ssh` stayed up. This call needs no sshd, key pair or SSH login.
 * Returns { code: 0 } when the agent accepts it.
 */
export async function codespaceKeepAlive({ token, codespaceName, timeoutMs = 60_000 }: { token: string; codespaceName: string; timeoutMs?: number }) {
  return withCodespaceAgent(token, codespaceName, timeoutMs, async agent => {
    const reply = await measure("command", () => agent.call(ACTIVITY_METHOD, encodeActivity, decodeActivity, KEEP_ALIVE_ACTIVITY));
    if (!reply.ok) throw new CodespaceTunnelError(`The codespace did not accept the keep-alive: ${reply.message}`);
    return { code: 0 };
  });
}

const ACTIVITY_METHOD = "/Codespaces.Grpc.CodespaceHostService.v1.CodespaceHost/NotifyCodespaceOfClientActivity";
const KEEP_ALIVE_ACTIVITY = "keepAlive";

// NotifyCodespaceOfClientActivityRequest { string ClientId = 1; repeated string ClientActivities = 2; }
export function encodeActivity(activity: string) {
  const field = (tag: number, text: string) => { const value = Buffer.from(text, "utf8"); return Buffer.concat([Buffer.from([tag]), varint(value.length), value]); };
  return Buffer.concat([field(0x0a, "emuly"), field(0x12, activity)]);
}

// NotifyCodespaceOfClientActivityResponse { bool Result = 1; string Message = 2; }
export function decodeActivity(buffer: Buffer) {
  const out = { ok: false, message: "" };
  let i = 0;
  const read = () => { let n = 0, shift = 0, b; do { b = buffer[i++]!; n |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80); return n; };
  while (i < buffer.length) {
    const tag = read(); const field = tag >> 3;
    if ((tag & 7) === 0) { const v = read(); if (field === 1) out.ok = v !== 0; continue; }
    if ((tag & 7) !== 2) throw new Error("unexpected protobuf wire type");
    const len = read();
    if (field === 2) out.message = buffer.subarray(i, i + len).toString("utf8");
    i += len;
  }
  return out;
}

// StartRemoteServerRequest { string UserPublicKey = 1; }
function encodeRequest(publicKey: string) {
  const value = Buffer.from(publicKey, "utf8");
  return Buffer.concat([Buffer.from([0x0a]), varint(value.length), value]);
}

// StartRemoteServerResponse { bool Result = 1; string ServerPort = 2; string User = 3; string Message = 4; }
function decodeResponse(buffer: Buffer) {
  const out = { ok: false, port: 0, user: "", message: "" };
  let i = 0;
  const read = () => { let n = 0, shift = 0, b; do { b = buffer[i++]; n |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80); return n; };
  while (i < buffer.length) {
    const tag = read(); const field = tag >> 3;
    if ((tag & 7) === 0) { const v = read(); if (field === 1) out.ok = v !== 0; continue; }
    if ((tag & 7) !== 2) throw new Error("unexpected protobuf wire type");
    const len = read(); const text = buffer.subarray(i, i + len).toString("utf8"); i += len;
    if (field === 2) out.port = Number(text); else if (field === 3) out.user = text; else if (field === 4) out.message = text;
  }
  return out;
}

function varint(n: number) {
  const bytes: number[] = [];
  while (n > 0x7f) { bytes.push((n & 0x7f) | 0x80); n >>>= 7; }
  bytes.push(n);
  return Buffer.from(bytes);
}

const DIRECT_PORT_ACCESS = { entries: [{ type: "Anonymous" as never, subjects: [], scopes: ["connect"] }] };
type LoadedTunnel = Awaited<ReturnType<typeof loadCodespaceTunnel>>;
const publicPortsAllowed = ({ body }: LoadedTunnel) => body.runtime_constraints?.allowed_port_privacy_settings?.includes("public") ?? true;
const setDirectPortPublic = ({ tp, accessTokens, manager }: LoadedTunnel) => manager.createOrUpdateTunnelPort({ ...tp, accessTokens } as Tunnel,
  { portNumber: PORTS.DIRECT, protocol: "http", labels: ["UserForwardedPort"], accessControl: DIRECT_PORT_ACCESS }, {});
/**
 * Makes the codespace read its port list again. The publish above changes only GitHub's record. The tunnel host in the
 * codespace does not see a new port until a relay client asks for a refresh, and every request to the port hangs until then.
 * Measured 22 Dec 2026: 5 of 5 direct sockets hung for 25 s after a publish; after one refresh, 6 of 6 opened in 0.3 to 0.4 s.
 */
async function refreshHostPorts({ lookup }: LoadedTunnel, signal?: AbortSignal) {
  const client = new TunnelRelayTunnelClient();
  client.acceptLocalConnectionsForForwardedPorts = false;
  try {
    await client.connect(await lookup());
    signal?.throwIfAborted();
    await client.refreshPorts();
  } finally { await client.dispose().catch(() => {}); }
}

/**
 * Makes port 8791 (the runner's ticket-only stream port) public, as `gh codespace ports visibility`
 * does. Port 8790 stays private. False when the account or org does not allow public ports.
 * GitHub drops this setting when the codespace stops, so callers make it public again after each
 * start (see the port cache in lib/phone/direct-stream.ts).
 */
export async function makeDirectPortPublic(token: string, codespaceName: string, signal?: AbortSignal) {
  const loaded = await loadCodespaceTunnel(token, codespaceName, signal);
  if (!publicPortsAllowed(loaded)) return false;
  await setDirectPortPublic(loaded);
  await refreshHostPorts(loaded, signal);
  return true;
}

/**
 * Reads port 8791 first, and makes it public only when it is not. "public": it already was, so a
 * browser that failed to reach it has a real network block. "reopened": it was closed (for example,
 * after a restart) and is public now. "unavailable": public ports are not allowed for this account.
 * One more tunnel call than makeDirectPortPublic, so use it only to check a reported failure.
 */
export async function reopenDirectPort(token: string, codespaceName: string, signal?: AbortSignal): Promise<"public" | "reopened" | "unavailable"> {
  const loaded = await loadCodespaceTunnel(token, codespaceName, signal);
  if (!publicPortsAllowed(loaded)) return "unavailable";
  const port = (await loaded.lookup()).ports?.find(item => item.portNumber === PORTS.DIRECT);
  const anonymous = port?.accessControl?.entries?.some(entry => entry.type === TunnelAccessControlEntryType.Anonymous && !entry.isDeny && entry.scopes.includes("connect"));
  if (anonymous) return "public";
  await setDirectPortPublic(loaded);
  await refreshHostPorts(loaded, signal);
  return "reopened";
}
