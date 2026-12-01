import {
    DEFAULT_SERVICE_DAY_POLICY,
    isoDateInKorea,
    KR_BUILTIN_CALENDAR,
    type KrBusinessDayCalendar,
    type ServiceDayPolicy,
} from "./business-days";

export const DASHBOARD_DUE_WINDOW_BUSINESS_DAYS = 3;

export interface DashboardDueWindowClient {
    serviceStatus?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    allowSaturdayService?: boolean | null;
    allowSundayService?: boolean | null;
    allowHolidayService?: boolean | null;
}

const SERVICE_CALENDARS = new WeakMap<KrBusinessDayCalendar, Map<string, KrBusinessDayCalendar>>();
const KOREAN_WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** One cached service-day calendar per (base calendar, policy). */
export function calendarForServiceDays(
    calendar: KrBusinessDayCalendar,
    policy: ServiceDayPolicy,
): KrBusinessDayCalendar {
    if (!policy.saturday && !policy.sunday && !policy.holiday) return calendar;

    const key = `${policy.saturday ? 1 : 0}${policy.sunday ? 1 : 0}${policy.holiday ? 1 : 0}`;
    let byPolicy = SERVICE_CALENDARS.get(calendar);
    if (!byPolicy) {
        byPolicy = new Map();
        SERVICE_CALENDARS.set(calendar, byPolicy);
    }
    let wrapped = byPolicy.get(key);
    if (!wrapped) {
        wrapped = calendar.withServiceDays(policy);
        byPolicy.set(key, wrapped);
    }
    return wrapped;
}

function serviceDayPolicyOfClient(client: DashboardDueWindowClient): ServiceDayPolicy {
    return {
        saturday: client.allowSaturdayService ?? false,
        sunday: client.allowSundayService ?? false,
        holiday: client.allowHolidayService ?? false,
    };
}

function normalizeIsoDate(value: string | null | undefined): string | null {
    if (!value) return null;
    const match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (match) {
        return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
    }

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return isoDateInKorea(date);
}

function todayIsoInKorea(today: Date): string | null {
    return Number.isNaN(today.getTime()) ? null : isoDateInKorea(today);
}

/**
 * The date as "M/D(요일)" in Korea time when it is later than today in Korea, otherwise null.
 * Used for a row whose date is in the future but has no business day in between.
 */
export function dashboardFutureDateLabel(
    dateValue: string | null | undefined,
    today: Date,
): string | null {
    const targetIso = normalizeIsoDate(dateValue);
    const todayIso = todayIsoInKorea(today);
    if (!targetIso || !todayIso || targetIso <= todayIso) return null;

    const date = new Date(`${targetIso}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== targetIso) return null;

    const weekday = KOREAN_WEEKDAYS[date.getUTCDay()];
    return `${date.getUTCMonth() + 1}/${date.getUTCDate()}(${weekday})`;
}

function businessDayDiff(
    targetIso: string | null,
    todayIso: string | null,
    calendar: KrBusinessDayCalendar,
    policy: ServiceDayPolicy = DEFAULT_SERVICE_DAY_POLICY,
): number | null {
    if (!targetIso || !todayIso) return null;

    try {
        return calendarForServiceDays(calendar, policy).diffBusinessDays(targetIso, todayIso);
    } catch {
        if (calendar === KR_BUILTIN_CALENDAR) return null;
    }

    try {
        return calendarForServiceDays(KR_BUILTIN_CALENDAR, policy).diffBusinessDays(targetIso, todayIso);
    } catch {
        return null;
    }
}

/** Business days from today to the start date, or null when it cannot be computed. */
export function dashboardServiceStartDiff(
    client: Pick<DashboardDueWindowClient, "startDate">,
    today: Date,
    calendar: KrBusinessDayCalendar,
): number | null {
    return businessDayDiff(normalizeIsoDate(client.startDate), todayIsoInKorea(today), calendar);
}

/** Business days from today to the end date under the client's service days, or null. */
export function dashboardServiceEndDiff(
    client: Pick<
        DashboardDueWindowClient,
        "endDate" | "allowSaturdayService" | "allowSundayService" | "allowHolidayService"
    >,
    today: Date,
    calendar: KrBusinessDayCalendar,
): number | null {
    return businessDayDiff(
        normalizeIsoDate(client.endDate),
        todayIsoInKorea(today),
        calendar,
        serviceDayPolicyOfClient(client),
    );
}

function isWithinDueWindow(
    targetDate: string | null | undefined,
    today: Date,
    calendar: KrBusinessDayCalendar,
    policy?: ServiceDayPolicy,
): boolean {
    const targetIso = normalizeIsoDate(targetDate);
    const todayIso = todayIsoInKorea(today);
    // A past date can have a zero business-day diff across a weekend.
    if (!targetIso || !todayIso || targetIso < todayIso) return false;

    const diff = businessDayDiff(targetIso, todayIso, calendar, policy);
    return diff !== null && diff <= DASHBOARD_DUE_WINDOW_BUSINESS_DAYS;
}

export function isServiceStartingWithinDueWindow(
    client: DashboardDueWindowClient,
    today: Date,
    calendar: KrBusinessDayCalendar,
): boolean {
    if (client.serviceStatus === "completed" || client.serviceStatus === "terminated") return false;
    return isWithinDueWindow(client.startDate, today, calendar);
}

export function isServiceEndingWithinDueWindow(
    client: DashboardDueWindowClient,
    today: Date,
    calendar: KrBusinessDayCalendar,
): boolean {
    if (client.serviceStatus !== "active") return false;
    return isWithinDueWindow(client.endDate, today, calendar, serviceDayPolicyOfClient(client));
}
