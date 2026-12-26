"use client";
import { dashboardChanged, parseDashboardMessage } from "@/lib/phone/install-view";
import { phoneHref } from "@/lib/shared/keyboard";
import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { mutatePhone, phoneCreationOptions } from "@/app/actions/phones";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { InfoTip } from "@/components/ui/info-tip";
import { IdleTimeoutField } from "@/components/settings/idle-timeout-field";
import { HostSpecs } from "@/components/phone/host-specs";
import { usePhoneAction } from "@/components/phone/use-phone-action";
import { DEFAULT_DEVICE_PRESET, DEVICE_PRESETS, devicePreset } from "@/lib/shared/device-presets";
import { ANDROID_VERSIONS, androidVersion, DEFAULT_ANDROID_VERSION } from "@/lib/shared/phone-images";
import type { Usage } from "@/lib/data/usage";
import s from "@/components/console.module.css";

export function PhoneMutation({ id, state, prominent }: { id: string; state: string; prominent?: boolean }) {
  const [, action, pending] = usePhoneAction();
  const operation = state === "stopped" || state === "error" || state === "needsyou" ? "start" : "stop";
  return <form action={action} className={s.phoneMutation} data-phone-mutation={operation} data-phone-id={id}>
    <input type="hidden" name="operation" value={operation} />
    <input type="hidden" name="phoneId" value={id} />
    <Button tiny={!prominent} variant={prominent && operation === "start" ? "default" : "ghost"} className={prominent && operation === "start" ? s.wakeBig : undefined} disabled={pending || state === "stopping" || state === "keeping"}>{prominent && operation === "start" && !pending && <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M8 1.75v5.5" /><path d="M4.4 3.9a5.25 5.25 0 1 0 7.2 0" /></svg>}{state === "keeping" ? "Keeping…" : pending ? "Sending…" : operation === "start" ? "Wake" : state === "stopping" ? "Stopping…" : "Stop"}</Button>
  </form>;
}

export function KeepPhone({ id }: { id: string }) {
  const [, action, pending] = usePhoneAction();
  return <form action={action} className={s.keepPhone}>
    <input type="hidden" name="operation" value="keep" />
    <input type="hidden" name="phoneId" value={id} />
    <Button tiny variant="ghost" disabled={pending} aria-describedby={`keep-cost-${id}`}>{pending ? "Keeping…" : "Keep it"}</Button>
    <span id={`keep-cost-${id}`}>Uses about 3 minutes of your hours.</span>
  </form>;
}

export function RetryBoot({ id }: { id: string }) {
  const [result, action, pending] = useActionState(mutatePhone, { message: "" });
  return <form action={action}>
    <input type="hidden" name="operation" value="retryBoot" />
    <input type="hidden" name="phoneId" value={id} />
    <Button tiny disabled={pending}>{pending ? "Sending…" : "Retry boot"}</Button>
    {result.message && <p role="status">{result.message}</p>}
  </form>;
}

// One phone is one codespace, so every extra phone is a new 4-core machine with its own disk.
export function NewPhone({ usage, stopped = 0 }: { usage: Usage; stopped?: number }) {
  const running = usage.running.length > 0;
  const [options, setOptions] = useState<Awaited<ReturnType<typeof phoneCreationOptions>> | null>(null);
  const left = Math.max(0, usage.allowance_core_hours - usage.used_core_hours);
  // Every phone uses the 4-core machine (PHONE_MACHINE in lib/github/github.ts).
  const nextRate = usage.running.reduce((sum, phone) => sum + phone.cores, 4);
  async function show() {
    setOpen(true);
    setOptions(null);
    setOptions(await phoneCreationOptions());
  }
  const [open, setOpen] = useState(false);
  const [presetId, setPresetId] = useState(DEFAULT_DEVICE_PRESET);
  const [version, setVersion] = useState(DEFAULT_ANDROID_VERSION);
  const playStore = !!androidVersion(version)?.playStore;
  // The refusal hides once the user stops phones; a new create result shows again.
  const [dismissed, setDismissed] = useState<object | null>(null);
  const [result, action, pending] = useActionState(mutatePhone, { message: "" });
  const router = useRouter();
  // A created phone opens its page at once. The link below stays as a fallback.
  useEffect(() => {
    if (result.phoneId) router.push(phoneHref(result.phoneId));
  }, [result, router]);
  return <>
    <Button onClick={() => { void show(); }}>New phone</Button>
    {open && <Dialog title="New phone" close={() => { if (!pending) setOpen(false); }}>
      {!options ? <NewPhoneSkeleton />
      : options.message ? <div className={s.createForm}>
        <p className={s.createError} role="alert">{options.message}</p>
        <Button onClick={() => { void show(); }}>Try again</Button>
      </div>
      : <form action={action} className={s.createForm}>
        <input type="hidden" name="operation" value="create" />
        {/* Every phone uses the 4-core machine (PHONE_MACHINE in lib/github/github.ts). */}
        <HostSpecs bare label="" rows={[["CPU", "4 cores"], ["RAM", "16 GB"], ["Disk", "32 GB"]]} />
        {running && <p className={s.createHint}>Running phones share your hours, so each extra phone uses them faster.</p>}
        {stopped > 0 && <p className={s.createHint}>
          {stopped === 1 ? "1 stopped phone uses" : `${stopped} stopped phones use`} storage.{" "}
          <InfoTip label="About storage">GitHub bills storage for stopped codespaces. Delete the phones you do not need.</InfoTip>
        </p>}
        <fieldset className={s.idleField}>
          <legend>Phone type</legend>
          <div className={s.idleChoices} role="radiogroup">
            {DEVICE_PRESETS.map(preset => <label key={preset.id} className={s.idleChip}>
              <input type="radio" name="devicePreset" value={preset.id} checked={presetId === preset.id} onChange={() => setPresetId(preset.id)} />
              <span>{preset.short}</span>
            </label>)}
          </div>
          <PresetHint key={presetId} id={presetId} />
        </fieldset>
        <fieldset className={s.idleField}>
          <legend>Android version</legend>
          <div className={s.idleChoices} role="radiogroup">
            {ANDROID_VERSIONS.map(item => <label key={item.version} className={s.idleChip}>
              <input type="radio" name="androidVersion" value={item.version} checked={version === item.version} onChange={() => setVersion(item.version)} />
              <span>{item.version}</span>
            </label>)}
          </div>
        </fieldset>
        {/* Fixed when the phone is made: a Google Play phone has its own image (docs/play-store-plan.md). */}
        {/* htmlFor: the InfoTip button is also labelable, so without it a click on the text goes to that button. */}
        {playStore && <label className={s.settingToggle} htmlFor="new-phone-play-store">
          <span><b>Google Play <InfoTip label="About Google Play phones">
            Sign in with Google to get apps. Some developer tools do not work on this phone.
          </InfoTip><span className={s.tag}>Experimental</span></b><small>Install apps from the Play Store.</small></span>
          <input id="new-phone-play-store" type="checkbox" role="switch" className={s.switch} name="playStore" value="1" />
        </label>}
        <IdleTimeoutField name="idleTimeoutMin" defaultValue={options.settings.default_idle_min ?? 30} />
        <div className={s.createFoot}>
          <p className={s.createHint}>
            <strong>{(left / nextRate).toFixed(1)} h</strong> left{running ? ` with ${usage.running.length + 1} running` : " this month"}
            {" "}<InfoTip label="How hours are estimated">
              Estimated from Emuly phones only. Other codespaces use the same hours. Stopped phones are kept for 30 days.
            </InfoTip>
          </p>
          <Button disabled={pending}>{pending ? "Creating…" : running ? "Start another" : "Create phone"}</Button>
        </div>
        {result.message && dismissed !== result && <p role="status" className={result.phoneId ? s.createHint : s.createError}>{result.message}</p>}
        {result.message && !result.phoneId && !(result.refused && running) && /hour|quota|billing|spending/i.test(result.message) && <p className={s.createHint}><a href="https://github.com/settings/billing/usage" target="_blank" rel="noreferrer">Check exact usage on GitHub</a>, then try again.</p>}
        {result.phoneId && <Link href={phoneHref(result.phoneId)}>Open phone</Link>}
      </form>}
      {/* Outside the create form: forms cannot be nested. */}
      {options && !options.message && result.refused && running && dismissed !== result && <div className={s.createForm}>
        <p className={s.createHint}>GitHub limits how many codespaces can run. Stop a phone, then try again.</p>
        <StopAll count={usage.running.length} onSubmit={() => setDismissed(result)} />
      </div>}
    </Dialog>}
  </>;
}

/** The chosen type's screen size, shown under the chips. */
function PresetHint({ id }: { id: string }) {
  const preset = devicePreset(id) ?? DEVICE_PRESETS[0]!;
  return <span className={s.presetHint} aria-live="polite">
    {preset.label} · {preset.width ? `${preset.width} × ${preset.height}` : "standard screen"}
  </span>;
}

function NewPhoneSkeleton() {
  return <div className={s.createForm} role="status" aria-label="Loading phone options" aria-busy="true">
    <div className={s.newPhoneSkeletonLabel} aria-hidden="true" />
    <div aria-hidden="true">
      <div className={s.newPhoneSkeletonLabel} />
      <div className={s.idleChoices}>
        {Array.from({ length: 6 }, (_, index) => <div className={s.newPhoneSkeletonChoice} key={index} />)}
      </div>
    </div>
    <div className={s.createFoot} aria-hidden="true">
      <div className={s.newPhoneSkeletonLabel} />
      <div className={s.newPhoneSkeletonButton} />
    </div>
  </div>;
}

/** A tab hidden longer than this renders once on show: `/app` shows hours that are not in the version. */
const STALE_AFTER_HIDE_MS = 5 * 60_000;
/** A broken stream renders the page at most this often, so the page still moves without it. */
const BROKEN_STREAM_MS = 30_000;
/**
 * A visible tab closes its stream after this long with no use, so it keeps no Vercel function alive
 * (the stream was most of the Fluid provisioned memory on 4 Dec 2026).
 * - No phone active: no input for this long.
 * - A phone active: also no change or agent action for this long, and the window is not in focus.
 *   So a phone page on a second screen stays live while an agent works on it.
 * While closed, the tab sends one short check each CHECK_MS (`/app/events?check=1`). A change, such as an
 * agent that starts a phone or acts, opens the stream again. Any input or focus opens it at once.
 */
const IDLE_CLOSE_MS = 10 * 60_000;
/** How often a tab with a closed idle stream checks for a change. */
const CHECK_MS = 30_000;
/** Input events that mark the tab as used. */
const INPUT_EVENTS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "focus"] as const;

/** The stream sends `version`, a key of the shown data (lib/phone/view-version.ts). The page renders
    the same key, so the client renders again only on a real change, never on a reconnect.
    With `phoneId` the stream also carries that phone's agent actions (`emuly:actions`) and new Log rows
    (`emuly:log`). `refresh={false}` keeps the stream for those but never renders the page again. */
export function PhoneRefresh({ phoneId, version, active = true, refresh: refreshPage = true }: { phoneId?: string; version?: number; active?: boolean; refresh?: boolean } = {}) {
  const router = useRouter();
  // A ref, so a new render updates it without reopening the stream. True: a phone changes on its own.
  const activeRef = useRef(active);
  useEffect(() => { activeRef.current = active; }, [active]);
  useEffect(() => {
    let lastRefresh = -Infinity;
    const refresh = () => {
      if (!refreshPage || document.hidden || performance.now() - lastRefresh < 1000) return;
      lastRefresh = performance.now();
      router.refresh();
    };
    const changed = () => {
      if (!refreshPage) return;
      refresh();
      window.dispatchEvent(new Event("emuly:changed"));
    };
    let stream: EventSource | undefined;
    // The page's own key, so a change between the render and the connect is seen. Installs change without it.
    let last = version;
    // When the stream failed with no data message since. Null while it is fine.
    let brokenSince: number | null = null;
    let hiddenAt: number | null = null;
    let lastInput = performance.now();
    // The last change or agent action the stream carried.
    let lastActivity = performance.now();
    let idleClosed = false;
    // Compare even the first idle check with the last key the stream delivered. Taking a new baseline
    // on that check would swallow changes made between closing the stream and the first poll.
    let streamKey: string | undefined;
    // Keep the phone's last delivered action cursor when we replace the EventSource after idle.
    let actionCursor: number | undefined;
    let firstIdleCheck = false;
    let idleRequest: AbortController | undefined;
    const connect = () => {
      idleRequest?.abort();
      stream?.close();
      stream = undefined;
      // A hidden tab opens no stream, so it keeps idleClosed: the visible connect then knows to refresh.
      if (document.hidden) return;
      idleClosed = false;
      streamKey = undefined;
      const after = actionCursor === undefined ? "" : `&after=${actionCursor}`;
      stream = new EventSource(phoneId ? `/app/events?phone=${encodeURIComponent(phoneId)}${after}` : "/app/events");
      stream.onmessage = event => {
        brokenSince = null;
        let message: ReturnType<typeof parseDashboardMessage>;
        try { message = parseDashboardMessage(JSON.parse(event.data)); }
        catch {
          // An unknown message shape: refresh so nothing breaks in silence.
          changed();
          return;
        }
        streamKey = message.changeKey;
        const actions = message.actions.filter(item => actionCursor === undefined || item.id > actionCursor);
        if (phoneId) {
          const cursor = Number(event.lastEventId);
          if (event.lastEventId && Number.isSafeInteger(cursor)) actionCursor = Math.max(actionCursor ?? 0, cursor);
          window.dispatchEvent(new CustomEvent("emuly:actions", { detail: { phoneId, actions, display: message.display } }));
          if (message.log.length) window.dispatchEvent(new CustomEvent("emuly:log", { detail: { phoneId, rows: message.log } }));
        }
        const isChange = dashboardChanged(last, message.version);
        last = message.version;
        if (isChange || (phoneId && actions.length)) lastActivity = performance.now();
        if (isChange) changed();
        window.dispatchEvent(new CustomEvent("emuly:installs", { detail: message.installs }));
        window.dispatchEvent(new CustomEvent("emuly:links", { detail: message.links }));
      };
      stream.onerror = () => { brokenSince ??= performance.now(); };
    };
    const onVisibility = () => {
      // Keep the first hide time: a second hidden event must not shorten the hide.
      if (document.hidden) { hiddenAt ??= performance.now(); connect(); return; }
      const longHide = hiddenAt !== null && performance.now() - hiddenAt > STALE_AFTER_HIDE_MS;
      hiddenAt = null;
      lastInput = performance.now();
      // connect() clears idleClosed, so read it first.
      const wasIdleClosed = idleClosed;
      connect();
      // A short hide needs no render: the first message's version tells whether anything changed.
      // A stream that the idle timer closed needs one, like onInput: /app shows hours that are not in the version.
      if (longHide || wasIdleClosed) refresh();
    };
    const onInput = () => {
      lastInput = performance.now();
      // After 10 min or more closed, render once: /app shows hours that are not in the version.
      if (idleClosed && !document.hidden) { connect(); refresh(); }
    };
    connect();
    const timer = setInterval(() => {
      if (brokenSince !== null && performance.now() - brokenSince >= BROKEN_STREAM_MS) refresh();
    }, BROKEN_STREAM_MS);
    const idleTimer = setInterval(() => {
      const now = performance.now();
      if (!stream || streamKey === undefined || now - lastInput < IDLE_CLOSE_MS) return;
      if (activeRef.current && (document.hasFocus() || now - lastActivity < IDLE_CLOSE_MS)) return;
      stream.close();
      stream = undefined;
      brokenSince = null;
      idleClosed = true;
      firstIdleCheck = true;
    }, 30_000);
    const checkTimer = setInterval(() => {
      if (!idleClosed || streamKey === undefined || idleRequest || document.hidden) return;
      const since = streamKey;
      idleRequest = new AbortController();
      const { signal } = idleRequest;
      const idle = firstIdleCheck ? "&idle=1" : "";
      fetch(`/app/events?check=1&since=${encodeURIComponent(since)}${idle}`, { cache: "no-store", signal })
        .then(async response => {
          if (!response.ok) return;
          const { key } = await response.json() as { key?: unknown };
          if (signal.aborted || typeof key !== "string") return;
          firstIdleCheck = false;
          // Still closed and visible: a change opens the stream, and the page renders once, like onInput.
          if (key !== since && !document.hidden) { lastActivity = performance.now(); connect(); refresh(); }
        })
        .catch(() => { /* The next check tries again. */ })
        .finally(() => { idleRequest = undefined; });
    }, CHECK_MS);
    document.addEventListener("visibilitychange", onVisibility);
    for (const name of INPUT_EVENTS) window.addEventListener(name, onInput, { passive: true, capture: true });
    return () => {
      clearInterval(timer);
      clearInterval(idleTimer);
      clearInterval(checkTimer);
      idleRequest?.abort();
      stream?.close();
      document.removeEventListener("visibilitychange", onVisibility);
      for (const name of INPUT_EVENTS) window.removeEventListener(name, onInput, { capture: true });
    };
    // `version` is only the start value: a new render's key must not reopen the stream.
  }, [router, phoneId, refreshPage]);
  return null;
}

export function StopAll({ count, onSubmit }: { count: number; onSubmit?: () => void }) {
  const [, action, pending] = usePhoneAction();
  if (!count) return null;
  return <form action={action} onSubmit={onSubmit}><input type="hidden" name="operation" value="stopAll" />
    <Button variant="ghost" disabled={pending}>{pending ? "Stopping..." : "Stop all running"}</Button>
  </form>;
}
