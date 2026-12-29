import { normalizeApiError, type ProblemError } from "@babyjamjam/shared";
import { isContractReviewWindowOpen } from "@babyjamjam/shared/constants/eformsign-doc-status";

import type { KrBusinessDayCalendar } from "@/lib/date/business-days";
import { calendarForEndDate } from "@/lib/eformsign/status-codes";
import type { ContractReviewEditKey, ContractReviewEditValues } from "@/services/eformsign";

export type ContractReviewEditKind = "amount" | "date" | "phone" | "text";

export interface ContractReviewEditFieldSpec {
    key: ContractReviewEditKey;
    label: string;
    kind: ContractReviewEditKind;
    /** data-component segment. */
    slug: string;
}

/** Display order. The server owns the allowlist; a key it does not return is not shown. */
export const CONTRACT_REVIEW_EDIT_FIELD_SPECS: readonly ContractReviewEditFieldSpec[] = [
    { key: "serviceCost", label: "서비스 비용", kind: "amount", slug: "service-cost" },
    { key: "governmentSupport", label: "정부지원금", kind: "amount", slug: "government-support" },
    { key: "selfPayment", label: "본인부담금", kind: "amount", slug: "self-payment" },
    { key: "servicePeriod", label: "서비스 기간", kind: "text", slug: "service-period" },
    { key: "contractStartDate", label: "계약 시작일", kind: "date", slug: "contract-start-date" },
    { key: "contractEndDate", label: "계약 종료일", kind: "date", slug: "contract-end-date" },
    { key: "selfPaymentReceiptDate", label: "본인부담금 수령일", kind: "date", slug: "self-payment-receipt-date" },
    { key: "provider1Name", label: "제공인력 1 성명", kind: "text", slug: "provider-1-name" },
    { key: "provider1Contact", label: "제공인력 1 연락처", kind: "phone", slug: "provider-1-contact" },
    { key: "provider2Name", label: "제공인력 2 성명", kind: "text", slug: "provider-2-name" },
    { key: "provider2Contact", label: "제공인력 2 연락처", kind: "phone", slug: "provider-2-contact" },
    { key: "provider2ChangeDate", label: "제공인력 2 변경일", kind: "text", slug: "provider-2-change-date" },
];

export const CONTRACT_REVIEW_EDIT_MESSAGES = {
    required: "값을 입력해 주세요. 이 화면에서는 값을 지울 수 없습니다.",
    amount: "원 단위 숫자를 10자리까지 입력해 주세요.",
    date: "날짜를 YYYY-MM-DD 형식의 실제 날짜로 입력해 주세요.",
    phone: "숫자, 하이픈, 공백으로 20자까지 입력해 주세요.",
    text: "100자까지 입력해 주세요.",
    amountSum: "정부지원금과 본인부담금의 합이 서비스 비용과 같아야 합니다.",
    dateOrder: "계약 종료일은 계약 시작일과 같거나 뒤여야 합니다.",
    unsupportedYear: "휴일 정보가 없는 연도의 날짜라 저장할 수 없습니다.",
    invalid: "입력한 값을 확인해 주세요.",
    stale: "문서가 그 사이에 바뀌어 저장하지 않았습니다. 다시 불러온 뒤 저장해 주세요. 입력한 내용은 남아 있습니다.",
    notEditable: "이 문서는 지금 검토 단계가 아니어서 저장하지 않았습니다.",
    busy: "이 문서에서 다른 처리가 진행 중이라 저장하지 않았습니다. 잠시 후 다시 시도해 주세요.",
    notSaved: "저장하지 않았습니다.",
    unconfirmed:
        "저장 결과를 확인하지 못했습니다. 다시 불러와 값을 확인하거나 문서 보기에서 내용을 확인해 주세요. 입력한 내용은 남아 있습니다.",
} as const;

export type ContractReviewEditFieldErrors = Partial<Record<ContractReviewEditKey, string>>;

const AMOUNT_PATTERN = /^\d{1,10}$/;
const PHONE_PATTERN = /^\d[\d\- ]{0,19}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_TEXT_LENGTH = 100;
const AMOUNT_KEYS = ["serviceCost", "governmentSupport", "selfPayment"] as const;

export function isRealDate(value: string): boolean {
    const match = DATE_PATTERN.exec(value);
    if (!match) return false;
    const [, year, month, day] = match.map(Number);
    if (year < 2000 || year > 2099) return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * True when a document ending on this date is outside the review window today, so its card
 * reads 서명 완료 instead of 검토 필요 and cannot be edited until the window opens.
 */
export function contractReviewEndDateLeavesWindow(
    endDate: string | undefined,
    calendar: KrBusinessDayCalendar,
    now: Date = new Date(),
): boolean {
    if (!endDate || !isRealDate(endDate)) return false;
    try {
        return !isContractReviewWindowOpen(endDate, now, calendarForEndDate(endDate, calendar));
    } catch {
        return false; // A year without holiday data: the server refuses to save it.
    }
}

function formatError(kind: ContractReviewEditKind, value: string): string | null {
    if (value.trim() === "") return CONTRACT_REVIEW_EDIT_MESSAGES.required;
    if (kind === "amount") return AMOUNT_PATTERN.test(value) ? null : CONTRACT_REVIEW_EDIT_MESSAGES.amount;
    if (kind === "date") return isRealDate(value) ? null : CONTRACT_REVIEW_EDIT_MESSAGES.date;
    if (kind === "phone") return PHONE_PATTERN.test(value) ? null : CONTRACT_REVIEW_EDIT_MESSAGES.phone;
    return value.length <= MAX_TEXT_LENGTH ? null : CONTRACT_REVIEW_EDIT_MESSAGES.text;
}

/** What the user typed that differs from the document. Surrounding spaces are not a change. */
export function changedContractReviewValues(
    current: ContractReviewEditValues,
    edits: ContractReviewEditValues,
): ContractReviewEditValues {
    const changes: ContractReviewEditValues = {};
    for (const { key } of CONTRACT_REVIEW_EDIT_FIELD_SPECS) {
        const edited = edits[key]?.trim();
        if (current[key] !== undefined && edited !== undefined && edited !== current[key]?.trim()) {
            changes[key] = edited;
        }
    }
    return changes;
}

/** Per-field format rules for the changed values only. */
export function contractReviewFormatErrors(changes: ContractReviewEditValues): ContractReviewEditFieldErrors {
    const errors: ContractReviewEditFieldErrors = {};
    for (const { key, kind } of CONTRACT_REVIEW_EDIT_FIELD_SPECS) {
        const value = changes[key];
        if (value === undefined) continue;
        const error = formatError(kind, value);
        if (error) errors[key] = error;
    }
    return errors;
}

/**
 * Rules between fields, on the values the document would hold after the save. Nothing is
 * recomputed: a mismatch is only reported, on the fields the user changed.
 */
export function contractReviewCrossFieldErrors(
    current: ContractReviewEditValues,
    changes: ContractReviewEditValues,
): ContractReviewEditFieldErrors {
    const errors: ContractReviewEditFieldErrors = {};
    const next = { ...current, ...changes };

    const changedAmounts = AMOUNT_KEYS.filter((key) => changes[key] !== undefined);
    const amounts = AMOUNT_KEYS.map((key) => next[key] ?? "");
    if (changedAmounts.length > 0 && amounts.every((value) => AMOUNT_PATTERN.test(value))) {
        const [cost, grant, self] = amounts.map(Number);
        if (grant + self !== cost) {
            for (const key of changedAmounts) errors[key] = CONTRACT_REVIEW_EDIT_MESSAGES.amountSum;
        }
    }

    const start = next.contractStartDate ?? "";
    const end = next.contractEndDate ?? "";
    const datesChanged = changes.contractStartDate !== undefined || changes.contractEndDate !== undefined;
    if (datesChanged && isRealDate(start) && isRealDate(end) && end < start) {
        errors[changes.contractEndDate !== undefined ? "contractEndDate" : "contractStartDate"] =
            CONTRACT_REVIEW_EDIT_MESSAGES.dateOrder;
    }
    return errors;
}

export function formatContractReviewAmount(value: string): string {
    return /^\d+$/.test(value) ? Number(value).toLocaleString("ko-KR") : value;
}

export interface ContractReviewEditFailure {
    message: string;
    fieldErrors: ContractReviewEditFieldErrors;
    /** The values on screen may be out of date: read the document again before another save. */
    needsReload: boolean;
}

/** Codes the server only returns when it wrote nothing. */
const NOT_SAVED_CODES = new Set([
    "ACCESS_DENIED",
    "AUTH_REQUIRED",
    "DEPENDENCY_UNAVAILABLE",
    "DOCUMENT_LOCK_LOST",
    "DOCUMENT_LOCK_UNAVAILABLE",
    "RESOURCE_NOT_FOUND",
    "UPSTREAM_INVALID_RESPONSE",
]);

function serverFieldErrors(errors: readonly ProblemError[]): ContractReviewEditFieldErrors {
    const fieldErrors: ContractReviewEditFieldErrors = {};
    for (const error of errors) {
        const spec = CONTRACT_REVIEW_EDIT_FIELD_SPECS.find(({ key }) => error.pointer === `/changes/${key}`);
        if (!spec) continue;
        if (error.code === "REQUIRED") fieldErrors[spec.key] = CONTRACT_REVIEW_EDIT_MESSAGES.required;
        else if (spec.kind === "amount" && error.code === "INVALID_VALUE") {
            fieldErrors[spec.key] = CONTRACT_REVIEW_EDIT_MESSAGES.amountSum;
        } else if (spec.kind === "date" && error.code === "INVALID_VALUE") {
            fieldErrors[spec.key] = CONTRACT_REVIEW_EDIT_MESSAGES.dateOrder;
        } else if (spec.kind === "date" && error.code === "OUT_OF_RANGE") {
            fieldErrors[spec.key] = CONTRACT_REVIEW_EDIT_MESSAGES.unsupportedYear;
        } else fieldErrors[spec.key] = CONTRACT_REVIEW_EDIT_MESSAGES[spec.kind];
    }
    return fieldErrors;
}

/** The read was refused because the document is no longer at the review step. */
export function isContractReviewNotEditable(error: unknown): boolean {
    return normalizeApiError(error, { locale: "ko-KR", operation: "read" }).problem?.code === "REQUEST_CONFLICT";
}

/** Anything that is not a recognised refusal counts as "not confirmed", never as unchanged. */
export function describeContractReviewSaveFailure(error: unknown): ContractReviewEditFailure {
    const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
    const code = normalized.problem?.code;
    const refusal = (message: string, needsReload = false): ContractReviewEditFailure => ({
        message,
        fieldErrors: {},
        needsReload,
    });

    if (code === "VALIDATION_FAILED") {
        return {
            message: CONTRACT_REVIEW_EDIT_MESSAGES.invalid,
            fieldErrors: serverFieldErrors(normalized.problem?.errors ?? []),
            needsReload: false,
        };
    }
    if (code === "REQUEST_STALE") return refusal(CONTRACT_REVIEW_EDIT_MESSAGES.stale, true);
    if (code === "REQUEST_CONFLICT") return refusal(CONTRACT_REVIEW_EDIT_MESSAGES.notEditable);
    if (code === "DOCUMENT_FINALIZE_IN_PROGRESS") return refusal(CONTRACT_REVIEW_EDIT_MESSAGES.busy);
    if (code && NOT_SAVED_CODES.has(code)) {
        return refusal(`${CONTRACT_REVIEW_EDIT_MESSAGES.notSaved} ${normalized.message}`);
    }
    return refusal(CONTRACT_REVIEW_EDIT_MESSAGES.unconfirmed, true);
}
