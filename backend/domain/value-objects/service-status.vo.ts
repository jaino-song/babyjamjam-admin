import { isoDateInKorea } from "domain/utils/business-days";

/**
 * Service status values for client entity
 * Based on service lifecycle and date calculations
 */
export const SERVICE_STATUS = {
    PRE_BOOKING: "pre_booking",       // 예약 전 - 상담만 진행되어 서비스가 아직 없음
    WAITING: "waiting",               // 대기 - start_date not yet reached
    ACTIVE: "active",                 // 진행중 - currently between start_date and end_date
    COMPLETED: "completed",           // 완료 - service finished (date rule: computeServiceStatus; shown status: resolveClientServiceState)
    TERMINATED: "terminated",         // 중단 - manually terminated before end_date
    REPLACEMENT_REQUESTED: "replacement_requested", // 교체 요청 - provider change requested
} as const;

export type ServiceStatusType = (typeof SERVICE_STATUS)[keyof typeof SERVICE_STATUS];

export const SERVICE_STATUS_VALUES: ServiceStatusType[] = [
    SERVICE_STATUS.PRE_BOOKING,
    SERVICE_STATUS.WAITING,
    SERVICE_STATUS.REPLACEMENT_REQUESTED,
    SERVICE_STATUS.ACTIVE,
    SERVICE_STATUS.COMPLETED,
    SERVICE_STATUS.TERMINATED,
];

export function isServiceStatus(value: string | null | undefined): value is ServiceStatusType {
    return typeof value === "string" && SERVICE_STATUS_VALUES.includes(value as ServiceStatusType);
}

// Manual statuses that should NOT be auto-updated based on dates
const MANUAL_STATUSES: ServiceStatusType[] = [
    SERVICE_STATUS.TERMINATED,
    SERVICE_STATUS.REPLACEMENT_REQUESTED,
];

// Only these statuses may be produced by date-based recomputation. Manual
// statuses are deliberately excluded so a stale background snapshot cannot
// move an authoritative transition backwards.
const AUTOMATIC_STATUSES: ServiceStatusType[] = [
    SERVICE_STATUS.PRE_BOOKING,
    SERVICE_STATUS.WAITING,
    SERVICE_STATUS.ACTIVE,
    SERVICE_STATUS.COMPLETED,
];

export type ClientCalendarDate = `${number}-${number}-${number}`;

/**
 * Calendar date (YYYY-MM-DD) of a stored date-only column. These columns are
 * `@db.Date`, i.e. UTC-midnight Dates, so the UTC date parts are the stored
 * calendar date; local getters would shift it in non-UTC runtimes.
 */
export function clientCalendarDate(date: Date): ClientCalendarDate {
    return date.toISOString().slice(0, 10) as ClientCalendarDate;
}

/**
 * Compute service status from booking confirmation and the service dates
 * Manual statuses (terminated, replacement_requested) are preserved
 *
 * This is the date-only rule, while the status shown to users comes from `resolveClientServiceState`.
 * "Today" is the Korean (Asia/Seoul) calendar date, regardless of the runtime
 * timezone, so it matches getEffectiveClientServiceStatus.
 *
 * @param currentStatus - Current stored status
 * @param startDate - Service start date
 * @param endDate - Service end date
 * @param bookingConfirmedAt - Persisted admin booking confirmation, or null
 * @param now - Clock override for tests
 * @returns Computed status or current status if manual
 */
export function computeServiceStatus(
    currentStatus: string | null,
    startDate: Date | null,
    endDate: Date | null,
    bookingConfirmedAt: Date | null,
    now = new Date(),
): ServiceStatusType {
    // Preserve manual statuses
    if (currentStatus && MANUAL_STATUSES.includes(currentStatus as ServiceStatusType)) {
        return currentStatus as ServiceStatusType;
    }

    // 날짜 입력만으로 예약을 확정하지 않는다.
    if (!bookingConfirmedAt || !startDate || !endDate) {
        return SERVICE_STATUS.PRE_BOOKING;
    }

    const today = isoDateInKorea(now);
    const start = clientCalendarDate(startDate);
    const end = clientCalendarDate(endDate);

    // Before start date → waiting
    if (start > today) {
        return SERVICE_STATUS.WAITING;
    }

    // After end date → completed
    if (end < today) {
        return SERVICE_STATUS.COMPLETED;
    }

    // Between start and end date → active
    return SERVICE_STATUS.ACTIVE;
}

/**
 * Check if status needs to be updated based on dates
 */
export function shouldUpdateStatus(
    currentStatus: string | null,
    computedStatus: ServiceStatusType,
): boolean {
    return isAutomaticServiceStatusTransitionAllowed(currentStatus, computedStatus);
}

/**
 * Check whether a date-derived status may be applied to the observed state.
 * The repository repeats this guard immediately before its atomic write.
 */
export function isAutomaticServiceStatusTransitionAllowed(
    currentStatus: string | null,
    computedStatus: ServiceStatusType,
): boolean {
    if (currentStatus && MANUAL_STATUSES.includes(currentStatus as ServiceStatusType)) {
        return false;
    }

    return AUTOMATIC_STATUSES.includes(computedStatus) && currentStatus !== computedStatus;
}

/**
 * Check if a status is a manual status (not auto-computed)
 */
export function isManualStatus(status: string | null): boolean {
    return !!status && MANUAL_STATUSES.includes(status as ServiceStatusType);
}

export type ClientRecordCompletion = "none" | "incomplete" | "complete" | "latched";

/** 기록지 완료 규칙 시작일 D(운영자 결정 2026-12-10). 종료일이 D보다 이른 고객은 날짜 기준 상태를 유지한다. */
export const SERVICE_RECORD_COMPLETION_RULE_START_DATE: ClientCalendarDate | null = "2026-12-01";

export interface ClientServiceStateFacts {
    serviceStatus: string | null;
    startDate: Date | null;
    endDate: Date | null;
    bookingConfirmedAt: Date | null;
}

export function clientRecordCompletionRuleApplies(
    endDate: Date | null,
    ruleStartDate: ClientCalendarDate | null = SERVICE_RECORD_COMPLETION_RULE_START_DATE,
): boolean {
    return endDate !== null && (ruleStartDate === null || clientCalendarDate(endDate) >= ruleStartDate);
}

export function resolveClientServiceState(
    facts: ClientServiceStateFacts,
    completion: ClientRecordCompletion,
    now: Date = new Date(),
    ruleStartDate: ClientCalendarDate | null = SERVICE_RECORD_COMPLETION_RULE_START_DATE,
): { status: ServiceStatusType; serviceRecordOverdue: boolean } {
    const { serviceStatus, startDate, endDate, bookingConfirmedAt } = facts;
    const byDates = computeServiceStatus(serviceStatus, startDate, endDate, bookingConfirmedAt, now);
    if (completion === "latched" && !isManualStatus(serviceStatus) && byDates !== SERVICE_STATUS.PRE_BOOKING) {
        return { status: SERVICE_STATUS.COMPLETED, serviceRecordOverdue: false };
    }
    if (byDates !== SERVICE_STATUS.ACTIVE && byDates !== SERVICE_STATUS.COMPLETED) {
        return { status: byDates, serviceRecordOverdue: false };
    }

    if (completion === "none" || !clientRecordCompletionRuleApplies(endDate, ruleStartDate)) {
        return { status: byDates, serviceRecordOverdue: false };
    }

    if (completion === "complete") {
        return { status: SERVICE_STATUS.COMPLETED, serviceRecordOverdue: false };
    }

    return { status: byDates, serviceRecordOverdue: byDates === SERVICE_STATUS.COMPLETED };
}
