import type { Article } from "./article";

export const LOW_RAM: Article = {
  path: "/android-emulator-for-low-ram-laptop",
  title: "Android emulator for a low-end PC or laptop (4 GB or 8 GB of RAM)",
  description: "Run Android on a low-end PC or laptop with 4 GB or 8 GB of RAM: a free cloud emulator in your browser, a real phone over USB, or lighter settings.",
  answer: "On a low-end PC or laptop with 4 GB of RAM, do not run the Android emulator locally. Use a real phone over USB, or a cloud emulator such as [Emuly](/), which runs Android 11 to 17 on a remote machine and only shows the screen in your browser. On an 8 GB laptop, a local emulator can work if you close Android Studio and use small settings, but it will be slow.",
  published: "2026-11-29",
  updated: "2026-12-31",
  readMin: 6,
  keywords: ["Android emulator for low end laptop", "Android emulator for low end PC without graphics card", "Android emulator 2GB RAM", "Android emulator low RAM", "Android emulator 4GB RAM", "Android emulator 8GB RAM", "lightweight Android emulator", "Android emulator for low end PC", "Android emulator without Android Studio"],
  sections: [
    { id: "why", title: "Why the emulator needs so much memory", blocks: [
      { p: "The Android emulator runs a full Android system in a virtual machine. Android itself wants 2 GB to 4 GB. Android Studio, Gradle and the build tools want several more. Google gives 8 GB as the minimum for Android Studio and recommends 16 GB." },
      { p: "With 8 GB, the IDE, a Gradle build and the emulator compete for the same memory. Your system then swaps to disk, and everything slows down. With 4 GB, there is not enough memory for the emulator at all." },
      { p: "New Android versions need more. For Android 17, [Google raised the minimum to 4 GB](https://developer.android.com/studio/releases/emulator) for the virtual phone alone. The emulator overwrites a lower setting, so the old advice to give it 2 GB does not work for that version." },
      { table: { head: ["Your computer", "Local emulator", "What to use"], rows: [
        ["2 GB or 4 GB of RAM", "No", "A cloud emulator in the browser, or a real phone"],
        ["8 GB of RAM", "Slow, with Android 16 or older", "A cloud emulator for long sessions and for Android 17"],
        ["16 GB of RAM or more", "Yes, with VT-x or AMD-V on", "Either one"],
        ["No VT-x, or a locked BIOS", "No", "[Options without VT-x](/android-emulator-without-vt-x)"],
        ["No graphics card", "Yes, but animations are slow", "A cloud emulator, because it sends only a video"],
      ] } },
    ] },
    { id: "options", title: "Your options at a glance", blocks: [
      { table: { head: ["Option", "RAM on your laptop", "Cost", "Notes"], us: "Cloud emulator (Emuly)", rows: [
        ["Cloud emulator (Emuly)", "A browser tab", "Free", "About 30 h a month on GitHub Free. Android 11 to 17. No install."],
        ["Real phone over USB", "Very little", "Free", "The fastest choice if you have an Android phone and a cable."],
        ["Local emulator, small settings", "8 GB or more", "Free", "Works on 8 GB if you close other apps. Not usable on 4 GB."],
        ["Paid cloud device farm", "A browser tab", "Paid", "Real phones from many brands. Free trials are short."],
      ] } },
    ] },
    { id: "cloud", title: "Option 1: a free cloud emulator", blocks: [
      { p: "A cloud emulator runs Android on a remote machine. Your laptop only shows a video of the screen and sends your taps. So the RAM on your laptop does not matter." },
      { p: "Emuly starts the emulator in a GitHub Codespace on your own account: a 4-core machine with 16 GB of RAM and hardware acceleration. Android gets 8 GB of that memory, so apps stay open. It uses the Codespaces hours in your GitHub plan, so it is free." },
      { list: [
        ["Your laptop stays free", "A local emulator fights your IDE, browser and Gradle for the same RAM and CPU. With Emuly, your laptop only shows a video, so you keep working while the phone runs."],
        ["The machine runs only the emulator", "Nothing else runs on the codespace, so Android gets all of its resources and feels smooth."],
        ["Apps stay open", "We measured both settings on the same codespace. With the default RAM, Android had 2000 MB free and killed 4 apps. With 8 GB, it had 5938 MB free and killed 0 apps. Boot took about 33 s in both cases."],
        ["Any Android version", "Choose [Android 11 to 17](/android-emulator) for each phone. You do not download several GB for each system image."],
        ["Your AI agent can use it", "Ask Claude Code, Codex or Cursor to [test your app on several versions](/test-app-on-different-android-versions). Your laptop does not run the phone, so it stays fast."],
        ["Many phones at once", "Each phone runs in its own codespace. Your agents can test on several phones at the same time, and your laptop does not slow down."],
      ] },
      { facts: true },
      { steps: [
        "Open [emuly.xyz](/) and click **Copy prompt**.",
        "Paste the prompt into your coding agent, or follow the steps on the page.",
        "Sign in to GitHub once. The phone opens in your browser in about 2 minutes.",
      ] },
      { p: "You can install your own APK, use adb and scrcpy from your laptop, and run Flutter or Expo hot reload against the phone." },
    ] },
    { id: "phone", title: "Option 2: a real phone over USB", blocks: [
      { p: "If you have an Android phone, it is the lightest test device. The phone runs the app, so your laptop uses almost no extra memory." },
      { steps: [
        "On the phone, open **Settings**, then **About phone**, and tap **Build number** 7 times to turn on developer options.",
        "In **Developer options**, turn on **USB debugging**, or **Wireless debugging** to work without a cable.",
        "Connect the phone and accept the prompt. Run `adb devices` to check that your laptop sees it.",
      ] },
    ] },
    { id: "settings", title: "Option 3: a local emulator with small settings", blocks: [
      { p: "On 8 GB, these settings make a local emulator usable. On 4 GB, they are not enough." },
      { list: [
        ["Close Android Studio", "Start the emulator from the command line with `emulator -avd <name>`, and build with Gradle in a terminal."],
        ["Lower the guest RAM", "In the AVD settings, set the RAM to 2048 MB. This works for Android 16 and older only."],
        ["Use an older, smaller image", "An x86_64 image without Google Play uses less memory than a Play Store image."],
        ["Turn off snapshots", "Start with `-no-snapshot` to skip the large snapshot file."],
        ["Use a small screen", "A 720p device profile needs less graphics memory than a large tablet."],
      ] },
      { note: "The emulator also needs hardware virtualization (VT-x or AMD-V). If your laptop does not have it, read [how to run an Android emulator without VT-x](/android-emulator-without-vt-x)." },
    ] },
    { id: "which", title: "Which one should you pick?", blocks: [
      { list: [
        ["4 GB laptop", "A cloud emulator, or a real phone. A local emulator will not run well."],
        ["8 GB laptop", "A cloud emulator for long sessions, or a local emulator with small settings for short tests."],
        ["Chromebook", "A cloud emulator in the browser. Most Chromebooks cannot run the Android emulator."],
        ["Work laptop with locked settings", "A cloud emulator. It needs nothing installed."],
      ] },
    ] },
  ],
  faq: [
    ["Can I run an Android emulator on a PC with 2 GB or 4 GB of RAM?", "Not a modern one on the PC itself. Android needs 2 GB to 4 GB before you open a browser or an editor. A cloud emulator needs only a browser tab, so it works on such a PC."],
    ["Can I run an Android emulator without a graphics card?", "Yes. The emulator can draw the screen on the CPU, but animations are slow on a weak CPU. With a cloud emulator, your PC only plays a video."],
    ["Is there an Android emulator for a low-end PC without a download?", "Yes. Emuly opens in the browser and needs no install. It is free within the Codespaces hours in your GitHub plan."],
    ["Is Emuly good for games on a low-end PC?", "No. It is made for app testing. The cloud machine has no graphics card, so 3D games are slow."],
  ],
  related: [
    { href: "/android-emulator-without-vt-x", title: "Run an Android emulator without VT-x or virtualization" },
    { href: "/android-emulator-in-github-codespaces", title: "Run the Android emulator in GitHub Codespaces" },
    { href: "/android-emulator", title: "Android emulator online: all versions from 11 to 17" },
    { href: "/compare", title: "Free Android emulators online, compared" },
  ],
};
