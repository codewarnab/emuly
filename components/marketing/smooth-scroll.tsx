"use client";
import { useEffect } from "react";

/** Smooth wheel scroll for the page it is on. Loads after first paint, so it adds nothing to the
    first load. Lenis itself follows the reduced-motion setting. */
export function SmoothScroll() {
  useEffect(() => {
    let lenis: { destroy(): void } | undefined;
    let left = false;
    void import("lenis").then(({ default: Lenis }) => {
      if (left) return;
      // Dialogs and lists inside the page keep their own native scroll.
      lenis = new Lenis({ autoRaf: true, allowNestedScroll: true, prevent: node => node.closest("dialog, [role=dialog]") !== null });
    }).catch(() => {}); // Without the library, the page keeps native scroll.
    return () => { left = true; lenis?.destroy(); };
  }, []);
  return null;
}
