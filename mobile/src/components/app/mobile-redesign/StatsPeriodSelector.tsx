"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  STATS_PERIOD_OPTIONS,
  type StatsPeriod,
} from "@/lib/observability/stats-period";
import { cn } from "@/lib/utils";

interface StatsPeriodSelectorProps {
  period: StatsPeriod;
  onChange: (period: StatsPeriod) => void;
  dataComponent: string;
  variant?: "default" | "outline";
}

export function StatsPeriodSelector({
  period,
  onChange,
  dataComponent,
  variant = "default",
}: StatsPeriodSelectorProps) {
  return (
    <div
      data-component={dataComponent}
      data-source-component="StatsPeriodSelector"
      className={cn(
        "flex items-center justify-between gap-3 rounded-[14px] px-3 py-2",
        variant === "outline" ? "border border-[#818b98] bg-transparent" : "bg-v3-dim-white",
      )}
    >
      <span className="text-[0.68rem] font-semibold text-v3-text-muted">
        조회 기간
      </span>
      <Select
        value={String(period)}
        onValueChange={(value) => {
          const next = Number(value);
          if (next === 7 || next === 30) onChange(next);
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label="통계 조회 기간"
          data-component={`${dataComponent}_trigger`}
          className="min-w-[7.5rem]"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent data-component={`${dataComponent}_content`}>
          {STATS_PERIOD_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={String(option.value)}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
