"use client";
import {
  getUserErrorMessage,
  normalizeApiError,
  resolveProblemPresentation,
  isMutationFailureMessage,
  type NormalizedApiError,
} from "@babyjamjam/shared";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient, type QueryState } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { X } from "lucide-react";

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
import { Skeleton } from "@/components/ui/skeleton";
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
import { useBankAccountInfos, useVoucherPriceInfos, type BankAccountInfo } from "@/hooks";
import { voucherQueryKeys, type VoucherPriceInfo } from "@/hooks/useVoucherData";
import { useAllClients } from "@/hooks/useClients";
import { useFieldMessages } from "@/hooks/use-field-messages";
import { templateQueryKeys, useMessageTemplates } from "@/hooks/use-message-templates";
import type { MessageTemplate } from "@/lib/template/types";
import type { Client } from "@/lib/client/types";
import { api } from "@/lib/api/client";
import { invalidateMessageViews } from "@/lib/messages/invalidate-message-views";
import { normalizeIsoDate, yymmddToIso } from "@/lib/contracts/date-input";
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
import { cn } from "@/lib/utils";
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
}

interface TemplateOption {
  id: string;
  templateRef?: MessageDeliverySmsTemplateRef;
  name: string;
  body: string;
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
  field: "template" | "receiver" | "body" | "form" | { variable: string };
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
  body: "",
  variables: [],
};

const PRICE_AMOUNT_KEYS = ["fullPrice", "grant", "actualPrice"] as const;
type PriceAmountKey = (typeof PRICE_AMOUNT_KEYS)[number];
// Every figure a lookup refresh can replace in a draft.
const REFRESHED_FIGURE_KEYS = ["bankName", "accNum", ...PRICE_AMOUNT_KEYS] as const;
type RefreshedFigureKey = (typeof REFRESHED_FIGURE_KEYS)[number];
// Where each figure in the draft came from: only list-sourced ones follow a refreshed list, a
// client's own saved amounts stay as they are. Tracked per figure, because a client may carry only some.
type PriceSources = Readonly<Record<PriceAmountKey, "list" | "client" | null>>;
const NO_CLIENT_VALUE_KEYS: ReadonlySet<string> = new Set();
const NO_PRICE_SOURCES: PriceSources = { fullPrice: null, grant: null, actualPrice: null };
const LIST_PRICE_SOURCES: PriceSources = { fullPrice: "list", grant: "list", actualPrice: "list" };

type BankQueryState = QueryState<BankAccountInfo[]>;
type VoucherQueryState = QueryState<VoucherPriceInfo[]>;

// What a price-info request was approved against: the figures it carries, where each came from, and the
// exact lookup states it was built from. A send that resumes later (paused offline, or after a duplicate
// check) is held to this, not to whatever the form shows by then.
type PriceSnapshot = Readonly<{
  area: string;
  type: string;
  year: number;
  duration: string;
  bankName: string;
  accNum: string;
  fullPrice: string;
  grant: string;
  actualPrice: string;
  sources: PriceSources;
  bankState: BankQueryState | undefined;
  voucherState: VoucherQueryState | undefined;
}>;

type SmsSubmission = {
  requests: SendMessageDeliverySmsRequest[];
  accepted: Map<string, SendResponse>;
  fingerprint: string;
  branchId: string;
  priceSnapshot: PriceSnapshot | null;
};

// A figure of the draft that a refreshed lookup replaced. Account numbers are compared without their
// separators, so a body that was only reformatted still counts as holding the old one.
type StaleBodyValue = Readonly<{ value: string; account: boolean }>;
const ACCOUNT_SEPARATORS = "\\-\u2010-\u2015\u2212.";
const ACCOUNT_UNIT_PATTERNS = [
  new RegExp(`\\d+(?:[${ACCOUNT_SEPARATORS}]\\d+)*`, "g"),
  new RegExp(`\\d+(?:(?:[ \\t]*[${ACCOUNT_SEPARATORS}][ \\t]*|[ \\t]+)\\d+)*`, "g"),
];

function accountDigits(value: string) {
  return value.replace(/\D/g, "");
}

function sameStaleBodyValue(a: StaleBodyValue, b: StaleBodyValue) {
  if (a.value === b.value) return true;
  if (!a.account || !b.account) return false;
  const digits = accountDigits(a.value);
  return digits !== "" && digits === accountDigits(b.value);
}

function bodyHoldsStaleValue(body: string, stale: StaleBodyValue) {
  if (body.includes(stale.value)) return true;
  if (!stale.account) return false;
  const digits = accountDigits(stale.value);
  if (!digits) return false;
  // Whole number units only: digits elsewhere in the text are never joined into an account.
  return ACCOUNT_UNIT_PATTERNS.some((pattern) => (body.match(pattern) ?? []).some((unit) => accountDigits(unit) === digits));
}

function withoutDuplicateDecision(request: SendMessageDeliverySmsRequest): SendMessageDeliverySmsRequest {
  const { duplicateDecision, ...rest } = request;
  void duplicateDecision;
  return rest;
}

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
const BRANCH_TEMPLATE_LIST_FAILED_MESSAGE = "지점 템플릿 목록을 새로 불러오지 못해 발송할 수 없습니다. 다시 시도해 주세요.";

// Raised by the send mutation itself when the branch-template list is no longer current at the
// moment of dispatch. Nothing was sent, so it must not be treated as an API outcome.
class BranchTemplateListNotCurrentError extends Error {
  constructor() {
    super(BRANCH_TEMPLATE_LIST_FAILED_MESSAGE);
    this.name = "BranchTemplateListNotCurrentError";
  }
}

const PRICE_INPUTS_NOT_CURRENT_MESSAGE = "지역·서비스 기간 정보를 새로 확인하지 못해 발송할 수 없습니다. 다시 시도해 주세요.";
const PRICE_BODY_REVIEW_MESSAGE = "계좌나 금액이 새로 바뀌었어요. 본문을 확인해 주세요.";

// Raised right before dispatch when the price lookups no longer match what the draft was built from.
// Nothing was sent, so it is handled like the branch-template case above.
class PriceInputsNotCurrentError extends Error {
  constructor() {
    super(PRICE_INPUTS_NOT_CURRENT_MESSAGE);
    this.name = "PriceInputsNotCurrentError";
  }
}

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
const NO_PRICE_OPTIONS_BANK: BankAccountInfo[] = [];
const NO_PRICE_OPTIONS_VOUCHER: NonNullable<ReturnType<typeof useVoucherPriceInfos>["data"]> = [];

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

const normalizeVariableKey = (key: string) => key.replace(/[_\-\s]/g, "").toLowerCase();
const isVoucherTypeKey = (key: string) => ["type", "vouchertype"].includes(normalizeVariableKey(key));
const isServiceDurationKey = (key: string) => ["duration", "serviceduration"].includes(normalizeVariableKey(key));
const isServiceWeeksKey = (key: string) => ["weeks", "serviceweeks"].includes(normalizeVariableKey(key));

// Weeks follow from a duration in whole days that is canonical (digits only, no leading zero); any other
// duration has no weeks.
function weeksOfDuration(duration: string | undefined) {
  if (!duration || !/^[1-9]\d*$/.test(duration)) return "";
  const weeks = Math.floor(Number(duration) / 5);
  return weeks >= 1 ? String(weeks) : "";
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

// The template values that belong to one client, by every name getClientVariableValue answers to,
// plus the receipt link made for them.
const CLIENT_VARIABLE_KEYS = new Set([
  "name", "clientname", "mothername", "momname",
  "phone", "clientphone", "recipientphone",
  "address", "clientaddress",
  "servicedate", "startdate", "servicestartdate",
  "duedate", "birthduedate",
  "enddate", "serviceenddate",
  "birthday", "birthdate",
  "type", "vouchertype",
  "duration", "serviceduration",
  "weeks", "serviceweeks",
  "fullprice", "totalprice",
  "grant", "governmentgrant",
  "actualprice", "ownprice", "copayment",
  "primaryemployee", "primaryemployeename", "employee", "employeename",
  "secondaryemployee", "secondaryemployeename",
  "receipturl",
]);
// Filled from the account of an area. Without one, they are what staff typed.
const AREA_ACCOUNT_KEYS = new Set(["area", "bankName", "accNum"]);

function withoutClientValues(values: Record<string, string>, filledFromArea: boolean) {
  return Object.fromEntries(Object.entries(values).filter(([key]) =>
    !CLIENT_VARIABLE_KEYS.has(key.replace(/[_\-\s]/g, "").toLowerCase())
    && !(filledFromArea && AREA_ACCOUNT_KEYS.has(key))));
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
  const initialRecipient: RecipientChip | null = initialClient && initialClientPhone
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
  // The name a person typed (or cleared) in the name field, for a branch template. `null` means the
  // name follows the current recipient, so it can never outlive the recipient it came from.
  const [manualRecipientName, setManualRecipientName] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<RecipientChip[]>(() => initialRecipient ? [initialRecipient] : []);

  const [bodyOverride, setBodyOverride] = useState<string | null>(initialBody.trim() ? initialBody : null);
  const [templateVariableValues, setTemplateVariableValues] = useState<Record<string, string>>(() => {
    const values: Record<string, string> = {};
    if (initialClient) values.name = initialClient.name;
    return values;
  });
  const [priceInfoVoucherYear, setPriceInfoVoucherYear] = useState(DEFAULT_PRICE_INFO_YEAR);
  const [priceInfoArea, setPriceInfoArea] = useState("");
  // Whose values the template variables hold.
  const [valuesClientId, setValuesClientId] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // True once a send was attempted while something still stopped it; reveals each field's problem in its slot.
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [sendError, setSendError] = useState<NormalizedApiError | null>(null);
  const [sendRetryFingerprint, setSendRetryFingerprint] = useState<string | null>(null);
  const [batchReplayFingerprint, setBatchReplayFingerprint] = useState<string | null>(null);
  const [sendOutcomeLocked, setSendOutcomeLocked] = useState(false);

  const seededClientIdsRef = useRef<Set<number>>(new Set());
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
      const chip: RecipientChip = {
        id: `client-${initialClient.id}`,
        clientId: initialClient.id,
        name: initialClient.name,
        phone: formatRecipientPhone(phone),
        initial: getRecipientInitial(initialClient.name),
        tone: "primary",
      };
      queueMicrotask(() => {
        setRecipients((prev) => {
          if (prev.some((item) => item.clientId === initialClient.id)) return prev;
          return [chip, ...prev];
        });
      });
    } else {
      queueMicrotask(() => {
        setReceiverEntry((prev) => prev ?? {
          message: { text: CLIENT_WITHOUT_PHONE_SLOT_COPY, tone: "err" },
          receiver: "",
        });
      });
    }

    queueMicrotask(() => {
      setTemplateVariableValues((prev) => (prev.name ? prev : { ...prev, name: initialClient.name }));
      setValuesClientId((current) => current ?? initialClient.id);
    });
  }, [initialClient]);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(initialTemplateId);
  const [receiptLinkPreparation, setReceiptLinkPreparation] = useState<ReceiptLinkPreparation | null>(null);
  const [isReceiptLinkPreparing, setIsReceiptLinkPreparing] = useState(false);
  const [receiptLinkPreparationError, setReceiptLinkPreparationError] = useState<string | null>(null);
  // Counts service-end picks: the same mother picked again has her link prepared again.
  const [receiptLinkPick, setReceiptLinkPick] = useState(0);
  const ignoreNextPriceInfoSelectChangeRef = useRef(false);
  const priceSourceRef = useRef<PriceSources>(NO_PRICE_SOURCES);
  // The keys whose stored value was filled from the picked client, each by the exact key it is stored under.
  // Whatever staff chose or typed is not another client's data and survives the next pick.
  const clientValueKeysRef = useRef<ReadonlySet<string>>(NO_CLIENT_VALUE_KEYS);
  const releaseClientValueKeys = (keys: readonly string[]) => {
    clientValueKeysRef.current = new Set([...clientValueKeysRef.current].filter((key) => !keys.includes(key)));
  };
  // Figures a refreshed lookup replaced while the body held hand-edited text: that text is kept, and
  // the body must be reviewed until none of the old figures remain in it.
  const [staleBodyValues, setStaleBodyValues] = useState<readonly StaleBodyValue[]>([]);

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

  // A branch template's name is the typed name, or else the name of the one saved client who is the
  // only recipient. It is derived from the current recipients on every render, never copied.
  const automaticRecipientName = recipients.length === 1 && recipients[0]?.clientId != null
    ? recipients[0].name
    : "";
  const effectiveRecipientName = manualRecipientName ?? automaticRecipientName;
  const branchTemplateVariableValues = useMemo<Record<string, string>>(
    () => ({ ...templateVariableValues, name: effectiveRecipientName }),
    [effectiveRecipientName, templateVariableValues],
  );

  const bankAccountQuery = useBankAccountInfos();
  const voucherPriceQuery = useVoucherPriceInfos(
    selectedTemplateId === PRICE_INFO_TEMPLATE_ID ? templateVariableValues.type ?? "" : "",
    priceInfoVoucherYear,
  );
  // A failed lookup shows no stale rows; a retry counts as loading again until it settles.
  const bankAccountInfos = bankAccountQuery.isError ? NO_PRICE_OPTIONS_BANK : bankAccountQuery.data ?? NO_PRICE_OPTIONS_BANK;
  const voucherPriceInfos = voucherPriceQuery.isError ? NO_PRICE_OPTIONS_VOUCHER : voucherPriceQuery.data ?? NO_PRICE_OPTIONS_VOUCHER;
  const isBankAccountInfosLoading = Boolean(bankAccountQuery.isLoading || (bankAccountQuery.isError && bankAccountQuery.isFetching));
  const isVoucherPriceInfosLoading = Boolean(voucherPriceQuery.isLoading || (voucherPriceQuery.isError && voucherPriceQuery.isFetching));
  const isBankAccountInfosFailed = Boolean(bankAccountQuery.isError) && !isBankAccountInfosLoading;
  const isVoucherPriceInfosFailed = Boolean(voucherPriceQuery.isError) && !isVoucherPriceInfosLoading;
  const isBankAccountInfosEmpty = !isBankAccountInfosLoading && !isBankAccountInfosFailed
    && bankAccountInfos.length === 0 && Boolean(bankAccountQuery.data);
  const isVoucherPriceInfosEmpty = !isVoucherPriceInfosLoading && !isVoucherPriceInfosFailed
    && Boolean(templateVariableValues.type) && Boolean(voucherPriceQuery.data) && voucherPriceInfos.length === 0;
  // A refresh that failed (or is being retried) leaves the earlier choice without a trustworthy source,
  // and a refreshed list may no longer contain it: neither may be sent.
  const isBankAccountInfosRetrying = Boolean(bankAccountQuery.isError) && isBankAccountInfosLoading;
  const isVoucherPriceInfosRetrying = Boolean(voucherPriceQuery.isError) && isVoucherPriceInfosLoading;
  const isPriceInfoAreaStale = Boolean(priceInfoArea) && !isBankAccountInfosLoading && !isBankAccountInfosFailed
    && bankAccountInfos.length > 0 && !bankAccountInfos.some((bankAccount) => bankAccount.area === priceInfoArea);
  const isPriceInfoDurationStale = Boolean(templateVariableValues.duration) && !isVoucherPriceInfosLoading
    && !isVoucherPriceInfosFailed && voucherPriceInfos.length > 0
    && !voucherPriceInfos.some((voucher) => voucher.duration === templateVariableValues.duration);

  const templateOptions = useMemo<TemplateOption[]>(() => {
    const greetingVariables = normalizeTemplateVariables(
      greetingSystemTemplate?.requiredVariables,
      greetingSystemTemplate?.customVariables,
      greetingSystemTemplate?.content,
    );
    const greetingOption: TemplateOption = {
      id: GREETING_TEMPLATE_ID,
      name: greetingSystemTemplate?.name ?? "인사 메시지",
      body: greetingSystemTemplate?.content
        ? renderTemplateWithValues(greetingSystemTemplate.content, greetingVariables, templateVariableValues, GREETING_TEMPLATE_ID)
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
      body: serviceInfoSystemTemplate?.content
        ? renderTemplateWithValues(
          serviceInfoSystemTemplate.content,
          serviceInfoVariables,
          templateVariableValues,
          SERVICE_INFO_TEMPLATE_ID,
        )
        : serviceInfoMsgTemplate({ name: templateVariableValues.name?.trim() ?? "" }),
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
      body: infoSystemTemplate?.content
        ? renderTemplateWithValues(infoSystemTemplate.content, infoVariables, templateVariableValues, INFO_TEMPLATE_ID)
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
      body: priceInfoSystemTemplate?.content
        ? renderTemplateWithValues(
          priceInfoSystemTemplate.content,
          priceInfoVariables,
          templateVariableValues,
          PRICE_INFO_TEMPLATE_ID,
        )
        : getPriceInfoFallbackBody(priceInfoVariables, templateVariableValues),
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
      body: reminderSystemTemplate?.content
        ? renderTemplateWithValues(
          reminderSystemTemplate.content,
          reminderVariables,
          templateVariableValues,
          REMINDER_TEMPLATE_ID,
        )
        : reminderMsgTemplate({ name: templateVariableValues.name?.trim() ?? "" }),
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
      body: thanksSystemTemplate?.content
        ? renderTemplateWithValues(
          thanksSystemTemplate.content,
          thanksVariables,
          templateVariableValues,
          THANKS_TEMPLATE_ID,
        )
        : thanksMsgTemplate({ name: templateVariableValues.name?.trim() ?? "" }),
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
      body: contractReminderSystemTemplate?.content
        ? renderTemplateWithValues(
          contractReminderSystemTemplate.content,
          contractReminderVariables,
          templateVariableValues,
          CONTRACT_REMINDER_TEMPLATE_ID,
        )
        : contractReminderMsgTemplate({ name: templateVariableValues.name?.trim() ?? "" }),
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
      body: surveySystemTemplate?.content
        ? renderTemplateWithValues(
          surveySystemTemplate.content,
          surveyVariables,
          templateVariableValues,
          SURVEY_TEMPLATE_ID,
        )
        : surveyMsgTemplate({ name: templateVariableValues.name?.trim() ?? "" }),
      variables: surveyVariables,
    };
    const serviceEndNoticeOption: TemplateOption | null = serviceEndNoticeSystemTemplate
      ? {
          id: SERVICE_END_NOTICE_TEMPLATE_ID,
          name: serviceEndNoticeSystemTemplate.name,
          body: renderTemplateWithValues(
            serviceEndNoticeSystemTemplate.content,
            normalizeTemplateVariables(
              serviceEndNoticeSystemTemplate.requiredVariables,
              serviceEndNoticeSystemTemplate.customVariables,
              serviceEndNoticeSystemTemplate.content,
            ),
            templateVariableValues,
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
      body: renderTemplateWithValues(
        template.content,
        normalizeTemplateVariables([], [], template.content),
        branchTemplateVariableValues,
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
        ...(supported ?? { id: template.templateKey, body: template.content, variables: [], disabled: true }),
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
    branchTemplateVariableValues,
    greetingSystemTemplate,
    systemTemplatesQuery.data,
    infoSystemTemplate,
    priceInfoSystemTemplate,
    reminderSystemTemplate,
    serviceInfoSystemTemplate,
    serviceEndNoticeSystemTemplate,
    contractReminderSystemTemplate,
    surveySystemTemplate,
    templateVariableValues,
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
  // A deep link (?template=<id>) can name a branch template whose list has not arrived yet. Until
  // the list answers, the choice is still being resolved: it is neither "직접 작성" nor unsupported.
  const isTemplateAwaitingList = selectedTemplateId !== CUSTOM_TEMPLATE_ID
    && !selectedSystemTemplateQuery
    && selectedTemplate === CUSTOM_TEMPLATE_OPTION
    && !(SYSTEM_TEMPLATE_KEYS as readonly string[]).includes(selectedTemplateId)
    && userTemplates === undefined
    && !isUserTemplatesError;
  const isUnsupportedTemplate = selectedTemplateId !== CUSTOM_TEMPLATE_ID && !isTemplateAwaitingList && (
    (!selectedSystemTemplateQuery && selectedTemplate === CUSTOM_TEMPLATE_OPTION) || Boolean(selectedTemplate.disabled)
  );
  // A named choice the list does not resolve (missing id, or a list that failed) is not "직접 작성":
  // the selector shows its own placeholder instead of the custom option.
  const isTemplateUnresolved = selectedTemplateId !== CUSTOM_TEMPLATE_ID
    && !isTemplateAwaitingList
    && !selectedSystemTemplateQuery
    && selectedTemplate === CUSTOM_TEMPLATE_OPTION;
  // A branch template that came from a cached list is only sendable while that list is current:
  // a failed or in-flight refresh keeps the choice visible but locks sending.
  const isBranchTemplateSelected = selectedTemplate.templateRef?.kind === "branch";
  const isBranchListFailed = isBranchTemplateSelected && isUserTemplatesError;
  const isBranchListRefreshing = isBranchTemplateSelected && !isBranchListFailed && isUserTemplatesFetching;
  // The name row and the variable rows of a branch template are not known while its list loads, and a
  // refresh of a cached list can add them at any time. Their space and the receiver control are kept
  // for as long as a branch template is chosen, so nothing above the body moves or remounts.
  const reservesTemplateFields = selectedTemplateId !== CUSTOM_TEMPLATE_ID
    && !selectedSystemTemplateQuery
    && !(SYSTEM_TEMPLATE_KEYS as readonly string[]).includes(selectedTemplateId);
  const templateReadinessError = isUnsupportedTemplate
    ? "이 템플릿은 직접 발송할 수 없습니다."
    : isBranchListFailed
      ? BRANCH_TEMPLATE_LIST_FAILED_MESSAGE
      : isTemplateAwaitingList
        || isBranchListRefreshing
        || (selectedSystemTemplateQuery && !isBranchTemplateReady(selectedSystemTemplateQuery))
        ? BRANCH_TEMPLATE_READINESS_MESSAGE
        : null;
  // Duplicate-check completion and confirmation approval run after the submit-time check, so they
  // read the current readiness through a ref instead of the render that started them.
  const templateReadinessErrorRef = useRef(templateReadinessError);
  templateReadinessErrorRef.current = templateReadinessError;
  // The render-time value above lags a query state change until React commits it. This reads the
  // cache itself, synchronously, so a failed or refreshing list blocks a branch-template send even
  // before the error has rendered. A branch ref is sendable only while the list is a settled
  // success that still contains its id.
  const isBranchTemplateListCurrent = (requests: ReadonlyArray<{ templateRef?: MessageDeliverySmsTemplateRef }>) => {
    // Non-branch sends never depend on the branch list, so its cache is not read for them.
    if (!requests.some(({ templateRef }) => templateRef?.kind === "branch")) return true;
    const state = queryClient.getQueryState<MessageTemplate[]>(templateQueryKeys.lists());
    return requests.every(({ templateRef }) => templateRef?.kind !== "branch" || (
      state?.status === "success"
      && state.fetchStatus === "idle"
      && Boolean(state.data?.some((template) => String(template.id) === templateRef.id))
    ));
  };
  const selectedTemplateVariables = selectedTemplate.variables;
  const recipientNameVariable = selectedTemplateVariables.find((variable) => variable.key === "name");
  // Delivery is derived from the shared system-template contract. In
  // particular, SERVICE_END_NOTICE can never fall through to generic SMS if
  // its UI option is renamed or another system-template key is introduced.
  const selectedTemplateDeliveryMode = resolveSelectedTemplateDeliveryMode(selectedTemplateId);
  const isServiceEndNoticeSelected = selectedTemplateDeliveryMode === "receipt-link";
  const locale = useLocale();
  // Only the plain phone input is checked as a phone while typing; the client
  // search box also takes names, so it reports problems only when Enter adds a number.
  const isReceiverPhoneInput = Boolean(recipientNameVariable) && !isServiceEndNoticeSelected && !reservesTemplateFields;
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
  const body = bodyOverride ?? selectedTemplate.body;
  // The body the template would fill in is not known yet; anything already written stays as it is.
  const isBodyAwaitingTemplate = isTemplateAwaitingList && bodyOverride === null;
  // The server takes a client's id only with their stored number, which is what their chip carries.
  const payloadClientId = recipients.length === 1 ? recipients[0]?.clientId ?? null : null;
  const payloadRecipientName = useMemo(() => {
    if (recipients.length === 1) {
      return recipients[0]?.name ?? "";
    }

    return "";
  }, [recipients]);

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
        setValuesClientId(selectedClientId);
        setRecipients((current) => current.map((recipient) => ({
          ...recipient,
          name: data.clientName,
          phone: formatRecipientPhone(recipientPhone),
          initial: getRecipientInitial(data.clientName),
        })));
        setTemplateVariableValues((current) => ({
          ...current,
          name: data.clientName,
          clientName: data.clientName,
          phone: recipientPhone,
          receiptUrl: data.receiptUrl,
        }));
        setBodyOverride(null);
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

  const sendPayloads = useMemo<SendMessageDeliverySmsRequest[]>(() => {
    const message = body.trim();
    const base: SendMessageDeliverySmsRequest = {
      receiver: receiverPayload,
      message,
      triggerType: "immediate",
      msgType: "AUTO",
      ...(shouldSendAsLms(message) ? { title: getLmsTitle(selectedTemplate) } : {}),
    };
    if (!selectedTemplate.templateRef) {
      return [{
        ...base,
        ...(payloadClientId !== null ? { clientId: payloadClientId } : {}),
        ...(payloadRecipientName.trim() ? { recipientName: payloadRecipientName.trim() } : {}),
      }];
    }
    return recipients.map(recipient => ({
      ...base,
      templateRef: selectedTemplate.templateRef,
      receiver: recipient.phone,
      ...(recipient.clientId !== null ? { clientId: recipient.clientId } : {}),
      ...(recipient.name.trim() ? { recipientName: recipient.name.trim() } : {}),
    }));
  }, [body, payloadClientId, payloadRecipientName, receiverPayload, recipients, selectedTemplate]);
  const sendPayloadFingerprint = useMemo(
    () => stablePayloadFingerprint({ requests: sendPayloads, branchId, authUserId: authUser?.id, templateId: selectedTemplateId }),
    [sendPayloads, branchId, authUser?.id, selectedTemplateId],
  );

  const currentDraftRef = useRef(sendPayloadFingerprint);
  currentDraftRef.current = sendPayloadFingerprint;
  useEffect(() => {
    setDuplicateConfirmation(null);
  }, [sendPayloadFingerprint]);

  const showVariableHint = useMemo(() => hasUnreplacedVariables(body), [body]);
  const isPriceInfoTemplateSelected = selectedTemplate.id === PRICE_INFO_TEMPLATE_ID;
  const selectedPriceInfoSummary = useMemo(() => {
    if (!isPriceInfoTemplateSelected) {
      return null;
    }

    const fullPrice = templateVariableValues.fullPrice?.trim();
    const grant = templateVariableValues.grant?.trim();
    const actualPrice = templateVariableValues.actualPrice?.trim();
    const bankName = templateVariableValues.bankName?.trim();
    const accNum = templateVariableValues.accNum?.trim();

    if (!fullPrice && !grant && !actualPrice && !bankName && !accNum) {
      return null;
    }

    return { fullPrice, grant, actualPrice, bankName, accNum };
  }, [isPriceInfoTemplateSelected, templateVariableValues]);

  // The price lists decide what a send may contain. A failed, retrying, empty or outdated lookup stops
  // the send and keeps its own explanation, ahead of the generic "required" notice.
  const priceLookupIssue = useMemo((): ValidationIssue | null => {
    if (!isPriceInfoTemplateSelected) return null;
    if (isVoucherPriceInfosRetrying) {
      return { field: { variable: "duration" }, message: "서비스 기간을 불러오는 중이에요. 잠시 후 다시 시도해 주세요.", short: "불러오는 중이에요" };
    }
    if (isVoucherPriceInfosFailed) {
      return { field: { variable: "duration" }, message: "서비스 기간을 불러오지 못했어요. 다시 시도해 주세요.", short: "불러오지 못했어요" };
    }
    if (isVoucherPriceInfosEmpty) {
      return { field: { variable: "duration" }, message: "선택할 서비스 기간이 없어요.", short: "선택할 기간이 없어요" };
    }
    if (isPriceInfoDurationStale) {
      return { field: { variable: "duration" }, message: "서비스 기간을 다시 선택해 주세요.", short: "다시 선택해 주세요" };
    }
    if (isBankAccountInfosRetrying) {
      return { field: { variable: "bankAccount" }, message: "지역을 불러오는 중이에요. 잠시 후 다시 시도해 주세요.", short: "불러오는 중이에요" };
    }
    if (isBankAccountInfosFailed) {
      return { field: { variable: "bankAccount" }, message: "지역을 불러오지 못했어요. 다시 시도해 주세요.", short: "불러오지 못했어요" };
    }
    if (isBankAccountInfosEmpty) {
      return { field: { variable: "bankAccount" }, message: "등록된 지역이 없어요.", short: "등록된 지역이 없어요" };
    }
    if (isPriceInfoAreaStale) {
      return { field: { variable: "bankAccount" }, message: "지역을 다시 선택해 주세요.", short: "다시 선택해 주세요" };
    }
    return null;
  }, [
    isBankAccountInfosEmpty,
    isBankAccountInfosFailed,
    isBankAccountInfosRetrying,
    isPriceInfoAreaStale,
    isPriceInfoDurationStale,
    isPriceInfoTemplateSelected,
    isVoucherPriceInfosEmpty,
    isVoucherPriceInfosFailed,
    isVoucherPriceInfosRetrying,
  ]);
  // Duplicate-check completion and approval read this through a ref, like the template readiness.
  const priceLookupIssueRef = useRef(priceLookupIssue);
  priceLookupIssueRef.current = priceLookupIssue;
  const priceBodyIssue = useMemo((): ValidationIssue | null => (
    isPriceInfoTemplateSelected && bodyOverride !== null && staleBodyValues.some((stale) => bodyHoldsStaleValue(bodyOverride, stale))
      ? { field: "body", message: PRICE_BODY_REVIEW_MESSAGE, short: "본문을 확인해 주세요" }
      : null
  ), [bodyOverride, isPriceInfoTemplateSelected, staleBodyValues]);
  const priceBodyIssueRef = useRef(priceBodyIssue);
  priceBodyIssueRef.current = priceBodyIssue;
  useEffect(() => {
    if (bodyOverride === null && staleBodyValues.length > 0) setStaleBodyValues([]);
  }, [bodyOverride, staleBodyValues]);
  // What a send would use, read synchronously by the send steps instead of the last render.
  const priceSendInputsRef = useRef({
    active: false, area: "", type: "", year: priceInfoVoucherYear, duration: "",
    bankName: "", accNum: "", fullPrice: "", grant: "", actualPrice: "",
  });
  priceSendInputsRef.current = {
    active: isPriceInfoTemplateSelected,
    area: priceInfoArea,
    type: templateVariableValues.type ?? "",
    year: priceInfoVoucherYear,
    duration: templateVariableValues.duration ?? "",
    bankName: templateVariableValues.bankName ?? "",
    accNum: templateVariableValues.accNum ?? "",
    fullPrice: templateVariableValues.fullPrice ?? "",
    grant: templateVariableValues.grant ?? "",
    actualPrice: templateVariableValues.actualPrice ?? "",
  };
  // Reads the lookup cache itself, like isBranchTemplateListCurrent: a lookup that failed or is
  // refreshing, or a refreshed list that no longer matches the chosen region or period, stops a send
  // before the render has caught up. An absent cache entry is no evidence of a problem.
  const arePriceInputsCurrent = (input: Omit<PriceSnapshot, "sources" | "bankState" | "voucherState">, sources: PriceSources) => {
    if (input.area) {
      const bank = queryClient.getQueryState<BankAccountInfo[]>(voucherQueryKeys.bankAccountInfos);
      if (bank) {
        if (bank.status !== "success" || bank.fetchStatus !== "idle") return false;
        const selected = bank.data?.find((bankAccount) => bankAccount.area === input.area);
        if (!selected || (selected.bankName ?? "") !== input.bankName || (selected.accNum ?? "") !== input.accNum) return false;
      }
    }
    if (input.type) {
      const voucher = queryClient.getQueryState<VoucherPriceInfo[]>(voucherQueryKeys.voucherPriceInfos(input.type, input.year));
      if (voucher) {
        if (voucher.status !== "success" || voucher.fetchStatus !== "idle") return false;
        if (input.duration) {
          const selected = voucher.data?.find((row) => row.duration === input.duration);
          if (!selected) return false;
          if (PRICE_AMOUNT_KEYS.some((key) => sources[key] === "list" && formatCurrencyVariable(selected[key]) !== input[key])) return false;
        }
      }
    }
    return true;
  };
  const isPriceLookupCurrent = () => {
    const input = priceSendInputsRef.current;
    return !input.active || arePriceInputsCurrent(input, priceSourceRef.current);
  };
  // The lookup states a request is built from, captured when it is approved for sending.
  const capturePriceSnapshot = (): PriceSnapshot | null => {
    const input = priceSendInputsRef.current;
    if (!input.active) return null;
    return {
      area: input.area,
      type: input.type,
      year: input.year,
      duration: input.duration,
      bankName: input.bankName,
      accNum: input.accNum,
      fullPrice: input.fullPrice,
      grant: input.grant,
      actualPrice: input.actualPrice,
      sources: priceSourceRef.current,
      bankState: input.area ? queryClient.getQueryState<BankAccountInfo[]>(voucherQueryKeys.bankAccountInfos) : undefined,
      voucherState: input.type
        ? queryClient.getQueryState<VoucherPriceInfo[]>(voucherQueryKeys.voucherPriceInfos(input.type, input.year))
        : undefined,
    };
  };
  // A request resumed later is checked against the states it was approved with, not the current form:
  // any refresh, failure or refetch of those lookups since then means its figures are no longer vouched for.
  const isPriceSnapshotCurrent = (snapshot: PriceSnapshot | null) => {
    if (!snapshot) return true;
    if (snapshot.area && queryClient.getQueryState<BankAccountInfo[]>(voucherQueryKeys.bankAccountInfos) !== snapshot.bankState) return false;
    if (snapshot.type
      && queryClient.getQueryState<VoucherPriceInfo[]>(voucherQueryKeys.voucherPriceInfos(snapshot.type, snapshot.year)) !== snapshot.voucherState) return false;
    return arePriceInputsCurrent(snapshot, snapshot.sources);
  };
  const isPriceSendBlocked = () => Boolean(priceLookupIssueRef.current || priceBodyIssueRef.current) || !isPriceLookupCurrent();

  // The first thing that stops a send, and the field it belongs to. Each field
  // shows its own problem in its label-row slot (`short` is the one-line copy
  // for that slot); only "form" problems have no field to sit in.
  const validationIssue = useMemo((): ValidationIssue | null => {
    if (selectedTemplateDeliveryMode === "service-feedback-link") {
      return {
        field: "template",
        message: "제공기록지 링크는 서비스 기록지 화면에서 준비한 뒤 발송해 주세요.",
        short: "기록지 화면에서 보내 주세요",
      };
    }
    if (templateReadinessError) {
      return { field: "template", message: templateReadinessError, short: isUnsupportedTemplate ? templateReadinessError : isBranchListFailed ? "템플릿을 새로 불러오지 못했어요" : "템플릿을 불러오는 중이에요" };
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
    if (priceLookupIssue) return priceLookupIssue;
    const missingVariable = selectedTemplateVariables.find(
      (variable) => variable.required && !(isBranchTemplateSelected ? branchTemplateVariableValues : templateVariableValues)[variable.key]?.trim(),
    );
    if (missingVariable) {
      return {
        field: { variable: missingVariable.key },
        message: `${missingVariable.label} 입력이 필요합니다.`,
        short: "입력해 주세요",
      };
    }
    if (priceBodyIssue) return priceBodyIssue;
    if (!body.trim()) return { field: "body", message: "메시지 본문을 입력해 주세요.", short: "본문을 입력해 주세요" };
    if (body.length > MAX_BODY) {
      return {
        field: "body",
        message: `본문은 최대 ${MAX_BODY}자까지 입력할 수 있습니다.`,
        short: `최대 ${MAX_BODY}자`,
      };
    }
    return null;
  }, [
    body,
    branchTemplateVariableValues,
    isBranchListFailed,
    isBranchTemplateSelected,
    isReceiptLinkPreparing,
    isServiceEndNoticeSelected,
    isUnsupportedTemplate,
    priceBodyIssue,
    priceLookupIssue,
    receiptLinkPreparation,
    receiptLinkPreparationError,
    receiverPayload,
    recipientCount,
    selectedTemplateVariables,
    selectedTemplateDeliveryMode,
    serviceEndClientId,
    serviceEndRecipientPhone,
    serviceEndSelectionKey,
    templateReadinessError,
    templateVariableValues,
  ]);
  const validationError = validationIssue?.message ?? null;

  // A service-end notice shows its problems as soon as they exist (its form is
  // otherwise read-only); every other template waits for a blocked send.
  const showValidationIssues = isServiceEndNoticeSelected || submitAttempted;
  const variableSlotKey = (key: string): string =>
    (selectedTemplate.id === PRICE_INFO_TEMPLATE_ID ? PRICE_INFO_ROW_BY_VARIABLE[key] : undefined) ?? key;
  const renderedVariableKeys = new Set<string>([
    ...renderedTemplateVariables.map((variable) => variable.key),
    ...(recipientNameVariable && !isServiceEndNoticeSelected ? ["name"] : []),
    ...(selectedTemplate.id === PRICE_INFO_TEMPLATE_ID ? ["type", "duration", "bankAccount"] : []),
  ]);
  const issueField = validationIssue?.field;
  const issueHasSlot = issueField === undefined
    || (typeof issueField === "string"
      ? issueField !== "form"
      : renderedVariableKeys.has(variableSlotKey(issueField.variable)));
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
      const results = await Promise.allSettled(submission.requests.map(async payload => {
        const key = payload.idempotencyKey!;
        const accepted = submission.accepted.get(key);
        if (accepted) return accepted;
        // Final defense: checked synchronously right before the POST, with no await in between.
        if (!isBranchTemplateListCurrent([payload])) throw new BranchTemplateListNotCurrentError();
        if (!isPriceSnapshotCurrent(submission.priceSnapshot)) throw new PriceInputsNotCurrentError();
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
      setReceiver("");
      setRecipientNameInputValue("");
      setManualRecipientName(null);
      setRecipients([]);
      setTemplateVariableValues({});
      setValuesClientId(null);
      setPriceInfoArea("");
      setBodyOverride(null);
      priceSourceRef.current = NO_PRICE_SOURCES;
      clientValueKeysRef.current = NO_CLIENT_VALUE_KEYS;
      submissionRef.current = null;
      recipientRequestKeys.current.clear();
      setReceiptLinkPreparation(null);
    },
    onError: async (err, submission) => {
      if (err instanceof BranchTemplateListNotCurrentError || err instanceof PriceInputsNotCurrentError) {
        // Nothing was dispatched: keep the draft, the idempotency keys and any accepted requests, and
        // leave the outcome and retry locks untouched so a refreshed list can be resubmitted.
        setDuplicateConfirmation(null);
        setSuccessMessage(null);
        setSubmitAttempted(true);
        setErrorMessage(err instanceof PriceInputsNotCurrentError ? PRICE_INPUTS_NOT_CURRENT_MESSAGE : BRANCH_TEMPLATE_LIST_FAILED_MESSAGE);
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
          await checkDuplicates(submission, true);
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
    onSettled: () => {
      inFlightRef.current = false;
    },
  });

  const checkDuplicates = async (submission: SmsSubmission, requireConfirmation = false) => {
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
      if (currentDraftRef.current !== submission.fingerprint) return;
      // The list went stale or failed while the check ran: keep the draft and do not dispatch.
      if (
        templateReadinessErrorRef.current || isPriceSendBlocked() || !isPriceSnapshotCurrent(submission.priceSnapshot)
        || !isBranchTemplateListCurrent(submission.requests)
      ) {
        setDuplicateConfirmation(null);
        setSubmitAttempted(true);
        if (!priceLookupIssueRef.current && !priceBodyIssueRef.current && !isPriceSnapshotCurrent(submission.priceSnapshot)) setErrorMessage(PRICE_INPUTS_NOT_CURRENT_MESSAGE);
        return;
      }
      setSendError(null);
      setSendRetryFingerprint(null);
      if (requireConfirmation || checks.some(({ check }) => check.matchIds.length > 0)) {
        setShownDuplicateDescription(describeDuplicateConfirmation(checks));
        setDuplicateConfirmation({ submission, checks });
      } else {
        inFlightRef.current = true;
        mutationStarted = true;
        sendMutation.mutate(submission);
      }
    } catch (error) {
      setErrorMessage(getUserErrorMessage(error));
    } finally {
      setIsDuplicateChecking(false);
      // A mutation retains the synchronous lock until onSettled.
      if (!mutationStarted) inFlightRef.current = false;
    }
  };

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

    setRecipients((current) => [...current, ...filteredRecipients]);
    setReceiver("");
    clearReceiverEntryError();
    setErrorMessage(null);
    return true;
  };

  const handleClientRecipientSelect = (_clientId: number | null, client: Client | null) => {
    if (!client) {
      return;
    }

    // Choosing a row writes its name into the name box and the text before the pick can be
    // refused, so a refusal puts back what belongs to the recipients. With none, the name
    // stays for a number typed next.
    const undoRefusedPick = () => {
      if (!recipientNameVariable || recipients.length === 0) return;
      const shown = recipients.find((item) => item.clientId !== null && item.clientId === valuesClientId);
      setRecipientNameInputValue("");
      // A branch template's name follows the recipients again: the typed query the pick left behind goes,
      // and with several recipients there is no automatic name to put back.
      setManualRecipientName(null);
      setTemplateVariableValues((current) => ({ ...current, name: shown?.name ?? "" }));
    };

    const normalizedPhone = normalizeKoreanPhoneDigits(client.phone);
    if (!normalizedPhone) {
      setReceiverEntryError({ text: CLIENT_WITHOUT_PHONE_SLOT_COPY, tone: "err" });
      undoRefusedPick();
      return;
    }

    if (!isServiceEndNoticeSelected && recipients.length >= MAX_RECIPIENTS) {
      setReceiverEntryError({ text: RECIPIENT_LIMIT_SLOT_COPY, tone: "err" });
      undoRefusedPick();
      return;
    }

    const selectedRecipient: RecipientChip = {
      id: `client-${client.id}`,
      clientId: client.id,
      name: client.name,
      phone: formatRecipientPhone(normalizedPhone),
      initial: getRecipientInitial(client.name),
      tone: "primary",
    };
    let wasAdded: boolean;
    if (isServiceEndNoticeSelected) {
      setReceiptLinkPreparation(null);
      setReceiptLinkPreparationError(null);
      setIsReceiptLinkPreparing(true);
      setReceiptLinkPick((count) => count + 1);
      setRecipients([selectedRecipient]);
      setReceiver("");
      clearReceiverEntryError();
      setErrorMessage(null);
      wasAdded = true;
    } else {
      wasAdded = addRecipientChips([selectedRecipient]);
    }
    if (!wasAdded) {
      undoRefusedPick();
      return;
    }

    setRecipientNameInputValue("");
    // Another client's values never outlive the pick: what this one lacks stays empty.
    const replacesValues = client.id !== valuesClientId;
    setValuesClientId(client.id);
    if (replacesValues) setPriceInfoArea("");
    if (selectedTemplate.id === PRICE_INFO_TEMPLATE_ID) {
      ignoreNextPriceInfoSelectChangeRef.current = true;
      window.setTimeout(() => {
        ignoreNextPriceInfoSelectChangeRef.current = false;
      }, 0);
      if (
        client.areaId &&
        bankAccountInfos.some((bankAccount) => bankAccount.area === client.areaId)
      ) {
        setPriceInfoArea(client.areaId);
      }
    }
    // A picked client puts the name back to following the current recipient.
    setManualRecipientName(null);
    // Each figure keeps its own source: only what the client actually fills becomes the client's. A client who
    // changes the voucher type or period leaves the earlier figures without a source, so they are cleared and,
    // while a period stands, taken from the list again.
    const clientPriceUpdates = selectedTemplate.id === PRICE_INFO_TEMPLATE_ID
      ? getClientPriceInfoVariableUpdates(client, bankAccountInfos)
      : null;
    // What stays of the earlier values is decided by the exact key each is stored under: a value staff chose
    // or typed stays through a pick that replaces the client, one the earlier client filled does not.
    const ownedKeys = clientValueKeysRef.current;
    const staysThroughPick = (key: string) => !replacesValues || !ownedKeys.has(key);
    // The type and the period that survive the pick, and the weeks that follow from that period.
    const effectiveType = clientPriceUpdates
      ? clientPriceUpdates.type || (staysThroughPick("type") ? templateVariableValues.type ?? "" : "")
      : "";
    const effectiveDuration = clientPriceUpdates
      ? clientPriceUpdates.duration || (staysThroughPick("duration") ? templateVariableValues.duration ?? "" : "")
      : "";
    const effectiveWeeks = weeksOfDuration(effectiveDuration);
    const weeksKeys = clientPriceUpdates
      ? ["weeks", ...Object.keys(templateVariableValues).filter((key) => key !== "weeks" && isServiceWeeksKey(key))]
      : [];
    const clearedPriceKeys: PriceAmountKey[] = [];
    const keptAmountKeys = new Set<PriceAmountKey>();
    if (clientPriceUpdates) {
      // Each amount is the client's own, or taken from the list for the pair that survives. Amounts that
      // belonged to another pair or another client are cleared; a list amount of an unchanged pair stays.
      const nextSources = { ...priceSourceRef.current };
      const isPairChanged = effectiveType !== (templateVariableValues.type ?? "")
        || effectiveDuration !== (templateVariableValues.duration ?? "");
      PRICE_AMOUNT_KEYS.forEach((key) => {
        if (clientPriceUpdates[key]) {
          nextSources[key] = "client";
          return;
        }
        const isEarlierClients = priceSourceRef.current[key] === "client" || ownedKeys.has(key);
        if (isPairChanged || (replacesValues && isEarlierClients)) {
          nextSources[key] = effectiveDuration ? "list" : null;
          clearedPriceKeys.push(key);
        } else if (replacesValues) {
          nextSources[key] = effectiveDuration ? "list" : null;
          if (priceSourceRef.current[key] === "list") keptAmountKeys.add(key);
        }
      });
      priceSourceRef.current = nextSources;
    }
    // The keys this pick fills from the client are the client's; with the client replaced, nothing else is.
    const filledKeys = new Set<string>();
    selectedTemplateVariables.forEach((variable) => {
      const value = selectedTemplate.id === PRICE_INFO_TEMPLATE_ID
        ? getClientPriceInfoVariableValue(variable.key, client)
        : getClientVariableValue(variable.key, client);
      if (value) filledKeys.add(variable.key);
    });
    if (clientPriceUpdates) {
      Object.entries(clientPriceUpdates).forEach(([key, value]) => { if (value) filledKeys.add(key); });
      // Weeks come from the period that survives: the client's only if the client supplied it.
      weeksKeys.forEach((key) => filledKeys.delete(key));
      if (clientPriceUpdates.duration) weeksKeys.forEach((key) => filledKeys.add(key));
    } else {
      // Another template's pick fills the amounts from the client too: they are no longer the list's.
      PRICE_AMOUNT_KEYS.forEach((key) => {
        if (filledKeys.has(key)) priceSourceRef.current = { ...priceSourceRef.current, [key]: "client" };
        else if (replacesValues) priceSourceRef.current = { ...priceSourceRef.current, [key]: null };
      });
    }
    clientValueKeysRef.current = new Set([...(replacesValues ? [] : ownedKeys), ...filledKeys]);
    setTemplateVariableValues((current) => {
      const nextValues = replacesValues
        ? withoutClientValues(current, priceInfoArea !== "")
        : { ...current };
      if (clientPriceUpdates && replacesValues) {
        Object.keys(current).forEach((key) => {
          if (!current[key]) return;
          const isStaffsFigure = (isVoucherTypeKey(key) || isServiceDurationKey(key)) && !ownedKeys.has(key);
          if (isStaffsFigure || keptAmountKeys.has(key as PriceAmountKey)) nextValues[key] = current[key];
        });
      }

      selectedTemplateVariables.forEach((variable) => {
        const value = selectedTemplate.id === PRICE_INFO_TEMPLATE_ID
          ? getClientPriceInfoVariableValue(variable.key, client)
          : getClientVariableValue(variable.key, client);
        if (value) {
          nextValues[variable.key] = value;
        }
      });

      if (clientPriceUpdates) {
        clearedPriceKeys.forEach((key) => { nextValues[key] = ""; });
        Object.entries(clientPriceUpdates).forEach(([key, value]) => {
          if (value) {
            nextValues[key] = value;
          }
        });
        // Whatever name the weeks are stored under, they follow the period that survives, never an earlier one.
        if (replacesValues || effectiveDuration) weeksKeys.forEach((key) => { nextValues[key] = effectiveWeeks; });
      }

      return nextValues;
    });
    // Nothing the template would fill in is known yet, so what the person has typed stays theirs.
    if (!isTemplateAwaitingList) setBodyOverride(null);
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

    addRecipientChips(
      normalizedPhones.map((phone) => ({
        id: `manual-${normalizeKoreanPhoneDigits(phone)}`,
        clientId: null,
        name: formatRecipientPhone(phone),
        phone: formatRecipientPhone(phone),
        initial: "수",
        tone: "orange",
      })),
    );
  };

  const handleTemplateSelect = (option: TemplateOption) => {
    if (option.disabled) return;
    // Letters typed on the service-end notice beside a picked mother never reached the text.
    if (recipientNameInputValue !== (templateVariableValues.name ?? "")) {
      setRecipientNameInputValue("");
    }
    setSelectedTemplateId(option.id);
    setBodyOverride(null);
    setReceiptLinkPreparation(null);
    setReceiptLinkPreparationError(null);
  };

  const handleRecipientRemove = (recipientId: string) => {
    if (isServiceEndNoticeSelected) {
      setReceiptLinkPreparation(null);
      setReceiptLinkPreparationError(null);
      setIsReceiptLinkPreparing(false);
    }
    const removedClientId = recipients.find((item) => item.id === recipientId)?.clientId ?? null;
    // With no owner, the values were typed after a removal and may be for this client.
    if (removedClientId !== null && (valuesClientId === null || removedClientId === valuesClientId)) {
      const nextValues = withoutClientValues(templateVariableValues, priceInfoArea !== "");
      // A pick empties the name box, so what it holds was typed since and stays in the text.
      if (recipientNameInputValue) nextValues.name = recipientNameInputValue;
      // A name that followed this client goes with them; what is in the name box stays.
      if (!isServiceEndNoticeSelected) setManualRecipientName(recipientNameInputValue);
      // A hand edit of a text rendered from values that change goes with them.
      if (selectedTemplateVariables.some(({ key }) => (templateVariableValues[key] ?? "") !== (nextValues[key] ?? ""))) {
        setBodyOverride(null);
      }
      setTemplateVariableValues(nextValues);
      clientValueKeysRef.current = NO_CLIENT_VALUE_KEYS;
      setValuesClientId(null);
      setPriceInfoArea("");
    }
    setRecipients((current) => current.filter((item) => item.id !== recipientId));
    clearReceiverEntryError();
  };

  // The number field of a template with a name row is the client search. It answers Enter late (after the
  // dropdown closes) for a number nobody matches, and not at all for one a client has. A complete number
  // typed in it is added at once, as the plain number field does, unless a row is highlighted. The row
  // takes the key in the capture phase, so the search never sees this Enter and schedules no entry of its
  // own: there is nothing to suppress, and a number removed and chosen again later is added normally.
  const handleReceiverSearchKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const field = event.target;
    if (!(field instanceof HTMLInputElement) || field.id !== "receiver" || field.getAttribute("role") !== "combobox") return;
    if (field.getAttribute("aria-activedescendant")) return;
    const phones = receiver.split(",").map((phone) => phone.trim()).filter(Boolean);
    if (phones.length === 0 || phones.some((phone) => !SINGLE_PHONE_REGEX.test(phone) || !isValidKoreanPhoneNumber(phone))) return;
    event.preventDefault();
    event.stopPropagation();
    addManualRecipient(receiver);
  };

  const handleTemplateVariableChange = (key: string, value: string) => {
    // What staff type over is theirs from now on, not the picked client's. Only the key they typed in is
    // released: another key holding the client's figure under a different name stays the client's.
    releaseClientValueKeys([key]);
    setTemplateVariableValues((current) => ({
      ...current,
      [key]: value,
    }));
    setBodyOverride(null);
  };

  const handleReceiverKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") {
      return;
    }

    event.preventDefault();
    addManualRecipient(receiver);
  };

  const updateTemplateVariables = (updates: Record<string, string>) => {
    setTemplateVariableValues((current) => ({
      ...current,
      ...updates,
    }));
    setBodyOverride(null);
  };

  // A refreshed lookup replaced figures the draft already holds. A generated body follows them; text the
  // user wrote stays, and any old figure still in it keeps the send closed until the body is reviewed.
  // `previous` holds the figures being replaced and `updates` their new values. Lookups can refresh in the
  // same commit, before the state of the first one has rendered, so the figures that are valid now are
  // tracked in a ref that every refresh in the commit updates in turn.
  const currentFiguresRef = useRef<Partial<Record<RefreshedFigureKey, string>>>({});
  useEffect(() => {
    currentFiguresRef.current = Object.fromEntries(REFRESHED_FIGURE_KEYS.map((key) => [key, templateVariableValues[key]]));
  });
  const followRefreshedFigures = useCallback((previous: Readonly<Record<string, string | undefined>>, updates: Readonly<Record<string, string | undefined>>) => {
    const next = { ...currentFiguresRef.current };
    Object.entries(updates).forEach(([key, value]) => { next[key as RefreshedFigureKey] = value; });
    currentFiguresRef.current = next;
    if (bodyOverride === null) return;
    const toValues = (figures: Readonly<Record<string, string | undefined>>) => Object.entries(figures)
      .filter((entry): entry is [string, string] => Boolean(entry[1]))
      .map(([key, value]): StaleBodyValue => ({ value, account: key === "accNum" }));
    const valid = toValues(next);
    const isValid = (stale: StaleBodyValue) => valid.some((value) => sameStaleBodyValue(value, stale));
    setStaleBodyValues((current) => {
      const kept: StaleBodyValue[] = [];
      [...current, ...toValues(previous)].forEach((stale) => {
        if (!isValid(stale) && !kept.some((value) => sameStaleBodyValue(value, stale))) kept.push(stale);
      });
      return kept.length === current.length && kept.every((value, index) => value === current[index]) ? current : kept;
    });
  }, [bodyOverride]);
  // A recovered lookup can carry newer figures for the area or period already chosen.
  useEffect(() => {
    if (!isPriceInfoTemplateSelected || isBankAccountInfosLoading || isBankAccountInfosFailed || !priceInfoArea) return;
    const selected = bankAccountInfos.find((bankAccount) => bankAccount.area === priceInfoArea);
    if (!selected) return;
    const bankName = selected.bankName ?? "";
    const accNum = selected.accNum ?? "";
    if (templateVariableValues.bankName === bankName && templateVariableValues.accNum === accNum) return;
    setTemplateVariableValues((current) => ({ ...current, bankName, accNum }));
    followRefreshedFigures(
      { bankName: templateVariableValues.bankName, accNum: templateVariableValues.accNum },
      { bankName, accNum },
    );
  }, [
    bankAccountInfos,
    followRefreshedFigures,
    isBankAccountInfosFailed,
    isBankAccountInfosLoading,
    isPriceInfoTemplateSelected,
    priceInfoArea,
    templateVariableValues.accNum,
    templateVariableValues.actualPrice,
    templateVariableValues.bankName,
    templateVariableValues.fullPrice,
    templateVariableValues.grant,
  ]);
  useEffect(() => {
    const duration = templateVariableValues.duration;
    // A client's own saved amounts are not the schedule's: only figures taken from the list follow it.
    const sources = priceSourceRef.current;
    if (!PRICE_AMOUNT_KEYS.some((key) => sources[key] === "list")) return;
    if (!isPriceInfoTemplateSelected || isVoucherPriceInfosLoading || isVoucherPriceInfosFailed || !duration) return;
    const selected = voucherPriceInfos.find((voucher) => voucher.duration === duration);
    if (!selected) return;
    const updates: Partial<Record<PriceAmountKey, string>> = {};
    PRICE_AMOUNT_KEYS.forEach((key) => {
      if (sources[key] !== "list") return;
      const value = formatCurrencyVariable(selected[key]);
      if (templateVariableValues[key] !== value) updates[key] = value;
    });
    const changedKeys = PRICE_AMOUNT_KEYS.filter((key) => updates[key] !== undefined);
    if (changedKeys.length === 0) return;
    releaseClientValueKeys(changedKeys);
    setTemplateVariableValues((current) => ({ ...current, ...updates }));
    followRefreshedFigures(
      Object.fromEntries(changedKeys.map((key) => [key, templateVariableValues[key]])),
      updates,
    );
  }, [
    followRefreshedFigures,
    isPriceInfoTemplateSelected,
    isVoucherPriceInfosFailed,
    isVoucherPriceInfosLoading,
    templateVariableValues,
    voucherPriceInfos,
  ]);

  const handlePriceInfoYearChange = (value: string) => {
    setPriceInfoVoucherYear(Number(value));
    priceSourceRef.current = NO_PRICE_SOURCES;
    releaseClientValueKeys(["duration", "weeks", ...PRICE_AMOUNT_KEYS]);
    updateTemplateVariables({
      duration: "",
      weeks: "",
      fullPrice: "",
      grant: "",
      actualPrice: "",
    });
  };

  const handlePriceInfoTypeChange = (value: string) => {
    if (ignoreNextPriceInfoSelectChangeRef.current || !value) {
      return;
    }

    if (value === templateVariableValues.type) {
      return;
    }

    priceSourceRef.current = NO_PRICE_SOURCES;
    releaseClientValueKeys(["type", "duration", "weeks", ...PRICE_AMOUNT_KEYS]);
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

    if (value === templateVariableValues.duration) {
      return;
    }

    const selectedVoucher = voucherPriceInfos.find((voucher) => voucher.duration === value);

    priceSourceRef.current = LIST_PRICE_SOURCES;
    releaseClientValueKeys(["duration", "weeks", ...PRICE_AMOUNT_KEYS]);
    updateTemplateVariables({
      duration: value,
      weeks: String(Math.floor(Number(value) / 5)),
      fullPrice: formatCurrencyVariable(selectedVoucher?.fullPrice),
      grant: formatCurrencyVariable(selectedVoucher?.grant),
      actualPrice: formatCurrencyVariable(selectedVoucher?.actualPrice),
    });
  };

  const handlePriceInfoAreaChange = (value: string) => {
    const selectedBankAccount = bankAccountInfos.find((bankAccount) => bankAccount.area === value);

    setPriceInfoArea(value);
    updateTemplateVariables({
      area: getBankAreaLabel(value),
      bankName: selectedBankAccount?.bankName ?? "",
      accNum: selectedBankAccount?.accNum ?? "",
    });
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
    if (needsSenderApproval || isSenderApprovalLoading) {
      setErrorMessage(getUserErrorMessage("메시지 전송 권한이 필요합니다."));
      return;
    }

    if (inFlightRef.current || sendMutation.isPending || sendOutcomeLocked
      || (batchReplayFingerprint !== null && batchReplayFingerprint !== sendPayloadFingerprint)) {

      return;
    }

    if (validationError) {
      // Each problem is shown in its own field's slot; the first one gets the focus.
      setSubmitAttempted(true);
      if (validationIssue && issueHasSlot) focusIssueField(validationIssue);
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
        branchId,
        priceSnapshot: null,
      };
    }

    if (!isBranchTemplateListCurrent(submissionRef.current!.requests)) {
      setSubmitAttempted(true);
      return;
    }

    if (!isPriceLookupCurrent()) {
      setSubmitAttempted(true);
      setErrorMessage(PRICE_INPUTS_NOT_CURRENT_MESSAGE);
      return;
    }

    // Every explicit send is vouched for by the lookup states it passed just now. A resubmission of the
    // same draft keeps its idempotency keys and accepted requests, but takes the new snapshot and never
    // reuses an earlier duplicate approval.
    const approved = submissionRef.current!;
    const submission: SmsSubmission = {
      ...approved,
      requests: approved.requests.map(withoutDuplicateDecision),
      priceSnapshot: capturePriceSnapshot(),
    };
    submissionRef.current = submission;
    setErrorMessage(null);
    setSuccessMessage(null);
    inFlightRef.current = true;
    void checkDuplicates(submission);
  };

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
        open={Boolean(duplicateConfirmation && duplicateConfirmation.submission.fingerprint === sendPayloadFingerprint)}
        onOpenChange={(open) => { if (!open) setDuplicateConfirmation(null); }}
        title="중복 발송을 확인해 주세요"
        description={shownDuplicateDescription}
        isDescriptionVisuallyHidden={false}
        approvalLabel="확인 후 발송"
        onApprove={() => {
          const confirmation = duplicateConfirmation;
          if (!confirmation || confirmation.submission.fingerprint !== currentDraftRef.current || inFlightRef.current) return;
          if (
            templateReadinessErrorRef.current || isPriceSendBlocked() || !isPriceSnapshotCurrent(confirmation.submission.priceSnapshot)
            || !isBranchTemplateListCurrent(confirmation.submission.requests)
          ) {
            setDuplicateConfirmation(null);
            setSubmitAttempted(true);
            if (!priceLookupIssueRef.current && !priceBodyIssueRef.current && !isPriceSnapshotCurrent(confirmation.submission.priceSnapshot)) setErrorMessage(PRICE_INPUTS_NOT_CURRENT_MESSAGE);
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
          inFlightRef.current = true;
          sendMutation.mutate(submission);
        }}
      />
      <div data-component="mobile_messages_new_page_screen" className={styles.phoneScreen}>
        <form
          data-component="mobile_messages_new_page_screen_form"
          data-slot="messages-content"
          data-form="messages-new-form"
          onSubmit={handleSubmit}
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
                      value={isTemplateAwaitingList || isTemplateUnresolved ? "" : selectedTemplate.id}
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
                        aria-busy={isTemplateAwaitingList || undefined}
                        className={styles.templateSelectTrigger}
                      >
                        {isTemplateAwaitingList ? (
                          <>
                            <span data-slot="select-value" className={styles.templateNamePending} aria-hidden="true">
                              <Skeleton className="h-4 w-32" />
                            </span>
                            <LoadingState
                              inline
                              size="sm"
                              label="템플릿을 불러오는 중"
                              className="sr-only"
                              data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_template_row_select_loading"
                            />
                          </>
                        ) : (
                          <SelectValue placeholder="템플릿 선택" />
                        )}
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
                    <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_name-row" className={styles.formSection}>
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
                          // The notice takes a picked mother's name from her record, not from this box.
                          if (!isServiceEndNoticeSelected || recipients.every((item) => item.clientId === null)) {
                            setManualRecipientName(value);
                            handleTemplateVariableChange("name", value);
                          }
                        }}
                        placeholder="산모님 성함"
                        label=""
                        ariaDescribedBy={fieldMessageId("recipient-name")}
                      />
                    </div>
                  ) : reservesTemplateFields ? (
                    <div
                      data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_name-slot"
                      data-slot="template-name-slot"
                      aria-hidden="true"
                      className={styles.formSection}
                    >
                      <FieldLabelRow
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_name-slot"
                        htmlFor="recipient-name-slot"
                        label=""
                        message={null}
                        messageId="recipient-name-slot-message"
                      />
                      <div
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_name-slot_control"
                        data-slot="template-name-slot-control"
                        className={styles.nameSlotControl}
                      >
                        {isTemplateAwaitingList || isBranchListRefreshing ? <Skeleton className={styles.nameSlotSkeleton} /> : null}
                      </div>
                    </div>
                  ) : null}

                  <div
                    data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_row"
                    data-slot="messages-recipient-row"
                    className={styles.formSection}
                    onKeyDownCapture={handleReceiverSearchKeyDown}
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
                    ) : recipientNameVariable && !reservesTemplateFields ? (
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
                    <div data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_recipient_row_chips" className={styles.recipientChips}>
                      {recipients.map((recipient) => (
                        <span key={recipient.id} className={styles.recipientChip}>
                          <span className={cn(styles.recipientChipAvatar, styles[`recipient_${recipient.tone}`])}>
                            {recipient.initial}
                          </span>
                          {recipient.name}
                          <button
                            type="button"
                            aria-label={`${recipient.name} 수신자 제거`}
                            className={styles.recipientChipX}
                            data-slot="recipient-chip-x"
                            onClick={() => handleRecipientRemove(recipient.id)}
                          >
                            <X aria-hidden="true" size={10} strokeWidth={3} />
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                {reservesTemplateFields || renderedTemplateVariables.length > 0 || isPriceInfoTemplateSelected ? (
                  <div
                    data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables"
                    data-slot={reservesTemplateFields ? "template-fields-viewport" : undefined}
                    className={reservesTemplateFields ? styles.templateFieldsViewport : styles.formCardSection}
                  >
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
                            value={templateVariableValues[variable.key] ?? ""}
                            placeholder={getVariablePlaceholder(variable)}
                            onChange={(event) => handleTemplateVariableChange(variable.key, event.target.value)}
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
                            value={templateVariableValues.type ?? ""}
                            onValueChange={handlePriceInfoTypeChange}
                          >
                            <SelectTrigger
                              data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_type-select"
                              id="price-info-type"
                              aria-describedby={fieldMessageId("price-info-type")}
                              className={styles.variableSelectTrigger}
                            >
                              {templateVariableValues.type ? (
                                <span data-slot="select-value">{getVoucherTypeLabel(templateVariableValues.type)}</span>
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
                            message={issueSlot("duration")
                              ?? (isVoucherPriceInfosFailed
                                ? { text: "불러오지 못했어요", tone: "err" }
                                : isVoucherPriceInfosEmpty
                                  ? { text: "선택할 기간이 없어요", tone: "muted" }
                                  : null)}
                          />
                          <div
                            data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_duration-frame"
                            data-slot="price-info-select-frame"
                            className={styles.selectFrame}
                          >
                            <Select
                              value={templateVariableValues.duration ?? ""}
                              onValueChange={handlePriceInfoDurationChange}
                              disabled={!templateVariableValues.type || voucherPriceInfos.length === 0}
                            >
                              <SelectTrigger
                                data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_duration-frame_select"
                                id="price-info-duration"
                                aria-describedby={fieldMessageId("price-info-duration")}
                                className={styles.variableSelectTrigger}
                              >
                                {templateVariableValues.duration ? (
                                  <span data-slot="select-value">{templateVariableValues.duration}일</span>
                                ) : (
                                  <SelectValue placeholder="서비스 기간" />
                                )}
                                {isVoucherPriceInfosLoading ? (
                                  <LoadingState
                                    inline
                                    size="sm"
                                    label="서비스 기간을 불러오는 중"
                                    data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_duration-frame_select_loading"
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
                            {isVoucherPriceInfosFailed ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_duration-frame_retry"
                                data-slot="price-info-select-retry"
                                className={styles.selectRetry}
                                aria-label="서비스 기간 다시 불러오기"
                                onClick={() => void voucherPriceQuery.refetch?.()}
                              >
                                다시 시도
                              </Button>
                            ) : null}
                          </div>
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
                            message={issueSlot("bankAccount")
                              ?? (isBankAccountInfosFailed
                                ? { text: "불러오지 못했어요", tone: "err" }
                                : isBankAccountInfosEmpty
                                  ? { text: "등록된 지역이 없어요", tone: "muted" }
                                  : null)}
                          />
                          <div
                            data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_bank-account-frame"
                            data-slot="price-info-select-frame"
                            className={styles.selectFrame}
                          >
                            <Select
                              value={priceInfoArea}
                              onValueChange={handlePriceInfoAreaChange}
                              disabled={isBankAccountInfosLoading || bankAccountInfos.length === 0}
                            >
                              <SelectTrigger
                                data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_bank-account-frame_select"
                                id="price-info-bank-account"
                                aria-describedby={fieldMessageId("price-info-bank-account")}
                                className={styles.variableSelectTrigger}
                              >
                                {priceInfoArea ? (
                                  // A chosen area waits for its account details; an unchosen one keeps its name.
                                  <span data-slot="select-value">
                                    {isBankAccountInfosLoading
                                      ? <Skeleton className="h-4 w-28" />
                                      : getBankAccountDisplayLabel(priceInfoArea, bankAccountInfos)}
                                  </span>
                                ) : (
                                  <SelectValue placeholder="지역" />
                                )}
                                {isBankAccountInfosLoading ? (
                                  <LoadingState
                                    inline
                                    size="sm"
                                    label="지역을 불러오는 중"
                                    data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_bank-account-frame_select_loading"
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
                            {isBankAccountInfosFailed ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_bank-account-frame_retry"
                                data-slot="price-info-select-retry"
                                className={styles.selectRetry}
                                aria-label="지역 다시 불러오기"
                                onClick={() => void bankAccountQuery.refetch?.()}
                              >
                                다시 시도
                              </Button>
                            ) : null}
                          </div>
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
                            message={null}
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
                              <strong>{getVoucherTypeLabel(templateVariableValues.type ?? "")}</strong>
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
                          label="메시지 본문"
                          message={bodySlot}
                        />
                      </div>
                      <button
                        type="button"
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body_row_header_copy"
                        className="list-action ml-auto justify-end" disabled={isBodyAwaitingTemplate}
                        onClick={() => void navigator.clipboard.writeText(body)}
                      >
                        복사
                      </button>
                    </div>
                    <div
                      data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body_row_frame"
                      data-slot="message-body-frame"
                      className={styles.messageFieldFrame}
                    >
                      <MsgField
                        data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body_row_frame_field"
                        inputId="body"
                        ariaLabel="메시지 본문"
                        ariaDescribedBy={fieldMessageId("body")}
                        value={body}
                        maxLength={MAX_BODY}
                        onChange={setBodyOverride}
                        className={styles.messageField}
                        textareaClassName={styles.messageFieldTextarea}
                      />
                      {isBodyAwaitingTemplate ? (
                        <div
                          data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_message-body_row_frame_pending"
                          data-slot="message-body-pending"
                          aria-hidden="true"
                          className={styles.messageFieldPending}
                        >
                          <Skeleton className="h-3 w-4/5" />
                          <Skeleton className="h-3 w-full" />
                          <Skeleton className="h-3 w-3/5" />
                        </div>
                      ) : null}
                    </div>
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
