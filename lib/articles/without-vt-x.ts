import type { Article } from "./article";

export const NO_VTX: Article = {
  path: "/android-emulator-without-vt-x",
  title: "Run an Android emulator without VT-x or virtualization",
  description: "Why the Android emulator needs VT-x or AMD-V, how to check and turn it on, and what to use when your computer cannot: a real phone or a free cloud emulator.",
  answer: "The modern Android emulator needs hardware virtualization: Intel VT-x or AMD-V on x86 computers. Without it, the emulator does not start, or it is far too slow to use. First check if your CPU has it and turn it on in the BIOS. If you cannot, use a real phone or a cloud emulator such as [Emuly](/), where the virtualization runs on a remote machine.",
  published: "2026-11-29",
  updated: "2026-12-31",
  readMin: 7,
  keywords: ["Android emulator without VT-x", "Android emulator without virtualization", "VT-x not available Android emulator", "AMD-V Android emulator", "HAXM alternative", "Android emulator no hardware acceleration"],
  sections: [
    { id: "why", title: "Why the emulator needs VT-x", blocks: [
      { p: "The emulator runs Android in a virtual machine. With VT-x or AMD-V, the CPU runs Android code almost directly, so the phone feels fast. Without it, every instruction must be translated in software. Google's x86_64 system images depend on this acceleration, and recent emulator versions refuse to start without it." },
      { p: "Older guides suggest ARM system images as a workaround. On an Intel or AMD computer, the emulator refuses arm64 images from Android 9 (API 28) up, with `PANIC: Avd's CPU Architecture 'arm64' is not supported by the QEMU2 emulator on x86_64 host`. Older ARM images still start, but they get no acceleration and are very slow. So this is not a real workaround for a modern Android version." },
    ] },
    { id: "check", title: "Check if your computer has it", blocks: [
      { list: [
        ["Windows", "Open **Task Manager**, then **Performance**, then **CPU**. Look for **Virtualization: Enabled**."],
        ["Linux", "Run `egrep -c '(vmx|svm)' /proc/cpuinfo`. A number above 0 means the CPU supports it. Then check that `/dev/kvm` exists."],
        ["macOS", "Apple silicon Macs and recent Intel Macs support it. The emulator uses the macOS Hypervisor framework."],
        ["Any system", "Run `emulator -accel-check` from the Android SDK `emulator` folder. A working setup prints, for example, `WHPX(10.0.22631) is installed and usable.` or `KVM (version 12) is installed and usable.`"],
      ] },
    ] },
    { id: "enable", title: "Turn it on", blocks: [
      { p: "Most computers have virtualization, but it is turned off by default. To turn it on:" },
      { steps: [
        "Restart the computer and open the BIOS or UEFI setup. The key is often F2, F10, F12 or Delete.",
        "Find **Intel Virtualization Technology**, **VT-x**, **SVM Mode** or **AMD-V**, often under **Advanced** or **CPU configuration**.",
        "Set it to **Enabled**, save and restart.",
        "On Windows, also turn on **Windows Hypervisor Platform**. See the Windows section below.",
      ] },
    ] },
    { id: "errors", title: "Error messages and what they mean", blocks: [
      { table: { head: ["Error", "Cause", "Fix"], rows: [
        ["`x86_64 emulation currently requires hardware acceleration!`", "The emulator found no working hypervisor.", "Turn on VT-x or AMD-V in the BIOS, then turn on Windows Hypervisor Platform."],
        ["`PANIC: Avd's CPU Architecture 'arm64' is not supported by the QEMU2 emulator on x86_64 host`", "You picked an arm64 image on an Intel or AMD computer.", "Use an x86_64 system image."],
        ["`This user doesn't have permissions to use KVM (/dev/kvm)`", "On Linux, your user cannot open `/dev/kvm`.", "Run `sudo usermod -aG kvm $USER`, then sign out and sign in again."],
        ["`/dev/kvm is not found`", "On Linux, KVM is not loaded, or VT-x is off in the BIOS.", "Turn on VT-x in the BIOS, then install the KVM packages for your distribution."],
        ["`sc query aehd` shows `STATE : 1 STOPPED` and `0xffffffa1`", "The AEHD driver cannot start: VT-x is off, or Hyper-V is on.", "Move to WHPX (next section), or turn VT-x on and Hyper-V off."],
      ] } },
    ] },
    { id: "windows", title: "On Windows: WHPX, AEHD, HAXM and Hyper-V", blocks: [
      { p: "On Windows, the emulator needs a hypervisor driver. There are three, and only one is the right choice today." },
      { list: [
        ["WHPX (use this)", "Windows Hypervisor Platform. Google recommends it. It needs Windows 10 version 1803 or later, and it works at the same time as Hyper-V, WSL 2 and Docker Desktop."],
        ["AEHD", "The Android Emulator hypervisor driver. It works only when Hyper-V is off. Google ended support on 31 December 2026, and Android Studio now helps you move to WHPX."],
        ["HAXM", "Intel stopped work on it in 2023. From emulator 36.2, the emulator does not use HAXM at all. Old guides that say \"install HAXM\" are out of date."],
      ] },
      { p: "Most conflicts come from AEHD or HAXM with Hyper-V. Hyper-V turns on with WSL 2, Docker Desktop, and Windows security features such as **Core Isolation** (memory integrity). You do not need to turn these off. Use WHPX:" },
      { steps: [
        "Open **Turn Windows features on or off**.",
        "Select **Windows Hypervisor Platform**, click **OK** and restart.",
        "If AEHD is installed, remove it from an admin terminal: `sc stop aehd`, then `sc delete aehd`.",
        "Run `emulator -accel-check` and look for `WHPX ... is installed and usable`.",
      ] },
      { note: "Some antivirus and anti-cheat tools also block the hypervisor. If the check still fails, try with them turned off." },
    ] },
    { id: "cannot", title: "When you cannot turn it on", blocks: [
      { p: "Some computers cannot run an accelerated emulator at all:" },
      { list: [
        ["Old or low-end CPU", "Some older or budget processors do not have VT-x."],
        ["Locked work laptop", "Your IT team controls the BIOS and the Windows features."],
        ["Virtual machine or cloud desktop", "Google says the accelerated emulator cannot run inside another VM, such as VirtualBox, VMware or Docker."],
        ["Chromebook", "Most Chromebooks cannot run the Android emulator."],
      ] },
      { p: "For these cases, run the emulator somewhere else." },
    ] },
    { id: "options", title: "Options without VT-x", blocks: [
      { table: { head: ["Option", "Needs VT-x on your computer", "Cost", "Notes"], us: "Cloud emulator (Emuly)", rows: [
        ["Cloud emulator (Emuly)", "No", "Free", "[Android 11 to 17](/android-emulator) with KVM on a remote machine. About 30 h a month on GitHub Free."],
        ["Real phone over USB", "No", "Free", "The fastest choice if you have an Android phone."],
        ["Paid cloud device farm", "No", "Paid", "Real phones from many brands. Free trials are short."],
        ["Software emulation", "No", "Free", "Too slow for app testing on modern Android."],
      ] } },
      { p: "Emuly runs the emulator in a GitHub Codespace on your own account. That machine has KVM, the Linux version of hardware virtualization. Your computer only shows the screen in the browser, so it needs no virtualization." },
      { facts: true },
    ] },
  ],
  related: [
    { href: "/android-emulator-for-low-ram-laptop", title: "Android emulator for a low-end PC or laptop (4 GB or 8 GB of RAM)" },
    { href: "/android-emulator-in-github-codespaces", title: "Run the Android emulator in GitHub Codespaces" },
    { href: "/android-emulator", title: "Android emulator online: all versions from 11 to 17" },
    { href: "/compare", title: "Free Android emulators online, compared" },
  ],
};
