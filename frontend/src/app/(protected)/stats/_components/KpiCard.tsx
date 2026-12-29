import type { LucideIcon } from "lucide-react";

import { Skeleton } from "@/components/ui/skeleton";
import { StatsMetricFailure } from "@/features/stats/StatsMetricFailure";
import { cn } from "@/lib/utils";
import { InfoTooltip } from "./InfoTooltip";

interface KpiCardProps {
  icon?: LucideIcon;
  iconEmoji?: string;
  label: string;
  value: string | number;
  isLoading?: boolean;
  /** The provider request ended in failure: a final "조회 실패" with its own retry, never a skeleton. */
  isFailed?: boolean;
  unit?: string;
  meta?: string;
  /** The card shows a metadata line once it has a value. Keep that line's box through failed, loading
   *  and empty states so the card does not grow when the value arrives. */
  reserveMeta?: boolean;
  delta?: { label: string; tone: "up" | "down" | "flat" };
  tone?: "default" | "warn" | "success";
  dataComponent: string;
  valueSize?: "lg" | "md" | "sm";
  /** When provided, shows an info (?) icon next to the label that reveals
   *  this text on hover. */
  infoText?: string;
  /** Play the slide-up intro on this card. Turn it off when an element that stays mounted owns the intro,
   *  e.g. cards inside a streamed boundary, which are replaced when the data arrives. */
  intro?: boolean;
}

const TONE_CLASSES = {
  default: "text-v3-text",
  warn: "text-red-600",
  success: "text-green-700",
} as const;

const DELTA_TONE_CLASSES = {
  up: "bg-green-100 text-green-700",
  down: "bg-red-100 text-red-700",
  flat: "bg-v3-dim-white text-v3-text-muted",
} as const;

export function KpiCard({
  icon: Icon,
  iconEmoji,
  label,
  value,
  isLoading = false,
  isFailed = false,
  unit,
  meta,
  reserveMeta = false,
  delta,
  tone = "default",
  dataComponent,
  valueSize = "md",
  infoText,
  intro = true,
}: KpiCardProps) {
  return (
    <div
      data-component={dataComponent}
      className={cn("bg-white rounded-2xl shadow-v3 p-4.5 px-5 py-5", intro && "animate-v3-slide-up")}
    >
      <div data-component={`${dataComponent}_head`} className="flex items-center gap-2 mb-3">
        {Icon ? (
          <Icon className="w-4 h-4 text-v3-text-muted" />
        ) : iconEmoji ? (
          <span className="text-base leading-none">{iconEmoji}</span>
        ) : null}
        <span className="text-[0.7rem] font-medium text-v3-text-muted truncate">{label}</span>
        {infoText ? (
          <InfoTooltip
            text={infoText}
            ariaLabel={`${label} 도움말`}
            dataComponent={`${dataComponent}_head_info`}
            className="-ml-0.5"
          />
        ) : null}
      </div>
      {/* One fixed value box for every state. The failed state (message 16px + gap 4px + 36px retry) is
          the tallest content, so loading, failed and the value itself occupy exactly the same area. */}
      <div data-component={`${dataComponent}_body`} className="flex h-[3.75rem] items-baseline gap-1.5">
        {isFailed ? (
          <StatsMetricFailure
            variant="value"
            label={label}
            dataComponent={`${dataComponent}_body_value-failure`}
          />
        ) : isLoading ? (
          <Skeleton data-component={`${dataComponent}_body_value-skeleton`} className="h-7 w-20" />
        ) : (
          <span
            className={cn(
              "font-bold leading-none tabular-nums",
              valueSize === "lg" ? "text-[1.9rem]" : valueSize === "sm" ? "text-[1.15rem]" : "text-[1.55rem]",
              TONE_CLASSES[tone]
            )}
          >
            {value}
          </span>
        )}
        {!isLoading && !isFailed && unit ? (
          <span className="text-[0.78rem] text-v3-text-muted font-medium">{unit}</span>
        ) : null}
        {!isLoading && !isFailed && delta ? (
          <span
            className={cn(
              "ml-auto text-[0.65rem] font-semibold rounded px-1.5 py-0.5 tabular-nums",
              DELTA_TONE_CLASSES[delta.tone]
            )}
          >
            {delta.label}
          </span>
        ) : null}
      </div>
      {meta || reserveMeta ? (
        <div
          data-component={`${dataComponent}_meta`}
          aria-hidden={isLoading || isFailed || !meta ? true : undefined}
          className="mt-1.5 h-4 text-[0.68rem] text-v3-text-muted leading-4"
        >
          {!isLoading && !isFailed ? meta : null}
        </div>
      ) : null}
    </div>
  );
}
