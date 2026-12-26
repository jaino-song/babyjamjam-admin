import { isRealIsoDate } from "@babyjamjam/shared/utils/field-validation-message";

interface VoucherLookupYearOptions {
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
}: VoucherLookupYearOptions): number {
  const serviceDate = startDate && isRealIsoDate(startDate) ? startDate : endDate;
  if (serviceDate && isRealIsoDate(serviceDate)) {
    const serviceYear = Number(serviceDate.slice(0, 4));
    if (availableYears.length === 0 || availableYears.includes(serviceYear)) return serviceYear;
  }
  if (availableYears.length === 0 || availableYears.includes(currentYear)) return currentYear;
  return Math.max(...availableYears);
}
