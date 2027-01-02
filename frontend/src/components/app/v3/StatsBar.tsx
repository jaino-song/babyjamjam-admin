"use client";

import React from "react";
import {
  DocumentJobsStatMini,
  DocumentJobsSummaryAlert,
  useDocumentJobsStatVisible,
  type DocumentJobsStatMode,
} from "@/components/app/contracts/DocumentJobsStatMini";
import { useDragScroll } from "@/hooks/use-drag-scroll";
import { useScrollEdges } from "@/hooks/use-scroll-edges";
import { cn } from "@/lib/utils";
import { StatMini, type StatMiniDensity } from "./StatMini";

export interface StatsBarItem {
  icon: React.ComponentType<{ className?: string }>;
  value: string | number;
  label: string;
  counter?: string;
  colorIndex?: number;
  isLoading?: boolean;
}

interface StatsBarProps {
  items: readonly StatsBarItem[];
  isLoading?: boolean;
  density?: StatMiniDensity;
  name: string;
  /**
   * Adds the app-wide "전자문서 처리중" card as the first slot. "always" keeps it at 0,
   * "whenActive" shows it while there are active jobs, unresolved failures, or an open jobs list.
   */
  showDocumentJobs?: DocumentJobsStatMode;
  trailing?: React.ReactNode;
  /** "wrap" moves extra cards to a new line; "scroll" keeps one line that slides sideways. */
  overflow?: "wrap" | "scroll";
}

const EDGE_BLUR =
  "pointer-events-none absolute inset-y-0 w-[calc(56px*var(--glint-ui-scale,1))] backdrop-blur-[3px] transition-opacity duration-200 motion-reduce:transition-none";

/** One sideways-sliding line of cards. An end that hides more cards is blurred and faded. */
function StatsBarScrollRow({ name, children }: { name: string; children: React.ReactNode }) {
  const { ref, onPointerDown } = useDragScroll<HTMLDivElement>();
  const edges = useScrollEdges(ref);

  return (
    // The row's padding, cancelled by this margin, leaves room for the card shadows that a scroll box would cut off.
    <div className="relative -mx-[calc(16px*var(--glint-ui-scale,1))] -my-[calc(24px*var(--glint-ui-scale,1))]">
      <div
        ref={ref}
        onPointerDown={onPointerDown}
        data-component={`${name}_stats_scroll`}
        data-slot="stats-bar-scroll"
        data-more-start={edges.start}
        data-more-end={edges.end}
        className={cn(
          "flex gap-[calc(16px*var(--glint-ui-scale,1))] overflow-x-auto overflow-y-hidden overscroll-x-contain scroll-px-[calc(56px*var(--glint-ui-scale,1))] px-[calc(16px*var(--glint-ui-scale,1))] py-[calc(24px*var(--glint-ui-scale,1))] scrollbar-hide [&>*]:shrink-0",
          edges.start && "mask-l-from-[calc(100%-56px*var(--glint-ui-scale,1))]",
          edges.end && "mask-r-from-[calc(100%-56px*var(--glint-ui-scale,1))]",
        )}
      >
        {children}
      </div>
      <div aria-hidden="true" className={cn(EDGE_BLUR, "left-0 mask-r-from-0%", edges.start ? "opacity-100" : "opacity-0")} />
      <div aria-hidden="true" className={cn(EDGE_BLUR, "right-0 mask-l-from-0%", edges.end ? "opacity-100" : "opacity-0")} />
    </div>
  );
}

export function StatsBar({
  items,
  isLoading = false,
  density = "default",
  name,
  showDocumentJobs,
  trailing,
  overflow = "wrap",
}: StatsBarProps) {
  const documentJobsVisible = useDocumentJobsStatVisible(showDocumentJobs);

  // No items and no jobs card would leave an empty flex row (and its gap) on the page.
  if (items.length === 0 && !documentJobsVisible) return null;

  const isScroll = overflow === "scroll";
  const cards = (
    <>
      {showDocumentJobs ? (
        <DocumentJobsStatMini mode={showDocumentJobs} density={density} name={name} hideSummaryAlert={isScroll} />
      ) : null}
      {items.map((item, idx) => (
        <StatMini
          key={item.label}
          data-component={`${name}_stats_item-${idx}`}
          icon={item.icon}
          value={item.value}
          label={item.label}
          counter={item.counter}
          colorIndex={item.colorIndex ?? idx}
          isLoading={item.isLoading ?? isLoading}
          density={density}
        />
      ))}
      {trailing}
    </>
  );

  if (isScroll) {
    return (
      <div data-component={`${name}_stats`} data-slot="stats-bar" data-source-component="StatsBar" className="flex min-w-0 shrink-0 flex-col gap-[calc(16px*var(--glint-ui-scale,1))]">
        <StatsBarScrollRow name={name}>{cards}</StatsBarScrollRow>
        {showDocumentJobs ? <DocumentJobsSummaryAlert mode={showDocumentJobs} name={name} /> : null}
      </div>
    );
  }

  return (
    <div data-component={`${name}_stats`} data-slot="stats-bar" data-source-component="StatsBar" className="flex flex-wrap gap-[calc(16px*var(--glint-ui-scale,1))]">
      {cards}
    </div>
  );
}
