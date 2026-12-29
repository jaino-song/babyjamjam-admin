"use client";

import React, { useEffect, useRef, useState } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useInfoCardDataComponent } from "./InfoCardDataComponentContext";
import { ScrollFocusBox } from "./ScrollFocusBox";

const SOURCE_COMPONENT = "InfoRow";

// Explicit line boxes: a loaded value and its skeleton occupy the same height, so a row never
// moves when the value arrives. The text, the skeleton slot and any wrapped line share one box.
// The value box has the same fixed height (`lines` line boxes) in both states; a value taller than
// that scrolls inside the box instead of growing the row.
const FIXED_LINE_BOX = {
  default: {
    line: "leading-[calc(20px*var(--glint-ui-scale,1))]",
    slot: "h-[calc(20px*var(--glint-ui-scale,1))]",
    bar: "h-[calc(14px*var(--glint-ui-scale,1))]",
    box: {
      1: "h-[calc(20px*var(--glint-ui-scale,1))]",
      2: "h-[calc(40px*var(--glint-ui-scale,1))]",
      3: "h-[calc(60px*var(--glint-ui-scale,1))]",
    },
  },
  compact: {
    line: "leading-[calc(16px*var(--glint-ui-scale,1))]",
    slot: "h-[calc(16px*var(--glint-ui-scale,1))]",
    bar: "h-[calc(12px*var(--glint-ui-scale,1))]",
    box: {
      1: "h-[calc(16px*var(--glint-ui-scale,1))]",
      2: "h-[calc(32px*var(--glint-ui-scale,1))]",
      3: "h-[calc(48px*var(--glint-ui-scale,1))]",
    },
  },
} as const;

interface InfoRowProps {
  label: string;
  value: React.ReactNode;
  size?: "default" | "compact";
  /**
   * "fixed" gives the value a box of exactly `lines` explicit line boxes, loaded or loading, so the
   * row height never depends on the value. A longer value wraps and scrolls inside that box (the
   * box takes keyboard focus while it overflows). Default keeps the natural line box.
   */
  lineBox?: "natural" | "fixed";
  /** Visible lines of a fixed value box. Only used with `lineBox="fixed"` or `loading`. */
  lines?: 1 | 2 | 3;
  /** Replace the value with a one-line skeleton that fills exactly one fixed line box. */
  loading?: boolean;
  /** Width classes for the loading skeleton bar. */
  skeletonClassName?: string;
  className?: string;
  /** Opt-in: classes for the label box (a frame that reserves its label width). */
  labelClassName?: string;
  /** Opt-in: inline style for the label box (e.g. a reserved `width` in `em`). */
  labelStyle?: React.CSSProperties;
  /** Opt-in: a label box that scrolls sideways becomes a keyboard stop while its text overflows. */
  labelScrollFocusable?: boolean;
  /** Opt-in: a pending label box stays out of the Tab order (`tabIndex=-1`) even if it overflows. */
  labelScrollPending?: boolean;
  "data-component"?: string;
}

export function InfoRow({
  label,
  value,
  size = "default",
  lineBox = "natural",
  lines = 1,
  loading = false,
  skeletonClassName,
  className,
  labelClassName,
  labelStyle,
  labelScrollFocusable = false,
  labelScrollPending = false,
  "data-component": explicitDataComponent,
}: InfoRowProps) {
  const fixed = lineBox === "fixed" || loading ? FIXED_LINE_BOX[size] : null;
  const ownerDataComponent = useInfoCardDataComponent();
  const dataComponent =
    explicitDataComponent ?? (ownerDataComponent ? `${ownerDataComponent}_row` : undefined);
  const sub = (suffix: string) => (dataComponent ? `${dataComponent}_${suffix}` : undefined);
  const valueDataComponent = sub("value");

  const valueRef = useRef<HTMLSpanElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const node = valueRef.current;
    if (!node || !fixed || loading) return;
    const measure = () => setOverflowing(node.scrollHeight > node.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [fixed, loading, value, size, lines]);
  const scrollable = overflowing && !!fixed && !loading;

  return (
    <div
      data-component={dataComponent}
      data-source-component={SOURCE_COMPONENT}
      className={cn("flex items-start gap-[calc(16px*var(--glint-ui-scale,1))] border-b border-v3-border py-[calc(10px*var(--glint-ui-scale,1))] last:border-b-0", className)}
    >
      <ScrollFocusBox label={label} focusable={labelScrollFocusable} pending={labelScrollPending} data-component={sub("label")} style={labelStyle} className={cn(
        "shrink-0 text-v3-text-muted",
        size === "compact"
          ? "text-[calc(12px*var(--glint-ui-scale,1))]"
          : "text-[calc(14px*var(--glint-ui-scale,1))]",
        labelClassName,
      )}>{label}</ScrollFocusBox>
      <span
        ref={valueRef}
        data-component={valueDataComponent}
        {...(scrollable ? { tabIndex: 0, role: "group", "aria-label": label } : {})}
        className={cn(
        "ml-auto min-w-0 flex-1 text-right font-semibold text-v3-dark",
        size === "compact"
          ? "text-[calc(12px*var(--glint-ui-scale,1))]"
          : "text-[calc(14px*var(--glint-ui-scale,1))]",
        fixed && [
          fixed.line,
          fixed.box[lines],
          "overflow-y-auto overflow-x-hidden [overflow-wrap:anywhere]",
          scrollable && "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-v3-primary",
        ],
      )}>
        {loading && fixed ? (
          <span
            data-component={valueDataComponent ? `${valueDataComponent}_skeleton` : undefined}
            className={cn("flex w-full items-center justify-end", fixed.slot)}
          >
            <Skeleton
              as="span"
              className={cn("block rounded-full bg-v3-border/70", fixed.bar, skeletonClassName)}
            />
          </span>
        ) : value}
      </span>
    </div>
  );
}
