import { assertSelfHostEnvironment } from "./bin/selfhost-guard.mjs";
assertSelfHostEnvironment();
import type { NextConfig } from "next";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { agentRedirects } from "./lib/agent-redirects.ts";
import { skillVersion } from "./lib/agent-runbook.ts";

// The CLI hash for the old_cli count (lib/diagnostics/api-usage.ts). Only /v1/cli ships bin/emuly.mjs,
// so every other route gets the hash at build time. CR removed, as app/v1/cli/route.ts serves the file.
const cliSha7 = createHash("sha256").update(readFileSync("bin/emuly.mjs", "utf8").split(String.fromCharCode(13)).join("")).digest("hex").slice(0, 7);
// Each guide serves HTML or Markdown by Accept. Keep in step with lib/articles/index.ts.
// The agent guides and the Android version guides, such as /android-emulator/android-17.
const AGENT_GUIDE = "/android-emulator/:agent([a-z0-9-]+)";
const GUIDE_PATHS = [AGENT_GUIDE, "/android-emulator", "/test-app-on-different-android-versions", "/android-emulator-with-play-store", "/run-android-emulator-in-the-cloud-free", "/ios-simulator-online", "/free-cloud-android-emulator-for-ai-agents", "/claude-duet-android-emulator", "/android-emulator-in-github-codespaces", "/test-apk-online", "/android-emulator-for-low-ram-laptop", "/android-emulator-without-vt-x",
  "/pricing", "/android-mcp-for-ai-agents", "/alternatives", "/alternatives/genymotion-cloud", "/alternatives/appetize", "/alternatives/browserstack",
  "/vs", "/vs/genymotion-cloud", "/vs/appetize", "/vs/browserstack"];

/** Applied to every response. Script sources are not restricted yet: that needs a per-request
    nonce, which forces dynamic rendering. frame-ancestors blocks clickjacking now. */
const securityHeaders = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Browsers ignore HSTS on plain HTTP, so localhost and LAN testing are not affected.
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  // EMULY_SKILL_HASH: the console compares agent keys with it (lib/client-outdated.ts), and console
  // functions on Vercel do not ship content/skills, so the build fixes it like the CLI hash.
  env: { EMULY_CLI_SHA7: cliSha7, EMULY_SKILL_HASH: skillVersion() },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // These pages serve HTML or Markdown by Accept, so caches must key on it.
      { source: "/", headers: [{ key: "Vary", value: "Accept" }] },
      { source: "/self-host", headers: [{ key: "Vary", value: "Accept" }] },
      { source: "/compare", headers: [{ key: "Vary", value: "Accept" }] },
      { source: "/faq", headers: [{ key: "Vary", value: "Accept" }] },
      ...GUIDE_PATHS.map(source => ({ source, headers: [{ key: "Vary", value: "Accept" }] })),
    ];
  },
  async redirects() {
    return agentRedirects;
  },
  // AI agents that send Accept: text/markdown get the Markdown copy of the page.
  async rewrites() {
    const md = [{ type: "header" as const, key: "accept", value: ".*text/markdown.*" }];
    return { beforeFiles: [
      { source: "/", has: md, destination: "/index.md" },
      { source: "/self-host", has: md, destination: "/self-host.md" },
      { source: "/compare", has: md, destination: "/compare.md" },
      { source: "/faq", has: md, destination: "/faq.md" },
      ...GUIDE_PATHS.map(source => ({ source, has: md, destination: `${source}.md` })),
      { source: `${AGENT_GUIDE}.md`, destination: "/android-emulator/:agent/markdown" },
    ] };
  },
  // :target-current marks the current section in the guide contents list. It is valid CSS and the build
  // keeps it, but Turbopack's parser does not know it yet. Remove this when the warning is gone upstream.
  turbopack: { ignoreIssue: [{ path: "**/components/marketing/article-page.module.css", description: /'target-current' is not recognized/ }] },
  // A new git worktree starts with the build cache of the last used checkout, not a cold one.
  experimental: { turbopackSeedCacheFromWorktree: true },
  // OAuth callback URLs contain one-time codes. Never write request URLs to dev logs.
  logging: { incomingRequests: false },  cacheComponents: true,
  partialPrefetching: true,
  // Codespace tunnel stack (lib/github/codespace-tunnel.ts). These packages use optional
  // requires (node-rsa, cpu-features) and native Node APIs, so load them with plain require.
  // GET /v1/cli serves this file; a traced deployment must contain it.
  // lib/phone/phone-setup-files.ts reads phone/ by a dynamic path with turbopackIgnore, because
  // a traced dynamic path copies the whole repo (about 38 MB) into each function.
  outputFileTracingIncludes: { "/v1/cli": ["./bin/emuly.mjs"], "*": ["./phone/runner/*.mjs", "./phone/scripts/*", "./phone/ios/*"] },
  // Vercel uses Turso through @libsql/client/web, so native SQLite (about 9 MB per function) is dead
  // weight. lib/data/async-database.ts loads it only for file: URLs. Self-host copies full node_modules.
  outputFileTracingExcludes: { "*": ["node_modules/**/@libsql/{linux,darwin,win32}-*/**", "node_modules/**/libsql/**"] },
  serverExternalPackages: [
    "@microsoft/dev-tunnels-connections", "@microsoft/dev-tunnels-management",
    "@microsoft/dev-tunnels-contracts", "@microsoft/dev-tunnels-ssh", "@microsoft/dev-tunnels-ssh-tcp",
    "@grpc/grpc-js", "ssh2",
  ],
};

export default nextConfig;
