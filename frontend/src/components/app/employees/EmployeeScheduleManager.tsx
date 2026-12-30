"use client";

import { useMemo, useState } from "react";
import {
    Calendar,
    CalendarClock,
    CalendarPlus,
    ChevronLeft,
    ChevronRight,
    RefreshCcw,
    type LucideIcon,
} from "lucide-react";

import type { Client } from "@/lib/client/types";
import { useAllClients } from "@/hooks/useClients";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import {
    AnimatedSlotList,
    AnimatedSlotListItemContent,
    DetailPanel,
    DetailTabs,
    DetailTabPanels,
    SlidingDetailPanel,
    ListEmptyState,
    ListPanel,
} from "@/components/app/v3";
import { useScrollActivity } from "@/components/app/v3/useScrollActivity";
import { StatusPill } from "@/components/app/ui/status-badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ClientDetailPanel } from "@/components/app/clients/ClientDetailPanel";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { cn } from "@/lib/utils";

export type ScheduleKind = "start" | "end" | "replacement";

export interface ScheduleEntry {
    id: string;
    clientId: number;
    clientName: string;
    employeeName: string | null;
    kind: ScheduleKind;
    dateISO: string;
    dateKey: string;
    dateLabel: string;
    title: string;
    meta: string;
}

export interface CalendarDay {
    date: Date;
    dateKey: string;
    isCurrentMonth: boolean;
    isInHorizon: boolean;
}

export interface ScheduleMonthRange {
    minMonthKey: string;
    maxMonthKey: string;
    horizonStart: Date;
    horizonEnd: Date;
}

const SCHEDULE_KIND_LABELS: Record<ScheduleKind, string> = {
    start: "서비스 시작",
    end: "서비스 종료",
    replacement: "교체 요청",
};

const SCHEDULE_KIND_VARIANTS = {
    start: "info",
    end: "warning",
    replacement: "danger",
} as const;

const SCHEDULE_KIND_ICONS = {
    start: CalendarPlus,
    end: CalendarClock,
    replacement: RefreshCcw,
} as const;

const SCHEDULE_KIND_MARKER_CLASSES: Record<ScheduleKind, string> = {
    start: "border-l-v3-primary text-v3-primary",
    end: "border-l-v3-text-muted text-v3-dark",
    replacement: "border-l-v3-burgundy text-v3-burgundy",
};

const VIEW_TABS = [
    { key: "calendar", label: "달력" },
    { key: "list", label: "목록" },
] as const;

const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"] as const;

function startOfDay(value: Date) {
    const date = new Date(value);
    date.setHours(0, 0, 0, 0);
    return date;
}

function dateKey(value: Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function monthKey(value: Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}`;
}

function startOfMonth(value: Date) {
    const date = startOfDay(value);
    date.setDate(1);
    return date;
}

function addDays(value: Date, amount: number) {
    const date = new Date(value);
    date.setDate(date.getDate() + amount);
    return startOfDay(date);
}

function parseScheduleDate(value: string | null | undefined) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return startOfDay(date);
}

function dateFromKey(value: string) {
    const [year, month, day] = value.split("-").map(Number);
    return new Date(year, month - 1, day);
}

function clientEmployeeMeta(client: Client) {
    return client.primaryEmployee?.name ? `${client.primaryEmployee.name} 담당` : "제공인력 미배정";
}

function employeeName(client: Client) {
    return client.primaryEmployee?.name ?? null;
}

function formatScheduleDate(date: Date) {
    return formatDateForDisplay(date, "-");
}

function formatMonthLabel(date: Date) {
    return `${date.getFullYear()}년 ${date.getMonth() + 1}월`;
}

function formatFullDate(date: Date) {
    return new Intl.DateTimeFormat("ko-KR", {
        year: "numeric",
        month: "long",
        day: "numeric",
        weekday: "long",
    }).format(date);
}

function formatSelectedDate(date: Date) {
    return new Intl.DateTimeFormat("ko-KR", {
        month: "long",
        day: "numeric",
        weekday: "long",
    }).format(date);
}

function getScheduleHorizon(now: Date) {
    const horizonStart = new Date(2026, 0, 1);
    const today = startOfDay(now);
    const horizonEnd = new Date(today);
    // Clamp leap day to February's final day in the following year.
    const targetYear = today.getFullYear() + 1;
    const month = today.getMonth();
    const lastDay = new Date(targetYear, month + 1, 0).getDate();
    horizonEnd.setFullYear(targetYear, month, Math.min(today.getDate(), lastDay));
    horizonEnd.setHours(23, 59, 59, 999);
    return { horizonStart, horizonEnd };
}

export function getScheduleMonthRange(now: Date = new Date()): ScheduleMonthRange {
    const { horizonStart, horizonEnd } = getScheduleHorizon(now);
    return {
        minMonthKey: monthKey(horizonStart),
        maxMonthKey: monthKey(horizonEnd),
        horizonStart,
        horizonEnd,
    };
}

export function buildMonthCalendarDays(
    month: Date,
    horizonStart: Date,
    horizonEnd: Date,
): CalendarDay[] {
    const monthStart = startOfMonth(month);
    const monthEnd = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0);
    const gridStart = addDays(monthStart, -monthStart.getDay());
    const gridEnd = addDays(monthEnd, 6 - monthEnd.getDay());
    const normalizedHorizonStart = startOfDay(horizonStart);
    const normalizedHorizonEnd = startOfDay(horizonEnd);
    const days: CalendarDay[] = [];

    for (let cursor = gridStart; cursor <= gridEnd; cursor = addDays(cursor, 1)) {
        const currentDate = startOfDay(cursor);
        days.push({
            date: currentDate,
            dateKey: dateKey(currentDate),
            isCurrentMonth: currentDate.getMonth() === monthStart.getMonth() &&
                currentDate.getFullYear() === monthStart.getFullYear(),
            isInHorizon: currentDate >= normalizedHorizonStart && currentDate <= normalizedHorizonEnd,
        });
    }

    return days;
}

function canNavigateToMonth(month: Date, range: ScheduleMonthRange) {
    const key = monthKey(month);
    return key >= range.minMonthKey && key <= range.maxMonthKey;
}

function moveMonth(month: Date, amount: number) {
    return new Date(month.getFullYear(), month.getMonth() + amount, 1);
}

/**
 * Build schedule events from January 2026 through 12 months from today.
 * Replacement requests are surfaced on today; service dates are included only
 * while they fall inside the upcoming horizon.
 */
export function buildScheduleEntries(clients: Client[], now: Date = new Date()): ScheduleEntry[] {
    const { horizonStart, horizonEnd: horizon } = getScheduleHorizon(now);
    const today = startOfDay(now);
    const entries: ScheduleEntry[] = [];

    for (const client of clients) {
        const caregiver = employeeName(client);
        const meta = clientEmployeeMeta(client);

        if (client.serviceStatus === "replacement_requested") {
            entries.push({
                id: `${client.id}-replacement`,
                clientId: client.id,
                clientName: client.name,
                employeeName: caregiver,
                kind: "replacement",
                dateISO: today.toISOString(),
                dateKey: dateKey(today),
                dateLabel: formatScheduleDate(today),
                title: `${client.name} 교체 요청`,
                meta,
            });
        }

        const startDate = parseScheduleDate(client.startDate);
        if (startDate && client.serviceStatus !== "terminated" && startDate >= horizonStart && startDate <= horizon) {
            entries.push({
                id: `${client.id}-start`,
                clientId: client.id,
                clientName: client.name,
                employeeName: caregiver,
                kind: "start",
                dateISO: startDate.toISOString(),
                dateKey: dateKey(startDate),
                dateLabel: formatScheduleDate(startDate),
                title: `${client.name} 서비스 시작`,
                meta,
            });
        }

        const endDate = parseScheduleDate(client.endDate);
        if (endDate && client.serviceStatus === "active" && endDate >= horizonStart && endDate <= horizon) {
            entries.push({
                id: `${client.id}-end`,
                clientId: client.id,
                clientName: client.name,
                employeeName: caregiver,
                kind: "end",
                dateISO: endDate.toISOString(),
                dateKey: dateKey(endDate),
                dateLabel: formatScheduleDate(endDate),
                title: `${client.name} 서비스 종료`,
                meta,
            });
        }
    }

    return entries.sort((a, b) => a.dateISO.localeCompare(b.dateISO) || a.id.localeCompare(b.id));
}

interface MonthControlsProps {
    visibleMonth: Date;
    range: ScheduleMonthRange;
    onMonthChange: (amount: number) => void;
    onToday: () => void;
}

function MonthControls({ visibleMonth, range, onMonthChange, onToday }: MonthControlsProps) {
    const canGoPrevious = canNavigateToMonth(moveMonth(visibleMonth, -1), range);
    const canGoNext = canNavigateToMonth(moveMonth(visibleMonth, 1), range);

    return (
        <div data-slot="month-controls" className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[calc(11.2px*var(--glint-ui-scale,1))] text-v3-text-muted">
                범위: 2026년 1월부터 오늘 기준 12개월 후까지
            </span>
            <div className="flex items-center gap-1">
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="이전 달"
                    disabled={!canGoPrevious}
                    onClick={() => onMonthChange(-1)}
                >
                    <ChevronLeft aria-hidden="true" />
                    <span className="sr-only">이전 달</span>
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={onToday}>
                    오늘
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="다음 달"
                    disabled={!canGoNext}
                    onClick={() => onMonthChange(1)}
                >
                    <ChevronRight aria-hidden="true" />
                    <span className="sr-only">다음 달</span>
                </Button>
            </div>
        </div>
    );
}

interface CalendarGridProps {
    dataComponent: string;
    visibleMonth: Date;
    today: Date;
    calendarDays: CalendarDay[];
    entriesByDate: Map<string, ScheduleEntry[]>;
    selectedDateKey: string;
    onDateSelect: (day: CalendarDay) => void;
    /** True while the schedule rows are unknown: the grid stays, no event marks are drawn. */
    isPending?: boolean;
    /** True when the first load failed: the grid stays, no event marks are drawn and nothing is busy. */
    isFailed?: boolean;
}

function CalendarGrid({
    dataComponent,
    visibleMonth,
    today,
    calendarDays,
    entriesByDate,
    selectedDateKey,
    onDateSelect,
    isPending = false,
    isFailed = false,
}: CalendarGridProps) {
    const todayKey = dateKey(today);

    return (
        <div
            data-component={`${dataComponent}_grid`}
            data-slot="calendar-grid"
            role="group"
            aria-label={`${formatMonthLabel(visibleMonth)} 일정 달력`}
            aria-busy={isPending || undefined}
            data-pending={isPending ? "true" : undefined}
            className="flex min-h-0 flex-col gap-2"
        >
            <div
                data-component={`${dataComponent}_weekdays`}
                data-slot="calendar-weekdays"
                className="grid grid-cols-7 gap-2"
            >
                {WEEKDAY_LABELS.map((label) => (
                    <span
                        key={label}
                        className="text-center text-[calc(11.2px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted"
                    >
                        {label}
                    </span>
                ))}
            </div>
            <div className="grid min-h-0 auto-rows-fr grid-cols-7 gap-2" data-slot="calendar-days">
                {calendarDays.map((day) => {
                    const entries = isPending || isFailed ? [] : entriesByDate.get(day.dateKey) ?? [];
                    const isSelected = selectedDateKey === day.dateKey;
                    const isToday = todayKey === day.dateKey;
                    const state = !day.isInHorizon
                        ? "outside-horizon"
                        : isSelected
                            ? "selected"
                            : isToday
                                ? "today"
                                : "available";

                    return (
                        <Button
                            key={day.dateKey}
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={formatFullDate(day.date)}
                            aria-current={isToday ? "date" : undefined}
                            aria-pressed={isSelected}
                            disabled={!day.isInHorizon}
                            data-component={`${dataComponent}_day`}
                            data-slot="calendar-day"
                            data-date={day.dateKey}
                            data-state={state}
                            onClick={() => onDateSelect(day)}
                            className={cn(
                                "h-auto min-h-[calc(92px*var(--glint-ui-scale,1))] w-full flex-col items-stretch justify-start gap-2 rounded-[10px] border p-2 text-left shadow-none",
                                day.isCurrentMonth ? "bg-white" : "bg-v3-dim-white/45 text-v3-text-muted",
                                isSelected && "border-v3-primary bg-v3-primary-light text-v3-dark",
                                isToday && !isSelected && "ring-2 ring-v3-primary/25 ring-offset-1",
                                !day.isInHorizon && "cursor-not-allowed border-v3-border/50 bg-v3-dim-white/65 opacity-55",
                            )}
                        >
                            <span className="flex items-center justify-between gap-1 text-[calc(12px*var(--glint-ui-scale,1))] font-semibold">
                                <span>{day.date.getDate()}</span>
                                {isToday ? (
                                    <span className="text-[calc(10.4px*var(--glint-ui-scale,1))] font-semibold text-v3-primary">
                                        오늘
                                    </span>
                                ) : null}
                            </span>
                            {/* Always reserves two event lines plus the overflow line (3 x 16px + 2 x 4px), so a day's height never depends on its events. */}
                            <span data-slot="calendar-events" className="block min-h-14 shrink-0 space-y-1">
                                {entries.slice(0, 2).map((entry) => (
                                    <span
                                        key={entry.id}
                                        title={`${SCHEDULE_KIND_LABELS[entry.kind]} · ${entry.clientName}`}
                                        className={cn(
                                            "block truncate border-l-2 pl-1 text-[calc(10.4px*var(--glint-ui-scale,1))] font-medium leading-4",
                                            SCHEDULE_KIND_MARKER_CLASSES[entry.kind],
                                        )}
                                    >
                                        {SCHEDULE_KIND_LABELS[entry.kind]} · {entry.clientName}
                                    </span>
                                ))}
                                {entries.length > 2 ? (
                                    <span className="block truncate text-[calc(10.4px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted">
                                        +{entries.length - 2}건 더보기
                                    </span>
                                ) : null}
                            </span>
                        </Button>
                    );
                })}
            </div>
        </div>
    );
}

interface ScheduleEntryListProps {
    dataComponent: string;
    entries: ScheduleEntry[];
    selectedEntryId: string | null;
    onEntrySelect: (entry: ScheduleEntry) => void;
    /** Reserve the list with fixed-height rows until the schedule rows are known. */
    isPending?: boolean;
    emptyIcon: LucideIcon;
    emptyMessage: string;
}

// Box classes of the measured rows wrapper. AnimatedSlotList owns the wrapper element in every state (pending rows,
// populated rows and the empty message), so the measured node is never replaced.
const SCHEDULE_ROWS_WRAPPER_FILL_CLASS = "min-h-0 flex-1";
// The empty message lives in one unstyled slot of that same wrapper and fills it, like the rows fill it when populated.
const SCHEDULE_EMPTY_SLOT_CLASS = "flex min-h-0 flex-1 flex-col";

// Count box of the list subheader, identical for the pending placeholder, the loaded number and the failure label.
// Its width comes only from two hidden sizers (`::before` "조회 실패", `::after` seven digits + "건": one digit wider than
// the widest full count, as a reserve for fallback fonts) in the one grid cell, in tabular digits so every digit has the
// same advance. The visible value is absolutely positioned over the box (`absolute inset-0` in the `relative` box), so it
// never takes part in grid sizing and can never widen the box, whatever font the text falls back to.
const SCHEDULE_COUNT_BOX_CLASS = "relative inline-grid whitespace-nowrap tabular-nums before:invisible before:col-start-1 before:row-start-1 before:content-['조회_실패'] after:invisible after:col-start-1 after:row-start-1 after:content-['9999999건']";
const SCHEDULE_COUNT_VALUE_CLASS = "absolute inset-0";
const SCHEDULE_COUNT_FULL_MAX = 999_999;
const scheduleCompactNumber = new Intl.NumberFormat("ko-KR", { notation: "compact", maximumFractionDigits: 0 });

// Counts that fit the six-digit sizer render in full. Larger counts render compactly (e.g. "123만건") so the box never
// grows; the exact count stays available as the box title and as the accessible label.
export function formatScheduleCount(count: number): { text: string; full: string | null } {
    const full = `${count}건`;
    if (count <= SCHEDULE_COUNT_FULL_MAX) return { text: full, full: null };
    return { text: `${scheduleCompactNumber.format(count)}건`, full: `${count.toLocaleString("ko-KR")}건` };
}

function ScheduleEntryList({ dataComponent, entries, selectedEntryId, onEntrySelect, isPending = false, emptyIcon, emptyMessage }: ScheduleEntryListProps) {
    const { isScrollActive, handleScroll } = useScrollActivity();
    const isEmpty = !isPending && entries.length === 0;
    return (
        // The `_list` viewport is the measured box: it fills the panel's remaining space and stays mounted whatever
        // the state (pending rows, one row, many rows or the empty message), so only its own content scrolls.
        // The -m-2/p-2 keeps selection rings unclipped.
        <div data-component={`${dataComponent}_container`} data-slot="schedule-entry-list" className="flex min-h-0 flex-1 flex-col">
            <div
                data-component={`${dataComponent}_list`}
                data-slot="schedule-entry-viewport"
                data-scroll-active={isScrollActive ? "true" : "false"}
                onScroll={handleScroll}
                className="scrollbar-on-scroll -m-2 flex min-h-0 flex-1 flex-col overflow-y-auto p-2"
            >
                {/* One AnimatedSlotList stays mounted in every state, so its measured rows wrapper keeps its identity. The
                    empty message is its single unstyled slot (count=1) instead of a replacement wrapper. */}
                <AnimatedSlotList<ScheduleEntry>
                    data-component={`${dataComponent}_list_rows`}
                    // The rows wrapper tracks the viewport's available height in every state; only the scrollable
                    // overflow of the (non-shrinking) rows varies with the row count, so nothing scrolls twice.
                    className={SCHEDULE_ROWS_WRAPPER_FILL_CLASS}
                    slotClassName={isEmpty ? SCHEDULE_EMPTY_SLOT_CLASS : "shrink-0"}
                    itemVariant={isEmpty ? "unstyled" : "card"}
                    count={isEmpty ? 1 : undefined}
                    hideEmptySlots={!isEmpty}
                    items={entries}
                    isLoading={isPending}
                    loadingCount={3}
                    itemDataComponent={`${dataComponent}_row`}
                    getSlotProps={({ item, isLoading }) => (!item && !isLoading
                        ? { "data-component": `${dataComponent}_list_rows_empty`, "data-slot": "schedule-entry-empty" }
                        : {})}
                    onSlotClick={onEntrySelect}
                    getItemKey={(entry) => entry.id}
                    getSlotState={({ item, isLoading }) => ({
                        isActive: !isLoading && item?.id === selectedEntryId,
                        isInteractive: !isLoading && Boolean(item),
                    })}
                    render={({ item }) => {
                        if (!item) return <ListEmptyState data-component={`${dataComponent}_list_rows_empty_copy`} icon={emptyIcon} message={emptyMessage} />;
                        const Icon = SCHEDULE_KIND_ICONS[item.kind];
                        return (
                            <AnimatedSlotListItemContent
                                dataComponent={`${dataComponent}_item`}
                                icon={Icon}
                                title={item.clientName}
                                subtitle={`${item.dateLabel} · ${item.meta}`}
                                status={<StatusPill variant={SCHEDULE_KIND_VARIANTS[item.kind]}>{SCHEDULE_KIND_LABELS[item.kind]}</StatusPill>}
                            />
                        );
                    }}
                />
            </div>
        </div>
    );
}

export interface EmployeeScheduleManagerProps {
    "data-component"?: string;
}

export function EmployeeScheduleManager({
    "data-component": dataComponent = "desktop_employees-schedule_manager",
}: EmployeeScheduleManagerProps) {
    const component = (suffix: string) => `${dataComponent}_${suffix}`;
    const today = useMemo(() => startOfDay(new Date()), []);
    const range = useMemo(() => getScheduleMonthRange(today), [today]);
    const [viewMode, setViewMode] = useState<(typeof VIEW_TABS)[number]["key"]>("calendar");
    const [visibleMonth, setVisibleMonth] = useState(() => startOfMonth(today));
    const [selectedDateKey, setSelectedDateKey] = useState(() => dateKey(today));
    const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
    const [isDetailOpen, setIsDetailOpen] = useState(false);
    // The month fade is for navigation only; the first frame never animates or translates.
    const [hasChangedMonth, setHasChangedMonth] = useState(false);
    // The agenda slide-up (translateY 30px) is for choosing another date only; mounting or loading never moves it.
    const [hasChangedDate, setHasChangedDate] = useState(false);
    const { data, isLoading, isPaused, isError, isFetching, refetch } = useAllClients();
    const isSchedulePending = Boolean(isLoading || (isPaused && data === undefined));
    const isScheduleFailed = !isSchedulePending && isError && data === undefined;
    const entries = useMemo(() => buildScheduleEntries(data ?? [], today), [data, today]);
    const compactCount = formatScheduleCount(entries.length);
    const entriesByDate = useMemo(() => {
        const grouped = new Map<string, ScheduleEntry[]>();
        for (const entry of entries) {
            const dateEntries = grouped.get(entry.dateKey) ?? [];
            dateEntries.push(entry);
            grouped.set(entry.dateKey, dateEntries);
        }
        return grouped;
    }, [entries]);
    const selectedDate = dateFromKey(selectedDateKey);
    const selectedDateEntries = entriesByDate.get(selectedDateKey) ?? [];
    const selectedEntry = entries.find((entry) => entry.id === selectedEntryId) ?? null;
    const selectedClient = data?.find((client) => client.id === selectedEntry?.clientId) ?? null;
    const calendarDays = useMemo(
        () => buildMonthCalendarDays(visibleMonth, range.horizonStart, range.horizonEnd),
        [range.horizonEnd, range.horizonStart, visibleMonth],
    );

    const selectDateKey = (nextKey: string) => {
        if (nextKey !== selectedDateKey) setHasChangedDate(true);
        setSelectedDateKey(nextKey);
    };

    const handleDateSelect = (day: CalendarDay) => {
        if (!day.isInHorizon) return;
        selectDateKey(day.dateKey);
        setSelectedEntryId(null);
        setIsDetailOpen(false);
    };

    const handleEntrySelect = (entry: ScheduleEntry) => {
        selectDateKey(entry.dateKey);
        setSelectedEntryId(entry.id);
        setIsDetailOpen(true);
    };

    const handleToday = () => {
        if (monthKey(visibleMonth) !== monthKey(today)) setHasChangedMonth(true);
        setVisibleMonth(startOfMonth(today));
        selectDateKey(dateKey(today));
        setSelectedEntryId(null);
        setIsDetailOpen(false);
    };

    const handleMonthChange = (amount: number) => {
        const nextMonth = moveMonth(visibleMonth, amount);
        if (!canNavigateToMonth(nextMonth, range)) return;
        setHasChangedMonth(true);
        setVisibleMonth(nextMonth);
    };

    const monthControls = (
        <MonthControls
            visibleMonth={visibleMonth}
            range={range}
            onMonthChange={handleMonthChange}
            onToday={handleToday}
        />
    );

    return (
        <section
            data-component={dataComponent}
            data-slot="employee-schedule-manager"
            className="flex h-full min-h-0 flex-1 flex-col gap-[calc(16px*var(--glint-ui-scale,1))]"
        >
            <header
                data-component={component("header")}
                data-slot="schedule-header"
                className="shrink-0 px-[calc(4px*var(--glint-ui-scale,1))] pt-[calc(4px*var(--glint-ui-scale,1))]"
            >
                <h1 className="text-[calc(22px*var(--glint-ui-scale,1))] font-bold text-v3-dark">서비스 일정</h1>
                <p className="mt-1 text-[calc(13px*var(--glint-ui-scale,1))] text-v3-text-muted">
                    2026년 1월부터 오늘 기준 12개월 후까지의 서비스 일정을 확인합니다.
                </p>
            </header>

            <div data-component={component("view-tabs")} data-slot="view-tabs" className="shrink-0">
                <DetailTabs
                    tabs={[...VIEW_TABS]}
                    activeTab={viewMode}
                    onTabChange={(key) => setViewMode(key as (typeof VIEW_TABS)[number]["key"])}
                    ariaLabel="일정 보기 방식"
                    idPrefix={`${dataComponent}-view`}
                />
            </div>

            {isError && data !== undefined ? (
                <QueryErrorState
                    dataComponent={component("load-error")}
                    size="inline"
                    title="최신 정보를 불러오지 못했습니다"
                    onRetry={() => void refetch()}
                    isRetrying={isFetching}
                />
            ) : null}
            {isSchedulePending ? (
                <span role="status" aria-label="일정 로딩 중" data-component={component("loading")} data-slot="schedule-loading" className="sr-only">
                    일정 로딩 중
                </span>
            ) : null}
            <div
                    data-component={component("workspace")}
                    data-slot="schedule-workspace"
                    className="grid min-h-0 flex-1 grid-cols-1 gap-[calc(16px*var(--glint-ui-scale,1))] overflow-hidden lg:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)] lg:grid-rows-1"
                >
                    <DetailTabPanels
                        data-component={component("view-panels")}
                        activeTab={viewMode}
                        idPrefix={`${dataComponent}-view`}
                        className="isolate h-full min-h-0 min-w-0 rounded-[28px]"
                        trackClassName="h-full"
                        panelClassName="h-full"
                        panels={[
                            { key: "calendar", children: (
                                <ListPanel
                                    data-component={component("calendar-panel")}
                                    title={formatMonthLabel(visibleMonth)}
                                    subtitle="날짜를 선택하면 오른쪽에서 일정을 확인합니다."
                                    headerPadding="compact"
                                    subHeader={monthControls}
                                >
                                    <div key={monthKey(visibleMonth)} data-slot="schedule-content-enter" className={hasChangedMonth ? "schedule-content-enter" : undefined}>
                                        <CalendarGrid
                                            dataComponent={component("calendar")}
                                            visibleMonth={visibleMonth}
                                            today={today}
                                            calendarDays={calendarDays}
                                            entriesByDate={entriesByDate}
                                            selectedDateKey={selectedDateKey}
                                            onDateSelect={handleDateSelect}
                                            isPending={isSchedulePending}
                                            isFailed={isScheduleFailed}
                                        />
                                    </div>
                                </ListPanel>
                            ) },
                            { key: "list", children: (
                                <ListPanel
                                    data-component={component("list-panel")}
                                    title="전체 일정"
                                    subHeader={(
                                        <div
                                            data-component={component("list-panel_top-area_sub-header_summary")}
                                            data-slot="schedule-list-summary"
                                            className="-mt-[calc(10px*var(--glint-ui-scale,1))] text-[calc(12.8px*var(--glint-ui-scale,1))] text-v3-text-muted"
                                        >
                                            {`${formatScheduleDate(range.horizonStart)} ~ ${formatScheduleDate(range.horizonEnd)} `}
                                            {isSchedulePending ? (
                                                <div
                                                    data-component={component("list-panel_top-area_sub-header_summary_count")}
                                                    data-slot="schedule-list-count"
                                                    aria-busy="true"
                                                    className="inline"
                                                >
                                                    {"· "}
                                                    <span data-slot="schedule-list-count-box" className={SCHEDULE_COUNT_BOX_CLASS}>
                                                        <Skeleton
                                                            data-component={component("list-panel_top-area_sub-header_summary_count_placeholder")}
                                                            aria-hidden="true"
                                                            className="col-start-1 row-start-1 h-[0.8em] w-full self-center bg-v3-dim-white"
                                                        />
                                                    </span>
                                                </div>
                                            ) : (
                                                <div
                                                    data-component={component("list-panel_top-area_sub-header_summary_count")}
                                                    data-slot="schedule-list-count"
                                                    className="inline"
                                                >
                                                    {"· "}
                                                    {/* The same count box as the placeholder: its width is sized by the full "조회 실패" label (see
                                                        SCHEDULE_COUNT_BOX_CLASS), so it never changes on load and never clips the failure label. */}
                                                    <span data-slot="schedule-list-count-box" title={compactCount.full ?? undefined} className={SCHEDULE_COUNT_BOX_CLASS}>
                                                        <span data-slot="schedule-list-count-value" aria-hidden={compactCount.full ? "true" : undefined} className={SCHEDULE_COUNT_VALUE_CLASS}>
                                                            {isScheduleFailed ? "조회 실패" : compactCount.text}
                                                        </span>
                                                        {compactCount.full ? <span className="sr-only">{compactCount.full}</span> : null}
                                                    </span>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                    headerPadding="compact"
                                >
                                    {isScheduleFailed ? (
                                        <p data-slot="schedule-list-failed" className="px-1 py-6 text-center text-[calc(12px*var(--glint-ui-scale,1))] text-v3-text-muted">
                                            일정을 불러오지 못했습니다. 선택한 날짜의 서비스 일정 패널에서 다시 시도해 주세요.
                                        </p>
                                    ) : (
                                        <ScheduleEntryList dataComponent={component("list")} entries={entries}
                                            selectedEntryId={selectedEntryId} onEntrySelect={handleEntrySelect}
                                            isPending={isSchedulePending}
                                            emptyIcon={Calendar} emptyMessage="조회 기간의 일정이 없습니다." />
                                    )}
                                </ListPanel>
                            ) },
                        ]}
                    />

                    <SlidingDetailPanel
                        data-component={component("agenda-panel_sliding-detail")}
                        open={isDetailOpen && Boolean(selectedClient)}
                        onBack={() => setIsDetailOpen(false)}
                        backLabel="서비스 일정으로 돌아가기"
                        detail={selectedClient ? (
                            <ClientDetailPanel
                                key={selectedClient.id}
                                client={selectedClient}
                                trailing={null}
                                layout="mobile"
                                dataComponentPrefix={component("agenda-panel_sliding-detail_detail-pane_body_client")}
                                messageHistoryDataComponentPrefix={component("agenda-panel_sliding-detail_detail-pane_body_client_message-history")}
                                idPrefix={`${dataComponent}-client-${selectedClient.id}`}
                                tabsAriaLabel="고객 상세 정보"
                    />
                ) : null}
                list={(
                    <DetailPanel
                        data-component={component("agenda-panel")}
                        title={formatSelectedDate(selectedDate)}
                        subtitle="선택한 날짜의 서비스 일정"
                        trailing={(
                            <span
                                data-slot="agenda-count"
                                aria-busy={isSchedulePending || undefined}
                                className="flex min-w-[calc(32px*var(--glint-ui-scale,1))] shrink-0 items-center justify-end text-[calc(12px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted"
                            >
                                {isSchedulePending ? (
                                    <Skeleton className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(28px*var(--glint-ui-scale,1))] bg-v3-dim-white" />
                                ) : isScheduleFailed ? "조회 실패" : `${selectedDateEntries.length}건`}
                            </span>
                        )}
                        mainAnimationKey={hasChangedDate ? selectedDateKey : undefined}
                    >
                        {isScheduleFailed ? (
                            <QueryErrorState
                                dataComponent={component("error")}
                                size="panel"
                                title="일정을 불러오지 못했습니다"
                                description="잠시 후 다시 시도해 주세요."
                                onRetry={() => void refetch()}
                                isRetrying={isFetching}
                            />
                        ) : (
                            <ScheduleEntryList
                                dataComponent={component("agenda")}
                                entries={selectedDateEntries}
                                selectedEntryId={selectedEntryId}
                                onEntrySelect={handleEntrySelect}
                                isPending={isSchedulePending}
                                emptyIcon={CalendarClock}
                                emptyMessage="선택한 날짜의 일정이 없습니다."
                            />
                        )}
                    </DetailPanel>
                )}
                    />
                </div>
        </section>
    );
}
