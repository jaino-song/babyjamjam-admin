"use client";

import { beginServiceRecordSendAttempt, type ServiceRecordSendAttempt } from "@babyjamjam/shared/utils";
import {
  normalizeApiError,
  resolveProblemPresentation,
  isMutationFailureMessage,
  type NormalizedApiError,
} from "@babyjamjam/shared";


import { isAxiosError } from "axios";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Calendar, Send, X } from "lucide-react";

import { resolveFieldMessage } from "@babyjamjam/shared/utils/field-validation-message";
import { ClientAutocomplete, type ClientAutocompleteLabelMessage } from "@/components/app/clients/ClientAutocomplete";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { StatusBadge } from "@/components/app/ui/status-badge";
import { Button } from "@/components/ui/button";
import { serviceRecordKeys } from "@/features/service-records/hooks/keys";
import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import type { MessageLogRecord } from "@/features/message-triggers/types";
import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import { useToast } from "@/hooks/use-toast";
import { eformsignApi, messageDeliveryApi } from "@/services/api";
import type { MessageDeliverySmsTemplateRef, MessageDeliverySmsDuplicateCheckResponse, SendMessageDeliverySmsRequest, SendMessageDeliverySmsQueueResponse } from "@babyjamjam/shared/types/message";
import type { Client } from "@/lib/client/types";
import {
  formatKoreanPhoneNumber,
  isValidKoreanPhoneNumber,
  normalizeKoreanPhoneLookupKey,
} from "@/lib/phone";
import { extractVariables } from "@/lib/template-utils";
import {
  getLmsTitle,
  getTextByteLength,
  MAX_BODY_LENGTH,
  SMS_BYTE_LIMIT,
} from "@/lib/message/byte-length";
import { cn } from "@/lib/utils";
import { useFieldInputStates } from "@/hooks/useFieldInputStates";
import { toFieldMessageView } from "@/lib/forms/field-message-text";
import { useLocale } from "@/providers/LocaleProvider";
import { useMessageFormStore } from "@/stores/message-form-store";
import { matchVoucherType } from "@/stores/message-voucher";
import { useMessageVoucherAmounts } from "./form-components/useMessageVoucher";
import { syncMessageDraftScope } from "@/stores/message-draft-scope";
import { useActiveBranchId, isBranchContextAligned } from "@/features/system-templates/branch-context";
import { describeReceiptLinkError } from "@/lib/receipt-link";
import { ContactInput } from "./form-components/ContactInput";
import { TemplateFieldGrid, TemplateFieldGridItem } from "./form-components/TemplateFieldGrid";
import type {
  ServiceRecordLinkPreparation,
  ReceiptLinkPreparation,
  TemplateMessageDeliveryMode,
} from "./form-components/TemplateMessageFormLayout";

const DUPLICATE_SEND_WINDOW_HOURS = 72;
const DUPLICATE_SEND_WINDOW_MS = DUPLICATE_SEND_WINDOW_HOURS * 60 * 60 * 1000;

type ServiceRecordLinkFailureStage = "assignment" | "send";

export interface TemplateSendFormSubmitState {
  formId: string;
  isSending: boolean;
  isSubmitDisabled: boolean;
}

interface RecipientQueueItem {
  id: string;
  clientId: number | null;
  name: string;
  phone: string;
  formattedPhone: string;
  message: string;
}

interface DuplicateSendMatch {
  recipient: RecipientQueueItem;
  preflight: MessageDeliverySmsDuplicateCheckResponse;
}

type SmsAttemptClassification = "accepted" | "not-applied" | "blocked" | "duplicate";

interface SmsAttemptResult {
  recipient: RecipientQueueItem;
  classification: SmsAttemptClassification;
  normalized?: NormalizedApiError;
  queue?: SendMessageDeliverySmsQueueResponse;
}

interface SmsSubmissionSnapshot {
  recipients: RecipientQueueItem[];
  templateId: string;
  templateName: string;
  message: string;
  requiresRecipientName: boolean;
  deliveryMode: TemplateMessageDeliveryMode;
  deliveryGeneration: number;
  branchId: string | null;
  editorIdentity: string;
  payloads: SendMessageDeliverySmsRequest[];
}

type SubmissionGuard = "idle" | "checking" | "awaiting-confirm" | "sending";

interface TemplateSendFormProps {
  templateId: string;
  templateRef?: MessageDeliverySmsTemplateRef;
  templateName: string;
  message: string;
  requiresRecipientName?: boolean;
  deliveryMode?: TemplateMessageDeliveryMode;
  children?: ReactNode;
  className?: string;
  formId?: string;
  showSubmitButton?: boolean;
  serviceRecordLinkPreparation?: ServiceRecordLinkPreparation | null;
  onServiceRecordLinkRejected?: () => void;
  receiptLinkPreparation?: ReceiptLinkPreparation | null;
  onSubmitStateChange?: (state: TemplateSendFormSubmitState | null) => void;
  /** Branch identity captured by the page for draft partitioning and send fencing. */
  branchId?: string | null;
  /** Branch-effective system template must be available before sending. */
  templateReady?: boolean;
}

function getClientDurationInDays(client: Client) {
  if (client.duration == null) return "";
  return String(client.duration);
}

function usesInlinePhoneRecipientLayout(templateId: string) {
  return templateId === "builtin:greeting" || templateId === "builtin:info";
}

function normalizeDuplicateMessage(message: string) {
  return message.replace(/\r\n/g, "\n").trim();
}

function getServiceRecordLinkErrorMessage(
  error: unknown,
  failureStage: ServiceRecordLinkFailureStage,
): string {
  const stageFallback = failureStage === "assignment"
    ? "산모님의 배정 정보를 불러오지 못해 제공기록지 링크를 보내지 못했어요"
    : "서버가 제공기록지 링크 발송 요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요";

  if (!isAxiosError(error)) {
    const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
    return normalized.verified ? normalized.message : stageFallback;
  }
  if (!error.response) {
    return "서버에 연결하지 못해 제공기록지 링크를 보내지 못했어요";
  }

  // Registered problem message (verified) first — the raw body message is
  // never matched or rendered.
  const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
  if (normalized.verified) return normalized.message;

  if (error.response.status === 401) {
    return "로그인이 만료돼서 제공기록지 링크를 보내지 못했어요";
  }
  if (error.response.status === 403) {
    return "선택한 배정 일정을 처리할 권한이 없어 제공기록지 링크를 보내지 못했어요";
  }
  if (error.response.status === 404) {
    return "선택한 관리사님과 산모님의 배정 일정을 찾지 못해 제공기록지 링크를 보내지 못했어요";
  }

  return stageFallback;
}

function getHistoryTimestamp(record: MessageLogRecord) {
  return record.lastAttemptAt ?? record.updatedAt ?? record.createdAt;
}

export function formatDuplicateSentAt(dateString: string) {
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return "-";

  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const period = date.getHours() < 12 ? "오전" : "오후";
  const hour = date.getHours() % 12 || 12;
  const minute = String(date.getMinutes()).padStart(2, "0");

  return `${month}. ${day} ${period} ${hour}:${minute}`;
}

export function findRecentDuplicateSend(
  history: MessageLogRecord[],
  params: {
    receiver: string;
    message: string;
    now?: Date;
  },
) {
  const receiver = normalizeKoreanPhoneLookupKey(params.receiver);
  const message = normalizeDuplicateMessage(params.message);
  if (!receiver || !message) return null;

  const now = params.now ?? new Date();
  const threshold = now.getTime() - DUPLICATE_SEND_WINDOW_MS;

  return history
    .filter((record) => {
      if (record.status !== "sent") return false;
      if (normalizeKoreanPhoneLookupKey(record.recipientPhone ?? record.receiver) !== receiver) return false;
      if (normalizeDuplicateMessage(record.messageBody) !== message) return false;

      const sentAt = new Date(getHistoryTimestamp(record));
      return !Number.isNaN(sentAt.getTime()) && sentAt.getTime() >= threshold;
    })
    .sort((left, right) => {
      return new Date(getHistoryTimestamp(right)).getTime() - new Date(getHistoryTimestamp(left)).getTime();
    })[0] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStrictSmsSuccess(value: unknown): boolean {
  if (!isRecord(value) || "outcome" in value || !isRecord(value.result)) return false;

  const { resultCode, successCount, errorCount } = value.result;
  return typeof resultCode === "number"
    && Number.isInteger(resultCode)
    && resultCode === 1
    && typeof successCount === "number"
    && Number.isInteger(successCount)
    && successCount === 1
    && typeof errorCount === "number"
    && Number.isInteger(errorCount)
    && errorCount === 0;
}

function isStrictSmsQueueResponse(value: unknown): value is SendMessageDeliverySmsQueueResponse {
  if (!isRecord(value) || value.provider !== "aligo_sms" || !["immediate", "scheduled"].includes(String(value.triggerType))
    || !isRecord(value.request) || typeof value.request.receiver !== "string"
    || !["AUTO", "SMS", "LMS"].includes(String(value.request.msgType))
    || typeof value.request.testMode !== "boolean" || typeof value.request.idempotencyKey !== "string" || !value.request.idempotencyKey
    || !["queued", "deferred", "canceled", "mixed"].includes(String(value.outcome))
    || "result" in value || !Array.isArray(value.items) || value.items.length === 0) return false;
  const statuses = new Set<string>();
  for (const item of value.items) {
    if (!isRecord(item) || typeof item.jobId !== "string" || !item.jobId
      || typeof item.messageLogId !== "number" || !Number.isSafeInteger(item.messageLogId) || item.messageLogId <= 0
      || typeof item.recipientPhone !== "string" || !item.recipientPhone
      || !["queued", "deferred", "canceled"].includes(String(item.status))
      || typeof item.scheduledAt !== "string" || Number.isNaN(Date.parse(item.scheduledAt))
      || (item.reason !== null && typeof item.reason !== "string")) return false;
    statuses.add(String(item.status));
  }
  return value.outcome === "mixed" ? statuses.size > 1 : statuses.size === 1 && statuses.has(String(value.outcome));
}

function isDuplicateConflict(error: unknown): boolean {
  return isAxiosError(error) && error.response?.status === 409
    && isRecord(error.response.data) && error.response.data.code === "REQUEST_CONFLICT";
}

function describeSmsOutcomes(attempts: SmsAttemptResult[]): string {
  const accepted = attempts.filter((attempt) => attempt.classification === "accepted");
  const queues = accepted.flatMap((attempt) => attempt.queue?.items ?? []);
  if (queues.length === 0) return `메시지 발송 요청 ${accepted.length}건을 접수했어요`;
  const labels = { queued: "발송 대기", deferred: "심야 보류", canceled: "취소" } as const;
  const counts = (["queued", "deferred", "canceled"] as const).map((status) => `${labels[status]} ${queues.filter((item) => item.status === status).length}건`);
  const sent = accepted.filter((attempt) => !attempt.queue).length;
  if (sent) counts.unshift(`발송 요청 접수 ${sent}건`);
  return `${counts.join(" · ")}. ${queues.map((item) => `${item.recipientPhone}: ${labels[item.status]} · ${item.scheduledAt}${item.reason ? ` · ${item.reason}` : ""}`).join(" / ")}`;
}

function normalizeSmsFailure(error: unknown): NormalizedApiError {
  return normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
}

function normalizeMalformedSmsResponse(value: unknown): NormalizedApiError {
  return normalizeSmsFailure({ response: { status: 200, data: value } });
}

function withSmsStatusCheckGuidance(message: string): string {
  if (isMutationFailureMessage(message)) return message;
  const guidance = resolveProblemPresentation("ko-KR").checkStatus;
  return message.includes(guidance) ? message : `${message} ${guidance}`;
}

function recipientsMatch(left: RecipientQueueItem[], right: RecipientQueueItem[]): boolean {
  return left.length === right.length && left.every((item, index) => {
    const other = right[index];
    if (!other) return false;
    return item.id === other.id
      && item.clientId === other.clientId
      && item.name === other.name
      && item.phone === other.phone
      && item.formattedPhone === other.formattedPhone
      && item.message === other.message;
  });
}

export function TemplateSendForm({
  templateId,
  templateRef,
  templateName,
  message,
  requiresRecipientName = false,
  deliveryMode = "sms",
  children,
  className,
  formId,
  showSubmitButton = true,
  serviceRecordLinkPreparation,
  onServiceRecordLinkRejected,
  receiptLinkPreparation,
  onSubmitStateChange,
  branchId,
  templateReady = true,
}: TemplateSendFormProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const activeBranchId = useActiveBranchId();
  const resolvedBranchId = branchId === undefined ? activeBranchId : branchId;
  const capturedBranchIdRef = useRef<string | null>(resolvedBranchId);
  const capturedBranchId = capturedBranchIdRef.current;
  const draftScopeRef = useRef<string | null | undefined>(undefined);
  const [isDraftScopeReady, setIsDraftScopeReady] = useState(false);
  const [selectedClientId, setSelectedClientId] = useState<number | null>(null);
  // 고객 검색이 열려 있는 동안 친 글자는 아직 검색어라 발송 목록에 올리지 않아요.
  const [isRecipientSearchOpen, setIsRecipientSearchOpen] = useState(false);
  const [isSmsSending, setIsSmsSending] = useState(false);
  // Counts send attempts the form refused; a non-zero count makes every problem field show its message.
  const [rejectedSubmitCount, setRejectedSubmitCount] = useState(0);
  const locale = useLocale();
  // Interaction flags for the phone field of the autocomplete layouts.
  const phoneFields = useFieldInputStates<"phone">();
  const resetPhoneFields = phoneFields.reset;
  const [isServiceRecordLinkSending, setIsServiceRecordLinkSending] = useState(false);
  const [rejectedServiceRecordPreparation, setRejectedServiceRecordPreparation] = useState<ServiceRecordLinkPreparation | null>(null);
  const [isReceiptLinkSending, setIsReceiptLinkSending] = useState(false);
  const [isCheckingDuplicate, setIsCheckingDuplicate] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "success" | "error";
    message: string;
    requestId?: string;
    isHeldBack?: boolean;
  } | null>(null);
  const [duplicateSendCandidates, setDuplicateSendCandidates] = useState<DuplicateSendMatch[] | null>(null);
  const [recipientQueue, setRecipientQueue] = useState<RecipientQueueItem[]>([]);
  // Who stood behind a person taken off for an unfinished text, so she returns to her place.
  const takenOffRef = useRef(new Map<string, string[]>());
  const [smsOutcomeLocked, setSmsOutcomeLocked] = useState(false);
  const submissionGuardRef = useRef<SubmissionGuard>("idle");
  const duplicateSubmissionRef = useRef<SmsSubmissionSnapshot | null>(null);
  const mountedRef = useRef(true);
  const feedbackRef = useRef<HTMLDivElement | null>(null);
  const smsOutcomeLockedRef = useRef(false);
  const smsLockedFeedbackRef = useRef<typeof feedback>(null);
  const acceptedCurrentPhoneRef = useRef<string | null>(null);
  const latestSmsSnapshotRef = useRef<SmsSubmissionSnapshot | null>(null);
  const deliveryModeRef = useRef(deliveryMode);
  const deliveryGenerationRef = useRef(0);
  const smsLookupIdRef = useRef(0);
  const smsLookupGenerationRef = useRef<number | null>(null);
  const smsSendIdRef = useRef(0);
  const requestKeysRef = useRef(new Map<string, { signature: string; key: string }>());
  const serviceSendIdRef = useRef(0);
  const serviceSendInFlight = useRef(false);
  const serviceRecordSendAttempt = useRef<ServiceRecordSendAttempt | null>(null);
  const currentServiceRecordPreparation = useRef(serviceRecordLinkPreparation);
  currentServiceRecordPreparation.current = serviceRecordLinkPreparation;
  const receiptSendIdRef = useRef(0);
  const {
    clientId,
    name,
    phone,
    fullPrice,
    grant,
    actualPrice,
    isLinkPhone,
    employeeId,
    employeeName,
    employeePhone,
    voucherType,
    voucherDuration,
    area,
    setAddress,
    setAmounts,
    setArea,
    setBirthday,
    setClientId,
    setEndDate,
    setName,
    setPhone,
    setPickedPhone,
    setStartDate,
    setVoucherDuration,
    setVoucherIssuanceYear,
    setVoucherType,
    setVoucherYear,
    resetClientFields,
    resetLinkTarget,
    resetEmployeeFields,
  } = useMessageFormStore();
  const voucherYear = useMessageVoucherAmounts();

  const branchContextReady = Boolean(
    isDraftScopeReady
    && draftScopeRef.current === resolvedBranchId
    && capturedBranchId === resolvedBranchId
    && capturedBranchId
    && isBranchContextAligned(capturedBranchId),
  );

  useEffect(() => {
    syncMessageDraftScope(resolvedBranchId);
    if (draftScopeRef.current === resolvedBranchId) {
      setIsDraftScopeReady(true);
      return;
    }

    draftScopeRef.current = resolvedBranchId;
    setIsDraftScopeReady(true);
    setSelectedClientId(null);
    setFeedback(null);
    setDuplicateSendCandidates(null);
    setRecipientQueue([]);
  }, [resolvedBranchId]);

  const isServiceRecordLinkDelivery = deliveryMode === "service-feedback-link";
  const isReceiptLinkDelivery = deliveryMode === "receipt-link";
  const isPreparedLinkDelivery = isServiceRecordLinkDelivery || isReceiptLinkDelivery;
  const isActiveDuplicateCheck = !isPreparedLinkDelivery
    && isCheckingDuplicate
    && smsLookupGenerationRef.current === deliveryGenerationRef.current;
  const isSending = isServiceRecordLinkDelivery
    ? isServiceRecordLinkSending
    : isReceiptLinkDelivery
      ? isReceiptLinkSending
      : isSmsSending;
  // 링크 화면에서 고른 고객의 번호는 메시지 화면에서는 비어 있어요.
  const shownPhone = isPreparedLinkDelivery || !isLinkPhone ? phone : "";
  const recipientPhone = useMemo(
    () => normalizeKoreanPhoneLookupKey(shownPhone),
    [shownPhone],
  );
  const formattedRecipientPhone = recipientPhone ? formatKoreanPhoneNumber(recipientPhone) : "";
  const normalizedEmployeePhone = normalizeKoreanPhoneLookupKey(serviceRecordLinkPreparation?.recipientPhone ?? employeePhone);
  const recipientName = name.trim();
  const trimmedMessage = message.trim();
  const isBodyTooLong = trimmedMessage.length > MAX_BODY_LENGTH;
  const isRecipientValid = recipientPhone ? isValidKoreanPhoneNumber(recipientPhone) : false;
  const shouldUseInlinePhoneRecipient = !requiresRecipientName && usesInlinePhoneRecipientLayout(templateId);
  const shouldShowRecipientNameInPill = requiresRecipientName || shouldUseInlinePhoneRecipient;
  const requiresPriceInfoFields = templateId === "builtin:price-info";
  const recipientValidationMessage = requiresRecipientName && !recipientName
    ? "산모님 성함을 입력하거나 기존 고객을 선택해 주세요"
    : !recipientPhone
      ? "휴대 전화번호를 입력해 주세요"
    : !isRecipientValid
      ? "휴대 전화번호 형식이 올바르지 않아요"
      : null;
  const templateFieldValidationMessage = requiresPriceInfoFields && !voucherType
    ? "바우처 유형을 선택해 주세요"
    : requiresPriceInfoFields && !voucherDuration
      ? "서비스 기간을 선택해 주세요"
      : requiresPriceInfoFields && !area
        ? "지역을 선택해 주세요"
        : requiresPriceInfoFields && !voucherYear
          ? "바우처 연도를 선택해 주세요"
          : null;
  const serviceRecordValidationMessage = employeeId === null || !employeeName.trim()
    ? "관리사님을 선택해 주세요"
    : !normalizedEmployeePhone
      ? "관리사님 전화번호를 선택해 주세요"
      : !isValidKoreanPhoneNumber(normalizedEmployeePhone)
        ? "관리사님 전화번호 형식이 올바르지 않아요"
        : clientId === null
          ? "산모님을 선택해 주세요"
          : serviceRecordLinkPreparation && (serviceRecordLinkPreparation === rejectedServiceRecordPreparation
              || (serviceRecordLinkPreparation.kind === "group" && serviceRecordLinkPreparation.employeeId !== employeeId))
            ? "배정이 변경되었어요. 관리사님과 제공기록지를 다시 선택해 주세요"
            : null;
  const receiptLinkValidationMessage = clientId === null || !recipientName
    ? "산모님을 선택해 주세요"
    : !isRecipientValid
      ? "산모님 전화번호 형식이 올바르지 않아요"
      : !receiptLinkPreparation
        ? "영수증 링크를 준비하고 있어요. 잠시 후 다시 시도해 주세요"
        : receiptLinkPreparation.clientId !== clientId
          || normalizeKoreanPhoneLookupKey(receiptLinkPreparation.recipientPhone) !== recipientPhone
          ? "산모 정보가 변경되었습니다. 산모를 다시 선택해 영수증 링크를 준비해 주세요"
          : null;
  const hasUnfilledValue = extractVariables(trimmedMessage).length > 0;
  const messageValidationMessage = !trimmedMessage
    ? "메시지 본문을 입력해 주세요"
    : isBodyTooLong
      ? `본문은 최대 ${MAX_BODY_LENGTH}자까지 입력할 수 있어요`
      : hasUnfilledValue
        ? requiresPriceInfoFields && !(fullPrice && grant && actualPrice)
          ? "바우처 금액이 비어 있어요. 유형·기간·연도를 확인하거나 본문을 고쳐 주세요"
          : "아직 채워지지 않은 값이 있어요. 빈 칸을 입력하거나 본문을 고쳐 주세요"
        : null;
  const templateValidationMessage = !templateReady
    ? "지점 기본 템플릿을 불러오는 중이라 발송할 수 없습니다."
    : null;
  const currentQueueItem = useMemo<RecipientQueueItem | null>(() => {
    if (isPreparedLinkDelivery || !templateReady || !branchContextReady || isRecipientSearchOpen) return null;
    if (acceptedCurrentPhoneRef.current === recipientPhone) return null;

    if (recipientValidationMessage || templateFieldValidationMessage || messageValidationMessage) {
      return null;
    }

    return {
      id: recipientPhone,
      clientId: selectedClientId,
      name: recipientName,
      phone: recipientPhone,
      formattedPhone: formattedRecipientPhone,
      message: trimmedMessage,
    };
  }, [
    formattedRecipientPhone,
    isPreparedLinkDelivery,
    branchContextReady,
    isRecipientSearchOpen,
    messageValidationMessage,
    recipientName,
    recipientPhone,
    recipientValidationMessage,
    selectedClientId,
    templateFieldValidationMessage,
    templateReady,
    trimmedMessage,
  ]);
  const hasQueuedRecipients = recipientQueue.length > 0;
  // A valid person on screen whose text cannot be sent, not yet listed, would be left out without
  // a word. Send stays pressable for her and says why instead.
  const isHeldBack = !isPreparedLinkDelivery && isRecipientValid && Boolean(messageValidationMessage)
    && !recipientQueue.some((item) => item.phone === recipientPhone && item.clientId === selectedClientId);
  // The same goes for someone half entered beside a list: a number that is not whole, or one
  // without the name this tab needs.
  const isHalfEntered = hasQueuedRecipients && Boolean(recipientPhone && recipientValidationMessage)
    && !recipientQueue.some((item) => item.phone === recipientPhone);
  const staysPressable = isHeldBack || isHalfEntered;
  const validationMessage = templateValidationMessage
    ?? (!branchContextReady
      ? "지점이 변경되어 발송할 수 없습니다. 현재 지점에서 수신자를 다시 입력해 주세요."
      : isServiceRecordLinkDelivery
        ? serviceRecordValidationMessage
        : isReceiptLinkDelivery
          ? receiptLinkValidationMessage
        : hasQueuedRecipients && !staysPressable
          ? null
          : recipientValidationMessage ?? templateFieldValidationMessage ?? messageValidationMessage);
  const isSubmitDisabled = !branchContextReady
    || !templateReady
    || (Boolean(validationMessage) && !staysPressable)
    || (isServiceRecordLinkDelivery && !serviceRecordLinkPreparation)
    || (isReceiptLinkDelivery && !receiptLinkPreparation)
    || isSending
    || isActiveDuplicateCheck
    || (!isPreparedLinkDelivery && smsOutcomeLocked);
  const resolvedFormId = formId ?? `messages-template-send-form-${templateId.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      submissionGuardRef.current = "idle";
    };
  }, []);

  useLayoutEffect(() => {
    if (deliveryModeRef.current === deliveryMode) return;
    deliveryModeRef.current = deliveryMode;
    deliveryGenerationRef.current += 1;
    smsLookupGenerationRef.current = null;
    setIsCheckingDuplicate(false);
    setDuplicateSendCandidates(null);
    duplicateSubmissionRef.current = null;
    if (submissionGuardRef.current !== "sending") submissionGuardRef.current = "idle";
  }, [deliveryMode]);

  useEffect(() => {
    if (isServiceRecordLinkDelivery || feedback?.tone !== "error") return;

    const timer = window.setTimeout(() => {
      feedbackRef.current?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [feedback, isServiceRecordLinkDelivery]);

  useEffect(() => {
    if (!isPreparedLinkDelivery && smsOutcomeLockedRef.current && smsLockedFeedbackRef.current && feedback !== smsLockedFeedbackRef.current) setFeedback(smsLockedFeedbackRef.current);
  }, [feedback, isPreparedLinkDelivery, smsOutcomeLocked]);

  // The refusal for a person held back goes once its reason is gone.
  useEffect(() => {
    if (feedback?.isHeldBack && feedback.message !== validationMessage) setFeedback(null);
  }, [feedback, validationMessage]);

  const clearFeedbackUnlessSmsLocked = () => {
    if (!smsOutcomeLockedRef.current) {
      setFeedback(null);
    }
  };

  const lockSmsOutcome = () => {
    if (!smsOutcomeLockedRef.current) {
      smsOutcomeLockedRef.current = true;
      setSmsOutcomeLocked(true);
    }
  };

  // 본문은 새 이름과 번호보다 한 번 늦게 올라와요. 한 번 더 그려도 그대로인 것만 발송 목록에 올려요.
  const [settledQueueItem, setSettledQueueItem] = useState<RecipientQueueItem | null>(null);
  useEffect(() => {
    setSettledQueueItem(currentQueueItem);
  }, [currentQueueItem]);

  useEffect(() => {
    if (!currentQueueItem || settledQueueItem !== currentQueueItem) return;

    setRecipientQueue((currentQueue) => {
      const existingIndex = currentQueue.findIndex((item) => item.phone === currentQueueItem.phone);

      if (existingIndex === -1) {
        const behind = takenOffRef.current.get(currentQueueItem.phone) ?? [];
        const next = currentQueue.findIndex((item) => behind.includes(item.phone));
        const place = next === -1 ? currentQueue.length : next;
        return [...currentQueue.slice(0, place), currentQueueItem, ...currentQueue.slice(place)];
      }

      const existingItem = currentQueue[existingIndex];
      const shouldUpdateIdentity = requiresRecipientName
        || existingItem.clientId !== currentQueueItem.clientId;
      const shouldUpdateMessage = existingItem.message !== currentQueueItem.message;

      if (!shouldUpdateIdentity && !shouldUpdateMessage) return currentQueue;

      const updated = [...currentQueue];
      updated[existingIndex] = shouldUpdateIdentity
        ? currentQueueItem
        : { ...existingItem, message: currentQueueItem.message };
      return updated;
    });
  }, [currentQueueItem, settledQueueItem, requiresRecipientName]);

  // 값이 덜 채워졌거나 비었거나 너무 긴 글은 보내지 않아요. 그 사람이 목록에 있으면 지금 글이 아니니
  // 빼요. 템플릿을 불러오는 동안 화면의 글은 그 사람의 글이 아니에요.
  // 목록에 올릴 때처럼, 한 번 더 그려도 그대로일 때만 빼요.
  // While staff search, or have erased the name, the text on screen is nobody's new text yet.
  const isBetweenPeople = isRecipientSearchOpen || (requiresRecipientName && !recipientName);
  const hasUnsendableText = templateReady && Boolean(messageValidationMessage);
  const unsendableRecipient = useMemo(
    () => (hasUnsendableText && recipientPhone && !isBetweenPeople
      ? { phone: recipientPhone, clientId: selectedClientId, message: trimmedMessage }
      : null),
    [hasUnsendableText, isBetweenPeople, recipientPhone, selectedClientId, trimmedMessage],
  );
  const [settledUnsendable, setSettledUnsendable] = useState(unsendableRecipient);
  useEffect(() => {
    setSettledUnsendable(unsendableRecipient);
  }, [unsendableRecipient]);

  useEffect(() => {
    if (!unsendableRecipient || settledUnsendable !== unsendableRecipient) return;

    setRecipientQueue((currentQueue) => {
      const place = currentQueue.findIndex(
        (item) => item.phone === unsendableRecipient.phone && item.clientId === unsendableRecipient.clientId,
      );
      if (place === -1) return currentQueue;
      takenOffRef.current.set(unsendableRecipient.phone, currentQueue.slice(place + 1).map((item) => item.phone));
      return currentQueue.filter((_, index) => index !== place);
    });
  }, [unsendableRecipient, settledUnsendable]);

  useEffect(() => {
    onSubmitStateChange?.({
      formId: resolvedFormId,
      isSending,
      isSubmitDisabled,
    });
  }, [isSending, isSubmitDisabled, onSubmitStateChange, resolvedFormId]);

  const syncClientToTemplateForm = (client: Client) => {
    setClientId(client.id);
    setName(client.name);
    setPickedPhone(client.phone);
    setBirthday(client.birthday ?? "");
    setAddress(client.address ?? "");
    setStartDate(client.startDate ?? "");
    setEndDate(client.endDate ?? "");
    setVoucherType(matchVoucherType(client.type ?? ""));
    setVoucherDuration(getClientDurationInDays(client));
    // 연도는 다시 고객을 따라요. 금액은 유형·기간·연도를 담은 뒤에 담아요.
    setVoucherYear(null);
    setVoucherIssuanceYear(client.voucherIssuanceYear ?? null);
    setAmounts({
      fullPrice: client.fullPrice ?? "",
      grant: client.grant ?? "",
      actualPrice: client.actualPrice ?? "",
    });
    setArea(client.areaId ?? "");
  };

  // 고른 고객 위에 다른 이름이나 번호를 쓰면 그 고객의 값은 모두 비워요. 링크 화면에서 고른 고객은
  // 이름 말고는 넘긴 값이 없으니 그것만 비우고, 화면에서 고른 값은 남겨요.
  const leavePickedClient = () => {
    const { clientId: pickedId, isLinkTarget } = useMessageFormStore.getState();
    if (isLinkTarget) resetLinkTarget();
    else if (pickedId !== null) resetClientFields();
  };

  // 고른 고객을 지우거나 덮어쓸 때의 값 정리는 아래 입력 처리에서 해요.
  const handleRecipientChange = (clientId: number | null, client: Client | null) => {
    acceptedCurrentPhoneRef.current = null;
    setSelectedClientId(clientId);
    clearFeedbackUnlessSmsLocked();

    if (client) {
      syncClientToTemplateForm(client);
    }
  };

  const handleManualRecipientNameChange = (value: string) => {
    acceptedCurrentPhoneRef.current = null;
    clearFeedbackUnlessSmsLocked();
    if (value === useMessageFormStore.getState().name) return;

    leavePickedClient();
    setSelectedClientId(null);
    setName(value);
  };

  const handlePhoneChange = (value: string) => {
    phoneFields.onChange("phone", shownPhone, value);
    acceptedCurrentPhoneRef.current = null;
    clearFeedbackUnlessSmsLocked();
    const current = useMessageFormStore.getState();
    // 같은 번호를 다시 적은 것(하이픈 정리)은 고른 고객을 바꾸지 않아요.
    if (!current.isLinkPhone && formatKoreanPhoneNumber(value) === formatKoreanPhoneNumber(current.phone)) {
      setPhone(value);
      return;
    }

    // 번호 없이 저장된 고객을 골랐으면, 번호가 다 적히기 전까지는 그 고객의 번호를 적는 중이에요.
    const typedPhone = normalizeKoreanPhoneLookupKey(current.phone);
    const completesPick = current.awaitsPhone
      && (!isValidKoreanPhoneNumber(typedPhone) || normalizeKoreanPhoneLookupKey(value).startsWith(typedPhone));
    setSelectedClientId(null);
    if (!completesPick) {
      leavePickedClient();
      if (!requiresRecipientName) {
        setName("");
      }
    }
    setPhone(value);
  };

  const handleClearRecipient = ({ clearFeedback = true }: { clearFeedback?: boolean } = {}) => {
    acceptedCurrentPhoneRef.current = null;
    setSelectedClientId(null);
    leavePickedClient();
    setName("");
    setPhone("");
    // The recipient was cleared by the form, not by the user: start the field over.
    resetPhoneFields();
    setRejectedSubmitCount(0);
    if (clearFeedback) {
      clearFeedbackUnlessSmsLocked();
    }
  };

  const handleRemoveQueuedRecipient = (itemToRemove: RecipientQueueItem) => {
    requestKeysRef.current.delete(itemToRemove.id);
    takenOffRef.current.delete(itemToRemove.phone);
    setRecipientQueue((currentQueue) => currentQueue.filter((item) => item.id !== itemToRemove.id));

    if (itemToRemove.phone === recipientPhone) {
      handleClearRecipient();
    }
  };

  const recipientPills = recipientQueue.length > 0 ? (
    <div
      data-component="desktop_messages_sections_template-send-form-recipient-queue"
      className="flex flex-wrap gap-2"
    >
      {recipientQueue.map((item) => (
        <StatusBadge
          key={item.id}
          data-component="desktop_messages_sections_template-send-form-recipient"
          variant="primary"
          size="sm"
          className="w-fit max-w-none justify-start overflow-visible"
        >
          <span className="min-w-0 truncate">
            {shouldShowRecipientNameInPill && item.name
              ? `${item.name} · ${item.formattedPhone}`
              : item.formattedPhone}
          </span>
          <button
            type="button"
            data-component="desktop_messages_sections_template-send-form-recipient_remove"
            className="relative after:absolute after:left-1/2 after:top-1/2 after:h-[calc(44px*var(--glint-ui-scale,1))] after:w-[calc(44px*var(--glint-ui-scale,1))] after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] flex h-[calc(12px*var(--glint-ui-scale,1))] w-[calc(12px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-full text-v3-primary/70 transition-colors hover:text-v3-primary"
            aria-label="수신자 제거"
            onClick={() => handleRemoveQueuedRecipient(item)}
          >
            <X aria-hidden="true" />
          </button>
        </StatusBadge>
      ))}
    </div>
  ) : null;

  // A refused send marks the name and number boxes. With recipients already queued, that is only while
  // someone is half entered: once she is complete or emptied there is nothing to mark.
  const showsRefusal = rejectedSubmitCount > 0 && (!hasQueuedRecipients || isHalfEntered);

  // The phone field of the autocomplete layouts shows its own problems in its
  // label row instead of the top alert (recipients already queued make it optional).
  const phoneSlotMessage: ClientAutocompleteLabelMessage | null = (() => {
    const submitted = rejectedSubmitCount > 0 && !hasQueuedRecipients;
    const resolved = toFieldMessageView(
      locale,
      resolveFieldMessage("phone", phoneFields.stateOf("phone", formattedRecipientPhone), {
        required: !hasQueuedRecipients,
        submitted,
      }),
      "휴대 전화번호",
    );
    if (resolved && resolved.tone !== "ok") return { tone: resolved.tone, text: resolved.text };
    return submitted && recipientValidationMessage
      ? { tone: "error", text: recipientValidationMessage }
      : null;
  })();

  // The recipient name field explains a missing name in its own label row too.
  const recipientNameMessage: ClientAutocompleteLabelMessage | null =
    requiresRecipientName && !recipientName && showsRefusal
      ? { tone: "error", text: "산모님 성함을 입력해 주세요" }
      : null;

  const phoneAutocompleteField = (
    <ClientAutocomplete
      data-component="desktop_messages_sections_template-send-form_phone-autocomplete"
      value={selectedClientId}
      onChange={handleRecipientChange}
      label="휴대 전화번호"
      required
      placeholder="연락처 검색 또는 직접 입력"
      manualValue={shownPhone}
      onManualValueChange={handlePhoneChange}
      displayValueMode="phone"
      searchMode="phone"
      labelMessage={phoneSlotMessage}
      onOpenChange={(open) => {
        setIsRecipientSearchOpen(open);
        if (open) phoneFields.onFocus("phone");
        else phoneFields.onBlur("phone", formattedRecipientPhone);
      }}
    />
  );

  const getRecipientsForSubmit = useCallback(() => {
    if (recipientQueue.length > 0) {
      const queuedRecipients = acceptedCurrentPhoneRef.current
        ? recipientQueue.filter((item) => item.phone !== acceptedCurrentPhoneRef.current)
        : recipientQueue;
      if (currentQueueItem && !queuedRecipients.some((item) => item.phone === currentQueueItem.phone)) {
        return [...queuedRecipients, currentQueueItem];
      }

      return queuedRecipients;
    }

    if (currentQueueItem) return [currentQueueItem];

    return [];
  }, [currentQueueItem, recipientQueue]);

  const getBranchContextError = () => {
    if (!capturedBranchIdRef.current) {
      return "지점을 선택한 뒤 발송해 주세요.";
    }

    if (!isBranchContextAligned(capturedBranchIdRef.current)) {
      return "지점이 변경되어 발송을 취소했어요. 현재 지점에서 수신자를 다시 입력해 주세요.";
    }

    return null;
  };

  const rejectBranchContextChange = () => {
    const errorMessage = getBranchContextError();
    if (!errorMessage) return false;

    setFeedback({ tone: "error", message: errorMessage });
    return true;
  };

  const sendMessages = async (submittedSnapshot: SmsSubmissionSnapshot, confirmations: DuplicateSendMatch[] = []) => {
    const { recipients } = submittedSnapshot;
    if (smsOutcomeLockedRef.current) {
      submissionGuardRef.current = "idle";
      return;
    }
    if (rejectBranchContextChange()) {
      submissionGuardRef.current = "idle";
      setDuplicateSendCandidates(null);
      return;
    }

    if (!templateReady) {
      submissionGuardRef.current = "idle";
      setDuplicateSendCandidates(null);
      setFeedback({
        tone: "error",
        message: templateValidationMessage ?? "지점 기본 템플릿을 불러오는 중이라 발송할 수 없습니다.",
      });
      return;
    }
    if (recipients.length === 0 || validationMessage) {
      setFeedback({ tone: "error", message: validationMessage ?? "발송할 수신자 정보를 입력해 주세요." });
      submissionGuardRef.current = "idle";
      return;
    }

    const sendId = ++smsSendIdRef.current;
    setIsSmsSending(true);
    setFeedback(null);
    setDuplicateSendCandidates(null);

    try {
      const settled = await Promise.allSettled(
        submittedSnapshot.payloads.map((payload, index) => {
          const preflight = confirmations.find((match) => match.recipient.id === recipients[index].id)?.preflight;
          return messageDeliveryApi.sendSms({
            ...payload,
            ...(preflight ? { duplicateDecision: {
              confirmed: true,
              checkedAt: preflight.checkedAt,
              matchIds: [...preflight.matchIds],
              payloadHash: preflight.payloadHash,
            } } : {}),
          }, submittedSnapshot.branchId ?? undefined);
        }),
      );

      if (!mountedRef.current) return;

      const attempts: SmsAttemptResult[] = settled.map((result, index) => {
        const recipient = recipients[index];
        if (result.status === "fulfilled") {
          if (isStrictSmsQueueResponse(result.value)) return { recipient, classification: "accepted", queue: result.value };
          return isStrictSmsSuccess(result.value)
            ? { recipient, classification: "accepted" }
            : {
                recipient,
                classification: "blocked",
                normalized: normalizeMalformedSmsResponse(result.value),
              };
        }

        const normalized = normalizeSmsFailure(result.reason);
        if (isDuplicateConflict(result.reason)) return { recipient, classification: "duplicate", normalized };
        return {
          recipient,
          classification: normalized.verified && normalized.outcome === "NOT_APPLIED"
            ? "not-applied"
            : "blocked",
          normalized,
        };
      });

      const duplicateAttempts = attempts.filter((attempt) => attempt.classification === "duplicate");
      const acceptedSummaryText = describeSmsOutcomes(attempts);
      const acceptedRecipients = attempts
        .filter((attempt) => attempt.classification === "accepted")
        .map((attempt) => attempt.recipient);
      const notAppliedAttempts = attempts.filter((attempt) => attempt.classification === "not-applied");
      const blockedAttempts = attempts.filter((attempt) => attempt.classification === "blocked");
      for (const recipient of acceptedRecipients) requestKeysRef.current.delete(recipient.id);
      const acceptedPhones = new Set(acceptedRecipients.map((recipient) => recipient.phone));
      const submissionStillCurrent = isSmsSubmissionSnapshotCurrent(submittedSnapshot);

      setRecipientQueue((currentQueue) =>
        currentQueue.filter((item) => !acceptedRecipients.some((recipient) => recipientsMatch([recipient], [item]))),
      );
      if (submissionStillCurrent && acceptedPhones.has(recipientPhone)) {
        handleClearRecipient({ clearFeedback: false });
        acceptedCurrentPhoneRef.current = recipientPhone;
      }

      if (blockedAttempts.length > 0) {
        lockSmsOutcome();
        const firstBlocked = blockedAttempts[0]?.normalized;
        const safeFailureMessage = withSmsStatusCheckGuidance(
          firstBlocked?.message ?? "문자 발송 결과를 확인할 수 없어요.",
        );
        const acceptedSummary = acceptedRecipients.length > 0 ? `${acceptedSummaryText} ` : "";
        smsLockedFeedbackRef.current = {
          tone: "error",
          message: `${acceptedSummary}${safeFailureMessage}`,
          requestId: firstBlocked?.problem?.requestId,
        };
        if (submissionStillCurrent) setFeedback(smsLockedFeedbackRef.current);
      } else if (notAppliedAttempts.length > 0) {
        const firstNotApplied = notAppliedAttempts[0]?.normalized;
        const acceptedSummary = acceptedRecipients.length > 0 ? `${acceptedSummaryText} ` : "";
        if (submissionStillCurrent) {
          setFeedback({
            tone: "error",
            message: `${acceptedSummary}${firstNotApplied?.message ?? "입력 내용을 확인해 주세요."} 수정한 뒤 다시 시도해 주세요.`,
            requestId: firstNotApplied?.problem?.requestId,
          });
        }
      } else if (duplicateAttempts.length > 0) {
        if (submissionStillCurrent) {
          // A conflict never reuses the previous acknowledgement or silently resends.
          setFeedback({ tone: "error", message: `${acceptedRecipients.length ? `${acceptedSummaryText} ` : ""}중복 기록이 변경됐어요. 다시 확인한 뒤 전송해 주세요.` });
        }
      } else {
        if (submissionStillCurrent) {
          setFeedback({ tone: "success", message: acceptedSummaryText });
          takenOffRef.current.clear();
          setRecipientQueue([]);
          handleClearRecipient({ clearFeedback: false });
        }
      }
      if (duplicateAttempts.length > 0 && blockedAttempts.length === 0 && submissionStillCurrent) {
        const retrySnapshot = createSmsSubmissionSnapshot(duplicateAttempts.map((attempt) => attempt.recipient));
        // Keep only the still pending recipients when some requests were accepted.
        const lookupId = ++smsLookupIdRef.current;
        try {
          const fresh = await findDuplicateBeforeSend(retrySnapshot, lookupId);
          if (mountedRef.current && acceptedRecipients.length === 0 && notAppliedAttempts.length === 0 && isSmsSubmissionSnapshotCurrent(submittedSnapshot) && fresh.length > 0) {
            duplicateSubmissionRef.current = retrySnapshot;
            setDuplicateSendCandidates(fresh);
            submissionGuardRef.current = "awaiting-confirm";
          }
        } catch {
          if (mountedRef.current && isSmsSubmissionSnapshotCurrent(submittedSnapshot)) setFeedback({ tone: "error", message: "중복 발송 여부를 다시 확인하지 못했어요. 다시 확인해 주세요." });
        }
      }
    } finally {
      if (smsSendIdRef.current === sendId) {
        if (submissionGuardRef.current !== "awaiting-confirm") {
          duplicateSubmissionRef.current = null;
          submissionGuardRef.current = "idle";
        }
        if (mountedRef.current) {
          setIsSmsSending(false);
        }
      }
    }
  };

  const findDuplicateBeforeSend = async (
    snapshot: SmsSubmissionSnapshot,
    lookupId: number,
  ): Promise<DuplicateSendMatch[]> => {
    smsLookupGenerationRef.current = snapshot.deliveryGeneration;
    setIsCheckingDuplicate(true);
    try {
      const results = await Promise.all(snapshot.payloads.map((payload) =>
        messageDeliveryApi.checkSmsDuplicate(payload, snapshot.branchId ?? undefined),
      ));
      return results.flatMap((preflight, index) => preflight.matchIds.length > 0
        ? [{ recipient: snapshot.recipients[index], preflight }]
        : []);
    } finally {
      if (smsLookupIdRef.current === lookupId) {
        smsLookupGenerationRef.current = null;
        setIsCheckingDuplicate(false);
      }
    }
  };

  const createSmsSubmissionSnapshot = useCallback((recipients: RecipientQueueItem[]): SmsSubmissionSnapshot => ({
    recipients: recipients.map((recipient) => ({ ...recipient })),
    templateId,
    templateName,
    message,
    requiresRecipientName,
    deliveryMode,
    deliveryGeneration: deliveryGenerationRef.current,
    branchId: capturedBranchId,
    editorIdentity: JSON.stringify([phone, name, selectedClientId, clientId]),
    payloads: recipients.map((recipient) => {
      const payload: SendMessageDeliverySmsRequest = {
        receiver: recipient.formattedPhone,
        message: recipient.message,
        msgType: "AUTO",
        triggerType: "immediate",
        ...(templateRef ? { templateRef } : {}),
        ...(recipient.clientId !== null ? { clientId: recipient.clientId } : {}),
        ...(requiresRecipientName && recipient.name ? { recipientName: recipient.name } : {}),
        ...(getTextByteLength(recipient.message) > SMS_BYTE_LIMIT ? { title: getLmsTitle(templateName) } : {}),
      };
      const signature = JSON.stringify([capturedBranchId, templateId, templateName, payload]);
      let entry = requestKeysRef.current.get(recipient.id);
      if (!entry || entry.signature !== signature) {
        entry = { signature, key: crypto.randomUUID() };
        requestKeysRef.current.set(recipient.id, entry);
      }
      return { ...payload, idempotencyKey: entry.key };
    }),
  }), [capturedBranchId, clientId, deliveryMode, message, name, phone, requiresRecipientName, selectedClientId, templateId, templateName, templateRef]);

  const isSmsSubmissionSnapshotCurrent = useCallback((snapshot: SmsSubmissionSnapshot) => {
    const latest = latestSmsSnapshotRef.current;
    return deliveryModeRef.current === "sms"
      && snapshot.deliveryMode === "sms"
      && snapshot.deliveryGeneration === deliveryGenerationRef.current
      && latest !== null
      && latest.deliveryMode === "sms"
      && latest.deliveryGeneration === deliveryGenerationRef.current
      && snapshot.branchId === latest.branchId
      && isBranchContextAligned(snapshot.branchId)
      && snapshot.editorIdentity === latest.editorIdentity
      && snapshot.templateId === latest.templateId
      && snapshot.templateName === latest.templateName
      && snapshot.message === latest.message
      && snapshot.requiresRecipientName === latest.requiresRecipientName
      && recipientsMatch(snapshot.recipients, latest.recipients);
  }, []);

  useLayoutEffect(() => {
    if (isPreparedLinkDelivery) return;
    latestSmsSnapshotRef.current = createSmsSubmissionSnapshot(getRecipientsForSubmit());
    if (duplicateSubmissionRef.current && !isSmsSubmissionSnapshotCurrent(duplicateSubmissionRef.current)) {
      duplicateSubmissionRef.current = null;
      setDuplicateSendCandidates(null);
      if (submissionGuardRef.current === "awaiting-confirm") submissionGuardRef.current = "idle";
    }
  }, [createSmsSubmissionSnapshot, getRecipientsForSubmit, isPreparedLinkDelivery, isSmsSubmissionSnapshotCurrent, resolvedBranchId]);

  const sendServiceRecordLink = async () => {
    if (serviceSendInFlight.current || rejectBranchContextChange() || !templateReady) {
      return;
    }

    if (clientId === null || employeeId === null || !serviceRecordLinkPreparation) {
      const errorMessage =
        serviceRecordValidationMessage ??
        "제공기록지 링크를 준비하고 있어요. 잠시 후 다시 시도해 주세요";
      setFeedback({ tone: "error", message: errorMessage });
      toast({ variant: "destructive", description: errorMessage });
      return;
    }

    const preparation = serviceRecordLinkPreparation;
    const current = useMessageFormStore.getState();
    if (current.clientId !== clientId || current.employeeId !== employeeId) return;
    if (preparation.kind === "group" && preparation.employeeId !== employeeId) return;
    serviceSendInFlight.current = true;
    const sendId = ++serviceSendIdRef.current;
    setIsServiceRecordLinkSending(true);
    setFeedback(null);
    const failureStage: ServiceRecordLinkFailureStage = "send";

    try {
      if (preparation.kind !== "group") serviceRecordSendAttempt.current = null;
      const response = preparation.kind === "group"
        ? await beginServiceRecordSendAttempt(serviceRecordSendAttempt, preparation.scheduleId, preparation)(
          (requestId) => serviceRecordsApi.sendLink(preparation.scheduleId, {
            requestId,
            ...(preparation.version === 2 && { version: 2 }),
            employeeId: preparation.employeeId,
            recipientPhone: preparation.recipientPhone,
            members: preparation.members.map(({ caseId, assignmentVersion, preparedLinkToken }) => ({
              caseId, assignmentVersion, preparedLinkToken,
            })),
          }),
        )
        : await serviceRecordsApi.sendLink(preparation.scheduleId, {
          preparedLinkToken: preparation.preparedLinkToken, recipientPhone: preparation.recipientPhone,
        });
      const { status } = response.data;

      if (status === "sent") {
        setFeedback({ tone: "success", message: "제공기록지 링크를 바로 보냈어요" });
        toast({ variant: "success", description: "제공기록지 링크를 바로 보냈어요" });
        if (currentServiceRecordPreparation.current === preparation) {
          resetEmployeeFields();
          resetClientFields();
        }
      } else if (status === "processing" || status === "dispatching") {
        setFeedback({ tone: "success", message: "제공기록지 링크를 보내고 있어요" });
        toast({ description: "제공기록지 링크를 보내고 있어요" });
      } else {
        const errorMessage =
          status === "pending"
            ? "바로 보내지 못해 재시도 대기열에 넣었어요"
            : "제공기록지 링크를 바로 보내지 못했어요";
        setFeedback({ tone: "error", message: errorMessage });
        toast({ variant: "destructive", description: errorMessage });
      }
    } catch (error) {
      const problem = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" }).problem;
      if (problem?.code === "SERVICE_RECORD_WRITE_TARGET_CHANGED") {
        setRejectedServiceRecordPreparation(preparation);
        void queryClient.invalidateQueries({ queryKey: serviceRecordKeys.clientOverview(clientId) });
      }
      // A definite refusal may mean the prepared link was reset or expired; prepare a fresh one.
      // Without a definite answer, keep it so a retry repeats the same request.
      // Not fenced on the visible preparation: a concurrent refetch hides it for a moment.
      const status = (error as { response?: { status?: number } } | null)?.response?.status;
      if (status !== undefined && status >= 400 && status < 500) onServiceRecordLinkRejected?.();
      const errorMessage = getServiceRecordLinkErrorMessage(error, failureStage);
      setFeedback({ tone: "error", message: errorMessage });
      toast({ variant: "destructive", description: errorMessage });
    } finally {
      serviceSendInFlight.current = false;
      void queryClient.invalidateQueries({ queryKey: messageTriggerKeys.upcoming() });
      void queryClient.invalidateQueries({ queryKey: messageTriggerKeys.history() });
      if (serviceSendIdRef.current === sendId && mountedRef.current) {
        setIsServiceRecordLinkSending(false);
      }
    }
  };

  const sendReceiptLink = async () => {
    if (rejectBranchContextChange() || !templateReady) {
      return;
    }

    if (clientId === null || !receiptLinkPreparation) {
      const errorMessage =
        receiptLinkValidationMessage
        ?? "영수증 링크를 준비하고 있어요. 잠시 후 다시 시도해 주세요";
      setFeedback({ tone: "error", message: errorMessage });
      toast({ variant: "destructive", description: errorMessage });
      return;
    }

    const sendId = ++receiptSendIdRef.current;
    setIsReceiptLinkSending(true);
    setFeedback(null);

    try {
      await eformsignApi.sendReceiptLink(receiptLinkPreparation.documentId, {
        clientId: receiptLinkPreparation.clientId,
        recipientPhone: receiptLinkPreparation.recipientPhone,
      });
      const successMessage = "서비스 종료 안내 발송 요청을 접수했어요";
      setFeedback({ tone: "success", message: successMessage });
      toast({ variant: "success", description: successMessage });
      resetClientFields();
    } catch (error) {
      const errorMessage = describeReceiptLinkError(error);
      setFeedback({ tone: "error", message: errorMessage });
      toast({ variant: "destructive", description: errorMessage });
    } finally {
      void queryClient.invalidateQueries({ queryKey: messageTriggerKeys.upcoming() });
      void queryClient.invalidateQueries({ queryKey: messageTriggerKeys.history() });
      if (receiptSendIdRef.current === sendId && mountedRef.current) {
        setIsReceiptLinkSending(false);
      }
    }
  };

  // After a refused send, move focus to the first field that now shows an error.
  useEffect(() => {
    if (rejectedSubmitCount === 0) return;
    document
      .getElementById(resolvedFormId)
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  }, [rejectedSubmitCount, resolvedFormId]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!mountedRef.current) return;
    if (rejectBranchContextChange()) return;
    if (
      !isPreparedLinkDelivery
      && (submissionGuardRef.current !== "idle" || smsOutcomeLockedRef.current)
    ) {
      return;
    }

    // The browser's check is passed over for empty boxes only. A wrong value, such as a number
    // outside its range, still stops the send.
    const wrongBox = Array.from(event.currentTarget.querySelectorAll("input")).find(
      ({ validity }) => validity.rangeUnderflow || validity.rangeOverflow || validity.stepMismatch,
    );
    if (wrongBox) {
      wrongBox.reportValidity();
      return;
    }

    if (validationMessage) {
      setRejectedSubmitCount((count) => count + 1);
      // A recipient name or phone problem is explained by that field's own message;
      // the top alert stays for problems that belong to no single field.
      const isRecipientFieldProblem = validationMessage === recipientValidationMessage && !isHeldBack;
      setFeedback(isRecipientFieldProblem ? null : { tone: "error", message: validationMessage, isHeldBack });
      if (isPreparedLinkDelivery) {
        toast({ variant: "destructive", description: validationMessage });
      }
      return;
    }

    if (isServiceRecordLinkDelivery) {
      await sendServiceRecordLink();
      return;
    }
    if (isReceiptLinkDelivery) {
      await sendReceiptLink();
      return;
    }

    const recipients = getRecipientsForSubmit();
    if (recipients.length === 0) {
      setFeedback({ tone: "error", message: "발송할 수신자 정보를 입력해 주세요." });
      return;
    }

    const snapshot = createSmsSubmissionSnapshot(recipients);
    submissionGuardRef.current = "checking";
    const lookupId = ++smsLookupIdRef.current;
    let duplicates: DuplicateSendMatch[];
    try {
      duplicates = await findDuplicateBeforeSend(snapshot, lookupId);
    } catch (error) {
      if (smsLookupIdRef.current === lookupId && submissionGuardRef.current === "checking") {
        submissionGuardRef.current = "idle";
      }
      if (!normalizeSmsFailure(error).canceled && isSmsSubmissionSnapshotCurrent(snapshot)) {
        setFeedback({
          tone: "error",
          message: withSmsStatusCheckGuidance("중복 발송 여부를 확인하지 못했어요."),
        });
      }
      return;
    }

    if (!mountedRef.current || submissionGuardRef.current !== "checking") {
      return;
    }
    if (!isSmsSubmissionSnapshotCurrent(snapshot)) {
      if (smsLookupIdRef.current === lookupId) submissionGuardRef.current = "idle";
      return;
    }

    if (duplicates.length > 0) {
      setFeedback(null);
      setDuplicateSendCandidates(duplicates);
      duplicateSubmissionRef.current = snapshot;
      submissionGuardRef.current = "awaiting-confirm";
      return;
    }

    submissionGuardRef.current = "sending";
    await sendMessages(snapshot);
  };

  const handleConfirmDuplicateSend = async () => {
    if (
      !mountedRef.current
      || deliveryModeRef.current !== "sms"
      || submissionGuardRef.current !== "awaiting-confirm"
    ) return;

    const snapshot = duplicateSubmissionRef.current;
    if (!snapshot || !isSmsSubmissionSnapshotCurrent(snapshot)) {
      duplicateSubmissionRef.current = null;
      setDuplicateSendCandidates(null);
      submissionGuardRef.current = "idle";
      if (deliveryModeRef.current === "sms") {
        setFeedback({ tone: "error", message: "입력 내용이 변경되어 전송 확인을 다시 진행해 주세요." });
      }
      return;
    }

    submissionGuardRef.current = "sending";
    await sendMessages(snapshot, duplicateSendCandidates ?? []);
  };

  const activeDuplicateSendCandidates = !isPreparedLinkDelivery
    && duplicateSubmissionRef.current?.deliveryMode === "sms"
    && duplicateSubmissionRef.current.deliveryGeneration === deliveryGenerationRef.current
    ? duplicateSendCandidates
    : null;

  return (
    <form
      id={resolvedFormId}
      data-component="desktop_messages_sections_template-send-form"
      data-template-id={templateId}
      className={cn("flex min-h-0 flex-col gap-4 rounded-[20px] bg-v3-dim-white p-5", className)}
      onSubmit={handleSubmit}
      // The browser would hold the press on an empty required box. That would hide why someone is
      // left out, and would stop a send whose text needs nothing from the box: the person on
      // screen is complete, or nobody is on screen and the list is what goes out.
      noValidate={staysPressable || currentQueueItem !== null || (hasQueuedRecipients && !recipientName && !recipientPhone)}
    >
      <div data-component="desktop_messages_sections_template-send-form_header" className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-[calc(14.4px*var(--glint-ui-scale,1))] font-bold text-v3-dark">전송 정보</h3>
          {!isServiceRecordLinkDelivery ? (
            <p className="mt-0.5 text-[calc(12px*var(--glint-ui-scale,1))] text-v3-text-muted">
              메시지 전송에 필요한 정보를 입력해 주세요.
            </p>
          ) : null}
        </div>
        {showSubmitButton ? (
          <Button
            type="submit"
            disabled={isSubmitDisabled}
            loading={isSending || isActiveDuplicateCheck}
            loadingLabel={isSending ? "발송 중" : "확인 중"}
            className="shrink-0"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            즉시 발송
          </Button>
        ) : null}
      </div>

      {branchContextReady ? (
        isPreparedLinkDelivery ? (
          children ? <TemplateFieldGrid layout="stack">{children}</TemplateFieldGrid> : null
        ) : shouldUseInlinePhoneRecipient ? (
          <>
            <div
              data-component="desktop_messages_sections_template-send-form_phone-field"
              className="min-w-0 w-full"
            >
              {phoneAutocompleteField}
            </div>
            {children ? <TemplateFieldGrid layout="stack">{children}</TemplateFieldGrid> : null}
          </>
        ) : (
          <TemplateFieldGrid layout="stack">
            {requiresRecipientName ? (
              <>
                <TemplateFieldGridItem dataComponent="desktop_messages_sections_template-send-form_recipient-field">
                  <ClientAutocomplete
                    data-component="desktop_messages_sections_template-send-form_recipient-field_autocomplete"
                    value={selectedClientId}
                    onChange={handleRecipientChange}
                    label="산모님 성함"
                    required
                    placeholder="새로 입력 또는 기존 고객 선택"
                    manualValue={name}
                    onManualValueChange={handleManualRecipientNameChange}
                    onOpenChange={setIsRecipientSearchOpen}
                    labelMessage={recipientNameMessage}
                  />
                </TemplateFieldGridItem>

                <TemplateFieldGridItem dataComponent="desktop_messages_sections_template-send-form_phone-field">
                  <ContactInput
                    phone={shownPhone}
                    setPhone={handlePhoneChange}
                    label="휴대 전화번호"
                    placeholder="010-1234-5678"
                    required
                    submitted={showsRefusal}
                  />
                </TemplateFieldGridItem>
              </>
            ) : (
              <TemplateFieldGridItem dataComponent="desktop_messages_sections_template-send-form_phone-field">
                {phoneAutocompleteField}
              </TemplateFieldGridItem>
            )}

            {children}
          </TemplateFieldGrid>
        )
      ) : (
        <StatusBadge variant="neutral" size="sm">
          지점 정보를 확인하는 중이라 수신자 입력을 잠시 사용할 수 없습니다.
        </StatusBadge>
      )}

      {branchContextReady && !isPreparedLinkDelivery ? recipientPills : null}

      {feedback ? (
        <div
          ref={feedbackRef}
          data-component="desktop_messages_sections_template-send-form_feedback"
          className={cn(
            "mt-4 rounded-[14px] px-4 py-3 text-[calc(12.48px*var(--glint-ui-scale,1))] font-semibold",
            feedback.tone === "success"
              ? "bg-v3-primary-light text-v3-primary"
              : "bg-v3-burgundy-light text-v3-burgundy",
          )}
          role="status"
          tabIndex={feedback.tone === "error" ? -1 : undefined}
        >
          {feedback.message}
          {feedback.requestId ? (
            <span
              data-component="desktop_messages_sections_template-send-form_feedback_request-id"
              className="mt-1 block text-[0.72rem] font-medium"
            >
              요청 ID: {feedback.requestId}
            </span>
          ) : null}
        </div>
      ) : null}

      <TwoButtonModal
        open={Boolean(activeDuplicateSendCandidates && activeDuplicateSendCandidates.length > 0)}
        size="detail"
        onOpenChange={(open) => {
          if (!open) {
            setDuplicateSendCandidates(null);
            duplicateSubmissionRef.current = null;
            if (submissionGuardRef.current === "awaiting-confirm") {
              submissionGuardRef.current = "idle";
            }
          }
        }}
        dataComponent="desktop_messages_sections_duplicate-send-confirm-dialog"
        headerDataComponent="desktop_messages_sections_duplicate-send-confirm-dialog_header"
        bodyDataComponent="desktop_messages_sections_duplicate-send-confirm-dialog_main"
        footerDataComponent="desktop_messages_sections_duplicate-send-confirm-dialog_footer"
        title="중복 전송 확인"
        description={
          activeDuplicateSendCandidates && activeDuplicateSendCandidates.length > 1
            ? `최근 같은 내용의 메시지를 보낸 기록이 ${activeDuplicateSendCandidates.length}건 있습니다. 동일한 메시지를 재전송 할까요?`
            : "최근 같은 내용의 메시지를 보낸 기록이 있습니다. 동일한 메시지를 재전송 할까요?"
        }
        isDescriptionVisuallyHidden={false}
        approvalLabel="전송"
        pendingLabel="전송 중"
        isPending={isSending}
        onApprove={() => void handleConfirmDuplicateSend()}
      >
        {activeDuplicateSendCandidates && activeDuplicateSendCandidates.length > 0 ? (
          <div
            data-component="desktop_messages_sections_template-send-form_duplicate-send-confirm-list"
            className="flex flex-col gap-2"
          >
            {activeDuplicateSendCandidates.map((match) => (
              <div
                key={match.recipient.phone}
                data-component="desktop_messages_sections_template-send-form_duplicate-send-confirm-list_recent"
                className="rounded-[16px] bg-v3-dim-white px-4 py-3"
              >
                {shouldShowRecipientNameInPill && match.recipient.name ? (
                  <p className="mb-1 truncate text-[0.78rem] font-semibold text-v3-dark">
                    {match.recipient.name} · {match.recipient.formattedPhone}
                  </p>
                ) : (
                  <p className="mb-1 truncate text-[0.78rem] font-semibold text-v3-dark">
                    {match.recipient.formattedPhone}
                  </p>
                )}
                <span className="flex min-w-0 shrink-0 items-center gap-[calc(4px*var(--glint-ui-scale,1))] text-[0.78rem] font-semibold text-v3-text-muted">
                  <Calendar className="h-[calc(12px*var(--glint-ui-scale,1))] w-[calc(12px*var(--glint-ui-scale,1))] shrink-0" />
                  최근 전송 {match.preflight.latestSentAt ? formatDuplicateSentAt(match.preflight.latestSentAt) : "기록 확인됨"}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </TwoButtonModal>

    </form>
  );
}
