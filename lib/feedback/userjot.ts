import { createHmac } from "node:crypto";

/**
 * UserJot: the feedback, roadmap and changelog widget in the dashboard. Feedback from agents does not
 * go here: POST /v1/feedback saves it privately (lib/feedback/feedback.ts).
 * Docs: https://feedback.userjot.com/help/articles/signed-identity.md
 */

export type UserJotConfig = {
  projectId: string;
  /** The Project secret. It signs the widget identity token. Server only. */
  secret?: string;
};

/** Null when UserJot is off: the dashboard then shows no widget. */
export function userJotConfig(env: Record<string, string | undefined> = process.env): UserJotConfig | null {
  const projectId = env.EMULY_USERJOT_PROJECT_ID?.trim();
  if (!projectId) return null;
  const pick = (value: string | undefined) => value?.trim() || undefined;
  return { projectId, secret: pick(env.EMULY_USERJOT_SECRET) };
}

export type FeedbackUser = { id: number; login: string; name: string | null; avatarUrl: string | null };

/** The user's id in the widget token, so one person is one UserJot member. */
export const externalId = (user: FeedbackUser) => `emuly-${user.id}`;

function splitName(user: FeedbackUser) {
  const parts = (user.name?.trim() || user.login).split(/\s+/);
  return { first: parts[0], last: parts.slice(1).join(" ") || undefined };
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** HS256 identity token for `uj.identify({ token })`. It lives 1 hour, the UserJot maximum. */
export function signIdentity(user: FeedbackUser, config: UserJotConfig, now = Date.now()): string | null {
  if (!config.secret) return null;
  const iat = Math.floor(now / 1000);
  const { first, last } = splitName(user);
  const payload = { sub: externalId(user), iss: config.projectId, aud: "userjot", iat, exp: iat + 3600,
    firstName: first, ...(last ? { lastName: last } : {}),
    ...(user.avatarUrl?.startsWith("https://") ? { avatar: user.avatarUrl } : {}),
    traits: { github_login: user.login } };
  const unsigned = `${base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${base64url(JSON.stringify(payload))}`;
  return `${unsigned}.${base64url(createHmac("sha256", config.secret).update(unsigned).digest())}`;
}
