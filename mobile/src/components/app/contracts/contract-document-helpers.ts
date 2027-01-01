import type { ComponentType, ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileSignature,
  FileText,
  Send,
  X,
} from "lucide-react";
import { MESSAGE_HISTORY_STATUS_LABELS, normalizeApiError } from "@babyjamjam/shared";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import type { EformsignDocument } from "@/lib/eformsign/types";
import { KR_BUILTIN_CALENDAR, type KrBusinessDayCalendar } from "@/lib/date/business-days";
import {
  getStatusCategory,
  isContractReviewWindowOpen,
  isProviderReviewWorkflowStep,
  isReviewerRejectedEformsignStatus,
  isRevokeRequestedEformsignStatus,
  isRevokedEformsignStatus,
  normalizeStatusCode,
} from "@/lib/eformsign/status-codes";
import { CONTRACT_DOC_DISPLAY_STATUS_LABELS, isContractDocDisplayStatus } from "@babyjamjam/shared/constants/eformsign-doc-status";
import { customerName } from "@/lib/eformsign/display-name";
import type { EformsignDocClientSummary } from "@babyjamjam/shared/types/eformsign";
import type { BadgeTone } from "@/components/app/mobile-redesign/detail-sheet";

// "revoke-requested" is eformsign 040/045 (cancellation asked, not done). It is display-only: the
// server still files it under the "기간 만료" filter, so FILTER_BY_CATEGORY maps it there and the
// pill counts keep matching the server's expired filter. "revoked" is eformsign 042/090 (the
// document was revoked): terminal, shown 철회됨 in the danger tone, and filed the same way.
// "rejected-by-reviewer" is eformsign 071 (the provider's reviewer rejected the document, 계약-04): NOT
// terminal and not expired. The customer's signature stays valid; a later 070 or 072 moves it on. It has
// its own 반려됨 pill: the server's displayStatus filter accepts rejected_by_reviewer, so the pill count
// and the filtered list both come from the same resolved display status.
// "voided" is 계약 파기 (the branch voided the document in the app): shown 파기됨 in the muted tone and
// filed under the "기간 만료" filter like the expired and revoked categories — no pill of its own.
export type ContractCategory = "in-progress" | "signed" | "drafting" | "completed" | "revoke-requested" | "revoked" | "rejected-by-reviewer" | "expired" | "voided" | "unknown";

export type DetailTabId = "basic" | "signers" | "messages";

type NotificationStatus = "pending" | "sent" | "failed";

export type NotificationLogRecord = {
  id: number;
  provider: string;
  templateKey: string;
  receiver: string;
  clientId: number | null;
  messageBody: string;
  status: NotificationStatus | string;
  errorMessage: string | null;
  attempts: number;
  createdAt: string;
  updatedAt?: string;
  ruleName: string | null;
  eventType: string | null;
  recipientName: string | null;
  clientName: string | null;
  employeeName: string | null;
};

type ContractStageItem = {
  icon: ComponentType<{ className?: string }>;
  iconVariant: "success" | "warning" | "info" | "danger";
  text: ReactNode;
  time: string;
};

// 071 on a 제공기록지 keeps its danger "거부·만료" reading (계약-04 scopes 반려됨 to contracts). The list
// row and the detail header read this one constant so the two never drift.
export const SERVICE_RECORD_REVIEWER_REJECTED_LABEL = "거부·만료";

const CONTRACT_OPEN_CODES = new Set(["034", "064", "074", "076"]);

const CONTRACT_OPEN_KEYWORDS = ["doc_open", "open_participant", "open_outsider", "open_reviewer", "open_reader", "열람"];

const CONTRACT_SEND_FAILURE_KEYWORDS = ["fail", "failed", "failure", "error", "실패", "오류"];

const CONTRACT_SEND_EVENT_KEYWORDS = [
  "send",
  "sent",
  "delivery",
  "deliver",
  "mail",
  "sms",
  "kakao",
  "messages",
  "발송",
  "전송",
  "송신",
];

const CONTRACT_EVENT_TYPE_KEYS = [
  "status_type",
  "status",
  "code",
  "event_type",
  "action_type",
  "history_type",
  "type",
  "action",
  "event",
] as const;

type UnknownRecord = Record<string, unknown>;

export const CATEGORY_BY_DISPLAY_STATUS: Record<string, ContractCategory> = {
  pending: "drafting",
  signed: "signed",
  review: "in-progress",
  // The row's own label already reads 고객 등록 필요 — it comes from the shared
  // label map, not from this table. Only the section it files under is decided
  // here, and "signed" is the truthful one: the customer signed, and no review
  // can happen until someone registers them in the web admin. A category of its
  // own would add a filter pill for work that cannot be done on mobile.
  unassigned: "signed",
  completed: "completed",
  revoke_requested: "revoke-requested",
  revoked: "revoked",
  rejected_by_reviewer: "rejected-by-reviewer",
  expired: "expired",
  voided: "voided",
  unknown: "unknown",
};

/**
 * Display-only review-window check on the branch calendar. A contract end date
 * in a year the branch calendar did not load falls back to the built-in list,
 * which is only used to label the row (the backend's display_status is authoritative).
 */
export function isReviewWindowOpen(
  contractEndDate: string | null | undefined,
  calendar: KrBusinessDayCalendar,
): boolean {
  try {
    return isContractReviewWindowOpen(contractEndDate, undefined, calendar);
  } catch {
    return isContractReviewWindowOpen(contractEndDate, undefined, KR_BUILTIN_CALENDAR);
  }
}

export function categorize(doc: EformsignDocument, calendar: KrBusinessDayCalendar): ContractCategory {
  // The backend's serve-time display_status is authoritative when present.
  if (isContractDocDisplayStatus(doc.display_status)) {
    return CATEGORY_BY_DISPLAY_STATUS[doc.display_status] ?? "unknown";
  }
  // 040 is in the server's "expired" bucket but is not expired — payloads without display_status
  // must not show it as 기간 만료.
  if (isRevokeRequestedEformsignStatus(doc.current_status?.status_type)) return "revoke-requested";
  // 042/090 are in the "expired" bucket too, but the document was revoked, not timed out.
  if (isRevokedEformsignStatus(doc.current_status?.status_type)) return "revoked";
  // 071 is in-progress, not expired, and not the review stage: its own category (계약-04).
  if (isReviewerRejectedEformsignStatus(doc.current_status?.status_type)) return "rejected-by-reviewer";
  const cat = getStatusCategory(doc.current_status?.status_type);
  if (cat === "completed" || cat === "expired" || cat === "unknown") return cat;
  if (!isProviderReviewStep(doc)) return "drafting";
  return isReviewWindowOpen(doc.contract_end_date, calendar) ? "in-progress" : "signed";
}

function isProviderReviewStep(doc: EformsignDocument): boolean {
  return isProviderReviewWorkflowStep(doc.current_status);
}

export function isReviewNeeded(doc: EformsignDocument, calendar: KrBusinessDayCalendar): boolean {
  return categorize(doc, calendar) === "in-progress" && isProviderReviewStep(doc);
}

export function categoryTones(category: ContractCategory): {
  badge: string;
  badgeTone: "primary" | "green" | "muted" | "orange" | "burgundy";
  badgeMini: BadgeTone;
  infoTone: "primary" | "green" | "muted" | "orange" | "burgundy";
} {
  switch (category) {
    case "completed":
      return {
        badge: "계약 완료",
        badgeTone: "green",
        badgeMini: "green",
        infoTone: "green",
      };
    case "revoke-requested":
      return {
        badge: "철회 요청됨",
        badgeTone: "orange",
        badgeMini: "orange",
        infoTone: "orange",
      };
    case "revoked":
      return {
        badge: "철회됨",
        badgeTone: "burgundy",
        badgeMini: "burgundy",
        infoTone: "burgundy",
      };
    case "rejected-by-reviewer":
      // The list row renders this one as the solid StatusPill and the detail header as the solid
      // badge-mini; the avatar, service-record Badge and info row only take the soft tones.
      return {
        badge: CONTRACT_DOC_DISPLAY_STATUS_LABELS.rejected_by_reviewer,
        badgeTone: "burgundy",
        badgeMini: "burgundy-solid",
        infoTone: "burgundy",
      };
    case "expired":
      return {
        badge: "만료",
        badgeTone: "muted",
        badgeMini: "muted",
        infoTone: "muted",
      };
    case "voided":
      return {
        badge: CONTRACT_DOC_DISPLAY_STATUS_LABELS.voided,
        badgeTone: "muted",
        badgeMini: "muted",
        infoTone: "muted",
      };
    case "drafting":
      return {
        badge: "서명 대기",
        badgeTone: "muted",
        badgeMini: "muted",
        infoTone: "muted",
      };
    case "unknown":
      return {
        badge: "알 수 없음",
        badgeTone: "orange",
        badgeMini: "orange",
        infoTone: "orange",
      };
    case "signed":
      return {
        badge: "서명 완료",
        badgeTone: "primary",
        badgeMini: "primary",
        infoTone: "primary",
      };
    default:
      return {
        badge: "검토 필요",
        badgeTone: "orange",
        badgeMini: "orange",
        infoTone: "orange",
      };
  }
}

export function contractNumber(doc: EformsignDocument): string {
  return doc.document_number || doc.id?.slice(0, 16) || "-";
}

export function formatDate(value: string | number | undefined | null): string {
  if (value === undefined || value === null || value === "") return "-";
  const d = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(d.getTime())) return "-";
  return formatDateForDisplay(d);
}

function formatDateTime(value: string | number | undefined | null): string {
  if (value === undefined || value === null || value === "") return "-";
  const d = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null;
}

function stringFromUnknown(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return null;
}

function collectRecords(value: unknown, depth = 0): UnknownRecord[] {
  if (depth > 6 || value == null) return [];
  if (Array.isArray(value)) return value.flatMap((item) => collectRecords(item, depth + 1));
  if (!isRecord(value)) return [];
  return [
    value,
    ...Object.values(value).flatMap((item) => collectRecords(item, depth + 1)),
  ];
}

function eventTokensFromRecord(record: UnknownRecord): string[] {
  return [
    ...CONTRACT_EVENT_TYPE_KEYS.map((key) => stringFromUnknown(record[key])),
    ...Object.entries(record)
      .filter(([, value]) => typeof value === "string")
      .map(([key, value]) => `${key}:${value}`),
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.toLowerCase());
}

function hasOpenEventRecord(record: UnknownRecord): boolean {
  const eventTokens = eventTokensFromRecord(record);

  return eventTokens.some((token) => {
    if (CONTRACT_OPEN_CODES.has(normalizeStatusCode(token))) return true;
    return CONTRACT_OPEN_KEYWORDS.some((keyword) => token.includes(keyword));
  });
}

export function hasOpenedDocument(doc: EformsignDocument): boolean {
  for (const source of [doc.histories, doc.previous_status]) {
    if (collectRecords(source).some(hasOpenEventRecord)) return true;
  }
  return CONTRACT_OPEN_CODES.has(normalizeStatusCode(doc.current_status?.status_type));
}

/**
 * The detail header's status chip. A contract at 071 reads 반려됨 in the solid burgundy tone; a
 * 제공기록지 at 071 reads exactly what its list row reads (거부·만료, same soft tone), never 반려됨.
 */
export function detailHeaderStatusBadge(
  category: ContractCategory,
  isServiceRecord: boolean,
): { label: string; tone: BadgeTone } {
  const tones = categoryTones(category);
  if (category === "rejected-by-reviewer" && isServiceRecord) {
    return { label: SERVICE_RECORD_REVIEWER_REJECTED_LABEL, tone: tones.badgeTone };
  }
  return { label: tones.badge, tone: tones.badgeMini };
}

/**
 * "The customer has signed" is decided only by the document's current
 * categorisation (backend display_status first). Event history is never
 * scanned: a signature that was rejected and re-requested leaves signature
 * events behind while the document is back at the customer's step.
 * "in-progress" here is only the provider-review stage — categorize() files a
 * document under it solely at the review step or for display_status "review".
 */
export function isCustomerSignedCategory(category: ContractCategory): boolean {
  return category === "completed"
    || category === "signed"
    || category === "in-progress"
    || category === "rejected-by-reviewer";
}

function hasSendFailureEventRecord(record: UnknownRecord): boolean {
  const eventTokens = eventTokensFromRecord(record);
  const hasFailure = eventTokens.some((token) =>
    CONTRACT_SEND_FAILURE_KEYWORDS.some((keyword) => token.includes(keyword)),
  );
  if (!hasFailure) return false;

  return eventTokens.some((token) =>
    CONTRACT_SEND_EVENT_KEYWORDS.some((keyword) => token.includes(keyword)),
  );
}

export function hasDocumentSendFailure(doc: EformsignDocument): boolean {
  for (const source of [
    doc.current_status,
    doc.histories,
    doc.previous_status,
    doc.next_status,
    doc.recipients,
  ]) {
    if (collectRecords(source).some(hasSendFailureEventRecord)) return true;
  }
  return false;
}

export function reRequestStepType(doc: EformsignDocument): string {
  return stringFromUnknown(doc.current_status?.step_type) ?? "05";
}

export function reRequestStepSeq(doc: EformsignDocument): string {
  return stringFromUnknown(doc.current_status?.step_index) ?? "";
}

export function canReRequestDocument(doc: EformsignDocument): boolean {
  return (
    getStatusCategory(doc.current_status?.status_type) === "in-progress" &&
    reRequestStepType(doc) === "05" &&
    Boolean(reRequestStepSeq(doc))
  );
}

// Shared problem contract resolution for the re-request mutation — a
// registered problem body surfaces its catalog copy; anything else (including
// upstream `message`/`error` strings and Error.message internals) resolves to
// the locally authored fallback.
export function requestErrorMessage(error: unknown, fallback: string): string {
  const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
  return normalized.verified ? normalized.message : fallback;
}

function valueFromFieldRecord(record: UnknownRecord): string | null {
  const valueKeys = ["value", "field_value", "fieldValue", "data", "text"] as const;
  for (const key of valueKeys) {
    const value = stringFromUnknown(record[key]);
    if (value) return value;
  }
  for (const nested of collectRecords(record).slice(1)) {
    for (const key of valueKeys) {
      const value = stringFromUnknown(nested[key]);
      if (value) return value;
    }
  }
  return null;
}

export function documentFieldValue(doc: EformsignDocument, fieldIds: readonly string[]): string | null {
  const normalizeFieldId = (value: string) => value.replace(/[\s_\-:/.()[\]{}]+/g, "").toLowerCase();
  const normalizedIds = fieldIds.map(normalizeFieldId);
  for (const record of collectRecords(doc.fields)) {
    const idTokens = [
      stringFromUnknown(record.id),
      stringFromUnknown(record.field_id),
      stringFromUnknown(record.fieldId),
      stringFromUnknown(record.name),
      stringFromUnknown(record.label),
      stringFromUnknown(record.field_name),
      stringFromUnknown(record.fieldName),
      stringFromUnknown(record.display_name),
      stringFromUnknown(record.displayName),
      stringFromUnknown(record.input_id),
      stringFromUnknown(record.inputId),
    ].filter((value): value is string => Boolean(value));

    if (idTokens.some((token) => {
      const normalizedToken = normalizeFieldId(token);
      return normalizedIds.some(
        (id) => normalizedToken === id || normalizedToken.includes(id) || id.includes(normalizedToken),
      );
    })) {
      const value = valueFromFieldRecord(record);
      if (value) return value;
    }
  }
  return null;
}

export function providerName(doc: EformsignDocument): string {
  const fieldProvider = documentFieldValue(doc, [
    "제공인력 1 성명",
    "제공인력1성명",
    "제공인력 성명",
    "제공인력명",
    "제공인력",
    "관리사 성명",
    "관리사",
    "산후관리사 성명",
    "제공자 성명",
    "caretaker1Name",
    "caretakerName",
    "employeeName",
    "providerName",
  ]);
  if (fieldProvider) return fieldProvider;

  const customer = customerName(doc);
  const recipients = doc.current_status?.step_recipients ?? [];
  const providerRecipient = recipients.find((recipient) => {
    const name = recipient.name?.trim();
    return Boolean(name && name !== customer);
  });
  return providerRecipient?.name || "-";
}

export function normalizePhone(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

// 국가번호가 붙은 값(+82/0082/82)도 국내 표기(010-…)로 정규화한다.
export function formatClientPhone(value: string | null | undefined): string | undefined {
  const formatted = formatKoreanPhoneNumber(value);
  if (!formatted) return undefined;
  return formatted;
}

export function contractRecipientPhone(
  doc: EformsignDocument,
): string | null {
  const recipients = doc.current_status?.step_recipients ?? [];
  const customer = customerName(doc);
  const customerRecipient =
    recipients.find((recipient) => recipient.name?.trim() === customer && recipient.sms?.trim()) ??
    recipients.find((recipient) => recipient.recipient_type !== "01" && recipient.sms?.trim()) ??
    recipients.find((recipient) => recipient.sms?.trim());
  return customerRecipient?.sms ?? null;
}

export function notificationChannelLabel(log: NotificationLogRecord): "메시지" {
  void log;
  return "메시지";
}

export function notificationTitle(log: NotificationLogRecord): string {
  if (log.ruleName?.trim()) return log.ruleName;
  if (log.templateKey === "manual_sms") return "수동 메시지";
  return log.templateKey || "발송 내역";
}

export function notificationStatusLabel(status: string): string {
  if (status === "failed") return "실패";
  if (status === "pending") return "대기";
  if (status === "needs_setup") return MESSAGE_HISTORY_STATUS_LABELS.needs_setup;
  return "완료";
}

export function notificationStatusTone(status: string): "green" | "orange" | "burgundy" {
  if (status === "failed") return "burgundy";
  if (status === "pending" || status === "needs_setup") return "orange";
  return "green";
}

export function formatNotificationTime(value: string | undefined): string {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("ko-KR", {
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function notificationMatchesDocument(
  log: NotificationLogRecord,
  doc: EformsignDocument,
  metadata?: EformsignDocClientSummary,
): boolean {
  if (metadata?.clientId && log.clientId === metadata.clientId) return true;

  const customer = customerName(doc);
  const names = new Set(
    [customer, metadata?.clientName]
      .map((value) => value?.trim())
      .filter((value): value is string => Boolean(value)),
  );
  if (log.clientName && names.has(log.clientName.trim())) return true;
  if (log.recipientName && names.has(log.recipientName.trim())) return true;

  const phones = new Set(
    [
      metadata?.clientPhone,
      ...((doc.current_status?.step_recipients ?? []).map((recipient) => recipient.sms)),
    ]
      .map(normalizePhone)
      .filter(Boolean),
  );
  return Boolean(normalizePhone(log.receiver) && phones.has(normalizePhone(log.receiver)));
}

export function contractStageItems(
  doc: EformsignDocument,
  category: ContractCategory,
  calendar: KrBusinessDayCalendar,
): ContractStageItem[] {
  const createdAt = formatDateTime(doc.created_date);
  const updatedAt = formatDateTime(doc.updated_date || doc.created_date);
  const sendFailed = hasDocumentSendFailure(doc);
  const hasOpened = hasOpenedDocument(doc);
  const reviewNeeded = isReviewNeeded(doc, calendar);
  const isVoided = category === "voided";
  // A void overrides every provider code (plan D2), but it does not erase what happened before it: draw the
  // history the document would show if it were not voided, ignoring display_status, then close it with the void.
  const historyCategory = isVoided ? categorize({ ...doc, display_status: null }, calendar) : category;
  const hasCustomerSigned = isCustomerSignedCategory(historyCategory);
  const items: ContractStageItem[] = [
    {
      icon: FileText,
      iconVariant: "info",
      text: "문서가 생성되었습니다",
      time: createdAt,
    },
    {
      icon: sendFailed ? X : Send,
      iconVariant: sendFailed ? "danger" : "info",
      text: sendFailed
        ? "이용자에게 문서 전송에 실패했어요."
        : "이용자에게 문서가 발송되었습니다.",
      time: createdAt,
    },
  ];

  // 계약 파기: filed under the "expired" filter, but it was voided in the app — neutral, not danger.
  // A void overrides every other state (plan D2), so it also ends a list that stopped at a send failure.
  const voidedStage: ContractStageItem = {
    icon: AlertTriangle,
    iconVariant: "info",
    text: "계약이 파기됐어요",
    time: formatDateTime(doc.voided_at),
  };

  if (sendFailed) {
    if (isVoided) items.push(voidedStage);
    return items;
  }

  if (hasOpened || hasCustomerSigned) {
    items.push({
      icon: Eye,
      iconVariant: "info",
      text: "이용자가 문서를 열람했습니다",
      time: updatedAt,
    });
  }

  if (hasCustomerSigned) {
    items.push({
      icon: FileSignature,
      iconVariant: "info",
      text: "이용자가 서명을 완료했습니다",
      time: updatedAt,
    });
  }

  if (historyCategory === "completed") {
    items.push(
      {
        icon: FileSignature,
        iconVariant: "success",
        text: "제공기관 검토 완료",
        time: updatedAt,
      },
      {
        icon: CheckCircle2,
        iconVariant: "success",
        text: "계약서가 완료되었습니다",
        time: updatedAt,
      },
    );
    if (isVoided) items.push(voidedStage);
    return items;
  }

  // Whatever else the pre-void state was, its terminal or live entry is dropped: the void is the last, closed entry.
  if (isVoided) {
    items.push(voidedStage);
    return items;
  }

  if (category === "revoke-requested") {
    // Cancellation was asked for, not done — it may still be refused or completed.
    items.push({
      icon: AlertTriangle,
      iconVariant: "warning",
      text: "철회가 요청됐어요 — 아직 철회가 완료되지 않았어요",
      time: updatedAt,
    });
    return items;
  }

  if (category === "revoked") {
    // 042/090 share the "expired" filter but the document was revoked, not timed out.
    items.push({
      icon: AlertTriangle,
      iconVariant: "danger",
      text: "문서가 철회됐어요",
      time: updatedAt,
    });
    return items;
  }

  if (category === "rejected-by-reviewer") {
    // 071 is not terminal: a later 070 returns it to 서명 완료 and a 072 completes it.
    items.push({
      icon: AlertTriangle,
      iconVariant: "danger",
      text: "제공기관 검토에서 반려됐어요 — 다시 검토가 요청되면 이어서 진행돼요",
      time: updatedAt,
    });
    return items;
  }

  if (category === "expired") {
    items.push({
      icon: AlertTriangle,
      iconVariant: "danger",
      text: "문서 기간이 만료됐어요",
      time: updatedAt,
    });
    return items;
  }

  items.push({
    icon: reviewNeeded || category === "signed" ? FileSignature : hasOpened ? FileSignature : Eye,
    iconVariant: "warning",
    text: reviewNeeded
      ? "제공기관 검토 필요"
      : category === "signed"
        ? "이용자 서명 완료 — 계약 종료 1영업일 전부터 검토할 수 있습니다"
        : hasOpened
          ? "이용자 서명 대기중입니다"
          : "이용자 문서 열람 대기중입니다",
    time: "현재",
  });

  return items;
}
