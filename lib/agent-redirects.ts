import { SKILL_NAME } from "./agent-runbook.ts";

const SKILL = `/.well-known/skills/${SKILL_NAME}/SKILL.md`;

/**
 * Close guesses for the skill and docs addresses, used by next.config.ts. These are redirects and not
 * copies, because SKILL.md has relative links. Next.js ignores case in the source, so /skill.md also
 * covers /SKILL.md, and /agents.md covers /AGENTS.md.
 */
const GUESSES: Record<string, string> = {
  "/.well-known/skills": "/.well-known/skills/index.json",
  "/.well-known/agent-skills": "/.well-known/agent-skills/index.json",
  [`/.well-known/skills/${SKILL_NAME}`]: SKILL,
  [`/.well-known/agent-skills/${SKILL_NAME}`]: `/.well-known/agent-skills/${SKILL_NAME}/SKILL.md`,
  "/skill.md": SKILL,
  "/skill": SKILL,
  "/skills": SKILL,
  "/docs": "/llms.txt",
  "/agents.md": "/llms.txt",
  "/.well-known/llms.txt": "/llms.txt",
  "/openapi.json": "/v1/openapi.json",
  "/.well-known/openapi.json": "/v1/openapi.json",
};

/** Temporary, because a real /docs page may come later and browsers remember permanent redirects. */
export const agentRedirects = Object.entries(GUESSES).map(([source, destination]) => ({ source, destination, permanent: false }));
