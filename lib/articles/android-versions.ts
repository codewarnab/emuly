import type { Article, Block, Shot } from "./article.ts";
import { ANDROID_VERSIONS, DEFAULT_ANDROID_VERSION } from "../shared/phone-images.ts";

// Facts come from developer.android.com/about/versions/<n>/behavior-changes-all and behavior-changes-<n>, checked 31 Dec 2026.
// What works on each image comes from the tests in PR 99. Keep it in step with components/phone/version-preview.tsx
// and "Android version" in content/skills/emuly-playbook/SKILL.md.

/** The share of devices, from the file that Android Studio shows in its New Project dialog. Update all rows together. */
export const SHARE_SOURCE = "https://dl.google.com/android/studio/metadata/distributions.json";
export const SHARE_DATE = "1 Oct 2026";
const DEVICE_SHARE: Record<number, number> = { 17: 0.9, 16: 25.4, 15: 14.7, 14: 15.3, 13: 11.8, 12: 9.6, 11: 10.5 };
const share = (v: number) => `${DEVICE_SHARE[v]!.toFixed(1)}%`;
/** Devices on this version or a newer one: what an app reaches when it is the minSdk. */
const reach = (v: number) => `${Object.entries(DEVICE_SHARE).filter(([k]) => Number(k) >= v).reduce((sum, [, n]) => sum + n, 0).toFixed(1)}%`;

type Version = {
  released: string;
  updated: string;
  /** The end of the first paragraph: why somebody tests on this version. */
  why: string;
  keywords?: string[];
  /** [change, who it affects, what to check] */
  changes: [string, string, string][];
  changesIntro: string;
  prompt: string;
  commands: { title: string; code: string };
  commandNote: string;
  /** The first start without a prebuild, as measured. */
  firstStart: string;
  arm: string;
  talkback: string;
  limits: [string, string][];
  faq: [string, string][];
  readMin: number;
};

const ALL = "Every app on the device";
const target = (api: number) => `Apps that target API ${api} or higher`;

const VERSIONS: Record<number, Version> = {
  17: {
    released: "June 2026", updated: "2026-12-31", readMin: 5,
    why: "Use it to find what breaks before your users get the update, without 4 GB of spare RAM on your own computer.",
    keywords: ["Android 17 QPR2 emulator", "API 37 emulator", "Android 17 simulator online"],
    changesIntro: "Android 17 changes two groups of apps. Some changes apply as soon as a phone gets the update. Others start only when you raise `targetSdk` to 37.",
    changes: [
      ["Memory limits", ALL, "Open the heaviest screen for a few minutes. Look for `MemoryLimiter` in the exit reasons of your app."],
      ["Background audio", ALL, "Start audio with the app in the background. Playback now fails with no error message."],
      ["SMS codes", ALL, "WebOTP messages reach other apps 3 hours late. Test your sign-in code flow."],
      ["Local network permission", target(37), "Connect to a device on the LAN. The app must ask for `ACCESS_LOCAL_NETWORK`."],
      ["`static final` fields", target(37), "Changing one by reflection throws an exception. Changing one through JNI crashes the app."],
      ["Large screens", target(37), "You cannot opt out of resizing any more. Test on a tablet screen."],
    ],
    prompt: `Create an Emuly phone with Android 17.
Build the debug APK of this project, install it and open it.
Walk through the main screens. Then set a 200 MB memory limit
on the app process and repeat the heaviest screen.
Report crashes, blank screens and permission dialogs,
with a screenshot of each. Stop the phone when you finish.`,
    commands: { title: "Memory limit test on Android 17", code: `# See the limits that are active
adb shell am memory-limiter status

# Limit one process to 200 MB, then use the app
adb shell pidof com.example.app
adb shell am memory-limiter manual <pid> 200

# Remove the manual limit
adb shell am memory-limiter manual <pid> none` },
    commandNote: "Google documents these commands in [behavior changes for all apps on Android 17](https://developer.android.com/about/versions/17/behavior-changes-all). They do nothing on a device without memory limits, so check `status` first.",
    firstStart: "In our tests on two 4-core codespaces, a new Android 17 phone booted in about 2 minutes once its image was installed. The standard image is 8.8 GB unpacked, so the download makes the first start longer.",
    arm: "Yes. We installed an ARM-only app and an x86_64 app.",
    talkback: "Limited. It turns on, but an agent cannot move it between items.",
    limits: [
      ["TalkBack", "It turns on, but an agent cannot step through items or read its speech. Use an Android 16 phone for accessibility tests."],
      ["Exact build", "Emuly uses Android 17 QPR2 (API 37.2). A phone that still runs the June release can behave differently."],
    ],
    faq: [
      ["How much RAM does the Android 17 emulator need?", "At least 4 GB for the virtual phone alone. [Google raised the minimum](https://developer.android.com/studio/releases/emulator) for API 37, and the emulator overwrites a lower setting. Android Studio and your browser need memory on top of that. With Emuly the phone uses the memory of the codespace, not of your computer."],
      ["Do I have to target API 37 now?", "Not yet. Google Play has asked for API 36 for new apps and updates [since 31 August 2026](https://support.google.com/googleplay/android-developer/answer/11926878). But some Android 17 changes affect every app, so test your current build on it."],
      ["Can I run Android 17 without a Pixel phone?", "Yes. An emulator runs the same Android 17 platform code with virtual hardware. Test the camera, Bluetooth and phone-network features on a real device."],
    ],
  },
  16: {
    released: "June 2025", updated: "2026-12-31", readMin: 4,
    why: "It is the default Emuly phone and the version most Android devices run today, so it is the best first test for almost any app.",
    keywords: ["API 36 emulator", "Android 16 emulator web"],
    changesIntro: "Google Play has asked new apps and updates to target Android 16 (API 36) since 31 August 2026. These are the changes that show up on the screen.",
    changes: [
      ["Edge-to-edge", target(36), "The opt-out no longer works. Check that buttons do not sit under the status bar or the navigation bar."],
      ["Predictive back", target(36), "`onBackPressed` is not called any more. Press Back on every screen that handles it."],
      ["Large screens", target(36), "Fixed orientation is ignored from 600 dp wide. Open the app on the tablet preset."],
      ["Background jobs", ALL, "Jobs that run beside a foreground service now have a time quota. Check long uploads and syncs."],
      ["Themed icons", "Every app, from QPR2", "Android makes a themed icon if you have none. Add a monochrome layer to control it."],
    ],
    prompt: `Create an Emuly phone with Android 16 and a tablet screen.
Install the APK I give you and open every main screen.
Check two things: no button sits under the system bars,
and Back returns to the previous screen everywhere.
Save a screenshot of each problem. Stop the phone at the end.`,
    commands: { title: "Background job tests on Android 16", code: `# Apply the new quota to jobs beside a foreground service
adb shell am compat enable OVERRIDE_QUOTA_ENFORCEMENT_TO_FGS_JOBS com.example.app

# Put the app in a stricter bucket, then check it
adb shell am set-standby-bucket com.example.app rare
adb shell am get-standby-bucket com.example.app` },
    commandNote: "The full list is in Google's [behavior changes for apps that target Android 16](https://developer.android.com/about/versions/16/behavior-changes-16).",
    firstStart: "Android 16 is the default, so Emuly keeps it ready in a prebuild. In a test on 30 December 2026, Android was ready 79 seconds after it started.",
    arm: "Yes, for most apps.",
    talkback: "Yes. An agent can move it and read what it says.",
    limits: [
      ["16 KB memory pages", "Emuly uses Google's standard image. Google has separate 16 KB images for that test. Run `adb shell getconf PAGE_SIZE` to see the page size of a phone."],
    ],
    faq: [
      ["Why is Android 16 the default?", "It has the largest share of any version in [Google's data](https://dl.google.com/android/studio/metadata/distributions.json): 25.4% of devices on 1 October 2026. It is also the only Emuly version where an agent can fully use TalkBack."],
      ["Can I test a tablet layout on Android 16?", "Yes. Choose **Tablet** as the phone type, or run `emuly create --android 16 --preset pixel_tablet`. This matters because Android 16 ignores a fixed orientation on large screens."],
      ["Is Android 16 enough, or do I need older versions too?", "Android 16 and newer cover about 26% of devices. Test your `minSdk` version as well. [Your agent can test several versions](/test-app-on-different-android-versions) in one request."],
    ],
  },
  15: {
    released: "2024", updated: "2026-12-31", readMin: 4,
    why: "It is the version that first forced apps to draw behind the system bars, so layout bugs often start here.",
    keywords: ["API 35 emulator", "Android 15 emulator without download"],
    changesIntro: "Most Android 15 reports are about layout and long background work.",
    changes: [
      ["Edge-to-edge", target(35), "The app draws behind the status bar and the navigation bar. Look for hidden buttons and titles."],
      ["Data sync services", target(35), "A `dataSync` foreground service stops after 6 hours in a day. Handle `onTimeout`."],
      ["Force stop", ALL, "A stopped app loses its pending intents, so alarms and widgets wait until the user opens it."],
      ["Codes in notifications", ALL, "Most notification listeners cannot read one-time codes any more."],
      ["Old apps", "Apps that target API 23 or lower", "They do not install. The error is `INSTALL_FAILED_DEPRECATED_SDK_VERSION`."],
    ],
    prompt: `Create an Emuly phone with Android 15.
Install app-debug.apk and visit each screen in the main menu.
Read the UI tree on every screen. List each button or title
that overlaps the status bar or the navigation bar.
Then compare the same screens on Android 14, where the app
does not draw edge to edge by default.
Stop both phones at the end.`,
    commands: { title: "Foreground service timeout on Android 15", code: `# Turn the time limits on for one app
adb shell am compat enable FGS_INTRODUCE_TIME_LIMITS com.example.app

# Shorten the 6 hour limit to 60 seconds for the test
adb shell device_config put activity_manager data_sync_fgs_timeout_duration 60000` },
    commandNote: "You do not have to wait 6 hours. Google gives these commands in [behavior changes for apps that target Android 15](https://developer.android.com/about/versions/15/behavior-changes-15).",
    firstStart: "In our tests without a prebuild, setup took 7 to 8 minutes. Android then booted in 71 to 102 seconds.",
    arm: "Yes, for most apps.",
    talkback: "Limited. It turns on, but an agent cannot read its speech.",
    limits: [
      ["TalkBack speech", "TalkBack turns on, but Emuly cannot read what it says on this version. Use Android 16 for that test."],
      ["16 KB memory pages", "Android 15 added support for them, but Emuly uses Google's standard image. Use Google's separate 16 KB image to test native libraries."],
    ],
    faq: [
      ["Why does my app look wrong only on Android 15?", "It probably targets API 35, which turns on edge-to-edge. On Android 14 the same build stays between the system bars. Run both versions and compare the same screen."],
      ["Do I need Android 15 to test 16 KB pages?", "You need Android 15 or newer and a 16 KB system image. The standard image that Emuly uses is not that image. From 1 February 2027, Google Play [refuses updates without 16 KB support](https://developer.android.com/guide/practices/page-sizes) for apps that target API 35 or higher."],
      ["Which apps cannot install on Android 15?", "Apps with a `targetSdk` below 24. For a test, run `adb install --bypass-low-target-sdk-block app.apk`."],
    ],
  },
  14: {
    released: "2023", updated: "2026-12-31", readMin: 4,
    why: "It is the second most common Android version, and it is strict about services, alarms and photo access.",
    keywords: ["API 34 emulator", "Android 14 emulator without download"],
    changesIntro: "Android 14 turns several old warnings into crashes or refusals. A build that works on Android 13 can stop here.",
    changes: [
      ["Service types", target(34), "Each foreground service needs a type. Start every service in your app once."],
      ["Broadcast receivers", target(34), "A receiver that you register in code needs `RECEIVER_EXPORTED` or `RECEIVER_NOT_EXPORTED`."],
      ["Selected photos", target(34), "The user can share only some photos. Pick two photos and check your gallery."],
      ["Exact alarms", "New installs that target API 33 or higher", "The permission is off by default. Check reminders after a clean install."],
      ["Large text", ALL, "Fonts now scale to 200%. Look for cut text and broken rows."],
    ],
    prompt: `Create an Emuly phone with Android 14.
Install the APK as a new install, not an update.
Set a reminder in the app and tell me if Android blocks it.
Then attach a photo, but allow access to only one photo.
Last, set the font size to the maximum and check the home screen.
Send a screenshot of each step and stop the phone.`,
    commands: { title: "Font size and old apps on Android 14", code: `# Use the largest font, check the app, then go back
adb shell settings put system font_scale 2.0
adb shell settings put system font_scale 1.0

# Install an app that targets an API level below 23
adb install --bypass-low-target-sdk-block old-app.apk` },
    commandNote: "Read the full list in Google's [behavior changes for apps that target Android 14](https://developer.android.com/about/versions/14/behavior-changes-14).",
    firstStart: "In our tests without a prebuild, setup took 7 minutes for a standard phone and 12 minutes with Google Play. Android then booted in 71 to 102 seconds.",
    arm: "Yes, for most apps.",
    talkback: "Yes, but restart a new phone once before an agent reads its speech.",
    limits: [
      ["First TalkBack use", "Its speech can be empty the first time on a new phone. Stop and start the phone once."],
    ],
    faq: [
      ["Why do my reminders not fire on Android 14?", "A new install does not get the exact alarm permission by default. An update can keep it, so the bug shows only on a clean install. Test with a new phone or uninstall the app first."],
      ["How do I test partial photo access?", "Install a build that targets API 34 or higher and open the screen that asks for photo access. Choose the option to select photos, and share one. Your app should show that photo and a way to add more."],
      ["Is Android 14 still worth testing?", "Yes. It runs on 15.3% of devices in [Google's data](https://dl.google.com/android/studio/metadata/distributions.json) from 1 October 2026. Only Android 16 has more."],
    ],
  },
  13: {
    released: "2022", updated: "2026-12-31", readMin: 4,
    why: "It is the first version where an app must ask before it shows a notification, so it is the place to test your permission flow.",
    keywords: ["API 33 emulator", "Android 13 emulator without download"],
    changesIntro: "Android 13 is about permissions. Most of the work is to check what your app does after the user says no.",
    changes: [
      ["Notifications", ALL, "They are off on a new install until the user allows them. Test both answers."],
      ["Photos, video and audio", target(33), "Three permissions replace `READ_EXTERNAL_STORAGE`. Check the screens that read media."],
      ["Nearby Wi-Fi", target(33), "Wi-Fi features ask for `NEARBY_WIFI_DEVICES` in place of location."],
      ["Task Manager", ALL, "The user can stop your foreground service from the notification drawer."],
      ["Clipboard preview", ALL, "Copied text shows on the screen. Mark passwords as sensitive."],
    ],
    prompt: `Create an Emuly phone with Android 13.
Install an APK that has x86_64 code and open it.
When the app asks to send notifications, deny it.
Check that the app still works and explains how to turn them on.
Then reset the permission, allow it and trigger one notification.
Send a screenshot of both paths and stop the phone.`,
    commands: { title: "Notification permission on Android 13", code: `# Back to a new install: the app can ask again
adb shell pm revoke com.example.app android.permission.POST_NOTIFICATIONS
adb shell pm clear-permission-flags com.example.app \\
  android.permission.POST_NOTIFICATIONS user-set
adb shell pm clear-permission-flags com.example.app \\
  android.permission.POST_NOTIFICATIONS user-fixed

# Allow notifications without the dialog
adb shell pm grant com.example.app android.permission.POST_NOTIFICATIONS` },
    commandNote: "Google lists every state in its [notification permission guide](https://developer.android.com/develop/ui/views/notifications/notification-permission).",
    firstStart: "In our tests without a prebuild, setup took 10 minutes for a standard phone and 7 minutes with Google Play. Android then booted in 71 to 102 seconds.",
    arm: "No. Google's image runs only x86_64 code.",
    talkback: "Yes, but restart a new phone once before an agent reads its speech.",
    limits: [
      ["Apps with only ARM code", "They do not run on this image. Build with `x86_64`, or test the same app on Android 12 or 14."],
      ["Data space", "The image is large, so a new phone can get 10 to 12 GB for apps and data, not 14 GB."],
    ],
    faq: [
      ["Why does my APK fail with INSTALL_FAILED_NO_MATCHING_ABIS on Android 13?", "The APK has only ARM native code, and Google's Android 13 image runs only x86_64. Add `x86_64` to your build, or use another Android version."],
      ["Why do my notifications not show on Android 13?", "The user has not allowed them. On a new install the permission is off until your app asks and the user agrees. Check it with the commands above."],
      ["Does Android 13 need new storage permissions?", "If your app targets API 33 or higher and reads media of other apps, yes. Ask for `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO` or `READ_MEDIA_AUDIO`. The photo picker needs no permission."],
    ],
  },
  12: {
    released: "2021", updated: "2026-12-31", readMin: 4,
    why: "It changed the launch screen, the Back button and the location dialog for every app, so old projects often look different on it.",
    keywords: ["API 31 emulator", "Android 12 emulator without download"],
    changesIntro: "Android 12 is a common place for old projects to stop building or start crashing. Check these first.",
    changes: [
      ["Splash screen", ALL, "Android shows its own splash screen. An old custom one can show twice."],
      ["Back on the first screen", ALL, "The app goes to the background and does not close. Check code that runs when it closes."],
      ["Approximate location", ALL, "The user can share only an approximate position. Test the map with that choice."],
      ["`android:exported`", target(31), "Each component with an intent filter must set it."],
      ["Pending intents", target(31), "Each one must say if it can change. Tap every notification action."],
      ["Bluetooth", target(31), "Scan and connect have their own permissions."],
    ],
    prompt: `Create an Emuly phone with Android 12.
Install the APK, close it and start it cold three times.
Record the launch and tell me if two splash screens show.
Then allow only approximate location and open the map.
Last, press Back on the first screen, open the app again
and check that it keeps its state. Stop the phone.`,
    commands: { title: "Background limits on Android 12", code: `# Put the app in the restricted bucket, then test its jobs and alarms
adb shell am set-standby-bucket com.example.app restricted

# Check if a blocked touch is the cause of a dead overlay button
adb shell am compat disable BLOCK_UNTRUSTED_TOUCHES com.example.app
adb shell am compat reset BLOCK_UNTRUSTED_TOUCHES com.example.app` },
    commandNote: "Google explains each change in [behavior changes for all apps on Android 12](https://developer.android.com/about/versions/12/behavior-changes-all).",
    firstStart: "In our tests without a prebuild, setup took 7 minutes for a standard phone and 18 minutes with Google Play. Android then booted in 71 to 102 seconds.",
    arm: "Yes, for most apps.",
    talkback: "No. Google's image does not include it.",
    limits: [
      ["No TalkBack", "Google's image does not include it. Use Android 16 for accessibility tests."],
      ["Android 12L", "Emuly runs Android 12 (API 31), not the 12L tablet update (API 32)."],
    ],
    faq: [
      ["Why does my app show two splash screens on Android 12?", "Android draws its own splash screen, and then your old splash activity opens. Move to the `SplashScreen` API and remove the old activity."],
      ["Why does my old project fail to install on Android 12?", "A common cause is a missing `android:exported` value. Apps that target API 31 or higher must set it on each activity, service and receiver with an intent filter."],
      ["Does Emuly have Android 12L (API 32)?", "No. The Android 12 phone is API 31. For large screens, use the tablet preset on Android 16, which has newer rules for tablet layouts."],
    ],
  },
  11: {
    released: "2020", updated: "2026-12-31", readMin: 4,
    why: "It is a practical oldest version to support, because Android 11 and newer cover about 88% of devices.",
    keywords: ["API 30 emulator", "older Android version emulator", "Android 11 emulator without download"],
    changesIntro: "Android 11 is where storage and app visibility became strict. If your app supports it, test these features on it and not only on a new phone.",
    changes: [
      ["Scoped storage", target(30), "The app sees its own folder and shared media only. Test export, import and backup."],
      ["App visibility", target(30), "The list of installed apps is filtered. Test Share, payment apps and Open with."],
      ["One-time permissions", ALL, "Choose **Only this time** for the camera, then come back to the app later."],
      ["Background location", target(30), "The user must go to Settings to allow it. Check that your text explains this."],
      ["APK signature", target(30), "An APK with only a v1 signature does not install."],
    ],
    prompt: `Create an Emuly phone with Android 11.
Install the APK and check the oldest features first:
export a file, import it again and share it to another app.
Give the camera permission with "Only this time".
Compare the result with Android 16 and list each step
that works on only one of them. Stop both phones.`,
    commands: { title: "Check an APK for Android 11", code: `# Confirm the version of the phone
adb shell getprop ro.build.version.sdk    # 30

# Confirm that the APK has a v2 signature or newer
apksigner verify --verbose app-release.apk

# Install it and give all runtime permissions
adb install -g app-release.apk` },
    commandNote: "Google explains the storage and permission rules in [behavior changes for apps that target Android 11](https://developer.android.com/about/versions/11/behavior-changes-11).",
    firstStart: "In our tests without a prebuild, setup took 18 minutes for a standard phone and 8 minutes with Google Play. One slow package download caused most of the 18 minutes. Android then booted in 71 to 102 seconds.",
    arm: "Yes, for most apps.",
    talkback: "No. Google's image does not include it.",
    limits: [
      ["No TalkBack", "Google's image does not include it. Use Android 16 for accessibility tests."],
      ["Sound", "Sound can be missing if the video starts just after you press Home, or when the phone is busy. Close the video for a minute and open it again."],
    ],
    faq: [
      ["Can I run a version older than Android 11?", "Not on Emuly. Android 11 (API 30) is the oldest. For Android 5 to 10, use the local Android Studio emulator, or a device cloud such as [TestingBot](https://testingbot.com/android-emulator-online), which lists Android 4.4 to 17."],
      ["Should I still support Android 11?", "It runs on 10.5% of devices in [Google's data](https://dl.google.com/android/studio/metadata/distributions.json) from 1 October 2026. If you drop it, your app reaches about 78% of devices, not 88%."],
      ["Why can my app not find another app on Android 11?", "Android 11 hides most installed apps from apps that target API 30 or higher. Add a `<queries>` element to your manifest for the apps or intents that you need."],
    ],
  },
};

const path = (v: number) => `/android-emulator/android-${v}`;
const title = (v: number) => `Android ${v} emulator online, free in your browser`;

/** The three screenshots of one version. Android 16 has only the home screen. */
function shots(v: number): Shot[] {
  const size = { width: 360, height: 720 };
  if (v === 16) return [{ src: "/android/home-16.webp", alt: "Android 16 home screen on an Emuly phone, with Chrome, Gmail and the Google search bar", caption: "The Android 16 home screen", width: 290, height: 515 }];
  return [
    { src: `/android/home-${v}.webp`, alt: `Android ${v} home screen on an Emuly phone`, caption: "Home screen", ...size },
    { src: `/android/about-${v}.webp`, alt: `Android Settings on an Emuly phone, showing Android version ${v}`, caption: `Settings shows Android ${v}`, ...size },
    { src: `/android/play-${v}.webp`, alt: `Google Play Store sign-in screen on an Android ${v} Emuly phone`, caption: "The Google Play option", ...size },
  ];
}

export const versionGuides = ANDROID_VERSIONS.map(({ version: v, api, standard }, i) => {
  const d = VERSIONS[v]!;
  const isDefault = v === DEFAULT_ANDROID_VERSION;
  const near = [ANDROID_VERSIONS[i - 1], ANDROID_VERSIONS[i + 1]].flatMap(x => x ? [x.version] : []);
  const pictures: Block[] = [{ shots: shots(v) }];
  const article: Article = {
    path: path(v),
    title: title(v),
    description: `Run a free Android ${v} (API ${api}) emulator in your browser. Install your APK or let your AI agent test it. See what changed and what to check.`,
    answer: `You can run an Android ${v} emulator in your browser for free with [Emuly](/). The phone runs in your own GitHub Codespace, so your computer needs no Android SDK, no VT-x and little RAM. ${d.why}`,
    published: "2026-12-31",
    updated: d.updated,
    readMin: d.readMin,
    keywords: [`Android ${v} emulator`, `Android ${v} emulator online`, `Android ${v} emulator online free`, `Android ${v} emulator for PC`, `test app on Android ${v}`, ...(d.keywords ?? [])],
    about: [`Android ${v}`, "Android emulator"],
    sections: [
      { id: "start", title: `Start an Android ${v} phone`, blocks: [
        { steps: [
          "Open [emuly.xyz](/) and click **Copy prompt**. Paste it into your coding agent and sign in to GitHub once.",
          isDefault ? "Ask your agent for a phone. Android 16 is the default, so you do not have to name a version."
            : `Tell your agent: "Create an Emuly phone with Android ${v}." In the console, click **New phone** and choose **Android ${v}**.`,
          "Open the phone link in your browser. Drop an APK on the page, or let your agent install it.",
        ] },
        { title: "The same with the CLI", code: `emuly create --android ${v}                # standard phone, with root\nemuly create --android ${v} --play-store   # with Google Play, no root\nemuly install <phone> app.apk` },
        { p: d.firstStart },
      ] },
      { id: "facts", title: `Android ${v} at a glance`, blocks: [
        { table: { head: ["", `Android ${v}`], rows: [
          ["API level", v === 17 ? "37 (this phone runs 37.2)" : String(api)],
          ["Released", d.released],
          ["Share of devices", `${share(v)} on ${SHARE_DATE}, in [Google's data](${SHARE_SOURCE})`],
          ["If this is your minSdk", `Your app reaches about ${reach(v)} of devices`],
          ["System image", `\`${standard.image}\``],
          ["Google Play", "Optional. Choose it when you create the phone"],
          ["Apps with only ARM code", d.arm],
          ["TalkBack", d.talkback],
        ] } },
        ...pictures,
        { facts: true },
      ] },
      { id: "changes", title: `What to test on Android ${v}`, blocks: [
        { p: d.changesIntro },
        { table: { head: ["Change", "Applies to", "What to check"], rows: d.changes } },
      ] },
      { id: "agent", title: `Let your AI agent test on Android ${v}`, blocks: [
        { p: "Paste this into Claude Code, Codex, Cursor or another coding agent after the setup. Change the details to match your app." },
        { language: "text", title: `Android ${v} test prompt`, code: d.prompt },
        { p: "To check the same steps on more versions, see [how to test an app on any Android version](/test-app-on-different-android-versions)." },
      ] },
      { id: "commands", title: `Useful adb commands for Android ${v}`, blocks: [
        { p: "Run `emuly dev <phone>` first. Your local `adb` then sees the cloud phone. Your agent can also send these commands for you. Replace `com.example.app` with your package name." },
        d.commands,
        { p: d.commandNote },
      ] },
      { id: "limits", title: "Limits", blocks: [
        { list: [...d.limits, ["Real hardware", "There is no real camera, NFC, fingerprint sensor or phone network."], ["Fixed version", "A phone keeps its Android version. To change it, create another phone."]] },
      ] },
    ],
    faq: d.faq,
    related: [
      { href: "/test-app-on-different-android-versions", title: "Test an app on any Android version with your AI agent" },
      ...near.map(n => ({ href: path(n), title: title(n) })),
      { href: "/android-emulator", title: "All Android versions, from 11 to 17" },
    ],
  };
  return { slug: `android-${v}`, version: v, api, image: standard.image, arm: d.arm, talkback: d.talkback, article };
});

const link = (v: number) => `[Android ${v}](${path(v)})`;
const setupTimes = "The first phone of a version can take longer, because its codespace downloads the Android image. In our December 2026 tests without a prebuild, setup took 6 to 18 minutes. After that, the phone starts without a download.";

/** /android-emulator: the index of the version pages. */
export const ANDROID_EMULATOR: Article = {
  path: "/android-emulator",
  title: "Android emulator online: run Android 11 to 17 in your browser",
  description: "Run a free Android emulator online and pick Android 11, 12, 13, 14, 15, 16 or 17. No download. It works on a low-end laptop, and your AI agent can use it.",
  answer: "[Emuly](/) is a free Android emulator that runs online and opens in your browser. You choose Android 11, 12, 13, 14, 15, 16 or 17, with or without Google Play. The phone runs in your own GitHub Codespace, so a low-end laptop or a Chromebook is enough. Your AI coding agent can control the same phone.",
  published: "2026-12-31",
  updated: "2026-12-31",
  readMin: 5,
  keywords: ["Android emulator online", "Android emulator in browser", "Android emulator online free", "Android emulator online no download", "Android emulator for low end PC", "online Android emulator all versions", "Android emulator for AI agents", "Android emulator without Android Studio"],
  about: ["Android emulator", "Cloud computing"],
  items: versionGuides.map(g => ({ href: g.article.path, title: g.article.title })),
  sections: [
    { id: "versions", title: "Pick an Android version", blocks: [
      { shots: versionGuides.map(({ version: v }) => ({ ...shots(v)[0]!, caption: `Android ${v}`, href: path(v) })) },
      { p: "Each guide shows what changed in that version, what to test and which commands help. Android 16 is the default." },
    ] },
    { id: "start", title: "Start a phone in 3 steps", blocks: [
      { steps: [
        "Click **Copy prompt** on [emuly.xyz](/) and paste it into your coding agent, such as Claude Code, Codex or Cursor.",
        "Sign in to GitHub once when the agent asks. You need no card.",
        "Say which Android version you want. The agent starts the phone and gives you a link that opens it in your browser.",
      ] },
      { shots: [{ src: "/android/choose-version.webp", alt: "The New phone dialog in Emuly with a list of Android versions from 17 to 11. Android 16 is the default.", caption: "You can also choose the version in the Emuly console.", width: 785, height: 613 }], wide: true },
      { p: setupTimes },
      { facts: true },
    ] },
    { id: "compare", title: "Compare the Android versions", blocks: [
      { table: { head: ["Version", "API", "Devices", "Reach as minSdk", "ARM-only apps", "TalkBack for agents"], rows: versionGuides.map(({ version: v, api, arm, talkback }) => [
        link(v), String(api), share(v), reach(v), arm.split(/[.,]/)[0]!, talkback.split(/[.,]/)[0]!,
      ]) } },
      { p: `The device share is [Google's own data](${SHARE_SOURCE}), last updated ${SHARE_DATE}. **Reach** is the share of devices on that version or a newer one. All versions can have [Google Play](/android-emulator-with-play-store).` },
    ] },
    { id: "which", title: "Which version should you use?", blocks: [
      { list: [
        ["You want to try an app", "Use Android 16. It starts fastest on Emuly, because its image is ready in advance."],
        ["You release an app", "Test your `minSdk` version, Android 16 and Android 17. These three find most version bugs."],
        ["You fix a bug report", "Use the version in the report. Then run the same steps on Android 16 to see if the bug depends on the version."],
        ["You contribute to open source", "Ask your agent to [reproduce the issue on the right version](/test-app-on-different-android-versions) before you change code."],
      ] },
    ] },
    { id: "low-end", title: "Why it works on a low-end laptop", blocks: [
      { p: "Your laptop shows a video of the screen and sends your taps. Android runs on a 4-core machine with 16 GB of RAM in the cloud. A local emulator needs that memory from your own computer. For Android 17, [Google sets a minimum of 4 GB](https://developer.android.com/studio/releases/emulator) for the virtual phone alone." },
      { p: "See [Android emulator for a low-end PC](/android-emulator-for-low-ram-laptop) for settings and other options, or [how to run one without VT-x](/android-emulator-without-vt-x)." },
    ] },
    { id: "agents", title: "Give your AI agent an Android phone", blocks: [
      { p: "Your agent can create a phone, install an APK, tap, type, read the screen, take screenshots and stop the phone. It uses the `emuly` CLI or the HTTP API, and you can watch in the browser." },
      { title: "One request, any version", language: "text", code: "Create an Emuly phone with Android 13. Install app-debug.apk,\nsign in with the test account and check the notification dialog.\nSend me a screenshot and stop the phone." },
      { p: "Start with [the guide for AI agents](/free-cloud-android-emulator-for-ai-agents)." },
    ] },
  ],
  notFor: [
    ["You need Android 10 or older", "Emuly starts at Android 11. Use the Android Studio emulator, or [TestingBot](https://testingbot.com/android-emulator-online), which lists Android 4.4 to 17 and gives 100 free minutes."],
    ["You do not want an account", "[wasmdroid](https://borncity.com/news/wasmdroid-android-17-laeuft-kostenlos-und-ohne-anmeldung-im-browser/) runs Android 15 to 17 inside the browser tab with no sign-in. It uses about 3 GB of your own RAM."],
    ["You want to play games", "Emuly is made for app testing. A codespace has no graphics card, so 3D games are slow."],
    ["You need real hardware", "Use a real phone or a device cloud for the camera, NFC, Bluetooth and brand-specific bugs."],
  ],
  faq: [
    ["Can I run an Android emulator online for free?", "Yes. Emuly is free and needs no card. It uses the Codespaces hours in your GitHub plan: about 30 hours a month on GitHub Free and about 45 on Pro."],
    ["Do I need to download anything?", "No. The phone opens in your browser. The `emuly` CLI, adb and scrcpy are optional."],
    ["Can I change the Android version of a phone?", "No. The version is fixed when you create the phone. Create a second phone for another version, and delete phones that you do not need."],
    ["Can I run several Android versions at the same time?", "Yes, within the limits of your GitHub plan. Each phone runs in its own codespace and uses your hours, so two running phones use them twice as fast."],
  ],
  related: [
    { href: "/test-app-on-different-android-versions", title: "Test an app on any Android version with your AI agent" },
    { href: "/android-emulator-with-play-store", title: "Android emulator with Google Play Store, online and free" },
    { href: "/android-emulator-for-low-ram-laptop", title: "Android emulator for a low-end PC or laptop" },
    { href: "/compare", title: "Free Android emulators online, compared" },
  ],
};

/** The agent guide for more than one version. */
export const MULTI_VERSION: Article = {
  path: "/test-app-on-different-android-versions",
  title: "Test an app on any Android version with your AI agent",
  description: "Ask Claude Code, Codex or Cursor to test your app on Android 11 to 17. Copy prompts for version checks and open source bugs. No local emulator needed.",
  answer: "Tell your coding agent which Android versions to test. With [Emuly](/), it creates a cloud phone for each version from Android 11 to 17, installs your app, repeats the same steps and sends you screenshots. You need no devices, no Android Studio and no fast computer. It is free within your GitHub Codespaces hours.",
  published: "2026-12-31",
  updated: "2026-12-31",
  readMin: 6,
  keywords: ["test app on different Android versions", "test app on multiple Android versions", "AI agent test Android app", "Claude Code test Android app", "test app on older Android version", "reproduce Android bug on specific version", "Android open source contributing emulator", "minSdk test emulator"],
  about: ["Android application testing", "AI coding agents", "Android version compatibility"],
  sections: [
    { id: "prompt", title: "Copy this prompt", blocks: [
      { p: "First connect your agent: open [emuly.xyz](/), click **Copy prompt** and sign in to GitHub once. Then paste this and change the first three lines." },
      { language: "text", title: "Test on three Android versions", code: `App: ./app/build/outputs/apk/debug/app-debug.apk
Android versions: 11, 16 and 17
Steps: open the app, sign in with the test account, add one item,
restart the app and check that the item is still there.

Use Emuly. Test one version at a time.
Before you create phones, tell me how many you need and wait for my yes.
Confirm the Android version on each phone, then do the same steps.
Save a screenshot of each step and the crash log if the app stops.
Stop each phone before you start the next one.
End with a table: version, pass or fail, first step that failed.` },
      { p: "The agent asks before it creates phones, because each phone uses your GitHub hours. You can watch each test in your browser." },
    ] },
    { id: "open-source", title: "Reproduce an open source bug on the right version", blocks: [
      { p: "Many Android bug reports name a version that you do not have. Your agent can read the issue and test it on that version. This also works when you check your own pull request." },
      { language: "text", title: "Reproduce a GitHub issue", code: `Read this issue: <issue URL>
Find the Android version, the app version and the steps in the report.
Build that revision of the app from this repository.

Create an Emuly phone with the same Android version and
follow the steps. Then do the same on Android 16.
Tell me one of these results, with screenshots and logs:
1. It fails only on the reported version.
2. It fails on both versions.
3. I could not reproduce it, and what is missing in the report.

Do not post on GitHub. Show me the draft comment first.
Stop the phones when you finish.` },
      { list: [
        ["Before the fix", "You get proof that the bug is real, and you know if it depends on the Android version."],
        ["After the fix", "Ask for the same steps again on both versions. A fix for Android 11 can break Android 16."],
        ["In the pull request", "Ask for a [screen recording with captions](/free-cloud-android-emulator-for-ai-agents). A maintainer can then see the result without a build."],
      ] },
      { note: "Build and run code from projects that you trust. The phone is separate from your computer, but the build runs where your agent runs." },
    ] },
    { id: "choose", title: "Which Android versions should you test?", blocks: [
      { p: "You do not need all seven. Start with three: your oldest supported version, the most common one and the newest one." },
      { table: { head: ["Test this", "Why", "Typical bugs"], rows: [
        ["Your `minSdk`", "Old versions miss APIs that your code or a library calls.", "Crash at start, `NoSuchMethodError`"],
        [link(16), `The most common version: ${share(16)} of devices.`, "Layout under the system bars, Back button"],
        [link(17), "New rules arrive here first.", "Memory limits, background audio, local network"],
        [link(13), "Add it if your app sends notifications.", "The user never sees the permission dialog"],
        [link(14), "Add it if your app uses alarms, services or photos.", "Reminders that do not fire"],
        [link(12), "Add it if your app uses Bluetooth, location or a splash screen.", "Two splash screens"],
        [link(11), "Add it if your app reads or exports files.", "Missing files after scoped storage"],
        [link(15), "Add it if a layout looks wrong after you target API 35.", "Hidden buttons and titles"],
      ] } },
      { p: `Device share is [Google's data](${SHARE_SOURCE}) from ${SHARE_DATE}. See [all versions side by side](/android-emulator).` },
    ] },
    { id: "script", title: "Do it with the CLI", blocks: [
      { p: "You can run the same check yourself, or in a script that your agent writes." },
      { title: "One version", code: `# Create an Android 13 phone. The reply has its id.
emuly create --android 13 --idle 15
id=<phone id>

# Wait until Android is ready. Repeat while "timed_out" is true.
curl "https://emuly.xyz/v1/phones/$id?wait_for=ready&timeout_s=60" \\
  -H "Authorization: Bearer $EMULY_KEY"

# Install the app
emuly install $id app-debug.apk

# Connect your local adb. Keep this terminal open.
emuly dev $id

# In a second terminal, confirm the version: 33 is Android 13
adb shell getprop ro.build.version.sdk` },
      { p: "The HTTP API takes the same choice: send `{\"android_version\": 13}` to `POST /v1/phones`. Add `\"play_store\": true` for a phone with Google Play." },
    ] },
    { id: "cost", title: "What does a test on three versions cost?", blocks: [
      { p: "Nothing, if you stay in your GitHub allowance. A phone uses 4 core-hours for each hour that it runs. GitHub Free includes 120 core-hours a month." },
      { table: { head: ["Test", "Phone time", "Core-hours", "Part of GitHub Free"], rows: [
        ["1 version, 15 minutes", "15 min", "1", "Less than 1%"],
        ["3 versions, 15 minutes each", "45 min", "3", "2.5%"],
        ["All 7 versions, 15 minutes each", "1 h 45 min", "7", "About 6%"],
      ] } },
      { list: [
        ["Count the first setup too", setupTimes],
        ["Delete phones that you do not need", "A stopped phone uses no hours, but it uses storage. GitHub Free includes 15 GB-month, and one phone uses about 9 GB or more. Your agent needs your approval to delete a phone."],
        ["Reuse a phone", "Keep one phone for your `minSdk` version if you test it each week."],
      ] },
      { p: "See [pricing and limits](/pricing) for what happens when the hours run out." },
    ] },
    { id: "limits", title: "What differs between versions", blocks: [
      { list: [
        ["Android 13", "It cannot run apps that have only ARM code. Include `x86_64` in your build."],
        ["Android 11 and 12", "They have no TalkBack, because Google's images do not include it."],
        ["Android 15 and 17", "TalkBack turns on, but an agent cannot fully use it. Test accessibility on Android 16."],
        ["Phone brands", "These are Google's own Android images. A bug in Samsung or Xiaomi software needs a real device."],
      ] },
    ] },
  ],
  notFor: [
    ["You run hundreds of tests on every commit", "Use a device cloud or [Firebase Test Lab](https://firebase.google.com/docs/test-lab). GitHub limits how many codespaces run at once."],
    ["You support Android 10 or older", "Use the Android Studio emulator. Emuly starts at Android 11."],
    ["The bug happens on one phone model", "Use that phone, or a cloud with real devices such as BrowserStack."],
  ],
  faq: [
    ["Can Claude Code test my app on an older Android version?", "Yes. Connect Claude Code to Emuly, then name the version, such as \"test this on Android 11\". It creates that phone, installs the APK and reports the result. Codex, Cursor and other agents that can run commands work the same way."],
    ["How do I test on Android versions without owning the phones?", "Use an emulator for each version. A local emulator needs a separate image and several GB of RAM. A cloud emulator such as Emuly runs each version on a remote machine and shows it in your browser."],
    ["Can the agent test all versions at the same time?", "It can run several phones in parallel, up to the limit of your GitHub plan. Parallel phones finish sooner but use the same total hours. For a first test, one at a time is easier to follow."],
    ["Is an emulator enough to test Android versions?", "It is enough for most platform changes, such as permissions, layout and background rules. Test on a real phone before a release if you use the camera, Bluetooth or brand-specific features."],
  ],
  related: [
    { href: "/android-emulator", title: "Android emulator online: all versions from 11 to 17" },
    { href: "/free-cloud-android-emulator-for-ai-agents", title: "Free cloud Android emulator for AI agents" },
    { href: "/test-apk-online", title: "Install and test an APK online, without a phone" },
    { href: "/android-emulator/android-11", title: title(11) },
  ],
};

export const PLAY_STORE: Article = {
  path: "/android-emulator-with-play-store",
  title: "Android emulator with Google Play Store, online and free",
  description: "Run a free online Android emulator with the Google Play Store, on Android 11 to 17. How to start, how to sign in safely and which apps refuse to run.",
  answer: "Yes, you can get an online Android emulator with the Play Store for free. In [Emuly](/), turn on **Google Play** when you create a phone, or run `emuly create --play-store`. It works on Android 11 to 17. Use it to install apps from the store. To test your own APK, a standard phone is the better choice, because it has root access.",
  published: "2026-12-31",
  updated: "2026-12-31",
  readMin: 4,
  keywords: ["Android emulator with Play Store", "online Android emulator with Play Store", "Android emulator with Google Play Store", "cloud Android emulator Play Store", "Android emulator Google Play Services", "run Play Store apps in browser"],
  about: ["Google Play", "Android emulator"],
  sections: [
    { id: "start", title: "Start a phone with the Play Store", blocks: [
      { steps: [
        "Open [emuly.xyz](/), click **Copy prompt** and paste it into your coding agent. Sign in to GitHub once.",
        "Ask for \"an Emuly phone with Google Play\". Add an Android version if you need one. In the console, click **New phone** and turn on **Google Play**.",
        "Open the phone in your browser, open the Play Store and sign in yourself. Never give your Google password to an agent.",
      ] },
      { title: "With the CLI", code: "emuly create --play-store                # Android 16\nemuly create --android 13 --play-store   # Android 13" },
      { note: "Use a separate Google account for tests. Then a test app never touches your main account." },
    ] },
    { id: "screens", title: "The Play Store on each version", blocks: [
      { shots: [17, 15, 14, 13, 12, 11].map(v => ({ src: `/android/play-${v}.webp`, alt: `Google Play Store on an Android ${v} emulator, before sign-in`, caption: `Android ${v}`, width: 360, height: 720, href: path(v) })) },
      { p: "We opened the Play Store on every version up to the sign-in screen. On Android 17 it first updates its Google apps." },
    ] },
    { id: "which", title: "Google Play or standard phone?", blocks: [
      { table: { head: ["", "Standard phone", "Google Play phone"], rows: [
        ["Play Store", "No", "Yes"],
        ["Google Play services", "Yes. Maps and push APIs are there", "Yes"],
        ["Install your own APK", "Yes", "Yes"],
        ["Root access", "Yes", "No"],
        ["Your own CA certificate for HTTPS tests", "Yes", "No"],
        ["Writable system folder", "Yes", "No"],
        ["Best for", "Your own app, agents, debugging", "Store apps, Google sign-in, in-app updates"],
      ] } },
      { p: "The choice is fixed. To change it, create another phone. Google makes the Play images like the software of a real phone, so they have no root." },
    ] },
    { id: "refuse", title: "Why some apps do not run", blocks: [
      { list: [
        ["Play Integrity", "Banking, payment and some streaming apps ask Google if the device is a certified phone. An emulator is not, so they can refuse to open."],
        ["Not in the store list", "The Play Store hides apps that do not support the device, for example apps that need a phone network."],
        ["Only ARM code", "The phone is x86_64. Android translates most ARM apps, but [Android 13](/android-emulator/android-13) cannot run apps that have only ARM code."],
      ] },
      { p: "This happens on every emulator with the Play Store, also on your own computer. Use a real phone for these apps." },
    ] },
    { id: "low-end", title: "On a low-end laptop", blocks: [
      { p: "An image with Google Play uses more memory than one without it, so it is heavy on a small computer. In the cloud, it runs on a 4-core machine with 16 GB of RAM. Your laptop only shows the video. See [Android emulator for a low-end PC](/android-emulator-for-low-ram-laptop)." },
      { facts: true },
    ] },
  ],
  faq: [
    ["Is there a free online Android emulator with the Play Store?", "Yes. Emuly offers Google Play on Android 11 to 17. It runs in your own GitHub Codespace, on the free hours in your GitHub plan."],
    ["Can I add the Play Store to a phone that I already have?", "No. The Play Store is part of the Android image. Create a new phone with Google Play turned on."],
    ["Is it safe to sign in with my Google account?", "The phone runs in a codespace on your own GitHub account. Type the password yourself on the phone screen, and use a test account where you can. Delete the phone when you do not need it any more."],
    ["Do I need the Play Store to use Google Maps or Firebase?", "No. A standard Emuly phone has Google Play services, which these APIs use. You need the store only to download apps or to test store features."],
  ],
  related: [
    { href: "/android-emulator", title: "Android emulator online: all versions from 11 to 17" },
    { href: "/test-apk-online", title: "Install and test an APK online, without a phone" },
    { href: "/test-app-on-different-android-versions", title: "Test an app on any Android version with your AI agent" },
  ],
};
