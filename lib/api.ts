import "server-only";
import { DIRECT_BLOCKED_HINT, directBlocked } from "./phone/network-hint";
import { getUser } from "./auth/auth";
import { asyncDb } from "./data/async-db";
import { env } from "./env";
import { phoneControl, templateRepository } from "./phone/phone-control";
import { createPhoneApi } from "./phone/phone-api";
import { createPhoneAgentApi } from "./phone/phone-agent-api";
import { createAgentStreamApi } from "./phone/agent-stream-api";
import { directAgentStream } from "./phone/direct-stream";
import { createRunnerCapabilities } from "./phone/runner-capabilities";
import { clientIp } from "./auth/agent";
import { findPhone, listPhones } from "./phone/phones";
import { runnerAdb, runnerAgentDevice, runnerLinks, runnerRecording, runnerRequest } from "./phone/phone-runner";
import { runnerReads } from "./phone/runner-reads";
import { createPhoneLinksApi } from "./phone/phone-links-api";
import { createPhoneSystemApi } from "./phone/phone-system-api";
import { issueLinkTicket } from "./phone/link-ticket";
import { directUploadTicket } from "./phone/direct-upload";
import { recordPhoneAdb, recordPhoneAgentAction } from "./phone/phone-activity";
import { readUsage, userSettings } from "./data/usage";
import { SELF_HOST } from "./selfhost";
import { AGENT_RUNBOOK_VERSION, SKILL_NAME, skillVersion } from "./agent-runbook";
import { skillUpdate } from "./skill-update";
import { createUpdateCheck, dismissFileFor } from "./update-check";
import { webhookControl } from "./webhooks/webhook-control";
import { createWebhookApi } from "./webhooks/webhook-api";

export function webhookApi() { return createWebhookApi({ user: getUser, service: webhookControl() }); }

export function phoneApi() {
  return createPhoneApi({ user: getUser, service: phoneControl(), template: templateRepository,
    usage: async id => (await readUsage(asyncDb(), id)), defaults: async id => (await userSettings(asyncDb(), id)), clientIp, baseUrl: () => env.baseUrl });
}

/** List/read/start/stop/adb share the agent-facing surface and the same origin rule. */
export function agentPhoneApi() {
  return createPhoneAgentApi({ user: getUser, phones: listPhones, phone: findPhone, service: phoneControl(),
    adb: runnerAdb, uploadTicket: directUploadTicket, agentDevice: runnerAgentDevice, recording: runnerRecording,
    ...runnerReads(runnerRequest),
    baseUrl: () => env.baseUrl, log: recordPhoneAdb, action: recordPhoneAgentAction,
    update: () => updateCheck().hint(env.baseUrl),
    skillUpdate: request => skillUpdate(request, skillVersion(), env.baseUrl, SKILL_NAME),
    networkHint: async userId => await directBlocked(asyncDb(), userId) ? DIRECT_BLOCKED_HINT : null });
}

let streamCapabilities: ReturnType<typeof createRunnerCapabilities> | undefined;
/** The agent live feed: POST /v1/phones/{id}/stream-ticket (docs/live-feed-plan.md). */
export function agentStreamApi() {
  const capabilities = streamCapabilities ??= createRunnerCapabilities((userId, id) => runnerRequest(userId, id, "/health"));
  return createAgentStreamApi({ user: getUser, phone: findPhone, capabilities, direct: directAgentStream,
    baseUrl: () => env.baseUrl, action: recordPhoneAgentAction });
}

/** Links and net-check. Agent keys and the console use the same routes. */
export function linksApi() {
  return createPhoneLinksApi({ user: getUser, phone: findPhone, runner: runnerLinks,
    issue: ticket => issueLinkTicket(asyncDb(), ticket), baseUrl: () => env.baseUrl,
    owner: async userId => (await asyncDb().execute({ sql: "SELECT login FROM users WHERE id = ?", args: [userId] })).rows[0]?.login as string | undefined });
}

/** Writable system and CA certs (docs/writable-system-plan.md). */
export function systemApi() {
  return createPhoneSystemApi({ user: getUser, phone: findPhone, runner: runnerLinks, database: asyncDb });
}

let updateCheckInstance: ReturnType<typeof createUpdateCheck> | undefined;
/** One per process, so the daily GitHub read is shared by every request. */
export function updateCheck() {
  return updateCheckInstance ??= createUpdateCheck({
    current: AGENT_RUNBOOK_VERSION,
    enabled: SELF_HOST && process.env.EMULY_UPDATE_CHECK !== "0",
    dismissFile: dismissFileFor(env.dbPath),
    fetchText: async url => {
      const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error(`update check: ${response.status}`);
      return response.text();
    },
  });
}
