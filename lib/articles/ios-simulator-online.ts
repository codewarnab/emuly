import type { Article } from "./article";

/** The one page for iOS searches. Every other page stays about Android, so the two never compete. */
export const IOS_ONLINE: Article = {
  path: "/ios-simulator-online",
  title: "Free iOS simulator online, without a Mac (beta)",
  description: "Open an iPhone simulator with iOS 26.5 in your browser, free and without a Mac. It runs in your own GitHub Codespace. Setup time, agent API and limits of the beta.",
  answer: "Yes, you can use an iPhone simulator in your browser without a Mac. [Emuly](/) is a free Android emulator in the cloud, and it now has an iPhone in beta. The iPhone runs iOS 26.5 in a GitHub Codespace on your own account, on your free Codespaces hours. You can tap and swipe, and an AI agent can use it through an API. You cannot install your own apps on it yet.",
  published: "2026-12-31",
  updated: "2026-12-31",
  tested: "iOS 26.5 on a 4-core codespace",
  readMin: 3,
  keywords: ["iOS simulator online", "iPhone simulator online", "free iOS simulator", "iOS simulator without Mac", "iOS simulator on Windows", "iOS simulator on Linux", "iPhone simulator in browser", "iOS simulator for AI agents"],
  sections: [
    { id: "steps", title: "Start an iPhone in 3 steps", blocks: [
      { steps: [
        "Open [emuly.xyz](/) and sign in with GitHub.",
        "Click **New phone** and select **iPhone Beta**.",
        "Click **Create phone**. The first setup takes about 25 minutes, because the codespace downloads about 11 GB.",
      ] },
      { p: "The iPhone then opens in your browser on Windows, Linux, ChromeOS or a Mac. Your computer only shows the video." },
      { note: "Do you need a phone in about 2 minutes? Use the [free Android emulator](/run-android-emulator-in-the-cloud-free). It is the main product, and it can install apps." },
    ] },
    { id: "works", title: "What works in the beta", blocks: [
      { table: { head: ["Feature", "iPhone (beta)", "Android"], rows: [
        ["System", "iOS 26.5", "[Android 11 to 17](/android-emulator)"],
        ["First start", "About 25 minutes", "About 2 minutes"],
        ["Tap and swipe in the browser", "Yes, with one finger", "Yes"],
        ["Screenshots, taps and swipes for agents", "Yes", "Yes"],
        ["Install your own app", "Not yet", "Yes, an APK"],
        ["Read the screen as text (UI tree)", "Not yet", "Yes"],
        ["Your own tools", "No", "adb and scrcpy"],
      ] } },
      { p: "Audio, Maps, Photos, Messages, Search, Contacts, app links and widgets are off at first to keep the iPhone fast. You choose them when you create the phone. Audio is experimental." },
    ] },
    { id: "agents", title: "Use the iPhone from an AI agent", blocks: [
      { p: "Claude Code, Codex, Cursor and other agents can create the iPhone, take screenshots, tap and swipe. They use the same [HTTP API as for Android](/free-cloud-android-emulator-for-ai-agents)." },
      { code: "curl -X POST https://emuly.xyz/v1/phones \\\n  -H \"Authorization: Bearer $EMULY_KEY\" \\\n  -H \"Content-Type: application/json\" \\\n  -d '{\"device_preset\":\"iphone\"}'", title: "Create an iPhone" },
      { p: "Then use `GET /v1/phones/{id}/screenshot` to see the screen and `POST /v1/phones/{id}/input` to tap or swipe." },
    ] },
    { id: "cost", title: "What it costs", blocks: [
      { p: "Emuly never bills you. GitHub Free gives about 30 hours a month on the 4-core machine, and GitHub Pro gives about 45. The setup time also uses these hours, and Android phones share them. See [pricing and limits](/pricing)." },
    ] },
    { id: "limits", title: "Limits", blocks: [
      { list: [
        ["It is a simulator", "It is not a real iPhone. It has no camera, no cellular network and no App Store."],
        ["A restart is slow", "A stopped iPhone needed about 20 minutes to start again in our test."],
        ["A rebuild can erase data", "Do not keep anything important on it."],
        ["Apple's terms", "The iOS files come from Apple. Apple licenses its simulator for use on a Mac. Read [Apple's agreement](https://www.apple.com/legal/sla/docs/xcode.pdf) before you use it for your work."],
      ] },
    ] },
  ],
  notFor: [
    ["You must test your own iOS app", "Use Xcode on a Mac or a cloud service with iOS. See the [comparison of cloud emulators](/compare)."],
    ["You need real hardware", "Use a real iPhone or a [service with real phones](/alternatives/browserstack)."],
  ],
  faq: [
    ["Can I run an iOS simulator on Windows or Linux?", "Yes, in the browser. The iPhone runs in a GitHub Codespace, so your computer needs no Mac, no Xcode and no install."],
    ["Is the online iOS simulator free?", "Yes. It uses the Codespaces hours in your GitHub plan: about 30 hours a month on GitHub Free. Emuly needs no card."],
    ["Can I install an .ipa file?", "No. The beta cannot install apps. An .ipa file is made for a real iPhone and does not run in a simulator."],
    ["Is Emuly still an Android emulator?", "Yes. Android is the main product. The iPhone is a beta next to it."],
  ],
  related: [
    { href: "/run-android-emulator-in-the-cloud-free", title: "How to run an Android emulator in the cloud for free" },
    { href: "/free-cloud-android-emulator-for-ai-agents", title: "Free cloud Android emulator for AI agents" },
    { href: "/compare", title: "Free Android emulators online, compared" },
  ],
};
