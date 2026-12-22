import { isStrictIsoDate } from "@/lib/contracts/date-input";

interface VoucherLookupYearInput {
  startDate?: string | null;
  endDate?: string | null;
  availableYears: readonly number[];
  currentYear?: number;
}

export function resolveVoucherLookupYear({
  startDate,
  endDate,
  availableYears,
  currentYear = new Date().getFullYear(),
}: VoucherLookupYearInput): number {
  const serviceDate = startDate && isStrictIsoDate(startDate) ? startDate : endDate;
  if (serviceDate && isStrictIsoDate(serviceDate)) {
    const serviceYear = Number(serviceDate.slice(0, 4));
    if (availableYears.length === 0 || availableYears.includes(serviceYear)) {
      return serviceYear;
    }
  }

  if (availableYears.length === 0 || availableYears.includes(currentYear)) {
    return currentYear;
  }

  return Math.max(...availableYears);
}
