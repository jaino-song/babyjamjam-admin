"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DASHBOARD_DUE_WINDOW_BUSINESS_DAYS = void 0;
exports.calendarForServiceDays = calendarForServiceDays;
exports.dashboardFutureDateLabel = dashboardFutureDateLabel;
exports.dashboardServiceStartDiff = dashboardServiceStartDiff;
exports.dashboardServiceEndDiff = dashboardServiceEndDiff;
exports.isServiceStartingWithinDueWindow = isServiceStartingWithinDueWindow;
exports.isServiceEndingWithinDueWindow = isServiceEndingWithinDueWindow;
exports.selectDashboardDueClients = selectDashboardDueClients;
exports.formatDashboardDueLabel = formatDashboardDueLabel;
const business_days_1 = require("./business-days");
exports.DASHBOARD_DUE_WINDOW_BUSINESS_DAYS = 3;
const SERVICE_CALENDARS = new WeakMap();
const KOREAN_WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
/** One cached service-day calendar per (base calendar, policy). */
function calendarForServiceDays(calendar, policy) {
    if (!policy.saturday && !policy.sunday && !policy.holiday)
        return calendar;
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
function serviceDayPolicyOfClient(client) {
    return {
        saturday: client.allowSaturdayService ?? false,
        sunday: client.allowSundayService ?? false,
        holiday: client.allowHolidayService ?? false,
    };
}
function normalizeIsoDate(value) {
    if (!value)
        return null;
    const match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (match) {
        return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime()))
        return null;
    return (0, business_days_1.isoDateInKorea)(date);
}
function todayIsoInKorea(today) {
    return Number.isNaN(today.getTime()) ? null : (0, business_days_1.isoDateInKorea)(today);
}
function parseCalendarDate(iso) {
    const date = new Date(`${iso}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? date : null;
}
function formatFutureCalendarDate(targetIso, asOf) {
    if (targetIso <= asOf)
        return null;
    const date = parseCalendarDate(targetIso);
    if (!date)
        return null;
    const weekday = KOREAN_WEEKDAYS[date.getUTCDay()];
    return `${date.getUTCMonth() + 1}/${date.getUTCDate()}(${weekday})`;
}
/**
 * The date as "M/D(요일)" in Korea time when it is later than today in Korea, otherwise null.
 * Used for a row whose date is in the future but has no business day in between.
 */
function dashboardFutureDateLabel(dateValue, today) {
    const targetIso = normalizeIsoDate(dateValue);
    const todayIso = todayIsoInKorea(today);
    if (!targetIso || !todayIso)
        return null;
    return formatFutureCalendarDate(targetIso, todayIso);
}
function businessDayDiff(targetIso, todayIso, calendar, policy = business_days_1.DEFAULT_SERVICE_DAY_POLICY) {
    if (!targetIso || !todayIso)
        return null;
    try {
        return calendarForServiceDays(calendar, policy).diffBusinessDays(targetIso, todayIso);
    }
    catch {
        if (calendar === business_days_1.KR_BUILTIN_CALENDAR)
            return null;
    }
    try {
        return calendarForServiceDays(business_days_1.KR_BUILTIN_CALENDAR, policy).diffBusinessDays(targetIso, todayIso);
    }
    catch {
        return null;
    }
}
/** Business days from today to the start date, or null when it cannot be computed. */
function dashboardServiceStartDiff(client, today, calendar) {
    return businessDayDiff(normalizeIsoDate(client.startDate), todayIsoInKorea(today), calendar);
}
/** Business days from today to the end date under the client's service days, or null. */
function dashboardServiceEndDiff(client, today, calendar) {
    return businessDayDiff(normalizeIsoDate(client.endDate), todayIsoInKorea(today), calendar, serviceDayPolicyOfClient(client));
}
function isWithinDueWindow(targetDate, today, calendar, policy) {
    const targetIso = normalizeIsoDate(targetDate);
    const todayIso = todayIsoInKorea(today);
    // A past date can have a zero business-day diff across a weekend.
    if (!targetIso || !todayIso || targetIso < todayIso)
        return false;
    const diff = businessDayDiff(targetIso, todayIso, calendar, policy);
    return diff !== null && diff <= exports.DASHBOARD_DUE_WINDOW_BUSINESS_DAYS;
}
function isServiceStartingWithinDueWindow(client, today, calendar) {
    if (client.serviceStatus === "completed" || client.serviceStatus === "terminated")
        return false;
    return isWithinDueWindow(client.startDate, today, calendar);
}
function isServiceEndingWithinDueWindow(client, today, calendar) {
    if (client.serviceStatus !== "active")
        return false;
    return isWithinDueWindow(client.endDate, today, calendar, serviceDayPolicyOfClient(client));
}
function compareDueEntries(first, second) {
    if (first.due.date < second.due.date)
        return -1;
    if (first.due.date > second.due.date)
        return 1;
    return first.client.id - second.client.id;
}
function selectDashboardDueClients(clients, today, calendar) {
    const asOf = todayIsoInKorea(today);
    if (!asOf)
        return { asOf: "", starting: [], ending: [] };
    const starting = [];
    const ending = [];
    const seenIds = new Set();
    for (const client of clients) {
        if (seenIds.has(client.id))
            continue;
        seenIds.add(client.id);
        if (isServiceStartingWithinDueWindow(client, today, calendar)) {
            const date = normalizeIsoDate(client.startDate);
            const businessDaysLeft = dashboardServiceStartDiff(client, today, calendar);
            if (date && businessDaysLeft !== null) {
                starting.push({ client, due: { group: "starting", date, businessDaysLeft } });
            }
        }
        else if (isServiceEndingWithinDueWindow(client, today, calendar)) {
            const date = normalizeIsoDate(client.endDate);
            const businessDaysLeft = dashboardServiceEndDiff(client, today, calendar);
            if (date && businessDaysLeft !== null) {
                ending.push({ client, due: { group: "ending", date, businessDaysLeft } });
            }
        }
    }
    return { asOf, starting: starting.sort(compareDueEntries), ending: ending.sort(compareDueEntries) };
}
function formatDashboardDueLabel(due, asOf) {
    const prefix = due.group === "starting" ? "서비스 시작" : "서비스 종료";
    const { businessDaysLeft, date } = due;
    if (businessDaysLeft > 0)
        return `${prefix} ${businessDaysLeft} 영업일 남음`;
    if (businessDaysLeft < 0)
        return `${prefix} ${Math.abs(businessDaysLeft)} 영업일 경과`;
    const futureDate = parseCalendarDate(asOf) ? formatFutureCalendarDate(date, asOf) : null;
    return `${prefix} ${futureDate ?? "오늘"}`;
}
