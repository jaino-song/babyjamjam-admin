"use client";


import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import {
    CONTRACT_VOID_COPY,
    CONTRACT_VOID_ROW_LABEL,
    CONTRACT_VOIDED_BY_UNKNOWN_LABEL,
    isContractVoidable,
} from "@babyjamjam/shared/constants/eformsign-doc-status";
import {
    MESSAGE_LOG_STATUS_BADGE_VARIANT,
    MESSAGE_JOB_RESEND_COPY,
    MESSAGE_HISTORY_STATUS_LABELS,
    MESSAGE_RESENT_LABEL,
    MESSAGE_RECORD_REASON_LABEL,
    MESSAGE_RECIPIENT_LABELS,
    getMessageTemplateLabel,
    CONTRACT_REVIEW_EDIT_COPY,
    isContractReviewEditStep,
} from "@babyjamjam/shared";
import { formatBirthdayYYMMDD } from "@babyjamjam/shared/utils/birthday";
import { isRealIsoDate } from "@babyjamjam/shared/utils/field-validation-message";
import { sessionCutOriginal } from "@babyjamjam/shared/client/session-cut-display";

import { Button } from "@/components/ui/button";
import { SelectableItemFrame } from "@/components/ui/selectable-item";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { StatusBadge as MessageStatusBadge } from "@/components/app/ui/status-badge";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { useClient, useConfirmBooking } from "@/features/clients/hooks/use-clients";
import type { Client } from "@/lib/client/types";
import { formatVoucherDurationLabel } from "@/lib/client/voucher-duration-label";
import {
    getClientAvatarBadge,
    getClientBadgeAvatarClassName,
    getClientBadges,
    isContractInfoMismatchBadge,
} from "@/lib/client/badges";
import { ContractInfoMismatchPill, getContractInfoMismatchNotice } from "@/components/app/v3/ContractInfoMismatch";
import { useToast } from "@/hooks/use-toast";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";
import { useVoucherPriceInfos, useVoucherYears } from "@/hooks/useVoucherData";
import { canManageBranchFromAuthQuery } from "@/lib/auth/branch-role-policy";
import { isBranchContextAligned, useActiveBranchId } from "@/features/system-templates/branch-context";
import { canRetryFailedHistory, canResendSetupJob, resendMessageTriggerJob, retryMessageHistory } from "@/features/message-triggers/retry-history";
import {
    useClientMessageHistory,
    useClientUpcomingMessageTriggerJobs,
    useRetryMessageHistory,
    useResendMessageTriggerJob,
} from "@/features/message-triggers/hooks/use-message-triggers";
import type {
    ClientUpcomingMessageTriggerJob,
    MessageLogRecord,
} from "@/features/message-triggers/types";
import {
    getMessageHistoryTimestamp,
    MessageHistoryDetailPanel,
    formatMessageHistoryDate,
    MESSAGE_HISTORY_STATUS_META,
    normalizeMessageHistoryRecord,
    type MessageHistoryRecord,
} from "@/components/app/messages/MessageHistoryDetailPanel";
import { ClientServiceRecordsTab } from "@/components/app/clients/ClientServiceRecordsTab";
import { getClientDisplayLabel } from "@/components/app/clients/client-display";
import { clientKeys } from "@/features/clients/hooks/keys";
import {
    useClientServiceRecordRevisionHistory,
    useClientServiceRecords,
    useRetryServiceRecordDocument,
} from "@/features/service-records/hooks/use-service-records";
import { serviceRecordKeys } from "@/features/service-records/hooks/keys";
import { subscribeServiceRecordRevisionSync } from "@/features/service-records/revision-sync";
import { dashboardQueryKeys } from "@/hooks/useDashboardStats";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import { resolveVoucherLookupYear } from "@/lib/voucher-year";
import { serviceDayPolicyOfClient } from "@/lib/date/service-day-policy";
import {
    DetailPanel,
    InfoCard,
    InfoRow,
    ScrollFocusBox,
    StatusBadge,
    AnimatedSlotList,
    AnimatedSlotListItemContent,
    DetailEmptyState,
    DetailTabPanels,
    DetailTabs,
} from "@/components/app/v3";
import { formatKoreanPhoneNumber, normalizeKoreanPhoneLookupKey } from "@/lib/phone";
import { mapDocStatusLabel, type DocumentStatusLabel } from "@/lib/eformsign/status-codes";
import { extractCustomerSignedTimestamp, extractDocumentFieldValue } from "@/lib/eformsign/document-details";
import {
    CONTRACT_END_DATE_ALIASES,
    CONTRACT_START_DATE_ALIASES,
    extractFieldDate,
} from "@/lib/eformsign/contract-field-dates";
import type { EformsignDocument } from "@/lib/eformsign/types";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { eformsignApi, type EformsignLinkConfirmation, type LocalEformsignDocRecord } from "@/services/api";
import { ServiceRecordLinkResetDialog, type ServiceRecordLinkResetSelection } from "@/components/app/clients/ServiceRecordLinkResetDialog";
import { ClientDocumentReviewCard, type ClientDocumentRow } from "@/components/app/clients/ClientDocumentReviewCard";
import { ContractReviewEditDialog } from "@/components/app/clients/ContractReviewEditDialog";
import { ContractLinkConfirmDialog } from "@/components/app/clients/ContractLinkConfirmDialog";
import {
    clientContractDocsQueryKey,
    describeLinkConfirmDifferences,
    linkConfirmationsQueryKey,
} from "@/components/app/clients/contract-link-confirm";
import { SERVICE_RECORD_OVERDUE_NOTICE } from "@/components/app/clients/service-record-overdue";
import {
    BOOKING_ACTION_SLOT_CLASS_NAME,
    SERVICE_CARD_PINNED_BODY_CLASS_NAME,
    SERVICE_CARD_PINNED_CLASS_NAME,
    STABLE_BASIC_GRID_CLASS_NAME,
    STABLE_CLIENT_CARD_CLASS_NAME,
    STABLE_INFO_CARD_TRACK_CLASS_NAME,
    STABLE_EMPLOYEE_CARD_CLASS_NAME,
    STABLE_INFO_ROW_CLASS_NAME,
    STABLE_INFO_PENDING_VALUE_CLASS_NAME,
    STABLE_INFO_VALUE_CLASS_NAME,
    STABLE_INFO_VALUE_INNER_CLASS_NAME,
    STABLE_INFO_LABEL_CLASS_NAME,
    STABLE_TAB_BUTTON_CLASS_NAME,
    STABLE_TABLIST_CLASS_NAME,
    stableInfoLabelStyle,
    stableTabStyle,
} from "@/components/app/clients/client-detail-basic-layout";
import {
    ClientDetailUnresolvedContent,
    type ClientDetailUnresolved,
} from "@/components/app/clients/ClientDetailUnresolvedContent";
import { SessionCutValue } from "./SessionCutValue";
import { CalendarClock, ChevronDown, Pencil, TriangleAlert, Users } from "lucide-react";

const SOURCE_COMPONENT = "ClientDetailPanel";

const CLIENT_DETAIL_TABS = [
    { key: "basic", label: "기본 정보" },
    { key: "contracts", label: "계약서 정보" },
    { key: "messages", label: "알림 발송" },
    { key: "service-records", label: "제공기록지" },
] as const;

export type ClientDetailTabKey = (typeof CLIENT_DETAIL_TABS)[number]["key"];

const CLIENT_MESSAGE_HISTORY_PAGE_SIZE = 50;
const CLIENT_UPCOMING_MESSAGE_LIMIT = 50;
const CLIENT_MESSAGE_DETAIL_SLIDE_DURATION_MS = 300;
const formatDate = (dateStr: string | null): string => {
    return formatDateForDisplay(dateStr);
};

const formatDateTime = (dateStr: string | null): string => {
    if (!dateStr) return "-";
    const date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return "-";
    return date.toLocaleString("ko-KR", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
};

const getErrorResponseStatus = (error: unknown): number | undefined => {
    if (!error || typeof error !== "object" || !("response" in error)) {
        return undefined;
    }

    const response = error.response;
    if (!response || typeof response !== "object" || !("status" in response)) {
        return undefined;
    }

    const status = response.status;
    return typeof status === "number" ? status : undefined;
};

const formatPrice = (price: string | null): string => {
    if (!price) return "-";
    const cleaned = price.replace(/,/g, "");
    const num = parseInt(cleaned, 10);
    if (isNaN(num)) return "-";
    return `${num.toLocaleString("ko-KR")}원`;
};

export function getClientDetailSubtitle(
    client: Pick<Client, "type" | "duration" | "serviceStatus">,
): string {
    const clientType = getClientDisplayLabel(client.type || "일반");
    const hasDuration = client.duration !== null;

    if (client.serviceStatus === "pre_booking" && !hasDuration) {
        return clientType;
    }

    return `${clientType} · ${hasDuration ? `${client.duration}일` : "-"}`;
}

function getClientMessageHistoryTime(record: MessageLogRecord) {
    const timestamp = getMessageHistoryTimestamp(record);
    const time = new Date(timestamp).getTime();
    return Number.isNaN(time) ? 0 : time;
}

/**
 * A query with no data that cannot run yet (React Query v5 pauses it while the browser is
 * offline: `isLoading` stays false, `isError` stays false) has not loaded. It must read as
 * loading, never fall through to an empty text for data that was never received (BJJ-434).
 */
function isQueryLoadPending(query: { isLoading: boolean; isPaused?: boolean; data: unknown }): boolean {
    return query.isLoading || (Boolean(query.isPaused) && query.data === undefined);
}

function ClientMessageHistoryList({
    records,
    canLookupMessages,
    isError,
    isLoading,
    isFetchingNextPage,
    hasNextPage,
    onLoadMore,
    onRetry,
    isRetrying,
    clientName,
    selectedRecordId,
    onSelectRecord,
    dataComponentPrefix,
}: {
    records: MessageLogRecord[];
    canLookupMessages: boolean;
    isError: boolean;
    isLoading: boolean;
    /** True while an older page is being read. */
    isFetchingNextPage: boolean;
    /** The server still holds older records than the ones loaded; the list shows only recent ones. */
    hasNextPage: boolean;
    onLoadMore: () => void;
    /** Retries the failed read: the older page when that is what failed, otherwise the whole history. */
    onRetry: () => void;
    isRetrying: boolean;
    clientName: string;
    selectedRecordId: number | string | null;
    onSelectRecord: (record: MessageLogRecord) => void;
    dataComponentPrefix: string;
}) {
    if (!canLookupMessages) {
        return (
            <DetailEmptyState
                message="고객 정보가 없어 메시지 발송 내역을 조회할 수 없어요"
            />
        );
    }

    if (isLoading) {
        return (
            <div
                data-component={`${dataComponentPrefix}_history-list_skeleton`}
                data-source-component="ClientMessageHistoryList"
                role="status"
                aria-live="polite"
                aria-busy="true"
                aria-label="메시지 발송 내역을 불러오는 중"
                className="w-full min-w-0 max-w-full"
            >
                <SelectableItemFrame
                    isSelected={false}
                    data-component={`${dataComponentPrefix}_history-list_skeleton-item`}
                    data-slot="message-history-skeleton-item"
                    className={cn(
                        "flex h-[calc(94px*var(--glint-ui-scale,1))] min-w-0 max-w-full items-center gap-[calc(12px*var(--glint-ui-scale,1))] overflow-hidden rounded-[18px] p-[calc(16px*var(--glint-ui-scale,1))]"
                    )}
                >
                    <Skeleton
                        data-component={`${dataComponentPrefix}_history-list_skeleton-icon`}
                        className="h-[calc(44px*var(--glint-ui-scale,1))] w-[calc(44px*var(--glint-ui-scale,1))] shrink-0 rounded-[14px] bg-v3-dim-white shadow-md"
                    />
                    <div
                        data-component={`${dataComponentPrefix}_history-list_skeleton-copy`}
                        className="min-w-0 flex-1 space-y-[calc(6px*var(--glint-ui-scale,1))]"
                    >
                        <Skeleton
                            data-component={`${dataComponentPrefix}_history-list_skeleton-title`}
                            className="h-[calc(16px*var(--glint-ui-scale,1))] w-[calc(160px*var(--glint-ui-scale,1))] max-w-full bg-v3-dim-white"
                        />
                        <Skeleton
                            data-component={`${dataComponentPrefix}_history-list_skeleton-subtitle`}
                            className="h-[calc(12px*var(--glint-ui-scale,1))] w-[calc(220px*var(--glint-ui-scale,1))] max-w-full bg-v3-dim-white"
                        />
                        <Skeleton
                            data-component={`${dataComponentPrefix}_history-list_skeleton-reason`}
                            className="h-[calc(10px*var(--glint-ui-scale,1))] w-[calc(176px*var(--glint-ui-scale,1))] max-w-full bg-v3-dim-white"
                        />
                    </div>
                    <div
                        data-component={`${dataComponentPrefix}_history-list_skeleton-meta`}
                        className="ml-auto flex shrink-0 flex-col items-end gap-[calc(6px*var(--glint-ui-scale,1))]"
                    >
                        <Skeleton
                            data-component={`${dataComponentPrefix}_history-list_skeleton-status`}
                            className="h-[calc(24px*var(--glint-ui-scale,1))] w-[calc(64px*var(--glint-ui-scale,1))] rounded-full bg-v3-dim-white"
                        />
                        <Skeleton
                            data-component={`${dataComponentPrefix}_history-list_skeleton-date`}
                            className="h-[calc(12px*var(--glint-ui-scale,1))] w-[calc(80px*var(--glint-ui-scale,1))] bg-v3-dim-white"
                        />
                    </div>
                </SelectableItemFrame>
            </div>
        );
    }

    if (isError && records.length === 0) {
        return (
            <QueryErrorState
                dataComponent={`${dataComponentPrefix}_history-list_error`}
                title="메시지 발송 내역을 불러오지 못했습니다"
                onRetry={onRetry}
                isRetrying={isRetrying}
            />
        );
    }

    if (records.length === 0 && !hasNextPage) {
        return (
            <DetailEmptyState
                message="메시지 발송 내역이 없습니다"
            />
        );
    }

    return (
        <div
            data-component={`${dataComponentPrefix}_history-list`}
            className="w-full min-w-0 max-w-full"
        >
            {isError ? (
                <QueryErrorState
                    dataComponent={`${dataComponentPrefix}_history-list_refresh-error`}
                    title="최신 정보를 불러오지 못했습니다"
                    size="inline"
                    onRetry={onRetry}
                    isRetrying={isRetrying}
                />
            ) : null}
            <AnimatedSlotList<MessageLogRecord>
                items={records}
                isLoading={false}
                className="mx-0 w-full max-w-full space-y-2 px-0"
                itemVariant="card"
                itemDataComponent={`${dataComponentPrefix}_history-list_item`}
                getItemKey={(record) => String(record.id)}
                getSlotState={({ item }) => ({
                    isActive: item?.id === selectedRecordId,
                    isInteractive: Boolean(item),
                })}
                onSlotClick={(record) => onSelectRecord(record)}
                render={({ item: record }) => {
                    if (!record) return null;

                    const normalizedRecord = normalizeMessageHistoryRecord(record, {
                        recipientNameFallback: clientName,
                        recipientListLabelFallback: clientName,
                    });
                    const avatarStatus = normalizedRecord.isResent ? "sent" : normalizedRecord.status;
                    const ItemIcon = normalizedRecord.isResent ? MESSAGE_HISTORY_STATUS_META.sent.icon : normalizedRecord.icon;
                    const recipientLabel = normalizedRecord.recipientType
                        ? MESSAGE_RECIPIENT_LABELS[normalizedRecord.recipientType]
                        : "수신자";
                    const recipientName = normalizedRecord.recipientName.trim()
                        || normalizedRecord.recipientListLabel.trim()
                        || clientName;
                    const inlineReason = normalizedRecord.status === "failed"
                        ? normalizedRecord.failureReason
                        : normalizedRecord.status === "canceled"
                            ? normalizedRecord.cancelReason
                            : undefined;

                    return (
                        <AnimatedSlotListItemContent
                            dataComponent={`${dataComponentPrefix}_history-list_item_content`}
                            icon={ItemIcon}
                            iconContainerClassName={MESSAGE_HISTORY_STATUS_META[avatarStatus].avatarClass}
                            title={normalizedRecord.title}
                            subtitle={`${recipientLabel}: ${recipientName}`}
                            meta={inlineReason ? (
                                <span
                                    data-component={`${dataComponentPrefix}_history-list_item_reason`}
                                    className="block max-w-full truncate"
                                >
                                    {MESSAGE_RECORD_REASON_LABEL}: {inlineReason}
                                </span>
                            ) : undefined}
                            status={
                                <div
                                    data-component={`${dataComponentPrefix}_history-list_item_meta`}
                                    className="flex shrink-0 flex-col items-end justify-end gap-1 text-right"
                                >
                                    <MessageStatusBadge
                                        data-component={`${dataComponentPrefix}_history-list_item_status`}
                                        variant={MESSAGE_LOG_STATUS_BADGE_VARIANT[normalizedRecord.isResent ? "sent" : normalizedRecord.status]}
                                        size="sm"
                                    >
                                        {normalizedRecord.isResent ? MESSAGE_RESENT_LABEL : MESSAGE_HISTORY_STATUS_LABELS[normalizedRecord.status]}
                                    </MessageStatusBadge>
                                    <span
                                        data-component={`${dataComponentPrefix}_history-list_item_date`}
                                        className="whitespace-nowrap text-[calc(10.4px*var(--glint-ui-scale,1))] text-v3-text-muted"
                                    >
                                        {formatMessageHistoryDate(normalizedRecord.sentAt)}
                                    </span>
                                </div>
                            }
                        />
                    );
                }}
            />
            {hasNextPage ? (
                <div
                    data-component={`${dataComponentPrefix}_history-list_truncated`}
                    className="mt-3 flex w-full min-w-0 max-w-full flex-col items-center gap-2"
                >
                    <p
                        data-component={`${dataComponentPrefix}_history-list_truncated_notice`}
                        className="m-0 text-center text-[calc(11.2px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted"
                    >
                        최근 발송 기록만 표시하고 있어요
                    </p>
                    <Button
                        data-component={`${dataComponentPrefix}_history-list_load-more`}
                        type="button"
                        variant="outline"
                        size="sm"
                        className="w-full"
                        disabled={isFetchingNextPage}
                        loading={isFetchingNextPage}
                        loadingLabel="불러오는 중"
                        onClick={onLoadMore}
                    >
                        이전 발송 기록 더 불러오기
                    </Button>
                </div>
            ) : null}
        </div>
    );
}

type ClientUpcomingMessageDisplay = {
    label: string;
    timeLabel: string;
    time: string;
    variant: "warning" | "info";
};

export function formatClientUpcomingDate(dateString: string | null): string {
    if (!dateString) return "-";
    const date = new Date(dateString);
    if (Number.isNaN(date.getTime())) return "-";

    return date.toLocaleString("ko-KR", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
    });
}

export function getClientUpcomingMessageDisplay(
    job: ClientUpcomingMessageTriggerJob,
    now = Date.now(),
): ClientUpcomingMessageDisplay {
    const scheduledAt = new Date(job.scheduledFor).getTime();
    const dueAt = new Date(job.effectiveDueAt).getTime();
    const nextAttemptAt = job.nextAttemptAt ? new Date(job.nextAttemptAt).getTime() : Number.NaN;
    const hasFutureRetry = job.status === "pending"
        && Number.isFinite(nextAttemptAt)
        && Number.isFinite(scheduledAt)
        && nextAttemptAt > scheduledAt
        && nextAttemptAt > now;

    if (job.status === "processing" || job.status === "dispatching") {
        return {
            label: "발송 처리 중",
            timeLabel: "요청 시각",
            time: job.scheduledFor,
            variant: "info",
        };
    }

    if (hasFutureRetry) {
        return {
            label: "재시도 예정",
            timeLabel: "재시도 시각",
            time: job.nextAttemptAt ?? job.scheduledFor,
            variant: "warning",
        };
    }

    if (Number.isFinite(dueAt) && dueAt > now) {
        return {
            label: "발송 예정",
            timeLabel: "발송 시각",
            time: job.scheduledFor,
            variant: "warning",
        };
    }

    return {
        label: "발송 대기",
        timeLabel: "요청 시각",
        time: job.scheduledFor,
        variant: "warning",
    };
}

function ClientUpcomingMessageList({
    jobs,
    isError,
    isLoading,
    isFetchingNextPage,
    hasNextPage,
    onLoadMore,
    onRetry,
    isRetrying,
    dataComponentPrefix,
}: {
    jobs: ClientUpcomingMessageTriggerJob[];
    isError: boolean;
    isLoading: boolean;
    isFetchingNextPage: boolean;
    hasNextPage: boolean;
    onLoadMore: () => void;
    onRetry: () => void;
    isRetrying: boolean;
    dataComponentPrefix: string;
}) {
    const sectionPrefix = `${dataComponentPrefix}_upcoming`;

    if (isError && jobs.length === 0) {
        return (
            <div
                data-component={`${sectionPrefix}_error`}
                data-source-component="ClientUpcomingMessageList"
                className="flex w-full min-w-0 max-w-full flex-col items-center justify-center gap-3 py-8 text-center"
            >
                <p
                    data-component={`${sectionPrefix}_error_message`}
                    className="m-0 text-[calc(12px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted"
                >
                    예정된 자동 메시지를 불러오지 못했어요
                </p>
                <Button
                    data-component={`${sectionPrefix}_error_retry`}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onRetry}
                >
                    다시 시도
                </Button>
            </div>
        );
    }

    if (!isLoading && jobs.length === 0 && !hasNextPage) {
        return (
            <DetailEmptyState
                message="예정된 자동 메시지가 없습니다"
                className="min-h-0 py-8"
            />
        );
    }

    return (
        <div
            data-component={sectionPrefix}
            data-source-component="ClientUpcomingMessageList"
            data-slot="upcoming-messages"
            className="w-full min-w-0 max-w-full"
        >
            {isError ? (
                <QueryErrorState
                    dataComponent={`${sectionPrefix}_refresh-error`}
                    title="최신 정보를 불러오지 못했습니다"
                    size="inline"
                    onRetry={onRetry}
                    isRetrying={isRetrying}
                />
            ) : null}
            <AnimatedSlotList<ClientUpcomingMessageTriggerJob>
                data-component={`${sectionPrefix}_list`}
                items={jobs}
                isLoading={isLoading}
                loadingCount={2}
                fetchingMoreCount={1}
                isFetchingMore={isFetchingNextPage}
                className="mx-0 w-full max-w-full space-y-2 px-0"
                itemVariant="card"
                itemDataComponent={`${sectionPrefix}_list_item`}
                getItemKey={(job) => job.id}
                getSlotState={() => ({ isInteractive: false })}
                render={({ item: job }) => {
                    if (!job) return null;

                    const display = getClientUpcomingMessageDisplay(job);
                    const recipientLabel = MESSAGE_RECIPIENT_LABELS[job.recipientType] ?? "수신자";
                    const recipientName = job.recipientName?.trim() || recipientLabel;
                    return (
                        <AnimatedSlotListItemContent
                            data-component={`${sectionPrefix}_list_item_content`}
                            icon={CalendarClock}
                            iconContainerClassName="text-v3-primary"
                            title={job.ruleName || getMessageTemplateLabel(job.templateKey)}
                            subtitle={
                                <>
                                    <span data-component={`${sectionPrefix}_list_item_recipient`}>
                                        {recipientLabel}: {recipientName}
                                    </span>
                                    <span data-component={`${sectionPrefix}_list_item_schedule`}>
                                        {display.timeLabel}: {formatClientUpcomingDate(display.time)}
                                    </span>
                                </>
                            }
                            meta={
                                <span
                                    data-component={`${sectionPrefix}_list_item_template-label`}
                                    data-slot="template-label"
                                >
                                    {getMessageTemplateLabel(job.templateKey)}
                                </span>
                            }
                            status={
                                <MessageStatusBadge
                                    data-component={`${sectionPrefix}_list_item_status`}
                                    variant={display.variant}
                                    size="sm"
                                >
                                    {display.label}
                                </MessageStatusBadge>
                            }
                        />
                    );
                }}
            />
            {hasNextPage ? (
                <Button
                    data-component={`${sectionPrefix}_load-more`}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full"
                    disabled={isFetchingNextPage}
                    loading={isFetchingNextPage}
                    loadingLabel="불러오는 중"
                    onClick={onLoadMore}
                >
                    더 불러오기
                </Button>
            ) : null}
        </div>
    );
}

// Contracts that match this client's phone but differ in name or birthday are not linked on
// their own (S3 / 계약-05); they wait here for a person to confirm them.
function ClientContractLinkConfirmations({
    entries,
    hasData,
    isError,
    onRetry,
    isRetrying,
    onConfirm,
    dataComponentPrefix,
}: {
    entries: EformsignLinkConfirmation[];
    hasData: boolean;
    isError: boolean;
    onRetry: () => void;
    isRetrying: boolean;
    onConfirm: (entry: EformsignLinkConfirmation) => void;
    dataComponentPrefix: string;
}) {
    const base = `${dataComponentPrefix}-contracts-link-confirmation`;

    if (isError && !hasData) {
        return (
            <QueryErrorState
                dataComponent={`${base}-error`}
                title="연결 확인이 필요한 계약서를 불러오지 못했습니다"
                size="inline"
                onRetry={onRetry}
                isRetrying={isRetrying}
            />
        );
    }

    if (entries.length === 0 && !isError) {
        return null;
    }

    return (
        <div data-component={`${base}-list`} className="mb-3 space-y-3">
            {isError ? (
                <QueryErrorState
                    dataComponent={`${base}-refresh-error`}
                    title="최신 정보를 불러오지 못했습니다"
                    size="inline"
                    onRetry={onRetry}
                    isRetrying={isRetrying}
                />
            ) : null}
            {entries.length > 0 ? (
                <p
                    data-component={`${base}-count`}
                    className="px-1 text-[calc(12px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted"
                >
                    확인 필요 계약서 {entries.length}건
                </p>
            ) : null}
            {entries.map((entry) => (
                <div
                    key={entry.documentId}
                    data-component={`${base}-entry`}
                    data-slot="link-confirmation-entry"
                    className="space-y-2 rounded-[18px] bg-v3-dim-white p-[calc(16px*var(--glint-ui-scale,1))]"
                >
                    <div className="flex items-center justify-between gap-3">
                        <span
                            data-component={`${base}-entry_name`}
                            className="min-w-0 break-words text-sm font-semibold text-v3-dark"
                        >
                            {entry.documentName || "계약서"}
                        </span>
                        <MessageStatusBadge
                            data-component={`${base}-entry_badge`}
                            variant="warning"
                            size="sm"
                        >
                            연결 확인 필요
                        </MessageStatusBadge>
                    </div>
                    <p data-component={`${base}-entry_differences`} className="text-sm text-v3-text-muted">
                        {describeLinkConfirmDifferences(entry.differences)}
                    </p>
                    {entry.canConfirm ? (
                        <Button
                            type="button"
                            size="sm"
                            data-component={`${base}-entry_confirm`}
                            onClick={() => onConfirm(entry)}
                        >
                            확인
                        </Button>
                    ) : (
                        <p data-component={`${base}-entry_manager-only`} className="text-sm text-v3-text-muted">
                            지점 관리자만 연결을 확정할 수 있습니다
                        </p>
                    )}
                </div>
            ))}
        </div>
    );
}

/** A withdrawn 제공기록지 document has nothing to read or review. */
const HIDDEN_RECORD_DOCUMENT_STATUSES: ReadonlySet<string> = new Set(["voided", "revoked"]);

/** Statuses with nothing left to do, so an older contract in one of them is only kept for reference. */
const FINISHED_CONTRACT_LABELS: ReadonlySet<DocumentStatusLabel> = new Set(["계약 완료", "철회됨", "기간 만료", "파기됨"]);

/** The newest contract always stays open; an older one moves under 이전 계약서 once it is finished. */
function splitClientContracts(
    docs: LocalEformsignDocRecord[],
    getStatusLabel: (doc: LocalEformsignDocRecord) => DocumentStatusLabel,
) {
    const newestFirst = [...docs].sort((a, b) => (Date.parse(b.createdDate) || 0) - (Date.parse(a.createdDate) || 0));
    const isPrevious = (doc: LocalEformsignDocRecord, index: number) =>
        index > 0 && FINISHED_CONTRACT_LABELS.has(getStatusLabel(doc));
    return {
        current: newestFirst.filter((doc, index) => !isPrevious(doc, index)),
        previous: newestFirst.filter(isPrevious),
    };
}

function buildContractRows(
    doc: LocalEformsignDocRecord,
    detail: EformsignDocument | undefined,
    { isArchived, isVoided }: { isArchived: boolean; isVoided: boolean },
): ClientDocumentRow[] {
    const signedAt = extractCustomerSignedTimestamp(detail);
    const startDate = extractFieldDate(detail, CONTRACT_START_DATE_ALIASES);
    const endDate = extractFieldDate(detail, CONTRACT_END_DATE_ALIASES);
    return [
        { label: "문서번호", value: doc.documentNumber || "-" },
        { label: "발송일", value: formatDateTime(doc.createdDate) },
        // These three come from the document's own detail, which an archived card does not read.
        ...(isArchived ? [] : [
            { label: "이용자 서명완료일", value: signedAt === null ? "-" : formatDateTime(new Date(signedAt).toISOString()) },
            { label: "계약 기간", value: startDate && endDate ? `${startDate} ~ ${endDate}` : "-" },
            { label: "본인부담금", value: formatPrice(extractDocumentFieldValue(detail, ["본인부담금", "actualPrice"])) },
        ]),
        {
            label: "수신 연락처",
            value: doc.stepRecipientSms ? formatKoreanPhoneNumber(doc.stepRecipientSms) : "-",
        },
        ...(isVoided ? [{
            label: CONTRACT_VOID_ROW_LABEL,
            value: `${formatDateTime(doc.voidedAt ?? null)} · ${doc.voidedByName?.trim() || CONTRACT_VOIDED_BY_UNKNOWN_LABEL}`,
        }] : []),
    ];
}

function ClientContractsList({
    clientId,
    clientName,
    docs,
    isError,
    isLoading,
    onRetry,
    isRetrying,
    dataComponentPrefix,
    onCreateContract,
    hasPendingLinkConfirmations = false,
    isActive,
}: {
    clientId: number;
    clientName: string;
    docs: LocalEformsignDocRecord[];
    isError: boolean;
    isLoading: boolean;
    onRetry: () => void;
    isRetrying: boolean;
    dataComponentPrefix: string;
    onCreateContract?: () => void;
    /** A contract waits for link confirmation above this list, so "no contracts" would be untrue. */
    hasPendingLinkConfirmations?: boolean;
    /** The contracts tab is open: each current contract's detail is read only then. */
    isActive: boolean;
}) {
    // Display-only: the built-in calendar stands in until the branch calendar loads.
    const { calendar } = useBusinessDayCalendar();
    // The server lets only these roles edit a contract's values.
    const canEditContracts = canManageBranchFromAuthQuery(useGetAuthUser());
    const queryClient = useQueryClient();
    const { toast } = useToast();
    const [voidTargetId, setVoidTargetId] = useState<string | null>(null);
    const [editTargetId, setEditTargetId] = useState<string | null>(null);

    const invalidateAfterVoidAttempt = () => {
        void queryClient.invalidateQueries({ queryKey: clientContractDocsQueryKey(clientId) });
        void queryClient.invalidateQueries({ queryKey: clientKeys.all });
        void queryClient.invalidateQueries({ queryKey: ["eformsign-documents"] });
        void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.overviewAll() });
    };

    // ["eformsign-documents"] covers the document detail queries; the PDF preview refetches on open.
    const invalidateAfterDocumentEdit = () => {
        void queryClient.invalidateQueries({ queryKey: clientContractDocsQueryKey(clientId) });
        void queryClient.invalidateQueries({ queryKey: ["eformsign-documents"] });
    };

    // No optimistic update: the card changes only once the refetched server data says voided.
    const voidMutation = useMutation({
        mutationFn: (documentId: string) => eformsignApi.voidContractDocument(documentId),
        onSuccess: () => {
            toast({ variant: "success", description: CONTRACT_VOID_COPY.success });
            setVoidTargetId(null);
            invalidateAfterVoidAttempt();
        },
        onError: (error: unknown) => {
            const status = isAxiosError(error) ? error.response?.status : undefined;
            if (status === 409) {
                // Already voided or no longer voidable: the card is stale, not the request.
                toast({ variant: "destructive", description: CONTRACT_VOID_COPY.conflict });
                setVoidTargetId(null);
            } else {
                // Any other failure, including no response or a timeout, leaves the outcome
                // uncertain (the cancel may have happened): keep the modal for a retry or cancel.
                toast({ variant: "destructive", description: CONTRACT_VOID_COPY.failure });
            }
            invalidateAfterVoidAttempt();
        },
    });

    if (isLoading) {
        return (
            <div data-component={`${dataComponentPrefix}-contracts-skeleton-list`} className="space-y-3">
                {[0, 1].map((index) => (
                    <div
                        key={index}
                        data-component={`${dataComponentPrefix}-contracts-skeleton-card`}
                        className="rounded-[18px] bg-v3-dim-white p-[calc(16px*var(--glint-ui-scale,1))]"
                    >
                        <div data-component={`${dataComponentPrefix}-contracts-skeleton-card-head`} className="flex items-center justify-between gap-3">
                            <Skeleton className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(112px*var(--glint-ui-scale,1))] bg-white/70" />
                            <Skeleton className="h-[calc(24px*var(--glint-ui-scale,1))] w-[calc(64px*var(--glint-ui-scale,1))] rounded-full bg-white/70" />
                        </div>
                        <div data-component={`${dataComponentPrefix}-contracts-skeleton-card-body`} className="mt-3 space-y-2">
                            <Skeleton className="h-[calc(14px*var(--glint-ui-scale,1))] w-full bg-white/70" />
                            <Skeleton className="h-[calc(14px*var(--glint-ui-scale,1))] w-3/4 bg-white/70" />
                        </div>
                    </div>
                ))}
            </div>
        );
    }

    if (isError && docs.length === 0) {
        return (
            <QueryErrorState
                dataComponent={`${dataComponentPrefix}-contracts-error`}
                title="계약서 정보를 불러오지 못했습니다"
                onRetry={onRetry}
                isRetrying={isRetrying}
            />
        );
    }

    if (docs.length === 0) {
        if (hasPendingLinkConfirmations) {
            return null;
        }
        return (
            <DetailEmptyState
                message="계약서 정보가 없습니다"
                action={onCreateContract ? (
                    <Button
                        type="button"
                        size="sm"
                        onClick={onCreateContract}
                        data-component={`${dataComponentPrefix}-contracts-empty_create-contract`}
                    >
                        서비스 계약서 생성
                    </Button>
                ) : undefined}
            />
        );
    }

    // The backend stamps displayStatus at serve time; the local derivation
    // only backstops payloads that predate the field.
    const getStatusLabel = (doc: LocalEformsignDocRecord): DocumentStatusLabel => doc.voidedAt
        ? "파기됨"
        : mapDocStatusLabel(
            { status_type: doc.statusType, step_type: doc.stepType, step_name: doc.stepName },
            doc.contractEndDate ?? null,
            doc.displayStatus,
            calendar,
        );
    const { current, previous } = splitClientContracts(docs, getStatusLabel);

    const renderCard = (doc: LocalEformsignDocRecord, isArchived: boolean) => {
        const statusLabel = getStatusLabel(doc);
        const isVoided = statusLabel === "파기됨";
        // The shared rule decides on the stamped status; the visible label is checked too so a
        // payload without displayStatus never offers the button on a 철회됨 / 기간 만료 card.
        const isVoidable =
            isContractVoidable({ displayStatus: doc.displayStatus ?? "", voidedAt: doc.voidedAt }) &&
            statusLabel !== "철회됨" &&
            statusLabel !== "기간 만료" &&
            !isVoided;
        const isReviewEditable =
            canEditContracts &&
            doc.documentKind === "contract" &&
            isContractReviewEditStep(doc.statusType, doc.stepType) &&
            statusLabel === "검토 필요";

        return (
            <ClientDocumentReviewCard
                key={doc.documentId}
                data-component={`${dataComponentPrefix}-contracts-card`}
                kind="contract"
                clientId={clientId}
                clientName={clientName}
                doc={doc}
                isActive={isActive}
                isArchived={isArchived}
                renderRows={(detail) => buildContractRows(doc, detail, { isArchived, isVoided })}
                leadingActions={isReviewEditable ? (
                    <Button
                        type="button"
                        variant="neutral"
                        size="sm"
                        data-component={`${dataComponentPrefix}-contracts-card_edit`}
                        onClick={() => setEditTargetId(doc.documentId)}
                    >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                        {CONTRACT_REVIEW_EDIT_COPY.action}
                    </Button>
                ) : undefined}
                trailingActions={isVoidable ? (
                    <Button
                        type="button"
                        variant="negative-outline"
                        size="sm"
                        data-component={`${dataComponentPrefix}-contracts-card_void`}
                        onClick={() => setVoidTargetId(doc.documentId)}
                    >
                        {CONTRACT_VOID_COPY.action}
                    </Button>
                ) : undefined}
            />
        );
    };

    return (
        <div data-component={`${dataComponentPrefix}-contracts-list`} className="space-y-3">
            {isError ? (
                <QueryErrorState
                    dataComponent={`${dataComponentPrefix}-contracts-refresh-error`}
                    title="최신 정보를 불러오지 못했습니다"
                    size="inline"
                    onRetry={onRetry}
                    isRetrying={isRetrying}
                />
            ) : null}
            {current.map((doc) => renderCard(doc, false))}
            {previous.length > 0 ? (
                // One bordered box for the trigger and what it opens, so the contracts read as its content.
                <Collapsible
                    data-component={`${dataComponentPrefix}-contracts-previous`}
                    className="overflow-hidden rounded-[16px] border border-v3-border bg-white"
                >
                    <CollapsibleTrigger
                        data-component={`${dataComponentPrefix}-contracts-previous_trigger`}
                        className="group w-full justify-between rounded-[16px] p-[calc(16px*var(--glint-ui-scale,1))] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[state=open]:rounded-b-none data-[state=open]:bg-v3-dim-white"
                    >
                        <span className="min-w-0">
                            <span className="block text-[calc(13px*var(--glint-ui-scale,1))] font-semibold text-v3-dark">
                                이전 계약서 {previous.length}건
                            </span>
                            <span className="block text-[calc(12px*var(--glint-ui-scale,1))] text-v3-text-muted">
                                {formatDate(previous[0].createdDate)} 발송 · {getStatusLabel(previous[0])}
                            </span>
                        </span>
                        <ChevronDown
                            className="h-4 w-4 shrink-0 text-v3-text-muted transition-transform group-data-[state=open]:rotate-180"
                            aria-hidden="true"
                        />
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                        <div className="border-t border-v3-border [&>*+*]:border-t [&>*+*]:border-v3-border">
                            {previous.map((doc) => renderCard(doc, true))}
                        </div>
                    </CollapsibleContent>
                </Collapsible>
            ) : null}
            <TwoButtonModal
                data-component={`${dataComponentPrefix}-contracts-void-modal`}
                open={voidTargetId !== null}
                onOpenChange={(open) => {
                    if (!open) setVoidTargetId(null);
                }}
                size="detail"
                title={CONTRACT_VOID_COPY.confirmTitle}
                description={CONTRACT_VOID_COPY.confirmDescription}
                isDescriptionVisuallyHidden={false}
                cancelLabel={CONTRACT_VOID_COPY.cancel}
                approvalLabel={CONTRACT_VOID_COPY.confirm}
                approvalVariant="destructive"
                pendingLabel={CONTRACT_VOID_COPY.pending.replace(/[.…]+$/u, "")}
                isPending={voidMutation.isPending}
                onApprove={() => {
                    if (voidTargetId !== null && !voidMutation.isPending) {
                        voidMutation.mutate(voidTargetId);
                    }
                }}
            />
            {editTargetId !== null ? (
                <ContractReviewEditDialog
                    key={editTargetId}
                    data-component={`${dataComponentPrefix}-contracts-review-edit-dialog`}
                    documentId={editTargetId}
                    onClose={() => setEditTargetId(null)}
                    onDocumentChanged={invalidateAfterDocumentEdit}
                />
            ) : null}
        </div>
    );
}

function ClientMessageDetailSlide({
    isMessageDetailActive,
    selectedRecord,
    onBack,
    children,
    dataComponentPrefix,
    messageHistoryDataComponentPrefix,
    canRetry,
    retryBlock,
    canOpenOwnerAdmin,
    isRetrying,
    onRetry,
    retryPendingLabel,
}: {
    isMessageDetailActive: boolean;
    selectedRecord: MessageHistoryRecord | null;
    onBack: () => void;
    children: ReactNode;
    dataComponentPrefix: string;
    messageHistoryDataComponentPrefix: string;
    canRetry: boolean;
    retryBlock?: MessageHistoryRecord["resendBlock"];
    canOpenOwnerAdmin: boolean;
    isRetrying: boolean;
    onRetry: () => void;
    retryPendingLabel?: string;
}) {
    const shouldRenderMessageDetail = selectedRecord !== null;

    return (
        <div
            data-component={`${dataComponentPrefix}-message-slide`}
            data-active-panel={isMessageDetailActive ? "message" : "client"}
            className="h-full min-h-0 w-full min-w-0 max-w-full overflow-hidden"
        >
            <div
                data-component={`${dataComponentPrefix}-message-slide-track`}
                className={cn(
                    "flex h-full min-h-0 w-full min-w-0 max-w-full gap-[var(--compact-panel-gap,16px)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform motion-reduce:transition-none",
                )}
                style={{
                    transform: isMessageDetailActive
                        ? "translateX(calc(-100% - var(--compact-panel-gap, 16px)))"
                        : "translateX(0)",
                }}
            >
                <div
                    data-component={`${dataComponentPrefix}-message-slide-panel`}
                    data-panel="client"
                    aria-hidden={isMessageDetailActive}
                    className={cn("h-full min-h-0 w-full min-w-0 max-w-full shrink-0", isMessageDetailActive && "pointer-events-none")}
                >
                    {children}
                </div>
                <div
                    data-component={`${dataComponentPrefix}-message-slide-panel`}
                    data-panel="message"
                    aria-hidden={!isMessageDetailActive}
                    className={cn(
                        "h-full min-h-0 w-full min-w-0 max-w-full shrink-0",
                        !isMessageDetailActive && "pointer-events-none"
                    )}
                >
                    {shouldRenderMessageDetail ? (
                        <MessageHistoryDetailPanel
                            selectedRecord={selectedRecord}
                            canRetry={canRetry}
                            retryBlock={retryBlock}
                            canOpenOwnerAdmin={canOpenOwnerAdmin}
                            isRetrying={isRetrying}
                            onRetry={onRetry}
                            retryPendingLabel={retryPendingLabel}
                            backAction={{
                                label: "고객 상세로 돌아가기",
                                onClick: onBack,
                            }}
                            dataComponentPrefix={messageHistoryDataComponentPrefix}
                        />
                    ) : null}
                </div>
            </div>
        </div>
    );
}

/**
 * Stands in for the client while a requested client is not available. Hooks keep their order and
 * every query that takes the id stays disabled; nothing of it is ever rendered.
 */
const UNRESOLVED_CLIENT: Client = {
    id: 0, name: "", birthday: null, dueDate: null, birthDate: null,
    address: null, phone: null, primaryEmployee: null, secondaryEmployee: null,
    type: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
    startDate: null, endDate: null, careCenter: false, voucherClient: false,
    breastPump: false, serviceStatus: null, bookingConfirmedAt: null,
    eDocId: null, hasSigned: false, documentStatus: null,
};

const VALUE_SKELETON_WIDTHS = ["w-24", "w-20", "w-28", "w-32", "w-36", "w-24", "w-28"];

export interface ClientDetailPanelProps {
    /** The currently selected client to render detail for; null while `unresolved` describes the request. */
    client: Client | null;
    /**
     * A requested client that is pending, failed or unanswered. The same frame stays mounted — tabs
     * locked, values waiting — and fills in when `client` arrives. Requires `client` to be null.
     */
    unresolved?: ClientDetailUnresolved;
    /**
     * Opt in (dashboard) to a frame whose geometry does not depend on the values: fixed one-line rows,
     * a pinned service card and a reserved "예약 확정" slot. The default /clients panel never sets it.
     */
    stableGeometry?: boolean;
    tabRequest?: { clientId: number; tab: ClientDetailTabKey; nonce: number; caseId?: string } | null;
    /** Page-specific trailing action (e.g. edit/delete menu, or a link-only menu). */
    trailing: ReactNode;
    /** Stack basic information when embedded in a narrow detail pane. */
    basicInfoColumns?: 1 | 2;
    /** Mobile presentation for an embedded sliding detail pane. */
    layout?: "desktop" | "mobile";
    /** Patch only booking fields into the caller's locally held client snapshot. */
    onBookingConfirmed?: (client: Pick<Client, "id" | "bookingConfirmedAt" | "serviceStatus">) => void;
    /** When set, the empty contracts tab offers a button that runs this (same action as the menu's contract item). */
    onCreateContract?: () => void;
    /** Prefix applied to every `data-component` attribute rendered by this panel. */
    dataComponentPrefix?: string;
    /** Prefix forwarded to `MessageHistoryDetailPanel`'s own `dataComponentPrefix`. */
    messageHistoryDataComponentPrefix?: string;
    /** Forwarded to `DetailTabs`/`DetailTabPanels` for stable aria ids. */
    idPrefix?: string;
    /** Forwarded to `DetailTabs`'s `ariaLabel`. */
    tabsAriaLabel?: string;
    /** Forwarded to `DetailPanel`'s `compactBackLabel`. */
    compactBackLabel?: ReactNode;
    /** Forwarded to `DetailTabPanels`'s `className`. */
    tabPanelsClassName?: string;
    /** Forwarded to `DetailTabPanels`'s `trackClassName`. */
    tabPanelsTrackClassName?: string;
    /** Forwarded to `DetailTabPanels`'s `panelClassName`. */
    tabPanelsPanelClassName?: string;
}

function ClientDetailPanelBody({
    client: resolvedClient,
    unresolved,
    stableGeometry = false,
    tabRequest,
    trailing,
    layout = "desktop",
    basicInfoColumns = layout === "mobile" ? 1 : 2,
    onBookingConfirmed,
    onCreateContract,
    dataComponentPrefix = "desktop_clients-detail_panel",
    messageHistoryDataComponentPrefix = "desktop_clients-detail_panel_message-history",
    idPrefix,
    tabsAriaLabel,
    compactBackLabel,
    // flex-col + flex-1 give the track a resolved height, so an active panel's
    // min-h-full fills the scroll area (the empty contracts state centers in it).
    tabPanelsClassName = "flex min-h-full w-full min-w-0 max-w-full shrink-0 flex-col",
    tabPanelsTrackClassName = "min-h-full w-full min-w-0 max-w-full flex-1",
    tabPanelsPanelClassName = "w-full min-w-0 max-w-full [&[aria-hidden=false]]:min-h-full",
}: ClientDetailPanelProps) {
    const isResolved = resolvedClient !== null;
    const isPending = !isResolved && unresolved?.state === "pending";
    const selectedClient = resolvedClient ?? UNRESOLVED_CLIENT;
    const locale = useLocale();
    const queryClient = useQueryClient();
    const recordBranchId = useActiveBranchId();
    const { toast } = useToast();
    const confirmBooking = useConfirmBooking();
    const [confirmedBooking, setConfirmedBooking] = useState<Pick<Client, "id" | "bookingConfirmedAt" | "serviceStatus"> | null>(null);
    const client = useMemo(() => confirmedBooking && selectedClient.bookingConfirmedAt == null
        ? { ...selectedClient, bookingConfirmedAt: confirmedBooking.bookingConfirmedAt, serviceStatus: confirmedBooking.serviceStatus }
        : selectedClient, [selectedClient, confirmedBooking]);
    const { data: voucherYears = [] } = useVoucherYears();
    const resolvedVoucherYear = client.voucherIssuanceYear ?? resolveVoucherLookupYear({
        startDate: normalizeVoucherDate(client.startDate),
        endDate: normalizeVoucherDate(client.endDate),
        availableYears: voucherYears,
    });
    const voucherType = client?.voucherClient ? client.type || "" : "";
    const {
        data: voucherPriceInfos,
        isLoading: isVoucherPriceLoading,
        isError: isVoucherPriceError,
    } = useVoucherPriceInfos(voucherType, resolvedVoucherYear);
    const availableVoucherDurations = useMemo(() => {
        if (!voucherType || isVoucherPriceLoading || isVoucherPriceError) return [];
        return (voucherPriceInfos ?? []).map((info) => Number(info.duration));
    }, [voucherType, voucherPriceInfos, isVoucherPriceLoading, isVoucherPriceError]);
    const [isBookingConfirmationOpen, setIsBookingConfirmationOpen] = useState(false);
    const [isConfirmingBooking, setIsConfirmingBooking] = useState(false);
    const bookingConfirmationInFlightRef = useRef(false);
    const hasBookingDates = Boolean(client.startDate && client.endDate);
    const canConfirmBooking = isResolved && client.bookingConfirmedAt == null
        && (client.serviceStatus ?? "pre_booking") === "pre_booking";
    const bookingDatesHelpId = `${dataComponentPrefix}_header_confirm-booking_help`;

    const [activeDetailTab, setActiveDetailTab] = useState<ClientDetailTabKey>(tabRequest?.clientId === selectedClient.id ? tabRequest.tab : "basic");
    const [selectedMessageHistoryId, setSelectedMessageHistoryId] = useState<number | string | null>(null);
    const [isMessageHistoryDetailVisible, setIsMessageHistoryDetailVisible] = useState(false);
    const clearMessageHistorySelectionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clientBadges = useMemo(() => getClientBadges(client), [client]);
    const hasContractInfoMismatch = clientBadges.some(isContractInfoMismatchBadge);
    const clientPhoneKey = useMemo(
        () => normalizeKoreanPhoneLookupKey(client.phone ?? ""),
        [client.phone]
    );
    const clientId = client.id;

    // Read this client's history by client id from the server. The branch-wide
    // `/message-logs` window holds only the branch's newest rows, so filtering it
    // in the browser reported "no messages" for anyone whose records had aged out.
    const clientMessageHistoryQuery = useClientMessageHistory(client.id, {
        enabled: activeDetailTab === "messages",
        limit: CLIENT_MESSAGE_HISTORY_PAGE_SIZE,
        refetchInterval: 30_000,
        refetchOnWindowFocus: true,
    });

    const clientUpcomingMessageQuery = useClientUpcomingMessageTriggerJobs(client.id, {
        enabled: activeDetailTab === "messages",
        limit: CLIENT_UPCOMING_MESSAGE_LIMIT,
    });

    const [resetLinkSelection, setResetLinkSelection] = useState<ServiceRecordLinkResetSelection | null>(null);
    const [recordSelection, setRecordSelection] = useState<{ clientId: number; caseId: string; branchId: string | null } | undefined>(
        () => tabRequest?.caseId
            ? { clientId: tabRequest.clientId, caseId: tabRequest.caseId, branchId: recordBranchId }
            : undefined,
    );
    const selectedRecordCaseId = recordSelection?.clientId === clientId && recordSelection.branchId === recordBranchId
        ? recordSelection.caseId : undefined;
    const recordsActive = activeDetailTab === "service-records" && isBranchContextAligned(recordBranchId);
    const recordClientQuery = useClient(recordsActive && layout === "desktop" ? clientId : 0);
    const recordClient = recordClientQuery.data;
    const recordClientConfirmed = recordClientQuery.isBranchContextReady && recordClientQuery.isSuccess
        && !recordClientQuery.isFetching && !recordClientQuery.isPaused && !recordClientQuery.isPlaceholderData;
    const householdQuery = useClientServiceRecords(clientId, {
        enabled: recordsActive,
        branchId: recordBranchId,
        refreshOnFocus: true,
    });
    const selectedRecordQuery = useClientServiceRecords(clientId, {
        enabled: recordsActive && selectedRecordCaseId !== undefined,
        caseId: selectedRecordCaseId,
        branchId: recordBranchId,
    });
    const serviceRecordsQuery = selectedRecordCaseId ? selectedRecordQuery : householdQuery;
    const householdOverview = isBranchContextAligned(recordBranchId) && !householdQuery.isPlaceholderData
        ? householdQuery.data : undefined;
    const knownCaseList = householdOverview?.cases;
    // 예약 전 사례가 없으면 고객 정보에서 확정된 아기 수를 확인한다.
    const householdClient = recordClient?.fetalConfirmation == null ? client : recordClient;
    const confirmedBabyCount = householdClient.fetalConfirmation === "CONFIRMED"
        ? householdClient.babyCount ?? householdClient.babies?.length ?? 0
        : 0;
    const needsCustomerCount = knownCaseList?.length === 0 && layout === "desktop";
    const customerCountUnknown = needsCustomerCount
        && (recordClientQuery.isPending || recordClientQuery.isError || recordClientQuery.isPlaceholderData);
    const revisionHistoryKnown = recordsActive && knownCaseList !== undefined && !householdQuery.isError
        && (selectedRecordCaseId
            ? knownCaseList.some(({ caseId }) => caseId === selectedRecordCaseId)
            : knownCaseList.length <= 1 && confirmedBabyCount <= 1 && !customerCountUnknown
                && (knownCaseList[0]?.babyCount ?? 0) <= 1);
    const revisionHistoryEnabled = revisionHistoryKnown
        && (selectedRecordCaseId !== undefined || (!householdQuery.isFetching && !householdQuery.isPaused
            && (!needsCustomerCount || (!recordClientQuery.isFetching && !recordClientQuery.isPaused))));
    const revisionHistoryQuery = useClientServiceRecordRevisionHistory(clientId, {
        enabled: revisionHistoryEnabled,
        caseId: selectedRecordCaseId,
        branchId: recordBranchId,
    });
    const retryRevisionDocumentMutation = useRetryServiceRecordDocument();
    const knownServiceRecordCaseId = serviceRecordsQuery.data?.record?.id
        ?? (revisionHistoryKnown ? revisionHistoryQuery.data?.caseId : undefined);
    const selectRecordCase = (caseId: string) => setRecordSelection({ clientId, caseId, branchId: recordBranchId });
    const refreshRecords = async () => {
        if (!isBranchContextAligned(recordBranchId)) return;
        await Promise.all([
            householdQuery.refetch(),
            ...(selectedRecordCaseId ? [selectedRecordQuery.refetch()] : []),
        ]);
    };
    const refreshAfterReconciliation = async (adoptedCaseId?: string) => {
        if (!isBranchContextAligned(recordBranchId)) return;
        if (adoptedCaseId) selectRecordCase(adoptedCaseId);
        await Promise.all([
            refreshRecords(),
            ...(adoptedCaseId && adoptedCaseId !== selectedRecordCaseId ? [queryClient.invalidateQueries({
                queryKey: serviceRecordKeys.clientOverview(clientId, adoptedCaseId, recordBranchId),
                exact: true,
            })] : []),
            queryClient.invalidateQueries({ queryKey: clientKeys.detail(clientId, recordBranchId) }),
            queryClient.invalidateQueries({ queryKey: clientKeys.lists() }),
        ]);
    };
    const canReconcileNow = () => {
        if (!recordsActive || !isBranchContextAligned(recordBranchId) || !recordClientConfirmed) return false;
        // A refetch or subscription can change the cache before React renders the new controls.
        const household = queryClient.getQueryState(serviceRecordKeys.clientOverview(clientId, undefined, recordBranchId));
        const customer = queryClient.getQueryState(clientKeys.detail(clientId, recordBranchId));
        const selected = selectedRecordCaseId
            ? queryClient.getQueryState(serviceRecordKeys.clientOverview(clientId, selectedRecordCaseId, recordBranchId))
            : undefined;
        return household?.status === "success" && household.fetchStatus === "idle"
            && !household.isInvalidated && household.data === householdOverview
            && customer?.status === "success" && customer.fetchStatus === "idle"
            && !customer.isInvalidated && customer.data === recordClient
            && (!selected || (selected.status !== "error" && selected.fetchStatus !== "paused"
                && (selected.status === "pending" || (selected.fetchStatus === "idle" && !selected.isInvalidated
                    && selected.data === serviceRecordsQuery.data))));
    };

    useEffect(() => {
        if (!isResolved) return undefined;

        return subscribeServiceRecordRevisionSync((event) => {
            const known = knownCaseList?.some(({ caseId }) => caseId === event.caseId)
                || knownServiceRecordCaseId === event.caseId;
            if ((knownCaseList?.length || knownServiceRecordCaseId) && !known) return;
            void queryClient.invalidateQueries({ queryKey: serviceRecordKeys.clientOverview(clientId) });
            void queryClient.invalidateQueries({ queryKey: serviceRecordKeys.revisionHistory(clientId, event.caseId) });
            void queryClient.invalidateQueries({ queryKey: serviceRecordKeys.revisionHistory(clientId), exact: true });
            void queryClient.invalidateQueries({ queryKey: serviceRecordKeys.revisionHistory(clientId, undefined, recordBranchId), exact: true });
            void queryClient.invalidateQueries({ queryKey: clientKeys.all });
            void queryClient.invalidateQueries({ queryKey: clientKeys.detail(clientId) });
            void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.overviewAll() });
        });
    }, [clientId, isResolved, knownCaseList, knownServiceRecordCaseId, queryClient, recordBranchId]);

    useEffect(() => {
        if (!isResolved) return undefined;

        const refreshOnFocus = () => {
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            void queryClient.invalidateQueries({ queryKey: serviceRecordKeys.clientOverview(clientId) });
            void queryClient.invalidateQueries({ queryKey: serviceRecordKeys.revisionHistory(clientId) });
            void queryClient.invalidateQueries({ queryKey: clientKeys.all });
            void queryClient.invalidateQueries({ queryKey: clientKeys.detail(clientId) });
            void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.overviewAll() });
        };
        window.addEventListener("focus", refreshOnFocus);
        document.addEventListener("visibilitychange", refreshOnFocus);
        return () => {
            window.removeEventListener("focus", refreshOnFocus);
            document.removeEventListener("visibilitychange", refreshOnFocus);
        };
    }, [clientId, isResolved, queryClient]);

    const {
        data: clientContracts,
        isLoading: isClientContractsFetchingFirst,
        isPaused: isClientContractsPaused,
        isError: isClientContractsError,
        isSuccess: isClientContractsSuccess,
        dataUpdatedAt: clientContractsUpdatedAt,
        refetch: refetchClientContracts,
        isRefetching: isClientContractsRefetching,
    } = useQuery({
        queryKey: clientContractDocsQueryKey(clientId),
        // Show each document exactly as eformsign reports it. client.documentStatus is a
        // lossy summary of the same row and must never override it (it once turned an
        // unsigned, customer-opened contract into "검토 필요").
        queryFn: () => eformsignApi.getDocumentsByClientId(clientId),
        enabled: isResolved,
        staleTime: 0,
        refetchOnMount: "always",
        refetchOnReconnect: true,
        refetchOnWindowFocus: true,
    });

    const isClientContractsLoading = isQueryLoadPending({
        isLoading: isClientContractsFetchingFirst,
        isPaused: isClientContractsPaused,
        data: clientContracts,
    });

    const serviceRecordDocs = useMemo(
        () => (clientContracts ?? []).filter((doc) => doc.documentKind === "service_record_snapshot"
            && !doc.voidedAt && !HIDDEN_RECORD_DOCUMENT_STATUSES.has(doc.displayStatus ?? "")),
        [clientContracts],
    );
    const clientContractDocs = useMemo(
        () => (clientContracts ?? []).filter((doc) => doc.documentKind !== "service_record_snapshot"),
        [clientContracts],
    );

    // Contracts waiting for a person to confirm the link (phone matches, name or birthday differs).
    const {
        data: linkConfirmations,
        isError: isLinkConfirmationsError,
        refetch: refetchLinkConfirmations,
        isRefetching: isLinkConfirmationsRefetching,
    } = useQuery({
        queryKey: linkConfirmationsQueryKey(clientId),
        queryFn: () => eformsignApi.getLinkConfirmations(clientId),
        enabled: isResolved,
        staleTime: 0,
        refetchOnMount: "always",
        refetchOnReconnect: true,
        refetchOnWindowFocus: true,
    });
    const [linkConfirmEntry, setLinkConfirmEntry] = useState<EformsignLinkConfirmation | null>(null);

    useEffect(() => {
        if (!isClientContractsSuccess) {
            return;
        }

        void queryClient.invalidateQueries({ queryKey: clientKeys.all });
        void queryClient.invalidateQueries({ queryKey: clientKeys.detail(clientId) });
    }, [clientContractsUpdatedAt, clientId, isClientContractsSuccess, queryClient]);

    const clientMessageHistoryItems = clientMessageHistoryQuery.items;
    const clientMessageHistory = useMemo(
        () =>
            [...clientMessageHistoryItems]
                .sort((left, right) => getClientMessageHistoryTime(right) - getClientMessageHistoryTime(left)),
        [clientMessageHistoryItems]
    );

    const selectedClientMessageRecord = useMemo(
        () =>
            selectedMessageHistoryId === null
                ? null
                : clientMessageHistory.find((record) => record.id === selectedMessageHistoryId) ?? null,
        [clientMessageHistory, selectedMessageHistoryId]
    );

    const selectedClientMessageDetailRecord = useMemo<MessageHistoryRecord | null>(() => {
        if (!selectedClientMessageRecord || activeDetailTab !== "messages") {
            return null;
        }

        return normalizeMessageHistoryRecord(selectedClientMessageRecord, {
            recipientNameFallback: client.name,
            recipientListLabelFallback: client.name,
        });
    }, [activeDetailTab, client.name, selectedClientMessageRecord]);

    const authUserQuery = useGetAuthUser();
    const canManageMessages = canManageBranchFromAuthQuery(authUserQuery);
    const canOpenOwnerAdmin = authUserQuery.data?.role === "owner";
    const retryMessageMutation = useRetryMessageHistory(client.id);
    const resendMessageMutation = useResendMessageTriggerJob(client.id);
    const canResendMessage = canResendSetupJob(selectedClientMessageRecord, canManageMessages);
    const canRetryMessage = canRetryFailedHistory(selectedClientMessageDetailRecord, canManageMessages) || canResendMessage;
    const retryBlock = canResendMessage ? selectedClientMessageDetailRecord?.resendBlock : undefined;
    const handleRetryMessage = async () => {
        if (retryBlock || selectedClientMessageDetailRecord?.isRetryBlocked) return;
        if (!selectedClientMessageRecord || !canRetryMessage || retryMessageMutation.isPending || resendMessageMutation.isPending) return;
        if (canResendMessage && selectedClientMessageRecord.triggerJobId) {
            toast(await resendMessageTriggerJob(resendMessageMutation.mutateAsync, selectedClientMessageRecord.triggerJobId));
            return;
        }
        if (typeof selectedClientMessageRecord.id !== "number") return;
        toast(await retryMessageHistory(retryMessageMutation.mutateAsync, selectedClientMessageRecord.id));
    };

    useEffect(() => {
        return () => {
            if (clearMessageHistorySelectionTimeoutRef.current) {
                clearTimeout(clearMessageHistorySelectionTimeoutRef.current);
                clearMessageHistorySelectionTimeoutRef.current = null;
            }
        };
    }, []);

    const clearClientMessageHistoryDetail = useCallback(() => {
        if (clearMessageHistorySelectionTimeoutRef.current) {
            clearTimeout(clearMessageHistorySelectionTimeoutRef.current);
            clearMessageHistorySelectionTimeoutRef.current = null;
        }

        setIsMessageHistoryDetailVisible(false);
        setSelectedMessageHistoryId(null);
    }, []);

    const handleSelectClientMessageHistoryRecord = (record: MessageLogRecord) => {
        if (clearMessageHistorySelectionTimeoutRef.current) {
            clearTimeout(clearMessageHistorySelectionTimeoutRef.current);
            clearMessageHistorySelectionTimeoutRef.current = null;
        }

        setSelectedMessageHistoryId(record.id);
        setIsMessageHistoryDetailVisible(true);
    };

    const handleClientMessageHistoryDetailBack = () => {
        if (clearMessageHistorySelectionTimeoutRef.current) {
            clearTimeout(clearMessageHistorySelectionTimeoutRef.current);
        }

        setIsMessageHistoryDetailVisible(false);
        clearMessageHistorySelectionTimeoutRef.current = setTimeout(() => {
            setSelectedMessageHistoryId(null);
            clearMessageHistorySelectionTimeoutRef.current = null;
        }, CLIENT_MESSAGE_DETAIL_SLIDE_DURATION_MS);
    };

    const handleDetailTabChange = useCallback((nextTab: string) => {
        const nextDetailTab = CLIENT_DETAIL_TABS.find((tab) => tab.key === nextTab)?.key;

        if (!isResolved || !nextDetailTab) return;
        if (nextDetailTab === activeDetailTab) return;

        setActiveDetailTab(nextDetailTab);
        if (nextDetailTab !== "messages") {
            clearClientMessageHistoryDetail();
        }
    }, [activeDetailTab, clearClientMessageHistoryDetail, isResolved]);

    const appliedTabRequest = useRef<number | undefined>(undefined);
    useEffect(() => {
        if (!isResolved || !tabRequest || tabRequest.clientId !== selectedClient.id || appliedTabRequest.current === tabRequest.nonce) return;
        if (tabRequest.caseId && !recordBranchId) return;
        appliedTabRequest.current = tabRequest.nonce;
        setRecordSelection(tabRequest.caseId
            ? { clientId: tabRequest.clientId, caseId: tabRequest.caseId, branchId: recordBranchId }
            : undefined);
        handleDetailTabChange(tabRequest.tab);
    }, [tabRequest, isResolved, selectedClient.id, handleDetailTabChange, recordBranchId]);

    const handleConfirmBooking = async () => {
        if (bookingConfirmationInFlightRef.current || !canConfirmBooking || !hasBookingDates) return;
        bookingConfirmationInFlightRef.current = true;
        setIsConfirmingBooking(true);
        try {
            const response = await confirmBooking.mutateAsync(client.id);
            const booking = {
                id: client.id,
                bookingConfirmedAt: response.bookingConfirmedAt,
                serviceStatus: response.serviceStatus,
            };
            // 확정 응답은 직원·배지가 없는 엔티티이므로 예약 필드만 병합한다.
            setConfirmedBooking(booking);
            onBookingConfirmed?.(booking);
            void queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.overviewAll() });
            toast({ variant: "success", description: "예약을 확정했습니다." });
        } catch {
            toast({ variant: "destructive", description: "예약을 확정하지 못했습니다. 시작일·종료일과 고객 상태를 확인한 뒤 다시 시도해 주세요." });
        } finally {
            setIsBookingConfirmationOpen(false);
            setIsConfirmingBooking(false);
            bookingConfirmationInFlightRef.current = false;
        }
    };

    const confirmButton = canConfirmBooking ? (
        <>
            <Button
                data-component={`${dataComponentPrefix}_header_confirm-booking`}
                type="button"
                variant="positive"
                size="sm"
                className="min-w-[calc(132px*var(--glint-ui-scale,1))]"
                disabled={!hasBookingDates || isConfirmingBooking}
                title={!hasBookingDates ? "서비스 시작일과 종료일을 먼저 입력해 주세요." : undefined}
                aria-describedby={!hasBookingDates ? bookingDatesHelpId : undefined}
                onClick={() => setIsBookingConfirmationOpen(true)}
            >
                예약 확정
            </Button>
            {!hasBookingDates ? (
                <span data-component={`${dataComponentPrefix}_header_confirm-booking_help`} id={bookingDatesHelpId} className="sr-only">
                    서비스 시작일과 종료일을 먼저 입력해 주세요.
                </span>
            ) : null}
        </>
    ) : null;

    const headerNotice = !isResolved ? null : hasContractInfoMismatch
        ? getContractInfoMismatchNotice()
        : client.serviceRecordOverdue === true
            ? { tone: "warning" as const, icon: <TriangleAlert aria-hidden="true" />, content: SERVICE_RECORD_OVERDUE_NOTICE }
            : null;
    // The subtitle sits in its own row when it shares the line with a notice or the header is stable.
    const subtitleBase = `${dataComponentPrefix}_header_title-group${stableGeometry || headerNotice ? "_subtitle-row" : ""}_subtitle`;
    const originalDuration = sessionCutOriginal(client, "duration");
    const subtitle = originalDuration === null ? getClientDetailSubtitle(client) : (
        <>
            {getClientDisplayLabel(client.type || "일반")} ·{" "}
            <SessionCutValue
                data-component={`${subtitleBase}_session-cut`}
                original={`${originalDuration}일`}
                current={client.duration === null ? "-" : `${client.duration}일`}
            />
        </>
    );
    const serviceCardBase = `${dataComponentPrefix}_content_basic_grid_service-card`;
    const formatDuration = (duration: number) => client.voucherClient
        ? formatVoucherDurationLabel(duration, availableVoucherDurations)
        : `${duration}일`;
    const currentDuration = client.duration ? formatDuration(client.duration) : "-";
    const durationRowBase = `${serviceCardBase}_duration`;
    const priceRow = (field: "fullPrice" | "grant" | "actualPrice", row: string): { value: ReactNode; "data-component"?: string } => {
        const original = sessionCutOriginal(client, field);
        const current = formatPrice(client[field]);
        if (original === null) return { value: current };
        const rowBase = `${serviceCardBase}_${row}`;
        return {
            "data-component": rowBase,
            // Stacked values need a taller row; the stable frame keeps one line and scrolls instead.
            value: <SessionCutValue data-component={`${rowBase}_value_session-cut`} original={formatPrice(original)} current={current} stacked={!stableGeometry} />,
        };
    };

    const basicGridBase = `${dataComponentPrefix}_content_basic_grid`;
    // The dashboard's fixed-geometry two-column grid; it collapses to one column below `md`.
    const pinnedBasicGrid = stableGeometry && basicInfoColumns === 2;

    // One definition per row: pending waits on the value alone, so the label and the row itself
    // are the same element before and after the client arrives.
    const infoRow = (card: string, key: string, index: number, value: ReactNode, rowDataComponent?: string) => (
        <InfoRow
            key={key}
            label={t(locale, `clients.form.${key}`)}
            data-component={rowDataComponent}
            className={stableGeometry ? STABLE_INFO_ROW_CLASS_NAME : undefined}
            labelClassName={stableGeometry ? STABLE_INFO_LABEL_CLASS_NAME : undefined}
            labelStyle={stableGeometry ? stableInfoLabelStyle(t(locale, `clients.form.${key}`)) : undefined}
            labelScrollFocusable={stableGeometry && !isPending}
            labelScrollPending={stableGeometry && isPending}
            value={isPending ? (
                <span className={stableGeometry ? STABLE_INFO_PENDING_VALUE_CLASS_NAME : "flex w-full justify-end"}>
                    <Skeleton
                        data-component={`${basicGridBase}_${card}_${key}_value-skeleton`}
                        className={`h-[calc(16px*var(--glint-ui-scale,1))] bg-v3-dim-white ${key === "address" ? "w-3/4" : VALUE_SKELETON_WIDTHS[index % VALUE_SKELETON_WIDTHS.length]}`}
                    />
                </span>
            ) : stableGeometry ? (
                <ScrollFocusBox label={t(locale, `clients.form.${key}`)} className={STABLE_INFO_VALUE_CLASS_NAME}>
                    <span className={STABLE_INFO_VALUE_INNER_CLASS_NAME}>{value}</span>
                </ScrollFocusBox>
            ) : value}
        />
    );

    // A requested client that is failed or unanswered shows its answer in the body; pending shows the
    // frame itself, and a resolved client shows the tabs.
    const unresolvedContent = !isResolved && unresolved && unresolved.state !== "pending" ? (
        <ClientDetailUnresolvedContent unresolved={unresolved} dataComponentPrefix={`${dataComponentPrefix}_main_scroll-content`} />
    ) : null;

    const tabPanels = (
        <DetailTabPanels
            insetPanels
            activeTab={activeDetailTab}
            durationMs={layout === "mobile" ? 0 : undefined}
            dataComponent={`${dataComponentPrefix}_content`}
            panelDataComponent={`${dataComponentPrefix}_content_panel`}
            idPrefix={idPrefix}
            className={cn(tabPanelsClassName, layout === "mobile" && "flex flex-[1_0_auto] flex-col")}
            trackClassName={cn(tabPanelsTrackClassName, layout === "mobile" && "flex-auto")}
            panelClassName={cn(tabPanelsPanelClassName, layout === "mobile" && "flex flex-col [&[aria-hidden=false]]:self-stretch")}
            panels={[
                {
                    key: "basic",
                    children: (
                        <div data-component={basicGridBase} className={cn("grid gap-4", pinnedBasicGrid ? STABLE_BASIC_GRID_CLASS_NAME : basicInfoColumns === 1 ? "grid-cols-1" : "grid-cols-2")}>
                            <InfoCard data-component={`${basicGridBase}_client-card`} title="고객 정보" className={cn(stableGeometry && STABLE_INFO_CARD_TRACK_CLASS_NAME, pinnedBasicGrid ? STABLE_CLIENT_CARD_CLASS_NAME : basicInfoColumns === 2 && "col-start-1 row-start-1 row-end-3")}>
                                {infoRow("client-card", "name", 0, client.name)}
                                {infoRow("client-card", "birthday", 1, formatBirthdayYYMMDD(client.birthday ?? "") || "-")}
                                {infoRow("client-card", "due-date", 2, formatDate(client.dueDate))}
                                {infoRow("client-card", "birth-date", 3, formatDate(client.birthDate))}
                                {infoRow("client-card", "phone", 4, client.phone ? formatKoreanPhoneNumber(client.phone) : "-")}
                                {infoRow("client-card", "address", 5, client.address || "-")}
                            </InfoCard>

                            <InfoCard data-component={`${basicGridBase}_employee-card`} title="담당 관리사" className={cn(stableGeometry && STABLE_INFO_CARD_TRACK_CLASS_NAME, pinnedBasicGrid ? STABLE_EMPLOYEE_CARD_CLASS_NAME : basicInfoColumns === 2 && "col-start-1 row-start-3 row-end-5")}>
                                {infoRow("employee-card", "primary-employee", 0, client.primaryEmployee?.name ?? "-")}
                                {infoRow("employee-card", "primary-employee-phone", 1, client.primaryEmployee?.phone
                                    ? formatKoreanPhoneNumber(client.primaryEmployee.phone)
                                    : "-")}
                                {infoRow("employee-card", "secondary-employee", 2, client.secondaryEmployee?.name ?? "-")}
                                {infoRow("employee-card", "secondary-employee-phone", 3, client.secondaryEmployee?.phone
                                    ? formatKoreanPhoneNumber(client.secondaryEmployee.phone)
                                    : "-")}
                            </InfoCard>

                            <InfoCard
                                data-component={serviceCardBase}
                                title="서비스 정보"
                                className={cn(
                                    stableGeometry && STABLE_INFO_CARD_TRACK_CLASS_NAME,
                                    pinnedBasicGrid
                                        ? SERVICE_CARD_PINNED_CLASS_NAME
                                        : cn("content-start", basicInfoColumns === 2 && "col-start-2 row-start-1 row-end-5"),
                                )}
                                contentClassName={pinnedBasicGrid ? SERVICE_CARD_PINNED_BODY_CLASS_NAME : undefined}
                            >
                                {infoRow("service-card", "voucher-type", 0, client.type ? getClientDisplayLabel(client.type) : "-")}
                                {infoRow("service-card", "duration", 1, originalDuration === null ? currentDuration : (
                                    <SessionCutValue
                                        data-component={`${durationRowBase}_value_session-cut`}
                                        original={formatDuration(originalDuration)}
                                        current={currentDuration}
                                    />
                                ), originalDuration === null ? undefined : durationRowBase)}
                                {infoRow("service-card", "start-date", 2, formatDate(client.startDate))}
                                {infoRow("service-card", "end-date", 3, formatDate(client.endDate))}
                                {(["fullPrice", "grant", "actualPrice"] as const).map((field, index) => {
                                    const row = field === "fullPrice" ? "full-price" : field === "actualPrice" ? "actual-price" : "grant";
                                    const price = priceRow(field, row);
                                    return infoRow("service-card", row, 4 + index, price.value, price["data-component"]);
                                })}
                            </InfoCard>
                        </div>
                    ),
                },
                {
                    key: "contracts",
                    className: "flex flex-col",
                    children: (
                        <>
                            <ClientContractLinkConfirmations
                                entries={linkConfirmations ?? []}
                                hasData={linkConfirmations !== undefined}
                                isError={isLinkConfirmationsError}
                                onRetry={() => void refetchLinkConfirmations()}
                                isRetrying={isLinkConfirmationsRefetching}
                                onConfirm={setLinkConfirmEntry}
                                dataComponentPrefix={dataComponentPrefix}
                            />
                            <ClientContractsList
                                clientId={clientId}
                                clientName={client.name}
                                docs={clientContractDocs}
                                isLoading={isClientContractsLoading}
                                isError={isClientContractsError}
                                onRetry={() => void refetchClientContracts()}
                                isRetrying={isClientContractsRefetching}
                                dataComponentPrefix={dataComponentPrefix}
                                onCreateContract={onCreateContract}
                                hasPendingLinkConfirmations={(linkConfirmations?.length ?? 0) > 0}
                                isActive={activeDetailTab === "contracts"}
                            />
                            {linkConfirmEntry && linkConfirmEntry.client.id === clientId ? (
                                <ContractLinkConfirmDialog
                                    key={linkConfirmEntry.documentId}
                                    entry={linkConfirmEntry}
                                    clientId={clientId}
                                    dataComponentPrefix={dataComponentPrefix}
                                    onClose={() => setLinkConfirmEntry(null)}
                                />
                            ) : null}
                        </>
                    ),
                },
                {
                    key: "messages",
                    children: (
                        <div
                            data-component={`${dataComponentPrefix}_content_messages_sections`}
                            data-source-component="ClientDetailPanel"
                            className="w-full min-w-0 max-w-full space-y-4"
                        >
                            <div
                                data-component={`${dataComponentPrefix}_content_messages_zone-upcoming`}
                                data-slot="message-zone"
                                className="w-full min-w-0 max-w-full"
                            >
                                <div
                                    data-component={`${dataComponentPrefix}_content_messages_zone-upcoming_label`}
                                    data-slot="message-zone-label"
                                    className="flex items-center gap-2 px-1 pb-2 pt-1 text-[calc(11.2px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted"
                                >
                                    예정된 자동 메시지
                                </div>
                                <ClientUpcomingMessageList
                                    jobs={clientUpcomingMessageQuery.items}
                                    isLoading={isQueryLoadPending(clientUpcomingMessageQuery)}
                                    isError={clientUpcomingMessageQuery.isError}
                                    isFetchingNextPage={clientUpcomingMessageQuery.isFetchingNextPage}
                                    hasNextPage={Boolean(clientUpcomingMessageQuery.hasNextPage)}
                                    onLoadMore={() => void clientUpcomingMessageQuery.fetchNextPage()}
                                    onRetry={() => void (
                                        clientUpcomingMessageQuery.isFetchNextPageError
                                            ? clientUpcomingMessageQuery.fetchNextPage()
                                            : clientUpcomingMessageQuery.refetch()
                                    )}
                                    isRetrying={Boolean(clientUpcomingMessageQuery.isRefetching || clientUpcomingMessageQuery.isFetchingNextPage)}
                                    dataComponentPrefix={dataComponentPrefix}
                                />
                            </div>
                            <div
                                data-component={`${dataComponentPrefix}_content_messages_zone-past`}
                                data-slot="message-zone"
                                className="w-full min-w-0 max-w-full"
                            >
                                <div
                                    data-component={`${dataComponentPrefix}_content_messages_zone-past_label`}
                                    data-slot="message-zone-label"
                                    className="flex items-center gap-2 px-1 pb-2 pt-1 text-[calc(11.2px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted"
                                >
                                    발송 기록
                                </div>
                                <ClientMessageHistoryList
                                    records={clientMessageHistory}
                                    canLookupMessages={clientId !== null || clientPhoneKey.length > 0}
                                    isLoading={isQueryLoadPending(clientMessageHistoryQuery)}
                                    isError={clientMessageHistoryQuery.isError}
                                    isFetchingNextPage={clientMessageHistoryQuery.isFetchingNextPage}
                                    hasNextPage={Boolean(clientMessageHistoryQuery.hasNextPage)}
                                    onLoadMore={() => void clientMessageHistoryQuery.fetchNextPage()}
                                    onRetry={() => void (
                                        clientMessageHistoryQuery.isFetchNextPageError
                                            ? clientMessageHistoryQuery.fetchNextPage()
                                            : clientMessageHistoryQuery.refetch()
                                    )}
                                    isRetrying={Boolean(clientMessageHistoryQuery.isRefetching || clientMessageHistoryQuery.isFetchingNextPage)}
                                    clientName={client.name}
                                    selectedRecordId={selectedMessageHistoryId}
                                    onSelectRecord={handleSelectClientMessageHistoryRecord}
                                    dataComponentPrefix={dataComponentPrefix}
                                />
                            </div>
                        </div>
                    ),
                },
                {
                    key: "service-records",
                    children: (
                        <>
                            {serviceRecordDocs.length > 0 ? (
                                <div data-component={`${dataComponentPrefix}_service-records-documents`} className="mb-3 space-y-3">
                                    {serviceRecordDocs.map((doc) => (
                                        <ClientDocumentReviewCard
                                            key={doc.documentId}
                                            data-component={`${dataComponentPrefix}_service-records-documents_card`}
                                            kind="service-record"
                                            clientId={clientId}
                                            clientName={client.name}
                                            doc={doc}
                                            isActive={activeDetailTab === "service-records"}
                                        />
                                    ))}
                                </div>
                            ) : null}
                            <ClientServiceRecordsTab
                                data-component={`${dataComponentPrefix}_service-records`}
                                layout={layout}
                                key={JSON.stringify([recordBranchId, clientId, selectedRecordCaseId])}
                                overview={isBranchContextAligned(recordBranchId) ? serviceRecordsQuery.data : undefined}
                                householdOverview={householdOverview}
                                client={recordClient}
                                reconciliationConfirmed={recordsActive && recordClientConfirmed && householdQuery.isSuccess
                                    && !householdQuery.isFetching && !householdQuery.isPaused && !householdQuery.isPlaceholderData}
                                canReconcileNow={canReconcileNow}
                                onReconcileRefresh={refreshAfterReconciliation}
                                selectedCaseId={selectedRecordCaseId}
                                onResetServiceRecordLink={setResetLinkSelection}
                                onSelectCase={selectRecordCase}
                                clientId={clientId}
                                serviceDays={serviceDayPolicyOfClient(client)}
                                isLoading={isQueryLoadPending(serviceRecordsQuery)}
                                isError={serviceRecordsQuery.isError}
                                isRefreshing={
                                    serviceRecordsQuery.isFetching
                                    && !isQueryLoadPending(serviceRecordsQuery)
                                }
                                isTextRefreshing={serviceRecordsQuery.isRefetching}
                                onRefresh={() => void refreshRecords()}
                                revisionHistory={revisionHistoryKnown ? revisionHistoryQuery.data : undefined}
                                isRevisionHistoryLoading={isQueryLoadPending(serviceRecordsQuery)
                                    || (revisionHistoryEnabled && isQueryLoadPending(revisionHistoryQuery))}
                                isRevisionHistoryError={revisionHistoryKnown && revisionHistoryQuery.isError}
                                revisionHistoryErrorStatus={getErrorResponseStatus(revisionHistoryQuery.error)}
                                isRevisionHistoryRefreshing={revisionHistoryEnabled && revisionHistoryQuery.isFetching && !isQueryLoadPending(revisionHistoryQuery)}
                                onRefreshRevisionHistory={revisionHistoryEnabled ? () => void revisionHistoryQuery.refetch() : undefined}
                                onRetryRevisionDocument={(revisionId, documentStateId, expectedGeneration) =>
                                    retryRevisionDocumentMutation.mutateAsync({
                                        revisionId,
                                        documentStateId,
                                        expectedGeneration,
                                    }).then(() => undefined)}
                                retryingDocumentKey={retryRevisionDocumentMutation.isPending
                                    ? `${retryRevisionDocumentMutation.variables?.revisionId ?? ""}:${retryRevisionDocumentMutation.variables?.documentStateId ?? ""}`
                                    : null}
                            />
                        </>
                    ),
                },
            ].filter((panel) => isResolved || panel.key === "basic")}
        />
    );

    return (
        <ClientMessageDetailSlide
            isMessageDetailActive={isMessageHistoryDetailVisible && selectedClientMessageDetailRecord !== null}
            selectedRecord={selectedClientMessageDetailRecord}
            onBack={handleClientMessageHistoryDetailBack}
            dataComponentPrefix={dataComponentPrefix}
            messageHistoryDataComponentPrefix={messageHistoryDataComponentPrefix}
            canRetry={canRetryMessage}
            retryBlock={retryBlock}
            canOpenOwnerAdmin={canOpenOwnerAdmin}
            isRetrying={retryMessageMutation.isPending || resendMessageMutation.isPending}
            onRetry={() => void handleRetryMessage()}
            retryPendingLabel={canResendMessage ? MESSAGE_JOB_RESEND_COPY.pending : undefined}
        >
            <DetailPanel
                data-component={dataComponentPrefix}
                sourceComponent={SOURCE_COMPONENT}
                compactBackLabel={compactBackLabel}
                isLoading={isPending}
                loadingContent={tabPanels}
                avatar={
                    <div
                        data-component={`${dataComponentPrefix}_header_avatar`}
                        data-slot={isPending ? "skeleton" : undefined}
                        className={cn(
                            "w-16 h-16 rounded-[20px] flex items-center justify-center shrink-0",
                            isResolved
                                ? cn("shadow-lg", getClientBadgeAvatarClassName(getClientAvatarBadge(clientBadges)))
                                : "bg-v3-dim-white text-v3-text-muted",
                            isPending && "skeleton-base animate-pulse",
                        )}
                    >
                        {isPending ? null : <Users className="w-7 h-7 shrink-0 transition-colors text-current" aria-hidden="true" />}
                    </div>
                }
                title={isResolved ? client.name : "고객 정보"}
                badges={isPending ? (
                    <Skeleton
                        data-component={`${dataComponentPrefix}_header_status-skeleton`}
                        className="h-[calc(24px*var(--glint-ui-scale,1))] w-[calc(64px*var(--glint-ui-scale,1))] rounded-full bg-v3-dim-white"
                    />
                ) : !isResolved ? undefined : (
                    <>
                        {clientBadges
                            .filter((badge) => badge.key !== "breast_pump")
                            .map((badge) => (
                                isContractInfoMismatchBadge(badge) ? (
                                    <ContractInfoMismatchPill key={badge.key} label={badge.label || undefined} />
                                ) : (
                                    <StatusBadge
                                        key={badge.key}
                                        status={badge.status}
                                        label={badge.label ? getClientDisplayLabel(badge.label) : undefined}
                                    />
                                )
                            ))}
                    </>
                )}
                badgesRight={isResolved ? (
                    <>
                        {clientBadges
                            .filter((badge) => badge.key === "breast_pump")
                            .map((badge) => (
                                <StatusBadge
                                    key={badge.key}
                                    status={badge.status}
                                    label={badge.label ? getClientDisplayLabel(badge.label) : undefined}
                                />
                            ))}
                    </>
                ) : undefined}
                subtitle={isPending ? (
                    // The subtitle renders inside a <p>, so the placeholder is a span carrying the Skeleton look.
                    <span
                        data-component={`${subtitleBase}_skeleton`}
                        data-slot="skeleton"
                        aria-hidden="true"
                        className={cn(
                            "skeleton-base block h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(160px*var(--glint-ui-scale,1))] max-w-full animate-pulse rounded-md bg-v3-dim-white",
                            // Centered in the stable 21px subtitle line the loaded text fills.
                            stableGeometry && "my-[calc(3.5px*var(--glint-ui-scale,1))]",
                        )}
                    />
                ) : isResolved ? subtitle : undefined}
                headerNotice={headerNotice}
                stableHeaderLines={stableGeometry}
                trailing={stableGeometry
                    // The booking action keeps its width whether or not this client can confirm.
                    ? (
                        <>
                            <span data-component={`${dataComponentPrefix}_header_confirm-booking_slot`} className={BOOKING_ACTION_SLOT_CLASS_NAME}>
                                {confirmButton}
                            </span>
                            {trailing}
                        </>
                    )
                    : confirmButton || trailing ? <>{confirmButton}{trailing}</> : undefined}
                tabs={
                    <DetailTabs
                        tabs={stableGeometry
                            ? CLIENT_DETAIL_TABS.map((tab) => ({ ...tab, style: stableTabStyle(tab.label) }))
                            : [...CLIENT_DETAIL_TABS]}
                        buttonClassName={stableGeometry ? STABLE_TAB_BUTTON_CLASS_NAME : undefined}
                        className={stableGeometry ? STABLE_TABLIST_CLASS_NAME : undefined}
                        activeTab={activeDetailTab}
                        // Locked until the client itself is known.
                        isLoading={!isResolved}
                        onTabChange={handleDetailTabChange}
                        ariaLabel={tabsAriaLabel}
                        idPrefix={idPrefix}
                    />
                }
            >
                {unresolvedContent ?? tabPanels}
            </DetailPanel>
            <ServiceRecordLinkResetDialog
                target={resetLinkSelection ? { clientId: client.id, ...resetLinkSelection } : null}
                onClose={() => setResetLinkSelection(null)}
                dataComponent={`${dataComponentPrefix}_reset-service-record-link`}
            />
            <TwoButtonModal
                data-component={`${dataComponentPrefix}_confirm-booking-modal`}
                open={isBookingConfirmationOpen}
                onOpenChange={setIsBookingConfirmationOpen}
                title="예약을 확정할까요?"
                description="확정하면 서비스 일정에 따라 상태가 대기·진행·완료로 바뀌고, 제공기록지와 안내 문자가 일정대로 준비됩니다. 확정은 되돌릴 수 없습니다."
                isDescriptionVisuallyHidden={false}
                size="detail"
                cancelLabel="취소"
                approvalLabel="예약 확정"
                pendingLabel="확정 중"
                isPending={isConfirmingBooking || confirmBooking.isPending}
                onApprove={() => void handleConfirmBooking()}
            />
        </ClientMessageDetailSlide>
    );
}

function normalizeVoucherDate(value: string | null | undefined): string {
    const date = value ?? "";
    if (isRealIsoDate(date)) return date;

    // Validate the original calendar date before parsing can normalize a rollover.
    const isIsoTimestamp = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/.test(date)
        && isRealIsoDate(date.slice(0, 10));
    const parsedDate = isIsoTimestamp ? new Date(date) : null;
    return parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toISOString().slice(0, 10) : "";
}

/**
 * Unified client detail panel shared by /clients and /dashboard.
 *
 * Keyed by `client.id` so that switching the selected client always resets
 * internal tab/message-selection state, matching the previous per-page
 * remount-on-select behavior.
 */
export function ClientDetailPanel(props: ClientDetailPanelProps) {
    // A requested client keeps one body (and its DOM) from pending to resolved: both share this key.
    const bodyKey = props.client?.id ?? props.unresolved?.clientId;
    if (props.layout !== "mobile") return <ClientDetailPanelBody key={bodyKey} {...props} />;
    return <div
        data-component={`${props.dataComponentPrefix ?? "desktop_clients-detail_panel"}_presentation`}
        data-slot="client-detail-presentation"
        data-layout={props.layout ?? "desktop"}
        className="flex h-full min-h-0 w-full min-w-0 max-w-full flex-1 flex-col"
    ><ClientDetailPanelBody key={bodyKey} {...props} /></div>;
}
