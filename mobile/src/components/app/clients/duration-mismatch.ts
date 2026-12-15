import { isStrictIsoDate } from "@/lib/contracts/date-input";
import type { KrBusinessDayCalendar } from "@/lib/date/business-days";

export interface ServiceDateDurationCheck {
  periodKey: string;
  businessDays: number | null;
  hasMismatch: boolean;
}

export function getServiceDateDurationPeriodKey(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
  duration: number | null | undefined,
): string {
  return JSON.stringify([startDate ?? "", endDate ?? "", duration ?? null]);
}

export function getServiceDateDurationCheck(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
  duration: number | null | undefined,
  calendar: KrBusinessDayCalendar,
): ServiceDateDurationCheck {
  const periodKey = getServiceDateDurationPeriodKey(startDate, endDate, duration);
  let businessDays: number | null = null;

  if (startDate && endDate) {
    try {
      businessDays = calendar.countBusinessDays(startDate, endDate);
    } catch {
      businessDays = null;
    }
  }

  const hasPositiveIntegerDuration = Number.isSafeInteger(duration) && (duration ?? 0) > 0;

  return {
    periodKey,
    businessDays,
    hasMismatch: businessDays !== null && hasPositiveIntegerDuration && duration !== businessDays,
  };
}

/**
 * Calendar years the form's own dates need on top of the default window: the
 * year of each complete date, plus the year after the start date because a
 * period that starts in December ends in January.
 */
export function calendarYearsForDates(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
): number[] {
  const years = new Set<number>();
  if (startDate && isStrictIsoDate(startDate)) {
    years.add(Number(startDate.slice(0, 4)));
    years.add(Number(startDate.slice(0, 4)) + 1);
  }
  if (endDate && isStrictIsoDate(endDate)) years.add(Number(endDate.slice(0, 4)));
  return [...years];
}
