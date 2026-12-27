import { readClientRecordCompletionLatch } from "infrastructure/database/utils/client-service-record-completion-latch";
import { loadClientRecordCompletion } from "infrastructure/database/utils/client-record-completion.loader";
import { SERVICE_END_NOTICE_RECEIPT_URL_TEMPLATE_VARIABLE } from "domain/constants/service-end-notice-message";
import { BranchSystemTemplateSnapshotError } from "domain/entities/branch-system-template-snapshot";
import { SmsTriggerDeliverySkipError } from "./sms-trigger-payload-enricher.registry";
import { isAutomaticRecordLinkGroup, isRecordLinkGroup, resolveRecordLinkGroup, RECORD_LINK_GROUP_CHANGED } from "./service-record-link-group-source";
import type { ServiceRecordLinkGroupService } from "./service-record-link-group.service";
import type { message_trigger_job } from "@prisma/client";
import { lockClientForScheduleWrite } from "application/policies/employee-schedule-invariants.policy";
import {
    RECEIPT_RECOVERY_PREFIX, RECEIPT_RECOVERY_REASONS, RECEIPT_RECOVERY_RECHECK_MS, RECEIPT_RECOVERY_REFUSED,
    RECEIPT_RECOVERY_WAIT_LIMIT_MS,
    isReceiptRecoveryReason, readReceiptObservation, receiptRuleSlot, type ReceiptObservation,
    RECEIPT_RECOVERY_REOPEN_LIMIT,
    type ReceiptRecoveryProof, type ReceiptRecoveryReason,
} from "domain/constants/receipt-job-recovery";
import { CanceledAutomationRetrySettingsService } from "./canceled-automation-retry-settings.service";
import { isStandaloneReceiptJob } from "domain/entities/standalone-receipt-request";
import { RECEIPT_LINK_KIND } from "domain/repositories/receipt-link-token.repository.interface";
import { parseMessageQuietHold, publicMessageVariables } from "domain/message-policy-evaluator";
import { MANUAL_SMS_TEMPLATE_KEY, MANUAL_SMS_RULE_PREFIX } from "domain/constants/message-trigger-catalog";
import { agentAutomationCoverageScope } from "application/agent/agent-automation-coverage";
import { parseAgentAutomationTaskCommitReference } from "application/agent/agent-automation-storage.schema";
import type { MessageTriggerRuleGroupPreviewResponse } from "@babyjamjam/shared/types/message";
import { agentAutomationScheduleIdentity } from "application/agent/agent-automation-consent";
import { MessageTriggerRecipientResolverService } from "./message-trigger-recipient-resolver.service";
import { CaregiverTemplateResolverService } from "./caregiver-template-resolver.service";
import { isCaregiverTriggerTemplate } from "domain/constants/message-trigger-catalog";
import type { MessageTriggerRuleGroupEntity } from "domain/entities/message-trigger-rule-group.entity";
import { ClientAutomationSourceReader, type ClientAutomationSettingsSnapshot } from "./client-automation-source.reader";
import { AgentAutomationDeliveryGateService } from "./agent-automation-delivery-gate.service";
import {
    SmsAutomationSafeguardService,
    smsAutomationSafeguardReason,
    type SmsAutomationSafeguardDecision,
    type SmsAutomationSafeguardLevel,
    type SmsAutomationSafeguardRecipient,
} from "./sms-automation-safeguard.service";
import { AgentAutomationDispatchUncertainError } from "domain/errors/agent-automation-dispatch-uncertain.error";
import { DEFAULT_SERVICE_INFO_TRIGGER, DEFAULT_CLIENT_GREETING_TRIGGER, matchesTriggerDefaults, type MessageTriggerRuleDefaults as UpsertRuleParams } from "./message-trigger-defaults";
import {
    BadRequestException,
    ConflictException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
    Optional,
    ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import { normalizeKoreanPhoneLookupKey } from "infrastructure/database/repositories/stored-phone-lookup";
import { PrismaService } from "infrastructure/database/prisma.service";
import type { ServiceRecordRevisionDispatchContext } from "@babyjamjam/shared/types/service-record";
import {
    authorizeServiceRecordDispatch,
    deriveServiceRecordDocumentSyncStatus,
    isValidServiceRecordDispatchContext,
    isRevisionDocumentDispatchAllowed,
} from "application/policies/service-record-revision-state.policy";
import type { ServiceRecordDocumentSyncFacts } from "application/policies/service-record-revision-state.policy";
import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import {
    MESSAGE_TRIGGER_TEMPLATE_CATALOG,
    EVENT_OFFSET_OPTIONS,
    EVENT_RECIPIENT_OPTIONS,
    getMessageTriggerTemplateCatalog,
    isConfigurableSmsTriggerTemplate,
    isCompatibleMessageTriggerTemplate,
    isMessageTriggerTargetClientStatus,
    MessageTriggerEventType,
    MessageTriggerOffsetType,
    MessageTriggerRecipientType,
    MessageTriggerTemplateKey,
} from "domain/constants/message-trigger-catalog";
import {
    TARGET_CLIENT_STATUS_MISMATCH_REASON,
    ruleSendPolicyFrom,
    targetClientStatusAllowsSend,
} from "application/policies/message-trigger-target-client-status.policy";
import { findUnsupportedRequiredMessageTriggerVariables } from "domain/constants/message-trigger-variable-sources";
import { codeOnlyProblemBody, problemBody } from "application/utils/problem-bodies";
import { SystemTemplateKey } from "domain/constants/system-template-registry";
import { CLIENT_DATE_AUTOMATION_CHANGED_REASON, type ClientDateAutomationScope, EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
    getClientAutomationIntentDedupeKey, getScheduleAutomationIntentDedupeKey } from "domain/constants/message-automation-intent";
import {
    isSenderApprovalCancellation,
    expiredPendingJobCancelReason,
    CLIENT_RECIPIENT_PHONE_CHANGED_REASON,
    CLIENT_TERMINATION_MESSAGE_CANCEL_REASON,
    isClientServiceDateMessageRule,
    MISSING_CATCH_UP_PREDECESSOR_CANCEL_REASON,
    MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON,
    PAST_OCCURRENCE_GRACE_MS,
    TRIGGER_JOB_PROCESSING_RECLAIM_MS,
} from "domain/constants/message-automation-policy";
import { MessageTriggerRuleEntity } from "domain/entities/message-trigger-rule.entity";
import { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import { MessageLogEntity, isLandedRetryAttempt, isRetryFamilyBlocker } from "domain/entities/message-log.entity";
import { TriggerJobDeferredError } from "domain/errors/trigger-job-deferred.error";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import { agentAutomationConcreteJobDigest, agentAutomationSourcePayload } from "./agent-automation-job-binding";
import {
    MESSAGE_TRIGGER_RULE_REPOSITORY,
    IMessageTriggerRuleRepository,
} from "domain/repositories/message-trigger-rule.repository.interface";
import {
    CLIENT_REPOSITORY,
    IClientRepository,
} from "domain/repositories/client.repository.interface";
import {
    MESSAGE_TRIGGER_RULE_BRANCH_OVERRIDE_REPOSITORY,
    IMessageTriggerRuleBranchOverrideRepository,
} from "domain/repositories/message-trigger-rule-branch-override.repository.interface";
import { isManualMessageTriggerJob, isManualMessageTriggerRule } from "domain/constants/message-trigger-job-ownership";
import { AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY, isReservedAutomationJob } from "domain/constants/agent-automation-storage";
import {
    SERVICE_RECORD_MISSED_DATES_RULE_ID,
    SERVICE_RECORD_REMINDER_RULE_ID,
    SERVICE_RECORD_REMINDER_SKIP_REASONS,
    isServiceRecordReminderRuleId,
} from "domain/constants/service-record-reminder-message";
import { SERVICE_RECORD_LINK_ENDED_REASON, SERVICE_RECORD_LINK_PRE_BOOKING_REASON, SERVICE_RECORD_LINK_RULE_ID, getServiceRecordServiceEndedAt } from "domain/constants/service-record-link-message";
import { getEffectiveClientServiceStatus } from "domain/repositories/client.repository.interface";
import { loadClientServiceStatus } from "infrastructure/database/utils/client-record-completion.loader";
import { SERVICE_STATUS, type ClientRecordCompletion } from "domain/value-objects/service-status.vo";
import {
    MESSAGE_TRIGGER_JOB_REPOSITORY,
    IMessageTriggerJobRepository,
    type MessageDispatchSelectedJob,
    type MessageTriggerJobCancellationException,
    type MessageTriggerJobReviewSnapshot,
    type ClientUpcomingMessageTriggerJobCursor,
    type ClientUpcomingMessageTriggerJobRecord,
} from "domain/repositories/message-trigger-job.repository.interface";
import {
    MESSAGE_LOG_REPOSITORY,
    IMessageLogRepository,
    type MessageHistoryPageCursor,
    type MessageHistorySource,
} from "domain/repositories/message-log.repository.interface";
import { MessageTriggerDeliveryService } from "./message-trigger-delivery.service";
import { buildSmsProviderAcceptanceFingerprint, buildSmsProviderAcceptanceKey } from "./sms-provider-acceptance.service";
import {
    SMS_DELIVERY_SNAPSHOT_VARIABLE,
    MissingSmsTemplateVariablesError,
    SmsTriggerDeliveryService,
    type SmsTriggerDeliveryPreparation,
} from "./sms-trigger-delivery.service";
import { hasColumn, hasTable } from "infrastructure/database/schema-capabilities";
import { hasApprovedReceiptSender, MessageSenderApprovalService } from "./message-sender-approval.service";
import {
    buildClientMessageRecipe, buildEmployeeAssignmentMessageRecipe,
    isMessageRecipeWithinMaterializationWindow,
    isSelectedMessageJobExpired,
    shouldSkipClientPreStartCatchUp,
    buildMessageRecipeDedupeKey, clientMessageOriginalSlot, employeeAssignmentScheduleFingerprint, formatMessageRecipeDate, getKstCalendarDate,
    isBeforeServiceEndReminder, isServiceEndNoticeHeldForRecord,
    type ClientTriggerSource, type EmployeeAssignmentScheduleSource,
} from "./message-trigger-recipes";
import { normalizePhone } from "application/utils/normalize-phone";
import { SystemSettingService } from "./system-setting.service";
import { SystemTemplateService } from "./system-template.service";
import { MessageTemplateAutomationLockService } from "./message-template-automation-lock.service";
import { MessageAutomationBranchLockService } from "./message-automation-branch-lock.service";
import {
    MessageAutomationActivationService,
    MESSAGE_AUTOMATION_PARENT_DISABLED_REASON,
} from "./message-automation-activation.service";
import { AdminAuditActor } from "./admin-audit-event.service";
import {
    MessageAutomationPastTriggerConfig,
} from "domain/entities/system-setting.entity";
import type { AgentAutomationTaskCommitReference } from "domain/entities/agent-automation-consent";

export interface MessageTriggerIntentSyncOptions {
    stableBatchAt: Date;
    preserveExisting: boolean;
    /** Internal provenance marker; a reference without this marker is ignored. */
    taskOrigin?: boolean;
    /** Digest-only reference to the task records reviewed for this materialization. */
    taskAutomationReference?: AgentAutomationTaskCommitReference;
}

type MessageTriggerRuleValidationParams = Pick<
    UpsertRuleParams,
    "eventType" | "offsetType" | "offsetDays" | "sendTime" | "recipientType" | "templateKey"
    | "targetClientStatus" | "retryOnFailure"
>;

export interface MessageTriggerRuleGroupDraft {
    name: string;
    recipientMode: MessageTriggerRuleGroupEntity["recipientMode"];
    eventType: MessageTriggerEventType;
    offsetType: MessageTriggerOffsetType;
    offsetDays?: number;
    sendTime?: string;
    targetClientStatus?: UpsertRuleParams["targetClientStatus"];
    retryOnFailure?: boolean;
    isActive?: boolean;
    recipientTemplates: Partial<Record<MessageTriggerRecipientType, MessageTriggerTemplateKey>>;
}

export interface MessageTriggerRuleGroupView extends MessageTriggerRuleGroupEntity {
    rules: MessageTriggerRuleEntity[];
    eventType: MessageTriggerEventType;
    offsetType: MessageTriggerOffsetType;
    offsetDays: number;
    sendTime: string;
    targetClientStatus: MessageTriggerRuleEntity["targetClientStatus"];
    retryOnFailure: boolean;
    isActive: boolean;
    recipientTemplates: Partial<Record<MessageTriggerRecipientType, MessageTriggerTemplateKey>>;
}

export type { ClientAutomationSettingsSnapshot } from "./client-automation-source.reader";

interface DispatchClaimedJobOptions {
    /**
     * Manual resend of a '추가 정보 필요' job (BJJ-444): claim from `needs_setup`
     * instead of `pending`, skip only the 24-hour expiry cancel, and never
     * leave the job `pending`.
     */
    resendFromNeedsSetup?: boolean;
}

export interface ResendNeedsSetupJobResult {
    id: string;
    status: MessageTriggerJobEntity["status"];
    reason: string | null;
}

type ObservedReceiptRule = Pick<ReceiptObservation, "event" | "slot"> & { epoch: Date | null };

const ORPHANED_TRIGGER_JOB_CANCEL_REASON = "Related client or schedule deleted";
const USER_REQUESTED_CANCEL_REASON = "사용자가 발송을 취소함";
const CANCEL_JOB_CONFLICT_MESSAGE = "이미 발송되었거나 취소할 수 없는 상태입니다";
// A reschedule needs more than this much lead both before (current send time)
// and after (new send time). The dispatcher's claim does not fence on
// `scheduled_for`; the repository enforces the same minute in SQL.
const RESCHEDULE_MIN_LEAD_MS = 60_000;
const RESCHEDULE_JOB_CONFLICT_MESSAGE = "1분 넘게 남은 대기 중인 문자만 바꿀 수 있어요.";
const RESCHEDULE_JOB_NOT_AUTOMATIC_MESSAGE = "자동 발송 규칙으로 만든 대기 문자만 시간을 바꿀 수 있어요.";
const RESCHEDULE_JOB_TOO_SOON_MESSAGE = "곧 발송될 예정이라 시간을 바꿀 수 없어요. 1분 넘게 남은 대기 중인 문자만 바꿀 수 있어요.";
const RESEND_JOB_CONFLICT_MESSAGE = "지금은 재전송할 수 없습니다. 자동 전송 설정과 받는 사람의 자동 문자 설정을 확인해 주세요.";
const RESEND_TARGET_CHANGED_REASON = "발송 대상 일정이 변경되어 재전송하지 않았습니다";
const RESEND_NEWER_SIBLING_REASON = "새 예약 메시지가 있어 재전송하지 않았습니다";
const CLIENT_DATA_CHANGED_CANCEL_REASON = "Client data changed";
/** Preview reason (a free string) for a client whose automatic end notice waits for the service record. */
const SERVICE_END_NOTICE_HELD_PREVIEW_REASON = "제공기록지 완성 후 발송";
const CATCH_UP_PREDECESSOR_PENDING_REASON = "보충 발송 이전 순위 job이 아직 끝나지 않음";
const MS_PER_MINUTE = 60 * 1000;
// The authorization fence only validates the current claim/source and commits
// a short CAS before any provider path opens another Prisma connection.
const CLAIM_DISPATCH_AUTHORIZATION_TIMEOUT_MS = 5_000;
const DEFAULT_OVERRIDE_REPOSITORY: IMessageTriggerRuleBranchOverrideRepository = {
    findOne: async () => null,
    findAllByBranch: async () => [],
    upsert: async (branchId, ruleId, isActive) => ({ branchId, ruleId, isActive }),
    cancelJobsForBranchRule: async () => undefined,
};

function normalizeMessageTriggerOffsetDays(
    offsetType: MessageTriggerOffsetType,
    offsetDays?: number,
): number {
    if (
        offsetType === MessageTriggerOffsetType.IMMEDIATE ||
        offsetType === MessageTriggerOffsetType.SAME_DAY
    ) {
        return 0;
    }
    return offsetDays ?? 0;
}

export function validateMessageTriggerRule(
    params: MessageTriggerRuleValidationParams,
    allowedExistingTemplateKey?: MessageTriggerTemplateKey,
): void {
    if (params.sendTime !== undefined && (typeof params.sendTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(params.sendTime))) {
        throw new BadRequestException("발송 시각은 HH:mm 형식이어야 합니다 (한국 시간).");
    }
    if (params.targetClientStatus !== undefined && !isMessageTriggerTargetClientStatus(params.targetClientStatus)) {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", {
            pointer: "/targetClientStatus",
            code: "INVALID_VALUE",
            detail: "대상 고객 상태는 all, pre_booking, waiting, active 중 하나여야 합니다.",
            location: "body",
        }));
    }
    if (params.retryOnFailure !== undefined && typeof params.retryOnFailure !== "boolean") {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", {
            pointer: "/retryOnFailure",
            code: "INVALID_VALUE",
            detail: "실패 시 재전송은 true 또는 false여야 합니다.",
            location: "body",
        }));
    }
    const template = MESSAGE_TRIGGER_TEMPLATE_CATALOG[params.templateKey];
    if (!template) {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", {
            pointer: "/templateKey",
            code: "INVALID_VALUE",
            detail: "Unknown template key",
            location: "body",
        }));
    }

    if (!template.providers.sms) {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", {
            pointer: "/templateKey",
            code: "INVALID_VALUE",
            detail: "SMS 발송 채널이 없는 템플릿입니다.",
            location: "body",
        }));
    }

    if (
        !isConfigurableSmsTriggerTemplate(params.templateKey)
        && params.templateKey !== allowedExistingTemplateKey
    ) {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", {
            pointer: "/templateKey",
            code: "INVALID_VALUE",
            detail: "일반 자동 전송 규칙에서 사용할 수 없는 템플릿입니다.",
            location: "body",
        }));
    }

    const isLegacyServiceRecipientMismatch =
        !isCaregiverTriggerTemplate(params.templateKey)
        && (params.eventType === MessageTriggerEventType.SERVICE_START
            || params.eventType === MessageTriggerEventType.SERVICE_END)
        && params.recipientType !== MessageTriggerRecipientType.CLIENT;
    if (isLegacyServiceRecipientMismatch
        || !EVENT_RECIPIENT_OPTIONS[params.eventType].includes(params.recipientType)) {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", {
            pointer: "/recipientType",
            code: "INVALID_VALUE",
            detail: "Invalid recipient for selected event type",
            location: "body",
        }));
    }

    if (!EVENT_OFFSET_OPTIONS[params.eventType].includes(params.offsetType)) {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", {
            pointer: "/offsetType",
            code: "INVALID_VALUE",
            detail: "Invalid offset type for selected event type",
            location: "body",
        }));
    }

    const normalizedOffsetDays = normalizeMessageTriggerOffsetDays(params.offsetType, params.offsetDays);
    if (
        (params.offsetType === MessageTriggerOffsetType.BEFORE_DAYS ||
            params.offsetType === MessageTriggerOffsetType.AFTER_DAYS) &&
        normalizedOffsetDays <= 0
    ) {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", {
            pointer: "/offsetDays",
            code: "INVALID_VALUE",
            detail: "Offset days must be greater than 0",
            location: "body",
        }));
    }

    if (
        !isCompatibleMessageTriggerTemplate({
            templateKey: params.templateKey,
            eventType: params.eventType,
            recipientType: params.recipientType,
        })
    ) {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", {
            pointer: "/templateKey",
            code: "INVALID_VALUE",
            detail: "Template is not compatible with the selected event and recipient",
            location: "body",
        }));
    }
}

function isPrismaUniqueViolation(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export interface UpcomingMessageTriggerJobView {
    id: string;
    ruleId: string;
    ruleName: string;
    eventType: MessageTriggerEventType | null;
    offsetType: MessageTriggerOffsetType | null;
    offsetDays: number;
    recipientType: MessageTriggerRecipientType;
    recipientPhone: string | null;
    templateKey: MessageTriggerTemplateKey;
    status: string;
    scheduledFor: Date;
    sentAt: Date | null;
    canceledAt: Date | null;
    cancelReason: string | null;
    clientId: number | null;
    employeeScheduleId: number | null;
    payload: MessageTriggerJobEntity["payload"];
    createdAt: Date;
    updatedAt: Date;
}

export interface ClientUpcomingMessageTriggerJobView {
    id: string;
    ruleName: string;
    templateKey: MessageTriggerTemplateKey;
    scheduledFor: Date;
    nextAttemptAt: Date | null;
    effectiveDueAt: Date;
    status: "pending" | "processing" | "dispatching";
    recipientType: MessageTriggerRecipientType;
    recipientName: string | null;
}

export interface MessageLogRecordView {
    resentByLogId: number | null;
    retryBlockedByLogId: number | null;
    id: number | string;
    provider: string;
    templateKey: string;
    triggerJobId: string | null;
    receiver: string;
    clientId: number | null;
    recipientPhone: string | null;
    messageBody: string;
    variables: Record<string, string>;
    status: MessageLogEntity["status"] | "canceled" | "needs_setup";
    aligoMid: string | null;
    errorMessage: string | null;
    attempts: number;
    lastAttemptAt: Date | null;
    nextRetryAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    ruleId: string | null;
    ruleName: string | null;
    eventType: MessageTriggerEventType | null;
    offsetType: MessageTriggerOffsetType | null;
    offsetDays: number;
    scheduledFor: Date | null;
    recipientType: MessageTriggerRecipientType | null;
    recipientName: string | null;
    clientName: string | null;
    employeeName: string | null;
    /**
     * Only on `needs_setup` job rows: the safeguard level that would refuse a
     * resend (null when it would pass or could not be checked).
     */
    resendBlockedBy?: SmsAutomationSafeguardLevel | null;
    /** With a recipient-level `resendBlockedBy`: the entity whose automation flag is off, when known. */
    resendBlockedRecipient?: SmsAutomationSafeguardRecipient | null;
}

export interface MessageHistoryPageView {
    items: MessageLogRecordView[];
    page: {
        snapshotAt: string;
        nextCursor: string | null;
        hasMore: boolean;
    };
}

interface MessageHistoryCandidate {
    record: MessageLogRecordView;
    source: MessageHistorySource;
    nativeId: string;
}

const MESSAGE_HISTORY_CURSOR_VERSION = 1;
const MESSAGE_HISTORY_MAX_LIMIT = 500;
const MESSAGE_HISTORY_JOB_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLIENT_HISTORY_MAX_LIMIT = 100;
const CLIENT_HISTORY_DEFAULT_LIMIT = 50;
/** Safeguard checks run per history page: at most this many jobs at a time. */
const RESEND_BLOCK_CHECK_CONCURRENCY = 5;
const CLIENT_UPCOMING_CURSOR_VERSION = 1;
const CLIENT_UPCOMING_MAX_LIMIT = 100;
const CLIENT_UPCOMING_DEFAULT_LIMIT = 50;
const CLIENT_UPCOMING_CURSOR_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

interface MessageHistoryCursorPayload {
    v: typeof MESSAGE_HISTORY_CURSOR_VERSION;
    branchId: string;
    /** Present only on cursors minted by the client-scoped history endpoint. */
    clientId?: number;
    snapshotAt: string;
    source: MessageHistorySource;
    nativeId: string;
}

interface ClientUpcomingCursorPayload {
    v: typeof CLIENT_UPCOMING_CURSOR_VERSION;
    branchId: string;
    clientId: number;
    effectiveDueAt: string;
    id: string;
}

function isMessageHistorySource(value: unknown): value is MessageHistorySource {
    return value === "log" || value === "job";
}

function parseHistoryCursorDate(value: unknown): Date | null {
    if (typeof value !== "string" || value.length === 0) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function encodeMessageHistoryCursor(payload: MessageHistoryCursorPayload): string {
    return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeMessageHistoryCursor(cursor: string, branchId: string): MessageHistoryPageCursor & {
    branchId: string;
    snapshotAt: Date;
} {
    try {
        if (cursor.length > 4096) throw new Error("cursor too long");
        const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Partial<MessageHistoryCursorPayload>;
        const snapshotAt = parseHistoryCursorDate(decoded.snapshotAt);
        if (
            decoded.v !== MESSAGE_HISTORY_CURSOR_VERSION
            || decoded.branchId !== branchId
            || !snapshotAt
            || !isMessageHistorySource(decoded.source)
            || typeof decoded.nativeId !== "string"
            || decoded.nativeId.length === 0
            || snapshotAt.getTime() > Date.now()
        ) {
            throw new Error("invalid cursor payload");
        }
        if (decoded.source === "log") {
            const numericId = Number(decoded.nativeId);
            if (!Number.isSafeInteger(numericId) || numericId <= 0 || String(numericId) !== decoded.nativeId) {
                throw new Error("invalid log cursor id");
            }
        } else if (!MESSAGE_HISTORY_JOB_UUID_PATTERN.test(decoded.nativeId)) {
            throw new Error("invalid job cursor id");
        }
        return {
            branchId,
            snapshotAt,
            source: decoded.source,
            nativeId: decoded.nativeId,
        };
    } catch {
        throw new BadRequestException("메시지 발송 기록 페이지 커서가 올바르지 않습니다.");
    }
}

/**
 * A client-scoped cursor is a history cursor that is also pinned to one client:
 * a cursor minted for client A is refused for client B even inside one branch.
 */
function decodeClientHistoryCursor(
    cursor: string,
    branchId: string,
    clientId: number,
): ReturnType<typeof decodeMessageHistoryCursor> {
    const decoded = decodeMessageHistoryCursor(cursor, branchId);
    try {
        const raw = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Partial<MessageHistoryCursorPayload>;
        if (raw.clientId !== clientId) throw new Error("cursor belongs to another client");
    } catch {
        throw new BadRequestException("메시지 발송 기록 페이지 커서가 올바르지 않습니다.");
    }
    return decoded;
}

function encodeClientUpcomingCursor(payload: ClientUpcomingCursorPayload): string {
    return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeClientUpcomingCursor(
    cursor: string,
    branchId: string,
    clientId: number,
): ClientUpcomingMessageTriggerJobCursor {
    try {
        if (cursor.length > 4096) throw new Error("cursor too long");
        const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Partial<ClientUpcomingCursorPayload>;
        const effectiveDueAt = parseHistoryCursorDate(decoded.effectiveDueAt);
        if (
            decoded.v !== CLIENT_UPCOMING_CURSOR_VERSION
            || decoded.branchId !== branchId
            || decoded.clientId !== clientId
            || !effectiveDueAt
            || typeof decoded.id !== "string"
            || !CLIENT_UPCOMING_CURSOR_ID_PATTERN.test(decoded.id)
        ) {
            throw new Error("invalid cursor payload");
        }
        return { effectiveDueAt, id: decoded.id };
    } catch {
        throw new BadRequestException("고객 알림 발송 예정 페이지 커서가 올바르지 않습니다.");
    }
}

type ClientRuleJobCandidate = {
    rule: MessageTriggerRuleEntity;
    job: MessageTriggerJobEntity;
};

type PendingJobPersistence = "handled" | "conflict" | "suppressed";

export class ClientAutomationSourceChangedError extends Error {
    constructor() {
        super("Client automation source changed before the rule could be synced");
        this.name = "ClientAutomationSourceChangedError";
    }
}

type PreProviderSendFenceResult =
    | { kind: "allow" }
    // returnedToNeedsSetup: a resend refused at the final gate went back to
    // '추가 정보 필요' instead of being canceled.
    | { kind: "stale"; reason: string; returnedToNeedsSetup?: true }
    | { kind: "lost" };

const SERVICE_RECORD_LINK_REVOKED_CANCEL_REASON = "제공기록지 링크가 철회되어 발송하지 않았습니다";

const SMS_PROVIDER_ACCEPTANCE_UNCERTAIN_REASON =
    "문자 발송 결과가 불확실하여 자동 재전송을 중단했습니다. 제공자 이력 확인 후 수동 확인이 필요합니다.";

function plannedSessionDatesFromJson(value: Prisma.JsonValue | null): Array<{
    sessionIndex: number;
    serviceDate: string;
}> {
    if (!Array.isArray(value)) return [];
    return value
        .map((entry) => {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
            const row = entry as Record<string, Prisma.JsonValue>;
            const sessionIndex = row["sessionIndex"];
            const serviceDate = row["serviceDate"];
            if (
                typeof sessionIndex !== "number"
                || !Number.isInteger(sessionIndex)
                || typeof serviceDate !== "string"
            ) return null;
            return { sessionIndex, serviceDate };
        })
        .filter((entry): entry is { sessionIndex: number; serviceDate: string } => entry !== null)
        .sort((left, right) => left.sessionIndex - right.sessionIndex);
}

function stableJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
    if (value && typeof value === "object") {
        return `{${Object.entries(value as Record<string, unknown>)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, nested]) => `${JSON.stringify(key)}:${stableJson(nested)}`)
            .join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
}

function revisionPayloadFingerprint(payload: Prisma.JsonValue | null | undefined): string | null {
    if (payload === null || payload === undefined) return null;
    return createHash("sha256").update(stableJson(payload)).digest("hex");
}

function revisionDocumentJobFacts(
    row: {
        payload: Prisma.JsonValue | null;
        payload_fingerprint: string | null;
        status: string;
        progress_step: string | null;
    } | null,
): ServiceRecordDocumentSyncFacts["revisionJob"] {
    if (!row) return null;
    const payload = row.payload;
    if (!payload || Array.isArray(payload) || typeof payload !== "object") {
        return {
            revisionId: null,
            payloadFingerprint: row.payload_fingerprint,
            status: row.status,
            progressStep: row.progress_step,
            completeness: null,
            manualReviewRequired: true,
        };
    }
    const record = payload as Record<string, Prisma.JsonValue>;
    const completeness = record["completeness"] === "complete" || record["completeness"] === "partial"
        ? record["completeness"]
        : null;
    return {
        revisionId: typeof record["revisionId"] === "string" ? record["revisionId"] : null,
        payloadFingerprint: row.payload_fingerprint,
        status: row.status,
        progressStep: row.progress_step,
        completeness,
        manualReviewRequired: record["manualReviewRequired"] === true,
    };
}

@Injectable()
export class MessageTriggerService {
    private readonly logger = new Logger(MessageTriggerService.name);
    private readonly automationSources: ClientAutomationSourceReader;
    private recordLinkGroups?: Pick<ServiceRecordLinkGroupService, "refreshForEmployee" | "schedule">;

    constructor(
        private readonly prisma: PrismaService,
        private readonly deliveryService: MessageTriggerDeliveryService,
        private readonly messageSenderApprovalService: MessageSenderApprovalService,
        @Inject(MESSAGE_TRIGGER_RULE_REPOSITORY)
        private readonly ruleRepository: IMessageTriggerRuleRepository,
        @Inject(MESSAGE_TRIGGER_JOB_REPOSITORY)
        private readonly jobRepository: IMessageTriggerJobRepository,
        @Inject(MESSAGE_LOG_REPOSITORY)
        private readonly messageLogRepository: IMessageLogRepository,
        private readonly systemTemplateService: SystemTemplateService,
        private readonly templateAutomationLock: MessageTemplateAutomationLockService,
        @Optional()
        private readonly systemSettingService?: SystemSettingService,
        @Inject(MESSAGE_TRIGGER_RULE_BRANCH_OVERRIDE_REPOSITORY)
        private readonly overrideRepository: IMessageTriggerRuleBranchOverrideRepository =
            DEFAULT_OVERRIDE_REPOSITORY,
        @Optional()
        private readonly messageAutomationActivationService?: MessageAutomationActivationService,
        @Optional()
        private readonly messageAutomationBranchLockService?: MessageAutomationBranchLockService,
        @Optional() automationSources?: ClientAutomationSourceReader,
        @Optional() private readonly automationDeliveryGate?: AgentAutomationDeliveryGateService,
        @Optional()
        @Inject(CLIENT_REPOSITORY)
        private readonly clientRepository?: IClientRepository,
        // Required in production: Nest must refuse to boot without it so the SMS
        // safeguard can never fail open. Optional only for constructor-built tests.
        private readonly smsAutomationSafeguard?: SmsAutomationSafeguardService,
        private readonly caregiverRecipients?: MessageTriggerRecipientResolverService,
        private readonly caregiverTemplates?: CaregiverTemplateResolverService,
        // Date refresh also owns the prepared SMS draft, under the same transaction.
        private readonly smsDelivery?: SmsTriggerDeliveryService,
        @Optional() private readonly receiptRetrySettings?: CanceledAutomationRetrySettingsService,
    ) {
        // Preserve constructor-based callers while sharing exactly the same read
        // implementation; the production module injects its registered reader.
        this.automationSources = automationSources ?? new ClientAutomationSourceReader(prisma, ruleRepository,
            overrideRepository, messageSenderApprovalService, systemSettingService, messageAutomationActivationService);
    }

    registerRecordLinkGroups(groups: Pick<ServiceRecordLinkGroupService, "refreshForEmployee" | "schedule">): void {
        this.recordLinkGroups = groups;
    }

    async listRules(branchId: string): Promise<MessageTriggerRuleEntity[]> {
        const { rules, parentEnabled } = await this.resolvePersistedRules(branchId);
        if (!parentEnabled || !(await this.messageSenderApprovalService.isApproved(branchId))) {
            return rules;
        }
        return this.ensureDefaultServiceInfoTrigger(branchId, rules);
    }

    /** Resolve persisted rules for read capabilities without provisioning defaults or jobs. */
    async listRulesReadOnly(branchId: string): Promise<MessageTriggerRuleEntity[]> {
        return (await this.resolvePersistedRules(branchId)).rules;
    }

    /** Read-only compatibility entrypoints; all consumers share the source owner. */
    async readClientAutomationSettings(branchId: string, transaction?: Prisma.TransactionClient): Promise<ClientAutomationSettingsSnapshot> {
        return this.automationSources.readClientAutomationSettings(branchId, transaction);
    }

    private async resolvePersistedRules(branchId: string, transaction?: Prisma.TransactionClient) {
        const result = await this.automationSources.resolvePersistedRules(branchId, transaction);
        return { ...result, rules: result.rules.filter(rule => rule.id !== MANUAL_SMS_RULE_PREFIX + branchId) };
    }

    async ensureDefaultRulesForBranch(branchId: string): Promise<void> {
        if (!(await this.hasTriggerSchema())) return;
        if (!(await this.messageSenderApprovalService.isApproved(branchId))) return;
        if (!(await this.isMessageAutomationParentEnabled(branchId))) return;

        const rules = await this.ruleRepository.findAll(branchId);
        await this.ensureDefaultServiceInfoTrigger(branchId, rules);
    }

    async listUpcomingJobs(
        branchId: string,
        limit = 200,
    ): Promise<UpcomingMessageTriggerJobView[]> {
        if (!(await this.hasTriggerSchema())) {
            return [];
        }

        await this.reconcileOrphanedClientJobs(branchId);
        const jobs = await this.jobRepository.findUpcomingPendingByBranch(branchId, limit);
        const manualScheduledLogs = await this.listManualScheduledSmsLogs(branchId, limit);
        if (jobs.length === 0 && manualScheduledLogs.length === 0) {
            return [];
        }

        const rules = jobs.length > 0 ? await this.ruleRepository.findAll(branchId) : [];
        const rulesById = new Map(rules.map((rule) => [rule.id, rule]));

        const triggerJobs = jobs.map((job): UpcomingMessageTriggerJobView => {
            const rule = rulesById.get(job.ruleId);
            const publicPayload = { ...job.payload };
            delete publicPayload.agentAutomationSeal;

            return {
                id: job.id,
                ruleId: job.ruleId,
                ruleName: rule?.name ?? "알 수 없는 규칙",
                eventType: rule?.eventType ?? null,
                offsetType: rule?.offsetType ?? null,
                offsetDays: rule?.offsetDays ?? 0,
                recipientType: job.recipientType,
                recipientPhone: job.recipientPhone,
                templateKey: job.templateKey === MANUAL_SMS_TEMPLATE_KEY ? MessageTriggerTemplateKey.INFO : job.templateKey,
                status: job.status,
                scheduledFor: job.scheduledFor,
                sentAt: job.sentAt,
                canceledAt: job.canceledAt,
                cancelReason: job.cancelReason,
                clientId: job.clientId,
                employeeScheduleId: job.employeeScheduleId,
                payload: publicPayload,
                createdAt: job.createdAt,
                updatedAt: job.updatedAt,
            };
        });

        return [...triggerJobs, ...manualScheduledLogs]
            .sort((left, right) => left.scheduledFor.getTime() - right.scheduledFor.getTime())
            .slice(0, limit);
    }

    async listClientUpcomingJobs(
        branchId: string,
        clientId: number,
        limit = CLIENT_UPCOMING_DEFAULT_LIMIT,
        cursor?: string,
    ): Promise<{ items: ClientUpcomingMessageTriggerJobView[]; nextCursor: string | null }> {
        if (!Number.isSafeInteger(clientId) || clientId < 1) {
            throw new BadRequestException("고객 ID가 올바르지 않습니다.");
        }
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > CLIENT_UPCOMING_MAX_LIMIT) {
            throw new BadRequestException("고객 알림 발송 예정 페이지 크기가 올바르지 않습니다.");
        }

        const decodedCursor = cursor === undefined
            ? undefined
            : decodeClientUpcomingCursor(cursor, branchId, clientId);

        const client = this.clientRepository
            ? await this.clientRepository.findById(branchId, clientId)
            : this.prisma.client?.findFirst
                ? await this.prisma.client.findFirst({
                    where: { id: clientId, branchId },
                    select: { id: true },
                })
                : null;
        if (!client) {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }

        if (!(await this.hasTriggerSchema())) {
            return { items: [], nextCursor: null };
        }

        const rows = await this.jobRepository.findUpcomingByClient(
            branchId,
            clientId,
            limit + 1,
            decodedCursor,
        );
        const visibleRows = rows.slice(0, limit);
        const items = visibleRows.map((row: ClientUpcomingMessageTriggerJobRecord): ClientUpcomingMessageTriggerJobView => ({
            id: row.id,
            ruleName: row.ruleName,
            templateKey: row.templateKey as MessageTriggerTemplateKey,
            scheduledFor: row.scheduledFor,
            nextAttemptAt: row.nextAttemptAt,
            effectiveDueAt: row.effectiveDueAt,
            status: row.status,
            recipientType: row.recipientType as MessageTriggerRecipientType,
            recipientName: row.recipientName,
        }));
        const last = visibleRows[visibleRows.length - 1];
        const nextCursor = rows.length > limit && last
            ? encodeClientUpcomingCursor({
                v: CLIENT_UPCOMING_CURSOR_VERSION,
                branchId,
                clientId,
                effectiveDueAt: last.effectiveDueAt.toISOString(),
                id: last.id,
            })
            : null;

        return { items, nextCursor };
    }

    async listHistory(
        branchId: string,
        limit = 200,
        skip = 0,
    ): Promise<MessageLogRecordView[]> {
        const candidateLimit = limit + skip;
        const hasMessageLogTable = await hasTable(this.prisma, "message_log");
        const logs = hasMessageLogTable
            ? await this.messageLogRepository.findRecentByBranch(branchId, candidateLimit, 0)
            : [];
        const terminalJobs = await this.hasTriggerSchema()
            ? await this.jobRepository.findTerminalByBranch(branchId, candidateLimit)
            : [];

        if (logs.length === 0 && terminalJobs.length === 0) {
            return [];
        }

        const triggerJobIds = logs
            .map((log) => log.triggerJobId)
            .filter((id): id is string => !!id);

        const jobs = triggerJobIds.length > 0
            ? await this.prisma.message_trigger_job.findMany({
                where: { id: { in: triggerJobIds } },
                select: {
                    id: true,
                    ruleId: true,
                    scheduledFor: true,
                    recipientType: true,
                    payload: true,
                },
            })
            : [];

        const jobsById = new Map(jobs.map((job) => [job.id, job]));
        const rules = await this.ruleRepository.findAll(branchId);
        const rulesById = new Map(rules.map((rule) => [rule.id, rule]));

        const logRecords = logs.map((log): MessageLogRecordView => {
            const job = log.triggerJobId ? jobsById.get(log.triggerJobId) : null;
            const payload = (job?.payload as MessageTriggerJobEntity["payload"] | undefined) ?? null;
            const rule = job ? rulesById.get(job.ruleId) ?? null : null;

            return {
                id: log.id,
                provider: log.provider,
                templateKey: log.templateKey,
                triggerJobId: log.triggerJobId,
                receiver: log.receiver,
                clientId: log.clientId,
                recipientPhone: log.recipientPhone ?? log.receiver,
                messageBody: log.messageBody,
                variables: publicMessageVariables(log.variables),
                status: log.status,
                resentByLogId: null,
                retryBlockedByLogId: null,
                aligoMid: log.aligoMid,
                errorMessage: log.errorMessage,
                attempts: log.attempts,
                lastAttemptAt: log.lastAttemptAt,
                nextRetryAt: log.nextRetryAt,
                createdAt: log.createdAt,
                updatedAt: log.updatedAt,
                ruleId: job?.ruleId ?? null,
                ruleName: rule?.name ?? null,
                eventType: rule?.eventType ?? null,
                offsetType: rule?.offsetType ?? null,
                offsetDays: rule?.offsetDays ?? 0,
                scheduledFor: job?.scheduledFor ?? null,
                recipientType: (job?.recipientType as MessageTriggerRecipientType | undefined) ?? null,
                recipientName: log.recipientName ?? payload?.recipientName ?? null,
                clientName: payload?.clientName ?? null,
                employeeName: payload?.employeeName ?? null,
            };
        });

        const loggedTriggerJobIds = new Set(
            logs
                .map((log) => log.triggerJobId)
                .filter((id): id is string => Boolean(id)),
        );
        const terminalJobRecords = terminalJobs
            .filter((job) => !loggedTriggerJobIds.has(job.id))
            .map((job): MessageLogRecordView => {
                const rule = rulesById.get(job.ruleId) ?? null;
                const receiver = job.recipientPhone ?? job.payload.recipientPhone ?? "";

                return {
                    id: `job:${job.id}`,
                    provider: "message_job",
                    templateKey: job.templateKey,
                    triggerJobId: job.id,
                    receiver,
                    clientId: job.clientId,
                    recipientPhone: receiver || null,
                    messageBody: job.payload.messageBody ?? "",
                    variables: {
                        ...job.payload.templateVariables,
                        recipientName: job.payload.recipientName,
                        historySource: "message_trigger_job",
                    },
                    status: job.status === "needs_setup" ? "needs_setup" : job.status === "canceled" ? "canceled" : "failed",
                    resentByLogId: null,
                    retryBlockedByLogId: null,
                    aligoMid: null,
                    errorMessage: job.cancelReason,
                    attempts: job.attempts,
                    lastAttemptAt: job.updatedAt,
                    nextRetryAt: null,
                    createdAt: job.createdAt,
                    updatedAt: job.updatedAt,
                    ruleId: job.ruleId,
                    ruleName: rule?.name ?? null,
                    eventType: rule?.eventType ?? null,
                    offsetType: rule?.offsetType ?? null,
                    offsetDays: rule?.offsetDays ?? 0,
                    scheduledFor: job.scheduledFor,
                    recipientType: job.recipientType,
                    recipientName: job.payload.recipientName,
                    clientName: job.payload.clientName ?? null,
                    employeeName: job.payload.employeeName ?? null,
                };
            });

        const page = [...logRecords, ...terminalJobRecords]
            .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())
            .slice(skip, skip + limit);
        return this.attachResentByLogId(branchId, await this.attachResendBlock(page, terminalJobs));
    }

    /**
     * Read history one bounded page at a time. The initial snapshot is an
     * application-time createdAt eligibility cutoff, not a multi-request
     * database MVCC transaction: rows created after it may be deferred to the
     * next fresh walk, while current status changes may appear or disappear
     * as the view is read.
     * Each source is ordered by its immutable native id; mutable retry
     * timestamps remain presentation fields and never move a cursor, including
     * when database timestamps have microsecond precision.
     */
    async listHistoryPage(
        branchId: string,
        limit = MESSAGE_HISTORY_MAX_LIMIT,
        cursor?: string,
    ): Promise<MessageHistoryPageView> {
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > MESSAGE_HISTORY_MAX_LIMIT) {
            throw new BadRequestException("메시지 발송 기록 페이지 크기가 올바르지 않습니다.");
        }

        const decodedCursor = cursor === undefined
            ? null
            : decodeMessageHistoryCursor(cursor, branchId);
        const snapshotAt = decodedCursor?.snapshotAt ?? new Date();
        const after: MessageHistoryPageCursor | null = decodedCursor
            ? {
                source: decodedCursor.source,
                nativeId: decodedCursor.nativeId,
            }
            : null;
        const hasMessageLogTable = await hasTable(this.prisma, "message_log");
        const hasTriggerSchema = await this.hasTriggerSchema();
        const logs = hasMessageLogTable && (!after || after.source === "log")
            ? await this.messageLogRepository.findHistoryPageByBranch(branchId, {
                snapshotAt,
                after,
                // Logs are the first source in the public ordering. Read only
                // enough rows to fill the page, plus one lookahead row.
                limit: limit + 1,
            })
            : [];
        const visibleLogs = logs.slice(0, limit);
        const logLookahead = logs.length > limit;
        const remainingSlots = Math.max(limit - visibleLogs.length, 0);
        const terminalJobs = hasTriggerSchema && !logLookahead
            ? await this.jobRepository.findHistoryPageByBranch(branchId, {
                snapshotAt,
                after,
                // One extra row detects a job continuation when logs fill the
                // page exactly; otherwise read only the remaining slots plus
                // one lookahead row.
                limit: remainingSlots + 1,
            })
            : [];

        const triggerJobIds = visibleLogs
            .map((log) => log.triggerJobId)
            .filter((id): id is string => Boolean(id));
        const jobs = triggerJobIds.length > 0
            ? await this.prisma.message_trigger_job.findMany({
                where: { branchId, id: { in: triggerJobIds } },
                select: {
                    id: true,
                    ruleId: true,
                    scheduledFor: true,
                    recipientType: true,
                    payload: true,
                },
            })
            : [];
        const jobsById = new Map(jobs.map((job) => [job.id, job]));
        const rules = visibleLogs.length > 0 || terminalJobs.length > 0
            ? await this.ruleRepository.findAll(branchId)
            : [];
        const rulesById = new Map(rules.map((rule) => [rule.id, rule]));

        const logCandidates: MessageHistoryCandidate[] = visibleLogs.map((log) => {
            const job = log.triggerJobId ? jobsById.get(log.triggerJobId) : null;
            const payload = (job?.payload as MessageTriggerJobEntity["payload"] | undefined) ?? null;
            const rule = job ? rulesById.get(job.ruleId) ?? null : null;
            const record: MessageLogRecordView = {
                id: log.id,
                provider: log.provider,
                templateKey: log.templateKey,
                triggerJobId: log.triggerJobId,
                receiver: log.receiver,
                clientId: log.clientId,
                recipientPhone: log.recipientPhone ?? log.receiver,
                messageBody: log.messageBody,
                variables: publicMessageVariables(log.variables),
                status: log.status,
                resentByLogId: null,
                retryBlockedByLogId: null,
                aligoMid: log.aligoMid,
                errorMessage: log.errorMessage,
                attempts: log.attempts,
                lastAttemptAt: log.lastAttemptAt,
                nextRetryAt: log.nextRetryAt,
                createdAt: log.createdAt,
                updatedAt: log.updatedAt,
                ruleId: job?.ruleId ?? null,
                ruleName: rule?.name ?? null,
                eventType: rule?.eventType ?? null,
                offsetType: rule?.offsetType ?? null,
                offsetDays: rule?.offsetDays ?? 0,
                scheduledFor: job?.scheduledFor ?? null,
                recipientType: (job?.recipientType as MessageTriggerRecipientType | undefined) ?? null,
                recipientName: log.recipientName ?? payload?.recipientName ?? null,
                clientName: payload?.clientName ?? null,
                employeeName: payload?.employeeName ?? null,
            };
            return {
                record,
                source: "log",
                nativeId: String(log.id),
            };
        });

        // The repository suppresses only logs present at this snapshot. Keep a
        // defensive ID filter here as well so alternate repository adapters do
        // not expose a terminal job and its materialized log twice.
        const loggedTriggerJobIds = new Set(
            visibleLogs
                .map((log) => log.triggerJobId)
                .filter((id): id is string => Boolean(id)),
        );
        const jobCandidates: MessageHistoryCandidate[] = terminalJobs
            .filter((job) => !loggedTriggerJobIds.has(job.id))
            .map((job) => {
                const rule = rulesById.get(job.ruleId) ?? null;
                const receiver = job.recipientPhone ?? job.payload.recipientPhone ?? "";
                const record: MessageLogRecordView = {
                    id: `job:${job.id}`,
                    provider: "message_job",
                    templateKey: job.templateKey,
                    triggerJobId: job.id,
                    receiver,
                    clientId: job.clientId,
                    recipientPhone: receiver || null,
                    messageBody: job.payload.messageBody ?? "",
                    variables: {
                        ...job.payload.templateVariables,
                        recipientName: job.payload.recipientName,
                        historySource: "message_trigger_job",
                    },
                    status: job.status === "needs_setup" ? "needs_setup" : job.status === "canceled" ? "canceled" : "failed",
                    resentByLogId: null,
                    retryBlockedByLogId: null,
                    aligoMid: null,
                    errorMessage: job.cancelReason,
                    attempts: job.attempts,
                    lastAttemptAt: job.updatedAt,
                    nextRetryAt: null,
                    createdAt: job.createdAt,
                    updatedAt: job.updatedAt,
                    ruleId: job.ruleId,
                    ruleName: rule?.name ?? null,
                    eventType: rule?.eventType ?? null,
                    offsetType: rule?.offsetType ?? null,
                    offsetDays: rule?.offsetDays ?? 0,
                    scheduledFor: job.scheduledFor,
                    recipientType: job.recipientType,
                    recipientName: job.payload.recipientName,
                    clientName: job.payload.clientName ?? null,
                    employeeName: job.payload.employeeName ?? null,
                };
                return {
                    record,
                    source: "job",
                    nativeId: job.id,
                };
            });

        // The two repositories already return native-id DESC order. Logs are
        // the first source and terminal jobs follow only when log rows leave
        // room, so no JavaScript timestamp or UUID sort can disturb a page
        // boundary.
        const candidates = [...logCandidates, ...jobCandidates];
        const hasMore = logLookahead || jobCandidates.length > remainingSlots;
        const items = await this.attachResentByLogId(branchId, await this.attachResendBlock(
            candidates.slice(0, limit).map((candidate) => candidate.record),
            terminalJobs,
        ));
        const lastCandidate = candidates[limit - 1];
        const nextCursor = hasMore && lastCandidate
            ? encodeMessageHistoryCursor({
                v: MESSAGE_HISTORY_CURSOR_VERSION,
                branchId,
                snapshotAt: snapshotAt.toISOString(),
                source: lastCandidate.source,
                nativeId: lastCandidate.nativeId,
            })
            : null;

        return {
            items,
            page: {
                snapshotAt: snapshotAt.toISOString(),
                nextCursor,
                hasMore,
            },
        };
    }

    /**
     * One client's message history, newest first, read straight from the
     * database by client — never by slicing the branch-wide window in a browser.
     * Same page shape, snapshot rule and native-id cursor as `listHistoryPage`
     * (logs first, then terminal jobs that never produced a log), pinned to a
     * branch-owned client exactly like `listClientUpcomingJobs`: another
     * branch's client is a 404, and every query is also filtered by branch.
     *
     * Rows carrying no client id are included only when their stored phone
     * normalises (`normalizeKoreanPhoneLookupKey`) to the client's current
     * phone; a row owned by another client is never matched by phone.
     */
    async listClientHistoryPage(
        branchId: string,
        clientId: number,
        limit = CLIENT_HISTORY_DEFAULT_LIMIT,
        cursor?: string,
    ): Promise<MessageHistoryPageView> {
        if (!Number.isSafeInteger(clientId) || clientId < 1) {
            throw new BadRequestException("고객 ID가 올바르지 않습니다.");
        }
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > CLIENT_HISTORY_MAX_LIMIT) {
            throw new BadRequestException("메시지 발송 기록 페이지 크기가 올바르지 않습니다.");
        }

        const decodedCursor = cursor === undefined
            ? null
            : decodeClientHistoryCursor(cursor, branchId, clientId);

        const client = this.clientRepository
            ? await this.clientRepository.findById(branchId, clientId)
            : this.prisma.client?.findFirst
                ? await this.prisma.client.findFirst({
                    where: { id: clientId, branchId },
                    select: { id: true, phone: true },
                })
                : null;
        if (!client) {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }
        const phoneKey = normalizeKoreanPhoneLookupKey(
            (client as { phone?: string | null }).phone ?? "",
        ) || null;
        const scope = { clientId, phoneKey };

        const snapshotAt = decodedCursor?.snapshotAt ?? new Date();
        const after: MessageHistoryPageCursor | null = decodedCursor
            ? { source: decodedCursor.source, nativeId: decodedCursor.nativeId }
            : null;
        const hasMessageLogTable = await hasTable(this.prisma, "message_log");
        const hasTriggerSchema = await this.hasTriggerSchema();
        const logs = hasMessageLogTable && (!after || after.source === "log")
            ? await this.messageLogRepository.findClientHistoryPageByBranch(branchId, scope, {
                snapshotAt,
                after,
                limit: limit + 1,
            })
            : [];
        const visibleLogs = logs.slice(0, limit);
        const logLookahead = logs.length > limit;
        const remainingSlots = Math.max(limit - visibleLogs.length, 0);
        const terminalJobs = hasTriggerSchema && !logLookahead
            ? await this.jobRepository.findClientHistoryPageByBranch(branchId, scope, {
                snapshotAt,
                after,
                limit: remainingSlots + 1,
            })
            : [];

        const triggerJobIds = visibleLogs
            .map((log) => log.triggerJobId)
            .filter((id): id is string => Boolean(id));
        const jobs = triggerJobIds.length > 0
            ? await this.prisma.message_trigger_job.findMany({
                where: { branchId, id: { in: triggerJobIds } },
                select: {
                    id: true,
                    branchId: true,
                    clientId: true,
                    ruleId: true,
                    scheduledFor: true,
                    templateKey: true,
                    dedupeKey: true,
                    recipientType: true,
                    recipientPhone: true,
                    employeeScheduleId: true,
                    standaloneRequestId: true,
                    standaloneIssuedTokenId: true,
                    payload: true,
                },
            })
            : [];
        const jobsById = new Map(jobs.map((job) => [job.id, job]));
        const receiptMessages = new Map<number, string>();
        const smsDelivery = this.smsDelivery;
        if (smsDelivery) {
            const receipts = visibleLogs.flatMap((log) => {
                const job = log.triggerJobId ? jobsById.get(log.triggerJobId) : undefined;
                const candidate = job && smsDelivery.standaloneReceiptHistoryCandidate(branchId, clientId, log, job);
                return candidate ? [candidate] : [];
            });
            if (receipts.length > 0) {
                const tokens = await this.prisma.receipt_link_token.findMany({
                    where: {
                        branchId, clientId, kind: RECEIPT_LINK_KIND.STANDALONE,
                        id: { in: [...new Set(receipts.map(({ tokenId }) => tokenId))] },
                        jobId: { in: [...new Set(receipts.map(({ job }) => job.id))] },
                    },
                    select: { id: true, branchId: true, clientId: true, jobId: true, kind: true, linkTokenHash: true },
                }).catch(() => []);
                const tokensById = new Map(tokens.map((token) => [token.id, token]));
                for (const receipt of receipts) {
                    const message = smsDelivery.readStandaloneReceiptHistoryMessage(receipt, tokensById.get(receipt.tokenId));
                    if (message !== undefined) receiptMessages.set(receipt.log.id, message);
                }
            }
        }
        const rules = visibleLogs.length > 0 || terminalJobs.length > 0
            ? await this.ruleRepository.findAll(branchId)
            : [];
        const rulesById = new Map(rules.map((rule) => [rule.id, rule]));

        const logCandidates: MessageHistoryCandidate[] = visibleLogs.map((log) => {
            const job = log.triggerJobId ? jobsById.get(log.triggerJobId) : null;
            const payload = (job?.payload as MessageTriggerJobEntity["payload"] | undefined) ?? null;
            const rule = job ? rulesById.get(job.ruleId) ?? null : null;
            return {
                record: {
                    id: log.id,
                    provider: log.provider,
                    templateKey: log.templateKey,
                    triggerJobId: log.triggerJobId,
                    receiver: log.receiver,
                    clientId: log.clientId,
                    recipientPhone: log.recipientPhone ?? log.receiver,
                    messageBody: receiptMessages.get(log.id) ?? log.messageBody,
                    variables: publicMessageVariables(log.variables),
                    status: log.status,
                    resentByLogId: null,
                    retryBlockedByLogId: null,
                    aligoMid: log.aligoMid,
                    errorMessage: log.errorMessage,
                    attempts: log.attempts,
                    lastAttemptAt: log.lastAttemptAt,
                    nextRetryAt: log.nextRetryAt,
                    createdAt: log.createdAt,
                    updatedAt: log.updatedAt,
                    ruleId: job?.ruleId ?? null,
                    ruleName: rule?.name ?? null,
                    eventType: rule?.eventType ?? null,
                    offsetType: rule?.offsetType ?? null,
                    offsetDays: rule?.offsetDays ?? 0,
                    scheduledFor: job?.scheduledFor ?? null,
                    recipientType: (job?.recipientType as MessageTriggerRecipientType | undefined) ?? null,
                    recipientName: log.recipientName ?? payload?.recipientName ?? null,
                    clientName: payload?.clientName ?? null,
                    employeeName: payload?.employeeName ?? null,
                },
                source: "log",
                nativeId: String(log.id),
            };
        });

        const loggedTriggerJobIds = new Set(
            visibleLogs
                .map((log) => log.triggerJobId)
                .filter((id): id is string => Boolean(id)),
        );
        const jobCandidates: MessageHistoryCandidate[] = terminalJobs
            .filter((job) => !loggedTriggerJobIds.has(job.id))
            .map((job) => {
                const rule = rulesById.get(job.ruleId) ?? null;
                const receiver = job.recipientPhone ?? job.payload.recipientPhone ?? "";
                return {
                    record: {
                        id: `job:${job.id}`,
                        provider: "message_job",
                        templateKey: job.templateKey,
                        triggerJobId: job.id,
                        receiver,
                        clientId: job.clientId,
                        recipientPhone: receiver || null,
                        messageBody: job.payload.messageBody ?? "",
                        variables: {
                            ...job.payload.templateVariables,
                            recipientName: job.payload.recipientName,
                            historySource: "message_trigger_job",
                        },
                        status: job.status === "needs_setup" ? "needs_setup" : job.status === "canceled" ? "canceled" : "failed",
                        resentByLogId: null,
                        retryBlockedByLogId: null,
                        aligoMid: null,
                        errorMessage: job.cancelReason,
                        attempts: job.attempts,
                        lastAttemptAt: job.updatedAt,
                        nextRetryAt: null,
                        createdAt: job.createdAt,
                        updatedAt: job.updatedAt,
                        ruleId: job.ruleId,
                        ruleName: rule?.name ?? null,
                        eventType: rule?.eventType ?? null,
                        offsetType: rule?.offsetType ?? null,
                        offsetDays: rule?.offsetDays ?? 0,
                        scheduledFor: job.scheduledFor,
                        recipientType: job.recipientType,
                        recipientName: job.payload.recipientName,
                        clientName: job.payload.clientName ?? null,
                        employeeName: job.payload.employeeName ?? null,
                    },
                    source: "job",
                    nativeId: job.id,
                };
            });

        const candidates = [...logCandidates, ...jobCandidates];
        const hasMore = logLookahead || jobCandidates.length > remainingSlots;
        const items = await this.attachResentByLogId(branchId, await this.attachResendBlock(
            candidates.slice(0, limit).map((candidate) => candidate.record),
            terminalJobs,
        ));
        const lastCandidate = candidates[limit - 1];
        const nextCursor = hasMore && lastCandidate
            ? encodeMessageHistoryCursor({
                v: MESSAGE_HISTORY_CURSOR_VERSION,
                branchId,
                clientId,
                snapshotAt: snapshotAt.toISOString(),
                source: lastCandidate.source,
                nativeId: lastCandidate.nativeId,
            })
            : null;

        return {
            items,
            page: {
                snapshotAt: snapshotAt.toISOString(),
                nextCursor,
                hasMore,
            },
        };
    }

    async listRuleGroups(branchId: string): Promise<{ groups: MessageTriggerRuleGroupView[]; standaloneRules: MessageTriggerRuleEntity[] }> {
        await this.ensureTriggerSchemaReady();
        const rules = await this.listRulesReadOnly(branchId);
        const parents = await this.ruleRepository.findGroups(branchId);
        const groups = parents.map((group) => this.projectRuleGroup(group, rules.filter((rule) => rule.groupId === group.id)));
        return { groups, standaloneRules: rules.filter((rule) => rule.groupId === null) };
    }

    async getRuleGroup(branchId: string, id: string): Promise<MessageTriggerRuleGroupView> {
        const result = await this.listRuleGroups(branchId);
        const group = result.groups.find((item) => item.id === id);
        if (!group) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        return group;
    }

    async previewRuleGroup(branchId: string, input: { draft: MessageTriggerRuleGroupDraft; clientId?: number; employeeScheduleId?: number }): Promise<MessageTriggerRuleGroupPreviewResponse> {
        this.validatePublicRuleGroup(input.draft);
        if (!branchId) throw new BadRequestException(codeOnlyProblemBody("REQUEST_INVALID"));
        const sendTime = input.draft.sendTime ?? await this.getDefaultRuleSendTime(branchId);
        const rules = this.groupDraftRules(input.draft).map((state) => MessageTriggerRuleEntity.create({ branchId, ...state,
            sendTime, groupId: "preview", isActive: true }));
        const clients = input.clientId === undefined
            ? await this.prisma.client.findMany({ where: { branchId, deletedAt: null }, select: { id: true }, orderBy: { id: "asc" }, take: 501 })
            : [{ id: input.clientId }];
        if (clients.length > 500) return { complete: false, recipients: [], count: 0 };
        const recipients: MessageTriggerRuleGroupPreviewResponse["recipients"] = [];
        let complete = true;
        for (const client of clients) {
            if (input.draft.recipientMode !== MessageTriggerRecipientType.CLIENT) {
                if (!this.caregiverRecipients) throw new ServiceUnavailableException(codeOnlyProblemBody("DEPENDENCY_UNAVAILABLE"));
                const set = await this.caregiverRecipients.resolve(branchId, client.id, rules, undefined, { draft: true, employeeScheduleId: input.employeeScheduleId });
                complete &&= set.complete;
                recipients.push(...set.recipients.map((row) => { const result = { ...row }; delete result.recipe; return result; }));
            } else {
                const source = await this.readClientAutomationSource(branchId, client.id);
                if (!source) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
                const rule = rules[0]!;
                const recipe = buildClientMessageRecipe(rule, source, new Date());
                let body: string | null = null;
                const held = rule.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE && !isBeforeServiceEndReminder(rule)
                    && isServiceEndNoticeHeldForRecord(source);
                let reason: string | null = recipe ? null : !source.phone ? "전화번호 없음" : held ? SERVICE_END_NOTICE_HELD_PREVIEW_REASON : "anchor 없음";
                if (recipe) try { body = (await this.prisma.$transaction((tx) => this.deliveryService.resolveCanonicalDeliverySnapshot(MessageTriggerJobEntity.create(recipe), tx))).message; }
                catch { reason = "template_unavailable"; }
                const anchor = rule.eventType === MessageTriggerEventType.SERVICE_END ? source.endDate : rule.eventType === MessageTriggerEventType.SERVICE_START ? source.startDate : source.createdAt;
                recipients.push({ ruleId: rule.id, recipientType: MessageTriggerRecipientType.CLIENT, employeeId: null, employeeScheduleId: null,
                    recipientName: source.name, recipientPhone: source.phone, templateKey: rule.templateKey, body, count: body ? 1 : 0,
                    scheduledFor: recipe?.scheduledFor.toISOString() ?? null,
                    anchorSource: rule.eventType === MessageTriggerEventType.SERVICE_END ? "client.endDate" : rule.eventType === MessageTriggerEventType.SERVICE_START ? "client.startDate" : "client.createdAt",
                    anchorDate: anchor ? getKstCalendarDate(anchor, 0) : null,
                    outcome: reason ? "skip" : "ready", reason });
            }
        }
        return { complete, recipients, count: recipients.reduce((sum, row) => sum + row.count, 0) };
    }

    async createRuleGroup(branchId: string, draft: MessageTriggerRuleGroupDraft): Promise<MessageTriggerRuleGroupView> {
        this.validatePublicRuleGroup(draft);
        if (draft.recipientMode !== MessageTriggerRecipientType.CLIENT) return this.createCaregiverRuleGroup(branchId, draft);
        const rule = await this.createRule(branchId, this.groupDraftRule(draft));
        return this.getRuleGroup(branchId, rule.groupId!);
    }

    async updateRuleGroup(branchId: string, id: string, draft: MessageTriggerRuleGroupDraft & { expectedVersion: number }): Promise<MessageTriggerRuleGroupView> {
        // Optional PUT fields inherit the locked child; validate their effective
        // values inside mutateGroupedRule, after that child has been read.
        this.validatePublicRuleGroup(draft, false);
        if (!Number.isInteger(draft.expectedVersion) || draft.expectedVersion < 1) this.invalidGroup();
        await this.ensureTriggerSchemaReady();
        await this.messageSenderApprovalService.ensureApproved(branchId);
        await this.withRuleGroupLock(branchId, id, async (group, transaction) => {
            if (group.version !== draft.expectedVersion) this.groupConflict(group);
            if (group.recipientMode !== MessageTriggerRecipientType.CLIENT || draft.recipientMode !== MessageTriggerRecipientType.CLIENT) {
                await this.replaceGroupProjection(branchId, group, draft, transaction);
                return;
            }
            const children = await this.ruleRepository.findGroupRules(branchId, id, transaction);
            const child = children[0];
            if (children.length !== 1 || !child || child.recipientType !== MessageTriggerRecipientType.CLIENT) this.groupConflict(group);
            await this.mutateGroupedRule(branchId, group, child, this.groupDraftRule(draft), transaction, draft);
        }, undefined, this.groupDraftRules(draft));
        for (const rule of await this.ruleRepository.findGroupRules(branchId, id)) await this.reconcileRuleGenerationAfterMutation(branchId, rule.id);
        return this.getRuleGroup(branchId, id);
    }

    async deleteRuleGroup(branchId: string, id: string): Promise<void> {
        await this.ensureTriggerSchemaReady();
        await this.withRuleGroupLock(branchId, id, async (group, transaction) => {
            await this.deleteGroupedRules(branchId, group, transaction);
        });
    }

    private validatePublicRuleGroup(draft: MessageTriggerRuleGroupDraft, effectiveRule?: UpsertRuleParams | false): void {
        const recipients = this.groupRecipients(draft.recipientMode);
        if (!recipients.length || !draft.name?.trim() || !draft.recipientTemplates || typeof draft.recipientTemplates !== "object"
            || Array.isArray(draft.recipientTemplates) || Object.keys(draft.recipientTemplates).length !== recipients.length
            || recipients.some((recipient) => !Object.prototype.hasOwnProperty.call(draft.recipientTemplates, recipient))) this.invalidGroup();
        try {
            for (const recipient of recipients) {
                const templateKey = draft.recipientTemplates[recipient];
                if (typeof templateKey !== "string" || !Object.prototype.hasOwnProperty.call(MESSAGE_TRIGGER_TEMPLATE_CATALOG, templateKey)) {
                    throw new BadRequestException(codeOnlyProblemBody("VALIDATION_FAILED"));
                }
                if (effectiveRule !== false) this.validateRule({ ...(effectiveRule ?? this.groupDraftRule(draft)), recipientType: recipient, templateKey });
            }
            if (effectiveRule === false) return;
            this.validateRule(effectiveRule ?? this.groupDraftRule(draft));
        }
        catch (error) {
            if (!(error instanceof BadRequestException)) throw error;
            throw new BadRequestException(problemBody("VALIDATION_FAILED", { pointer: "/draft", code: "INVALID_VALUE", detail: "규칙 그룹의 이벤트, 시각 또는 템플릿이 올바르지 않습니다.", location: "body" }), { cause: error });
        }
    }

    private invalidGroup(): never {
        throw new BadRequestException(problemBody("VALIDATION_FAILED", { pointer: "/recipientMode", code: "INVALID_VALUE", detail: "규칙 그룹의 수신 대상과 템플릿 조합이 올바르지 않습니다.", location: "body" }));
    }

    private groupRecipients(mode: MessageTriggerRuleGroupEntity["recipientMode"]): MessageTriggerRecipientType[] {
        return mode === "BOTH_EMPLOYEES" ? [MessageTriggerRecipientType.PRIMARY_EMPLOYEE, MessageTriggerRecipientType.SECONDARY_EMPLOYEE]
            : Object.values(MessageTriggerRecipientType).includes(mode as MessageTriggerRecipientType) ? [mode as MessageTriggerRecipientType] : [];
    }

    private groupDraftRules(draft: MessageTriggerRuleGroupDraft): UpsertRuleParams[] {
        return this.groupRecipients(draft.recipientMode).map((recipientType) => ({ ...this.groupDraftRule(draft), recipientType, templateKey: draft.recipientTemplates[recipientType]! }));
    }

    private groupDraftRule(draft: MessageTriggerRuleGroupDraft): UpsertRuleParams {
        return { name: draft.name, isActive: draft.isActive, eventType: draft.eventType, offsetType: draft.offsetType,
            offsetDays: draft.offsetDays, sendTime: draft.sendTime, targetClientStatus: draft.targetClientStatus,
            retryOnFailure: draft.retryOnFailure, recipientType: this.groupRecipients(draft.recipientMode)[0]!, templateKey: draft.recipientTemplates[this.groupRecipients(draft.recipientMode)[0]!]! };
    }

    private withCanonicalTemplateLocks<T>(keys: MessageTriggerTemplateKey[], work: (transaction: Prisma.TransactionClient) => Promise<T>, transaction: Prisma.TransactionClient): Promise<T> {
        const sorted = [...new Set(keys.map((key) => this.getRuleSystemTemplateKey(key)).filter((key): key is SystemTemplateKey => key !== null))].sort();
        const lock = (index: number, tx: Prisma.TransactionClient): Promise<T> => index === sorted.length ? work(tx)
            : this.templateAutomationLock.runExclusive(sorted[index]!, (next) => lock(index + 1, next), tx);
        return lock(0, transaction);
    }

    private async effectiveGroupStates(branchId: string, draft: MessageTriggerRuleGroupDraft, transaction: Prisma.TransactionClient, previous?: MessageTriggerRuleEntity): Promise<UpsertRuleParams[]> {
        const base = previous ? { ...previous } : {};
        const states = this.groupDraftRules(draft).map((params) => ({ ...base,
            ...Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined)),
            sendTime: params.sendTime ?? previous?.sendTime,
        } as UpsertRuleParams));
        const parentEnabled = await this.messageAutomationActivationService!.getTriggerDispatchEnabled(branchId, transaction);
        for (const state of states) {
            state.sendTime ??= await this.getDefaultRuleSendTime(branchId, transaction);
            if (!parentEnabled && draft.isActive !== true) state.isActive = false;
            this.validateRule(state);
            if (state.isActive !== false) await this.messageAutomationActivationService!.assertTriggerDispatchEnabled(branchId, transaction);
            await this.ensureActiveRuleTemplateVariablesSupported(branchId, state, transaction);
        }
        return states;
    }

    private async createCaregiverRuleGroup(branchId: string, draft: MessageTriggerRuleGroupDraft): Promise<MessageTriggerRuleGroupView> {
        await this.ensureTriggerSchemaReady();
        await this.messageSenderApprovalService.ensureApproved(branchId);
        if (!this.messageAutomationBranchLockService || !this.messageAutomationActivationService) throw new ServiceUnavailableException(codeOnlyProblemBody("DEPENDENCY_UNAVAILABLE"));
        const id = await this.messageAutomationBranchLockService.runExclusive(branchId, (transaction) => this.withCanonicalTemplateLocks(
            Object.values(draft.recipientTemplates), async (tx) => {
                const states = await this.effectiveGroupStates(branchId, draft, tx);
                for (const state of states) await this.assertNoSemanticDuplicate(branchId, state, tx);
                const group = await this.ruleRepository.createGroup(branchId, draft.name, draft.recipientMode, tx);
                for (const state of states) {
                    const child = await this.ruleRepository.create(branchId, MessageTriggerRuleEntity.create({ branchId, ...state, groupId: group.id,
                        offsetDays: this.normalizeOffsetDays(state.offsetType, state.offsetDays) }), tx);
                    await this.ruleRepository.markJobsStale(branchId, child.id, tx);
                }
                return group.id;
            }, transaction));
        for (const rule of await this.ruleRepository.findGroupRules(branchId, id)) await this.reconcileRuleGenerationAfterMutation(branchId, rule.id);
        return this.getRuleGroup(branchId, id);
    }

    private async replaceGroupProjection(branchId: string, group: MessageTriggerRuleGroupEntity, draft: MessageTriggerRuleGroupDraft, transaction: Prisma.TransactionClient): Promise<void> {
        const current = await this.ruleRepository.findGroupRules(branchId, group.id, transaction);
        const all = await this.ruleRepository.findGroupRules(branchId, group.id, transaction, true);
        if (!current.length) this.groupConflict(group);
        const states = await this.effectiveGroupStates(branchId, draft, transaction, current[0]);
        for (const state of states) await this.assertNoSemanticDuplicate(branchId, state, transaction, group.id);
        for (const child of current.filter((child) => !states.some((state) => state.recipientType === child.recipientType))) {
            if (!await this.ruleRepository.deleteIfTargetMatchesAndFenceJobs(branchId, child, "Rule recipient removed", new Date(), transaction)) this.groupConflict(group);
        }
        for (const state of states) {
            const existing = all.find((child) => child.recipientType === state.recipientType);
            if (existing) {
                const next = MessageTriggerRuleEntity.reconstitute(existing.id, existing.branchId, existing.name, existing.isActive, existing.eventType,
                    existing.offsetType, existing.offsetDays, existing.recipientType, existing.templateKey, existing.createdAt, existing.updatedAt,
                    existing.isDefault, existing.jobsStale, existing.sendTime, existing.targetClientStatus, existing.retryOnFailure, existing.groupId);
                next.update({ ...state, offsetDays: this.normalizeOffsetDays(state.offsetType, state.offsetDays) });
                const saved = current.some((child) => child.id === existing.id)
                    ? await this.ruleRepository.updateIfTargetMatchesAndFenceJobs(branchId, existing, next, "Rule updated", new Date(), transaction)
                    : await this.ruleRepository.restoreGroupRule(branchId, group.id, next, transaction);
                if (!saved) this.groupConflict(group);
                await this.ruleRepository.markJobsStale(branchId, saved.id, transaction);
            } else {
                const saved = await this.ruleRepository.create(branchId, MessageTriggerRuleEntity.create({ branchId, ...state, groupId: group.id,
                    offsetDays: this.normalizeOffsetDays(state.offsetType, state.offsetDays) }), transaction);
                await this.ruleRepository.markJobsStale(branchId, saved.id, transaction);
            }
        }
        group.name = draft.name; group.recipientMode = draft.recipientMode;
        if (!await this.ruleRepository.updateGroupCAS(branchId, group, group.version, transaction)) this.groupConflict(group);
    }

    private projectRuleGroup(group: MessageTriggerRuleGroupEntity, rules: MessageTriggerRuleEntity[]): MessageTriggerRuleGroupView {
        const first = rules[0];
        if (!first) throw new ServiceUnavailableException(codeOnlyProblemBody("DEPENDENCY_UNAVAILABLE"));
        return { ...group, rules, eventType: first.eventType, offsetType: first.offsetType, offsetDays: first.offsetDays,
            sendTime: first.sendTime, targetClientStatus: first.targetClientStatus, retryOnFailure: first.retryOnFailure,
            isActive: rules.every((rule) => rule.isActive), recipientTemplates: Object.fromEntries(rules.map((rule) => [rule.recipientType, rule.templateKey])) };
    }

    private groupConflict(group: MessageTriggerRuleGroupEntity): never {
        throw new ConflictException({ ...codeOnlyProblemBody("REQUEST_CONFLICT"), groupId: group.id, currentVersion: group.version });
    }

    private async withRuleGroupLock<T>(branchId: string, groupId: string, work: (group: MessageTriggerRuleGroupEntity, transaction: Prisma.TransactionClient) => Promise<T>, transaction?: Prisma.TransactionClient, templateParams?: UpsertRuleParams | UpsertRuleParams[] | ((transaction: Prisma.TransactionClient) => Promise<UpsertRuleParams>)): Promise<T> {
        if (!this.messageAutomationBranchLockService) throw new ServiceUnavailableException(codeOnlyProblemBody("DEPENDENCY_UNAVAILABLE"));
        return this.messageAutomationBranchLockService.runExclusive(branchId, async (writeTransaction) => {
            const effectiveTemplateParams = typeof templateParams === "function" ? await templateParams(writeTransaction) : templateParams;
            const mutate = async (lockedTransaction: Prisma.TransactionClient) => {
                const group = await this.ruleRepository.lockGroup(branchId, groupId, lockedTransaction);
                if (!group) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
                await this.ruleRepository.lockGroupRules(branchId, groupId, lockedTransaction);
                return work(group, lockedTransaction);
            };
            const current = await this.ruleRepository.findGroupRules(branchId, groupId, writeTransaction);
            const requested = effectiveTemplateParams ? Array.isArray(effectiveTemplateParams) ? effectiveTemplateParams : [effectiveTemplateParams] : [];
            return this.withCanonicalTemplateLocks([...current.map((rule) => rule.templateKey), ...requested.map((rule) => rule.templateKey)], mutate, writeTransaction);
        }, transaction);
    }

    private async refuseBothChild(branchId: string, rule: MessageTriggerRuleEntity, transaction: Prisma.TransactionClient): Promise<void> {
        if (!rule.groupId) return;
        const group = await this.ruleRepository.findGroup(branchId, rule.groupId, transaction);
        if (group?.recipientMode === "BOTH_EMPLOYEES") this.groupConflict(group);
    }

    private async assertSingletonGroup(branchId: string, rule: MessageTriggerRuleEntity, transaction: Prisma.TransactionClient): Promise<MessageTriggerRuleGroupEntity | null> {
        if (!rule.groupId) return null;
        const group = await this.ruleRepository.lockGroup(branchId, rule.groupId, transaction);
        if (!group) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        if (group.recipientMode === "BOTH_EMPLOYEES") this.groupConflict(group);
        await this.ruleRepository.lockGroupRules(branchId, group.id, transaction);
        const children = await this.ruleRepository.findGroupRules(branchId, group.id, transaction);
        if (children.length !== 1 || children[0]?.id !== rule.id) this.groupConflict(group);
        return group;
    }

    private async assertNoSemanticDuplicate(branchId: string, candidate: UpsertRuleParams, transaction: Prisma.TransactionClient, excludedGroupId?: string): Promise<void> {
        // Only configurable automatic rules participate; default/system/manual
        // senders have their own specialized APIs and are never conflated.
        if (!isConfigurableSmsTriggerTemplate(candidate.templateKey)) return;
        // IMMEDIATE recipes use now; stored HH:mm does not distinguish a send.
        const effectiveSendTime = candidate.offsetType === MessageTriggerOffsetType.IMMEDIATE ? null : candidate.sendTime;
        const rules = await this.ruleRepository.findGroupDuplicateCandidates(branchId, transaction);
        const duplicate = rules.find((rule) => rule.branchId === branchId && !rule.isDefault
            && !MessageTriggerRuleEntity.isReservedId(rule.id) && !isManualMessageTriggerRule(rule)
            && isConfigurableSmsTriggerTemplate(rule.templateKey) && (!excludedGroupId || rule.groupId !== excludedGroupId)
            && rule.recipientType === candidate.recipientType && rule.eventType === candidate.eventType
            && this.semanticRuleOffset(rule) === this.semanticRuleOffset(candidate)
            && (rule.offsetType === MessageTriggerOffsetType.IMMEDIATE ? null : rule.sendTime) === effectiveSendTime
            && rule.targetClientStatus === (candidate.targetClientStatus ?? "all")
            && rule.templateKey === candidate.templateKey);
        if (duplicate) throw new ConflictException({ ...codeOnlyProblemBody("REQUEST_CONFLICT"), groupId: duplicate.groupId, ruleId: duplicate.id });
    }

    private semanticRuleOffset(rule: Pick<UpsertRuleParams, "offsetType" | "offsetDays">): string {
        if (rule.offsetType === MessageTriggerOffsetType.IMMEDIATE) return "immediate";
        const days = this.normalizeOffsetDays(rule.offsetType, rule.offsetDays);
        return `calendar:${rule.offsetType === MessageTriggerOffsetType.BEFORE_DAYS ? -days : days}`;
    }

    private async advanceRuleGroup(branchId: string, group: MessageTriggerRuleGroupEntity, rule: MessageTriggerRuleEntity, transaction: Prisma.TransactionClient): Promise<void> {
        group.name = rule.name;
        group.recipientMode = rule.recipientType;
        if (!await this.ruleRepository.updateGroupCAS(branchId, group, group.version, transaction)) this.groupConflict(group);
    }

    private async mutateGroupedRule(branchId: string, group: MessageTriggerRuleGroupEntity, current: MessageTriggerRuleEntity, params: Partial<UpsertRuleParams>, transaction: Prisma.TransactionClient, publicDraft?: MessageTriggerRuleGroupDraft): Promise<MessageTriggerRuleEntity> {
        // The duplicate predicate and entity update must inspect the same
        // effective state. groupDraftRule includes omitted keys as undefined.
        const state: UpsertRuleParams = {
            name: params.name === undefined ? current.name : params.name,
            isActive: params.isActive === undefined ? current.isActive : params.isActive,
            eventType: params.eventType === undefined ? current.eventType : params.eventType,
            offsetType: params.offsetType === undefined ? current.offsetType : params.offsetType,
            offsetDays: params.offsetDays === undefined ? current.offsetDays : params.offsetDays,
            sendTime: params.sendTime === undefined ? current.sendTime : params.sendTime,
            recipientType: params.recipientType === undefined ? current.recipientType : params.recipientType,
            templateKey: params.templateKey === undefined ? current.templateKey : params.templateKey,
            targetClientStatus: params.targetClientStatus === undefined ? current.targetClientStatus : params.targetClientStatus,
            retryOnFailure: params.retryOnFailure === undefined ? current.retryOnFailure : params.retryOnFailure,
        };
        if (publicDraft) this.validatePublicRuleGroup(publicDraft, state);
        else this.validateRule(state, current.templateKey);
        const parentEnabled = await this.messageAutomationActivationService!.getTriggerDispatchEnabled(branchId, transaction);
        if (!parentEnabled && params.isActive !== true) state.isActive = false;
        return this.runRuleTemplateMutation(branchId, state, async (writeTransaction) => {
            await this.assertNoSemanticDuplicate(branchId, state, writeTransaction, group.id);
            const next = MessageTriggerRuleEntity.reconstitute(current.id, current.branchId, current.name, current.isActive, current.eventType,
                current.offsetType, current.offsetDays, current.recipientType, current.templateKey, current.createdAt, current.updatedAt,
                current.isDefault, current.jobsStale, current.sendTime, current.targetClientStatus, current.retryOnFailure, current.groupId);
            next.update({ ...state, offsetDays: this.normalizeOffsetDays(state.offsetType, state.offsetDays) });
            const updated = await this.ruleRepository.updateIfTargetMatchesAndFenceJobs(branchId, current, next, "Rule updated", new Date(), writeTransaction);
            if (!updated) this.groupConflict(group);
            await this.advanceRuleGroup(branchId, group, updated, writeTransaction);
            return updated;
        }, transaction, { allowPersistedActivationUnderParentOff: params.isActive === undefined, templatesPrelocked: true });
    }

    private async deleteGroupedRules(branchId: string, group: MessageTriggerRuleGroupEntity, transaction: Prisma.TransactionClient): Promise<void> {
        const rules = await this.ruleRepository.findGroupRules(branchId, group.id, transaction);
        for (const rule of rules) {
            if (rule.isDefault || MessageTriggerRuleEntity.isReservedId(rule.id)) throw new ConflictException(codeOnlyProblemBody("MESSAGE_DEFAULT_RULE_DELETE_BLOCKED"));
            if (!await this.ruleRepository.deleteIfTargetMatchesAndFenceJobs(branchId, rule, "Rule deleted", new Date(), transaction)) this.groupConflict(group);
        }
        await this.ruleRepository.softDeleteGroup(branchId, group.id, transaction);
    }

    async getRule(branchId: string, id: string): Promise<MessageTriggerRuleEntity> {
        await this.ensureTriggerSchemaReady();
        const rule = await this.ruleRepository.findById(branchId, id);
        if (!rule) {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }
        if (!(await this.isMessageAutomationParentEnabled(branchId))) {
            rule.isActive = false;
        }
        return rule;
    }

    async activateRuleWithParent(
        branchId: string,
        id: string,
        options?: { actor?: AdminAuditActor },
    ): Promise<MessageTriggerRuleEntity> {
        await this.ensureTriggerSchemaReady();
        if (!this.messageAutomationActivationService || !this.messageAutomationBranchLockService) {
            throw new ServiceUnavailableException("Message automation activation is not configured");
        }
        await this.messageSenderApprovalService.ensureApproved(branchId);
        return this.messageAutomationBranchLockService.runExclusive(branchId, async (transaction) => {
            // Read the candidate only after the branch lock is held. A stale
            // pre-lock snapshot could validate the wrong template while a
            // concurrent metadata update changes the rule.
            const candidate = (await this.ruleRepository.findAll(branchId, transaction)).find((rule) => rule.id === id);
            if (!candidate) throw new NotFoundException(`Trigger rule ${id} not found`);
            await this.refuseBothChild(branchId, candidate, transaction);
            const activate = async () => {
                const group = await this.assertSingletonGroup(branchId, candidate, transaction);
                const activated = await this.messageAutomationActivationService!.activateRuleWithParent(branchId, id, options, transaction);
                if (group) await this.advanceRuleGroup(branchId, group, activated, transaction);
                return activated;
            };
            if (!isManualMessageTriggerRule(candidate)) {
                const systemTemplateKey = this.getRuleSystemTemplateKey(candidate.templateKey);
                if (!systemTemplateKey) throw new BadRequestException("SMS 발송 채널이 없는 템플릿입니다.");
                return this.templateAutomationLock.runExclusive(
                    systemTemplateKey,
                    async () => {
                        await this.ensureActiveRuleTemplateVariablesSupported(branchId, {
                            name: candidate.name,
                            isActive: true,
                            eventType: candidate.eventType,
                            offsetType: candidate.offsetType,
                            offsetDays: candidate.offsetDays,
                            sendTime: candidate.sendTime,
                            recipientType: candidate.recipientType,
                            templateKey: candidate.templateKey,
                        });
                        return activate();
                    },
                    transaction,
                );
            }
            return activate();
        });
    }

    async updateRuleBranchActivation(branchId: string, id: string, isActive: boolean): Promise<MessageTriggerRuleEntity> {
        await this.ensureTriggerSchemaReady();
        if (!this.messageAutomationActivationService) {
            throw new ServiceUnavailableException("Message automation activation is not configured");
        }
        const rule = await this.ruleRepository.findById(branchId, id);
        if (rule?.groupId) return this.updateRule(branchId, id, { isActive });
        return this.messageAutomationActivationService.setGlobalRuleBranchActivation(branchId, id, isActive);
    }

    listTemplates(params: {
        eventType?: MessageTriggerEventType;
        recipientType?: MessageTriggerRecipientType;
    }) {
        return getMessageTriggerTemplateCatalog("sms").filter((item) => {
            if (!isConfigurableSmsTriggerTemplate(item.key)) return false;
            if (params.eventType && !item.allowedEventTypes.includes(params.eventType)) return false;
            if (
                params.recipientType &&
                !item.allowedRecipientTypes.includes(params.recipientType)
            ) {
                return false;
            }
            return true;
        });
    }

    /** Read the validated branch default before binding a rule creation proposal. */
    async getDefaultRuleSendTime(branchId: string, transaction?: Prisma.TransactionClient): Promise<string> {
        return (await this.getDispatchTimingPolicy(branchId, transaction)).defaultRuleSendTime;
    }

    async createRule(
        branchId: string,
        params: UpsertRuleParams,
        transaction?: Prisma.TransactionClient,
    ): Promise<MessageTriggerRuleEntity> {
        await this.ensureTriggerSchemaReady();
        await this.messageSenderApprovalService.ensureApproved(branchId);
        this.validateRule(params);
        // A newly created rule always gets a fresh, DB-generated id — it can never be the
        // SERVICE_END_NOTICE system manual row (id = SERVICE_END_NOTICE_RULE_ID), so a new
        // branch rule is always automatic regardless of templateKey (BJJ-342).
        const isAutomaticRule = true;
        if (isAutomaticRule && !this.messageAutomationActivationService) {
            throw new ServiceUnavailableException("Message automation activation is not configured");
        }
        let persistedParams: UpsertRuleParams = {
            ...params,
            sendTime: params.sendTime ?? await this.getDefaultRuleSendTime(branchId, transaction),
        };
        const persistRule = async (writeTransaction: Prisma.TransactionClient) => {
            await this.assertNoSemanticDuplicate(branchId, persistedParams, writeTransaction);
            const group = await this.ruleRepository.createGroup(branchId, persistedParams.name, persistedParams.recipientType, writeTransaction);
            const rule = await this.ruleRepository.create(
                branchId,
                MessageTriggerRuleEntity.create({
                    branchId,
                    ...persistedParams,
                    groupId: group.id,
                    offsetDays: this.normalizeOffsetDays(persistedParams.offsetType, persistedParams.offsetDays),
                }),
                writeTransaction,
            );
            await this.ruleRepository.markJobsStale(branchId, rule.id, writeTransaction);
            return rule;
        };
        const rule = await this.runRuleTemplateMutation(
            branchId,
            persistedParams,
            persistRule,
            transaction,
            {
                resolveParams: async (writeTransaction) => {
                    // Same reasoning as isAutomaticRule above: a new rule is never the system row.
                    if (
                        !(await this.messageAutomationActivationService!.getTriggerDispatchEnabled(branchId, writeTransaction))
                    ) {
                        if (params.isActive === true) {
                            return { ...persistedParams, isActive: true };
                        }
                        persistedParams = { ...persistedParams, isActive: false };
                    }
                    return persistedParams;
                },
            },
        );
        // Agent capability creates may still be inside their caller-owned
        // transaction, so the global repositories cannot safely observe that
        // row until commit. HTTP/admin creates have no transaction and can
        // converge the generation before the success response is returned.
        if (transaction) return rule;
        return await this.reconcileRuleGenerationAfterMutation(branchId, rule.id) ?? rule;
    }

    async updateRule(
        branchId: string,
        id: string,
        params: Partial<UpsertRuleParams>,
    ): Promise<MessageTriggerRuleEntity> {
        await this.ensureTriggerSchemaReady();
        await this.messageSenderApprovalService.ensureApproved(branchId);
        const rule = await this.ruleRepository.findById(branchId, id);
        if (!rule) throw new NotFoundException(`Trigger rule ${id} not found`);
        if (rule.groupId) {
            const updated = await this.withRuleGroupLock(branchId, rule.groupId, async (group, transaction) => {
                if (group.recipientMode === "BOTH_EMPLOYEES") this.groupConflict(group);
                const current = await this.ruleRepository.findById(branchId, id, transaction);
                if (!current || current.groupId !== group.id) this.groupConflict(group);
                await this.assertSingletonGroup(branchId, current, transaction);
                return this.mutateGroupedRule(branchId, group, current, params, transaction);
            }, undefined, async (transaction) => {
                // Branch serialization must precede the key read: a public PUT
                // may have replaced the template after the initial legacy read.
                const current = await this.ruleRepository.findById(branchId, id, transaction);
                if (!current) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
                if (current.groupId !== rule.groupId) {
                    throw new ConflictException({ ...codeOnlyProblemBody("REQUEST_CONFLICT"), groupId: rule.groupId });
                }
                return {
                    ...current,
                    templateKey: params.templateKey === undefined ? current.templateKey : params.templateKey,
                    isActive: params.isActive === undefined ? current.isActive : params.isActive,
                };
            });
            return await this.reconcileRuleGenerationAfterMutation(branchId, updated.id) ?? updated;
        }
        const metadataOnlyUpdate = params.isActive === undefined;
        let effectiveRule = rule;
        let effectiveState: UpsertRuleParams = {
            name: params.name ?? rule.name,
            isActive: params.isActive ?? rule.isActive,
            eventType: params.eventType ?? rule.eventType,
            offsetType: params.offsetType ?? rule.offsetType,
            offsetDays: params.offsetDays ?? rule.offsetDays,
            sendTime: params.sendTime === undefined ? rule.sendTime : params.sendTime,
            recipientType: params.recipientType ?? rule.recipientType,
            templateKey: params.templateKey ?? rule.templateKey,
            targetClientStatus: params.targetClientStatus ?? rule.targetClientStatus,
            retryOnFailure: params.retryOnFailure ?? rule.retryOnFailure,
        };

        this.validateRule(effectiveState, rule.templateKey);
        const updated = await this.runRuleTemplateMutation(branchId, effectiveState, async (transaction) => {
            effectiveRule.update({
                ...effectiveState,
                offsetDays: this.normalizeOffsetDays(effectiveState.offsetType, effectiveState.offsetDays),
            });
            const persisted = await this.ruleRepository.update(branchId, effectiveRule, transaction);
            await this.ruleRepository.markJobsStale(branchId, persisted.id, transaction);
            return persisted;
        }, undefined, {
            allowPersistedActivationUnderParentOff: metadataOnlyUpdate,
            resolveParams: async (transaction) => {
                const current = await this.ruleRepository.findById(branchId, id, transaction);
                if (!current) throw new NotFoundException(`Trigger rule ${id} not found`);
                effectiveRule = current;
                const templateKey = params.templateKey ?? current.templateKey;
                const automatic = !isManualMessageTriggerRule({ id: current.id, templateKey });
                if (automatic && !this.messageAutomationActivationService) {
                    throw new ServiceUnavailableException("Message automation activation is not configured");
                }
                const parentEnabled = !automatic
                    ? true
                    : await this.messageAutomationActivationService!.getTriggerDispatchEnabled(branchId, transaction);
                const requestedActive = params.isActive ?? current.isActive;
                const isActive = !parentEnabled && automatic
                    ? (params.isActive === true ? true : false)
                    : requestedActive;
                effectiveState = {
                    name: params.name ?? current.name,
                    isActive,
                    eventType: params.eventType ?? current.eventType,
                    offsetType: params.offsetType ?? current.offsetType,
                    offsetDays: params.offsetDays ?? current.offsetDays,
                    sendTime: params.sendTime === undefined ? current.sendTime : params.sendTime,
                    recipientType: params.recipientType ?? current.recipientType,
                    templateKey,
                    targetClientStatus: params.targetClientStatus ?? current.targetClientStatus,
                    retryOnFailure: params.retryOnFailure ?? current.retryOnFailure,
                };
                this.validateRule(effectiveState, current.templateKey);
                return effectiveState;
            },
        });
        await this.cancelPendingJobsForRule(branchId, updated, "Rule updated", false);
        return await this.reconcileRuleGenerationAfterMutation(branchId, updated.id) ?? updated;
    }

    /**
     * Mutate an automation rule against the exact inspected snapshot. The
     * repository performs the branch/resource-scoped conditional update; this
     * method intentionally does not re-read the rule before writing.
     */
    async updateRuleApprovedTarget(
        branchId: string,
        id: string,
        params: Partial<UpsertRuleParams>,
        expectedTargetVersion: string,
        targetSnapshot: Record<string, unknown> | undefined,
    ): Promise<MessageTriggerRuleEntity> {
        const mutationStartedAt = new Date();
        await this.ensureTriggerSchemaReady();
        await this.messageSenderApprovalService.ensureApproved(branchId);
        const expected = this.ruleFromApprovedSnapshot(targetSnapshot);
        if (
            !expected
            || expected.id !== id
            || expected.branchId !== branchId
            || this.ruleTargetVersion(expected) !== expectedTargetVersion
        ) {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/targetVersion",
                code: "INVALID_VALUE",
                detail: "Automation rule approval snapshot is missing or stale",
                location: "body",
            }));
        }

        const nextState: UpsertRuleParams = {
            name: params.name ?? expected.name,
            isActive: params.isActive ?? expected.isActive,
            eventType: params.eventType ?? expected.eventType,
            offsetType: params.offsetType ?? expected.offsetType,
            offsetDays: params.offsetDays ?? expected.offsetDays,
            sendTime: params.sendTime === undefined ? expected.sendTime : params.sendTime,
            recipientType: params.recipientType ?? expected.recipientType,
            templateKey: params.templateKey ?? expected.templateKey,
            targetClientStatus: params.targetClientStatus ?? expected.targetClientStatus,
            retryOnFailure: params.retryOnFailure ?? expected.retryOnFailure,
        };
        if (
            !isManualMessageTriggerRule({ id: expected.id, templateKey: nextState.templateKey })
            && !this.messageAutomationActivationService
        ) {
            throw new ServiceUnavailableException("Message automation activation is not configured");
        }
        this.validateRule(nextState, expected.templateKey);
        const next = MessageTriggerRuleEntity.reconstitute(
            expected.id,
            expected.branchId,
            expected.name,
            expected.isActive,
            expected.eventType,
            expected.offsetType,
            expected.offsetDays,
            expected.recipientType,
            expected.templateKey,
            expected.createdAt,
            expected.updatedAt,
            expected.isDefault,
            expected.jobsStale,
            expected.sendTime,
            expected.targetClientStatus,
            expected.retryOnFailure,
            expected.groupId,
        );
        next.update({
            ...nextState,
            offsetDays: this.normalizeOffsetDays(nextState.offsetType, nextState.offsetDays),
        });
        const nextForWrite = next;
        let targetGroup: MessageTriggerRuleGroupEntity | null = null;

        const updated = await this.runRuleTemplateMutation(
            branchId,
            nextState,
            async (transaction) => {
                if (nextForWrite.groupId) {
                    const current = await this.ruleRepository.findById(branchId, id, transaction);
                    if (current) targetGroup = await this.assertSingletonGroup(branchId, current, transaction);
                }
                if (targetGroup) await this.assertNoSemanticDuplicate(branchId, nextForWrite, transaction, targetGroup.id);
                const saved = await this.ruleRepository.updateIfTargetMatchesAndFenceJobs(branchId, expected, nextForWrite, "Rule updated", mutationStartedAt, transaction);
                if (saved && targetGroup) await this.advanceRuleGroup(branchId, targetGroup, saved, transaction);
                return saved;
            },
            undefined,
            {
                oldTemplateKeys: async (tx) => {
                    const current = await this.ruleRepository.findById(branchId, id, tx);
                    return current ? [current.templateKey] : [];
                },
                allowPersistedActivationUnderParentOff: params.isActive === undefined,
                resolveParams: async (transaction) => {
                    const current = await this.ruleRepository.findById(branchId, id, transaction);
                    if (!current) return nextState;
                    await this.refuseBothChild(branchId, current, transaction);
                    // Keep the approved hash/CAS unchanged. Membership is owned by
                    // the locked current parent, never reconstructed as standalone.
                    expected.groupId = current.groupId;
                    nextForWrite.groupId = current.groupId;
                    const templateKey = params.templateKey ?? current.templateKey;
                    const automatic = !isManualMessageTriggerRule({ id: current.id, templateKey });
                    if (automatic && !this.messageAutomationActivationService) {
                        throw new ServiceUnavailableException("Message automation activation is not configured");
                    }
                    const parentEnabled = automatic
                        ? await this.messageAutomationActivationService!.getTriggerDispatchEnabled(branchId, transaction)
                        : true;
                    const requestedActive = params.isActive ?? current.isActive;
                    const resolvedState: UpsertRuleParams = {
                        name: params.name ?? current.name,
                        isActive: !parentEnabled && automatic
                            ? (params.isActive === true ? true : false)
                            : requestedActive,
                        eventType: params.eventType ?? current.eventType,
                        offsetType: params.offsetType ?? current.offsetType,
                        offsetDays: params.offsetDays ?? current.offsetDays,
                        sendTime: params.sendTime === undefined ? current.sendTime : params.sendTime,
                        recipientType: params.recipientType ?? current.recipientType,
                        templateKey,
                        targetClientStatus: params.targetClientStatus ?? current.targetClientStatus,
                        retryOnFailure: params.retryOnFailure ?? current.retryOnFailure,
                    };
                    this.validateRule(resolvedState, current.templateKey);
                    nextForWrite.update({
                        ...resolvedState,
                        offsetDays: this.normalizeOffsetDays(
                            resolvedState.offsetType,
                            resolvedState.offsetDays,
                        ),
                    });
                    return resolvedState;
                },
            },
        );
        if (!updated) {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/targetVersion",
                code: "INVALID_VALUE",
                detail: "Automation rule changed after approval",
                location: "body",
            }));
        }
        await this.refreshReceiptChildren(branchId, { ruleId: id }).catch(() => {
            this.logger.warn(`Receipt recovery refresh will be retried for rule ${id}`);
        });
        return updated;
    }

    async deleteRule(branchId: string, id: string): Promise<void> {
        if (MessageTriggerRuleEntity.isReservedId(id)) {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }
        await this.ensureTriggerSchemaReady();
        const rule = await this.getRule(branchId, id);
        if (rule.isDefault) {
            throw new ConflictException(codeOnlyProblemBody("MESSAGE_DEFAULT_RULE_DELETE_BLOCKED"));
        }
        if (rule.groupId) {
            await this.withRuleGroupLock(branchId, rule.groupId, async (group, transaction) => {
                if (group.recipientMode === "BOTH_EMPLOYEES") this.groupConflict(group);
                const current = await this.ruleRepository.findById(branchId, id, transaction);
                if (!current || current.groupId !== group.id) this.groupConflict(group);
                await this.assertSingletonGroup(branchId, current, transaction);
                await this.deleteGroupedRules(branchId, group, transaction);
            });
            return;
        }
        await this.cancelPendingJobsForRule(branchId, rule, "Rule deleted", false);
        await this.ruleRepository.delete(branchId, id);
    }

    /** Delete an automation rule only when its inspected snapshot still matches. */
    async deleteRuleApprovedTarget(
        branchId: string,
        id: string,
        expectedTargetVersion: string,
        targetSnapshot: Record<string, unknown> | undefined,
    ): Promise<void> {
        if (MessageTriggerRuleEntity.isReservedId(id)) {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }
        const mutationStartedAt = new Date();
        await this.ensureTriggerSchemaReady();
        await this.messageSenderApprovalService.ensureApproved(branchId);
        const expected = this.ruleFromApprovedSnapshot(targetSnapshot);
        if (
            !expected
            || expected.id !== id
            || expected.branchId !== branchId
            || this.ruleTargetVersion(expected) !== expectedTargetVersion
        ) {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/targetVersion",
                code: "INVALID_VALUE",
                detail: "Automation rule approval snapshot is missing or stale",
                location: "body",
            }));
        }
        if (expected.isDefault) {
            throw new ConflictException(codeOnlyProblemBody("MESSAGE_DEFAULT_RULE_DELETE_BLOCKED"));
        }
        const current = await this.ruleRepository.findById(branchId, id);
        const deleted = current?.groupId
            ? await this.withRuleGroupLock(branchId, current.groupId, async (group, transaction) => {
                if (group.recipientMode === "BOTH_EMPLOYEES") this.groupConflict(group);
                expected.groupId = group.id;
                const saved = await this.ruleRepository.deleteIfTargetMatchesAndFenceJobs(branchId, expected, "Rule deleted", mutationStartedAt, transaction);
                if (saved) await this.ruleRepository.softDeleteGroup(branchId, group.id, transaction);
                return saved;
            })
            : await this.ruleRepository.deleteIfTargetMatchesAndFenceJobs(branchId, expected, "Rule deleted", mutationStartedAt);
        if (!deleted) {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/targetVersion",
                code: "INVALID_VALUE",
                detail: "Automation rule changed after approval",
                location: "body",
            }));
        }
    }

    /**
     * Reconciliation must prove the whole automation mutation converged. A
     * matching rule alone is insufficient while its stale-job rebuild is
     * pending or an older active job remains dispatchable.
     */
    async isRuleMutationComplete(
        branchId: string,
        id: string,
        params: Partial<UpsertRuleParams>,
    ): Promise<boolean> {
        const rule = await this.getRule(branchId, id);
        const matches = Object.entries(params).every(([key, value]) => {
            if (value === undefined) return true;
            return JSON.stringify(rule[key as keyof MessageTriggerRuleEntity]) === JSON.stringify(value);
        });
        if (!matches || rule.jobsStale) return false;
        return !(await this.jobRepository.hasActiveJobsBefore(branchId, rule.id, rule.updatedAt));
    }

    private async getDispatchTimingPolicy(branchId: string | null, transaction?: Prisma.TransactionClient) {
        if (!branchId || !this.systemSettingService) {
            throw new ServiceUnavailableException("Message automation policy is not configured");
        }
        return (await this.systemSettingService.getMessageAutomationPolicyConfig(branchId, transaction)).configuration;
    }

    /** Both committed-data callbacks and the scheduler use the same parent transition. */
    async wakeReceiptRecovery(branchId: string, clientId: number): Promise<void> {
        if (!this.receiptRetrySettings || !this.smsDelivery || !(await this.hasTriggerSchema())) return;
        await this.sweepReceiptRecovery(new Date(), { branchId, clientId });
    }

    async wakeReceiptRecoveryForDocument(branchId: string | null, documentId: string): Promise<void> {
        if (!this.receiptRetrySettings || !this.smsDelivery) return;
        const doc = await this.prisma.eformsign_doc.findUnique({
            where: { documentId },
            select: { branchId: true, client: { select: { id: true, branchId: true, deletedAt: true, voucherClient: true } } },
        });
        if (!doc) return;
        const client = doc.client;
        if (!client?.branchId || client.deletedAt || !client.voucherClient
            || (branchId !== null && branchId !== client.branchId)
            || (doc.branchId !== null && doc.branchId !== client.branchId)) return;
        await this.wakeReceiptRecovery(client.branchId, client.id);
    }

    async sweepReceiptRecovery(now = new Date(), client?: { branchId: string; clientId: number }): Promise<void> {
        if (!this.receiptRetrySettings || !this.smsDelivery || !this.messageAutomationBranchLockService) return;
        const candidates = await this.jobRepository.findReceiptRecoveryCandidates?.(now, client) ?? [];
        for (const { id, branchId } of candidates) {
            if (!branchId) continue;
            try {
                await this.messageAutomationBranchLockService.runExclusive(branchId, tx => this.admitReceiptRecovery(tx, id, branchId, now, !!client));
            } catch {
                this.logger.warn(`Receipt recovery recheck failed for job ${id}`);
                // Keep a transiently unreadable original in the same bounded
                // sweep, behind any peers that have not yet been examined.
                await this.prisma.message_trigger_job.updateMany({ where: { id, branchId, recoveryState: "eligible",
                    nextCheckAt: { lte: now } }, data: { nextCheckAt: new Date(now.getTime() + RECEIPT_RECOVERY_RECHECK_MS) } })
                    .catch(() => undefined);
            }
        }
    }

    private async admitReceiptRecovery(
        tx: Prisma.TransactionClient, id: string, branchId: string, now: Date, eager: boolean,
    ): Promise<void> {
        const parent = await tx.message_trigger_job.findFirst({ where: { id, branchId, status: "canceled",
            originalJobId: null, recoveryState: "eligible", nextCheckAt: { not: null } } });
        if (!parent || (!eager && parent.nextCheckAt! > now) || !isReceiptRecoveryReason(parent.recoveryReason)) return;
        const proof = readReceiptObservation(parent.payload);
        const senderApproved = await hasApprovedReceiptSender(tx, branchId);
        const recipe = senderApproved && proof && !parent.canceledByUser
            ? await this.readReceiptRecipe(tx, parent, proof, parent.recoveryReason) : null;
        const dueAt = recipe?.job ? recipe.job.scheduledFor : recipe?.dueAt;
        const due = Math.max(parent.scheduledFor.getTime(), dueAt?.getTime() ?? 0);
        const recheck = now.getTime() + RECEIPT_RECOVERY_RECHECK_MS;
        const nextCheckAt = new Date(due > now.getTime() ? Math.min(due, recheck) : recheck);
        const transition = async (state: "eligible" | "ineligible_terminal" | "admitted", documentId?: number) => {
            const updated = await tx.message_trigger_job.updateMany({
                where: { id, branchId, status: "canceled", recoveryState: "eligible",
                    recoveryEpoch: parent.recoveryEpoch, nextCheckAt: parent.nextCheckAt },
                data: { recoveryState: state,
                    nextCheckAt: state === "eligible" ? nextCheckAt : null,
                    ...(documentId === undefined ? {} : { payload: { ...(parent.payload as Prisma.JsonObject),
                        receiptRecovery: { ...proof, admittedDocumentId: documentId } } }) },
            });
            return updated.count === 1;
        };
        if (!recipe || !proof || parent.clientId === null || now.getTime() > due + RECEIPT_RECOVERY_WAIT_LIMIT_MS) {
            await transition("ineligible_terminal");
            return;
        }
        if (!recipe.job || !recipe.targetMatches || due > now.getTime()) {
            await transition("eligible");
            return;
        }
        const readiness = await this.smsDelivery!.checkReceiptRecovery(branchId, parent.clientId,
            { kind: "waiting_original", observedDocumentId: proof.documentId }, tx);
        if (readiness.kind !== "ready") {
            await transition(readiness.kind === "terminal" ? "ineligible_terminal" : "eligible");
            return;
        }
        if (await this.jobRepository.hasAcceptedOccurrence(recipe.job, tx)) {
            await transition("ineligible_terminal");
            return;
        }
        if (!await transition("admitted", readiness.documentId)) return;
        const admittedAt = new Date(Math.max(now.getTime(), Date.now()));
        const child = await tx.message_trigger_job.create({
            data: {
                branchId, ruleId: parent.ruleId, clientId: parent.clientId, recipientType: parent.recipientType,
                recipientPhone: recipe.job.recipientPhone, templateKey: parent.templateKey,
                scheduledFor: new Date(Math.max(parent.scheduledFor.getTime(), recipe.job.scheduledFor.getTime(), admittedAt.getTime())),
                createdAt: admittedAt,
                dedupeKey: RECEIPT_RECOVERY_PREFIX + id, originalJobId: id,
                recoveryEpoch: parent.recoveryEpoch, recoveryReason: parent.recoveryReason,
                payload: recipe.job.payload as unknown as Prisma.InputJsonObject,
            },
        });
        await this.bindReceiptChild(tx, branchId, child.id);
    }

    private async bindReceiptChild(tx: Prisma.TransactionClient, branchId: string, id: string): Promise<void> {
        const job = await this.jobRepository.findByIdInBranch(branchId, id, tx);
        if (!job || !this.automationDeliveryGate) throw new Error("Receipt recovery materialization is unavailable");
        await this.automationDeliveryGate.bindMaterialization(tx, job,
            (candidate, transaction) => this.deliveryService.resolveCanonicalDeliverySnapshot(candidate, transaction));
    }

    private async readReceiptRecipe(
        tx: Prisma.TransactionClient, parent: message_trigger_job, proof: ReceiptObservation, reason: ReceiptRecoveryReason,
    ): Promise<{ job: MessageTriggerJobEntity; targetMatches: boolean }
        // Only the recipient's data is missing; `dueAt` is null when the end date itself is missing.
        | { job: null; dueAt: Date | null } | null> {
        const { branchId, clientId, ruleId } = parent;
        if (!branchId || clientId === null || parent.employeeScheduleId !== null || !parent.recoveryEpoch
            || !await lockClientForScheduleWrite(tx, branchId, clientId)) return null;
        const rule = await this.lockReceiptRule(tx, branchId, ruleId);
        if (!rule || proof.event !== rule.eventType || proof.slot !== receiptRuleSlot(rule)) return null;
        const epoch = await this.receiptRetrySettings!.readMemberEpoch(branchId, ruleId, reason, tx);
        if (epoch?.getTime() !== parent.recoveryEpoch.getTime()) return null;
        const client = await this.readClientAutomationSource(branchId, clientId, tx);
        if (!client) return null;
        const options = { manual: isManualMessageTriggerJob(parent) };
        const recipe = buildClientMessageRecipe(rule, client, parent.scheduledFor, options);
        if (!recipe) {
            // Report missing data only when a phone and service dates alone would make a recipe. A client
            // held for the open service record is waiting, not unreachable: lift the hold for this probe so
            // `dated` is the recipe the hold suppressed and its due time keeps the 90-day limit running.
            const held = !options.manual && rule.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE
                && isServiceEndNoticeHeldForRecord(client);
            const reachable = { ...client, phone: client.phone || "-", ...(held ? { serviceRecordIncomplete: false } : {}) };
            const dated = buildClientMessageRecipe(rule, reachable, parent.scheduledFor, options);
            const completed = dated ?? buildClientMessageRecipe(rule, { ...reachable,
                startDate: client.startDate ?? parent.scheduledFor, endDate: client.endDate ?? parent.scheduledFor },
            parent.scheduledFor, options);
            return completed ? { job: null, dueAt: dated?.scheduledFor ?? null } : null;
        }
        return { job: MessageTriggerJobEntity.create({ ...recipe, branchId }),
            targetMatches: await targetClientStatusAllowsSend(tx, rule.targetClientStatus, branchId, clientId) };
    }

    private async lockReceiptRule(tx: Prisma.TransactionClient, branchId: string, ruleId: string) {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM message_trigger_rule
            WHERE id = ${ruleId} AND (branch_id = ${branchId}::uuid OR branch_id IS NULL) FOR UPDATE`);
        return this.ruleRepository.findByIdIncludingGlobal(branchId, ruleId, tx);
    }

    private async captureReceiptCancellation(job: MessageTriggerJobEntity, proof: ReceiptRecoveryProof | null,
        observation: ObservedReceiptRule | null): Promise<void> {
        const { branchId, clientId } = job;
        await this.messageAutomationBranchLockService!.runExclusive(branchId!, async tx => {
            const senderApproved = await hasApprovedReceiptSender(tx, branchId!);
            await lockClientForScheduleWrite(tx, branchId!, clientId!);
            const rule = await this.lockReceiptRule(tx, branchId!, job.ruleId);
            const epoch = proof && rule ? await this.receiptRetrySettings!.readMemberEpoch(branchId!, job.ruleId, proof.reason, tx) : null;
            const current = await tx.message_trigger_job.findFirst({ where: { branchId, id: job.id, status: "processing",
                claimToken: job.claimToken, canceledByUser: false, originalJobId: null, firstBlockedAt: null, recoveryReason: null } });
            if (!current) return;
            const providerStarted = await tx.message_log.findFirst({ where: { branchId, triggerJobId: job.id,
                OR: [{ providerCallStartedAt: { not: null } }, { providerAcceptanceState: { not: "prepared" } }] }, select: { id: true } });
            const eligible = !!(senderApproved && proof && epoch && rule && !providerStarted && current.attempts === 0
                && observation?.epoch?.getTime() === epoch.getTime()
                && observation.event === rule.eventType && observation.slot === receiptRuleSlot(rule));
            const blockedAt = job.canceledAt ?? new Date();
            const cancelReason = senderApproved ? job.cancelReason : MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON;
            const updated = await tx.message_trigger_job.updateMany({
                where: { id: job.id, branchId, status: "processing", claimToken: job.claimToken, recoveryReason: null },
                data: { status: "canceled", canceledAt: blockedAt, firstBlockedAt: blockedAt, cancelReason,
                    claimToken: null, processingDeadlineAt: null, nextAttemptAt: null,
                    recoveryReason: proof?.reason ?? RECEIPT_RECOVERY_REFUSED, recoveryEpoch: eligible ? epoch : null,
                    recoveryState: eligible ? "eligible" : "ineligible_terminal",
                    nextCheckAt: eligible ? new Date(blockedAt.getTime() + RECEIPT_RECOVERY_RECHECK_MS) : null,
                    ...(observation ? { payload: { ...(current.payload as Prisma.JsonObject), receiptRecovery: {
                        event: observation.event, slot: observation.slot, documentId: proof?.documentId ?? null,
                    } } } : {}) },
            });
            // A held receipt leaves no draft pending on its canceled original.
            if (updated.count === 1) await this.failHeldReceiptDrafts(tx, branchId!, job.id, cancelReason);
        });
    }

    /** A recovery child refused during its preparation: its original waits again if a wait can follow, or the child ends. */
    private async settleRefusedReceiptChild(job: MessageTriggerJobEntity, proof: ReceiptRecoveryProof | null): Promise<void> {
        const branchId = job.branchId!;
        // Without a proof there is nothing to wait for.
        if (!proof) await this.persistTriggerJobStatus(job, "persist canceled trigger preparation");
        await this.messageAutomationBranchLockService!.runExclusive(branchId, async tx => {
            // The fence writes the child itself, and a reopening deletes it: nothing to persist afterwards.
            if (proof) await this.fenceReceiptChild(tx, job, "processing", undefined, false, job.cancelReason!);
            const ended = await tx.message_trigger_job.findFirst({ where: { id: job.id, branchId, status: "canceled" },
                select: { cancelReason: true } });
            if (ended) await this.failHeldReceiptDrafts(tx, branchId, job.id, ended.cancelReason);
        });
    }

    /**
     * Ends the unsent drafts of a refused receipt job. They stay attached to it, and their marker
     * makes retryById refuse to resend their outdated content.
     */
    private async failHeldReceiptDrafts(tx: Prisma.TransactionClient, branchId: string, jobId: string,
        reason: string | null): Promise<void> {
        await tx.$executeRaw(Prisma.sql`
            UPDATE message_log SET status = 'failed', next_retry_at = NULL, error_message = ${reason},
                updated_at = clock_timestamp(),
                variables = variables || jsonb_build_object('supersededTriggerJobId', ${jobId}::text)
            WHERE branch_id = ${branchId}::uuid AND trigger_job_id = ${jobId} AND provider = 'aligo_sms'
              AND provider_acceptance_state = 'prepared' AND provider_call_started_at IS NULL
        `);
    }

    /** The existing transport retry owns its branch, source, rule and job locks. */
    async permitsReceiptTransportRetry(tx: Prisma.TransactionClient, child: message_trigger_job, job: MessageTriggerJobEntity): Promise<boolean> {
        const { branchId, clientId, originalJobId } = child;
        if (!branchId || clientId === null || !originalJobId || child.dedupeKey !== RECEIPT_RECOVERY_PREFIX + originalJobId
            || child.canceledByUser || child.templateKey !== MessageTriggerTemplateKey.SERVICE_END_NOTICE
            || child.recipientType !== MessageTriggerRecipientType.CLIENT || !isReceiptRecoveryReason(child.recoveryReason)
            || !this.receiptRetrySettings || !this.smsDelivery || !await hasApprovedReceiptSender(tx, branchId)) return false;
        const parent = await tx.message_trigger_job.findFirst({ where: { id: originalJobId, branchId, clientId, ruleId: child.ruleId,
            status: "canceled", canceledByUser: false, recoveryState: "admitted", recoveryReason: child.recoveryReason,
            recoveryEpoch: child.recoveryEpoch, originalJobId: null } });
        const proof = parent && readReceiptObservation(parent.payload);
        if (!parent || !proof || proof.admittedDocumentId == null) return false;
        const current = await this.readReceiptRecipe(tx, parent, proof, child.recoveryReason);
        if (!current?.job || !current.targetMatches || child.recipientPhone !== current.job.recipientPhone
            || child.scheduledFor.getTime() !== Math.max(parent.scheduledFor.getTime(), child.createdAt.getTime(), current.job.scheduledFor.getTime())) return false;
        return (await this.smsDelivery.checkReceiptRecovery(branchId, clientId,
            { kind: "prepared", job, admittedDocumentId: proof.admittedDocumentId }, tx)).kind === "ready";
    }

    private async fenceOrdinaryReceiptProvider(tx: Prisma.TransactionClient, job: MessageTriggerJobEntity,
        observation: ObservedReceiptRule | null) {
        const branchId = job.branchId!;
        const clientId = job.clientId!;
        const senderApproved = await hasApprovedReceiptSender(tx, branchId);
        const clientLocked = await lockClientForScheduleWrite(tx, branchId, clientId);
        // Lock order: client, then rule, then documents, as readReceiptRecipe does.
        const rule = senderApproved && clientLocked && observation
            ? await this.lockReceiptRule(tx, branchId, job.ruleId) : null;
        const epoch = rule
            ? await this.receiptRetrySettings!.readMemberEpoch(branchId, job.ruleId, "current_contract_pdf_pending", tx) : null;
        const readiness = senderApproved && clientLocked
            ? await this.smsDelivery!.checkReceiptRecovery(branchId, clientId, { kind: "prepared", job }, tx) : null;
        if (readiness?.kind === "ready") return "allow" as const;
        const canceledAt = new Date();
        const claim = { id: job.id, branchId, clientId, status: "dispatching", claimToken: job.claimToken };
        const canceled = { status: "canceled", canceledAt, claimToken: null, processingDeadlineAt: null, nextAttemptAt: null,
            cancelReason: senderApproved ? RECEIPT_RECOVERY_REFUSED : MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON };
        // A wait can outlive this refusal: the original waits, on the terms of a refused preparation.
        const documentId = readiness?.kind === "waiting" ? readiness.preparedDocumentId : undefined;
        const waiting = documentId !== undefined && rule && epoch && observation
            && observation.epoch?.getTime() === epoch.getTime()
            && observation.event === rule.eventType && observation.slot === receiptRuleSlot(rule)
            && !await this.hasStartedReceiptAttempt(tx, branchId, job.id)
            ? await tx.message_trigger_job.findFirst({ where: { ...claim, attempts: 0, canceledByUser: false,
                originalJobId: null, firstBlockedAt: null, recoveryReason: null }, select: { payload: true } })
            : null;
        const updated = await tx.message_trigger_job.updateMany({ where: claim, data: waiting && observation ? {
            ...canceled, firstBlockedAt: canceledAt, recoveryReason: "current_contract_pdf_pending", recoveryEpoch: epoch,
            recoveryState: "eligible", nextCheckAt: new Date(canceledAt.getTime() + RECEIPT_RECOVERY_RECHECK_MS),
            payload: { ...(waiting.payload as Prisma.JsonObject), receiptRecovery: {
                event: observation.event, slot: observation.slot, documentId,
            } },
        } : canceled });
        return updated.count === 1 ? "canceled" as const : "lost" as const;
    }

    private async refreshReceiptChildren(branchId: string, query: { clientId: number } | { ruleId: string }): Promise<void> {
        if (!this.receiptRetrySettings || !this.messageAutomationBranchLockService) return;
        const children = await this.prisma.message_trigger_job.findMany({ where: { branchId, ...query,
            status: { in: ["pending", "processing"] }, originalJobId: { not: null },
            recoveryReason: { in: [...RECEIPT_RECOVERY_REASONS] } }, select: { id: true } });
        for (const { id } of children) {
            await this.messageAutomationBranchLockService.runExclusive(branchId, async tx => {
                const child = await tx.message_trigger_job.findFirst({ where: { id, branchId, status: { in: ["pending", "processing"] } } });
                if (child) await this.fenceReceiptChild(tx, child, child.status as "pending" | "processing");
            });
        }
    }

    private async fenceReceiptChild(
        tx: Prisma.TransactionClient, selected: Pick<message_trigger_job, "id" | "branchId" | "claimToken">,
        stage: "pending" | "processing" | "dispatching", prepared?: MessageTriggerJobEntity,
        expire = false,
        // The skip message of a preparation that already refused this child: readiness is not asked again,
        // as its cause may be gone by now while nothing has prepared the child.
        skipMessage?: string,
    ): Promise<"allow" | "canceled" | "released" | "reopened" | "lost"> {
        const child = await tx.message_trigger_job.findFirst({ where: { id: selected.id, branchId: selected.branchId, status: stage,
            ...(stage === "pending" ? {} : { claimToken: selected.claimToken }) } });
        if (!child || !child.branchId || !child.originalJobId || child.canceledByUser || !isReceiptRecoveryReason(child.recoveryReason)
            || child.dedupeKey !== RECEIPT_RECOVERY_PREFIX + child.originalJobId
            || child.templateKey !== MessageTriggerTemplateKey.SERVICE_END_NOTICE
            || child.recipientType !== MessageTriggerRecipientType.CLIENT) return "lost";
        const branchId = child.branchId;
        const where = { id: child.id, branchId, status: stage, claimToken: child.claimToken, updatedAt: child.updatedAt, canceledByUser: false };
        const cancel = async (reason: string) => {
            const updated = await tx.message_trigger_job.updateMany({ where, data: { status: "canceled", canceledAt: new Date(),
                cancelReason: reason, nextAttemptAt: null, claimToken: null, processingDeadlineAt: null } });
            return updated.count === 1 ? "canceled" as const : "lost" as const;
        };
        if (!await hasApprovedReceiptSender(tx, branchId)) return cancel(MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON);
        const parent = await tx.message_trigger_job.findFirst({ where: { id: child.originalJobId, branchId,
            ruleId: child.ruleId, clientId: child.clientId, recipientType: child.recipientType, templateKey: child.templateKey,
            status: "canceled", canceledByUser: false, recoveryState: "admitted", recoveryReason: child.recoveryReason,
            recoveryEpoch: child.recoveryEpoch, originalJobId: null } });
        const proof = parent && readReceiptObservation(parent.payload);
        if (!parent || !proof || proof.admittedDocumentId == null || child.clientId === null
            || !this.receiptRetrySettings || !this.smsDelivery) return cancel(RECEIPT_RECOVERY_REFUSED);
        const recipe = await this.readReceiptRecipe(tx, parent, proof, child.recoveryReason);
        if (!recipe?.job || !recipe.targetMatches) return cancel(RECEIPT_RECOVERY_REFUSED);
        const due = new Date(Math.max(child.createdAt.getTime(), parent.scheduledFor.getTime(), recipe.job.scheduledFor.getTime()));
        const changed = child.scheduledFor.getTime() !== due.getTime() || child.recipientPhone !== recipe.job.recipientPhone
            || agentBindingHash(agentAutomationSourcePayload(child.payload, child.templateKey))
                !== agentBindingHash(agentAutomationSourcePayload(recipe.job.payload, child.templateKey));

        // A previously prepared draft may exist for a quiet/occurrence hold. Only
        // an unstarted draft can be retired when a refreshed snapshot is needed.
        if (changed) {
            if (await this.hasStartedReceiptAttempt(tx, branchId, child.id)) return cancel(RECEIPT_RECOVERY_REFUSED);
            const updated = await tx.message_trigger_job.updateMany({ where, data: { status: "pending",
                scheduledFor: due, recipientPhone: recipe.job.recipientPhone, payload: recipe.job.payload as unknown as Prisma.InputJsonObject,
                claimToken: null, processingDeadlineAt: null, cancelReason: null } });
            if (updated.count !== 1) return "lost";
            await this.retireReceiptDrafts(tx, branchId, child.id, CLIENT_DATE_AUTOMATION_CHANGED_REASON);
            await this.bindReceiptChild(tx, branchId, child.id);
            return "released";
        }
        if (expire) {
            const current = await this.jobRepository.findByIdInBranch(branchId, child.id, tx);
            if (!current) return "lost";
            const hold = await this.jobRepository.readQuietHold(current, tx);
            const policy = await this.getDispatchTimingPolicy(branchId, tx);
            const now = new Date();
            if (isSelectedMessageJobExpired(current, policy.pastExpiryHours, now, hold?.releaseAt)) {
                // An edit retired the old snapshot, but its quiet-hours release
                // fence still belongs to this child and must count for expiry.
                const retired = !hold && child.nextAttemptAt && await tx.message_log.findFirst({ where: {
                    branchId, triggerJobId: null, provider: "aligo_sms", providerAcceptanceState: "prepared",
                    providerCallStartedAt: null, providerAcceptanceKey: null, errorMessage: CLIENT_DATE_AUTOMATION_CHANGED_REASON,
                    AND: [{ variables: { path: ["supersededTriggerJobId"], equals: child.id } },
                        { variables: { path: ["quietHoursDisposition"], equals: "DEFER" } }],
                }, select: { variables: true }, orderBy: { updatedAt: "desc" } });
                const retiredHold = retired ? parseMessageQuietHold(retired.variables) : null;
                if (!retiredHold || child.nextAttemptAt! < retiredHold.releaseAt
                    || isSelectedMessageJobExpired(current, policy.pastExpiryHours, now, retiredHold.releaseAt)) {
                    return cancel(hold || retiredHold ? "expired_after_quiet" : expiredPendingJobCancelReason(policy.pastExpiryHours));
                }
            }
        }
        if (due > new Date()) return "lost";
        const readiness = skipMessage !== undefined ? { kind: "waiting" as const }
            : await this.smsDelivery.checkReceiptRecovery(branchId, child.clientId, prepared
                ? { kind: "prepared", job: prepared, admittedDocumentId: proof.admittedDocumentId }
                : { kind: "pinned", documentId: proof.admittedDocumentId }, tx);
        if (readiness.kind === "ready") return "allow";
        const refusedReason = skipMessage ?? RECEIPT_RECOVERY_REFUSED;
        // A wait can outlive this refusal: the original waits again, unless an attempt of this
        // child may have reached the provider or it has already done so too often.
        if (readiness.kind === "terminal" || await this.hasStartedReceiptAttempt(tx, branchId, child.id)) {
            return cancel(refusedReason);
        }
        const reopenings = proof.reopenings ?? 0;
        const canceled = await cancel(refusedReason);
        if (canceled === "lost") return canceled;
        if (reopenings >= RECEIPT_RECOVERY_REOPEN_LIMIT) {
            this.logger.warn(`Receipt recovery reopen limit reached for job ${parent.id}`);
            return canceled;
        }
        const reopened = await tx.message_trigger_job.updateMany({
            where: { id: parent.id, branchId, status: "canceled", canceledByUser: false, recoveryState: "admitted",
                recoveryEpoch: child.recoveryEpoch, originalJobId: null },
            data: { recoveryState: "eligible", nextCheckAt: new Date(Date.now() + RECEIPT_RECOVERY_RECHECK_MS),
                payload: { ...(parent.payload as Prisma.JsonObject), receiptRecovery: { event: proof.event, slot: proof.slot,
                    documentId: proof.admittedDocumentId, reopenings: reopenings + 1 } } },
        });
        if (reopened.count !== 1) return canceled;
        await this.retireReceiptDrafts(tx, branchId, child.id, RECEIPT_RECOVERY_REFUSED);
        // The next admission creates a new child, and an original has room for only one.
        await tx.message_trigger_job.delete({ where: { id: child.id, branchId } });
        this.logger.warn(`Receipt recovery reopened job ${parent.id} (${reopenings + 1})`);
        return "reopened";
    }

    private async hasStartedReceiptAttempt(tx: Prisma.TransactionClient, branchId: string, jobId: string): Promise<boolean> {
        return !!await tx.message_log.findFirst({ where: { branchId, triggerJobId: jobId,
            OR: [{ providerCallStartedAt: { not: null } }, { providerAcceptanceState: { not: "prepared" } }] },
            select: { id: true } });
    }

    /** Detaches a child's unstarted drafts, so no later read, release or resend can use them. */
    private async retireReceiptDrafts(tx: Prisma.TransactionClient, branchId: string, jobId: string, reason: string): Promise<void> {
        await tx.$executeRaw(Prisma.sql`
            UPDATE message_log SET trigger_job_id = NULL, provider_acceptance_key = NULL,
                provider_acceptance_fingerprint = NULL, status = 'failed', next_retry_at = NULL,
                error_message = ${reason}, updated_at = clock_timestamp(),
                variables = variables || jsonb_build_object('supersededTriggerJobId', ${jobId}::text)
            WHERE branch_id = ${branchId}::uuid AND trigger_job_id = ${jobId} AND provider = 'aligo_sms'
              AND provider_acceptance_state = 'prepared' AND provider_call_started_at IS NULL
        `);
    }

    async dispatchDueJobs(): Promise<void> {
        if (!(await this.hasTriggerSchema())) {
            return;
        }

        await this.jobRepository.cancelOrphanedPending(ORPHANED_TRIGGER_JOB_CANCEL_REASON);
        await this.reclaimStaleProcessingJobs();
        await this.recoverApprovedBranches();
        // Rebuild before querying due rows so a rule saved immediately before
        // this tick can dispatch on this tick instead of waiting another minute.
        await this.processStaleRuleRebuilds();
        const now = new Date();
        await this.sweepReceiptRecovery(now);
        const branchIds = await this.jobRepository.findDueDispatchBranchIds(now);
        const approvedBranchIds = await this.messageSenderApprovalService.getApprovedBranchIds(branchIds);
        const denied = await this.jobRepository.findDueRecordLinkJobsForSenderCheck?.(
            branchIds.filter(branchId => !approvedBranchIds.has(branchId)), now,
        ) ?? [];
        for (const job of denied) {
            await this.messageAutomationBranchLockService?.runExclusive(job.branchId!, async tx => {
                await this.jobRepository.fenceServiceRecordLinkAttempt!(tx, job, now, "pending", true);
            });
        }
        if (this.receiptRetrySettings && this.jobRepository.cancelDueReceiptJobsForDeniedSender) {
            for (const branchId of branchIds.filter(id => !approvedBranchIds.has(id))) {
                await this.messageAutomationBranchLockService!.runExclusive(branchId, async tx => {
                    if (!await hasApprovedReceiptSender(tx, branchId)) {
                        await this.jobRepository.cancelDueReceiptJobsForDeniedSender!(branchId, now, tx);
                    }
                });
            }
        }
        const eligibility = [];
        for (const branchId of branchIds) {
            if (!approvedBranchIds.has(branchId)) continue;
            const policy = await this.getDispatchTimingPolicy(branchId);
            eligibility.push({
                branchId,
                automaticEnabled: await this.getMessagePolicyEnabled(branchId, "trigger-dispatch"),
                retryEnabled: await this.getMessagePolicyEnabled(branchId, "trigger-job-retry"),
                intervalMinutes: policy.dispatchCheckIntervalMinutes,
                pastExpiryHours: policy.pastExpiryHours,
            });
        }
        const quietJobs = typeof this.jobRepository.findDueQuietQueueJobs === "function"
            ? await this.jobRepository.findDueQuietQueueJobs(eligibility, now, 100) : [];
        const ordinaryJobs = await this.jobRepository.consumeDispatchSlotsAndFindDueJobs(
            eligibility, now, 100 - quietJobs.length, quietJobs.map(job => job.id),
        );
        const jobs = [...quietJobs, ...ordinaryJobs.filter(job => !quietJobs.some(quiet => quiet.id === job.id))];
        const quietIds = new Set(quietJobs.map(job => job.id));
        // The repository applies these before LIMIT. Keep the snapshot check at
        // the consumer boundary too; claim/provider fences recheck live state.
        const byBranch = new Map(eligibility.map((branch) => [branch.branchId, branch]));
        const eligibleJobs: typeof jobs = [];
        for (const job of jobs) {
            const branch = job.branchId ? byBranch.get(job.branchId) : undefined;
            if (!branch || !(branch.automaticEnabled || !this.isAutomaticMessageJob(job))) continue;
            if (quietIds.has(job.id) || branch.retryEnabled || (job.attempts === 0 && (job.nextAttemptAt === null || (
                // Canonical mixed slots wait operationally without attempting delivery.
                job.status === "pending" && job.scheduledFor <= now && job.nextAttemptAt <= now
                && typeof job.payload.catchUp?.predecessorDedupeKey === "string"
                && job.payload.catchUp.predecessorDedupeKey.trim().length > 0
                && (isCaregiverTriggerTemplate(job.templateKey) || await this.hasStoredMixedClientCatchUpBatch(job))
            )))) eligibleJobs.push(job);
        }
        if (eligibleJobs.length > 0) {
            const sentIds = await this.messageLogRepository.findSentTriggerJobIdsSystemScope(
                eligibleJobs.map((job) => job.id),
            );
            for (const job of eligibleJobs) {
                try {
                    await this.dispatchClaimedJob(job, sentIds, approvedBranchIds);
                } catch (error) {
                    this.logger.error(
                        `[Message Automation] Failed to dispatch trigger job ${job.id}`,
                        error instanceof Error ? error.stack : String(error),
                    );
                }
            }
        }

    }

    async dispatchPendingJobNow(
        jobId: string,
        scope: { expectedBranchId: string },
    ): Promise<MessageTriggerJobEntity> {
        const fetchJob = () => this.jobRepository.findByIdInBranch(scope.expectedBranchId, jobId);

        const job = await fetchJob();
        if (!job) {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }
        if (job.status !== "pending") {
            return job;
        }

        const approvedBranchIds = await this.messageSenderApprovalService.getApprovedBranchIds(
            job.branchId ? [job.branchId] : [],
        );
        const sentIds = await this.messageLogRepository.findSentTriggerJobIdsSystemScope([job.id]);
        await this.dispatchClaimedJob(job, sentIds, approvedBranchIds);

        return await fetchJob() ?? job;
    }

    /** Stamps landed newer attempts and retry-family blockers for failed SMS rows. */
    private async attachResentByLogId(branchId: string, items: MessageLogRecordView[]): Promise<MessageLogRecordView[]> {
        const page = items.map((item) => ({
            ...item, resentByLogId: null as number | null, retryBlockedByLogId: null as number | null,
        }));
        const candidates = page.filter((item) => item.provider === "aligo_sms"
            && typeof item.id === "number" && item.status === "failed");
        if (candidates.length === 0) return page;
        try {
            const families = await this.messageLogRepository.findRetryFamiliesInBranch(
                branchId, candidates.map((item) => item.id as number),
            );
            for (const item of candidates) {
                for (const member of families.get(item.id as number) ?? []) {
                    if (member.id !== item.id && isRetryFamilyBlocker(member)
                        && (item.retryBlockedByLogId === null || member.id > item.retryBlockedByLogId)) {
                        item.retryBlockedByLogId = member.id;
                    }
                    if (member.id > (item.id as number) && isLandedRetryAttempt(member)
                        && (item.resentByLogId === null || member.id > item.resentByLogId)) {
                        item.resentByLogId = member.id;
                    }
                }
            }
            return page;
        } catch {
            this.logger.warn("Failed to resolve retry families for message history");
            return items.map((item) => ({ ...item, resentByLogId: null, retryBlockedByLogId: null }));
        }
    }

    /**
     * Stamps the SMS automation safeguard outcome onto the '추가 정보 필요' job
     * rows of one already-sliced history page, so the UI can disable 재발송
     * instead of letting the admin hit a 409. Runs after paging on purpose:
     * only the rows actually returned are checked, never the over-read window
     * or a lookahead row.
     */
    private async attachResendBlock(
        items: MessageLogRecordView[],
        terminalJobs: readonly MessageTriggerJobEntity[],
    ): Promise<MessageLogRecordView[]> {
        const pageJobIds = new Set(
            items
                .filter((item) => item.provider === "message_job" && item.status === "needs_setup" && item.triggerJobId)
                .map((item) => item.triggerJobId as string),
        );
        if (pageJobIds.size === 0) return items;

        const blockByJobId = await this.resolveResendBlock(
            terminalJobs.filter((job) => pageJobIds.has(job.id)),
        );
        return items.map((item) => {
            if (item.provider !== "message_job" || item.status !== "needs_setup" || !item.triggerJobId) return item;
            const block = blockByJobId.get(item.triggerJobId);
            return {
                ...item,
                resendBlockedBy: block?.level ?? null,
                ...(block?.recipient ? { resendBlockedRecipient: block.recipient } : {}),
            };
        });
    }

    /**
     * The safeguard level (and, for a recipient block, the entity) that would
     * refuse a resend of each job: the same decision `resendNeedsSetupJob`
     * enforces (admin-direct sends bypass it). A failed check yields no block —
     * it must never fail the history list. Checked in small chunks so a page
     * never fans out one query burst per row.
     */
    private async resolveResendBlock(
        jobs: readonly MessageTriggerJobEntity[],
    ): Promise<Map<string, { level: SmsAutomationSafeguardLevel; recipient: SmsAutomationSafeguardRecipient | null }>> {
        const result = new Map<string, { level: SmsAutomationSafeguardLevel; recipient: SmsAutomationSafeguardRecipient | null }>();
        const safeguard = this.smsAutomationSafeguard;
        const needsSetupJobs = jobs.filter((job) => job.status === "needs_setup");
        if (!safeguard || needsSetupJobs.length === 0) return result;

        for (let offset = 0; offset < needsSetupJobs.length; offset += RESEND_BLOCK_CHECK_CONCURRENCY) {
            const chunk = needsSetupJobs.slice(offset, offset + RESEND_BLOCK_CHECK_CONCURRENCY);
            await Promise.all(chunk.map(async (job) => {
                if (safeguard.isAdminDirectSend(job)) return;
                try {
                    const decision = await safeguard.check(job);
                    if (!decision.allowed) {
                        result.set(job.id, { level: decision.level, recipient: decision.recipient ?? null });
                    }
                } catch (error) {
                    this.logger.warn(
                        `Could not check the resend safeguard for trigger job ${job.id}: ${error instanceof Error ? error.message : String(error)}`,
                    );
                }
            }));
        }
        return result;
    }

    /**
     * Manual, one-at-a-time resend of a '추가 정보 필요' (needs_setup) job after the
     * admin fixed the cause (BJJ-444, 메시지-04). The stored payload is sent as
     * is. A lost claim — concurrent resend, inactive rule or branch override,
     * stale rule, trigger dispatch off — leaves the row untouched and is a 409.
     */
    async resendNeedsSetupJob(branchId: string, id: string): Promise<ResendNeedsSetupJobResult> {
        await this.ensureTriggerSchemaReady();
        const fetchJob = () => this.jobRepository.findByIdInBranch(branchId, id);
        const job = await fetchJob();
        if (!job) {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }
        if (job.status !== "needs_setup") {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }

        const approvedBranchIds = await this.messageSenderApprovalService.getApprovedBranchIds(
            job.branchId ? [job.branchId] : [],
        );
        const sentIds = await this.messageLogRepository.findSentTriggerJobIdsSystemScope([job.id]);
        const claimed = await this.dispatchClaimedJob(job, sentIds, approvedBranchIds, { resendFromNeedsSetup: true });
        if (!claimed) {
            throw new ConflictException({ ...codeOnlyProblemBody("REQUEST_CONFLICT"), message: RESEND_JOB_CONFLICT_MESSAGE });
        }

        const current = await fetchJob() ?? job;
        return { id: current.id, status: current.status, reason: current.cancelReason ?? null };
    }

    /**
     * Cancel a scheduled trigger job on the user's behalf. Pending and
     * processing jobs scoped to the caller's branch are canceled atomically;
     * a processing claim is invalidated before the provider fence. The
     * repository call is a single conditional update, so there is no separate
     * existence/branch pre-check to race against it. Every other outcome
     * (already sent, already canceled, or no such job) collapses to the same
     * conflict-style failure — the caller does not need to know which.
     */
    async cancelJobByUser(branchId: string, id: string): Promise<{ id: string; status: "canceled" }> {
        await this.ensureTriggerSchemaReady();
        const canceled = await this.jobRepository.cancelPendingByUser(
            id,
            branchId,
            USER_REQUESTED_CANCEL_REASON,
        );
        if (!canceled) {
            throw new ConflictException({ ...codeOnlyProblemBody("REQUEST_CONFLICT"), message: CANCEL_JOB_CONFLICT_MESSAGE });
        }
        return { id, status: "canceled" };
    }

    /**
     * Debug/testing tool (owner-only at the controller): move one pending
     * trigger job to a new send time so automatic SMS behaviour can be
     * exercised without waiting. The branch-scoped read tells 404 from 409 and
     * supplies the old time for the log; the update itself is conditional on
     * `pending` and on the current send time being over a minute away, so a
     * claim that wins the race turns this into a 409.
     */
    async rescheduleJobForDebug(
        branchId: string,
        id: string,
        scheduledFor: Date,
        actorUserId: string,
    ): Promise<{ id: string; status: "pending"; scheduledFor: string }> {
        await this.ensureTriggerSchemaReady();
        if (Number.isNaN(scheduledFor.getTime()) || scheduledFor.getTime() <= Date.now() + RESCHEDULE_MIN_LEAD_MS) {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/scheduledFor",
                code: "INVALID_VALUE",
                detail: "발송 시각은 지금부터 1분 넘게 이후여야 합니다.",
                location: "body",
            }));
        }
        const job = await this.jobRepository.findByIdInBranch(branchId, id);
        if (!job) {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }
        if (job.status !== "pending") {
            throw new ConflictException({ ...codeOnlyProblemBody("REQUEST_CONFLICT"), message: RESCHEDULE_JOB_CONFLICT_MESSAGE });
        }
        // Fail closed: a sealed agent-automation job (its send time is part of
        // the authority digest, so moving it would make dispatch cancel it) or a
        // manual job is never moved. The key's presence is enough, even if null.
        // The repository enforces the same exclusions in the UPDATE itself.
        const payload = job.payload as unknown;
        const sealed = !!payload && typeof payload === "object"
            && Object.prototype.hasOwnProperty.call(payload, AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY);
        if (sealed || isReservedAutomationJob(job) || isManualMessageTriggerJob(job)) {
            throw new ConflictException({ ...codeOnlyProblemBody("REQUEST_CONFLICT"), message: RESCHEDULE_JOB_NOT_AUTOMATIC_MESSAGE });
        }
        if (job.scheduledFor.getTime() <= Date.now() + RESCHEDULE_MIN_LEAD_MS) {
            throw new ConflictException({ ...codeOnlyProblemBody("REQUEST_CONFLICT"), message: RESCHEDULE_JOB_TOO_SOON_MESSAGE });
        }
        // The repository re-checks this against the database clock in the same
        // statement; this read only gives a clearer error.
        const moved = await this.jobRepository.rescheduleDebugPending(id, branchId, scheduledFor);
        if (!moved) {
            throw new ConflictException({ ...codeOnlyProblemBody("REQUEST_CONFLICT"), message: RESCHEDULE_JOB_CONFLICT_MESSAGE });
        }
        const newIso = scheduledFor.toISOString();
        this.logger.warn(
            `[debug] message trigger job ${id} rescheduled ${job.scheduledFor.toISOString()} -> ${newIso} by ${actorUserId}`,
        );
        return { id, status: "pending", scheduledFor: newIso };
    }

    async readClientAutomationSource(branchId: string, clientId: number, transaction?: Prisma.TransactionClient) {
        return this.automationSources.readClientAutomationSource(branchId, clientId, transaction);
    }

    async readClientAutomationArea(branchId: string, areaId: string, transaction?: Prisma.TransactionClient) {
        return this.automationSources.readClientAutomationArea(branchId, areaId, transaction);
    }

    async readClientAutomationSchedules(branchId: string, clientId: number, transaction?: Prisma.TransactionClient) {
        return this.automationSources.readClientAutomationSchedules(branchId, clientId, transaction);
    }

    async syncClientRulesForClient(
        branchId: string,
        clientId: number,
        includePast: boolean,
        suppressGreeting = false,
        intentOptions?: MessageTriggerIntentSyncOptions,
    ): Promise<void> {
        if (!(await this.hasTriggerSchema())) {
            return;
        }

        if (this.receiptRetrySettings) {
            await this.refreshReceiptChildren(branchId, { clientId });
            await this.wakeReceiptRecovery(branchId, clientId);
        }
        if (!(await this.messageSenderApprovalService.isApproved(branchId))) {
            return;
        }

        const client = await this.readClientAutomationSource(branchId, clientId);
        if (!client) return;

        const allRules = await this.ruleRepository.findActiveByEventTypes(branchId, [
            MessageTriggerEventType.CLIENT_CREATED,
            MessageTriggerEventType.SERVICE_START,
            MessageTriggerEventType.SERVICE_END,
        ]);

        const regularRules = client.serviceRecordCompletedForDispatchAt
            ? allRules.filter((rule) => rule.eventType !== MessageTriggerEventType.SERVICE_END)
            : allRules;
        const caregiverRules = regularRules.filter((rule) => isCaregiverTriggerTemplate(rule.templateKey));
        const rules = regularRules.filter((rule) => rule.recipientType === MessageTriggerRecipientType.CLIENT
            && (!intentOptions?.taskOrigin || this.referenceIncludesClientRule(intentOptions.taskAutomationReference, branchId, client, rule)));
        const quietHeldJobs = includePast ? [] : await this.findClientJobsToKeepOnQuietHold(branchId, clientId, rules);
        const heldIds = new Set(quietHeldJobs.map(({ id }) => id));
        const heldExceptions = new Map<string, MessageTriggerJobCancellationException[]>();
        for (const job of quietHeldJobs) this.addClientCancellationException(heldExceptions, job);
        const isHeldMessage = (candidate: ClientRuleJobCandidate) => this.matchesQuietHeldClientMessage(candidate, quietHeldJobs, heldIds);
        const cancellationReason = CLIENT_DATA_CHANGED_CANCEL_REASON;
        const taskAutomationReference = intentOptions?.taskOrigin ? intentOptions.taskAutomationReference : undefined;
        const fallbackRebuildKeys = new Set<string>();
        let tickCandidates: Map<string, ClientRuleJobCandidate> | undefined;

        if (includePast) {
            if (!intentOptions?.preserveExisting) {
                await this.cancelPendingJobsForClient(
                    branchId,
                    rules,
                    clientId,
                    cancellationReason,
                );
            }
        } else {
            const immediateRules = rules.filter(
                (rule) => rule.offsetType === MessageTriggerOffsetType.IMMEDIATE,
            );
            const nonImmediateRules = rules.filter(
                (rule) => rule.offsetType !== MessageTriggerOffsetType.IMMEDIATE,
            );

            if (nonImmediateRules.length > 0) {
                if (intentOptions?.preserveExisting === true) {
                    const { exceptions, rebuildCandidatesByRule } = await this.findUnchangedClientJobsForCancellation(
                        branchId, clientId, nonImmediateRules, client, heldIds, heldExceptions,
                    );
                    const pendingCandidates = this.messageAutomationBranchLockService
                        ? new Map(this.buildClientRuleCandidates(rules, client, includePast, suppressGreeting)
                            .map((candidate) => [candidate.rule.id, candidate]))
                        : undefined;
                    tickCandidates = pendingCandidates;
                    await this.cancelPendingJobsForClient(
                        branchId, nonImmediateRules, clientId, cancellationReason, exceptions,
                        {
                            beforeCancel: async (rule, transaction) => {
                                // Direct syncs take the rule lock even when they skip the branch lock.
                                await transaction.$queryRaw(Prisma.sql`SELECT id FROM "message_trigger_rule"
                                    WHERE branch_id = ${branchId}::uuid AND id = ${rule.id} FOR UPDATE`);
                                const current = await this.readClientAutomationSource(branchId, clientId, transaction);
                                if (!isDeepStrictEqual(current, client)) throw new ClientAutomationSourceChangedError();

                                const candidates = rebuildCandidatesByRule.get(rule.id);
                                if (!candidates?.size) return;
                                // The cancellation itself locks the reviewed hold exceptions.
                                const idsToLock = [...candidates.keys()].filter((id) => !heldIds.has(id));
                                if (!idsToLock.length) return;
                                // Send-time cancellation can update the job without taking the rule lock.
                                const locked = await transaction.$queryRaw<Array<{ id: string; status: string }>>(Prisma.sql`
                                    SELECT id, status FROM "message_trigger_job"
                                    WHERE branch_id = ${branchId}::uuid AND rule_id = ${rule.id}
                                      AND id IN (${Prisma.join(idsToLock)})
                                    ORDER BY id FOR NO KEY UPDATE
                                `);
                                const liveIds = new Set(locked
                                    .filter(({ status }) => status === "pending" || status === "processing" || status === "needs_setup")
                                    .map(({ id }) => id));
                                for (const id of idsToLock) {
                                    if (!liveIds.has(id)) candidates.delete(id);
                                }
                            },
                            afterCancel: async (rule, canceledJobIds, transaction) => {
                                for (const id of canceledJobIds) heldIds.delete(id);
                                const candidates = rebuildCandidatesByRule.get(rule.id);
                                if (!candidates || ![...candidates.keys()].some((id) => !heldIds.has(id))) return;
                                const afterCancel = await this.jobRepository.findForClientAutomationReview(
                                    branchId, clientId, [rule.id], transaction,
                                );
                                if (afterCancel.length > 500) return;
                                const eligible = afterCancel.filter((row) =>
                                    row.employeeScheduleId === null && row.status === "canceled" && !row.canceledByUser
                                    && !heldIds.has(row.id) && row.cancelReason === cancellationReason && candidates.get(row.id) === row.dedupeKey
                                    && row.payload?.taskAutomationReference === undefined,
                                );
                                if (!eligible.length) return;

                                // Provider acceptance is keyed by job id and binds the prepared payload.
                                const logs = await (transaction ?? this.prisma).message_log.findMany({
                                    where: this.smsProviderLogWhere(branchId, { in: eligible.map(({ id }) => id) }),
                                    select: { triggerJobId: true },
                                });
                                const logged = new Set(logs.map(({ triggerJobId }) => triggerJobId));
                                const rebuild = eligible.find((row) => !logged.has(row.id));
                                if (!rebuild) return;
                                if (!transaction) {
                                    fallbackRebuildKeys.add(rebuild.dedupeKey);
                                    return;
                                }
                                const candidate = pendingCandidates?.get(rule.id);
                                if (!candidate || candidate.job.dedupeKey !== rebuild.dedupeKey) return;
                                await this.persistPendingJob(candidate.job, rule, false, false, false, transaction, taskAutomationReference);
                                // The later batch must not rebind a key that another sync can now update.
                                pendingCandidates?.delete(rule.id);
                            },
                        },
                        heldIds,
                    );
                } else {
                    const canceledJobIds = await this.cancelPendingJobsForClient(
                        branchId,
                        nonImmediateRules,
                        clientId,
                        cancellationReason,
                        heldExceptions,
                        undefined,
                        heldIds,
                    );
                    for (const id of canceledJobIds) heldIds.delete(id);
                }
            }

            await this.refreshPendingImmediateClientJobs(branchId, immediateRules, clientId, client, heldIds, heldExceptions, isHeldMessage);
        }

        const builtCandidates = tickCandidates
            ? [...tickCandidates.values()]
            : this.buildClientRuleCandidates(rules, client, includePast, suppressGreeting);
        const candidateJobs = includePast ? builtCandidates : builtCandidates.filter((candidate) => !isHeldMessage(candidate));

        if (caregiverRules.length) {
            // One branch-owned batch makes child ordering and predecessor reads
            // atomic across the remaining candidates of both recipient families.
            await this.syncCaregiverRulesForClient(
                branchId, clientId, includePast, intentOptions, undefined, candidateJobs, includePast ? undefined : isHeldMessage,
            );
            return;
        }

        const jobsToPersist = includePast
            ? await this.applyRetroactiveSendConfig(
                branchId,
                candidateJobs,
                intentOptions?.stableBatchAt,
            )
            : candidateJobs;

        if (includePast && intentOptions?.preserveExisting && intentOptions.stableBatchAt) {
            await this.retainExistingMixedBatchClientSlots(branchId, jobsToPersist, intentOptions.stableBatchAt);
        }

        await this.persistClientRuleBatch(jobsToPersist, async (candidate) => {
            if (!includePast && isHeldMessage(candidate)) return "handled";
            const { rule, job } = candidate;
            return this.persistPendingJob(
                job,
                rule,
                includePast,
                false,
                intentOptions?.preserveExisting === true && !fallbackRebuildKeys.has(job.dedupeKey),
                undefined,
                taskAutomationReference,
            );
        });
    }

    /** Reconcile current date sources. A false result leaves the completion intent available for retry. */
    async reconcileServiceRecordDateRules(branchId: string, clientId: number, scope: ClientDateAutomationScope): Promise<void | false> {
        if (scope.recordCompletion && !await this.messageSenderApprovalService.isApproved(branchId)) return false;
        await this.refreshReceiptChildren(branchId, { clientId });
        await this.wakeReceiptRecovery(branchId, clientId);
        if (!this.messageAutomationBranchLockService) throw new ServiceUnavailableException("Message automation lock is not configured");
        const readyToDispatch = await this.messageAutomationBranchLockService.runExclusive(branchId, async (tx) => {
            await lockServiceRecordWriteSet(tx, { branchId, clientId });
            const client = await this.readClientAutomationSource(branchId, clientId, tx);
            if (!client || (scope.recordCompletion && !client.serviceRecordCompletedForDispatchAt)) return;
            const rules = (await this.ruleRepository.findAll(branchId, tx)).filter((rule) => rule.branchId === branchId
                && rule.isActive && !isManualMessageTriggerRule(rule) && [MessageTriggerEventType.CLIENT_CREATED,
                    MessageTriggerEventType.SERVICE_START, MessageTriggerEventType.SERVICE_END,
                    ...(scope.scheduleIds.length ? [MessageTriggerEventType.EMPLOYEE_ASSIGNED] : [])].includes(rule.eventType));
            const affectedRules = rules.filter((rule) => scope.recordCompletion
                ? rule.eventType === MessageTriggerEventType.SERVICE_END
                : !client.serviceRecordCompletedForDispatchAt || rule.eventType !== MessageTriggerEventType.SERVICE_END);
            if (!affectedRules.length) return;
            // Source locks precede rule/job locks, matching dispatch authorization. Lock even empty scopes against new claims.
            const ids = affectedRules.map((rule) => rule.id).sort();
            await tx.$queryRaw(Prisma.sql`SELECT id FROM "message_trigger_rule"
                WHERE branch_id = ${branchId}::uuid AND id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`);
            await tx.$queryRaw(Prisma.sql`SELECT id FROM "message_trigger_job"
                WHERE branch_id = ${branchId}::uuid AND client_id = ${clientId}
                  AND rule_id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`);
            const previous = (await this.jobRepository.findForClientAutomationReview(branchId, clientId, ids, tx))
                .filter(job => !job.dedupeKey.startsWith(RECEIPT_RECOVERY_PREFIX));
            if (previous.length > 500) throw new ServiceUnavailableException("Message date reconciliation exceeds bounded scope");
            const ordinary = (job: MessageTriggerJobReviewSnapshot) => job.branchId === branchId && job.clientId === clientId
                && !isManualMessageTriggerJob(job) && !isReservedAutomationJob(job) && !job.payload.taskAutomationReference;
            const old = previous.filter((job) => job.branchId === branchId && job.clientId === clientId && !isManualMessageTriggerJob(job));
            const includePast = await this.getMessagePolicyEnabled(branchId, "past-trigger", tx);
            const catchUpCandidates: ClientRuleJobCandidate[] = [];
            const reconciliations: Array<{ job: MessageTriggerJobEntity | null; apply: () => Promise<void> }> = [];
            const sameSource = (a: MessageTriggerJobEntity, b: MessageTriggerJobEntity) => a.recipientPhone === b.recipientPhone
                && agentBindingHash(agentAutomationSourcePayload(a.payload, a.templateKey)) === agentBindingHash(agentAutomationSourcePayload(b.payload, b.templateKey));
            const reconcile = async (rule: MessageTriggerRuleEntity, job: MessageTriggerJobEntity | null,
                family: MessageTriggerJobReviewSnapshot[], anchorChanged: boolean) => {
                const originalSlot = job && clientMessageOriginalSlot(job);
                const terminalOccurrence = job && family.some((row) => isSenderApprovalCancellation(row)
                    && (row.dedupeKey === job.dedupeKey
                        || (originalSlot && clientMessageOriginalSlot(row)?.key === originalSlot.key)
                        || (rule.eventType === MessageTriggerEventType.EMPLOYEE_ASSIGNED && job.employeeScheduleId !== null
                            && job.payload.employeeId != null && row.payload.employeeId === job.payload.employeeId)));
                // Repeated intents retain the accepted catch-up slot for this source occurrence.
                const catchUp = job && family.find((row) => ["pending", "processing"].includes(row.status)
                    && row.payload.catchUp?.originalScheduledFor === job.scheduledFor.toISOString());
                if (job && catchUp && !scope.recordCompletion) {
                    job.scheduledFor = catchUp.scheduledFor;
                    job.dedupeKey = catchUp.dedupeKey;
                    job.payload.catchUp = catchUp.payload.catchUp;
                }
                const current = job ? family.find((row) => row.dedupeKey === job.dedupeKey)
                    ?? (rule.offsetType === MessageTriggerOffsetType.IMMEDIATE ? family.find((row) => row.status === "pending") : undefined) : undefined;
                // Immediate rules have no date-derived send time; retain their accepted reservation.
                if (job && current && rule.offsetType === MessageTriggerOffsetType.IMMEDIATE && !scope.recordCompletion) {
                    job.scheduledFor = current.scheduledFor;
                    job.dedupeKey = current.dedupeKey;
                }
                const affected = anchorChanged || family.some((row) => job && !sameSource(row, job));
                if (!affected) return;
                // Logical recipient scope spans historical date keys. Delivery uncertainty is never replayed.
                const replacementBlocked = terminalOccurrence || family.some((row) => row.canceledByUser || ["sent", "dispatching", "failed"].includes(row.status)
                    || row.payload.taskAutomationReference || isReservedAutomationJob(row)
                    || row.cancelReason === "SERVICE_RECORD_REVISION_SUPERSEDED");
                const reversible = (row: MessageTriggerJobReviewSnapshot) => ordinary(row) && !row.canceledByUser
                    && row.cancelReason !== "SERVICE_RECORD_REVISION_SUPERSEDED";
                // A date move must carry an operator-only occurrence to its new
                // identity, never materialize an automatic sibling around it.
                const operatorReservations = family.filter((row) => reversible(row) && row.status === "needs_setup");
                const operatorReservation = operatorReservations[0];
                const operatorDestination = operatorReservation && job
                    ? previous.find((row) => row.id !== operatorReservation.id && row.dedupeKey === job.dedupeKey) : undefined;
                const reclaimableOperatorDestination = operatorDestination && family.includes(operatorDestination)
                    && reversible(operatorDestination) && operatorDestination.status === "canceled"
                    && operatorDestination.cancelReason === CLIENT_DATE_AUTOMATION_CHANGED_REASON;
                if (family.some((row) => reversible(row) && row.status === "processing"
                    && (!job || row.dedupeKey !== job.dedupeKey || !sameSource(row, job)
                        || (scope.recordCompletion && row.scheduledFor.getTime() !== job.scheduledFor.getTime())))) {
                    throw new ConflictException("Message date reconciliation is waiting for a processing reservation");
                }
                // Permanent key conflicts keep the needs_setup row in place without automatic replacement.
                // A valid ordinary destination retains its slot; a stale processing claim above must
                // still release or complete before the date intent can drain for the client.
                const operatorMoveBlocked = operatorReservation && job && (operatorReservations.length !== 1
                    || (operatorDestination && !reclaimableOperatorDestination));
                const currentEquivalent = current && job && sameSource(current, job)
                    && (!scope.recordCompletion || current.payload.serviceRecordCompletion === true)
                    && current.scheduledFor.getTime() === job.scheduledFor.getTime()
                    && ["pending", "processing"].includes(current.status);
                // Refreshing an accepted same-key occurrence is not a new catch-up send.
                const existingOccurrence = current && ["pending", "processing"].includes(current.status) && job?.dedupeKey === current.dedupeKey
                    && job.scheduledFor.getTime() === current.scheduledFor.getTime();
                const eligible = job && (existingOccurrence || (!(includePast && rule.recipientType === MessageTriggerRecipientType.CLIENT && this.shouldSkipPreStartCatchUp(rule, client))
                    && isMessageRecipeWithinMaterializationWindow(job, rule, includePast, new Date())));
                if (!operatorReservation && !replacementBlocked && eligible && !existingOccurrence && !currentEquivalent) catchUpCandidates.push({ rule, job });
                reconciliations.push({ job, apply: async () => {
                    // Protected history blocks replacement, but cannot keep obsolete reversible siblings dispatchable.
                    const stale = family.filter((row) => reversible(row) && row.status === "pending"
                        && (!eligible || terminalOccurrence || row.dedupeKey !== job!.dedupeKey
                            || ((replacementBlocked || operatorMoveBlocked)
                                && (!sameSource(row, job!) || row.scheduledFor.getTime() !== job!.scheduledFor.getTime()))));
                    if (stale.length) {
                        await tx.message_trigger_job.updateMany({
                            where: { branchId, clientId, ruleId: rule.id, id: { in: stale.map((row) => row.id) }, status: "pending", canceledByUser: false },
                            data: { status: "canceled", canceledAt: new Date(), cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON,
                                claimToken: null, nextAttemptAt: null },
                        });
                    }
                    if (scope.recordCompletion && !job && operatorReservations.length) {
                        await tx.message_trigger_job.updateMany({
                            where: { branchId, clientId, ruleId: rule.id, id: { in: operatorReservations.map(({ id }) => id) },
                                status: "needs_setup", canceledByUser: false },
                            data: { status: "canceled", canceledAt: new Date(), cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON,
                                claimToken: null, nextAttemptAt: null },
                        });
                    }
                    if (operatorReservation) {
                        if (!job || operatorMoveBlocked || terminalOccurrence) return;
                        if (operatorReservation.dedupeKey === job.dedupeKey && sameSource(operatorReservation, job)
                            && operatorReservation.scheduledFor.getTime() === job.scheduledFor.getTime()) return;
                        if (operatorDestination && reclaimableOperatorDestination) {
                            // Retain canceled history and its log associations while freeing the unique occurrence key.
                            // Both this retirement and the exact operator move roll back if either fence is lost.
                            const retired = await tx.message_trigger_job.updateMany({
                                where: { id: operatorDestination.id, branchId, clientId, ruleId: rule.id,
                                    status: "canceled", canceledByUser: false, cancelReason: operatorDestination.cancelReason,
                                    dedupeKey: operatorDestination.dedupeKey, employeeScheduleId: operatorDestination.employeeScheduleId,
                                    recipientType: operatorDestination.recipientType, templateKey: operatorDestination.templateKey,
                                    claimToken: operatorDestination.claimToken },
                                data: { dedupeKey: `${operatorDestination.dedupeKey}:superseded:${operatorDestination.id}` },
                            });
                            if (retired.count !== 1) throw new ConflictException("Message date reconciliation lost a canceled reservation");
                        }
                        // Source/rule/job locks above serialize with claims. Keep
                        // the exact reservation, its setup reason and retry state;
                        // explicit resend still has to match this current recipe.
                        const moved = await tx.message_trigger_job.updateMany({
                            where: { id: operatorReservation.id, branchId, clientId, ruleId: rule.id,
                                status: "needs_setup", canceledByUser: false, cancelReason: operatorReservation.cancelReason,
                                dedupeKey: operatorReservation.dedupeKey, employeeScheduleId: operatorReservation.employeeScheduleId,
                                recipientType: operatorReservation.recipientType, templateKey: operatorReservation.templateKey,
                                claimToken: operatorReservation.claimToken },
                            data: { dedupeKey: job.dedupeKey, scheduledFor: job.scheduledFor, recipientPhone: job.recipientPhone,
                                templateKey: job.templateKey, payload: job.payload as unknown as Prisma.InputJsonObject },
                        });
                        if (moved.count !== 1) throw new ConflictException("Message date reconciliation lost an operator reservation");
                        return;
                    }
                    if (replacementBlocked || !eligible || currentEquivalent) return;
                    // A protected task-owned slot is kept separate even if its reviewed source has drifted.
                    const protectedSlot = previous.some((row) => row.dedupeKey === job!.dedupeKey
                        && (!ordinary(row) || isSenderApprovalCancellation(row)));
                    if (protectedSlot) return;
                    if (current?.status === "canceled" && current.cancelReason !== CLIENT_DATE_AUTOMATION_CHANGED_REASON) return;
                    if (await this.persistPendingJob(job, rule, includePast || existingOccurrence === true, rule.jobsStale, false, tx,
                        undefined, existingOccurrence && current.status === "pending" ? current : undefined) === "conflict") {
                        throw new ConflictException("Message rule changed while reconciling dates");
                    }
                } });
            };
            for (const rule of affectedRules.filter((row) => row.recipientType === MessageTriggerRecipientType.CLIENT && !isCaregiverTriggerTemplate(row.templateKey))) {
                const family = old.filter((row) => row.ruleId === rule.id && row.employeeScheduleId === null && row.recipientType === rule.recipientType);
                const job = this.buildClientJob(rule, client);
                await reconcile(rule, job, family, (scope.startDate && rule.eventType === MessageTriggerEventType.SERVICE_START)
                    || (scope.endDate && rule.eventType === MessageTriggerEventType.SERVICE_END));
            }
            const careRules = affectedRules.filter((rule) => isCaregiverTriggerTemplate(rule.templateKey));
            if (careRules.length) {
                if (!this.caregiverRecipients) throw new ServiceUnavailableException("Caregiver recipient resolver is not configured");
                const set = await this.caregiverRecipients.resolve(branchId, clientId, careRules, tx);
                if (!set.complete) throw new ServiceUnavailableException("Caregiver source is unavailable");
                for (const recipient of set.recipients) {
                    if (!scope.startDate && !scope.endDate && !scope.scheduleIds.includes(recipient.employeeScheduleId!)) continue;
                    const rule = careRules.find((row) => row.id === recipient.ruleId)!;
                    const family = old.filter((row) => row.ruleId === rule.id && row.employeeScheduleId === recipient.employeeScheduleId
                        && row.recipientType === recipient.recipientType && row.payload.employeeId === recipient.employeeId);
                    const job = recipient.outcome === "ready" && recipient.recipe ? MessageTriggerJobEntity.create(recipient.recipe) : null;
                    await reconcile(rule, job, family, true);
                }
            }
            for (const scheduleId of scope.scheduleIds) {
                const schedule = await tx.employee_schedule.findFirst({ where: { id: scheduleId, branchId, clientId },
                    include: { client: true, primaryEmployee: true, secondaryEmployee: true } });
                if (!schedule) continue;
                for (const rule of affectedRules.filter((row) => row.eventType === MessageTriggerEventType.EMPLOYEE_ASSIGNED)) {
                    const job = schedule.replaced ? null : this.buildEmployeeAssignmentJob(rule, schedule);
                    const family = old.filter((row) => row.ruleId === rule.id && row.employeeScheduleId === scheduleId
                        && row.recipientType === rule.recipientType);
                    await reconcile(rule, job, family, true);
                }
            }
            // Batch moved occurrences together so branch rule ordering and spacing remain intact.
            if (!scope.recordCompletion) await this.applyRetroactiveSendConfig(branchId, catchUpCandidates, undefined, tx);
            // Materialize predecessors first, as required by the existing catch-up authority gate.
            reconciliations.sort((a, b) => (a.job?.scheduledFor.getTime() ?? 0) - (b.job?.scheduledFor.getTime() ?? 0));
            for (const { apply } of reconciliations) await apply();
            if (!scope.recordCompletion) return [];
            const keys = new Set(reconciliations.flatMap(({ job }) => job ? [job.dedupeKey] : []));
            const pending = await this.jobRepository.findForClientAutomationReview(branchId, clientId, ids, tx);
            return pending.filter((row) => row.status === "pending" && row.payload.serviceRecordCompletion
                && keys.has(row.dedupeKey)).map(({ id }) => id);
        });
        for (const id of readyToDispatch ?? []) await this.dispatchPendingJobNow(id, { expectedBranchId: branchId });
    }

    private async retainExistingMixedBatchClientSlots(branchId: string, candidates: ClientRuleJobCandidate[], batchAt: Date,
        transaction?: Prisma.TransactionClient): Promise<void> {
        const catchUps = candidates.filter(({ job }) => job.recipientType === MessageTriggerRecipientType.CLIENT && job.clientId !== null && job.payload.catchUp);
        if (!catchUps.length) return;
        const clientId = catchUps[0]!.job.clientId!;
        const batchId = `client:${clientId}:${batchAt.toISOString()}`;
        const previous = await this.jobRepository.findForClientAutomationReview(branchId, clientId, catchUps.map(({ rule }) => rule.id), transaction);
        if (previous.length > 500) throw new ServiceUnavailableException(codeOnlyProblemBody("DEPENDENCY_UNAVAILABLE"));
        for (const { rule, job } of catchUps) {
            const slot = previous.find((row) => row.branchId === branchId && row.clientId === clientId && row.ruleId === rule.id
                && row.employeeScheduleId === null && row.recipientType === job.recipientType && row.templateKey === job.templateKey
                && row.payload.catchUp?.batchId === batchId);
            if (!slot?.payload.catchUp) continue;
            // A surviving CLIENT slot proves its mixed origin through actual
            // stored predecessors, even if no CARE rule is currently active.
            let predecessorKey = slot.payload.catchUp.predecessorDedupeKey;
            let mixed = false;
            for (let remaining = 500; predecessorKey && remaining > 0; remaining--) {
                const predecessor = await (transaction ?? this.prisma).message_trigger_job.findUnique({ where: { dedupeKey: predecessorKey } });
                const metadata = predecessor?.payload && typeof predecessor.payload === "object" && !Array.isArray(predecessor.payload)
                    ? predecessor.payload as unknown as MessageTriggerJobEntity["payload"] : undefined;
                if (!predecessor || predecessor.branchId !== branchId || predecessor.clientId !== clientId || metadata?.catchUp?.batchId !== batchId) break;
                if (isCaregiverTriggerTemplate(predecessor.templateKey as MessageTriggerTemplateKey)
                    && predecessor.employeeScheduleId !== null && metadata.caregiverSourceSnapshot?.version === 1) { mixed = true; break; }
                predecessorKey = metadata.catchUp.predecessorDedupeKey;
            }
            if (!mixed) continue;
            job.scheduledFor = new Date(slot.scheduledFor);
            job.dedupeKey = slot.dedupeKey;
            job.payload.catchUp = { ...slot.payload.catchUp };
        }
    }

    private referenceIncludesClientRule(reference: AgentAutomationTaskCommitReference | undefined, branchId: string, client: ClientTriggerSource, rule: MessageTriggerRuleEntity): boolean {
        const committed = parseAgentAutomationTaskCommitReference(reference);
        if (!committed || !client.createdAt) return false;
        const scope = { branchId, clientId: client.id, clientIdentity: agentBindingHash({ version: 1, resource: "client", id: client.id, createdAt: client.createdAt.toISOString() }),
            kind: "client-rule" as const, ruleId: rule.id, scheduleId: null, scheduleIdentity: null, recipientType: "client" as const };
        return committed.authorities.some((entry) => entry.scopeDigest === agentBindingHash(scope))
            || committed.coverages.some((entry) => entry.scopeDigest === agentBindingHash(agentAutomationCoverageScope(scope)));
    }

    private async syncCaregiverRulesForClient(branchId: string, clientId: number, includePast: boolean, options?: Partial<MessageTriggerIntentSyncOptions>,
        transaction?: Prisma.TransactionClient, clientCandidates: ClientRuleJobCandidate[] = [],
        isHeldClientMessage?: (candidate: ClientRuleJobCandidate) => boolean): Promise<void> {
        if (!this.caregiverRecipients || !this.messageAutomationBranchLockService) throw new ServiceUnavailableException(codeOnlyProblemBody("DEPENDENCY_UNAVAILABLE"));
        if (options?.taskOrigin && !options.taskAutomationReference) return;
        await this.messageAutomationBranchLockService.runExclusive(branchId, async (tx) => {
            const latched = await readClientRecordCompletionLatch(tx, { branchId, clientId });
            const rules = (await this.ruleRepository.findAll(branchId, tx)).filter((rule) => rule.branchId === branchId && rule.isActive
                && isCaregiverTriggerTemplate(rule.templateKey) && (!latched || rule.eventType !== MessageTriggerEventType.SERVICE_END));
            const set = await this.caregiverRecipients!.resolve(branchId, clientId, rules, tx);
            if (!set.complete) throw new ServiceUnavailableException(codeOnlyProblemBody("DEPENDENCY_UNAVAILABLE"));
            const groupIds = [...new Set(rules.map((rule) => rule.groupId!))];
            const allChildren = (await Promise.all(groupIds.map((id) => this.ruleRepository.findGroupRules(branchId, id, tx, true)))).flat();
            const old = await this.jobRepository.findForClientAutomationReview(branchId, clientId, allChildren
                .filter((rule) => !latched || rule.eventType !== MessageTriggerEventType.SERVICE_END).map((rule) => rule.id), tx);
            if (old.length > 500) throw new ServiceUnavailableException(codeOnlyProblemBody("DEPENDENCY_UNAVAILABLE"));
            const candidates = set.recipients.filter((row) => row.recipe);
            for (const stale of old.filter((job) => (job.status === "pending" || job.status === "processing") && !candidates.some((row) => row.recipe!.dedupeKey === job.dedupeKey))) {
                if (options?.taskOrigin) continue;
                const previousStatus = stale.status;
                stale.cancel("Caregiver assignment changed");
                await tx.message_trigger_job.updateMany({ where: { id: stale.id, branchId, clientId, status: previousStatus, canceledByUser: false },
                    data: { status: "canceled", canceledAt: stale.canceledAt, cancelReason: stale.cancelReason, claimToken: null, nextAttemptAt: null, updatedAt: new Date() } });
            }
            const admitted: ClientRuleJobCandidate[] = [...clientCandidates];
            const conflicts = new Set<string>();
            const completedSlots = new Set<string>();
            const batchId = options?.stableBatchAt ? `client:${clientId}:${options.stableBatchAt.toISOString()}` : undefined;
            for (const row of candidates) {
                const recipe = row.recipe!;
                const rule = rules.find((entry) => entry.id === recipe.ruleId)!;
                const source = recipe.payload.caregiverSourceSnapshot!;
                if (options?.taskOrigin) {
                    const scope = { branchId, clientId, clientIdentity: agentBindingHash({ version: 1, resource: "client", id: clientId, createdAt: source.client.createdAt }),
                        kind: "caregiver-service", ruleId: rule.id, scheduleId: recipe.employeeScheduleId,
                        scheduleIdentity: agentAutomationScheduleIdentity(source.schedule.incarnationId),
                        recipientType: recipe.recipientType === MessageTriggerRecipientType.PRIMARY_EMPLOYEE ? "primary-employee" : "secondary-employee" };
                    if (!options.taskAutomationReference!.authorities.some((entry) => entry.scopeDigest === agentBindingHash(scope))) continue;
                }


                const completed = old.filter((job) => job.employeeScheduleId === recipe.employeeScheduleId && job.payload.employeeId === source.employee.id
                    && job.payload.caregiverSourceSnapshot?.groupId === source.groupId && job.payload.caregiverSourceSnapshot.eventType === source.eventType
                    && (job.status === "sent" || job.canceledByUser));
                if (completed.length) {
                    // Completion suppresses persistence, not an already allocated
                    // slot in this stable batch. Compacting it would mint a new
                    // time-based CLIENT key. An unrelated batch gets no old slot.
                    const slot = includePast && batchId ? completed.find((job) => job.dedupeKey === recipe.dedupeKey
                        && job.payload.catchUp?.batchId === batchId) : undefined;
                    if (slot?.payload.catchUp) {
                        const originalTime = new Date(slot.payload.catchUp.originalScheduledFor);
                        if (Number.isNaN(originalTime.getTime())) throw new ServiceUnavailableException(codeOnlyProblemBody("DEPENDENCY_UNAVAILABLE"));
                        const job = MessageTriggerJobEntity.create({ ...recipe, scheduledFor: originalTime });
                        admitted.push({ rule, job }); completedSlots.add(job.dedupeKey);
                    }
                    continue;
                }
                if (row.outcome === "needs_setup" && row.reason === "recipient_phone_conflict") {
                    if (options?.taskOrigin) continue;
                    conflicts.add(recipe.dedupeKey);
                    admitted.push({ rule, job: MessageTriggerJobEntity.create(recipe) });
                } else if (row.outcome === "ready") {
                    admitted.push({ rule, job: MessageTriggerJobEntity.create(recipe) });
                }
            }
            const jobsToPersist = includePast
                ? await this.applyRetroactiveSendConfig(branchId, admitted, options?.stableBatchAt, tx)
                : admitted;
            if (includePast && options?.preserveExisting && options.stableBatchAt) {
                await this.retainExistingMixedBatchClientSlots(branchId, jobsToPersist, options.stableBatchAt, tx);
            }
            await this.persistClientRuleBatch(jobsToPersist, async (candidate) => {
                if (isHeldClientMessage && clientCandidates.includes(candidate) && isHeldClientMessage(candidate)) return "handled";
                const { rule, job } = candidate;
                if (completedSlots.has(job.dedupeKey)) return "handled";
                if (conflicts.has(job.dedupeKey)) {
                    const persisted = await this.jobRepository.upsertPendingForRuleGeneration(job, rule.updatedAt, rule.jobsStale, options?.preserveExisting === true, tx);
                    if (persisted?.status === "pending") { persisted.markNeedsSetup("recipient_phone_conflict"); await tx.message_trigger_job.updateMany({ where: { id: persisted.id, branchId, status: "pending", canceledByUser: false },
                        data: { status: "needs_setup", cancelReason: "recipient_phone_conflict", claimToken: null, updatedAt: new Date() } }); }
                    return "handled";
                }
                return this.persistPendingJob(job, rule, includePast, isCaregiverTriggerTemplate(rule.templateKey) ? rule.jobsStale : false,
                    options?.preserveExisting === true, tx, options?.taskOrigin ? options.taskAutomationReference : undefined);
            }, tx);
        }, transaction);
    }

    async cancelPendingJobsForClientDeletion(branchId: string, clientId: number): Promise<void> {
        if (!(await this.hasTriggerSchema())) {
            return;
        }

        await this.jobRepository.cancelPendingByClientContext(
            branchId,
            clientId,
            "Client deleted",
        );
    }

    private async reconcileOrphanedClientJobs(branchId: string): Promise<void> {
        const orphanedJobs = await this.jobRepository.findRecoverableOrphanedClientJobs(branchId);
        await this.jobRepository.cancelOrphanedPending(
            ORPHANED_TRIGGER_JOB_CANCEL_REASON,
            branchId,
        );
        if (orphanedJobs.length === 0) {
            return;
        }
        if (!(await this.messageSenderApprovalService.isApproved(branchId))) {
            return;
        }

        const clients = await this.prisma.client.findMany({
            where: { branchId, phone: { not: null }, deletedAt: null },
            select: { id: true, phone: true, createdAt: true, suppressGreetingSms: true },
        });
        const clientsByPhone = new Map<string, typeof clients>();
        for (const client of clients) {
            const phone = normalizePhone(client.phone);
            if (!phone) continue;
            const matches = clientsByPhone.get(phone) ?? [];
            matches.push(client);
            clientsByPhone.set(phone, matches);
        }

        const orphanIdsByReplacementClient = new Map<number, string[]>();
        for (const job of orphanedJobs) {
            const phone = normalizePhone(job.recipientPhone ?? job.payload.recipientPhone);
            if (!phone) continue;
            const matches = clientsByPhone.get(phone) ?? [];
            if (matches.length !== 1) continue;
            const [replacementClient] = matches;
            if (!replacementClient || replacementClient.createdAt <= job.createdAt) continue;

            const jobIds = orphanIdsByReplacementClient.get(replacementClient.id) ?? [];
            jobIds.push(job.id);
            orphanIdsByReplacementClient.set(replacementClient.id, jobIds);
        }

        for (const [clientId, jobIds] of orphanIdsByReplacementClient) {
            const client = clients.find((candidate) => candidate.id === clientId);
            await this.syncClientRulesForClient(
                branchId,
                clientId,
                true,
                client?.suppressGreetingSms ?? false,
            );
            await this.jobRepository.markOrphanedJobsReconciled(jobIds, clientId);
        }
    }

    async syncEmployeeAssignmentRulesForSchedule(
        branchId: string,
        employeeScheduleId: number,
        includePast: boolean,
        intentOptions?: Pick<MessageTriggerIntentSyncOptions, "preserveExisting" | "taskOrigin" | "taskAutomationReference">,
    ): Promise<boolean> {
        if (!(await this.hasTriggerSchema())) {
            return false;
        }
        if (!(await this.messageSenderApprovalService.isApproved(branchId))) {
            return false;
        }

        const schedule = await this.prisma.employee_schedule.findFirst({
            where: { id: employeeScheduleId, branchId },
            include: {
                client: true,
                primaryEmployee: true,
                secondaryEmployee: true,
            },
        });
        if (!schedule) return true;
        if (this.caregiverRecipients && !intentOptions?.taskOrigin) {
            const caregiver = (await this.ruleRepository.findAll(branchId)).some((rule) => rule.isActive && isCaregiverTriggerTemplate(rule.templateKey));
            if (caregiver) await this.syncCaregiverRulesForClient(branchId, schedule.clientId, includePast, intentOptions);
        }


        const rules = await this.ruleRepository.findActiveByEventTypes(branchId, [
            MessageTriggerEventType.EMPLOYEE_ASSIGNED,
        ]);

        // A replaced schedule is terminal for employee-assignment automation.
        // Even an intent replay that normally preserves an existing generation
        // must cancel any pending assignment before returning, and must not
        // create a replacement for the retired schedule.
        let retryable = false;
        if (!intentOptions?.preserveExisting || schedule.replaced) {
            const canceled = await this.cancelPendingJobsForEmployeeSchedule(
                branchId,
                rules,
                employeeScheduleId,
                EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            );
            if (!canceled && !schedule.replaced) retryable = true;
        }

        if (schedule.replaced) return true;

        for (const rule of rules) {
            const job = this.buildEmployeeAssignmentJob(rule, schedule);
            if (!job) continue;
            if (await this.hasSentEmployeeAssignmentJobForSameEmployee(job)) {
                continue;
            }
            const persisted = await this.persistPendingJob(
                job,
                rule,
                includePast,
                false,
                intentOptions?.preserveExisting === true,
                undefined,
                intentOptions?.taskOrigin ? intentOptions.taskAutomationReference : undefined,
            );
            if (persisted === "conflict") retryable = true;
        }
        return !retryable;
    }

    /**
     * Refresh assignment jobs whose source payload contains the client's name.
     * The schedule itself remains the same generation, so its deterministic
     * dedupe key lets the mutable pending row be rebuilt in place.
     */
    async syncEmployeeAssignmentRulesForClient(
        branchId: string,
        clientId: number,
    ): Promise<boolean> {
        if (!(await this.hasTriggerSchema())) {
            return false;
        }
        if (!(await this.messageSenderApprovalService.isApproved(branchId))) {
            return false;
        }

        const schedules = await this.prisma.employee_schedule.findMany({
            // A terminated assignment must not be re-armed. This path rebuilds the job
            // with scheduledFor = now and includePast = true, which skips the past and
            // IMMEDIATE guards, so without this bound editing a terminated client's name
            // sends the provider a fresh 배정 안내 for a service that is over.
            where: { branchId, clientId, replaced: false, terminatedAt: null },
            select: { id: true },
            orderBy: { id: "asc" },
        });

        let retryable = false;
        for (const schedule of schedules) {
            const refreshed = await this.syncEmployeeAssignmentRulesForSchedule(
                branchId,
                schedule.id,
                true,
            );
            if (refreshed === false) retryable = true;
        }
        return !retryable;
    }

    /**
     * Refresh assignment jobs for every active schedule that references the
     * employee. Branch and replacement predicates keep the reconciliation
     * inside the caller's tenant and out of retired schedule generations.
     */
    async syncEmployeeAssignmentRulesForEmployee(
        branchId: string,
        employeeId: number,
    ): Promise<boolean> {
        if (!(await this.hasTriggerSchema())) {
            return false;
        }
        if (!(await this.messageSenderApprovalService.isApproved(branchId))) {
            return false;
        }

        await this.recordLinkGroups?.refreshForEmployee(branchId, employeeId);

        const schedules = await this.prisma.employee_schedule.findMany({
            where: {
                branchId,
                replaced: false,
                // Same re-arm hazard as the per-client sync above: editing the provider's
                // name or phone must not resurrect a 배정 안내 for a terminated service.
                terminatedAt: null,
                OR: [
                    { primaryEmployeeId: employeeId },
                    { secondaryEmployeeId: employeeId },
                ],
            },
            select: { id: true },
            orderBy: { id: "asc" },
        });

        let retryable = false;
        for (const schedule of schedules) {
            const refreshed = await this.syncEmployeeAssignmentRulesForSchedule(
                branchId,
                schedule.id,
                true,
            );
            if (refreshed === false) retryable = true;
        }
        return !retryable;
    }

    async hasActiveRulesForEvents(
        branchId: string,
        eventTypes: MessageTriggerEventType[],
    ): Promise<boolean> {
        if (!(await this.hasTriggerSchema())) {
            return false;
        }
        const rules = await this.ruleRepository.findActiveByEventTypes(branchId, eventTypes);
        return rules.length > 0;
    }

    private async ensureDefaultTrigger(
        branchId: string,
        rules: MessageTriggerRuleEntity[],
        defaults: UpsertRuleParams,
        matchTemplateKeyOnly = false,
    ): Promise<{ rules: MessageTriggerRuleEntity[]; created: MessageTriggerRuleEntity | null }> {
        const matchesDefault = (rule: MessageTriggerRuleEntity): boolean => matchesTriggerDefaults(rule, defaults, matchTemplateKeyOnly);

        // Provisioning asks whether THIS branch already has its default, so it
        // may only consider rules the branch owns. findAll also returns the
        // global system rules — and system:message_automation_intent carries
        // the client-greeting tuple as its bookkeeping marker, so matching
        // against a global rule would convince every branch it already had a
        // default it never got.
        const ownsRule = (rule: MessageTriggerRuleEntity): boolean => rule.branchId === branchId;

        // Once a provisioned default exists, admin edits must be respected. Template-key-only
        // matching prevents an edited default from being silently recreated with the old tuple.
        const existing = rules.filter(ownsRule).find(matchesDefault);
        if (existing) return { rules, created: null };

        let created: MessageTriggerRuleEntity;
        try {
            created = await this.runRuleTemplateMutation(
                branchId,
                defaults,
                (transaction) => this.ruleRepository.create(
                    branchId,
                    MessageTriggerRuleEntity.create({
                        branchId,
                        ...defaults,
                        isDefault: true,
                    }),
                    transaction,
                ),
            );
        } catch (error) {
            if (!isPrismaUniqueViolation(error)) {
                throw error;
            }

            const latestRules = await this.ruleRepository.findAll(branchId);
            const existingAfterRace = latestRules.filter(ownsRule).find(matchesDefault);
            if (existingAfterRace) {
                return { rules: latestRules, created: null };
            }
            throw error;
        }
        await this.rebuildJobsForRule(branchId, created, false);
        return { rules: [created, ...rules], created };
    }

    private async ensureDefaultServiceInfoTrigger(
        branchId: string,
        rules: MessageTriggerRuleEntity[],
    ): Promise<MessageTriggerRuleEntity[]> {
        if (!branchId) return rules;

        const { rules: rulesAfterServiceInfo } = await this.ensureDefaultTrigger(
            branchId,
            rules,
            DEFAULT_SERVICE_INFO_TRIGGER,
            true,
        );

        const { rules: finalRules } = await this.ensureDefaultTrigger(
            branchId,
            rulesAfterServiceInfo,
            DEFAULT_CLIENT_GREETING_TRIGGER,
            true,
        );

        return finalRules;
    }

    private async rebuildJobsForRule(
        branchId: string | null,
        rule: MessageTriggerRuleEntity,
        includePast: boolean,
        transaction?: Prisma.TransactionClient,
    ): Promise<void> {
        if (!rule.isActive) return;
        if (!branchId) return;

        if (!(await this.messageSenderApprovalService.isApproved(branchId))) {
            return;
        }

        if (isCaregiverTriggerTemplate(rule.templateKey)) {
            const clients = await (transaction ?? this.prisma).client.findMany({ where: { branchId, deletedAt: null }, select: { id: true } });
            for (const client of clients) await this.syncCaregiverRulesForClient(branchId, client.id, includePast, undefined, transaction);
            return;
        }

        if (rule.eventType === MessageTriggerEventType.EMPLOYEE_ASSIGNED) {
            return;
        }

        if (rule.offsetType === MessageTriggerOffsetType.IMMEDIATE) return;

        const supportsCreatedAt = await hasColumn(this.prisma, "client", "created_at");
        if (rule.eventType === MessageTriggerEventType.CLIENT_CREATED && !supportsCreatedAt) {
            return;
        }

        const supportsAreaId = await hasColumn(this.prisma, "client", "area_id");
        // Prisma's type inference does not correctly narrow the `area` relation type when
        // the select key is inside a conditional spread; cast to ClientTriggerSource[] explicitly.
        const clients = await (transaction ?? this.prisma).client.findMany({
            where: { branchId, deletedAt: null },
            select: {
                id: true,
                name: true,
                phone: true,
                type: true,
                startDate: true,
                endDate: true,
                serviceStatus: true,
                serviceEndNoticeSentAt: true,
                bookingConfirmedAt: true,
                duration: true,
                fullPrice: true,
                grant: true,
                actualPrice: true,
                ...(supportsAreaId ? { area: { select: { bankAccountInfo: { select: { bankName: true, accNum: true } } } } } : {}),
                ...(supportsCreatedAt ? { createdAt: true } : {}),
            },
        }) as Array<Omit<ClientTriggerSource, "serviceRecordIncomplete"> & { bookingConfirmedAt: Date | null }>;

        // One read for the whole branch: the latch skip and the end-notice hold both come from it.
        const completion = rule.eventType === MessageTriggerEventType.SERVICE_END
            ? await loadClientRecordCompletion(transaction ?? this.prisma, branchId, clients.map(({ id }) => id))
            : new Map<number, ClientRecordCompletion>();
        for (const { bookingConfirmedAt, ...fields } of clients) {
            const state = completion.get(fields.id);
            if (state === "latched") continue;
            const client: ClientTriggerSource = { ...fields,
                serviceRecordIncomplete: state === "incomplete" && bookingConfirmedAt !== null };
            const job = this.buildClientJob(rule, client);
            await this.persistPendingJob(job, rule, includePast, rule.jobsStale, false, transaction);
        }
    }

    private async persistPendingJob(
        job: MessageTriggerJobEntity | null,
        rule: MessageTriggerRuleEntity,
        includePast: boolean,
        expectedJobsStale: boolean,
        preserveExisting = false,
        transaction?: Prisma.TransactionClient,
        taskAutomationReference?: AgentAutomationTaskCommitReference,
        pendingOccurrence?: MessageTriggerJobReviewSnapshot,
    ): Promise<PendingJobPersistence> {
        if (!job) return "handled";
        // The reference is carried only in the materialized job payload. It is
        // digest-only and does not alter the source recipe, so callers without
        // a task-origin intent retain the exact legacy object and expectations.
        const materializedJob = taskAutomationReference
            ? {
                ...job,
                payload: {
                    ...job.payload,
                    taskAutomationReference,
                },
            } as MessageTriggerJobEntity
            : job;
        const automaticJob = this.isAutomaticMessageJob(materializedJob);
        if (
            automaticJob
            && (!this.messageAutomationActivationService || !this.messageAutomationBranchLockService || !this.automationDeliveryGate || !materializedJob.branchId)
        ) {
            throw new ServiceUnavailableException("Message automation activation is not configured");
        }
        if (!isMessageRecipeWithinMaterializationWindow(materializedJob, rule, includePast, new Date())) return "handled";
        const persist = async (transaction?: Prisma.TransactionClient): Promise<MessageTriggerJobEntity | null> => {
            if (automaticJob && materializedJob.branchId) {
                const enabled = await this.messageAutomationActivationService!.getTriggerDispatchEnabled(materializedJob.branchId, transaction);
                if (!enabled) return null;
            }
            const persisted = await (transaction
                ? this.jobRepository.upsertPendingForRuleGeneration(
                    materializedJob,
                    rule.updatedAt,
                    expectedJobsStale,
                    preserveExisting,
                    transaction,
                    ...(pendingOccurrence ? [pendingOccurrence] as const : []),
                )
                : preserveExisting
                    ? this.jobRepository.upsertPendingForRuleGeneration(
                        materializedJob,
                        rule.updatedAt,
                        expectedJobsStale,
                        true,
                    )
                    : this.jobRepository.upsertPendingForRuleGeneration(
                        materializedJob,
                        rule.updatedAt,
                        expectedJobsStale,
                    ));
            if (automaticJob && persisted?.status === "pending") {
                if (!transaction || !this.automationDeliveryGate) throw new ServiceUnavailableException("Message automation authority is not configured");
                await this.automationDeliveryGate.bindMaterialization(transaction, persisted,
                    (candidate, tx) => this.deliveryService.resolveCanonicalDeliverySnapshot(candidate, tx));
                if (pendingOccurrence && persisted.status === "pending") {
                    if (!this.smsDelivery) throw new ServiceUnavailableException("SMS date refresh is not configured");
                    await this.smsDelivery.refreshPendingQuietAttempt(pendingOccurrence, persisted, transaction);
                }
            }
            return persisted;
        };
        const persisted = automaticJob
            ? await this.messageAutomationBranchLockService!.runExclusive(
                materializedJob.branchId!,
                (lockTransaction) => persist(lockTransaction),
                transaction,
            )
            : await persist(transaction);
        if (!persisted) return "conflict";
        if (persisted.dedupeKey !== materializedJob.dedupeKey && (isSenderApprovalCancellation(persisted)
            || (persisted.status === "canceled" && materializedJob.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE))) {
            return "suppressed";
        }
        return "handled";
    }

    private async persistClientRuleBatch(
        candidates: ClientRuleJobCandidate[],
        persist: (candidate: ClientRuleJobCandidate) => Promise<PendingJobPersistence>,
        transaction?: Prisma.TransactionClient,
    ): Promise<void> {
        let suppressed = false;
        let nextSequence = 1;
        let predecessorDedupeKey: string | null = null;
        for (const candidate of candidates) {
            const { job } = candidate;
            let slot = job.payload.catchUp;
            if (slot && suppressed && (slot.sequence !== nextSequence || slot.predecessorDedupeKey !== predecessorDedupeKey)) {
                // A replay can already have a reservation at the original key. Keep that
                // identity instead of creating a second job at a compacted key.
                const existing = await (transaction ?? this.prisma).message_trigger_job.findUnique({
                    where: { dedupeKey: job.dedupeKey, branchId: job.branchId, clientId: job.clientId, ruleId: job.ruleId },
                    select: { id: true },
                });
                if (!existing) {
                    const scheduledFor = new Date(job.scheduledFor.getTime()
                        + (nextSequence - slot.sequence) * slot.intervalMinutes * MS_PER_MINUTE);
                    slot = { ...slot, sequence: nextSequence, predecessorDedupeKey };
                    this.setCatchUpSlot(candidate, scheduledFor, slot);
                }
            }
            const result = await persist(candidate);
            if (!slot) continue;
            if (result === "suppressed") {
                // The historical cancellation has a different key from this batch slot.
                suppressed = true;
                continue;
            }
            nextSequence = slot.sequence + 1;
            predecessorDedupeKey = job.dedupeKey;
        }
    }

    private async applyRetroactiveSendConfig(
        branchId: string,
        candidates: ClientRuleJobCandidate[],
        stableBatchAt?: Date,
        transaction?: Prisma.TransactionClient,
    ): Promise<ClientRuleJobCandidate[]> {
        if (candidates.length === 0) return candidates;

        const pastTriggerEnabled = await this.getMessagePolicyEnabled(branchId, "past-trigger", transaction);
        if (!pastTriggerEnabled) {
            return candidates.filter(({ job }) => job.scheduledFor.getTime() > Date.now());
        }

        const config = await this.getRetroactiveSendConfig(branchId, transaction);
        const now = Date.now();
        const baseScheduledFor = stableBatchAt
            ? new Date(stableBatchAt)
            : new Date(now);
        const dueCandidates = candidates.filter(({ job }) => job.scheduledFor.getTime() <= now);
        const futureCandidates = candidates
            .filter(({ job }) => job.scheduledFor.getTime() > now)
            .sort((left, right) => left.job.scheduledFor.getTime() - right.job.scheduledFor.getTime());

        const orderedDueCandidates = this.orderRetroactiveCandidates(
            dueCandidates,
            config.ruleOrder,
        );

        orderedDueCandidates.forEach((candidate, index) => {
            const { job } = candidate;
            const originalScheduledFor = job.scheduledFor.toISOString();
            const scheduledFor = new Date(
                baseScheduledFor.getTime() + (index * config.sendIntervalMinutes * MS_PER_MINUTE),
            );
            this.setCatchUpSlot(candidate, scheduledFor, {
                batchId: `client:${job.clientId ?? "unknown"}:${baseScheduledFor.toISOString()}`,
                sequence: index + 1,
                intervalMinutes: config.sendIntervalMinutes,
                originalScheduledFor,
                predecessorDedupeKey: index > 0
                    ? orderedDueCandidates[index - 1]?.job.dedupeKey ?? null
                    : null,
            });
        });

        return [...orderedDueCandidates, ...futureCandidates];
    }

    private setCatchUpSlot(
        { rule, job }: ClientRuleJobCandidate,
        scheduledFor: Date,
        catchUp: NonNullable<MessageTriggerJobEntity["payload"]["catchUp"]>,
    ): void {
        job.scheduledFor = scheduledFor;
        if (job.clientId !== null && job.employeeScheduleId === null && !isCaregiverTriggerTemplate(job.templateKey)) {
            job.dedupeKey = buildMessageRecipeDedupeKey(rule.id, `client:${job.clientId}`, scheduledFor, rule.recipientType);
        }
        job.payload.catchUp = catchUp;
    }

    private async getRetroactiveSendConfig(branchId: string, transaction?: Prisma.TransactionClient): Promise<MessageAutomationPastTriggerConfig> {
        return this.automationSources.getRetroactiveSendConfig(branchId, transaction);
    }

    private async getMessagePolicyEnabled(branchId: string, policyId: "trigger-dispatch" | "trigger-job-retry" | "past-trigger", transaction?: Prisma.TransactionClient): Promise<boolean> {
        return this.automationSources.getMessagePolicyEnabled(branchId, policyId, transaction);
    }

    private async isMessageAutomationParentEnabled(branchId: string, transaction?: Prisma.TransactionClient): Promise<boolean> {
        return this.automationSources.isMessageAutomationParentEnabled(branchId, transaction);
    }

    private isAutomaticMessageJob(job: Pick<MessageTriggerJobEntity, "templateKey" | "ruleId" | "dedupeKey">): boolean {
        return !isManualMessageTriggerJob(job);
    }

    private orderRetroactiveCandidates(
        candidates: ClientRuleJobCandidate[],
        ruleOrder: string[],
    ): ClientRuleJobCandidate[] {
        const orderMap = new Map(ruleOrder.map((ruleId, index) => [ruleId, index]));

        return [...candidates].sort((left, right) => {
            const leftOrder = orderMap.get(left.rule.id);
            const rightOrder = orderMap.get(right.rule.id);

            if (leftOrder !== undefined && rightOrder !== undefined) {
                return leftOrder - rightOrder;
            }
            if (leftOrder !== undefined) return -1;
            if (rightOrder !== undefined) return 1;

            const scheduledForDiff = left.job.scheduledFor.getTime() - right.job.scheduledFor.getTime();
            if (scheduledForDiff !== 0) return scheduledForDiff;

            return left.rule.createdAt.getTime() - right.rule.createdAt.getTime();
        });
    }

    private async refreshPendingImmediateClientJobs(
        branchId: string,
        rules: MessageTriggerRuleEntity[],
        clientId: number,
        client: ClientTriggerSource,
        heldIds: Set<string>,
        heldExceptions: ReadonlyMap<string, MessageTriggerJobCancellationException[]>,
        isHeldMessage: (candidate: ClientRuleJobCandidate) => boolean,
    ): Promise<void> {
        if (rules.length === 0) return;

        const rulesById = new Map(rules.map((rule) => [rule.id, rule]));
        const jobs = await this.jobRepository.findPendingByRuleIdsAndClientId(
            rules.map((rule) => rule.id),
            clientId,
        );

        for (const job of jobs) {
            if (heldIds.has(job.id) || job.dedupeKey.startsWith(RECEIPT_RECOVERY_PREFIX)) continue;
            const rule = rulesById.get(job.ruleId);
            if (!rule) continue;

            // A client mutation can race a job that was already claimed for
            // delivery. Invalidate that active claim before refreshing the
            // pending payload, in ONE status-predicated statement: it matches
            // only a row that is still `processing` under the token read above.
            // A worker that has since moved the job to `dispatching` (the token
            // does not change at that step) or replaced the claim wins, and its
            // job is left untouched instead of being overwritten as canceled
            // while its message goes out.
            if (job.status === "processing") {
                if (job.claimToken) {
                    await this.jobRepository.cancelProcessingClaim(job.id, job.claimToken, "Client data changed");
                }
                continue;
            }

            // 기존 catch-up 행은 같은 즉시 규칙에 별도 보류가 있어도 기존 갱신 경로를 따른다.
            if (!job.payload.catchUp && isHeldMessage({ rule, job })) continue;
            const refreshedJob = this.buildClientJob(rule, client);
            if (!refreshedJob) continue;
            const refreshedPayload = {
                ...refreshedJob.payload,
                ...(job.payload.catchUp ? { catchUp: job.payload.catchUp } : {}),
                ...(job.status === "needs_setup" && job.payload.taskAutomationReference ? { taskAutomationReference: job.payload.taskAutomationReference } : {}),
            };

            // 고객 정보 수정은 추가 정보 필요 작업도 새 payload로 재생성한다.
            // 일반 resync/upsert는 이 상태를 복구하지 않는다.
            if (job.status === "needs_setup") {
                // 오래된 추가 정보 필요 작업은 재생성해도 dispatch에서 만료되므로 보존한다.
                if (job.scheduledFor.getTime() <= Date.now() - PAST_OCCURRENCE_GRACE_MS) continue;
                if (job.recipientPhone === refreshedJob.recipientPhone
                    && agentBindingHash(agentAutomationSourcePayload(job.payload, job.templateKey))
                        === agentBindingHash(agentAutomationSourcePayload(refreshedPayload, job.templateKey))) continue;
                const exceptUnchangedJobs = heldExceptions.get(rule.id);
                const canceled = await this.jobRepository.cancelPendingForRuleGeneration(
                    branchId, rule.id, rule.updatedAt, false, "Client data changed", { clientId, needsSetup: "within_window",
                        ...(exceptUnchangedJobs?.length ? { exceptUnchangedJobs, reportCanceledJobIds: true } : {}) },
                );
                if (Array.isArray(canceled)) for (const id of canceled) heldIds.delete(id);
                if (canceled === null || (Array.isArray(canceled) ? canceled.length : canceled) === 0) continue;
                job.status = "pending";
            }

            job.recipientPhone = refreshedJob.recipientPhone;
            job.payload = refreshedPayload;
            await this.persistPendingJob(job, rule, true, false);
        }
    }

    private buildClientRuleCandidates(
        rules: MessageTriggerRuleEntity[],
        client: ClientTriggerSource,
        includePast: boolean,
        suppressGreeting: boolean,
    ): ClientRuleJobCandidate[] {
        const candidates: ClientRuleJobCandidate[] = [];
        for (const rule of rules) {
            if (rule.eventType === MessageTriggerEventType.CLIENT_CREATED && !client.createdAt) continue;
            if (rule.templateKey === MessageTriggerTemplateKey.CLIENT_GREETING && suppressGreeting) continue;
            if (includePast && this.shouldSkipPreStartCatchUp(rule, client)) continue;
            const job = this.buildClientJob(rule, client);
            if (job) candidates.push({ rule, job });
        }
        return candidates;
    }

    private buildClientJob(
        rule: MessageTriggerRuleEntity,
        client: ClientTriggerSource,
    ): MessageTriggerJobEntity | null {
        const recipe = buildClientMessageRecipe(rule, client, new Date());
        return recipe ? MessageTriggerJobEntity.create(recipe) : null;
    }

    private buildEmployeeAssignmentJob(
        rule: MessageTriggerRuleEntity,
        schedule: EmployeeAssignmentScheduleSource,
    ): MessageTriggerJobEntity | null {
        const recipe = buildEmployeeAssignmentMessageRecipe(rule, schedule, new Date());
        return recipe ? MessageTriggerJobEntity.create(recipe) : null;
    }

    private async hasSentEmployeeAssignmentJobForSameEmployee(
        job: MessageTriggerJobEntity,
    ): Promise<boolean> {
        if (job.employeeScheduleId === null) return false;

        const sentJobs = await this.jobRepository.findSentByRuleIdAndEmployeeScheduleId(
            job.ruleId,
            job.employeeScheduleId,
        );
        return sentJobs.some((sentJob) => this.isSameEmployeeAssignmentRecipient(sentJob, job));
    }

    private isSameEmployeeAssignmentRecipient(
        sentJob: MessageTriggerJobEntity,
        newJob: MessageTriggerJobEntity,
    ): boolean {
        if (sentJob.recipientType !== newJob.recipientType) return false;

        const sentEmployeeId = sentJob.payload.employeeId;
        const newEmployeeId = newJob.payload.employeeId;
        if (typeof sentEmployeeId === "number" && typeof newEmployeeId === "number") {
            return sentEmployeeId === newEmployeeId;
        }

        return Boolean(
            sentJob.recipientPhone &&
            newJob.recipientPhone &&
            sentJob.recipientPhone === newJob.recipientPhone,
        );
    }

    private describeTiming(rule: MessageTriggerRuleEntity, anchorLabel: string): string {
        switch (rule.offsetType) {
            case MessageTriggerOffsetType.SAME_DAY:
                return `${anchorLabel} 당일 안내`;
            case MessageTriggerOffsetType.BEFORE_DAYS:
                return `${anchorLabel} ${rule.offsetDays}일 전 안내`;
            case MessageTriggerOffsetType.AFTER_DAYS:
                return `${anchorLabel} ${rule.offsetDays}일 후 안내`;
            case MessageTriggerOffsetType.IMMEDIATE:
                return "즉시 안내";
            default:
                return "알림 안내";
        }
    }

    private normalizeOffsetDays(
        offsetType: MessageTriggerOffsetType,
        offsetDays?: number,
    ): number {
        return normalizeMessageTriggerOffsetDays(offsetType, offsetDays);
    }

    private ruleTargetVersion(rule: MessageTriggerRuleEntity): string {
        return createHash("sha256").update(JSON.stringify({
            id: rule.id,
            name: rule.name,
            isActive: rule.isActive,
            eventType: rule.eventType,
            offsetType: rule.offsetType,
            offsetDays: rule.offsetDays,
            sendTime: rule.sendTime,
            recipientType: rule.recipientType,
            templateKey: rule.templateKey,
            isDefault: rule.isDefault,
            jobsStale: rule.jobsStale,
            targetClientStatus: rule.targetClientStatus,
            retryOnFailure: rule.retryOnFailure,
            updatedAt: rule.updatedAt.toISOString(),
        })).digest("hex");
    }

    private ruleFromApprovedSnapshot(snapshot: Record<string, unknown> | undefined): MessageTriggerRuleEntity | null {
        if (!snapshot) return null;
        const id = snapshot["id"];
        const branchId = snapshot["branchId"];
        const name = snapshot["name"];
        const isActive = snapshot["isActive"];
        const eventType = snapshot["eventType"];
        const offsetType = snapshot["offsetType"];
        const offsetDays = snapshot["offsetDays"];
        const sendTime = snapshot["sendTime"];
        const recipientType = snapshot["recipientType"];
        const templateKey = snapshot["templateKey"];
        const isDefault = snapshot["isDefault"];
        const jobsStale = snapshot["jobsStale"];
        const targetClientStatus = snapshot["targetClientStatus"];
        const retryOnFailure = snapshot["retryOnFailure"];
        const createdAt = snapshot["createdAt"];
        const updatedAt = snapshot["updatedAt"];
        if (
            typeof id !== "string"
            || typeof branchId !== "string"
            || typeof name !== "string"
            || typeof isActive !== "boolean"
            || typeof eventType !== "string"
            || typeof offsetType !== "string"
            || typeof offsetDays !== "number"
            || typeof sendTime !== "string"
            || !/^([01]\d|2[0-3]):[0-5]\d$/.test(sendTime)
            || typeof recipientType !== "string"
            || typeof templateKey !== "string"
            || typeof isDefault !== "boolean"
            || typeof jobsStale !== "boolean"
            // An approval issued before these fields existed lacks them; it is
            // stale by definition and must never be defaulted into a write.
            || !isMessageTriggerTargetClientStatus(targetClientStatus)
            || typeof retryOnFailure !== "boolean"
            || typeof createdAt !== "string"
            || typeof updatedAt !== "string"
        ) {
            return null;
        }
        const created = new Date(createdAt);
        const updated = new Date(updatedAt);
        if (Number.isNaN(created.getTime()) || Number.isNaN(updated.getTime())) return null;
        return MessageTriggerRuleEntity.reconstitute(
            id,
            branchId,
            name,
            isActive,
            eventType as MessageTriggerEventType,
            offsetType as MessageTriggerOffsetType,
            offsetDays,
            recipientType as MessageTriggerRecipientType,
            templateKey as MessageTriggerTemplateKey,
            created,
            updated,
            isDefault,
            jobsStale,
            sendTime,
            targetClientStatus,
            retryOnFailure,
            typeof snapshot["groupId"] === "string" ? snapshot["groupId"] : null,
        );
    }

    private validateRule(
        params: UpsertRuleParams,
        allowedExistingTemplateKey?: MessageTriggerTemplateKey,
    ): void {
        validateMessageTriggerRule(params, allowedExistingTemplateKey);
    }

    private async ensureActiveRuleTemplateVariablesSupported(
        branchId: string,
        params: UpsertRuleParams,
        transaction?: Prisma.TransactionClient,
    ): Promise<void> {
        if (params.isActive === false) return;

        const systemTemplateKey = MESSAGE_TRIGGER_TEMPLATE_CATALOG[params.templateKey]
            .providers.sms?.templateKey;
        if (!systemTemplateKey) return;

        if (isCaregiverTriggerTemplate(params.templateKey)) {
            if (!this.caregiverTemplates) throw new ServiceUnavailableException(codeOnlyProblemBody("DEPENDENCY_UNAVAILABLE"));
            await this.caregiverTemplates.resolve(branchId, systemTemplateKey as SystemTemplateKey, transaction);
            return;
        }
        const template = transaction ? await this.systemTemplateService.getByKeyForBranch(branchId, systemTemplateKey, transaction)
            : await this.systemTemplateService.getByKeyForBranch(branchId, systemTemplateKey);
        const unsupportedVariables = findUnsupportedRequiredMessageTriggerVariables(
            params.templateKey,
            template.customVariables ?? [],
        );
        if (unsupportedVariables.length === 0) return;

        throw new BadRequestException({
            ...problemBody("VALIDATION_FAILED", {
                pointer: "/templateKey",
                code: "INVALID_VALUE",
                detail: "자동 발송에서 입력할 수 없는 필수 템플릿 변수가 있습니다.",
                location: "body",
            }),
            unsupportedVariables,
        });
    }

    private getRuleSystemTemplateKey(
        templateKey: MessageTriggerTemplateKey,
    ): SystemTemplateKey | null {
        const systemTemplateKey =
            MESSAGE_TRIGGER_TEMPLATE_CATALOG[templateKey].providers.sms?.templateKey;
        return systemTemplateKey ? systemTemplateKey as SystemTemplateKey : null;
    }

    private async runRuleTemplateMutation<T>(
        branchId: string,
        params: UpsertRuleParams,
        work: (transaction: Prisma.TransactionClient) => Promise<T>,
        transaction?: Prisma.TransactionClient,
        options: {
            allowPersistedActivationUnderParentOff?: boolean;
            templatesPrelocked?: boolean;
            oldTemplateKeys?: (transaction: Prisma.TransactionClient) => Promise<MessageTriggerTemplateKey[]>;
            resolveParams?: (transaction: Prisma.TransactionClient) => Promise<UpsertRuleParams>;
        } = {},
    ): Promise<T> {
        // No rule id is available at this generic mutation layer (createRule has none yet;
        // updateRule/updateRuleApprovedTarget resolve the real id and ownership themselves
        // inside resolveParams before this point). Neither caller ever targets the branchless
        // SERVICE_END_NOTICE system row here, so both this initial guess and the refined
        // decision below are unconditionally automatic (BJJ-342).
        const initiallyAutomatic = true;
        const runWithBranchLock = async (branchTransaction: Prisma.TransactionClient): Promise<T> => {
            const effectiveParams = options.resolveParams
                ? await options.resolveParams(branchTransaction)
                : params;
            const isAutomaticRule = true;
            if (
                isAutomaticRule
                && (!this.messageAutomationActivationService || !this.messageAutomationBranchLockService)
            ) {
                throw new ServiceUnavailableException("Message automation activation is not configured");
            }
            if (
                effectiveParams.isActive !== false
                && isAutomaticRule
                && !options.allowPersistedActivationUnderParentOff
            ) {
                await this.messageAutomationActivationService!.assertTriggerDispatchEnabled(branchId, branchTransaction);
            }

            const systemTemplateKey = this.getRuleSystemTemplateKey(effectiveParams.templateKey);
            if (!systemTemplateKey) {
                throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                    pointer: "/templateKey",
                    code: "INVALID_VALUE",
                    detail: "SMS 발송 채널이 없는 템플릿입니다.",
                    location: "body",
                }));
            }
            const withTemplateLock = async (writeTransaction: Prisma.TransactionClient): Promise<T> => {
                await this.ensureActiveRuleTemplateVariablesSupported(branchId, effectiveParams, writeTransaction);
                return work(writeTransaction);
            };
            if (options.templatesPrelocked) return withTemplateLock(branchTransaction);
            const old = options.oldTemplateKeys ? await options.oldTemplateKeys(branchTransaction) : [];
            return this.withCanonicalTemplateLocks([...old, effectiveParams.templateKey], withTemplateLock, branchTransaction);
        };

        if (initiallyAutomatic) {
            if (!this.messageAutomationBranchLockService) {
                throw new ServiceUnavailableException("Message automation activation is not configured");
            }
            return this.messageAutomationBranchLockService.runExclusive(
                branchId,
                runWithBranchLock,
                transaction,
            );
        }
        if (this.messageAutomationBranchLockService) {
            return this.messageAutomationBranchLockService.runExclusive(
                branchId,
                runWithBranchLock,
                transaction,
            );
        }
        return transaction ? work(transaction) : this.prisma.$transaction(work);
    }

    private async cancelPendingJobsForRule(
        branchId: string,
        rule: MessageTriggerRuleEntity,
        reason: string,
        expectedJobsStale: boolean,
    ): Promise<boolean> {
        const canceled = await this.jobRepository.cancelPendingForRuleGeneration(
            branchId,
            rule.id,
            rule.updatedAt,
            expectedJobsStale,
            reason,
            { ...(rule.isActive && reason === "Rule updated" && rule.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE
                ? { preserveReceiptRecoveryChild: true } : {}),
                needsSetup: reason === "Rule deleted" || !rule.isActive ? "all" : undefined },
        );
        return canceled !== null;
    }

    private async listManualScheduledSmsLogs(
        branchId: string,
        limit: number,
    ): Promise<UpcomingMessageTriggerJobView[]> {
        if (!this.prisma.message_log) {
            return [];
        }
        if (!(await hasTable(this.prisma, "message_log"))) {
            return [];
        }

        const logs = await this.prisma.message_log.findMany({
            where: {
                branchId,
                provider: "aligo_sms",
                status: "pending",
                triggerJobId: null,
                variables: {
                    path: ["triggerType"],
                    equals: "scheduled",
                },
            },
            orderBy: { createdAt: "desc" },
            take: limit,
        });

        return logs.flatMap((log) => {
            const variables = this.toStringRecord(log.variables);
            const scheduledFor = this.parseManualScheduledAt(
                variables["scheduledDate"],
                variables["scheduledTime"],
            );
            if (!scheduledFor) {
                return [];
            }

            const recipientName = log.recipientName?.trim() || "수신자";
            const recipientPhone = log.recipientPhone?.trim() || log.receiver;

            return [{
                id: `log:${log.id}`,
                ruleId: `manual-sms:${log.id}`,
                ruleName: variables["title"]?.trim() || "수동 예약 발송",
                eventType: null,
                offsetType: null,
                offsetDays: 0,
                recipientType: MessageTriggerRecipientType.CLIENT,
                recipientPhone,
                templateKey: MessageTriggerTemplateKey.INFO,
                status: "pending",
                scheduledFor,
                sentAt: null,
                canceledAt: null,
                cancelReason: null,
                clientId: log.clientId,
                employeeScheduleId: null,
                payload: {
                    clientId: log.clientId,
                    clientName: recipientName,
                    memberId: `message-log:${log.id}`,
                    recipientName,
                    recipientPhone,
                    templateVariables: variables,
                    messageBody: log.messageBody,
                },
                createdAt: log.createdAt,
                updatedAt: log.updatedAt,
            }];
        });
    }

    private toStringRecord(value: Prisma.JsonValue): Record<string, string> {
        if (!value || Array.isArray(value) || typeof value !== "object") {
            return {};
        }

        return Object.fromEntries(
            Object.entries(value)
                .filter((entry): entry is [string, string] => typeof entry[1] === "string"),
        );
    }

    private parseManualScheduledAt(
        scheduledDate?: string,
        scheduledTime?: string,
    ): Date | null {
        if (!scheduledDate || !scheduledTime) return null;

        const date = scheduledDate.replace(/\D/g, "");
        const time = scheduledTime.replace(/\D/g, "");
        if (date.length !== 8 || time.length !== 4) return null;

        const parsed = new Date(
            `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}:00+09:00`,
        );
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }

    private async findClientJobsToKeepOnQuietHold(branchId: string, clientId: number, rules: MessageTriggerRuleEntity[]): Promise<MessageTriggerJobEntity[]> {
        if (!rules.length) return [];
        const held = await this.jobRepository.findQuietHeldClientJobs(branchId, clientId, rules.map(({ id }) => id));
        const keep: MessageTriggerJobEntity[] = [];
        for (const job of held) {
            if (job.payload.catchUp) continue;
            try {
                if ((await this.deriveDispatchRecipe(job, false)).kind === "ready") keep.push(job);
            } catch {
                // An unprovable hold leaves this row on the ordinary sync path,
                // without stopping reconciliation of the client's other rules.
            }
        }
        return keep;
    }

    private matchesQuietHeldClientMessage(
        { rule, job }: ClientRuleJobCandidate, heldJobs: MessageTriggerJobEntity[], heldIds: ReadonlySet<string>,
    ): boolean {
        return heldJobs.some((held) => heldIds.has(held.id) && held.ruleId === rule.id && held.recipientType === job.recipientType
            && (held.dedupeKey === job.dedupeKey || rule.offsetType === MessageTriggerOffsetType.IMMEDIATE));
    }

    private addClientCancellationException(
        exceptions: Map<string, MessageTriggerJobCancellationException[]>,
        { ruleId, id, recipientPhone, scheduledFor, payload }: MessageTriggerJobEntity,
    ): void {
        exceptions.set(ruleId, [...(exceptions.get(ruleId) ?? []), { id, recipientPhone, scheduledFor, payload }]);
    }

    private async findUnchangedClientJobsForCancellation(
        branchId: string,
        clientId: number,
        rules: MessageTriggerRuleEntity[],
        client: ClientTriggerSource,
        heldIds: ReadonlySet<string>,
        heldExceptions: ReadonlyMap<string, MessageTriggerJobCancellationException[]>,
    ): Promise<{
        exceptions: Map<string, MessageTriggerJobCancellationException[]>;
        rebuildCandidatesByRule: Map<string, Map<string, string>>;
    }> {
        const candidates = new Map<string, MessageTriggerJobEntity>();
        for (const rule of rules) {
            if (rule.eventType === MessageTriggerEventType.CLIENT_CREATED && !client.createdAt) continue;
            const candidate = this.buildClientJob(rule, client);
            if (candidate) candidates.set(rule.id, candidate);
        }

        const exceptions = new Map(heldExceptions);
        const rebuildCandidatesByRule = new Map<string, Map<string, string>>();
        const existing = await this.jobRepository.findForClientAutomationReview(branchId, clientId, rules.map((rule) => rule.id));
        if (existing.length > 500) return { exceptions, rebuildCandidatesByRule };

        for (const row of existing) {
            const candidate = candidates.get(row.ruleId);
            if (!candidate || row.employeeScheduleId !== null || row.dedupeKey !== candidate.dedupeKey) continue;
            if ((row.status === "pending" || row.status === "processing" || row.status === "needs_setup")
                && row.payload?.taskAutomationReference === undefined) {
                const candidatesForRule = rebuildCandidatesByRule.get(row.ruleId) ?? new Map<string, string>();
                candidatesForRule.set(row.id, row.dedupeKey);
                rebuildCandidatesByRule.set(row.ruleId, candidatesForRule);
            }
            if (heldIds.has(row.id) || row.status !== "pending") continue;

            try {
                if (row.templateKey !== candidate.templateKey
                    || row.recipientType !== candidate.recipientType
                    || row.scheduledFor.getTime() !== candidate.scheduledFor.getTime()
                    || row.recipientPhone !== candidate.recipientPhone
                    || agentBindingHash(agentAutomationSourcePayload(row.payload, row.templateKey))
                        !== agentBindingHash(agentAutomationSourcePayload(candidate.payload, row.templateKey))) continue;
            } catch {
                // A malformed row is not eligible for an exception.
                continue;
            }

            this.addClientCancellationException(exceptions, row);
        }
        return { exceptions, rebuildCandidatesByRule };
    }

    private async cancelPendingJobsForClient(
        branchId: string,
        rules: MessageTriggerRuleEntity[],
        clientId: number,
        reason: string,
        exceptionsByRule?: Map<string, MessageTriggerJobCancellationException[]>,
        tick?: {
            beforeCancel: (rule: MessageTriggerRuleEntity, transaction: Prisma.TransactionClient) => Promise<void>;
            afterCancel: (rule: MessageTriggerRuleEntity, canceledJobIds: string[], transaction?: Prisma.TransactionClient) => Promise<void>;
        },
        heldIds?: ReadonlySet<string>,
    ): Promise<string[]> {
        const canceledJobIds: string[] = [];
        for (const rule of rules) {
            const exceptUnchangedJobs = exceptionsByRule?.get(rule.id);
            const reportCanceledJobIds = exceptUnchangedJobs?.some(({ id }) => heldIds?.has(id));
            const cancel = async (...transaction: [transaction?: Prisma.TransactionClient]) => {
                if (tick && transaction[0]) await tick.beforeCancel(rule, transaction[0]);
                const canceled = await this.jobRepository.cancelPendingForRuleGeneration(
                    branchId,
                    rule.id,
                    rule.updatedAt,
                    false,
                    reason,
                    { clientId, ...(rule.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE
                        ? { preserveReceiptRecoveryChild: true } : {}), needsSetup: rule.offsetType !== MessageTriggerOffsetType.IMMEDIATE
                        && rule.eventType !== MessageTriggerEventType.EMPLOYEE_ASSIGNED ? "within_window" : undefined,
                    ...(exceptUnchangedJobs?.length ? { exceptUnchangedJobs } : {}),
                    ...(reportCanceledJobIds ? { reportCanceledJobIds } : {}) },
                    ...transaction,
                );
                const ids = Array.isArray(canceled) ? canceled : [];
                await tick?.afterCancel(rule, ids, transaction[0]);
                return ids;
            };
            // The tick takes the branch lock before the rule and job locks used by cancellation.
            const ids = tick && this.messageAutomationBranchLockService
                ? await this.messageAutomationBranchLockService.runExclusive(branchId, (transaction) => cancel(transaction))
                : await cancel();
            canceledJobIds.push(...ids);
        }
        return canceledJobIds;
    }

    private async cancelPendingJobsForEmployeeSchedule(
        branchId: string,
        rules: MessageTriggerRuleEntity[],
        employeeScheduleId: number,
        reason: string,
    ): Promise<boolean> {
        let succeeded = true;
        for (const rule of rules) {
            const canceled = await this.jobRepository.cancelPendingForRuleGeneration(
                branchId,
                rule.id,
                rule.updatedAt,
                false,
                reason,
                { employeeScheduleId, needsSetup: "all" },
            );
            if (canceled === null) succeeded = false;
        }
        return succeeded;
    }

    private async dispatchClaimedJob(
        job: MessageDispatchSelectedJob,
        sentIds: ReadonlySet<string>,
        approvedBranchIds: ReadonlySet<string>,
        options: DispatchClaimedJobOptions = {},
    ): Promise<boolean> {
        const processed = await this.attemptDispatchClaimedJob(job, sentIds, approvedBranchIds, options);
        const sourceHash = job.payload.recordLinkGroup?.sourceHash;
        if (this.recordLinkGroups && job.branchId && job.employeeScheduleId !== null && sourceHash
            && job.status === "canceled" && job.cancelReason === RECORD_LINK_GROUP_CHANGED && isAutomaticRecordLinkGroup(job)) {
            try {
                // Recompute under fresh household locks after the cancellation transaction commits.
                await this.recordLinkGroups.schedule(job.branchId, job.employeeScheduleId, { supersededSourceHash: sourceHash });
            } catch (error) {
                if (!(error instanceof NotFoundException)) this.logger.warn(`Could not refresh the record link group for job ${job.id}`);
            }
        }
        return processed;
    }

    /** Send-time read of the hold facts; the same pure function the builder uses decides. */
    private async isServiceEndNoticeHeldForRecord(db: Prisma.TransactionClient, transaction: Prisma.TransactionClient | undefined,
        branchId: string, clientId: number, ruleId: string): Promise<boolean> {
        const client = await db.client.findFirst({ where: { id: clientId, branchId, deletedAt: null },
            select: { serviceStatus: true, endDate: true, bookingConfirmedAt: true } });
        if (!client) return false;
        const state = (await loadClientRecordCompletion(db, branchId, [clientId])).get(clientId) ?? "none";
        if (!isServiceEndNoticeHeldForRecord({ serviceRecordIncomplete: state === "incomplete" && client.bookingConfirmedAt !== null,
            serviceRecordCompletedForDispatchAt: state === "latched" ? true : undefined,
            serviceStatus: client.serviceStatus, endDate: client.endDate })) return false;
        // The builder never holds a before-end rule (completion could not rebuild it); the job must not be held either.
        const rule = await this.ruleRepository.findByIdIncludingGlobal(branchId, ruleId, transaction);
        return !(rule && isBeforeServiceEndReminder(rule));
    }

    private async attemptDispatchClaimedJob(
        job: MessageDispatchSelectedJob,
        sentIds: ReadonlySet<string>,
        approvedBranchIds: ReadonlySet<string>,
        options: DispatchClaimedJobOptions = {},
    ): Promise<boolean> {
        const resend = options.resendFromNeedsSetup === true;
        const automaticJob = this.isAutomaticMessageJob(job);
        const automaticReceipt = automaticJob && this.receiptRetrySettings && this.smsDelivery && !!job.branchId
            && job.clientId !== null && job.employeeScheduleId === null && !isReservedAutomationJob(job)
            && job.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE
            && job.recipientType === MessageTriggerRecipientType.CLIENT
            && typeof job.payload.receiptEformsignDocId !== "number"
            && !isManualMessageTriggerRule({ id: job.ruleId, templateKey: job.templateKey });
        const receiptChild = job.dedupeKey.startsWith(RECEIPT_RECOVERY_PREFIX);
        if (receiptChild && (!automaticReceipt || resend)) return false;
        // An automatic end notice may wait for the service record; a recovery child, a manual,
        // task or reserved job never does (its client rule is not rebuilt at completion).
        const holdableEndNotice = automaticJob && !receiptChild && !!job.branchId && job.clientId !== null
            && job.employeeScheduleId === null && job.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE
            && job.recipientType === MessageTriggerRecipientType.CLIENT && !job.payload.taskAutomationReference
            && !isReservedAutomationJob(job);
        let heldForRecordCanceled = false;
        let observedReceiptRule: ObservedReceiptRule | null = null;
        const automaticRecordLink = automaticJob && job.ruleId === SERVICE_RECORD_LINK_RULE_ID;
        const usesRecordLinkFence = automaticRecordLink && !!this.jobRepository.fenceServiceRecordLinkAttempt;
        let recordLinkCanceled: string | null = null;
        if (
            automaticJob
            && (!this.messageAutomationActivationService || !this.messageAutomationBranchLockService || !job.branchId)
        ) {
            throw new ServiceUnavailableException("Message automation activation is not configured");
        }
        // Admin 즉시 발송 is the only send that bypasses the safeguard. Rule jobs,
        // retries, AI-agent SMS and an admin resend of a '추가 정보 필요' job never
        // do: a resent job was automatic, and a blocked resend stays needs_setup.
        const skipSafeguard = !this.smsAutomationSafeguard
            || this.smsAutomationSafeguard.isAdminDirectSend(job);
        let safeguardBlock: Extract<SmsAutomationSafeguardDecision, { allowed: false }> | null = null;
        // Assigned only after a validated policy read inside the claim lock.
        let processingDeadlineAt!: Date;
        let pastExpiryHours!: number;
        const claim = async (transaction?: Prisma.TransactionClient): Promise<string | null> => {
            if (isRecordLinkGroup(job) && !sentIds.has(job.id)
                && (!job.branchId || !transaction)) return null;
            // The end notice waits for the service record. This runs before every receipt fence so a held job
            // is cancelled with the reversible reason and never gets `first_blocked_at` or a recovery state.
            if (holdableEndNotice && !sentIds.has(job.id) && (resend || transaction)
                && await this.isServiceEndNoticeHeldForRecord(transaction ?? this.prisma, transaction, job.branchId!, job.clientId!, job.ruleId)) {
                this.logger.log(`End notice job ${job.id} (branch ${job.branchId}, client ${job.clientId}) is held until the service record is complete`);
                // A refused resend leaves the row needs_setup untouched; staff get the existing 409.
                if (resend) return null;
                const canceled = await transaction!.message_trigger_job.updateMany({
                    where: { id: job.id, branchId: job.branchId!, clientId: job.clientId!, status: "pending", canceledByUser: false },
                    data: { status: "canceled", canceledAt: new Date(), cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON,
                        claimToken: null, nextAttemptAt: null },
                });
                heldForRecordCanceled = canceled.count === 1;
                return null;
            }
            if (automaticReceipt && transaction && !resend && !sentIds.has(job.id)) {
                if (receiptChild) {
                    const fence = await this.fenceReceiptChild(transaction, job, "pending", undefined, true);
                    if (fence !== "allow") return null;
                    const current = await this.jobRepository.findByIdInBranch(job.branchId!, job.id, transaction);
                    if (!current || agentAutomationConcreteJobDigest(current) !== agentAutomationConcreteJobDigest(job)) return null;
                } else if (!await hasApprovedReceiptSender(transaction, job.branchId!)) {
                    await this.jobRepository.cancelDueReceiptJobsForDeniedSender?.(job.branchId!, new Date(), transaction, job.id);
                    return null;
                } else if (!await this.jobRepository.fenceOrdinaryReceiptPending?.(transaction, job, new Date())) {
                    return null;
                }
            }
            if (typeof this.jobRepository.readQuietHold === "function" && job.branchId) {
                const current = transaction
                    ? await transaction.message_trigger_job.findFirst({ where: { id: job.id, branchId: job.branchId, status: "pending" } })
                    : null;
                const hold = await this.jobRepository.readQuietHold(job, transaction);
                if (hold || job.templateKey === MANUAL_SMS_TEMPLATE_KEY) {
                    if (!current || Math.max(current.scheduledFor.getTime(), current.nextAttemptAt?.getTime() ?? 0) > Date.now()) return null;
                    job.quietHold = hold ?? undefined;
                }
            }
            if (usesRecordLinkFence && transaction && !resend && !sentIds.has(job.id)) {
                const fence = await this.jobRepository.fenceServiceRecordLinkAttempt!(transaction, job, new Date(), "pending");
                if (fence.kind === "stale") recordLinkCanceled = fence.reason;
                if (fence.kind !== "allow") return null;
            }
            if (!skipSafeguard) {
                const decision = await this.smsAutomationSafeguard!.check(job, transaction);
                if (!decision.allowed) {
                    // A refused resend leaves the row '추가 정보 필요' (the caller
                    // answers 409). An ordinary job held only by the branch switch
                    // stays pending (normalizeBranchOff owns it). Every other block
                    // cancels the job so it cannot starve the due-job window.
                    if (resend) {
                        this.smsAutomationSafeguard!.warnBlocked(`resend of trigger job ${job.id}`, decision);
                        return null;
                    }
                    if (automaticJob && decision.level === "branch") return null;
                    if (await this.cancelPendingForSafeguard(job.id, decision, transaction)) {
                        safeguardBlock = decision;
                    }
                    return null;
                }
            }
            if (automaticJob && job.branchId) {
                if (!(await this.messageAutomationActivationService!.getTriggerDispatchEnabled(job.branchId, transaction))) {
                    return null;
                }
            }
            const timingPolicy = await this.getDispatchTimingPolicy(job.branchId, transaction);
            pastExpiryHours = timingPolicy.pastExpiryHours;
            processingDeadlineAt = new Date(Date.now() + timingPolicy.processingReclaimMinutes * 60_000);
            if (resend) {
                return transaction
                    ? this.jobRepository.claimNeedsSetupWithRuleFence(job.id, job.branchId, transaction, processingDeadlineAt)
                    : this.jobRepository.claimNeedsSetupWithRuleFence(job.id, job.branchId, undefined, processingDeadlineAt);
            }
            return transaction
                ? this.jobRepository.claimPendingWithRuleFence(job.id, job.branchId, transaction, processingDeadlineAt)
                : this.jobRepository.claimPendingWithRuleFence(job.id, job.branchId, undefined, processingDeadlineAt);
        };
        if (job.templateKey === MANUAL_SMS_TEMPLATE_KEY && !this.messageAutomationBranchLockService) {
            throw new ServiceUnavailableException("Manual queue branch lock is unavailable");
        }
        // Manual-owned agent/link/end jobs can also carry quiet holds. Read
        // their current due time and claim under the same branch transaction
        // as automatic jobs and policy reconciliation. Existing manual
        // needs_setup resends keep their separate, non-pending claim path.
        const claimed = (automaticJob || isRecordLinkGroup(job) || job.templateKey === MANUAL_SMS_TEMPLATE_KEY || !resend)
            && job.branchId && this.messageAutomationBranchLockService
            ? await this.messageAutomationBranchLockService.runExclusive(job.branchId, (transaction) => claim(transaction))
            : await claim();
        if (!claimed) {
            if (heldForRecordCanceled) {
                job.cancel(CLIENT_DATE_AUTOMATION_CHANGED_REASON);
                return true;
            }
            if (recordLinkCanceled) {
                job.cancel(recordLinkCanceled);
                return true;
            }
            if (safeguardBlock) {
                const block: Extract<SmsAutomationSafeguardDecision, { allowed: false }> = safeguardBlock;
                job.cancel(smsAutomationSafeguardReason(block.level));
                this.smsAutomationSafeguard!.warnBlocked(`trigger job ${job.id}`, block);
                return true;
            }
            return false;
        }

        // The SQL claim returns the immutable attempt token. A claim without
        // one is not safe to deliver: the pre-provider fence fails closed.
        const claimToken = claimed;
        if (typeof this.jobRepository.readQuietHold === "function") {
            job.quietHold = await this.jobRepository.readQuietHold(job) ?? undefined;
        }
        job.claimToken = claimToken;
        job.processingDeadlineAt = processingDeadlineAt;
        // The resend claim keeps the setup reason on the in-flight row: a
        // non-null `cancel_reason` on a `processing` row is the durable mark
        // that the stale-processing reclaim reads to return it to
        // `needs_setup`. The ordinary claim clears it (repository), so keep the
        // in-memory entity aligned. Whatever the attempt ends as sets its own
        // reason; `markSent` clears it.
        if (!resend) job.cancelReason = null;

        if (sentIds.has(job.id)) {
            job.markSent();
            await this.persistTriggerJobStatus(job, "persist sent trigger job reconciliation");
            return true;
        }

        if (!isManualMessageTriggerJob(job) && await this.cancelTerminatedClientServiceDateJob(job)) return true;

        // A caregiver reminder whose assignment is gone says so in its own words. The authority gate refuses the same
        // schedule states below, but with the consent reason; this check only decides the recorded reason.
        if (isServiceRecordReminderRuleId(job.ruleId)) {
            const schedule = job.employeeScheduleId && job.branchId && job.clientId !== null
                ? await this.prisma.employee_schedule.findFirst({
                    where: { id: job.employeeScheduleId, clientId: job.clientId, branchId: job.branchId },
                    select: { replaced: true, terminatedAt: true },
                })
                : null;
            if (!schedule || schedule.replaced || schedule.terminatedAt) {
                job.cancel(`메시지 발송 건너뜀: ${SERVICE_RECORD_REMINDER_SKIP_REASONS.ASSIGNMENT_CHANGED}`);
                await this.persistTriggerJobStatus(job, "persist ended service record reminder job");
                return true;
            }
        }

        let linkClient: { serviceStatus: string | null; startDate: Date | null; endDate: Date | null; bookingConfirmedAt: Date | null } | null = null;
        if (automaticRecordLink && !usesRecordLinkFence) {
            // 늦게 등록한 링크 문자는 명목 예약 시각을 유지하고 종료일까지 발송한다.
            const schedule = job.employeeScheduleId && job.branchId
                ? await this.prisma.employee_schedule.findFirst({
                    where: { id: job.employeeScheduleId, branchId: job.branchId },
                    select: {
                        endDate: true, replaced: true, terminatedAt: true,
                        client: { select: { serviceStatus: true, startDate: true, endDate: true, bookingConfirmedAt: true } },
                    },
                })
                : null;
            if (!schedule || schedule.replaced || schedule.terminatedAt) {
                job.cancel("Service record link schedule ended or replaced");
                await this.persistTriggerJobStatus(job, "persist ended service record link job");
                return true;
            }
            const now = new Date();
            const status = schedule.client && job.branchId && job.clientId !== null
                ? await loadClientServiceStatus(this.prisma, job.branchId, job.clientId, schedule.client, now)
                : null;
            if (status === "completed" || status === "terminated" || getServiceRecordServiceEndedAt(schedule.endDate) <= now
                || (schedule.client?.endDate && getServiceRecordServiceEndedAt(schedule.client.endDate) <= now)) {
                job.cancel(SERVICE_RECORD_LINK_ENDED_REASON);
                await this.persistTriggerJobStatus(job, "persist ended service record link job");
                return true;
            }
            linkClient = schedule.client;
        } else if (!automaticRecordLink && !receiptChild && !resend && isSelectedMessageJobExpired(job, pastExpiryHours, new Date(Date.now()), job.quietHold?.releaseAt)) {
            const reason = job.quietHold ? "expired_after_quiet" : expiredPendingJobCancelReason(pastExpiryHours);
            if (!job.quietHold && job.templateKey === MANUAL_SMS_TEMPLATE_KEY) {
                await this.cancelExpiredManualJob(job, reason);
                return true;
            }
            if (job.quietHold) {
                if (!this.messageAutomationBranchLockService || !job.branchId) throw new ServiceUnavailableException("Quiet expiry lock is unavailable");
                await this.messageAutomationBranchLockService.runExclusive(job.branchId, async transaction => {
                    const current = await this.jobRepository.findByIdInBranch(job.branchId!, job.id, transaction);
                    if (!current || current.status !== "processing" || current.claimToken !== claimToken
                        || agentAutomationConcreteJobDigest(current) !== agentAutomationConcreteJobDigest(job)) throw new AgentAutomationDispatchUncertainError();
                    const log = await transaction.message_log.findFirst({ where: { branchId: job.branchId, triggerJobId: job.id,
                        provider: "aligo_sms", providerAcceptanceState: "prepared", providerCallStartedAt: null,
                        variables: { path: ["quietHoursDisposition"], equals: "DEFER" } } });
                    if (!log || !log.providerAcceptanceKey || !log.providerAcceptanceFingerprint) throw new AgentAutomationDispatchUncertainError();
                    await this.jobRepository.transitionQuietHold(current, log.id, log.providerAcceptanceKey, log.providerAcceptanceFingerprint,
                        { action: "CANCEL", reevaluateAt: null }, job.quietHold!.policyRevision, transaction, "expired_after_quiet");
                });
                job.claimToken = null; job.processingDeadlineAt = null;
            }
            job.cancel(reason);
            await this.persistTriggerJobStatus(job, "persist expired trigger job");
            return true;
        }

        if (!usesRecordLinkFence && job.templateKey === MessageTriggerTemplateKey.SERVICE_RECORD_LINK) {
            if (!automaticRecordLink && job.employeeScheduleId) {
                const schedule = await this.prisma.employee_schedule.findFirst({
                    where: { id: job.employeeScheduleId, branchId: job.branchId },
                    select: { client: { select: { serviceStatus: true, startDate: true, endDate: true, bookingConfirmedAt: true } } },
                });
                linkClient = schedule?.client ?? null;
            }
            if (
                linkClient
                && getEffectiveClientServiceStatus(linkClient.serviceStatus, linkClient.startDate, linkClient.endDate, linkClient.bookingConfirmedAt) === "pre_booking"
            ) {
                job.cancel(SERVICE_RECORD_LINK_PRE_BOOKING_REASON);
                await this.persistTriggerJobStatus(job, "persist pre-booking service record link job");
                return true;
            }
        }

        if (!usesRecordLinkFence && (!job.branchId || !approvedBranchIds.has(job.branchId))) {
            job.cancel(MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON);
            await this.persistTriggerJobStatus(job, "persist sender approval canceled trigger job");
            return true;
        }

        // Only ordinary automatic rule jobs are subject to the routine's 대상
        // 고객 상태. Manual-owned jobs (agent-approved retries and scheduled
        // sends, manual service-record-link / service-end-notice sends) are a
        // human decision and never read the rule for this gate.
        if (this.isAutomaticMessageJob(job) && await this.cancelJobOutsideRuleTargetClientStatus(job)) {
            return true;
        }

        if (await this.postponeCatchUpJobUntilPredecessorCompletes(job, resend)) {
            return true;
        }

        job.markProcessing(claimToken);
        // A caregiver reminder has no recipe to rebuild from: its send-time recheck (the payload enricher)
        // is what decides whether it still goes out.
        if (resend && automaticJob && job.ruleId !== SERVICE_RECORD_LINK_RULE_ID
            && job.ruleId !== SERVICE_RECORD_REMINDER_RULE_ID && job.ruleId !== SERVICE_RECORD_MISSED_DATES_RULE_ID
            && !job.payload.agentAutomationSeal) {
            if (!(await this.rebuildClaimedJobFromRecipe(job, true))) return true;
        }
        // Receipt recovery has its own recipe identity and refreshes under its
        // parent/child fence before claim, preparation and provider admission.
        if (!resend && automaticJob && !receiptChild && !automaticRecordLink
            && !job.payload.agentAutomationSeal && !(await this.refreshClaimedClientRecipient(job))) return true;
        // Keep narrow legacy test doubles and third-party in-process callers
        // on the established one-step path until they provide the new
        // preparation seam. The production MessageTriggerDeliveryService
        // always exposes both methods, so real dispatches use the frozen
        // snapshot boundary below.
        const supportsPreparedDelivery = typeof (this.deliveryService as unknown as {
            prepareJob?: unknown;
            sendPreparedJob?: unknown;
        }).prepareJob === "function"
            && typeof (this.deliveryService as unknown as {
                sendPreparedJob?: unknown;
            }).sendPreparedJob === "function";
        if (!supportsPreparedDelivery) {
            const authorization = await this.authorizeClaimedJobForDispatch(job, undefined, skipSafeguard, resend);
            if (authorization.kind === "lost") {
                return true;
            }
            if (authorization.kind === "stale" && authorization.returnedToNeedsSetup) {
                job.markNeedsSetup(job.cancelReason ?? authorization.reason);
                return false;
            }
            if (authorization.kind === "stale") {
                job.cancel(authorization.reason);
                await this.persistTriggerJobStatus(job, "persist stale trigger job");
                return true;
            }
            job.markDispatchAuthorized();
            if (await this.deliverClaimedJob(job, undefined, resend) === "preserve-stored") return true;
            await this.persistTriggerJobStatus(job, "persist dispatched trigger job");
            return true;
        }

        // Receipt preparation can render, upload, and mint a token. Revalidate
        // the persisted service-record source while the claim is still
        // reversible, then release the common locks before opening that
        // preparation boundary. The post-preparation authorization below is
        // still required because a confirm may win while preparation runs.
        const preparationFence = await this.authorizeClaimedJobBeforePreparation(job, automaticReceipt ? async tx => {
            if (receiptChild) {
                const checked = await this.fenceReceiptChild(tx, job, "processing", undefined, true);
                if (checked !== "allow") return { kind: "lost" };
            } else {
                if (!await hasApprovedReceiptSender(tx, job.branchId!)) return { kind: "stale", reason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON };
                const rule = await this.lockReceiptRule(tx, job.branchId!, job.ruleId);
                if (rule) {
                    observedReceiptRule = { event: rule.eventType, slot: receiptRuleSlot(rule),
                        epoch: await this.receiptRetrySettings!.readMemberEpoch(job.branchId!, job.ruleId, "live_unsigned_contract", tx) };
                }
            }
            return { kind: "allow" };
        } : undefined);
        if (preparationFence.kind === "lost") {
            return true;
        }
        if (preparationFence.kind === "stale") {
            job.cancel(preparationFence.reason);
            await this.persistTriggerJobStatus(job, "persist stale trigger job before preparation");
            return true;
        }

        const preparation = await this.prepareClaimedJob(job, resend);
        if (!preparation) {
            // Preparation either canceled the job with a policy skip reason or
            // recorded a failed/deferred state. In both cases the irreversible
            // dispatching marker must remain untouched.
            if (job.status === "processing") {
                job.markFailed("Provider disabled or delivery failed");
                try {
                    captureBackendError(new Error("Message delivery provider disabled failed"), {
                        handled: true,
                        operation: "message-delivery:provider-disabled",
                    });
                } catch {
                    // Reporting must not interrupt background processing.
                }
                await this.persistTriggerJobStatus(job, "persist unsupported trigger delivery");
            } else if (job.status === "canceled" || job.status === "needs_setup") {
                // Delivery policy skips can cancel in memory without writing
                // the job. Persist through the claim-token fence so the row
                // cannot remain processing or overwrite a newer claim.
                const proof = automaticReceipt && !resend ? this.smsDelivery!.receiptRefusal(job) : undefined;
                if (proof === undefined) await this.persistTriggerJobStatus(job, "persist canceled trigger preparation");
                else if (receiptChild) await this.settleRefusedReceiptChild(job, proof);
                else await this.captureReceiptCancellation(job, proof, observedReceiptRule);
            }
            return true;
        }
        if (!(await this.persistPreparedDelivery(job))) {
            return true;
        }

        const authorization = await this.authorizeClaimedJobForDispatch(job, preparation, skipSafeguard, resend);
        if (authorization.kind === "lost") {
            return true;
        }
        if (authorization.kind === "stale" && authorization.returnedToNeedsSetup) {
            job.markNeedsSetup(job.cancelReason ?? authorization.reason);
            return false;
        }
        if (authorization.kind === "stale") {
            // The authorization transaction already invalidated this claim
            // when the source snapshot was stale. Keep the in-memory entity
            // aligned so the token-CAS write below is a harmless no-op if a
            // concurrent cancellation won the race first.
            job.cancel(authorization.reason);
            await this.persistTriggerJobStatus(job, "persist stale trigger job");
            return true;
        }

        // The transaction has committed the irreversible dispatching state.
        // Provider delivery and its message_log writes must happen outside the
        // claim transaction so the FK insert cannot wait on a held row lock.
        job.markDispatchAuthorized();
        if (automaticReceipt) {
            this.smsDelivery!.setReceiptProviderFence(job, tx => receiptChild
                ? this.fenceReceiptChild(tx, job, "dispatching", job)
                : this.fenceOrdinaryReceiptProvider(tx, job, resend ? null : observedReceiptRule));
        }
        if (await this.deliverClaimedJob(job, preparation, resend) === "preserve-stored"
            || ((automaticReceipt || isRecordLinkGroup(job)) && !job.claimToken)) return true;
        await this.persistTriggerJobStatus(job, "persist dispatched trigger job");
        return true;
    }

    private smsProviderLogWhere(branchId: string, triggerJobId: string | { in: string[] }): Prisma.message_logWhereInput {
        return { branchId, triggerJobId, provider: "aligo_sms" };
    }

    private claimedClientPhoneChangeCancelReason(templateKey: MessageTriggerJobEntity["templateKey"]): string {
        // Older receipt workers recognize this reason for same-slot rematerialization.
        return templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE
            ? CLIENT_DATA_CHANGED_CANCEL_REASON
            : CLIENT_RECIPIENT_PHONE_CHANGED_REASON;
    }

    private async refreshClaimedClientRecipient(job: MessageTriggerJobEntity): Promise<boolean> {
        const { branchId, clientId } = job;
        if (!branchId || clientId === null || job.recipientType !== MessageTriggerRecipientType.CLIENT
            || job.employeeScheduleId !== null || isCaregiverTriggerTemplate(job.templateKey)) return true;

        const client = await this.prisma.client.findFirst({
            where: { id: clientId, branchId, deletedAt: null },
            select: { phone: true },
        });
        if (!client) return true;

        const receiver = job.payload.recipientPhone?.trim() || job.recipientPhone;
        const storedPhone = normalizePhone(receiver);
        const currentPhone = normalizePhone(client.phone);
        const samePhone = storedPhone === currentPhone
            && (currentPhone !== null || (receiver?.trim() ?? "") === (client.phone?.trim() ?? ""));

        const cancelExistingPreparation = async () => {
            job.cancel(this.claimedClientPhoneChangeCancelReason(job.templateKey));
            await this.persistTriggerJobStatus(job, "persist phone change with an existing preparation");
            return false;
        };
        if (job.quietHold) {
            const rebuilt = await this.deriveDispatchRecipe(job, false);
            if (rebuilt.kind !== "ready") return samePhone ? true : cancelExistingPreparation();
            if (samePhone && agentBindingHash(agentAutomationSourcePayload(job.payload, job.templateKey))
                === agentBindingHash(agentAutomationSourcePayload(rebuilt.payload, job.templateKey))) return true;

            // A task reference can grandfather the old recipient/content, not the rebuilt
            // effect. Leave the original draft for the existing mismatch handling.
            if (job.payload.taskAutomationReference) return samePhone ? true : cancelExistingPreparation();
            return this.rebindClaimedQuietRecipient(job, rebuilt, cancelExistingPreparation);
        }

        if (samePhone) return true;
        // An earlier preparation can exist without a quiet hold. Its
        // per-job acceptance key still binds the original receiver.
        const providerLog = await this.prisma.message_log.findFirst({
            where: this.smsProviderLogWhere(branchId, job.id),
            select: { id: true },
        });
        if (providerLog) return cancelExistingPreparation();
        return this.rebuildClaimedJobFromRecipe(job, false);
    }

    private async rebindClaimedQuietRecipient(
        job: MessageTriggerJobEntity,
        rebuilt: Pick<MessageTriggerJobEntity, "payload" | "recipientPhone">,
        cancelExistingPreparation: () => Promise<boolean>,
    ): Promise<boolean> {
        const hold = job.quietHold!;
        if (hold.originalScheduledFor.getTime() !== job.scheduledFor.getTime()) return cancelExistingPreparation();
        const delivery = this.smsDelivery;
        if (!delivery) throw new ServiceUnavailableException("SMS quiet draft rebind is not configured");

        const rebound = Object.assign(Object.create(MessageTriggerJobEntity.prototype) as MessageTriggerJobEntity, job);
        if (job.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE) {
            const key = SERVICE_END_NOTICE_RECEIPT_URL_TEMPLATE_VARIABLE;
            const receiptUrl = job.payload.templateVariables[key];
            // Preserve the deterministic link, not the old provider snapshot. Fresh
            // preparation reissues the link and supplies the receipt generation proof.
            rebuilt = { ...rebuilt, payload: { ...rebuilt.payload,
                ...(job.payload.buttonUrl !== undefined ? { buttonUrl: job.payload.buttonUrl } : {}),
                templateVariables: { ...rebuilt.payload.templateVariables, ...(receiptUrl !== undefined ? { [key]: receiptUrl } : {}) },
            } };
        }
        const lost = new Error("Lost claimed quiet draft rebind");
        const protectedDraft = new Error("Quiet draft is not safe to rebind");
        try {
            await this.prisma.$transaction(async transaction => {
                const current = await this.jobRepository.lockClaimedQuietJob(job, transaction);
                if (!current || !job.processingDeadlineAt || job.processingDeadlineAt.getTime() <= Date.now()) throw lost;
                if (current.scheduledFor.getTime() !== job.scheduledFor.getTime()
                    || !current.nextAttemptAt || current.nextAttemptAt < hold.releaseAt) throw protectedDraft;
                const rebind = await delivery.refreshClaimedQuietAttempt(job, current.payload, transaction, async () =>
                    await this.applyClaimedJobRecipe(rebound, rebuilt, false, transaction) ? rebound : null);
                // A draft CAS miss follows the job write. Returning normally there would commit half the pair.
                if (rebind === "lost") throw lost;
                if (rebind === "protected") throw protectedDraft;
            });
        } catch (error) {
            if (error === protectedDraft) return cancelExistingPreparation();
            if (error === lost) return false;
            if (error instanceof MissingSmsTemplateVariablesError) {
                job.markNeedsSetup(`필수 정보 누락 (${error.variableKeys.join(", ")})`);
            } else if (error instanceof BranchSystemTemplateSnapshotError) {
                job.markNeedsSetup("템플릿을 찾을 수 없습니다");
            } else if (error instanceof SmsTriggerDeliverySkipError) {
                job.cancel(`메시지 발송 건너뜀: ${error.message}`);
            } else if (error instanceof TriggerJobDeferredError) {
                await this.deferOrReturnToNeedsSetup(job, error, false);
            } else {
                throw error;
            }
            await this.persistTriggerJobStatus(job, "persist quiet draft rebind preparation outcome");
            return false;
        }
        job.payload = rebound.payload;
        job.recipientPhone = rebound.recipientPhone;
        return true;
    }

    private async deriveDispatchRecipe(
        job: Pick<MessageTriggerJobEntity, "id" | "branchId" | "ruleId" | "clientId" | "employeeScheduleId"
            | "templateKey" | "recipientType" | "dedupeKey" | "scheduledFor" | "payload" | "createdAt">,
        resend: boolean,
    ): Promise<
        | { kind: "ready"; payload: MessageTriggerJobEntity["payload"]; recipientPhone: string | null }
        | { kind: "needs-setup"; reason: string | undefined }
        | { kind: "target-changed" | "newer-sibling" }
    > {
        const rule = job.branchId
            ? await this.ruleRepository.findByIdIncludingGlobal(job.branchId, job.ruleId)
            : null;
        const now = new Date(job.payload.catchUp?.originalScheduledFor ?? job.scheduledFor);
        const caregiver = isCaregiverTriggerTemplate(job.templateKey);
        let recipe: ReturnType<typeof buildClientMessageRecipe> = null;
        if (rule && job.branchId && job.clientId !== null) {
            if (caregiver) {
                if (this.caregiverRecipients && rule.groupId && rule.templateKey === job.templateKey
                    && rule.recipientType === job.recipientType && job.employeeScheduleId !== null) {
                    const rules = (await this.ruleRepository.findGroupRules(job.branchId, rule.groupId))
                        .filter((entry) => entry.isActive && entry.branchId === job.branchId && isCaregiverTriggerTemplate(entry.templateKey));
                    const set = await this.caregiverRecipients.resolve(job.branchId, job.clientId, rules, undefined,
                        { employeeScheduleId: job.employeeScheduleId, now });
                    const row = set.recipients.find((entry) => entry.ruleId === job.ruleId
                        && entry.employeeScheduleId === job.employeeScheduleId && entry.recipientType === job.recipientType);
                    if (!set.complete || row?.outcome === "needs_setup") {
                        return { kind: "needs-setup", reason: row?.reason ?? undefined };
                    }
                    if (row?.outcome === "ready") recipe = row.recipe ?? null;
                }
            } else if (job.employeeScheduleId === null) {
                const client = await this.readClientAutomationSource(job.branchId, job.clientId);
                if (client) recipe = buildClientMessageRecipe(rule, client, now, { manual: isManualMessageTriggerJob(job) });
            } else {
                const schedule = (await this.readClientAutomationSchedules(job.branchId, job.clientId))
                    .find((source) => source.id === job.employeeScheduleId);
                if (schedule) recipe = buildEmployeeAssignmentMessageRecipe(rule, schedule, now);
            }
        }
        const identityMatches = recipe && (caregiver
            ? recipe.dedupeKey === job.dedupeKey && recipe.scheduledFor.getTime() === now.getTime()
                && job.payload.caregiverSourceSnapshot?.version === 1
                && recipe.payload.caregiverSourceSnapshot?.schedule.incarnationId === job.payload.caregiverSourceSnapshot.schedule.incarnationId
            : (job.payload.catchUp
                ? recipe.scheduledFor.toISOString() === job.payload.catchUp.originalScheduledFor
                : recipe.dedupeKey === job.dedupeKey && (job.employeeScheduleId !== null
                    || recipe.scheduledFor.getTime() === job.scheduledFor.getTime())));
        if (!recipe || !identityMatches || (!resend && !recipe.recipientPhone?.trim())) return { kind: "target-changed" };
        if (job.employeeScheduleId === null && job.branchId && job.clientId !== null
            && await this.jobRepository.hasNewerClientRuleSibling({
                branchId: job.branchId,
                clientId: job.clientId,
                ruleId: job.ruleId,
                recipientType: job.recipientType,
                excludeJobId: job.id,
                createdAfter: job.createdAt,
            })) return { kind: "newer-sibling" };

        return {
            kind: "ready",
            recipientPhone: recipe.recipientPhone ?? null,
            payload: {
                ...recipe.payload,
                ...(job.payload.catchUp ? { catchUp: job.payload.catchUp } : {}),
                ...(job.payload.taskAutomationReference ? { taskAutomationReference: job.payload.taskAutomationReference } : {}),
            },
        };
    }

    private async rebuildClaimedJobFromRecipe(job: MessageTriggerJobEntity, resend: boolean): Promise<boolean> {
        const rebuilt = await this.deriveDispatchRecipe(job, resend);
        if (rebuilt.kind === "ready") return this.applyClaimedJobRecipe(job, rebuilt, resend);
        if (rebuilt.kind === "needs-setup") {
            job.markNeedsSetup(rebuilt.reason ?? job.cancelReason!);
            await this.persistTriggerJobStatus(job, "persist unresolved caregiver resend");
            return false;
        }
        const newerSibling = rebuilt.kind === "newer-sibling";
        job.cancel(resend
            ? (newerSibling ? RESEND_NEWER_SIBLING_REASON : RESEND_TARGET_CHANGED_REASON)
            : this.claimedClientPhoneChangeCancelReason(job.templateKey));
        await this.persistTriggerJobStatus(job, newerSibling
            ? (resend ? "persist newer resend sibling" : "persist newer client rule sibling")
            : (resend ? "persist changed resend target" : "persist changed client recipient"));
        return false;
    }

    private async applyClaimedJobRecipe(
        job: MessageTriggerJobEntity,
        rebuilt: Pick<MessageTriggerJobEntity, "payload" | "recipientPhone">,
        resend: boolean,
        transaction?: Prisma.TransactionClient,
    ): Promise<boolean> {
        job.payload = rebuilt.payload;
        job.recipientPhone = rebuilt.recipientPhone;
        // The gate binds the stored digest, so persist before either delivery path.
        if (transaction) return this.jobRepository.updateClaimedRecipe(job, transaction);
        if (!resend) {
            const stored = await this.jobRepository.update(job);
            return stored.status === "processing" && stored.claimToken === job.claimToken
                && stored.processingDeadlineAt?.getTime() === job.processingDeadlineAt?.getTime();
        }
        // Preserve processing + cancelReason as the durable resend recovery mark.
        const setupReason = job.cancelReason;
        try {
            await this.jobRepository.update(job);
        } catch {
            // needs_setup carries its existing reason through the resend claim.
            job.markNeedsSetup(setupReason!);
            await this.persistTriggerJobStatus(job, "persist resend rebuild setup failure");
            return false;
        }
        return true;
    }

    private async cancelTerminatedClientServiceDateJob(job: MessageTriggerJobEntity): Promise<boolean> {
        const { branchId, clientId, employeeScheduleId, ruleId } = job;
        if (!branchId || clientId === null || employeeScheduleId !== null) return false;
        const rule = await this.ruleRepository.findByIdIncludingGlobal(branchId, ruleId);
        if (!rule || !isClientServiceDateMessageRule(rule)) return false;
        const client = await this.prisma.client.findFirst({
            where: { branchId, id: clientId, deletedAt: null },
            select: { serviceStatus: true },
        });
        if (client?.serviceStatus !== SERVICE_STATUS.TERMINATED) return false;
        job.cancel(CLIENT_TERMINATION_MESSAGE_CANCEL_REASON);
        await this.persistTriggerJobStatus(job, "persist terminated client skipped job");
        return true;
    }

    /**
     * 규칙 메시지-04 send-time gate. A routine whose 대상 고객 상태 is not 전체
     * only sends while the job's client is in that EFFECTIVE status (the same
     * derivation the rest of the code uses, read fresh now). The rule row is
     * read now too, never copied at scheduling, so an admin's change applies to
     * jobs that are already scheduled. A mismatch ends the job as a non-failure
     * skip (canceled, no message log, no provider call, no retry); because it is
     * a system cancel, a later resync revives it and this gate re-evaluates, so
     * e.g. a 대기-only routine sends after [예약 확정] inside the 24-hour window.
     * Jobs with no client are not subject to the gate.
     */
    private async cancelJobOutsideRuleTargetClientStatus(job: MessageTriggerJobEntity): Promise<boolean> {
        if (job.clientId === null || !job.branchId) return false;
        // Global (branchless) rules are accepted by the claim, so the
        // branch-scoped findById cannot be used here.
        const rule = await this.ruleRepository.findByIdIncludingGlobal(job.branchId, job.ruleId);
        const { targetClientStatus } = ruleSendPolicyFrom(rule);
        if (await targetClientStatusAllowsSend(this.prisma, targetClientStatus, job.branchId, job.clientId)) return false;
        job.cancel(TARGET_CLIENT_STATUS_MISMATCH_REASON);
        await this.persistTriggerJobStatus(job, "persist target client status skipped job");
        return true;
    }

    /**
     * Check revised service-record ownership and document readiness before
     * receipt preparation. This transaction never marks the job dispatching;
     * it only holds the common aggregate locks for the authoritative reread,
     * then commits and releases them before rendering/upload/token work.
     *
     * Legacy SMS jobs have no revision context, so the source helper keeps
     * their established common-lock behavior and the claim-token check still
     * protects the preparation boundary. Their existing post-preparation
     * claim fence remains responsible for cancellation races after a source
     * change during preparation.
     */
    private async authorizeClaimedJobBeforePreparation(
        job: MessageTriggerJobEntity,
        receiptFence?: (tx: Prisma.TransactionClient) => Promise<PreProviderSendFenceResult>,
    ): Promise<PreProviderSendFenceResult> {
        const automaticJob = this.isAutomaticMessageJob(job);
        if (
            automaticJob
            && (!this.messageAutomationActivationService || !this.messageAutomationBranchLockService || !job.branchId)
        ) {
            throw new ServiceUnavailableException("Message automation activation is not configured");
        }
        const authorize = async (transaction: Prisma.TransactionClient): Promise<PreProviderSendFenceResult> => {
            if (automaticJob && job.ruleId === SERVICE_RECORD_LINK_RULE_ID && this.jobRepository.fenceServiceRecordLinkAttempt) {
                const attempt = await this.jobRepository.fenceServiceRecordLinkAttempt(transaction, job, new Date(), "processing");
                if (attempt.kind !== "allow") return attempt;
            }
            if (receiptFence) {
                if (job.branchId && job.clientId !== null && !await lockClientForScheduleWrite(transaction, job.branchId, job.clientId)) return { kind: "lost" };
                const receipt = await receiptFence(transaction);
                if (receipt.kind !== "allow") return receipt;
            }
            const parentFence = await this.fenceMessageAutomationParent(job, transaction);
            if (parentFence.kind !== "allow") return parentFence;
            if (isRecordLinkGroup(job) && !await resolveRecordLinkGroup(transaction, job, true)) {
                const canceled = await transaction.message_trigger_job.updateMany({
                    where: { id: job.id, branchId: job.branchId, status: "processing", claimToken: job.claimToken },
                    data: { status: "canceled", canceledAt: new Date(), cancelReason: RECORD_LINK_GROUP_CHANGED,
                        claimToken: null, nextAttemptAt: null, processingDeadlineAt: null },
                });
                return canceled.count === 1 ? { kind: "stale", reason: RECORD_LINK_GROUP_CHANGED } : { kind: "lost" };
            }
            const revisionFence = await this.fenceServiceRecordRevisionBeforeProviderSend(
                job,
                transaction,
            );
            if (revisionFence.kind !== "allow") {
                return revisionFence;
            }

            if (job.quietHold && job.templateKey === MessageTriggerTemplateKey.SERVICE_RECORD_LINK) {
                const link = await this.fenceServiceRecordLinkTokenBeforeProviderSend(job, transaction);
                if (link.kind !== "allow") return { kind: "stale", reason: "stale_link" };
            }

            // Verify that the claim is still processing and owned by this
            // worker before releasing the source locks. No snapshot exists
            // yet, so the post-preparation snapshot CAS remains authoritative
            // after enrichment completes.
            return this.fenceClaimTokenBeforeProviderSend(job, transaction);
        };
        if (automaticJob) {
            if (!this.automationDeliveryGate) throw new ServiceUnavailableException("Message automation authority is not configured");
            return this.automationDeliveryGate.authorizePreparation(job,
                (candidate, tx) => this.deliveryService.resolveCanonicalDeliverySnapshot(candidate, tx), authorize);
        }
        if (isRecordLinkGroup(job) && job.branchId && this.messageAutomationBranchLockService) {
            return this.messageAutomationBranchLockService.runExclusive(job.branchId, authorize);
        }
        return this.prisma.$transaction(authorize, {
            maxWait: CLAIM_DISPATCH_AUTHORIZATION_TIMEOUT_MS,
            timeout: CLAIM_DISPATCH_AUTHORIZATION_TIMEOUT_MS,
        });
    }

    /**
     * Prepare the exact provider payload while the claim is still reversible.
     * A preparation failure is terminal/deferred at the job layer and never
     * reaches the durable dispatch authorization transaction.
     */
    private async prepareClaimedJob(
        job: MessageTriggerJobEntity,
        resend = false,
    ): Promise<SmsTriggerDeliveryPreparation | null> {
        try {
            return await this.deliveryService.prepareJob(job);
        } catch (error) {
            if (error instanceof TriggerJobDeferredError) {
                await this.deferOrReturnToNeedsSetup(job, error, resend);
            } else {
                const failure = isStandaloneReceiptJob(job) ? new Error("Standalone receipt preparation failed") : error;
                job.markFailed(failure instanceof Error ? failure.message : String(failure));
                try {
                    captureBackendError(failure instanceof Error ? failure : new Error("Message delivery prepare failed"), {
                        handled: true,
                        operation: "message-delivery:prepare",
                    });
                } catch {
                    // Reporting must not interrupt background processing.
                }
            }
            await this.persistTriggerJobStatus(job, "persist failed trigger delivery preparation");
            return null;
        }
    }

    /**
     * Persist the frozen delivery snapshot before any dispatch marker can be
     * committed. If this write loses the claim, fail closed without opening a
     * provider boundary.
     */
    private async persistPreparedDelivery(job: MessageTriggerJobEntity): Promise<boolean> {
        try {
            await this.jobRepository.update(job);
            return true;
        } catch (error) {
            // A refused recovery child is deleted when its original goes back to waiting: nothing to record.
            if (job.dedupeKey.startsWith(RECEIPT_RECOVERY_PREFIX)
                && !await this.jobRepository.findByIdInBranch(job.branchId!, job.id)) return false;
            const failure = isStandaloneReceiptJob(job) ? new Error("Standalone receipt preparation could not be persisted") : error;
            job.markFailed(failure instanceof Error ? failure.message : String(failure));
            try {
                captureBackendError(failure instanceof Error ? failure : new Error("Message delivery persist prepared failed"), {
                    handled: true,
                    operation: "message-delivery:persist-prepared",
                });
            } catch {
                // Reporting must not interrupt background processing.
            }
            await this.persistTriggerJobStatus(job, "persist failed frozen delivery snapshot");
            return false;
        }
    }

    /**
     * Revalidate cancellation/source state and atomically authorize one
     * claimed attempt for provider delivery. This transaction deliberately
     * ends before `deliverClaimedJob`: the delivery service persists its own
     * message_log attempt through another Prisma connection.
     */
    private async authorizeClaimedJobForDispatch(
        job: MessageTriggerJobEntity,
        preparation?: SmsTriggerDeliveryPreparation,
        skipSafeguard = false,
        resend = false,
    ): Promise<PreProviderSendFenceResult> {
        const authorize = async (transaction: Prisma.TransactionClient): Promise<PreProviderSendFenceResult> => {
            if (
                this.isAutomaticMessageJob(job)
                && (!this.messageAutomationActivationService || !this.messageAutomationBranchLockService || !job.branchId)
            ) {
                throw new ServiceUnavailableException("Message automation activation is not configured");
            }
            if (
                this.messageAutomationActivationService
                && this.isAutomaticMessageJob(job)
                && job.branchId
            ) {
                await this.messageAutomationActivationService.assertTriggerDispatchEnabled(job.branchId, transaction);
            }
            if (this.isAutomaticMessageJob(job) && job.ruleId === SERVICE_RECORD_LINK_RULE_ID && this.jobRepository.fenceServiceRecordLinkAttempt) {
                const attempt = await this.jobRepository.fenceServiceRecordLinkAttempt(transaction, job, new Date(), "processing");
                if (attempt.kind !== "allow") return attempt;
            }
            // Revised service-record messages carry a server-derived context.
            // Acquire the same client-owned lock set before the job row and
            // compare that context after the lock. This keeps a confirm that
            // wins the common boundary from being followed by an old SMS.
            const revisionFence = await this.fenceServiceRecordRevisionBeforeProviderSend(
                job,
                transaction,
            );
            if (revisionFence.kind === "lost") return revisionFence;

            // Employee schedule writers lock the source row before committing
            // their replacement. Preserve that order here, then lock the job
            // row for the token/CAS check; no provider work occurs while either
            // lock is held.
            const sourceFence = job.templateKey === MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED
                && job.employeeScheduleId !== null
                ? await this.fenceEmployeeAssignmentBeforeProviderSend(job, transaction)
                : { kind: "allow" as const };
            if (sourceFence.kind === "lost") {
                return sourceFence;
            }

            const tokenFence = await this.fenceClaimTokenBeforeProviderSend(
                job,
                transaction,
                preparation?.serializedSnapshot,
            );
            if (tokenFence.kind === "lost") {
                return tokenFence;
            }
            // Last gate before the irreversible `dispatching` marker, under the
            // job row lock: a rule, recipient flag or branch switch that flipped
            // off since the claim cancels the job instead of sending it.
            const safeguardFence = skipSafeguard || !this.smsAutomationSafeguard
                ? { kind: "allow" as const }
                : await this.fenceSmsAutomationSafeguard(job, transaction);
            // Read after the job row lock above: a revoke locks the schedule's
            // jobs and only then writes the token rows, so either it committed
            // first (the revoked token is seen here) or it waits for this
            // transaction and leaves the then-dispatching job alone.
            const linkTokenFence = await this.fenceServiceRecordLinkTokenBeforeProviderSend(
                job,
                transaction,
            );
            const staleFence = safeguardFence.kind === "stale"
                ? safeguardFence
                : sourceFence.kind === "stale"
                ? sourceFence
                : revisionFence.kind === "stale"
                    ? revisionFence
                    : linkTokenFence.kind === "stale"
                        ? linkTokenFence
                        : null;
            if (resend && safeguardFence.kind === "stale") {
                // A resend refused by the safeguard after its claim goes back to
                // '추가 정보 필요' with its setup reason kept, exactly like a
                // refusal at claim time, so the admin can resend it later.
                const returned = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                    UPDATE "message_trigger_job"
                    SET status = 'needs_setup',
                        claim_token = NULL,
                        next_attempt_at = NULL,
                        updated_at = date_trunc('milliseconds', clock_timestamp())
                    WHERE id = ${job.id}
                      AND status = 'processing'
                      AND claim_token = ${job.claimToken}
                    RETURNING id
                `);
                return returned.length === 1
                    ? { kind: "stale" as const, reason: safeguardFence.reason, returnedToNeedsSetup: true as const }
                    : { kind: "lost" as const };
            }
            if (staleFence) {
                const canceled = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                    UPDATE "message_trigger_job"
                    SET status = 'canceled',
                        canceled_at = date_trunc('milliseconds', clock_timestamp()),
                        cancel_reason = ${staleFence.reason},
                        claim_token = NULL,
                        updated_at = date_trunc('milliseconds', clock_timestamp())
                    WHERE id = ${job.id}
                      AND status = 'processing'
                      AND claim_token = ${job.claimToken}
                    RETURNING id
                `);
                return canceled.length === 1 ? staleFence : { kind: "lost" as const };
            }

            const authorized = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                UPDATE "message_trigger_job"
                SET status = 'dispatching',
                    updated_at = date_trunc('milliseconds', clock_timestamp())
                WHERE id = ${job.id}
                  AND status = 'processing'
                  AND claim_token = ${job.claimToken}
                RETURNING id
            `);
            return authorized.length === 1 ? { kind: "allow" as const } : { kind: "lost" as const };
        };
        if (this.isAutomaticMessageJob(job)) {
            // Automatic delivery has no one-step compatibility bypass.
            if (!preparation) return { kind: "stale", reason: "문자 발송 준비를 다시 확인해야 합니다" };
            if (!this.automationDeliveryGate) throw new ServiceUnavailableException("Message automation authority is not configured");
            // Match the legacy date-fence scope and its narrow test-double
            // boundary. Revised jobs retain their existing revision checks.
            const hasDateRefreshSource = (tx: Prisma.TransactionClient): boolean =>
                job.payload.serviceRecordRevisionContext === undefined
                && typeof tx.service_record_case?.findUnique === "function";
            return this.automationDeliveryGate.authorizeDispatch(job, preparation,
                (candidate, tx) => this.deliveryService.resolveCanonicalDeliverySnapshot(candidate, tx), authorize, {
                    lockClaim: async (tx) => {
                        if (!job.branchId || job.clientId === null || !hasDateRefreshSource(tx)) return { kind: "allow" };
                        if (this.receiptRetrySettings && job.dedupeKey.startsWith(RECEIPT_RECOVERY_PREFIX)) {
                            if (await this.fenceReceiptChild(tx, job, "processing", job, true) !== "allow") return { kind: "lost" };
                        }
                        await lockServiceRecordWriteSet(tx, { branchId: job.branchId, clientId: job.clientId });
                        return this.fenceClaimTokenBeforeProviderSend(job, tx, preparation.serializedSnapshot);
                    },
                    hold: async (tx) => hasDateRefreshSource(tx)
                        ? this.fenceOutstandingDateRefresh(job, tx)
                        : { kind: "allow" },
                });
        }
        if (isRecordLinkGroup(job) && job.branchId && this.messageAutomationBranchLockService) {
            return this.messageAutomationBranchLockService.runExclusive(job.branchId, authorize);
        }
        return this.prisma.$transaction(authorize, {
            maxWait: CLAIM_DISPATCH_AUTHORIZATION_TIMEOUT_MS,
            timeout: CLAIM_DISPATCH_AUTHORIZATION_TIMEOUT_MS,
        });
    }

    private async fenceSmsAutomationSafeguard(
        job: MessageTriggerJobEntity,
        transaction: Prisma.TransactionClient,
    ): Promise<PreProviderSendFenceResult> {
        const decision = await this.smsAutomationSafeguard!.check(job, transaction);
        if (decision.allowed) return { kind: "allow" };
        this.smsAutomationSafeguard!.warnBlocked(`trigger job ${job.id} at dispatch authorization`, decision);
        return { kind: "stale", reason: smsAutomationSafeguardReason(decision.level) };
    }

    /**
     * Cancel a still-pending job the safeguard refuses. The compare-and-set on
     * `pending` loses harmlessly to a concurrent claim, whose own authorize
     * transaction re-runs the safeguard. Not a user cancellation.
     */
    private async cancelPendingForSafeguard(
        jobId: string,
        decision: Extract<SmsAutomationSafeguardDecision, { allowed: false }>,
        transaction?: Prisma.TransactionClient,
    ): Promise<boolean> {
        const result = await (transaction ?? this.prisma).message_trigger_job.updateMany({
            where: { id: jobId, status: "pending" },
            data: {
                status: "canceled",
                canceledAt: new Date(),
                cancelReason: smsAutomationSafeguardReason(decision.level),
                canceledByUser: false,
                nextAttemptAt: null,
                claimToken: null,
            },
        });
        return result.count === 1;
    }

    private async fenceMessageAutomationParent(
        job: MessageTriggerJobEntity,
        transaction: Prisma.TransactionClient,
    ): Promise<PreProviderSendFenceResult> {
        const automaticJob = this.isAutomaticMessageJob(job);
        if (
            automaticJob
            && (!this.messageAutomationActivationService || !this.messageAutomationBranchLockService || !job.branchId)
        ) {
            throw new ServiceUnavailableException("Message automation activation is not configured");
        }
        if (!job.branchId || !automaticJob) {
            return { kind: "allow" };
        }
        if (await this.messageAutomationActivationService!.getTriggerDispatchEnabled(job.branchId, transaction)) {
            return { kind: "allow" };
        }
        const canceled = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            UPDATE "message_trigger_job"
            SET status = 'canceled',
                canceled_at = date_trunc('milliseconds', clock_timestamp()),
                cancel_reason = ${MESSAGE_AUTOMATION_PARENT_DISABLED_REASON},
                canceled_by_user = false,
                claim_token = NULL,
                next_attempt_at = NULL,
                updated_at = date_trunc('milliseconds', clock_timestamp())
            WHERE id = ${job.id}
              AND status = 'processing'
              AND claim_token = ${job.claimToken}
            RETURNING id
        `);
        return canceled.length === 1
            ? { kind: "stale", reason: MESSAGE_AUTOMATION_PARENT_DISABLED_REASON }
            : { kind: "lost" };
    }

    /**
     * A service-record link job (automatic, manual, or an `agent-sms-retry:`
     * copy of a failed one) carries its 제공기록지 URL in its payload. Revoke
     * cancels pending/processing jobs but not failed source jobs, so a retry
     * created from one after the revoke would otherwise go out with a dead
     * link. Under the already-held job row lock, require the link's token row
     * to belong to the job's branch and schedule and to be active and not
     * revoked; otherwise cancel the job instead of dispatching it.
     *
     * Plain read (no token row lock): lock order stays jobs -> tokens, the
     * order revoke uses (schedule advisory -> jobs -> tokens), so it cannot
     * invert with it.
     */
    private async fenceServiceRecordLinkTokenBeforeProviderSend(
        job: MessageTriggerJobEntity,
        transaction: Prisma.TransactionClient,
    ): Promise<PreProviderSendFenceResult> {
        if (job.templateKey !== MessageTriggerTemplateKey.SERVICE_RECORD_LINK) return { kind: "allow" };
        const stale = { kind: "stale" as const, reason: job.quietHold ? "stale_link" : SERVICE_RECORD_LINK_REVOKED_CANCEL_REASON };
        if (isRecordLinkGroup(job)) {
            return await resolveRecordLinkGroup(transaction, job)
                ? { kind: "allow" } : { kind: "stale", reason: RECORD_LINK_GROUP_CHANGED };
        }
        const linkToken = this.readServiceRecordLinkToken(job);
        if (!linkToken || !job.branchId || job.employeeScheduleId === null) return stale;

        const rows = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT id
            FROM "service_record_token"
            WHERE "link_token_hash" = ${linkToken}
              AND "branch_id" = ${job.branchId}::uuid
              AND "schedule_id" = ${job.employeeScheduleId}
              AND "active" = true
              AND "revoked_at" IS NULL
              ${job.quietHold ? Prisma.sql`AND "expires_at" > ${new Date(Date.now())}
                AND "employee_id" = ${job.payload.employeeId ?? -1}
                AND EXISTS (SELECT 1 FROM employee_schedule schedule WHERE schedule.id = ${job.employeeScheduleId}
                    AND schedule.branch_id = ${job.branchId}::uuid AND schedule.primary_employee_id = ${job.payload.employeeId ?? -1}
                    AND schedule.replaced = false AND schedule.terminated_at IS NULL)` : Prisma.empty}
        `);
        return rows.length > 0 ? { kind: "allow" } : stale;
    }

    private readServiceRecordLinkToken(job: MessageTriggerJobEntity): string | null {
        const templateVariables = job.payload.templateVariables as Record<string, unknown> | undefined;
        const candidates = [job.payload.buttonUrl, templateVariables?.["serviceRecordUrl"]];
        for (const candidate of candidates) {
            if (typeof candidate !== "string" || candidate === "") continue;
            try {
                const prefix = "/service-record/";
                const { pathname } = new URL(candidate);
                if (!pathname.startsWith(prefix)) continue;
                const token = pathname.slice(prefix.length);
                if (token && !token.includes("/")) return token;
            } catch {
                continue;
            }
        }
        return null;
    }

    /**
     * Revalidate an optional service-record revision context while holding the
     * common client-owned write locks. Legacy jobs omit the context and retain
     * their existing source fences. Missing Prisma delegates are treated as a
     * lost authorization so a narrow test double can never accidentally claim
     * a revised job without the database boundary.
     */
    private async fenceServiceRecordRevisionBeforeProviderSend(
        job: MessageTriggerJobEntity,
        transaction: Prisma.TransactionClient,
    ): Promise<PreProviderSendFenceResult> {
        const expected = job.payload.serviceRecordRevisionContext;
        if (expected === undefined) {
            // Legacy client jobs predate the revision context, but they still
            // share the service-record aggregate with confirm and schedule
            // writers. Acquire the common client-owned lock set before the
            // claim-token CAS so a confirm that wins this boundary can cancel
            // the pending/processing job before any provider call.
            if (!job.branchId || job.clientId === null) return { kind: "allow" };
            // Narrow unit doubles used by the existing message scheduler tests
            // intentionally expose only the message/job delegates. A real
            // Prisma transaction always has the service-record case delegate;
            // preserve those doubles' legacy source-fence behavior while
            // keeping the aggregate lock mandatory on the database path.
            const caseDelegate = (transaction as unknown as {
                service_record_case?: { findUnique?: unknown };
            }).service_record_case;
            if (typeof caseDelegate?.findUnique !== "function") return { kind: "allow" };
            await lockServiceRecordWriteSet(transaction, {
                branchId: job.branchId,
                clientId: job.clientId,
            });
            return this.fenceOutstandingDateRefresh(job, transaction);
        }
        if (
            !job.branchId
            || job.clientId === null
            || !isValidServiceRecordDispatchContext(expected)
            || expected.branchId !== job.branchId
            || expected.clientId !== job.clientId
        ) {
            return { kind: "stale", reason: "SERVICE_RECORD_REVISION_CONTEXT_INVALID" };
        }

        const caseDelegate = transaction.service_record_case as unknown as {
            findUnique?: (args: unknown) => Promise<{
                id: string;
                branchId: string;
                clientId: number | null;
                requiredSessionCount: number | null;
                plannedSessions: Prisma.JsonValue | null;
                currentRevisionId: string | null;
                currentUsableRevisionId: string | null;
                currentUsableDocumentVersion: number | null;
                formVersion: number;
                status: string;
            } | null>;
        } | undefined;
        const revisionDelegate = transaction.service_record_revision as unknown as {
            findUnique?: (args: unknown) => Promise<{
                revisionNumber: number;
                payload: Prisma.JsonValue;
            } | null>;
        } | undefined;
        if (typeof caseDelegate?.findUnique !== "function") {
            return { kind: "lost" };
        }

        await lockServiceRecordWriteSet(transaction, {
            branchId: job.branchId,
            clientId: expected.clientId,
            caseId: expected.serviceRecordCaseId,
        });

        const current = await caseDelegate.findUnique({
            where: { id: expected.serviceRecordCaseId },
            select: {
                id: true,
                branchId: true,
                clientId: true,
                requiredSessionCount: true,
                plannedSessions: true,
                currentRevisionId: true,
                currentUsableRevisionId: true,
                currentUsableDocumentVersion: true,
                formVersion: true,
                status: true,
            },
        });
        if (
            !current
            || current.id !== expected.serviceRecordCaseId
            || current.branchId !== expected.branchId
            || current.clientId !== expected.clientId
        ) {
            return { kind: "lost", };
        }

        let revisionNumber = current.currentRevisionId === null ? null : expected.revisionNumber;
        let businessFingerprint = expected.businessFingerprint;
        if (current.currentRevisionId !== null && typeof revisionDelegate?.findUnique === "function") {
            const revision = await revisionDelegate.findUnique({
                where: { id: current.currentRevisionId },
                select: { revisionNumber: true, payload: true },
            });
            if (!revision) return { kind: "lost", };
            revisionNumber = revision.revisionNumber;
            businessFingerprint = revisionPayloadFingerprint(revision.payload) ?? "";
        }

        // The expected context's documentSyncStatus is only a captured input;
        // derive the observed value from the locked, persisted revision job and
        // current usable pointers. A job row without matching complete
        // pointers is deliberately treated as unknown by the shared policy.
        const revisionJobRows = typeof transaction.$queryRaw === "function"
            ? await transaction.$queryRaw<Array<{
                payload: Prisma.JsonValue | null;
                payload_fingerprint: string | null;
                status: string;
                progress_step: string | null;
            }>>(Prisma.sql`
                SELECT payload,
                       payload_fingerprint,
                       status,
                       progress_step
                FROM "eformsign_document_job"
                WHERE branch_id = ${expected.branchId}::uuid
                  AND job_type = 'create_document'
                  AND payload->'context'->>'serviceRecordCaseId' = ${expected.serviceRecordCaseId}
                  AND payload->'context'->>'branchId' = ${expected.branchId}
                  AND payload->'context'->>'clientId' = ${String(expected.clientId)}
                ORDER BY created_at DESC
                LIMIT 1
                FOR UPDATE
            `)
            : [];
        const observedDocumentSyncStatus = deriveServiceRecordDocumentSyncStatus({
            currentRevisionId: current.currentRevisionId ?? null,
            currentUsableRevisionId: current.currentUsableRevisionId ?? null,
            currentUsableDocumentVersion: current.currentUsableDocumentVersion ?? null,
            revisionJob: revisionDocumentJobFacts(revisionJobRows[0] ?? null),
        });

        const observed: ServiceRecordRevisionDispatchContext = {
            branchId: current.branchId,
            clientId: current.clientId,
            serviceRecordCaseId: current.id,
            revisionId: current.currentRevisionId,
            revisionNumber,
            businessFingerprint,
            plannedSessionCount: current.requiredSessionCount,
            plannedSessionDates: plannedSessionDatesFromJson(current.plannedSessions),
            documentSyncStatus: observedDocumentSyncStatus,
            lifecycleStatus: current.status,
            formVersion: current.formVersion,
        };
        const authorization = authorizeServiceRecordDispatch(expected, observed);
        if (authorization.kind === "allow" && !isRevisionDocumentDispatchAllowed(observed)) {
            return {
                kind: "stale",
                reason: "SERVICE_RECORD_DOCUMENT_SYNC_UNVERIFIED",
            };
        }
        if (authorization.kind === "stale") {
            return {
                kind: "stale",
                reason: authorization.reason ?? "SERVICE_RECORD_REVISION_CONTEXT_STALE",
            };
        }
        return authorization.kind === "lost"
            ? { kind: "lost" }
            : { kind: "allow" };
    }

    /** Called with the same client-source locks as confirmation, before locking/authorizing the claim. */
    private async fenceOutstandingDateRefresh(job: MessageTriggerJobEntity, tx: Prisma.TransactionClient): Promise<PreProviderSendFenceResult> {
        if (!job.branchId || job.clientId === null || !this.isAutomaticMessageJob(job)
            || isReservedAutomationJob(job) || job.payload.taskAutomationReference || job.dedupeKey.startsWith(RECEIPT_RECOVERY_PREFIX)) return { kind: "allow" };
        const intents = await this.jobRepository.findOutstandingDateIntents(job.branchId, job.clientId, tx);
        const scopes: ClientDateAutomationScope[] = [];
        let scheduleRefresh = false;
        for (const intent of intents) {
            const variables = intent.payload.templateVariables;
            if (intent.payload.taskAutomationReference || variables["taskOrigin"] === "true") continue;
            if (variables["intentKind"] === "schedule" && variables["refreshServiceRecordLink"] === "true"
                && job.employeeScheduleId !== null && intent.employeeScheduleId === job.employeeScheduleId
                && intent.dedupeKey.startsWith(`${getScheduleAutomationIntentDedupeKey(job.branchId, job.employeeScheduleId)}:dates:`)) {
                scheduleRefresh = true;
            }
            if (variables["intentKind"] !== "client_dates" || !intent.dedupeKey.startsWith(
                `${getClientAutomationIntentDedupeKey(job.branchId, job.clientId)}:dates:`,
            )) continue;
            try {
                const scope: unknown = JSON.parse(variables["dateScope"] ?? "null");
                if (scope && typeof scope === "object" && "startDate" in scope && "endDate" in scope && "scheduleIds" in scope
                    && typeof scope.startDate === "boolean" && typeof scope.endDate === "boolean" && Array.isArray(scope.scheduleIds)
                    && scope.scheduleIds.every((id: unknown) => typeof id === "number" && Number.isSafeInteger(id) && id > 0)) {
                    scopes.push(scope as ClientDateAutomationScope);
                }
            } catch { /* Invalid markers remain owned by the recovery worker's quarantine path. */ }
        }
        const clientDates = scopes.some((scope) => scope.startDate || scope.endDate);
        const scheduleDates = job.employeeScheduleId !== null && scopes.some((scope) => scope.scheduleIds.includes(job.employeeScheduleId!));
        if (!clientDates && !scheduleDates && !scheduleRefresh) return { kind: "allow" };

        let changed = false;
        if (job.ruleId === SERVICE_RECORD_LINK_RULE_ID) {
            changed = scheduleRefresh;
        } else {
            const rule = await this.ruleRepository.findByIdIncludingGlobal(job.branchId, job.ruleId, tx);
            if (!rule || !rule.isActive || isManualMessageTriggerRule(rule)
                || ![MessageTriggerEventType.CLIENT_CREATED, MessageTriggerEventType.SERVICE_START,
                    MessageTriggerEventType.SERVICE_END, MessageTriggerEventType.EMPLOYEE_ASSIGNED].includes(rule.eventType)) return { kind: "allow" };
            let current: MessageTriggerJobEntity | null = null;
            if (isCaregiverTriggerTemplate(rule.templateKey)) {
                if (!this.caregiverRecipients || job.employeeScheduleId === null) return { kind: "lost" };
                const set = await this.caregiverRecipients.resolve(job.branchId, job.clientId, [rule], tx,
                    { employeeScheduleId: job.employeeScheduleId });
                if (!set.complete) return { kind: "lost" };
                const recipient = set.recipients.find((row) => row.recipientType === job.recipientType && row.employeeId === job.payload.employeeId);
                current = recipient?.recipe ? MessageTriggerJobEntity.create(recipient.recipe) : null;
            } else if (rule.eventType === MessageTriggerEventType.EMPLOYEE_ASSIGNED) {
                if (!scheduleDates && !scheduleRefresh) return { kind: "allow" };
                const schedule = await tx.employee_schedule.findFirst({ where: { id: job.employeeScheduleId!, branchId: job.branchId, clientId: job.clientId },
                    include: { client: true, primaryEmployee: true, secondaryEmployee: true } });
                current = schedule && !schedule.replaced ? this.buildEmployeeAssignmentJob(rule, schedule) : null;
            } else {
                if (!clientDates || job.employeeScheduleId !== null || job.recipientType !== MessageTriggerRecipientType.CLIENT) return { kind: "allow" };
                const client = await this.readClientAutomationSource(job.branchId, job.clientId, tx);
                if (!client) return { kind: "lost" };
                current = this.buildClientJob(rule, client);
            }
            const originalScheduledFor = job.payload.catchUp?.originalScheduledFor ?? job.scheduledFor.toISOString();
            changed = !current || current.recipientType !== job.recipientType || current.templateKey !== job.templateKey
                || current.employeeScheduleId !== job.employeeScheduleId || current.recipientPhone !== job.recipientPhone
                || ((current?.payload.serviceRecordCompletion || rule.offsetType !== MessageTriggerOffsetType.IMMEDIATE)
                    && rule.eventType !== MessageTriggerEventType.EMPLOYEE_ASSIGNED
                    && current.scheduledFor.toISOString() !== originalScheduledFor)
                || agentBindingHash(agentAutomationSourcePayload({ ...job.payload, catchUp: undefined }, job.templateKey))
                    !== agentBindingHash(agentAutomationSourcePayload({ ...current.payload, catchUp: undefined }, current.templateKey));
        }
        if (!changed) return { kind: "allow" };
        const claim = await this.fenceClaimTokenBeforeProviderSend(job, tx);
        if (claim.kind !== "allow") return claim;
        // No cancellation or new queue: relinquish only this token's reversible claim.
        // Failure to release is still a lost grant; accepted/uncertain/user-canceled rows stay untouched.
        await this.jobRepository.releaseProcessingForDateRefresh(job, tx);
        return { kind: "lost" };
    }

    /**
     * A transient deferral normally re-queues the job as `pending` with one more
     * attempt. A manual resend of a '추가 정보 필요' job must never become `pending`:
     * the ordinary dispatcher would expire an old job on its next tick. It goes
     * back to `needs_setup` with the transient reason, attempts untouched.
     */
    private async deferOrReturnToNeedsSetup(
        job: MessageTriggerJobEntity,
        error: TriggerJobDeferredError,
        resend: boolean,
    ): Promise<void> {
        if (job.ruleId.startsWith(MANUAL_SMS_RULE_PREFIX)) {
            job.markFailed(error.message);
            try {
                captureBackendError(error instanceof Error ? error : new Error("Message delivery manual deferred failed"), {
                    handled: true,
                    operation: "message-delivery:manual-deferred",
                });
            } catch {
                // Reporting must not interrupt background processing.
            }
            job.nextAttemptAt = null;
            return;
        }
        if (resend) {
            job.markNeedsSetup(error.message);
            return;
        }
        const policy = await this.getDispatchTimingPolicy(job.branchId);
        job.defer(error.kind, error.message, policy.triggerRetryIntervalMinutes * 60_000);
    }

    private async deliverClaimedJob(
        job: MessageTriggerJobEntity,
        preparation?: SmsTriggerDeliveryPreparation,
        resend = false,
    ): Promise<"persist-result" | "preserve-stored"> {
        try {
            const sent = preparation
                ? await this.deliveryService.sendPreparedJob(job, preparation)
                : await this.deliveryService.sendJob(job);
            if (sent) {
                job.markSent();
            } else if (job.status === "canceled") {
                // A final policy cancellation is terminal, including retry eligibility.
                job.nextAttemptAt = null;
            } else if (job.status === "processing" || job.status === "dispatching") {
                job.markFailed("Provider disabled or delivery failed");
                try {
                    captureBackendError(new Error("Message delivery provider disabled failed"), {
                        handled: true,
                        operation: "message-delivery:provider-disabled",
                    });
                } catch {
                    // Reporting must not interrupt background processing.
                }
            }
        } catch (error) {
            // The final admission read may have observed a newer terminal
            // result under this same claim. Never rewrite it with this stale
            // entity; an unchanged dispatching row remains for reconciliation.
            if (error instanceof AgentAutomationDispatchUncertainError) return "preserve-stored";
            if (error instanceof TriggerJobDeferredError) {
                await this.deferOrReturnToNeedsSetup(job, error, resend);
            } else {
                const failure = isStandaloneReceiptJob(job) ? new Error("Standalone receipt delivery failed") : error;
                job.markFailed(failure instanceof Error ? failure.message : String(failure));
                try {
                    captureBackendError(failure instanceof Error ? failure : new Error("Message delivery send failed"), {
                        handled: true,
                        operation: "message-delivery:send",
                    });
                } catch {
                    // Reporting must not interrupt background processing.
                }
            }
        }
        return "persist-result";
    }

    /**
     * Re-read the claimed job and its schedule immediately before provider
     * invocation. BJJ-35 fences pending rows in the schedule update
     * transaction, but a row already claimed as `processing` needs this final
     * source check as well. When called from the authorization transaction,
     * the schedule row is locked only until that transaction commits; provider
     * delivery never runs while this lock is held. A lost claim is left
     * untouched so a concurrent user cancel or retry transition is never
     * overwritten.
     */
    private async fenceEmployeeAssignmentBeforeProviderSend(
        job: MessageTriggerJobEntity,
        transaction: Prisma.TransactionClient,
    ): Promise<PreProviderSendFenceResult> {
        const employeeScheduleId = job.employeeScheduleId;
        if (employeeScheduleId === null) return { kind: "lost" };
        const currentJob = await transaction.message_trigger_job.findUnique({
            where: { id: job.id },
            select: {
                status: true,
                branchId: true,
                ruleId: true,
                clientId: true,
                employeeScheduleId: true,
                recipientType: true,
                templateKey: true,
                claimToken: true,
            },
        });
        if (
            !currentJob
            || currentJob.status !== "processing"
            || currentJob.branchId !== job.branchId
            || currentJob.ruleId !== job.ruleId
            || currentJob.clientId !== job.clientId
            || currentJob.employeeScheduleId !== employeeScheduleId
            || currentJob.recipientType !== job.recipientType
            || currentJob.templateKey !== job.templateKey
            || currentJob.claimToken !== job.claimToken
        ) {
            return { kind: "lost" };
        }

        const lockedSchedule = await transaction.$queryRaw<Array<{ id: number }>>(Prisma.sql`
            SELECT id
            FROM "employee_schedule"
            WHERE id = ${employeeScheduleId}
              AND "branch_id" = ${job.branchId}::uuid
            FOR UPDATE
        `);
        if (lockedSchedule.length === 0) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        const schedule = await transaction.employee_schedule.findFirst({
            where: {
                id: employeeScheduleId,
                branchId: job.branchId,
            },
            select: {
                id: true,
                branchId: true,
                clientId: true,
                workAddress: true,
                startDate: true,
                endDate: true,
                replaced: true,
                terminatedAt: true,
                primaryEmployeeId: true,
                secondaryEmployeeId: true,
                client: { select: { id: true, name: true } },
                primaryEmployee: { select: { id: true, name: true, phone: true } },
                secondaryEmployee: { select: { id: true, name: true, phone: true } },
            },
        });

        if (!schedule || schedule.branchId !== job.branchId || schedule.clientId !== job.clientId) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        // Replacement is a terminal source state. This explicit check is
        // required for legacy jobs because they predate the source
        // fingerprint and cannot otherwise prove replacement equality.
        if (schedule.replaced) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        // Early termination is terminal in the same way replacement is, and it needs the
        // same explicit check: terminated_at is deliberately absent from the fingerprint,
        // because adding a field would change every schedule's hash at once and cancel
        // every already-pending assignment job on its next dispatch. Until this change,
        // termination happened to stale these jobs by rewriting end_date — a fingerprint
        // input. Now that the contracted period is preserved, the hash still matches and
        // nothing else here would stop the send.
        if (schedule.terminatedAt) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        const fingerprint = job.payload.employeeScheduleFingerprint;
        if (fingerprint) {
            return employeeAssignmentScheduleFingerprint(schedule, job.recipientType) === fingerprint
                ? { kind: "allow" }
                : {
                    kind: "stale",
                    reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
                };
        }

        const expectedEmployeeId = job.payload.employeeId;
        const currentEmployeeId = job.recipientType === MessageTriggerRecipientType.PRIMARY_EMPLOYEE
            ? schedule.primaryEmployeeId
            : schedule.secondaryEmployeeId;
        if (typeof expectedEmployeeId !== "number" || expectedEmployeeId !== currentEmployeeId) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        const currentEmployee = job.recipientType === MessageTriggerRecipientType.PRIMARY_EMPLOYEE
            ? schedule.primaryEmployee
            : schedule.secondaryEmployee;
        const expectedEmployeeName = job.payload.employeeName ?? job.payload.recipientName;
        if (expectedEmployeeName && expectedEmployeeName !== currentEmployee?.name) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        const currentEmployeePhone = normalizePhone(currentEmployee?.phone);
        const expectedRecipientPhones = [job.recipientPhone, job.payload.recipientPhone]
            .filter((phone): phone is string => Boolean(phone));
        if (expectedRecipientPhones.some((phone) => normalizePhone(phone) !== currentEmployeePhone)) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        const expectedClientNames = [
            job.payload.clientName,
            job.payload.templateVariables["clientName"],
        ].filter((name): name is string => Boolean(name));
        if (expectedClientNames.some((name) => name !== schedule.client.name)) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        const expectedTemplateEmployeeName = job.payload.templateVariables["employeeName"];
        if (expectedTemplateEmployeeName && expectedTemplateEmployeeName !== currentEmployee?.name) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        const expectedStartDate = job.payload.templateVariables["serviceStartDate"];
        if (expectedStartDate && formatMessageRecipeDate(schedule.startDate) !== expectedStartDate) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        // Some pre-fingerprint jobs may already carry additional source
        // snapshots. Compare them when present; old payloads without these
        // keys remain compatible but are protected by the checks above.
        const expectedEndDate = job.payload.templateVariables["serviceEndDate"];
        if (expectedEndDate && formatMessageRecipeDate(schedule.endDate) !== expectedEndDate) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        const expectedWorkAddress = job.payload.templateVariables["workAddress"];
        if (expectedWorkAddress && schedule.workAddress !== expectedWorkAddress) {
            return {
                kind: "stale",
                reason: EMPLOYEE_ASSIGNMENT_AUTOMATION_CHANGED_CANCEL_REASON,
            };
        }

        return { kind: "allow" };
    }

    /**
     * Lock and re-read the active claim as the final half of the dispatch
     * authorization transaction. A mutation that wins before this check
     * clears/replaces the token and fails closed; once the caller commits the
     * `dispatching` CAS, later mutations cannot revoke an already-authorized
     * provider crossing and terminal completion remains token fenced.
     */
    private async fenceClaimTokenBeforeProviderSend(
        job: MessageTriggerJobEntity,
        transaction: Prisma.TransactionClient,
        expectedPreparedSnapshot?: string,
    ): Promise<PreProviderSendFenceResult> {
        if (!job.claimToken) return { kind: "lost" };

        const rows = await transaction.$queryRaw<Array<{
            status: string;
            claim_token: string | null;
            branch_id?: string | null;
            rule_id?: string;
            client_id?: number | null;
            employee_schedule_id?: number | null;
            recipient_type?: string;
            template_key?: string;
            payload?: Prisma.JsonValue | null;
        }>>(Prisma.sql`
            SELECT status,
                   claim_token,
                   branch_id,
                   rule_id,
                   client_id,
                   employee_schedule_id,
                   recipient_type,
                   template_key,
                   payload
            FROM "message_trigger_job"
            WHERE id = ${job.id}
            FOR UPDATE
        `);
        const current = rows[0];
        if (
            !current
            || current.status !== "processing"
            || current.claim_token !== job.claimToken
            || (current.branch_id !== undefined && current.branch_id !== job.branchId)
            || (current.rule_id !== undefined && current.rule_id !== job.ruleId)
            || (current.client_id !== undefined && current.client_id !== job.clientId)
            || (current.employee_schedule_id !== undefined && current.employee_schedule_id !== job.employeeScheduleId)
            || (current.recipient_type !== undefined && current.recipient_type !== job.recipientType)
            || (current.template_key !== undefined && current.template_key !== job.templateKey)
        ) {
            return { kind: "lost" };
        }

        if (expectedPreparedSnapshot !== undefined) {
            const persistedPayload = current.payload;
            const persistedTemplateVariables = persistedPayload
                && typeof persistedPayload === "object"
                && !Array.isArray(persistedPayload)
                && persistedPayload["templateVariables"]
                && typeof persistedPayload["templateVariables"] === "object"
                && !Array.isArray(persistedPayload["templateVariables"])
                ? persistedPayload["templateVariables"]
                : null;
            const persistedSnapshot = persistedTemplateVariables
                && typeof persistedTemplateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] === "string"
                ? persistedTemplateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE]
                : undefined;
            if (persistedSnapshot !== expectedPreparedSnapshot) {
                return { kind: "lost" };
            }
        }

        return { kind: "allow" };
    }

    private shouldSkipPreStartCatchUp(
        rule: MessageTriggerRuleEntity,
        client: ClientTriggerSource,
    ): boolean {
        return shouldSkipClientPreStartCatchUp(rule, client, new Date());
    }

    private async hasStoredMixedClientCatchUpBatch(job: MessageTriggerJobEntity): Promise<boolean> {
        const catchUp = job.payload.catchUp;
        if (!job.branchId || job.clientId === null || job.employeeScheduleId !== null
            || job.recipientType !== MessageTriggerRecipientType.CLIENT
            || typeof catchUp?.batchId !== "string" || !catchUp.batchId.trim()
            || typeof catchUp.predecessorDedupeKey !== "string" || !catchUp.predecessorDedupeKey.trim()) return false;
        // Stored siblings establish timing identity in either direction, including
        // terminal/inactive CARE history. Current source and authority still gate delivery.
        return !!await this.prisma.message_trigger_job.findFirst({
            where: {
                branchId: job.branchId, clientId: job.clientId, employeeScheduleId: { not: null },
                recipientType: { in: [MessageTriggerRecipientType.PRIMARY_EMPLOYEE, MessageTriggerRecipientType.SECONDARY_EMPLOYEE] },
                templateKey: { in: [MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE, MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE] },
                AND: [
                    { payload: { path: ["catchUp", "batchId"], equals: catchUp.batchId } },
                    { payload: { path: ["caregiverSourceSnapshot", "version"], equals: 1 } },
                ],
            },
            select: { id: true },
        });
    }

    private async postponeCatchUpJobUntilPredecessorCompletes(
        job: MessageTriggerJobEntity,
        resend = false,
    ): Promise<boolean> {
        const catchUp = job.payload.catchUp;
        if (!catchUp?.predecessorDedupeKey) {
            return false;
        }

        const predecessor = await this.prisma.message_trigger_job.findUnique({
            where: { dedupeKey: catchUp.predecessorDedupeKey },
            select: {
                status: true,
                scheduledFor: true,
                sentAt: true,
                canceledAt: true,
                nextAttemptAt: true,
                updatedAt: true,
            },
        });
        if (!predecessor) {
            job.cancel(MISSING_CATCH_UP_PREDECESSOR_CANCEL_REASON);
            await this.persistTriggerJobStatus(job, "persist catch-up job with missing predecessor");
            return true;
        }

        const intervalMs = catchUp.intervalMinutes * MS_PER_MINUTE;
        const now = Date.now();
        const predecessorReference = predecessor.status === "pending"
            || predecessor.status === "processing"
            || predecessor.status === "dispatching"
            ? predecessor.nextAttemptAt ?? predecessor.scheduledFor
            : predecessor.sentAt ?? predecessor.canceledAt ?? predecessor.updatedAt;
        const earliestNextSend = new Date(predecessorReference.getTime() + intervalMs);

        if (
            predecessor.status === "pending" ||
            predecessor.status === "processing" ||
            predecessor.status === "dispatching" ||
            earliestNextSend.getTime() > now
        ) {
            if (resend) {
                // Never `pending` under a manual resend (see deferOrReturnToNeedsSetup);
                // `scheduledFor` stays as it was.
                job.markNeedsSetup(CATCH_UP_PREDECESSOR_PENDING_REASON);
                await this.persistTriggerJobStatus(job, "return resent catch-up job to needs_setup");
                return true;
            }
            const retryAt = new Date(Math.max(earliestNextSend.getTime(), now + intervalMs));
            job.status = "pending";
            if (isCaregiverTriggerTemplate(job.templateKey) || await this.hasStoredMixedClientCatchUpBatch(job)) {
                // CARE and proven mixed CLIENT slots are canonical chain identity.
                // Waiting is operational eligibility and consumes no attempt.
                job.nextAttemptAt = retryAt;
            } else {
                job.scheduledFor = retryAt;
                job.nextAttemptAt = null;
            }
            await this.persistTriggerJobStatus(job, "postpone catch-up job for predecessor");
            return true;
        }

        return false;
    }

    private async processStaleRule(rule: MessageTriggerRuleEntity): Promise<void> {
        if (!rule.branchId) return;
        await this.refreshReceiptChildren(rule.branchId, { ruleId: rule.id });
        const automaticRule = !isManualMessageTriggerRule(rule);
        if (automaticRule && (!this.messageAutomationActivationService || !this.messageAutomationBranchLockService)) {
            throw new ServiceUnavailableException("Message automation activation is not configured");
        }
        const reconcile = async (transaction?: Prisma.TransactionClient): Promise<void> => {
            // Disabled branches must drain their stale markers as well: leaving
            // them in the oldest bounded page would block every other branch.
            const parentEnabled = !automaticRule || await this.messageAutomationActivationService!.getTriggerDispatchEnabled(rule.branchId!, transaction);

            const readUpdatedAt = rule.updatedAt;
            const canceled = await this.jobRepository.cancelPendingForRuleGeneration(
                rule.branchId!,
                rule.id,
                readUpdatedAt,
                true,
                !parentEnabled ? MESSAGE_AUTOMATION_PARENT_DISABLED_REASON : rule.isActive ? "규칙 재생성" : "Rule deactivated",
                { ...(parentEnabled && rule.isActive && rule.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE
                    ? { preserveReceiptRecoveryChild: true } : {}), needsSetup: !parentEnabled || !rule.isActive ? "all"
                    : rule.offsetType !== MessageTriggerOffsetType.IMMEDIATE
                        && rule.eventType !== MessageTriggerEventType.EMPLOYEE_ASSIGNED ? "within_window" : undefined },
                transaction,
            );
            // Another worker may have already rebuilt and cleared this generation.
            // Never rebuild or clear a newer generation.
            if (canceled === null) return;

            if (parentEnabled && rule.isActive) {
                await this.rebuildJobsForRule(rule.branchId, rule, false, transaction);
            }

            await this.ruleRepository.clearJobsStaleIfUnchanged(rule.id, readUpdatedAt, transaction);
        };

        if (automaticRule) {
            await this.messageAutomationBranchLockService!.runExclusive(rule.branchId, (transaction) => reconcile(transaction));
            return;
        }
        await reconcile();
    }

    private async reconcileRuleGenerationAfterMutation(
        branchId: string,
        ruleId: string,
    ): Promise<MessageTriggerRuleEntity | null> {
        try {
            const staleRule = await this.ruleRepository.findById(branchId, ruleId);
            if (!staleRule || !staleRule.jobsStale) return staleRule;

            await this.processStaleRule(staleRule);
            return await this.ruleRepository.findById(branchId, ruleId);
        } catch (error) {
            // Rule persistence and its durable stale marker already succeeded.
            // Treat every post-write reconciliation read/write as best effort so
            // a transient repository failure cannot invite a duplicate retry.
            // The scheduler will recover the still-stale generation.
            this.logger.error(
                `[Message Automation] Failed to reconcile trigger rule ${ruleId} after mutation`,
                error instanceof Error ? error.stack : String(error),
            );
            return null;
        }
    }

    private async processStaleRuleRebuilds(): Promise<void> {
        const staleRules = await this.ruleRepository.findStaleRules(10);

        for (const rule of staleRules) {
            try {
                await this.processStaleRule(rule);
            } catch (error) {
                this.logger.error(
                    `[Message Automation] Failed to process stale trigger rule ${rule.id}`,
                    error instanceof Error ? error.stack : String(error),
                );
            }
        }
    }

    private async recoverApprovedBranches(): Promise<void> {
        const candidates = await this.ruleRepository.findInactiveDefaultRules(50);
        if (candidates.length === 0) return;

        const branchIds = [
            ...new Set(candidates.map((rule) => rule.branchId).filter((id): id is string => !!id)),
        ];
        const approvedBranches =
            await this.messageSenderApprovalService.getApprovedBranches(branchIds);

        for (const rule of candidates) {
            if (!rule.branchId) {
                continue;
            }

            const approvedAt = approvedBranches.get(rule.branchId);
            if (approvedAt === undefined) {
                continue;
            }

            // 규칙 관리는 승인 후에만 가능하므로, 승인 전 비활성화 기록만 cleanup patch가 만든 상태로 본다.
            if (approvedAt !== null && rule.updatedAt >= approvedAt) {
                continue;
            }

            try {
                const nextState: UpsertRuleParams = {
                    name: rule.name,
                    isActive: true,
                    eventType: rule.eventType,
                    offsetType: rule.offsetType,
                    offsetDays: rule.offsetDays,
                    sendTime: rule.sendTime,
                    recipientType: rule.recipientType,
                    templateKey: rule.templateKey,
                    targetClientStatus: rule.targetClientStatus,
                    retryOnFailure: rule.retryOnFailure,
                };
                await this.runRuleTemplateMutation(rule.branchId!, nextState, async (transaction) => {
                    rule.update({ isActive: true });
                    await this.ruleRepository.update(rule.branchId!, rule, transaction);
                    await this.ruleRepository.markJobsStale(rule.branchId!, rule.id, transaction);
                });
            } catch (error) {
                this.logger.error(
                    `[Message Automation] Failed to recover approved default trigger rule ${rule.id}`,
                    error instanceof Error ? error.stack : String(error),
                );
            }
        }
    }

    private async reclaimStaleProcessingJobs(): Promise<void> {
        const cutoff = new Date(Date.now() - TRIGGER_JOB_PROCESSING_RECLAIM_MS);
        const stale = await this.jobRepository.findStaleProcessingSystemScope(cutoff);
        if (stale.length === 0) {
            return;
        }

        const sentIds = await this.messageLogRepository.findSentTriggerJobIdsSystemScope(
            stale.map((job) => job.id),
        );
        const logRepository = this.messageLogRepository as IMessageLogRepository & {
            findUncertainTriggerJobIdsSystemScope?: (jobIds: string[]) => Promise<Set<string>>;
        };
        const uncertainIds = typeof logRepository.findUncertainTriggerJobIdsSystemScope === "function"
            ? await logRepository.findUncertainTriggerJobIdsSystemScope(stale.map((job) => job.id))
            : new Set<string>();
        for (const job of stale) {
            const snapshot = {
                status: job.status, claimToken: job.claimToken,
                updatedAt: job.updatedAt, processingDeadlineAt: job.processingDeadlineAt,
            };
            if (sentIds.has(job.id)) {
                job.markSent();
            } else if (uncertainIds.has(job.id)) {
                job.markFailed(SMS_PROVIDER_ACCEPTANCE_UNCERTAIN_REASON);
                try {
                    captureBackendError(new Error("Message delivery sms acceptance uncertain failed"), {
                        handled: true,
                        operation: "message-delivery:sms-acceptance-uncertain",
                    });
                } catch {
                    // Reporting must not interrupt background processing.
                }
            } else if (job.status === "dispatching") {
                // Dispatch authorization is the irreversible crossing into
                // the provider path. A worker crash after that CAS cannot
                // prove that no provider request was accepted, so never
                // re-queue the row for another send.
                job.markFailed(SMS_PROVIDER_ACCEPTANCE_UNCERTAIN_REASON);
                try {
                    captureBackendError(new Error("Message delivery sms acceptance uncertain failed"), {
                        handled: true,
                        operation: "message-delivery:sms-acceptance-uncertain",
                    });
                } catch {
                    // Reporting must not interrupt background processing.
                }
            } else if (job.status === "processing" && job.cancelReason !== null) {
                // A manual-resend claim (BJJ-444): the claim left the setup
                // reason on the row. Never `pending`: the ordinary dispatcher
                // would expire an old job. Back to '추가 정보 필요', reason kept,
                // attempts and scheduledFor untouched; the write is fenced by
                // the claim token so a newer owner is never overwritten.
                job.markNeedsSetup(job.cancelReason);
            } else {
                const hold = typeof this.jobRepository.readQuietHold === "function" ? await this.jobRepository.readQuietHold(job) : null;
                if (job.attempts === 0 && (hold || job.templateKey === MANUAL_SMS_TEMPLATE_KEY)) {
                    const prepared = await this.prisma.message_log.findFirst({ where: { branchId: job.branchId, triggerJobId: job.id,
                        provider: "aligo_sms", providerAcceptanceState: "prepared", providerCallStartedAt: null,
                        ...(job.payload.existingMessageLogId ? { id: job.payload.existingMessageLogId } : {}) } });
                    if (!prepared || !prepared.providerAcceptanceKey || !prepared.providerAcceptanceFingerprint) {
                        job.markFailed(SMS_PROVIDER_ACCEPTANCE_UNCERTAIN_REASON);
                        try {
                            captureBackendError(new Error("Message delivery sms acceptance uncertain failed"), {
                                handled: true,
                                operation: "message-delivery:sms-acceptance-uncertain",
                            });
                        } catch {
                            // Reporting must not interrupt background processing.
                        }
                    } else {
                        job.status = "pending";
                        job.nextAttemptAt = job.nextAttemptAt ?? hold?.releaseAt ?? null;
                    }
                } else {
                    const policy = await this.getDispatchTimingPolicy(job.branchId);
                    job.defer("transient", "Reclaimed stale processing job", policy.triggerRetryIntervalMinutes * 60_000);
                }
            }
            if (await this.jobRepository.reclaimWithClaimFence(job, snapshot)) {
                job.claimToken = null;
                job.processingDeadlineAt = null;
            }
        }
    }

    private async cancelExpiredManualJob(job: MessageTriggerJobEntity, reason: string): Promise<void> {
        const branchId = job.branchId;
        if (!branchId || !this.messageAutomationBranchLockService) throw new ServiceUnavailableException("Manual expiry lock is unavailable");
        if (!Number.isSafeInteger(job.payload.existingMessageLogId)) throw new AgentAutomationDispatchUncertainError();
        const canceledAt = await this.messageAutomationBranchLockService.runExclusive(branchId, async transaction => {
            const current = await transaction.message_trigger_job.findFirst({ where: { id: job.id, branchId } });
            const holder = await transaction.message_trigger_rule.findFirst({ where: { id: job.ruleId, branchId,
                templateKey: MANUAL_SMS_TEMPLATE_KEY, isActive: false, groupId: null, deletedAt: null, retryOnFailure: false, jobsStale: false } });
            const log = await transaction.message_log.findFirst({ where: { id: job.payload.existingMessageLogId, branchId,
                triggerJobId: job.id, provider: "aligo_sms", providerAcceptanceState: "prepared", providerCallStartedAt: null } });
            const now = new Date(Date.now());
            if (!holder || !current || current.status !== "processing" || !job.claimToken || !job.processingDeadlineAt
                || current.claimToken !== job.claimToken || current.processingDeadlineAt?.getTime() !== job.processingDeadlineAt.getTime()
                || job.processingDeadlineAt <= now || current.attempts !== 0
                || agentAutomationConcreteJobDigest(current) !== agentAutomationConcreteJobDigest(job)
                || !log || log.status !== "pending" || log.attempts !== 0 || log.providerAcceptedAt !== null || log.aligoMid !== null) {
                throw new AgentAutomationDispatchUncertainError();
            }
            const variables = this.toStringRecord(log.variables);
            let fingerprint: Record<string, unknown>;
            try {
                const parsed: unknown = JSON.parse(variables["manualQueueFingerprintInput"] ?? "");
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid manual fingerprint");
                fingerprint = parsed as Record<string, unknown>;
            } catch { throw new AgentAutomationDispatchUncertainError(); }
            const requestKey = variables["manualQueueRequestKey"];
            const ordinal = Number(variables["manualQueueOrdinal"]);
            const count = Number(variables["manualQueueCount"]);
            const rootKey = requestKey ? buildSmsProviderAcceptanceKey("manual", `${branchId}:${requestKey}`) : null;
            const expectedKey = rootKey && Number.isSafeInteger(ordinal) && ordinal >= 0
                ? ordinal === 0 ? rootKey : buildSmsProviderAcceptanceKey("manual", `${rootKey}:ordinal:${ordinal}`) : null;
            if (!expectedKey || log.providerAcceptanceKey !== expectedKey || !log.providerAcceptanceFingerprint
                || job.dedupeKey !== `manual-sms:${branchId}:${expectedKey}` || String(ordinal) !== variables["manualQueueOrdinal"]
                || !Number.isSafeInteger(count) || ordinal >= count || variables["origin"] !== "ADMIN_DIRECT"
                || variables["manualQueueMode"] !== "internal" || variables["manualQueueStatus"] !== "queued"
                || fingerprint["branchId"] !== branchId || fingerprint["message"] !== job.payload.messageBody
                || typeof fingerprint["receiver"] !== "string" || !fingerprint["receiver"].split(",").includes(job.recipientPhone!)
                || fingerprint["title"] !== (job.payload.templateVariables["title"]?.trim() || null)
                || fingerprint["msgType"] !== (job.payload.templateVariables["msgType"] ?? "AUTO")
                || fingerprint["testMode"] !== (job.payload.templateVariables["testMode"] === "true")
                || buildSmsProviderAcceptanceFingerprint(fingerprint) !== log.providerAcceptanceFingerprint
                || log.recipientPhone !== job.recipientPhone || log.receiver !== job.recipientPhone
                || log.messageBody !== job.payload.messageBody || log.clientId !== job.clientId) throw new AgentAutomationDispatchUncertainError();
            const canceledJob = await transaction.message_trigger_job.updateMany({
                where: { id: job.id, branchId, status: "processing", claimToken: job.claimToken,
                    processingDeadlineAt: job.processingDeadlineAt, updatedAt: current.updatedAt, attempts: 0,
                    ruleId: current.ruleId, templateKey: current.templateKey, dedupeKey: current.dedupeKey,
                    clientId: current.clientId, employeeScheduleId: current.employeeScheduleId,
                    recipientType: current.recipientType, recipientPhone: current.recipientPhone,
                    scheduledFor: current.scheduledFor, payload: { equals: current.payload as Prisma.InputJsonValue } },
                data: { status: "canceled", cancelReason: reason, canceledAt: now,
                    nextAttemptAt: null, claimToken: null, processingDeadlineAt: null },
            });
            if (canceledJob.count !== 1) throw new AgentAutomationDispatchUncertainError();
            const canceledLog = await transaction.message_log.updateMany({
                where: { id: log.id, branchId, triggerJobId: job.id, provider: "aligo_sms", status: "pending", attempts: 0,
                    providerAcceptanceKey: expectedKey, providerAcceptanceFingerprint: log.providerAcceptanceFingerprint,
                    providerAcceptanceState: "prepared", providerCallStartedAt: null, providerAcceptedAt: null, aligoMid: null,
                    updatedAt: log.updatedAt, variables: { equals: log.variables as Prisma.InputJsonValue } },
                data: { status: "failed", nextRetryAt: null, errorMessage: reason,
                    variables: { ...log.variables as Prisma.JsonObject, manualQueueStatus: "canceled", manualQueueReason: reason } },
            });
            if (canceledLog.count !== 1) throw new AgentAutomationDispatchUncertainError();
            return now;
        });
        // 커밋이 끝난 뒤에만 메모리 상태를 terminal 결과에 맞춘다.
        job.cancel(reason);
        job.canceledAt = canceledAt;
        job.nextAttemptAt = null;
        job.claimToken = null;
        job.processingDeadlineAt = null;
    }

    private async persistTriggerJobStatus(
        job: MessageTriggerJobEntity,
        action: string,
    ): Promise<void> {
        try {
            await this.jobRepository.update(job);
        } catch (error) {
            this.logger.error(
                `[Message Automation] Failed to ${action} ${job.id}`,
                error instanceof Error ? error.stack : String(error),
            );
        }
    }

    private async hasTriggerSchema(transaction?: Prisma.TransactionClient): Promise<boolean> {
        return this.automationSources.hasTriggerSchema(transaction);
    }

    private async ensureTriggerSchemaReady(): Promise<void> {
        if (!(await this.hasTriggerSchema())) {
            throw new ServiceUnavailableException(codeOnlyProblemBody("DEPENDENCY_UNAVAILABLE"));
        }
    }
}
