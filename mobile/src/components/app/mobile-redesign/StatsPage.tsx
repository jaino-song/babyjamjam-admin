"use client";

import {
  AlertTriangle,
  ClipboardList,
  MousePointer2,
  TrafficCone,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { SlidingCard } from "@/components/app/mobile-redesign/sliding-card";
import { StatsPeriodSelector } from "@/components/app/mobile-redesign/StatsPeriodSelector";
import {
  formatNumber,
  formatPercent,
  StatsReport,
  type StatsReportStatus,
  STATS_PILL_WIDTH_CLASS,
  StatsPillValue,
} from "@/components/app/mobile-redesign/StatsReportPanels";
import {
  SettingsListCard,
  SettingsListItem,
} from "@/components/app/mobile-redesign/settings/SettingsListCard";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { StatusPill } from "@/components/app/ui/status-badge";
import { Button } from "@/components/ui/button";
import { getStatsView } from "@/lib/api/stats";
import type { StatsViewData, StatsViewResponse } from "@/lib/observability/stats-server";
import {
  DEFAULT_STATS_PERIOD,
  getEffectiveStatsPeriod,
  parseStatsPeriodParam,
  reconcileOptimisticStatsPeriod,
  type StatsPeriod,
} from "@/lib/observability/stats-period";
import { useInitialUser } from "@/providers/UserProvider";

import "@/components/app/mobile-redesign/redesign.css";

const PAGE_BASE = "mobile_stats_page";
const SLIDING_BASE = `${PAGE_BASE}_screen_content_sliding-card`;
const LIST_BASE = `${SLIDING_BASE}_stage_list-pane_stats-list`;
const DETAIL_BASE = `${SLIDING_BASE}_stage_detail-pane_body`;

type DetailView = Exclude<keyof StatsViewData, "overview">;

interface StatsListDefinition {
  id: DetailView;
  title: string;
  subtitle: string;
  icon: LucideIcon;
}

const STATS_LIST: readonly StatsListDefinition[] = [
  { id: "errors", title: "오류", subtitle: "Sentry 미해결 이슈와 발생 추이", icon: AlertTriangle },
  { id: "inquiries", title: "상담", subtitle: "상담 문의와 전환 흐름", icon: ClipboardList },
  { id: "funnel", title: "페이지 이동", subtitle: "페이지별 조회와 이동 경로", icon: MousePointer2 },
  { id: "traffic", title: "트래픽", subtitle: "페이지뷰와 방문자 분석", icon: TrafficCone },
];

function DetailContent({
  view,
  period,
  onPeriodChange,
  children,
}: {
  view: DetailView;
  period: StatsPeriod;
  onPeriodChange: (period: StatsPeriod) => void;
  children: ReactNode;
}): ReactElement {
  const definition = STATS_LIST.find((item) => item.id === view) ?? STATS_LIST[0];
  const Icon = definition.icon;
  return (
    <div data-component={`${DETAIL_BASE}_${view}`} data-source-component="DetailContent" className="flex min-h-full flex-col gap-[calc(18px*var(--glint-ui-scale,1))]">
      <section data-component={`${DETAIL_BASE}_${view}_hero`} className="flex items-center gap-[calc(12px*var(--glint-ui-scale,1))]">
        <span data-component={`${DETAIL_BASE}_${view}_hero_icon`} className="flex h-[calc(46px*var(--glint-ui-scale,1))] w-[calc(46px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-[calc(14px*var(--glint-ui-scale,1))] bg-v3-primary-light text-v3-primary" aria-hidden="true"><Icon className="h-[calc(20px*var(--glint-ui-scale,1))] w-[calc(20px*var(--glint-ui-scale,1))]" strokeWidth={2.25} /></span>
        <span data-component={`${DETAIL_BASE}_${view}_hero_copy`} className="flex min-w-0 flex-1 flex-col gap-[calc(4px*var(--glint-ui-scale,1))]"><h2 data-component={`${DETAIL_BASE}_${view}_hero_copy_title`} className="text-[calc(0.94rem*var(--glint-ui-scale,1))] font-bold leading-[calc(1.25rem*var(--glint-ui-scale,1))] text-v3-dark">{definition.title} 통계</h2><p data-component={`${DETAIL_BASE}_${view}_hero_copy_description`} className="text-[calc(0.7rem*var(--glint-ui-scale,1))] leading-[calc(1.05rem*var(--glint-ui-scale,1))] text-v3-text-muted">{definition.subtitle}</p></span>
      </section>
      <StatsPeriodSelector dataComponent={`${DETAIL_BASE}_${view}_period-selector`} variant="outline" period={period} onChange={onPeriodChange} />
      {children}
    </div>
  );
}

// Only called once the load has settled: with no response here the request failed, which is not "not connected".
function detailStatus(view: DetailView, response: StatsViewResponse<DetailView> | undefined): { label: string; variant: "success" | "warning" | "info" } {
  if (!response) return { label: "조회 오류", variant: "warning" };
  if (response.state === "unavailable") return { label: "연결 필요", variant: "warning" };
  if (response.state === "error") return { label: "조회 오류", variant: "warning" };
  return { label: view === "errors" ? "Sentry" : "PostHog", variant: "info" };
}

export function StatsPage({ view = "overview" }: { view?: keyof StatsViewData }): ReactElement {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const user = useInitialUser();
  const isOwner = user?.role === "owner";
  const branchSlug = (user as (typeof user & { branchSlug?: string | null }) | null)?.branchSlug ?? null;
  const urlPeriod = parseStatsPeriodParam(params.get("period")) ?? DEFAULT_STATS_PERIOD;
  const [optimisticSelection, setOptimisticSelection] = useState<{
    period: StatsPeriod;
    sourcePeriod: StatsPeriod;
  } | null>(null);
  const periodRef = useRef<StatsPeriod>(urlPeriod);
  const optimisticPeriod = reconcileOptimisticStatsPeriod(urlPeriod, optimisticSelection);
  /* eslint-disable react-hooks/set-state-in-effect -- Clear the optimistic selection once the URL is authoritative. */
  useEffect(() => {
    if (optimisticSelection && optimisticPeriod === null) {
      setOptimisticSelection(null);
    }
  }, [optimisticPeriod, optimisticSelection]);
  /* eslint-enable react-hooks/set-state-in-effect */
  const period = getEffectiveStatsPeriod(urlPeriod, optimisticPeriod);
  useEffect(() => {
    periodRef.current = period;
  }, [period]);
  const visibleStatsList = isOwner ? STATS_LIST : STATS_LIST.filter((item) => item.id === "inquiries");
  const requestedDetailView = view !== "overview" ? view : (STATS_LIST.some((item) => item.id === params.get("item")) ? params.get("item") as DetailView : null);
  const detailView: DetailView | null = isOwner || requestedDetailView === "inquiries" ? requestedDetailView : null;
  const overviewQuery = useQuery<StatsViewResponse<"overview"> | StatsViewResponse<"inquiries">>({ queryKey: ["stats", isOwner ? "overview" : "inquiries", period, user?.id ?? null, user?.role ?? null, branchSlug], queryFn: () => isOwner ? getStatsView("overview", period) : getStatsView("inquiries", period), enabled: detailView === null || isOwner, staleTime: 60_000 });
  const detailQuery = useQuery({ queryKey: ["stats", detailView, period, user?.id ?? null, user?.role ?? null, branchSlug], queryFn: () => getStatsView(detailView as DetailView, period), enabled: detailView !== null, staleTime: 60_000 });
  const overview = isOwner ? overviewQuery.data?.data as StatsViewData["overview"] | null | undefined : null;
  const branchInquirySummary = !isOwner ? (overviewQuery.data?.data as StatsViewData["inquiries"] | null | undefined)?.summary : null;
  const handlePeriodChange = (nextPeriod: StatsPeriod) => {
    setOptimisticSelection(nextPeriod === urlPeriod
      ? null
      : { period: nextPeriod, sourcePeriod: urlPeriod });
    periodRef.current = nextPeriod;
    const nextParams = new URLSearchParams(params.toString());
    nextParams.set("period", String(nextPeriod));
    router.replace(`${pathname}?${nextParams.toString()}`, { scroll: false });
  };
  // The rows are known from the role alone; only the figures wait for the overview. A branch user opened
  // straight on the inquiry detail reads the same cached response through the detail query.
  const isStatsSourcePending = (query: { isLoading: boolean; isPaused: boolean; data: unknown }) => query.isLoading || (query.isPaused && query.data === undefined);
  const isListPending = !overview && !branchInquirySummary
    && (isStatsSourcePending(overviewQuery) || (!isOwner && detailView === "inquiries" && isStatsSourcePending(detailQuery)));
  const list = <SettingsListCard data-component={LIST_BASE} title="운영 통계" count={visibleStatsList.length} subtitle="실시간 운영 지표를 한눈에 확인할 수 있어요.">
    <StatsPeriodSelector dataComponent={`${LIST_BASE}_period-selector`} period={period} onChange={handlePeriodChange} />
    {visibleStatsList.map((definition) => {
      const value = isListPending ? null : definition.id === "errors" ? formatNumber(overview?.errors?.openCount) : definition.id === "inquiries" ? formatNumber(overview?.inquiries?.selectedRange.total ?? overview?.inquiries?.sevenDayTotal ?? branchInquirySummary?.selectedRange.total ?? branchInquirySummary?.sevenDayTotal) : definition.id === "funnel" ? formatPercent(overview?.funnel?.conversionRate) : formatNumber(overview?.traffic?.selectedRange.total.pv ?? overview?.traffic?.today.pv);
      return <SettingsListItem key={definition.id} data-component={`${LIST_BASE}_item-${definition.id}`} icon={definition.icon} title={definition.title} subtitle={definition.subtitle} ariaLabel={`${definition.title} 통계 보기`} isSelected={detailView === definition.id} onSelect={() => { const nextParams = new URLSearchParams(params.toString()); nextParams.set("period", String(periodRef.current)); router.push(`/stats/${definition.id}?${nextParams.toString()}`, { scroll: false }); }} control={<StatusPill data-component={`${LIST_BASE}_item-${definition.id}_trailing_control_value`} variant={overviewQuery.data?.state === "ready" ? "primary" : "neutral"} aria-busy={isListPending || undefined} className={`flex ${STATS_PILL_WIDTH_CLASS} !rounded-[calc(999px*var(--glint-ui-scale,1))] !px-[calc(4px*var(--glint-ui-scale,1))] !py-[calc(4px*var(--glint-ui-scale,1))] !text-[calc(0.62rem*var(--glint-ui-scale,1))]`}><StatsPillValue dataComponent={`${LIST_BASE}_item-${definition.id}_trailing_control_value`} value={value} /></StatusPill>} controlReserveClassName={STATS_PILL_WIDTH_CLASS} wrapSubtitle />;
    })}
    {overviewQuery.isError ? <div data-component={`${LIST_BASE}_error`} data-slot="stats-overview-error" className="flex items-center justify-between gap-2 rounded-[calc(14px*var(--glint-ui-scale,1))] border border-[#818b98] bg-transparent p-3 text-[calc(0.68rem*var(--glint-ui-scale,1))] text-v3-text-muted"><span>통계 개요를 불러오지 못했습니다.</span><Button type="button" variant="outline" size="sm" onClick={() => void overviewQuery.refetch()} data-component={`${LIST_BASE}_retry`}>다시 시도</Button></div> : null}
  </SettingsListCard>;

  let detail: ReactNode = null;
  if (detailView) {
    const response = detailQuery.data as StatsViewResponse<DetailView> | undefined;
    // A load paused offline with nothing cached is still loading: not a failure, not "not connected".
    const isDetailLoading = detailQuery.isLoading || (detailQuery.isPaused && response === undefined);
    const status = isDetailLoading ? null : detailStatus(detailView, response);
    const data = detailQuery.data?.data;
    // The report stays one element from the first render to the last; only its figures arrive.
    const showReport = isDetailLoading || (response !== undefined && Boolean(data));
    const staleNotice = !isDetailLoading && response !== undefined && detailQuery.isError
      ? <QueryErrorState dataComponent={`${DETAIL_BASE}_${detailView}_stale-error`} size="inline" title="최신 정보를 불러오지 못했습니다" onRetry={() => void detailQuery.refetch()} isRetrying={detailQuery.isFetching} />
      : null;
    const unavailableMessage = response?.state === "unavailable" ? "데이터 연결이 필요합니다." : "통계 데이터를 불러오지 못했습니다.";
    // Settled without figures: the report keeps its pending layout, and its chart slot carries the message and retry.
    const reportStatus: StatsReportStatus | null = showReport ? null : { message: unavailableMessage, onRetry: () => void detailQuery.refetch(), dataComponent: `${DETAIL_BASE}_${detailView}_unavailable`, retryDataComponent: `${DETAIL_BASE}_${detailView}_retry` };
    detail = <DetailContent view={detailView} period={period} onPeriodChange={handlePeriodChange}>{staleNotice}<StatsReport view={detailView} base={DETAIL_BASE} period={period} data={isDetailLoading ? undefined : data ?? undefined} status={reportStatus} /></DetailContent>;
    return <section data-component={PAGE_BASE} data-slot="messages-page" data-page={`stats-${detailView}`} className="messages-page flex min-h-0 w-full flex-1"><div data-component={`${PAGE_BASE}_screen`} className="relative flex min-h-0 w-full flex-1 overflow-hidden"><div data-component={`${PAGE_BASE}_screen_content`} data-slot="messages-content" className="shell-content relative min-h-0 flex-1 flex-col gap-[calc(8px*var(--glint-ui-scale,1))] !overflow-hidden"><SlidingCard data-component={SLIDING_BASE} open onBack={() => router.replace(`/stats?period=${periodRef.current}`, { scroll: false })} backLabel="운영 통계" detailKey={detailView} list={list} detail={detail} detailHeaderTrailing={status ? <StatusPill data-component={`${SLIDING_BASE}_stage_detail-pane_header_status`} variant={status.variant} className="!rounded-[calc(999px*var(--glint-ui-scale,1))] !px-[calc(8px*var(--glint-ui-scale,1))] !py-[calc(4px*var(--glint-ui-scale,1))] !text-[calc(0.62rem*var(--glint-ui-scale,1))]">{status.label}</StatusPill> : undefined} /></div></div></section>;
  }

  return <section data-component={PAGE_BASE} data-slot="messages-page" data-page="stats" className="messages-page flex min-h-0 w-full flex-1"><div data-component={`${PAGE_BASE}_screen`} className="relative flex min-h-0 w-full flex-1 overflow-hidden"><div data-component={`${PAGE_BASE}_screen_content`} data-slot="messages-content" className="shell-content relative min-h-0 flex-1 flex-col gap-[calc(8px*var(--glint-ui-scale,1))] !overflow-hidden"><SlidingCard data-component={SLIDING_BASE} open={false} onBack={() => router.replace(`/stats?period=${periodRef.current}`, { scroll: false })} backLabel="운영 통계" detailKey={null} list={list} detail={null} /></div></div></section>;
}
