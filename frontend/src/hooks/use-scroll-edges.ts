"use client";

import { useEffect, useState, type RefObject } from "react";

/** Fractional scroll positions can stop just short of the real end. */
const EDGE_TOLERANCE_PX = 1;

/** Tells which horizontal ends of a scroll box still hide content. */
export function useScrollEdges(ref: RefObject<HTMLElement | null>): { start: boolean; end: boolean } {
  const [edges, setEdges] = useState({ start: false, end: false });

  useEffect(() => {
    const row = ref.current;
    if (!row) return undefined;

    const measure = () => {
      const start = row.scrollLeft > EDGE_TOLERANCE_PX;
      const end = row.scrollWidth - row.clientWidth - row.scrollLeft > EDGE_TOLERANCE_PX;
      setEdges((current) => (current.start === start && current.end === end ? current : { start, end }));
    };

    // Resizing the row, or a card inside it, moves the ends without a scroll event.
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    const observeAll = () => {
      resize?.disconnect();
      resize?.observe(row);
      for (const child of Array.from(row.children)) resize?.observe(child);
      measure();
    };
    const children = new MutationObserver(observeAll);

    observeAll();
    children.observe(row, { childList: true });
    row.addEventListener("scroll", measure, { passive: true });
    return () => {
      resize?.disconnect();
      children.disconnect();
      row.removeEventListener("scroll", measure);
    };
  }, [ref]);

  return edges;
}
