import type { Article } from "./article";

export const APK_ONLINE: Article = {
  path: "/test-apk-online",
  title: "Install and test an APK online, without a phone",
  description: "How to install and run an Android APK in your browser with no phone and no install: a free cloud emulator, what to check before you upload, and how it compares with other online tools.",
  answer: "To test an APK without a phone, run it on a cloud Android emulator. [Emuly](/) starts a free Android emulator, from Android 11 to 17, in your own GitHub Codespace and shows it in your browser. You drag in the APK, or your AI agent installs it, and you use the app like on a real phone.",
  published: "2026-11-29",
  updated: "2026-12-31",
  readMin: 5,
  keywords: ["test APK online", "run APK online", "install APK online", "APK emulator online free", "run Android app in browser", "ApkOnline alternative", "test Android app without phone", "test React Native app on cloud emulator", "Expo Android emulator online", "Flutter cloud Android emulator"],
  sections: [
    { id: "steps", title: "Test an APK in 3 steps", blocks: [
      { steps: [
        "Open [emuly.xyz](/) and click **Copy prompt**. Paste it into your coding agent, and sign in to GitHub once. Your agent starts the phone.",
        "Wait about 2 minutes while Android boots. Open the phone in your browser.",
        "Drag the APK onto the **Drop an APK here** box under the phone, or paste a direct link. The app installs and you use it like on a real phone.",
      ] },
      { facts: true },
    ] },
    { id: "ways", title: "Other ways to install the APK", blocks: [
      { p: "Pick the way that fits how you work. All of them install on the same phone." },
      { list: [
        ["Drag and drop", "Drop one APK, up to 1 GiB, on the phone page. Or paste a direct URL, so the phone downloads the file itself."],
        ["Ask your agent", "On the phone page, click **Test my app** or **Install an APK** under \"Copy a prompt for your agent\". Paste the prompt into your agent. It builds or installs the app, tests the main flows and sends you screenshots of each problem."],
        // TODO(skills.sh): switch this install line to `npx skills add codewarnab/emuly` so installs count toward the skills.sh listing (needs a careful update; the URL install also drives skill updates).
        ["The agent skill", "Run `npx skills add https://emuly.xyz -g -y` once. After that, tell your agent \"test this APK on Emuly\" in any chat."],
        ["The emuly CLI", "Run `emuly install <phone> app.apk`. It sends large files in parts and accepts the `-r`, `-t`, `-g` and `-d` flags of `adb install`."],
        ["The API", "Send `POST /v1/phones/{id}/app-installs` with an HTTPS URL or an upload, then poll the job until it is done. This fits CI."],
        ["adb", "Run `emuly dev <phone>` to connect your local `adb` to the phone. Then use `adb install app.apk` as usual."],
      ] },
    ] },
    { id: "errors", title: "Common install errors and fixes", blocks: [
      { table: { head: ["Error", "What it means", "Fix"], rows: [
        ["`INSTALL_FAILED_UPDATE_INCOMPATIBLE`", "An app with the same package name but a different signing key is already on the phone.", "Uninstall the old app, then install again."],
        ["`INSTALL_FAILED_VERSION_DOWNGRADE`", "The APK has a lower version code than the installed app.", "Install with `-d`, or uninstall first."],
        ["`INSTALL_FAILED_OLDER_SDK`", "The app needs a newer Android than the phone has.", "Lower `minSdk`, or create a phone with a [newer Android](/android-emulator)."],
        ["`INSTALL_FAILED_DEPRECATED_SDK_VERSION`", "The app targets a very old API: below 23 on Android 14, or below 24 on Android 15 and newer.", "Raise `targetSdk`, or test on [Android 13](/android-emulator/android-13) or older. For a quick test, run `adb install --bypass-low-target-sdk-block app.apk`."],
        ["`INSTALL_FAILED_NO_MATCHING_ABIS`", "The APK has native code only for ARM, and the phone cannot run it. This always happens on Android 13.", "Build with an `x86_64` ABI, use a universal APK, or choose another Android version."],
        ["`INSTALL_FAILED_TEST_ONLY`", "The APK is marked test-only, as Android Studio does for Run builds.", "Install with `-t`."],
        ["`INSTALL_PARSE_FAILED_NO_CERTIFICATES`", "The APK is not signed.", "Sign it, or build a debug APK, which is signed for you."],
        ["`INSTALL_FAILED_INSUFFICIENT_STORAGE`", "The phone is out of space.", "Uninstall apps you do not need, or wipe the phone."],
      ] } },
      { p: "An `.aab` file does not install directly. Convert it to an APK with `bundletool build-apks --mode=universal` first." },
    ] },
    { id: "local", title: "Test against your local code", blocks: [
      { p: "The phone is in the cloud, but it can still work with the code on your computer." },
      { list: [
        ["Reach your local server", "Run `emuly link <phone> 3000`. The app on the phone can now call `localhost:3000` on your computer, so you test against your local backend."],
        ["Hot reload", "Run `emuly dev <phone> 8081`. Your local `adb` sees the phone, so `flutter run` and React Native hot reload work like with a phone on a cable."],
        ["Use your network", "Run `emuly proxy <phone>`. The phone sends its traffic through your computer, so your VPN, local DNS and country apply. Run `emuly proxy <phone> off` to stop."],
      ] },
    ] },
    { id: "frameworks", title: "React Native, Expo, Flutter and Kotlin apps", blocks: [
      { p: "First run `emuly dev <phone>` on your computer. Your local `adb` then sees the cloud phone, like a phone on a cable. The command prints the device serial, such as `127.0.0.1:15555`, and the next command to run." },
      { table: { head: ["Framework", "Run with hot reload", "Build an APK to share"], rows: [
        ["React Native", "`npx react-native run-android --deviceId <serial>`. Metro on port 8081 reaches the phone through `adb reverse`.", "`cd android && ./gradlew assembleRelease`"],
        ["Expo", "`npx expo run:android --device <serial>` for a development build. `npx expo start`, then press `a`, for Expo Go.", "`eas build -p android --profile preview` with `buildType: apk`"],
        ["Flutter", "`flutter run -d <serial>`", "`flutter build apk`"],
        ["Kotlin or Java", "Run from Android Studio, or `./gradlew installDebug`", "`./gradlew assembleDebug`"],
      ] } },
      { list: [
        ["Include x86_64", "The phone is x86_64. A build for `arm64-v8a` only fails with `INSTALL_FAILED_NO_MATCHING_ABIS`. Default debug builds include x86_64. Do not limit the ABIs in release builds you test."],
        ["Expo Go or a development build", "Expo Go runs only JavaScript and the modules that Expo Go includes. An app with its own native code needs a development build or an APK."],
        ["A local API", "Add its port after the phone id, such as `emuly dev <phone> 3000`. The app then calls `localhost:3000`."],
        ["After a reconnect", "Flutter loses its debug connection. Run `flutter run` again."],
      ] },
    ] },
    { id: "what", title: "What you can test", blocks: [
      { list: [
        ["Your own app", "Debug and release builds, with logs from `adb logcat`."],
        ["Large apps", "Install from a direct URL. The phone downloads the file, so your upload speed does not matter."],
        ["Several versions", "Install an update over the old version to test an upgrade."],
        ["Android versions", "Choose Android 11 to 17 for each phone, or let your agent [test the same steps on several versions](/test-app-on-different-android-versions)."],
        ["Screen sizes", "Pick a phone or a tablet screen when you create the phone."],
        ["A video for a bug report", "Record the screen as an MP4, with a caption for each step."],
        ["Crashes", "See the app's crashes, ANRs and installs as events, without reading all of `adb logcat`."],
        ["Accessibility", "Step through the app with TalkBack. A recording can include subtitles of what TalkBack said."],
        ["Test files", "Download a file from a URL onto the phone, for example a photo or a PDF to open in your app."],
      ] },
    ] },
    { id: "safe", title: "Is it safe to upload an APK?", blocks: [
      { p: "The emulator runs in a codespace on your own GitHub account, not on a shared server. Nobody else can see the phone or the files on it. When you delete the phone, GitHub deletes the codespace and everything in it." },
      { list: [
        ["Smallest GitHub access", "Emuly asks GitHub only for the `codespace` scope. It cannot read your code or your other repos."],
        ["Encrypted tokens", "Emuly stores your GitHub token encrypted with AES-256-GCM, never in plain text."],
        ["Short-lived access", "The browser gets a short-lived ticket to view the phone. Agent keys can be revoked at any time in the console."],
        ["Open source", "You can read all the code on [GitHub](https://github.com/codewarnab/emuly), or [host it yourself](/self-host)."],
      ] },
      { note: "Only install APKs from sources you trust. An emulator keeps a bad app away from your own phone, but the app can still reach the internet and any account you sign in to on the emulator." },
    ] },
    { id: "limits", title: "What does not work", blocks: [
      { list: [
        ["iOS apps", "The [iPhone simulator](/ios-simulator-online) on Emuly is a beta and cannot install apps yet. An .ipa file needs a Mac or an iOS cloud service."],
        ["Some protected apps", "Banking and some streaming apps refuse to run on an emulator."],
        ["Hardware features", "There is no real camera, NFC, fingerprint sensor or phone network."],
        ["ARM-only apps", "The emulator is x86_64. Android translates most ARM apps, but a few native apps do not run. On Android 13, none of them run."],
      ] },
    ] },
    { id: "compare", title: "Other ways to run an APK online", blocks: [
      { table: { head: ["Tool", "Free time", "Notes"], us: "Emuly", rows: [
        ["Emuly", "About 30 h a month", "Android 11 to 17, your own codespace, API for agents."],
        ["Appetize", "0.5 h a month", "3-minute sessions. Good for short demos."],
        ["BrowserStack App Live", "Trial, length not stated", "Real phones. One-time trial, then paid."],
        ["ApkOnline", "None", "The site no longer loads (checked 6 Dec 2026)."],
      ] } },
      { p: "See the [full comparison of free cloud emulators](/compare)." },
    ] },
    { id: "advanced", title: "Advanced testing: CA certificates and a writable system", blocks: [
      { p: "Some tests need more control of the phone. Ask your agent to turn these on, or use the API." },
      { list: [
        ["Trust a CA certificate", "Add your proxy's CA, for example from mitmproxy, Charles or Burp, to inspect your app's HTTPS traffic. No restart. `POST /v1/phones/{id}/system/cert`."],
        ["Writable /system", "Boot Android with a writable `/system` partition to change system files. The phone restarts. `POST /v1/phones/{id}/system/writable`, and `DELETE` to go back to read-only."],
      ] },
      { note: "Turn these off when you finish. A trusted CA lets the proxy read all HTTPS traffic on the phone." },
    ] },
  ],
  faq: [
    ["Can I test an APK on an older Android version online?", "Yes. Choose Android 11, 12, 13, 14, 15, 16 or 17 when you create the phone. The version is fixed, so create one phone for each version you need."],
    ["Can I run an APK online without an upload to a shared site?", "Yes. With Emuly the APK goes to a codespace on your own GitHub account. Other people cannot open that phone."],
    ["Can an AI agent test my APK?", "Yes. Give your agent the APK and the steps. It installs the app, taps through it and sends you screenshots."],
  ],
  related: [
    { href: "/test-app-on-different-android-versions", title: "Test an app on any Android version with your AI agent" },
    { href: "/android-emulator-for-low-ram-laptop", title: "Android emulator for a low-end PC or laptop (4 GB or 8 GB of RAM)" },
    { href: "/free-cloud-android-emulator-for-ai-agents", title: "Free cloud Android emulator for AI agents" },
    { href: "/compare", title: "Free Android emulators online, compared" },
  ],
};
