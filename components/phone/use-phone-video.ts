"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPhoneVideoConnection } from "./phone-video-connection";
import { createRecorder } from "./phone-recording";
import { audioSupported, createPhoneAudio } from "./phone-audio";

export function usePhoneVideo(id: string, live: boolean, quality: string, canvas: RefObject<HTMLCanvasElement | null>) {
  const connection = useRef<ReturnType<typeof createPhoneVideoConnection> | null>(null);
  const [supported, setSupported] = useState(false);
  const [active, setActive] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [painted, setPainted] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stats, setStats] = useState({ fps: 0, delay: 0 });
  const [saver, setSaver] = useState(false);
  const [capabilities, setCapabilities] = useState<string[]>([]);
  const [directBlocked, setDirectBlocked] = useState(false);
  const [clipboard, setClipboard] = useState<{ text: string; at: number } | null>(null);
  const lastFrameAt = useRef(0);
  const [recorder] = useState(createRecorder);
  const [recordingSince, setRecordingSince] = useState<number | null>(null);
  const [recordingFull, setRecordingFull] = useState(false);
  const reportFallback = useRef<(() => void) | undefined>(undefined);
  // The speaker. It starts off on every page load: a browser plays sound only after a click.
  const audio = useRef<ReturnType<typeof createPhoneAudio> | null>(null);
  const [soundOn, setSoundOn] = useState(false);
  const [canPlaySound, setCanPlaySound] = useState(false);
  useEffect(() => {
    setCanPlaySound(audioSupported());
    const player = createPhoneAudio();
    audio.current = player;
    return () => { player.stop(); audio.current = null; };
  }, [id]);
  useEffect(() => {
    setSupported("VideoDecoder" in window);
    if (!live) { setActive(false); setStopped(false); setStarting(false); return; }
    const session = createPhoneVideoConnection({
      id, quality: quality === "auto" && saver ? "saver" : quality,
      onState: state => { setStarting(false); if (state === "fallback") setSupported(false); setActive(state === "streaming"); setStopped(state === "stopped"); },
      onStats: setStats,
      onCapabilities: setCapabilities,
      onDirect: result => setDirectBlocked(result === "blocked"),
      onClipboard: setClipboard,
      onSaver: () => setSaver(true),
      onOpen: () => { recorder.streamStarted(); setStarting(true); },
      onPacket(packet) { if (recorder.observe(packet)) setRecordingFull(true); },
      onAudio(packet) { audio.current?.push(packet); },
      canMove: () => !recorder.active(),
      wantsSound: () => recorder.active() || (audio.current?.playing() ?? false),
      onFrame(frame) {
        const element = canvas.current;
        if (!element) return false;
        if (element.width !== frame.displayWidth || element.height !== frame.displayHeight) {
          element.width = frame.displayWidth; element.height = frame.displayHeight;
        }
        const drawing = element.getContext("2d");
        if (!drawing) return false;
        drawing.drawImage(frame, 0, 0);
        lastFrameAt.current = performance.now(); setPainted(true);
        return true;
      },
    });
    connection.current = session; reportFallback.current = session.reportFallback;
    return () => {
      recorder.streamStarted();
      session.dispose(); connection.current = null; reportFallback.current = undefined;
    };
  }, [id, live, quality, saver, canvas, recorder]);
  // The recording lives only in this page's memory. When the screen goes away (Stop, idle stop,
  // a move to another page), save what it has instead of dropping it with no message.
  useEffect(() => () => {
    const blob = recorder.finish();
    if (blob) downloadRecording(id, blob);
  }, [id, recorder]);
  // A closed tab runs no cleanup, so ask the browser to confirm while a recording runs.
  useEffect(() => {
    if (recordingSince === null) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [recordingSince]);
  function send(input: Record<string, unknown>) {
    return connection.current?.send(input) ?? false;
  }
  function startRecording() {
    setRecordingFull(false); setRecordingSince(recorder.start());
    connection.current?.soundChanged();
    // A static screen sends no frames, and the next keyframe can be seconds away. Ask for one now,
    // and wake the screen so the encoder sends it (see the wakeup note in scrcpy-hub.mjs).
    send({ type: "keyframe" });
    send({ type: "key", key: "wakeup" });
  }
  /** Ends the recording and returns the MP4, or null when no frame arrived. */
  function stopRecording() {
    const blob = recorder.finish();
    connection.current?.soundChanged();
    setRecordingSince(null); setRecordingFull(false);
    return blob;
  }
  /** Call from a click handler: browsers start sound only after a user gesture. */
  function toggleSound() {
    const player = audio.current;
    if (!player) return;
    if (soundOn) player.stop(); else player.start();
    setSoundOn(!soundOn);
    connection.current?.soundChanged();
  }
  return { supported, active, soundOn, canPlaySound, toggleSound, stopped, painted, starting, stats, send, lastFrameAt, reportFallback, capabilities, clipboard, directBlocked,
    recordingSince, recordingFull, startRecording, stopRecording,
    clearClipboard: () => setClipboard(null) };
}

/** Save a finished recording as an MP4 download on this computer. */
export function downloadRecording(id: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
  const link = document.createElement("a"); link.href = url; link.download = `${id}-${stamp}.mp4`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
