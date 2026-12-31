import { AlertTriangle } from "lucide-react";

import { PERIOD_MISMATCH_WARNING_TITLE } from "@/components/app/clients/period-mismatch";

export function PeriodMismatchIndicator({ "data-component": dataComponent }: { "data-component": string }) {
  return (
    <span
      role="img"
      aria-label={PERIOD_MISMATCH_WARNING_TITLE}
      data-component={dataComponent}
      data-slot="period-mismatch-warning"
      data-source-component="PeriodMismatchIndicator"
      className="inline-grid shrink-0 place-items-center rounded-full bg-status-warning text-status-warning-fg h-[26px] w-[26px]"
    >
      <AlertTriangle aria-hidden="true" strokeWidth={2.2} className="h-[15px] w-[15px]" />
    </span>
  );
}
