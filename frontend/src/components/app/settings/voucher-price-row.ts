import { ParsedVoucherPriceItem } from "@/hooks/useVoucherPriceImageParsing";

// Plain or comma-grouped digits, the only form the backend stores.
const VOUCHER_AMOUNT_PATTERN = /^(\d+|\d{1,3}(,\d{3})+)$/;

export function isReadableAmount(amount: string): boolean {
  return VOUCHER_AMOUNT_PATTERN.test(amount);
}

// A blocked row is one the backend would refuse, or whose total is 0.
export function isBlockedRow({ type, duration, fullPrice, grant, actualPrice }: ParsedVoucherPriceItem): boolean {
  return (
    ![fullPrice, grant, actualPrice].every(isReadableAmount) ||
    Number(fullPrice.replace(/,/g, "")) === 0 ||
    !Number.isInteger(duration) ||
    duration < 1 ||
    !type?.trim()
  );
}

// A warning names its row only by its prefix, "행 N (" or "행 N:".
export function isWarningOfRow(warning: string, index: number): boolean {
  return warning.startsWith(`행 ${index + 1} (`) || warning.startsWith(`행 ${index + 1}:`);
}
