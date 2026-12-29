"use client";

import { ArrowRight, FileBarChart, Gauge } from "lucide-react";
import { createContext, useContext, type CSSProperties, type ReactElement, type ReactNode } from "react";

import { InfoCard } from "@/components/app/v3/InfoCard";
import { InfoRow } from "@/components/app/v3/InfoRow";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { StatsPeriod } from "@/lib/observability/stats-period";
import type { StatsViewData } from "@/lib/observability/stats-server";

// Class names are written out in full: Tailwind finds them by scanning the source text, so a name
// assembled from a template string is never generated and the element would get no size at all.
// The skeletons are blocks exactly one line of the text they stand in for tall, the same block the loaded
// text forms: an inline box aligned to the middle would stretch the line and move what sits below it.
const VALUE_SKELETON_CLASS = "block h-[1lh] w-[calc(44px*var(--glint-ui-scale,1))]";
const LABEL_SKELETON_CLASS = "block h-[1lh] w-[calc(110px*var(--glint-ui-scale,1))]";
// Three rows tall: variable lists scroll inside this block so the card never changes height.
const ROWS_VIEWPORT_CLASS = "h-[calc(200px*var(--glint-ui-scale,1))] overflow-y-auto overscroll-contain";
const SKELETON_ROW_COUNT = 4;
// A chart frame is one fixed height in every state (pending, settled without figures, loaded): its 0.75rem top and
// bottom padding leave a box (76px tallest bar + 0.25rem gap + 0.75rem label), which the skeleton, the status slot
// and the bars all fit, so the content can scroll or clip but never stretch the frame and push what sits below.
// The padding, gap and label are rem like their classes (py-3, gap-1, h-3), so the heights are written in rem too and
// grow with a larger root font size instead of clipping the bars: 92px box and 116px frame at 16px.
const CHART_FRAME_CLASS = "flex h-[calc(76px_+_2.5rem)] shrink-0 items-end gap-1.5 overflow-hidden rounded-[calc(12px*var(--glint-ui-scale,1))] bg-white px-2 py-3";
const CHART_SLOT_HEIGHT_CLASS = "h-[calc(76px_+_1rem)]";
// A dash standing in for a figure fills the width its skeleton had, right-aligned, so a row's value sits in the
// same place pending and settled without figures.
const VALUE_DASH_CLASS = `${VALUE_SKELETON_CLASS} text-right`;

// The overview pill keeps this width from pending to loaded and the row reserves the same width, so the
// subtitle never sits under it. Written out in full so Tailwind generates it.
// Sized in rem like the pill's type (0.62rem), so a larger root font size grows the box with the text.
export const STATS_PILL_WIDTH_CLASS = "w-[calc(3.5rem*var(--glint-ui-scale,1))]";
// The pill's skeleton is one line of its type tall, set explicitly like the text's own leading: the
// badge's leading is dropped when its text size is overridden, so an inherited height would be taller.
const PILL_VALUE_SKELETON_CLASS = "block h-[calc(0.62rem*var(--glint-ui-scale,1))] w-[calc(2.75rem*var(--glint-ui-scale,1))]";
// The figure's line gets the same explicit height as its skeleton: both resolve through one length, so the
// pill is the same height pending and loaded instead of a line box rounding a sixty-fourth of a pixel apart.
const PILL_TEXT_LINE_CLASS = "block h-[calc(0.62rem*var(--glint-ui-scale,1))] leading-[calc(0.62rem*var(--glint-ui-scale,1))]";
// Characters the pill shows at its normal size; a longer value shrinks its type to fit, never clips.
const STATS_PILL_FIT_CHARS = 8;

export function formatNumber(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("ko-KR") : "—";
}

export function formatPercent(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(1)}%` : "—";
}

function formatConversionRate(value: number | null | undefined): string {
  return value === null ? "집계 불가" : formatPercent(value);
}

function relativeTime(value: string | null | undefined): string {
  if (!value) return "—";
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "—";
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return "방금 전";
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.floor(hours / 24)}일 전`;
}

/**
 * Set once a report's load has settled without figures (no connection, or a failed request). The report keeps
 * the elements and sizes it had while pending; its figures read "—" and one slot carries the message and retry.
 */
export interface StatsReportStatus {
  message: string;
  onRetry: () => void;
  dataComponent: string;
  retryDataComponent: string;
}

const ReportStatusContext = createContext<StatsReportStatus | null>(null);

const STATUS_HINT = "서버에 설정된 Sentry/PostHog 연결 상태를 확인해 주세요.";
const NO_FIGURES_NOTE = "표시할 데이터가 없습니다.";

function ValueSkeleton({ className = VALUE_SKELETON_CLASS }: { className?: string }): ReactElement {
  return <Skeleton aria-hidden="true" data-slot="stats-value-skeleton" className={className} />;
}

/** A figure still being fetched; once the report has settled without it, a dash on the same one line. */
function PendingValue(): ReactElement {
  return useContext(ReportStatusContext) ? <span data-slot="stats-value-dash" className={VALUE_DASH_CLASS}>—</span> : <ValueSkeleton />;
}

/**
 * The message and retry of a settled report, in the room its chart (or step list) held while pending: the same
 * box as that skeleton, scrolling inside when the text is longer than it, so nothing around it moves. The retry
 * comes before the hint so it is never the part that scrolls out of sight; the padding keeps its focus ring inside.
 */
function StatusSlot({ status, heightClass = "h-full min-h-[92px]" }: { status: StatsReportStatus; heightClass?: string }): ReactElement {
  return (
    <div
      data-component={status.dataComponent}
      data-slot="stats-report-status"
      role="region"
      aria-label="통계 연결 상태"
      tabIndex={0}
      className={`flex ${heightClass} w-full shrink-0 flex-col items-center gap-2 overflow-y-auto overscroll-contain p-1 text-center`}
    >
      <div className="flex items-center gap-1.5"><Gauge aria-hidden="true" className="h-4 w-4 shrink-0 text-v3-text-muted" /><p className="text-[calc(0.74rem*var(--glint-ui-scale,1))] font-semibold text-v3-dark">{status.message}</p></div>
      <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={status.onRetry} data-component={status.retryDataComponent}>다시 시도</Button>
      <p className="text-[calc(0.68rem*var(--glint-ui-scale,1))] text-v3-text-muted">{STATUS_HINT}</p>
    </div>
  );
}

/** The figure inside an overview pill: one fixed line, scaled down (not cut off) when it is long. */
export function StatsPillValue({ dataComponent, value }: { dataComponent: string; value: string | null }): ReactElement {
  if (value === null) return <ValueSkeleton className={PILL_VALUE_SKELETON_CLASS} />;
  const shrink = value.length > STATS_PILL_FIT_CHARS ? STATS_PILL_FIT_CHARS / value.length : 1;
  return (
    <span
      data-component={`${dataComponent}_text`}
      data-slot="stats-pill-text"
      title={shrink < 1 ? value : undefined}
      className={`${PILL_TEXT_LINE_CLASS} whitespace-nowrap text-[calc(0.62rem*var(--glint-ui-scale,1)*var(--stats-pill-fit,1))]`}
      style={shrink < 1 ? ({ "--stats-pill-fit": shrink.toFixed(3) } as CSSProperties) : undefined}
    >
      {value}
    </span>
  );
}

function ReportCard({
  dataComponent,
  title,
  pending = false,
  status = null,
  children,
}: {
  dataComponent: string;
  title: string;
  pending?: boolean;
  status?: StatsReportStatus | null;
  children: ReactNode;
}): ReactElement {
  return (
    <ReportStatusContext.Provider value={status}>
    <section
      data-component={dataComponent}
      data-slot="stats-report-card"
      aria-busy={pending || undefined}
      data-pending={pending ? "" : undefined}
      className="flex flex-1 flex-col gap-3 rounded-[calc(18px*var(--glint-ui-scale,1))] border border-[#818b98] bg-transparent [&_.bg-v3-dim-white]:border [&_.bg-v3-dim-white]:border-[#818b98] [&_.bg-v3-dim-white]:bg-transparent p-[calc(16px*var(--glint-ui-scale,1))]"
    >
      <div className="flex items-center gap-2">
        <FileBarChart className="h-4 w-4 text-v3-primary" />
        <h3 className="text-[calc(0.7rem*var(--glint-ui-scale,1))] font-bold uppercase tracking-[0.08em] text-v3-text-muted">{title}</h3>
      </div>
      {pending ? <span role="status" aria-label="데이터를 불러오는 중" className="sr-only" /> : null}
      {children}
    </section>
    </ReportStatusContext.Provider>
  );
}

interface MetricRow {
  id: string;
  label: string;
  /** null while the figure is still being fetched. */
  value: string | null;
}

// Same markup as the settings PolicyInfoRows, which only takes text values.
function MetricRows({ rows, dataComponent }: { rows: readonly MetricRow[]; dataComponent: string }): ReactElement {
  return (
    <section
      data-component={dataComponent}
      data-slot="info-card"
      data-source-component="StatsMetricRows"
      className="info-card !rounded-[calc(18px*var(--glint-ui-scale,1))] !px-[calc(16px*var(--glint-ui-scale,1))] !py-[calc(14px*var(--glint-ui-scale,1))]"
    >
      <div
        data-component={`${dataComponent}_title`}
        data-slot="info-card-title"
        className="info-card-title !mb-[calc(8px*var(--glint-ui-scale,1))] !text-[calc(0.6rem*var(--glint-ui-scale,1))]"
      >
        핵심 지표
      </div>
      {rows.map((row) => (
        <div
          key={row.id}
          data-component={`${dataComponent}_${row.id}`}
          data-slot="info-row"
          className="info-row !gap-[calc(12px*var(--glint-ui-scale,1))] !py-[calc(8px*var(--glint-ui-scale,1))] !text-[calc(0.78rem*var(--glint-ui-scale,1))]"
        >
          <span data-component={`${dataComponent}_${row.id}_label`} data-slot="info-row-label" className="info-row-label">{row.label}</span>
          {/* The value takes all the width the label leaves, in every state, with its text right-aligned inside. */}
          <span data-component={`${dataComponent}_${row.id}_value`} data-slot="info-row-value" className="info-row-value min-w-0 flex-1">
            <span data-slot="info-row-value-text" className="flex min-w-0 justify-end text-right">
              {row.value === null ? <PendingValue /> : row.value}
            </span>
          </span>
        </div>
      ))}
    </section>
  );
}

function BarSeries({
  values,
  labels,
  color = "bg-v3-primary",
  dataComponent,
}: {
  /** undefined while the series is still being fetched. */
  values: readonly number[] | undefined;
  labels?: readonly string[];
  color?: string;
  dataComponent: string;
}): ReactElement {
  const status = useContext(ReportStatusContext);
  const frameClass = CHART_FRAME_CLASS;
  if (values === undefined) {
    // Settled without figures: the same frame, holding the message and retry in the box the skeleton filled.
    if (status) {
      return (
        <div data-component={dataComponent} data-source-component="BarSeries" className={frameClass}>
          <StatusSlot status={status} heightClass={CHART_SLOT_HEIGHT_CLASS} />
        </div>
      );
    }
    return (
      <div data-component={dataComponent} data-source-component="BarSeries" data-pending="" className={frameClass}>
        <Skeleton aria-hidden="true" data-slot="stats-chart-skeleton" className={`${CHART_SLOT_HEIGHT_CLASS} w-full rounded-[calc(8px*var(--glint-ui-scale,1))]`} />
      </div>
    );
  }
  const max = Math.max(1, ...values);
  const labelCount = values.length > 7 ? Math.min(6, values.length) : values.length;
  const labelIndexes = new Set(Array.from({ length: labelCount }, (_, index) => labelCount <= 1 ? 0 : Math.round((index * (values.length - 1)) / (labelCount - 1))));
  const compactLabel = (label: string | undefined): string => label ? label.replace(/^(\d{4})-/, "").replace("-", ".") : "";
  return (
    <div data-component={dataComponent} data-source-component="BarSeries" className={frameClass}>
      {values.length === 0
        ? <span className="m-auto text-[calc(0.68rem*var(--glint-ui-scale,1))] text-v3-text-muted">데이터가 없습니다.</span>
        : values.map((value, index) => (
          <span key={`${labels?.[index] ?? index}`} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1">
            <span className={`w-full max-w-4 rounded-t ${color}`} style={{ height: `${Math.max(4, (value / max) * 76)}px` }} title={labels?.[index] ?? undefined} />
            <small className="h-3 w-full truncate text-center text-[calc(0.55rem*var(--glint-ui-scale,1))] text-v3-text-muted">{labelIndexes.has(index) ? compactLabel(labels?.[index]) : ""}</small>
          </span>
        ))}
    </div>
  );
}

function SkeletonRows(): ReactElement {
  return (
    <>
      {Array.from({ length: SKELETON_ROW_COUNT }).map((_, index) => (
        <div key={index} data-slot="stats-row-skeleton" aria-hidden="true" className="flex items-center justify-between py-2.5 border-b border-v3-border last:border-b-0">
          <span className="text-[0.8rem]"><Skeleton className={LABEL_SKELETON_CLASS} /></span>
          <span className="text-[0.8rem]"><Skeleton className={VALUE_SKELETON_CLASS} /></span>
        </div>
      ))}
    </>
  );
}

// A fixed-height block for rows whose count the server decides, so the card keeps one size from
// the first render to the last. It is focusable so keyboard users can scroll it.
function RowsViewport({ label, pending, children }: { label: string; pending: boolean; children: ReactNode }): ReactElement {
  const settledWithoutFigures = useContext(ReportStatusContext) !== null;
  return (
    <div role="region" aria-label={label} tabIndex={0} data-slot="stats-rows-viewport" className={ROWS_VIEWPORT_CLASS}>
      {pending ? (settledWithoutFigures ? <EmptyNote>{NO_FIGURES_NOTE}</EmptyNote> : <SkeletonRows />) : children}
    </div>
  );
}

function EmptyNote({ children }: { children: ReactNode }): ReactElement {
  return <p className="text-[calc(0.68rem*var(--glint-ui-scale,1))] text-v3-text-muted">{children}</p>;
}

// The explanation always owns the same room at the end of the report, so it appearing when the figures
// arrive moves nothing above it. Longer text scrolls inside the slot instead of being clipped.
function ConversionNote({ dataComponent, visible }: { dataComponent: string; visible: boolean }): ReactElement {
  return (
    <div
      data-component={dataComponent}
      data-slot="stats-conversion-note"
      role={visible ? "region" : undefined}
      aria-label={visible ? "전환율 안내" : undefined}
      tabIndex={visible ? 0 : undefined}
      className="h-[calc(88px*var(--glint-ui-scale,1))] overflow-y-auto overscroll-contain"
    >
      {visible ? <p className="rounded-[calc(12px*var(--glint-ui-scale,1))] bg-white p-3 text-[calc(0.68rem*var(--glint-ui-scale,1))] leading-relaxed text-v3-text-muted">지점별 가격표 조회 수를 확인할 수 없어 전환율을 집계할 수 없습니다.</p> : null}
    </div>
  );
}

interface ReportProps<V extends keyof StatsViewData> {
  base: string;
  period: StatsPeriod;
  /** undefined while the response is still being fetched. */
  data: StatsViewData[V] | undefined;
  /** Set once the load has settled without data; the report keeps its pending layout and shows this. */
  status?: StatsReportStatus | null;
}

export function ErrorReport({ base, period, data, status = null }: ReportProps<"errors">): ReactElement {
  const summary = data?.summary;
  const selected = summary
    ? summary.selectedRange ?? { days: 7 as StatsPeriod, totalEvents: summary.totalEvents7d, affectedUsers: summary.affectedUsers, sparkline: summary.sparkline7d }
    : undefined;
  const days = selected?.days ?? period;
  return (
    <ReportCard dataComponent={`${base}_errors_report`} title={`Sentry 오류 모니터링 · 최근 ${days}일`} pending={!data && !status} status={status}>
      <MetricRows
        dataComponent={`${base}_errors_report_metrics`}
        rows={[
          { id: "open", label: "미해결", value: summary ? `${formatNumber(summary.openCount)}건` : null },
          { id: "new", label: "24시간 신규", value: summary ? `${formatNumber(summary.newIn24h)}건` : null },
          { id: "events", label: `${days}일 발생`, value: selected ? `${formatNumber(selected.totalEvents)}건` : null },
          { id: "users", label: `${days}일 영향 사용자`, value: selected ? `${formatNumber(selected.affectedUsers)}명` : null },
          { id: "last", label: "최근 오류", value: summary ? relativeTime(summary.lastErrorAt) : null },
        ]}
      />
      <BarSeries dataComponent={`${base}_errors_report_bars`} values={selected?.sparkline} color="bg-red-500" />
      <InfoCard data-component={`${base}_errors_report_severity`} title="심각도">
        <InfoRow label="Critical" value={summary ? summary.severity.critical : <PendingValue />} />
        <InfoRow label="Error" value={summary ? summary.severity.error : <PendingValue />} />
        <InfoRow label="Warning" value={summary ? summary.severity.warning : <PendingValue />} />
      </InfoCard>
      <InfoCard data-component={`${base}_errors_report_issues`} title="주요 이슈">
        <RowsViewport label="주요 이슈" pending={!data}>
          {data && data.issues.length > 0
            ? data.issues.slice(0, 5).map((issue) => <InfoRow key={issue.id} label={issue.title} value={`${formatNumber(issue.count)}건`} />)
            : <EmptyNote>미해결 이슈가 없습니다.</EmptyNote>}
        </RowsViewport>
      </InfoCard>
    </ReportCard>
  );
}

export function InquiryReport({ base, period, data, status = null }: ReportProps<"inquiries">): ReactElement {
  const summary = data?.summary;
  const selected = summary
    ? summary.selectedRange ?? { days: 7 as StatsPeriod, total: summary.sevenDayTotal, average: summary.sevenDayAvg, conversionRate: summary.conversionRate }
    : undefined;
  const days = selected?.days ?? period;
  const hourly = data?.hourly.filter((point) => point.count > 0).slice(0, 8) ?? [];
  return (
    <ReportCard dataComponent={`${base}_inquiries_report`} title={`PostHog 상담 문의 · 최근 ${days}일`} pending={!data && !status} status={status}>
      <MetricRows
        dataComponent={`${base}_inquiries_report_metrics`}
        rows={[
          { id: "today", label: "오늘", value: summary ? `${formatNumber(summary.today)}건` : null },
          { id: "yesterday", label: "어제", value: summary ? `${formatNumber(summary.yesterday)}건` : null },
          { id: "range", label: `${days}일 합계`, value: selected ? `${formatNumber(selected.total)}건` : null },
          { id: "average", label: `${days}일 일평균`, value: selected ? `${formatNumber(selected.average)}건` : null },
          { id: "conversion", label: `${days}일 전환율`, value: selected ? formatConversionRate(selected.conversionRate) : null },
          { id: "last", label: "최근 문의", value: summary ? relativeTime(summary.lastSubmissionAt) : null },
        ]}
      />
      <BarSeries
        dataComponent={`${base}_inquiries_report_bars`}
        values={data?.daily.map((point) => point.count)}
        labels={data?.daily.map((point) => point.day.slice(5))}
        color="bg-emerald-500"
      />
      <InfoCard data-component={`${base}_inquiries_report_hourly`} title="오늘 시간대">
        <RowsViewport label="오늘 시간대" pending={!data}>
          {hourly.map((point) => <InfoRow key={point.hour} label={`${String(point.hour).padStart(2, "0")}시`} value={`${formatNumber(point.count)}건`} />)}
          {data && data.hourly.every((point) => point.count === 0) ? <EmptyNote>오늘 문의가 없습니다.</EmptyNote> : null}
        </RowsViewport>
      </InfoCard>
      <InfoCard data-component={`${base}_inquiries_report_recent`} title="최근 문의">
        <RowsViewport label="최근 문의" pending={!data}>
          {data && data.recent.length > 0
            ? data.recent.slice(0, 5).map((item) => <InfoRow key={`${item.distinctId}-${item.timestamp}`} label={item.branchSlug ?? "지점 미상"} value={relativeTime(item.timestamp)} />)
            : <EmptyNote>최근 문의가 없습니다.</EmptyNote>}
        </RowsViewport>
      </InfoCard>
      <ConversionNote dataComponent={`${base}_inquiries_report_conversion-unavailable`} visible={Boolean(selected) && selected?.conversionRate === null} />
    </ReportCard>
  );
}

export function FunnelReport({ base, data, status = null }: ReportProps<"funnel">): ReactElement {
  const summary = data?.summary;
  return (
    <ReportCard dataComponent={`${base}_funnel_report`} title="PostHog 페이지 이동 · 전환 퍼널" pending={!data && !status} status={status}>
      <MetricRows
        dataComponent={`${base}_funnel_report_metrics`}
        rows={[
          { id: "pages", label: "활성 페이지", value: data ? `${formatNumber(data.nav.activePages)}개` : null },
          { id: "pv", label: "총 조회수", value: data ? formatNumber(data.nav.totalPv) : null },
          { id: "avg", label: "평균 조회수/페이지", value: data ? data.nav.avgPvPerPage.toFixed(1) : null },
          { id: "bounce", label: "평균 이탈률", value: data ? formatPercent(data.nav.avgBouncePct) : null },
          { id: "conversion", label: "전환율", value: summary ? formatPercent(summary.conversionRate) : null },
        ]}
      />
      <div data-component={`${base}_funnel_report_steps`} role="region" aria-label="전환 단계" tabIndex={0} data-slot="stats-rows-viewport" className={`${ROWS_VIEWPORT_CLASS} flex flex-col gap-2`}>
        {!summary && status
          ? <StatusSlot status={status} />
          : summary
          ? summary.steps.map((step) => (
            <div key={step.event} className="flex shrink-0 items-center gap-2 rounded-[calc(12px*var(--glint-ui-scale,1))] bg-white p-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-v3-primary-light text-[0.65rem] font-bold text-v3-primary">{step.step}</span>
              <span className="min-w-0 flex-1"><strong className="block truncate text-[0.72rem] text-v3-dark">{step.label}</strong><small className="text-[0.64rem] text-v3-text-muted">{formatNumber(step.count)}건 · {formatPercent(step.pct)}</small></span>
              <ArrowRight className="h-3.5 w-3.5 text-v3-text-muted" />
            </div>
          ))
          : Array.from({ length: 3 }).map((_, index) => (
            <div key={index} data-slot="stats-row-skeleton" aria-hidden="true" className="flex shrink-0 items-center gap-2 rounded-[calc(12px*var(--glint-ui-scale,1))] bg-white p-3">
              <Skeleton className="h-6 w-6 shrink-0 rounded-full" />
              <span className="min-w-0 flex-1"><Skeleton className="block h-[0.72rem] w-[calc(120px*var(--glint-ui-scale,1))]" /></span>
            </div>
          ))}
      </div>
      <InfoCard data-component={`${base}_funnel_report_pages`} title="인기 페이지">
        <RowsViewport label="인기 페이지" pending={!data}>
          {data && data.pages.length > 0
            ? data.pages.slice(0, 8).map((page) => <InfoRow key={page.path} label={page.path} value={`${formatNumber(page.pv)} PV`} />)
            : <EmptyNote>페이지 데이터가 없습니다.</EmptyNote>}
        </RowsViewport>
      </InfoCard>
    </ReportCard>
  );
}

export function TrafficReport({ base, period, data, status = null }: ReportProps<"traffic">): ReactElement {
  const summary = data?.summary;
  const selected = summary
    ? summary.selectedRange ?? { days: 7 as StatsPeriod, total: summary.sevenDayTotal, avgSessionSeconds: summary.avgSessionSeconds, bounceRate: summary.bounceRate }
    : undefined;
  const days = selected?.days ?? period;
  return (
    <ReportCard dataComponent={`${base}_traffic_report`} title={`PostHog 사이트 트래픽 · 최근 ${days}일`} pending={!data && !status} status={status}>
      <MetricRows
        dataComponent={`${base}_traffic_report_metrics`}
        rows={[
          { id: "pv", label: "오늘 페이지뷰", value: summary ? formatNumber(summary.today.pv) : null },
          { id: "unique", label: "오늘 방문자", value: summary ? formatNumber(summary.today.unique) : null },
          { id: "range-pv", label: `${days}일 페이지뷰`, value: selected ? formatNumber(selected.total.pv) : null },
          { id: "range-unique", label: `${days}일 방문자`, value: selected ? formatNumber(selected.total.unique) : null },
          { id: "session", label: `${days}일 평균 세션`, value: selected ? `${Math.round(selected.avgSessionSeconds)}초` : null },
          { id: "bounce", label: `${days}일 이탈률`, value: selected ? formatPercent(selected.bounceRate) : null },
        ]}
      />
      <BarSeries
        dataComponent={`${base}_traffic_report_bars`}
        values={data?.trend.map((point) => point.pv)}
        labels={data?.trend.map((point) => point.day.slice(5))}
        color="bg-v3-primary"
      />
      <InfoCard data-component={`${base}_traffic_report_top-pages`} title="인기 페이지">
        <RowsViewport label="인기 페이지" pending={!data}>
          {data && data.topPages.length > 0
            ? data.topPages.slice(0, 8).map((page) => <InfoRow key={page.path} label={page.path} value={`${formatNumber(page.pv)} PV`} />)
            : <EmptyNote>페이지 데이터가 없습니다.</EmptyNote>}
        </RowsViewport>
      </InfoCard>
      <InfoCard data-component={`${base}_traffic_report_devices`} title="디바이스">
        <RowsViewport label="디바이스" pending={!data}>
          {data && data.devices.length > 0
            ? data.devices.slice(0, 5).map((device) => <InfoRow key={device.label} label={device.label} value={formatPercent(device.pct)} />)
            : <EmptyNote>디바이스 데이터가 없습니다.</EmptyNote>}
        </RowsViewport>
      </InfoCard>
      <InfoCard data-component={`${base}_traffic_report_sources`} title="유입 경로">
        <RowsViewport label="유입 경로" pending={!data}>
          {data && data.sources.length > 0
            ? data.sources.slice(0, 5).map((source) => <InfoRow key={source.label} label={source.label} value={formatPercent(source.pct)} />)
            : <EmptyNote>유입 데이터가 없습니다.</EmptyNote>}
        </RowsViewport>
      </InfoCard>
    </ReportCard>
  );
}

/** One report for a view: the same elements whether its figures are pending (no data) or loaded. */
export function StatsReport({ view, base, period, data, status = null }: {
  view: Exclude<keyof StatsViewData, "overview">;
  base: string;
  period: StatsPeriod;
  data: StatsViewData[Exclude<keyof StatsViewData, "overview">] | undefined;
  status?: StatsReportStatus | null;
}): ReactElement {
  if (view === "errors") return <ErrorReport base={base} period={period} data={data as StatsViewData["errors"] | undefined} status={status} />;
  if (view === "inquiries") return <InquiryReport base={base} period={period} data={data as StatsViewData["inquiries"] | undefined} status={status} />;
  if (view === "funnel") return <FunnelReport base={base} period={period} data={data as StatsViewData["funnel"] | undefined} status={status} />;
  return <TrafficReport base={base} period={period} data={data as StatsViewData["traffic"] | undefined} status={status} />;
}

export { ReportCard };
export { ValueSkeleton as StatsValueSkeleton };
