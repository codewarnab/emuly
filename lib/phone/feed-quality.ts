/**
 * The one check for a live-feed quality name. Each caller passes the names it offers (browsers:
 * auto, sharp, saver; agents: bot, saver, auto) and decides what a bad value means: a 400, or a default.
 * Every name must be a key of liveQualities in phone/runner/scrcpy-protocol.mjs.
 */
export const BROWSER_QUALITIES = ["auto", "sharp", "saver"] as const;
export const AGENT_QUALITIES = ["bot", "saver", "auto"] as const;
export type AgentQuality = typeof AGENT_QUALITIES[number];

/**
 * What the browser relay asks the runner for. Audio only with `sound=1`: the page sends it when the speaker
 * is on or a recording runs. Do not read the older `audio=1` here. Pages from before 23 Dec 2026 always send
 * it, also with the speaker off, and that sound would use Vercel transfer for nobody.
 */
export function browserFeedQuery(params: URLSearchParams) {
  const query = new URLSearchParams({ quality: feedQuality(params.get("quality"), BROWSER_QUALITIES) ?? "auto" });
  if (params.get("sound") === "1") query.set("audio", "1");
  return query;
}

export function feedQuality<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : undefined;
}
