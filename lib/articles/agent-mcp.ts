import type { Article } from "./article";

// MCP vs skill facts checked 6 Dec 2026. MCP server names come from their own READMEs. Check again before each update.

export const AGENT_MCP: Article = {
  path: "/android-mcp-for-ai-agents",
  title: "Android phone for Claude Code, Codex and Cursor: skill or MCP",
  description: "Give Claude Code, Codex or Cursor a free cloud Android phone. Emuly uses an agent skill instead of an MCP server, so it adds almost nothing to the agent's context. You can still use an adb MCP server with an Emuly phone.",
  answer: "To let an AI coding agent test your Android app end to end, give it [Emuly](/): a free Android emulator (Android 11 to 17) in your own GitHub Codespace. The agent drives it through a small skill and an HTTP API, not an MCP server. A skill puts only its name and description in the agent's context until the agent needs it. If you prefer MCP, connect an adb-based MCP server such as mobile-mcp to the Emuly phone over adb.",
  published: "2026-12-06",
  updated: "2026-12-31",
  readMin: 4,
  keywords: ["Android MCP server", "Android emulator MCP", "MCP Android phone for Claude Code", "Android phone for Cursor", "Android phone for Codex", "let an AI agent test my Android app end to end", "mobile-mcp alternative", "agent skill vs MCP"],
  sections: [
    { id: "short-answer", title: "The short answer", blocks: [
      { steps: [
        "Open [emuly.xyz](/) and click **Copy prompt**.",
        "Paste the prompt into Claude Code, Codex or Cursor.",
        "Sign in to GitHub once. The agent installs the skill, starts a phone, installs your app and tests it.",
      ] },
      { p: "There is no MCP config to edit and no server to keep running. See [Free cloud Android emulator for AI agents](/free-cloud-android-emulator-for-ai-agents) for what the agent can do." },
    ] },
    { id: "why-skill", title: "Why Emuly uses a skill, not MCP", blocks: [
      { p: "An MCP client loads the full schema of every tool when the session starts. A phone needs many tools: start, stop, tap, swipe, type, screenshot, UI tree, install, logs and files. Those schemas stay in the context for the whole session, even when the agent never touches the phone." },
      { p: "A skill loads in steps. At start, the agent sees only the skill's name and a one-line description. It reads the full instructions only when the task needs a phone. Then it uses the HTTP API or the `emuly` CLI through the shell it already has." },
      { table: { head: ["", "Agent skill (Emuly)", "MCP server"], rows: [
        ["Context at session start", "Name and one-line description", "Every tool schema"],
        ["Setup", "One pasted prompt", "Edit the MCP config of each client"],
        ["Process to keep running", "None", "A local server for each session"],
        ["Works in", "Any agent with a shell: Claude Code, Codex, Cursor, Gemini CLI", "Any MCP client"],
      ] } },
      { p: "Some MCP clients now load tools on demand, which lowers the cost. Check what your client does." },
    ] },
    { id: "use-mcp", title: "If you still want MCP", blocks: [
      { p: "Most Android MCP servers, such as [mobile-mcp](https://github.com/mobile-next/mobile-mcp), talk to a device through adb. They expect an emulator on your computer. You can point them at an Emuly phone instead, so your computer needs no Android SDK image, no VT-x and little RAM." },
      { code: "# Forward the phone's adb port to your computer. Keep this terminal open.\ngh codespace ports forward 15555:5555 -c <codespace-name>\n\n# In a second terminal\nadb connect localhost:15555\nadb devices   # the MCP server now sees this device", title: "Terminal" },
      { p: "Emuly does not ship its own MCP server today." },
      { facts: true },
    ] },
    { id: "options", title: "Other options", blocks: [
      { table: { head: ["Option", "How the agent connects", "Where the phone runs", "Free"], us: "Emuly", rows: [
        ["Emuly", "Skill + HTTP API + CLI. Any adb MCP server also works", "Your GitHub Codespace", "About 30 h a month"],
        ["[mobile-mcp](https://github.com/mobile-next/mobile-mcp)", "MCP", "Your computer or a real phone", "Free, open source"],
        ["[Phonebox](https://phonebox.dev/pricing)", "Hosted MCP", "Their cloud", "No free plan"],
        ["Local emulator", "adb", "Your computer", "Free. Needs VT-x and about 8 GB of RAM"],
      ], checked: "2026-12-06" } },
    ] },
  ],
  faq: [
    ["Does Emuly have an MCP server?", "No. Emuly uses an agent skill and an HTTP API, because a skill adds almost nothing to the agent's context. You can connect any adb-based MCP server to an Emuly phone."],
    ["Can Codex and Cursor use Emuly?", "Yes. Any agent that can run shell commands can use the `emuly` CLI or the HTTP API. Paste the prompt from emuly.xyz into the agent."],
    ["Is it free?", "Yes. See [pricing](/pricing). The phone uses the Codespaces hours in your GitHub plan."],
  ],
  related: [
    { href: "/test-app-on-different-android-versions", title: "Test an app on any Android version with your AI agent" },
    { href: "/free-cloud-android-emulator-for-ai-agents", title: "Free cloud Android emulator for AI agents" },
    { href: "/android-emulator-in-github-codespaces", title: "Run the Android emulator in GitHub Codespaces" },
    { href: "/pricing", title: "Emuly pricing: free" },
  ],
};
