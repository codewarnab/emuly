export const retryDelays = [1000, 2000, 5000];
export function videoPacket(bytes: ArrayBuffer) {
  if (bytes.byteLength <= 17 || bytes.byteLength > 8 * 1024 * 1024 + 17) throw new Error("Invalid video packet");
  const view = new DataView(bytes);
  // Flags: KEY = 1, CONFIG = 2, AUDIO = 4 (an Opus packet; sent only when the page asks with ?audio=1).
  if (view.getUint8(0) > 7) throw new Error("Invalid flags");
  const pts = Number(view.getBigUint64(1));
  if (!Number.isFinite(view.getFloat64(9)) || !Number.isSafeInteger(pts)) throw new Error("Invalid timestamp");
  return { key: !!(view.getUint8(0) & 1), config: !!(view.getUint8(0) & 2), audio: !!(view.getUint8(0) & 4), pts,
    sent: view.getFloat64(9), data: new Uint8Array(bytes, 17) };
}
export function avcCodec(data: Uint8Array) {
  for (let i = 0; i + 7 < data.length; i++) {
    const start = data[i] === 0 && data[i + 1] === 0 && (data[i + 2] === 1 ? i + 3 : data[i + 2] === 0 && data[i + 3] === 1 ? i + 4 : -1);
    if (start !== false && start !== -1 && (data[start] & 31) === 7) {
      return "avc1." + Array.from(data.subarray(start + 1, start + 4), n => n.toString(16).padStart(2, "0")).join("");
    }
  }
  throw new Error("Missing H.264 configuration");
}
export function screenPoint(x: number, y: number, rect: { left: number; top: number; width: number; height: number }, width: number, height: number) {
  return { x: Math.max(0, Math.min(width - 1, Math.floor((x - rect.left) / rect.width * width))),
    y: Math.max(0, Math.min(height - 1, Math.floor((y - rect.top) / rect.height * height))), width, height };
}

export const MAX_TOUCH_POINTERS = 10;

export type ScreenBounds = {
  rect: { left: number; top: number; width: number; height: number };
  width: number;
  height: number;
};

export type TouchMessage = {
  type: "touch";
  action: "down" | "move" | "up" | "cancel";
  pointer: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type TapMessage = { type: "tap"; x: number; y: number };

/**
 * Tracks browser pointer IDs to scrcpy touch IDs (0..9) and converts coordinates via `screenPoint`.
 * Used by `PhoneScreen` so multi-touch bookkeeping can be unit-tested without a browser or phone.
 */
export function createPointerTracker() {
  const pointers = new Map<number, number>();

  function freeId(): number | undefined {
    const used = new Set(pointers.values());
    for (let i = 0; i < MAX_TOUCH_POINTERS; i++) {
      if (!used.has(i)) return i;
    }
    return undefined;
  }

  function down(pointerId: number, clientX: number, clientY: number, bounds: ScreenBounds, active: boolean): TouchMessage | TapMessage | undefined {
    const point = screenPoint(clientX, clientY, bounds.rect, bounds.width, bounds.height);
    if (!active) return { type: "tap", x: point.x, y: point.y };
    const existing = pointers.get(pointerId);
    const pointer = existing ?? freeId();
    if (pointer === undefined) return undefined;
    pointers.set(pointerId, pointer);
    return { type: "touch", action: "down", pointer, ...point };
  }

  function move(pointerId: number, clientX: number, clientY: number, bounds: ScreenBounds | undefined): TouchMessage | undefined {
    const pointer = pointers.get(pointerId);
    if (pointer === undefined || !bounds) return undefined;
    return { type: "touch", action: "move", pointer, ...screenPoint(clientX, clientY, bounds.rect, bounds.width, bounds.height) };
  }

  function release(action: "up" | "cancel", pointerId: number, clientX: number, clientY: number, bounds: ScreenBounds | undefined): TouchMessage | undefined {
    const pointer = pointers.get(pointerId);
    pointers.delete(pointerId);
    if (pointer === undefined || !bounds) return undefined;
    return { type: "touch", action, pointer, ...screenPoint(clientX, clientY, bounds.rect, bounds.width, bounds.height) };
  }

  function tap(clientX: number, clientY: number, bounds: ScreenBounds, active: boolean): (TouchMessage | TapMessage)[] {
    const point = screenPoint(clientX, clientY, bounds.rect, bounds.width, bounds.height);
    if (!active) return [{ type: "tap", x: point.x, y: point.y }];
    const pointer = freeId();
    if (pointer === undefined) return [];
    return [
      { type: "touch", action: "down", pointer, ...point },
      { type: "touch", action: "up", pointer, ...point },
    ];
  }

  function cancelAll(width: number, height: number): TouchMessage[] {
    const messages = Array.from(pointers.values(), pointer => ({
      type: "touch" as const,
      action: "cancel" as const,
      pointer,
      x: 0,
      y: 0,
      width,
      height,
    }));
    pointers.clear();
    return messages;
  }

  return {
    down,
    move,
    up: (pointerId: number, clientX: number, clientY: number, bounds: ScreenBounds | undefined) => release("up", pointerId, clientX, clientY, bounds),
    cancel: (pointerId: number, clientX: number, clientY: number, bounds: ScreenBounds | undefined) => release("cancel", pointerId, clientX, clientY, bounds),
    tap,
    cancelAll,
    clear: () => { pointers.clear(); },
    size: () => pointers.size,
  };
}

export const phoneKeys = new Set(["Enter", "Backspace", "Delete", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"]);
