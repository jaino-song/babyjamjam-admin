import {
    isDeletedEformsignStatusCode,
    isProviderReviewWorkflowStep,
    isReviewerRejectedEformsignStatus,
    isRevokeRequestedEformsignStatus,
    isRevokedEformsignStatus,
} from "./eformsign-status-codes";
import { KR_BUILTIN_CALENDAR, type KrBusinessDayCalendar } from "../utils/business-days";

// Preserve the historical named export for consumers that imported the
// display-status module directly; the set itself now comes from the single
// versioned calendar source rather than a second hand-maintained copy.
export { KR_HOLIDAYS } from "../utils/business-days";

/**
 * Display status for an eformsign document, shared verbatim by the desktop and
 * mobile contracts UIs so both platforms bucket documents identically.
 *
 * 서명 완료 vs 검토 필요: once the customer has signed, the document sits in the
 * provider-review workflow step. The provider is only expected to act from
 * 1 business day before the contract end date, so until then the document is
 * surfaced as 서명 완료 and flips to 검토 필요 when the window opens.
 */
export type ContractDocStatusLabel = "서명 대기" | "서명 완료" | "검토 필요" | "계약 완료" | "철회 요청됨" | "철회됨" | "반려됨" | "기간 만료" | "파기됨";

export type ContractDocStatusCategory = "completed" | "expired" | "in-progress";

/**
 * Wire enum for a document's display status. The BACKEND is the authority: it
 * stamps `display_status` on document payloads at serve time, and clients map
 * it to a label/variant without re-deriving. The client-side resolver below is
 * the fallback for payloads that predate the field, and the backend keeps a
 * byte-identical copy of this rule pinned by parity tests
 * (backend/application/utils/eformsign-doc-display-status.ts).
 */
export type ContractDocDisplayStatus =
    | "pending"
    | "signed"
    | "review"
    /**
     * At the provider review step with no client attached, so the review cannot
     * proceed. Only the backend can produce this — it is the only side that can
     * see whether the row is claimed. See the resolver's return type below.
     */
    | "unassigned"
    | "completed"
    /**
     * eformsign 040 (doc_request_revoke) and 045 (doc_request_reject): cancellation was
     * requested, not done — it may still be refused (041, which continues like 060) or
     * completed (→ 042). Shown "철회 요청됨" (warning); distinct from 기간 만료
     * (080) and from 철회됨 (042/090). It keeps the "expired" category for tabs/filters/stats —
     * only the label and tone differ.
     */
    | "revoke_requested"
    /**
     * eformsign 042 (doc_revoke) and 090 (synthesized withdrawal): the document was revoked —
     * terminal. Shown "철회됨" (danger); distinct from 기간 만료 (080) and from 철회 요청됨. It keeps
     * the "expired" category for tabs/filters/stats — only the label and tone differ.
     */
    | "revoked"
    /**
     * eformsign 071 (doc_reject_reviewer, 계약-04): the provider's reviewer rejected the document.
     * Shown "반려됨" (solid burgundy). NOT terminal: a later 070 returns it to 서명 완료/검토 필요,
     * a later 072 completes it, and the customer's signature stays valid (receipt link and
     * service-end notice may be sent). Its category is in-progress, not expired.
     */
    | "rejected_by_reviewer"
    | "expired"
    /**
     * BJJ-439 계약 파기: the branch voided the document in the app (eformsign_doc.voided_at is set).
     * App-only state with no eformsign code, so it overrides every code in every resolver (checked
     * first) — eformsign keeps reporting codes for a voided document. Shown "파기됨" (neutral grey).
     * It keeps the "expired" category for tabs/filters/stats — only the label and tone differ — and
     * is never receipt-sendable.
     */
    | "voided"
    | "unknown";

export const CONTRACT_DOC_DISPLAY_STATUS_LABELS = {
    pending: "서명 대기",
    signed: "서명 완료",
    review: "검토 필요",
    unassigned: "고객 등록 필요",
    completed: "계약 완료",
    revoke_requested: "철회 요청됨",
    revoked: "철회됨",
    rejected_by_reviewer: "반려됨",
    expired: "기간 만료",
    voided: "파기됨",
    unknown: "알 수 없음",
} as const satisfies Record<ContractDocDisplayStatus, string>;

/** Label of the "파기" row on a voided contract card (`time · name`). */
export const CONTRACT_VOID_ROW_LABEL = "파기";

/** Shown in the 파기 row when the voiding user's name cannot be resolved. */
export const CONTRACT_VOIDED_BY_UNKNOWN_LABEL = "알 수 없음";

/** UI copy of the 계약 파기 flow, shared by the desktop and mobile contract cards. */
export const CONTRACT_VOID_COPY = {
    action: "계약 파기",
    confirmTitle: "계약을 파기할까요?",
    confirmDescription: "파기하면 되돌릴 수 없습니다. 서명 전 계약서는 서명 링크도 함께 취소됩니다.",
    confirm: "파기",
    cancel: "취소",
    pending: "파기 중",
    success: "계약을 파기했습니다.",
    conflict: "이미 파기되었거나 파기할 수 없는 계약서입니다.",
    failure: "계약을 파기하지 못했습니다. 잠시 후 다시 시도해 주세요.",
} as const;

/**
 * Every label a display status can carry, derived from the map so the two
 * cannot drift. Wider than ContractDocStatusLabel above, which is deliberately
 * only what the client-side resolver can produce: that one sees neither
 * "알 수 없음" nor "고객 등록 필요", and saying it could would be a lie the
 * compiler would then enforce everywhere.
 */
export type ContractDocDisplayStatusLabel =
    (typeof CONTRACT_DOC_DISPLAY_STATUS_LABELS)[ContractDocDisplayStatus];

export function isContractDocDisplayStatus(value: unknown): value is ContractDocDisplayStatus {
    return typeof value === "string" && value in CONTRACT_DOC_DISPLAY_STATUS_LABELS;
}

/**
 * UI side of the "what you see" rule (BJJ-439 D4): a contract can be voided unless it is already
 * voided or its display status reads 철회됨 / 기간 만료. Completed, signed, in-progress, 철회 요청됨
 * and 반려됨 documents are voidable. The server enforces the remaining refusals (non-contract kind,
 * no client, deleted codes), so this only decides whether the button is offered.
 */
export function isContractVoidable(input: { displayStatus: string; voidedAt?: string | null }): boolean {
    if (input.voidedAt) return false;
    if (input.displayStatus === "voided") return false;
    const label = isContractDocDisplayStatus(input.displayStatus)
        ? CONTRACT_DOC_DISPLAY_STATUS_LABELS[input.displayStatus]
        : null;
    return label !== CONTRACT_DOC_DISPLAY_STATUS_LABELS.revoked
        && label !== CONTRACT_DOC_DISPLAY_STATUS_LABELS.expired;
}

const KST_TIME_ZONE = "Asia/Seoul";

/** en-CA locale renders YYYY-MM-DD, giving the KST calendar day of an instant. */
const KST_YMD_FORMAT = new Intl.DateTimeFormat("en-CA", {
    timeZone: KST_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
});

const YMD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})/;

function parseYmdToUtc(ymd: string): Date | null {
    const match = YMD_PATTERN.exec(ymd);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
        Number.isNaN(parsed.getTime())
        || parsed.getUTCFullYear() !== year
        || parsed.getUTCMonth() !== month - 1
        || parsed.getUTCDate() !== day
    ) {
        return null;
    }
    return parsed;
}

/**
 * True when today (KST) is on or after 1 Korean business day before the
 * contract end date — e.g. a Friday end date opens on Thursday, a Monday end
 * date on the preceding Friday, and holidays are skipped like weekends — and
 * stays true after the end date passes.
 *
 * A missing or malformed end date opens the window (the pre-date-rule
 * behavior), so documents without recoverable dates never hide the review cue.
 */
export function isContractReviewWindowOpen(
    contractEndDate: string | null | undefined,
    now: Date = new Date(),
    calendar: KrBusinessDayCalendar = KR_BUILTIN_CALENDAR,
): boolean {
    const endDate = contractEndDate ? parseYmdToUtc(contractEndDate) : null;
    if (!endDate) return true;
    calendar.assertSupportedYear(endDate.getUTCFullYear());

    const threshold = calendar.shiftBusinessDays(endDate.toISOString().slice(0, 10), -1);
    const todayKst = KST_YMD_FORMAT.format(now);
    return todayKst >= threshold;
}

/**
 * A branch calendar only covers the years it loaded, and the review-window rule
 * throws for an uncovered year. Hand back `undefined` (the built-in calendar)
 * when the calendar does not cover the end date's year or the year before it
 * (the window opens one business day earlier, which can cross New Year).
 */
export function calendarForEndDate(
    contractEndDate: string | null | undefined,
    calendar: KrBusinessDayCalendar | undefined,
): KrBusinessDayCalendar | undefined {
    if (!calendar || !contractEndDate) return calendar;
    const year = Number(/^(\d{4})/.exec(contractEndDate)?.[1]);
    if (!Number.isInteger(year)) return calendar;
    try {
        calendar.assertSupportedYear(year);
        calendar.assertSupportedYear(year - 1);
        return calendar;
    } catch {
        return undefined;
    }
}

/**
 * Resolve the wire display status for a contract document from its category,
 * workflow step, and end date. Single rule shared by both apps; the backend
 * keeps a parity-tested copy.
 */
export function resolveContractDocDisplayStatus(params: {
    category: ContractDocStatusCategory;
    currentStatus: { step_type?: string | null; step_name?: string | null } | null | undefined;
    contractEndDate: string | null | undefined;
    /**
     * The provider status code (current_status.status_type). Checked first so 040/045
     * (cancellation requested) and 042/090 (revoked) are not folded into the "expired" category.
     */
    statusType?: string | number | null;
    /**
     * eformsign_doc.voided_at (BJJ-439). When set the document reads "voided" before any provider
     * code or category is looked at, because eformsign keeps reporting codes for a voided document.
     */
    voidedAt?: string | null;
    now?: Date;
    /** Holiday calendar to use; defaults to the built-in Korean calendar. */
    calendar?: KrBusinessDayCalendar;
    // "unassigned" is excluded deliberately, not by omission: whether a row is
    // claimed lives only in the local mirror, so this client-side fallback
    // cannot decide it and must not pretend to. A payload carrying
    // display_status gets the backend's answer, which can be "unassigned".
}): Exclude<ContractDocDisplayStatus, "unknown" | "unassigned"> {
    if (params.voidedAt) return "voided";
    if (isRevokeRequestedEformsignStatus(params.statusType)) return "revoke_requested";
    if (isRevokedEformsignStatus(params.statusType)) return "revoked";
    // 071 is in the in-progress category (not terminal), but it is neither 서명 대기 nor 서명 완료.
    if (isReviewerRejectedEformsignStatus(params.statusType)) return "rejected_by_reviewer";
    if (params.category === "completed") return "completed";
    if (params.category === "expired") return "expired";
    if (!isProviderReviewWorkflowStep(params.currentStatus)) return "pending";
    return isContractReviewWindowOpen(params.contractEndDate, params.now, params.calendar) ? "review" : "signed";
}

/**
 * Display statuses that allow the "영수증 문자 발송" (service-end receipt link)
 * action. Customer must have signed — pending/expired/revoke-requested documents
 * and rows the backend cannot classify must not offer the send. Shared by the desktop and
 * mobile contracts UIs; the backend enforces the same gate with
 * `contract_not_signed` (ReceiptLinkSkipError).
 */
const RECEIPT_SENDABLE_DISPLAY_STATUSES: ReadonlySet<ContractDocDisplayStatus> = new Set([
    "signed",
    "review",
    "completed",
    // 071: the reviewer rejected the document, but the customer's signature is still valid.
    "rejected_by_reviewer",
]);

/**
 * Gate for the receipt-link send action, shared by mobile and desktop.
 *
 * The backend's serve-time `display_status` is authoritative when present:
 * only a customer-signed document (서명 완료 / 검토 필요 / 계약 완료 / 반려됨) may send.
 * For payloads predating the field, fall back to the shared resolver —
 * in-progress/unknown categories resolve like an in-progress document, so the
 * gate matches the status label the UI already renders (parity with the
 * backend's contract_not_signed gate).
 */
export function isContractReceiptSendable(params: {
    displayStatus?: string | null;
    category: ContractDocStatusCategory | "unknown";
    /**
     * The provider status code rides along on `current_status`; the fallback resolver needs it
     * so a payload without `display_status` reads the same status the label resolvers read
     * (071 → 반려됨 stays sendable, 040/045/042/090 are never folded into a signed document).
     */
    currentStatus?: { status_type?: string | number | null; step_type?: string | null; step_name?: string | null } | null;
    contractEndDate?: string | null;
    /** eformsign_doc.voided_at: a voided document is never sendable, whatever its provider code says. */
    voidedAt?: string | null;
    now?: Date;
    calendar?: KrBusinessDayCalendar;
}): boolean {
    if (params.voidedAt) return false;
    if (isContractDocDisplayStatus(params.displayStatus)) {
        return RECEIPT_SENDABLE_DISPLAY_STATUSES.has(params.displayStatus);
    }
    // A deleted document (047/049/099) is never sendable. 099 sits in no category list, so the
    // fallback resolver would otherwise read it as in-progress and open it at the review step.
    if (isDeletedEformsignStatusCode(params.currentStatus?.status_type)) return false;
    const fallbackCategory: ContractDocStatusCategory = params.category === "completed"
        || params.category === "expired"
        ? params.category
        : "in-progress";
    return RECEIPT_SENDABLE_DISPLAY_STATUSES.has(
        resolveContractDocDisplayStatus({
            category: fallbackCategory,
            currentStatus: params.currentStatus ?? null,
            statusType: params.currentStatus?.status_type,
            contractEndDate: params.contractEndDate ?? null,
            now: params.now,
            calendar: params.calendar,
        }),
    );
}

/** Resolve the display label for a contract document from its category, workflow step, and end date. */
export function resolveContractDocStatusLabel(params: {
    category: ContractDocStatusCategory;
    currentStatus: { step_type?: string | null; step_name?: string | null } | null | undefined;
    contractEndDate: string | null | undefined;
    /** See resolveContractDocDisplayStatus: 040/045 resolve to 철회 요청됨, 042/090 to 철회됨 and 071 to 반려됨 before the category. */
    statusType?: string | number | null;
    /** See resolveContractDocDisplayStatus: a set voidedAt resolves to 파기됨 before any provider code. */
    voidedAt?: string | null;
    now?: Date;
    calendar?: KrBusinessDayCalendar;
}): ContractDocStatusLabel {
    return CONTRACT_DOC_DISPLAY_STATUS_LABELS[resolveContractDocDisplayStatus(params)];
}
