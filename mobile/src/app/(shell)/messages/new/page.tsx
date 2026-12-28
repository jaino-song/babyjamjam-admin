"use client";
import {
  getUserErrorMessage,
  normalizeApiError,
  resolveProblemPresentation,
  isMutationFailureMessage,
  type NormalizedApiError,
} from "@babyjamjam/shared";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { useBankAccountInfos, useVoucherPriceInfos, useVoucherYears, type BankAccountInfo } from "@/hooks";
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

type SmsSubmission = {
  requests: SendMessageDeliverySmsRequest[];
  accepted: Map<string, SendResponse>;
  fingerprint: string;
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
  const [recipients, setRecipients] = useState<RecipientChip[]>(() => initialRecipient ? [initialRecipient] : []);

  const [bodyOverride, setBodyOverride] = useState<string | null>(initialBody.trim() ? initialBody : null);
  const [templateVariableValues, setTemplateVariableValues] = useState<Record<string, string>>(() => {
    const values: Record<string, string> = {};
    if (initialClient) values.name = initialClient.name;
    return values;
  });
  // The year staff chose by hand, and the client whose service dates give the year otherwise.
  const [priceYear, setPriceYear] = useState<{ chosen: number | null; client: Client | null }>(
    { chosen: null, client: null },
  );
  // Set when the amounts on the price message come from the price table, not from a client's record.
  const [amountsFromTable, setAmountsFromTable] = useState(false);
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
      setPriceYear((current) => (current.client ? current : { chosen: null, client: initialClient }));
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
  // The price year follows the service start date, also when the price years answer after the pick.
  const priceInfoVoucherYear = priceYear.chosen ?? (priceYear.client
    ? resolveVoucherLookupYear({
      startDate: normalizeIsoDate(priceYear.client.startDate),
      endDate: normalizeIsoDate(priceYear.client.endDate),
      availableYears: voucherYears ?? [],
    })
    : DEFAULT_PRICE_INFO_YEAR);
  const { data: voucherPriceInfos = [], isLoading: isVoucherPriceInfosLoading } = useVoucherPriceInfos(
    selectedTemplateId === PRICE_INFO_TEMPLATE_ID ? templateVariableValues.type ?? "" : "",
    priceInfoVoucherYear,
  );
  // Table amounts are all three of one row or all empty, so a late table or a corrected year
  // refills them and no stored or earlier amount stays beside them.
  if (amountsFromTable && selectedTemplateId === PRICE_INFO_TEMPLATE_ID) {
    const row = voucherPriceInfos.find((voucher) => voucher.duration === templateVariableValues.duration);
    const amounts = {
      fullPrice: formatCurrencyVariable(row?.fullPrice),
      grant: formatCurrencyVariable(row?.grant),
      actualPrice: formatCurrencyVariable(row?.actualPrice),
    };
    if (Object.entries(amounts).some(([key, value]) => (templateVariableValues[key] ?? "") !== value)) {
      setTemplateVariableValues((current) => ({ ...current, ...amounts }));
      // A hand edit of the text was made beside the earlier amounts.
      setBodyOverride(null);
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
        templateVariableValues,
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
  const isUnsupportedTemplate = selectedTemplateId !== CUSTOM_TEMPLATE_ID && (
    (!selectedSystemTemplateQuery && selectedTemplate === CUSTOM_TEMPLATE_OPTION) || Boolean(selectedTemplate.disabled)
  );
  const templateReadinessError = isUnsupportedTemplate
    ? "이 템플릿은 직접 발송할 수 없습니다."
    : selectedSystemTemplateQuery && !isBranchTemplateReady(selectedSystemTemplateQuery)
      ? BRANCH_TEMPLATE_READINESS_MESSAGE
      : null;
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
  const body = bodyOverride ?? selectedTemplate.body;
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
    const missingVariable = selectedTemplateVariables.find(
      (variable) => variable.required && !templateVariableValues[variable.key]?.trim(),
    );
    if (missingVariable) {
      return {
        field: { variable: missingVariable.key },
        message: `${missingVariable.label} 입력이 필요합니다.`,
        short: "입력해 주세요",
      };
    }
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
    isReceiptLinkPreparing,
    isServiceEndNoticeSelected,
    isUnsupportedTemplate,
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
      setRecipients([]);
      setTemplateVariableValues({});
      setValuesClientId(null);
      setPriceInfoArea("");
      setPriceYear((current) => ({ ...current, client: null }));
      setAmountsFromTable(false);
      setBodyOverride(null);
      submissionRef.current = null;
      recipientRequestKeys.current.clear();
      setReceiptLinkPreparation(null);
    },
    onError: async (err, submission) => {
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
      const shown = recipients.find((item) => item.clientId !== null && item.clientId === valuesClientId);
      setRecipientNameInputValue("");
      setTemplateVariableValues((current) => ({ ...current, name: shown?.name ?? "" }));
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
      refusePick(DUPLICATE_RECIPIENT_SLOT_COPY);
      return;
    }

    setRecipientNameInputValue("");
    // Another client's values never outlive the pick: what this one lacks stays empty.
    const replacesValues = client.id !== valuesClientId;
    setValuesClientId(client.id);
    setPriceYear({ chosen: null, client });
    setAmountsFromTable(![client.fullPrice, client.grant, client.actualPrice].every((amount) => amount?.trim()));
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
    setTemplateVariableValues((current) => {
      const nextValues = replacesValues
        ? withoutClientValues(current, priceInfoArea !== "")
        : { ...current };

      selectedTemplateVariables.forEach((variable) => {
        const value = selectedTemplate.id === PRICE_INFO_TEMPLATE_ID
          ? getClientPriceInfoVariableValue(variable.key, client)
          : getClientVariableValue(variable.key, client);
        if (value) {
          nextValues[variable.key] = value;
        }
      });

      if (selectedTemplate.id === PRICE_INFO_TEMPLATE_ID) {
        Object.entries(getClientPriceInfoVariableUpdates(client, bankAccountInfos)).forEach(([key, value]) => {
          if (value) {
            nextValues[key] = value;
          }
        });
      }

      return nextValues;
    });
    setBodyOverride(null);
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
      // A hand edit of a text rendered from values that change goes with them.
      if (selectedTemplateVariables.some(({ key }) => (templateVariableValues[key] ?? "") !== (nextValues[key] ?? ""))) {
        setBodyOverride(null);
      }
      setTemplateVariableValues(nextValues);
      setValuesClientId(null);
      setPriceInfoArea("");
      setPriceYear((current) => ({ ...current, client: null }));
      setAmountsFromTable(false);
    }
    setRecipients((current) => current.filter((item) => item.id !== recipientId));
    clearReceiverEntryError();
  };

  const handleTemplateVariableChange = (key: string, value: string) => {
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

  const handlePriceInfoYearChange = (value: string) => {
    // The select reports an empty value when the year changes without a choice.
    if (!value) return;
    setPriceYear((current) => ({ ...current, chosen: Number(value) }));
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

    setAmountsFromTable(true);
    updateTemplateVariables({
      duration: value,
      weeks: String(Math.floor(Number(value) / 5)),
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
      };
    }

    setErrorMessage(null);
    setSuccessMessage(null);
    inFlightRef.current = true;
    void checkDuplicates(submissionRef.current!);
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
                            handleTemplateVariableChange("name", value);
                          }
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
                            message={issueSlot("duration")}
                          />
                          <Select
                            value={templateVariableValues.duration ?? ""}
                            onValueChange={handlePriceInfoDurationChange}
                            disabled={!templateVariableValues.type || voucherPriceInfos.length === 0}
                          >
                            <SelectTrigger
                              data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_duration-select"
                              id="price-info-duration"
                              aria-describedby={fieldMessageId("price-info-duration")}
                              className={styles.variableSelectTrigger}
                            >
                              {templateVariableValues.duration ? (
                                <span data-slot="select-value">{templateVariableValues.duration}일</span>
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
                            value={priceInfoArea}
                            onValueChange={handlePriceInfoAreaChange}
                            disabled={isBankAccountInfosLoading || bankAccountInfos.length === 0}
                          >
                            <SelectTrigger
                              data-component="mobile_messages_new_page_screen_form_scroll_list-card_body_form-card_content_variables_price-info_row_bank-account-select"
                              id="price-info-bank-account"
                              aria-describedby={fieldMessageId("price-info-bank-account")}
                              className={styles.variableSelectTrigger}
                            >
                              {priceInfoArea ? (
                                <span data-slot="select-value">{getBankAccountDisplayLabel(priceInfoArea, bankAccountInfos)}</span>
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
                      onChange={setBodyOverride}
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
