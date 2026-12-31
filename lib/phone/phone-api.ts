import { errorResponse, json, readJsonObject, type BodyFields } from "../http.ts";
import { crossOrigin } from "../auth/origin.ts";
import { resolveCreation, type Template } from "./creation.ts";
import type { createPhoneService } from "./phone-mutations.ts";
import { PhoneInputError } from "./phone-mutations.ts";
import { phoneInputReply } from "./phone-errors.ts";
import type { Usage } from "../data/usage.ts";
import { openPhone } from "./open-phone.ts";

/** What POST /v1/phones takes. Emuly picks the region from the caller's IP, so `location` is refused, not ignored. */
export const CREATE_FIELDS: BodyFields = {
  keys: ["idle_timeout_min", "device_preset", "play_store", "android_version"],
  refused: { location: "Emuly picks the region from your IP address, so location cannot be set." },
};

/** HTTP boundary shared by route handlers. Identity always comes from the session. */
export function createPhoneApi({ user, service, template, usage, defaults, clientIp, baseUrl }: {
  user: () => Promise<{ id: number; login?: string; name?: string | null; avatarUrl?: string | null; authKind?: "session" | "agent" } | null>;
  service: Pick<ReturnType<typeof createPhoneService>, "create" | "keep">;
  template: Template;
  usage: (userId: number) => Usage | Promise<Usage>;
  defaults: (userId: number) => { default_machine: string | null; default_idle_min: number } | Promise<{ default_machine: string | null; default_idle_min: number }>;
  /** The caller IP. GitHub creates the codespace in the region closest to it. */
  clientIp?: (request: Request) => string;
  /** With it, a create reply has the wait path and how to open the phone. */
  baseUrl?: () => string;
}) {
  return {
    async keep(request: Request, id: string) {
      const identity = await user();
      if (!identity) return json({ error: "unauthorized" }, 401);
      if (crossOrigin(request, identity.authKind)) {
        return json({ error: "forbidden", message: "This request is not allowed from this origin." }, 403);
      }
      try {
        await service.keep(identity.id, id);
        return json({ id, status: "keeping" }, 202);
      } catch (error) {
        if (error instanceof PhoneInputError) { const reply = phoneInputReply(error); return json(reply.body, reply.status, reply.headers); }
        return errorResponse(error, identity.login, "Keep it could not be confirmed. Refresh to check progress.");
      }
    },
    /** The GitHub account that owns the phones. Agents use it to name the account in billing problems. */
    async me() {
      const identity = await user();
      if (!identity) return json({ error: "unauthorized" }, 401);
      return json({ github_login: identity.login ?? null, name: identity.name ?? null, avatar_url: identity.avatarUrl ?? null });
    },
    async usage() {
      const identity = await user();
      return identity ? json(await usage(identity.id)) : json({ error: "unauthorized" }, 401);
    },
    async create(request: Request) {
      const identity = await user();
      if (!identity) return json({ error: "unauthorized" }, 401);
      if (crossOrigin(request, identity.authKind)) {
        return json({ error: "forbidden", message: "This request is not allowed from this origin." }, 403);
      }
      const read = await readJsonObject(request, CREATE_FIELDS);
      if (read.response) return read.response;
      try {
        const body = read.value;
        const settings = await defaults(identity.id);
        const result = resolveCreation(body, settings.default_idle_min, template);
        if (result.issue) return json(result.issue, 400);
        const id = await service.create(identity.id, { ...result.input,
          clientIp: clientIp?.(request), homeRepair: identity.authKind === "session" });
        if (!baseUrl) return json({ id }, 201);
        const wait = `/v1/phones/${encodeURIComponent(id)}?wait_for=ready&timeout_s=60`;
        return json({ id, status: "starting", wait, open_phone: openPhone(baseUrl(), id),
          message: `Create accepted. GET ${wait} answers when ${result.input.devicePreset === "iphone" ? "iOS" : "Android"} is ready, or after 60 s. Repeat it until done is true.` }, 201);
      } catch (error) {
        if (error instanceof PhoneInputError) { const reply = phoneInputReply(error); return json(reply.body, reply.status, reply.headers); }
        return errorResponse(error, identity.login, "The request could not be confirmed. Check GitHub before trying again.");
      }
    },
  };
}
