import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import { extractDocumentFieldValue } from "@/lib/eformsign/document-details";
import type { EformsignDocument } from "@/lib/eformsign/types";

function formatFieldDate(year?: string | null, month?: string | null, day?: string | null): string | null {
  if (!year || !month || !day) {
    return null;
  }

  const normalizedYear = year.length === 2 ? `20${year}` : year;
  return formatDateForDisplay(
    `${normalizedYear}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`,
    "",
  ) || null;
}

export function formatSingleFieldDate(
  value?: string | null,
  formatUnmatchedDate?: (value: string) => string | null,
): string | null {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const match = trimmed.match(
    /^(\d{2,4})\s*(?:년|[./-])\s*(\d{1,2})\s*(?:월|[./-])\s*(\d{1,2})\s*(?:일)?\.?$/
  );
  if (!match) {
    if (formatUnmatchedDate) return formatUnmatchedDate(trimmed);
    const looksLikeDate = /\d{4}/.test(trimmed) && /[-./]/.test(trimmed);
    return looksLikeDate ? formatDateForDisplay(trimmed, trimmed) : trimmed;
  }

  const [, year, month, day] = match;
  return formatFieldDate(year, month, day);
}

export function extractFieldDate(
  document: Pick<EformsignDocument, "fields" | "detail_template_info"> | null | undefined,
  aliases: {
    year: string[];
    month: string[];
    day: string[];
    full?: string[];
  },
  formatUnmatchedDate?: (value: string) => string | null,
): string | null {
  const splitDate = formatFieldDate(
    extractDocumentFieldValue(document, aliases.year),
    extractDocumentFieldValue(document, aliases.month),
    extractDocumentFieldValue(document, aliases.day)
  );
  if (splitDate) {
    return splitDate;
  }

  return formatSingleFieldDate(
    aliases.full ? extractDocumentFieldValue(document, aliases.full) : null,
    formatUnmatchedDate,
  );
}

export const CONTRACT_END_DATE_ALIASES = {
  year: ["계약 종료 년도", "계약종료년도", "endYear"],
  month: ["계약 종료 월", "계약종료월", "endMonth"],
  day: ["계약 종료 일", "계약종료일", "endDay"],
  full: ["계약 종료일", "계약종료일", "endDate", "contractEndDate"],
};

export const CONTRACT_START_DATE_ALIASES = {
  year: ["계약 시작 년도", "계약시작년도", "startYear"],
  month: ["계약 시작 월", "계약시작월", "startMonth"],
  day: ["계약 시작 일", "계약시작일", "startDay"],
  full: ["계약 시작일", "계약시작일", "서비스 시작일", "서비스시작일", "startDate"],
};
