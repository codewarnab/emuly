import { json, readJsonObject } from "../http.ts";
import { crossOrigin } from "../auth/origin.ts";
import type { DatabaseQueries } from "../data/async-database.ts";
import type { LinksPath } from "./phone-link.ts";
import { runnerUpdateMessage } from "./phone-response.ts";
import { phoneNotReady } from "./phone-not-ready.ts";

/**
 * Shown to the agent only while the phone boots with -writable-system: in the enable reply, in
 * every phone read (phone-agent-api.ts view()) and on the dashboard. Never when the flag is off.
 */
export const WRITABLE_SYSTEM_WARNINGS = [
  "Boot is slower and disk use grows: system writes go to a copy-on-write overlay.",
  "System changes can be lost after a cold boot. Check your change after each restart.",
  "The system is not read-only now. An app can make itself permanent. Install only apps you trust.",
] as const;

/** The fields a phone read adds while the flag is on. An empty object when it is off. */
export function writableSystemView(phone: { writable_system?: number | null; writable_system_at?: string | null }) {
  return phone.writable_system ? { writable_system: true as const, writable_system_since: phone.writable_system_at ?? null,
    warnings: [...WRITABLE_SYSTEM_WARNINGS] } : {};
}

type Identity = { id: number; authKind?: "session" | "agent" };
type PhoneView = { id: string; state: string; android_state: string };

/**
 * GET /v1/phones/<id>/system, POST|DELETE /v1/phones/<id>/system/writable,
 * POST|DELETE /v1/phones/<id>/system/cert. The runner keeps the flag and the certs
 * (phone/runner/system-write.mjs); this layer checks owner and state, and records events.
 */
export function createPhoneSystemApi({ user, phone, runner, database, clock = Date.now }: {
  user: () => Promise<Identity | null>;
  phone: (userId: number, id: string) => Promise<PhoneView | undefined>;
  runner: (userId: number, id: string, path: LinksPath, body?: Record<string, unknown>) => Promise<{ codespaceName: string; response: Response }>;
  database: () => DatabaseQueries;
  clock?: () => number;
}) {
  async function access(request: Request, id: string) {
    const identity = await user();
    if (!identity) return json({ error: "unauthorized" }, 401);
    if (request.method !== "GET" && crossOrigin(request, identity.authKind)) return json({ error: "forbidden" }, 403);
    const stored = await phone(identity.id, id);
    if (!stored) return json({ error: "not_found", message: "Phone not found." }, 404);
    if (stored.state !== "running" || stored.android_state !== "ready") {
      const { body, headers } = phoneNotReady(id, stored);
      return json(body, 409, headers);
    }
    return identity;
  }

  async function call(identity: Identity, id: string, path: LinksPath, body?: Record<string, unknown>) {
    let response: Response;
    try { response = (await runner(identity.id, id, path, body)).response; }
    catch { return { ok: false as const, response: json({ error: "request_failed", message: "The phone connection failed. Try again." }, 502) }; }
    let value: Record<string, unknown> = {};
    try { value = await response.json() as Record<string, unknown>; } catch {}
    if (response.ok) return { ok: true as const, value };
    if (response.status === 404 || value.error === "runner_update_required") {
      return { ok: false as const, response: json({ error: "runner_update_required", message: runnerUpdateMessage(id, "System changes") }, 503) };
    }
    if (value.error === "connection_unavailable") return { ok: false as const, response: json({ error: value.error, message: value.message }, 502) };
    const message = typeof value.error === "string" ? value.error : "The phone runner could not do this. Try again.";
    const status = [400, 409].includes(response.status) ? response.status : 502;
    return { ok: false as const, response: json({ error: status === 400 ? "invalid_input" : status === 409 ? "phone_conflict" : "system_failed", message }, status) };
  }

  const event = (userId: number, id: string, message: string, queries: DatabaseQueries = database()) =>
    queries.execute({ sql: "INSERT INTO events (user_id, phone_id, ts, kind, message) VALUES (?, ?, ?, 'step', ?)",
      args: [userId, id, new Date(clock()).toISOString(), message] });

  async function setWritable(request: Request, id: string, on: boolean) {
    const identity = await access(request, id);
    if (identity instanceof Response) return identity;
    // The boot attempt id: the runner tags its boot.ready push with it (runner-events.ts, boot-finish.ts).
    const attempt = new Date(clock()).toISOString();
    const result = await call(identity, id, "/system/writable", { on, attempt });
    if (!result.ok) return result.response;
    const restarting = result.value.restarting === true;
    const queries = database();
    await queries.execute({ sql: `UPDATE phones SET writable_system = ?, writable_system_at = ?,
      android_state = CASE WHEN ? THEN 'booting' ELSE android_state END,
      android_started_at = CASE WHEN ? THEN ? ELSE android_started_at END, android_error = CASE WHEN ? THEN NULL ELSE android_error END
      WHERE user_id = ? AND id = ? AND state = 'running'`,
    args: [on ? 1 : 0, on ? attempt : null, restarting ? 1 : 0, restarting ? 1 : 0, attempt, restarting ? 1 : 0, identity.id, id] });
    if (result.value.changed === true) {
      await event(identity.id, id, on ? "System writable on: Android restarting" : "System writable off: Android restarting", queries);
    }
    return json({
      writable_system: on,
      changed: result.value.changed === true,
      restarting,
      ...(restarting ? { next: { method: "GET", path: `/v1/phones/${id}?wait_for=ready&timeout_s=120`,
        why: "Android restarts with the new setting. Wait for ready before the next call." } } : {}),
      ...(on ? { warnings: [...WRITABLE_SYSTEM_WARNINGS] } : {}),
    }, restarting ? 202 : 200);
  }

  return {
    async status(request: Request, id: string) {
      const identity = await access(request, id);
      if (identity instanceof Response) return identity;
      const result = await call(identity, id, "/system");
      if (!result.ok) return result.response;
      const on = result.value.writable_system === true;
      return json({ writable_system: on, certs: Array.isArray(result.value.certs) ? result.value.certs : [],
        restarting: result.value.restarting === true, ...(on ? { warnings: [...WRITABLE_SYSTEM_WARNINGS] } : {}) });
    },
    writableOn: (request: Request, id: string) => setWritable(request, id, true),
    writableOff: (request: Request, id: string) => setWritable(request, id, false),

    /** { pem }: a CA certificate for HTTPS inspection. Works without a writable system. */
    async certInstall(request: Request, id: string) {
      const identity = await access(request, id);
      if (identity instanceof Response) return identity;
      const body = await readJsonObject(request, { keys: ["pem"] });
      if (body.response) return body.response;
      if (typeof body.value.pem !== "string") return json({ error: "invalid_input", field: "pem", message: "pem is the CA certificate as PEM text." }, 400);
      const result = await call(identity, id, "/system/cert", { pem: body.value.pem });
      if (!result.ok) return result.response;
      const name = String(result.value.installed);
      await event(identity.id, id, `CA certificate ${name} installed`);
      return json({ installed: name, applied: result.value.applied === true, certs: result.value.certs ?? [],
        note: "Apps that were open keep their old trust store until they restart. The cert comes back after each boot." });
    },

    /** ?name=<hash>.0 */
    async certRemove(request: Request, id: string) {
      const identity = await access(request, id);
      if (identity instanceof Response) return identity;
      const name = new URL(request.url).searchParams.get("name") ?? "";
      if (!/^[0-9a-f]{8}\.0$/.test(name)) return json({ error: "invalid_input", field: "name", message: "name is a cert file name from GET /system, such as 9a5ba575.0." }, 400);
      const result = await call(identity, id, "/system/cert/remove", { name });
      if (!result.ok) return result.response;
      await event(identity.id, id, `CA certificate ${name} removed`);
      return json({ removed: name, certs: result.value.certs ?? [], takes_effect: "next_boot" });
    },
  };
}
