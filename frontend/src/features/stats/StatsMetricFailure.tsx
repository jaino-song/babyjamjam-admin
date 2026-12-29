"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useStatsRetry } from "./StatsRetryScope";

interface StatsMetricFailureProps {
  dataComponent: string;
  /**
   * inline: the value slot of a small readout, text only (a nearby block carries the retry).
   * value: one KPI value, with its own retry. Message above button, always: a card as narrow as 125px
   *        has no room for both side by side, and a layout that wraps only sometimes changes the card's height.
   * block: a chart or list region, with its own retry.
   */
  variant: "inline" | "value" | "block";
  /** Metric name, used to tell the retry buttons of several failed metrics apart. */
  label?: string;
  /** Request key inside a StatsRetryScope: retry re-fetches only this request, not the route. */
  request?: string;
  className?: string;
}

/**
 * A statistic whose provider request ended in failure. It is a final state — never a skeleton, a
 * zero or an empty chart — so a settled request can't read as "still loading" or as "no activity".
 * Inside a retry scope, retrying re-runs only the failed request, so metrics that succeeded are
 * never re-fetched. Without a scope it refreshes the route.
 */
export function StatsMetricFailure({ dataComponent, variant, label, request, className }: StatsMetricFailureProps) {
  const router = useRouter();
  const [isRefreshing, startTransition] = useTransition();
  const scope = useStatsRetry();
  const scoped = scope !== null && request !== undefined;
  const isRetrying = scoped ? scope.isRetrying(request) : isRefreshing;

  if (variant === "inline") {
    return (
      <span
        data-component={dataComponent}
        data-slot="stat-metric"
        data-state="failed"
        data-variant={variant}
        data-source-component="StatsMetricFailure"
        className={cn("text-[0.78rem] font-medium text-v3-text-muted", className)}
      >
        조회 실패
      </span>
    );
  }

  return (
    <div
      data-component={dataComponent}
      data-slot="stat-metric"
      data-state="failed"
      data-variant={variant}
      data-source-component="StatsMetricFailure"
      className={cn(
        variant === "block"
          ? "flex h-32 w-full flex-col items-center justify-center gap-2 rounded-md bg-v3-dim-white"
          : "flex flex-col items-start gap-1",
        className,
      )}
    >
      <span data-component={`${dataComponent}_message`} className="text-[0.78rem] font-medium leading-4 text-v3-text-muted">조회 실패</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-component={`${dataComponent}_retry`}
        data-slot="retry"
        aria-label={label ? `${label} 다시 시도` : "조회 실패 항목 다시 시도"}
        loading={isRetrying}
        loadingLabel="다시 시도 중"
        onClick={() => (scoped ? scope.retry(request) : startTransition(() => router.refresh()))}
      >
        다시 시도
      </Button>
    </div>
  );
}
