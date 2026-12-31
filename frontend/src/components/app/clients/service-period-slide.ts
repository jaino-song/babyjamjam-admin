import type { KrBusinessDayCalendar, ServiceDayPolicy } from "@/lib/date/business-days";

type ServicePeriod = { startDate: string; endDate: string };

export type HeldServicePeriod = ServicePeriod & { serviceDays: ServiceDayPolicy };

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function holdServicePeriod(
  startDate: string,
  endDate: string,
  serviceDays: ServiceDayPolicy,
): HeldServicePeriod | null {
  return isIsoDate(startDate) && isIsoDate(endDate) && endDate >= startDate
    ? { startDate, endDate, serviceDays }
    : null;
}

export function slideServicePeriodEnd(input: {
  heldCalendar: KrBusinessDayCalendar;
  calendar: KrBusinessDayCalendar;
  held: ServicePeriod | null;
  nextStartDate: string;
}): { endDate: string; days: number } | null {
  const { heldCalendar, calendar, held, nextStartDate } = input;
  if (!held || !isIsoDate(held.startDate) || !isIsoDate(held.endDate) || !isIsoDate(nextStartDate)) return null;

  const days = countHeldServiceDays(heldCalendar, held);
  if (days === null || days < 1) return null;

  const endDate = calendar.calcEndDateBusinessDays(nextStartDate, days);
  return endDate ? { endDate, days } : null;
}

function countHeldServiceDays(calendar: KrBusinessDayCalendar, held: ServicePeriod): number | null {
  try {
    return calendar.countBusinessDays(held.startDate, held.endDate);
  } catch {
    return null;
  }
}

export function matchesStoredServiceDayCount(
  calendar: KrBusinessDayCalendar,
  stored: {
    startDate?: string | null;
    endDate?: string | null;
    duration?: number | null;
    allowSaturdayService?: boolean | null;
    allowSundayService?: boolean | null;
    allowHolidayService?: boolean | null;
  } | null,
  duration: number | null | undefined,
  businessDays: number | null,
): boolean {
  if (!stored || stored.duration !== duration || businessDays === null) return false;

  // Unlike the slide draft, the opening baseline retains the stored dates and choices.
  const held = holdServicePeriod(stored.startDate ?? "", stored.endDate ?? "", {
    saturday: stored.allowSaturdayService ?? false,
    sunday: stored.allowSundayService ?? false,
    holiday: stored.allowHolidayService ?? false,
  });
  return held !== null && countHeldServiceDays(calendar.withServiceDays(held.serviceDays), held) === businessDays;
}
