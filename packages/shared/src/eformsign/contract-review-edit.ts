/**
 * 문서 수정 at the review step: the rules and texts the desktop and mobile edit views share.
 * No framework code here; each app passes in its own calendar and API client.
 */
import { calendarForEndDate, isContractReviewWindowOpen } from "../constants/eformsign-doc-status";
import { normalizeEformsignStatusCode } from "../constants/eformsign-status-codes";
import { normalizeApiError, type ProblemError } from "../errors/problem-details";
import type { KrBusinessDayCalendar } from "../utils/business-days";
import { formatIsoDateInput } from "../utils/date-input";

export type ContractReviewEditKey =
    | "serviceCost"
    | "governmentSupport"
    | "selfPayment"
    | "servicePeriod"
    | "contractStartDate"
    | "contractEndDate"
    | "selfPaymentReceiptDate"
    | "provider1Name"
    | "provider1Contact"
    | "provider2Name"
    | "provider2Contact"
    | "provider2ChangeDate";

/** Only the fields the document actually has are present. */
export type ContractReviewEditValues = Partial<Record<ContractReviewEditKey, string>>;

export interface ContractReviewEditSnapshot {
    revision: number;
    values: ContractReviewEditValues;
}

export interface ContractReviewEditSavePayload {
    revision: number;
    changes: ContractReviewEditValues;
}

export const CONTRACT_REVIEW_EDIT_COPY = {
    action: "문서 수정",
    title: "문서 수정",
    notice: "저장하면 eformsign 계약서의 값이 바뀝니다. 고객 서명은 그대로이고 계약은 완료되지 않은 채 검토 단계에 남습니다. 앱에 저장된 고객 정보는 바뀌지 않습니다.",
    endDateLeavesWindow:
        "이 종료일로 저장하면 서명 완료로 돌아가고, 새 종료일의 검토 기간(종료일 1영업일 전부터)이 될 때까지 여기에서 다시 수정할 수 없습니다.",
    pending: "저장하고 있습니다. 최대 1분 정도 걸릴 수 있습니다.",
    endDateCompletion:
        "계약을 완료할 때는 고객 정보의 종료일이 계약 종료일과, 두 날짜로 적힌 서비스 기간의 끝날짜에 들어갈 수 있으니 고객 정보의 종료일도 같게 바꿔 주세요.",
    checkServicePeriod: "계약 날짜를 바꿨으니 서비스 기간도 맞는지 확인해 주세요.",
    success: "문서를 수정했습니다.",
    successOutsideWindow: "문서를 수정했습니다. 새 종료일의 검토 기간이 될 때까지 서명 완료로 표시됩니다.",
    loadFailure: "문서 값을 불러오지 못했습니다",
    loadNotEditable: "지금은 검토 단계가 아니어서 수정할 수 없습니다",
    reloadFailure: "문서를 다시 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.",
    noFields: "이 문서에는 수정할 수 있는 항목이 없습니다.",
    cancel: "취소",
    save: "저장",
    saving: "저장 중",
    reload: "다시 불러오기",
} as const;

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
        "저장 결과를 확인하지 못했습니다. 다시 불러와 값을 확인하거나 계약서를 열어 내용을 확인해 주세요. 입력한 내용은 남아 있습니다.",
    // The form was left before the answer came: nothing typed remains and it has no button to name.
    leftNotSaved: "문서 수정 내용을 저장하지 않았습니다.",
    leftInvalid: "입력한 값에 확인이 필요한 항목이 있습니다. 문서 수정을 다시 열어 확인해 주세요.",
    leftStale: "문서가 그 사이에 바뀌었습니다. 문서 수정을 다시 열어 저장해 주세요.",
    leftNotEditable: "이 문서는 지금 검토 단계가 아닙니다.",
    leftBusy: "이 문서에서 다른 처리가 진행 중이었습니다. 잠시 후 다시 시도해 주세요.",
    leftUnconfirmed: "문서 수정 결과를 확인하지 못했습니다. 계약서를 열어 내용을 확인해 주세요.",
} as const;

export type ContractReviewEditFieldErrors = Partial<Record<ContractReviewEditKey, string>>;

const AMOUNT_PATTERN = /^\d{1,10}$/;
const PHONE_PATTERN = /^\d[\d\- ]{0,19}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_TEXT_LENGTH = 100;
const AMOUNT_KEYS = ["serviceCost", "governmentSupport", "selfPayment"] as const;

export function isContractReviewDate(value: string): boolean {
    const match = DATE_PATTERN.exec(value);
    if (!match) return false;
    const [, year, month, day] = match.map(Number);
    if (year < 2000 || year > 2099) return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * True when a document ending on this date is outside the review window today, so it reads
 * 서명 완료 instead of 검토 필요 and cannot be edited until the window opens.
 */
export function contractReviewEndDateLeavesWindow(
    endDate: string | undefined,
    calendar: KrBusinessDayCalendar,
    now: Date = new Date(),
): boolean {
    if (!endDate || !isContractReviewDate(endDate)) return false;
    try {
        return !isContractReviewWindowOpen(endDate, now, calendarForEndDate(endDate, calendar));
    } catch {
        return false; // A year without holiday data: the server refuses to save it.
    }
}

export function contractReviewEditSuccessMessage(
    savedEndDate: string | undefined,
    calendar: KrBusinessDayCalendar,
    now: Date = new Date(),
): string {
    return contractReviewEndDateLeavesWindow(savedEndDate, calendar, now)
        ? CONTRACT_REVIEW_EDIT_COPY.successOutsideWindow
        : CONTRACT_REVIEW_EDIT_COPY.success;
}

/**
 * The reviewer step, which is all the server edits: 070, or 001 (how a temp save leaves it)
 * at step 06. 검토 필요 can also come from the step name, so the label alone is not enough.
 */
export function isContractReviewEditStep(
    statusType: string | null | undefined,
    stepType: string | null | undefined,
): boolean {
    const status = normalizeEformsignStatusCode(statusType);
    return status === "070" || (status === "001" && stepType?.trim() === "06");
}

/** What a field keeps of what was typed or pasted into it. */
export function contractReviewInputValue(kind: ContractReviewEditKind, raw: string): string {
    if (kind === "amount") return raw.replace(/\D/g, "").slice(0, 10);
    return kind === "date" ? formatIsoDateInput(raw) : raw;
}

export function contractReviewInputMaxLength(kind: Exclude<ContractReviewEditKind, "amount">): number {
    if (kind === "date") return 10;
    return kind === "phone" ? 20 : MAX_TEXT_LENGTH;
}

function formatError(kind: ContractReviewEditKind, value: string): string | null {
    if (value.trim() === "") return CONTRACT_REVIEW_EDIT_MESSAGES.required;
    if (kind === "amount") return AMOUNT_PATTERN.test(value) ? null : CONTRACT_REVIEW_EDIT_MESSAGES.amount;
    if (kind === "date") return isContractReviewDate(value) ? null : CONTRACT_REVIEW_EDIT_MESSAGES.date;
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
    if (datesChanged && isContractReviewDate(start) && isContractReviewDate(end) && end < start) {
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

/** Codes that mean nothing was written, for a problem that states no outcome. */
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

/** One reading of a failed save, told two ways: at the form, and after it was left. */
function readContractReviewSaveFailure(error: unknown): { atForm: ContractReviewEditFailure; afterLeaving: string } {
    const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
    const code = normalized.problem?.code;
    const messages = CONTRACT_REVIEW_EDIT_MESSAGES;
    const refusal = (message: string, leftReason: string, needsReload = false) => ({
        atForm: { message, fieldErrors: {}, needsReload },
        afterLeaving: `${messages.leftNotSaved} ${leftReason}`,
    });
    const unconfirmed = {
        atForm: { message: messages.unconfirmed, fieldErrors: {}, needsReload: true },
        afterLeaving: messages.leftUnconfirmed,
    };

    // The server may have written, whatever the code says.
    if (normalized.outcome === "UNKNOWN") return unconfirmed;
    if (code === "VALIDATION_FAILED") {
        return {
            atForm: {
                message: messages.invalid,
                fieldErrors: serverFieldErrors(normalized.problem?.errors ?? []),
                needsReload: false,
            },
            afterLeaving: `${messages.leftNotSaved} ${messages.leftInvalid}`,
        };
    }
    if (code === "REQUEST_STALE") return refusal(messages.stale, messages.leftStale, true);
    if (code === "REQUEST_CONFLICT") return refusal(messages.notEditable, messages.leftNotEditable);
    if (code === "DOCUMENT_FINALIZE_IN_PROGRESS") return refusal(messages.busy, messages.leftBusy);
    if (normalized.outcome === "NOT_APPLIED" || (code && NOT_SAVED_CODES.has(code))) {
        return refusal(`${messages.notSaved} ${normalized.message}`, normalized.message);
    }
    return unconfirmed;
}

/** Anything that is not a recognised refusal counts as "not confirmed", never as unchanged. */
export function describeContractReviewSaveFailure(error: unknown): ContractReviewEditFailure {
    return readContractReviewSaveFailure(error).atForm;
}

/** The same failure as a message that stands on its own once the form is gone. */
export function describeContractReviewSaveFailureAfterLeaving(error: unknown): string {
    return readContractReviewSaveFailure(error).afterLeaving;
}

export interface ContractReviewEditFieldNote {
    /** data-component segment. */
    slot: "check-note" | "warning" | "completion-note";
    text: string;
}

/** Non-blocking things to know before saving, said at the field. */
export function contractReviewEditFieldNotes(
    key: ContractReviewEditKey,
    changes: ContractReviewEditValues,
    endDateLeavesWindow: boolean,
): ContractReviewEditFieldNote[] {
    const datesChanged = changes.contractStartDate !== undefined || changes.contractEndDate !== undefined;
    // Nothing derives 서비스 기간 from the contract dates.
    if (key === "servicePeriod" && datesChanged && changes.servicePeriod === undefined) {
        return [{ slot: "check-note", text: CONTRACT_REVIEW_EDIT_COPY.checkServicePeriod }];
    }
    // Completion rewrites both, so it is said once: at 계약 종료일, or at 서비스 기간 when
    // only that one changed.
    const completionNoteKey: ContractReviewEditKey | null = changes.contractEndDate
        ? "contractEndDate"
        : changes.servicePeriod !== undefined
            ? "servicePeriod"
            : null;
    const notes: ContractReviewEditFieldNote[] = [];
    if (key === "contractEndDate" && endDateLeavesWindow) {
        notes.push({ slot: "warning", text: CONTRACT_REVIEW_EDIT_COPY.endDateLeavesWindow });
    }
    if (key === completionNoteKey) {
        notes.push({ slot: "completion-note", text: CONTRACT_REVIEW_EDIT_COPY.endDateCompletion });
    }
    return notes;
}

export interface ContractReviewEditFormState {
    /** The fields the document has, in display order. */
    fields: readonly ContractReviewEditFieldSpec[];
    changes: ContractReviewEditValues;
    errorFor: (key: ContractReviewEditKey) => string | undefined;
    /** A save must not be sent while this is true. */
    hasErrors: boolean;
    /** False when nothing changed, or the values must be read again first. */
    canSave: boolean;
}

/** `edits` holds only what the user typed, so it survives a failed save and a reload. */
export function contractReviewEditFormState({
    current,
    edits,
    failure,
    submitted,
}: {
    current: ContractReviewEditValues;
    edits: ContractReviewEditValues;
    failure: ContractReviewEditFailure | null;
    submitted: boolean;
}): ContractReviewEditFormState {
    const changes = changedContractReviewValues(current, edits);
    const formatErrors = contractReviewFormatErrors(changes);
    const crossErrors = contractReviewCrossFieldErrors(current, changes);
    return {
        fields: CONTRACT_REVIEW_EDIT_FIELD_SPECS.filter(({ key }) => current[key] !== undefined),
        changes,
        errorFor: (key) => failure?.fieldErrors[key] ?? (submitted ? formatErrors[key] : undefined) ?? crossErrors[key],
        hasErrors: Object.keys(formatErrors).length > 0 || Object.keys(crossErrors).length > 0,
        canSave: Object.keys(changes).length > 0 && !failure?.needsReload,
    };
}

/** Which field a refused save sends the user to: the first on screen with an error. */
export function firstContractReviewErrorKey(
    fields: readonly ContractReviewEditFieldSpec[],
    errorFor: (key: ContractReviewEditKey) => string | undefined,
): ContractReviewEditKey | undefined {
    return fields.find(({ key }) => errorFor(key))?.key;
}

/** A server field error is about the value it saw; typing in the field clears it. */
export function withoutContractReviewFieldError(
    failure: ContractReviewEditFailure | null,
    key: ContractReviewEditKey,
): ContractReviewEditFailure | null {
    return failure?.fieldErrors[key]
        ? { ...failure, fieldErrors: { ...failure.fieldErrors, [key]: undefined } }
        : failure;
}
