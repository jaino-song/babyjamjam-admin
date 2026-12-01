import {
  DASHBOARD_DUE_WINDOW_BUSINESS_DAYS,
  dashboardFutureDateLabel,
  dashboardServiceEndDiff,
  dashboardServiceStartDiff,
  type DashboardDueWindowClient,
} from "@babyjamjam/shared/utils/dashboard-due-window";
import type { KrBusinessDayCalendar } from "@/lib/date/business-days";

export interface DashboardDueInfo {
  due: string;
  dueTone?: "urgent" | "soon";
}

function dueToneForBusinessDiff(diff: number): DashboardDueInfo["dueTone"] {
  if (diff <= DASHBOARD_DUE_WINDOW_BUSINESS_DAYS) return "urgent";
  if (diff <= 7) return "soon";
  return undefined;
}

function formatServiceDue(
  phase: "시작" | "종료",
  diff: number | null,
  date: string | null | undefined,
  today: Date,
): DashboardDueInfo | null {
  if (diff === null) return null;

  const label = `서비스 ${phase}`;
  if (diff < 0) return { due: `${label} ${Math.abs(diff)} 영업일 경과`, dueTone: "urgent" };
  if (diff === 0) {
    const dateLabel = dashboardFutureDateLabel(date, today);
    return { due: `${label} ${dateLabel ?? "오늘"}`, dueTone: "urgent" };
  }
  return { due: `${label} ${diff} 영업일 남음`, dueTone: dueToneForBusinessDiff(diff) };
}

export function dueForServiceStart(
  client: DashboardDueWindowClient,
  today: Date,
  calendar: KrBusinessDayCalendar,
): DashboardDueInfo | null {
  return formatServiceDue("시작", dashboardServiceStartDiff(client, today, calendar), client.startDate, today);
}

export function dueForServiceEnd(
  client: DashboardDueWindowClient,
  today: Date,
  calendar: KrBusinessDayCalendar,
): DashboardDueInfo | null {
  return formatServiceDue("종료", dashboardServiceEndDiff(client, today, calendar), client.endDate, today);
}
