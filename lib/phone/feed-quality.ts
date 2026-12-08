/**
 * The one check for a live-feed quality name. Each caller passes the names it offers (browsers:
 * auto, sharp, saver; agents: bot, saver, auto) and decides what a bad value means: a 400, or a default.
 * Every name must be a key of liveQualities in phone/runner/scrcpy-protocol.mjs.
 */
export const BROWSER_QUALITIES = ["auto", "sharp", "saver"] as const;
export const AGENT_QUALITIES = ["bot", "saver", "auto"] as const;
export type AgentQuality = typeof AGENT_QUALITIES[number];

export function feedQuality<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : undefined;
}
