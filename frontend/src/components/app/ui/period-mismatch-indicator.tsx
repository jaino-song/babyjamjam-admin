import { AlertTriangle } from "lucide-react";

import { PERIOD_MISMATCH_WARNING_TITLE } from "@/features/service-records/period-mismatch-text";

type PeriodMismatchIndicatorProps = { "data-component": string };

export function PeriodMismatchIndicator({
  "data-component": dataComponent,
}: PeriodMismatchIndicatorProps) {
  return (
    <span
      role="img"
      aria-label={PERIOD_MISMATCH_WARNING_TITLE}
      data-component={dataComponent}
      data-slot="period-mismatch-warning"
      data-source-component="PeriodMismatchIndicator"
      className="inline-grid shrink-0 place-items-center rounded-full bg-status-warning text-status-warning-fg h-[calc(26px*var(--glint-ui-scale,1))] w-[calc(26px*var(--glint-ui-scale,1))]"
    >
      <AlertTriangle
        aria-hidden="true"
        strokeWidth={2.2}
        className="h-[calc(15px*var(--glint-ui-scale,1))] w-[calc(15px*var(--glint-ui-scale,1))]"
      />
    </span>
  );
}
