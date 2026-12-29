import { redirect } from "next/navigation";

import { Block } from "@/components/app/v3/Block";
import {
  StatsPeriodNotice,
  StatsSourceEmpty,
  StatsSourceNotice,
  StatsPeriodSelector,
  StatsUnavailableValue,
} from "@/components/app/stats/StatsPeriodSelector";
import { StatsQueryError } from "@/features/stats/StatsQueryError";
import { loadPostHogStat } from "@/features/stats/load-posthog-stat";
import { StatsMetricFailure } from "@/features/stats/StatsMetricFailure";
import { StatsRetryScope, StatsRetrySlot } from "@/features/stats/StatsRetryScope";
import { getCurrentUser } from "@/lib/auth/cookies";
import { ROLES } from "@/lib/constants/roles";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import {
  getSummary as getSentrySummary,
  formatSentryRelativeTime,
  isSentryConfigured,
} from "@/lib/observability/sentry";
import {
  getInquiriesSummary,
  getInquiriesDailyTrend,
  getFunnelSummary,
  getTrafficSummary,
  getTopPages,
  getDeviceBreakdown,
  isPostHogConfigured,
} from "@/lib/observability/posthog";
import {
  parseStatsPeriodParam,
  statsPeriodLabel,
} from "@/lib/observability/stats-period";
import { retryOverviewStat } from "./_components/retry-overview-stat";
import {
  devicesSlots,
  funnelSlots,
  inquiriesSlots,
  topPagesSlots,
  trafficSlots,
  trendSlots,
} from "./_components/overview-slots";
import { StatsHero } from "./_components/StatsHero";
import { PanelCard } from "./_components/PanelCard";
import { Sparkline } from "./_components/Sparkline";
import { StatsPeriodProvider } from "@/components/app/stats/StatsPeriodSelector";

export const metadata = {
  title: "통계 · 아가잼잼 관리자",
};

// Revalidate the entire page every 60 seconds (matches our 1-minute cache spec)
export const revalidate = 60;

interface StatsPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function StatsPage({ searchParams }: StatsPageProps) {
  const user = await getCurrentUser();
  if (user?.role !== ROLES.owner) {
    redirect("/stats/inquiries");
  }

  const params = searchParams ? await searchParams : {};
  const period = parseStatsPeriodParam(params.period);
  if (period === null) {
    return <StatsPeriodNotice title="통계 기간을 확인해 주세요" dataComponent="desktop_stats_page_period-error" />;
  }

  const sentryConfigured = isSentryConfigured();
  const posthogConfigured = isPostHogConfigured();

  const [sentry, inquiries, inquiriesTrend, funnel, traffic, topPages, devices] =
    await Promise.all([
      getSentrySummary({ statsPeriod: period === 30 ? "30d" : "7d" }),
      posthogConfigured ? loadPostHogStat(getInquiriesSummary(undefined, period)) : null,
      posthogConfigured ? loadPostHogStat(getInquiriesDailyTrend(period)) : null,
      posthogConfigured ? loadPostHogStat(getFunnelSummary(period)) : null,
      posthogConfigured ? loadPostHogStat(getTrafficSummary(period)) : null,
      posthogConfigured ? loadPostHogStat(getTopPages(period, 4)) : null,
      posthogConfigured ? loadPostHogStat(getDeviceBreakdown(period)) : null,
    ]);

  const requests = { inquiries, trend: inquiriesTrend, funnel, traffic, topPages, devices };
  const failedRequests = posthogConfigured
    ? Object.entries(requests).filter(([, value]) => value === null).map(([key]) => key)
    : [];
  const hasPostHogError = failedRequests.length > 0;

  // A null view is a failed request; it renders as 조회 실패 and retries on its own.
  const inquiriesView = inquiries && inquiriesSlots(inquiries, period);
  const trendView = inquiriesTrend && trendSlots(inquiriesTrend, period);
  const funnelView = funnel && funnelSlots(funnel);
  const trafficView = traffic && trafficSlots(traffic);
  const topPagesView = topPages && topPagesSlots(topPages);
  const devicesView = devices && devicesSlots(devices);
  const today = new Date();
  // Retry results belong to one server render (an id, not a key, so the banner row stays mounted):
  // a newer render of the same period starts clean and never shows a stale recovered value.
  // eslint-disable-next-line react-hooks/purity -- the id only has to differ between two server renders
  const renderId = `${today.getTime()}-${Math.random().toString(36).slice(2)}`;

  return (
    <StatsPeriodProvider key={period} initialPeriod={period}>
    <StatsRetryScope renderId={renderId} retry={retryOverviewStat.bind(null, period)} failedRequests={failedRequests}>
    <section
      data-component="desktop_stats_page"
      className="flex flex-col gap-6 pb-10"
    >
      <Block name="desktop_stats_page_hero" className="shrink-0">
        <StatsHero
          dataComponent="desktop_stats_page_hero_content"
          title="운영 통계"
          subtitle={`${statsPeriodLabel(period)} 추이와 오늘 고정 지표`}
          rightValue={formatDateForDisplay(today)}
          ariaLabel="통계 개요"
        />
      </Block>

      <StatsQueryError failed={hasPostHogError} dataComponent="desktop_stats_page_query-error" />

      <StatsPeriodSelector
        basePath="/stats"
        period={period}
        dataComponent="desktop_stats_page_period-selector"
      />

      {(!sentryConfigured || !posthogConfigured) && (
        <StatsSourceNotice
          sources={[
            ...(!sentryConfigured ? ["Sentry"] : []),
            ...(!posthogConfigured ? ["PostHog"] : []),
          ]}
          dataComponent="desktop_stats_page_source-unavailable"
        />
      )}

      <Block name="desktop_stats_page_grid" className="flex-1 min-h-0">
        <div
          data-component="desktop_stats_page_grid_inner"
          className="grid grid-cols-1 lg:grid-cols-2 gap-4"
        >
          {/* Panel 1: 오류 통계 */}
          <PanelCard
            title="오류 통계"
            iconEmoji="⚠"
            source="Sentry"
            detailHref={`/stats/errors?period=${period}`}
            dataComponent="desktop_stats_page_grid_inner_panel-errors"
          >
            <div className="flex items-baseline gap-3">
              <span
                data-component="desktop_stats_page_grid_inner_panel-errors-count"
                className="text-[2.4rem] font-bold leading-none tabular-nums text-red-600"
              >
                {sentryConfigured ? sentry.openCount : "—"}
              </span>
              <span className="text-[0.85rem] text-v3-text-muted">미해결 이슈</span>
              {sentryConfigured ? (
                <span
                  className={`ml-auto text-[0.7rem] font-semibold rounded-full px-2.5 py-1 ${
                    sentry.newIn24h > 0
                      ? "bg-red-100 text-red-700"
                      : "bg-green-100 text-green-700"
                  }`}
                >
                  {sentry.newIn24h > 0 ? `↑ ${sentry.newIn24h}건 (24시간)` : "신규 없음"}
                </span>
              ) : (
                <StatsUnavailableValue />
              )}
            </div>
            {!sentryConfigured ? (
              <StatsSourceEmpty source="Sentry" dataComponent="desktop_stats_page_grid_inner_panel-errors-unavailable" />
            ) : (
              <Sparkline values={sentry.selectedRange.sparkline} color="hsl(0 84% 55%)" />
            )}
            {sentryConfigured && sentry.topIssue ? (
              <div className="rounded-2xl bg-v3-dim-white p-3.5">
                <div className="text-[0.62rem] font-bold uppercase tracking-wider text-v3-text-muted mb-1.5">
                  주요 오류
                </div>
                <div className="text-[0.82rem] font-semibold text-v3-text truncate">
                  {sentry.topIssue.title}
                </div>
                <div className="text-[0.65rem] font-mono text-v3-text-muted truncate">
                  {sentry.topIssue.culprit ?? sentry.topIssue.filename ?? "—"}
                  {" · "}
                  {sentry.topIssue.count}건 · {formatSentryRelativeTime(sentry.topIssue.lastSeen)}
                </div>
              </div>
            ) : sentryConfigured ? (
              <div className="rounded-2xl bg-v3-dim-white p-3.5 text-[0.78rem] text-v3-text-muted">
                미해결 이슈가 없어요 🎉
              </div>
            ) : null}
          </PanelCard>

          {/* Panel 2: 상담 신청 */}
          <PanelCard
            title="상담 신청"
            iconEmoji="📝"
            source="PostHog"
            detailHref={`/stats/inquiries?period=${period}`}
            dataComponent="desktop_stats_page_grid_inner_panel-inquiries"
          >
            <div className="flex items-baseline gap-3">
              <div
                data-component="desktop_stats_page_grid_inner_panel-inquiries-count"
                className="text-[2.4rem] font-bold leading-none tabular-nums text-v3-primary"
              >
                {!posthogConfigured ? "—" : (
                  <StatsRetrySlot request="inquiries" slot="count">
                    {inquiriesView === null ? (
                      <StatsMetricFailure variant="value" request="inquiries" label="오늘 상담 신청" dataComponent="desktop_stats_page_grid_inner_panel-inquiries-count_failure" />
                    ) : inquiriesView.count}
                  </StatsRetrySlot>
                )}
              </div>
              <span className="text-[0.85rem] text-v3-text-muted">건 (오늘)</span>
              {!posthogConfigured ? (
                <StatsUnavailableValue />
              ) : (
                <StatsRetrySlot request="inquiries" slot="delta">
                  {inquiriesView === null ? (
                    <StatsMetricFailure variant="inline" dataComponent="desktop_stats_page_grid_inner_panel-inquiries-delta_failure" />
                  ) : inquiriesView.delta}
                </StatsRetrySlot>
              )}
            </div>
            {!posthogConfigured ? <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats_page_grid_inner_panel-inquiries-unavailable" /> : (
              <StatsRetrySlot request="trend" slot="chart">
                {trendView === null ? (
                  <StatsMetricFailure variant="block" request="trend" label="상담 신청 추이" dataComponent="desktop_stats_page_grid_inner_panel-inquiries_body_trend_failure" />
                ) : trendView.chart}
              </StatsRetrySlot>
            )}
            <div className="text-[0.78rem] text-v3-text-muted">
              {!posthogConfigured ? "—" : (
                <StatsRetrySlot request="inquiries" slot="meta">
                  {inquiriesView === null ? (
                    <StatsMetricFailure variant="inline" dataComponent="desktop_stats_page_grid_inner_panel-inquiries_meta_failure" />
                  ) : inquiriesView.meta}
                </StatsRetrySlot>
              )}
            </div>
          </PanelCard>

          {/* Panel 3: 페이지 이동 통계 (funnel) */}
          <PanelCard
            title="페이지 이동 통계"
            iconEmoji="🔀"
            source="PostHog"
            detailHref={`/stats/funnel?period=${period}`}
            dataComponent="desktop_stats_page_grid_inner_panel-funnel"
          >
            {!posthogConfigured ? <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats_page_grid_inner_panel-funnel-unavailable" /> : (
              <StatsRetrySlot request="funnel" slot="bars">
                {funnelView === null ? (
                  <StatsMetricFailure variant="block" request="funnel" label="페이지 이동" dataComponent="desktop_stats_page_grid_inner_panel-funnel_bars_failure" />
                ) : funnelView.bars}
              </StatsRetrySlot>
            )}
            {posthogConfigured ? (
              <StatsRetrySlot request="funnel" slot="callout">
                {funnelView === null ? (
                  <StatsMetricFailure variant="inline" dataComponent="desktop_stats_page_grid_inner_panel-funnel_conversion_failure" />
                ) : funnelView.callout}
              </StatsRetrySlot>
            ) : null}
          </PanelCard>

          {/* Panel 4: 사이트 트래픽 */}
          <PanelCard
            title="사이트 트래픽"
            iconEmoji="🌐"
            source="PostHog"
            detailHref={`/stats/traffic?period=${period}`}
            dataComponent="desktop_stats_page_grid_inner_panel-traffic"
          >
            <div className="grid grid-cols-3 gap-3">
              <div data-component="desktop_stats_page_grid_inner_panel-traffic-pv">
                <div className="text-[0.65rem] font-medium text-v3-text-muted">페이지뷰</div>
                <div className="text-[1.55rem] font-bold tabular-nums leading-none mt-1">
                  {!posthogConfigured ? "—" : (
                    <StatsRetrySlot request="traffic" slot="pv">
                      {trafficView === null ? (
                        <StatsMetricFailure variant="value" request="traffic" label="페이지뷰" dataComponent="desktop_stats_page_grid_inner_panel-traffic-pv_value_failure" />
                      ) : trafficView.pv}
                    </StatsRetrySlot>
                  )}
                </div>
              </div>
              <div data-component="desktop_stats_page_grid_inner_panel-traffic-unique">
                <div className="text-[0.65rem] font-medium text-v3-text-muted">방문자</div>
                <div className="text-[1.55rem] font-bold tabular-nums leading-none mt-1">
                  {!posthogConfigured ? "—" : (
                    <StatsRetrySlot request="traffic" slot="unique">
                      {trafficView === null ? (
                        <StatsMetricFailure variant="value" request="traffic" label="방문자" dataComponent="desktop_stats_page_grid_inner_panel-traffic-unique_value_failure" />
                      ) : trafficView.unique}
                    </StatsRetrySlot>
                  )}
                </div>
              </div>
              <div data-component="desktop_stats_page_grid_inner_panel-traffic-session">
                <div className="text-[0.65rem] font-medium text-v3-text-muted">평균 방문 시간</div>
                <div className="text-[1.55rem] font-bold tabular-nums leading-none mt-1">
                  {!posthogConfigured ? "—" : (
                    <StatsRetrySlot request="traffic" slot="session">
                      {trafficView === null ? (
                        <StatsMetricFailure variant="value" request="traffic" label="평균 방문 시간" dataComponent="desktop_stats_page_grid_inner_panel-traffic-session_value_failure" />
                      ) : trafficView.session}
                    </StatsRetrySlot>
                  )}
                </div>
              </div>
            </div>
            <div>
              <div className="text-[0.62rem] font-bold uppercase tracking-wider text-v3-text-muted mb-1.5">
                인기 페이지
              </div>
              <div data-component="desktop_stats_page_grid_inner_panel-traffic-top-pages">
                {!posthogConfigured ? (
                  <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats_page_grid_inner_panel-traffic-top-pages-unavailable" />
                ) : (
                  <StatsRetrySlot request="topPages" slot="list">
                    {topPagesView === null ? (
                      <StatsMetricFailure variant="block" request="topPages" label="인기 페이지" dataComponent="desktop_stats_page_grid_inner_panel-traffic-top-pages_failure" />
                    ) : topPagesView.list}
                  </StatsRetrySlot>
                )}
              </div>
            </div>
            {!posthogConfigured ? (
              <StatsUnavailableValue variant="block" />
            ) : (
              <StatsRetrySlot request="devices" slot="split">
                {devicesView === null ? (
                  <StatsMetricFailure variant="inline" dataComponent="desktop_stats_page_grid_inner_panel-traffic_devices_failure" />
                ) : devicesView.split}
              </StatsRetrySlot>
            )}
          </PanelCard>
        </div>
      </Block>
    </section>
    </StatsRetryScope>
    </StatsPeriodProvider>
  );
}
