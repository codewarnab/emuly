import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import nextConfig from "../next.config.ts";
import { agentRedirects } from "./agent-redirects.ts";
import { SKILL_NAME, skillFile, skillNotFound } from "./agent-runbook.ts";

const base = "https://emuly.example";

/**
 * The table from issue #98, written out by hand. Do not build it from agent-redirects.ts, or a wrong
 * destination there would also change what this test expects.
 */
const EXPECTED: Record<string, string> = {
  "/.well-known/skills": "/.well-known/skills/index.json",
  "/.well-known/agent-skills": "/.well-known/agent-skills/index.json",
  "/.well-known/skills/emuly-playbook": "/.well-known/skills/emuly-playbook/SKILL.md",
  "/.well-known/agent-skills/emuly-playbook": "/.well-known/agent-skills/emuly-playbook/SKILL.md",
  "/SKILL.md": "/.well-known/skills/emuly-playbook/SKILL.md",
  "/skill.md": "/.well-known/skills/emuly-playbook/SKILL.md",
  "/skill": "/.well-known/skills/emuly-playbook/SKILL.md",
  "/skills": "/.well-known/skills/emuly-playbook/SKILL.md",
  "/docs": "/llms.txt",
  "/AGENTS.md": "/llms.txt",
  "/agents.md": "/llms.txt",
  "/.well-known/llms.txt": "/llms.txt",
  "/openapi.json": "/v1/openapi.json",
  "/.well-known/openapi.json": "/v1/openapi.json",
};

/** The addresses with a wrong or missing destination, and the rules that the table does not have. */
function mistakes(rules: typeof agentRedirects) {
  // Next.js matches sources without case, so one rule covers /skill.md and /SKILL.md.
  const actual = new Map(rules.map(({ source, destination }) => [source.toLowerCase(), destination]));
  const known = new Set(Object.keys(EXPECTED).map(address => address.toLowerCase()));
  return [
    ...Object.keys(EXPECTED).filter(address => actual.get(address.toLowerCase()) !== EXPECTED[address]),
    ...[...actual.keys()].filter(source => !known.has(source)),
  ];
}

/** Folders in app/ like (marketing), which are not part of the address. */
const GROUPS = ["", ...readdirSync("app").filter(name => /^\(.+\)$/.test(name)).map(name => `/${name}`)];

/** True for an address that a route, a page, a file in public/ or the skill folder answers with 200. */
function exists(address: string) {
  const skill = /^\/\.well-known\/(?:skills|agent-skills)\/(.+)$/.exec(address)?.[1];
  if (skill === "index.json") return true;
  if (skill) return skill.startsWith(`${SKILL_NAME}/`) && skillFile(skill.slice(SKILL_NAME.length + 1), base) !== null;
  return existsSync(`public${address}`) || GROUPS.some(group => ["route.ts", "page.tsx"].some(file => existsSync(`app${group}${address}/${file}`)));
}

test("the check for existing addresses knows routes, pages and public files", () => {
  for (const address of ["/llms.txt", "/pricing", "/sw-dev.js"]) assert.ok(exists(address), address);
  assert.ok(!exists("/no-such-page"));
});

test("next.config.ts uses the redirects", async () => {
  assert.deepEqual(await nextConfig.redirects?.(), agentRedirects);
});

test("each guessed address redirects once, for now, to an address that exists", () => {
  // Next.js matches sources without case, so compare them the same way.
  const sources = agentRedirects.map(({ source }) => source.toLowerCase());
  assert.equal(new Set(sources).size, sources.length);
  for (const { source, destination, permanent } of agentRedirects) {
    assert.equal(permanent, false, source);
    assert.ok(exists(destination), `${source} leads to ${destination}`);
    assert.ok(!exists(source), `${source} works without a redirect`);
    assert.ok(!sources.includes(destination.toLowerCase()), `${source} needs two redirects`);
  }
});

test("each address in the table from issue #98 leads to its own page", () => {
  assert.deepEqual(mistakes(agentRedirects), []);
});

test("the table finds a wrong, a missing and an extra redirect", () => {
  const wrong = agentRedirects.map(rule => (rule.source === "/docs" ? { ...rule, destination: "/v1/openapi.json" } : rule));
  assert.deepEqual(mistakes(wrong), ["/docs"]);
  assert.deepEqual(mistakes(agentRedirects.filter(({ source }) => source !== "/docs")), ["/docs"]);
  assert.deepEqual(mistakes([...agentRedirects, { source: "/api", destination: "/llms.txt", permanent: false }]), ["/api"]);
});

test("a wrong address in a skills folder lists addresses that exist", () => {
  for (const registry of ["skills", "agent-skills"]) {
    const links = skillNotFound(`${base}/`, registry).match(/https:\S+/g) ?? [];
    assert.equal(links.length, 3);
    for (const link of links) assert.ok(exists(link.slice(base.length)), link);
    assert.ok(links[0].includes(`/${registry}/`) && links[1].includes(`/${registry}/`));
  }
});

test("the skills route sends that help with a 404, and only for the two skills folders", () => {
  const route = readFileSync("app/.well-known/[registry]/[...path]/route.ts", "utf8");
  assert.match(route, /new Response\(skillNotFound\(env\.baseUrl, registry\), \{ status: 404,/);
  assert.match(route, /const REGISTRIES = \["skills", "agent-skills"\];/);
  assert.match(route, /if \(!REGISTRIES\.includes\(registry\)\) return new Response\("Not found", \{ status: 404 \}\);/);
});
