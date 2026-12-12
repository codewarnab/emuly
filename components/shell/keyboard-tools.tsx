"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { PHONE_TABS, phoneHref, phoneTabHref, SETTINGS_TABS, SETTINGS_KEYS } from "@/lib/shared/keyboard";
import { useSettingsControls } from "@/components/settings/settings-provider";
import type { Webhook } from "@/lib/webhooks/webhooks";
import { copyText, useToast } from "@/components/ui/ui-provider";
import { cycleTheme, setTheme, type Theme } from "@/components/shell/theme-toggle";
import { useShortcuts } from "@/components/shell/use-shortcuts";
import { Dialog } from "@/components/ui/dialog";
import s from "@/components/interaction.module.css";
import { signedIn } from "@/components/marketing/nav-auth";
import { Bot, Clock, LayoutDashboard, Copy, Keyboard, LayoutGrid, LogIn, LogOut, Monitor, Power, ScrollText, Send, Smartphone, Square, SunMoon, Terminal, ToggleRight, TriangleAlert, Webhook as WebhookIcon, Link2, KeyRound } from "lucide-react";
import { CommandPalette, type PaletteCommand } from "@/components/shell/command-palette";
const SETTING_ICONS = { "1": Clock, "2": WebhookIcon, "3": Monitor, "4": Bot, "5": KeyRound } as const;

/** The Wake or Stop button the phone page shows right now, if it can be pressed. */
function phoneControl(id: string, operation: "start" | "stop") {
  if (typeof document === "undefined") return null;
  const form = Array.from(document.querySelectorAll<HTMLFormElement>(`form[data-phone-mutation="${operation}"]`)).find(item => item.dataset.phoneId === id);
  const button = form?.querySelector<HTMLButtonElement>("button");
  return button && !button.disabled ? button : null;
}
type PhoneChoice = { id: string; name: string; stream?: string; adb?: string };
// `more` commands stay hidden until you type, so the menu opens short.
type Command = PaletteCommand;
export function CommandHint() {
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), []);
  return <button className={s.hint} aria-label="Open command menu" onClick={() => window.dispatchEvent(new Event("emuly-command"))}>{mac ? "⌘K" : "Ctrl K"}</button>;
}
export function KeyboardTools({ phones }: { phones?: PhoneChoice[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const settings = useSettingsControls();
  const onSettings = pathname.startsWith("/app/settings/");
  const [webhooks, setWebhooks] = useState<Webhook[]>([]);
  const notify = useToast();
  const [sheet, setSheet] = useState<"commands" | "shortcuts" | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const current = phones?.find(phone => pathname === `/app/phones/${phone.id}`);
  const control = useCallback((operation: "start" | "stop") => {
    const button = current && phoneControl(current.id, operation);
    if (button) button.click();
    else notify(operation === "start" ? "This phone is already on or busy." : "This phone is already stopped or busy.");
  }, [current, notify]);
  const tab = useCallback((index: number) => {
    if (current) router.push(phoneTabHref(current.id, PHONE_TABS[index]!), { scroll: false });
  }, [current, router]);
  const copyStream = useCallback(() => {
    if (current?.stream) void copyText(current.stream, notify, "Stream URL copied");
    else notify("Stream URL is not available until the phone connects.");
  }, [current, notify]);
  const copyPrompt = useCallback(async () => {
    try {
      const response = await fetch("/v1/agent/setup-code", { method: "POST", cache: "no-store" });
      const body = await response.json();
      if (response.status === 401) {
        if (typeof body.prompt !== "string") throw new Error("Could not make the sign-in prompt.");
        await copyText(body.prompt, notify,
          "Prompt copied. Your agent will give you a sign-in link");
        return;
      }
      if (!response.ok) throw new Error(body.message ?? "Could not make a setup code.");
      await copyText(body.prompt, notify, "Prompt copied");
    } catch (error) { notify(error instanceof Error ? error.message : "Prompt copy failed."); }
  }, [notify]);
  const theme = useCallback((choice?: Theme) => {
    const value = choice ?? cycleTheme();
    if (choice) setTheme(choice);
    notify(`Theme: ${value}.`);
  }, [notify]);
  useEffect(() => {
    const open = () => setSheet(value => value === "commands" ? null : "commands");
    window.addEventListener("emuly-command", open);
    return () => window.removeEventListener("emuly-command", open);
  }, []);
  useEffect(() => {
    if (sheet !== "commands" || !onSettings) return;
    const controller = new AbortController();
    void fetch("/v1/webhooks", { cache: "no-store", signal: controller.signal })
      .then(async response => { if (!response.ok) throw new Error("Could not load webhook commands."); return response.json(); })
      .then(setWebhooks).catch(error => { if (!controller.signal.aborted) notify(error.message); });
    return () => controller.abort();
  }, [sheet, onSettings, notify]);
  const handle = useCallback((key: string) => {
    if (key === "command") { setSheet(value => value === "commands" ? null : "commands"); return; }
    if (key === "?") { setSheet("shortcuts"); return; }
    if (key === "t") { theme(); return; }
    if (!phones) return;
    const settingTab = SETTINGS_TABS.find(item => item.shortcut === key || (onSettings && item.key === key));
    if (settingTab) { router.push(settingTab.href); return; }
    if (onSettings && key === SETTINGS_KEYS.endpoint && pathname === "/app/settings/webhooks") {
      document.getElementById("webhook-endpoint-url")?.focus(); return;
    }
    if (key === "g p") router.push("/app");
    else if (key.startsWith("g ")) {
      const phone = phones[Number(key.slice(2)) - 1];
      if (phone) router.push(phoneHref(phone.id));
      else notify("There is no phone in that slot yet. Copy the setup prompt to get one.");
    } else if (current) {
      if (/^[1-3]$/.test(key)) tab(Number(key) - 1);
      if (key === "w") control("start");
      if (key === "s") control("stop");
      if (key === "c") copyStream();
    }
  }, [phones, current, router, notify, theme, tab, control, copyStream, onSettings, pathname]);
  useShortcuts(handle, sheet !== null);
  const commands: Command[] = phones ? [
    ...(current ? [
      // Only the action that fits the phone's state shows: Wake when it is off, Stop when it runs.
      ...(phoneControl(current.id, "start") ? [{ id: "wake", group: "This phone", icon: Power, label: "Wake phone", hint: "w", run: () => control("start"), keywords: "start on current" }] : []),
      ...(phoneControl(current.id, "stop") ? [{ id: "stop", group: "This phone", icon: Square, label: "Stop phone", hint: "s", run: () => control("stop"), keywords: "off pause current" }] : []),
      ...PHONE_TABS.map((value, index) => ({ id: value, group: "This phone", icon: [ScrollText, LayoutGrid, TriangleAlert][index]!, label: `${["Activity log", "Apps", "Danger zone"][index]} tab`, hint: `${index + 1}`, keywords: "go tab current", run: () => tab(index) })),
      { id: "stream", group: "This phone", icon: Link2, label: "Copy stream URL", hint: "c", more: true, run: copyStream, reason: current.stream ? undefined : "When connected" },
      { id: "adb", group: "This phone", icon: Terminal, label: "Copy adb address", hint: "", more: true, run: () => { if (current.adb) void copyText(current.adb, notify, "adb address copied"); }, reason: current.adb ? undefined : "When connected" },
    ] : []),
    { id: "phones", group: "Go to", icon: Smartphone, label: "All phones", keywords: "go to phones dashboard home", hint: "g p", run: () => router.push("/app") },
    ...phones.filter(phone => phone !== current).map((phone, index) => ({ id: phone.id, group: "Phones", icon: Smartphone, label: phone.name, keywords: "open phone", hint: phones.indexOf(phone) < 9 ? `g ${phones.indexOf(phone) + 1}` : "", more: index >= (current ? 2 : 3), run: () => router.push(phoneHref(phone.id)) })),
    ...SETTINGS_TABS.map(item => ({ id: `settings-${item.key}`, group: "Settings", icon: SETTING_ICONS[item.key], label: item.label, keywords: "go to settings", hint: item.shortcut, more: !!current, run: () => router.push(item.href) })),
  ] : [
    // Signed-out pages are static, so the hint cookie tells us whether a session exists.
    typeof document !== "undefined" && signedIn()
      ? { id: "console", group: "Get started", icon: LayoutDashboard, label: "Go to console", keywords: "phones dashboard app open", hint: "", run: () => router.push("/app") }
      : { id: "signin", group: "Get started", icon: LogIn, label: "Sign in", hint: "", run: () => router.push("/login") },
    { id: "prompt", group: "Get started", icon: Copy, label: "Copy setup prompt", keywords: "agent", hint: "", run: () => { void copyPrompt(); } },
    { id: "theme", group: "General", icon: SunMoon, label: "Toggle theme", keywords: "light dark", hint: "t", run: () => theme() },
  ];
  if (phones) {
    if (settings) {
      commands.push({ id: "auto-stop", group: "Settings", icon: ToggleRight, label: `Auto-stop · ${settings.values.autoStop ? "On" : "Off"}`, keywords: "toggle stop hours", hint: SETTINGS_KEYS.autoStop,
        run: () => settings.save("autoStop", !settings.values.autoStop), reason: settings.pending ? "Saving…" : undefined });
      commands.push({ id: "auto-keep", group: "Settings", icon: ToggleRight, label: `Keep stopped phones · ${settings.values.autoKeep ? "On" : "Off"}`, keywords: "toggle retention", hint: SETTINGS_KEYS.autoKeep,
        run: () => settings.save("autoKeep", !settings.values.autoKeep), reason: settings.pending ? "Saving…" : undefined });
      for (const hook of webhooks.filter(hook => hook.enabled)) commands.push({ id: `test-${hook.id}`, group: "Webhooks", icon: Send,
        label: `Send test to ${hook.url}`, hint: SETTINGS_KEYS.test, run: () => {
          window.dispatchEvent(new CustomEvent("emuly-test-webhook", { detail: hook.id }));
          if (pathname !== "/app/settings/webhooks") {
            void fetch(`/v1/webhooks/${encodeURIComponent(hook.id)}/test?wait=1`, { method: "POST" })
              .then(async response => {
                const result = await response.json();
                if (!response.ok) throw new Error(result.message ?? "Test failed.");
                notify(result.state === "ok" ? `${result.status} · ${result.duration_ms} ms` : `Failed · ${result.status ?? "Network error or timeout"}`);
              }).catch(error => notify(error.message));
          }
        } });
    }
    commands.push({ id: "theme", group: "General", icon: SunMoon, label: "Change theme", hint: "t", keywords: "light dark system", more: true, run: () => theme() });
    commands.push({ id: "signout", group: "General", icon: LogOut, label: "Sign out", hint: "", keywords: "log out", more: true, run: () => form.current?.requestSubmit() });
  }
  commands.push({ id: "shortcuts", group: "General", icon: Keyboard, label: "Keyboard shortcuts", hint: "?", more: true, run: () => setSheet("shortcuts") });
  return <>
    {phones && <form hidden ref={form} action="/auth/logout" method="post" />}
    {sheet === "commands" && <CommandPalette commands={commands} context={current} close={() => setSheet(null)} />}
    {sheet === "shortcuts" && <Dialog title="Keyboard shortcuts" close={() => setSheet(null)}><div className={s.shortcuts}>
      <h3>Everywhere</h3><p><span>Command menu</span><kbd>⌘K / Ctrl K</kbd></p><p><span>Show shortcuts</span><kbd>?</kbd></p><p><span>Toggle dark mode</span><kbd>t</kbd></p><p><span>Close menu or dialog</span><kbd>Esc</kbd></p>
      {phones && <><h3>Navigation</h3><p><span>Go to Phones</span><kbd>g then p</kbd></p><p><span>Open phones 1–9</span><kbd>g then 1–9</kbd></p>
      {SETTINGS_TABS.map(item => <p key={item.key}><span>Go to Settings: {item.label}</span><kbd>{item.shortcut}</kbd></p>)}
      <h3>In Settings</h3><p><span>Settings tabs</span><kbd>{SETTINGS_TABS.map(item => item.key).join(" / ")}</kbd></p>
      <p><span>Focus Endpoint URL on Webhooks</span><kbd>{SETTINGS_KEYS.endpoint}</kbd></p>
      <h3>On a phone</h3><p><span>Activity log / Apps / Danger tab</span><kbd>1 / 2 / 3</kbd></p><p><span>Wake / Stop (unavailable)</span><kbd>w / s</kbd></p><p><span>Copy stream URL</span><kbd>c</kbd></p></>}
      <p className={s.help}>Shortcuts pause while you type. Deleting a phone has no shortcut.</p>
    </div></Dialog>}
  </>;
}
