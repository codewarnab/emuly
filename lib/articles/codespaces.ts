import type { Article } from "./article";
import { versionGuides } from "./android-versions";

export const CODESPACES: Article = {
  path: "/android-emulator-in-github-codespaces",
  title: "Run the Android emulator in GitHub Codespaces",
  description: "How to run the Android emulator in a GitHub Codespace: the machine size, KVM, the SDK packages, the headless flags and how to see the screen. Or let Emuly do every step for you.",
  answer: "Yes, the Android emulator runs in GitHub Codespaces. Use a 4-core machine, check that `/dev/kvm` exists, install the SDK command-line tools and an x86_64 system image, and start the emulator headless. Then stream the screen with scrcpy. [Emuly](/) does all of this for you in one prompt, for free.",
  published: "2026-11-29",
  updated: "2026-12-31",
  readMin: 7,
  keywords: ["Android emulator GitHub Codespaces", "Android emulator Codespaces scrcpy", "Codespaces KVM", "headless Android emulator", "Android emulator in the cloud free", "Android emulator devcontainer"],
  sections: [
    { id: "short", title: "The short version", blocks: [
      { list: [
        ["Machine", "4 cores, 16 GB RAM. The emulator is too slow on 2 cores."],
        ["Acceleration", "KVM. Check that `/dev/kvm` exists in the codespace."],
        ["Image", "`system-images;android-36;google_apis;x86_64` for Android 16. See the table for other versions."],
        ["Mode", "Headless: no window. You see the screen through scrcpy or a video stream."],
        ["Cold boot", "About 1 minute after the first setup"],
        ["Cost", "Free within the [Codespaces hours](/pricing) of your GitHub plan"],
      ] },
    ] },
    { id: "machine", title: "1. Pick the machine and check KVM", blocks: [
      { p: "Create the codespace on the 4-core machine. On 2 cores, Android boots, but apps respond too slowly to test. The 4-core machine also has 16 GB of RAM, so Android can get 8 GB." },
      { p: "We measured both machines with the same Android 16 emulator and KVM:" },
      { table: { head: ["", "4-core, 16 GB", "2-core, 8 GB"], rows: [
        ["Cold boot", "63 s", "79 s, or 157 s on a new codespace"],
        ["One screenshot", "0.42 s", "1.5 to 2.5 s"],
        ["Disk write", "530 MB/s", "230 MB/s"],
        ["CPUs that Android gets", "2", "1"],
      ] } },
      { p: "The 2-core machine costs half the hours, but the screen updates about 4 times slower. The emulator uses about 2 cores by itself, so 2 cores leave nothing for adb and the video stream." },
      { p: "Then check for KVM. Without it, the emulator cannot use hardware acceleration." },
      { title: "Check KVM", code: "ls -l /dev/kvm\n# If your user cannot open it, give your group access:\nsudo chgrp \"$(id -gn)\" /dev/kvm && sudo chmod 660 /dev/kvm" },
    ] },
    { id: "sdk", title: "2. Install the SDK packages", blocks: [
      { p: "The default codespace image has no Android SDK and misses some libraries that the emulator loads. Install the libraries, then the command-line tools and the packages." },
      { title: "Install the SDK", code: "sudo apt-get update && sudo apt-get install -y libx11-6 libxcomposite1 libxcursor1 \\\n  libxdamage1 libxi6 libxrandr2 libxtst6 libnss3 libgl1 libegl1 libgbm1 libpulse0 openjdk-21-jre-headless\n\n# After you unpack the command-line tools into $ANDROID_HOME/cmdline-tools/latest:\nyes | sdkmanager --licenses\nsdkmanager \"platform-tools\" \"emulator\" \"system-images;android-36;google_apis;x86_64\"" },
      { p: "For another Android version, change the image name here and in step 3:" },
      { table: { head: ["Version", "System image"], rows: versionGuides.map(({ version, image }) => [`[Android ${version}](/android-emulator/android-${version})`, `\`${image}\``]) } },
      { p: "Use `google_apis_playstore` in place of `google_apis` for an image with the Play Store. It has no root access." },
      { note: "A new codespace can run out of space. GitHub leaves old Docker images on the disk and removes them about 2 minutes after the creation commands end. We measured up to 19 GB. Wait for free space before you install a large image: Android 13 needs 8.2 GB and Android 17 needs 8.8 GB." },
      { note: "On Android 17, turn on two more emulator features in step 3: `-feature -Vulkan,GLDirectMem,HasSharedSlotsHostMemoryAllocator`. Without them, screenshots crashed the graphics driver in our tests and Android restarted." },
      { note: "The SDK and the image are a few GB. Put them in the persistent home folder, not in `/tmp`. A codespace clears `/tmp` when it stops." },
    ] },
    { id: "boot", title: "3. Create the device and boot it headless", blocks: [
      { title: "Create and boot", code: "echo no | avdmanager create avd -n phone -k \"system-images;android-36;google_apis;x86_64\"\n\nemulator -avd phone -no-window -no-boot-anim -no-snapshot \\\n  -gpu swiftshader -feature -Vulkan -camera-back none -camera-front none &\n\nadb wait-for-device\nadb shell 'while [ \"$(getprop sys.boot_completed)\" != 1 ]; do sleep 1; done'" },
      { list: [
        ["-no-window", "A codespace has no display."],
        ["-gpu swiftshader", "Renders the screen on the CPU. A codespace has no GPU."],
        ["-no-snapshot", "Skips the snapshot. Saving one can write 2 GB or more on each stop."],
        ["RAM", "Set `hw.ramSize=8192` in the device's `config.ini`. Apps then stay in memory."],
      ] },
    ] },
    { id: "screen", title: "4. See and use the screen", blocks: [
      { p: "The emulator runs headless, so you need a way to see it. You have two choices:" },
      { list: [
        ["scrcpy from your computer", "Forward the emulator's adb port to your computer, then run `scrcpy`. You need the GitHub CLI, adb and scrcpy on your computer. The commands are below."],
        ["A browser stream", "Stream the screen as video to a web page. This needs no install on your computer, but you must build or host the streaming server."],
      ] },
      { title: "scrcpy from your computer", code: "# Find the codespace name\ngh codespace list\n\n# Forward the emulator's adb port (5555) to port 15555 on your computer.\n# Keep this terminal open.\ngh codespace ports forward 15555:5555 -c <codespace-name>\n\n# In a second terminal\nadb connect localhost:15555\nscrcpy -s localhost:15555" },
      { note: "Use a local port outside 5555 to 5585. A local emulator scans those ports, and adb can then show the same phone twice." },
    ] },
    { id: "problems", title: "Common problems", blocks: [
      { list: [
        ["/dev/kvm is missing", "The machine type has no KVM. Pick the 4-core machine, or create a new codespace."],
        ["The emulator exits with library errors", "A system library is missing. Install the packages from step 2."],
        ["Boot takes many minutes", "Check KVM, and check that the machine has 4 cores."],
        ["The codespace stops", "GitHub stops an idle codespace after its idle timeout. Raise it to up to 4 hours in your GitHub settings. Emuly phones are different: Emuly keeps the codespace awake and stops it after your own idle time, from 1 minute to 24 hours."],
        ["The SDK is gone after a stop", "It was in `/tmp`. Install it in your home folder or the workspace."],
      ] },
    ] },
    { id: "emuly", title: "Or let Emuly do every step", blocks: [
      { p: "Emuly is open source and does exactly the steps above, in your own codespace. It also adds a browser stream, an HTTP API for AI agents, APK installs and screen recording." },
      { facts: true },
      { steps: [
        "Open [emuly.xyz](/) and click **Copy prompt**.",
        "Paste the prompt into your coding agent.",
        "Sign in to GitHub once. The agent creates the codespace and boots the phone.",
      ] },
    ] },
  ],
  related: [
    { href: "/android-emulator", title: "Android emulator online: all versions from 11 to 17" },
    { href: "/free-cloud-android-emulator-for-ai-agents", title: "Free cloud Android emulator for AI agents" },
    { href: "/android-emulator-without-vt-x", title: "Run an Android emulator without VT-x or virtualization" },
    { href: "/android-emulator-for-low-ram-laptop", title: "Android emulator for a low-end PC or laptop (4 GB or 8 GB of RAM)" },
  ],
};
