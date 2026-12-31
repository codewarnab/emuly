import { asyncDb } from "../../../../../lib/data/async-db";
import Link from "next/link";
import { shortMessage } from "../../../../../lib/shared/short-message";
import { PHONE_TABS } from "../../../../../lib/shared/keyboard";
import { idleLabel } from "../../../../../lib/shared/idle";
import { machineRows } from "../../../../../lib/shared/machine-specs";
import { controlState, phoneStatus } from "../../../../../lib/phone/phone-status";
import { androidBootFailed } from "../../../../../lib/phone/phone-stage";
import { bootClock, bootProgress, STARTING } from "../../../../../lib/phone/boot-progress";
import { eventRow } from "../../../../../lib/phone/event-row";
import { stageStart } from "../../../../../lib/phone/stage-start";
import Loading from "./loading";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { requireUser } from "../../../../../lib/auth/auth";
import { findPhone, listPhones, phoneEvents, type Phone } from "../../../../../lib/phone/phones";
import { KeyboardTools } from "@/components/shell/keyboard-tools";
import { lastSyncError, syncPhoneStateLater } from "../../../../../lib/phone/phone-control";
import { SyncNotice } from "@/components/shell/sync-notice";
import { PhoneMutation, PhoneRefresh, RetryBoot } from "@/components/phone/phone-mutations";
import { PhoneScreen, AndroidElapsed } from "@/components/phone/phone-screen";
import s from "../../../../../components/console.module.css";
import { Topbar, Avatar } from "@/components/shell/topbar";
import { Tabs, type Tab } from "@/components/ui/tabs";
import { PhoneLog } from "@/components/phone/phone-log";
import { ACTIVE_STATES, viewVersion } from "../../../../../lib/phone/view-version";
import { DangerPanel } from "@/components/phone/danger-panel";
import { Pill } from "@/components/ui/pill";
import { streamQuality } from "../../../../../lib/shared/display-settings";
import { starPrompt } from "../../../../../lib/shared/star-prompt";
import { StarPrompt } from "@/components/phone/star-prompt";
import { REPO_URL } from "../../../../../lib/site-content";
import { PhoneApps } from "@/components/phone/phone-apps";
import { installPushOn } from "../../../../../lib/phone/install-view";
import { linksPushOn } from "../../../../../lib/phone/links-state";
import { storedLinks } from "../../../../../lib/phone/links-events";
import { runnerEventsUrl } from "../../../../../lib/phone/runner-events";
import { HostSpecs } from "@/components/phone/host-specs";
import { StorageNotice } from "@/components/phone/storage-notice";
import { storageState } from "@/lib/phone/storage-state";
import { PhoneLinks } from "@/components/phone/phone-links";
import { AgentTasks } from "@/components/phone/agent-tasks";
import { SpeedNote } from "@/components/phone/speed-note";
import { speedNoteOpen } from "../../../../../lib/shared/speed-note";
import { env } from "../../../../../lib/env";
import { optionalRead } from "../../../../../lib/optional-read";
import { DEFAULT_ANDROID_VERSION } from "../../../../../lib/shared/phone-images";
import { devicePreset, isWide, screenAspect } from "../../../../../lib/shared/device-presets";

// A Stop server action may call the runner three times, up to 80 s each.
export const maxDuration = 300;

/** Board block 03 — the live screen. Stage left, log right, tabs on top.
    Also board 04: the Danger tab holds the one destructive action. */

const tabSet = new Set<string>(PHONE_TABS);

async function PhoneContent({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const [user, { id }] = await Promise.all([requireUser(), params]);
  // Render the stored state now. GitHub syncs after the response; SSE refreshes the page on a change.
  // after() also runs when notFound() throws, so a codespace deleted on GitHub is still noticed.
  syncPhoneStateLater(user.id);
  const phone = await findPhone(user.id, id);
  if (!phone) notFound();
  return <StoredPhone phone={phone} user={user} search={searchParams} />;
}

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
};

export default function PhonePage(props: Props) {
  return <Suspense fallback={<Loading />}><PhoneContent {...props} /></Suspense>;
}

/** Never a real view version (those are 0 or more), so the first stream message renders the page again. */
const UNKNOWN_VERSION = -1;

async function StoredPhone({ phone, user, search }: {
  phone: Phone;
  user: { id: number; login: string; initials: string; avatarUrl: string | null; authKind: "session" | "agent" };
  search: Promise<{ tab?: string }>;
}) {
  // The same stage, times and failure that the API gives.
  const now = Date.now();
  const { stage, failure } = bootProgress(phone, now);
  const screenReady = stage === "ready";
  const linksPush = linksPushOn(phone.runner_version, runnerEventsUrl(process.env.EMULY_BASE_URL));
  const { tab: rawTab } = await search;
  const ios = phone.device_preset === "iphone";
  const tab = (rawTab && !(ios && rawTab === "apps") && tabSet.has(rawTab) ? rawTab : "log") as Tab;
  // Only a browser signed in as an agent gets the screen elements. People and their screen readers do not.
  const elements = !ios && user.authKind === "agent";
  // Low storage (docs/phone-image-versioning.md). "none" unless the runner reported fresh, low values.
  // Only for a running phone: a stopped phone's disk cannot change.
  const storageNow = phone.state === "running" ? storageState(phone, Date.now()) : { kind: "none" as const };
  const storage = storageNow.kind === "none" ? null : storageNow;
  const machine = machineRows(phone.machine, phone.cores);
  const hostRows = storage ? machine.map(([k, v]): [string, string] => k === "Disk" ? [k, `${storage.freeGb} GB free of ${storage.totalGb} GB`] : [k, v]) : machine;
  const status = phoneStatus(phone);
  // GitHub did not confirm the create. The next sync can still find the codespace.
  const noCodespace = phone.codespace_name.startsWith("pending:");
  const clock = bootClock(phone, now);
  const starting = STARTING.has(stage);
  // These end without the user, so the page shows a timer. Emuly retries a failed setup by itself.
  const inProgress = starting || stage === "keeping" || stage === "stopping" || failure?.retry === "automatic";
  // Start reads together. Only the saved quality should hold up a ready screen.
  const savedQuality = screenReady ? optionalRead("quality", streamQuality(asyncDb(), user.id)) : undefined;
  if (ios && rawTab === "window" && savedQuality) {
    return <main id="main-content" aria-label={phone.name}>
      <PhoneScreen ios standalone id={phone.id} resting={false} aspect={screenAspect(phone.device_preset)} live quality={await savedQuality} />
    </main>;
  }
  const sync = lastSyncError(user.id);
  const phones = optionalRead("phone list", listPhones(user.id));
  const history = tab === "log" || inProgress ? optionalRead("activity log", phoneEvents(user.id, phone.id)) : Promise.resolve([]);
  const links = linksPush && phone.state === "running" ? optionalRead("links", storedLinks(asyncDb(), user.id, phone.id)) : Promise.resolve(null);
  const star = screenReady ? starPrompt(asyncDb(), user.id).catch(() => false) : null;
  const mood = screenReady ? "ready" as const : stage === "stopped" ? "stopped" as const
    : inProgress ? "starting" as const : null;
  // For people only. A failed read hides the note.
  const speedNote = user.authKind === "session" && (mood === "ready" || mood === "starting")
    ? optionalRead("speed note", speedNoteOpen(asyncDb(), user.id)) : null;
  return <>
    <Suspense fallback={null}>
      {phones.then(items => <KeyboardTools phones={(items ?? [phone]).map(item => ({ id: item.id, name: item.name }))} />)}
    </Suspense>
    <Topbar breadcrumb={["Phones", phone.name]}>
      <Avatar initials={user.initials} login={user.login} avatarUrl={user.avatarUrl} />
    </Topbar>
    <main className={`${s.detail} ${screenReady ? s.detailLive : ""} ${screenReady && isWide(phone.device_preset) ? s.detailWide : ""}`} id="main-content" tabIndex={-1}>
      {/* Always open: the stream carries agent actions. A sync error only turns the page refresh off. */}
      <Suspense fallback={null}>
        {Promise.all([phones, sync]).then(([items, syncError]) =>
          <PhoneRefresh phoneId={phone.id} version={items ? viewVersion(items, syncError) : UNKNOWN_VERSION} active={(items ?? [phone]).some(item => ACTIVE_STATES.has(item.state))} refresh={!syncError || syncError.kind === "other"} />)}
      </Suspense>
      <h1 className={s.srOnly}>Phone details</h1>
      <Suspense fallback={null}>
        {star?.then(due => due && <StarPrompt key={phone.id} phoneId={phone.id} repoUrl={REPO_URL} />)}
      </Suspense>
      <section className={`${s.stage} ${s.disconnected} ${screenReady ? s.liveStage : ""}`} aria-label="Phone screen">
        {savedQuality?.then(quality =>
          <PhoneScreen ios={ios} key={phone.id} id={phone.id} resting={false} aspect={screenAspect(phone.device_preset)} live quality={quality} elements={elements} />)}
        {!screenReady && <div className={s.sleepPhone} data-kind={status.kind} data-step={stage} aria-hidden><i />{status.kind === "stopped" && <><span>z</span><span>z</span></>}</div>}
                {!screenReady && <h2>{status.title}</h2>}
        {inProgress && (starting
          ? <AndroidElapsed key={clock.stage ?? clock.total ?? "none"} started={clock.stage} total={clock.total} attempt={clock.attempt} />
          // A stop, a keep and a failed setup have no stored start time. The activity log has it.
          : history.then(events => {
            const started = stageStart(stage, events ?? []);
            return <AndroidElapsed key={started ?? "none"} started={started} />;
          }))}
        {!screenReady && <p>{phone.state === "error" ? shortMessage(status.description) : status.description}</p>}
        {stage === "failed" && failure?.retry === "user_action" && !noCodespace && <p>Emuly does not retry this automatically.</p>}
        <Suspense fallback={null}>{sync.then(error => error && <SyncNotice error={error} />)}</Suspense>
        {/* The one action that fits the state, next to the state it fixes. */}
        <div className={screenReady ? s.liveStageFooter : s.stageActions}>
        {androidBootFailed(phone) && <RetryBoot id={phone.id} />}
        {screenReady && <Pill kind={status.kind}>{status.label}</Pill>}
        {noCodespace
          ? phone.state === "error" && <Link className={`${s.btn} ${s.btnTiny} ${s.btnGhost}`} href={`/app/phones/${encodeURIComponent(phone.id)}?tab=danger`}>Delete this phone</Link>
          : <PhoneMutation id={phone.id} state={controlState(phone)} prominent={phone.state === "stopped"} />}
        </div>
      </section>
      <div>
        <Suspense fallback={null}>
          {speedNote?.then(show => show && (mood === "ready" || mood === "starting") && <SpeedNote key={phone.id} id={phone.id} name={phone.name} mood={mood} base={env.baseUrl.replace(/\/$/, "")} />)}
        </Suspense>
        {!ios && mood && <AgentTasks id={phone.id} name={phone.name} mood={mood} base={env.baseUrl.replace(/\/$/, "")} />}
        {storage && <StorageNotice state={storage} phoneId={phone.id} />}
        <Tabs apps={!ios} active={tab} phoneId={phone.id} />
        <section role="tabpanel" className={s.tabPanel} id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} tabIndex={0}>
        {tab === "danger" ? <DangerPanel phoneName={phone.id} /> : tab === "apps" ? <PhoneApps key={phone.id} id={phone.id} ready={screenReady} push={installPushOn(phone.runner_version, runnerEventsUrl(process.env.EMULY_BASE_URL))} /> :
          <Suspense fallback={<p role="status">Loading activity…</p>}>
            {history.then(rows => rows
              ? <PhoneLog key={phone.id} phoneId={phone.id} rows={rows.map(eventRow)} running={`Current status: ${status.title}`} />
              : <p role="status">The activity log did not load. Reload the page to try again.</p>)}
          </Suspense>}
        </section>
        <HostSpecs rows={[["Screen", devicePreset(phone.device_preset)?.short ?? "Generic"], ...(ios ? [] : [["Android", `Android ${phone.android_version ?? DEFAULT_ANDROID_VERSION}`] as [string, string]]), ["System", ios ? "iOS 26.5" : phone.play_store === 1 ? "Google Play" : "Full access"], ...hostRows, ["Idle stop", idleLabel(phone.idle_timeout_min)]]} warn={storage ? ["Disk"] : []} />
        <Suspense fallback={<p role="status">Loading links…</p>}>
          {/* With no stored links, the panel asks the runner once. */}
          {links.then(stored => <PhoneLinks id={phone.id} running={phone.state === "running"} push={linksPush} stored={stored ?? null} />)}
        </Suspense>
        <p className={s.fineprint}><a href="https://docs.github.com/en/codespaces/setting-your-user-preferences/setting-your-timeout-period-for-github-codespaces" target="_blank" rel="noreferrer">GitHub timeout settings</a></p>
      </div>
    </main>
  </>;
}
