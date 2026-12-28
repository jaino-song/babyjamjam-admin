"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_MESSAGE_TRIGGER_RETRY_ON_FAILURE,
  DEFAULT_MESSAGE_TRIGGER_TARGET_CLIENT_STATUS,
  MESSAGE_TRIGGER_TARGET_CLIENT_STATUSES,
  MESSAGE_TRIGGER_TARGET_CLIENT_STATUS_LABELS,
  SERVICE_RECORD_LINK_RULE_ID,
  type MessageTriggerTargetClientStatus,
} from "@babyjamjam/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BellRing,
  CalendarClock,
  CalendarRange,
  Plus,
  UserPlus,
  Users,
} from "lucide-react";
import {
  SplitLayout,
  ListPanel,
  DetailPanel,
  AnimatedSlotList,
  AnimatedSlotListItemContent,
  HeaderActionButton,
  ListEmptyState,
  SteppedWizardPanelContent,
  DetailTabs,
  DetailTabPanels,
  InfoCard,
  InfoRow,
  type SplitLayoutMode,
} from "@/components/app/v3";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { TRIGGER_RULE_PANEL_CHROME } from "./MessagesSectionChrome";
import { useActiveBranchId, isBranchContextAligned } from "@/features/system-templates/branch-context";
import { FormSection } from "@/components/app/ui/form-section";
import { messagePolicyApi } from "@/services/settings";
import type { CreateMessageTriggerRuleGroupDto, MessageTriggerRecipientMode, MessageTriggerRuleGroupPreviewResponse, MessageTriggerRuleGroupView } from "@babyjamjam/shared/types/message";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { PendingValueSlot } from "@/components/app/messages/PendingValueSlot";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { TitleSelectMolecule } from "@/components/ui/title-select-molecule";
import { TitleTextInputMolecule } from "@/components/ui/title-text-input-molecule";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import {
  settingsApi,
  type ClientRegistrationPolicy,
  type ClientRegistrationPolicyPatch,
  type MessageAutomationPoliciesResponse,
} from "@/services/api";
import { useToast } from "@/hooks/use-toast";
import {
  useMessageTriggerRuleGroups,
  useMessageTriggerGroupMutations,
  useMessageTriggerTemplates,
  useCreateMessageTriggerRule,
  useUpdateMessageTriggerRule,
  useUpdateMessageTriggerRuleBranchActivation,
  useActivateMessageTriggerRuleWithParent,
  useDeleteMessageTriggerRule,
} from "@/features/message-triggers/hooks/use-message-triggers";
import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import {
  CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS,
  MESSAGE_TRIGGER_AUTOMATIC_VARIABLE_KEYS,
  deriveAvailableTemplates,
  deriveRecipientModesFromTemplates,
  expandRecipientMode,
  deriveEventTypesFromTemplates,
  deriveRecipientTypesFromTemplates,
  getChannelTemplates,
  isTriggerRuleInChannel,
  isTriggerTemplateInChannel,
  SMS_TRIGGER_TEMPLATE_KEYS,
  SMS_TRIGGER_TO_SYSTEM_TEMPLATE,
  type TriggerMessageChannel,
} from "@/features/message-triggers/channel";
import { useSystemTemplate } from "@/features/system-templates/hooks";
import { serviceInfoMsgTemplate } from "@/components/app/messages/templates/messageTemplate/serviceInfoMsg";
import {
  getServiceRecordReminderRulePresentation,
  getServiceRecordReminderRuleSummary,
  isServiceRecordReminderRuleTemplateKey,
} from "@/features/message-triggers/service-record-reminder-rules";
import { MessageApprovalRequiredNotice } from "@/components/app/messages/MessageApprovalRequiredNotice";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { MessagePhonePreview } from "./MessagePhonePreview";
import type {
  MessageTriggerRule,
  CreateMessageTriggerRuleDto,
  TriggerEventType,
  TriggerOffsetType,
  TriggerRecipientType,
  TriggerTemplateCatalogItem,
  TriggerTemplateKey,
} from "@/features/message-triggers/types";
import { getUserErrorMessage } from "@babyjamjam/shared";

type RuleSelection = string | "new" | null;
type RuleStatusFilter = "active" | "inactive";
type TriggerRuleDetailTab = "settings" | "preview";

type RuleFormState = CreateMessageTriggerRuleDto;

type TriggerRuleListItem = {
  kind: "trigger-rule";
  id: string;
  title: string;
  subtitle: string;
  active: boolean;
  icon: typeof BellRing;
  rule: MessageTriggerRule;
};

type RuleListItem = TriggerRuleListItem;

const EVENT_OPTIONS: Array<{ value: TriggerEventType; label: string; icon: typeof BellRing }> = [
  { value: "CLIENT_CREATED", label: "고객 등록", icon: UserPlus },
  { value: "SERVICE_START", label: "서비스 시작", icon: CalendarClock },
  { value: "SERVICE_END", label: "서비스 종료", icon: CalendarRange },
  { value: "EMPLOYEE_ASSIGNED", label: "제공인력 배정", icon: Users },
];

const OFFSET_OPTIONS: Record<TriggerEventType, Array<{ value: TriggerOffsetType; label: string }>> = {
  CLIENT_CREATED: [
    { value: "IMMEDIATE", label: "즉시 발송" },
    { value: "AFTER_DAYS", label: "등록 후 N일" },
  ],
  SERVICE_START: [
    { value: "SAME_DAY", label: "시작 당일" },
    { value: "BEFORE_DAYS", label: "시작 N일 전" },
    { value: "AFTER_DAYS", label: "시작 N일 후" },
  ],
  SERVICE_END: [
    { value: "SAME_DAY", label: "종료 당일" },
    { value: "BEFORE_DAYS", label: "종료 N일 전" },
    { value: "AFTER_DAYS", label: "종료 N일 후" },
  ],
  EMPLOYEE_ASSIGNED: [{ value: "IMMEDIATE", label: "즉시 발송" }],
};

// Recipient labels are presentation-only (the catalog carries recipient *types*, not Korean
// labels). Which recipients are valid for an event is derived from the template catalog.
const RECIPIENT_LABELS: Record<TriggerRecipientType, string> = {
  CLIENT: "고객",
  PRIMARY_EMPLOYEE: "주 담당 제공인력",
  SECONDARY_EMPLOYEE: "보조 제공인력",
};

const RECIPIENT_TYPE_ORDER = Object.keys(RECIPIENT_LABELS) as TriggerRecipientType[];

function getDefaultFormState(isActive = true, sendTime = "09:00"): RuleFormState {
  return {
    name: "",
    isActive,
    eventType: "SERVICE_START",
    offsetType: "BEFORE_DAYS",
    offsetDays: 7,
    sendTime,
    recipientType: "CLIENT",
    templateKey: "SERVICE_INFO",
    targetClientStatus: DEFAULT_MESSAGE_TRIGGER_TARGET_CLIENT_STATUS,
    retryOnFailure: DEFAULT_MESSAGE_TRIGGER_RETRY_ON_FAILURE,
  };
}

const TARGET_CLIENT_STATUS_OPTIONS = MESSAGE_TRIGGER_TARGET_CLIENT_STATUSES.map((value) => ({
  value,
  label: MESSAGE_TRIGGER_TARGET_CLIENT_STATUS_LABELS[value],
}));

const EMPTY_SELECTION_COPY: Record<TriggerMessageChannel, string> = {
  sms: "왼쪽 목록에서 SMS 규칙을 선택하거나 새 규칙을 만들어 주세요.",
};

const TRIGGER_RULE_APPROVAL_MESSAGE =
  "메시지 발송 승인 후에 설정 가능합니다. 설정에서 메시지 발송 기능을 신청해 주세요.";
const CLIENT_REGISTRATION_CONDITION_ON_DESCRIPTION = "전자문서로 자동 등록된 고객에게 인사 문자를 보낼지 별도로 정합니다.";
const CLIENT_REGISTRATION_CONDITION_OFF_DESCRIPTION = "고객 자동 등록이 꺼져 있어도 미리 설정할 수 있어요. 자동 등록을 켜면 이 조건이 적용됩니다.";
const CLIENT_REGISTRATION_CONDITION_ERROR_DESCRIPTION = "고객 자동 등록 설정을 불러오지 못했어요. 다시 시도해 주세요.";
type ClientRegistrationDescriptionKey = "on" | "off" | "error";
const clientRegistrationDescriptions: ReadonlyArray<{ key: ClientRegistrationDescriptionKey; text: string }> = [
  { key: "on", text: CLIENT_REGISTRATION_CONDITION_ON_DESCRIPTION },
  { key: "off", text: CLIENT_REGISTRATION_CONDITION_OFF_DESCRIPTION },
  { key: "error", text: CLIENT_REGISTRATION_CONDITION_ERROR_DESCRIPTION },
];
const CLIENT_REGISTRATION_POLICY_QUERY_KEY = ["settings", "client-registration-policy"] as const;
const TRIGGER_TEMPLATE_OPTION_SUFFIXES = {
  serviceRecordLink: " · 제공기록지 전용 자동화에서 관리",
  eventAndRecipientMismatch: " · 선택한 이벤트·수신 대상과 맞지 않음",
  eventMismatch: " · 선택한 이벤트와 맞지 않음",
  recipientMismatch: " · 선택한 수신 대상과 맞지 않음",
} as const;

const TRIGGER_TEMPLATE_MESSAGE_FALLBACKS: Record<TriggerTemplateKey, string> = {
  CAREGIVER_SERVICE_START_NOTICE: "{{employeeName}} 관리사님, {{clientName}} 고객님의 서비스가 {{serviceStartDate}}에 시작됩니다. 배정 일정과 근무 안내를 확인해 주세요. - {{branchName}}",
  CAREGIVER_SERVICE_END_NOTICE: "{{employeeName}} 관리사님, {{clientName}} 고객님의 서비스가 {{serviceEndDate}}에 종료됩니다. 마무리 안내를 확인해 주세요. - {{branchName}}",
  CLIENT_WELCOME: `[아이미래 인천]
#{고객명}님, 등록이 완료되었습니다.

등록일: #{등록일}
서비스: #{서비스타입}

문의사항은 채널톡으로 연락주세요.`,
  SERVICE_START_REMINDER: `[아이미래 인천]
#{고객명}님, #{발송기준}입니다.

서비스 시작일: #{서비스시작일}

준비사항이나 문의사항이 있으시면 연락주세요.`,
  SERVICE_INFO: serviceInfoMsgTemplate({ name: "{{name}}" }),
  SERVICE_END_REMINDER: `[아이미래 인천]
#{고객명}님, #{발송기준}입니다.

서비스 종료일: #{서비스종료일}

필요한 사항이 있으면 언제든지 연락주세요.`,
  EMPLOYEE_ASSIGNED: `[아이미래 인천]
#{직원명}님, 새로운 배정이 등록되었습니다.

고객명: #{고객명}
서비스 시작일: #{서비스시작일}

세부 내용을 확인해 주세요.`,
  SERVICE_RECORD_LINK: `[사회서비스 제공자 품질평가 A등급]
안녕하세요, 인천 아이미래로 입니다 :)

{{employeeName}} 관리사님, {{clientName}} 산모님의 서비스 제공기록지 작성 링크입니다.
매일 서비스 제공 완료 직전에 서비스 세부사항 기록 후에, 산모님께 승인을 받으시면 됩니다.

최초 접속 시에 관리사님의 전화번호 인증이 필요합니다. 링크 접속 후 휴대폰 번호로 본인확인하고, 방문일마다 기록을 남겨주세요.

감사합니다.

제공기록지 링크
{{serviceRecordUrl}}`,
  // The two missed-record reminders are not selectable in this builder; their wording lives only in the system template.
  SERVICE_RECORD_REMINDER: "",
  SERVICE_RECORD_MISSED_DATES: "",
  CLIENT_GREETING: `[아이미래 인천]
#{고객명}님, 안녕하세요.

저희 아이미래에 등록해 주셔서 감사합니다.
앞으로 잘 부탁드립니다.

문의사항이 있으시면 언제든지 연락주세요.`,
  PRICE_INFO: `[아이미래 인천]
비용 안내드립니다. 자세한 내용은 담당자에게 문의해 주세요.`,
  REMINDER: `[아이미래 인천]
#{고객명}님, 일정 리마인드 안내드립니다.`,
  THANKS: `[아이미래 인천]
#{고객명}님, 예약이 완료되었습니다. 감사합니다.`,
  SURVEY: `[아이미래 인천]
#{고객명}님, 모니터링 설문 부탁드립니다.`,
  INFO: `[아이미래 인천]
안내드립니다.`,
  SERVICE_END_NOTICE: `[사회서비스 제공자 품질평가 A등급]
안녕하세요, 인천 아이미래로 입니다 :)

{{name}}산모님~♡

본인부담금 환급신청을 위한 영수증 다운로드 방법 안내 드립니다 :)

아래의 URL로 접속하시면 본인부담금 영수증 다운로드가 가능하십니다. 환급 신청은 관할지 보건소 방문 또는 인터넷 정부24에서 가능하시고, 다운로드 받으신 영수증 이미지를 첨부하시면 환급 신청 가능 하십니다^^

{{receiptUrl}}

추가 문의사항이 있으시면 상세히 답변 드리도록 하겠습니다.

감사합니다 :)`,
};

// The branchless system rule that anchors manual receipt-link sends (BJJ-305).
// The backend keeps it manually owned, so it has no automatic toggle and must not
// appear as a routine; branch SERVICE_END_NOTICE rules are ordinary automatic rules.
const MANUAL_SERVICE_END_NOTICE_RULE_ID = "system:service_end_notice";

function toFormState(rule: MessageTriggerRule | null, isActiveOverride?: boolean): RuleFormState {
  if (!rule) return getDefaultFormState();
  return {
    name: rule.name,
    isActive: isActiveOverride ?? rule.isActive,
    eventType: rule.eventType,
    offsetType: rule.offsetType,
    offsetDays: rule.offsetDays,
    sendTime: rule.sendTime ?? "09:00",
    recipientType: rule.recipientType,
    templateKey: rule.templateKey,
    targetClientStatus: rule.targetClientStatus ?? DEFAULT_MESSAGE_TRIGGER_TARGET_CLIENT_STATUS,
    retryOnFailure: rule.retryOnFailure ?? DEFAULT_MESSAGE_TRIGGER_RETRY_ON_FAILURE,
  };
}

function toGroupRule(group: MessageTriggerRuleGroupView): MessageTriggerRule {
  const recipientType = expandRecipientMode(group.recipientMode)[0];
  return {
    ...group.rules[0], ...group,
    id: group.id, groupId: group.id,
    recipientType,
    templateKey: group.recipientTemplates[recipientType]!,
  };
}

function normalizeDto(dto: RuleFormState): CreateMessageTriggerRuleDto {
  return {
    ...dto,
    sendTime: dto.offsetType === "IMMEDIATE" ? "09:00" : dto.sendTime,
    offsetDays:
      dto.offsetType === "BEFORE_DAYS" || dto.offsetType === "AFTER_DAYS"
        ? Number(dto.offsetDays || 0)
        : 0,
  };
}

function getRuleSummary(rule: RuleFormState) {
  const eventLabel = EVENT_OPTIONS.find((option) => option.value === rule.eventType)?.label ?? rule.eventType;
  const recipientLabel = RECIPIENT_LABELS[rule.recipientType] ?? rule.recipientType;

  let timingLabel = OFFSET_OPTIONS[rule.eventType].find((option) => option.value === rule.offsetType)?.label ?? rule.offsetType;
  if (rule.offsetType === "BEFORE_DAYS" || rule.offsetType === "AFTER_DAYS") {
    timingLabel = `${timingLabel.replace("N", String(rule.offsetDays || 0))}`;
  }

  const timeLabel = rule.offsetType === "IMMEDIATE" ? "" : ` ${rule.sendTime ?? "09:00"} (한국 시간)`;
  return `${eventLabel} · ${timingLabel}${timeLabel} · ${recipientLabel}`;
}

function getRuleIcon(eventType: TriggerEventType) {
  return EVENT_OPTIONS.find((option) => option.value === eventType)?.icon ?? BellRing;
}

const MESSAGE_AUTOMATION_POLICIES_QUERY_KEY = [
  "settings",
  "message-automation-policies",
] as const;
const PARENT_DISABLED_RETRY_MESSAGE =
  "이 지점의 메시지 자동 발송이 꺼져 있어요. 설정을 새로고침한 뒤 다시 시도해 주세요.";

function getErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object" || !("response" in error)) {
    return undefined;
  }

  const status = (error as { response?: { status?: unknown } }).response?.status;
  return typeof status === "number" ? status : undefined;
}

function getErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("response" in error)) {
    return undefined;
  }

  const payload = (error as { response?: { data?: unknown } }).response?.data;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return undefined;
  }

  const code = (payload as { code?: unknown }).code;
  if (typeof code === "string") return code;

  const nestedError = (payload as { error?: unknown }).error;
  if (nestedError && typeof nestedError === "object" && !Array.isArray(nestedError)) {
    const nestedCode = (nestedError as { code?: unknown }).code;
    if (typeof nestedCode === "string") return nestedCode;
  }

  return undefined;
}

function isParentDisabledConflict(error: unknown): boolean {
  return getErrorStatus(error) === 409 && getErrorCode(error) === "MESSAGE_AUTOMATION_PARENT_DISABLED";
}

function getTemplateOptionPresentation(
  template: TriggerTemplateCatalogItem,
  eventType: TriggerEventType,
  recipientType: TriggerRecipientType,
) {
  if (template.key === "SERVICE_RECORD_LINK") {
    return {
      label: `${template.name}${TRIGGER_TEMPLATE_OPTION_SUFFIXES.serviceRecordLink}`,
      disabled: true,
    };
  }

  // The two missed-record reminders are system rules; their event and recipient are nominal.
  if (isServiceRecordReminderRuleTemplateKey(template.key)) {
    return { label: template.name, disabled: true };
  }

  const matchesEvent = template.allowedEventTypes.includes(eventType);
  const matchesRecipient = template.allowedRecipientTypes.includes(recipientType);

  if (!matchesEvent && !matchesRecipient) {
    return {
      label: `${template.name}${TRIGGER_TEMPLATE_OPTION_SUFFIXES.eventAndRecipientMismatch}`,
      disabled: true,
    };
  }

  if (!matchesEvent) {
    return {
      label: `${template.name}${TRIGGER_TEMPLATE_OPTION_SUFFIXES.eventMismatch}`,
      disabled: true,
    };
  }

  if (!matchesRecipient) {
    return {
      label: `${template.name}${TRIGGER_TEMPLATE_OPTION_SUFFIXES.recipientMismatch}`,
      disabled: true,
    };
  }

  return {
    label: template.name,
    disabled: false,
  };
}

const PREVIEW_ANCHOR_LABELS = {
  "client.createdAt": "고객 등록일", "client.startDate": "고객 서비스 시작일", "client.endDate": "고객 서비스 종료일",
  "employee_schedule.startDate": "배정 시작일", "employee_schedule.endDate": "배정 종료일",
} as const;
const PREVIEW_OUTCOME_LABELS = { ready: "발송 가능", skip: "발송 대상에서 제외", needs_setup: "설정 확인 필요", unavailable: "정보 확인 불가" } as const;
const PREVIEW_REASON_LABELS: Record<string, string> = {
  recipient_phone_conflict: "같은 전화번호에 서로 다른 본문이 있어 확인이 필요합니다.", template_unavailable: "템플릿 내용을 확인할 수 없습니다.",
  source_unavailable: "수신자 정보를 확인할 수 없습니다.", schedule_unavailable: "배정 일정을 확인할 수 없습니다.",
  rule_unavailable: "발송 규칙을 확인할 수 없습니다.", group_unavailable: "발송 규칙을 확인할 수 없습니다.",
  "anchor 없음": "기준 날짜가 없습니다.", "자격 미충족": "발송 조건을 충족하지 않습니다.", "전화번호 없음": "전화번호가 없습니다.",
  "동일 제공인력 중복 제외": "같은 제공인력이므로 중복 대상에서 제외합니다.", "배정 없음": "배정 일정이 없습니다.",
  "제공기록지 완성 후 발송": "제공기록지 완성 후 발송",
};
function formatPreviewReason(reason: string | null) {
  if (reason === null) return "없음";
  return PREVIEW_REASON_LABELS[reason] ?? "발송 조건과 수신자 정보를 확인해 주세요.";
}
function formatPreviewTime(value: string | null) {
  if (!value) return "발송 시각 없음";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "발송 시각 확인 필요";
  return `${new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date)} (한국 시간)`;
}

export function TriggerRulesManager({
  dataComponent,
  channel = "sms",
}: {
  dataComponent: string;
  channel?: TriggerMessageChannel;
}) {
  const branchId = useActiveBranchId();
  const currentBranchRef = useRef(branchId); currentBranchRef.current = branchId;
  const groupMutations = useMessageTriggerGroupMutations(branchId);
  const isGroupSavePending = groupMutations.create.isPending || groupMutations.update.isPending;
  const defaultTimeQuery = useQuery({ queryKey: ["settings", "message-automation-config", branchId], queryFn: () => messagePolicyApi.getConfiguration(branchId!), enabled: !!branchId });
  const [recipientMode, setRecipientMode] = useState<MessageTriggerRecipientMode>("CLIENT");
  const [recipientTemplates, setRecipientTemplates] = useState<Partial<Record<TriggerRecipientType, TriggerTemplateKey>>>({ CLIENT: "SERVICE_INFO" });
  const [groupPreview, setGroupPreview] = useState<MessageTriggerRuleGroupPreviewResponse | null>(null);
  const [groupError, setGroupError] = useState<string | null>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedRuleId, setSelectedRuleId] = useState<RuleSelection>(null);
  const [isRuleDetailDismissed, setIsRuleDetailDismissed] = useState(false);
  const [splitLayoutMode, setSplitLayoutMode] = useState<SplitLayoutMode | null>(null);
  const [statusFilter, setStatusFilter] = useState<RuleStatusFilter>("active");
  const [activeDetailTab, setActiveDetailTab] = useState<TriggerRuleDetailTab>("settings");
  const [formState, setFormState] = useState<RuleFormState>(() => getDefaultFormState());
  // The branch:rule selection the form values were loaded for. The form is only shown or saved
  // while this matches the current selection, so a previous rule's values never meet a new title.
  const [formOwnerKey, setFormOwnerKey] = useState<string | null>(null);
  const [parentActivationRule, setParentActivationRule] = useState<MessageTriggerRule | null>(null);
  const [parentActivationError, setParentActivationError] = useState<string | null>(null);
  const [isParentActivationPending, setIsParentActivationPending] = useState(false);
  const parentActivationPendingRef = useRef(false);
  const newRuleDefaultIsActiveRef = useRef(true);
  const newRuleDefaultSendTimeRef = useRef("09:00");
  const previousSelectedRuleRef = useRef<RuleSelection>(null);
  const [groupDraftSource, setGroupDraftSource] = useState<{
    selectionKey: string;
    group: MessageTriggerRuleGroupView;
  } | null>(null);
  const component = (suffix: string) => `${dataComponent}_${suffix}`;
  const clientRegistrationCardPath = component("trigger-rules-client-registration-condition");
  const clientRegistrationBodyPath = `${clientRegistrationCardPath}_body`;
  const clientRegistrationRowPath = `${clientRegistrationBodyPath}_toggle`;
  const isCompactSplitLayout = splitLayoutMode === "compact";

  const {
    data: rulesQueryData,
    isLoading: isRulesQueryLoading,
    isPaused: isRulesQueryPaused,
    isError: isRulesQueryError,
    isFetching: isRulesQueryFetching,
    refetch: refetchMessageTriggerRules,
  } = useMessageTriggerRuleGroups(branchId);
  // A paused load with no data has not started: it reads as loading, never as "no rules".
  const isLoading = isRulesQueryLoading || (isRulesQueryPaused && rulesQueryData === undefined);
  const isRulesLoadFailed = isRulesQueryError && rulesQueryData === undefined;
  const isRulesRefreshFailed = isRulesQueryError && rulesQueryData !== undefined;
  const createMutation = useCreateMessageTriggerRule();
  const updateMutation = useUpdateMessageTriggerRule();
  const branchActivationMutation = useUpdateMessageTriggerRuleBranchActivation();
  const parentActivationMutation = useActivateMessageTriggerRuleWithParent();
  const deleteMutation = useDeleteMessageTriggerRule();

  const rules = useMemo(
    () => rulesQueryData ? [
      ...rulesQueryData.groups.map(toGroupRule),
      ...rulesQueryData.standaloneRules,
    ] : [],
    [rulesQueryData],
  );

  const {
    data: senderApproval,
    isLoading: isSenderApprovalLoading,
    isError: isSenderApprovalError,
  } = useQuery({
    queryKey: ["settings", "message-sender-approval"],
    queryFn: settingsApi.getMessageSenderApproval,
  });
  const {
    data: messageAutomationPolicies,
    isLoading: isMessageAutomationPoliciesQueryLoading,
    isPaused: isMessageAutomationPoliciesPaused,
    isError: isMessageAutomationPoliciesError,
    isFetching: isMessageAutomationPoliciesFetching,
    refetch: refetchMessageAutomationPolicies,
  } = useQuery<MessageAutomationPoliciesResponse>({
    queryKey: MESSAGE_AUTOMATION_POLICIES_QUERY_KEY,
    queryFn: settingsApi.getMessageAutomationPolicies,
  });
  const isMessageAutomationPoliciesLoading =
    isMessageAutomationPoliciesQueryLoading ||
    (isMessageAutomationPoliciesPaused && messageAutomationPolicies === undefined);
  const {
    data: clientRegistrationPolicy,
    isLoading: isClientRegistrationPolicyQueryLoading,
    isPaused: isClientRegistrationPolicyPaused,
    isError: isClientRegistrationPolicyError,
    refetch: refetchClientRegistrationPolicy,
  } = useQuery<ClientRegistrationPolicy>({
    queryKey: CLIENT_REGISTRATION_POLICY_QUERY_KEY,
    queryFn: settingsApi.getClientRegistrationPolicy,
  });
  const isClientRegistrationPolicyLoading =
    isClientRegistrationPolicyQueryLoading ||
    (isClientRegistrationPolicyPaused && clientRegistrationPolicy === undefined);
  const activeClientRegistrationDescription: ClientRegistrationDescriptionKey | null = isClientRegistrationPolicyLoading
    ? null
    : isClientRegistrationPolicyError
      ? "error"
      : clientRegistrationPolicy?.clientAutoRegistration
        ? "on"
        : "off";
  const updateClientRegistrationPolicyMutation = useMutation({
    mutationFn: settingsApi.updateClientRegistrationPolicy,
    onMutate: async (patch: ClientRegistrationPolicyPatch) => {
      await queryClient.cancelQueries({ queryKey: CLIENT_REGISTRATION_POLICY_QUERY_KEY });
      const previous = queryClient.getQueryData<ClientRegistrationPolicy>(CLIENT_REGISTRATION_POLICY_QUERY_KEY);
      queryClient.setQueryData<ClientRegistrationPolicy>(
        CLIENT_REGISTRATION_POLICY_QUERY_KEY,
        (current) => current ? { ...current, ...patch } : current,
      );
      return { previous };
    },
    onError: (error, _patch, context) => {
      if (context?.previous) {
        queryClient.setQueryData(CLIENT_REGISTRATION_POLICY_QUERY_KEY, context.previous);
      }
      toast({
        variant: "destructive",
        description: getUserErrorMessage(error, "자동 등록 고객의 인사 문자 설정을 저장하지 못했어요"),
      });
    },
    onSuccess: (savedPolicy) => {
      queryClient.setQueryData(CLIENT_REGISTRATION_POLICY_QUERY_KEY, savedPolicy);
      toast({ variant: "success", description: "자동 등록 고객의 인사 문자 설정을 저장했어요" });
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: CLIENT_REGISTRATION_POLICY_QUERY_KEY });
    },
  });
  const isTriggerRulesLocked = !isSenderApprovalLoading && senderApproval?.isApproved === false;
  // A failed approval load with no earlier answer is neither "approved" nor "not approved":
  // keep editing closed until it is known. (MessageApprovalGate shows the failure itself.)
  const isSenderApprovalUnknown = senderApproval === undefined && isSenderApprovalError;
  const isRuleEditingBlocked = isTriggerRulesLocked || isSenderApprovalUnknown;
  // Until the approval answer exists (loading, paused or failed) the rule form and its delete/save
  // actions stay closed: an answer that has not arrived is not "approved". The list toggles keep
  // their own rules.
  const isRuleAccessUnconfirmed = senderApproval === undefined;
  const isAdminOrOwner = messageAutomationPolicies?.canManageActivation === true;
  const triggerDispatchPolicy = messageAutomationPolicies?.policies?.find(
    (policy) => policy.id === "trigger-dispatch",
  );
  const triggerDispatchActive =
    isMessageAutomationPoliciesLoading || isMessageAutomationPoliciesError
      ? null
      : typeof triggerDispatchPolicy?.active === "boolean"
      ? triggerDispatchPolicy.active
      : typeof messageAutomationPolicies?.policyActivations?.["trigger-dispatch"] === "boolean"
        ? messageAutomationPolicies.policyActivations["trigger-dispatch"]
        : null;
  const isTriggerDispatchAvailable =
    !isMessageAutomationPoliciesLoading &&
    !isMessageAutomationPoliciesError &&
    triggerDispatchPolicy !== undefined &&
    triggerDispatchActive !== null;
  const isTriggerDispatchOff = isTriggerDispatchAvailable && triggerDispatchActive === false;
  const effectiveSelectedRuleId = isTriggerRulesLocked ? null : selectedRuleId;

  const selectedRule =
    effectiveSelectedRuleId &&
    effectiveSelectedRuleId !== "new"
      ? rules.find((rule) => rule.id === effectiveSelectedRuleId) ?? null
      : null;
  const selectedGroup = rulesQueryData?.groups.find((group) => group.id === effectiveSelectedRuleId);
  const isGroupEditor = effectiveSelectedRuleId === "new" || !!selectedGroup;
  const groupSelectionKey = selectedGroup ? `${branchId}:${selectedGroup.id}` : null;
  const groupDraftBaseline = groupDraftSource?.selectionKey === groupSelectionKey ? groupDraftSource.group : null;
  const isGroupDraftDirty = !!groupDraftBaseline && (
    recipientMode !== groupDraftBaseline.recipientMode
    || expandRecipientMode(recipientMode).some((role) => recipientTemplates[role] !== groupDraftBaseline.recipientTemplates[role])
    || JSON.stringify(normalizeDto(formState)) !== JSON.stringify(normalizeDto(
      toFormState(toGroupRule(groupDraftBaseline), isTriggerDispatchOff ? false : undefined),
    ))
  );
  const isGroupEditorLocked = isGroupEditor && isGroupSavePending;
  const isSelectedDedicatedRule = Boolean(
    selectedRule
    && !CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS.includes(selectedRule.templateKey),
  );
  const isSelectedSystemRule = selectedRule?.branchId === null;
  // The two missed-record reminders: read-only apart from the branch switch, shown in words.
  const selectedReminderRulePresentation = selectedRule
    ? getServiceRecordReminderRulePresentation(selectedRule)
    : null;

  // Fetch all SMS templates in one query (no event/recipient filter), then derive
  // the event / recipient / template dropdowns from the catalog so future templates surface
  // automatically.
  const templateQuery = useMessageTriggerTemplates({});
  // With no catalog data the screen cannot tell which templates exist or what they require, so it
  // must not read as "no requirements". A paused first load reads as loading; a failure is retryable.
  const hasTemplateCatalog = templateQuery.data !== undefined;
  const isTemplateCatalogFailed = !hasTemplateCatalog && templateQuery.isError === true;
  // Loading (isLoading, or paused before its first load) is every other no-data state.
  const isTemplateCatalogLoading = !hasTemplateCatalog && !isTemplateCatalogFailed;
  useEffect(() => {
    setSelectedRuleId(null); setGroupPreview(null); setGroupError(null);
    setRecipientMode("CLIENT"); setRecipientTemplates({ CLIENT: "SERVICE_INFO" });
  }, [branchId]);
  useEffect(() => {
    if (selectedGroup) return;
    setGroupPreview(null); setGroupError(null);
    if (effectiveSelectedRuleId === "new") {
      setRecipientMode("CLIENT"); setRecipientTemplates({ CLIENT: "SERVICE_INFO" });
    }
  }, [effectiveSelectedRuleId, selectedGroup]);
  const expandedRecipients = expandRecipientMode(recipientMode);
  const selectedTemplateKey = isGroupEditor
    ? recipientTemplates[expandedRecipients[0]]
    : formState.templateKey;
  const selectedSystemTemplateKey = selectedTemplateKey
    ? SMS_TRIGGER_TO_SYSTEM_TEMPLATE[selectedTemplateKey] ?? ""
    : "";
  const { data: selectedSystemTemplate } = useSystemTemplate(selectedSystemTemplateKey);
  // A group has at most two roles. Load the second mapping separately so mixed
  // employee templates are both validated, without changing hook order.
  const secondaryTemplateKey = isGroupEditor && recipientMode === "BOTH_EMPLOYEES"
    ? recipientTemplates.SECONDARY_EMPLOYEE
    : undefined;
  const { data: secondarySystemTemplate } = useSystemTemplate(
    secondaryTemplateKey ? SMS_TRIGGER_TO_SYSTEM_TEMPLATE[secondaryTemplateKey] ?? "" : "",
  );

  const automaticChannelTemplates = useMemo(
    () => getChannelTemplates(templateQuery.data ?? [], channel),
    [channel, templateQuery.data],
  );
  const visibleTemplates = useMemo(
    () => {
      const catalogTemplates = (templateQuery.data ?? []).filter((template) =>
        isTriggerTemplateInChannel(template.key, channel),
      );

      if (
        templateQuery.isLoading
        || templateQuery.isError
        || catalogTemplates.length === 0
        || catalogTemplates.some((template) => template.key === "SERVICE_RECORD_LINK")
      ) {
        return catalogTemplates;
      }

      const dedicatedSystemTemplate = selectedSystemTemplateKey === "SERVICE_RECORD_LINK"
        ? selectedSystemTemplate
        : undefined;
      const serviceRecordTemplate: TriggerTemplateCatalogItem = {
        key: "SERVICE_RECORD_LINK",
        name: dedicatedSystemTemplate?.name ?? "제공기록지 작성 링크",
        description: dedicatedSystemTemplate?.description ?? "제공기록지 작성 링크입니다.",
        allowedEventTypes: ["SERVICE_START"],
        allowedRecipientTypes: ["PRIMARY_EMPLOYEE"],
        requiredVariables: (dedicatedSystemTemplate?.requiredVariables ?? []).map(({ key, label }) => ({
          key,
          label,
        })),
        providers: { sms: { templateKey: "SERVICE_RECORD_LINK" } },
      };
      const serviceRecordOrder = SMS_TRIGGER_TEMPLATE_KEYS.indexOf("SERVICE_RECORD_LINK");
      const canonicalPredecessor = SMS_TRIGGER_TEMPLATE_KEYS[serviceRecordOrder - 1];
      const predecessorIndex = catalogTemplates.findIndex(
        (template) => template.key === canonicalPredecessor,
      );
      const successorIndex = catalogTemplates.findIndex(
        (template) => SMS_TRIGGER_TEMPLATE_KEYS.indexOf(template.key) > serviceRecordOrder,
      );
      // Keep the backend order intact and place the synthetic item next to its canonical neighbor.
      const insertAt = predecessorIndex >= 0 ? predecessorIndex + 1 : successorIndex;

      if (insertAt === -1) {
        return [...catalogTemplates, serviceRecordTemplate];
      }

      return [
        ...catalogTemplates.slice(0, insertAt),
        serviceRecordTemplate,
        ...catalogTemplates.slice(insertAt),
      ];
    },
    [
      channel,
      selectedSystemTemplate,
      selectedSystemTemplateKey,
      templateQuery.data,
      templateQuery.isError,
      templateQuery.isLoading,
    ],
  );

  const eventOptions = useMemo(() => {
    const allowedEvents = new Set(deriveEventTypesFromTemplates(automaticChannelTemplates));
    return EVENT_OPTIONS.filter((option) => allowedEvents.has(option.value));
  }, [automaticChannelTemplates]);

  const getRecipientTypesForEvent = useCallback(
    (eventType: TriggerEventType): TriggerRecipientType[] => {
      const allowed = new Set(deriveRecipientTypesFromTemplates(automaticChannelTemplates, eventType));
      return RECIPIENT_TYPE_ORDER.filter((recipientType) => allowed.has(recipientType));
    },
    [automaticChannelTemplates],
  );

  const recipientOptions = useMemo(() => {
    const recipientTypes = isSelectedDedicatedRule && selectedRule
      ? [selectedRule.recipientType]
      : getRecipientTypesForEvent(formState.eventType);
    if (isGroupEditor) return deriveRecipientModesFromTemplates(automaticChannelTemplates, formState.eventType).map((mode) => ({ value: mode, label: mode === "BOTH_EMPLOYEES" ? "주보조 모두" : mode === "PRIMARY_EMPLOYEE" ? "주제공인력" : mode === "SECONDARY_EMPLOYEE" ? "보조제공인력" : "고객" }));
    return recipientTypes.map((recipientType) => ({
        value: recipientType,
        label: RECIPIENT_LABELS[recipientType],
      }));
  }, [getRecipientTypesForEvent, formState.eventType, isSelectedDedicatedRule, selectedRule, isGroupEditor, automaticChannelTemplates]);

  useEffect(() => {
    if (!isGroupEditor || !hasTemplateCatalog) return;
    const modes = deriveRecipientModesFromTemplates(automaticChannelTemplates, formState.eventType);
    if (!modes.includes(recipientMode) && modes.length > 0) { const mode = modes[0]; setRecipientMode(mode); setRecipientTemplates({}); setFormState((current) => ({ ...current, recipientType: expandRecipientMode(mode)[0] })); }
  }, [automaticChannelTemplates, formState.eventType, hasTemplateCatalog, isGroupEditor, recipientMode]);
  const availableTemplates = useMemo<TriggerTemplateCatalogItem[]>(
    () => deriveAvailableTemplates(automaticChannelTemplates, formState.eventType, formState.recipientType),
    [automaticChannelTemplates, formState.eventType, formState.recipientType],
  );
  // Common selection reflects the required mappings. A reconciled legacy template
  // must not look selected before it has been applied to the new recipient mode.
  const commonTemplateKey = expandedRecipients.every((role) => recipientTemplates[role] === recipientTemplates[expandedRecipients[0]])
    ? recipientTemplates[expandedRecipients[0]] ?? ""
    : "";
  const isGroupMappingValid = expandedRecipients.every((role) => {
    const key = recipientTemplates[role];
    return !!key && deriveAvailableTemplates(automaticChannelTemplates, formState.eventType, role).some((template) => template.key === key);
  }) && deriveRecipientModesFromTemplates(automaticChannelTemplates, formState.eventType).includes(recipientMode);
  const groupDraft = (): CreateMessageTriggerRuleGroupDto => {
    const dto = normalizeDto(formState);
    return { name: dto.name, eventType: dto.eventType, offsetType: dto.offsetType, offsetDays: dto.offsetDays, sendTime: dto.sendTime,
      targetClientStatus: dto.targetClientStatus, retryOnFailure: dto.retryOnFailure, isActive: dto.isActive,
      recipientMode, recipientTemplates: Object.fromEntries(expandedRecipients.map((role) => [role, recipientTemplates[role]])),
    };
  };
  const previewInput = () => ({ draft: groupDraft() });
  const latestPreviewInput = useRef("");
  latestPreviewInput.current = JSON.stringify(previewInput());
  const validGroupPreview = isGroupMappingValid && !!formState.name.trim()
    && /^([01]\d|2[0-3]):[0-5]\d$/.test(formState.sendTime ?? "")
    && (!["BEFORE_DAYS", "AFTER_DAYS"].includes(formState.offsetType) || Number(formState.offsetDays) >= 1)
;
  useEffect(() => { setGroupPreview(null); }, [formState, recipientMode, recipientTemplates]);
  const handleGroupPreview = async () => {
    if (isGroupEditorLocked || isRuleEditingBlocked || !validGroupPreview || !branchId || !isBranchContextAligned(branchId)) return;
    const input = previewInput(); const capturedBranch = branchId; const identity = JSON.stringify(input);
    setGroupError(null);
    try {
      const result = await groupMutations.preview.mutateAsync(input);
      if (currentBranchRef.current === capturedBranch && latestPreviewInput.current === identity) setGroupPreview(result);
    } catch (error) {
      if (currentBranchRef.current === capturedBranch && latestPreviewInput.current === identity) setGroupError(getUserErrorMessage(error, "미리보기를 불러오지 못했어요."));
    }
  };
  const selectedTemplate = useMemo(() => {
    return visibleTemplates.find((template) => template.key === selectedTemplateKey) ?? null;
  }, [selectedTemplateKey, visibleTemplates]);
  const selectedTemplateKeys = isGroupEditor
    ? expandedRecipients.map((role) => recipientTemplates[role])
    : [formState.templateKey];
  const isClientGreetingRule = selectedTemplateKeys.includes("CLIENT_GREETING");
  const requiredTemplateVariables: Array<{ key: string; label: string }> = [];
  const unsupportedRequiredCustomVariables: Array<{ key: string; label: string }> = [];
  const knownRequiredKeys = new Set<string>();
  const unsupportedKeys = new Set<string>();
  for (const key of selectedTemplateKeys) {
    if (!key) continue;
    const template = visibleTemplates.find((item) => item.key === key);
    const systemTemplate = key === selectedTemplateKey ? selectedSystemTemplate : secondarySystemTemplate;
    const customVariables = (systemTemplate?.customVariables ?? []).filter((variable) => variable.required);
    for (const variable of [...(template?.requiredVariables ?? []), ...customVariables]) {
      if (!knownRequiredKeys.has(variable.key)) {
        requiredTemplateVariables.push({ key: variable.key, label: variable.label });
        knownRequiredKeys.add(variable.key);
      }
    }
    const automaticallyAvailableKeys = new Set(MESSAGE_TRIGGER_AUTOMATIC_VARIABLE_KEYS[key] ?? []);
    for (const variable of customVariables) {
      if (!automaticallyAvailableKeys.has(variable.key) && !unsupportedKeys.has(variable.key)) {
        unsupportedRequiredCustomVariables.push({ key: variable.key, label: variable.label });
        unsupportedKeys.add(variable.key);
      }
    }
  }
  const selectedTemplateMessage = selectedSystemTemplate?.content?.trim()
    ? selectedSystemTemplate.content
    : selectedTemplateKey ? TRIGGER_TEMPLATE_MESSAGE_FALLBACKS[selectedTemplateKey] : "";
  const filteredRules = useMemo(() => {
    return rules.filter((rule) =>
      (isTriggerDispatchOff ? false : rule.isActive) === (statusFilter === "active") &&
      rule.id !== MANUAL_SERVICE_END_NOTICE_RULE_ID &&
      isTriggerRuleInChannel(rule, channel)
    );
  }, [channel, isTriggerDispatchOff, rules, statusFilter]);

  useEffect(() => {
    if (isTriggerRulesLocked) return;

    if (selectedRuleId === "new") return;
    if (selectedRuleId === null && filteredRules.length > 0) {
      if (splitLayoutMode === null) return;
      if (isCompactSplitLayout) return;
      if (isRuleDetailDismissed) return;
      setSelectedRuleId(filteredRules[0].id);
      return;
    }
    if (!selectedRuleId) return;

    const existsInRules = rules.some((rule) => rule.id === selectedRuleId);
    if (!existsInRules) {
      setSelectedRuleId(splitLayoutMode === "desktop" && !isRuleDetailDismissed ? (filteredRules[0]?.id ?? null) : null);
      return;
    }

    const existsInFilteredRules = filteredRules.some((rule) => rule.id === selectedRuleId);
    // A refreshed status must not dismiss an editor with unsaved group changes.
    if (!existsInFilteredRules && !isGroupDraftDirty) {
      setSelectedRuleId(splitLayoutMode === "desktop" && !isRuleDetailDismissed ? (filteredRules[0]?.id ?? null) : null);
    }
  }, [
    filteredRules,
    isCompactSplitLayout,
    isGroupDraftDirty,
    isRuleDetailDismissed,
    isTriggerRulesLocked,
    rules,
    selectedRuleId,
    splitLayoutMode,
  ]);

  useEffect(() => {
    if (selectedGroup && groupSelectionKey) {
      // Keep the draft's original revision until it is discarded or successfully saved.
      if (groupDraftBaseline && (isGroupDraftDirty || selectedGroup.version <= groupDraftBaseline.version)) return;
      setGroupDraftSource({ selectionKey: groupSelectionKey, group: selectedGroup });
      setRecipientMode(selectedGroup.recipientMode);
      setRecipientTemplates({ ...selectedGroup.recipientTemplates });
      setGroupPreview(null); setGroupError(null);
      previousSelectedRuleRef.current = effectiveSelectedRuleId;
      setFormState(toFormState(selectedRule, isTriggerDispatchOff ? false : undefined));
      setFormOwnerKey(`${branchId}:${selectedGroup.id}`);
      return;
    }
    setGroupDraftSource(null);
    if (effectiveSelectedRuleId === "new") {
      setFormState((current) => {
        const isEnteringNewDraft = previousSelectedRuleRef.current !== "new";
        const next = isEnteringNewDraft
          ? getDefaultFormState(newRuleDefaultIsActiveRef.current, newRuleDefaultSendTimeRef.current)
          : current;
        return isTriggerDispatchAvailable && triggerDispatchActive === true
          ? next
          : { ...next, isActive: false };
      });
      previousSelectedRuleRef.current = effectiveSelectedRuleId;
      setFormOwnerKey(`${branchId}:new`);
      return;
    }
    previousSelectedRuleRef.current = effectiveSelectedRuleId;
    setFormState(toFormState(selectedRule, isTriggerDispatchOff ? false : undefined));
    setFormOwnerKey(effectiveSelectedRuleId ? `${branchId}:${effectiveSelectedRuleId}` : null);
  }, [
    branchId,
    channel,
    effectiveSelectedRuleId,
    groupSelectionKey,
    groupDraftBaseline,
    isGroupDraftDirty,
    isTriggerDispatchAvailable,
    isTriggerDispatchOff,
    selectedRule,
    selectedGroup,
    triggerDispatchActive,
  ]);

  useEffect(() => {
    // Wait until the catalog has loaded before reconciling the form against derived options.
    if (isSelectedDedicatedRule) return;
    if (eventOptions.length === 0) return;

    if (!eventOptions.some((option) => option.value === formState.eventType)) {
      setFormState(getDefaultFormState());
      return;
    }

    const allowedRecipients = getRecipientTypesForEvent(formState.eventType);
    if (allowedRecipients.length > 0 && !allowedRecipients.includes(formState.recipientType)) {
      const nextRecipient = allowedRecipients[0];
      setFormState((current) => ({
        ...current,
        recipientType: nextRecipient,
      }));
    }

    const allowedOffsets = OFFSET_OPTIONS[formState.eventType];
    if (!allowedOffsets.some((option) => option.value === formState.offsetType)) {
      setFormState((current) => ({
        ...current,
        offsetType: allowedOffsets[0].value,
        offsetDays: 0,
      }));
    }
  }, [
    channel,
    eventOptions,
    getRecipientTypesForEvent,
    formState.eventType,
    formState.recipientType,
    formState.offsetType,
    isSelectedDedicatedRule,
  ]);

  useEffect(() => {
    if (isSelectedDedicatedRule) return;
    if (availableTemplates.length === 0) return;
    if (!availableTemplates.some((template) => template.key === formState.templateKey)) {
      setFormState((current) => ({
        ...current,
        templateKey: availableTemplates[0].key,
      }));
    }
  }, [availableTemplates, formState.templateKey, isSelectedDedicatedRule]);

  const listItems = useMemo<RuleListItem[]>(() => {
    // getServiceRecordLinkScheduledFor computes this timing; the stored rule is only a carrier.
    return filteredRules.map((rule): TriggerRuleListItem => ({
      kind: "trigger-rule",
      id: rule.id,
      title: rule.name,
      subtitle: `${rule.branchId === null ? "시스템 자동화 · " : ""}${rule.id === SERVICE_RECORD_LINK_RULE_ID
        ? "서비스 시작 1일 전 12:00 (한국 시간) · 늦게 등록되면 즉시 발송 · 주 담당 제공인력"
        : getServiceRecordReminderRuleSummary(rule) ?? `${getRuleSummary(toFormState(rule))}${rule.groupId ? ` · ${rulesQueryData?.groups.find((group) => group.id === rule.id)?.recipientMode === "BOTH_EMPLOYEES" ? "주보조 모두" : RECIPIENT_LABELS[rule.recipientType]}` : ""}${rule.recipientType !== "CLIENT" && ["SERVICE_START", "SERVICE_END"].includes(rule.eventType) ? " · 배정 일정 기준" : ""}`}`,
      active: isTriggerDispatchOff ? false : rule.isActive,
      icon: getRuleIcon(rule.eventType),
      rule,
    }));
  }, [filteredRules, isTriggerDispatchOff, rulesQueryData]);

  const hasChanges = useMemo(() => {
    if (effectiveSelectedRuleId === "new") {
      return !!formState.name.trim();
    }
    if (!selectedRule) return false;
    if (selectedGroup) return isGroupDraftDirty;
    return JSON.stringify(normalizeDto(formState)) !== JSON.stringify(
      normalizeDto(toFormState(selectedRule, isTriggerDispatchOff ? false : undefined)),
    );
  }, [effectiveSelectedRuleId, formState, isTriggerDispatchOff, selectedRule, selectedGroup, isGroupDraftDirty]);

  const isSaving = createMutation.isPending || updateMutation.isPending || groupMutations.create.isPending || groupMutations.update.isPending;
  const isDetailPendingSelection =
    !isLoading &&
    effectiveSelectedRuleId === null &&
    splitLayoutMode === "desktop" &&
    !isRuleDetailDismissed &&
    filteredRules.length > 0;
  const isFormStaleForSelection =
    effectiveSelectedRuleId !== null && formOwnerKey !== `${branchId}:${effectiveSelectedRuleId}`;
  const isDetailLoading = !isTriggerRulesLocked && (
    (isLoading && !isCompactSplitLayout) || isDetailPendingSelection || isFormStaleForSelection
  );
  // While the rule is loading the form frame stays in place with its values waiting; every control
  // is locked until the rule (and the permission to change it) is known.
  const isRuleFormLocked = isGroupEditorLocked || isDetailLoading || isRuleEditingBlocked || isRuleAccessUnconfirmed;
  // The event/recipient/template values wait for the rule and for the template catalog.
  const isCatalogValuePending = isDetailLoading || isTemplateCatalogLoading;
  // While the selected group loads, the per-recipient rows come from that group (never from the
  // previously edited rule's draft state, which is not this rule's value).
  const roleSourceGroup = isDetailLoading ? selectedGroup : undefined;
  const roleMode = roleSourceGroup?.recipientMode ?? recipientMode;
  const roleEventType = roleSourceGroup?.eventType ?? formState.eventType;
  const roleRecipients = expandRecipientMode(roleMode);
  // The rows around the per-recipient slots (timing fields, the employee schedule note) follow the
  // selected rule's own kind while it loads, so the rows that exist once it arrives are already in
  // place. Without a known rule (list still loading) every timing row is held.
  const pendingRuleSource = isDetailLoading ? selectedGroup ?? selectedRule ?? undefined : undefined;
  const layoutOffsetType = isDetailLoading ? pendingRuleSource?.offsetType : formState.offsetType;
  const showSendTimeRow = layoutOffsetType === undefined || layoutOffsetType !== "IMMEDIATE";
  const showOffsetDaysRow =
    layoutOffsetType === undefined || layoutOffsetType === "BEFORE_DAYS" || layoutOffsetType === "AFTER_DAYS";
  const isRoleSourceKnown = !isDetailLoading || roleSourceGroup !== undefined;
  const hasVisibleDetailPanel = isDetailLoading || effectiveSelectedRuleId !== null;
  const showDetailHeader = hasVisibleDetailPanel && !isTriggerRulesLocked;
  const splitBase = `${dataComponent}_layout_split-layout`;
  const listBase = `${splitBase}_track_panel_list-panel`;
  const detailBase = `${splitBase}_track_panel_detail-panel`;
  const policyStatusBase = `${listBase}_top-area_sub-header_policy-status`;

  const invalidateMessageAutomationCaches = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["message-trigger-rule-groups", branchId] }),
      queryClient.invalidateQueries({ queryKey: messageTriggerKeys.all }),
      queryClient.invalidateQueries({ queryKey: messageTriggerKeys.upcoming() }),
      queryClient.invalidateQueries({ queryKey: messageTriggerKeys.history() }),
      queryClient.invalidateQueries({ queryKey: MESSAGE_AUTOMATION_POLICIES_QUERY_KEY }),
    ]);
  };

  const refreshMessageAutomationState = () => {
    return Promise.all([
      refetchMessageTriggerRules(),
      refetchMessageAutomationPolicies(),
    ]);
  };

  const showParentDisabledConflict = async () => {
    await invalidateMessageAutomationCaches();
    toast({ variant: "destructive", description: PARENT_DISABLED_RETRY_MESSAGE });
  };

  const handleCreateNew = () => {
    if (isLoading || isGroupSavePending || isRuleEditingBlocked) return;
    if (!defaultTimeQuery.data || defaultTimeQuery.isError) { toast({ variant: "destructive", description: "새 규칙의 기본 설정을 불러온 뒤 다시 시도해 주세요." }); return; }
    if (!isTriggerDispatchAvailable) {
      void refreshMessageAutomationState();
      toast({ variant: "destructive", description: PARENT_DISABLED_RETRY_MESSAGE });
      return;
    }
    setIsRuleDetailDismissed(false);
    const isActive = triggerDispatchActive === true;
    newRuleDefaultIsActiveRef.current = isActive;
    newRuleDefaultSendTimeRef.current = defaultTimeQuery.data.configuration.defaultRuleSendTime;
    setStatusFilter(isActive ? "active" : "inactive");
    setSelectedRuleId("new");
    setFormState(getDefaultFormState(isActive, newRuleDefaultSendTimeRef.current));
  };

  const handleRuleSelect = (ruleId: string) => {
    if (isGroupSavePending) return;
    setIsRuleDetailDismissed(false);
    setSelectedRuleId(ruleId);
  };

  const handleRuleActiveToggle = async (rule: MessageTriggerRule, checked: boolean) => {
    if (isRuleEditingBlocked || rule.isLockedByGlobal) return;

    if (checked && !isTriggerDispatchAvailable) {
      await refreshMessageAutomationState();
      toast({ variant: "destructive", description: PARENT_DISABLED_RETRY_MESSAGE });
      return;
    }

    if (checked && isTriggerDispatchOff) {
      if (rule.groupId) { toast({ variant: "destructive", description: "설정에서 이 지점의 자동 발송을 먼저 켜 주세요." }); return; }
      if (!isAdminOrOwner) {
        toast({
          variant: "destructive",
          description: "이 지점의 메시지 자동 발송을 켤 권한이 없어요.",
        });
        return;
      }

      setParentActivationError(null);
      setParentActivationRule(rule);
      return;
    }

    try {
      const group = rulesQueryData?.groups.find((item) => item.id === rule.id);
      if (group) {
        await groupMutations.update.mutateAsync({ id: group.id, draft: { name: group.name, recipientMode: group.recipientMode, recipientTemplates: group.recipientTemplates, expectedVersion: group.version, eventType: group.eventType, offsetType: group.offsetType, offsetDays: group.offsetDays, sendTime: group.sendTime, targetClientStatus: group.targetClientStatus, retryOnFailure: group.retryOnFailure, isActive: checked } });
      } else if (rule.branchId === null) {
        await branchActivationMutation.mutateAsync({ id: rule.id, dto: { isActive: checked } });
      } else {
        const dto = normalizeDto({
          ...toFormState(rule),
          isActive: checked,
        });
        await updateMutation.mutateAsync({ id: rule.id, dto });
      }
      if (!group) await queryClient.invalidateQueries({ queryKey: ["message-trigger-rule-groups", branchId] });
      if (effectiveSelectedRuleId === rule.id) {
        setFormState((current) => ({ ...current, isActive: checked }));
      }
      toast({ variant: "success", description: checked ? "발송 규칙을 켰어요" : "발송 규칙을 껐어요" });
    } catch (error) {
      if (isParentDisabledConflict(error)) {
        await showParentDisabledConflict();
        return;
      }
      toast({ variant: "destructive", description: "규칙 상태를 바꾸지 못했어요" });
    }
  };

  const handleConfirmParentActivation = async () => {
    const rule = parentActivationRule;
    if (!rule || parentActivationMutation.isPending || isParentActivationPending || parentActivationPendingRef.current) return;

    parentActivationPendingRef.current = true;
    setIsParentActivationPending(true);
    setParentActivationError(null);
    try {
      await parentActivationMutation.mutateAsync(rule.id);
      await invalidateMessageAutomationCaches();
      const [rulesResult, policiesResult] = await refreshMessageAutomationState();
      const refreshedRules = rulesResult?.data?.standaloneRules;
      const refreshedPolicies = policiesResult?.data;
      if (
        rulesResult?.isError === true ||
        policiesResult?.isError === true ||
        !Array.isArray(refreshedRules) ||
        !refreshedPolicies
      ) {
        setParentActivationError(PARENT_DISABLED_RETRY_MESSAGE);
        return;
      }

      const refreshedRule = refreshedRules.find((currentRule) => currentRule.id === rule.id);
      const refreshedTriggerDispatchPolicy = refreshedPolicies?.policies?.find(
        (policy) => policy.id === "trigger-dispatch",
      );
      const refreshedParentActive = typeof refreshedTriggerDispatchPolicy?.active === "boolean"
        ? refreshedTriggerDispatchPolicy.active
        : refreshedPolicies?.policyActivations?.["trigger-dispatch"];

      if (!refreshedRule || typeof refreshedParentActive !== "boolean") {
        setParentActivationError(PARENT_DISABLED_RETRY_MESSAGE);
        return;
      }

      setFormState(toFormState(refreshedRule, refreshedParentActive === false ? false : undefined));
      if (refreshedParentActive === true && refreshedRule.isActive === true) {
        setStatusFilter("active");
      } else if (refreshedParentActive === false) {
        setStatusFilter("inactive");
      }
      setSelectedRuleId(rule.id);
      setParentActivationRule(null);
      if (refreshedParentActive === false || refreshedRule?.isActive === false) {
        toast({ variant: "destructive", description: PARENT_DISABLED_RETRY_MESSAGE });
      } else {
        toast({ variant: "success", description: "메시지 자동 발송과 선택한 규칙을 켰어요" });
      }
    } catch (error) {
      if (isParentDisabledConflict(error)) {
        await showParentDisabledConflict();
      }
      const message = isParentDisabledConflict(error)
        ? PARENT_DISABLED_RETRY_MESSAGE
        : getUserErrorMessage(error, "규칙을 켜지 못했어요. 잠시 후 다시 시도해 주세요");
      setParentActivationError(message);
    } finally {
      parentActivationPendingRef.current = false;
      setIsParentActivationPending(false);
    }
  };

  const handleBackToRuleList = () => {
    if (isGroupSavePending) return;
    setIsRuleDetailDismissed(true);
    setSelectedRuleId(null);
  };

  const handleSave = async () => {
    if (isGroupSavePending || isRuleEditingBlocked || isRuleAccessUnconfirmed || isDetailLoading || isSelectedSystemRule || !branchId || !isBranchContextAligned(branchId)) return;
    if (!isTriggerDispatchAvailable) {
      await refreshMessageAutomationState();
      toast({ variant: "destructive", description: PARENT_DISABLED_RETRY_MESSAGE });
      return;
    }
    const dto = normalizeDto(formState);

    if (unsupportedRequiredCustomVariables.length > 0) {
      toast({
        variant: "destructive",
        description: "자동 입력할 수 없는 필수 변수가 있어 규칙을 저장할 수 없어요",
      });
      return;
    }

    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(dto.sendTime ?? "")) {
      toast({ variant: "destructive", description: "발송 시각을 입력해 주세요 (한국 시간)." });
      return;
    }

    if (!dto.name.trim()) {
      toast({ variant: "destructive", description: "규칙 이름을 입력해 주세요" });
      return;
    }

    if ((dto.offsetType === "BEFORE_DAYS" || dto.offsetType === "AFTER_DAYS") && (!dto.offsetDays || dto.offsetDays < 1)) {
      toast({ variant: "destructive", description: "일수는 1 이상이어야 해요" });
      return;
    }

    if (dto.isActive && isTriggerDispatchOff) {
      await refreshMessageAutomationState();
      toast({ variant: "destructive", description: PARENT_DISABLED_RETRY_MESSAGE });
      return;
    }

    if (isGroupEditor && !isGroupMappingValid) { setGroupError("각 수신 대상의 발송 템플릿을 선택해 주세요."); return; }
    const capturedBranch = branchId;
    try {
      if (isGroupEditor) {
        const saved = selectedGroup
          ? await groupMutations.update.mutateAsync({ id: selectedGroup.id, draft: { ...groupDraft(), expectedVersion: groupDraftBaseline?.version ?? selectedGroup.version } })
          : await groupMutations.create.mutateAsync(groupDraft());
        if (currentBranchRef.current !== capturedBranch) return;
        if (!saved.isActive) setStatusFilter("inactive");
        setGroupDraftSource({ selectionKey: `${capturedBranch}:${saved.id}`, group: saved });
        setFormState(toFormState(toGroupRule(saved), isTriggerDispatchOff ? false : undefined));
        setRecipientMode(saved.recipientMode);
        setRecipientTemplates({ ...saved.recipientTemplates });
        setGroupPreview(null);
        setFormOwnerKey(`${capturedBranch}:${saved.id}`);
        setSelectedRuleId(saved.id); setGroupError(null);
        toast({ variant: "success", description: "발송 규칙을 저장했어요" });
      } else if (selectedRuleId === "new" || !selectedRule) {
        const created = await createMutation.mutateAsync({
          ...dto,
          isActive: triggerDispatchActive === true ? dto.isActive : false,
        });
        if (!created.isActive) {
          setStatusFilter("inactive");
        }
        setSelectedRuleId(created.id);
        toast({ variant: "success", description: "발송 규칙을 만들었어요" });
      } else {
        await updateMutation.mutateAsync({ id: selectedRule.id, dto });
        await queryClient.invalidateQueries({ queryKey: ["message-trigger-rule-groups", branchId] });
        toast({ variant: "success", description: "발송 규칙을 저장했어요" });
      }
    } catch (error) {
      if (isParentDisabledConflict(error)) {
        await showParentDisabledConflict();
        return;
      }
      if (currentBranchRef.current !== capturedBranch) return;
      setGroupError(getErrorStatus(error) === 409 ? "다른 곳에서 규칙이 변경됐어요. 초안을 보존했으니 새로고침 후 확인해 주세요." : getUserErrorMessage(error, "발송 규칙을 저장하지 못했어요"));
      toast({ variant: "destructive", description: "발송 규칙을 저장하지 못했어요" });
    }
  };

  const handleDelete = async () => {
    if (isGroupSavePending || isRuleEditingBlocked || isRuleAccessUnconfirmed || isDetailLoading || isSelectedSystemRule) return;
    if (!selectedRule || selectedRule.isDefault) return;
    try {
      if (selectedGroup) await groupMutations.remove.mutateAsync(selectedGroup.id);
      else { await deleteMutation.mutateAsync(selectedRule.id); await queryClient.invalidateQueries({ queryKey: ["message-trigger-rule-groups", branchId] }); }
      setSelectedRuleId(null);
      toast({ variant: "success", description: "발송 규칙을 삭제했어요" });
    } catch {
      toast({ variant: "destructive", description: "발송 규칙을 삭제하지 못했어요" });
    }
  };
  // One tree for both the loading and the loaded detail: the DetailPanel renders it either way
  // (loadingContent === children), so the frame's DOM persists and only the values change.
  const detailBody = (
hasVisibleDetailPanel && !isTriggerRulesLocked ? (
              <DetailTabPanels
                insetPanels
                activeTab={activeDetailTab}
                dataComponent={component("trigger-rules-detail-tabpanes")}
                panelDataComponent={component("template-detail-pane")}
                className="flex min-h-0 flex-1"
                trackClassName="min-h-0 flex-1"
                panelClassName="h-full min-h-0"
                panels={[
                  {
                    key: "settings",
                    children: (
                      <SteppedWizardPanelContent
                        dataComponent={component("trigger-rules-form")}
                        flattenStepContent
                        className="py-0"
                        stepContentClassName="justify-start gap-4"
                      >
                        <PendingValueSlot
                          pending={isDetailLoading}
                          label="규칙 이름을 불러오는 중"
                          dataComponent={component("trigger-rules-name-slot")}
                        >
                          <TitleTextInputMolecule
                            id="trigger-rule-name"
                            label="규칙 이름"
                            value={isDetailLoading ? "" : formState.name}
                            disabled={isSelectedSystemRule || isRuleFormLocked}
                            onValueChange={(value) =>
                              setFormState((current) => ({ ...current, name: value }))
                            }
                            placeholder={isDetailLoading ? undefined : "예: 서비스 시작 7일 전 고객 안내"}
                            dataComponent={component("trigger-rules-name")}
                          />
                        </PendingValueSlot>

                        {(hasTemplateCatalog || isCatalogValuePending) && selectedReminderRulePresentation ? (
                          // A reminder has no event row; its place stays so selecting it after the form loaded
                          // as another rule moves nothing. Nothing in it is readable or reachable.
                          <div
                            aria-hidden="true"
                            className="pointer-events-none invisible"
                            data-component={component("trigger-rules-reminder-event-space")}
                          >
                            <TitleSelectMolecule
                              id="trigger-rule-reminder-event-space"
                              label={"\u00a0"}
                              value=""
                              options={[]}
                              disabled
                              onValueChange={() => undefined}
                            />
                          </div>
                        ) : null}

                        {(hasTemplateCatalog || isCatalogValuePending) && !selectedReminderRulePresentation ? (
                          <PendingValueSlot
                            pending={isCatalogValuePending}
                            label="이벤트 기준을 불러오는 중"
                            dataComponent={component("trigger-rules-event-slot")}
                          >
                          <TitleSelectMolecule
                            id="trigger-rule-event"
                            label="이벤트 기준"
                            value={isCatalogValuePending ? "" : formState.eventType}
                            options={eventOptions.map((option) => ({
                              label: option.label,
                              value: option.value,
                            }))}
                            disabled={isSelectedDedicatedRule || isRuleFormLocked || isCatalogValuePending}
                            onValueChange={(value) => {
                              const nextEventType = value as TriggerEventType;
                              const nextRecipient =
                                getRecipientTypesForEvent(nextEventType)[0] ?? formState.recipientType;
                              const nextOffset = OFFSET_OPTIONS[nextEventType][0].value;

                              setFormState((current) => ({
                                ...current,
                                eventType: nextEventType,
                                recipientType: nextRecipient,
                                offsetType: nextOffset,
                                offsetDays: nextOffset === "BEFORE_DAYS" || nextOffset === "AFTER_DAYS" ? 1 : 0,
                              }));
                            }}
                            dataComponent={component("trigger-rules-event")}
                            triggerDataComponent={component("trigger-rules-event-select")}
                          />
                          </PendingValueSlot>
                        ) : null}

                        {selectedReminderRulePresentation ? (
                          <TitleSelectMolecule
                            id="trigger-rule-reminder-timing"
                            label="발송 시점"
                            value="timing"
                            options={[{ label: selectedReminderRulePresentation.timing, value: "timing" }]}
                            disabled
                            onValueChange={() => undefined}
                            dataComponent={component("trigger-rules-reminder-timing")}
                            triggerDataComponent={component("trigger-rules-reminder-timing-select")}
                          />
                        ) : (
                        <PendingValueSlot
                          pending={isDetailLoading}
                          label="발송 시점을 불러오는 중"
                          dataComponent={component("trigger-rules-offset-slot")}
                        >
                        <TitleSelectMolecule
                          id="trigger-rule-offset"
                          label="발송 시점"
                          value={isDetailLoading ? "" : formState.offsetType}
                          options={OFFSET_OPTIONS[formState.eventType]}
                          disabled={isSelectedDedicatedRule || isRuleFormLocked}
                          onValueChange={(value) => {
                            const nextOffsetType = value as TriggerOffsetType;

                            setFormState((current) => ({
                              ...current,
                              offsetType: nextOffsetType,
                              offsetDays:
                                nextOffsetType === "BEFORE_DAYS" || nextOffsetType === "AFTER_DAYS"
                                  ? Math.max(current.offsetDays || 1, 1)
                                  : 0,
                            }));
                          }}
                          dataComponent={component("trigger-rules-offset")}
                          triggerDataComponent={component("trigger-rules-offset-select")}
                        />
                        </PendingValueSlot>
                        )}

                        {selectedReminderRulePresentation ? (
                          <TitleSelectMolecule
                            id="trigger-rule-reminder-recipient"
                            label="수신 대상"
                            value="recipient"
                            options={[{ label: selectedReminderRulePresentation.recipient, value: "recipient" }]}
                            disabled
                            onValueChange={() => undefined}
                            dataComponent={component("trigger-rules-reminder-recipient")}
                            triggerDataComponent={component("trigger-rules-reminder-recipient-select")}
                          />
                        ) : hasTemplateCatalog || isCatalogValuePending ? (
                          <PendingValueSlot
                            pending={isCatalogValuePending}
                            label="수신 대상을 불러오는 중"
                            dataComponent={component("trigger-rules-recipient-slot")}
                          >
                          <TitleSelectMolecule
                            id="trigger-rule-recipient"
                            label="수신 대상"
                            value={isCatalogValuePending ? "" : isGroupEditor ? recipientMode : formState.recipientType}
                            options={recipientOptions}
                            disabled={isSelectedDedicatedRule || isRuleFormLocked || isCatalogValuePending}
                            onValueChange={(value) => {
                              if (isGroupEditor) { const mode = value as MessageTriggerRecipientMode; setRecipientMode(mode); setRecipientTemplates({}); setFormState((current) => ({ ...current, recipientType: expandRecipientMode(mode)[0] })); }
                              else setFormState((current) => ({ ...current, recipientType: value as TriggerRecipientType }));
                            }}
                            dataComponent={component("trigger-rules-recipient")}
                            triggerDataComponent={component("trigger-rules-recipient-select")}
                          />
                          </PendingValueSlot>
                        ) : null}

                        <PendingValueSlot
                          pending={isDetailLoading}
                          label="대상 고객 상태를 불러오는 중"
                          dataComponent={component("trigger-rules-target-client-status-slot")}
                        >
                        <TitleSelectMolecule
                          id="trigger-rule-target-client-status"
                          label="대상 고객 상태"
                          value={isDetailLoading ? "" : formState.targetClientStatus}
                          options={TARGET_CLIENT_STATUS_OPTIONS}
                          disabled={isSelectedSystemRule || isRuleFormLocked}
                          onValueChange={(value) =>
                            setFormState((current) => ({
                              ...current,
                              targetClientStatus: value as MessageTriggerTargetClientStatus,
                            }))
                          }
                          dataComponent={component("trigger-rules-target-client-status")}
                          triggerDataComponent={component("trigger-rules-target-client-status-select")}
                        />
                        </PendingValueSlot>

                        <InfoCard
                          title="실패 시 재전송"
                          description="일시적인 발송 실패를 5분 간격으로 최대 3번 다시 보냅니다."
                          data-component={component("trigger-rules-retry-on-failure")}
                          className="md:col-span-2"
                        >
                          <InfoRow
                            data-component={component("trigger-rules-retry-on-failure-toggle")}
                            label="실패 시 재전송"
                            value={(
                              <PendingValueSlot
                                variant="inline"
                                pending={isDetailLoading}
                                label="재전송 설정을 불러오는 중"
                                dataComponent={component("trigger-rules-retry-on-failure-slot")}
                              >
                                <Switch
                                  aria-label="실패 시 재전송"
                                  checked={isDetailLoading ? false : formState.retryOnFailure ?? DEFAULT_MESSAGE_TRIGGER_RETRY_ON_FAILURE}
                                  disabled={isSelectedSystemRule || isRuleFormLocked}
                                  onCheckedChange={(checked) =>
                                    setFormState((current) => ({ ...current, retryOnFailure: checked }))
                                  }
                                />
                              </PendingValueSlot>
                            )}
                          />
                        </InfoCard>

                        {isTemplateCatalogFailed ? (
                          <QueryErrorState
                            dataComponent={component("trigger-rules-template-catalog-error")}
                            size="inline"
                            title="템플릿 정보를 불러오지 못했습니다"
                            onRetry={() => void templateQuery.refetch()}
                            isRetrying={templateQuery.isFetching}
                            className="md:col-span-2"
                          />
                        ) : (
                          <PendingValueSlot
                            pending={isCatalogValuePending}
                            label={isDetailLoading ? "발송 템플릿을 불러오는 중" : "템플릿 정보를 불러오는 중"}
                            dataComponent={component("trigger-rules-template-slot")}
                          >
                          <TitleSelectMolecule
                            id="trigger-rule-template"
                            label="발송 템플릿"
                            value={isCatalogValuePending ? "" : isGroupEditor ? commonTemplateKey : formState.templateKey}
                            options={visibleTemplates
                              .filter((template) => !isServiceRecordReminderRuleTemplateKey(template.key)
                                || template.key === selectedRule?.templateKey)
                              .map((template) => ({
                              ...getTemplateOptionPresentation(
                                template,
                                formState.eventType,
                                formState.recipientType,
                              ),
                              value: template.key,
                            }))}
                            disabled={isSelectedDedicatedRule || isRuleFormLocked || isTemplateCatalogLoading}
                            onValueChange={(value) => {
                              setFormState((current) => ({ ...current, templateKey: value as TriggerTemplateKey }));
                              if (isGroupEditor) setRecipientTemplates((current) => ({ ...current, ...Object.fromEntries(expandedRecipients.filter((role) => deriveAvailableTemplates(automaticChannelTemplates, formState.eventType, role).some((template) => template.key === value)).map((role) => [role, value as TriggerTemplateKey])) }));
                            }}
                            dataComponent={component("trigger-rules-template")}
                            triggerDataComponent={component("trigger-rules-template-select")}
                          />
                          </PendingValueSlot>
                        )}

                        {/* Timing fields follow the common fields so a rule whose kind has none (IMMEDIATE) never
                            shifts what is above them; they stay mounted with their labels while a rule loads. */}
                        {showSendTimeRow && selectedReminderRulePresentation ? (
                          <div
                            aria-hidden="true"
                            className="pointer-events-none invisible"
                            data-component={component("trigger-rules-reminder-send-time-space")}
                          >
                            <TitleTextInputMolecule
                              id="trigger-rule-reminder-send-time-space"
                              label={"\u00a0"}
                              type="time"
                              value=""
                              disabled
                              tabIndex={-1}
                              onValueChange={() => undefined}
                            />
                          </div>
                        ) : null}

                        {showSendTimeRow && !selectedReminderRulePresentation ? (
                          <PendingValueSlot
                            pending={isDetailLoading}
                            label="발송 시각을 불러오는 중"
                            dataComponent={component("trigger-rules-send-time-slot")}
                          >
                            <TitleTextInputMolecule
                              id="trigger-rule-send-time"
                              label="발송 시각 (한국 시간)"
                              type="time"
                              step={60}
                              value={isDetailLoading ? "" : formState.sendTime ?? "09:00"}
                              disabled={isSelectedSystemRule || isRuleFormLocked}
                              onValueChange={(sendTime) => setFormState((current) => ({ ...current, sendTime }))}
                              dataComponent={component("trigger-rules-send-time-slot_field")}
                              inputDataComponent={component("trigger-rules-send-time-slot_field_input")}
                            />
                          </PendingValueSlot>
                        ) : null}

                        {showOffsetDaysRow ? (
                          <PendingValueSlot
                            pending={isDetailLoading}
                            label="기준 일수를 불러오는 중"
                            dataComponent={component("trigger-rules-offset-days-slot")}
                          >
                            <TitleTextInputMolecule
                              id="trigger-rule-offset-days"
                              label="기준 일수"
                              type="number"
                              min={1}
                              value={isDetailLoading ? "" : formState.offsetDays || 1}
                              disabled={isRuleFormLocked}
                              onValueChange={(value) =>
                                setFormState((current) => ({
                                  ...current,
                                  offsetDays: Math.max(Number(value || 1), 1),
                                }))
                              }
                              dataComponent={component("trigger-rules-offset-days-slot_field")}
                              inputDataComponent={component("trigger-rules-offset-days-slot_field_input")}
                            />
                          </PendingValueSlot>
                        ) : null}

                        {/* Group-only section sits after every common field and timing field, so its arrival never
                            shifts a field above it; while the rule loads its rows wait behind skeletons. */}
                        {isGroupEditor ? <FormSection title="대상별 발송 템플릿" data-component={component("trigger-rules-role-templates")}>
                          {isRoleSourceKnown && roleMode !== "CLIENT" && ["SERVICE_START", "SERVICE_END"].includes(roleEventType) ? <p>제공인력 발송은 배정 일정 기준입니다.</p> : null}
                          {roleRecipients.map((role) => {
                            const roleSlot = `${component("trigger-rules-role-templates")}_body_${role.toLowerCase().replaceAll("_", "-")}`;
                            return (
                            <PendingValueSlot
                              key={role}
                              pending={isCatalogValuePending}
                              label="대상별 발송 템플릿을 불러오는 중"
                              dataComponent={roleSlot}
                            >
                              <TitleSelectMolecule
                                id={`trigger-template-${role}`}
                                label={`${role === "CLIENT" ? "고객" : role === "PRIMARY_EMPLOYEE" ? "주제공인력" : "보조제공인력"} 템플릿`}
                                value={isCatalogValuePending ? "" : recipientTemplates[role] ?? ""}
                                disabled={isRuleFormLocked || isCatalogValuePending}
                                options={deriveAvailableTemplates(automaticChannelTemplates, roleEventType, role).map((template) => ({ value: template.key, label: template.name }))}
                                onValueChange={(value) => setRecipientTemplates((current) => ({ ...current, [role]: value as TriggerTemplateKey }))}
                                dataComponent={`${roleSlot}_field`}
                              />
                            </PendingValueSlot>
                            );
                          })}
                          {!isDetailLoading && !isGroupMappingValid ? <p role="alert">각 수신 대상의 발송 템플릿을 선택해 주세요.</p> : null}
                          {!isDetailLoading && groupError ? <p role="alert">{groupError}</p> : null}
                        </FormSection> : null}

                        {!isDetailLoading && isClientGreetingRule ? (
                          <InfoCard
                            title="추가 발송 조건"
                            description={(
                              // Every possible line shares one grid cell, so the cell is always as tall as the longest
                              // line at the current width; only the line for the current state is shown, and the rest
                              // stay hidden from sight and from assistive tech. No state change reflows the card.
                              <span
                                data-component={`${clientRegistrationCardPath}_head_caption_lines`}
                                className="grid"
                              >
                                {clientRegistrationDescriptions.map(({ key, text }) => (
                                  <span
                                    key={key}
                                    data-line={key}
                                    aria-hidden={key === activeClientRegistrationDescription ? undefined : true}
                                    className={`col-start-1 row-start-1${key === activeClientRegistrationDescription ? "" : " invisible"}`}
                                  >
                                    {text}
                                  </span>
                                ))}
                              </span>
                            )}
                            data-component={clientRegistrationCardPath}
                            className="md:col-span-2"
                          >
                            <div className="-mt-1">
                              {!isClientRegistrationPolicyLoading && isClientRegistrationPolicyError ? (
                                <>
                                  <InfoRow
                                    data-component={`${clientRegistrationBodyPath}_error`}
                                    label="상태"
                                    value="설정 정보를 불러오지 못했어요."
                                  />
                                  <div className="mt-3 flex justify-end">
                                    <Button
                                      type="button"
                                      variant="neutral"
                                      size="sm"
                                      onClick={() => void refetchClientRegistrationPolicy()}
                                      data-component={`${clientRegistrationBodyPath}_retry`}
                                    >
                                      다시 시도
                                    </Button>
                                  </div>
                                </>
                              ) : (
                                <InfoRow
                                  data-component={clientRegistrationRowPath}
                                  label="전자문서 자동 등록 고객에게도 발송"
                                  value={(
                                    <PendingValueSlot
                                      variant="inline"
                                      pending={isClientRegistrationPolicyLoading}
                                      label="고객 자동 등록 설정을 불러오는 중"
                                      dataComponent={`${clientRegistrationRowPath}_value_slot`}
                                    >
                                      <Switch
                                        aria-label="전자문서 자동 등록 고객에게도 발송"
                                        // While the policy loads the switch only holds its place: it is out of the
                                        // accessibility tree and focus order, and the slot's status exposes "loading".
                                        aria-hidden={isClientRegistrationPolicyLoading ? true : undefined}
                                        tabIndex={isClientRegistrationPolicyLoading ? -1 : undefined}
                                        checked={isClientRegistrationPolicyLoading ? false : clientRegistrationPolicy?.greetingOnAutoRegistration === true}
                                        disabled={isRuleFormLocked || isClientRegistrationPolicyLoading || clientRegistrationPolicy === undefined || updateClientRegistrationPolicyMutation.isPending}
                                        onCheckedChange={(checked) => {
                                          if (isRuleFormLocked || isClientRegistrationPolicyLoading) return;
                                          updateClientRegistrationPolicyMutation.mutate({ greetingOnAutoRegistration: checked });
                                        }}
                                      />
                                    </PendingValueSlot>
                                  )}
                                />
                              )}
                            </div>
                          </InfoCard>
                        ) : null}

                        {!isDetailLoading && hasTemplateCatalog ? (
                          <InfoCard
                            title="필수 자동 입력 정보"
                            description={requiredTemplateVariables.length > 0
                              ? "발송 전에 아래 정보가 준비되어 있는지 확인해 주세요."
                              : "이 템플릿은 추가 정보 없이 발송할 수 있습니다."}
                            data-component={component("trigger-rules-required-variables")}
                            className="md:col-span-2"
                          >
                            <div
                              data-component={component("trigger-rules-required-variables-content")}
                              data-slot="required-variables-content"
                              className="grid gap-[calc(12px*var(--glint-ui-scale,1))]"
                            >
                              <p
                                data-component={component("trigger-rules-required-variables-guidance")}
                                data-slot="required-variables-guidance"
                                className="text-[calc(12px*var(--glint-ui-scale,1))] leading-relaxed text-v3-text-muted"
                              >
                                {requiredTemplateVariables.length > 0
                                  ? "고객 정보에서 자동으로 입력되며, 필수값이 비어 있으면 잘못된 메시지 대신 발송이 안전하게 중단돼요."
                                  : "추가 입력 없이 저장된 메시지 내용 그대로 발송됩니다."}
                                {selectedTemplateKeys.includes("PRICE_INFO")
                                  ? " 비용 안내는 고객의 관할 지역과 계좌 정보가 모두 필요합니다."
                                  : ""}
                              </p>
                              {requiredTemplateVariables.length > 0 ? (
                                <div
                                  data-component={component("trigger-rules-required-variable-list")}
                                  data-slot="required-variable-list"
                                  className="flex flex-wrap gap-[calc(8px*var(--glint-ui-scale,1))]"
                                >
                                  {requiredTemplateVariables.map((variable) => (
                                    <Badge
                                      key={variable.key}
                                      variant="outline"
                                      data-component={component(`trigger-rules-required-variable-${variable.key}`)}
                                    >
                                      {variable.label}
                                    </Badge>
                                  ))}
                                </div>
                              ) : null}
                              {unsupportedRequiredCustomVariables.length > 0 ? (
                                <p
                                  data-component={component("trigger-rules-required-custom-variable-warning")}
                                  data-slot="required-custom-variable-warning"
                                  className="text-[calc(12px*var(--glint-ui-scale,1))] leading-relaxed text-v3-burgundy"
                                >
                                  자동 입력 출처가 없는 필수 변수(
                                  {unsupportedRequiredCustomVariables.map((variable) => variable.label).join(", ")}
                                  )가 있어 이 규칙을 저장할 수 없습니다. 템플릿 변수를 기본 고객 정보에 연결해 주세요.
                                </p>
                              ) : null}
                            </div>
                          </InfoCard>
                        ) : null}
                      </SteppedWizardPanelContent>
                    ),
                  },
                  {
                    key: "preview",
                    className: "flex min-h-0 justify-center",
                    children: isDetailLoading ? (
                      <div
                        data-component={component("trigger-rules-preview-pending")}
                        role="status"
                        aria-label="발송 규칙 미리보기를 불러오는 중"
                        className="flex h-full min-h-0 w-full justify-center"
                      >
                        <Skeleton className="h-full min-h-[320px] w-[min(100%,280px)] rounded-[24px] bg-v3-dim-white" />
                      </div>
                    ) : isGroupEditor ? (
                      <FormSection title="실제 수신자 미리보기" description="현재 지점의 고객과 배정 일정을 기준으로 초안을 확인합니다. 발송이나 예약을 만들지 않습니다." data-component={component("trigger-rules-server-preview")}>
                        <Button data-component={component("trigger-rules-server-preview_action")} type="button" variant="neutral" disabled={isGroupEditorLocked || isRuleEditingBlocked || !validGroupPreview || groupMutations.preview.isPending} onClick={() => void handleGroupPreview()}>수신자 미리보기</Button>
                        {!isGroupMappingValid ? <p role="alert">각 수신 대상의 발송 템플릿을 선택해 주세요.</p> : null}
                        {groupError ? <p role="alert">{groupError}</p> : null}
                        {groupPreview ? <div data-component={component("trigger-rules-server-preview_result")}>
                          <p>{groupPreview.complete ? "미리보기 완료" : "대상이 많거나 일부 정보를 확인할 수 없어 미리보기가 완전하지 않습니다"} · 발송 가능 {groupPreview.count}건</p>
                          {groupPreview.complete && groupPreview.recipients.length === 0 ? <p>현재 조건에 해당하는 고객이나 배정 일정이 없습니다.</p> : null}
                          {groupPreview.recipients.map((recipient, index) => <InfoCard key={`${recipient.ruleId}-${recipient.employeeScheduleId}-${recipient.recipientType}-${index}`} title={`${RECIPIENT_LABELS[recipient.recipientType]} · ${recipient.recipientName ?? "수신자 없음"}`} data-component={component(`trigger-rules-server-preview_result_recipient-${index}`)}>
                            <InfoRow label="수신자" value={`${recipient.recipientName ?? "없음"} · ${recipient.recipientPhone ?? "번호 없음"}`} />

                            <InfoRow label="템플릿" value={visibleTemplates.find((template) => template.key === recipient.templateKey)?.name ?? "템플릿 확인 필요"} />
                            <InfoRow label="본문" value={recipient.body ?? "없음"} />
                            <InfoRow label="건수" value={`${recipient.count}건`} />
                            <InfoRow label="발송 시각" value={formatPreviewTime(recipient.scheduledFor)} />
                            <InfoRow label="기준" value={`${PREVIEW_ANCHOR_LABELS[recipient.anchorSource]} · ${recipient.anchorDate ?? "기준 날짜 없음"}`} />
                            <InfoRow label="상태" value={PREVIEW_OUTCOME_LABELS[recipient.outcome]} />
                            <InfoRow label="사유" value={formatPreviewReason(recipient.reason)} />
                          </InfoCard>)}
                        </div> : null}
                      </FormSection>
                    ) : (
                      <MessagePhonePreview
                        className="h-full min-h-0 overflow-hidden py-0"
                        content={selectedTemplateMessage}
                        templateName={selectedTemplate?.name ?? "발송 템플릿"}
                        headline={selectedTemplate?.name ?? "발송 템플릿"}
                        subtitle={selectedTemplate?.description ?? selectedSystemTemplate?.description ?? "선택한 발송 템플릿 미리보기입니다."}
                        dataComponentPrefix={component("phone-preview")}
                        panelDataComponent={component("template-preview-phone-panel")}
                      />
                    ),
                  },
                ]}
              />
              ) : null
  );

  return (
    <section
      data-component={dataComponent}
      data-slot="trigger-rules"
      className="flex h-full min-h-0 flex-1 flex-col"
    >
      <div
        data-component={component("layout")}
        data-slot="trigger-rules-layout"
        className="flex h-full min-h-0 flex-1 flex-col"
      >
        <SplitLayout data-component={splitBase}
          hasSelection={hasVisibleDetailPanel}
          onBack={handleBackToRuleList}
          onModeChange={setSplitLayoutMode}
        >
          <ListPanel data-component={listBase}
            {...TRIGGER_RULE_PANEL_CHROME.list}
            activeTab={statusFilter}
            onTabChange={isTriggerRulesLocked || isGroupSavePending ? undefined : (value) => setStatusFilter(value as RuleStatusFilter)}
            disabled={isTriggerRulesLocked}
            disabledOverlay={isTriggerRulesLocked ? (
              <MessageApprovalRequiredNotice dataComponent={component("trigger-rules-disabled-copy")} />
            ) : undefined}
            headerActions={(
              <fieldset
                className="min-w-0"
                disabled={isLoading || isRuleEditingBlocked || isGroupSavePending || !isTriggerDispatchAvailable}
              >
                <HeaderActionButton
                  icon={Plus}
                  label="새 규칙"
                  onClick={handleCreateNew}
                  data-component={`${listBase}_top-area_header_actions_new-rule`}
                  className="disabled:cursor-default disabled:opacity-60"
                />
              </fieldset>
            )}
            subHeader={(
              <div
                data-component={policyStatusBase}
                data-slot="policy-status"
                className={TRIGGER_RULE_PANEL_CHROME.policyStatusClassName}
              >
                <span data-component={`${policyStatusBase}_label`}>자동 발송</span>
                {isMessageAutomationPoliciesLoading ? (
                  <LoadingState
                    inline
                    label="이 지점의 메시지 자동 발송 설정을 불러오는 중"
                    data-component={`${policyStatusBase}_progress`}
                  />
                ) : !isTriggerDispatchAvailable ? (
                  <>
                    <span role="alert" data-component={`${policyStatusBase}_error`}>
                      설정 정보를 불러오지 못했어요.
                    </span>
                    <Button
                      type="button"
                      variant="neutral"
                      size="sm"
                      className="shrink-0"
                      loading={isMessageAutomationPoliciesFetching}
                      loadingLabel="다시 시도 중"
                      onClick={() => void refreshMessageAutomationState()}
                      data-component={`${policyStatusBase}_retry`}
                    >
                      다시 시도
                    </Button>
                  </>
                ) : (
                  <span role="status" data-component={`${policyStatusBase}_result`}>
                    {isTriggerDispatchOff ? "꺼짐" : "켜짐"}
                  </span>
                )}
              </div>
            )}
          >
            <>
              {isRulesRefreshFailed && !isTriggerRulesLocked ? (
                <QueryErrorState
                  dataComponent={component("trigger-rules-refresh-error")}
                  size="inline"
                  title="최신 정보를 불러오지 못했습니다"
                  onRetry={() => void refetchMessageTriggerRules()}
                  isRetrying={isRulesQueryFetching}
                />
              ) : null}
              {/* Both frames stay mounted at one size for loading, empty, failed and any number of rules. */}
              <div data-component={`${listBase}_content_rules`} className="relative pb-2">
                <AnimatedSlotList<RuleListItem>
                  data-component={`${listBase}_content_rules_slots`}
                  itemDataComponent={`${listBase}_content_rules_slots_rule`}
                  items={listItems}
                  isLoading={isLoading}
                  loadingCount={TRIGGER_RULE_PANEL_CHROME.loadingCount}
                  // Rows past the frame overflow it into the panel's scroll area. The trailing pseudo-element adds the 8px
                  // gap after the last of them that the wrapper's padding gives a row sitting inside the frame.
                  className={cn(
                    "space-y-2",
                    TRIGGER_RULE_PANEL_CHROME.slotsFrameClassName,
                    listItems.length > TRIGGER_RULE_PANEL_CHROME.loadingCount && "after:shrink-0",
                  )}
                  slotClassName="shrink-0"
                  getSlotState={({ item, isLoading: slotLoading }) => ({
                    isActive: !slotLoading && item?.id === effectiveSelectedRuleId,
                    isInteractive: !slotLoading && Boolean(item),
                  })}
                  onSlotClick={(item) => {
                    handleRuleSelect(item.id);
                  }}
                  render={({ item }) => {
                    if (!item) return null;

                    return (
                      <AnimatedSlotListItemContent
                        data-component={`${listBase}_content_rules_slots_rule`}
                        icon={item.icon}
                        title={item.title}
                        subtitle={item.subtitle}
                        status={
                          <Switch
                            aria-label={`${item.title} 활성화`}
                            checked={item.active}
                            disabled={
                              isRuleEditingBlocked ||
                              item.rule.isLockedByGlobal === true ||
                              isGroupSavePending ||
                              updateMutation.isPending ||
                              branchActivationMutation.isPending ||
                              parentActivationMutation.isPending ||
                              isParentActivationPending ||
                              !isTriggerDispatchAvailable ||
                              (isTriggerDispatchOff && !isAdminOrOwner)
                            }
                            onClick={(event) => event.stopPropagation()}
                            onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}
                            onCheckedChange={(checked) => {
                              void handleRuleActiveToggle(item.rule, checked);
                            }}
                            className="ml-auto shrink-0"
                          />
                        }
                      />
                    );
                  }}
                />
                {!isLoading && listItems.length === 0 && !isTriggerRulesLocked ? (
                  <div data-slot="rules-state" className="absolute inset-x-0 top-0 bottom-2 flex items-center justify-center">
                    {isRulesLoadFailed ? (
                      <QueryErrorState
                        dataComponent={component("trigger-rules-load-error")}
                        size="panel"
                        onRetry={() => void refetchMessageTriggerRules()}
                        isRetrying={isRulesQueryFetching}
                      />
                    ) : (
                      <ListEmptyState
                        message={statusFilter === "active" ? "활성화된 발송 규칙이 없습니다." : "비활성화된 발송 규칙이 없습니다."}
                      />
                    )}
                  </div>
                ) : null}
              </div>
            </>
          </ListPanel>

          <DetailPanel
              data-component={detailBase}
              overlay={isTriggerRulesLocked || !hasVisibleDetailPanel ? (
                <ListEmptyState
                  icon={BellRing}
                  message={isTriggerRulesLocked ? TRIGGER_RULE_APPROVAL_MESSAGE : EMPTY_SELECTION_COPY[channel]}
                  className="flex-none min-h-0"
                />
              ) : undefined}
              isLoading={isDetailLoading}
              loadingContent={detailBody}
              title={!showDetailHeader ? undefined : effectiveSelectedRuleId === "new"
                ? "새 발송 규칙"
                : selectedRule
                  ? selectedRule.name
                  : TRIGGER_RULE_PANEL_CHROME.detail.title}
              subtitle={!showDetailHeader ? undefined : isSelectedSystemRule
                ? "내용은 고정되어 있지만 이 지점에서 발송 여부를 켜고 끌 수 있는 시스템 루틴입니다."
                : TRIGGER_RULE_PANEL_CHROME.detail.subtitle}
              tabs={showDetailHeader ? (
                <DetailTabs
                  tabs={TRIGGER_RULE_PANEL_CHROME.detail.tabs}
                  activeTab={activeDetailTab}
                  onTabChange={(key) => setActiveDetailTab(key as TriggerRuleDetailTab)}
                />
              ) : undefined}
              footer={!hasVisibleDetailPanel || isTriggerRulesLocked ? undefined : isSelectedSystemRule ? (
                // A system rule has nothing to save or delete, but the footer keeps its height so the panel
                // does not resize when the rule arrives.
                <div
                  data-component={component("trigger-rules-footer-placeholder")}
                  aria-hidden="true"
                  className="invisible flex w-full items-center justify-between"
                >
                  <span className="w-1/4" />
                  <Button type="button" variant="positive" size="sm" width="sm" tabIndex={-1} disabled>
                    저장
                  </Button>
                </div>
              ) : (
                <>
                  {(isDetailLoading || selectedRule) && !selectedRule?.isDefault ? (
                    <Button
                      type="button"
                      variant="negative-outline"
                      size="sm"
                      width="sm"
                      onClick={handleDelete}
                      disabled={isGroupSavePending || isDetailLoading || isRuleAccessUnconfirmed || isRuleEditingBlocked || deleteMutation.isPending}
                      data-component={component("trigger-rules-delete")}
                    >
                      삭제
                    </Button>
                  ) : (
                    <span aria-hidden="true" className="w-1/4" />
                  )}
                  <Button
                    type="button"
                    variant="positive"
                    size="sm"
                    width="sm"
                    onClick={handleSave}
                    loading={isSaving}
                    loadingLabel="저장 중"
                    disabled={isDetailLoading || isRuleAccessUnconfirmed || !hasChanges || isSaving || (isGroupEditor && !isGroupMappingValid) || isRuleEditingBlocked || !hasTemplateCatalog || unsupportedRequiredCustomVariables.length > 0 || !isTriggerDispatchAvailable}
                    data-component={component("trigger-rules-save")}
                  >
                    저장
                  </Button>
                </>
              )}
            >
              {detailBody}
          </DetailPanel>
        </SplitLayout>
        <TwoButtonModal
          open={parentActivationRule !== null}
          onOpenChange={(open) => {
            if (open || parentActivationMutation.isPending || isParentActivationPending || parentActivationPendingRef.current) return;
            setParentActivationRule(null);
            setParentActivationError(null);
          }}
          title="이 지점의 메시지 자동 발송을 켤까요?"
          description={parentActivationRule
            ? `메시지 자동 발송과 선택한 “${parentActivationRule.name}” 규칙을 함께 켭니다. 다른 꺼진 규칙은 그대로 유지됩니다.`
            : "메시지 자동 발송과 선택한 규칙을 함께 켭니다. 다른 꺼진 규칙은 그대로 유지됩니다."}
          isDescriptionVisuallyHidden={false}
          size="detail"
          cancelLabel="취소"
          approvalLabel="확인"
          pendingLabel="처리 중"
          isPending={parentActivationMutation.isPending || isParentActivationPending}
          onApprove={() => void handleConfirmParentActivation()}
          dataComponent={component("trigger-rules-parent-activation-modal")}
        >
          {parentActivationError ? (
            <p
              role="alert"
              data-component={component("trigger-rules-parent-activation-modal-error")}
              className="text-sm text-v3-burgundy"
            >
              {parentActivationError}
            </p>
          ) : null}
        </TwoButtonModal>
      </div>
    </section>
  );
}
