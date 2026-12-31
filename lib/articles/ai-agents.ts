import { agentGuides } from "./coding-agents";
import type { Article } from "./article";

const KEY = `base=https://emuly.xyz

# Start a sign-in. Open the link in the reply and approve it with GitHub.
curl -X POST "$base/v1/agent/device"
# {"device_code":"…","verification_uri_complete":"https://emuly.xyz/…","interval":5,"expires_in":600}

# Ask for the key every 5 s until you approve. Keep it out of logs and files.
curl -X POST "$base/v1/agent/device/token" -H "Content-Type: application/json" \
  -d '{"device_code":"<device_code>"}'
# {"key":"…"}  (before you approve: {"error":"authorization_pending"})
export EMULY_KEY=<key>`;

const EXAMPLE = `auth="Authorization: Bearer \EMULY_KEY"

# 1. Create a phone that stops after 30 idle minutes. The reply has its "id".
curl -X POST "$base/v1/phones" -H "$auth" \
  -H "Content-Type: application/json" -d '{"idle_timeout_min":30}'
id=<id>

# For another version, add "android_version":13. For the Play Store, add "play_store":true.

# 2. Wait until Android is ready. Call again while the reply has "timed_out": true.
curl "$base/v1/phones/$id?wait_for=ready&timeout_s=60" -H "$auth"

# 3. Open your web app or PWA in the phone's browser
curl -X POST "$base/v1/phones/$id/adb" -H "$auth" -H "Content-Type: application/json" \
  -d '{"args":["shell","am","start","-a","android.intent.action.VIEW","-d","https://example.com"]}'

# 4. Check the screen: the UI tree lists each element with its text and a tap point
curl "$base/v1/phones/$id/ui" -H "$auth" | grep -q "Example Domain" && echo PASS || echo FAIL

# 5. Save a screenshot as proof
curl "$base/v1/phones/$id/screenshot" -H "$auth" -o screen.png

# 6. Stop the phone. A stopped phone uses no compute hours.
curl -X POST "$base/v1/phones/$id/stop" -H "$auth"`;

export const AI_AGENTS: Article = {
  path: "/free-cloud-android-emulator-for-ai-agents",
  title: "Free cloud Android emulator for AI agents",
  description: "Emuly is a free cloud Android emulator that Claude Code, Codex, Cursor and other AI coding agents control through an HTTP API. No install, no card. It runs in your own GitHub Codespace.",
  answer: "Emuly is a free cloud Android emulator that Claude Code, Codex, Cursor and other AI coding agents control through an HTTP API. There is nothing to install and no card. The phone runs in your own GitHub Codespace, on the hours your GitHub plan includes. Your agent can choose any version from Android 11 to 17.",
  published: "2026-11-29",
  updated: "2026-12-31",
  readMin: 4,
  keywords: ["give AI agent an Android phone", "free cloud Android emulator for AI agents", "Android emulator API", "Android emulator for Claude Code", "Android emulator for Codex", "Android emulator for Cursor", "hosted Android emulator no install", "Ramus alternative", "Phonebox alternative", "Android emulator HTTP API", "control Android emulator over HTTP", "test PWA on Android emulator"],
  sections: [
    { id: "start", title: "How to start", blocks: [
      { steps: [
        "Open [emuly.xyz](/) and click **Copy prompt**.",
        "Paste the prompt into your coding agent.",
        "Sign in to GitHub once when the agent asks. The agent does every other step.",
      ] },
      { p: "The agent installs a small skill that tells it how to use the API. Then it starts a phone, waits for Android, and gives you a link to see the screen in your browser." },
      { p: "In my runs, Claude Code starts an Emuly phone, installs an app and tests the login in about 3 minutes." },
      { facts: true },
    ] },
    { id: "agents", title: "Find your agent’s Android guide", blocks: [
      { p: "[Claude Duet](/claude-duet-android-emulator) uses browser sign-in. Choose another agent below for a test you can run after setup." },
      { p: agentGuides.map(({ name, article }) => `[${name}](${article.path})`).join(" · ") },
    ] },
    { id: "can-do", title: "What your agent can do", blocks: [
      { list: [
        ["Choose the Android version", "Ask for Android 11 to 17, with or without Google Play. Your agent can [test the same steps on several versions](/test-app-on-different-android-versions)."],
        ["Start and stop phones", "Create a phone, wait until Android is ready, and stop it when the task ends."],
        ["See the screen", "Take a screenshot, or read the screen as a text tree of buttons and labels."],
        ["Tap and type", "Send adb input commands: tap, swipe, type text and press keys."],
        ["Install apps", "Install an APK from your computer or from a URL, then open it by package name."],
        ["Move files", "Push files to the phone and pull files from it."],
        ["Record the screen", "Record an MP4 with captions for each step, for example for a pull request."],
      ] },
    ] },
    { id: "api", title: "HTTP API quickstart", blocks: [
      { p: "Your agent usually makes these calls for you. You can also make them yourself with `curl`. The base URL is `https://emuly.xyz`. A self-hosted Emuly uses its own URL, such as `http://localhost:4321`." },
      { p: "**Get a key.** The key comes from a GitHub sign-in that you approve once. **Copy prompt** does this for your agent. To do it by hand, use the device sign-in:" },
      { code: KEY, title: "Get a key" },
      { p: "**Run a test.** This example starts a phone, opens a web page, checks the screen, saves a screenshot and stops the phone. Use the same steps for a PWA: put its URL in step 3 and a text from its first screen in step 4." },
      { code: EXAMPLE, title: "Test a web app" },
      { list: [
        ["Errors", "Each error reply has `error`, a stable code, and `message`. Most also have `fix`, the next call to make. A **401** means the key is not valid any more: get a new one."],
        ["Every route", "`GET /v1` lists every route in one line each, with no key. `GET /v1?route=POST%20/v1/phones` shows one route in full. The OpenAPI file is at [/v1/openapi.json](/v1/openapi.json)."],
        ["Install an APK", "Use the CLI or the Apps endpoint. See [test an APK online](/test-apk-online)."],
        ["MCP", "Emuly has no MCP server of its own. See [skill or MCP](/android-mcp-for-ai-agents) to use an Android MCP server with an Emuly phone."],
      ] },
    ] },
    { id: "versions", title: "Test on any Android version", blocks: [
      { p: "Name the version in your request. The agent creates a phone with that version and checks it before the test." },
      { language: "text", title: "Two versions in one request", code: `Test this branch on Android 11 and Android 16 with Emuly.
Build the debug APK, install it and run the sign-in flow on both.
Tell me what differs, with one screenshot from each phone.
Stop both phones when you finish.` },
      { p: "This helps when you check your `minSdk`, or when you reproduce a bug from an open source issue. See [the guide for several Android versions](/test-app-on-different-android-versions) and [all versions from 11 to 17](/android-emulator)." },
    ] },
    { id: "options", title: "Other options", blocks: [
      { p: "There are other ways to give an agent an Android phone. Most give a few free minutes, or they need the Android SDK on your computer." },
      { table: { head: ["Option", "Free", "Notes"], us: "Emuly", rows: [
        ["Emuly", "About 30 h a month", "Hosted in your own codespace. HTTP API and agent skill. Android, with an iPhone beta."],
        ["Local emulator", "Free", "Needs the Android SDK, about 8 GB of RAM and hardware virtualization on your computer."],
        ["[Ramus](https://ramus.dev/pricing)", "30 min a month", "Hosted cloud emulator for agents. 1 device at a time on the free plan."],
        ["[Phonebox](https://phonebox.dev/pricing)", "None", "Hosted MCP server. From $20 a month, $0.06 per phone-minute."],
        ["[TestingBot](https://testingbot.com/pricing)", "100 test minutes", "Browser and Appium testing on real phones and emulators."],
      ], checked: "2026-12-06" } },
      { p: "See the [full comparison of free cloud emulators](/compare)." },
    ] },
    { id: "limits", title: "Limits", blocks: [
      { p: "Emuly has no real phones. An [iPhone simulator](/ios-simulator-online) is in beta, and it cannot install apps yet. A cold boot takes about 2 minutes. Running phones share your [Codespaces hours](/pricing), and Emuly stops an idle phone after the time you set, from 1 minute to 24 hours." },
    ] },
  ],
  faq: [
    ["How do I give my AI agent an Android phone?", "Copy the prompt from emuly.xyz and paste it into your agent. Approve the sign-in with GitHub. The agent then creates a cloud phone and controls it through the API."],
    ["Does it work if my agent runs in the cloud?", "Yes, if the agent can send HTTPS requests to emuly.xyz. The phone does not run beside the agent, so the agent needs no KVM and no Android SDK."],
    ["Can I watch what the agent does?", "Yes. Open the phone page in your browser. You see the live screen and an activity log, and you can tap the screen yourself."],
  ],
  related: [
    { href: "/test-app-on-different-android-versions", title: "Test an app on any Android version with your AI agent" },
    { href: "/android-emulator-in-github-codespaces", title: "Run the Android emulator in GitHub Codespaces" },
    { href: "/test-apk-online", title: "Install and test an APK online, without a phone" },
    { href: "/compare", title: "Free Android emulators online, compared" },
  ],
};
