import { type KrBusinessDayCalendar, type ServiceDayPolicy } from "./business-days";
export declare const DASHBOARD_DUE_WINDOW_BUSINESS_DAYS = 3;
export interface DashboardDueWindowClient {
    serviceStatus?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    allowSaturdayService?: boolean | null;
    allowSundayService?: boolean | null;
    allowHolidayService?: boolean | null;
}
export type DashboardDueGroup = "starting" | "ending";
export interface DashboardDueInfo {
    group: DashboardDueGroup;
    /** The start or end date, as YYYY-MM-DD in Korea time. */
    date: string;
    /** Business days from asOf to date, up to DASHBOARD_DUE_WINDOW_BUSINESS_DAYS. */
    businessDaysLeft: number;
}
export interface DashboardDueEntry<T> {
    client: T;
    due: DashboardDueInfo;
}
export interface DashboardDueSelection<T> {
    /** Today in Korea (YYYY-MM-DD), or "" when today is invalid. */
    asOf: string;
    starting: DashboardDueEntry<T>[];
    ending: DashboardDueEntry<T>[];
}
/** One cached service-day calendar per (base calendar, policy). */
export declare function calendarForServiceDays(calendar: KrBusinessDayCalendar, policy: ServiceDayPolicy): KrBusinessDayCalendar;
/**
 * The date as "M/D(요일)" in Korea time when it is later than today in Korea, otherwise null.
 * Used for a row whose date is in the future but has no business day in between.
 */
export declare function dashboardFutureDateLabel(dateValue: string | null | undefined, today: Date): string | null;
/** Business days from today to the start date, or null when it cannot be computed. */
export declare function dashboardServiceStartDiff(client: Pick<DashboardDueWindowClient, "startDate">, today: Date, calendar: KrBusinessDayCalendar): number | null;
/** Business days from today to the end date under the client's service days, or null. */
export declare function dashboardServiceEndDiff(client: Pick<DashboardDueWindowClient, "endDate" | "allowSaturdayService" | "allowSundayService" | "allowHolidayService">, today: Date, calendar: KrBusinessDayCalendar): number | null;
export declare function isServiceStartingWithinDueWindow(client: DashboardDueWindowClient, today: Date, calendar: KrBusinessDayCalendar): boolean;
export declare function isServiceEndingWithinDueWindow(client: DashboardDueWindowClient, today: Date, calendar: KrBusinessDayCalendar): boolean;
export declare function selectDashboardDueClients<T extends DashboardDueWindowClient & {
    id: number;
}>(clients: readonly T[], today: Date, calendar: KrBusinessDayCalendar): DashboardDueSelection<T>;
export declare function formatDashboardDueLabel(due: DashboardDueInfo, asOf: string): string;
