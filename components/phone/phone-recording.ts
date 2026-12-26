import { createMp4Muxer, HEAD_SIZE } from "../../phone/runner/mp4-mux.mjs";

// The Record button. The browser already receives the phone's H.264 packets for the live view.
// A recording keeps a copy of each packet as an MP4 sample (phone/runner/mp4-mux.mjs): no second
// encoder, no upload, and the same quality as the live view. The file stays on this computer.
// Packets are kept even when the live view skips old frames, so the file has every frame it received.
// Audio packets become a second track, also while the speaker is off.
// The phone sends its audio config (OpusHead) once, when the stream starts. A recording that starts
// later never sees it, so createRecorder keeps the last one and gives it to the muxer first.

export const RECORDING_MAX_BYTES = 512 * 1024 * 1024;
export const RECORDING_MAX_MS = 30 * 60_000;

type Packet = { audio?: boolean; config: boolean; key: boolean; pts: number; data: Uint8Array };

export function createBrowserRecording(now = Date.now, audioConfig: Packet | null = null) {
  const muxer = createMp4Muxer();
  if (audioConfig) muxer.add({ ...audioConfig, at: now() });
  const parts: Uint8Array[] = [new Uint8Array(HEAD_SIZE)];
  const startedAt = now();
  return {
    startedAt,
    /** Returns true when the recording reached a limit and must stop. */
    add(packet: Packet) {
      const sample = muxer.add({ ...packet, at: now() });
      if (sample) parts.push(sample);
      return muxer.bytes >= RECORDING_MAX_BYTES || now() - startedAt >= RECORDING_MAX_MS;
    },
    /** The MP4, or null when no frame arrived (for example, the screen never changed and no keyframe came). */
    finish(): Blob | null {
      if (!muxer.frames) return null;
      const result = muxer.finish(now());
      parts[0] = result.head;
      parts.push(result.tail);
      return new Blob(parts as BlobPart[], { type: "video/mp4" });
    },
  };
}

/**
 * The Record button's state for one viewer: sees every packet of the stream, remembers the codec
 * headers a later recording needs, and runs at most one recording. The caller only forwards packets,
 * so a new codec header (another audio codec, say) is handled here and nowhere else.
 */
export function createRecorder(now = Date.now) {
  let audioConfig: Packet | null = null;
  let current: ReturnType<typeof createBrowserRecording> | null = null;
  return {
    /** Every packet, as it arrives. True when the running recording reached a limit and must stop. */
    observe(packet: Packet) {
      if (packet.audio && packet.config) audioConfig = packet;
      return current?.add(packet) ?? false;
    },
    /**
     * A new socket is a new stream on the runner, which sends its own OpusHead. Forget the old one, so
     * a recording never starts with a header from another stream (for example, one with audio turned off).
     */
    streamStarted() { audioConfig = null; },
    /** Starts a new recording, dropping any unfinished one. Returns its start time. */
    start() { current = createBrowserRecording(now, audioConfig); return current.startedAt; },
    /** True while a recording runs. The live video then stays on its socket (see canMove). */
    active: () => current !== null,
    /** Ends the recording: the MP4, or null when none ran or no frame arrived. */
    finish(): Blob | null {
      const blob = current?.finish() ?? null;
      current = null;
      return blob;
    },
  };
}
