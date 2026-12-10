"use client";

import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { TimeAgo } from "@/components/ui/event-time";
import { APK_CHUNK_BYTES, APK_MAX_BYTES, installFinished, type AppInstall, type AppInstallStage, type InstalledApp } from "@/lib/phone/phone-apps-contract";
import { parseAppInventory, parseAppInstall, parseAppInstalls, parseAppOpened, parsePhoneError, parseRunnerUpdate, readPhoneResponse } from "@/lib/phone/phone-response";
import { backstopDue, installForPanel } from "@/lib/phone/install-view";
import s from "@/components/phone/phone-apps.module.css";

const stages: Record<AppInstallStage, string> = { uploading: "Uploading APK", downloading: "Downloading APK", validating: "Checking APK",
  installing: "Installing app", succeeded: "App installed", failed: "Installation failed", cancelled: "Installation cancelled",
  expired: "Installation expired", interrupted: "Installation needs verification" };
const size = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
/** First letter of the last package segment, for the app tile. */
/** A readable name from the package, such as "Firefox" for org.mozilla.firefox. */
const appName = (packageId: string) => { const last = packageId.split(".").filter(Boolean).pop() ?? packageId; return last.charAt(0).toUpperCase() + last.slice(1); };
/** A stable tile color for each package. */
const hue = (packageId: string) => [...packageId].reduce((sum, c) => sum + c.charCodeAt(0), 0) % 5;
const monogram = (packageId: string) => (packageId.split(".").filter(Boolean).pop() ?? packageId).charAt(0).toUpperCase();


/** The caller's signal plus a time limit. Not AbortSignal.any, which older Safari and Chrome lack. */
function withTimeout(signal: AbortSignal | null | undefined, ms: number): AbortSignal {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("The request timed out.", "TimeoutError")), ms);
  const stop = () => { clearTimeout(timer); controller.abort(signal?.reason); };
  if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
  controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  return controller.signal;
}

/** A direct chunk URL and ticket from the server (`direct` on an upload operation). */
type DirectChunks = { url: string; ticket: string; exp: number };
function parseDirect(value: unknown): DirectChunks | undefined {
  const direct = (value as { direct?: Partial<DirectChunks> } | null)?.direct;
  if (!direct || typeof direct.url !== "string" || !/^https:\/\/[a-z0-9-]+-8791\.app\.github\.dev$/.test(direct.url)
    || typeof direct.ticket !== "string" || !Number.isSafeInteger(direct.exp)) return undefined;
  return direct as DirectChunks;
}
/** After a failed direct chunk, this phone uses the Vercel path for 10 min, as the video does. */
const DIRECT_RETRY_MS = 600_000;
const directOffKey = (id: string) => `emuly:direct-upload-off:${id}`;
/**
 * True when the direct port answers within 5 s. A no-cors GET needs no preflight and no ticket:
 * any answer (the runner's 404) resolves it, and a blocked or held connection rejects or times out.
 */
async function reachable(url: string, signal: AbortSignal) {
  try { await fetch(`${url}/`, { mode: "no-cors", credentials: "omit", cache: "no-store", signal: withTimeout(signal, 5_000) }); return true; }
  catch { signal.throwIfAborted(); return false; }
}
function directOff(id: string) {
  try { return Number(sessionStorage.getItem(directOffKey(id)) ?? 0) > Date.now(); } catch { return false; }
}
function markDirectOff(id: string) {
  try { sessionStorage.setItem(directOffKey(id), String(Date.now() + DIRECT_RETRY_MS)); } catch {}
}

/** The install icon: an upload arrow into a tray. */
const heroIcon = <svg viewBox="0 0 24 24" fill="none"><path d="M12 15.5V5m0 0-4 4m4-4 4 4M5 15v2.5A2.5 2.5 0 0 0 7.5 20h9a2.5 2.5 0 0 0 2.5-2.5V15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;

export function PhoneApps({ id, ready, push }: { id: string; ready: boolean; push: boolean }) {
  const base = `/v1/phones/${encodeURIComponent(id)}`;
  const [apps, setApps] = useState<InstalledApp[] | null>(null);
  const [operation, setOperation] = useState<AppInstall | null>(null);
  const [error, setError] = useState("");
  const [inventoryError, setInventoryError] = useState("");
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState("");
  const [dragging, setDragging] = useState(false);
  const [opening, setOpening] = useState("");
  const [notice, setNotice] = useState("");
  const [needsUpdate, setNeedsUpdate] = useState(false);
  const [updating, setUpdating] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const transferRunning = useRef(false);
  const pending = useRef<{ key: string; file?: File; url?: string; id?: string } | null>(null);
  const alive = useRef(true);
  /** A finished operation the owner dismissed; status refreshes keep ignoring it. */
  const dismissed = useRef<string | null>(null);
  const active = operation !== null && !installFinished(operation.stage);
  /** The current operation for timers that must not restart on every stage change. */
  const operationRef = useRef<AppInstall | null>(null);
  operationRef.current = operation;

  const api = useCallback(async <T,>(path: string, parse: (value: unknown) => T, options: RequestInit = {}) => {
    const response = await fetch(`${base}/${path}`, { ...options, cache: "no-store", signal: withTimeout(options.signal, 95_000) });
    if (!response.ok) {
      const result = await readPhoneResponse(response, parsePhoneError);
      if (result.error === "runner_update_required") setNeedsUpdate(true);
      throw new Error(result.message);
    }
    return readPhoneResponse(response, parse);
  }, [base]);
  const json = (value: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });

  const refresh = useCallback(async () => {
    if (!ready) return;
    try {
      const result = await api("apps", parseAppInventory);
      if (alive.current) { setApps(result.apps); setInventoryError(""); }
    } catch (cause) { if (alive.current) setInventoryError(cause instanceof Error ? cause.message : "Could not load apps."); }
  }, [api, ready]);
  const refreshOperation = useCallback(async () => {
    if (!ready) return;
    try {
      const result = await api("app-installs", parseAppInstalls);
      const latest: AppInstall | null = result.operations[0] ?? null;
      if (alive.current && !transferRunning.current) {
        if (latest?.id === dismissed.current) setOperation(null);
        else setOperation(latest);
        setError("");
        if (latest && installFinished(latest.stage)) void refresh();
      }
    } catch (cause) { if (alive.current) setError(cause instanceof Error ? cause.message : "Status unavailable."); }
  }, [api, ready, refresh]);

  useEffect(() => {
    alive.current = true;
    void refresh(); void refreshOperation();
    return () => { alive.current = false; controller.current?.abort(); };
  }, [refresh, refreshOperation]);
  useEffect(() => {
    // The runner pushes install state through the dashboard stream (PhoneRefresh), so no own SSE here.
    if (!push || !ready) return;
    let lastUpdateAt = Date.now();
    let lastSeen = "";
    const onInstalls = (event: Event) => {
      const installs = (event as CustomEvent<Record<string, AppInstall>>).detail;
      const latest = installForPanel(installs ?? {}, id, dismissed.current);
      if (latest === undefined || !alive.current || transferRunning.current) return;
      // Each new stream connection repeats the stored install. Only a real change proves the push works.
      const seen = JSON.stringify(latest);
      if (seen !== lastSeen) { lastSeen = seen; lastUpdateAt = Date.now(); }
      setOperation(latest);
      setError("");
      if (latest && installFinished(latest.stage)) void refresh();
    };
    window.addEventListener("emuly:installs", onInstalls);
    // A lost push must not leave a stale stage: ask the server after each 60 s of silence. It repeats,
    // because a runner that died sends no more pushes, and one answer can still show an unfinished stage.
    const timer = setInterval(() => {
      if (!operationRef.current || document.visibilityState !== "visible" || transferRunning.current) return;
      if (!backstopDue(lastUpdateAt, Date.now(), operationRef.current.stage)) return;
      lastUpdateAt = Date.now();
      void refreshOperation();
    }, 15_000);
    return () => { clearInterval(timer); window.removeEventListener("emuly:installs", onInstalls); };
  }, [push, ready, id, refresh, refreshOperation]);
  useEffect(() => {
    if (push || !active || !ready) return;
    let polling = false;
    let stream: EventSource | undefined;
    let healthy = false;
    const connect = () => {
      stream?.close();
      healthy = false;
      if (document.hidden) return;
      stream = new EventSource(`${base}/app-events`);
      stream.onmessage = event => {
        try {
          const latest = parseAppInstalls(JSON.parse(event.data)).operations[0] ?? null;
          healthy = true;
          if (alive.current && !transferRunning.current) {
            if (latest?.id === dismissed.current) setOperation(null);
            else setOperation(latest);
            setError("");
            if (latest && installFinished(latest.stage)) void refresh();
          }
        } catch { healthy = false; }
      };
      stream.onerror = () => { healthy = false; };
    };
    connect();
    document.addEventListener("visibilitychange", connect);
    const timer = setInterval(() => {
      if (healthy || document.visibilityState !== "visible" || transferRunning.current || polling) return;
      polling = true;
      void refreshOperation().finally(() => { polling = false; });
    }, 1500);
    return () => { clearInterval(timer); stream?.close(); document.removeEventListener("visibilitychange", connect); };
  }, [push, active, ready, base, refresh, refreshOperation]);

  /** Asks the server for a new chunk ticket. Undefined means: use the Vercel path. */
  async function renewDirect(operationId: string, signal: AbortSignal) {
    try {
      const response = await fetch(`${base}/app-installs/${operationId}?direct=1`, { cache: "no-store", signal: withTimeout(signal, 20_000) });
      return response.ok ? parseDirect(await response.json()) : undefined;
    } catch { signal.throwIfAborted(); return undefined; }
  }
  /** One chunk straight to the codespace. Returns the new state, or undefined when the chunk must go through Vercel. */
  async function directChunk(ticket: DirectChunks, operationId: string, bytes: ArrayBuffer, offset: number, digest: string, signal: AbortSignal) {
    try {
      const response = await fetch(`${ticket.url}/app-installs/${operationId}/content`, { method: "PUT", body: bytes, mode: "cors", credentials: "omit",
        cache: "no-store", signal: withTimeout(signal, 60_000),
        headers: { authorization: `Emuly-Chunk ${ticket.ticket}`, "content-type": "application/octet-stream", "x-upload-offset": String(offset), "x-chunk-sha256": digest } });
      if (response.status === 401) return "renew" as const;
      return response.ok ? parseAppInstall(await response.json()) : undefined;
    } catch { signal.throwIfAborted(); return undefined; }
  }
  async function upload(file: File, initial: AppInstall, signal: AbortSignal, firstTicket?: DirectChunks) {
    let current = initial;
    let ticket = directOff(id) ? undefined : firstTicket;
    let renewed = false;
    // Some networks (for example Jio) block app.github.dev by holding the connection open, not by refusing it.
    // A 5 s reach check finds that fast. A chunk time limit cannot, because a slow uplink needs long chunks.
    if (ticket && !await reachable(ticket.url, signal)) { ticket = undefined; markDirectOff(id); }
    while (current.stage === "uploading" && current.bytesReceived < file.size) {
      const offset = current.bytesReceived;
      const bytes = await file.slice(offset, offset + APK_CHUNK_BYTES).arrayBuffer();
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
      let acknowledged = false;
      // Direct first. Any failure sends this chunk, and the rest, through Vercel without a message.
      if (ticket && ticket.exp - Date.now() < 15_000) ticket = renewed ? undefined : (renewed = true, await renewDirect(current.id, signal));
      if (ticket) {
        let result = await directChunk(ticket, current.id, bytes, offset, digest, signal);
        if (result === "renew" && !renewed) {
          renewed = true;
          ticket = await renewDirect(current.id, signal);
          result = ticket ? await directChunk(ticket, current.id, bytes, offset, digest, signal) : undefined;
        }
        if (result && result !== "renew") { current = result; acknowledged = true; }
        else { ticket = undefined; markDirectOff(id); }
      }
      for (let attempt = 0; attempt < 3 && !acknowledged; attempt++) {
        try {
          current = await api(`app-installs/${current.id}/content`, parseAppInstall, { method: "PUT", body: bytes, signal,
            headers: { "content-type": "application/octet-stream", "x-upload-offset": String(offset), "x-chunk-sha256": digest } });
          acknowledged = true;
        } catch (cause) {
          signal.throwIfAborted();
          // A missing acknowledgement does not prove the write failed.
          current = await api(`app-installs/${current.id}`, parseAppInstall, { signal });
          if (current.bytesReceived === offset + bytes.byteLength || current.stage !== "uploading") acknowledged = true;
          else if (attempt === 2) throw cause;
        }
      }
      if (alive.current) setOperation(current);
    }
    if (current.stage === "uploading") current = await api(`app-installs/${current.id}/complete`, parseAppInstall, { method: "POST", signal });
    if (alive.current) setOperation(current);
  }
  async function install(file?: File, retry = false) {
    if (!ready || busy) return;
    setError(""); setNotice("");
    if (!retry) {
      if (active) { setError("An installation is already active. Refresh its status first."); return; }
      if (file && (!/\.apk$/i.test(file.name) || file.size < 1 || file.size > APK_MAX_BYTES)) {
        setError("Choose one standalone .apk file up to 1 GB."); return;
      }
      pending.current = file ? { key: crypto.randomUUID(), file } : { key: crypto.randomUUID(), url: url.trim() };
    }
    const request = pending.current;
    if (!request) return;
    setBusy(true); transferRunning.current = true;
    const abort = new AbortController(); controller.current = abort;
    try {
      let result: AppInstall;
      let ticket: DirectChunks | undefined;
      const withDirect = (value: unknown) => { ticket = parseDirect(value); return parseAppInstall(value); };
      if (request.id) result = await api(`app-installs/${request.id}${request.file && !directOff(id) ? "?direct=1" : ""}`, withDirect, { signal: abort.signal });
      else {
        result = await api("app-installs", withDirect, { ...json(request.file ? { source: "upload", key: request.key, filename: request.file.name, totalBytes: request.file.size }
          : { source: "url", key: request.key, url: request.url }), signal: abort.signal });
        request.id = result.id;
      }
      if (alive.current) setOperation(result);
      if (request.file && result.stage === "uploading") await upload(request.file, result, abort.signal, ticket);
      if (!request.file && alive.current) setUrl("");
    } catch (cause) {
      if (alive.current && !abort.signal.aborted) setError(cause instanceof Error ? cause.message : "Connection unavailable. Refresh status.");
    } finally {
      transferRunning.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function cancel() {
    if (!operation) return;
    controller.current?.abort();
    try {
      const result = await api(`app-installs/${operation.id}/cancel`, parseAppInstall, { method: "POST" });
      setOperation(result); setError(""); pending.current = null;
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not cancel. Refresh status."); }
  }
  /** Hides a finished operation locally; the runner keeps its record. */
  function dismiss() {
    if (!operation || active) return;
    dismissed.current = operation.id;
    setOperation(null); setError(""); setNotice("");
  }
  async function openApp(packageId: string) {
    setOpening(packageId); setNotice("");
    try { await api("apps/open", parseAppOpened, json({ packageId })); setNotice(`Opened ${packageId}.`); }
    catch (cause) { setNotice(cause instanceof Error ? cause.message : "Could not open app."); }
    finally { setOpening(""); }
  }
  async function updateRunner() {
    setUpdating(true); setError("");
    try {
      const result = await api("apps/update", parseRunnerUpdate, { method: "POST" });
      if (result.status === "ready") { setNeedsUpdate(false); setNotice("App installation is ready."); void refresh(); void refreshOperation(); }
      else setNotice("Updating phone support. Select Check update again in a few seconds. The live screen may reconnect.");
    } catch { setError("Phone update status is unavailable. Check the update again."); }
    finally { setUpdating(false); }
  }
  const blocked = !ready || busy || active || needsUpdate;
  /** Why the controls are inert; shown as a tooltip on the blocked areas. */
  const blockedReason = !ready ? "Start the phone first to install apps."
    : needsUpdate ? "Update the phone before installing apps."
    : "Wait for the current installation to finish.";
  /** When a finished operation ended, so a restored record does not read as a new failure. */
  const endedAt = operation && !active ? operation.updatedAt ?? operation.createdAt : undefined;
  // The pieces of the panel.
  const onDrop = (event: DragEvent) => {
    event.preventDefault(); setDragging(false);
    if (blocked) return;
    if (event.dataTransfer.files.length !== 1) { setError("Drop one APK at a time."); return; }
    void install(event.dataTransfer.files[0]);
  };
  const dropHandlers = {
    onDragOver: (event: DragEvent) => { event.preventDefault(); if (!blocked) setDragging(true); },
    onDragLeave: () => setDragging(false), onDrop,
  };
  const fileInput = <input ref={input} className={s.file} type="file" accept=".apk,application/vnd.android.package-archive" disabled={blocked}
    aria-label="Choose an APK" onChange={event => {
      const file = event.target.files?.[0]; event.target.value = "";
      if (file) void install(file);
    }} />;
  const linkIcon = <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </svg>;
  const powerIcon = <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3v8" /><path d="M6.4 6.6a8 8 0 1 0 11.2 0" />
  </svg>;
  const gridIcon = <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.8" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.8" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.8" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.8" />
  </svg>;

  const updateBox = needsUpdate && <div className={s.update}>
    <p>Update this phone to enable app installation. The live screen may reconnect.</p>
    <Button type="button" tiny disabled={updating || !ready} onClick={() => { void updateRunner(); }}>{updating ? "Checking update…" : "Check update"}</Button>
  </div>;
  const errorBox = error && <div className={s.alert} role="alert">
    <p>{error}</p>
    {pending.current && <Button type="button" tiny variant="ghost" disabled={!ready || busy} onClick={() => { void install(undefined, true); }}>Retry connection</Button>}
  </div>;
  const urlForm = <form className={s.url} onSubmit={(event: FormEvent) => { event.preventDefault(); void install(); }}>
    <div className={`${s.group} ${blocked ? s.blocked : ""}`} title={blocked ? blockedReason : undefined}>
      <span className={s.groupIcon}>{linkIcon}</span>
      <input id={`apk-url-${id}`} type="url" value={url} required maxLength={4096} disabled={blocked} aria-label="APK link"
        placeholder="Paste a direct .apk link" autoComplete="off" spellCheck={false} onChange={event => setUrl(event.target.value)} />
      <button type="submit" className={s.groupBtn} disabled={blocked || !url.trim()}>Install</button>
    </div>
  </form>;
  const operationCard = operation && <article className={s.opCard} aria-label="Installation progress">
    <div className={s.opHead}>
      {active ? <span className={s.pulse} aria-hidden="true" /> : <span className={s.opDot} data-stage={operation.stage} aria-hidden="true" />}
      <p role="status"><strong>{stages[operation.stage] ?? "Checking status"}</strong></p>
      {endedAt && <small className={s.opTime}><TimeAgo at={endedAt} /></small>}
    </div>
    <p className={s.filename}>{operation.filename}</p>
    {["uploading", "downloading"].includes(operation.stage) && <>
      <progress aria-label={stages[operation.stage]} value={operation.totalBytes ? operation.bytesReceived : undefined} max={operation.totalBytes ?? undefined} />
      <small>{size(operation.bytesReceived)}{operation.totalBytes ? ` of ${size(operation.totalBytes)}` : " received"}</small>
    </>}
    {["validating", "installing"].includes(operation.stage) && <progress aria-label={stages[operation.stage]} />}
    {operation.stage === "installing" && <small>You can leave this tab. Installation will continue.</small>}
    {operation.stage === "uploading" && !busy && !pending.current && <p>This upload stopped when you left the page. Cancel it, then select the APK again.</p>}
    {operation.message && <p>{operation.message}</p>}
    <div className={s.opActions}>
      {operation.canCancel && <Button type="button" tiny variant="ghost" onClick={() => { void cancel(); }}>Cancel</Button>}
      {active && <Button type="button" tiny variant="ghost" disabled={!ready || busy} onClick={() => { void refreshOperation(); }}>Refresh status</Button>}
      {!active && <Button type="button" tiny variant="ghost" onClick={dismiss}>Dismiss</Button>}
    </div>
  </article>;
  const offState = <div className={s.offState} role="status">
    <span className={s.offIcon}>{powerIcon}</span>
    <div>
      <p className={s.offTitle}>Phone is off</p>
      <small>Start the phone to install apps and see the ones on it.</small>
    </div>
  </div>;
  const appsBody = <>
    {inventoryError && <div className={s.alert} role="alert"><p>{inventoryError}</p></div>}
    {!inventoryError && apps === null && <ul className={s.list} aria-hidden="true">{[0, 1, 2].map(n => <li key={n} className={s.skel}><span className={s.appIcon} /><span className={s.skelLine} /></li>)}</ul>}
    {!inventoryError && apps?.length === 0 && <div className={s.emptyState}>
      <span className={s.emptyIcon}>{gridIcon}</span>
      <p>No apps yet</p>
      <small>Apps you install appear here.</small>
    </div>}
    {apps && apps.length > 0 && <ul className={s.list}>{apps.map(app => <li key={app.packageId}>
      {/* A monogram, not the real icon: the runner does not send icons (adaptive icons need an on-device renderer). */}
      <span className={s.appIcon} aria-hidden="true" data-hue={hue(app.packageId)}>{monogram(app.packageId)}</span>
      <p className={s.appMeta} title={`${app.packageId} · version ${app.versionCode ?? "unknown"}`}>
        <strong>{appName(app.packageId)}</strong>
        <span>{app.packageId}</span>
      </p>
      <div className={s.appAction}>
      {app.launchable
        ? <button type="button" className={s.openBtn} disabled={!ready || !!opening} onClick={() => { void openApp(app.packageId); }}>{opening === app.packageId ? "Opening…" : "Open"}</button>
        : <span className={s.chip} title="This app has no launcher icon">Background</span>}
      </div>
    </li>)}</ul>}
    {notice && <p className={s.status} role="status">{notice}</p>}
  </>;
  const refreshBtn = ready && <button type="button" className={s.iconBtn} title="Refresh apps" aria-label="Refresh apps" onClick={() => { void refresh(); void refreshOperation(); }}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>
  </button>;
  const count = apps && apps.length > 0 ? <span className={s.count}>{apps.length}</span> : null;

  return <section className={s.panel} aria-label="Apps">
    {!ready ? <div className={s.sheet}>{offState}</div> : <>
      {updateBox}
      <div className={`${s.hero} ${dragging ? s.dragging : ""} ${blocked ? s.off : ""}`} title={blocked ? blockedReason : undefined} {...dropHandlers}>
        <span className={s.heroIcon} aria-hidden="true">{heroIcon}</span>
        <p className={s.heroTitle}>Install an app</p>
        <small>Drop an APK here, up to 1 GB</small>
        <Button type="button" tiny disabled={blocked} onClick={() => input.current?.click()}>Choose APK</Button>
        {fileInput}
        <div className={s.or}><span>or</span></div>
        {urlForm}
      </div>
      {errorBox}
      {operationCard}
      <div className={s.appsCard}>
        <div className={s.sectionHead}><h2>Installed apps {count}</h2>{refreshBtn}</div>
        {appsBody}
      </div>
    </>}
  </section>;
}
