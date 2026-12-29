/**
 * Eformsign Document Status Codes
 * 
 * Based on: https://eformsignkr.github.io/developers/help/eformsign_api.html#current-status-status-type
 * 
 * These are 3-digit action codes from current_status.status_type
 */

export {
  DELETED_STATUS_CODES,
  COMPLETED_STATUS_CODES,
  EXPIRED_STATUS_CODES,
  IN_PROGRESS_STATUS_CODES,
  getEformsignStatusCategory,
  getEformsignStatusLabel,
  isDeletedEformsignStatusCode,
  isProviderReviewWorkflowStep,
  normalizeEformsignStatusCode,
} from "@babyjamjam/shared/constants/eformsign-status-codes";

import {
  DELETED_STATUS_CODES,
  COMPLETED_STATUS_CODES,
  EXPIRED_STATUS_CODES,
  IN_PROGRESS_STATUS_CODES,
  getEformsignStatusCategory,
  getEformsignStatusLabel,
  isDeletedEformsignStatusCode,
  isProviderReviewWorkflowStep,
  isReviewerRejectedEformsignStatus,
  isRevokeRequestedEformsignStatus,
  isRevokedEformsignStatus,
  normalizeEformsignStatusCode,
  type EformsignStatusCategory,
  type EformsignStatusInput,
} from "@babyjamjam/shared/constants/eformsign-status-codes";
import {
  CONTRACT_DOC_DISPLAY_STATUS_LABELS,
  isContractDocDisplayStatus,
  isContractReviewWindowOpen,
  resolveContractDocDisplayStatus,
  type ContractDocDisplayStatus,
  type ContractDocDisplayStatusLabel,
} from "@babyjamjam/shared/constants/eformsign-doc-status";
import type { KrBusinessDayCalendar } from "@/lib/date/business-days";

export const COMPLETED_CODES = COMPLETED_STATUS_CODES;
export const EXPIRED_CODES = EXPIRED_STATUS_CODES;
export const IN_PROGRESS_CODES = IN_PROGRESS_STATUS_CODES;

// The frontend does not hide documents by status, but the canonical deleted
// set remains available for callers that need to distinguish visibility from
// semantic classification.
export const DELETED_CODES = DELETED_STATUS_CODES;

// Korean status labels. Derived from the shared label map rather than listed
// again here, so a status added on the backend cannot quietly go unlabelled.
export type DocumentStatusLabel = ContractDocDisplayStatusLabel;
export type DocumentStatusCategory = EformsignStatusCategory;

/** Compatibility aliases for the canonical shared status contract. */
export const normalizeStatusCode = normalizeEformsignStatusCode;
export const isDeletedStatusCode = isDeletedEformsignStatusCode;

// Keep the legacy import name, but expose the complete shared category. An
// unknown provider status must remain visible to callers instead of being
// unsafely narrowed into one of the three known tabs.
export function getStatusCategory(statusCode: EformsignStatusInput): EformsignStatusCategory {
  return getEformsignStatusCategory(statusCode);
}

export function mapStatusToLabel(statusCode: EformsignStatusInput): DocumentStatusLabel {
  return getEformsignStatusLabel(statusCode) as DocumentStatusLabel;
}

/**
 * Display-only guard: a branch calendar only covers the years it loaded, and
 * the shared review-window rule throws for an uncovered year. For labels that
 * would crash a list, hand back `undefined` (the built-in calendar) when the
 * calendar does not cover the end date's year or the year before it (the
 * window opens one business day earlier, which can cross New Year).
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

type EformsignWorkflowStatus = {
  status_type?: string | null;
  step_type?: string | null;
  step_name?: string | null;
  step_recipients?: Array<{ recipient_type?: string | null }>;
};

/**
 * Step-aware variant: when a doc is in-progress AND the current workflow step
 * is explicitly the provider review/confirmation step, the customer has signed.
 * That state reads 서명 완료 until the contract end date is within 1 business
 * day, when it flips to 검토 필요 (shared rule — see eformsign-doc-status).
 * Callers that cannot supply an end date get 검토 필요, the pre-date-rule
 * behavior.
 */
export function mapDocStatusLabel(
  currentStatus: EformsignWorkflowStatus | null | undefined,
  contractEndDate?: string | null,
  displayStatus?: string | null,
  calendar?: KrBusinessDayCalendar,
): DocumentStatusLabel {
  return CONTRACT_DOC_DISPLAY_STATUS_LABELS[
    resolveDocDisplayStatus(currentStatus, contractEndDate, displayStatus, calendar)
  ];
}

/**
 * The display status behind {@link mapDocStatusLabel}: the backend's serve-time `display_status`
 * when the payload carries one, otherwise the shared resolver over the eformsign status code.
 * Callers that must DECIDE something (a stepper, an action) read this, never the label text.
 */
export function resolveDocDisplayStatus(
  currentStatus: EformsignWorkflowStatus | null | undefined,
  contractEndDate?: string | null,
  displayStatus?: string | null,
  calendar?: KrBusinessDayCalendar,
): ContractDocDisplayStatus {
  // The backend's serve-time display_status is authoritative when present.
  if (isContractDocDisplayStatus(displayStatus)) return displayStatus;
  // 040/045 (cancellation requested) sit in the "expired" category for filtering/stats, but
  // they are not expired — payloads that predate display_status must not label them 기간 만료.
  if (isRevokeRequestedEformsignStatus(currentStatus?.status_type)) return "revoke_requested";
  // 042/090 (revoked) likewise sit in the "expired" category: terminal, but not expired.
  if (isRevokedEformsignStatus(currentStatus?.status_type)) return "revoked";
  // 071 (reviewer rejection, 계약-04) is in the in-progress category but is its own display status.
  if (isReviewerRejectedEformsignStatus(currentStatus?.status_type)) return "rejected_by_reviewer";
  const category = getEformsignStatusCategory(currentStatus?.status_type);
  if (category === "unknown") return "unknown";
  return resolveContractDocDisplayStatus({
    category,
    currentStatus,
    contractEndDate: contractEndDate ?? null,
    calendar: calendarForEndDate(contractEndDate, calendar),
  });
}

/**
 * Whether the customer has signed, read from the display status (which already encodes the
 * status code and the workflow step) rather than from the label text. "unassigned" is a
 * customer-signed document waiting at the provider review step for the client to be registered,
 * so it counts. So does "rejected_by_reviewer" (반려됨): the reviewer rejected the document, but the
 * customer's signature stays valid (계약-04).
 */
export function isCustomerSignedDisplayStatus(status: ContractDocDisplayStatus): boolean {
  return status === "signed"
    || status === "review"
    || status === "unassigned"
    || status === "completed"
    || status === "rejected_by_reviewer";
}

/** Badge status token key for a contract document's display label. */
export function contractStatusBadgeType(
  label: DocumentStatusLabel,
): "pending" | "signed" | "review" | "completed" | "expired" | "rejected_by_reviewer" {
  switch (label) {
    case "계약 완료":
      return "completed";
    case "기간 만료":
      return "expired";
    // 철회됨 (042/090): terminal revocation — the danger tone, same token as 기간 만료. The
    // label text is what tells them apart.
    case "철회됨":
      return "expired";
    // 반려됨 (071): not terminal and not expired — its own solid burgundy badge, distinct from the soft
    // danger tone of 기간 만료 / 철회됨.
    case "반려됨":
      return "rejected_by_reviewer";
    // 철회 요청됨 (040/045): cancellation asked, not done — a pending decision, so it takes the
    // warning (review) tone like 검토 필요. The label text is what tells them apart.
    case "철회 요청됨":
      return "review";
    case "검토 필요":
    // Shares the attention colour with 검토 필요 because it is one — the row
    // needs an operator, just a different action. What must NOT be shared is
    // the label: the button that renders on 검토 필요 keys on the label text,
    // so this row gets the colour without getting the button.
    case "고객 등록 필요":
      return "review";
    case "서명 완료":
      return "signed";
    // 파기됨 (계약 파기): inactive, not an error — the pending badge status is the neutral tone.
    // Explicit rather than left to the default so a later change to the default cannot recolour it.
    case "파기됨":
      return "pending";
    default:
      return "pending";
  }
}

// Filter types for API calls
export type DocumentFilterType = "in-progress" | "completed" | "expired" | null;

/**
 * Badge variant type for shadcn Badge component
 */
export type BadgeVariant = "success" | "warning" | "destructive" | "info" | "secondary" | "default";

/**
 * Get Badge variant for status (shadcn Badge compatible)
 */
export function getStatusColor(status: string): BadgeVariant {
  const lowerStatus = status.toLowerCase();

  // 파기됨 (계약 파기) reads neutral; checked first so no keyword below can recolour it.
  if (lowerStatus.includes("파기됨")) {
    return "secondary";
  }
  if (lowerStatus.includes("서명 완료")) {
    return "info";
  }
  if (lowerStatus.includes("완료") || lowerStatus.includes("complete") || lowerStatus.includes("signed")) {
    return "success";
  }
  if (lowerStatus.includes("대기") || lowerStatus.includes("pending") || lowerStatus.includes("진행")) {
    return "warning";
  }
  if (lowerStatus.includes("반려됨") || lowerStatus.includes("철회됨") || lowerStatus.includes("기간 만료") || lowerStatus.includes("거부") || lowerStatus.includes("reject") || lowerStatus.includes("expired")) {
    return "destructive";
  }
  if (lowerStatus.includes("전체") || lowerStatus.includes("all")) {
    return "secondary";
  }
  return "info";
}

/** The StatsBar counters on the contracts page. */
export interface ContractStatsBuckets {
  reviewNeeded: number;
  signed: number;
  sendRequired: number;
  drafting: number;
  expired: number;
}

/**
 * Fold the raw status signals from `GET /api/documents/status-counts` into the
 * four StatsBar buckets. This is the single source of truth for that mapping —
 * it mirrors the per-doc rule that used to live in contracts/page.tsx:
 *   - completed (003 등)           → counted nowhere
 *   - expired category, only 080   → expired (반려/취소 등은 제외)
 *   - 071 (반려됨, 계약-04)          → in-progress이며 070과 같은 칸에 센다(기간 만료·계약 완료로는 세지 않는다).
 *   - draft (001)                  → drafting. 단, 검토 단계(step 06)에서 임시 저장한 001은
 *                                     070과 같이 센다
 *   - 그 외 in-progress            → 현재 단계가 제공기관 검토/확인이면
 *                                     검토 창(종료일 영업일 1일 전~) 열림 여부에 따라
 *                                     reviewNeeded 또는 signed, 아니면 sendRequired
 * The reviewNeeded/signed test mirrors `mapDocStatusLabel` using the current
 * workflow step fields and contract end date returned by the status-counts
 * endpoint.
 */
export function foldContractStats(
  docs: ReadonlyArray<{
    status_type?: string | null;
    step_type?: string | null;
    step_name?: string | null;
    step_recipient_types?: ReadonlyArray<string | null>;
    contract_end_date?: string | null;
    display_status?: string | null;
    unassigned?: boolean;
  }>,
  calendar?: KrBusinessDayCalendar,
): ContractStatsBuckets {
  const buckets: ContractStatsBuckets = { reviewNeeded: 0, signed: 0, sendRequired: 0, drafting: 0, expired: 0 };
  for (const doc of docs) {
    // A voided contract (계약 파기) is in no live bucket: eformsign keeps reporting its code, so
    // this must run before any category check below.
    if (doc.display_status === "voided") continue;
    const normalized = normalizeStatusCode(doc.status_type);
    const category = getEformsignStatusCategory(doc.status_type);

    if (category === "completed") continue;
    if (category === "unknown") continue;
    if (category === "expired") {
      if (normalized === "080") buckets.expired++;
      continue;
    }
    if (normalized === "001" && doc.step_type?.trim() !== "06") {
      buckets.drafting++;
      continue;
    }

    if (!isProviderReviewWorkflowStep(doc)) {
      buckets.sendRequired++;
      continue;
    }
    // The backend's serve-time display_status decides the split when present.
    // "unassigned" falls to `signed`, which is true of it — the customer did
    // sign — and is the only honest option among the existing buckets: it is
    // not a review anyone can perform, so counting it under 검토 필요 would
    // send the operator back to the button this change just removed.
    // 071 (반려됨, 계약-04) is in progress and counts exactly where a 070 does. Its display_status
    // ("rejected_by_reviewer") says nothing about the review window or the assignment, so it takes the
    // window rule, and an unassigned one (the separate `unassigned` flag) counts as 서명 완료 like
    // the unassigned 070 whose display_status is "unassigned".
    if (doc.display_status === "rejected_by_reviewer" && doc.unassigned === true) {
      buckets.signed++;
      continue;
    }
    const isReviewDue = isContractDocDisplayStatus(doc.display_status) && doc.display_status !== "rejected_by_reviewer"
      ? doc.display_status === "review"
      : isContractReviewWindowOpen(
        doc.contract_end_date,
        undefined,
        calendarForEndDate(doc.contract_end_date, calendar),
      );
    if (isReviewDue) buckets.reviewNeeded++;
    else buckets.signed++;
  }
  return buckets;
}
