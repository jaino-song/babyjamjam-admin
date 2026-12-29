import type { ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { StatsMetricFailure } from "./StatsMetricFailure";

interface StatsChartBodyProps {
  /** Full base of the caller, e.g. `desktop_stats-inquiries_page_daily_card_body`. */
  dataComponent: string;
  status: "loading" | "failed" | "empty" | "ready";
  /** Shown when the request succeeded with no activity. */
  emptyMessage: string;
  /** The populated chart. It fills the chart area (`h-full`). */
  children?: ReactNode;
  /** Axis labels under the chart. Only shown when the chart is. */
  footer?: ReactNode;
  /** Height class of the chart area. The same box in every state. Default `h-[160px]`. */
  chartHeightClass?: string;
}

/**
 * One chart body for every state. The chart area and the footer row always take the same box, so a
 * request that goes from loading to failed, to empty or to a populated chart never moves the content
 * below it, and the failure's retry and the empty message sit inside the chart's own area.
 */
export function StatsChartBody({ dataComponent, status, emptyMessage, children, footer, chartHeightClass = "h-[160px]" }: StatsChartBodyProps) {
  const ready = status === "ready";
  return (
    <div data-component={dataComponent} data-slot="chart-body" data-status={status}>
      <div data-component={`${dataComponent}_chart`} className={chartHeightClass}>
        {status === "loading" ? (
          <Skeleton data-component={`${dataComponent}_chart_skeleton`} className="h-full w-full" />
        ) : status === "failed" ? (
          <StatsMetricFailure variant="block" className="h-full" dataComponent={`${dataComponent}_chart_failure`} />
        ) : status === "empty" ? (
          <p
            data-component={`${dataComponent}_chart_empty`}
            className="flex h-full items-center justify-center text-center text-[0.85rem] text-v3-text-muted"
          >
            {emptyMessage}
          </p>
        ) : (
          children
        )}
      </div>
      <div
        data-component={`${dataComponent}_footer`}
        data-slot="chart-footer"
        aria-hidden={ready ? undefined : true}
        className="mt-2 flex h-4 justify-between text-[0.65rem] leading-4 text-v3-text-muted"
      >
        {ready ? footer : null}
      </div>
    </div>
  );
}
