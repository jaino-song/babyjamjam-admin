"use client";

import React from "react";

import { cn } from "@/lib/utils";

const FOCUS_CLASS_NAME =
  "focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-v3-primary";

interface ScrollFocusBoxProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, "role" | "tabIndex"> {
  /** Accessible name of the scrolling box once it is a keyboard stop. */
  label: string;
  /** When false the box is never a tab stop (e.g. while its content is a pending placeholder). */
  focusable?: boolean;
  /**
   * A pending placeholder keeps its overflow styles, but browsers (Chrome 132+) add a text-only
   * scroller to the Tab order on their own. Set `tabIndex=-1` so it is explicitly not a Tab stop.
   * Only has an effect while the box is not `focusable`.
   */
  pending?: boolean;
}

/**
 * A horizontally scrolling box that is a keyboard stop only while its content overflows, so arrow
 * keys can reveal the clipped part. A box that fits (or is not `focusable`) stays out of the tab
 * order. The focus ring is drawn inside the box, so it never changes the box's geometry.
 */
export const ScrollFocusBox = React.forwardRef<HTMLSpanElement, ScrollFocusBoxProps>(function ScrollFocusBox(
  { label, focusable = true, pending = false, className, children, ...rest },
  forwardedRef,
) {
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const [scrolls, setScrolls] = React.useState(false);

  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!focusable || !element) return setScrolls(false);
    const measure = () => setScrolls(element.scrollWidth > element.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of Array.from(element.children)) observer.observe(child);
    return () => observer.disconnect();
    // Re-measure when the content changes; a resize of the box or its children is observed.
  }, [focusable, label, children]);

  const setRef = (node: HTMLSpanElement | null) => {
    ref.current = node;
    if (typeof forwardedRef === "function") forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  };

  return (
    <span
      {...rest}
      ref={setRef}
      className={cn(className, focusable && scrolls && FOCUS_CLASS_NAME)}
      {...(focusable && scrolls
        ? { role: "group", tabIndex: 0, "aria-label": label }
        : pending && !focusable ? { tabIndex: -1 } : {})}
    >
      {children}
    </span>
  );
});
