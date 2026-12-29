/*
 * One GitHub account per Emuly user — on purpose.
 *
 * Linking several GitHub accounts to pool their free Codespaces hours would mean one
 * person holding several free accounts, which GitHub's Terms of Service do not allow
 * ("one person or legal entity may maintain no more than one free Account"). That would
 * put users' accounts and our OAuth app at risk.
 *   Terms: https://docs.github.com/en/site-policy/github-terms/github-terms-of-service
 *   Codespaces billing: https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-codespaces/about-billing-for-github-codespaces
 *
 * If we add a second account later, it must be one where someone else pays (an
 * organization that bills Codespaces to itself, or the user's own paid usage), never a
 * second free personal account. Re-read the Terms before building it.
 */
import "server-only";
import type { DatabaseQueries } from "../data/async-database.ts";
import { ssoUrl } from "./github-reason.ts";
import { instanceofAcrossBundles } from "../shared/instanceof-across-bundles.ts";

/** The only GitHub HTTP transport, including OAuth. Tests supply a fake fetch. */
export function githubFetch(url: string, init: RequestInit, fetcher: typeof fetch = fetch) {
  const target = new URL(url);
  if (target.protocol !== "https:" || !["api.github.com", "github.com"].includes(target.host)) {
    throw new Error("Invalid GitHub URL");
  }
  const timeout = AbortSignal.timeout(15_000);
  return fetcher(url, { ...init, cache: "no-store", redirect: "error",
    signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout });
}

export const GITHUB_API = "https://api.github.com";
export const GITHUB_API_VERSION = "2022-11-28";
export const USER_AGENT = "emuly";

/**
 * One call to the GitHub REST API with the token, the JSON accept header, the API version and the
 * user agent. `version` overrides the API version for one call that needs a newer one.
 */
export function githubApi(token: string, path: string, init: RequestInit & { version?: string } = {}, fetcher?: typeof fetch) {
  const { version, headers, ...rest } = init;
  return githubFetch(`${GITHUB_API}${path}`, { ...rest, headers: {
    Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": version ?? GITHUB_API_VERSION, "User-Agent": USER_AGENT, ...headers,
  } }, fetcher);
}

/** A GitHub API path without codespace names, repository names or query values: "/user/codespaces/{name}/start". */
export function requestPath(path: string) {
  return path.split("?")[0]!.replace(/^\/user\/codespaces\/[^/]+/, "/user/codespaces/{name}")
    .replace(/^\/repos\/[^/]+\/[^/]+/, "/repos/{owner}/{repo}").replace(/^\/repositories\/\d+/, "/repositories/{id}");
}

export class GitHubError extends Error {
  readonly status: number;
  readonly retryAfter?: number;
  readonly rateLimited: boolean;
  /** The org SSO link from X-GitHub-SSO (a github.com page), when GitHub asks for SAML sign-in. */
  readonly sso?: string;
  /** Where the error came from: GitHub's X-GitHub-Request-Id, and the method and path with names hidden. GitHub support can trace the request ID. */
  request?: { id?: string; method: string; path: string };
  constructor(message: string, status: number, retryAfter?: number, rateLimited = false, sso?: string) {
    super(message); this.status = status; this.retryAfter = retryAfter; this.rateLimited = rateLimited;
    if (sso !== undefined) this.sso = sso;
  }
}
instanceofAcrossBundles(GitHubError, "GitHubError");

function retryDelay(headers: Headers) {
  const retry = headers.get("retry-after");
  if (retry?.trim() && Number.isFinite(Number(retry)) && Number(retry) >= 0) return Math.ceil(Number(retry));
  const reset = headers.get("x-ratelimit-reset");
  if (headers.get("x-ratelimit-remaining") === "0" && reset?.trim() && Number.isFinite(Number(reset))) {
    return Math.max(0, Math.ceil(Number(reset) - Date.now() / 1000));
  }
  return undefined;
}

export type Codespace = {
  id: number;
  name: string;
  display_name?: string;
  state: string;
  machine?: { name: string; cpus: number } | null;
  retention_expires_at?: string | null;
  last_used_at?: string;
  /** GitHub region, for example "CentralIndia". */
  location?: string;
};
export type Machine = { name: string; display_name: string; cpus: number; memory_in_bytes: number };
/**
 * Every phone uses 4 cores, 16 GB RAM and 32 GB storage. Free and Pro personal accounts only
 * offer 2-core and 4-core machines, and the emulator is too slow on 2 cores (measured 2026-10-30).
 */
export const PHONE_MACHINE: Machine = { name: "standardLinux32gb", display_name: "4-core", cpus: 4, memory_in_bytes: 16 * 1024 ** 3 };
const STANDARD_MACHINES: Machine[] = [PHONE_MACHINE];
export type CreateCodespace = {
  repository_id: number;
  machine: string;
  devcontainer_path?: string;
  /** Branch to create from. Unset: the repository's default branch. */
  ref?: string;
  idle_timeout_minutes: number;
  retention_period_minutes: number;
  /** The public IP of the person or agent. GitHub creates the codespace in the region closest to it. */
  client_ip?: string;
};

export function createGitHubClient({ database, accessToken, fetch: fetcher = fetch }: {
  database: DatabaseQueries;
  accessToken: (userId: number) => Promise<string>;
  fetch?: typeof fetch;
}) {
  async function request(userId: number, path: string, method = "GET", body?: unknown, signal?: AbortSignal) {
    const token = await accessToken(userId);
    const response = await githubApi(token, path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...(signal ? { signal } : {}),
    }, fetcher);
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      const message = typeof data?.message === "string" ? data.message : `GitHub request failed (${response.status})`;
      const error = new GitHubError(message.replaceAll(token, "[redacted]"), response.status, retryDelay(response.headers),
        response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after"),
        response.headers.has("x-github-sso") ? ssoUrl(response.headers.get("x-github-sso")) ?? "" : undefined);
      error.request = { method, path: requestPath(path), ...(response.headers.get("x-github-request-id") ? { id: response.headers.get("x-github-request-id")! } : {}) };
      throw error;
    }
    return response;
  }

  async function assertOwnedCodespace(userId: number, phoneId: string) {
    const phone = (await database.execute({ sql: `SELECT codespace_name, state FROM phones
      WHERE user_id = ? AND id = ? AND state != 'deleted'`, args: [userId, phoneId] })).rows[0] as unknown as
      { codespace_name: string; state: string } | undefined;
    if (!phone) throw new Error("Phone not found");
    return phone;
  }

  // The optional signal lets the stream proxy bound this lookup without changing the default transport timeout.
  async function getCodespace(userId: number, phoneId: string, options?: { signal?: AbortSignal }) {
    const phone = await assertOwnedCodespace(userId, phoneId);
    return readCodespace(await request(userId, `/user/codespaces/${encodeURIComponent(phone.codespace_name)}`,
      "GET", undefined, options?.signal));
  }

  async function mutate(userId: number, phoneId: string, operation: "start" | "stop") {
    const phone = await assertOwnedCodespace(userId, phoneId);
    const response = await request(userId, `/user/codespaces/${encodeURIComponent(phone.codespace_name)}/${operation}`, "POST");
    // Stop commonly returns 202 with no JSON. Reconcile with GET before claiming Shutdown.
    if (operation === "stop") { await response.body?.cancel(); return; }
    return readCodespace(response);
  }

  return {
    assertOwnedCodespace,
    getCodespace,
    async listCodespaces(userId: number): Promise<Codespace[]> {
      const names = new Set((await database.execute({ sql: "SELECT codespace_name FROM phones WHERE user_id = ? AND state != 'deleted'", args: [userId] })).rows.map(row => String(row.codespace_name)));
      const displays = new Set((await database.execute({ sql: `SELECT c.display_name FROM phone_creations c
        JOIN phones p ON p.id = c.phone_id WHERE p.user_id = ? AND p.state != 'deleted'
        AND c.outcome = 'unconfirmed'`, args: [userId] })).rows.map(row => String(row.display_name)));
      const result: Codespace[] = [];
      let more = true;
      for (let page = 1; more; page++) {
        const response = await request(userId, `/user/codespaces?per_page=100&page=${page}`);
        const data = await response.json();
        if (!Array.isArray(data.codespaces)) throw new Error("Invalid GitHub codespaces response");
        // GitHub generates identifiers without our prefix.
        for (const item of data.codespaces) {
          if (names.has(item.name) || displays.has(item.display_name)) result.push(validateCodespace(item));
        }
        more = /rel="next"/.test(response.headers.get("link") ?? "");
      }
      return result;
    },
    async machines(userId: number, repository: string): Promise<Machine[]> {
      if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error("Invalid repository");
      // The account endpoint returned 404 in the spike. The repository endpoint needs admin
      // rights on the template, so users who do not own it get 403. Fall back to the standard
      // machine types; GitHub still checks the chosen machine when it creates the codespace.
      let response: Response;
      try { response = await request(userId, `/repos/${repository}/codespaces/machines`); }
      catch (error) {
        if (error instanceof GitHubError && (error.status === 403 || error.status === 404)) return STANDARD_MACHINES;
        throw error;
      }
      const data = await response.json();
      if (!Array.isArray(data.machines) || !data.machines.every((m: Machine) =>
        typeof m.name === "string" && Number.isSafeInteger(m.cpus) && m.cpus > 0)) {
        throw new Error("Invalid GitHub machines response");
      }
      return data.machines;
    },
    async createCodespace(userId: number, phoneId: string, input: CreateCodespace) {
      const phone = await assertOwnedCodespace(userId, phoneId);
      const operation = (await database.execute({ sql: "SELECT display_name, outcome FROM phone_creations WHERE phone_id = ?", args: [phoneId] })).rows[0];
      if (phone.state !== "pending" || phone.codespace_name !== `pending:${phoneId}`) {
        throw new Error("Phone creation already requested");
      }
      if (operation?.outcome !== "unconfirmed") throw new Error("Phone creation intent must be persisted before HTTP");
      return readCodespace(await request(userId, "/user/codespaces", "POST", { ...input, display_name: operation.display_name }));
    },
    startCodespace: (userId: number, phoneId: string) => mutate(userId, phoneId, "start"),
    stopCodespace: (userId: number, phoneId: string) => mutate(userId, phoneId, "stop"),
    // DELETE /user/codespaces/{name}. A 404 means GitHub already deleted it.
    async deleteCodespace(userId: number, phoneId: string) {
      const phone = await assertOwnedCodespace(userId, phoneId);
      if (phone.codespace_name.startsWith("pending:")) return;
      try {
        const response = await request(userId, `/user/codespaces/${encodeURIComponent(phone.codespace_name)}`, "DELETE");
        await response.body?.cancel();
      } catch (error) {
        if (!(error instanceof GitHubError && error.status === 404)) throw error;
      }
    },
  };
}

async function readCodespace(response: Response): Promise<Codespace> {
  return validateCodespace(await response.json());
}

function validateCodespace(value: Codespace): Codespace {
  if (!value || typeof value.name !== "string" || !value.name || typeof value.state !== "string"
    || !Number.isSafeInteger(value.id)) throw new Error("Invalid GitHub codespace response");
  if (value.machine && (!Number.isSafeInteger(value.machine.cpus) || value.machine.cpus < 1)) {
    throw new Error("Invalid GitHub machine core count");
  }
  return value;
}
