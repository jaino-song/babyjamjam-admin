"use client";

import {
  resetServiceRecordHousehold,
  serviceRecordHouseholdResetLinks,
  serviceRecordHouseholdResetPlan,
  serviceRecordResetResultBabyLabel,
  serviceRecordResetTarget,
  serviceRecordResetUrl,
  type ServiceRecordHouseholdResetResult,
} from "@babyjamjam/shared/utils";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarCheck, CircleAlert, FileCheck2, MessageCircle, MoreVertical, RotateCcw, Send, SquarePen, Trash2, TriangleAlert, User } from "lucide-react";
import { isAxiosError } from "axios";

import { Client } from "@/lib/client/types";
import { getMobileClientBadges } from "@/lib/client/badges";
import { getClientDocumentStatusMeta } from "@babyjamjam/shared/constants/client-document-status";
import { serviceRecordBabyLabel, serviceRecordCaseLabel } from "@babyjamjam/shared/constants/service-record-display";
import { serviceRecordBundleTokenFromUrl } from "@babyjamjam/shared/message/service-record-links";
import type { ResetServiceRecordLinkResponse, ServiceRecordOverview } from "@babyjamjam/shared/types/service-record";
import { sessionCutOriginal } from "@babyjamjam/shared/client/session-cut-display";
import {
  CONTRACT_DOC_DISPLAY_STATUS_LABELS,
  CONTRACT_VOID_COPY,
  CONTRACT_VOID_ROW_LABEL,
  CONTRACT_VOIDED_BY_UNKNOWN_LABEL,
  isContractVoidable,
  isContractDocDisplayStatus,
} from "@babyjamjam/shared/constants/eformsign-doc-status";
import { isReviewerRejectedEformsignStatus } from "@babyjamjam/shared/constants/eformsign-status-codes";
import type { StatusBadgeVariant } from "@babyjamjam/shared/tokens/status-badge";
import { EformsignDocument } from "@/lib/eformsign/types";
import {
  fetchClientServiceRecords,
  resetServiceRecordLink,
  serviceRecordQueryKeys,
  useClientServiceRecords,
} from "@/hooks/useServiceRecords";
import { fetchClient } from "@/hooks/useClients";
import { useConfirmBooking } from "@/features/clients";
import { canEditServiceRecordSchedule } from "@/features/clients/types";
import { eformsignApi, type EformsignLinkConfirmation } from "@/services/api";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { canManageBranchFromAuthQuery } from "@/lib/auth/branch-role-policy";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import { formatBirthdayYYMMDD } from "@babyjamjam/shared/utils/birthday";
import { ApprovalTwoButtonModal } from "@/components/app/ui/ApprovalTwoButtonModal";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import {
  MESSAGE_HISTORY_STATUS_LABELS,
  MESSAGE_RESENT_LABEL,
  MESSAGE_JOB_RESEND_COPY,
  normalizeApiError,
  getMessageHistoryDetailStatusLabel,
  formatMessageDateTimeCompact,
  formatFailedMessageReason,
  formatMessageFailureReason,
  getMessageChannelLabel,
  getMessageHistoryTitle,
  getMessageHistoryTimestamp,
  type MessageResendBlock,
  type MessageResendBlockedBy,
  type MessageResendBlockedRecipient,
} from "@babyjamjam/shared";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  DetailTabPills,
  DocRowsSkeleton,
  InfoCard,
  InfoRow,
  MobileDetailActions,
  MobileDetailHeader,
  MobileDetailPage,
  MobileDetailTabPanel,
} from "@/components/app/mobile-redesign/detail-sheet";
import { ClientMessageHistoryDetail } from "@/components/app/clients/client-message-history-detail";
import { ClientServiceRecords, type ServiceRecordLinkResetSelection } from "@/components/app/clients/client-service-records";
import { ServiceRecordLinkResetResultModal } from "@/components/app/clients/ServiceRecordLinkResetResultModal";
import { ServiceRecordScheduleSheet } from "@/components/app/service-record/ServiceRecordScheduleSheet";
import { scheduleText } from "@/components/app/service-record/service-record-schedule-messages";
import { useLocale } from "@/providers/LocaleProvider";
import type { ContractReissueOptions } from "@/hooks/useIssueContract";
import { useSendClientReceipt } from "@/hooks/use-send-client-receipt";
import { SendClientReceiptDialog } from "./SendClientReceiptDialog";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";
import { useResendMessageTriggerJob, useRetryMessageHistory } from "@/features/message-triggers/hooks/use-message-triggers";
import { canRetryFailedHistory, getResendableJobId, retryMessageHistory } from "@/features/message-triggers/retry-history";

import { ContractDocumentPreview } from "@/components/app/contracts/contract-document-preview";
import { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import { ContractLinkConfirmSheet } from "./contract-link-confirm-sheet";
import { formatPrice, SessionCutValue } from "./SessionCutValue";
import { SERVICE_RECORD_OVERDUE_NOTICE } from "./service-record-overdue";

type UnknownRecord = Record<string, unknown>;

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

function documentFieldValue(doc: EformsignDocument | null | undefined, fieldIds: readonly string[]): string | null {
  if (!doc) return null;

  const normalizeFieldId = (value: string) => value.replace(/[\s_\-:/.()[\]{}]+/g, "").toLowerCase();
  const canUseReverseContains = (value: string) => /^[a-z0-9]+$/.test(value) && value.length >= 5;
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
        (id) =>
          normalizedToken === id ||
          normalizedToken.includes(id) ||
          (canUseReverseContains(normalizedToken) && id.includes(normalizedToken)),
      );
    })) {
      const value = valueFromFieldRecord(record);
      if (value) return value;
    }
  }

  return null;
}

function numericText(value: string | null | undefined): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  return digits || null;
}

function normalizeYymmdd(value: string | null | undefined): string | null {
  if (!value) return null;
  const digits = value.replace(/\D/g, "");
  if (digits.length === 6) return digits;
  if (digits.length >= 8) return `${digits.slice(2, 4)}${digits.slice(4, 6)}${digits.slice(6, 8)}`;
  return null;
}

function yymmddToIsoDate(value: string | null | undefined): string | null {
  const yymmdd = normalizeYymmdd(value);
  if (!yymmdd) return null;

  const yy = Number(yymmdd.slice(0, 2));
  const month = yymmdd.slice(2, 4);
  const day = yymmdd.slice(4, 6);
  const year = yy >= 70 ? 1900 + yy : 2000 + yy;
  const iso = `${year}-${month}-${day}`;
  const date = new Date(`${iso}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : iso;
}

function compactDateToIsoDate(value: string | null | undefined): string | null {
  const digits = (value ?? "").replace(/\D/g, "");
  if (digits.length < 8) return null;

  const year = digits.slice(0, 4);
  const month = digits.slice(4, 6);
  const day = digits.slice(6, 8);
  const iso = `${year}-${month}-${day}`;
  const date = new Date(`${iso}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : iso;
}

function formatIsoDateParts(isoDate: string): string | null {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  return `${match[1]}.${match[2]}.${match[3]}`;
}

function isoDateFromTimestamp(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const numericValue = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numericValue) || numericValue <= 0) return null;

  const timestamp = numericValue < 10_000_000_000 ? numericValue * 1000 : numericValue;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;

  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function twoDigitPart(value: string | null | undefined): string | null {
  const digits = numericText(value);
  if (!digits) return null;
  return digits.slice(-2).padStart(2, "0");
}

function fourDigitYear(value: string | null | undefined): string | null {
  const digits = numericText(value);
  if (!digits) return null;
  if (digits.length >= 4) return digits.slice(-4);
  const yy = Number(digits.slice(-2));
  return String(yy >= 70 ? 1900 + yy : 2000 + yy);
}

function documentDateFromParts(
  doc: EformsignDocument | null | undefined,
  parts: {
    year: readonly string[];
    month: readonly string[];
    day: readonly string[];
  },
): string | null {
  const year = fourDigitYear(documentFieldValue(doc, parts.year));
  const month = twoDigitPart(documentFieldValue(doc, parts.month));
  const day = twoDigitPart(documentFieldValue(doc, parts.day));
  if (!year || !month || !day) return null;

  const iso = `${year}-${month}-${day}`;
  const date = new Date(`${iso}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : iso;
}

function firstValue(...values: Array<string | number | null | undefined>): string | null {
  for (const value of values) {
    const normalized = typeof value === "number" ? String(value) : value?.trim();
    if (normalized) return normalized;
  }
  return null;
}

function formatDate(dateStr: string | null | undefined): string {
  if (!dateStr) return "-";
  const normalized = compactDateToIsoDate(dateStr) ?? yymmddToIsoDate(dateStr) ?? dateStr;
  const formatted = formatIsoDateParts(normalized);
  if (formatted) return formatted;

  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return dateStr;
  return formatDateForDisplay(date, dateStr);
}

function contractDateValue(
  doc: EformsignDocument | null | undefined,
  fieldIds: readonly string[],
  parts: {
    year: readonly string[];
    month: readonly string[];
    day: readonly string[];
  },
): string | null {
  return yymmddToIsoDate(documentFieldValue(doc, fieldIds)) ?? documentDateFromParts(doc, parts);
}

function contractDurationValue(doc: EformsignDocument | null | undefined): string | null {
  return numericText(documentFieldValue(doc, [
    "바우처 기간",
    "바우처기간",
    "서비스 일수",
    "서비스일수",
    "일수",
    "days",
    "duration",
    "contractDuration",
  ]));
}

function documentServicePeriodRange(doc: EformsignDocument | null | undefined): { start: string; end: string } | null {
  const value = documentFieldValue(doc, [
    "서비스 기간",
    "서비스기간",
    "계약 기간",
    "계약기간",
    "contractPeriod",
    "servicePeriod",
  ]);
  if (!value) return null;

  const digits = value.replace(/\D/g, "");
  if (digits.length < 16) return null;

  const start = compactDateToIsoDate(digits.slice(0, 8));
  const end = compactDateToIsoDate(digits.slice(8, 16));
  if (!start || !end) return null;

  return { start, end };
}

function contractPrimaryEmployeeName(doc: EformsignDocument | null | undefined): string | null {
  return documentFieldValue(doc, [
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
}

function documentStatusLabel(client: Pick<Client, "documentStatus" | "hasSigned">): string {
  return getClientDocumentStatusMeta(client.documentStatus, { hasSigned: client.hasSigned }).label;
}

const DOCUMENT_STATUS_TONES = {
  success: "green",
  warning: "orange",
  info: "primary",
  primary: "primary",
  danger: "burgundy",
  neutral: "muted",
} as const satisfies Record<StatusBadgeVariant, "green" | "primary" | "orange" | "muted" | "burgundy">;

function documentStatusTone(client: Pick<Client, "documentStatus" | "hasSigned">): "green" | "primary" | "orange" | "muted" | "burgundy" {
  return DOCUMENT_STATUS_TONES[getClientDocumentStatusMeta(client.documentStatus, { hasSigned: client.hasSigned }).variant];
}

/**
 * What the contract card and the "현재 단계" row show. The loaded document's own display status
 * decides, for the latest contract and for a linked older one alike, so the card reads the same
 * as the contracts list and the desktop card (desktop ClientDetailPanel: the client summary must
 * never override the document). The coarse client summary is a liveness summary — it reads 서명
 * 완료 for a contract still at the provider-review step and for a rejected (071) one — so it is
 * only the fallback when the document is not loaded yet (loading, paused) or carries no display
 * status. A linked older document without a display status shows 알 수 없음 rather than inheriting
 * the latest contract's coarse status.
 */
function contractCardStatus(
  client: Pick<Client, "documentStatus" | "hasSigned" | "latestContractDocumentId" | "eDocId">,
  contractDocument: EformsignDocument | null | undefined,
): { label: string; tone: DetailDocRowTone; rowTone: "green" | "primary" | "orange" | "muted" | "burgundy" } {
  const displayStatus = contractDocument?.display_status;
  if (displayStatus === "voided" || contractDocument?.voided_at) {
    return { label: CONTRACT_DOC_DISPLAY_STATUS_LABELS.voided, tone: "muted", rowTone: "muted" };
  }
  const isRejectedByReviewer = isContractDocDisplayStatus(displayStatus)
    ? displayStatus === "rejected_by_reviewer"
    : isReviewerRejectedEformsignStatus(contractDocument?.current_status?.status_type);
  if (isRejectedByReviewer) {
    return {
      label: CONTRACT_DOC_DISPLAY_STATUS_LABELS.rejected_by_reviewer,
      tone: "burgundy-solid",
      rowTone: "burgundy",
    };
  }
  const isLinkedOlderDocument = Boolean(contractDocument)
    && contractDocument?.id !== (client.latestContractDocumentId ?? client.eDocId);
  if (contractDocument && (client.documentStatus === "voided" || isLinkedOlderDocument || isContractDocDisplayStatus(displayStatus))) {
    const ownStatus = isContractDocDisplayStatus(displayStatus) ? displayStatus : "unknown";
    const tone = ownStatus === "completed" || ownStatus === "signed" ? "green"
      : ownStatus === "revoked" ? "burgundy"
      : ownStatus === "expired" || ownStatus === "unknown" ? "muted"
      : ownStatus === "pending" ? "primary" : "orange";
    return { label: CONTRACT_DOC_DISPLAY_STATUS_LABELS[ownStatus], tone, rowTone: tone };
  }
  const tone = documentStatusTone(client);
  return { label: documentStatusLabel(client), tone, rowTone: tone };
}

export interface ClientGroup {
  key: string;
  title: string;
  badge: string;
  badgeTone: "burgundy" | "primary" | "muted" | "green" | "orange";
  badgeMini: "burgundy" | "primary" | "muted" | "green" | "orange";
  match: (c: Client) => boolean;
  counter: string;
}

export const GROUPS: ClientGroup[] = [
  {
    key: "pre_booking",
    title: "예약 전",
    badge: "예약 전",
    badgeTone: "muted",
    badgeMini: "muted",
    match: (c) => c.serviceStatus === "pre_booking",
    counter: "명",
  },
  {
    key: "active",
    title: "진행중",
    badge: "진행중",
    badgeTone: "primary",
    badgeMini: "primary",
    match: (c) => c.serviceStatus === "active",
    counter: "명",
  },
  {
    key: "replacement_requested",
    title: "교체 요청",
    badge: "교체 요청",
    badgeTone: "burgundy",
    badgeMini: "burgundy",
    match: (c) => c.serviceStatus === "replacement_requested",
    counter: "명",
  },
  {
    key: "waiting",
    title: "대기",
    badge: "대기",
    badgeTone: "orange",
    badgeMini: "orange",
    match: (c) => c.serviceStatus === "waiting",
    counter: "명",
  },
  {
    key: "terminated",
    title: "중단",
    badge: "중단",
    badgeTone: "muted",
    badgeMini: "muted",
    match: (c) => c.serviceStatus === "terminated",
    counter: "명",
  },
  {
    // 기록 미완료: ended, but the service record is not complete. It is a display state of a
    // `completed` client (serviceRecordOverdue), so 완료 excludes it and each client sits in one chip.
    key: "record_incomplete",
    title: "기록 미완료",
    badge: "기록 미완료",
    badgeTone: "orange",
    badgeMini: "orange",
    match: (c) => c.serviceStatus === "completed" && c.serviceRecordOverdue === true,
    counter: "명",
  },
  {
    key: "completed",
    title: "완료",
    badge: "완료",
    badgeTone: "green",
    badgeMini: "green",
    match: (c) => c.serviceStatus === "completed" && c.serviceRecordOverdue !== true,
    counter: "명",
  },
];

export function shouldShowMissingContractBadge(client: Client): boolean {
  return client.serviceStatus === "active" && client.documentStatus !== "completed";
}

export type DetailTabId = "basic" | "contracts" | "message" | "serviceRecords";

export interface ClientNotificationLogRecord {
  id: number | string;
  resentByLogId?: number | string | null;
  retryBlockedByLogId?: number | string | null;
  triggerJobId?: string | null;
  provider: string;
  templateKey: string;
  receiver: string | null;
  recipientPhone?: string | null;
  recipientName: string | null;
  clientId: number | null;
  status: "pending" | "sent" | "failed" | string;
  messageBody: string;
  errorMessage: string | null;
  createdAt: string;
  lastAttemptAt?: string | null;
  updatedAt?: string | null;
  ruleName: string | null;
  ruleId?: string | null;
  resendBlockedBy?: MessageResendBlockedBy | null;
  resendBlockedRecipient?: MessageResendBlockedRecipient | null;
  variables: Record<string, unknown> | null;
}

type DetailRowTone = "green" | "primary" | "orange" | "muted" | "burgundy" | "purple";
/** The document row's badge also has a solid burgundy variant (반려됨); the icon and text rows do not. */
type DetailDocRowTone = DetailRowTone | "burgundy-solid";
const CLIENT_GREETING_SMS_TEMPLATE_KEY = "client_greeting_sms";

function DetailDocRow({
  "data-component": dataComponent,
  icon,
  title,
  meta,
  badge,
  tone,
  onClick,
}: {
  "data-component": string;
  icon: ReactNode;
  title: string;
  meta: ReactNode;
  badge: string;
  tone: DetailDocRowTone;
  onClick?: () => void;
}) {
  const interactive = Boolean(onClick);
  return (
    <div
      className={interactive ? "doc-row doc-row-tappable" : "doc-row"}
      data-component={dataComponent}
      {...(interactive
        ? {
            role: "button" as const,
            tabIndex: 0,
            onClick,
            onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onClick?.();
              }
            },
          }
        : {})}
    >
      <div className={`doc-icon doc-icon-${tone === "burgundy-solid" ? "burgundy" : tone}`} data-component={`${dataComponent}_icon`}>
        {icon}
      </div>
      <div className="doc-info" data-component={`${dataComponent}_info`}>
        <div className="doc-title" data-component={`${dataComponent}_info_title`}>
          {title}
        </div>
        <div className="doc-meta" data-component={`${dataComponent}_info_meta`}>
          {meta}
        </div>
      </div>
      <span className={`badge-mini ${tone}`}>{badge}</span>
    </div>
  );
}

function notificationChannelLabel(log: ClientNotificationLogRecord): string {
  return getMessageChannelLabel(log.provider);
}

function notificationVariables(log: ClientNotificationLogRecord): Record<string, unknown> {
  return isRecord(log.variables) ? log.variables : {};
}

function notificationStringVariables(log: ClientNotificationLogRecord): Record<string, string> {
  return Object.fromEntries(
    Object.entries(notificationVariables(log))
      .filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function notificationTitle(log: ClientNotificationLogRecord): string {
  return getMessageHistoryTitle({
    templateKey: log.templateKey,
    variables: notificationStringVariables(log),
    ruleName: log.ruleName,
  });
}

function isClientGreetingSmsLog(log: ClientNotificationLogRecord): boolean {
  const variables = notificationVariables(log);
  return (
    log.templateKey === CLIENT_GREETING_SMS_TEMPLATE_KEY ||
    variables.automationKey === "CLIENT_GREETING_SMS" ||
    variables.systemTemplateKey === "GREETING"
  );
}

function notificationReceiverKey(receiver: string | null): string {
  return (receiver ?? "").replace(/\D/g, "");
}

function visibleNotificationLogs(logs: ClientNotificationLogRecord[]): ClientNotificationLogRecord[] {
  const sortedLogs = [...logs].sort((a, b) => {
    const bTime = new Date(getMessageHistoryTimestamp(b)).getTime();
    const aTime = new Date(getMessageHistoryTimestamp(a)).getTime();
    return (Number.isNaN(bTime) ? 0 : bTime) - (Number.isNaN(aTime) ? 0 : aTime);
  });
  const seenGreetingKeys = new Set<string>();

  return sortedLogs.filter((log) => {
    const key = `${notificationChannelLabel(log)}:${notificationReceiverKey(log.receiver)}:${notificationTitle(log)}`;
    if (seenGreetingKeys.has(key)) return false;
    if (isClientGreetingSmsLog(log)) seenGreetingKeys.add(key);
    return true;
  });
}

function isResentNotification(log: ClientNotificationLogRecord): boolean {
  return log.status === "failed" && log.resentByLogId != null;
}

function isRetryBlockedNotification(log: ClientNotificationLogRecord): boolean {
  return log.status === "failed" && (log.resentByLogId != null || log.retryBlockedByLogId != null);
}

function notificationStatusLabel(log: ClientNotificationLogRecord): string {
  if (isResentNotification(log)) return MESSAGE_RESENT_LABEL;
  switch (log.status) {
    case "failed":
      return MESSAGE_HISTORY_STATUS_LABELS.failed;
    case "pending":
      return MESSAGE_HISTORY_STATUS_LABELS.pending;
    case "sent":
      return MESSAGE_HISTORY_STATUS_LABELS.sent;
    case "canceled":
      return MESSAGE_HISTORY_STATUS_LABELS.canceled;
    case "needs_setup":
      return MESSAGE_HISTORY_STATUS_LABELS.needs_setup;
    default:
      return log.status || "-";
  }
}

function notificationStatusTone(status: string): DetailRowTone {
  switch (status) {
    case "failed":
      return "burgundy";
    case "pending":
    case "needs_setup":
      return "orange";
    case "sent":
      return "green";
    case "canceled":
      return "muted";
    default:
      return "muted";
  }
}

function formatNotificationTime(log: ClientNotificationLogRecord): string {
  return formatMessageDateTimeCompact(getMessageHistoryTimestamp(log));
}

function householdResetScope(overview: ServiceRecordOverview) {
  const plan = serviceRecordHouseholdResetPlan(overview);
  const activeCases = (overview.cases ?? []).filter(({ retired }) => !retired);
  const cases = new Map(activeCases.map((record) => [record.caseId, record]));
  const caseIds = new Set(plan.requests.flatMap(({ request }) => "members" in request ? request.members.map(({ caseId }) => caseId) : []));
  const members = activeCases.filter(({ caseId }) => caseIds.has(caseId));
  if (cases.size !== activeCases.length || members.some(({ babyId, rank }) => !babyId || rank === null)) return;
  members.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  const labels = members.map((record) => serviceRecordBabyLabel(record) ?? serviceRecordCaseLabel(record));
  const scope = JSON.stringify([
    plan.requests.map(({ scheduleId, request }) => JSON.stringify("members" in request
      ? [scheduleId, request.employeeId, request.members.map(({ caseId, assignmentVersion }) => `${caseId}:${assignmentVersion}`).sort()]
      : [scheduleId])).sort(),
    members.map(({ caseId, babyId, rank }) => [caseId, babyId, rank]),
    labels,
  ]);
  return { plan, scope, labels, cases };
}

function caseResetScope(overview: ServiceRecordOverview, selection: ServiceRecordLinkResetSelection) {
  const record = overview.cases?.find(({ caseId }) => caseId === selection.caseId);
  const target = serviceRecordResetTarget(overview, selection.caseId);
  if (!record?.babyId || !target || !("members" in target.request) || target.scheduleId !== selection.scheduleId
    || target.request.employeeId !== selection.employeeId || target.request.members[0]?.assignmentVersion !== selection.assignmentVersion) return;
  return { target, record, scope: JSON.stringify([target, record.babyId, record.rank, record.babyCount, record.babyName]) };
}

function isIndividualResetUrl(url: unknown): url is string {
  return typeof url === "string" && /^https?:\/\/[^\s]+$/i.test(url) && !serviceRecordBundleTokenFromUrl(url);
}

export function ClientDetailContent({
  "data-component": dataComponent,
  client,
  contractDocument,
  linkConfirmations,
  isLinkConfirmationsError = false,
  isLinkConfirmationsFetching = false,
  refetchLinkConfirmations,
  onContractLinked,
  onContractVoided,
  areValuesPending = false,
  activeTab,
  notificationLogs = [],
  hasMoreNotificationLogs = false,
  isNotificationLogsLoading = false,
  isNotificationLogsError = false,
  isNotificationLogsRetrying = false,
  onRetryNotificationLogs,
  isIssuingContract = false,
  onTabChange,
  onMessage,
  onIssueContract,
  onEdit,
  onDelete,
  onClientUpdated,
}: {
  "data-component": string;
  client: Client;
  contractDocument?: EformsignDocument | null;
  linkConfirmations?: EformsignLinkConfirmation[];
  isLinkConfirmationsError?: boolean;
  isLinkConfirmationsFetching?: boolean;
  refetchLinkConfirmations?: () => Promise<{ data?: EformsignLinkConfirmation[]; isError?: boolean }>;
  onContractLinked?: () => void;
  onContractVoided?: () => void;
  /**
   * The fresh client or its contract document is still loading. A value that is empty so far shows a
   * skeleton instead of "-", because it may still arrive.
   */
  areValuesPending?: boolean;
  activeTab: DetailTabId;
  notificationLogs?: ClientNotificationLogRecord[];
  /** The server holds older records than `notificationLogs`; say so instead of presenting a complete history. */
  hasMoreNotificationLogs?: boolean;
  isNotificationLogsLoading?: boolean;
  isNotificationLogsError?: boolean;
  /** A refetch of the history is in flight (disables the retry of the cached-logs notice). */
  isNotificationLogsRetrying?: boolean;
  onRetryNotificationLogs?: () => void;
  isIssuingContract?: boolean;
  onTabChange: (id: DetailTabId) => void;
  onMessage: () => void;
  onIssueContract: (client: Client, reissue?: ContractReissueOptions) => void;
  onEdit: (client: Client) => void;
  onDelete: (id: number) => void;
  onClientUpdated: (client: Client) => void;
}) {
  // Keyed selection so the open message-detail auto-resets when the tab or client changes
  // (derive-during-render — avoids a setState-in-effect).
  const detailKey = `${activeTab}:${client.id}`;
  const [voidModalDocumentId, setVoidModalDocumentId] = useState<string | null>(null);
  const [isVoidingContract, setIsVoidingContract] = useState(false);
  const [previewDocumentId, setPreviewDocumentId] = useState<string | null>(null);
  const isContractPreviewOpen = previewDocumentId !== null && previewDocumentId === client.eDocId;
  const closeContractPreview = () => setPreviewDocumentId(null);
  useBackClosesLayer(isContractPreviewOpen, closeContractPreview);
  // While the document is open no tab panel matches, so the preview is the only content below the header.
  const panelTab = isContractPreviewOpen ? "contract-preview" : activeTab;
  const pending = (value: unknown) => areValuesPending && (value === null || value === undefined || value === "");
  const voidInFlightRef = useRef(false);
  const canVoidContract = Boolean(contractDocument
    && contractDocument.id === (client.latestContractDocumentId ?? client.eDocId)
    && isContractVoidable({ displayStatus: contractDocument.display_status ?? "unknown", voidedAt: contractDocument.voided_at }));
  const isContractVoided = Boolean(contractDocument?.display_status === "voided" || contractDocument?.voided_at
    || (!contractDocument && client.documentStatus === "voided"));
  const handleVoidContract = async () => {
    if (!voidModalDocumentId || !canVoidContract || voidModalDocumentId !== contractDocument?.id || voidInFlightRef.current) return;
    voidInFlightRef.current = true;
    setIsVoidingContract(true);
    try {
      await eformsignApi.voidDocument(voidModalDocumentId);
      toast({ title: CONTRACT_VOID_COPY.success });
      setVoidModalDocumentId(null);
    } catch (error) {
      const conflict = isAxiosError(error) && error.response?.status === 409;
      toast({ title: conflict ? CONTRACT_VOID_COPY.conflict : CONTRACT_VOID_COPY.failure, variant: "destructive" });
      if (conflict) setVoidModalDocumentId(null);
    } finally {
      voidInFlightRef.current = false;
      setIsVoidingContract(false);
      onContractVoided?.();
    }
  };
  const [selectedConfirmation, setSelectedConfirmation] = useState<{ key: string; entry: EformsignLinkConfirmation } | null>(null);
  const confirmationEntry = selectedConfirmation?.key === detailKey ? selectedConfirmation.entry : null;
  const [selectedEntry, setSelectedEntry] = useState<{ key: string; log: ClientNotificationLogRecord } | null>(null);
  const selectedLog = selectedEntry && selectedEntry.key === detailKey ? selectedEntry.log : null;
  const queryClient = useQueryClient();
  const serviceRecordsQuery = useClientServiceRecords(client.id, {
    enabled: activeTab === "serviceRecords",
  });
  // Offline, a first load is paused: not loading, not failed, and no data. It must not fall through
  // to "제공기록지 배정 정보가 없습니다." (BJJ-434) — hold the skeleton until the load can succeed or fail.
  const isServiceRecordsLoading =
    serviceRecordsQuery.isLoading || (serviceRecordsQuery.isPaused && serviceRecordsQuery.data === undefined);
  const authUserQuery = useGetAuthUser();
  const canManageBranchFeatures = canManageBranchFromAuthQuery(authUserQuery);
  const canOpenOwnerAdmin = authUserQuery.data?.role === "owner";
  const retryMessageMutation = useRetryMessageHistory(client.id);
  const resendMessageMutation = useResendMessageTriggerJob(client.id);
  const isRetryingMessage = retryMessageMutation.isPending || resendMessageMutation.isPending;
  const [messageRetryTarget, setMessageRetryTarget] = useState<{ key: string; log: ClientNotificationLogRecord } | null>(null);
  const [shownRetryRecipient, setShownRetryRecipient] = useState("수신자");
  const retryLog = messageRetryTarget?.key === detailKey ? messageRetryTarget.log : null;
  const canRetryMessage = canManageBranchFeatures && (
    canRetryFailedHistory(selectedLog, true) || getResendableJobId(selectedLog) !== null
  );
  // Mirror normalizeMessageHistoryPresentation's block for resendable jobs.
  const retryBlock: MessageResendBlock | undefined = getResendableJobId(selectedLog) !== null
    && selectedLog?.resendBlockedBy
    ? {
      level: selectedLog.resendBlockedBy,
      recipient: selectedLog.resendBlockedRecipient ?? null,
      recipientName: selectedLog.recipientName?.trim() || null,
      ruleId: selectedLog.ruleId ?? null,
      ruleName: selectedLog.ruleName,
    }
    : undefined;
  const handleConfirmMessageRetry = async () => {
    if (!retryLog || isRetryBlockedNotification(retryLog) || !canManageBranchFeatures || isRetryingMessage) return;
    const jobId = getResendableJobId(retryLog);
    if (jobId !== null) {
      if (retryLog.resendBlockedBy) return;
      try {
        const response = await resendMessageMutation.mutateAsync(jobId);
        const canceledReason = formatMessageFailureReason(response.reason);
        toast({
          title: MESSAGE_JOB_RESEND_COPY.action,
          description: response.status === "sent" ? MESSAGE_JOB_RESEND_COPY.success
            : response.status === "needs_setup" ? MESSAGE_JOB_RESEND_COPY.stillNeedsSetup
            : response.status === "canceled"
              ? canceledReason ? `${MESSAGE_JOB_RESEND_COPY.notSent} ${canceledReason}` : MESSAGE_JOB_RESEND_COPY.notSent
              : MESSAGE_JOB_RESEND_COPY.failure,
          variant: response.status === "sent" ? "success" : "destructive",
        });
        if (response.status === "needs_setup") {
          setSelectedEntry(current => current && { ...current, log: { ...current.log, errorMessage: response.reason ?? null } });
        } else {
          setSelectedEntry(null);
        }
      } catch (error) {
        const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
        toast({
          title: MESSAGE_JOB_RESEND_COPY.action,
          description: normalized.status === 409 ? MESSAGE_JOB_RESEND_COPY.conflict
            : normalized.verified ? normalized.message : MESSAGE_JOB_RESEND_COPY.failure,
          variant: "destructive",
        });
        setSelectedEntry(null);
      } finally {
        setMessageRetryTarget(null);
      }
      return;
    }
    if (!canRetryFailedHistory(retryLog, true) || typeof retryLog.id !== "number") return;
    toast(await retryMessageHistory(retryMessageMutation.mutateAsync, retryLog.id));
    setMessageRetryTarget(null);
    setSelectedEntry(null);
  };
  const resetInFlight = useRef(false);
  const latestResetClient = useRef<number | null>(null);
  useEffect(() => {
    latestResetClient.current = canManageBranchFeatures ? client.id : null;
    return () => { latestResetClient.current = null; };
  }, [client.id, canManageBranchFeatures]);
  const [resetLinkTarget, setResetLinkTarget] = useState<{
    clientId: number;
    selection?: ServiceRecordLinkResetSelection;
    scope: string;
    labels?: string[];
    babyLabel?: string | null;
    attempts: Map<string, { key?: string; response?: ResetServiceRecordLinkResponse }>;
  } | null>(null);
  const [recordScheduleSheetOpen, setRecordScheduleSheetOpen] = useState(false);
  const locale = useLocale();
  const [resetLinkResult, setResetLinkResult] = useState<{
    clientId: number;
    url?: string;
    babyLabel?: string | null;
    household?: ServiceRecordHouseholdResetResult;
  } | null>(null);
  const resetResult = resetLinkResult?.clientId === client.id ? resetLinkResult : null;
  const resetBabyLabel = resetLinkTarget?.clientId === client.id ? resetLinkTarget.babyLabel : null;
  const resetLinkQuestion = resetBabyLabel
    ? `${resetBabyLabel} 제공기록지 링크를 재설정하시겠습니까?`
    : "제공기록지 링크를 재설정하시겠습니까?";
  const [isResettingLink, setIsResettingLink] = useState(false);
  const receipt = useSendClientReceipt(client.id);
  const confirmBookingMutation = useConfirmBooking();
  const confirmBookingInFlightRef = useRef(false);
  const [confirmBookingOpen, setConfirmBookingOpen] = useState(false);
  const [clientMenuOpen, setClientMenuOpen] = useState(false);

  const closeClientMenu = () => setClientMenuOpen(false);
  const closeMessageDetail = () => setSelectedEntry(null);
  const closeMessageRetry = () => {
    if (!isRetryingMessage) setMessageRetryTarget(null);
  };
  const closeVoidConfirm = () => {
    if (!voidInFlightRef.current) setVoidModalDocumentId(null);
  };
  const closeBookingConfirm = () => {
    if (!confirmBookingMutation.isPending) setConfirmBookingOpen(false);
  };
  const closeResetConfirm = () => {
    if (!isResettingLink) setResetLinkTarget(null);
  };
  const closeResetResult = () => setResetLinkResult(null);
  const isVoidConfirmOpen = voidModalDocumentId !== null && voidModalDocumentId === contractDocument?.id && activeTab === "contracts";
  const isMessageRetryOpen = retryLog !== null && activeTab === "message";
  const isResetConfirmOpen = resetLinkTarget?.clientId === client.id;
  const isResetResultOpen = resetResult !== null;

  useBackClosesLayer(clientMenuOpen, closeClientMenu);
  useBackClosesLayer(panelTab === "message" && selectedLog !== null, closeMessageDetail);
  useBackClosesLayer(isMessageRetryOpen, closeMessageRetry, { closeDisabled: isRetryingMessage });
  useBackClosesLayer(isVoidConfirmOpen, closeVoidConfirm, { closeDisabled: isVoidingContract });
  useBackClosesLayer(confirmBookingOpen, closeBookingConfirm, { closeDisabled: confirmBookingMutation.isPending });
  useBackClosesLayer(isResetConfirmOpen, closeResetConfirm, { closeDisabled: isResettingLink });
  useBackClosesLayer(isResetResultOpen, closeResetResult);
  useBackClosesLayer(Boolean(receipt.dialog), () => receipt.dialog?.dismiss(), { closeDisabled: receipt.dialog?.isPending });

  const showResetScopeChanged = () => {
    toast({ description: "현재 배정된 제공기록지를 선택해 주세요", variant: "destructive" });
  };
  const showResetFailure = () => {
    toast({ description: "제공기록지 링크를 재설정하지 못했어요. 잠시 후 다시 시도해 주세요", variant: "destructive" });
  };
  const openResetServiceRecordLink = async (selection?: ServiceRecordLinkResetSelection) => {
    if (!canManageBranchFeatures || resetInFlight.current) return;
    resetInFlight.current = true;
    setIsResettingLink(true);
    setResetLinkResult(null);
    try {
      const overview = await fetchClientServiceRecords(client.id, selection?.caseId);
      if (latestResetClient.current !== client.id) return;
      const household = selection ? undefined : householdResetScope(overview);
      const selected = selection ? caseResetScope(overview, selection) : undefined;
      const scope = selected?.scope ?? (household?.plan.requests.length ? household.scope : undefined);
      if (!scope) return showResetScopeChanged();
      setResetLinkTarget({ clientId: client.id, selection, scope, labels: household?.labels,
        babyLabel: selected ? serviceRecordBabyLabel(selected.record) : null, attempts: new Map() });
    } catch {
      showResetFailure();
    } finally {
      resetInFlight.current = false;
      setIsResettingLink(false);
    }
  };

  const handleResetServiceRecordLink = async () => {
    if (!canManageBranchFeatures || !resetLinkTarget || resetLinkTarget.clientId !== client.id || resetInFlight.current) return;
    resetInFlight.current = true;
    setIsResettingLink(true);
    try {
      const { selection, scope, attempts } = resetLinkTarget;
      const overview = await fetchClientServiceRecords(client.id, selection?.caseId);
      if (latestResetClient.current !== client.id) return;
      if (!selection) {
        const household = householdResetScope(overview);
        if (!household || household.scope !== scope) {
          setResetLinkTarget(null);
          return showResetScopeChanged();
        }

        const result = await resetServiceRecordHousehold(household.plan, async (scheduleId, request) => {
          const group = "members" in request ? request : undefined;
          const attemptId = `${scheduleId}:${group?.employeeId ?? "legacy"}`;
          const attempt = attempts.get(attemptId) ?? {
            key: group && group.members.length > 1 ? crypto.randomUUID() : undefined,
          };
          if (attempt.response) return attempt.response;
          attempts.set(attemptId, attempt);
          const response = attempt.key
            ? await resetServiceRecordLink(scheduleId, request, attempt.key)
            : await resetServiceRecordLink(scheduleId, request);
          const entry = household.plan.requests.find((entry) => entry.request === request);
          const links = serviceRecordHouseholdResetLinks(response, request, entry?.ranksByCaseId, entry?.labelsByCaseId);
          if (!links || (response.kind === "group" && response.version === 2
            ? response.members.some(({ caseId, babyId }) => household.cases.get(caseId)?.babyId !== babyId)
            : links.some(({ url }) => !isIndividualResetUrl(url)))) throw new Error("Unexpected service record reset target");
          attempt.response = response;
          return response;
        }).finally(() => {
          void queryClient.invalidateQueries({ queryKey: serviceRecordQueryKeys.clientOverview(client.id) });
        });
        setResetLinkTarget(null);
        setResetLinkResult({ clientId: client.id, household: result });
        return;
      }

      const selected = caseResetScope(overview, selection);
      if (!selected || selected.scope !== scope) {
        setResetLinkTarget(null);
        return showResetScopeChanged();
      }
      const { target, record } = selected;
      const reset = await resetServiceRecordLink(target.scheduleId, target.request);
      const url = serviceRecordResetUrl(reset, target.request);
      if (!isIndividualResetUrl(url)) throw new Error("Unexpected service record reset target");
      setResetLinkTarget(null);
      setResetLinkResult({ clientId: client.id, url, babyLabel: serviceRecordResetResultBabyLabel(reset, record) });
      if (selection.refresh) selection.refresh();
      else void serviceRecordsQuery.refetch();
    } catch {
      showResetFailure();
    } finally {
      setIsResettingLink(false);
      resetInFlight.current = false;
    }
  };

  // 제공기록지 일정 변경 saved: the toggles and dates it stored live on the client, so reload the client
  // into the open detail. A failed reload does not undo the save; it only asks for a refresh.
  const handleServiceRecordScheduleSaved = async ({ sessionCount }: { sessionCount: number }) => {
    setRecordScheduleSheetOpen(false);
    toast({ variant: "success", description: scheduleText(locale, "success", { count: sessionCount }) });
    try {
      onClientUpdated(await fetchClient(client.id));
    } catch {
      toast({ variant: "destructive", description: scheduleText(locale, "client-refresh-failed") });
    }
  };

  const handleCopyResetServiceRecordLink = async (serviceRecordUrl: string) => {
    try {
      await navigator.clipboard.writeText(serviceRecordUrl);
      toast({ variant: "success", description: "제공기록지 링크를 복사했어요" });
    } catch {
      toast({
        description: "링크를 복사하지 못했어요. 링크를 직접 선택해 복사해 주세요",
        variant: "destructive",
      });
    }
  };

  // 고객-04: the client stays 예약 전 until an admin presses [예약 확정]. The open detail renders from
  // a locally held snapshot, so the confirm response is merged into it (only the two fields that
  // changed — the response is the raw client entity without employees or badges).
  const handleConfirmBooking = async () => {
    if (confirmBookingInFlightRef.current) return;
    confirmBookingInFlightRef.current = true;
    try {
      const confirmed = await confirmBookingMutation.mutateAsync(client.id);
      onClientUpdated({
        ...client,
        bookingConfirmedAt: confirmed.bookingConfirmedAt,
        serviceStatus: confirmed.serviceStatus,
      });
      setConfirmBookingOpen(false);
      toast({ variant: "success", description: "예약을 확정했습니다." });
    } catch {
      setConfirmBookingOpen(false);
      toast({
        description: "예약을 확정하지 못했습니다. 시작일·종료일과 고객 상태를 확인한 뒤 다시 시도해 주세요.",
        variant: "destructive",
      });
    } finally {
      confirmBookingInFlightRef.current = false;
    }
  };

  const canConfirmBooking = client.bookingConfirmedAt == null
    && client.serviceStatus !== "terminated"
    && client.serviceStatus !== "replacement_requested";
  const isBookingDateMissing = !client.startDate || !client.endDate;
  const group = GROUPS.find((g) => g.match(client)) ?? GROUPS.find((g) => g.key === "active") ?? GROUPS[0];
  const clientBadges = getMobileClientBadges(client);
  const detailAvatarTone = clientBadges[0]?.tone ?? group.badgeTone;
  const contractCard = contractCardStatus(client, contractDocument);
  const hasContractDocument = Boolean(client.eDocId);
  const displayNotificationLogs = visibleNotificationLogs(notificationLogs);
  const birthDate = firstValue(
    client.birthday,
    documentFieldValue(contractDocument, [
      "이용자 생년월일",
      "생년월일",
      "주민번호 앞자리",
      "customerDOB",
      "customerBirthDate",
      "birthday",
    ]),
  );
  const dueDate = firstValue(
    client.dueDate,
    yymmddToIsoDate(documentFieldValue(contractDocument, [
      "출산 예정일",
      "출산예정일",
      "dueDate",
      "expectedBirthDate",
    ])),
  );
  const phone = firstValue(
    client.phone,
    documentFieldValue(contractDocument, [
      "이용자 연락처",
      "연락처",
      "휴대폰",
      "전화번호",
      "customerContact",
      "customerPhone",
    ]),
  );
  const address = firstValue(
    client.address,
    documentFieldValue(contractDocument, ["이용자 주소", "주소", "customerAddress", "address"]),
  );
  const primaryEmployeeName = firstValue(client.primaryEmployee?.name, contractPrimaryEmployeeName(contractDocument));
  const primaryEmployeePhone = firstValue(
    client.primaryEmployee?.phone,
    documentFieldValue(contractDocument, [
      "제공인력 1 연락처",
      "제공인력1연락처",
      "제공인력 연락처",
      "관리사 연락처",
      "산후관리사 연락처",
      "caretaker1Contact",
      "caretakerContact",
      "employeePhone",
      "providerPhone",
    ]),
  );
  const secondaryEmployeeName = firstValue(
    client.secondaryEmployee?.name,
    documentFieldValue(contractDocument, [
      "제공인력 2 성명",
      "제공인력2성명",
      "보조 제공인력 성명",
      "보조관리사 성명",
      "caretaker2Name",
      "secondaryEmployeeName",
    ]),
  );
  const secondaryEmployeePhone = firstValue(
    client.secondaryEmployee?.phone,
    documentFieldValue(contractDocument, [
      "제공인력 2 연락처",
      "제공인력2연락처",
      "보조 제공인력 연락처",
      "보조관리사 연락처",
      "caretaker2Contact",
      "secondaryEmployeePhone",
    ]),
  );
  const serviceType = firstValue(
    client.type,
    documentFieldValue(contractDocument, [
      "바우처 유형",
      "바우처유형",
      "유형",
      "서비스 유형",
      "서비스유형",
      "type",
      "serviceType",
    ]),
  );
  const serviceDuration = firstValue(client.duration, contractDurationValue(contractDocument));
  const servicePeriodRange = documentServicePeriodRange(contractDocument);
  const serviceStartDate = firstValue(
    client.startDate,
    servicePeriodRange?.start,
    contractDateValue(
      contractDocument,
      ["서비스 시작일", "서비스시작일", "계약 시작일", "계약시작일", "startDate", "contractStartDate"],
      {
        year: ["계약 시작 년도", "계약시작년도", "계약 시작 연도", "계약시작연도", "시작 연도", "시작년도", "startYear"],
        month: ["계약 시작 월", "계약시작월", "시작 월", "시작월", "startMonth"],
        day: ["계약 시작 일", "계약시작일", "시작 일", "시작일", "startDay"],
      },
    ),
  );
  const serviceEndDate = firstValue(
    client.endDate,
    servicePeriodRange?.end,
    contractDateValue(
      contractDocument,
      ["서비스 종료일", "서비스종료일", "계약 종료일", "계약종료일", "endDate", "contractEndDate"],
      {
        year: ["계약 종료 년도", "계약종료년도", "계약 종료 연도", "계약종료연도", "종료 연도", "종료년도", "endYear"],
        month: ["계약 종료 월", "계약종료월", "종료 월", "종료월", "endMonth"],
        day: ["계약 종료 일", "계약종료일", "종료 일", "종료일", "endDay"],
      },
    ),
  );
  const contractSignDate = contractDateValue(
    contractDocument,
    [
      "계약 서명 날짜",
      "계약서명날짜",
      "계약 서명일",
      "계약서명일",
      "계약 날짜",
      "계약날짜",
      "계약 일자",
      "계약일자",
      "계약일",
      "게약 날짜",
      "게약날짜",
      "게약 일자",
      "게약일자",
      "게약일",
      "계약서 날짜",
      "계약서날짜",
      "계약서 일자",
      "계약서일자",
      "계약서 일",
      "계약서일",
      "contractSignDate",
      "signatureDate",
    ],
    {
      year: [
        "계약 서명 년도",
        "계약서명년도",
        "계약 서명 연도",
        "계약서명연도",
        "계약 서명 년",
        "계약서명년",
        "계약 년도",
        "계약년도",
        "계약 연도",
        "계약연도",
        "계약 년",
        "계약년",
        "게약 년도",
        "게약년도",
        "게약 연도",
        "게약연도",
        "게약 년",
        "게약년",
        "계약서 년도",
        "계약서년도",
        "계약서 연도",
        "계약서연도",
        "계약서 년",
        "계약서년",
        "서명 년도",
        "서명년도",
        "서명 연도",
        "서명연도",
        "서명 년",
        "서명년",
        "contractSignYear",
        "signatureYear",
      ],
      month: [
        "계약 서명 월",
        "계약서명월",
        "계약 월",
        "계약월",
        "게약 월",
        "게약월",
        "계약서 월",
        "계약서월",
        "서명 월",
        "서명월",
        "contractSignMonth",
        "signatureMonth",
      ],
      day: [
        "계약 서명 일",
        "계약서명일",
        "계약 일",
        "계약일",
        "게약 일",
        "게약일",
        "계약서 일",
        "계약서일",
        "서명 일",
        "서명일",
        "contractSignDay",
        "signatureDay",
      ],
    },
  );
  const isContractCompleted = client.documentStatus === "completed";
  const contractDocCompletedDate = firstValue(
    isoDateFromTimestamp(contractDocument?.updated_date),
    contractSignDate,
    serviceStartDate,
  );
  const contractDocSentDate = isoDateFromTimestamp(contractDocument?.created_date);
  const contractDocMetaDateLabel = isContractCompleted ? "완료 날짜" : "발송 날짜";
  const contractDocMetaDate = isContractCompleted ? contractDocCompletedDate : contractDocSentDate;
  const fullPrice = firstValue(
    client.fullPrice,
    numericText(documentFieldValue(contractDocument, [
      "총 서비스 금액",
      "총서비스금액",
      "서비스 비용",
      "서비스비용",
      "서비스 가격",
      "서비스가격",
      "서비스 총액",
      "서비스총액",
      "총액",
      "fullPrice",
    ])),
  );
  const grant = firstValue(
    client.grant,
    numericText(documentFieldValue(contractDocument, ["정부지원금", "지원금", "grant"])),
  );
  const actualPrice = firstValue(
    client.actualPrice,
    numericText(documentFieldValue(contractDocument, ["본인부담금", "실결제금액", "actualPrice"])),
  );
  const servicePeriodLabel = serviceDuration ? `${serviceDuration}일` : "-";
  const originalDuration = sessionCutOriginal(client, "duration");
  const serviceCardComponent = `${dataComponent}_tab-panel_basic_service-card`;
  const servicePeriodComponent = `${serviceCardComponent}_service-period`;
  const amountRows = [
    { field: "fullPrice", label: "총 서비스 금액", slot: "full-price", price: fullPrice },
    { field: "grant", label: "정부지원금", slot: "grant", price: grant },
    { field: "actualPrice", label: "본인부담금", slot: "actual-price", price: actualPrice },
  ] as const;

  return (
    <MobileDetailPage
      data-component={dataComponent}
      data-source-component="ClientDetailContent"
      name="clients"
    >
      <MobileDetailHeader data-component={`${dataComponent}_header`}
        name="clients"
        avatar={<User size={22} strokeWidth={2} />}
        avatarTone={detailAvatarTone}
        title={client.name}
        badges={clientBadges.map((badge) => ({ label: badge.label, tone: badge.tone }))}
        notice={client.serviceRecordOverdue === true
          ? { icon: <TriangleAlert aria-hidden="true" />, content: SERVICE_RECORD_OVERDUE_NOTICE }
          : null}
        menu={
          <DropdownMenu modal={false} open={clientMenuOpen} onOpenChange={setClientMenuOpen}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="flex-shrink-0 rounded-xl text-v3-text-muted hover:bg-v3-dim-white [&_svg]:size-5"
                aria-label="고객 옵션"
                data-component={`${dataComponent}_header_menu-trigger`}
              >
                <MoreVertical size={20} strokeWidth={2} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={4}
              className="z-[200] w-max min-w-[5.5rem] rounded-md p-0"
              data-component={`${dataComponent}_header_menu`}
            >
              <DropdownMenuItem
                onClick={() => onEdit(client)}
                className="min-h-[44px] gap-2 rounded-md px-3 py-2 text-[0.82rem] leading-none"
                data-component={`${dataComponent}_header_menu_edit`}
              >
                <SquarePen className="size-[15px]" strokeWidth={2} />
                수정
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={receipt.open}
                className="min-h-[44px] gap-2 rounded-md px-3 py-2 text-[0.82rem] leading-none"
                data-component={`${dataComponent}_header_menu_send-copayment-receipt`}
              >
                <Send className="size-[15px]" strokeWidth={2} />
                본인부담금 영수증 발송
              </DropdownMenuItem>
              {canManageBranchFeatures && canEditServiceRecordSchedule(client) ? (
                <DropdownMenuItem
                  onClick={() => setRecordScheduleSheetOpen(true)}
                  className="min-h-[44px] gap-2 rounded-md px-3 py-2 text-[0.82rem] leading-none"
                  data-component={`${dataComponent}_header_menu_edit-service-record-schedule`}
                >
                  <CalendarCheck className="size-[15px]" strokeWidth={2} />
                  제공기록지 일정 변경
                </DropdownMenuItem>
              ) : null}
              {canManageBranchFeatures ? (
                <DropdownMenuItem
                  onClick={() => void openResetServiceRecordLink()}
                  disabled={isResettingLink}
                  className="min-h-[44px] gap-2 rounded-md px-3 py-2 text-[0.82rem] leading-none"
                  data-component={`${dataComponent}_header_menu_reset-service-record-link`}
                >
                  <RotateCcw className="size-[15px]" strokeWidth={2} />
                  제공기록지 링크 재설정
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                variant="destructive"
                onClick={() => onDelete(client.id)}
                className="min-h-[44px] gap-2 rounded-md px-3 py-2 text-[0.82rem] leading-none"
                data-component={`${dataComponent}_header_menu_delete`}
              >
                <Trash2 className="size-[15px]" strokeWidth={2} />
                삭제
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />

      {isContractPreviewOpen && client.eDocId ? (
        <ContractDocumentPreview
          data-component={`${dataComponent}_contract-preview`}
          documentId={client.eDocId}
          fileName={`${client.name} 서비스 계약서`}
          backLabel="고객 상세로 돌아가기"
          onBack={closeContractPreview}
        />
      ) : null}

      {!isContractPreviewOpen && canConfirmBooking && isBookingDateMissing ? (
        <p
          className="px-1 pb-2 text-[0.75rem] leading-snug text-v3-text-muted"
          data-component={`${dataComponent}_actions_confirm-booking-helper`}
        >
          서비스 시작일과 종료일을 먼저 입력해 주세요.
        </p>
      ) : null}

      {isContractPreviewOpen ? null : (
      <MobileDetailActions data-component={`${dataComponent}_actions`}
        name="clients"
        actions={[
          {
            label: "메시지",
            variant: "secondary",
            onClick: onMessage,
            dataComponent: `${dataComponent}_actions_message`,
          },
          ...(canConfirmBooking
            ? [{
                label: "예약 확정",
                busyLabel: "확정 중",
                variant: "secondary" as const,
                onClick: () => setConfirmBookingOpen(true),
                disabled: isBookingDateMissing || confirmBookingMutation.isPending,
                busy: confirmBookingMutation.isPending,
                dataComponent: `${dataComponent}_actions_confirm-booking`,
              }]
            : []),
          {
            label: "계약서 발급",
            busyLabel: "발급 중",
            variant: "primary",
            onClick: () => onIssueContract(client),
            disabled: isIssuingContract,
            busy: isIssuingContract,
            dataComponent: `${dataComponent}_actions_contract-create`,
          },
        ]}
      />
      )}

      <ApprovalTwoButtonModal
        open={confirmBookingOpen}
        onOpenChange={(open) => {
          if (!open) closeBookingConfirm();
        }}
        data-component={`${dataComponent}_confirm-booking-approval-modal`}
        title="예약을 확정할까요?"
        description="확정하면 서비스 일정에 따라 상태가 대기·진행·완료로 바뀌고, 제공기록지와 안내 문자가 일정대로 준비됩니다. 확정은 되돌릴 수 없습니다. 예약을 확정할까요?"
        isDescriptionVisuallyHidden={false}
        approvalLabel="예약 확정"
        pendingLabel="확정 중"
        isPending={confirmBookingMutation.isPending}
        onApprove={() => void handleConfirmBooking()}
      />

      <ApprovalTwoButtonModal
        open={isResetConfirmOpen}
        onOpenChange={(open) => {
          if (!open) closeResetConfirm();
        }}
        data-component={`${dataComponent}_reset-link-approval-modal`}
        title={resetLinkQuestion}
        description={resetLinkTarget?.selection
          ? `기존 링크는 만료되고 새 링크가 생성돼요. 메시지는 발송되지 않아요. ${resetLinkQuestion}`
          : resetLinkTarget?.labels?.length
            ? `${resetLinkTarget.labels.join(", ")} 제공기록지 링크를 재설정해요. 메시지는 발송되지 않아요.`
            : "아기마다 재설정할 수 있는 제공기록지 링크를 모두 재설정해요. 메시지는 발송되지 않아요."}
        isDescriptionVisuallyHidden={false}
        approvalLabel="링크 재설정"
        pendingLabel="재설정 중"
        isPending={isResettingLink}
        onApprove={() => void handleResetServiceRecordLink()}
      />

      {receipt.dialog ? (
        <SendClientReceiptDialog
          data-component={`${dataComponent}_receipt-send-dialog`}
          dialog={receipt.dialog}
        />
      ) : null}

      {recordScheduleSheetOpen ? (
        <ServiceRecordScheduleSheet
          data-component={`${dataComponent}_service-record-schedule-sheet`}
          clientId={client.id}
          clientName={client.name}
          onClose={() => setRecordScheduleSheetOpen(false)}
          onSaved={(result) => void handleServiceRecordScheduleSaved(result)}
        />
      ) : null}

      <ServiceRecordLinkResetResultModal
        data-component={`${dataComponent}_reset-link-result-modal`}
        open={isResetResultOpen}
        serviceRecordUrl={resetResult?.url}
        household={resetResult?.household}
        babyLabel={resetResult?.babyLabel}
        onClose={closeResetResult}
        onCopy={(serviceRecordUrl) => void handleCopyResetServiceRecordLink(serviceRecordUrl)}
      />

      {isContractPreviewOpen ? null : (
      <DetailTabPills
        data-component={`${dataComponent}_tabs`}
        tabs={[
          { id: "basic", label: "기본 정보" },
          { id: "contracts", label: "계약서 정보" },
          { id: "message", label: "알림 발송" },
          { id: "serviceRecords", label: "제공기록지" },
        ]}
        activeTab={activeTab}
        onTabChange={(id) => onTabChange(id as DetailTabId)}
      />
      )}

      <MobileDetailTabPanel data-component={`${dataComponent}_tab-panel_basic`} name="clients" tabId="basic" activeTab={panelTab}>
        <InfoCard data-component={`${dataComponent}_tab-panel_basic_client-card`} title="고객 정보">
          <InfoRow label="이름" value={client.name} />
          <InfoRow label="생년월일" isLoading={pending(birthDate)} value={birthDate ? formatBirthdayYYMMDD(birthDate) : "-"} />
          <InfoRow label="출산 예정일" isLoading={pending(dueDate)} value={formatDate(dueDate)} />
          <InfoRow label="연락처" isLoading={pending(phone)} value={phone ? formatKoreanPhoneNumber(phone) : "-"} />
          <InfoRow label="주소" isLoading={pending(address)} value={address ?? "-"} />
        </InfoCard>
        <InfoCard data-component={`${dataComponent}_tab-panel_basic_employee-card`} title="담당 관리사" delay={60}>
          <InfoRow label="주 담당 인력" isLoading={pending(primaryEmployeeName)} value={primaryEmployeeName ?? "-"} />
          <InfoRow
            label="주 담당 인력 연락처"
            isLoading={pending(primaryEmployeePhone)}
            value={primaryEmployeePhone ? formatKoreanPhoneNumber(primaryEmployeePhone) : "-"}
          />
          <InfoRow label="보조 담당 인력" isLoading={pending(secondaryEmployeeName)} value={secondaryEmployeeName ?? "-"} />
          <InfoRow
            label="보조 담당 인력 연락처"
            isLoading={pending(secondaryEmployeePhone)}
            value={secondaryEmployeePhone ? formatKoreanPhoneNumber(secondaryEmployeePhone) : "-"}
          />
        </InfoCard>
        <InfoCard data-component={serviceCardComponent} title="서비스 정보" delay={120}>
          <InfoRow label="바우처 유형" isLoading={pending(serviceType)} value={serviceType ?? "-"} />
          <InfoRow
            data-component={originalDuration === null ? undefined : servicePeriodComponent}
            label="서비스 기간"
            isLoading={pending(serviceDuration)}
            value={originalDuration === null ? servicePeriodLabel : (
              <SessionCutValue
                data-component={`${servicePeriodComponent}_value_session-cut`}
                original={`${originalDuration}일`}
                current={servicePeriodLabel}
              />
            )}
          />
          <InfoRow label="시작일" isLoading={pending(serviceStartDate)} value={formatDate(serviceStartDate)} />
          <InfoRow label="종료일" isLoading={pending(serviceEndDate)} value={formatDate(serviceEndDate)} />
          {amountRows.map(({ field, label, slot, price }) => {
            const original = sessionCutOriginal(client, field);
            const current = formatPrice(price);
            if (original === null) return <InfoRow key={field} label={label} isLoading={pending(price)} value={current} />;

            const rowComponent = `${serviceCardComponent}_${slot}`;
            return (
              <InfoRow
                key={field}
                data-component={rowComponent}
                label={label}
                value={(
                  <SessionCutValue
                    data-component={`${rowComponent}_value_session-cut`}
                    original={formatPrice(original)}
                    current={current}
                    stacked
                  />
                )}
              />
            );
          })}
        </InfoCard>
      </MobileDetailTabPanel>

      <MobileDetailTabPanel data-component={`${dataComponent}_tab-panel_contracts`} name="clients" tabId="contracts" activeTab={panelTab}>
        {isLinkConfirmationsError ? (
          <QueryErrorState
            dataComponent={`${dataComponent}_tab-panel_contracts_link-confirmations-error`}
            size="inline"
            title={linkConfirmations === undefined ? "연결 확인이 필요한 계약서를 불러오지 못했습니다" : "최신 정보를 불러오지 못했습니다"}
            isRetrying={isLinkConfirmationsFetching}
            onRetry={() => { void refetchLinkConfirmations?.(); }}
          />
        ) : null}
        {linkConfirmations && linkConfirmations.length > 0 ? (
          <InfoCard data-component={`${dataComponent}_tab-panel_contracts_link-confirmations`} title={`확인 필요 계약서 ${linkConfirmations.length}건`}>
            {linkConfirmations.map((entry, index) => (
              <DetailDocRow
                key={entry.documentId}
                data-component={`${dataComponent}_tab-panel_contracts_link-confirmations_doc-${index}`}
                icon={<FileCheck2 size={16} strokeWidth={2.5} />}
                title={entry.documentName || "계약서"}
                badge="연결 확인 필요"
                tone="orange"
                meta={<>
                  <span>{entry.differences.map(field => field === "name" ? "이름이 다릅니다" : "생년월일이 다릅니다").join(" · ")}</span>
                  {entry.canConfirm ? <Button size="sm" variant="v3-outline" data-component={`${dataComponent}_tab-panel_contracts_link-confirmations_doc-${index}_info_meta_confirm`}
                    onClick={() => setSelectedConfirmation({ key: detailKey, entry })}>확인</Button>
                    : <span>지점 관리자만 연결을 확정할 수 있습니다</span>}
                </>}
              />
            ))}
          </InfoCard>
        ) : null}
        {confirmationEntry && refetchLinkConfirmations ? (
          <ContractLinkConfirmSheet key={`${client.id}:${confirmationEntry.documentId}`}
            data-component={`${dataComponent}_tab-panel_contracts_link-confirm-sheet`}
            entry={confirmationEntry} refetchConfirmations={refetchLinkConfirmations}
            onClose={() => setSelectedConfirmation(null)} onConfirmed={onContractLinked} />
        ) : null}
        {hasContractDocument ? (
          <>
            <InfoCard data-component={`${dataComponent}_tab-panel_contracts_contract-card`} title="계약서">
              <DetailDocRow
                data-component={`${dataComponent}_tab-panel_contracts_contract-card_doc-row`}
                icon={<FileCheck2 size={16} strokeWidth={2.5} />}
                title="서비스 계약서"
                meta={
                  <>
                    <span className="doc-meta-line">{contractDocMetaDateLabel} {formatDate(contractDocMetaDate)}</span>
                    <span className="doc-meta-line doc-meta-id">문서 ID {client.eDocId}</span>
                  </>
                }
                badge={contractCard.label}
                tone={contractCard.tone}
              />
              <div className="flex flex-wrap items-center gap-3 pt-3"
                data-component={`${dataComponent}_tab-panel_contracts_contract-card_actions`}>
                <Button data-component={`${dataComponent}_tab-panel_contracts_contract-card_view-button`}
                  variant="v3-outline" size="sm" onClick={() => setPreviewDocumentId(client.eDocId ?? null)}>
                  문서 보기
                </Button>
                {canVoidContract ? (
                  <Button data-component={`${dataComponent}_tab-panel_contracts_contract-card_void-button`}
                    variant="destructive" size="sm" onClick={() => setVoidModalDocumentId(contractDocument?.id ?? null)}>
                    {CONTRACT_VOID_COPY.action}
                  </Button>
                ) : null}
              </div>
            </InfoCard>
            <InfoCard data-component={`${dataComponent}_tab-panel_contracts_activity-card`} title="최근 진행 상황" delay={60}>
              <InfoRow label="현재 단계" value={contractCard.label} tone={contractCard.rowTone} />
              <InfoRow label="서명 대기자" value={isContractVoided || client.hasSigned ? "-" : `고객 (${client.name})`} />
              {contractDocument && isContractVoided ? (
                <InfoRow data-component={`${dataComponent}_tab-panel_contracts_activity-card_void-row`}
                  label={CONTRACT_VOID_ROW_LABEL}
                  value={`${formatMessageDateTimeCompact(contractDocument.voided_at ?? null)} · ${contractDocument.voided_by_name ?? CONTRACT_VOIDED_BY_UNKNOWN_LABEL}`} />
              ) : null}
              <InfoRow label="발송일" isLoading={pending(contractDocSentDate)} value={formatDate(contractDocSentDate)} />
              {isContractCompleted && <InfoRow label="완료일" value={formatDate(contractDocCompletedDate)} />}
            </InfoCard>
          </>
        ) : linkConfirmations?.length ? null : (
          <InfoCard data-component={`${dataComponent}_tab-panel_contracts_contract-card`} title="계약서">
            <div className="detail-empty-state" data-component={`${dataComponent}_tab-panel_contracts_contract-card_empty`} data-slot="detail-empty-state">
              계약서 정보가 없습니다.
            </div>
          </InfoCard>
        )}
      </MobileDetailTabPanel>

      <MobileTwoButtonModal
        data-component={`${dataComponent}_tab-panel_contracts_contract-card_void-modal`}
        open={isVoidConfirmOpen}
        title={CONTRACT_VOID_COPY.confirmTitle}
        description={`${CONTRACT_VOID_COPY.confirmDescription} ${CONTRACT_VOID_COPY.confirmTitle}`}
        cancelLabel={CONTRACT_VOID_COPY.cancel}
        actionOrder="cancel-confirm"
        confirmLabel={isVoidingContract ? CONTRACT_VOID_COPY.pending : CONTRACT_VOID_COPY.confirm}
        loading={isVoidingContract}
        onOpenChange={(open) => { if (!open) closeVoidConfirm(); }}
        onCancel={closeVoidConfirm}
        onConfirm={handleVoidContract}
      />

      <ApprovalTwoButtonModal
        data-component={`${dataComponent}_tab-panel_message_retry-modal`}
        open={isMessageRetryOpen}
        onOpenChange={(open) => { if (!open) closeMessageRetry(); }}
        title="메시지를 다시 보낼까요?"
        description={`${shownRetryRecipient} 고객에게 같은 메시지로 재발송합니다. 메시지를 다시 보낼까요?`}
        isDescriptionVisuallyHidden={false}
        approvalLabel="재발송"
        pendingLabel="재발송 중"
        isPending={isRetryingMessage}
        onApprove={handleConfirmMessageRetry}
      />

      <MobileDetailTabPanel data-component={`${dataComponent}_tab-panel_message`} name="clients" tabId="message" activeTab={panelTab}>
        {selectedLog ? (
          <>
          {isNotificationLogsError && displayNotificationLogs.length > 0 ? (
            <QueryErrorState
              dataComponent={`${dataComponent}_tab-panel_message_history-detail_stale-error`}
              size="inline"
              title="최신 정보를 불러오지 못했습니다"
              onRetry={() => onRetryNotificationLogs?.()}
              isRetrying={isNotificationLogsRetrying}
            />
          ) : null}
          <ClientMessageHistoryDetail
            data-component={`${dataComponent}_tab-panel_message_history-detail`}
            view={{
              isResent: isResentNotification(selectedLog),
              isRetryBlocked: isRetryBlockedNotification(selectedLog),
              title: notificationTitle(selectedLog),
              templateLabel: notificationTitle(selectedLog),
              channelLabel: notificationChannelLabel(selectedLog),
              statusLabel: isResentNotification(selectedLog) ? MESSAGE_RESENT_LABEL : getMessageHistoryDetailStatusLabel(selectedLog),
              statusTone: notificationStatusTone(isResentNotification(selectedLog) ? "sent" : selectedLog.status),
              sentAtLabel: formatNotificationTime(selectedLog),
              recipientName: selectedLog.recipientName?.trim() || client.name,
              recipientPhone: selectedLog.recipientPhone?.trim() || selectedLog.receiver?.trim() || "-",
              messageBody: selectedLog.messageBody?.trim()
                ? selectedLog.messageBody
                : "내용이 없습니다.",
              failureReason: selectedLog.status === "failed"
                ? formatFailedMessageReason(selectedLog.errorMessage) || null
                : null,
              cancelReason: selectedLog.status === "canceled"
                ? formatMessageFailureReason(selectedLog.errorMessage) || null
                : null,
              setupReason: selectedLog.status === "needs_setup"
                ? formatMessageFailureReason(selectedLog.errorMessage) || null
                : null,
            }}
            onBack={closeMessageDetail}
            canRetry={canRetryMessage}
            isRetrying={isRetryingMessage}
            retryBlock={retryBlock}
            canOpenOwnerAdmin={canOpenOwnerAdmin}
            onRetry={() => {
              if (selectedLog && !isRetryBlockedNotification(selectedLog) && canRetryMessage && !retryBlock) {
                setShownRetryRecipient(selectedLog.recipientName?.trim() || "수신자");
                setMessageRetryTarget({ key: detailKey, log: selectedLog });
              }
            }}
          />
          </>
        ) : (
          <InfoCard data-component={`${dataComponent}_tab-panel_message_history-card`} title="발송 내역">
            {isNotificationLogsLoading ? (
              <>
                <LoadingState label="발송 내역을 불러오는 중" className="sr-only" data-component={`${dataComponent}_tab-panel_message_history-card_loading`} />
                <DocRowsSkeleton data-component={`${dataComponent}_tab-panel_message_history-card_skeleton`} rowCount={3} />
              </>
            ) : isNotificationLogsError && displayNotificationLogs.length === 0 ? (
              <div className="detail-empty-state" data-component={`${dataComponent}_tab-panel_message_history-card_error`} data-slot="detail-empty-state">
                <p>발송 내역을 불러오지 못했습니다.</p>
                {onRetryNotificationLogs ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={onRetryNotificationLogs}
                    data-component={`${dataComponent}_tab-panel_message_history-card_error_retry`}
                  >
                    다시 시도
                  </button>
                ) : null}
              </div>
            ) : displayNotificationLogs.length > 0 ? (
              <>
                {isNotificationLogsError ? (
                  <QueryErrorState
                    dataComponent={`${dataComponent}_tab-panel_message_history-card_stale-error`}
                    size="inline"
                    title="최신 정보를 불러오지 못했습니다"
                    onRetry={() => onRetryNotificationLogs?.()}
                    isRetrying={isNotificationLogsRetrying}
                  />
                ) : null}
                {displayNotificationLogs.map((log) => {
                  const tone = notificationStatusTone(isResentNotification(log) ? "sent" : log.status);
                  const channel = notificationChannelLabel(log);
                  return (
                    <DetailDocRow
                      data-component={`${dataComponent}_tab-panel_message_history-card_log-row`}
                      key={`${channel}-${log.id}`}
                      icon={
                        tone === "burgundy" ? (
                          <CircleAlert size={16} strokeWidth={2.5} />
                        ) : (
                          <MessageCircle size={16} strokeWidth={2.5} />
                        )
                      }
                      title={`${channel} · ${notificationTitle(log)}`}
                      meta={formatNotificationTime(log)}
                      badge={notificationStatusLabel(log)}
                      tone={tone}
                      onClick={() => setSelectedEntry({ key: detailKey, log })}
                    />
                  );
                })}
              </>
            ) : (
              <div className="detail-empty-state" data-component={`${dataComponent}_tab-panel_message_history-card_empty`} data-slot="detail-empty-state">
                발송 내역이 없습니다.
              </div>
            )}
            {hasMoreNotificationLogs && !isNotificationLogsLoading && (!isNotificationLogsError || displayNotificationLogs.length > 0) ? (
              <p
                className="detail-empty-state"
                data-component={`${dataComponent}_tab-panel_message_history-card_truncated-notice`}
                data-slot="detail-empty-state"
              >
                최근 발송 기록만 표시하고 있어요
              </p>
            ) : null}
          </InfoCard>
        )}
      </MobileDetailTabPanel>

      <MobileDetailTabPanel
        name="clients"
        tabId="serviceRecords"
        activeTab={panelTab}
        data-component={`${dataComponent}_tab-panel_service-records`}
      >
        <ClientServiceRecords
          data-component={`${dataComponent}_tab-panel_service-records_content`}
          client={client}
          activeTab={panelTab}
          overview={serviceRecordsQuery.data}
          isLoading={isServiceRecordsLoading}
          isError={serviceRecordsQuery.isError}
          isRefreshing={serviceRecordsQuery.isFetching && !serviceRecordsQuery.isLoading}
          onRefresh={() => void serviceRecordsQuery.refetch()}
          onResetServiceRecordLink={canManageBranchFeatures
            ? (selection) => void openResetServiceRecordLink(selection)
            : undefined}
          onPeriodFitted={async () => {
            try {
              onClientUpdated(await fetchClient(client.id));
            } catch {
              toast({ variant: "destructive", description: scheduleText(locale, "client-refresh-failed") });
            }
          }}
        />
      </MobileDetailTabPanel>
    </MobileDetailPage>
  );
}
