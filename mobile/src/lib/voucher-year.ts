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
  endDate?: string | null;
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

function isLookupPending({ data, isLoading, isPaused }: VoucherLookup) {
  return isLoading || (isPaused && !data);
}

interface VoucherRepricingOpening {
  year: number;
  type: string;
  duration: number;
  amounts: VoucherAmounts;
}

export function getVoucherRepricingOpening(
  opening: OpeningVoucher | null,
  startDate: string | null | undefined,
  year: number,
  yearOptions: Pick<VoucherLookupYearInput, "availableYears" | "currentYear">,
): VoucherRepricingOpening | null {
  if (!opening?.voucherClient || !opening.type || !opening.duration) return null;
  if (!startDate || !isStrictIsoDate(startDate) || Number(startDate.slice(0, 4)) !== year) return null;
  const amounts = readAmounts(opening);
  if (!amounts) return null;
  const openingYear = resolveVoucherLookupYear({ ...yearOptions, startDate: opening.startDate, endDate: opening.endDate });
  return openingYear === year ? null : { year: openingYear, type: opening.type, duration: opening.duration, amounts };
}

export function resolveVoucherRepricing(
  opening: VoucherRepricingOpening | null,
  openingLookup: VoucherLookup,
  currentLookup: VoucherLookup,
) {
  if (!opening) return null;
  const { year: openingYear, duration, amounts: stored } = opening;
  const openingPending = isLookupPending(openingLookup);
  const currentPending = isLookupPending(currentLookup);
  const originalTable = pricesForDuration(openingLookup.data, duration);
  const newTable = pricesForDuration(currentLookup.data, duration);
  const matchesOpeningTable = originalTable !== null
    && Number(stored.fullPrice) === Number(originalTable.fullPrice)
    && Number(stored.grant) === Number(originalTable.grant)
    && Number(stored.actualPrice) === Number(originalTable.actualPrice);

  if (openingLookup.isError || currentLookup.isError
    || (!openingPending && !matchesOpeningTable) || (!currentPending && !newTable)) {
    return { openingYear, pending: false, prices: null };
  }
  const pending = openingPending || currentPending;
  return { openingYear, pending, prices: pending ? null : newTable };
}
