import { isStrictIsoDate } from "@/lib/contracts/date-input";
import type { useVoucherPriceInfos, VoucherPriceInfo } from "@/hooks/useVoucherData";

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

type VoucherAmounts = Record<"fullPrice" | "grant" | "actualPrice", string>;
type VoucherAmountFields = Partial<Record<keyof VoucherAmounts, string | null>>;

interface OpeningVoucher extends VoucherAmountFields {
  startDate?: string | null;
  voucherClient: boolean;
  type?: string | null;
  duration?: number | null;
}

type VoucherLookup = Pick<ReturnType<typeof useVoucherPriceInfos>, "data" | "isError" | "isLoading" | "isPaused">;

function readAmounts(row?: VoucherAmountFields): VoucherAmounts | null {
  const fullPrice = row?.fullPrice?.replace(/,/g, "").trim();
  const grant = row?.grant?.replace(/,/g, "").trim();
  const actualPrice = row?.actualPrice?.replace(/,/g, "").trim();
  if (!fullPrice || !grant || !actualPrice) return null;
  if (![fullPrice, grant, actualPrice].every((amount) => Number.isFinite(Number(amount)))) return null;
  return { fullPrice, grant, actualPrice };
}

function pricesForDuration(rows: VoucherPriceInfo[] | undefined, duration: number) {
  return readAmounts(rows?.find((row) => Number(row.duration) === duration));
}

function isListedYear(year: number, availableYears: readonly number[]) {
  return availableYears.length === 0 || availableYears.includes(year);
}

function sameAmounts(amounts: VoucherAmounts, other: VoucherAmounts) {
  return Number(amounts.fullPrice) === Number(other.fullPrice)
    && Number(amounts.grant) === Number(other.grant)
    && Number(amounts.actualPrice) === Number(other.actualPrice);
}

function isLookupPending({ data, isLoading, isPaused }: VoucherLookup) {
  return isLoading || (isPaused && !data);
}

interface VoucherRepricingOpening {
  /** Year of the stored start date; null when that date is empty or its year has no price table. */
  year: number | null;
  availableYears: readonly number[];
  type: string;
  duration: number;
  amounts: VoucherAmounts;
}

// Stored amounts can be any listed year's table amounts, not only the opening year's.
function matchesAListedTable(
  rows: VoucherPriceInfo[] | undefined,
  { availableYears, duration, amounts }: VoucherRepricingOpening,
) {
  return rows?.some((row) => {
    if (row.year === undefined || !isListedYear(row.year, availableYears) || Number(row.duration) !== duration) {
      return false;
    }
    const table = readAmounts(row);
    return table !== null && sameAmounts(amounts, table);
  }) ?? false;
}

export function getVoucherRepricingOpening(
  opening: OpeningVoucher | null,
  startDate: string | null | undefined,
  year: number,
  { availableYears }: Pick<VoucherLookupYearInput, "availableYears">,
): VoucherRepricingOpening | null {
  if (!opening?.voucherClient || !opening.type || !opening.duration) return null;
  if (!startDate || !isStrictIsoDate(startDate) || Number(startDate.slice(0, 4)) !== year) return null;
  const amounts = readAmounts(opening);
  if (!amounts) return null;
  const storedYear = opening.startDate && isStrictIsoDate(opening.startDate)
    ? Number(opening.startDate.slice(0, 4))
    : null;
  const openingYear = storedYear !== null && isListedYear(storedYear, availableYears) ? storedYear : null;
  return openingYear === year
    ? null
    : { year: openingYear, availableYears, type: opening.type, duration: opening.duration, amounts };
}

// False until the all-years rows answer: before that the stored amounts may have been changed by hand.
export function storedAmountsMatchTable(opening: VoucherRepricingOpening | null, allYearsLookup: VoucherLookup) {
  return opening !== null && !isLookupPending(allYearsLookup) && matchesAListedTable(allYearsLookup.data, opening);
}

export function resolveVoucherRepricing(
  opening: VoucherRepricingOpening | null,
  allYearsLookup: VoucherLookup,
  currentLookup: VoucherLookup,
) {
  if (!opening) return null;
  const { year: openingYear, duration, amounts: stored } = opening;
  const comparisonPending = isLookupPending(allYearsLookup);
  const currentPending = isLookupPending(currentLookup);
  const newTable = pricesForDuration(currentLookup.data, duration);
  // With no opening year to leave, amounts that are already the new year's own need no change.
  const alreadyNewTable = openingYear === null && newTable !== null && sameAmounts(stored, newTable);

  if (allYearsLookup.isError || currentLookup.isError
    || (!comparisonPending && !matchesAListedTable(allYearsLookup.data, opening))
    || (!currentPending && (!newTable || alreadyNewTable))) {
    return { openingYear, pending: false, prices: null };
  }
  const pending = comparisonPending || currentPending;
  return { openingYear, pending, prices: pending ? null : newTable };
}
