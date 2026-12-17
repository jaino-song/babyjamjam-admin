"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { cn } from "@/lib/utils";
import { useSelectedStatsPeriod } from "@/components/app/stats/StatsPeriodSelector";

interface StatsHeroProps {
  title: string;
  subtitle?: string;
  rightLabel?: string;
  rightValue?: string;
  rightAccent?: "default" | "warn";
  backHref?: string;
  backLabel?: string;
  ariaLabel?: string;
  dataComponent: string;
}

export function StatsHero({
  title,
  subtitle = "",
  rightLabel,
  rightValue,
  rightAccent = "default",
  backHref,
  backLabel,
  ariaLabel,
  dataComponent,
}: StatsHeroProps) {
  const { period } = useSelectedStatsPeriod();
  const resolvedBackHref = backHref
    ? (() => {
        const url = new URL(backHref, "http://stats.local");
        url.searchParams.set("period", String(period));
        return `${url.pathname}${url.search}${url.hash}`;
      })()
    : undefined;
  return (
    <div
      data-component={dataComponent}
      className="animate-v3-slide-up space-y-3"
    >
      {resolvedBackHref && backLabel ? (
        <Link
          href={resolvedBackHref}
          data-component={`${dataComponent}_back-link`}
          className="inline-flex items-center gap-1 text-[calc(0.78rem*var(--glint-ui-text-scale,1))] font-medium text-v3-text-muted hover:text-v3-primary transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>{backLabel}</span>
        </Link>
      ) : null}
      <div
        data-component={`${dataComponent}_banner`}
        aria-label={ariaLabel}
        className={cn(
          "relative overflow-hidden rounded-[calc(24px*var(--glint-ui-scale,1))] p-7",
          "bg-gradient-to-br from-v3-primary via-v3-primary to-blue-700",
          "shadow-v3"
        )}
      >
        <div className="absolute -right-10 -top-10 h-40 w-40 rounded-full bg-white/10 blur-2xl" />
        <div className="absolute -left-10 -bottom-10 h-32 w-32 rounded-full bg-white/5 blur-xl" />
        <div className="relative z-10 flex items-center justify-between gap-6">
          <div className="space-y-1.5">
            <h1
              data-component={`${dataComponent}_banner_title`}
              className="text-[calc(1.4rem*var(--glint-ui-text-scale,1))] font-bold tracking-tight text-white"
            >
              {title}
            </h1>
            {subtitle ? (
              <p
                data-component={`${dataComponent}_banner_subtitle`}
                className="text-[calc(0.85rem*var(--glint-ui-text-scale,1))] text-white/75 leading-relaxed"
              >
                {subtitle}
              </p>
            ) : null}
          </div>
          {rightLabel || rightValue ? (
            <div
              data-component={`${dataComponent}_banner_meta`}
              className="text-right shrink-0"
            >
              {rightLabel ? (
                <div className="text-[calc(0.65rem*var(--glint-ui-text-scale,1))] font-semibold uppercase tracking-[0.15em] text-white/60">
                  {rightLabel}
                </div>
              ) : null}
              {rightValue ? (
                <div
                  className={cn(
                    "text-base font-semibold tabular-nums",
                    rightAccent === "warn" ? "text-red-300" : "text-white"
                  )}
                >
                  {rightValue}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
