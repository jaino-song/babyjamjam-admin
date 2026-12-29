import type { ReactNode } from "react";

import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import { formatRelativeKo } from "@/lib/observability/posthog";
import { statsPeriodLabel, type StatsPeriod } from "@/lib/observability/stats-period";
import type {
  DeviceShareRow,
  FunnelSummary,
  InquiriesSummary,
  InquiryDailyPoint,
  TopPageRow,
  TrafficSummary,
} from "@/lib/observability/types";
import { FunnelBars } from "./FunnelBars";
import { MiniBars } from "./MiniBars";

/**
 * The value of every overview statistic that comes from one PostHog request. The first render and
 * a single-request retry both build their pieces here, so a recovered metric looks identical.
 */
export type OverviewRequest = "inquiries" | "trend" | "funnel" | "traffic" | "topPages" | "devices";
export type OverviewSlots = Record<string, ReactNode>;

function formatPct(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return "—";
  return `${n.toFixed(digits)}%`;
}

function formatDelta(today: number, yesterday: number): { label: string; tone: "up" | "down" | "flat" } {
  if (yesterday === 0 && today === 0) return { label: "변동 없음", tone: "flat" };
  if (yesterday === 0) return { label: "신규 발생", tone: "up" };
  const diff = ((today - yesterday) / yesterday) * 100;
  if (Math.abs(diff) < 0.5) return { label: "전일 동일", tone: "flat" };
  const sign = diff > 0 ? "↑" : "↓";
  return {
    label: `${sign} ${Math.abs(diff).toFixed(0)}% vs 어제`,
    tone: diff > 0 ? "up" : "down",
  };
}

export function inquiriesSlots(inquiries: InquiriesSummary, period: StatsPeriod): OverviewSlots {
  const delta = formatDelta(inquiries.today, inquiries.yesterday);
  return {
    count: inquiries.today,
    delta: (
      <span
        className={`ml-auto text-[0.7rem] font-semibold rounded-full px-2.5 py-1 ${
          delta.tone === "up"
            ? "bg-green-100 text-green-700"
            : delta.tone === "down"
              ? "bg-red-100 text-red-700"
              : "bg-v3-dim-white text-v3-text-muted"
        }`}
      >
        {delta.label}
      </span>
    ),
    meta: (
      <>
        {statsPeriodLabel(period)} 평균{" "}
        <strong className="text-v3-text tabular-nums">{inquiries.selectedRange.average.toFixed(1)}</strong>
        건 · 최근 신청{" "}
        <strong className="text-v3-text">{formatRelativeKo(inquiries.lastSubmissionAt)}</strong>
      </>
    ),
  };
}

export function trendSlots(trend: InquiryDailyPoint[], period: StatsPeriod): OverviewSlots {
  const today = new Date();
  const labels: string[] = [];
  const values: number[] = [];
  const trendMap = new Map(trend.map((p) => [p.day, p.count]));
  for (let i = period - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    values.push(trendMap.get(d.toISOString().slice(0, 10)) ?? 0);
    labels.push(formatDateForDisplay(d));
  }
  return {
    chart: <MiniBars data-component="desktop_stats_page_grid_inner_panel-inquiries_body_trend" values={values} labels={labels} />,
  };
}

export function funnelSlots(funnel: FunnelSummary): OverviewSlots {
  const biggestDrop = funnel.biggestDropStep ? funnel.steps[funnel.biggestDropStep - 1] : undefined;
  return {
    bars: (
      <FunnelBars
        dataComponent="desktop_stats_page_grid_panel-funnel_bars"
        steps={funnel.steps}
        biggestDropStep={funnel.biggestDropStep}
        variant="compact"
      />
    ),
    callout: funnel.biggestDropStep && biggestDrop ? (
      <div className="rounded-md border-l-[3px] border-red-500 bg-red-50 px-3 py-2 text-[0.78rem] text-red-700">
        ⚠ {funnel.biggestDropStep}단계에서 <strong>−{biggestDrop.dropFromPrevPct.toFixed(0)}%</strong> 감소 · 가장 큰 이탈
      </div>
    ) : funnel.totalEntries === 0 ? (
      <div className="text-[0.78rem] text-v3-text-muted">펀널 진입 이벤트가 아직 없어요.</div>
    ) : (
      <div className="rounded-md border-l-[3px] border-green-500 bg-green-50 px-3 py-2 text-[0.78rem] text-green-700">
        ✓ 전환율 {formatPct(funnel.conversionRate, 1)} · 단계별 이탈 안정적
      </div>
    ),
  };
}

export function trafficSlots(traffic: TrafficSummary): OverviewSlots {
  const seconds = traffic.selectedRange.avgSessionSeconds;
  return {
    pv: traffic.today.pv.toLocaleString("ko-KR"),
    unique: traffic.today.unique.toLocaleString("ko-KR"),
    session: traffic.selectedRange.total.pv === 0
      ? "—"
      : `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`,
  };
}

export function topPagesSlots(topPages: TopPageRow[]): OverviewSlots {
  return {
    list: topPages.length === 0 ? (
      <div className="py-2 text-[0.75rem] text-v3-text-muted">데이터 없음</div>
    ) : (
      topPages.map((p) => (
        <div
          key={p.path}
          className="flex justify-between items-center py-1.5 border-b border-v3-border last:border-0 text-[0.78rem]"
        >
          <span className="font-mono text-v3-text truncate mr-2">{p.path}</span>
          <span className="font-semibold tabular-nums shrink-0">{p.pv}</span>
        </div>
      ))
    ),
  };
}

export function devicesSlots(devices: DeviceShareRow[]): OverviewSlots {
  const mobile = devices.find((d) => /mobile/i.test(d.deviceType))?.pct ?? 0;
  const desktop = devices.find((d) => /desktop/i.test(d.deviceType))?.pct ?? 0;
  return {
    split: (
      <div>
        <div className="flex h-2 rounded-full overflow-hidden bg-v3-dim-white">
          <div className="bg-v3-primary" style={{ width: `${mobile}%` }} />
          <div className="bg-blue-400" style={{ width: `${desktop}%` }} />
        </div>
        <div className="mt-1.5 flex justify-between text-[0.7rem] text-v3-text-muted">
          <span>
            <strong className="text-v3-text">Mobile</strong> {mobile.toFixed(0)}%
          </span>
          <span>
            <strong className="text-v3-text">Desktop</strong> {desktop.toFixed(0)}%
          </span>
        </div>
      </div>
    ),
  };
}
