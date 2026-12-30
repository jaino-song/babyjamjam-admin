"use client";
import {
  getUserErrorMessage,
  normalizeApiError,
  resolveProblemPresentation,
  isMutationFailureMessage,
  type NormalizedApiError,
} from "@babyjamjam/shared";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { onlineManager, useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { useMessagesPermissionGuard } from "@/app/(shell)/messages/MessagesPermissionGuard";
import { ClientAutocomplete } from "@/components/app/clients/ClientAutocomplete";
import { MessageSectionNav } from "@/components/app/mobile-redesign/MessageSectionNav";
import { ListCard } from "@/components/app/mobile-redesign/primitives";
import { MsgField } from "@/components/app/messages/templates/MsgField";
import { FieldLabelRow, fieldMessageId } from "@/components/app/ui/FieldLabelRow";
import { Input } from "@/components/app/v3/Input";
import { ApprovalTwoButtonModal } from "@/components/app/ui/ApprovalTwoButtonModal";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";
import bankAccountJSON from "@/components/app/messages/templates/json/bank-account.json";
import voucherOptions from "@/components/app/messages/templates/json/voucher.json";
import { greetingMsgTemplate } from "@/components/app/messages/templates/messageTemplate/greetingMsg";
import { infoMsgTemplate } from "@/components/app/messages/templates/messageTemplate/infoMsg";
import { priceInfoMsgTemplate } from "@/components/app/messages/templates/messageTemplate/priceInfoMsg";
import { reminderMsgTemplate } from "@/components/app/messages/templates/messageTemplate/reminderMsg";
import { serviceInfoMsgTemplate } from "@/components/app/messages/templates/messageTemplate/serviceInfoMsg";
import { surveyMsgTemplate } from "@/components/app/messages/templates/messageTemplate/surveyMsg";
import { thanksMsgTemplate } from "@/components/app/messages/templates/messageTemplate/thanksMsg";
import { contractReminderMsgTemplate } from "@/components/app/messages/templates/messageTemplate/contractReminderMsg";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSystemTemplate, useSystemTemplates } from "@/features/system-templates/hooks";
import type { CustomVariable, TemplateVariable } from "@/features/system-templates/types";
import { useBankAccountInfos, useVoucherPriceTables, useVoucherYears, type BankAccountInfo } from "@/hooks";
import { useAllClients } from "@/hooks/useClients";
import { useFieldMessages } from "@/hooks/use-field-messages";
import { useMessageTemplates } from "@/hooks/use-message-templates";
import type { Client } from "@/lib/client/types";
import { api } from "@/lib/api/client";
import { invalidateMessageViews } from "@/lib/messages/invalidate-message-views";
import { normalizeIsoDate, yymmddToIso } from "@/lib/contracts/date-input";
import { resolveVoucherLookupYear } from "@/lib/voucher-year";
import {
  formatKoreanPhoneNumber,
  isValidKoreanPhoneNumber,
  normalizeKoreanPhoneDigits,
} from "@/lib/phone";
import {
  describeReceiptLinkError,
  describeReceiptLinkSlotCopy,
  RECEIPT_LINK_REASON_MESSAGES,
} from "@/lib/receipt-link";
import "@/components/app/mobile-redesign/redesign.css";
import { parsePositiveIntQueryParam } from "@/lib/query-params";
import { extractVariables, renderTemplate } from "@/lib/template-utils";
import {
  fieldMessageText,
  pickSlotMessage,
  type FieldSpec,
  type SlotMessage,
} from "@/lib/validations/field-message";
import { useLocale } from "@/providers/LocaleProvider";
import type {
  MessageDeliverySmsDuplicateCheckResponse,
  MessageDeliverySmsTemplateRef,
  SendMessageDeliverySmsRequest,
  SendMessageDeliverySmsResponse,
  SendMessageDeliverySmsSentResponse,
  SendMessageDeliverySmsQueueResponse,
} from "@babyjamjam/shared/types/message";
import {
  SYSTEM_TEMPLATE_KEYS,
  resolveSystemTemplateDeliveryMode,
  type SystemTemplateDeliveryMode,
  type SystemTemplateKey,
} from "@babyjamjam/shared/types/system-template";
import { RecipientChips } from "./recipient-chips";
import styles from "./page.module.css";
import templateSelectStyles from "@/components/app/messages/MessageTemplateSelect.module.css";

type SendResponse = SendMessageDeliverySmsResponse;

interface RecipientChip {
  id: string;
  clientId: number | null;
  name: string;
  phone: string;
  initial: string;
  tone: "primary" | "orange";
  draft: RecipientDraft;
}

// What one recipient's text is made of. Every chip has its own; with no chip, the open one holds
// what is typed until the first chip takes it.
interface RecipientDraft {
  values: Record<string, string>;
  area: string;
  // The year staff chose by hand, and the client whose service dates give the year otherwise.
  chosenYear: number | null;
  client: Client | null;
  // Set when the amounts on the price message come from the price table, not from a client's record.
  amountsFromTable: boolean;
  // The type and period the amounts held in the values were set for, when they came from a record
  // or by hand. Another type or period leaves them stale.
  amountsBasis: PriceBasis | null;
  // The price year of the table the amounts held in the values were taken from, while they still
  // are those; null for amounts typed or from a record, and when nothing was priced.
  amountsYear: number | null;
  // Which of the amounts held in the values that table is the source of, one by one: a hand edit
  // of an amount takes it out, and the year stands only for the ones still in it.
  tableAmountRoles: PriceRole[];
  // Which of the amounts held in the values were given back from a client's held record (or a quote
  // held beside it) for the type and period they are for. The price table does not replace them: it
  // gives only the amounts still open (see withTableAmounts). A pick has none of its own to keep.
  ownAmountRoles?: PriceRole[];
  // Set once the price message has quoted a client whose record holds only some of the three amounts
  // entirely from the price table (see withPartialRecordPriced). What is edited after that is staff's.
  tableAdopted?: boolean;
  // Which of the amounts were edited by hand after that: they are staff's, not hers and not the
  // table's, and stay when her stored amounts or a quote held before the price message are priced
  // from the table again (see withPartialRecordPriced).
  editedAmountRoles?: PriceRole[];
  // Which of the amounts were emptied by hand after that: an amount missing for any other reason
  // (never edited at this period) is still open for the table, an emptied one is not.
  clearedAmountRoles?: PriceRole[];
  // The amounts taken off when the type or period they were set for changed, one set for each
  // type and period, for the case she comes back to one of them. A client's own record is held
  // here too, for the period it is for, when staff were already at another one.
  heldAmounts: HeldAmounts[];
  // A period was typed beside amounts that were typed for no period yet and is not finished: they
  // are bound to it when it is (see withPeriodEdit).
  periodPending: boolean;
  // A hand edit of this recipient's text.
  text: string | null;
}

// Thrown instead of posting a request whose amounts are no longer for the price year in effect.
class StaleAmountsSendError extends Error {
  constructor() {
    super("amounts are not of the price year in effect");
    this.name = "StaleAmountsSendError";
  }
}

// Thrown instead of posting a request whose recipients, text, amounts or price year are no longer
// what is on the screen: a send that waited (offline, paused) for the connection, or for a check.
class QuoteChangedSendError extends Error {
  constructor() {
    super("the quote changed after the send was captured");
    this.name = "QuoteChangedSendError";
  }
}

const QUOTE_CHANGED_MESSAGE =
  "견적이 바뀌어 대기 중이던 발송을 취소했어요. 금액과 내용을 다시 확인한 뒤 다시 발송해 주세요.";

interface PriceBasis {
  type: string;
  duration: string;
}

interface HeldAmounts {
  basis: PriceBasis;
  year: number | null;
  tableRoles: PriceRole[];
  amounts: Record<string, string>;
  fromTable: boolean;
  // A client's own stored record, held while staff were at another period (or what was given back
  // from it and held again). It speaks first for the roles it holds when it is given back, and the
  // price table does not replace them (see withPeriodEdit).
  fromRecord?: boolean;
  // What is left of a held quote once the amounts of a table year that is gone were taken out: the
  // amounts that were not from the table are kept when it is given back, as a record's are, and
  // the table gives only the others.
  own?: boolean;
  // The roles of this quote edited by hand after the price message took the table for a record
  // with only some of the amounts (see editedAmountRoles).
  edited?: PriceRole[];
  // The roles of this quote emptied by hand after that (see clearedAmountRoles).
  cleared?: PriceRole[];
  // Held before the price message took the table for that record: not a quote of the price
  // message, so where the price message gives it back the table gives all three (see ownAmountRoles).
  prePrice?: boolean;
}

const EMPTY_DRAFT: RecipientDraft = {
  values: {}, area: "", chosenYear: null, client: null, amountsFromTable: false, amountsBasis: null, amountsYear: null, tableAmountRoles: [], heldAmounts: [], periodPending: false, text: null,
};

interface TemplateOption {
  id: string;
  templateRef?: MessageDeliverySmsTemplateRef;
  name: string;
  render: (values: Record<string, string>) => string;
  variables: TemplateInputVariable[];
  disabled?: boolean;
  group?: string;
  groupLabel?: string;
}

interface TemplateInputVariable {
  key: string;
  label: string;
  required: boolean;
  type?: TemplateVariable["type"];
}

interface ReceiptLinkPreparation {
  clientId: number;
  clientName: string;
  recipientPhone: string;
  documentId: string;
  receiptUrl: string;
  expiresAt: string;
}

interface NewMessageFormProps {
  initialBody: string;
  initialTemplateId: string;
  initialClient: Client | null;
}

const PHONE_REGEX = /^[0-9,\-\s]+$/;
const SINGLE_PHONE_REGEX = /^\+?[0-9][0-9\s().-]*$/;
const MAX_BODY = 2000;
const SMS_BYTE_LIMIT = 90;
const MAX_LMS_TITLE_BYTES = 44;
const MAX_RECIPIENTS = 50;
const RECIPIENT_REQUIRED_MESSAGE = "수신자를 선택하거나 전화번호를 Enter로 추가해 주세요.";
// One-line copy for the receiver field's label-row slot.
const DUPLICATE_RECIPIENT_SLOT_COPY = "이미 추가된 수신자예요";
const RECIPIENT_LIMIT_SLOT_COPY = `수신자는 최대 ${MAX_RECIPIENTS}명까지예요`;
const RECIPIENT_FORMAT_MESSAGE = "수신자 연락처 형식이 올바르지 않아요. (숫자, '-', ',' 만 허용)";
const RECIPIENT_FORMAT_SHORT = "010-1234-5678 형식";
// One-line copy for the receiver slot when a picked client has no phone number.
const CLIENT_WITHOUT_PHONE_SLOT_COPY = "연락처가 없는 고객이에요";
const VARIABLE_HINT_SLOT_COPY = "템플릿 변수가 남아 있어요";
const RECEIVER_LABEL = "휴대 전화번호";
const RECEIVER_SPEC: FieldSpec = { kind: "phone", label: RECEIVER_LABEL };
// A problem that stops a send, and the field whose label-row slot reports it.
interface ValidationIssue {
  field: "template" | "receiver" | "body" | "form" | "price-info-year" | { variable: string };
  message: string;
  /** One-line copy for that field's slot. */
  short: string;
}

// The price-info template fills several variables from a few selects; a missing
// one is reported on the select that sets it.
const PRICE_INFO_ROW_BY_VARIABLE: Readonly<Record<string, "type" | "duration" | "bankAccount">> = {
  type: "type",
  duration: "duration",
  weeks: "duration",
  fullPrice: "duration",
  grant: "duration",
  actualPrice: "duration",
  bankName: "bankAccount",
  accNum: "bankAccount",
};
const DEFAULT_LMS_TITLE = "안내";
const SMS_HISTORY_HREF = "/messages/history";
const INVALID_SMS_RESPONSE_MESSAGE = "SMS_SEND_RESPONSE_INVALID";
const GREETING_TEMPLATE_ID = "GREETING";
const INFO_TEMPLATE_ID = "INFO";
const PRICE_INFO_TEMPLATE_ID = "PRICE_INFO";
const REMINDER_TEMPLATE_ID = "REMINDER";
const SERVICE_INFO_TEMPLATE_ID = "SERVICE_INFO";
const SURVEY_TEMPLATE_ID = "SURVEY";
const THANKS_TEMPLATE_ID = "THANKS";
const CONTRACT_REMINDER_TEMPLATE_ID = "CONTRACT_REMINDER";
const SERVICE_END_NOTICE_TEMPLATE_ID = "SERVICE_END_NOTICE";
const CUSTOM_TEMPLATE_ID = "__custom__";
const RECEIPT_LINK_PRECHECK_REASONS = new Set([
  ...Object.keys(RECEIPT_LINK_REASON_MESSAGES),
  "branch_required",
  "invalid_request",
  "recipient_mismatch",
]);
const RECEIPT_LINK_SENDER_APPROVAL_MESSAGE = "메시지 발송 권한 승인이 필요합니다.";
const CUSTOM_TEMPLATE_OPTION: TemplateOption = {
  id: CUSTOM_TEMPLATE_ID,
  name: "직접 작성",
  render: () => "",
  variables: [],
};

type SmsSubmission = {
  requests: SendMessageDeliverySmsRequest[];
  accepted: Map<string, SendResponse>;
  fingerprint: string;
  // The price year each recipient's amounts were in effect for when it was captured.
  yearKey: string;
  branchId: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAmbiguousOutcome(normalized: NormalizedApiError): boolean {
  return normalized.outcome === "UNKNOWN"
    || normalized.outcome === "PARTIALLY_APPLIED"
    || normalized.recovery?.action === "CHECK_STATUS";
}

function hasExplicitAmbiguousOutcome(error: unknown, normalized: NormalizedApiError): boolean {
  if (normalized.verified && isAmbiguousOutcome(normalized)) return true;

  if (!isRecord(error) || !isRecord(error.response) || !isRecord(error.response.data)) {
    return false;
  }

  const data = error.response.data;
  return data.outcome === "UNKNOWN"
    || data.outcome === "PARTIALLY_APPLIED"
    || (isRecord(data.recovery) && data.recovery.action === "CHECK_STATUS");
}

function needsDuplicateRecheck(error: unknown, normalized: NormalizedApiError): boolean {
  return isRecord(error) && isRecord(error.response) && error.response.status === 409
    && !hasExplicitAmbiguousOutcome(error, normalized);
}

function isReceiptLinkPreflightFailure(
  error: unknown,
  normalized: NormalizedApiError,
): boolean {
  if (!isRecord(error) || !isRecord(error.response)) {
    return false;
  }

  const status = error.response.status;
  if (!(typeof status === "number"
    && Number.isInteger(status)
    && status >= 400
    && status < 500)) {
    return false;
  }

  // A verified ambiguous outcome (or an explicitly ambiguous legacy body) must
  // retain the durable lock even when the HTTP status is a 4xx.
  if (hasExplicitAmbiguousOutcome(error, normalized)) {
    return false;
  }

  // A verified NOT_APPLIED response is an explicit non-application signal and
  // is safe to retry before the receipt-link job can be enqueued.
  if (normalized.verified && normalized.outcome === "NOT_APPLIED") {
    return true;
  }

  const data = isRecord(error.response.data) ? error.response.data : null;
  if (!data) {
    return false;
  }

  const reason = data.reason;
  if (typeof reason === "string" && RECEIPT_LINK_PRECHECK_REASONS.has(reason)) {
    return true;
  }

  return data.message === RECEIPT_LINK_SENDER_APPROVAL_MESSAGE;
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || (typeof value === "number" && Number.isFinite(value));
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function countSmsRecipients(receiver: string): number {
  return receiver
    .split(",")
    .map((phone) => phone.trim())
    .filter(Boolean)
    .length;
}

function isSmsSendResponse(value: unknown): value is SendMessageDeliverySmsSentResponse {
  if (!isRecord(value) || "outcome" in value || "items" in value) return false;

  const request = value.request;
  const result = value.result;
  if (
    value.provider !== "aligo_sms" ||
    (value.triggerType !== "immediate" && value.triggerType !== "scheduled") ||
    !isRecord(request) ||
    typeof request.receiver !== "string" ||
    request.receiver.trim().length === 0 ||
    (request.msgType !== "SMS" && request.msgType !== "LMS") ||
    typeof request.testMode !== "boolean" ||
    !isRecord(result) ||
    typeof result.resultCode !== "number" ||
    !Number.isInteger(result.resultCode) ||
    typeof result.message !== "string" ||
    result.message.trim().length === 0 ||
    !isOptionalFiniteNumber(result.msgId) ||
    !isNonNegativeInteger(result.successCount) ||
    !isNonNegativeInteger(result.errorCount)
  ) {
    return false;
  }

  if (
    request.senderPhone !== undefined && typeof request.senderPhone !== "string" ||
    request.scheduledAt !== undefined && typeof request.scheduledAt !== "string" ||
    result.msgType !== undefined &&
      result.msgType !== "SMS" &&
      result.msgType !== "LMS" &&
      result.msgType !== "MMS"
  ) {
    return false;
  }

  return true;
}

function isAcceptedSmsSendResponse(
  value: unknown,
  submittedReceiver: unknown,
): value is SendResponse {
  if (isQueuedSmsResponse(value, submittedReceiver)) return true;
  if (!isSmsSendResponse(value) || typeof submittedReceiver !== "string") {
    return false;
  }

  // The backend canonicalizes phone formatting, so compare recipient counts
  // against the submitted receiver list instead of requiring string equality.
  const expectedRecipientCount = countSmsRecipients(submittedReceiver);

  return expectedRecipientCount > 0
    && countSmsRecipients(value.request.receiver) === expectedRecipientCount
    && value.result.resultCode === 1
    && value.result.successCount === expectedRecipientCount
    && value.result.errorCount === 0;
}

function isQueuedSmsResponse(value: unknown, receiver: unknown): value is SendMessageDeliverySmsQueueResponse {
  if (!isRecord(value) || typeof receiver !== "string" || "result" in value
    || value.provider !== "aligo_sms"
    || (value.triggerType !== "immediate" && value.triggerType !== "scheduled")
    || !isRecord(value.request) || typeof value.request.receiver !== "string"
    || (value.request.senderPhone !== undefined && typeof value.request.senderPhone !== "string")
    || !["AUTO", "SMS", "LMS"].includes(String(value.request.msgType))
    || typeof value.request.testMode !== "boolean"
    || typeof value.request.idempotencyKey !== "string" || !value.request.idempotencyKey.trim()
    || !["queued", "deferred", "canceled", "mixed"].includes(String(value.outcome))
    || !Array.isArray(value.items) || !value.items.length) return false;
  const phones = receiver.split(",").map(normalizeKoreanPhoneDigits).sort();
  const responsePhones = value.request.receiver.split(",").map(normalizeKoreanPhoneDigits).sort();
  if (JSON.stringify(phones) !== JSON.stringify(responsePhones)) return false;
  const items = value.items;
  if (!items.every((item) => isRecord(item)
    && typeof item.jobId === "string" && Boolean(item.jobId.trim())
    && Number.isInteger(item.messageLogId) && Number(item.messageLogId) > 0
    && typeof item.recipientPhone === "string" && Boolean(normalizeKoreanPhoneDigits(item.recipientPhone))
    && ["queued", "deferred", "canceled"].includes(String(item.status))
    && typeof item.scheduledAt === "string" && Number.isFinite(Date.parse(item.scheduledAt))
    && (item.reason === null || typeof item.reason === "string"))) return false;
  if (JSON.stringify(items.map((item) => normalizeKoreanPhoneDigits(item.recipientPhone)).sort()) !== JSON.stringify(phones)) return false;
  if (new Set(items.map((item) => item.jobId)).size !== items.length
    || new Set(items.map((item) => item.messageLogId)).size !== items.length) return false;
  const statuses = new Set(items.map((item) => item.status));
  return value.outcome === (statuses.size === 1 ? items[0].status : "mixed");
}

function isDuplicateCheck(value: unknown): value is MessageDeliverySmsDuplicateCheckResponse {
  return isRecord(value) && typeof value.checkedAt === "string" && Number.isFinite(Date.parse(value.checkedAt))
    && Array.isArray(value.matchIds) && value.matchIds.every((id) => Number.isInteger(id) && id > 0)
    && new Set(value.matchIds).size === value.matchIds.length
    && (value.latestSentAt === null || (typeof value.latestSentAt === "string" && Number.isFinite(Date.parse(value.latestSentAt))))
    && typeof value.payloadHash === "string" && Boolean(value.payloadHash.trim());
}

function describeDuplicateConfirmation(checks: { check: MessageDeliverySmsDuplicateCheckResponse }[] = []) {
  const count = checks.reduce((total, { check }) => total + check.matchIds.length, 0);
  if (!count) return "최신 중복 확인 결과로 다시 발송을 요청하시겠어요?";
  const latestDuplicateAt = checks.flatMap(({ check }) => check.latestSentAt ?? []).sort().at(-1);
  return `동일한 메시지 ${count}건이 확인되었습니다.${latestDuplicateAt ? ` 최근 발송: ${latestDuplicateAt}.` : ""} 다시 요청하시겠어요?`;
}

function smsOutcomeMessage(response: SendResponse): string {
  if (!("outcome" in response)) return "메시지 발송 요청이 접수되었습니다.";
  return smsQueueOutcomeMessage(response.items);
}

function smsQueueOutcomeMessage(items: SendMessageDeliverySmsQueueResponse["items"]): string {
  const labels = { queued: "대기", deferred: "보류", canceled: "취소" };
  const counts = (["queued", "deferred", "canceled"] as const).map(
    (status) => `${labels[status]} ${items.filter((item) => item.status === status).length}건`,
  ).join(" · ");
  return `${counts}. ${items.map((item) => `${item.recipientPhone}: ${labels[item.status]} (${item.scheduledAt})${item.reason ? ` — ${item.reason}` : ""}`).join(" / ")}`;
}

function smsBatchOutcomeMessage(responses: Iterable<SendResponse>): string {
  const results = [...responses];
  const queued = results.flatMap(response => "outcome" in response ? response.items : []);
  if (!queued.length) return `${results.length}건의 발송 요청이 접수되었습니다.`;
  const accepted = results.filter(response => !("outcome" in response)).length;
  return `${accepted ? `접수 ${accepted}건 · ` : ""}${smsQueueOutcomeMessage(queued)}`;
}

function stablePayloadFingerprint(payload: Record<string, unknown>): string {
  return JSON.stringify(
    Object.entries(payload).sort(([left], [right]) => left.localeCompare(right)),
  );
}

function createIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }

  return `sms-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

const BRANCH_TEMPLATE_READINESS_MESSAGE = "지점 기본 템플릿을 불러오는 중이라 발송할 수 없습니다.";

const NAME_FALLBACK_VARIABLES: TemplateInputVariable[] = [
  { key: "name", label: "산모명", required: true, type: "string" },
];
const PRICE_INFO_FALLBACK_VARIABLES: TemplateInputVariable[] = [
  { key: "name", label: "산모명", required: true, type: "string" },
  { key: "weeks", label: "서비스 주수", required: true, type: "number" },
  { key: "duration", label: "서비스 기간", required: true, type: "string" },
  { key: "type", label: "바우처 유형", required: true, type: "string" },
  { key: "fullPrice", label: "총 서비스 금액", required: true, type: "currency" },
  { key: "grant", label: "정부지원금", required: true, type: "currency" },
  { key: "actualPrice", label: "본인부담금", required: true, type: "currency" },
  { key: "bankName", label: "은행명", required: true, type: "string" },
  { key: "accNum", label: "계좌번호", required: true, type: "string" },
];
const PRICE_INFO_SELECT_CONTROLLED_KEYS = new Set([
  "weeks",
  "duration",
  "type",
  "fullPrice",
  "grant",
  "actualPrice",
  "bankName",
  "accNum",
]);
const DEFAULT_PRICE_INFO_YEAR = new Date().getFullYear();

function resolveSelectedTemplateDeliveryMode(templateId: string): SystemTemplateDeliveryMode {
  if (!(SYSTEM_TEMPLATE_KEYS as readonly string[]).includes(templateId)) {
    return "sms";
  }

  return resolveSystemTemplateDeliveryMode(templateId as SystemTemplateKey);
}

function normalizePhone(raw: string) {
  return raw.replace(/[^0-9\-,]/g, "");
}

function splitRecipientPhones(raw: string) {
  return normalizePhone(raw)
    .split(",")
    .map((phone) => phone.trim())
    .filter(Boolean);
}

function hasUnreplacedVariables(text: string) {
  return /#\{[^}]+\}/.test(text);
}

function getRecipientInitial(name: string) {
  const trimmed = name.trim();
  return trimmed ? trimmed.charAt(0) : "수";
}

function formatRecipientPhone(phone: string) {
  return formatKoreanPhoneNumber(phone);
}

/**
 * Hyphenates a single typed number as it is keyed in. A comma list or a
 * country-code number is left as typed; Enter validates and formats those.
 */
function formatReceiverInput(raw: string) {
  return /[,+]/.test(raw) ? raw : formatKoreanPhoneNumber(raw);
}

function getTextByteLength(text: string) {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }

  return Array.from(text).reduce((size, char) => {
    const codePoint = char.codePointAt(0) ?? 0;
    if (codePoint <= 0x7f) return size + 1;
    if (codePoint <= 0x7ff) return size + 2;
    if (codePoint <= 0xffff) return size + 3;
    return size + 4;
  }, 0);
}

function shouldSendAsLms(message: string) {
  return getTextByteLength(message) > SMS_BYTE_LIMIT;
}

function getLmsTitle(option: TemplateOption) {
  const candidate = option.id === CUSTOM_TEMPLATE_ID ? DEFAULT_LMS_TITLE : option.name.trim();

  return getTextByteLength(candidate) <= MAX_LMS_TITLE_BYTES
    ? candidate
    : DEFAULT_LMS_TITLE;
}

function getDefaultVariableLabel(key: string) {
  if (key === "name") return "산모명";
  return key;
}

function normalizeTemplateVariables(
  requiredVariables: TemplateVariable[] = [],
  customVariables: CustomVariable[] = [],
  content = "",
): TemplateInputVariable[] {
  const variables = new Map<string, TemplateInputVariable>();

  requiredVariables.forEach((variable) => {
    variables.set(variable.key, {
      key: variable.key,
      label: variable.label || getDefaultVariableLabel(variable.key),
      required: variable.required,
      type: variable.type,
    });
  });

  customVariables.forEach((variable) => {
    variables.set(variable.key, {
      key: variable.key,
      label: variable.label || getDefaultVariableLabel(variable.key),
      required: variable.required,
    });
  });

  extractVariables(content).forEach((key) => {
    if (!variables.has(key)) {
      variables.set(key, {
        key,
        label: getDefaultVariableLabel(key),
        required: true,
      });
    }
  });

  return Array.from(variables.values());
}

function getFallbackVariables(
  requiredVariables: TemplateVariable[] | undefined,
  customVariables: CustomVariable[] | undefined,
  content: string | undefined,
  fallbackVariables: TemplateInputVariable[] = [],
): TemplateInputVariable[] {
  const variables = normalizeTemplateVariables(requiredVariables, customVariables, content ?? "");

  return variables.length > 0 ? variables : fallbackVariables;
}

function getServiceInfoFallbackVariables(content?: string): TemplateInputVariable[] {
  return getFallbackVariables(undefined, undefined, content, NAME_FALLBACK_VARIABLES);
}

function getVariableInputId(key: string) {
  return `template-variable-${key.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function getVariablePlaceholder(variable: TemplateInputVariable) {
  if (variable.key === "name") return "홍길동";
  if (variable.type === "currency") return "예: 100,000";
  if (variable.type === "number") return "숫자 입력";
  return `${variable.label} 입력`;
}

function getVariableInputMode(variable: TemplateInputVariable): React.HTMLAttributes<HTMLInputElement>["inputMode"] {
  return variable.type === "number" || variable.type === "currency" ? "numeric" : "text";
}

function getVoucherTypeLabel(type: string) {
  const voucherGroups = voucherOptions.voucherOptions as Record<string, Record<string, { label: string }>>;

  for (const types of Object.values(voucherGroups)) {
    const option = types[type];
    if (option?.label) {
      return option.label;
    }
  }

  return type;
}

function normalizeVoucherTypeValue(type: string | null | undefined) {
  if (!type?.trim()) {
    return "";
  }

  const normalizedType = type.replace(/[\s-]/g, "");
  const voucherGroups = voucherOptions.voucherOptions as Record<string, Record<string, { label: string }>>;

  for (const types of Object.values(voucherGroups)) {
    for (const [typeValue, option] of Object.entries(types)) {
      if (
        typeValue.replace(/[\s-]/g, "") === normalizedType ||
        option.label.replace(/[\s-]/g, "") === normalizedType
      ) {
        return typeValue;
      }
    }
  }

  return "";
}

function getBankAreaLabel(area: string) {
  return bankAccountJSON[area as keyof typeof bankAccountJSON]?.area ?? area;
}

function getBankAccountDisplayLabel(area: string, bankAccountInfos: readonly BankAccountInfo[]) {
  const selectedBankAccount = bankAccountInfos.find((bankAccount) => bankAccount.area === area);
  const accountText = [selectedBankAccount?.bankName, selectedBankAccount?.accNum].filter(Boolean).join(" ");

  return accountText ? `${getBankAreaLabel(area)} · ${accountText}` : getBankAreaLabel(area);
}

function formatClientDateVariable(value: string | null | undefined) {
  if (!value?.trim()) {
    return "";
  }

  const trimmed = value.trim();
  const isoDate = normalizeIsoDate(trimmed) || yymmddToIso(trimmed);

  if (!isoDate) {
    return trimmed;
  }

  return `${isoDate.slice(0, 4)}. ${isoDate.slice(5, 7)}. ${isoDate.slice(8, 10)}.`;
}

function formatCurrencyVariable(value: string | null | undefined) {
  if (!value?.trim()) {
    return "";
  }

  const trimmed = value.trim();
  const amount = Number.parseInt(trimmed.replace(/[,원\s]/g, ""), 10);

  return Number.isNaN(amount) ? trimmed : amount.toLocaleString("ko-KR");
}

function parseTemplateNumber(value: string | undefined) {
  const parsed = Number.parseInt(value?.replace(/[^0-9]/g, "") ?? "", 10);

  return Number.isNaN(parsed) ? 0 : parsed;
}

function getPriceInfoFallbackBody(
  variables: TemplateInputVariable[],
  values: Record<string, string>,
) {
  const templateValues = buildTemplateValues(variables, values);

  return priceInfoMsgTemplate({
    name: templateValues.name?.trim() ?? "",
    weeks: parseTemplateNumber(templateValues.weeks),
    duration: templateValues.duration?.trim() ?? "",
    type: templateValues.type?.trim() ?? "",
    fullPrice: formatCurrencyVariable(templateValues.fullPrice),
    grant: formatCurrencyVariable(templateValues.grant),
    actualPrice: formatCurrencyVariable(templateValues.actualPrice),
    bankName: templateValues.bankName?.trim() ?? "",
    accNum: templateValues.accNum?.trim() ?? "",
  });
}

function getClientVariableValue(key: string, client: Client) {
  const normalizedKey = key.replace(/[_\-\s]/g, "").toLowerCase();

  if (["name", "clientname", "mothername", "momname"].includes(normalizedKey)) {
    return client.name;
  }
  if (["phone", "clientphone", "recipientphone"].includes(normalizedKey)) {
    return client.phone ? formatKoreanPhoneNumber(client.phone) : "";
  }
  if (["address", "clientaddress"].includes(normalizedKey)) {
    return client.address ?? "";
  }
  if (["servicedate", "startdate", "servicestartdate"].includes(normalizedKey)) {
    return formatClientDateVariable(client.startDate);
  }
  if (["duedate", "birthduedate"].includes(normalizedKey)) {
    return formatClientDateVariable(client.dueDate);
  }
  if (["enddate", "serviceenddate"].includes(normalizedKey)) {
    return formatClientDateVariable(client.endDate);
  }
  if (["birthday", "birthdate"].includes(normalizedKey)) {
    return client.birthday ?? "";
  }
  if (["type", "vouchertype"].includes(normalizedKey)) {
    return client.type ?? "";
  }
  if (["duration", "serviceduration"].includes(normalizedKey)) {
    return client.duration != null ? String(client.duration) : "";
  }
  if (["weeks", "serviceweeks"].includes(normalizedKey)) {
    return client.duration != null ? String(Math.floor(Number(client.duration) / 5)) : "";
  }
  if (["fullprice", "totalprice"].includes(normalizedKey)) {
    return formatCurrencyVariable(client.fullPrice);
  }
  if (["grant", "governmentgrant"].includes(normalizedKey)) {
    return formatCurrencyVariable(client.grant);
  }
  if (["actualprice", "ownprice", "copayment"].includes(normalizedKey)) {
    return formatCurrencyVariable(client.actualPrice);
  }
  if (["primaryemployee", "primaryemployeename", "employee", "employeename"].includes(normalizedKey)) {
    return client.primaryEmployee?.name ?? "";
  }
  if (["secondaryemployee", "secondaryemployeename"].includes(normalizedKey)) {
    return client.secondaryEmployee?.name ?? "";
  }

  return "";
}

function getClientPriceInfoVariableValue(key: string, client: Client) {
  const normalizedKey = key.replace(/[_\-\s]/g, "").toLowerCase();

  if (["type", "vouchertype"].includes(normalizedKey)) {
    return normalizeVoucherTypeValue(client.type);
  }
  if (["bankname", "accnum", "accountnumber", "bankaccount", "area"].includes(normalizedKey)) {
    return "";
  }

  return getClientVariableValue(key, client);
}

function getBankAccountVariableUpdates(
  areaId: string | null | undefined,
  bankAccountInfos: readonly BankAccountInfo[],
) {
  if (!areaId) {
    return {};
  }

  const selectedBankAccount = bankAccountInfos.find((bankAccount) => bankAccount.area === areaId);
  if (!selectedBankAccount) {
    return {};
  }

  return {
    area: getBankAreaLabel(areaId),
    bankName: selectedBankAccount.bankName ?? "",
    accNum: selectedBankAccount.accNum ?? "",
  };
}

function getClientPriceInfoVariableUpdates(
  client: Client,
  bankAccountInfos: readonly BankAccountInfo[],
) {
  return {
    name: client.name,
    type: normalizeVoucherTypeValue(client.type),
    duration: client.duration != null ? String(client.duration) : "",
    weeks: client.duration != null ? String(Math.floor(Number(client.duration) / 5)) : "",
    fullPrice: formatCurrencyVariable(client.fullPrice),
    grant: formatCurrencyVariable(client.grant),
    actualPrice: formatCurrencyVariable(client.actualPrice),
    ...getBankAccountVariableUpdates(client.areaId, bankAccountInfos),
  };
}

function buildTemplateValues(
  variables: TemplateInputVariable[],
  values: Record<string, string>,
): Record<string, string> {
  return variables.reduce<Record<string, string>>((acc, variable) => {
    acc[variable.key] = values[variable.key] ?? "";
    return acc;
  }, {});
}

function renderTemplateWithValues(
  content: string,
  variables: TemplateInputVariable[],
  values: Record<string, string>,
  templateId: string,
) {
  const templateValues = buildTemplateValues(variables, values);
  const rendered = renderTemplate(content, templateValues);
  const name = templateValues.name?.trim();

  if (
    templateId === SERVICE_INFO_TEMPLATE_ID &&
    name &&
    !/\{\{\s*name\s*\}\}/.test(content)
  ) {
    return rendered.replace(/(^|\n)(\s*)산모님/u, `$1$2${name} 산모님`);
  }

  return rendered;
}

// The amounts a client's record holds, each one that is there.
function getStoredAmounts(client: Client) {
  const amounts = {
    fullPrice: formatCurrencyVariable(client.fullPrice),
    grant: formatCurrencyVariable(client.grant),
    actualPrice: formatCurrencyVariable(client.actualPrice),
  };
  return Object.entries(amounts).filter(([, value]) => value) as [PriceRole, string][];
}

// A client's chip: what was already there, under what the client's own record says. Her record
// comes first: amounts typed before the pick for another type, period or price year than hers are
// not hers and are dropped, all of them under every name, so none stays beside her stored amounts
// or comes back with them. What does not conflict (other fields, amounts for her own type, period
// and year) stays, with the type and period it was set for, also when her record has no amounts.
// Every amount her record holds, even one alone and one the template does not show, is put under
// every name the draft has for it.
function getClientDraft(
  base: RecipientDraft,
  client: Client,
  variables: TemplateInputVariable[],
  isPriceInfo: boolean,
  bankAccountInfos: readonly BankAccountInfo[],
  availableYears: number[],
): RecipientDraft {
  const clientBasis = getDraftPriceBasis({ ...EMPTY_DRAFT, client });
  // Typed amounts are for what was recorded with them and for what the draft says now, in
  // whichever order the type and period were typed: what either one knows, they are for.
  const draftBasis = getDraftPriceBasis(base);
  // A type still being typed ("A" on the way to a voucher type) is not one the amounts are for.
  const typedBasis: PriceBasis = {
    type: (base.amountsBasis?.type ?? "") || getKnownType(draftBasis.type),
    duration: (base.amountsBasis?.duration ?? "") || draftBasis.duration,
  };
  const conflicts = Object.keys(getAmountsOf(base.values)).length > 0
    && ([base.amountsBasis ?? draftBasis, draftBasis, typedBasis].some((basis) => isConflictingBasis(basis, clientBasis))
      || (base.amountsYear !== null && base.amountsYear !== getDraftYear({ ...EMPTY_DRAFT, client }, availableYears)));
  const values: Record<string, string> = Object.fromEntries(Object.entries(base.values)
    .filter(([key]) => !getClientVariableValue(key, client) && !(conflicts && isAmountKey(key))));
  values.name = client.name;
  variables.forEach((variable) => {
    const value = isPriceInfo
      ? getClientPriceInfoVariableValue(variable.key, client)
      : getClientVariableValue(variable.key, client);
    if (value) values[variable.key] = value;
  });
  if (isPriceInfo) {
    Object.entries(getClientPriceInfoVariableUpdates(client, bankAccountInfos))
      .filter(([key, value]) => value && !isAmountKey(key))
      .forEach(([key, value]) => { values[key] = value; });
  }
  const stored = getStoredAmounts(client);
  stored.forEach(([role, value]) => setPriceRole(values, role, value, variables));
  const storedRoles = new Set<PriceRole>(stored.map(([role]) => role));
  // What is left of the amounts typed before the pick: those her record has nothing for.
  const kept = Object.keys(getAmountsOf(values)).some((key) => !storedRoles.has(getPriceRole(key)!));
  // Amounts from her record are for her type and period; kept ones were set for the type and
  // period they were typed for, and take what is still open in them from hers.
  const keptTableRoles = base.tableAmountRoles.filter((role) => !storedRoles.has(role) && hasAmountOfRole(values, role));
  const from = stored.length > 0 ? [clientBasis, typedBasis] : kept ? [typedBasis, clientBasis] : [];
  return {
    values,
    area: isPriceInfo && bankAccountInfos.some((bankAccount) => bankAccount.area === client.areaId)
      ? client.areaId!
      : base.area,
    chosenYear: null,
    client,
    // Only a full set stops the price table from giving the amounts.
    amountsFromTable: stored.length < PRICE_AMOUNT_KEYS.length,
    amountsBasis: from.length > 0
      ? {
        type: from.map((basis) => basis.type).find(Boolean) ?? "",
        duration: from.map((basis) => basis.duration).find(Boolean) ?? "",
      }
      : null,
    amountsYear: keptTableRoles.length > 0 ? base.amountsYear : null,
    tableAmountRoles: keptTableRoles,
    heldAmounts: [],
    periodPending: false,
    text: null,
  };
}

// A record that holds some of the three amounts, but not all of them.
function isIncompleteStored(storedCount: number) {
  return storedCount > 0 && storedCount < PRICE_AMOUNT_KEYS.length;
}

// A client opened from a link is quoted by the same rule as a pick: her record comes first, so
// the amounts it holds are hers, for her type and period, and the price table gives only what it
// does not. What staff already did on the draft that waited for her list is kept where it does
// not conflict with her record: a period or weeks typed (or being typed) is theirs, so her stored
// amounts, which are for her own period, are not mixed into it but are held for it, as a pick
// would have them, to come back with the period she is on record for; amounts typed by hand for
// roles her record has nothing for stay and are not replaced by the table; the text, the other
// held amounts and a period still being typed are not touched.
function getLinkedClientDraft(
  base: RecipientDraft,
  client: Client,
  variables: TemplateInputVariable[],
  isPriceInfo: boolean,
  bankAccountInfos: readonly BankAccountInfo[],
  availableYears: number[],
): RecipientDraft {
  const periodEntries = Object.entries(base.values).filter(([key, value]) => isPeriodVariable(key) && value.trim());
  const typedDays = periodEntries.find(([key]) => getPriceRole(key) === "duration")?.[1].trim()
    ?? (() => {
      const weeks = periodEntries.find(([key]) => getPriceRole(key) === "weeks")?.[1].trim() ?? "";
      return WHOLE_NUMBER.test(weeks) ? String(Number(weeks) * 5) : weeks;
    })();
  const recordDays = client.duration != null ? String(client.duration) : "";
  const keepsPeriod = (periodEntries.length > 0 || base.periodPending)
    && !(typedDays && recordDays && isSamePeriod(typedDays, recordDays));
  // Her record has no say in a period staff typed for another one: nothing of it that is for her
  // own period (the period itself, the amounts) comes in beside it.
  const record: Client = keepsPeriod
    ? { ...client, duration: null, fullPrice: null, grant: null, actualPrice: null }
    : client;
  const picked = getClientDraft(base, record, variables, isPriceInfo, bankAccountInfos, availableYears);
  const handTyped = !base.amountsFromTable && base.amountsBasis !== null
    && PRICE_AMOUNT_KEYS.every((key) => /\d/.test(picked.values[key] ?? ""));
  return {
    ...picked,
    client,
    text: base.text,
    // All three typed by hand stay, with what her record added for the others; fewer are given
    // by the table, with hers.
    amountsFromTable: picked.amountsFromTable && !handTyped,
    ...(keepsPeriod
      ? {
        heldAmounts: withClientRecordHeld(
          base.heldAmounts,
          client,
          variables,
          // The type her record leaves in the field stands as it is; one staff were still typing does not.
          (client.type?.trim() ? getDraftPriceBasis(picked).type : getKnownType(getDraftPriceBasis(picked).type))
            || (picked.amountsBasis?.type ?? ""),
        ),
        periodPending: base.periodPending,
        amountsBasis: base.periodPending ? base.amountsBasis : picked.amountsBasis,
      }
      : {}),
  };
}

// Her stored amounts, held for her own type and period (see getLinkedClientDraft). They replace
// whatever staff typed and held for that same period, which she is on record for. A record with
// no voucher type (or one no table knows) has none to hold them for: they take the type the
// draft has (the one staff typed, or what her record leaves in the field), as a pick does, and with none typed yet are held for her period alone and are bound
// to the type when one is typed (see withPeriodEdit).
function withClientRecordHeld(
  held: readonly HeldAmounts[],
  client: Client,
  variables: readonly { key: string }[],
  typedType = "",
): HeldAmounts[] {
  const stored = getStoredAmounts(client);
  if (stored.length === 0 || client.duration == null) return [...held];
  const recordBasis = getDraftPriceBasis({ ...EMPTY_DRAFT, client });
  const basis = { ...recordBasis, type: recordBasis.type || typedType };
  const amounts: Record<string, string> = {};
  stored.forEach(([role, value]) => setPriceRole(amounts, role, value, variables));
  const forHerPeriod = (entry: HeldAmounts) => isSamePeriod(entry.basis.duration, basis.duration)
    && (entry.basis.type === "" || entry.basis.type === basis.type);
  const record: HeldAmounts = {
    basis, year: null, tableRoles: [], amounts, fromTable: stored.length < PRICE_AMOUNT_KEYS.length, fromRecord: true,
  };
  // Her roles are hers; what staff held for that period stays only for the roles her record has
  // nothing for. An earlier copy of her own record is replaced.
  // What staff edited or emptied by hand after the price message took the table is theirs for the
  // roles it names, over her stored amount, also in an earlier copy of her record that carries it.
  const hers = held.filter(forHerPeriod)
    .map((entry) => entry.fromRecord ? keepOnlyStaffsOwn(entry) : entry)
    .filter((entry): entry is HeldAmounts => entry !== null)
    .reduce((merged, entry) => mergeHeldAmounts(withoutRolesOf(merged, entry), entry), record);
  return [...held.filter((entry) => !forHerPeriod(entry)), hers];
}

// What staff edited by hand, and what they emptied, in a held quote: nothing else of it is theirs.
function keepOnlyStaffsOwn(entry: HeldAmounts): HeldAmounts | null {
  const edited = (entry.edited ?? []).filter((role) => hasAmountOfRole(entry.amounts, role));
  const cleared = entry.cleared ?? [];
  if (edited.length === 0 && cleared.length === 0) return null;
  return {
    ...entry,
    year: null,
    tableRoles: [],
    amounts: Object.fromEntries(Object.entries(entry.amounts).filter(([key]) => edited.includes(getPriceRole(key)!))),
    edited,
    cleared,
  };
}

// A record without the roles a held quote edited or emptied by hand: they are not hers any more.
function withoutRolesOf(record: HeldAmounts, staff: HeldAmounts): HeldAmounts {
  const roles = [...(staff.edited ?? []), ...(staff.cleared ?? [])];
  if (roles.length === 0) return record;
  return {
    ...record,
    amounts: Object.fromEntries(Object.entries(record.amounts).filter(([key]) => !roles.includes(getPriceRole(key)!))),
  };
}

// Nothing entered for a chip outlives it. With no chip the name box is the name field again, so
// what it holds is the name.
function getLeftoverDraft(boxText: string): RecipientDraft {
  return boxText ? { ...EMPTY_DRAFT, values: { name: boxText } } : EMPTY_DRAFT;
}

// A number chip is called by the name typed for it, a client chip by the client's.
function getChipName(chip: RecipientChip) {
  return chip.clientId === null ? chip.draft.values.name?.trim() || chip.phone : chip.name;
}

type PriceRole = "type" | "duration" | "weeks" | "fullPrice" | "grant" | "actualPrice";
const PRICE_AMOUNT_KEYS: readonly PriceRole[] = ["fullPrice", "grant", "actualPrice"];
const PRICE_ROLE_BY_KEY: Readonly<Record<string, PriceRole>> = {
  type: "type",
  vouchertype: "type",
  duration: "duration",
  serviceduration: "duration",
  weeks: "weeks",
  serviceweeks: "weeks",
  fullprice: "fullPrice",
  totalprice: "fullPrice",
  grant: "grant",
  governmentgrant: "grant",
  actualprice: "actualPrice",
  ownprice: "actualPrice",
  copayment: "actualPrice",
};
const WHOLE_NUMBER = /^\d+$/;

// A template names its price fields by any of their aliases; what a key stands for is the same
// as when a client's record fills it.
function getPriceRole(key: string): PriceRole | null {
  return PRICE_ROLE_BY_KEY[key.replace(/[_\-\s]/g, "").toLowerCase()] ?? null;
}

function isAmountKey(key: string) {
  const role = getPriceRole(key);
  return role !== null && PRICE_AMOUNT_KEYS.includes(role);
}

// A value for a price field is also the value of its aliases the template has and of those the
// draft already holds from another template, so no alias keeps what it was before.
function setPriceRole(
  values: Record<string, string>,
  role: PriceRole,
  value: string,
  variables: readonly { key: string }[],
) {
  values[role] = value;
  [...variables.map((variable) => variable.key), ...Object.keys(values)].forEach((key) => {
    if (getPriceRole(key) === role) values[key] = value;
  });
}

// Updates by field name, a price field's carried to every alias of it.
function applyValueUpdates(
  values: Record<string, string>,
  updates: Record<string, string>,
  variables: readonly { key: string }[],
) {
  Object.entries(updates).forEach(([key, value]) => {
    const role = getPriceRole(key);
    if (role) setPriceRole(values, role, value, variables);
    else values[key] = value;
  });
}

// The price fields a template has that the draft has no entry for yet (it was made on another
// template) take what the draft already says under another alias of the same field, amounts
// included, so they stay with the type and period they were set for. Nothing is taken from the
// client's record here, and a field that is there, even emptied by hand, is not touched.
function withTemplateValues(draft: RecipientDraft, variables: readonly { key: string }[]): RecipientDraft {
  const added: Record<string, string> = {};
  variables.forEach(({ key }) => {
    if (draft.values[key] !== undefined) return;
    const role = getPriceRole(key);
    if (!role) return;
    const siblings = Object.keys(draft.values).filter((other) => getPriceRole(other) === role);
    const source = siblings.includes(role) ? role : siblings[0];
    const value = source !== undefined ? draft.values[source] : "";
    if (value) added[key] = value;
  });
  return Object.keys(added).length === 0 ? draft : { ...draft, values: { ...draft.values, ...added } };
}

function isPeriodVariable(key: string) {
  const role = getPriceRole(key);
  return role === "duration" || role === "weeks";
}

function isKnownPeriod(duration: string) {
  return WHOLE_NUMBER.test(duration) && Number(duration) > 0;
}

// Two bases that both name a type, or both name a period, and differ in it: whatever else is
// missing from either, they are not the same price.
function isConflictingBasis(first: PriceBasis, second: PriceBasis) {
  const types = [first.type, second.type].map(normalizeVoucherTypeValue);
  const typesDiffer = types[0] !== "" && types[1] !== "" && types[0] !== types[1];
  const periodsDiffer = isKnownPeriod(first.duration) && isKnownPeriod(second.duration)
    && !isSamePeriod(first.duration, second.duration);
  return typesDiffer || periodsDiffer;
}

// The period as the price table writes it: whole days with no leading zeros. Anything else is
// not a table period and stays as it is.
function getCanonicalPeriod(duration: string) {
  return WHOLE_NUMBER.test(duration) ? String(Number(duration)) : duration;
}

function getWeeksOfDuration(duration: string) {
  return WHOLE_NUMBER.test(duration) ? String(Math.floor(Number(duration) / 5)) : "";
}

// The type and period a draft is priced by: what was chosen or typed, else the client's record.
function getDraftPriceBasis(draft: RecipientDraft): PriceBasis {
  const { values, client } = draft;
  const type = normalizeVoucherTypeValue(values.type ?? client?.type) || (values.type?.trim() ?? "");
  const duration = values.duration?.trim() ?? (client?.duration != null ? String(client.duration) : "");
  return { type, duration };
}

function isSamePeriod(first: string, second: string) {
  return WHOLE_NUMBER.test(first) && WHOLE_NUMBER.test(second) ? Number(first) === Number(second) : first === second;
}

function isSameBasis(first: PriceBasis, second: PriceBasis) {
  return first.type === second.type && isSamePeriod(first.duration, second.duration);
}

// A known type and a period of whole days. Anything less is typing still under way or a value no
// table has, which no amounts can be said to be for.
function isCompleteBasis(basis: PriceBasis) {
  return normalizeVoucherTypeValue(basis.type) !== "" && WHOLE_NUMBER.test(basis.duration) && Number(basis.duration) > 0;
}

// What an incomplete basis does say (a type, a period) is what the current one says too.
function isCompatibleBasis(partial: PriceBasis, current: PriceBasis) {
  return (partial.type === "" || partial.type === current.type)
    && (partial.duration === "" || isSamePeriod(partial.duration, current.duration));
}

// The type as a table knows it, or nothing: text that is not one is a type still on its way, or one
// no table has.
function getKnownType(type: string) {
  return normalizeVoucherTypeValue(type) !== "" ? type : "";
}

function hasAmountOfRole(values: Record<string, string>, role: PriceRole) {
  return Object.entries(values).some(([key, value]) => getPriceRole(key) === role && value.trim());
}

function getAmountsOf(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).filter(([key, value]) => isAmountKey(key) && value.trim()));
}

// A client's held record and the amounts staff held for the same period: the record's roles are
// hers, and staff's stay only for the roles it holds nothing for, with the table roles and year
// they carry. An amount of the record that came from the price table (its table roles) is not
// hers: it gives way to staff's for the same role.
function mergeHeldAmounts(record: HeldAmounts, staff: HeldAmounts): HeldAmounts {
  const recordRoles = new Set<PriceRole>();
  Object.entries(record.amounts).forEach(([key, value]) => {
    const role = getPriceRole(key);
    if (role && value.trim() && !record.tableRoles.includes(role)) recordRoles.add(role);
  });
  const staffAmounts: Record<string, string> = {};
  const staffRoles = new Set<PriceRole>();
  Object.entries(staff.amounts).forEach(([key, value]) => {
    const role = getPriceRole(key);
    if (!role || !value.trim() || recordRoles.has(role)) return;
    staffAmounts[key] = value;
    staffRoles.add(role);
  });
  const amounts: Record<string, string> = {
    ...Object.fromEntries(Object.entries(record.amounts).filter(([key]) => {
      const role = getPriceRole(key);
      return !(role && staffRoles.has(role));
    })),
    ...staffAmounts,
  };
  const tableRoles = [
    ...record.tableRoles.filter((role) => !staffRoles.has(role)),
    ...staff.tableRoles.filter((role) => staffRoles.has(role)),
  ];
  const roles = new Set(Object.entries(amounts).filter(([, value]) => value.trim()).map(([key]) => getPriceRole(key)));
  return {
    basis: record.basis,
    year: staff.tableRoles.some((role) => staffRoles.has(role)) ? staff.year : record.year,
    tableRoles,
    amounts,
    fromTable: !PRICE_AMOUNT_KEYS.every((role) => roles.has(role)) || tableRoles.length > 0,
    fromRecord: true,
    edited: [
      ...(record.edited ?? []).filter((role) => !staffRoles.has(role)),
      ...(staff.edited ?? []).filter((role) => staffRoles.has(role)),
    ],
    cleared: [...new Set([...(record.cleared ?? []), ...(staff.cleared ?? [])])]
      .filter((role) => !roles.has(role)),
  };
}

// A held quote as the price year in effect has it. Only the amounts taken from a price table are
// of a year: when it is not this one they are left out (the table gives them again) and the
// amounts that were not from the table, a client's or typed by hand, stay. Nothing left, nothing
// held, except a quote that still records an amount staff emptied: that stays theirs at any year.
function getHeldForYear(entry: HeldAmounts, year: number): HeldAmounts | null {
  if (entry.year === null || entry.year === year || entry.tableRoles.length === 0) return entry;
  const amounts = Object.fromEntries(Object.entries(entry.amounts).filter(([key, value]) => {
    const role = getPriceRole(key);
    return value.trim() && !(role && entry.tableRoles.includes(role));
  }));
  return Object.keys(amounts).length === 0 && (entry.cleared?.length ?? 0) === 0
    ? null
    : { ...entry, year: null, tableRoles: [], amounts, fromTable: true, own: true };
}

// Amounts belong to the type and period they were set for. When an edit moves a draft to another
// type and period they are taken off, not left beside it, and held for the case she comes back to
// the one they were for. Typing that is not yet a type and period leaves them as they are; they
// are not sent while they cannot be told to fit (see getStaleAmountVariable).
// While a period is still being typed (`typing`), the amounts that were typed for no period yet
// are not bound to what is in the box: "1" on the way to "10" is not the period they are for.
// They are bound when the period is finished, at its blur or at the next transition.
function withPeriodEdit(source: RecipientDraft, year: number, typing = false): RecipientDraft {
  const draft = !typing && source.periodPending ? { ...source, periodPending: false } : source;
  const current = getDraftPriceBasis(draft);
  const complete = isCompleteBasis(current);
  const recorded = draft.amountsBasis;
  // Held amounts of the table of another year are not this year's, whatever the period: only what
  // was not taken from that table is given back (see getHeldForYear), so a client's own amount
  // is not lost with the table amounts that were filled in beside it.
  // What is held for no type yet (a record without one) is for whichever type is typed for its
  // period, but only when nothing is held for that type itself.
  const heldNow = draft.heldAmounts.flatMap((original) => {
    const entry = getHeldForYear(original, year);
    return entry ? [{ original, entry }] : [];
  });
  const exactHeld = heldNow.find(({ entry }) => isSameBasis(entry.basis, current));
  const typelessHeld = heldNow.find(({ entry }) => entry.basis.type === "" && current.type !== ""
    && isSamePeriod(entry.basis.duration, current.duration));
  const heldExact = exactHeld?.entry;
  const heldTypeless = typelessHeld?.entry;
  // A client's record held for no type speaks first for the roles it holds, also when staff held
  // amounts of their own for the same type and period; what staff held for the roles it has nothing
  // for stays, as for a pick.
  const merged = heldTypeless?.fromRecord && heldExact && heldExact !== heldTypeless && !heldExact.fromRecord
    ? mergeHeldAmounts(heldTypeless, heldExact)
    : null;
  const returned = merged ?? heldExact ?? heldTypeless;
  const consumed = merged
    ? [exactHeld!.original, typelessHeld!.original]
    : returned ? [(exactHeld ?? typelessHeld)!.original] : [];
  const returns = returned !== undefined;
  if (recorded !== null && isSameBasis(recorded, current)) return draft;
  // Amounts typed before there was a type and period are for the first one that comes, each part
  // as soon as it is known; amounts a record gave with a part missing stay for the period it
  // gave, not for another.
  if (recorded !== null && !isCompleteBasis(recorded) && isCompatibleBasis(recorded, current)) {
    if (typing) return { ...draft, periodPending: true };
    // The type is bound once it is one a table knows, not at its first letters.
    const bound: PriceBasis = {
      type: recorded.type || getKnownType(current.type),
      duration: recorded.duration || current.duration,
    };
    return bound.type === recorded.type && bound.duration === recorded.duration
      ? draft
      : withHeldForBound({ ...draft, amountsBasis: bound }, year);
  }
  // A known type or period that differs from the one the amounts are for takes them off, with
  // the other part still missing; typing short of that waits for a type and period.
  const conflicts = recorded !== null && isConflictingBasis(recorded, current);
  if (!complete && !conflicts && !returns) return draft;
  const amounts = getAmountsOf(draft.values);
  const leaving: HeldAmounts | null = recorded !== null
    && (Object.keys(amounts).length > 0 || (draft.clearedAmountRoles?.length ?? 0) > 0)
    ? {
      basis: recorded,
      year: draft.amountsYear,
      tableRoles: draft.tableAmountRoles,
      amounts,
      fromTable: draft.amountsFromTable,
      ...((draft.ownAmountRoles?.length ?? 0) > 0 ? { fromRecord: true } : {}),
      ...((draft.editedAmountRoles?.length ?? 0) > 0 ? { edited: draft.editedAmountRoles } : {}),
      ...((draft.clearedAmountRoles?.length ?? 0) > 0 ? { cleared: draft.clearedAmountRoles } : {}),
    }
    : null;
  // What is held for the other types and periods stays, and what leaves now is held for its own.
  // Amounts that are all the price table's are not held over her partial record held for the same
  // type and period: the table gives them again, and her record is what a template that shows the
  // amount she has gives back with her period.
  const recordHeld = leaving !== null && hasPartialRecord(draft)
    && PRICE_AMOUNT_KEYS.every((role) => leaving.tableRoles.includes(role))
    ? draft.heldAmounts.find((entry) => !consumed.includes(entry) && entry.fromRecord && isSameBasis(entry.basis, leaving.basis))
    : undefined;
  const heldAfter = (): HeldAmounts[] => recordHeld
    ? draft.heldAmounts.filter((entry) => !consumed.includes(entry))
    : [
      ...draft.heldAmounts.filter((entry) => !consumed.includes(entry) && !(leaving && isSameBasis(entry.basis, leaving.basis))),
      ...(leaving ? [leaving] : []),
    ];
  if (returned) return withHeldReturned(draft, returned, heldAfter(), current.type);
  if (!leaving) return draft;
  const cleared = Object.fromEntries(Object.keys(amounts).map((key) => [key, ""]));
  return {
    ...draft,
    values: { ...draft.values, ...cleared },
    amountsFromTable: true,
    amountsBasis: null,
    amountsYear: null,
    tableAmountRoles: [],
    ownAmountRoles: [],
    editedAmountRoles: [],
    clearedAmountRoles: [],
    heldAmounts: heldAfter(),
  };
}

// What was held for a type and period is given back: only what was held for this period comes
// back; none of the other period's amounts stay. Every name the draft has for an amount takes what
// was held for it, also one typed on another template after they were held, so none is left blank
// and none keeps another's.
function withHeldReturned(
  draft: RecipientDraft,
  returned: HeldAmounts,
  held: HeldAmounts[],
  currentType: string,
): RecipientDraft {
  const cleared = Object.fromEntries(Object.keys(getAmountsOf(draft.values)).map((key) => [key, ""]));
  const restored: Record<string, string> = { ...draft.values, ...cleared, ...returned.amounts };
  const heldByRole = new Map<PriceRole, string>();
  Object.entries(returned.amounts).forEach(([key, value]) => {
    const role = getPriceRole(key);
    if (role && value.trim() && !heldByRole.has(role)) heldByRole.set(role, value);
  });
  Object.keys(restored).forEach((key) => {
    const role = getPriceRole(key);
    if (role && PRICE_AMOUNT_KEYS.includes(role)) restored[key] = heldByRole.get(role) ?? "";
  });
  return {
    ...draft,
    values: restored,
    amountsFromTable: returned.fromTable,
    amountsBasis: returned.basis.type === "" ? { ...returned.basis, type: getKnownType(currentType) } : returned.basis,
    amountsYear: returned.year,
    tableAmountRoles: returned.tableRoles,
    // What staff edited by hand after the price message took the table is theirs, not hers.
    ownAmountRoles: returned.fromRecord || returned.own || returned.prePrice
      ? PRICE_AMOUNT_KEYS.filter((role) => !returned.tableRoles.includes(role) && !(returned.edited ?? []).includes(role)
        && Object.entries(returned.amounts).some(([key, value]) => getPriceRole(key) === role && value.trim()))
      : [],
    editedAmountRoles: (returned.edited ?? []).filter((role) => !returned.tableRoles.includes(role)
      && Object.entries(returned.amounts).some(([key, value]) => getPriceRole(key) === role && value.trim())),
    clearedAmountRoles: (returned.cleared ?? []).filter((role) => !heldByRole.has(role)),
    heldAmounts: held,
  };
}

// A client's restored record that was just bound to its type (it was typed in full after the
// record's amounts were given back for the period alone): what staff held for that type and period
// stays for the roles the record has nothing for, the same as when both were there at the pick.
// The roles that are hers, and what was typed by hand since, are not replaced.
function withHeldForBound(draft: RecipientDraft, year: number): RecipientDraft {
  const basis = draft.amountsBasis;
  if (!basis || !isCompleteBasis(basis) || (draft.ownAmountRoles?.length ?? 0) === 0) return draft;
  const staffHeld = draft.heldAmounts
    .filter((original) => !original.fromRecord && isSameBasis(original.basis, basis))
    .map((original) => ({ original, entry: getHeldForYear(original, year) }))
    .find(({ entry }) => entry !== null);
  if (!staffHeld?.entry) return draft;
  const hers: HeldAmounts = {
    basis,
    year: draft.amountsYear,
    tableRoles: draft.tableAmountRoles,
    amounts: getAmountsOf(draft.values),
    fromTable: draft.amountsFromTable,
    fromRecord: true,
    ...((draft.editedAmountRoles?.length ?? 0) > 0 ? { edited: draft.editedAmountRoles } : {}),
    ...((draft.clearedAmountRoles?.length ?? 0) > 0 ? { cleared: draft.clearedAmountRoles } : {}),
  };
  const merged = mergeHeldAmounts(hers, staffHeld.entry);
  const sameAmounts = Object.keys(merged.amounts).length === Object.keys(hers.amounts).length
    && Object.entries(merged.amounts).every(([key, value]) => hers.amounts[key] === value);
  if (sameAmounts) return draft;
  return withHeldReturned(draft, merged, draft.heldAmounts.filter((entry) => entry !== staffHeld.original), basis.type);
}

// A period is typed as days or as weeks, and the other follows it.
function getPeriodUpdates(role: PriceRole, value: string): Partial<Record<PriceRole, string>> {
  const trimmed = value.trim();
  // Typing that is not yet whole days or weeks leaves the other open, not at its earlier value.
  if (role === "duration") return { weeks: WHOLE_NUMBER.test(trimmed) ? getWeeksOfDuration(trimmed) : "" };
  if (role === "weeks") return { duration: WHOLE_NUMBER.test(trimmed) ? String(Number(trimmed) * 5) : "" };
  return {};
}

interface PeriodBuffer {
  // The chip whose draft the box belongs to; null for the open draft.
  chipId: string | null;
  key: string;
  text: string;
}

// One change of a template field on a draft. `finished` is a period or weeks entry that is not
// being typed any more (its box was left); otherwise a period is still on its way (see
// withPeriodEdit).
function withVariableChange(
  draft: RecipientDraft,
  key: string,
  value: string,
  variables: readonly { key: string }[],
  year: number,
  finished = false,
): RecipientDraft {
  const values = { ...draft.values, [key]: value };
  const role = getPriceRole(key);
  if (!role) return { ...draft, values, text: null };
  setPriceRole(values, role, value, variables);
  Object.entries(getPeriodUpdates(role, value)).forEach(([followRole, followValue]) => {
    setPriceRole(values, followRole as PriceRole, followValue, variables);
  });
  if (!PRICE_AMOUNT_KEYS.includes(role)) {
    return withPeriodEdit(
      { ...draft, values, text: null },
      year,
      !finished && (role === "duration" || role === "weeks"),
    );
  }
  // Amounts typed by hand are for the type and period in effect when they were typed, so the
  // others, still those of an earlier type or period, go.
  const basis = getDraftPriceBasis({ ...draft, values });
  // Amounts typed for no type or period yet are for the one that is there now, not another.
  const typedBefore = draft.amountsBasis !== null && !isCompleteBasis(draft.amountsBasis)
    && isCompatibleBasis(draft.amountsBasis, basis);
  const staleBasis = draft.amountsBasis !== null && !isSameBasis(draft.amountsBasis, basis) && !typedBefore;
  if (draft.amountsBasis && staleBasis) {
    PRICE_AMOUNT_KEYS.filter((amountRole) => amountRole !== role)
      .forEach((amountRole) => setPriceRole(values, amountRole, "", variables));
  }
  // Amounts that were still for no type stay so while the type is only started: an edit of one is
  // not what binds them to "A" on its way to a type, the type does that once it is typed in full.
  const editedBasis: PriceBasis = typedBefore
    ? {
      type: draft.amountsBasis!.type || getKnownType(basis.type),
      duration: draft.amountsBasis!.duration || basis.duration,
    }
    : basis;
  // Each amount knows where it came from: the one edited is by hand now, the ones still from
  // the table are of its year, and with none left the year stands for nothing.
  const tableAmountRoles = draft.tableAmountRoles
    .filter((amountRole) => amountRole !== role && hasAmountOfRole(values, amountRole));
  // After the price message took the table for a record with only some of the amounts, an amount
  // edited by hand is staff's, also when the quote is held and given back: it is not hers, so the
  // table does not replace it.
  const editedAmountRoles = [
    ...(draft.editedAmountRoles ?? []).filter((amountRole) => amountRole !== role && hasAmountOfRole(values, amountRole)),
    ...(draft.tableAdopted && value.trim() ? [role] : []),
  ];
  // An amount emptied by hand stays empty, which is not the same as one never edited at this period.
  const clearedAmountRoles = [
    ...(staleBasis ? [] : draft.clearedAmountRoles ?? []).filter((amountRole) => amountRole !== role && !hasAmountOfRole(values, amountRole)),
    ...(draft.tableAdopted && !value.trim() ? [role] : []),
  ];
  return {
    ...draft,
    values,
    amountsFromTable: false,
    amountsBasis: editedBasis,
    periodPending: false,
    amountsYear: tableAmountRoles.length > 0 ? draft.amountsYear : null,
    tableAmountRoles,
    ...(draft.tableAdopted
      ? { ownAmountRoles: (draft.ownAmountRoles ?? []).filter((amountRole) => amountRole !== role) }
      : {}),
    editedAmountRoles,
    clearedAmountRoles,
    text: null,
  };
}

// What a focused period or weeks box held, applied to the draft it was typed for as one finished
// change. A box that ends where its draft already is changes nothing, so a hand edit of the text
// survives a visit to it.
function withPeriodBuffer(
  roster: { chips: RecipientChip[]; open: RecipientDraft },
  buffer: PeriodBuffer | null,
  variables: readonly { key: string }[],
  availableYears: number[],
) {
  if (!buffer) return roster;
  const commit = (draft: RecipientDraft) => (draft.values[buffer.key] ?? "") === buffer.text
    ? draft
    : withVariableChange(draft, buffer.key, buffer.text, variables, getDraftYear(draft, availableYears), true);
  if (buffer.chipId === null) {
    const open = commit(roster.open);
    return open === roster.open ? roster : { ...roster, open };
  }
  const chips = roster.chips.map((item) => {
    if (item.id !== buffer.chipId) return item;
    const draft = commit(item.draft);
    return draft === item.draft ? item : { ...item, draft };
  });
  return chips.every((item, index) => item === roster.chips[index]) ? roster : { ...roster, chips };
}

// What the price message prices by, from the draft's own type and period. A client picked on a
// template without those fields still has them on her record; the weeks follow the period; and
// amounts set for another type or period are not kept, so the table gives them.
function withPriceBasis(draft: RecipientDraft): RecipientDraft {
  const priced = getDraftPriceBasis(draft);
  const { type } = priced;
  // The price table holds days as plain numbers, so a period typed as 015 is the table's 15 here
  // and on the price message; what was typed on another template is left as typed.
  const duration = getCanonicalPeriod(priced.duration);
  const weeks = getWeeksOfDuration(duration);
  const next = { ...draft.values };
  if (type && next.type !== type) next.type = type;
  if (duration && next.duration !== duration) next.duration = duration;
  if ((next.weeks ?? "") !== weeks && (weeks || next.weeks)) next.weeks = weeks;
  // The names the template gave these fields hold what the price message now says, so none of
  // them is left with the period or type it had before.
  Object.keys(draft.values).forEach((key) => {
    const role = getPriceRole(key);
    if (role === "type" && type) next[key] = type;
    else if (role === "duration" && duration) next[key] = duration;
    else if (role === "weeks" && ((next[key] ?? "") !== weeks) && (weeks || next[key])) next[key] = weeks;
  });
  const basis = draft.amountsBasis;
  const stale = !draft.amountsFromTable && basis !== null && !isSameBasis(basis, { type, duration });
  const valuesChanged = Object.keys(next).some((key) => next[key] !== draft.values[key]);
  if (!valuesChanged && !stale) return draft;
  return {
    ...draft,
    values: next,
    amountsFromTable: draft.amountsFromTable || stale,
    amountsBasis: stale ? null : draft.amountsBasis,
    amountsYear: stale ? null : draft.amountsYear,
    tableAmountRoles: stale ? [] : draft.tableAmountRoles,
    ownAmountRoles: stale ? [] : draft.ownAmountRoles,
    editedAmountRoles: stale ? [] : draft.editedAmountRoles,
    clearedAmountRoles: stale ? [] : draft.clearedAmountRoles,
    text: valuesChanged || stale ? null : draft.text,
  };
}

// The price year follows the service start date, also when the price years answer late.
function getDraftYear(draft: RecipientDraft, availableYears: number[]) {
  return draft.chosenYear ?? (draft.client
    ? resolveVoucherLookupYear({
      startDate: normalizeIsoDate(draft.client.startDate),
      endDate: normalizeIsoDate(draft.client.endDate),
      availableYears,
    })
    : DEFAULT_PRICE_INFO_YEAR);
}

function isSameRoles(first: readonly PriceRole[], second: readonly PriceRole[]) {
  return first.length === second.length && first.every((role) => second.includes(role));
}

// A row's amounts are all three of one row or all empty, so a late table or a corrected year
// refills the ones it gave, and a pick of a client with only some amounts on record is priced from
// it. The amounts given back from a held record (see ownAmountRoles) are hers for the type and
// period in effect: they stay as they are, under every name the draft has for them, and the table
// gives only the ones still open.
function withTableAmounts(
  draft: RecipientDraft,
  rows: readonly { duration: string; fullPrice: string | null; grant: string | null; actualPrice: string | null }[],
  year: number,
): RecipientDraft {
  // Once the price message took the table for a record with only some of the amounts, a draft with
  // some amounts edited by hand for its period keeps them, and the table gives only the roles still
  // open in that period's row (and the ones of a year that is gone). An amount staff emptied stays
  // empty, however the draft is quoted (see clearedAmountRoles).
  // A quote given back from another period (amountsFromTable) that still holds such an edit or an
  // emptied amount is quoted the same way.
  const hasStaffEdit = (draft.editedAmountRoles?.length ?? 0) > 0 || (draft.clearedAmountRoles?.length ?? 0) > 0;
  const fillsOpen = (!draft.amountsFromTable || hasStaffEdit) && draft.tableAdopted === true && draft.amountsBasis !== null
    && isCompatibleBasis(draft.amountsBasis, getDraftPriceBasis(draft));
  if (!draft.amountsFromTable && !fillsOpen) return draft;
  const row = rows.find((voucher) => isSamePeriod(voucher.duration, draft.values.duration ?? ""));
  const table = {
    fullPrice: formatCurrencyVariable(row?.fullPrice),
    grant: formatCurrencyVariable(row?.grant),
    actualPrice: formatCurrencyVariable(row?.actualPrice),
  };
  const basis = getDraftPriceBasis(draft);
  const isHers = draft.amountsBasis !== null && isCompatibleBasis(draft.amountsBasis, basis);
  const amounts: Record<string, string> = {};
  const tableAmountRoles: PriceRole[] = [];
  PRICE_AMOUNT_KEYS.forEach((role) => {
    const own = isHers && [...(draft.ownAmountRoles ?? []), ...(draft.editedAmountRoles ?? [])].includes(role)
      && !draft.tableAmountRoles.includes(role)
      ? Object.entries(draft.values).find(([key, value]) => getPriceRole(key) === role && value.trim())?.[1] ?? ""
      : "";
    const present = Object.entries(draft.values).find(([key, value]) => getPriceRole(key) === role && value.trim())?.[1] ?? "";
    // Staff's: an emptied amount, and an amount present that the table did not give; one it gave
    // for this year stays as it is too, so a table fetched again does not rewrite the quote.
    const fromThisTable = present !== "" && draft.tableAmountRoles.includes(role) && draft.amountsYear === year;
    const kept = (present === "" && (draft.clearedAmountRoles ?? []).includes(role))
      || (fillsOpen && present !== "" && (!draft.tableAmountRoles.includes(role) || fromThisTable));
    amounts[role] = kept ? present : own || table[role as keyof typeof table];
    if ((kept && fromThisTable) || (!kept && !own && table[role as keyof typeof table])) tableAmountRoles.push(role);
  });
  const values: Record<string, string> = { ...draft.values, ...amounts };
  Object.keys(draft.values).forEach((key) => {
    const role = getPriceRole(key);
    if (role && PRICE_AMOUNT_KEYS.includes(role)) values[key] = amounts[role];
  });
  // The amounts are of this year's table only once they were actually priced from it.
  const amountsYear = tableAmountRoles.length > 0 ? year : null;
  if (Object.entries(values).every(([key, value]) => (draft.values[key] ?? "") === value)) {
    return draft.amountsYear === amountsYear && isSameRoles(draft.tableAmountRoles, tableAmountRoles)
      ? draft
      : { ...draft, amountsYear, tableAmountRoles };
  }
  // A hand edit of the text was made beside the earlier amounts.
  return { ...draft, values, amountsBasis: fillsOpen ? draft.amountsBasis : basis, amountsYear, tableAmountRoles, text: null };
}

// Whether the client's record holds only some of the three amounts: not a quote, so on the price
// message none of them is mixed with the table's or with what staff typed.
function hasPartialRecord(draft: RecipientDraft) {
  return draft.client !== null && isIncompleteStored(getStoredAmounts(draft.client).length);
}

// The price message quotes a client whose record holds only some of the amounts entirely from the
// price table, as for a pick: all three of its row, none of hers and none typed beforehand on
// another template. This happens when the price message first takes the draft, and again when
// amounts of her record are given back to it (see withHeldReturned); what staff edit after that is
// theirs. The record itself is not touched, so a template that shows the amount she has still
// gives it back with her period.
function withPartialRecordPriced(draft: RecipientDraft): RecipientDraft {
  if (!hasPartialRecord(draft)) return draft;
  const adopting = !draft.tableAdopted;
  if (!adopting && (draft.ownAmountRoles?.length ?? 0) === 0) return draft;
  // What staff edited by hand after the price message took the table stays; her stored amounts and
  // what was typed or held before it did are replaced by the table's.
  const kept = adopting || draft.amountsBasis === null
    ? []
    : (draft.editedAmountRoles ?? []).filter((role) => hasAmountOfRole(draft.values, role));
  const values = { ...draft.values };
  Object.keys(values).forEach((key) => {
    const role = getPriceRole(key);
    if (role && PRICE_AMOUNT_KEYS.includes(role) && !kept.includes(role)) values[key] = "";
  });
  const changed = Object.keys(values).some((key) => values[key] !== draft.values[key]);
  // What was held before the price message took the draft is not a quote of it: where it is given
  // back there, the table gives all three.
  const held = adopting
    ? draft.heldAmounts.map((entry) => entry.fromRecord || entry.prePrice ? entry : { ...entry, prePrice: true })
    : draft.heldAmounts;
  return {
    ...draft,
    values,
    amountsFromTable: true,
    // The period an emptied amount was emptied for stays with it, also when the table has no row
    // there yet: it is that period's alone, and another one is quoted from its own row.
    amountsBasis: kept.length > 0 || (!adopting && (draft.clearedAmountRoles?.length ?? 0) > 0)
      ? draft.amountsBasis
      : null,
    amountsYear: null,
    tableAmountRoles: [],
    ownAmountRoles: [],
    editedAmountRoles: kept,
    // What staff emptied stays emptied whichever other amounts were edited.
    clearedAmountRoles: draft.clearedAmountRoles,
    // Her record stays held for her period, to be given back where it is shown.
    heldAmounts: withClientRecordHeld(held, draft.client!, [], getKnownType(getDraftPriceBasis(draft).type)),
    tableAdopted: true,
    text: changed ? null : draft.text,
  };
}

function isBranchTemplateReady(
  query:
    | {
        branchId?: string | null;
        data?: { content?: string } | null;
        isError?: boolean;
        isFetching?: boolean;
        isLoading?: boolean;
        isSuccess?: boolean;
      }
    | undefined,
) {
  if (!query) return true;

  const hasCurrentBranch = query.branchId === undefined || Boolean(query.branchId);
  const hasResolvedTemplate = Boolean(query.data?.content);
  const statusIsSuccessful = query.isSuccess === undefined || query.isSuccess;

  return Boolean(
    hasCurrentBranch
    && hasResolvedTemplate
    && statusIsSuccessful
    && !query.isError
    && !query.isFetching
    && !query.isLoading,
  );
}

export default function NewMessagePage() {
  const searchParams = useSearchParams();
  const initialBody = searchParams.get("body") ?? "";
  const initialTemplateId = searchParams.get("template") ?? GREETING_TEMPLATE_ID;
  const initialClientId = parsePositiveIntQueryParam(searchParams.get("clientId"));
  const {
    data: allClients,
    isError: isClientsError,
    error: clientsError,
    refetch: refetchClients,
    isFetching: isClientsFetching,
  } = useAllClients();
  const clientsNormalizedError = clientsError
    ? normalizeApiError(clientsError, { operation: "read", locale: "ko-KR" })
    : null;
  const showClientsError = isClientsError && Boolean(clientsNormalizedError) && !clientsNormalizedError?.suppress;
  const initialClient = initialClientId === null
    ? null
    : allClients?.find((candidate) => candidate.id === initialClientId) ?? null;
  const routeSeedKey = `${initialBody}\u0000${initialTemplateId}\u0000${initialClientId ?? ""}`;

  return (
    <>
      {showClientsError ? (
        <div className="px-4 pt-4">
          <Alert
            variant="warning"
            role="status"
            aria-live="polite"
            data-component="mobile_messages_new_page_clients-read-error"
          >
            <AlertTitle>고객 목록을 새로 불러오지 못했어요</AlertTitle>
            <AlertDescription>
              <p>{clientsNormalizedError?.message}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => void refetchClients()}
                disabled={isClientsFetching}
              >
                다시 시도
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
      <NewMessageForm
        key={routeSeedKey}
        initialBody={initialBody}
        initialTemplateId={initialTemplateId}
        initialClient={initialClient}
      />
    </>
  );
}

function NewMessageForm({ initialBody, initialTemplateId, initialClient }: NewMessageFormProps) {
  const queryClient = useQueryClient();
  const initialClientPhone = normalizeKoreanPhoneDigits(initialClient?.phone);
  const initialRecipient: Omit<RecipientChip, "draft"> | null = initialClient && initialClientPhone
    ? {
        id: `client-${initialClient.id}`,
        clientId: initialClient.id,
        name: initialClient.name,
        phone: formatRecipientPhone(initialClientPhone),
        initial: getRecipientInitial(initialClient.name),
        tone: "primary",
      }
    : null;
  const [receiver, setReceiver] = useState("");
  // A problem found when a typed number is added with Enter. It belongs to the
  // text it was found for, so it shows in the receiver field's label-row slot
  // until the input changes.
  const [receiverEntry, setReceiverEntry] = useState<{ message: SlotMessage; receiver: string } | null>(
    initialClient && !initialClientPhone
      ? { message: { text: CLIENT_WITHOUT_PHONE_SLOT_COPY, tone: "err" }, receiver: "" }
      : null,
  );
  const receiverEntryError = receiverEntry && receiverEntry.receiver === receiver ? receiverEntry.message : null;
  const setReceiverEntryError = (message: SlotMessage) => setReceiverEntry({ message, receiver });
  // Entry problems are tied to the receiver text only, so a client picked from the
  // dropdown (which leaves that text alone) must clear them explicitly.
  const clearReceiverEntryError = () => setReceiverEntry(null);
  const [recipientNameInputValue, setRecipientNameInputValue] = useState("");
  const [roster, setRoster] = useState<{ chips: RecipientChip[]; open: RecipientDraft }>(() => {
    const draft: RecipientDraft = {
      ...EMPTY_DRAFT,
      values: initialClient ? { name: initialClient.name } : {},
      text: initialBody.trim() ? initialBody : null,
    };
    return initialRecipient
      ? {
        chips: [{ ...initialRecipient, draft: { ...draft, client: initialClient, amountsFromTable: true } }],
        open: EMPTY_DRAFT,
      }
      : { chips: [], open: draft };
  });
  const { chips: recipients, open: openDraft } = roster;
  const rosterRef = useRef(roster);
  rosterRef.current = roster;
  const [shownId, setShownId] = useState<string | null>(null);
  const shownChip = recipients.find((item) => item.id === shownId) ?? recipients[recipients.length - 1] ?? null;
  const shownDraft = shownChip?.draft ?? openDraft;
  const shownValues = shownDraft.values;
  // The number chip the name box is naming, with the hand edit it had before. `left` is set
  // once another field was used, so the box's next typing is for someone else.
  const namingRef = useRef<{ chipId: string; text: string | null; left: boolean } | null>(null);
  const nameRowRef = useRef<HTMLDivElement>(null);
  // The free-form text, one for everyone.
  const [customText, setCustomText] = useState<string | null>(initialBody.trim() ? initialBody : null);

  const updateDraft = (chipId: string | null, change: (draft: RecipientDraft) => RecipientDraft) => {
    setRoster((current) => (chipId === null
      ? { ...current, open: change(current.open) }
      : {
        ...current,
        chips: current.chips.map((item) => (item.id === chipId ? { ...item, draft: change(item.draft) } : item)),
      }));
  };
  const updateShownDraft = (change: (draft: RecipientDraft) => RecipientDraft) => {
    updateDraft(shownChip?.id ?? null, change);
  };
  // What a focused period or weeks box holds. The ref is what handlers read at once; the state is
  // what the box shows.
  const [periodBuffer, setPeriodBufferState] = useState<PeriodBuffer | null>(null);
  const periodBufferRef = useRef<PeriodBuffer | null>(null);
  const setPeriodBuffer = (next: PeriodBuffer | null) => {
    periodBufferRef.current = next;
    setPeriodBufferState(next);
  };
  // Whether a focused period or weeks box holds what its draft does not: the screen shows a quote
  // that is not yet the one the draft says, until the box is left.
  const isPeriodBufferDirty = () => {
    const buffer = periodBufferRef.current;
    if (!buffer) return false;
    const draft = buffer.chipId === null
      ? roster.open
      : roster.chips.find((item) => item.id === buffer.chipId)?.draft;
    return !draft || (draft.values[buffer.key] ?? "") !== buffer.text;
  };
  const periodDirtyRef = useRef(isPeriodBufferDirty);
  periodDirtyRef.current = isPeriodBufferDirty;
  // Whether a period or weeks box is still being typed in, until the screen has been rendered
  // with what leaving it did: the buffer taken and the draft it went into are one render.
  const renderedPeriodBufferRef = useRef<PeriodBuffer | null>(null);
  renderedPeriodBufferRef.current = periodBuffer;
  const isPeriodOpenRef = useRef<() => boolean>(() => false);
  isPeriodOpenRef.current = () => periodBufferRef.current !== null || renderedPeriodBufferRef.current !== null;
  const takePeriodBuffer = () => {
    const taken = periodBufferRef.current;
    if (taken) setPeriodBuffer(null);
    return taken;
  };
  // What the box held goes into its draft (the one change, as if typed and left).
  const commitPeriodBuffer = () => {
    const taken = takePeriodBuffer();
    if (!taken) return;
    setRoster((current) => withPeriodBuffer(current, taken, selectedTemplateVariables, voucherYears ?? []));
  };
  // A period that was being typed is finished: what was typed for no period yet is for it, and
  // what was for another is taken off. At its blur and at every move to something else (a pick,
  // a template, another chip, the send), so none of them works from a half-typed period.
  const settleDraftPeriod = (draft: RecipientDraft) =>
    draft.periodPending ? withPeriodEdit(draft, getDraftYear(draft, voucherYears ?? [])) : draft;
  const settleRoster = (current: { chips: RecipientChip[]; open: RecipientDraft }, taken: PeriodBuffer | null) => {
    const entered = withPeriodBuffer(current, taken, selectedTemplateVariables, voucherYears ?? []);
    const open = settleDraftPeriod(entered.open);
    const settled = entered.chips.map((item) => {
      const draft = settleDraftPeriod(item.draft);
      return draft === item.draft ? item : { ...item, draft };
    });
    return open === entered.open && settled.every((item, index) => item === entered.chips[index])
      ? entered
      : { chips: settled, open };
  };
  // Returns the roster as it is after, for a handler that works from the one it was rendered with.
  const hasPendingPeriod = openDraft.periodPending || recipients.some((item) => item.draft.periodPending);
  const resubmittingRef = useRef(false);
  const settleAllPeriods = () => {
    const taken = takePeriodBuffer();
    setRoster((current) => settleRoster(current, taken));
    return settleRoster(roster, taken);
  };
  // The chip has taken the name, so the box is free for the next recipient.
  const commitNaming = () => {
    if (!namingRef.current) return;
    namingRef.current = null;
    setRecipientNameInputValue("");
  };
  // Letters that were typed to search for a client are not the number chip's name.
  const revertNaming = () => {
    const naming = namingRef.current;
    // Once another field was used the name is the chip's; only letters still being typed go.
    if (!naming || naming.left) return;
    namingRef.current = null;
    updateDraft(naming.chipId, (draft) => ({
      ...draft,
      values: { ...draft.values, name: "" },
      text: draft.text ?? naming.text,
    }));
  };
  // Letters left in the box would read as the name of a shown number that has none.
  const emptyBoxBeside = (chip: RecipientChip | undefined) => {
    if (chip && !chip.draft.values.name?.trim()) setRecipientNameInputValue("");
  };
  const chooseChip = (chipId: string) => {
    if (chipId === shownChip?.id) return;
    settleAllPeriods();
    commitNaming();
    emptyBoxBeside(recipients.find((item) => item.id === chipId));
    setShownId(chipId);
  };
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // True once a send was attempted while something still stopped it; reveals each field's problem in its slot.
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [sendError, setSendError] = useState<NormalizedApiError | null>(null);
  const [sendRetryFingerprint, setSendRetryFingerprint] = useState<string | null>(null);
  const [batchReplayFingerprint, setBatchReplayFingerprint] = useState<string | null>(null);
  const [sendOutcomeLocked, setSendOutcomeLocked] = useState(false);

  const seededClientIdsRef = useRef<Set<number>>(new Set());
  // The client from the link is quoted like a pick, from the template and price lists as they are
  // when she arrives; the latest render fills this in.
  const linkedDraftRef = useRef<((base: RecipientDraft, client: Client) => RecipientDraft) | null>(null);
  // Whether the chip the page started with, for a client that was already there, still has her
  // record to take.
  const startChipAdoptsRef = useRef(Boolean(initialRecipient));
  const { data: authUser } = useGetAuthUser();
  const branchId = authUser?.branchId ?? null;
  const inFlightRef = useRef(false);
  const [isDuplicateChecking, setIsDuplicateChecking] = useState(false);
  const [duplicateConfirmation, setDuplicateConfirmation] = useState<{
    submission: SmsSubmission;
    checks: Array<{ key: string; check: MessageDeliverySmsDuplicateCheckResponse }>;
  } | null>(null);
  const [shownDuplicateDescription, setShownDuplicateDescription] = useState(describeDuplicateConfirmation);
  const submissionRef = useRef<SmsSubmission | null>(null);
  const recipientRequestKeys = useRef(new Map<string, { signature: string; key: string }>());
  useEffect(() => {
    if (!initialClient) return;
    if (seededClientIdsRef.current.has(initialClient.id)) return;
    seededClientIdsRef.current.add(initialClient.id);

    const phone = normalizeKoreanPhoneDigits(initialClient.phone);
    if (phone) {
      const chip: Omit<RecipientChip, "draft"> = {
        id: `client-${initialClient.id}`,
        clientId: initialClient.id,
        name: initialClient.name,
        phone: formatRecipientPhone(phone),
        initial: getRecipientInitial(initialClient.name),
        tone: "primary",
      };
      queueMicrotask(() => {
        // The first chip takes over the open draft, and a period or weeks box being typed in
        // belongs to that draft: it goes on to the chip, to be settled when the box is left.
        const typed = periodBufferRef.current;
        if (typed?.chipId === null && rosterRef.current.chips.length === 0) {
          setPeriodBuffer({ ...typed, chipId: chip.id });
        }
        const adoptsStartChip = startChipAdoptsRef.current;
        startChipAdoptsRef.current = false;
        setRoster((current) => {
          const existing = current.chips.find((item) => item.clientId === initialClient.id);
          if (existing) {
            // The chip the page started with takes her record once, before anything was done to it.
            if (!adoptsStartChip || existing.id !== chip.id) return current;
            const draft = linkedDraftRef.current!(existing.draft, initialClient);
            return { ...current, chips: current.chips.map((item) => (item === existing ? { ...item, draft } : item)) };
          }
          const isFirst = current.chips.length === 0;
          const base = isFirst ? current.open : EMPTY_DRAFT;
          const draft = linkedDraftRef.current!(base, initialClient);
          return { chips: [{ ...chip, draft }, ...current.chips], open: isFirst ? EMPTY_DRAFT : current.open };
        });
      });
    } else {
      queueMicrotask(() => {
        setReceiverEntry((prev) => prev ?? {
          message: { text: CLIENT_WITHOUT_PHONE_SLOT_COPY, tone: "err" },
          receiver: "",
        });
        setRoster((current) => ({
          ...current,
          open: {
            ...linkedDraftRef.current!(current.open, initialClient),
            values: {
              ...current.open.values,
              name: current.open.values.name || initialClient.name,
            },
          },
        }));
      });
    }
  }, [initialClient]);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(initialTemplateId);
  const [receiptLinkPreparation, setReceiptLinkPreparation] = useState<ReceiptLinkPreparation | null>(null);
  const [isReceiptLinkPreparing, setIsReceiptLinkPreparing] = useState(false);
  const [receiptLinkPreparationError, setReceiptLinkPreparationError] = useState<string | null>(null);
  // Counts service-end picks: the same mother picked again has her link prepared again.
  const [receiptLinkPick, setReceiptLinkPick] = useState(0);
  const ignoreNextPriceInfoSelectChangeRef = useRef(false);

  const {
    isLoading: isSenderApprovalLoading,
    needsSenderApproval,
  } = useMessagesPermissionGuard();

  const greetingTemplateQuery = useSystemTemplate(GREETING_TEMPLATE_ID);
  const infoTemplateQuery = useSystemTemplate(INFO_TEMPLATE_ID);
  const priceInfoTemplateQuery = useSystemTemplate(PRICE_INFO_TEMPLATE_ID);
  const reminderTemplateQuery = useSystemTemplate(REMINDER_TEMPLATE_ID);
  const serviceInfoTemplateQuery = useSystemTemplate(SERVICE_INFO_TEMPLATE_ID);
  const surveyTemplateQuery = useSystemTemplate(SURVEY_TEMPLATE_ID);
  const thanksTemplateQuery = useSystemTemplate(THANKS_TEMPLATE_ID);
  const contractReminderTemplateQuery = useSystemTemplate(CONTRACT_REMINDER_TEMPLATE_ID);
  const systemTemplatesQuery = useSystemTemplates();
  const greetingSystemTemplate = greetingTemplateQuery.data;
  const infoSystemTemplate = infoTemplateQuery.data;
  const priceInfoSystemTemplate = priceInfoTemplateQuery.data;
  const reminderSystemTemplate = reminderTemplateQuery.data;
  const serviceInfoSystemTemplate = serviceInfoTemplateQuery.data;
  const surveySystemTemplate = surveyTemplateQuery.data;
  const thanksSystemTemplate = thanksTemplateQuery.data;
  const contractReminderSystemTemplate = contractReminderTemplateQuery.data;
  const serviceEndNoticeSystemTemplate = systemTemplatesQuery.data?.find(
    (template) => template.templateKey === SERVICE_END_NOTICE_TEMPLATE_ID,
  );
  const {
    data: userTemplates,
    isError: isUserTemplatesError,
    error: userTemplatesError,
    refetch: refetchUserTemplates,
    isFetching: isUserTemplatesFetching,
  } = useMessageTemplates();
  const userTemplatesNormalizedError = userTemplatesError
    ? normalizeApiError(userTemplatesError, { operation: "read", locale: "ko-KR" })
    : null;
  const showUserTemplatesError = isUserTemplatesError && Boolean(userTemplatesNormalizedError) && !userTemplatesNormalizedError?.suppress;

  const { data: bankAccountInfos = [], isLoading: isBankAccountInfosLoading } = useBankAccountInfos();
  const { data: voucherYears } = useVoucherYears();
  const isPriceInfoChosen = selectedTemplateId === PRICE_INFO_TEMPLATE_ID;
  const getPriceTable = (draft: RecipientDraft) => ({
    type: isPriceInfoChosen ? withPriceBasis(draft).values.type ?? "" : "",
    year: getDraftYear(draft, voucherYears ?? []),
  });
  // The shown recipient's table first, for the duration select; every other recipient's too.
  const priceTables = [shownDraft, ...recipients.map((item) => item.draft)]
    .map(getPriceTable)
    .filter((table, index, all) =>
      all.findIndex((other) => other.type === table.type && other.year === table.year) === index);
  const priceTableQueries = useVoucherPriceTables(priceTables);
  const getPriceTableQuery = (draft: RecipientDraft) => {
    const { type, year } = getPriceTable(draft);
    return priceTableQueries[priceTables.findIndex((table) => table.type === type && table.year === year)];
  };
  const priceInfoVoucherYear = getPriceTable(shownDraft).year;
  const voucherPriceInfos = priceTableQueries[0]?.data ?? [];
  const isVoucherPriceInfosLoading = priceTableQueries[0]?.isLoading ?? false;
  if (isPriceInfoChosen) {
    const fill = (draft: RecipientDraft) => {
      const priced = withPriceBasis(withPartialRecordPriced(draft));
      return withTableAmounts(priced, getPriceTableQuery(priced)?.data ?? [], getDraftYear(priced, voucherYears ?? []));
    };
    // With chips the open draft holds no amounts and stays as it is.
    const open = recipients.length === 0 ? fill(openDraft) : openDraft;
    const chips = recipients.map((item) => {
      const draft = fill(item.draft);
      return draft === item.draft ? item : { ...item, draft };
    });
    if (open !== openDraft || chips.some((item, index) => item !== recipients[index])) {
      setRoster({ chips, open });
    }
  }

  const templateOptions = useMemo<TemplateOption[]>(() => {
    const greetingVariables = normalizeTemplateVariables(
      greetingSystemTemplate?.requiredVariables,
      greetingSystemTemplate?.customVariables,
      greetingSystemTemplate?.content,
    );
    const greetingOption: TemplateOption = {
      id: GREETING_TEMPLATE_ID,
      name: greetingSystemTemplate?.name ?? "인사 메시지",
      render: (values) => greetingSystemTemplate?.content
        ? renderTemplateWithValues(greetingSystemTemplate.content, greetingVariables, values, GREETING_TEMPLATE_ID)
        : greetingMsgTemplate(),
      variables: greetingVariables,
    };
    const serviceInfoVariables = serviceInfoSystemTemplate
      ? getFallbackVariables(
        serviceInfoSystemTemplate.requiredVariables,
        serviceInfoSystemTemplate.customVariables,
        serviceInfoSystemTemplate.content,
        NAME_FALLBACK_VARIABLES,
      )
      : getServiceInfoFallbackVariables();
    const serviceInfoOption: TemplateOption = {
      id: SERVICE_INFO_TEMPLATE_ID,
      name: serviceInfoSystemTemplate?.name ?? "서비스 안내",
      render: (values) => serviceInfoSystemTemplate?.content
        ? renderTemplateWithValues(
          serviceInfoSystemTemplate.content,
          serviceInfoVariables,
          values,
          SERVICE_INFO_TEMPLATE_ID,
        )
        : serviceInfoMsgTemplate({ name: values.name?.trim() ?? "" }),
      variables: serviceInfoVariables,
    };
    const infoVariables = normalizeTemplateVariables(
      infoSystemTemplate?.requiredVariables,
      infoSystemTemplate?.customVariables,
      infoSystemTemplate?.content,
    );
    const infoOption: TemplateOption = {
      id: INFO_TEMPLATE_ID,
      name: infoSystemTemplate?.name ?? "정보 수집",
      render: (values) => infoSystemTemplate?.content
        ? renderTemplateWithValues(infoSystemTemplate.content, infoVariables, values, INFO_TEMPLATE_ID)
        : infoMsgTemplate(),
      variables: infoVariables,
    };
    const priceInfoVariables = priceInfoSystemTemplate
      ? getFallbackVariables(
        priceInfoSystemTemplate.requiredVariables,
        priceInfoSystemTemplate.customVariables,
        priceInfoSystemTemplate.content,
        PRICE_INFO_FALLBACK_VARIABLES,
      )
      : PRICE_INFO_FALLBACK_VARIABLES;
    const priceInfoOption: TemplateOption = {
      id: PRICE_INFO_TEMPLATE_ID,
      name: priceInfoSystemTemplate?.name ?? "금액 및 계좌번호",
      render: (values) => priceInfoSystemTemplate?.content
        ? renderTemplateWithValues(
          priceInfoSystemTemplate.content,
          priceInfoVariables,
          values,
          PRICE_INFO_TEMPLATE_ID,
        )
        : getPriceInfoFallbackBody(priceInfoVariables, values),
      variables: priceInfoVariables,
    };
    const reminderVariables = reminderSystemTemplate
      ? getFallbackVariables(
        reminderSystemTemplate.requiredVariables,
        reminderSystemTemplate.customVariables,
        reminderSystemTemplate.content,
        NAME_FALLBACK_VARIABLES,
      )
      : NAME_FALLBACK_VARIABLES;
    const reminderOption: TemplateOption = {
      id: REMINDER_TEMPLATE_ID,
      name: reminderSystemTemplate?.name ?? "상담 후 리마인더",
      render: (values) => reminderSystemTemplate?.content
        ? renderTemplateWithValues(
          reminderSystemTemplate.content,
          reminderVariables,
          values,
          REMINDER_TEMPLATE_ID,
        )
        : reminderMsgTemplate({ name: values.name?.trim() ?? "" }),
      variables: reminderVariables,
    };
    const thanksVariables = thanksSystemTemplate
      ? getFallbackVariables(
        thanksSystemTemplate.requiredVariables,
        thanksSystemTemplate.customVariables,
        thanksSystemTemplate.content,
        NAME_FALLBACK_VARIABLES,
      )
      : NAME_FALLBACK_VARIABLES;
    const thanksOption: TemplateOption = {
      id: THANKS_TEMPLATE_ID,
      name: thanksSystemTemplate?.name ?? "예약 완료",
      render: (values) => thanksSystemTemplate?.content
        ? renderTemplateWithValues(
          thanksSystemTemplate.content,
          thanksVariables,
          values,
          THANKS_TEMPLATE_ID,
        )
        : thanksMsgTemplate({ name: values.name?.trim() ?? "" }),
      variables: thanksVariables,
    };
    const contractReminderVariables = contractReminderSystemTemplate
      ? getFallbackVariables(
        contractReminderSystemTemplate.requiredVariables,
        contractReminderSystemTemplate.customVariables,
        contractReminderSystemTemplate.content,
        NAME_FALLBACK_VARIABLES,
      )
      : NAME_FALLBACK_VARIABLES;
    const contractReminderOption: TemplateOption = {
      id: CONTRACT_REMINDER_TEMPLATE_ID,
      name: contractReminderSystemTemplate?.name ?? "계약서 작성 요청",
      render: (values) => contractReminderSystemTemplate?.content
        ? renderTemplateWithValues(
          contractReminderSystemTemplate.content,
          contractReminderVariables,
          values,
          CONTRACT_REMINDER_TEMPLATE_ID,
        )
        : contractReminderMsgTemplate({ name: values.name?.trim() ?? "" }),
      variables: contractReminderVariables,
    };
    const surveyVariables = surveySystemTemplate
      ? getFallbackVariables(
        surveySystemTemplate.requiredVariables,
        surveySystemTemplate.customVariables,
        surveySystemTemplate.content,
        NAME_FALLBACK_VARIABLES,
      )
      : NAME_FALLBACK_VARIABLES;
    const surveyOption: TemplateOption = {
      id: SURVEY_TEMPLATE_ID,
      name: surveySystemTemplate?.name ?? "모니터링 설문",
      render: (values) => surveySystemTemplate?.content
        ? renderTemplateWithValues(
          surveySystemTemplate.content,
          surveyVariables,
          values,
          SURVEY_TEMPLATE_ID,
        )
        : surveyMsgTemplate({ name: values.name?.trim() ?? "" }),
      variables: surveyVariables,
    };
    const serviceEndNoticeOption: TemplateOption | null = serviceEndNoticeSystemTemplate
      ? {
          id: SERVICE_END_NOTICE_TEMPLATE_ID,
          name: serviceEndNoticeSystemTemplate.name,
          render: (values) => renderTemplateWithValues(
            serviceEndNoticeSystemTemplate.content,
            normalizeTemplateVariables(
              serviceEndNoticeSystemTemplate.requiredVariables,
              serviceEndNoticeSystemTemplate.customVariables,
              serviceEndNoticeSystemTemplate.content,
            ),
            values,
            SERVICE_END_NOTICE_TEMPLATE_ID,
          ),
          variables: normalizeTemplateVariables(
            serviceEndNoticeSystemTemplate.requiredVariables,
            serviceEndNoticeSystemTemplate.customVariables,
            serviceEndNoticeSystemTemplate.content,
          ),
        }
      : null;
    const userOptions = (userTemplates ?? []).map((template) => ({

      id: `user:${template.id}`,
      templateRef: { kind: "branch" as const, id: template.id },
      name: template.name,
      render: (values: Record<string, string>) => renderTemplateWithValues(
        template.content,
        normalizeTemplateVariables([], [], template.content),
        values,
        template.id,
      ),
      variables: normalizeTemplateVariables([], [], template.content),
    }));

    const supportedOptions = [
      greetingOption,
      serviceInfoOption,
      priceInfoOption,
      reminderOption,
      thanksOption,
      infoOption,
      contractReminderOption,
      ...(serviceEndNoticeOption ? [serviceEndNoticeOption] : []),
      surveyOption,
    ];
    const byKey = new Map(supportedOptions.map((option) => [option.id, option]));
    // Only successful server rows define the selector's membership, names and order.
    // The established form options remain available internally for deep links
    // while their individual branch queries enforce readiness.
    const serverOptions = (systemTemplatesQuery.data ?? []).map((template) => {
      const supported = byKey.get(template.templateKey);
      return {
        ...(supported ?? { id: template.templateKey, render: () => template.content, variables: [], disabled: true }),
        name: template.name,
        templateRef: { kind: "system" as const, key: template.templateKey },
        group: template.group,
        groupLabel: template.groupLabel,
      };
    });
    return [
      ...serverOptions,
      ...supportedOptions.filter((option) => !serverOptions.some((server) => server.id === option.id)).map(option => ({
        ...option, templateRef: { kind: "system" as const, key: option.id as SystemTemplateKey },
      })),
      ...userOptions,
      CUSTOM_TEMPLATE_OPTION,
    ];
  }, [
    greetingSystemTemplate,
    systemTemplatesQuery.data,
    infoSystemTemplate,
    priceInfoSystemTemplate,
    reminderSystemTemplate,
    serviceInfoSystemTemplate,
    serviceEndNoticeSystemTemplate,
    contractReminderSystemTemplate,
    surveySystemTemplate,
    thanksSystemTemplate,
    userTemplates,
  ]);
  const templateSelectorSections = useMemo(() => {
    const serverKeys = new Set(systemTemplatesQuery.data?.map((template) => template.templateKey));
    const userKeys = new Set(userTemplates?.map((template) => `user:${template.id}`));
    return templateOptions
      .filter((option) => serverKeys.has(option.id as SystemTemplateKey) || userKeys.has(option.id) || option.id === CUSTOM_TEMPLATE_ID)
      .reduce<{ id: string; label?: string; options: TemplateOption[] }[]>((sections, option) => {
        const id = option.group && option.groupLabel ? option.group : "ungrouped";
        const last = sections.at(-1);
        if (last?.id === id) last.options.push(option);
        else sections.push({ id, label: option.groupLabel, options: [option] });
        return sections;
      }, []);
  }, [systemTemplatesQuery.data, templateOptions, userTemplates]);
  const selectedTemplate = useMemo(
    () => templateOptions.find((template) => template.id === selectedTemplateId)
      ?? templateOptions.find(template => template.templateRef?.kind === "branch" && template.templateRef.id === selectedTemplateId)
      ?? CUSTOM_TEMPLATE_OPTION,
    [selectedTemplateId, templateOptions],
  );
  const selectedSystemTemplateQuery = {
    [GREETING_TEMPLATE_ID]: greetingTemplateQuery,
    [INFO_TEMPLATE_ID]: infoTemplateQuery,
    [PRICE_INFO_TEMPLATE_ID]: priceInfoTemplateQuery,
    [REMINDER_TEMPLATE_ID]: reminderTemplateQuery,
    [SERVICE_INFO_TEMPLATE_ID]: serviceInfoTemplateQuery,
    [SURVEY_TEMPLATE_ID]: surveyTemplateQuery,
    [THANKS_TEMPLATE_ID]: thanksTemplateQuery,
    [CONTRACT_REMINDER_TEMPLATE_ID]: contractReminderTemplateQuery,
    [SERVICE_END_NOTICE_TEMPLATE_ID]: {
      ...systemTemplatesQuery,
      data: serviceEndNoticeSystemTemplate,
    },
  }[selectedTemplateId];
  const isUnsupportedTemplate = selectedTemplateId !== CUSTOM_TEMPLATE_ID && (
    (!selectedSystemTemplateQuery && selectedTemplate === CUSTOM_TEMPLATE_OPTION) || Boolean(selectedTemplate.disabled)
  );
  const templateReadinessError = isUnsupportedTemplate
    ? "이 템플릿은 직접 발송할 수 없습니다."
    : selectedSystemTemplateQuery && !isBranchTemplateReady(selectedSystemTemplateQuery)
      ? BRANCH_TEMPLATE_READINESS_MESSAGE
      : null;
  const selectedTemplateVariables = selectedTemplate.variables;
  linkedDraftRef.current = (base, client) => getLinkedClientDraft(
    base,
    client,
    selectedTemplateVariables,
    selectedTemplate.id === PRICE_INFO_TEMPLATE_ID,
    bankAccountInfos,
    voucherYears ?? [],
  );
  const recipientNameVariable = selectedTemplateVariables.find((variable) => variable.key === "name");
  // A template switched to has fields the drafts were not made with; they take what the drafts
  // already say under another alias (the notice has its own fields and keeps them).
  if (selectedTemplateId !== SERVICE_END_NOTICE_TEMPLATE_ID) {
    const sync = (draft: RecipientDraft) => withTemplateValues(draft, selectedTemplateVariables);
    const open = recipients.length === 0 ? sync(openDraft) : openDraft;
    const chips = recipients.map((item) => {
      const draft = sync(item.draft);
      return draft === item.draft ? item : { ...item, draft };
    });
    if (open !== openDraft || chips.some((item, index) => item !== recipients[index])) {
      setRoster({ chips, open });
    }
  }
  // Delivery is derived from the shared system-template contract. In
  // particular, SERVICE_END_NOTICE can never fall through to generic SMS if
  // its UI option is renamed or another system-template key is introduced.
  const selectedTemplateDeliveryMode = resolveSelectedTemplateDeliveryMode(selectedTemplateId);
  const isServiceEndNoticeSelected = selectedTemplateDeliveryMode === "receipt-link";
  const locale = useLocale();
  // Only the plain phone input is checked as a phone while typing; the client
  // search box also takes names, so it reports problems only when Enter adds a number.
  const isReceiverPhoneInput = Boolean(recipientNameVariable) && !isServiceEndNoticeSelected;
  const receiverMessages = useFieldMessages<"receiver">({
    values: { receiver },
    // A list ("010-…,010-…") or country-code number is checked by Enter, not as one local number.
    specs: isReceiverPhoneInput && !/[,+]/.test(receiver) ? { receiver: RECEIVER_SPEC } : {},
    locale,
  });
  const renderedTemplateVariables = useMemo(() => {
    if (selectedTemplate.id === SERVICE_END_NOTICE_TEMPLATE_ID) {
      return selectedTemplateVariables.filter(
        (variable) => !["name", "clientName", "phone", "receiptUrl"].includes(variable.key),
      );
    }

    if (selectedTemplate.id !== PRICE_INFO_TEMPLATE_ID) {
      return selectedTemplateVariables.filter((variable) => variable.key !== "name");
    }

    return selectedTemplateVariables.filter(
      (variable) => variable.key !== "name" && !PRICE_INFO_SELECT_CONTROLLED_KEYS.has(variable.key),
    );
  }, [selectedTemplate.id, selectedTemplateVariables]);
  // A template's variables make one text per recipient; the free-form text is one for everyone.
  const isPerRecipient = Boolean(selectedTemplate.templateRef);
  const getText = (draft: RecipientDraft) =>
    (isPerRecipient ? draft.text : customText) ?? selectedTemplate.render(draft.values);
  const body = getText(shownDraft);
  // The server takes a client's id only with their stored number, which is what their chip carries.
  const onlyRecipient = recipients.length === 1 ? recipients[0]! : null;
  const payloadClientId = onlyRecipient?.clientId ?? null;
  const payloadRecipientName = onlyRecipient ? getChipName(onlyRecipient) : "";

  const receiverPayload = useMemo(() => {
    return recipients.map((recipient) => recipient.phone).join(",");
  }, [recipients]);
  const recipientCount = recipients.length;
  const serviceEndRecipient = isServiceEndNoticeSelected && recipients.length === 1
    ? recipients[0] ?? null
    : null;
  const serviceEndClientId = serviceEndRecipient?.clientId ?? null;
  const serviceEndRecipientPhone = normalizeKoreanPhoneDigits(serviceEndRecipient?.phone);
  const serviceEndSelectionKey = serviceEndClientId !== null && serviceEndRecipientPhone
    ? `${serviceEndClientId}:${serviceEndRecipientPhone}`
    : null;

  useEffect(() => {
    if (
      !isServiceEndNoticeSelected
      || templateReadinessError
      || serviceEndSelectionKey === null
      || serviceEndClientId === null
    ) {
      return;
    }

    let cancelled = false;
    const selectedClientId = serviceEndClientId;
    const selectedRecipientPhone = serviceEndRecipientPhone;
    queueMicrotask(() => {
      if (cancelled) return;
      setReceiptLinkPreparation(null);
      setReceiptLinkPreparationError(null);
      setIsReceiptLinkPreparing(true);
    });

    void api.post<ReceiptLinkPreparation>("/receipt-links/prepare", { clientId: selectedClientId })
      .then(({ data }) => {
        const recipientPhone = normalizeKoreanPhoneDigits(data.recipientPhone);
        if (
          cancelled
          || data.clientId !== selectedClientId
          || !data.clientName.trim()
          || !recipientPhone
          || recipientPhone !== selectedRecipientPhone
          || !data.documentId
          || !data.receiptUrl
        ) {
          if (!cancelled) {
            throw new Error("영수증 링크 준비 정보가 선택한 산모와 일치하지 않습니다.");
          }
          return;
        }

        setReceiptLinkPreparation({ ...data, recipientPhone });
        setRoster((current) => ({
          ...current,
          chips: current.chips.map((item) => ({
            ...item,
            name: data.clientName,
            phone: formatRecipientPhone(recipientPhone),
            initial: getRecipientInitial(data.clientName),
            draft: {
              ...item.draft,
              values: {
                ...item.draft.values,
                name: data.clientName,
                clientName: data.clientName,
                phone: recipientPhone,
                receiptUrl: data.receiptUrl,
              },
              text: null,
            },
          })),
        }));
      })
      .catch((error) => {
        if (!cancelled) {
          setReceiptLinkPreparationError(describeReceiptLinkError(error));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsReceiptLinkPreparing(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    isServiceEndNoticeSelected,
    receiptLinkPick,
    serviceEndClientId,
    serviceEndRecipientPhone,
    serviceEndSelectionKey,
    templateReadinessError,
  ]);

  const getRequest = (receiverNumbers: string, text: string): SendMessageDeliverySmsRequest => {
    const message = text.trim();
    return {
      receiver: receiverNumbers,
      message,
      triggerType: "immediate",
      msgType: "AUTO",
      ...(shouldSendAsLms(message) ? { title: getLmsTitle(selectedTemplate) } : {}),
    };
  };
  const sendPayloads: SendMessageDeliverySmsRequest[] = selectedTemplate.templateRef
    ? recipients.map((recipient) => {
      const name = getChipName(recipient).trim();
      return {
        ...getRequest(recipient.phone, getText(recipient.draft)),
        templateRef: selectedTemplate.templateRef,
        ...(recipient.clientId !== null ? { clientId: recipient.clientId } : {}),
        ...(name ? { recipientName: name } : {}),
      };
    })
    : [{
      ...getRequest(receiverPayload, body),
      ...(payloadClientId !== null ? { clientId: payloadClientId } : {}),
      ...(payloadRecipientName.trim() ? { recipientName: payloadRecipientName.trim() } : {}),
    }];
  const sendPayloadFingerprint = stablePayloadFingerprint({
    requests: sendPayloads, branchId, authUserId: authUser?.id, templateId: selectedTemplateId,
  });

  // The price year in effect for every recipient's amounts, where the template has any: a send
  // is for the year it was captured in, which the request body alone does not say.
  const effectiveYearKey = isPerRecipient && (selectedTemplate.id === PRICE_INFO_TEMPLATE_ID || selectedTemplateVariables.some((variable) => isAmountKey(variable.key)))
    ? JSON.stringify(recipients.map((recipient) => [recipient.id, getDraftYear(recipient.draft, voucherYears ?? [])]))
    : "";
  const currentDraftRef = useRef(sendPayloadFingerprint);
  currentDraftRef.current = sendPayloadFingerprint;
  const currentYearKeyRef = useRef(effectiveYearKey);
  currentYearKeyRef.current = effectiveYearKey;
  // Whether a send captured earlier is still the one on the screen: same recipients and text
  // (amounts included), branch and price year. Read through refs, so a send that waited in an
  // earlier render's closure is compared with the latest screen, not the one it began on.
  const isSubmissionCurrent = (submission: SmsSubmission) =>
    submission.fingerprint === currentDraftRef.current && submission.yearKey === currentYearKeyRef.current;
  // The page is gone: nobody is left to see or confirm what a queued send would say.
  const unmountedRef = useRef(false);
  // The sends that came up to the network while a period box was still being typed in, or with the
  // connection gone again, wait here for the box to be left, the connection to return, the screen
  // to change, or the page to go, and look at the screen and the connection again then.
  const periodSettleWaitersRef = useRef(new Set<() => void>());
  const releasePeriodWaiters = useCallback(() => {
    const waiters = [...periodSettleWaitersRef.current];
    periodSettleWaitersRef.current.clear();
    waiters.forEach((release) => release());
  }, []);
  useEffect(() => {
    unmountedRef.current = false;
    const stopWatchingConnection = onlineManager.subscribe((online) => {
      if (online) releasePeriodWaiters();
    });
    return () => {
      stopWatchingConnection();
      unmountedRef.current = true;
      releasePeriodWaiters();
    };
  }, [releasePeriodWaiters]);
  // A box whose input is gone from the screen (the template was refreshed without it) cannot be
  // left by its user: what it held goes with it, so nothing waits on it.
  useEffect(() => {
    const buffer = periodBufferRef.current;
    if (buffer && !renderedTemplateVariables.some((variable) => variable.key === buffer.key)) {
      setPeriodBuffer(null);
    }
  });
  // After a render that has the box left, together with what leaving it did to the draft.
  useEffect(() => {
    if (!isPeriodOpenRef.current()) releasePeriodWaiters();
  });
  // The sends taken back before they reached the network, and the one waiting for the connection.
  const cancelledSubmissionsRef = useRef(new WeakSet<SmsSubmission>());
  const queuedSubmissionRef = useRef<SmsSubmission | null>(null);
  // The duplicate check that is out, until it is answered or given up. A quote change that was
  // finished (the box left, an amount typed) gives it up for good: putting the quote back later
  // does not bring it back, and what its answer says is no longer heard.
  const duplicateCheckRef = useRef<{ submission: SmsSubmission; givenUp: boolean } | null>(null);
  // What the latest render says of the amounts every recipient would be sent: the request body does
  // not change with the price year, so a send the user already started is held to this at the
  // moments it is made and confirmed, not to the screen it began on.
  const amountsGuardRef = useRef<{ stale: boolean; report: () => void }>({ stale: false, report: () => {} });
  useEffect(() => {
    setDuplicateConfirmation(null);
  }, [sendPayloadFingerprint, effectiveYearKey]);

  const showVariableHint = useMemo(() => hasUnreplacedVariables(body), [body]);
  const isPriceInfoTemplateSelected = selectedTemplate.id === PRICE_INFO_TEMPLATE_ID;
  const selectedPriceInfoSummary = useMemo(() => {
    if (!isPriceInfoTemplateSelected) {
      return null;
    }

    const fullPrice = shownValues.fullPrice?.trim();
    const grant = shownValues.grant?.trim();
    const actualPrice = shownValues.actualPrice?.trim();
    const bankName = shownValues.bankName?.trim();
    const accNum = shownValues.accNum?.trim();

    if (!fullPrice && !grant && !actualPrice && !bankName && !accNum) {
      return null;
    }

    return { fullPrice, grant, actualPrice, bankName, accNum };
  }, [isPriceInfoTemplateSelected, shownValues]);

  // The first thing that stops a send, and the field it belongs to. Each field
  // shows its own problem in its label-row slot (`short` is the one-line copy
  // for that slot); only "form" problems have no field to sit in. These ones
  // belong to the whole send; a recipient's own are found from the draft.
  const formIssue = useMemo((): ValidationIssue | null => {
    if (selectedTemplateDeliveryMode === "service-feedback-link") {
      return {
        field: "template",
        message: "제공기록지 링크는 서비스 기록지 화면에서 준비한 뒤 발송해 주세요.",
        short: "기록지 화면에서 보내 주세요",
      };
    }
    if (templateReadinessError) {
      return { field: "template", message: templateReadinessError, short: isUnsupportedTemplate ? templateReadinessError : "템플릿을 불러오는 중이에요" };
    }
    if (!receiverPayload) {
      return { field: "receiver", message: RECIPIENT_REQUIRED_MESSAGE, short: "수신자를 추가해 주세요" };
    }
    if (!PHONE_REGEX.test(receiverPayload)) {
      return { field: "receiver", message: RECIPIENT_FORMAT_MESSAGE, short: RECIPIENT_FORMAT_SHORT };
    }
    if (splitRecipientPhones(receiverPayload).some((phone) => !SINGLE_PHONE_REGEX.test(phone))) {
      return { field: "receiver", message: RECIPIENT_FORMAT_MESSAGE, short: RECIPIENT_FORMAT_SHORT };
    }
    if (recipientCount > MAX_RECIPIENTS) {
      return {
        field: "receiver",
        message: `수신자는 한 번에 최대 ${MAX_RECIPIENTS}명까지 선택할 수 있습니다.`,
        short: RECIPIENT_LIMIT_SLOT_COPY,
      };
    }
    if (isServiceEndNoticeSelected && serviceEndSelectionKey === null) {
      return {
        field: "receiver",
        message: "서비스 종료 안내를 보낼 산모님 한 명을 선택해 주세요.",
        short: "산모님 한 명을 선택해 주세요",
      };
    }
    if (isServiceEndNoticeSelected && receiptLinkPreparationError) {
      return {
        field: "receiver",
        message: receiptLinkPreparationError,
        short: describeReceiptLinkSlotCopy(receiptLinkPreparationError),
      };
    }
    if (
      isServiceEndNoticeSelected
      && (
        isReceiptLinkPreparing
        || !receiptLinkPreparation
        || receiptLinkPreparation.clientId !== serviceEndClientId
        || receiptLinkPreparation.recipientPhone !== serviceEndRecipientPhone
      )
    ) {
      return {
        field: "receiver",
        message: "영수증 링크를 준비하고 있어요. 잠시 후 다시 시도해 주세요.",
        short: "영수증 링크를 준비하고 있어요",
      };
    }
    return null;
  }, [
    isReceiptLinkPreparing,
    isServiceEndNoticeSelected,
    isUnsupportedTemplate,
    receiptLinkPreparation,
    receiptLinkPreparationError,
    receiverPayload,
    recipientCount,
    selectedTemplateDeliveryMode,
    serviceEndClientId,
    serviceEndRecipientPhone,
    serviceEndSelectionKey,
    templateReadinessError,
  ]);
  const variableSlotKey = (key: string): string =>
    (selectedTemplate.id === PRICE_INFO_TEMPLATE_ID ? PRICE_INFO_ROW_BY_VARIABLE[key] : undefined) ?? key;
  // The fields that show a problem, top to bottom as they stand on the screen.
  const screenFields = [
    ...(recipientNameVariable && !isServiceEndNoticeSelected ? ["name"] : []),
    ...renderedTemplateVariables.map((variable) => variable.key),
    ...(selectedTemplate.id === PRICE_INFO_TEMPLATE_ID ? ["type", "duration", "bankAccount"] : []),
  ];
  const getScreenPosition = ({ key }: TemplateInputVariable) => screenFields.indexOf(variableSlotKey(key));
  // The first amount the template shows that is not for the type and period it shows beside it:
  // taken off for an edit of them and not yet given again, or kept from a type or period that
  // cannot be told to be this one.
  const getStaleAmountVariable = (draft: RecipientDraft) => {
    const amountVariables = selectedTemplateVariables
      .filter((variable) => isAmountKey(variable.key))
      .sort((a, b) => getScreenPosition(a) - getScreenPosition(b));
    if (amountVariables.length === 0) return null;
    const { amountsBasis } = draft;
    const currentBasis = getDraftPriceBasis(draft);
    const unverified = amountsBasis !== null && !isSameBasis(amountsBasis, currentBasis)
      && (isCompleteBasis(amountsBasis) || isConflictingBasis(amountsBasis, currentBasis));
    // Table amounts of a year the price years since moved away from, on a template the table
    // does not refill; the ones typed by hand since are not of that table.
    const yearMoved = draft.amountsYear !== null && draft.amountsYear !== getDraftYear(draft, voucherYears ?? []);
    return amountVariables.find((variable) => {
      const isEmpty = !draft.values[variable.key]?.trim();
      if (isEmpty) return draft.heldAmounts.length > 0;
      return unverified || (yearMoved && draft.tableAmountRoles.includes(getPriceRole(variable.key)!));
    }) ?? null;
  };
  const getDraftIssue = (draft: RecipientDraft): ValidationIssue | null => {
    const missingVariables = selectedTemplateVariables
      .filter((variable) => variable.required && !draft.values[variable.key]?.trim())
      .sort((a, b) => getScreenPosition(a) - getScreenPosition(b));
    // With no row in their table the period cannot be chosen, nor can what comes with it. The
    // year is what to fix, and it stands below every other price field.
    const lacksTable = isPriceInfoTemplateSelected && Boolean(draft.values.type)
      && !getPriceTableQuery(draft)?.data?.length;
    const missingVariable = missingVariables.find(
      (variable) => !(lacksTable && PRICE_INFO_ROW_BY_VARIABLE[variable.key] === "duration"),
    );
    if (missingVariable) {
      return {
        field: { variable: missingVariable.key },
        message: `${missingVariable.label} 입력이 필요합니다.`,
        short: "입력해 주세요",
      };
    }
    if (missingVariables.length > 0) {
      return { field: "price-info-year", message: "바우처 연도를 확인해 주세요.", short: "연도를 확인해 주세요" };
    }
    const staleAmountVariable = getStaleAmountVariable(draft);
    if (staleAmountVariable) {
      return {
        field: { variable: staleAmountVariable.key },
        message: `${staleAmountVariable.label}이(가) 바뀐 유형·기간의 금액이 아닙니다. 금액을 새로 입력하거나 금액 및 계좌번호 템플릿에서 불러온 뒤 보내 주세요.`,
        short: "금액을 확인해 주세요",
      };
    }
    const text = getText(draft);
    if (!text.trim()) return { field: "body", message: "메시지 본문을 입력해 주세요.", short: "본문을 입력해 주세요" };
    if (text.length > MAX_BODY) {
      return {
        field: "body",
        message: `본문은 최대 ${MAX_BODY}자까지 입력할 수 있습니다.`,
        short: `최대 ${MAX_BODY}자`,
      };
    }
    return null;
  };
  // The slots speak of the shown recipient. A send is stopped by the first one who has a
  // problem, shown or not.
  const validationIssue = formIssue ?? getDraftIssue(shownDraft);
  const failingChip = !formIssue && isPerRecipient
    ? recipients.find((item) => getDraftIssue(item.draft) !== null) ?? null
    : null;
  const blockingIssue = failingChip ? getDraftIssue(failingChip.draft) : validationIssue;
  const hasStaleAmounts = !isServiceEndNoticeSelected
    && [shownDraft, ...(isPerRecipient ? recipients.map((item) => item.draft) : [])]
      .some((draft) => getStaleAmountVariable(draft) !== null);
  const staleChip = isPerRecipient
    ? recipients.find((item) => getStaleAmountVariable(item.draft) !== null) ?? null
    : null;
  amountsGuardRef.current = {
    stale: hasStaleAmounts,
    report: () => {
      setSubmitAttempted(true);
      if (staleChip) chooseChip(staleChip.id);
    },
  };
  useEffect(() => {
    if (hasStaleAmounts) setDuplicateConfirmation(null);
  }, [hasStaleAmounts]);

  // A service-end notice shows its problems as soon as they exist (its form is
  // otherwise read-only); every other template waits for a blocked send.
  const showValidationIssues = isServiceEndNoticeSelected || submitAttempted;
  const hasSlot = ({ field }: ValidationIssue) => (typeof field === "string"
    ? field !== "form"
    : screenFields.includes(variableSlotKey(field.variable)));
  const issueHasSlot = validationIssue === null || hasSlot(validationIssue);
  // The slot message for `field`: a field name, or a rendered template-variable key.
  const issueSlot = (field: string): SlotMessage | null => {
    if (!showValidationIssues || !validationIssue || !issueHasSlot) return null;
    const target = validationIssue.field;
    const matches = typeof target === "string" ? target === field : variableSlotKey(target.variable) === field;
    return matches ? { text: validationIssue.short, tone: "err" } : null;
  };
  const receiverSlot = pickSlotMessage(
    receiverEntryError,
    isServiceEndNoticeSelected ? null : receiverMessages.slot("receiver"),
    issueSlot("receiver"),
  );
  const receiverHasError = receiverSlot?.tone === "err";
  const templateSlot = issueSlot("template");
  const bodySlot = pickSlotMessage(
    issueSlot("body"),
    showVariableHint ? { text: VARIABLE_HINT_SLOT_COPY, tone: "muted" } : null,
  );

  const sendMutation = useMutation<SendResponse, unknown, SmsSubmission | null>({
    mutationFn: async (capturedSubmission) => {
      if (!capturedSubmission) {
        if (
          !receiptLinkPreparation
          || receiptLinkPreparation.clientId !== serviceEndClientId
          || receiptLinkPreparation.recipientPhone !== serviceEndRecipientPhone
        ) {
          throw new Error("영수증 링크를 준비하고 있어요. 잠시 후 다시 시도해 주세요.");
        }
        return api.post("/receipt-links/send", {
          documentId: receiptLinkPreparation.documentId,
          clientId: receiptLinkPreparation.clientId,
          recipientPhone: receiptLinkPreparation.recipientPhone,
        }).then((response) => response.data as SendResponse);
      }

      const submission = capturedSubmission;
      // The last moment before anything is posted, also when the send waited for the connection:
      // what was captured is compared with the screen as it is now, and a quote that changed, left
      // its price year, or lost its page is not sent.
      // A period still being typed is not finished: the quote may be about to change, so nothing is
      // sent from what the draft says before the box is left. The send waits for that, then is
      // compared with the screen the box left behind: the same quote goes on, a changed one is
      // taken back and asked to be checked again.
      // The connection is looked at again when the period is settled: a send that came up while it
      // was gone is not posted into the offline, but waits for it again, as often as it goes, and is
      // still taken back at once if the quote on the screen changes meanwhile.
      for (;;) {
        if (unmountedRef.current || cancelledSubmissionsRef.current.has(submission)) break;
        if (!isPeriodOpenRef.current()) {
          if (!isSubmissionCurrent(submission) || onlineManager.isOnline()) break;
        }
        await new Promise<void>((resolve) => { periodSettleWaitersRef.current.add(resolve); });
      }
      if (
        unmountedRef.current
        || cancelledSubmissionsRef.current.has(submission)
        || !isSubmissionCurrent(submission)
      ) {
        throw new QuoteChangedSendError();
      }
      if (amountsGuardRef.current.stale) throw new StaleAmountsSendError();
      queuedSubmissionRef.current = null;
      const results = await Promise.allSettled(submission.requests.map(async payload => {
        const key = payload.idempotencyKey!;
        const accepted = submission.accepted.get(key);
        if (accepted) return accepted;
        const { data } = await api.post<unknown>("/message-deliveries/sms", payload, {
          params: { expectedBranchId: submission.branchId },
        });
        if (!isAcceptedSmsSendResponse(data, payload.receiver)
          || ("outcome" in data && data.request.idempotencyKey !== key)) {
          throw new Error(INVALID_SMS_RESPONSE_MESSAGE);
        }
        submission.accepted.set(key, data);
        return data;
      }));
      const failure = results.find(result => {
        if (result.status !== "rejected") return false;
        const normalized = normalizeApiError(result.reason, { operation: "mutation", locale: "ko-KR" });
        return isAmbiguousOutcome(normalized) && !needsDuplicateRecheck(result.reason, normalized);
      }) ?? results.find(result => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
      const first = results[0];
      if (first?.status !== "fulfilled") throw new Error(INVALID_SMS_RESPONSE_MESSAGE);
      return first.value;
    },
    onSuccess: (data, submission) => {
      if (submission && queuedSubmissionRef.current === submission) queuedSubmissionRef.current = null;
      void invalidateMessageViews(queryClient);
      setErrorMessage(null);
      setSendError(null);
      setSendRetryFingerprint(null);
      setBatchReplayFingerprint(null);
      setSendOutcomeLocked(false);
      setSuccessMessage(
        submission === null
          ? "서비스 종료 안내 발송 요청이 접수되었습니다."
          : submission.requests.length > 1
            ? smsBatchOutcomeMessage(submission.accepted.values())
            : smsOutcomeMessage(data),
      );
      if (submission && currentDraftRef.current !== submission.fingerprint) return;
      // A period still being typed is for the draft that is on the screen: it is not cleared away
      // by the answer to what was sent before it.
      if (submission && isPeriodOpenRef.current()) return;
      setReceiver("");
      setRecipientNameInputValue("");
      namingRef.current = null;
      setRoster({ chips: [], open: EMPTY_DRAFT });
      setCustomText(null);
      submissionRef.current = null;
      recipientRequestKeys.current.clear();
      setReceiptLinkPreparation(null);
    },
    onError: async (err, submission) => {
      if (submission && queuedSubmissionRef.current === submission) queuedSubmissionRef.current = null;
      if (err instanceof QuoteChangedSendError) {
        // Taken back before the network: the draft stays as it is and asks to be checked again.
        if (!unmountedRef.current && !(submission && cancelledSubmissionsRef.current.has(submission))) {
          setDuplicateConfirmation(null);
          setErrorMessage(QUOTE_CHANGED_MESSAGE);
        }
        return;
      }
      if (err instanceof StaleAmountsSendError) {
        amountsGuardRef.current.report();
        return;
      }
      const normalized = normalizeApiError(err, { operation: "mutation", locale: "ko-KR" });
      const canReplayBatch = submission !== null && submission.requests.length > 1;
      const recheckDuplicates = submission !== null && needsDuplicateRecheck(err, normalized);
      const isAmbiguous = isAmbiguousOutcome(normalized);
      if (canReplayBatch && (submission.accepted.size > 0 || (isAmbiguous && !recheckDuplicates))) {
        setBatchReplayFingerprint(submission.fingerprint);
      }
      if (recheckDuplicates) {
        setDuplicateConfirmation(null);
        if (currentDraftRef.current === submission.fingerprint) {
          // Not waited for: the send is over (a 409 is its answer) and the check is its own
          // attempt, which holds the lock (see onSettled) and can be taken back, or answer late,
          // without the old request standing between the screen and a send.
          void checkDuplicates(submission, true);
        }
        return;
      }
      setSuccessMessage(null);
      setErrorMessage(null);
      setSendError(
        submission === null
          ? { ...normalized, message: describeReceiptLinkError(err) }
          : normalized,
      );

      const canRetryReceiptLink = submission === null
        && isReceiptLinkPreflightFailure(err, normalized);
      setSendOutcomeLocked(submission === null ? !canRetryReceiptLink : isAmbiguous && !canReplayBatch);
      setSendRetryFingerprint(submission === null || canReplayBatch || normalized.outcome === "NOT_APPLIED" ? null : submission.fingerprint);
    },
    onSettled: (_data, _error, submission) => {
      // A send already taken back was given up by whoever cancelled it; what is in flight now is
      // another one's.
      if (submission && cancelledSubmissionsRef.current.has(submission)) return;
      // A check this send started after a 409 holds the lock until it is answered or given up.
      if (submission && duplicateCheckRef.current?.submission === submission) return;
      inFlightRef.current = false;
    },
  });

  // The one place a captured send is handed to the network layer; it may still wait there for the
  // connection, and is then held to the screen as it is when it runs and while it waits.
  // Each attempt is its own object, so taking one back cannot touch the next one made from the same
  // capture; the requests (and their idempotency keys) and what was accepted are shared.
  const startSend = (submission: SmsSubmission) => {
    const attempt: SmsSubmission = { ...submission };
    inFlightRef.current = true;
    queuedSubmissionRef.current = attempt;
    sendMutation.mutate(attempt);
  };
  // A send that waits for the connection while the quote changes is taken back at once, so
  // the pending state does not outlive it and nothing of it is posted when the connection returns.
  useEffect(() => {
    const queued = queuedSubmissionRef.current;
    if (!queued || isSubmissionCurrent(queued)) return;
    // A period still being typed is not a change: what the box holds is not committed, so the same
    // period typed again keeps the send waiting and another one takes it back when it is left. What
    // is committed is final at once, with the connection paused or let go of and the box open or
    // closed: putting it back does not bring the send back, and its own wait cannot be trusted to
    // look before the quote is restored. The price year is final at once too. Only a send that has
    // started its network call (no longer queued) is left alone.
    cancelledSubmissionsRef.current.add(queued);
    queuedSubmissionRef.current = null;
    inFlightRef.current = false;
    sendMutation.reset();
    setDuplicateConfirmation(null);
    setErrorMessage(QUOTE_CHANGED_MESSAGE);
    // Its wait ends with the cancel, instead of at the next time the box is left.
    releasePeriodWaiters();
  }, [sendPayloadFingerprint, effectiveYearKey, sendMutation.isPaused]);

  // A change of what is sent that is finished (its text, or the price year in effect) takes back
  // the check that is out, at once: the screen asks to be checked again and the send is free for
  // another attempt, which the answer to the old check cannot reach. A period still being typed is
  // not a change yet, so typing it back to what it was keeps the check; one that was left and then
  // put back does not. It runs after every render on purpose: leaving a period box changes nothing
  // a dependency list could name (the text typed is the text already on the screen).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const attempt = duplicateCheckRef.current;
    if (!attempt) return;
    // The price year and what is committed of the quote (the settled template text, the amounts, the
    // other fields) are compared at once, also while a period box has the focus, and putting them
    // back later does not bring the check back. Only what is typed in the box is left out, since
    // it is not committed: typing the same period again changes nothing here.
    const yearChanged = attempt.submission.yearKey !== currentYearKeyRef.current;
    if (!yearChanged && attempt.submission.fingerprint === currentDraftRef.current) return;
    attempt.givenUp = true;
    duplicateCheckRef.current = null;
    inFlightRef.current = false;
    setIsDuplicateChecking(false);
    setDuplicateConfirmation(null);
    setErrorMessage(QUOTE_CHANGED_MESSAGE);
    // The answer that waits for the box does not outlive it.
    releasePeriodWaiters();
  });

  const checkDuplicates = async (submission: SmsSubmission, requireConfirmation = false) => {
    const attempt = { submission, givenUp: false };
    duplicateCheckRef.current = attempt;
    setIsDuplicateChecking(true);
    let mutationStarted = false;
    try {
      const checks = await Promise.all(submission.requests.filter(payload => !submission.accepted.has(payload.idempotencyKey!)).map(async payload => {
        const response = await api.post<unknown>("/message-deliveries/sms/duplicate-check", payload, {
          params: { expectedBranchId: submission.branchId },
        });
        if (!isDuplicateCheck(response.data)) throw new Error("중복 발송 확인 응답을 확인할 수 없습니다.");
        return { key: payload.idempotencyKey!, check: response.data };
      }));
      // A period still being typed is not finished: the answer is not compared with a quote that
      // is about to change. It waits for the box to be left, as often as the connection comes and
      // goes meanwhile, and is compared with the screen the box left behind.
      while (isPeriodOpenRef.current() && !unmountedRef.current && !attempt.givenUp) {
        await new Promise<void>((resolve) => { periodSettleWaitersRef.current.add(resolve); });
      }
      if (unmountedRef.current || attempt.givenUp) return;
      // The amounts may have lost their price year while the check was out.
      if (amountsGuardRef.current.stale && currentDraftRef.current === submission.fingerprint) {
        amountsGuardRef.current.report();
        return;
      }
      // A quote that changed before the answer came is not sent from it, and says so; the same
      // quote goes on once.
      if (!isSubmissionCurrent(submission)) {
        setDuplicateConfirmation(null);
        setErrorMessage(QUOTE_CHANGED_MESSAGE);
        return;
      }
      duplicateCheckRef.current = null;
      setSendError(null);
      setSendRetryFingerprint(null);
      if (requireConfirmation || checks.some(({ check }) => check.matchIds.length > 0)) {
        setShownDuplicateDescription(describeDuplicateConfirmation(checks));
        setDuplicateConfirmation({ submission, checks });
      } else {
        mutationStarted = true;
        startSend(submission);
      }
    } catch (error) {
      if (!attempt.givenUp) setErrorMessage(getUserErrorMessage(error));
    } finally {
      // A check given up was let go of when it was, and what is in flight now is another one's.
      if (!attempt.givenUp) {
        if (duplicateCheckRef.current === attempt) duplicateCheckRef.current = null;
        setIsDuplicateChecking(false);
        // A mutation retains the synchronous lock until onSettled.
        if (!mutationStarted) inFlightRef.current = false;
      }
    }
  };

  // With no chip yet, the first one added takes the open draft, which is then empty again.
  const addRecipientChips = (nextRecipients: RecipientChip[]) => {
    const existingPhoneSet = new Set(recipients.map((recipient) => normalizeKoreanPhoneDigits(recipient.phone)));
    const filteredRecipients = nextRecipients.filter((recipient) => {
      const normalizedPhone = normalizeKoreanPhoneDigits(recipient.phone);
      if (!normalizedPhone || existingPhoneSet.has(normalizedPhone)) {
        return false;
      }

      existingPhoneSet.add(normalizedPhone);
      return true;
    });

    if (filteredRecipients.length === 0) {
      setReceiverEntryError({ text: DUPLICATE_RECIPIENT_SLOT_COPY, tone: "err" });
      return false;
    }

    setRoster((current) => ({ chips: [...current.chips, ...filteredRecipients], open: EMPTY_DRAFT }));
    setShownId(filteredRecipients[filteredRecipients.length - 1]!.id);
    setReceiver("");
    clearReceiverEntryError();
    setErrorMessage(null);
    return true;
  };

  const handleClientRecipientSelect = (_clientId: number | null, client: Client | null) => {
    if (!client) {
      return;
    }

    // Choosing a row writes its name into the search field and the text before the pick can be
    // refused, so a refusal puts back what belongs to the recipients. With none, the name
    // box keeps it for a number typed next.
    const refusePick = (copy: string) => {
      if (!recipientNameVariable) {
        // Here the number field was searched: it is emptied, and the message belongs to it empty.
        setReceiver("");
        setReceiverEntry({ message: { text: copy, tone: "err" }, receiver: "" });
        return;
      }
      setReceiverEntryError({ text: copy, tone: "err" });
      if (recipients.length === 0) return;
      revertNaming();
      namingRef.current = null;
      setRecipientNameInputValue("");
    };

    const normalizedPhone = normalizeKoreanPhoneDigits(client.phone);
    if (!normalizedPhone) {
      refusePick(CLIENT_WITHOUT_PHONE_SLOT_COPY);
      return;
    }

    if (!isServiceEndNoticeSelected && recipients.length >= MAX_RECIPIENTS) {
      refusePick(RECIPIENT_LIMIT_SLOT_COPY);
      return;
    }

    // The notice keeps a mother who is picked again. Otherwise a chip starts from the client's
    // record, over what was typed while there was no chip.
    // A period still being typed is finished by the pick: her record is compared with what it says.
    const settled = settleAllPeriods();
    const kept = isServiceEndNoticeSelected ? settled.chips.find((item) => item.clientId === client.id) : undefined;
    const selectedRecipient: RecipientChip = {
      id: `client-${client.id}`,
      clientId: client.id,
      name: client.name,
      phone: formatRecipientPhone(normalizedPhone),
      initial: getRecipientInitial(client.name),
      tone: "primary",
      // A kept draft holds what staff chose or changed; the record behind it is the new one.
      draft: kept
        ? { ...kept.draft, client, values: { ...kept.draft.values, name: client.name } }
        : getClientDraft(
          settled.open,
          client,
          selectedTemplateVariables,
          selectedTemplate.id === PRICE_INFO_TEMPLATE_ID,
          bankAccountInfos,
          voucherYears ?? [],
        ),
    };
    revertNaming();
    if (isServiceEndNoticeSelected) {
      setReceiptLinkPreparation(null);
      setReceiptLinkPreparationError(null);
      setIsReceiptLinkPreparing(true);
      setReceiptLinkPick((count) => count + 1);
      setRoster({ chips: [selectedRecipient], open: EMPTY_DRAFT });
      setShownId(selectedRecipient.id);
      setReceiver("");
      clearReceiverEntryError();
      setErrorMessage(null);
    } else if (!addRecipientChips([selectedRecipient])) {
      refusePick(DUPLICATE_RECIPIENT_SLOT_COPY);
      return;
    }

    namingRef.current = null;
    setRecipientNameInputValue("");
    setCustomText(null);
    if (selectedTemplate.id === PRICE_INFO_TEMPLATE_ID) {
      ignoreNextPriceInfoSelectChangeRef.current = true;
      window.setTimeout(() => {
        ignoreNextPriceInfoSelectChangeRef.current = false;
      }, 0);
    }
  };

  const addManualRecipient = (rawQuery: string) => {
    const normalizedPhones = splitRecipientPhones(rawQuery);

    const rawPhones = rawQuery
      .split(",")
      .map((phone) => phone.trim())
      .filter(Boolean);

    if (rawPhones.length === 0) {
      setReceiverEntryError({
        text: fieldMessageText(locale, { tone: "error", code: "required" }, RECEIVER_LABEL),
        tone: "err",
      });
      return;
    }

    if (rawPhones.some((phone) => !SINGLE_PHONE_REGEX.test(phone) || !isValidKoreanPhoneNumber(phone))) {
      setReceiverEntryError({
        text: fieldMessageText(locale, { tone: "error", code: "phone-format" }, RECEIVER_LABEL),
        tone: "err",
      });
      return;
    }

    if (recipients.length + normalizedPhones.length > MAX_RECIPIENTS) {
      setReceiverEntryError({ text: RECIPIENT_LIMIT_SLOT_COPY, tone: "err" });
      return;
    }

    // A name typed before the number belongs to the chip it adds, unless the box was naming
    // the shown number.
    const typedName = namingRef.current ? "" : recipientNameInputValue.trim();
    const firstDraft: RecipientDraft = recipients.length === 0
      ? openDraft
      : { ...EMPTY_DRAFT, values: typedName ? { name: typedName } : {} };
    const existingPhones = new Set(recipients.map((recipient) => normalizeKoreanPhoneDigits(recipient.phone)));
    const added = addRecipientChips(
      normalizedPhones
        .filter((phone) => !existingPhones.has(normalizeKoreanPhoneDigits(phone)))
        .map((phone, index) => ({
          id: `manual-${normalizeKoreanPhoneDigits(phone)}`,
          clientId: null,
          name: formatRecipientPhone(phone),
          phone: formatRecipientPhone(phone),
          initial: "수",
          tone: "orange",
          draft: index === 0 ? firstDraft : EMPTY_DRAFT,
        })),
    );
    if (added) {
      namingRef.current = null;
      setRecipientNameInputValue("");
    }
  };

  const handleTemplateSelect = (option: TemplateOption) => {
    if (option.disabled) return;
    // Letters typed on the service-end notice beside a picked mother never reached a text.
    const holdsLetters = shownChip
      ? isServiceEndNoticeSelected && !namingRef.current
      : recipientNameInputValue !== (openDraft.values.name ?? "");
    if (holdsLetters) setRecipientNameInputValue("");
    setSelectedTemplateId(option.id);
    // A hand edit belongs to the template it was made on; everyone's values stay.
    const taken = takePeriodBuffer();
    setRoster((current) => {
      const settled = settleRoster(current, taken);
      return {
        open: { ...settled.open, text: null },
        chips: settled.chips.map((item) => ({ ...item, draft: { ...item.draft, text: null } })),
      };
    });
    setCustomText(null);
    setReceiptLinkPreparation(null);
    setReceiptLinkPreparationError(null);
  };

  const handleRecipientRemove = (recipientId: string) => {
    if (isServiceEndNoticeSelected) {
      setReceiptLinkPreparation(null);
      setReceiptLinkPreparationError(null);
      setIsReceiptLinkPreparing(false);
    }
    commitPeriodBuffer();
    const index = recipients.findIndex((item) => item.id === recipientId);
    // What the box holds for the removed chip's name goes with it.
    const wasNamedByBox = namingRef.current?.chipId === recipientId;
    if (wasNamedByBox) commitNaming();
    const boxText = wasNamedByBox ? "" : recipientNameInputValue;
    const remaining = recipients.filter((item) => item.id !== recipientId);
    // The open draft matters once no chip is left; before that a pick overrides its name.
    setRoster((current) => ({
      chips: current.chips.filter((item) => item.id !== recipientId),
      open: getLeftoverDraft(boxText),
    }));
    const neighbour = remaining[index] ?? remaining[index - 1];
    if (shownChip?.id === recipientId) emptyBoxBeside(neighbour);
    setShownId((shownChip?.id === recipientId ? neighbour?.id : shownChip?.id) ?? null);
    clearReceiverEntryError();
  };

  const updateTemplateVariables = (updates: Record<string, string>) => {
    updateShownDraft((draft) => {
      const values = { ...draft.values };
      applyValueUpdates(values, updates, selectedTemplateVariables);
      return { ...draft, values, text: null };
    });
  };

  const handleTemplateVariableChange = (key: string, value: string) => {
    // A period being typed in a focused box is not finished by a change made somewhere else.
    commitPeriodBuffer();
    updateShownDraft((draft) => withVariableChange(
      draft,
      key,
      value,
      selectedTemplateVariables,
      getDraftYear(draft, voucherYears ?? []),
    ));
  };

  // A period or weeks box that has the focus keeps what is typed in it to itself: the draft, the
  // preview and the other fields stay as they were until the box is left, the form is submitted,
  // or the screen moves to another recipient, client or template. A change made with no focus on
  // the box (set from code) goes in at once.
  const handleTemplateVariableInput = (key: string, input: HTMLInputElement) => {
    if (isPeriodVariable(key) && input.ownerDocument.activeElement === input) {
      setPeriodBuffer({ chipId: shownChip?.id ?? null, key, text: input.value });
      return;
    }
    handleTemplateVariableChange(key, input.value);
  };

  // With no chip the name box is the name field. Beside a picked client, or a number that has a
  // name, it only searches for or names the next recipient.
  const handleNameInput = (value: string) => {
    if (shownChip && namingRef.current?.chipId !== shownChip.id) {
      if (shownChip.draft.values.name?.trim()) return;
      namingRef.current = { chipId: shownChip.id, text: shownChip.draft.text, left: false };
    }
    handleTemplateVariableChange("name", value);
  };

  const handleReceiverKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") {
      return;
    }

    event.preventDefault();
    addManualRecipient(receiver);
  };

  const handlePriceInfoYearChange = (value: string) => {
    // The select reports an empty value when the year changes without a choice.
    if (!value) return;
    updateShownDraft((draft) => {
      const values = { ...draft.values };
      applyValueUpdates(
        values,
        { duration: "", weeks: "", fullPrice: "", grant: "", actualPrice: "" },
        selectedTemplateVariables,
      );
      return {
        ...draft,
        chosenYear: Number(value),
        // Amounts held from another year's table are no more the ones of this year.
        amountsYear: null,
        tableAmountRoles: [],
        editedAmountRoles: [],
        clearedAmountRoles: [],
        heldAmounts: [],
        values,
        text: null,
      };
    });
  };

  const handlePriceInfoTypeChange = (value: string) => {
    if (ignoreNextPriceInfoSelectChangeRef.current || !value) {
      return;
    }

    if (value === shownValues.type) {
      return;
    }

    updateTemplateVariables({
      type: value,
      duration: "",
      weeks: "",
      fullPrice: "",
      grant: "",
      actualPrice: "",
    });
  };

  const handlePriceInfoDurationChange = (value: string) => {
    if (ignoreNextPriceInfoSelectChangeRef.current || !value) {
      return;
    }

    if (value === shownValues.duration) {
      return;
    }

    // The same change as typing the period and leaving its box: the amounts set for the period she
    // leaves are held for it and come back with it, and the table gives the others.
    updateShownDraft((draft) => {
      const changed = withVariableChange(
        draft,
        "duration",
        value,
        selectedTemplateVariables,
        getDraftYear(draft, voucherYears ?? []),
        true,
      );
      // With no amounts of its own for any period, the price table quotes it.
      return changed.amountsBasis === null ? { ...changed, amountsFromTable: true } : changed;
    });
  };

  const handlePriceInfoAreaChange = (value: string) => {
    const selectedBankAccount = bankAccountInfos.find((bankAccount) => bankAccount.area === value);

    updateShownDraft((draft) => ({
      ...draft,
      area: value,
      values: {
        ...draft.values,
        area: getBankAreaLabel(value),
        bankName: selectedBankAccount?.bankName ?? "",
        accNum: selectedBankAccount?.accNum ?? "",
      },
      text: null,
    }));
  };

  // Moves the caret to the field whose slot now explains why nothing was sent.
  const focusIssueField = (issue: ValidationIssue) => {
    const target = issue.field;
    if (target === "form") return;
    let elementIds: string[];
    if (target === "template") {
      elementIds = ["template-select"];
    } else if (typeof target === "string") {
      elementIds = [target];
    } else {
      const slotKey = variableSlotKey(target.variable);
      elementIds = slotKey === "name"
        ? ["recipient-name", getVariableInputId("name")]
        : slotKey === "type" || slotKey === "duration" || slotKey === "bankAccount"
          ? [`price-info-${slotKey === "bankAccount" ? "bank-account" : slotKey}`]
          : [getVariableInputId(slotKey)];
    }
    const element = elementIds.map((id) => document.getElementById(id)).find(Boolean);
    if (!element) return;
    element.focus({ preventScroll: true });
    element.scrollIntoView?.({ block: "center", behavior: "smooth" });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // A period still being typed is finished by the send, and the send is of what that leaves:
    // the screen is rendered again with it first, then submitted from there.
    const form = e.currentTarget as HTMLFormElement;
    if (!resubmittingRef.current && (periodBufferRef.current !== null || hasPendingPeriod)) {
      flushSync(() => { settleAllPeriods(); });
      resubmittingRef.current = true;
      try {
        form.requestSubmit();
      } finally {
        resubmittingRef.current = false;
      }
      return;
    }
    if (needsSenderApproval || isSenderApprovalLoading) {
      setErrorMessage(getUserErrorMessage("메시지 전송 권한이 필요합니다."));
      return;
    }

    if (inFlightRef.current || sendMutation.isPending || sendOutcomeLocked
      || (batchReplayFingerprint !== null && batchReplayFingerprint !== sendPayloadFingerprint)) {

      return;
    }

    if (blockingIssue) {
      // The first recipient with a problem is shown; each problem sits in its own field's slot
      // and the first one gets the focus.
      flushSync(() => {
        setSubmitAttempted(true);
        if (failingChip) chooseChip(failingChip.id);
      });
      if (hasSlot(blockingIssue)) focusIssueField(blockingIssue);
      return;
    }

    if (!isServiceEndNoticeSelected && sendRetryFingerprint === sendPayloadFingerprint) {
      return;
    }

    if (isServiceEndNoticeSelected) {
      submissionRef.current = null;
      setErrorMessage(null);
      setSuccessMessage(null);
      inFlightRef.current = true;
      sendMutation.mutate(null);
      return;
    }

    if (!branchId) {
      setErrorMessage("지점 정보를 확인한 후 다시 시도해 주세요.");
      return;
    }
    const previousSubmission = submissionRef.current;
    if (previousSubmission?.fingerprint !== sendPayloadFingerprint) {
      submissionRef.current = {
        requests: sendPayloads.map(payload => {
          const recipient = payload.templateRef
            ? JSON.stringify([branchId, payload.clientId, normalizeKoreanPhoneDigits(payload.receiver)])
            : "freeform";
          const signature = stablePayloadFingerprint({ ...payload, branchId, authUserId: authUser?.id, templateId: selectedTemplateId });
          const current = recipientRequestKeys.current.get(recipient);
          const key = current?.signature === signature ? current.key : createIdempotencyKey();
          recipientRequestKeys.current.set(recipient, { signature, key });
          return { ...payload, idempotencyKey: key };
        }),
        accepted: new Map(),
        fingerprint: sendPayloadFingerprint,
        yearKey: effectiveYearKey,
        branchId,
      };
    } else if (previousSubmission.yearKey !== effectiveYearKey) {
      // The same text, sent again for the year it is in now.
      submissionRef.current = { ...previousSubmission, yearKey: effectiveYearKey };
    }

    setErrorMessage(null);
    setSuccessMessage(null);
    inFlightRef.current = true;
    void checkDuplicates(submissionRef.current!);
  };

  // Whose text the body field holds.
  const textOwner = isPerRecipient && shownChip
    ? shownChip.clientId !== null || shownValues.name?.trim() ? `${getChipName(shownChip)} 님` : shownChip.phone
    : null;

  const visibleErrorMessage = (errorMessage ? getUserErrorMessage(errorMessage) : null)
    ?? (showValidationIssues && validationIssue && !issueHasSlot ? validationIssue.message : null);

  // Field validation, including unsupported templates, is shown on submit.
  // Approval readiness and a send already running or settled disable the action.
  const isSubmitDisabled =
    sendMutation.isPending ||
    isDuplicateChecking ||
    isSenderApprovalLoading ||
    needsSenderApproval ||
    sendOutcomeLocked ||
    (batchReplayFingerprint !== null && batchReplayFingerprint !== sendPayloadFingerprint) ||
    (!isServiceEndNoticeSelected && sendRetryFingerprint === sendPayloadFingerprint);

  return (
    <section
      data-component="mobile_messages_new_page"
      data-slot="messages-page"
      data-page="messages-new"
      className={`messages-page ${styles.pageRoot}`}
    >
      <ApprovalTwoButtonModal
        data-component="mobile_messages_new_page_duplicate-confirmation"
        open={Boolean(duplicateConfirmation && isSubmissionCurrent(duplicateConfirmation.submission))}
        onOpenChange={(open) => { if (!open) setDuplicateConfirmation(null); }}
        title="중복 발송을 확인해 주세요"
        description={shownDuplicateDescription}
        isDescriptionVisuallyHidden={false}
        approvalLabel="확인 후 발송"
        onApprove={() => {
          const confirmation = duplicateConfirmation;
          if (!confirmation || confirmation.submission.fingerprint !== currentDraftRef.current || inFlightRef.current) return;
          if (amountsGuardRef.current.stale) {
            setDuplicateConfirmation(null);
            amountsGuardRef.current.report();
            return;
          }
          if (!isSubmissionCurrent(confirmation.submission) || periodDirtyRef.current()) {
            setDuplicateConfirmation(null);
            setErrorMessage(QUOTE_CHANGED_MESSAGE);
            return;
          }
          const decisions = new Map(confirmation.checks.map(({ key, check: { checkedAt, matchIds, payloadHash } }) =>
            [key, { confirmed: true as const, checkedAt, matchIds, payloadHash }]));
          const submission = {
            ...confirmation.submission,
            requests: confirmation.submission.requests.map(payload => ({
              ...payload, duplicateDecision: decisions.get(payload.idempotencyKey!),
            })),
          };
          submissionRef.current = submission;
          setDuplicateConfirmation(null);
          startSend(submission);
        }}
      />
      <div data-component="mobile_messages_new_page_screen" className={styles.phoneScreen}>
        <form
          data-component="mobile_messages_new_page_screen_form"
          data-slot="messages-content"
          data-form="messages-new-form"
          onSubmit={handleSubmit}
          onFocus={(event) => {
            const naming = namingRef.current;
            if (!naming) return;
            if (!nameRowRef.current?.contains(event.target)) naming.left = true;
            else if (naming.left) commitNaming();
          }}
          className={`shell-content gap-[calc(8px*var(--glint-ui-scale,1))] ${styles.navPage}`}
        >
          <div data-component="mobile_messages_new_page_screen_form_section-nav" className="shrink-0">
            <MessageSectionNav
              data-component="mobile_messages_new_page_screen_form_section-nav_nav"
              activeId="send"
            />
          </div>

          <div data-component="mobile_messages_new_page_screen_form_scroll" className={styles.msgScroll}>
            {showUserTemplatesError ? (
              <Alert
                variant="warning"
                role="status"
                aria-live="polite"
                data-component="mobile_messages_new_page_screen_form_scroll_user-templates-read-error"
                className="mb-3"
              >
                <AlertTitle>지점 템플릿을 새로 불러오지 못했어요</AlertTitle>
                <AlertDescription>
                  <p>{userTemplatesNormalizedError?.message}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() => void refetchUserTemplates()}
                    disabled={isUserTemplatesFetching}
                  >
                    다시 시도
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}
            <ListCard
              data-component="mobile_messages_new_page_screen_form_scroll_list-card"
              title="새 메시지"
              actionLabel="즉시 발송"
              actionIcon={null}
              actionType="submit"
              actionDisabled={isSubmitDisabled}
              filters={[]}
              loadMore={false}
            >
            <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card" className={styles.recipientCard}>
              <div
                data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content"
                className={styles.unifiedFormCardContent}
              >
                <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_template" className={styles.formCardSection}>
                  <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_template_row" className={styles.formSection}>
                    <FieldLabelRow
                      data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_template_row"
                      htmlFor="template-select"
                      label="템플릿 선택"
                      required
                      message={templateSlot}
                    />
                    <Select
                      value={selectedTemplate.id}
                      onValueChange={(value) => {
                        const option = templateOptions.find((template) => template.id === value);
                        if (option) handleTemplateSelect(option);
                      }}
                    >
                      <SelectTrigger
                        id="template-select"
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_template_row_select"
                        aria-invalid={templateSlot ? true : undefined}
                        aria-describedby={fieldMessageId("template-select")}
                        className={styles.templateSelectTrigger}
                      >
                        <SelectValue placeholder="템플릿 선택" />
                      </SelectTrigger>
                      <SelectContent
                        className={styles.templateSelectContent}
                        avoidCollisions
                      >
                        {templateSelectorSections.map((section, index) => (
                          <SelectGroup key={`${section.id}-${index}`} data-slot="template-group" className={templateSelectStyles.templateGroup}>
                            {section.label ? <SelectLabel data-component={`mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_template_row_select_content_group-${index}_label`} data-slot="template-group-label" className={templateSelectStyles.templateGroupLabel}>{section.label}</SelectLabel> : null}
                            {section.options.map((option) => (
                              <SelectItem key={option.id} value={option.id} disabled={option.disabled}>
                                {option.name}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient" className={styles.formCardSection}>
                  {recipientNameVariable ? (
                    <div ref={nameRowRef} data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_name-row" className={styles.formSection}>
                      <FieldLabelRow
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_name-row"
                        htmlFor="recipient-name"
                        label="산모님 성함"
                        required={recipientNameVariable.required}
                        message={issueSlot("name")}
                      />
                      <ClientAutocomplete
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_name-row_autocomplete"
                        inputId="recipient-name" hideEmptyDropdown
                        value={null}
                        onChange={handleClientRecipientSelect}
                        inputValue={recipientNameInputValue}
                        onInputValueChange={(value) => {
                          if (value !== recipientNameInputValue) clearReceiverEntryError();
                          setRecipientNameInputValue(value);
                          handleNameInput(value);
                        }}
                        placeholder="산모님 성함"
                        label=""
                        ariaDescribedBy={fieldMessageId("recipient-name")}
                      />
                    </div>
                  ) : null}

                  <div
                    data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_row"
                    data-slot="messages-recipient-row"
                    className={styles.formSection}
                  >
                    <FieldLabelRow
                      data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_row_receiver"
                      htmlFor="receiver"
                      label={RECEIVER_LABEL}
                      required
                      message={receiverSlot}
                    />
                    {isServiceEndNoticeSelected ? (
                      <Input
                        id="receiver"
                        type="tel"
                        inputMode="numeric"
                        value={receiverPayload}
                        readOnly
                        placeholder="산모님을 선택해 주세요"
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_row_input"
                      />
                    ) : recipientNameVariable ? (
                      <Input
                        id="receiver"
                        type="tel"
                        inputMode="numeric"
                        value={receiver}
                        onChange={(event) => setReceiver(formatReceiverInput(event.target.value))}
                        onKeyDown={handleReceiverKeyDown}
                        {...receiverMessages.bind("receiver")}
                        placeholder="010-1234-5678"
                        error={receiverHasError}
                        aria-invalid={receiverHasError ? true : undefined}
                        aria-describedby={fieldMessageId("receiver")}
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_row_input"
                      />
                    ) : (
                      <ClientAutocomplete
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_row_autocomplete"
                        inputId="receiver"
                        value={null}
                        onChange={handleClientRecipientSelect}
                        inputValue={receiver}
                        onInputValueChange={setReceiver}
                        placeholder="010-1234-5678"
                        label=""
                        ariaDescribedBy={fieldMessageId("receiver")}
                        allowManualEntry
                        manualEntryLabel="입력한 번호 추가"
                        manualEntryDescription="전화번호를 입력한 뒤 Enter로 수신자에 추가합니다"
                        onManualEntry={addManualRecipient}
                      />
                    )}
                    <RecipientChips
                      data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_row_chips"
                      chips={recipients.map((recipient) => ({
                        id: recipient.id,
                        name: getChipName(recipient),
                        initial: recipient.initial,
                        tone: recipient.tone,
                        shown: recipient.id === shownChip?.id,
                        // A recipient whose table is still on its way is not yet known to lack anything.
                        incomplete: isPerRecipient && !isServiceEndNoticeSelected && recipient.id !== shownChip?.id
                          && !getPriceTableQuery(recipient.draft)?.isLoading
                          && getDraftIssue(recipient.draft) !== null,
                      }))}
                      onSelect={isPerRecipient ? chooseChip : undefined}
                      onRemove={handleRecipientRemove}
                    />
                  </div>
                </div>

                {renderedTemplateVariables.length > 0 || isPriceInfoTemplateSelected ? (
                  <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables" className={styles.formCardSection}>
                    {renderedTemplateVariables.map((variable) => {
                      const inputId = getVariableInputId(variable.key);
                      return (
                        <div
                          key={variable.key}
                          data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_row"
                          data-template-variable-key={variable.key}
                          className={styles.formSection}
                        >
                          <FieldLabelRow
                            data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_row"
                            htmlFor={inputId}
                            label={variable.label}
                            required={variable.required}
                            message={issueSlot(variable.key)}
                          />
                          <Input
                            id={inputId}
                            aria-invalid={issueSlot(variable.key) ? true : undefined}
                            aria-describedby={fieldMessageId(inputId)}
                            data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_row_input"
                            data-template-variable-key={variable.key}
                            inputMode={getVariableInputMode(variable)}
                            value={
                              periodBuffer?.key === variable.key && periodBuffer.chipId === (shownChip?.id ?? null)
                                ? periodBuffer.text
                                : shownValues[variable.key] ?? ""
                            }
                            placeholder={getVariablePlaceholder(variable)}
                            onChange={(event) => handleTemplateVariableInput(variable.key, event.currentTarget)}
                            onBlur={isPeriodVariable(variable.key) ? () => { settleAllPeriods(); } : undefined}
                          />
                        </div>
                      );
                    })}
                    {isPriceInfoTemplateSelected ? (
                      <div
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info"
                        className={styles.priceInfoControls}
                      >
                        <div
                          data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row"
                          data-template-variable-key="type"
                          className={styles.formSection}
                        >
                          <FieldLabelRow
                            data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row"
                            htmlFor="price-info-type"
                            label="바우처 유형"
                            required
                            message={issueSlot("type")}
                          />
                          <Select
                            value={shownValues.type ?? ""}
                            onValueChange={handlePriceInfoTypeChange}
                          >
                            <SelectTrigger
                              data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_type-select"
                              id="price-info-type"
                              aria-describedby={fieldMessageId("price-info-type")}
                              className={styles.variableSelectTrigger}
                            >
                              {shownValues.type ? (
                                <span data-slot="select-value">{getVoucherTypeLabel(shownValues.type)}</span>
                              ) : (
                                <SelectValue placeholder="바우처 유형" />
                              )}
                            </SelectTrigger>
                            <SelectContent className={styles.templateSelectContent}>
                              {Object.entries(voucherOptions.voucherOptions).map(([groupName, types]) => (
                                <div key={groupName} data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_type-group">
                                  <div
                                    data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_type-group_label"
                                    className={styles.selectGroupLabel}
                                  >
                                    {groupName}
                                  </div>
                                  {Object.entries(types).map(([typeValue, typeData]) => (
                                    <SelectItem key={typeValue} value={typeValue}>
                                      {typeData.label}
                                    </SelectItem>
                                  ))}
                                </div>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <div
                          data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row"
                          data-template-variable-key="duration"
                          className={styles.formSection}
                        >
                          <FieldLabelRow
                            data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row"
                            htmlFor="price-info-duration"
                            label="서비스 기간"
                            required
                            message={issueSlot("duration")}
                          />
                          <Select
                            value={shownValues.duration ?? ""}
                            onValueChange={handlePriceInfoDurationChange}
                            disabled={!shownValues.type || voucherPriceInfos.length === 0}
                          >
                            <SelectTrigger
                              data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_duration-select"
                              id="price-info-duration"
                              aria-describedby={fieldMessageId("price-info-duration")}
                              className={styles.variableSelectTrigger}
                            >
                              {shownValues.duration ? (
                                <span data-slot="select-value">{shownValues.duration}일</span>
                              ) : (
                                <SelectValue
                                  placeholder={
                                    isVoucherPriceInfosLoading ? "" : "서비스 기간"
                                  }
                                />
                              )}
                              {isVoucherPriceInfosLoading ? (
                                <LoadingState
                                  inline
                                  size="sm"
                                  label="서비스 기간을 불러오는 중"
                                  data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_duration-select_loading"
                                />
                              ) : null}
                            </SelectTrigger>
                            <SelectContent className={styles.templateSelectContent}>
                              {voucherPriceInfos.map((voucher) => (
                                <SelectItem key={voucher.id} value={voucher.duration}>
                                  {voucher.duration}일
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <div
                          data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row"
                          data-template-variable-key="bankAccount"
                          className={styles.formSection}
                        >
                          <FieldLabelRow
                            data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row"
                            htmlFor="price-info-bank-account"
                            label="지역"
                            required
                            message={issueSlot("bankAccount")}
                          />
                          <Select
                            value={shownDraft.area}
                            onValueChange={handlePriceInfoAreaChange}
                            disabled={isBankAccountInfosLoading || bankAccountInfos.length === 0}
                          >
                            <SelectTrigger
                              data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_bank-account-select"
                              id="price-info-bank-account"
                              aria-describedby={fieldMessageId("price-info-bank-account")}
                              className={styles.variableSelectTrigger}
                            >
                              {shownDraft.area ? (
                                <span data-slot="select-value">{getBankAccountDisplayLabel(shownDraft.area, bankAccountInfos)}</span>
                              ) : (
                                <SelectValue
                                  placeholder={
                                    isBankAccountInfosLoading ? "" : "지역"
                                  }
                                />
                              )}
                              {isBankAccountInfosLoading ? (
                                <LoadingState
                                  inline
                                  size="sm"
                                  label="지역을 불러오는 중"
                                  data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_bank-account-select_loading"
                                />
                              ) : null}
                            </SelectTrigger>
                            <SelectContent className={styles.templateSelectContent}>
                              {bankAccountInfos.map((bankAccount) => (
                                <SelectItem key={bankAccount.area} value={bankAccount.area}>
                                  {getBankAccountDisplayLabel(bankAccount.area, bankAccountInfos)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <div
                          data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row"
                          data-template-variable-key="voucherYear"
                          className={styles.formSection}
                        >
                          <FieldLabelRow
                            data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row"
                            htmlFor="price-info-year"
                            label="바우처 연도"
                            required
                            message={issueSlot("price-info-year")}
                          />
                          <Select
                            value={String(priceInfoVoucherYear)}
                            onValueChange={handlePriceInfoYearChange}
                          >
                            <SelectTrigger
                              data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_year-select"
                              id="price-info-year"
                              aria-describedby={fieldMessageId("price-info-year")}
                              className={styles.variableSelectTrigger}
                            >
                              <SelectValue placeholder="바우처 연도" />
                            </SelectTrigger>
                            <SelectContent className={styles.templateSelectContent}>
                              {[priceInfoVoucherYear - 1, priceInfoVoucherYear, priceInfoVoucherYear + 1].map((year) => (
                                <SelectItem key={year} value={String(year)}>
                                  {year}년
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        {selectedPriceInfoSummary ? (
                          <div
                            data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_summary"
                            className={styles.priceInfoSummary}
                          >
                            <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_summary_row" className={styles.priceInfoSummaryRow}>
                              <span>바우처</span>
                              <strong>{getVoucherTypeLabel(shownValues.type ?? "")}</strong>
                            </div>
                            <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_summary_row" className={styles.priceInfoSummaryRow}>
                              <span>총 서비스 금액</span>
                              <strong>{selectedPriceInfoSummary.fullPrice || "-"}</strong>
                            </div>
                            <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_summary_row" className={styles.priceInfoSummaryRow}>
                              <span>정부지원금</span>
                              <strong>{selectedPriceInfoSummary.grant || "-"}</strong>
                            </div>
                            <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_summary_row" className={styles.priceInfoSummaryRow}>
                              <span>본인부담금</span>
                              <strong>{selectedPriceInfoSummary.actualPrice || "-"}</strong>
                            </div>
                            <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_summary_row" className={styles.priceInfoSummaryRow}>
                              <span>계좌</span>
                              <strong>
                                {selectedPriceInfoSummary.bankName && selectedPriceInfoSummary.accNum
                                  ? `${selectedPriceInfoSummary.bankName} ${selectedPriceInfoSummary.accNum}`
                                  : "-"}
                              </strong>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body" className={styles.formCardSection}>
                  <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body_row" className={styles.formSection}>
                    <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body_row_header" className={styles.formSectionHeader}>
                      <div className={styles.formSectionLabel}>
                        <FieldLabelRow
                          data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body_row"
                          htmlFor="body"
                          label={textOwner ? `메시지 본문 · ${textOwner}` : "메시지 본문"}
                          message={bodySlot}
                        />
                      </div>
                      <button
                        type="button"
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body_row_header_copy"
                        className="list-action ml-auto justify-end"
                        onClick={() => void navigator.clipboard.writeText(body)}
                      >
                        복사
                      </button>
                    </div>
                    <MsgField
                      data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body_row_field"
                      inputId="body"
                      ariaLabel="메시지 본문"
                      ariaDescribedBy={fieldMessageId("body")}
                      value={body}
                      maxLength={MAX_BODY}
                      onChange={(value) => {
                        if (isPerRecipient) updateShownDraft((draft) => ({ ...draft, text: value }));
                        else setCustomText(value);
                      }}
                      className={styles.messageField}
                      textareaClassName={styles.messageFieldTextarea}
                    />
                  </div>
                </div>
              </div>
            </div>

            {sendError ? (
              <Alert
                variant="destructive"
                aria-live="assertive"
                data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome"
                dataComponents={{
                  root: "mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome",
                  icon: "mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome_icon",
                  content: "mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome_content",
                }}
                className={styles.feedbackAlert}
              >
                <AlertTitle data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome_title">
                  {sendError.problem?.title ?? "문자 발송 결과를 확인해 주세요"}
                </AlertTitle>
                <AlertDescription data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome_description">
                  <p data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome_description_message">
                    {sendError.message}
                  </p>
                  {sendError.problem?.requestId ? (
                    <p data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome_description_request-id">
                      요청 ID: <code data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome_description_request-id_value">{sendError.problem.requestId}</code>
                    </p>
                  ) : null}
                  {sendError.outcome === "UNKNOWN"
                    || sendError.outcome === "PARTIALLY_APPLIED"
                    || sendError.recovery?.action === "CHECK_STATUS" ? (
                    <>
                      {!isMutationFailureMessage(sendError.message) ? (
                        <p data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome_description_check-status">
                          {resolveProblemPresentation("ko-KR").checkStatus}
                        </p>
                      ) : null}
                      <Button
                        asChild
                        variant="link"
                        size="sm"
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome_history-link"
                        className="mt-3"
                      >
                        <Link
                          href={SMS_HISTORY_HREF}
                          data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_send-outcome_history-link_anchor"
                        >
                          발송 상태·내역 확인
                        </Link>
                      </Button>
                    </>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            {visibleErrorMessage ? (
              <Alert
                data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_error"
                variant="destructive"
                aria-live="polite"
                className={styles.feedbackAlert}
              >
                {visibleErrorMessage}
              </Alert>
            ) : null}

            {successMessage ? (
              <Alert
                data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_success"
                variant="success"
                className={styles.feedbackAlert}
              >
                {successMessage}
              </Alert>
            ) : null}
            </ListCard>
          </div>
        </form>
      </div>
    </section>
  );
}
