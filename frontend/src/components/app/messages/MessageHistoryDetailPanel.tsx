"use client";

import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  AlertCircle,
  CalendarClock,
  CalendarRange,
  CheckCircle2,
  Clock3,
  History,
  MessageCircle,
  RotateCcw,
  UserPlus,
  Users,
} from "lucide-react";
import {
  MESSAGE_HISTORY_STATUS_LABELS,
  MESSAGE_RESENT_LABEL,
  getMessageHistoryDetailStatusLabel,
  MESSAGE_LOG_STATUS_BADGE_VARIANT,
  MESSAGE_RECIPIENT_LABELS,
  type MessageResendBlock,
  getMessageResendBlockCard,
  MESSAGE_SETUP_REASON_LABEL,
  formatMessageDateTimeCompact,
  formatMessageFailureReason,
  getMessageHistoryTimestamp as getSharedMessageHistoryTimestamp,
  getMessageTemplateLabel,
  normalizeMessageHistoryPresentation,
} from "@babyjamjam/shared";

import type {
  MessageLogRecord as ApiMessageLogRecord,
  TriggerEventType,
  TriggerRecipientType,
} from "@/features/message-triggers/types";
import { StatusBadge } from "@/components/app/ui/status-badge";
import { DetailPanel, InfoCard, InfoRow, ListEmptyState } from "@/components/app/v3";
import { Button } from "@/components/ui/button";
import { HoverCard } from "@/components/ui/hover-card";
import { matchesSearchQuery } from "@/lib/search/korean-search";
import { cn } from "@/lib/utils";

export type MessageHistoryStatus = "sent" | "failed" | "pending" | "canceled" | "needs_setup";
// 추가 정보 필요 rows appear under 전체 only; they get no filter tab of their own yet.
export type MessageHistoryFilter = "all" | Exclude<MessageHistoryStatus, "needs_setup">;

export interface MessageHistoryRecord {
  id: number | string;
  title: string;
  templateLabel: string;
  recipientName: string;
  recipientPhone: string;
  recipientListLabel: string;
  channelLabel: string;
  sentAt: string;
  status: MessageHistoryStatus;
  isResent?: boolean;
  isRetryBlocked?: boolean;
  detailStatusLabel?: string;
  messagePreview: string;
  failureReason?: string;
  cancelReason?: string;
  setupReason?: string;
  // Only for needs_setup rows the server would refuse to resend: which SMS
  // automation switch is off, so the 재발송 button can explain itself up front.
  resendBlock?: MessageResendBlock;
  // Id of the trigger job behind this row. A job row (`provider === "message_job"`)
  // carries it as its identity; a log row may also carry one.
  triggerJobId: string | null;
  isTriggerJobRow: boolean;
  recipientType: TriggerRecipientType | null;
  icon: LucideIcon;
}

interface NormalizeMessageHistoryRecordOptions {
  recipientNameFallback?: string | null;
  recipientListLabelFallback?: string | null;
}

interface MessageHistoryDetailPanelProps {
  selectedRecord: MessageHistoryRecord | null;
  canRetry?: boolean;
  isRetrying?: boolean;
  onRetry?: () => void;
  retryPendingLabel?: string;
  // When set, the retry button is disabled and a hover card says why and where to turn it back on.
  retryBlock?: MessageResendBlock;
  /** Whether the viewer is an owner, who alone can open the accounts screen the card may link to. */
  canOpenOwnerAdmin?: boolean;
  backAction?: {
    label: ReactNode;
    onClick: () => void;
  };
  emptyMessage?: string;
  emptyIcon?: LucideIcon;
  dataComponentPrefix: string;
}

// tone (hand-rolled Tailwind palette classes) intentionally dropped in favor of
// StatusBadge + the shared MESSAGE_LOG_STATUS_BADGE_VARIANT map below, which both
// apps' StatusBadge already wires to the shared --status-* design tokens.
export const MESSAGE_HISTORY_STATUS_META: Record<
  MessageHistoryStatus,
  { label: string; icon: LucideIcon; avatarClass: string }
> = {
  sent: {
    label: MESSAGE_HISTORY_STATUS_LABELS.sent,
    icon: CheckCircle2,
    avatarClass: "border border-[hsl(137,34%,84%)] bg-[hsl(137,60%,94%)] text-v3-green",
  },
  failed: {
    label: MESSAGE_HISTORY_STATUS_LABELS.failed,
    icon: AlertCircle,
    avatarClass: "border border-[hsla(355,36%,45%,0.20)] bg-[hsl(355,40%,94%)] text-[hsl(355,36%,45%)]",
  },
  pending: {
    label: MESSAGE_HISTORY_STATUS_LABELS.pending,
    icon: Clock3,
    avatarClass: "border border-[hsla(38,92%,35%,0.18)] bg-[hsl(47,100%,92%)] text-[hsl(38,92%,35%)]",
  },
  canceled: {
    label: MESSAGE_HISTORY_STATUS_LABELS.canceled,
    icon: AlertCircle,
    avatarClass: "border border-slate-200 bg-slate-100 text-slate-600",
  },
  needs_setup: {
    label: MESSAGE_HISTORY_STATUS_LABELS.needs_setup,
    icon: Clock3,
    avatarClass: "border border-[hsla(38,92%,35%,0.18)] bg-[hsl(47,100%,92%)] text-[hsl(38,92%,35%)]",
  },
};

export const MESSAGE_HISTORY_FILTER_META: Record<
  MessageHistoryFilter,
  {
    label: string;
    icon: LucideIcon;
    badgeTone: string;
    activeClassName: string;
    indicatorClassName: string;
  }
> = {
  all: {
    label: "전체",
    icon: History,
    badgeTone: "bg-v3-primary-light text-v3-primary",
    activeClassName: "text-v3-primary",
    indicatorClassName: "bg-v3-primary",
  },
  sent: {
    label: MESSAGE_HISTORY_STATUS_LABELS.sent,
    icon: CheckCircle2,
    badgeTone: "bg-emerald-50 text-emerald-600",
    activeClassName: "text-emerald-600",
    indicatorClassName: "bg-emerald-500",
  },
  pending: {
    label: MESSAGE_HISTORY_STATUS_LABELS.pending,
    icon: Clock3,
    badgeTone: "bg-amber-50 text-amber-600",
    activeClassName: "text-amber-600",
    indicatorClassName: "bg-amber-500",
  },
  failed: {
    label: MESSAGE_HISTORY_STATUS_LABELS.failed,
    icon: AlertCircle,
    badgeTone: "bg-red-50 text-red-600",
    activeClassName: "text-red-600",
    indicatorClassName: "bg-red-500",
  },
  canceled: {
    label: MESSAGE_HISTORY_STATUS_LABELS.canceled,
    icon: AlertCircle,
    badgeTone: "bg-slate-100 text-slate-600",
    activeClassName: "text-slate-600",
    indicatorClassName: "bg-slate-500",
  },
};

export const MESSAGE_HISTORY_TABS: {
  value: MessageHistoryFilter;
  label: string;
  activeClassName: string;
  indicatorClassName: string;
}[] = (
  ["all", "sent", "pending", "failed", "canceled"] as const
).map((value) => {
  const meta = MESSAGE_HISTORY_FILTER_META[value];

  return {
    value,
    label: meta.label,
    activeClassName: meta.activeClassName,
    indicatorClassName: meta.indicatorClassName,
  };
});

const HISTORY_EVENT_ICON_BY_TYPE: Record<TriggerEventType, LucideIcon> = {
  CLIENT_CREATED: UserPlus,
  SERVICE_START: CalendarClock,
  SERVICE_END: CalendarRange,
  EMPLOYEE_ASSIGNED: Users,
};

export function getMessageHistoryEmptyStateCopy(filter: MessageHistoryFilter, hasSearchQuery: boolean) {
  const copyByFilter: Record<MessageHistoryFilter, { title: string; description: string }> = {
    all: {
      title: "발송 기록이 없습니다.",
      description: hasSearchQuery
        ? "검색어를 바꾸거나 필터를 초기화해 주세요."
        : "아직 확인할 발송 기록이 없습니다.",
    },
    sent: {
      title: "성공 발송 기록이 없습니다.",
      description: hasSearchQuery
        ? "검색어를 바꾸거나 다른 탭을 선택해 주세요."
        : "정상 발송된 메시지가 아직 없습니다.",
    },
    pending: {
      title: "재시도 대기 기록이 없습니다.",
      description: hasSearchQuery
        ? "검색어를 바꾸거나 다른 탭을 선택해 주세요."
        : "실패 후 재시도 대기 중인 메시지가 없어요.",
    },
    failed: {
      title: "실패 발송 기록이 없어요.",
      description: hasSearchQuery
        ? "검색어를 바꾸거나 다른 탭을 선택해 주세요."
        : "발송 실패로 남아 있는 메시지가 없어요.",
    },
    canceled: {
      title: "취소된 발송 기록이 없습니다.",
      description: hasSearchQuery
        ? "검색어를 바꾸거나 다른 탭을 선택해 주세요."
        : "취소된 메시지가 아직 없습니다.",
    },
  };

  return copyByFilter[filter];
}

export const getMessageHistoryTemplateLabel = getMessageTemplateLabel;
export const getMessageHistoryTimestamp = getSharedMessageHistoryTimestamp;
export const formatMessageHistoryDate = formatMessageDateTimeCompact;
export const formatMessageHistoryFailureReason = formatMessageFailureReason;

export function normalizeMessageHistoryRecord(
  record: ApiMessageLogRecord,
  options: NormalizeMessageHistoryRecordOptions = {}
): MessageHistoryRecord {
  const normalized = normalizeMessageHistoryPresentation(record, options);
  // normalizeMessageHistoryPresentation (shared) only ever derives failureReason
  // for status "failed" — it has no equivalent for "canceled". The cancel reason
  // rides the same raw errorMessage field (see backend
  // MessageTriggerService.listHistory's terminalJobRecords, which stuffs
  // job.cancelReason into errorMessage for a canceled row with no log entry), so
  // it's derived here the same way failureReason already is.
  const cancelReason = record.status === "canceled"
    ? formatMessageHistoryFailureReason(record.errorMessage) || undefined
    : undefined;

  return {
    ...normalized,
    detailStatusLabel: normalized.isResent ? MESSAGE_RESENT_LABEL : getMessageHistoryDetailStatusLabel(record),
    cancelReason,
    triggerJobId: record.triggerJobId ?? null,
    isTriggerJobRow: record.provider === "message_job",
    recipientType: record.recipientType,
    icon: record.eventType ? HISTORY_EVENT_ICON_BY_TYPE[record.eventType] : MessageCircle,
  };
}

// Shared with the upcoming-zone matcher in the desktop messages page
// (matchesScheduledJobQuery): collapses PRIMARY_EMPLOYEE/SECONDARY_EMPLOYEE
// down to "제공인력" so a "제공인력"/"고객" search matches the same way in both zones.
// Exported so both matchers reuse one mapping instead of drifting into two.
export function getScheduledRecipientBadge(recipientType: TriggerRecipientType) {
  return recipientType === "CLIENT" ? MESSAGE_RECIPIENT_LABELS.CLIENT : "제공인력";
}

export function matchesMessageHistoryQuery(record: MessageHistoryRecord, query: string) {
  return matchesSearchQuery(query, [
    record.title,
    record.recipientName,
    record.recipientPhone,
    record.templateLabel,
    record.channelLabel,
    record.messagePreview,
    record.failureReason ?? "",
    record.recipientType ? getScheduledRecipientBadge(record.recipientType) : "",
    MESSAGE_HISTORY_STATUS_META[record.status].label,
  ]);
}

export function MessageHistoryDetailPanel({
  selectedRecord,
  canRetry = false,
  isRetrying = false,
  onRetry,
  retryPendingLabel = "재시도 중",
  retryBlock,
  canOpenOwnerAdmin = false,
  backAction,
  emptyMessage = "발송 기록을 선택하면 상세 정보가 표시됩니다.",
  emptyIcon = Users,
  dataComponentPrefix,
}: MessageHistoryDetailPanelProps) {
  const showRetry = !!selectedRecord && canRetry && !!onRetry;
  const displayFailureReason = formatMessageHistoryFailureReason(selectedRecord?.failureReason);
  const displayCancelReason = selectedRecord?.cancelReason;
  const displaySetupReason = selectedRecord?.status === "needs_setup" ? selectedRecord.setupReason : undefined;
  const retryBlockCard = retryBlock ? getMessageResendBlockCard(retryBlock, "desktop", { canOpenOwnerAdmin }) : null;
  const retryButton = (
    <Button
      data-component={`${dataComponentPrefix}_detail-retry`}
      type="button"
      size="sm"
      variant="outline"
      onClick={selectedRecord?.isRetryBlocked ? undefined : onRetry}
      loading={isRetrying}
      loadingLabel={retryPendingLabel}
      disabled={isRetrying || !!retryBlock || !!selectedRecord?.isRetryBlocked}
      className="rounded-full"
    >
      <RotateCcw className="h-3.5 w-3.5" />
      재발송
    </Button>
  );

  return (
    <DetailPanel data-component="desktop_messages_sections_split-layout_detail-panel"
      backAction={backAction}
      overlay={
        !selectedRecord ? (
          <ListEmptyState
            icon={emptyIcon}
            message={emptyMessage}
            className="flex-none min-h-0"
          />
        ) : null
      }
      avatar={
        <div
          data-component={`${dataComponentPrefix}_detail-avatar`}
          className={cn(
            "flex h-12 w-12 shrink-0 items-center justify-center rounded-[calc(16px*var(--glint-ui-scale,1))]",
            selectedRecord ? MESSAGE_HISTORY_STATUS_META[selectedRecord.isResent ? "sent" : selectedRecord.status].avatarClass : "bg-v3-primary-light text-v3-primary"
          )}
        >
          {selectedRecord?.isResent ? <CheckCircle2 className="h-5 w-5" /> : <History className="h-5 w-5" />}
        </div>
      }
      title={selectedRecord?.title ?? "발송 상세"}
      subtitle={
        selectedRecord
          ? `${selectedRecord.channelLabel} · ${formatMessageHistoryDate(selectedRecord.sentAt)}`
          : "왼쪽 목록에서 발송 기록을 선택해 주세요."
      }
      badges={
        selectedRecord ? (
          <StatusBadge
            data-component={`${dataComponentPrefix}_detail-status`}
            variant={MESSAGE_LOG_STATUS_BADGE_VARIANT[selectedRecord.isResent ? "sent" : selectedRecord.status]}
            size="sm"
          >
            {selectedRecord.isResent ? MESSAGE_RESENT_LABEL : selectedRecord.detailStatusLabel ?? MESSAGE_HISTORY_STATUS_META[selectedRecord.status].label}
          </StatusBadge>
        ) : null
      }
      trailing={
        showRetry ? (
          retryBlockCard ? (
            <HoverCard
              data-component={`${dataComponentPrefix}_detail-retry_blocked-hover-card`}
              triggerClassName="rounded-full"
              tone="warning"
              title={retryBlockCard.title}
              description={
                <>
                  {retryBlockCard.emphasis ? <b>{retryBlockCard.emphasis}</b> : null}
                  {retryBlockCard.emphasis ? " " : null}
                  {retryBlockCard.description}
                </>
              }
              action={retryBlockCard.action ?? undefined}
            >
              {retryButton}
            </HoverCard>
          ) : (
            retryButton
          )
        ) : null
      }
    >
      {!selectedRecord ? null : (
        <div data-component={`${dataComponentPrefix}_detail-content`} className="space-y-4">
          <InfoCard title="발송 정보" data-component={`${dataComponentPrefix}_detail-content_info-card`}>
            <InfoRow
              data-component={`${dataComponentPrefix}_detail-content_info-card_recipient`}
              label="수신자"
              value={selectedRecord.recipientName}
            />
            <InfoRow
              data-component={`${dataComponentPrefix}_detail-content_info-card_phone`}
              label="연락처"
              value={selectedRecord.recipientPhone}
            />
            <InfoRow
              data-component={`${dataComponentPrefix}_detail-content_info-card_template`}
              label="템플릿"
              value={selectedRecord.templateLabel}
            />
            <InfoRow
              data-component={`${dataComponentPrefix}_detail-content_info-card_channel`}
              label="채널"
              value={selectedRecord.channelLabel}
            />
            {displayFailureReason ? (
              <InfoRow
                data-component={`${dataComponentPrefix}_detail-content_info-card_error`}
                label="실패 사유"
                value={<span className="text-red-700">{displayFailureReason}</span>}
              />
            ) : null}
            {displayCancelReason ? (
              <InfoRow
                data-component={`${dataComponentPrefix}_detail-content_info-card_cancel-reason`}
                label="취소 사유"
                value={<span className="text-slate-600">{displayCancelReason}</span>}
              />
            ) : null}
            {displaySetupReason ? (
              <InfoRow
                data-component={`${dataComponentPrefix}_detail-content_info-card_setup-reason`}
                label={MESSAGE_SETUP_REASON_LABEL}
                value={<span className="text-amber-700">{displaySetupReason}</span>}
              />
            ) : null}
          </InfoCard>

          <div
            data-component={`${dataComponentPrefix}_detail-content_preview-card`}
            className="rounded-[calc(18px*var(--glint-ui-scale,1))] bg-v3-dim-white p-4"
          >
            <p className="text-[calc(0.75rem*var(--glint-ui-text-scale,1))] font-semibold text-v3-text-muted">메시지 내용</p>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-v3-dark">{selectedRecord.messagePreview}</p>
          </div>
        </div>
      )}
    </DetailPanel>
  );
}
