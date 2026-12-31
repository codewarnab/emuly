import type { Article } from "./article";

export const CLOUD_FREE: Article = {
  path: "/run-android-emulator-in-the-cloud-free",
  title: "How to run an Android emulator in the cloud for free",
  description: "Run a full Android emulator in the cloud for free, with no install and no card. Emuly starts it in your own GitHub Codespace and shows it in your browser. Steps, costs and limits.",
  answer: "Yes, it is free. [Emuly](/) runs an Android emulator, from Android 11 to 17, in a GitHub Codespace on your own GitHub account. It uses the free Codespaces hours that GitHub gives every account. Copy the Emuly prompt into your coding agent, such as Claude Code, Codex or Cursor. Sign in to GitHub once. The agent starts the phone and gives you a link to open it in your browser. If your trial on another service expired, Emuly has no trial and no per-minute fee. Your free hours come back every month.",
  published: "2026-11-29",
  updated: "2026-12-31",
  readMin: 4,
  keywords: ["free Android emulator in the cloud", "run Android emulator online free", "cloud Android emulator free", "Android emulator in browser", "online Android emulator no install", "free Android emulator online", "Android emulator free trial expired", "cloud Android emulator without per-minute billing"],
  sections: [
    { id: "free", title: "Is it free, and what is the catch?", blocks: [
      { p: "Emuly never bills you. The phone runs in a codespace on your GitHub account, and GitHub gives free Codespaces hours each month. The phone uses a 4-core machine, so 1 hour of phone time uses 4 core-hours." },
      { table: { head: ["Your GitHub plan", "Free compute", "Phone time a month", "Free storage"], rows: [
        ["GitHub Free", "120 core-hours", "About 30 h", "15 GB-month"],
        ["GitHub Pro", "180 core-hours", "About 45 h", "20 GB-month"],
      ] } },
      { p: "Source: [GitHub Codespaces billing](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces), checked 6 Dec 2026." },
      { p: "**Students get GitHub Pro free.** Pro is part of the [GitHub Student Developer Pack](https://education.github.com/pack), so a student gets about 45 hours of phone time a month. Pro is also common for developers whose company pays for their GitHub account." },
      { list: [
        ["The hours have a limit", "You get about 30 hours a month on Free, or 45 hours on Pro."],
        ["A stopped phone uses storage", "It costs no hours, but it counts against your free storage. Delete phones you do not need."],
        ["The first boot is slow", "Android takes about 2 minutes to start."],
      ] },
      { note: "With no payment method on your GitHub account, GitHub stops the phone when your free hours run out. It does not bill you. If you added a card, set a $0 budget for Codespaces in your GitHub billing settings." },
    ] },
    { id: "trial-expired", title: "My free trial expired. What now?", blocks: [
      { p: "Most cloud emulators give a one-time trial, then bill per minute. Emuly has no trial and no per-minute fee. You get about 30 hours a month on GitHub Free and about 45 on Pro, and the hours come back every month." },
      { table: { head: ["Service", "Free time", "Comes back each month?", "After the free time"], us: "Emuly", rows: [
        ["Emuly", "About 30 h a month", "Yes", "GitHub stops the phone until next month. No bill without a card."],
        ["Genymotion Cloud", "1 h, once", "No", "Paid per minute"],
        ["Appetize", "0.5 h a month", "Yes", "3-minute sessions, then a paid plan"],
        ["BrowserStack App Live", "Trial, length not stated", "No", "Paid plan"],
        ["Phonebox", "None", "No", "From $20 a month, $0.06 per phone-minute"],
      ] } },
      { p: "See [pricing and limits](/pricing) for what uses your hours, and the [full comparison](/compare) for sources." },
    ] },
    { id: "steps", title: "Start a phone in 3 steps", blocks: [
      { steps: [
        "Open [emuly.xyz](/) and click **Copy prompt**.",
        "Paste the prompt into your coding agent, such as Claude Code, Codex or Cursor.",
        "Sign in to GitHub once when the agent asks. Android boots in about 2 minutes, and the agent gives you a link to the phone.",
      ] },
      { p: "Open the link in any browser. You tap, type and scroll like on a real phone. Your computer only shows the video, so it needs no Android SDK, no VT-x and little RAM." },
      { facts: true },
    ] },
    { id: "what", title: "What you get", blocks: [
      { list: [
        ["Android 11 to 17", "Google's own x86_64 images with KVM acceleration, so apps open quickly. Android 16 is the default. [Compare the versions](/android-emulator)."],
        ["Google Play, if you want it", "Turn it on when you create the phone. See [the Play Store guide](/android-emulator-with-play-store)."],
        ["A browser view", "A live video stream of the screen with touch and keyboard input."],
        ["APK installs", "Install from a file or a URL. See [how to test an APK online](/test-apk-online)."],
        ["An API for agents", "Your agent can take screenshots, read the screen, tap and type. See [the guide for AI agents](/free-cloud-android-emulator-for-ai-agents), or [test on several Android versions](/test-app-on-different-android-versions)."],
        ["adb and scrcpy", "Connect your own tools when you want them."],
      ] },
    ] },
    { id: "save-hours", title: "Make your hours last", blocks: [
      { list: [
        ["Stop the phone", "A stopped phone uses no compute hours. It keeps your apps and data."],
        ["Pick a short idle timeout", "Emuly stops an idle phone after the time you set, from 1 minute to 24 hours. A short time saves your hours."],
        ["Delete phones you do not need", "Storage of a stopped phone also counts against your free storage."],
      ] },
    ] },
    { id: "limits", title: "Limits", blocks: [
      { p: "Emuly has no real phones. An [iPhone simulator](/ios-simulator-online) is in beta, and it cannot install apps yet. A cold boot takes about 2 minutes. Banking and some streaming apps refuse to run on an emulator. Running phones share your Codespaces hours." },
    ] },
    { id: "other", title: "Other free options", blocks: [
      { table: { head: ["Option", "Free time", "Notes"], us: "Emuly", rows: [
        ["Emuly", "About 30 h a month", "Android 11 to 17 in your own codespace. No card."],
        ["Appetize", "0.5 h a month", "3-minute sessions. Good for short demos."],
        ["BrowserStack App Live", "Trial, length not stated", "Real phones. One-time trial, then paid."],
        ["Local emulator", "Free", "Needs about 8 GB of RAM and VT-x on your computer."],
      ] } },
      { p: "See the [full comparison of free cloud emulators](/compare)." },
    ] },
  ],
  related: [
    { href: "/test-apk-online", title: "Install and test an APK online, without a phone" },
    { href: "/android-emulator-for-low-ram-laptop", title: "Android emulator for a low-end PC or laptop (4 GB or 8 GB of RAM)" },
    { href: "/compare", title: "Free Android emulators online, compared" },
  ],
};
