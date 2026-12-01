import {
  dashboardFutureDateLabel,
  dashboardServiceEndDiff,
  dashboardServiceStartDiff,
} from "@babyjamjam/shared/utils/dashboard-due-window";

import type { Client } from "@/lib/client/types";
import {
  isoDateInKorea,
  KR_BUILTIN_CALENDAR,
  type KrBusinessDayCalendar,
  type ServiceDayPolicy,
} from "@/lib/date/business-days";
import {
  type ClientServiceDayFlags,
  serviceDayPolicyOfClient,
} from "@/lib/date/service-day-policy";

export { calendarForServiceDays } from "@babyjamjam/shared/utils/dashboard-due-window";

export interface DashboardClientDue {
  label: string;
}

export function normalizeIsoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) {
    return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return isoDateInKorea(date);
}

function formatBusinessDue(
  prefix: string,
  diff: number,
  serviceDate?: { value: string | null | undefined; today: Date },
) {
  if (diff < 0) return `${prefix} ${Math.abs(diff)} 영업일 경과`;
  if (diff === 0) {
    const dateLabel = serviceDate && dashboardFutureDateLabel(serviceDate.value, serviceDate.today);
    return `${prefix} ${dateLabel ?? "오늘"}`;
  }
  return `${prefix} ${diff} 영업일 남음`;
}

export function getServiceStartDueLabel(
  startDate: string | null | undefined,
  today = new Date(),
  calendar: KrBusinessDayCalendar = KR_BUILTIN_CALENDAR,
): string | null {
  const diff = dashboardServiceStartDiff({ startDate }, today, calendar);
  return diff === null ? null : formatBusinessDue("서비스 시작", diff, { value: startDate, today });
}

export function getServiceEndDueLabel(
  endDate: string | null | undefined,
  today = new Date(),
  calendar: KrBusinessDayCalendar = KR_BUILTIN_CALENDAR,
  serviceDays?: ServiceDayPolicy,
): string | null {
  const diff = dashboardServiceEndDiff({
    endDate,
    allowSaturdayService: serviceDays?.saturday,
    allowSundayService: serviceDays?.sunday,
    allowHolidayService: serviceDays?.holiday,
  }, today, calendar);
  return diff === null ? null : formatBusinessDue("서비스 종료", diff, { value: endDate, today });
}

function getReplacementRequestDueLabel(
  requestedAt: string | null | undefined,
  today: Date,
  calendar: KrBusinessDayCalendar,
): string | null {
  const requestedIso = normalizeIsoDate(requestedAt);
  if (!requestedIso) return null;

  const diffLabel = (candidate: KrBusinessDayCalendar) => {
    const diff = candidate.diffBusinessDays(requestedIso, isoDateInKorea(today));
    return diff === null ? null : formatBusinessDue("교체 요청", diff);
  };
  try {
    return diffLabel(calendar);
  } catch {
    if (calendar === KR_BUILTIN_CALENDAR) return null;
  }
  try {
    return diffLabel(KR_BUILTIN_CALENDAR);
  } catch {
    return null;
  }
}

export function getDashboardClientDueLabel(
  client: Pick<Client, "serviceStatus" | "startDate" | "endDate" | "createdAt"> & ClientServiceDayFlags,
  options: {
    contractRequired?: boolean;
    upcoming?: boolean;
    today?: Date;
    /** Branch calendar; the built-in one while it loads. */
    calendar?: KrBusinessDayCalendar;
  } = {},
): string | null {
  const today = options.today ?? new Date();
  const calendar = options.calendar ?? KR_BUILTIN_CALENDAR;

  if (options.contractRequired || options.upcoming || client.serviceStatus === "waiting") {
    return getServiceStartDueLabel(client.startDate, today, calendar);
  }

  switch (client.serviceStatus) {
    case "active":
      return getServiceEndDueLabel(client.endDate, today, calendar, serviceDayPolicyOfClient(client));
    case "replacement_requested":
      return getReplacementRequestDueLabel(client.createdAt, today, calendar);
    case "completed":
    case "terminated":
      return null;
    default:
      return null;
  }
}
