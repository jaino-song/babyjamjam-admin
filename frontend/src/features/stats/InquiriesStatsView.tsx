import { Block } from "@/components/app/v3/Block";
import {
  StatsPeriodSelector,
  StatsSourceEmpty,
  StatsSourceNotice,
} from "@/components/app/stats/StatsPeriodSelector";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import {
  formatRelativeKo,
  type getInquiriesByBranch,
  type getInquiriesDailyTrend,
  type getInquiriesHourlyToday,
  type getInquiriesSummary,
  type getRecentInquiries,
} from "@/lib/observability/posthog";
import { statsPeriodLabel, type StatsPeriod } from "@/lib/observability/stats-period";
import { KpiCard } from "@/app/(protected)/stats/_components/KpiCard";
import { StatsChartBody } from "./StatsChartBody";
import { StatsMetricFailure } from "./StatsMetricFailure";
import { StatsQueryError } from "./StatsQueryError";

/** Each value is `null` when its provider request failed. */
export interface InquiriesStatsResults {
  summary: Awaited<ReturnType<typeof getInquiriesSummary>> | null;
  daily: Awaited<ReturnType<typeof getInquiriesDailyTrend>> | null;
  hourly: Awaited<ReturnType<typeof getInquiriesHourlyToday>> | null;
  recent: Awaited<ReturnType<typeof getRecentInquiries>> | null;
  byBranch: Awaited<ReturnType<typeof getInquiriesByBranch>> | null;
}

interface InquiriesStatsViewProps {
  period: StatsPeriod;
  isOwner: boolean;
  posthogConfigured: boolean;
  /** `null` while the requests are still running: the same cards and chart bodies render as skeletons. */
  results: InquiriesStatsResults | null;
}

/**
 * Everything on the inquiries statistics page below the hero. The loading and the settled render use
 * this one structure, so the cards and chart bodies never change size when the requests finish.
 */
export function InquiriesStatsView({ period, isOwner, posthogConfigured, results }: InquiriesStatsViewProps) {
  const loading = results === null;
  const { summary = null, daily = null, hourly = null, recent = null, byBranch = null } = results ?? {};
  const summaryFailed = !loading && posthogConfigured && summary === null;
  const hasPostHogError =
    !loading && posthogConfigured && [summary, daily, hourly, recent, byBranch].some((value) => value === null);

  const dailyMap = new Map((daily ?? []).map((p) => [p.day, p.count]));
  const today = new Date();
  const selectedRange = Array.from({ length: period }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (period - 1 - i));
    const key = d.toISOString().slice(0, 10);
    return { date: d, count: dailyMap.get(key) ?? 0 };
  });
  const maxDaily = Math.max(1, ...selectedRange.map((p) => p.count));
  const maxHourly = Math.max(1, ...(hourly ?? []).map((p) => p.count));
  const maxBranch = Math.max(1, ...(byBranch ?? []).map((b) => b.count));

  return (
    <>
      <StatsQueryError reserveRow failed={hasPostHogError} dataComponent="desktop_stats-inquiries_page_query-error" />

      <StatsPeriodSelector
        basePath="/stats/inquiries"
        period={period}
        dataComponent="desktop_stats-inquiries_page_period-selector"
      />

      {!posthogConfigured && (
        <StatsSourceNotice
          sources={["PostHog"]}
          dataComponent="desktop_stats-inquiries_page_source-unavailable"
        />
      )}

      <Block name="desktop_stats-inquiries_page_kpi" className="shrink-0">
        <div
          data-component="desktop_stats-inquiries_page_kpi_grid"
          className="grid grid-cols-2 lg:grid-cols-5 gap-3"
        >
          <KpiCard
            intro={false}
            isFailed={summaryFailed}
            isLoading={loading}
            iconEmoji="📝"
            label="오늘"
            value={posthogConfigured && summary ? summary.today : "—"}
            unit={posthogConfigured && summary ? "건" : undefined}
            tone="success"
            dataComponent="desktop_stats-inquiries_page_kpi_grid_card-today"
          />
          <KpiCard
            intro={false}
            isFailed={summaryFailed}
            isLoading={loading}
            iconEmoji="📅"
            label="어제"
            value={posthogConfigured && summary ? summary.yesterday : "—"}
            unit={posthogConfigured && summary ? "건" : undefined}
            dataComponent="desktop_stats-inquiries_page_kpi_grid_card-yesterday"
          />
          <KpiCard
            intro={false}
            isFailed={summaryFailed}
            isLoading={loading}
            iconEmoji="📊"
            label={`${statsPeriodLabel(period)} 합계`}
            value={posthogConfigured && summary ? summary.selectedRange.total : "—"}
            unit={posthogConfigured && summary ? "건" : undefined}
            meta={posthogConfigured && summary ? `평균 ${summary.selectedRange.average.toFixed(1)}건/일` : undefined}
            reserveMeta
            dataComponent="desktop_stats-inquiries_page_kpi_grid_card-week"
          />
          <KpiCard
            intro={false}
            isFailed={summaryFailed}
            isLoading={loading}
            iconEmoji="🔀"
            label={`전환율 (${statsPeriodLabel(period)})`}
            value={posthogConfigured && summary ? summary.selectedRange.conversionRate.toFixed(1) : "—"}
            unit={posthogConfigured && summary ? "%" : undefined}
            dataComponent="desktop_stats-inquiries_page_kpi_grid_card-conversion"
          />
          <KpiCard
            intro={false}
            isFailed={summaryFailed}
            isLoading={loading}
            iconEmoji="⏱"
            label="최근 신청"
            value={posthogConfigured && summary ? formatRelativeKo(summary.lastSubmissionAt) : "—"}
            dataComponent="desktop_stats-inquiries_page_kpi_grid_card-last"
            valueSize="sm"
          />
        </div>
      </Block>

      <Block name="desktop_stats-inquiries_page_daily">
        <div
          data-component="desktop_stats-inquiries_page_daily_card"
          className="bg-white rounded-[28px] shadow-v3 p-6"
        >
          <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-4">
            <h3 className="text-[0.95rem] font-bold text-v3-text">일별 상담 신청 ({statsPeriodLabel(period)})</h3>
            <span className="text-[0.6rem] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
              PostHog
            </span>
            <div className="ml-auto text-[0.7rem] text-v3-text-muted">
              {!posthogConfigured ? "—" : loading ? (
                <Skeleton data-component="desktop_stats-inquiries_page_daily_card_total-skeleton" className="h-4 w-12" />
              ) : summary === null ? (
                <StatsMetricFailure variant="inline" dataComponent="desktop_stats-inquiries_page_daily_card_total-failure" />
              ) : `총 ${summary.selectedRange.total}건`}
            </div>
          </header>
          {!posthogConfigured ? (
            <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-inquiries_page_daily-unavailable" />
          ) : (
            <StatsChartBody
              dataComponent="desktop_stats-inquiries_page_daily_card_body"
              status={loading ? "loading" : daily === null ? "failed" : daily.every((point) => point.count === 0) ? "empty" : "ready"}
              emptyMessage={`${statsPeriodLabel(period)} 상담 신청이 없어요.`}
              footer={
                <>
                  <span>{formatDateForDisplay(selectedRange[0].date)}</span>
                  <span>{formatDateForDisplay(selectedRange[Math.floor((period - 1) / 2)].date)}</span>
                  <span className="text-v3-primary font-semibold">오늘 ({selectedRange[period - 1].count})</span>
                </>
              }
            >
              <div className="flex h-full items-end gap-1.5">
                {selectedRange.map((p, i) => {
                  const pct = (p.count / maxDaily) * 100;
                  const isToday = i === period - 1;
                  return (
                    <div
                      key={i}
                      className={`flex-1 rounded-t-md ${
                        isToday ? "bg-v3-primary" : "bg-blue-300/70"
                      }`}
                      style={{ height: `${Math.max(pct, 2)}%` }}
                      title={`${formatDateForDisplay(p.date)}: ${p.count}건`}
                    />
                  );
                })}
              </div>
            </StatsChartBody>
          )}
        </div>
      </Block>

      <Block
        name="desktop_stats-inquiries_page_breakdown"
        className={isOwner ? "grid grid-cols-1 lg:grid-cols-2 gap-4" : "grid grid-cols-1 gap-4"}
      >
        {/* Hourly today */}
        <div
          data-component="desktop_stats-inquiries_page_breakdown_hourly-card"
          className="bg-white rounded-[28px] shadow-v3 p-6"
        >
          <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-3">
            <h3 className="text-[0.95rem] font-bold text-v3-text">오늘 시간대별</h3>
            <span className="text-[0.6rem] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
              PostHog
            </span>
          </header>
          {!posthogConfigured ? (
            <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-inquiries_page_breakdown_hourly-unavailable" />
          ) : (
            <StatsChartBody
              dataComponent="desktop_stats-inquiries_page_breakdown_hourly-card_body"
              chartHeightClass="h-[110px]"
              status={loading ? "loading" : hourly === null ? "failed" : hourly.every((p) => p.count === 0) ? "empty" : "ready"}
              emptyMessage="오늘은 아직 상담 신청이 없어요."
              footer={
                <>
                  <span>00시</span>
                  <span>06시</span>
                  <span>12시</span>
                  <span>18시</span>
                </>
              }
            >
              <div className="flex h-full items-end gap-[3px]">
                {(hourly ?? []).map((p) => {
                  const pct = (p.count / maxHourly) * 100;
                  const currentHour = new Date().getHours();
                  const isCurrent = p.hour === currentHour;
                  return (
                    <div
                      key={p.hour}
                      className={`flex-1 rounded-t-sm ${
                        isCurrent
                          ? "bg-v3-primary"
                          : p.count > 0
                            ? "bg-blue-300/70"
                            : "bg-v3-dim-white"
                      }`}
                      style={{ height: `${Math.max(pct, 3)}%` }}
                      title={`${p.hour}시: ${p.count}건`}
                    />
                  );
                })}
              </div>
            </StatsChartBody>
          )}
        </div>

        {/* By branch — owner only */}
        {isOwner && (
          <div
            data-component="desktop_stats-inquiries_page_breakdown_branch-card"
            className="bg-white rounded-[28px] shadow-v3 p-6"
          >
            <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-3">
              <h3 className="text-[0.95rem] font-bold text-v3-text">지점별 분포 ({statsPeriodLabel(period)})</h3>
              <span className="text-[0.6rem] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
                PostHog
              </span>
            </header>
            {!posthogConfigured ? (
              <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-inquiries_page_breakdown_branch-unavailable" />
            ) : (
              <div
                data-component="desktop_stats-inquiries_page_breakdown_branch-card_body"
                data-slot="branch-body"
                data-status={loading ? "loading" : byBranch === null ? "failed" : byBranch.length === 0 ? "empty" : "ready"}
                className="h-[126px]"
              >
                {loading ? (
                  <Skeleton data-component="desktop_stats-inquiries_page_breakdown_branch-card_body_skeleton" className="h-full w-full" />
                ) : byBranch === null ? (
                  <StatsMetricFailure
                    variant="block"
                    className="h-full"
                    dataComponent="desktop_stats-inquiries_page_breakdown_branch-card_body_failure"
                  />
                ) : byBranch.length === 0 ? (
                  <p
                    data-component="desktop_stats-inquiries_page_breakdown_branch-card_body_empty"
                    className="flex h-full items-center justify-center text-center text-[0.85rem] text-v3-text-muted"
                  >
                    지점별 데이터가 아직 없어요.
                  </p>
                ) : (
                  <div
                    data-component="desktop_stats-inquiries_page_breakdown_branch-card_body_scroll"
                    data-slot="branch-scroll"
                    role="region"
                    aria-label="지점별 분포 목록"
                    tabIndex={0}
                    className="h-full space-y-2 overflow-auto"
                  >
                    {byBranch.slice(0, 6).map((b) => (
                      <div
                        key={b.branchSlug}
                        data-component="desktop_stats-inquiries_page_breakdown_branch-card_body_scroll_row"
                        className="flex items-center gap-3"
                      >
                        <span className="w-[120px] truncate text-[0.78rem] font-medium">
                          {b.branchSlug}
                        </span>
                        <div className="flex-1 h-5 rounded-md bg-v3-dim-white overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-v3-primary to-blue-700"
                            style={{ width: `${(b.count / maxBranch) * 100}%` }}
                          />
                        </div>
                        <span className="w-10 text-right text-[0.78rem] font-semibold tabular-nums">
                          {b.count}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Block>

      <Block name="desktop_stats-inquiries_page_recent">
        <div
          data-component="desktop_stats-inquiries_page_recent_card"
          className="bg-white rounded-[28px] shadow-v3 p-6"
        >
          <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-3">
            <h3 className="text-[0.95rem] font-bold text-v3-text">최근 상담 신청</h3>
            <span className="text-[0.6rem] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
              PostHog
            </span>
            <span className="ml-auto text-[0.65rem] font-mono text-v3-text-muted">
              PII 마스킹 적용
            </span>
          </header>
          <div
            data-component="desktop_stats-inquiries_page_recent_card_body"
            data-slot="recent-body"
            data-status={!posthogConfigured ? "unavailable" : loading ? "loading" : recent === null ? "failed" : recent.length === 0 ? "empty" : "ready"}
            className="h-[22rem]"
          >
            {!posthogConfigured ? (
              <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-inquiries_page_recent-unavailable" />
            ) : loading ? (
              <Skeleton data-component="desktop_stats-inquiries_page_recent_card_body_skeleton" className="h-full w-full" />
            ) : recent === null ? (
              <StatsMetricFailure
                variant="block"
                className="h-full"
                dataComponent="desktop_stats-inquiries_page_recent_card_body_failure"
              />
            ) : recent.length === 0 ? (
              <p
                data-component="desktop_stats-inquiries_page_recent_card_body_empty"
                className="flex h-full items-center justify-center text-center text-[0.85rem] text-v3-text-muted"
              >
                {statsPeriodLabel(period)} 상담 신청이 없어요.
              </p>
            ) : (
              <div
                data-component="desktop_stats-inquiries_page_recent_card_body_scroll"
                data-slot="recent-scroll"
                role="region"
                aria-label="최근 상담 신청 목록"
                tabIndex={0}
                className="h-full overflow-auto"
              >
                <table className="w-full text-[0.82rem]">
                  <thead className="sticky top-0 bg-v3-dim-white">
                    <tr className="border-b border-v3-border">
                      <th className="text-left font-semibold uppercase tracking-wider text-[0.65rem] text-v3-text-muted px-3 py-2.5">신청 ID</th>
                      <th className="text-left font-semibold uppercase tracking-wider text-[0.65rem] text-v3-text-muted px-3 py-2.5">지점</th>
                      <th className="text-left font-semibold uppercase tracking-wider text-[0.65rem] text-v3-text-muted px-3 py-2.5">경로</th>
                      <th className="text-right font-semibold uppercase tracking-wider text-[0.65rem] text-v3-text-muted px-3 py-2.5">시간</th>
                      <th className="text-right font-semibold uppercase tracking-wider text-[0.65rem] text-v3-text-muted px-3 py-2.5">디바이스</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((r, i) => (
                      <tr
                        key={`${r.distinctId}-${i}`}
                        data-component="desktop_stats-inquiries_page_recent_card_body_scroll_row"
                        className="border-b border-v3-border last:border-0 hover:bg-v3-dim-white"
                      >
                        <td className="px-3 py-3 font-mono text-[0.72rem] text-v3-text-muted">
                          #{r.distinctId}
                        </td>
                        <td className="px-3 py-3">{r.branchSlug ?? "—"}</td>
                        <td className="px-3 py-3 truncate max-w-[260px]">
                          {r.pathname ?? "—"}
                          {r.source ? ` · ${r.source}` : ""}
                        </td>
                        <td className="px-3 py-3 text-right text-v3-text-muted text-[0.75rem]">
                          {new Date(r.timestamp).toLocaleTimeString("ko-KR", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </td>
                        <td className="px-3 py-3 text-right text-[0.75rem]">
                          {r.deviceType === "Mobile"
                            ? "📱 Mobile"
                            : r.deviceType === "Desktop"
                              ? "💻 Desktop"
                              : r.deviceType ?? "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </Block>
    </>
  );
}
