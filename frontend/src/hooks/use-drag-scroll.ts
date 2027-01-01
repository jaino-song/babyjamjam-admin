"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";

/** Movement below this is still a click, so cards inside the row keep working. */
const DRAG_THRESHOLD_PX = 5;

/**
 * Lets a mouse drag an overflowing row sideways. Touch and trackpads already scroll natively, and a
 * mouse without horizontal scrolling would otherwise have no way to reach the hidden items.
 */
export function useDragScroll<T extends HTMLElement>(): {
  ref: RefObject<T | null>;
  onPointerDown: (event: React.PointerEvent<T>) => void;
} {
  const ref = useRef<T | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => () => stopRef.current?.(), []);

  const onPointerDown = useCallback((event: React.PointerEvent<T>) => {
    const row = ref.current;
    // A portaled child (the jobs list) bubbles through React but is not inside the row.
    if (!row || event.pointerType !== "mouse" || event.button !== 0 || !row.contains(event.target as Node)) return;
    if (row.scrollWidth <= row.clientWidth) return;

    stopRef.current?.();
    const startX = event.clientX;
    const startLeft = row.scrollLeft;
    let dragged = false;

    const suppressClick = (click: MouseEvent) => {
      click.preventDefault();
      click.stopPropagation();
    };
    const move = (moveEvent: PointerEvent) => {
      const distance = moveEvent.clientX - startX;
      if (!dragged && Math.abs(distance) < DRAG_THRESHOLD_PX) return;
      dragged = true;
      moveEvent.preventDefault();
      row.style.userSelect = "none";
      row.scrollLeft = startLeft - distance;
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", stop);
      row.style.userSelect = "";
      stopRef.current = null;
    };
    const end = () => {
      stop();
      if (!dragged) return;
      // The click that follows a drag must not open the card under the pointer.
      window.addEventListener("click", suppressClick, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", suppressClick, { capture: true }), 0);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", stop);
    stopRef.current = stop;
  }, []);

  return { ref, onPointerDown };
}
