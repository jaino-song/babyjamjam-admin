import { redirect } from "next/navigation";

import { Block } from "@/components/app/v3/Block";
import {
  StatsPeriodNotice,
  StatsPeriodSelector,
  StatsPeriodProvider,
  StatsSourceEmpty,
  StatsSourceNotice,
} from "@/components/app/stats/StatsPeriodSelector";
import { Skeleton } from "@/components/ui/skeleton";
import { StatsQueryError } from "@/features/stats/StatsQueryError";
import { loadPostHogStat } from "@/features/stats/load-posthog-stat";
import { getCurrentUser } from "@/lib/auth/cookies";
import { ROLES } from "@/lib/constants/roles";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import {
  getInquiriesSummary,
  getInquiriesDailyTrend,
  getInquiriesHourlyToday,
  getInquiriesByBranch,
  getRecentInquiries,
  formatRelativeKo,
  isPostHogConfigured,
} from "@/lib/observability/posthog";
import {
  parseStatsPeriodParam,
  statsPeriodLabel,
} from "@/lib/observability/stats-period";
import { StatsHero } from "../_components/StatsHero";
import { KpiCard } from "../_components/KpiCard";

export const metadata = { title: "상담 신청 · 통계" };
export const revalidate = 60;

interface InquiriesDetailPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function InquiriesDetailPage({ searchParams }: InquiriesDetailPageProps) {
  const user = await getCurrentUser();
  const isOwner = user?.role === ROLES.owner;
  const branchSlug = isOwner ? null : user?.branchSlug ?? null;

  // Fail-closed: a non-owner without a usable branchSlug would otherwise
  // run PostHog queries with an empty branch filter and see cross-branch
  // inquiries. Block before any fetch.
  if (!isOwner && !branchSlug) {
    redirect("/dashboard");
  }

  const params = searchParams ? await searchParams : {};
  const period = parseStatsPeriodParam(params.period);
  if (period === null) {
    return <StatsPeriodNotice title="상담 통계 기간을 확인해 주세요" dataComponent="desktop_stats-inquiries_page_period-error" />;
  }
  const posthogConfigured = isPostHogConfigured();

  const [summary, daily, hourly, recent] = await Promise.all([
    posthogConfigured ? loadPostHogStat(getInquiriesSummary(branchSlug, period)) : null,
    posthogConfigured ? loadPostHogStat(getInquiriesDailyTrend(period, branchSlug)) : null,
    posthogConfigured ? loadPostHogStat(getInquiriesHourlyToday(branchSlug)) : null,
    posthogConfigured ? loadPostHogStat(getRecentInquiries(10, branchSlug, period)) : null,
  ]);
  const byBranch = posthogConfigured && isOwner ? await loadPostHogStat(getInquiriesByBranch(period)) : [];

  const hasPostHogError = posthogConfigured && [summary, daily, hourly, recent, byBranch].some((value) => value === null);

  // Build selected-range bar data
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
    <StatsPeriodProvider key={period} initialPeriod={period}>
    <section data-component="desktop_stats-inquiries_page" className="flex flex-col gap-6 pb-10">
      <Block name="desktop_stats-inquiries_page_hero" className="shrink-0">
        <StatsHero
          title={isOwner ? "상담 신청 통계" : `${user?.branchName ?? "내 지점"} 상담 신청 통계`}
          subtitle={
            isOwner
              ? "PostHog · 일별/시간대별/지점별/소스별 분석"
              : "PostHog · 일별/시간대별/소스별 분석"
          }
          rightValue={formatDateForDisplay(today)}
          backHref={isOwner ? `/stats?period=${period}` : undefined}
          backLabel={isOwner ? "통계 overview로" : undefined}
          dataComponent="desktop_stats-inquiries_page_hero_content"
        />
      </Block>

      {hasPostHogError && <StatsQueryError dataComponent="desktop_stats-inquiries_page_query-error" />}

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
            isLoading={posthogConfigured && summary === null}
            iconEmoji="📝"
            label="오늘"
            value={posthogConfigured && summary ? summary.today : "—"}
            unit={posthogConfigured && summary ? "건" : undefined}
            tone="success"
            dataComponent="desktop_stats-inquiries_page_kpi_grid_card-today"
          />
          <KpiCard
            isLoading={posthogConfigured && summary === null}
            iconEmoji="📅"
            label="어제"
            value={posthogConfigured && summary ? summary.yesterday : "—"}
            unit={posthogConfigured && summary ? "건" : undefined}
            dataComponent="desktop_stats-inquiries_page_kpi_grid_card-yesterday"
          />
          <KpiCard
            isLoading={posthogConfigured && summary === null}
            iconEmoji="📊"
            label={`${statsPeriodLabel(period)} 합계`}
            value={posthogConfigured && summary ? summary.selectedRange.total : "—"}
            unit={posthogConfigured && summary ? "건" : undefined}
            meta={posthogConfigured && summary ? `평균 ${summary.selectedRange.average.toFixed(1)}건/일` : undefined}
            dataComponent="desktop_stats-inquiries_page_kpi_grid_card-week"
          />
          <KpiCard
            isLoading={posthogConfigured && summary === null}
            iconEmoji="🔀"
            label={`전환율 (${statsPeriodLabel(period)})`}
            value={posthogConfigured && summary ? summary.selectedRange.conversionRate.toFixed(1) : "—"}
            unit={posthogConfigured && summary ? "%" : undefined}
            dataComponent="desktop_stats-inquiries_page_kpi_grid_card-conversion"
          />
          <KpiCard
            isLoading={posthogConfigured && summary === null}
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
          className="animate-v3-slide-up bg-white rounded-[calc(28px*var(--glint-ui-scale,1))] shadow-v3 p-6"
        >
          <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-4">
            <h3 className="text-[calc(0.95rem*var(--glint-ui-text-scale,1))] font-bold text-v3-text">일별 상담 신청 ({statsPeriodLabel(period)})</h3>
            <span className="text-[calc(0.6rem*var(--glint-ui-text-scale,1))] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
              PostHog
            </span>
            <div className="ml-auto text-[calc(0.7rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
              {!posthogConfigured ? "—" : summary === null ? (
                <Skeleton data-component="desktop_stats-inquiries_page_daily_card_total-skeleton" className="h-4 w-16" />
              ) : `총 ${summary.selectedRange.total}건`}
            </div>
          </header>
          {!posthogConfigured ? (
            <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-inquiries_page_daily-unavailable" />
          ) : daily === null ? (
            <Skeleton data-component="desktop_stats-inquiries_page_daily_card_skeleton" className="h-32 w-full" />
          ) : daily.every((point) => point.count === 0) ? (
              <p className="text-center py-10 text-[calc(0.85rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
              {statsPeriodLabel(period)} 상담 신청이 없어요.
            </p>
          ) : (
            <>
              <div className="flex items-end gap-1.5 h-[calc(160px*var(--glint-ui-scale,1))]">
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
              <div className="mt-2 flex justify-between text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
                <span>{formatDateForDisplay(selectedRange[0].date)}</span>
                <span>{formatDateForDisplay(selectedRange[Math.floor((period - 1) / 2)].date)}</span>
                <span className="text-v3-primary font-semibold">오늘 ({selectedRange[period - 1].count})</span>
              </div>
            </>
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
          className="animate-v3-slide-up bg-white rounded-[calc(28px*var(--glint-ui-scale,1))] shadow-v3 p-6"
        >
          <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-3">
            <h3 className="text-[calc(0.95rem*var(--glint-ui-text-scale,1))] font-bold text-v3-text">오늘 시간대별</h3>
            <span className="text-[calc(0.6rem*var(--glint-ui-text-scale,1))] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
              PostHog
            </span>
          </header>
          {!posthogConfigured ? (
            <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-inquiries_page_breakdown_hourly-unavailable" />
          ) : hourly === null ? (
            <Skeleton data-component="desktop_stats-inquiries_page_breakdown_hourly-card_skeleton" className="h-32 w-full" />
          ) : hourly.every((p) => p.count === 0) ? (
            <p className="text-center py-6 text-[calc(0.85rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
              오늘은 아직 상담 신청이 없어요.
            </p>
          ) : (
            <>
              <div className="flex items-end gap-[calc(3px*var(--glint-ui-scale,1))] h-[calc(110px*var(--glint-ui-scale,1))]">
                {hourly.map((p) => {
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
              <div className="mt-1.5 flex justify-between text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
                <span>00시</span>
                <span>06시</span>
                <span>12시</span>
                <span>18시</span>
              </div>
            </>
          )}
        </div>

        {/* By branch — owner only */}
        {isOwner && (
          <div
            data-component="desktop_stats-inquiries_page_breakdown_branch-card"
            className="animate-v3-slide-up bg-white rounded-[calc(28px*var(--glint-ui-scale,1))] shadow-v3 p-6"
          >
            <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-3">
              <h3 className="text-[calc(0.95rem*var(--glint-ui-text-scale,1))] font-bold text-v3-text">지점별 분포 ({statsPeriodLabel(period)})</h3>
              <span className="text-[calc(0.6rem*var(--glint-ui-text-scale,1))] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
                PostHog
              </span>
            </header>
            {!posthogConfigured ? (
              <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-inquiries_page_breakdown_branch-unavailable" />
            ) : byBranch === null ? (
              <Skeleton data-component="desktop_stats-inquiries_page_breakdown_branch-card_skeleton" className="h-32 w-full" />
            ) : byBranch.length === 0 ? (
              <p className="text-center py-6 text-[calc(0.85rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
                지점별 데이터가 아직 없어요.
              </p>
            ) : (
              <div className="space-y-2">
                {byBranch.slice(0, 6).map((b) => (
                  <div key={b.branchSlug} className="flex items-center gap-3">
                    <span className="w-[calc(120px*var(--glint-ui-scale,1))] truncate text-[calc(0.78rem*var(--glint-ui-text-scale,1))] font-medium">
                      {b.branchSlug}
                    </span>
                    <div className="flex-1 h-5 rounded-md bg-v3-dim-white overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-v3-primary to-blue-700"
                        style={{ width: `${(b.count / maxBranch) * 100}%` }}
                      />
                    </div>
                    <span className="w-10 text-right text-[calc(0.78rem*var(--glint-ui-text-scale,1))] font-semibold tabular-nums">
                      {b.count}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Block>

      <Block name="desktop_stats-inquiries_page_recent">
        <div
          data-component="desktop_stats-inquiries_page_recent_card"
          className="animate-v3-slide-up bg-white rounded-[calc(28px*var(--glint-ui-scale,1))] shadow-v3 p-6"
        >
          <header className="flex items-center gap-2.5 pb-3.5 border-b border-v3-border mb-3">
            <h3 className="text-[calc(0.95rem*var(--glint-ui-text-scale,1))] font-bold text-v3-text">최근 상담 신청</h3>
            <span className="text-[calc(0.6rem*var(--glint-ui-text-scale,1))] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 bg-purple-100 text-purple-700">
              PostHog
            </span>
            <span className="ml-auto text-[calc(0.65rem*var(--glint-ui-text-scale,1))] font-mono text-v3-text-muted">
              PII 마스킹 적용
            </span>
          </header>
          {!posthogConfigured ? (
            <StatsSourceEmpty source="PostHog" dataComponent="desktop_stats-inquiries_page_recent-unavailable" />
          ) : recent === null ? (
            <Skeleton data-component="desktop_stats-inquiries_page_recent_card_skeleton" className="h-32 w-full" />
          ) : recent.length === 0 ? (
            <p className="text-center py-8 text-[calc(0.85rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
              {statsPeriodLabel(period)} 상담 신청이 없어요.
            </p>
          ) : (
            <table className="w-full text-[calc(0.82rem*var(--glint-ui-text-scale,1))]">
              <thead>
                <tr className="bg-v3-dim-white border-b border-v3-border">
                  <th className="text-left font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">신청 ID</th>
                  <th className="text-left font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">지점</th>
                  <th className="text-left font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">경로</th>
                  <th className="text-right font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">시간</th>
                  <th className="text-right font-semibold uppercase tracking-wider text-[calc(0.65rem*var(--glint-ui-text-scale,1))] text-v3-text-muted px-3 py-2.5">디바이스</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((r, i) => (
                  <tr
                    key={`${r.distinctId}-${i}`}
                    data-component="desktop_stats-inquiries_page_recent_card_body_row"
                    className="border-b border-v3-border last:border-0 hover:bg-v3-dim-white"
                  >
                    <td className="px-3 py-3 font-mono text-[calc(0.72rem*var(--glint-ui-text-scale,1))] text-v3-text-muted">
                      #{r.distinctId}
                    </td>
                    <td className="px-3 py-3">{r.branchSlug ?? "—"}</td>
                    <td className="px-3 py-3 truncate max-w-[calc(260px*var(--glint-ui-scale,1))]">
                      {r.pathname ?? "—"}
                      {r.source ? ` · ${r.source}` : ""}
                    </td>
                    <td className="px-3 py-3 text-right text-v3-text-muted text-[calc(0.75rem*var(--glint-ui-text-scale,1))]">
                      {new Date(r.timestamp).toLocaleTimeString("ko-KR", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                    <td className="px-3 py-3 text-right text-[calc(0.75rem*var(--glint-ui-text-scale,1))]">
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
          )}
        </div>
      </Block>
    </section>
    </StatsPeriodProvider>
  );
}
