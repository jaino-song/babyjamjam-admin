import { serviceRecordBundleTokenFromUrl } from "@babyjamjam/shared/message/service-record-links";
import { isRecordLinkGroup, recordLinkHash, recordLinkPhone, resolveRecordLinkGroup, RECORD_LINK_GROUP_CHANGED, RECORD_LINK_GROUP_LOG_MARKER } from "./service-record-link-group-source";
import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { allowsLegacyServiceRecordLink } from "./service-record-legacy-link-target";
import { hasReconciledLegacyLinkRetry, readLegacyLinkOccurrence } from "./service-record-legacy-link-occurrence";
import { hasConflictingUnboundCaseHistory } from "./service-record-token.service";
import { resolveServiceRecordCaseTarget } from "./service-record-case-target";
import { hasApprovedRecordLinkSender, lockRecordLinkSchedule, permitsRecordLinkRecovery } from "infrastructure/database/repositories/record-link-recovery.repository";
import { loadClientServiceStatus } from "infrastructure/database/utils/client-record-completion.loader";
import { RECEIPT_RECOVERY_PREFIX } from "domain/constants/receipt-job-recovery";
import { MessageTriggerService } from "./message-trigger.service";
import { SmsTriggerDeliverySkipError, SmsTriggerPayloadEnricherRegistry } from "./sms-trigger-payload-enricher.registry";
import { isStandaloneReceiptJob, STANDALONE_RECEIPT_LOG_REFERENCE } from "domain/entities/standalone-receipt-request";
import { SERVICE_END_NOTICE_SMS_LOG_TEMPLATE_KEY } from "domain/constants/service-end-notice-message";
import { OCCURRENCE_ALREADY_ACCEPTED } from "domain/entities/message-occurrence";
import { CLIENT_TERMINATION_MESSAGE_CANCEL_REASON, isClientServiceDateMessageRule } from "domain/constants/message-automation-policy";
import { maskSmsRecipient } from "infrastructure/config/outbound-recipient-policy";
import { normalizePhone } from "application/utils/normalize-phone";
import { AligoDefaultSenderPolicyService } from "./aligo-default-sender-policy.service";
import { parseMessageQuietHold, publicMessageVariables, type MessageQuietHold } from "domain/message-policy-evaluator";
import { isSelectedMessageJobExpired } from "./message-trigger-recipes";
import { MessageQuietHoursService, isQuietHoursCanceled, recordQuietHoursRefusal, runSmsQuietHoursAdmission, QUIET_HOURS_CANCEL_REASON, QUIET_HOURS_DEFER_REASON } from "./message-quiet-hours.service";
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException } from "@nestjs/common";
import type { message_trigger_job, Prisma } from "@prisma/client";
import { codeOnlyProblemBody, problemBody } from "application/utils/problem-bodies";
import { SystemSettingService } from "./system-setting.service";
import { AligoService } from "application/services/aligo.service";
import { MessageSenderApprovalService } from "application/services/message-sender-approval.service";
import { MessageAutomationActivationService, type AutomaticRetryRulePolicy } from "application/services/message-automation-activation.service";
import {
    RULE_RETRY_DISABLED_REASON,
    TARGET_CLIENT_STATUS_MISMATCH_REASON,
    targetClientStatusAllowsSend,
} from "application/policies/message-trigger-target-client-status.policy";
import { SmsAutomationSafeguardService, smsAutomationSafeguardReason } from "application/services/sms-automation-safeguard.service";
import { AgentAutomationJobAuthorityService } from "application/services/agent-automation-job-authority.service";
import { SmsTriggerDeliveryService, type SmsTriggerDeliverySnapshot } from "application/services/sms-trigger-delivery.service";
import { parseKstSchedule } from "application/utils/kst-schedule";
import {
    MessageLogEntity,
    isRetryFamilyBlocker,
    withoutAligoHistoryBookkeeping,
    SMS_MANUAL_PROVIDER_REJECTED_RETRY_SAFETY,
    SMS_PARTIAL_RETRY_SAFETY,
} from "domain/entities/message-log.entity";
import {
    MESSAGE_LOG_REPOSITORY,
    IMessageLogRepository,
    MessageRetryInvocation,
} from "domain/repositories/message-log.repository.interface";
import {
    buildSmsProviderAcceptanceFingerprint,
    buildSmsProviderAcceptanceKey,
    SmsProviderAcceptanceService,
    SmsOccurrenceBlockedError,
    SmsProviderReconciliationInput,
} from "./sms-provider-acceptance.service";
import {
    classifySmsProviderRejection,
    classifySmsProviderOutcome,
    countSmsRecipients,
    isSmsPreSendError,
} from "./sms-provider-outcome.service";
import { isKnownFailure } from "./sms-carrier-check-classifier";
import { ALIGO_HISTORY_NO_SUBSCRIBER_REASON } from "./sms-history-reconciliation.lookup";
import { ALIGO_HISTORY_ACTOR } from "./sms-history-reconciliation.service";
import { readAutomationRetrySeal, type AutomationRetrySealState } from "./automation-retry-seal";
import { MessageTriggerJobEntity, type MessageTriggerJobPayload, type MessageTriggerJobStatus } from "domain/entities/message-trigger-job.entity";
import { isCaregiverTriggerTemplate, MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY } from "domain/constants/agent-automation-storage";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import { getEffectiveClientServiceStatus } from "domain/repositories/client.repository.interface";
import { SERVICE_STATUS } from "domain/value-objects/service-status.vo";
import { SERVICE_RECORD_LINK_PRE_BOOKING_REASON, SERVICE_RECORD_LINK_RESCHEDULED_REASON, SERVICE_RECORD_LINK_RULE_ID, SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY } from "domain/constants/service-record-link-message";
import {
    isServiceRecordReminderLogTemplateKey,
    isServiceRecordReminderRuleId,
    SERVICE_RECORD_REMINDER_RETRY_REFUSED_REASON,
} from "domain/constants/service-record-reminder-message";
import { MESSAGE_TRIGGER_JOB_REPOSITORY, IMessageTriggerJobRepository } from "domain/repositories/message-trigger-job.repository.interface";
import { isManualMessageTriggerJob } from "domain/constants/message-trigger-job-ownership";

const INVALID_RETRY_SCHEDULE_REASON =
    "예약 발송 일시 형식이 올바르지 않아 재시도하지 않았습니다. 예약일과 예약시간을 확인해 주세요.";
const PARTIAL_RETRY_SUPERSEDED_REASON =
    "부분 발송 결과의 실패 수신자를 식별할 수 없어 자동 재전송을 중단했습니다. 수신자별로 확인 후 수동 발송해 주세요.";
const UNCERTAIN_RETRY_SUPERSEDED_REASON =
    "문자 발송 결과가 불확실하여 자동 재전송을 중단했습니다. 제공자 이력 확인 후 수동 확인이 필요합니다.";
const AUTOMATION_RETRY_SEAL_INVALID_REASON =
    "자동 문자 권한 증거가 현재 작업과 일치하지 않아 자동 재전송을 중단했습니다. 작업을 다시 검토해 주세요.";
const CLIENT_PHONE_CHANGED_RETRY_REASON =
    "고객 전화번호가 변경되어 이전 번호로 자동 재발송하지 않았습니다";
const MIN_READDRESSED_RETRY_RECHECK_MS = 60_000;

export class SmsRetryTimingPolicyUnavailableError extends ServiceUnavailableException {
    constructor() {
        super("SMS retry timing policy is unavailable");
    }
}

export class SmsRetryApprovalUnavailableError extends ServiceUnavailableException {
    constructor(cause: unknown) {
        super("SMS retry sender approval is unavailable");
        this.cause = cause;
    }
}

function isSenderApprovalDenial(error: unknown): boolean {
    return error instanceof ForbiddenException || error instanceof NotFoundException;
}

function hasPositiveNonDeliveryEvidence(log: MessageLogEntity): boolean {
    switch (log.providerAcceptanceState) {
        case "prepared":
            return log.providerCallStartedAt === null;
        case "rejected":
            return true;
        case "reconciled_not_delivered":
            return !!log.providerReconciledBy && (log.providerReconciledBy !== ALIGO_HISTORY_ACTOR
                || log.providerReconciliationReason === ALIGO_HISTORY_NO_SUBSCRIBER_REASON);
        case "accepted": {
            if (log.carrierResultState !== "failed" || !Array.isArray(log.carrierResults) || log.carrierResults.length === 0) return false;
            for (const result of log.carrierResults) {
                if (!result || typeof result !== "object" || Array.isArray(result)) return false;
                const { receiver, smsState, sendDate, verdict, exclusive } = result as Record<string, unknown>;
                if (exclusive !== true || typeof receiver !== "string" || (sendDate !== null && typeof sendDate !== "string")) return false;
                // The classifier also assigns failure to unknown final states.
                if (verdict !== "failure" || typeof smsState !== "string" || !isKnownFailure(smsState)) return false;
            }
            return true;
        }
        default:
            return false;
    }
}

interface RetrySchedule {
    scheduledDate?: string;
    scheduledTime?: string;
    scheduledAtMs: number | null;
}

type ManualRecipientBinding = { kind: "CLIENT" | "CAREGIVER"; id: number; phone: string };

type AutomaticRetryBoundary =
    | { kind: "terminal"; log: MessageLogEntity }
    | { kind: "claimed"; log: null }
    | {
        kind: "ready";
        schedule: RetrySchedule;
        retryLog: MessageLogEntity;
        providerAttempt: MessageLogEntity;
        retryDelayMs: number;
        authorizedSnapshot?: Readonly<SmsTriggerDeliverySnapshot>;
    };

type AutomaticRetryAuthorityState =
    | Extract<AutomationRetrySealState, { kind: "legacy" | "invalid" }>
    | (Extract<AutomationRetrySealState, { kind: "valid" }> & {
        snapshot: Readonly<SmsTriggerDeliverySnapshot>;
    });

type AutomaticRetrySource =
    | Extract<AutomationRetrySealState, { kind: "invalid" }>
    | { kind: "job"; row: message_trigger_job; job: MessageTriggerJobEntity };

type ClientRetryPhone =
    | { kind: "unchanged" | "supersede" | "unconfirmed" }
    | { kind: "readdress"; receiver: string };

// The branch-scoped adapter supports a transaction for this read.
interface SmsRetryLogRepository extends IMessageLogRepository {
    findRetryFamilyInBranch(branchId: string, id: number, transaction?: Prisma.TransactionClient): Promise<MessageLogEntity[]>;
}

@Injectable()
export class SmsRetryService {
    private readonly logger = new Logger(SmsRetryService.name);
    private readonly quietDeferredLogs = new WeakSet<MessageLogEntity>();

    constructor(
        @Inject(MESSAGE_LOG_REPOSITORY)
        private readonly logRepository: SmsRetryLogRepository,
        private readonly aligoService: AligoService,
        private readonly messageSenderApprovalService: MessageSenderApprovalService,
        @Optional()
        private readonly acceptanceService?: SmsProviderAcceptanceService,
        @Optional()
        private readonly messageAutomationActivationService?: MessageAutomationActivationService,
        @Optional()
        private readonly automationAuthority?: AgentAutomationJobAuthorityService,
        @Optional()
        private readonly smsTriggerDeliveryService?: SmsTriggerDeliveryService,
        @Optional()
        @Inject(MESSAGE_TRIGGER_JOB_REPOSITORY)
        private readonly jobRepository?: IMessageTriggerJobRepository,
        // Required in production (no @Optional): the safeguard must never fail open.
        private readonly smsAutomationSafeguard?: SmsAutomationSafeguardService,
        // Nest injection is mandatory; legacy direct callers fail closed at timing lookup.
        private readonly systemSettingService?: SystemSettingService,
        private readonly quietHours?: MessageQuietHoursService,
        private readonly defaultSender?: AligoDefaultSenderPolicyService,
        @Optional() private readonly messageTriggers?: MessageTriggerService,
        // The caregiver reminders are re-checked through their own enricher; absent means a reminder is never re-sent.
        @Optional() private readonly enricherRegistry?: SmsTriggerPayloadEnricherRegistry,
    ) {}

    async getRetryDelayMs(branchId: string | null): Promise<number> {
        if (!branchId || !this.systemSettingService) throw new SmsRetryTimingPolicyUnavailableError();
        try {
            const { configuration } = await this.systemSettingService.getMessageAutomationPolicyConfig(branchId);
            return configuration.smsRetryIntervalMinutes * 60 * 1000;
        } catch {
            throw new SmsRetryTimingPolicyUnavailableError();
        }
    }

    async retryById(branchId: string, logId: number): Promise<MessageLogEntity> {
        const sourceLog = await this.logRepository.findByIdInBranch(branchId, logId);
        if (!sourceLog || sourceLog.provider !== "aligo_sms") {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }

        if (sourceLog.status !== "failed") {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }

        if (sourceLog.isPartialProviderOutcome()) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }
        if (sourceLog.isProviderOutcomeUncertain()) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }
        // A prior retry attempt of this source ended without an accountable
        // outcome (partial batch or unclassified provider result). The
        // attempt row carries the marker, and the source row is fenced with
        // the same durable retrySafety value; refuse the whole-list resend
        // either way.
        if (sourceLog.variables["retrySafety"] === "uncertain") {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }
        if (sourceLog.providerAcceptanceState === "reconciled_delivered") {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }
        // A retired unsent draft is outdated: the job may still send a current version, and
        // a resend of this unlinked draft would not count as a manual send.
        if (sourceLog.providerAcceptanceState === "prepared" && sourceLog.variables["supersededTriggerJobId"] !== undefined) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }

        if (
            sourceLog.errorMessage === SERVICE_RECORD_LINK_RESCHEDULED_REASON
            || sourceLog.errorMessage === SERVICE_RECORD_LINK_PRE_BOOKING_REASON
        ) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }

        const family = await this.logRepository.findRetryFamilyInBranch(branchId, sourceLog.id);
        if (family.some(log => isQuietHoursCanceled(log)
            || (log.id !== sourceLog.id && isRetryFamilyBlocker(log) && !hasReconciledLegacyLinkRetry(log, family)))) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }

        if (
            sourceLog.templateKey === SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY
            && await this.logRepository.hasNewerServiceRecordSmsInBranch(branchId, sourceLog)
        ) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }

        const retryLog = await this.retry(sourceLog, "manual");
        if (!retryLog) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }

        // Project only the public response. Persisted retry/resume provenance
        // stays on the original entity; keep the response's class and fields.
        return Object.assign(MessageLogEntity.create({
            provider: retryLog.provider, templateKey: retryLog.templateKey,
            receiver: retryLog.receiver, messageBody: retryLog.messageBody, variables: {},
        }), retryLog, { variables: publicMessageVariables(retryLog.variables) });
    }

    private async standaloneRetrySnapshot(
        log: MessageLogEntity,
        transaction?: Prisma.TransactionClient,
        verified?: Readonly<SmsTriggerDeliverySnapshot>,
    ): Promise<Readonly<SmsTriggerDeliverySnapshot> | undefined> {
        const marked = Object.prototype.hasOwnProperty.call(log.variables, STANDALONE_RECEIPT_LOG_REFERENCE);
        if (!marked && log.templateKey !== SERVICE_END_NOTICE_SMS_LOG_TEMPLATE_KEY) return undefined;
        const job = log.branchId && log.triggerJobId && this.jobRepository
            ? await this.jobRepository.findByIdInBranch(log.branchId, log.triggerJobId, transaction) : null;
        if (!marked && (!job || !isStandaloneReceiptJob(job))) return undefined;
        if (!job || !isStandaloneReceiptJob(job) || job.status === "canceled" || !this.smsTriggerDeliveryService) {
            throw new SmsTriggerDeliverySkipError("standalone_receipt_retry_unusable");
        }
        const snapshot = await this.smsTriggerDeliveryService.resolveStandaloneLogRetry(job, log, verified);
        if (transaction) await this.smsTriggerDeliveryService.validateStandaloneHandoff(job, snapshot, transaction);
        return snapshot;
    }

    private async standaloneSenderApproved(branchId: string, tx: Prisma.TransactionClient): Promise<boolean> {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM "branch" WHERE id = ${branchId}::uuid AND is_active
                AND sms_sender_approval_status = 'approved' FOR SHARE
        `;
        return rows.length === 1;
    }

    private async stopStandaloneRetry(log: MessageLogEntity, tx?: Prisma.TransactionClient): Promise<void> {
        log.markRetrySuperseded("standalone_receipt_retry_unusable");
        await this.logRepository.update(log, tx);
    }

    async retry(
        sourceLog: MessageLogEntity,
        invocation: MessageRetryInvocation = "manual",
        leaseHeld?: () => boolean,
    ): Promise<MessageLogEntity | null> {
        if (leaseHeld && !leaseHeld()) return sourceLog;
        if (isQuietHoursCanceled(sourceLog)) return sourceLog;
        const grouped = await this.isGroupedRetrySource(sourceLog);
        if (grouped && (!sourceLog.branchId || !this.quietHours)) return null;
        if (sourceLog.variables["quietHoursDisposition"] === "DEFER") {
            if (sourceLog.status === "pending" && sourceLog.providerAcceptanceState === "prepared"
                && sourceLog.providerCallStartedAt === null && sourceLog.providerAcceptedAt === null && sourceLog.aligoMid === null
                && ["manual", "automatic"].includes(sourceLog.variables["retryInvocation"] ?? "")) {
                return this.resumeQuietRetry(sourceLog, invocation, leaseHeld, grouped);
            }
            // 실제 거절 이후에는 안정된 quiet 이력을 보존한 채 기존 재시도 경로를 따른다.
            // 그 외 pending/시작됨/불확실/수락됨 상태를 새 시도로 되살리지 않는다.
            if (sourceLog.status !== "failed" || sourceLog.providerAcceptanceState !== "rejected") return sourceLog;
        }
        // A caregiver reminder is sent again only while it is still right to send (checked again at each place below).
        if (isServiceRecordReminderLogTemplateKey(sourceLog.templateKey) && !await this.permitsReminderRetry(sourceLog)) {
            if (invocation !== "automatic") throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            await this.supersedeRefusedReminderRetry(sourceLog);
            return sourceLog;
        }
        if (grouped && !this.hasConfirmedRecordLinkRejection(sourceLog)) return null;
        if (invocation === "automatic" && sourceLog.variables["origin"] === "ADMIN_DIRECT"
            && sourceLog.variables["manualQueueMode"] === "internal") return sourceLog;
        if (sourceLog.templateKey === SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY) {
            const client = await this.logRepository.findServiceRecordLinkClientState(sourceLog);
            if (client && getEffectiveClientServiceStatus(client.serviceStatus, client.startDate, client.endDate, client.bookingConfirmedAt) === "pre_booking") {
                if (invocation === "automatic") {
                    // A transport attempt remains terminal on a later 예약 전 block.
                    // Ending its transport retry does not enroll canceled-link recovery.
                    if (this.jobRepository && sourceLog.branchId && sourceLog.triggerJobId) {
                        await this.jobRepository.cancelFailedServiceRecordLinkJobForPreBooking(
                            sourceLog.triggerJobId,
                            sourceLog.branchId,
                        );
                    }
                    sourceLog.markRetrySuperseded(SERVICE_RECORD_LINK_PRE_BOOKING_REASON);
                    await this.logRepository.update(sourceLog);
                    return sourceLog;
                }
                throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                    pointer: "/id",
                    code: "INVALID_VALUE",
                    detail: "예약 전 고객에게는 제공기록지 링크를 보낼 수 없습니다",
                    location: "path",
                }));
            }
        }
        if (
            invocation === "automatic"
            && sourceLog.branchId
            && sourceLog.triggerJobId
            && !this.messageAutomationActivationService
        ) {
            throw new ServiceUnavailableException("Message automation retry fence is not configured");
        }
        if (
            invocation === "automatic"
            && this.messageAutomationActivationService
            && sourceLog.branchId
            && sourceLog.triggerJobId
        ) {
            const boundary = await this.messageAutomationActivationService.runAutomaticRetryIfEnabled(
                sourceLog.branchId,
                sourceLog.triggerJobId,
                async (transaction, rulePolicy): Promise<AutomaticRetryBoundary> => {
                    if (!await this.permitsRecordLinkRetry(sourceLog, transaction, invocation)) {
                        await this.retireRefusedAutomaticLegacyRecordLinkRetry(sourceLog, transaction, invocation, grouped);
                        return { kind: "claimed", log: null };
                    }
                    if (!await this.permitsReminderRetry(sourceLog, transaction)) {
                        await this.supersedeRefusedReminderRetry(sourceLog, transaction);
                        return { kind: "terminal", log: sourceLog };
                    }
                    const policySkip = await this.supersedeForRulePolicy(transaction, sourceLog, rulePolicy);
                    if (policySkip) return { kind: "terminal", log: policySkip };

                    // Send-time safeguard: an automatic retry is as automatic as
                    // the first send. Superseding (no retry row) leaves nothing
                    // to reschedule, so a blocked log cannot hot-loop.
                    const safeguardSkip = await this.supersedeForSmsSafeguard(sourceLog, transaction);
                    if (safeguardSkip) return { kind: "terminal", log: safeguardSkip };

                    if (sourceLog.isPartialProviderOutcome()) {
                        sourceLog.markRetrySuperseded(PARTIAL_RETRY_SUPERSEDED_REASON);
                        await this.logRepository.update(sourceLog, transaction);
                        return { kind: "terminal", log: sourceLog };
                    }

                    const schedule = this.parseRetrySchedule(sourceLog);
                    if (!schedule) {
                        sourceLog.markRetrySuperseded(INVALID_RETRY_SCHEDULE_REASON);
                        await this.logRepository.update(sourceLog, transaction);
                        return { kind: "terminal", log: sourceLog };
                    }

                    const retrySource = await this.readAutomaticRetrySource(transaction, sourceLog);
                    const phone = await this.readClientRetryPhone(transaction, sourceLog, retrySource);
                    if (phone.kind === "supersede" || phone.kind === "unconfirmed") {
                        sourceLog.markRetrySuperseded(CLIENT_PHONE_CHANGED_RETRY_REASON);
                        await this.logRepository.update(sourceLog, transaction);
                        return { kind: "terminal", log: sourceLog };
                    }

                    const retryAuthority = await this.verifyAutomaticRetryAuthority(transaction, sourceLog, true, retrySource);
                    const retryDelayMs = await this.getRetryDelayMs(sourceLog.branchId);
                    const retryDraft = this.createRetryAttempt(sourceLog, retryDelayMs, phone);
                    if (retryAuthority.kind === "valid") {
                        this.applyAuthorizedSnapshot(retryDraft, retryAuthority.snapshot);
                    }
                    if (phone.kind === "readdress") {
                        const decision = await this.readReaddressedRetryAdmission(retryDraft, transaction);
                        if (decision.action === "DEFER") {
                            // Recheck policy on the source without inserting or consuming a retry attempt.
                            const nextRetryAt = new Date(Math.min(
                                decision.reevaluateAt.getTime(),
                                Date.now() + Math.max(retryDelayMs, MIN_READDRESSED_RETRY_RECHECK_MS),
                            ));
                            const moved = await transaction.message_log.updateMany({
                                where: { id: sourceLog.id, branchId: sourceLog.branchId, status: sourceLog.status,
                                    nextRetryAt: sourceLog.nextRetryAt, updatedAt: sourceLog.updatedAt },
                                data: { nextRetryAt },
                            });
                            return moved.count === 1 ? { kind: "terminal", log: sourceLog } : { kind: "claimed", log: null };
                        }
                    } else {
                        await this.checkQuietRetryBeforeStart(sourceLog, transaction);
                    }
                    const retryStart = await this.logRepository.startRetryAttempt(
                        sourceLog,
                        retryDraft,
                        invocation,
                        transaction,
                    );
                    if (retryStart.kind === "lost") return { kind: "claimed", log: null };
                    if (retryStart.kind === "suppressed") return { kind: "terminal", log: retryStart.log };
                    const retryLog = retryStart.log;

                    if (retryAuthority.kind === "invalid") {
                        retryLog.markRetrySuperseded(AUTOMATION_RETRY_SEAL_INVALID_REASON);
                        await this.logRepository.update(retryLog, transaction);
                        return { kind: "terminal", log: retryLog };
                    }

                    try {
                        await this.messageSenderApprovalService.ensureApproved(retryLog.branchId ?? sourceLog.branchId!, transaction);
                    } catch (approvalError) {
                        if (!isSenderApprovalDenial(approvalError)) throw new SmsRetryApprovalUnavailableError(approvalError);
                        const reason = approvalError instanceof Error ? approvalError.message : String(approvalError);
                        retryLog.status = "failed";
                        retryLog.errorMessage = reason;
                        retryLog.attempts += 1;
                        retryLog.lastAttemptAt = new Date(Date.now());
                        retryLog.nextRetryAt = null;
                        await this.logRepository.update(retryLog, transaction);
                        return { kind: "terminal", log: retryLog };
                    }

                    const providerAttempt = await this.admitRetry(sourceLog, retryLog, transaction, invocation, leaseHeld);
                    if (!providerAttempt) return { kind: "terminal", log: retryLog };
                    return {
                        kind: "ready",
                        schedule,
                        retryLog,
                        providerAttempt,
                        retryDelayMs,
                        ...(retryAuthority.kind === "valid" ? { authorizedSnapshot: retryAuthority.snapshot } : {}),
                    };
                },
            );
            if (!boundary.applies) {
                // Manual receipt/SR jobs use the existing retry path even when
                // the automation parent is disabled.
            } else {
                if (!boundary.allowed || !boundary.value) return null;
                if (boundary.value.kind === "terminal") return this.quietDeferredLogs.has(boundary.value.log)
                    ? this.logRepository.findByIdInBranch(sourceLog.branchId!, boundary.value.log.id) : boundary.value.log;
                if (boundary.value.kind === "claimed") return null;
                return this.sendRetryAttempt(
                    sourceLog,
                    boundary.value.schedule,
                    boundary.value.retryLog,
                    boundary.value.providerAttempt,
                    invocation,
                    boundary.value.retryDelayMs,
                    boundary.value.authorizedSnapshot,
                );
            }
        }

        // Automatic retries of jobs the activation boundary does not own
        // (AI-agent SMS) reach here; admin-direct jobs pass inside the check.
        if (invocation === "automatic") {
            const safeguardSkip = await this.supersedeForSmsSafeguard(sourceLog);
            if (safeguardSkip) return safeguardSkip;
        }

        if (sourceLog.isPartialProviderOutcome()) {
            sourceLog.markRetrySuperseded(PARTIAL_RETRY_SUPERSEDED_REASON);
            await this.logRepository.update(sourceLog);
            this.logger.warn(
                `[Retry] Skipped partial SMS log ${sourceLog.id}; recipient-level verification is required`,
            );
            return sourceLog;
        }

        const schedule = this.parseRetrySchedule(sourceLog);
        if (!schedule) {
            sourceLog.markRetrySuperseded(INVALID_RETRY_SCHEDULE_REASON);
            await this.logRepository.update(sourceLog);
            this.logger.warn(`[Retry] SMS log ${sourceLog.id} has an invalid historical schedule; retry stopped`);
            return sourceLog;
        }

        let standaloneSnapshot: Readonly<SmsTriggerDeliverySnapshot> | undefined;
        try {
            standaloneSnapshot = await this.standaloneRetrySnapshot(sourceLog);
            if (standaloneSnapshot && sourceLog.providerAcceptanceState !== "rejected"
                && sourceLog.providerAcceptanceState !== "reconciled_not_delivered") return null;
        } catch (error) {
            if (!(error instanceof SmsTriggerDeliverySkipError)) throw error;
            if (invocation === "manual") throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            await this.stopStandaloneRetry(sourceLog);
            return sourceLog;
        }
        const retryDelayMs = await this.getRetryDelayMs(sourceLog.branchId);
        const recordLink = sourceLog.templateKey === SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY;
        const manualPhoneCandidate = invocation === "manual" && Boolean(sourceLog.branchId && sourceLog.triggerJobId
            && sourceLog.clientId && this.quietHours) && !recordLink && !grouped && !this.isStaffSentRetrySource(sourceLog);
        const start = async (tx?: Prisma.TransactionClient) => {
            if (grouped && !tx) return null;
            if (tx && !await this.permitsRecordLinkRetry(sourceLog, tx, invocation)) {
                await this.retireRefusedAutomaticLegacyRecordLinkRetry(sourceLog, tx, invocation, grouped);
                return null;
            }
            if (tx && !await this.permitsReminderRetry(sourceLog, tx)) {
                if (invocation !== "automatic") throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                await this.supersedeRefusedReminderRetry(sourceLog, tx);
                return null;
            }
            const phone = manualPhoneCandidate && tx
                ? await this.readClientRetryPhone(tx, sourceLog, await this.readAutomaticRetrySource(tx, sourceLog))
                : undefined;
            if (phone?.kind === "unconfirmed") {
                throw new ConflictException(codeOnlyProblemBody("MESSAGE_RESEND_DELIVERY_UNCONFIRMED"));
            }
            let retryDraft: MessageLogEntity;
            if (tx && phone?.kind === "readdress") {
                retryDraft = this.createRetryAttempt(sourceLog, retryDelayMs, phone);
                const decision = await this.readReaddressedRetryAdmission(retryDraft, tx);
                if (decision.action === "DEFER") throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            } else {
                await this.checkQuietRetryBeforeStart(sourceLog, tx);
                retryDraft = this.createRetryAttempt(sourceLog, retryDelayMs);
            }
            const retryStart = await this.logRepository.startRetryAttempt(
                sourceLog,
                retryDraft,
                invocation,
                ...(tx ? [tx] as const : []),
            );
            if (retryStart.kind === "lost") {
                this.logger.warn(`[Retry] SMS log ${sourceLog.id} was already claimed`);
                return null;
            }
            if (retryStart.kind === "suppressed") {
                this.logger.warn(`[Retry] Skipped automatic service-end SMS log ${sourceLog.id}; client was already notified`);
                return { retryLog: retryStart.log, providerAttempt: null };
            }
            const retryLog = retryStart.log;
            if (retryLog.branchId) {
                try {
                    await this.messageSenderApprovalService.ensureApproved(retryLog.branchId, tx);
                } catch (approvalError) {
                    if (tx && !isSenderApprovalDenial(approvalError)) throw new SmsRetryApprovalUnavailableError(approvalError);
                    const reason = approvalError instanceof Error ? approvalError.message : String(approvalError);
                    this.logger.warn(`[Retry] SMS blocked by approval gate for log ${retryLog.id} (branchId=${retryLog.branchId}): ${reason}`);
                    retryLog.status = "failed";
                    retryLog.errorMessage = reason;
                    retryLog.attempts += 1;
                    retryLog.lastAttemptAt = new Date(Date.now());
                    retryLog.nextRetryAt = null;
                    if (tx) await this.logRepository.update(retryLog, tx);
                    else await this.logRepository.update(retryLog);
                    return { retryLog, providerAttempt: null };
                }
            }
            const providerAttempt = await this.admitRetry(sourceLog, retryLog, tx, invocation, leaseHeld, standaloneSnapshot);
            return { retryLog, providerAttempt };
        };
        // Acquire the branch lock before startRetryAttempt takes the retry-family and source-row locks.
        const admitted = (recordLink || manualPhoneCandidate) && this.quietHours && sourceLog.branchId
            ? await this.quietHours.runAdmission(sourceLog.branchId, sourceLog.receiver, (_decision, tx) => start(tx))
            : await start();
        if (!admitted) return null;
        const { retryLog, providerAttempt } = admitted;
        if (!providerAttempt) return this.quietDeferredLogs.has(retryLog) ? this.logRepository.findByIdInBranch(retryLog.branchId!, retryLog.id) : retryLog;

        return this.sendRetryAttempt(sourceLog, schedule, retryLog, providerAttempt, invocation, retryDelayMs, standaloneSnapshot);
    }

    /**
     * A reminder log may be re-sent only while the reminder is still right to send (the enricher's staged
     * check for its job), and only if the stored receiver and text are what the job renders now. Anything
     * that cannot be established, including an error while checking, means no.
     */
    private async permitsReminderRetry(source: MessageLogEntity, tx?: Prisma.TransactionClient): Promise<boolean> {
        if (!isServiceRecordReminderLogTemplateKey(source.templateKey)) return true;
        try {
            if (!source.branchId || !source.triggerJobId || !this.jobRepository || !this.smsTriggerDeliveryService || !this.enricherRegistry) return false;
            const job = await this.jobRepository.findByIdInBranch(source.branchId, source.triggerJobId, tx);
            if (!job || !isServiceRecordReminderRuleId(job.ruleId) || job.status === "canceled") return false;
            const enricher = this.enricherRegistry.get(job.templateKey as MessageTriggerTemplateKey);
            if (!enricher?.validateStagedSnapshot) return false;
            await enricher.validateStagedSnapshot(job, tx);
            const canonical = await this.smsTriggerDeliveryService.resolveCanonicalDeliverySnapshot(job, tx);
            return source.receiver === canonical.receiver && source.messageBody === canonical.message;
        } catch (error) {
            if (!(error instanceof SmsTriggerDeliverySkipError)) {
                this.logger.warn(`[Retry] Reminder retry check failed for log ${source.id}: ${error instanceof Error ? error.name : "unknown error"}`);
            }
            return false;
        }
    }

    /** End an automatic retry of a reminder for good: the log stays failed with the reason and is not due again. */
    private async supersedeRefusedReminderRetry(source: MessageLogEntity, tx?: Prisma.TransactionClient): Promise<void> {
        source.markRetrySuperseded(SERVICE_RECORD_REMINDER_RETRY_REFUSED_REASON);
        await this.logRepository.update(source, tx);
    }

    private async retireRefusedAutomaticLegacyRecordLinkRetry(
        source: MessageLogEntity,
        tx: Prisma.TransactionClient,
        invocation: MessageRetryInvocation,
        grouped: boolean,
    ): Promise<void> {
        if (invocation !== "automatic" || grouped || source.templateKey !== SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY
            || !source.branchId || !source.nextRetryAt) return;

        // Retire the retry without rewriting provider evidence or clearing a concurrent update.
        await tx.message_log.updateMany({
            where: {
                id: source.id,
                branchId: source.branchId,
                status: source.status,
                providerAcceptanceState: source.providerAcceptanceState,
                nextRetryAt: source.nextRetryAt,
                updatedAt: source.updatedAt,
            },
            data: { nextRetryAt: null },
        });
    }

    private async isGroupedRetrySource(source: MessageLogEntity): Promise<boolean> {
        if (Object.prototype.hasOwnProperty.call(source.variables, RECORD_LINK_GROUP_LOG_MARKER)) return true;
        if (source.templateKey !== SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY || !source.branchId || !source.triggerJobId) return false;
        const job = await this.jobRepository?.findByIdInBranch?.(source.branchId, source.triggerJobId);
        return !!job && isRecordLinkGroup(job);
    }

    private hasConfirmedRecordLinkRejection(source: MessageLogEntity): boolean {
        return !source.isProviderOutcomeUncertain() && source.variables["retrySafety"] !== "uncertain"
            && (source.providerAcceptanceState === "rejected" || source.providerAcceptanceState === "reconciled_not_delivered");
    }

    private async permitsRecordLinkRetry(source: MessageLogEntity, tx: Prisma.TransactionClient, invocation: MessageRetryInvocation): Promise<boolean> {
        const marked = Object.prototype.hasOwnProperty.call(source.variables, RECORD_LINK_GROUP_LOG_MARKER);
        if (source.templateKey !== SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY || !source.branchId) return !marked;
        const row = source.triggerJobId ? await tx.message_trigger_job.findUnique({
            where: { id: source.triggerJobId, branchId: source.branchId },
        }) : null;
        if (!row || !isRecordLinkGroup(row)) {
            return !marked && await this.permitsLegacyRecordLinkRetry(source, tx, invocation, row);
        }
        if (!this.hasConfirmedRecordLinkRejection(source)) return false;
        const job = await this.jobRepository?.findByIdInBranch(source.branchId, row.id, tx);
        if (!job || job.status === "canceled" || !this.smsTriggerDeliveryService
            || !await resolveRecordLinkGroup(tx, job, true)) return false;
        try {
            if (!await hasApprovedRecordLinkSender(tx, source.branchId)) return false;
        } catch (error) {
            throw new SmsRetryApprovalUnavailableError(error);
        }
        const canonical = await this.smsTriggerDeliveryService.resolveCanonicalDeliverySnapshot(job, tx);
        return source.receiver === canonical.receiver && source.messageBody === canonical.message;
    }

    private async permitsLegacyRecordLinkRetry(
        source: MessageLogEntity,
        tx: Prisma.TransactionClient,
        invocation: MessageRetryInvocation,
        job: Awaited<ReturnType<Prisma.TransactionClient["message_trigger_job"]["findUnique"]>>,
    ): Promise<boolean> {
        const branchId = source.branchId!;
        const scheduleId = job?.employeeScheduleId ?? Number(source.variables["scheduleId"]);
        const clientId = job?.clientId ?? source.clientId;
        // Unscoped historical audit rows cannot establish an occurrence.
        if (!scheduleId || !clientId) return !this.quietHours;
        if (job && (job.ruleId !== SERVICE_RECORD_LINK_RULE_ID || job.canceledByUser || job.status === "canceled")) return false;
        if (!Number.isSafeInteger(scheduleId) || !this.hasConfirmedRecordLinkRejection(source)) return false;

        const scope = { branchId, clientId };
        await lockServiceRecordWriteSet(tx, { ...scope, scheduleIds: [scheduleId] });
        await lockRecordLinkSchedule(tx, scheduleId);
        const schedule = await tx.employee_schedule.findFirst({
            where: { ...scope, id: scheduleId, replaced: false, terminatedAt: null, client: { branchId, deletedAt: null },
                primaryEmployee: { branchId, deletedAt: null } },
            include: { client: true, primaryEmployee: true },
        });
        const latest = await tx.employee_schedule.findFirst({
            where: { ...scope, replaced: false, terminatedAt: null }, orderBy: { id: "desc" }, select: { id: true },
        });
        if (!schedule || latest?.id !== scheduleId) return false;
        const status = await loadClientServiceStatus(tx, branchId, clientId, schedule.client);
        if (status === SERVICE_STATUS.TERMINATED || status === SERVICE_STATUS.PRE_BOOKING || status === SERVICE_STATUS.COMPLETED
            || (job?.originalJobId && !permitsRecordLinkRecovery(status))
            || !await allowsLegacyServiceRecordLink(tx, schedule)
            || (invocation === "automatic" && !schedule.primaryEmployee.smsAutomationEnabled)) return false;
        try {
            if (!await hasApprovedRecordLinkSender(tx, branchId)) return false;
        } catch (error) {
            throw new SmsRetryApprovalUnavailableError(error);
        }

        const employeeId = schedule.primaryEmployeeId;
        const phone = recordLinkPhone(schedule.primaryEmployee.phone);
        if (!phone || recordLinkPhone(source.receiver) !== phone) return false;
        const legacy = await readLegacyLinkOccurrence(tx, { ...scope, scheduleId, incarnationId: schedule.incarnationId, employeeId, phone });
        const proof = legacy.rejected.find(log => log.id === source.id);
        if (legacy.blocked || !proof?.credential || proof.messageBody !== source.messageBody) return false;
        const grouped = await tx.message_trigger_job.findFirst({
            where: { ...scope, employeeScheduleId: scheduleId, recipientEmployeeId: employeeId, ruleId: SERVICE_RECORD_LINK_RULE_ID,
                payload: { path: ["scheduleIncarnationId"], equals: schedule.incarnationId },
                status: { not: "canceled" } },
            select: { id: true },
        });
        if (grouped) return false;
        const target = await resolveServiceRecordCaseTarget(tx, scope);
        if (target.kind !== "resolved") return false;
        const record = await tx.service_record_case.findFirst({
            where: { ...scope, id: target.caseId, finalizedAt: null }, select: { id: true },
        });
        if (!record) return false;
        if (target.babyId && !await tx.service_record_baby_assignment.findFirst({
            where: { ...scope, scheduleId, employeeId, babyId: target.babyId, activeOwner: true, endedAt: null, teamSlot: { active: true } },
            select: { id: true },
        })) return false;
        const token = await tx.service_record_token.findFirst({
            where: { branchId, scheduleId, employeeId, linkTokenHash: proof.credential, expectedPhoneHash: recordLinkHash(phone),
                OR: [{ serviceRecordCaseId: target.caseId }, { serviceRecordCaseId: null }],
                active: true, revokedAt: null, lockedAt: null, expiresAt: { gt: new Date() } },
            select: { serviceRecordCaseId: true },
        });
        return Boolean(token && (token.serviceRecordCaseId || !target.babyId
            || !await hasConflictingUnboundCaseHistory(tx, { ...scope, scheduleId, employeeId, babyId: target.babyId })));
    }

    private async admitRetry(source: MessageLogEntity, retry: MessageLogEntity, transaction: Prisma.TransactionClient | undefined,
        invocation: MessageRetryInvocation, leaseHeld?: () => boolean, standaloneSnapshot?: Readonly<SmsTriggerDeliverySnapshot>): Promise<MessageLogEntity | null> {
        return runSmsQuietHoursAdmission(this.quietHours, this.systemSettingService, retry.branchId, retry.receiver,
            async (decision, tx, revision) => {
                if (!tx && Object.prototype.hasOwnProperty.call(source.variables, RECORD_LINK_GROUP_LOG_MARKER)) {
                    throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                }
                if (tx && !await this.permitsRecordLinkRetry(source, tx, invocation)) {
                    retry.markRetrySuperseded(RECORD_LINK_GROUP_CHANGED);
                    await this.logRepository.update(retry, tx);
                    return null;
                }
                if (tx && !await this.permitsReminderRetry(source, tx)) {
                    retry.markRetrySuperseded(SERVICE_RECORD_REMINDER_RETRY_REFUSED_REASON);
                    await this.logRepository.update(retry, tx);
                    return null;
                }
                if (decision.action === "DEFER") {
                    if (!tx || !revision) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                    const storedSource = await this.logRepository.findByIdInBranch(source.branchId!, source.id, tx);
                    const storedRetry = await this.logRepository.findByIdInBranch(retry.branchId!, retry.id, tx);
                    if (!storedSource || !storedRetry) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                    await this.assertQuietRetryRecipients(source, storedSource, tx);
                    await this.assertQuietRetryRecipients(storedSource, storedRetry, tx);
                    const old = parseMessageQuietHold(retry.variables);
                    const job = retry.triggerJobId ? await tx.message_trigger_job.findFirst({ where: { id: retry.triggerJobId, branchId: retry.branchId } }) : null;
                    const hold: MessageQuietHold = { releaseAt: new Date(Math.max(old?.releaseAt.getTime() ?? 0, decision.reevaluateAt.getTime())),
                        originalScheduledFor: old?.originalScheduledFor ?? job?.scheduledFor ?? retry.createdAt,
                        policyRevision: old && decision.reevaluateAt <= old.releaseAt ? old.policyRevision : revision, reason: QUIET_HOURS_DEFER_REASON };
                    const sender = this.defaultSender?.read();
                    if (!sender || sender.availability !== "available") throw new SmsRetryTimingPolicyUnavailableError();
                    await this.logRepository.transitionQuietRetry(retry, hold, false, tx, undefined, invocation, sender.identityDigest);
                    this.quietDeferredLogs.add(retry);
                    return null;
                }
                if (decision.action !== "ALLOW") {
                    if (!tx) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                    const refused = await tx.message_log.updateMany({
                        where: { id: retry.id, branchId: retry.branchId, providerAcceptanceState: "prepared",
                            providerAcceptanceKey: retry.providerAcceptanceKey,
                            providerAcceptanceFingerprint: retry.providerAcceptanceFingerprint },
                        data: { status: "failed", nextRetryAt: null,
                            errorMessage: decision.action === "CANCEL" ? QUIET_HOURS_CANCEL_REASON : QUIET_HOURS_DEFER_REASON,
                            variables: { ...retry.variables, quietHoursDisposition: decision.action } },
                    });
                    if (refused.count !== 1) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                    recordQuietHoursRefusal(source, decision);
                    recordQuietHoursRefusal(retry, decision);
                    await this.logRepository.update(source, tx);
                    return null;
                }
                try {
                    if (standaloneSnapshot) {
                        if (!tx || !retry.branchId) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                        if (!await this.standaloneSenderApproved(retry.branchId, tx)) {
                            await this.stopStandaloneRetry(retry, tx);
                            return null;
                        }
                        try {
                            const restored = await this.standaloneRetrySnapshot(retry, tx, standaloneSnapshot);
                            if (restored?.snapshotHash !== standaloneSnapshot.snapshotHash) {
                                throw new SmsTriggerDeliverySkipError("standalone_receipt_retry_unusable");
                            }
                        } catch (error) {
                            if (!(error instanceof SmsTriggerDeliverySkipError)) throw error;
                            await this.stopStandaloneRetry(retry, tx);
                            return null;
                        }
                    }
                    if (leaseHeld && !leaseHeld()) throw new SmsOccurrenceBlockedError("held");
                    return await this.beginProviderCall(retry, tx);
                } catch (error) {
                    if (!(error instanceof SmsOccurrenceBlockedError) || !tx) throw error;
                    if (error.disposition === "held") {
                        // This child has never been admitted. Keep the existing
                        // source due and avoid consuming a retry while it waits.
                        await tx.message_log.delete({ where: { id: retry.id, branchId: retry.branchId, providerAcceptanceState: "prepared" } });
                        source.nextRetryAt = new Date(Date.now() + 60_000);
                        await tx.message_log.update({
                            where: { id: source.id, branchId: source.branchId, nextRetryAt: null },
                            data: { nextRetryAt: source.nextRetryAt },
                        });
                    } else {
                        retry.markRetrySuperseded(OCCURRENCE_ALREADY_ACCEPTED);
                    }
                    return null;
                }
            }, transaction);
    }

    /** Resume the same prepared acceptance; never create another retry attempt for quiet waiting. */
    private async resumeQuietRetry(retry: MessageLogEntity, invocation: MessageRetryInvocation, leaseHeld?: () => boolean, grouped = false): Promise<MessageLogEntity | null> {
        const hold = parseMessageQuietHold(retry.variables);
        const sourceId = Number(retry.variables["retryOfLogId"]);
        if (!hold || !retry.branchId || !this.quietHours || !Number.isSafeInteger(sourceId) || sourceId <= 0) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        if (retry.status !== "pending" || retry.providerAcceptanceState !== "prepared" || retry.providerCallStartedAt !== null
            || retry.providerAcceptedAt !== null || retry.aligoMid !== null) return retry;
        if (!retry.nextRetryAt || retry.nextRetryAt.getTime() > Date.now()) return retry;
        // Approval reads use the root client. Resolve them before taking a
        // branch connection; an unavailable/revoked approval leaves the hold intact.
        try {
            await this.messageSenderApprovalService.ensureApproved(retry.branchId);
        } catch {
            return retry;
        }
        let standaloneSnapshot: Readonly<SmsTriggerDeliverySnapshot> | undefined;
        try {
            standaloneSnapshot = await this.standaloneRetrySnapshot(retry);
        } catch (error) {
            if (!(error instanceof SmsTriggerDeliverySkipError)) throw error;
            await this.stopStandaloneRetry(retry);
            return retry;
        }
        const retryDelayMs = await this.getRetryDelayMs(retry.branchId);
        const resume = (transaction?: Prisma.TransactionClient, rulePolicy?: AutomaticRetryRulePolicy) => this.quietHours!.runAdmission(retry.branchId!, retry.receiver, async (_decision, tx) => {
            if (!tx) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            const current = await this.logRepository.findByIdInBranch(retry.branchId!, retry.id, tx);
            const source = await this.logRepository.findByIdInBranch(retry.branchId!, sourceId, tx);
            if (!current || !source || current.status !== "pending" || current.provider !== "aligo_sms" || source.provider !== "aligo_sms"
                || current.providerAcceptanceState !== "prepared" || current.providerCallStartedAt !== null
                || current.providerAcceptedAt !== null || current.aligoMid !== null
                || current.providerAcceptanceKey !== retry.providerAcceptanceKey || current.providerAcceptanceFingerprint !== retry.providerAcceptanceFingerprint
                || current.variables["retryOfLogId"] !== String(sourceId)
                || !["manual", "automatic"].includes(current.variables["retryInvocation"] ?? "")
                || current.variables["retryInvocation"] !== retry.variables["retryInvocation"]
                || current.triggerJobId !== retry.triggerJobId
                || current.triggerJobId !== source.triggerJobId || current.receiver !== source.receiver || current.messageBody !== source.messageBody
                || current.isPartialProviderOutcome() || current.isManualProviderRejection()
                || (current.variables["retryInvocation"] === "automatic" && source.isManualProviderRejection())
                || source.isProviderOutcomeUncertain() || source.variables["retrySafety"] === "uncertain"
                || source.providerAcceptanceState === "accepted" || source.providerAcceptanceState === "reconciled_delivered"
                || source.status !== "failed" || source.isPartialProviderOutcome()) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            const sender = this.defaultSender?.read();
            if (!sender || sender.availability !== "available" || sender.identityDigest !== current.variables["retrySenderIdentity"]) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            await this.assertQuietRetryRecipients(source, current, tx);
            const currentHold = parseMessageQuietHold(current.variables);
            if (!currentHold || !current.nextRetryAt || current.nextRetryAt.getTime() > Date.now()) return null;
            const explicitManual = current.variables["retryInvocation"] === "manual";
            if (!explicitManual) {
                const enabled = await this.systemSettingService!.getMessageSettingsPolicyEnabled(current.branchId!, "sms-retry", async key => {
                    const row = await tx.system_setting.findUnique({ where: { key } });
                    if (row && row.value !== "true" && row.value !== "false") throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                    return row?.value ?? null;
                });
                if (!enabled) return null;
                if (await this.supersedeForRulePolicy(tx, current, rulePolicy)) return null;
            }
            const safeguard = !explicitManual ? await this.supersedeForSmsSafeguard(current, tx) : null;
            if (safeguard) return null;
            const authority = await this.verifyAutomaticRetryAuthority(tx, source, !explicitManual);
            if (authority.kind === "invalid") return null;
            if (current.triggerJobId) {
                const job = this.jobRepository && await this.jobRepository.findByIdInBranch(current.branchId!, current.triggerJobId, tx);
                if (!job || job.scheduledFor.getTime() !== currentHold.originalScheduledFor.getTime()) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                if (current.templateKey === SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY && !grouped) {
                    const schedule = job.employeeScheduleId ? await tx.employee_schedule.findFirst({ where: { id: job.employeeScheduleId, branchId: current.branchId! } }) : null;
                    let token: string | null = null;
                    try { token = new URL(job.payload.buttonUrl ?? "").pathname.split("/service-record/")[1] ?? null; } catch { /* Invalid links fail closed below. */ }
                    const valid = token && schedule && !schedule.replaced && !schedule.terminatedAt
                        && schedule.primaryEmployeeId === job.payload.employeeId
                        ? await tx.service_record_token.findFirst({ where: { branchId: current.branchId!, scheduleId: schedule.id,
                            employeeId: schedule.primaryEmployeeId!, linkTokenHash: token, active: true, revokedAt: null, expiresAt: { gt: new Date(Date.now()) } } }) : null;
                    if (!valid) { await this.logRepository.transitionQuietRetry(current, currentHold, true, tx, "stale_link"); return null; }
                }
                const policy = await this.systemSettingService!.getMessageAutomationPolicyConfig(current.branchId!, tx);
                if (isSelectedMessageJobExpired(job,
                    policy.configuration.pastExpiryHours, new Date(Date.now()), currentHold.releaseAt)) {
                    await this.logRepository.transitionQuietRetry(current, currentHold, true, tx, "expired_after_quiet");
                    return null;
                }
            }
            if (explicitManual) {
                const enabled = await this.systemSettingService!.getMessageSettingsPolicyEnabled(current.branchId!, "duplicate-send-confirmation", async key => {
                    const row = await tx.system_setting.findUnique({ where: { key } });
                    if (row && row.value !== "true" && row.value !== "false") throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                    return row?.value ?? null;
                });
                if (enabled) {
                    const policy = await this.systemSettingService!.getMessageAutomationPolicyConfig(current.branchId!, tx);
                    const at = new Date(Date.now());
                    const matches = await this.logRepository.findSmsDuplicateMatches({ branchId: current.branchId!, receivers: current.receiver.split(",").map(phone => normalizePhone(phone)).filter((phone): phone is string => Boolean(phone)),
                        messageBody: current.messageBody.replace(/\r\n/g, "\n").trim(), from: new Date(at.getTime() - policy.configuration.duplicateWindowHours * 3_600_000), to: at }, tx);
                    if (matches.some(match => match.sentAt >= current.createdAt)) {
                        await this.logRepository.transitionQuietRetry(current, currentHold, true, tx, "duplicate_at_release"); return null;
                    }
                }
            }
            const result = await runSmsQuietHoursAdmission(this.quietHours, this.systemSettingService, current.branchId, current.receiver,
                async (decision, finalTx) => {
                    if (!finalTx) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                    // Re-read provenance and EVERY current owner at the final acquired
                    // admission boundary, immediately before any transition/provider CAS.
                    const finalCurrent = await this.logRepository.findByIdInBranch(current.branchId!, current.id, finalTx);
                    const finalSource = await this.logRepository.findByIdInBranch(current.branchId!, source.id, finalTx);
                    if (!finalCurrent || !finalSource
                        || finalCurrent.variables["manualRecipientBindings"] !== current.variables["manualRecipientBindings"]
                        || finalSource.variables["manualRecipientBindings"] !== source.variables["manualRecipientBindings"]
                        || finalCurrent.receiver !== current.receiver || finalSource.receiver !== source.receiver
                        || finalCurrent.clientId !== current.clientId || finalSource.clientId !== source.clientId
                        || finalCurrent.variables["employeeId"] !== current.variables["employeeId"]
                        || finalSource.variables["employeeId"] !== source.variables["employeeId"]) {
                        throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                    }
                    await this.assertQuietRetryRecipients(finalSource, finalCurrent, finalTx);
                    if (decision.action !== "ALLOW") {
                        await this.logRepository.transitionQuietRetry(current, decision.action === "DEFER"
                            ? { ...currentHold, releaseAt: new Date(Math.max(currentHold.releaseAt.getTime(), decision.reevaluateAt.getTime())) } : currentHold,
                            decision.action === "CANCEL", finalTx);
                        return null;
                    }
                    if (!await this.permitsRecordLinkRetry(finalSource, finalTx, explicitManual ? "manual" : "automatic")) {
                        finalCurrent.markRetrySuperseded(RECORD_LINK_GROUP_CHANGED);
                        await this.logRepository.update(finalCurrent, finalTx);
                        return null;
                    }
                    if (!await this.permitsReminderRetry(finalSource, finalTx)) {
                        finalCurrent.markRetrySuperseded(SERVICE_RECORD_REMINDER_RETRY_REFUSED_REASON);
                        await this.logRepository.update(finalCurrent, finalTx);
                        return null;
                    }
                    if (leaseHeld && !leaseHeld()) return null;
                    try {
                        let standalone: Readonly<SmsTriggerDeliverySnapshot> | undefined;
                        try {
                            if (Object.prototype.hasOwnProperty.call(finalCurrent.variables, STANDALONE_RECEIPT_LOG_REFERENCE)
                                && !await this.standaloneSenderApproved(retry.branchId!, finalTx)) {
                                await this.stopStandaloneRetry(current, finalTx);
                                return null;
                            }
                            standalone = await this.standaloneRetrySnapshot(finalCurrent, finalTx, standaloneSnapshot);
                        } catch (error) {
                            if (!(error instanceof SmsTriggerDeliverySkipError)) throw error;
                            await this.stopStandaloneRetry(current, finalTx);
                            return null;
                        }
                        const providerAttempt = await this.beginProviderCall(current, finalTx);
                        return { source, current, providerAttempt, explicitManual,
                            snapshot: standalone ?? (authority.kind === "valid" ? authority.snapshot : undefined) };
                    } catch (error) {
                        if (!(error instanceof SmsOccurrenceBlockedError)) throw error;
                        if (error.disposition === "held") {
                            await finalTx.message_log.update({
                                where: { id: current.id, branchId: current.branchId, providerAcceptanceState: "prepared" },
                                data: { nextRetryAt: new Date(Date.now() + 60_000) },
                            });
                        }
                        return null;
                    }
                }, tx, currentHold.releaseAt);
            return result;
        }, transaction);
        let admitted: Awaited<ReturnType<typeof resume>> = null;
        if (retry.variables["retryInvocation"] !== "manual") {
            if (!retry.triggerJobId || !this.messageAutomationActivationService) return retry;
            // The existing automatic retry boundary owns the branch transaction.
            // Quiet admission and its final provider CAS reuse that transaction.
            const boundary = await this.messageAutomationActivationService.runAutomaticRetryIfEnabled(
                retry.branchId, retry.triggerJobId, (tx, rulePolicy) => resume(tx, rulePolicy),
            );
            if (boundary.applies) {
                if (!boundary.allowed) return retry;
                admitted = boundary.value ?? null;
            } else {
                admitted = await resume();
            }
        } else {
            admitted = await resume();
        }
        if (!admitted) return this.logRepository.findByIdInBranch(retry.branchId, retry.id);
        return this.sendRetryAttempt(admitted.source, { scheduledAtMs: null }, admitted.current, admitted.providerAttempt, admitted.explicitManual ? "manual" : invocation, retryDelayMs, admitted.snapshot);
    }

    /** Reject invalid batch provenance before creating a retry ledger row. */
    private async checkQuietRetryBeforeStart(source: MessageLogEntity, transaction?: Prisma.TransactionClient): Promise<void> {
        await runSmsQuietHoursAdmission(this.quietHours, this.systemSettingService, source.branchId, source.receiver,
            async (decision, tx) => {
                if (decision.action !== "DEFER") return;
                if (!tx) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                const stored = await this.logRepository.findByIdInBranch(source.branchId!, source.id, tx);
                if (!stored) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
                await this.assertQuietRetryRecipients(source, stored, tx);
            }, transaction);
    }

    private readReaddressedRetryAdmission(retry: MessageLogEntity, transaction: Prisma.TransactionClient) {
        return runSmsQuietHoursAdmission(this.quietHours, this.systemSettingService, retry.branchId, retry.receiver,
            async decision => decision, transaction);
    }

    private async assertQuietRetryRecipients(source: MessageLogEntity, current: MessageLogEntity, tx: Prisma.TransactionClient): Promise<void> {
        const conflict = () => new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        if (!source.branchId || source.branchId !== current.branchId || source.receiver !== current.receiver
            || source.clientId !== current.clientId || source.variables["employeeId"] !== current.variables["employeeId"]
            || source.variables["manualRecipientBindings"] !== current.variables["manualRecipientBindings"]) throw conflict();
        const phones = source.receiver.split(",").map(phone => normalizePhone(phone));
        if (!phones.length || phones.some(phone => !phone) || new Set(phones).size !== phones.length) throw conflict();
        const employeeValue = source.variables["employeeId"];
        const employeeId = employeeValue == null || employeeValue === "" ? null : Number(employeeValue);
        if ((source.clientId !== null && (!Number.isSafeInteger(source.clientId) || source.clientId <= 0))
            || (employeeId !== null && (!Number.isSafeInteger(employeeId) || employeeId <= 0))) throw conflict();
        const raw = source.variables["manualRecipientBindings"];
        let bindings: ManualRecipientBinding[];
        if (raw !== undefined) {
            if (typeof raw !== "string" || (source.clientId !== null && employeeId !== null)) throw conflict();
            let snapshot: unknown;
            try { snapshot = JSON.parse(raw); } catch { throw conflict(); }
            if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw conflict();
            const value = snapshot as Record<string, unknown>;
            if (Object.keys(value).length !== 3 || value["version"] !== 1 || value["branchId"] !== source.branchId
                || !Array.isArray(value["recipients"]) || value["recipients"].length !== phones.length) throw conflict();
            bindings = [];
            for (const entry of value["recipients"] as unknown[]) {
                if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw conflict();
                const member = entry as Record<string, unknown>;
                if (Object.keys(member).length !== 3 || (member["kind"] !== "CLIENT" && member["kind"] !== "CAREGIVER")
                    || typeof member["id"] !== "number" || !Number.isSafeInteger(member["id"]) || member["id"] <= 0
                    || typeof member["phone"] !== "string" || !member["phone"] || normalizePhone(member["phone"]) !== member["phone"]
                    || !phones.includes(member["phone"])) throw conflict();
                bindings.push({ kind: member["kind"], id: member["id"], phone: member["phone"] });
            }
            if (new Set(bindings.map(binding => binding.phone)).size !== phones.length
                || new Set(bindings.map(binding => `${binding.kind}:${binding.id}`)).size !== phones.length) throw conflict();
            if ((source.clientId !== null || employeeId !== null) && (bindings.length !== 1
                || bindings[0]!.kind !== (source.clientId !== null ? "CLIENT" : "CAREGIVER")
                || bindings[0]!.id !== (source.clientId ?? employeeId))) throw conflict();
        } else {
            // Historical single-ID logs carry real original authority. An unbound
            // legacy batch has no historical owners to recover from today's rows.
            if (phones.length !== 1 || (source.clientId === null && employeeId === null)) throw conflict();
            // A legacy caregiver log may retain a contextual clientId; its
            // original employeeId remains the recipient, as before.
            const identity = employeeId !== null
                ? await tx.employee.findFirst({ where: { id: employeeId, branchId: source.branchId, deletedAt: null }, select: { phone: true } })
                : await tx.client.findFirst({ where: { id: source.clientId!, branchId: source.branchId, deletedAt: null }, select: { phone: true } });
            if (!identity || normalizePhone(identity.phone) !== phones[0]) throw conflict();
            return;
        }
        const [clients, employees] = await Promise.all([
            tx.client.findMany({ where: { branchId: source.branchId, deletedAt: null }, select: { id: true, phone: true } }),
            tx.employee.findMany({ where: { branchId: source.branchId, deletedAt: null }, select: { id: true, phone: true } }),
        ]);
        for (const binding of bindings) {
            const owners = [
                ...clients.filter(owner => normalizePhone(owner.phone) === binding.phone).map(owner => ({ kind: "CLIENT", id: owner.id })),
                ...employees.filter(owner => normalizePhone(owner.phone) === binding.phone).map(owner => ({ kind: "CAREGIVER", id: owner.id })),
            ];
            if (owners.length !== 1 || owners[0]!.kind !== binding.kind || owners[0]!.id !== binding.id) throw conflict();
        }
    }

    /**
     * Recheck the current rule policy and stored termination status before an
     * automatic retry. Superseding clears the retry schedule before provider
     * admission. Manual [재발송] bypasses this boundary.
     */
    private async supersedeForRulePolicy(
        transaction: Prisma.TransactionClient,
        sourceLog: MessageLogEntity,
        rulePolicy: AutomaticRetryRulePolicy | undefined,
    ): Promise<MessageLogEntity | null> {
        if (!rulePolicy) return null;
        const { branchId } = sourceLog;
        const { clientId, employeeScheduleId } = rulePolicy;
        if (branchId && clientId !== null && employeeScheduleId === null && isClientServiceDateMessageRule(rulePolicy)) {
            const client = await transaction.client.findFirst({
                where: { branchId, id: clientId, deletedAt: null },
                select: { serviceStatus: true },
            });
            if (client?.serviceStatus === SERVICE_STATUS.TERMINATED) {
                sourceLog.markRetrySuperseded(CLIENT_TERMINATION_MESSAGE_CANCEL_REASON);
                await this.logRepository.update(sourceLog, transaction);
                return sourceLog;
            }
        }
        if (!rulePolicy.retryOnFailure) {
            sourceLog.markRetrySuperseded(RULE_RETRY_DISABLED_REASON);
            await this.logRepository.update(sourceLog, transaction);
            return sourceLog;
        }
        // A job with no client is not subject to the target-status gate.
        if (rulePolicy.targetClientStatus === "all" || !branchId || clientId === null) return null;
        if (await targetClientStatusAllowsSend(transaction, rulePolicy.targetClientStatus, branchId, clientId)) return null;
        sourceLog.markRetrySuperseded(TARGET_CLIENT_STATUS_MISMATCH_REASON);
        await this.logRepository.update(sourceLog, transaction);
        return sourceLog;
    }

    /**
     * Gate an automatic retry of a job-bound log on the SMS automation
     * safeguard (rule, recipient flag, branch switch). Job-less logs are never
     * automatically retried and are left to their existing handling.
     */
    private async supersedeForSmsSafeguard(
        sourceLog: MessageLogEntity,
        transaction?: Prisma.TransactionClient,
    ): Promise<MessageLogEntity | null> {
        if (!this.smsAutomationSafeguard || !sourceLog.branchId || !sourceLog.triggerJobId) return null;
        const decision = await this.smsAutomationSafeguard.checkJobById(sourceLog.branchId, sourceLog.triggerJobId, transaction);
        if (decision.allowed) return null;
        this.smsAutomationSafeguard.warnBlocked(`retry of message log ${sourceLog.id} (job ${sourceLog.triggerJobId})`, decision);
        sourceLog.markRetrySuperseded(smsAutomationSafeguardReason(decision.level));
        await (transaction ? this.logRepository.update(sourceLog, transaction) : this.logRepository.update(sourceLog));
        return sourceLog;
    }

    private async readAutomaticRetrySource(
        transaction: Prisma.TransactionClient,
        sourceLog: MessageLogEntity,
    ): Promise<AutomaticRetrySource> {
        try {
            const row = sourceLog.triggerJobId
                ? await transaction.message_trigger_job.findUnique({ where: { id: sourceLog.triggerJobId } })
                : null;
            if (!row || row.branchId !== sourceLog.branchId) {
                return { kind: "invalid", reason: "retry source job is missing or cross-branch" };
            }
            const job = MessageTriggerJobEntity.reconstitute(
                row.id,
                row.branchId,
                row.ruleId,
                row.status as MessageTriggerJobStatus,
                row.scheduledFor,
                row.sentAt,
                row.canceledAt,
                row.cancelReason,
                row.clientId,
                row.employeeScheduleId,
                row.recipientType as MessageTriggerRecipientType,
                row.recipientPhone,
                row.templateKey as MessageTriggerTemplateKey,
                row.dedupeKey,
                (row.payload as unknown as MessageTriggerJobPayload) ?? {
                    memberId: "",
                    recipientName: "",
                    recipientPhone: "",
                    templateVariables: {},
                },
                row.createdAt,
                row.updatedAt,
                row.attempts,
                row.nextAttemptAt,
                row.claimToken,
            );
            return { kind: "job", row, job };
        } catch (error) {
            return this.failedAutomaticRetryAuthority(error);
        }
    }

    private isStaffSentRetrySource(sourceLog: MessageLogEntity): boolean {
        return sourceLog.variables["origin"] === "ADMIN_DIRECT"
            || Object.prototype.hasOwnProperty.call(sourceLog.variables, "manualRecipientBindings");
    }

    private async readClientRetryPhone(
        transaction: Prisma.TransactionClient,
        sourceLog: MessageLogEntity,
        retrySource: AutomaticRetrySource,
    ): Promise<ClientRetryPhone> {
        if (retrySource.kind !== "job" || !sourceLog.branchId) return { kind: "unchanged" };
        const { row, job } = retrySource;
        if (row.recipientType !== MessageTriggerRecipientType.CLIENT || row.clientId === null
            || row.employeeScheduleId !== null || isCaregiverTriggerTemplate(job.templateKey)
            || row.ruleId === SERVICE_RECORD_LINK_RULE_ID
            || isStandaloneReceiptJob({ ...job, standaloneRequestId: row.standaloneRequestId })) return { kind: "unchanged" };
        if (job.payload[AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY] !== undefined
            || readAutomationRetrySeal(job, sourceLog.variables).kind !== "legacy") return { kind: "unchanged" };

        const client = await transaction.client.findFirst({
            where: { id: row.clientId, branchId: sourceLog.branchId, deletedAt: null },
            select: { phone: true },
        });
        if (!client) return { kind: "unchanged" };

        const currentPhone = client.phone?.trim();
        if (currentPhone) {
            const receiver = sourceLog.receiver.trim();
            const currentNormalized = normalizePhone(currentPhone);
            const receiverNormalized = normalizePhone(receiver);
            const matches = currentNormalized === null && receiverNormalized === null
                ? currentPhone === receiver
                : currentNormalized === receiverNormalized;
            if (matches) return { kind: "unchanged" };
            if (currentNormalized !== null && sourceLog.clientId === row.clientId
                && !Object.prototype.hasOwnProperty.call(job.payload, "taskAutomationReference")
                && !isManualMessageTriggerJob(job) && !this.isStaffSentRetrySource(sourceLog)) {
                const family = await this.logRepository.findRetryFamilyInBranch(sourceLog.branchId, sourceLog.id, transaction);
                const freshSource = family.find(log => log.id === sourceLog.id);
                const readdress = { kind: "readdress", receiver: currentNormalized } as const;
                if (!freshSource || freshSource.status !== sourceLog.status
                    || freshSource.nextRetryAt?.getTime() !== sourceLog.nextRetryAt?.getTime()
                    || freshSource.updatedAt.getTime() !== sourceLog.updatedAt.getTime()) {
                    // Let the existing claim guards resolve the stale source without a supersede write.
                    return readdress;
                }
                return family.every(hasPositiveNonDeliveryEvidence) ? readdress : { kind: "unconfirmed" };
            }
        }

        return { kind: "supersede" };
    }

    /**
     * Automatic task-owned retries must prove the same persisted job, seal and
     * provider snapshot that produced the failed log.
     */
    private async verifyAutomaticRetryAuthority(
        transaction: Prisma.TransactionClient,
        sourceLog: MessageLogEntity,
        automatic: boolean,
        retrySource?: AutomaticRetrySource,
    ): Promise<AutomaticRetryAuthorityState> {
        if (!sourceLog.branchId || !sourceLog.triggerJobId) return { kind: "legacy" };
        const source = retrySource ?? await this.readAutomaticRetrySource(transaction, sourceLog);
        if (source.kind === "invalid") return source;
        const { row, job } = source;
        try {
            if (automatic && row.dedupeKey.startsWith(RECEIPT_RECOVERY_PREFIX)
                && !await this.messageTriggers?.permitsReceiptTransportRetry(transaction, row, job)) {
                return { kind: "invalid", reason: "receipt recovery is no longer authorized" };
            }
            const seal = readAutomationRetrySeal(job, sourceLog.variables);
            if (seal.kind !== "valid") return seal;
            if (!this.automationAuthority || !this.smsTriggerDeliveryService) {
                return { kind: "invalid", reason: "automatic retry authority is not configured" };
            }
            let canonicalSnapshot: Readonly<SmsTriggerDeliverySnapshot> | undefined;
            const authority = await this.automationAuthority.checkAutomaticJob(
                transaction,
                job,
                "dispatch",
                async (current, tx) => {
                    canonicalSnapshot = await this.smsTriggerDeliveryService!.resolveCanonicalDeliverySnapshot(current, tx);
                    return canonicalSnapshot;
                },
                seal.snapshotHash,
            );
            if (authority.status !== "allowed" || agentBindingHash(authority.seal) !== seal.sealDigest
                || !canonicalSnapshot || canonicalSnapshot.snapshotHash !== seal.snapshotHash) {
                return { kind: "invalid", reason: "retry authority no longer matches current source" };
            }
            return { ...seal, snapshot: canonicalSnapshot };
        } catch (error) {
            return this.failedAutomaticRetryAuthority(error);
        }
    }

    private failedAutomaticRetryAuthority(error: unknown): Extract<AutomaticRetryAuthorityState, { kind: "invalid" }> {
        this.logger.warn(`[Retry] Automatic authority verification failed: ${error instanceof Error ? error.message : String(error)}`);
        return { kind: "invalid", reason: "retry authority could not be verified" };
    }

    private applyAuthorizedSnapshot(
        log: MessageLogEntity,
        snapshot: Readonly<SmsTriggerDeliverySnapshot>,
    ): void {
        log.receiver = snapshot.receiver;
        log.recipientName = snapshot.recipientName;
        log.recipientPhone = snapshot.receiver;
        log.messageBody = snapshot.message;
        log.variables = {
            ...log.variables,
            title: snapshot.title,
            msgType: snapshot.requestedDeliveryType,
        };
        log.providerAcceptanceFingerprint = buildSmsProviderAcceptanceFingerprint({
            branchId: log.branchId,
            triggerJobId: log.triggerJobId,
            templateKey: log.templateKey,
            receiver: snapshot.receiver,
            message: snapshot.message,
            variables: log.variables,
            retryAttempt: log.attempts,
        });
    }

    private async sendRetryAttempt(
        sourceLog: MessageLogEntity,
        schedule: RetrySchedule,
        retryLog: MessageLogEntity,
        providerAttempt: MessageLogEntity,
        invocation: MessageRetryInvocation,
        retryDelayMs: number,
        authorizedSnapshot?: Readonly<SmsTriggerDeliverySnapshot>,
    ): Promise<MessageLogEntity> {
        const isScheduledInFuture = schedule.scheduledAtMs !== null && schedule.scheduledAtMs > Date.now();
        const scheduledDate = isScheduledInFuture ? schedule.scheduledDate : undefined;
        const scheduledTime = isScheduledInFuture ? schedule.scheduledTime : undefined;

        const standalone = Boolean(authorizedSnapshot?.standaloneLink);
        const recordGroup = Object.prototype.hasOwnProperty.call(providerAttempt.variables, RECORD_LINK_GROUP_LOG_MARKER);
        const bundleReminder = isServiceRecordReminderLogTemplateKey(providerAttempt.templateKey)
            && Boolean(serviceRecordBundleTokenFromUrl(providerAttempt.variables["serviceRecordUrl"] ?? ""));
        const confidentialRecordLink = recordGroup || bundleReminder;
        const confidential = standalone || confidentialRecordLink;
        if (Object.prototype.hasOwnProperty.call(providerAttempt.variables, STANDALONE_RECEIPT_LOG_REFERENCE) && !standalone) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }
        try {
            const result = await this.aligoService.sendSms({
                ...(confidential ? { confidential: true } : {}),
                senderPhone: this.stringVariable(retryLog, "senderPhone"),
                receiver: authorizedSnapshot?.receiver ?? providerAttempt.receiver,
                message: authorizedSnapshot?.message ?? providerAttempt.messageBody,
                recipientName: authorizedSnapshot?.recipientName
                    ?? providerAttempt.recipientName
                    ?? this.stringVariable(providerAttempt, "recipientName")
                    ?? undefined,
                title: authorizedSnapshot?.title ?? this.stringVariable(providerAttempt, "title") ?? undefined,
                msgType: authorizedSnapshot?.requestedDeliveryType ?? this.smsMessageTypeVariable(providerAttempt, "msgType"),
                ...(scheduledDate ? { scheduledDate } : {}),
                ...(scheduledTime ? { scheduledTime } : {}),
                ...(this.booleanVariable(retryLog, "testMode") ? { testMode: true } : {}),
            });

            const providerOutcome = classifySmsProviderOutcome(
                result,
                countSmsRecipients(authorizedSnapshot?.receiver ?? providerAttempt.receiver),
            );
            const providerMessage = standalone ? "Standalone receipt delivery rejected"
                : confidentialRecordLink ? "제공기록지 링크 문자 발송이 거절되었습니다" : this.providerResponseMessage(result);
            if (providerOutcome === "rejected") {
                this.markSmsRetryRejected(providerAttempt, providerMessage, invocation, retryDelayMs);
                // 수동 재시도의 주차 정책은 변경하지 않는다.
                if (invocation === "automatic") {
                    const rejection = classifySmsProviderRejection(result);
                    if (rejection.kind === "permanent") {
                        providerAttempt.nextRetryAt = null;
                        providerAttempt.errorMessage = `발송 실패: ${rejection.reason}`;
                        providerAttempt.variables = {
                            ...providerAttempt.variables,
                            retrySafety: "permanent-provider-rejected",
                        };
                    } else if (providerAttempt.nextRetryAt && !(await this.ruleStillPermitsAutomaticRetry(sourceLog))) {
                        // 규칙 메시지-04: the toggle was read at admission, before the
                        // provider call. Decide the next attempt from the rule's
                        // CURRENT value, as for a rule that was off at first send.
                        providerAttempt.nextRetryAt = null;
                    }
                }
                await this.logRepository.update(providerAttempt);
                this.logger.warn(`[Retry] SMS retry rejected for log ${providerAttempt.id}: ${providerMessage}`);
                return providerAttempt;
            }
            if (providerOutcome === "partial") {
                this.markSmsRetryPartial(providerAttempt, providerMessage);
                await this.logRepository.update(providerAttempt);
                // Aligo's batch response never identifies which recipients
                // failed. Fence the source row itself: it stays `failed` in
                // history, and its durable retrySafety marker forbids another
                // whole-recipient-list resend even after a restart.
                await this.fenceSourceLogAfterUnidentifiableOutcome(
                    sourceLog,
                    SMS_PARTIAL_RETRY_SAFETY,
                    `${providerMessage} ${PARTIAL_RETRY_SUPERSEDED_REASON}`.trim(),
                );
                this.logger.warn(
                    `[Retry] SMS retry partially accepted for log ${providerAttempt.id}; automatic retry stopped`,
                );
                return providerAttempt;
            }
            if (providerOutcome === "unknown") {
                this.markSmsRetryUncertain(providerAttempt, "문자 발송 결과를 확인할 수 없어 자동 재전송을 중단했습니다.");
                await this.logRepository.update(providerAttempt);
                await this.fenceSourceLogAfterUnidentifiableOutcome(
                    sourceLog,
                    "uncertain",
                    UNCERTAIN_RETRY_SUPERSEDED_REASON,
                );
                this.logger.warn(
                    `[Retry] SMS retry result was not classifiable for log ${providerAttempt.id}; automatic retry stopped`,
                );
                return providerAttempt;
            }

            providerAttempt.variables = { ...providerAttempt.variables, retrySafety: "accepted" };
            if (isScheduledInFuture) {
                providerAttempt.status = "pending";
                providerAttempt.aligoMid = result.response.msg_id ? String(result.response.msg_id) : null;
                providerAttempt.lastAttemptAt = new Date(Date.now());
                providerAttempt.nextRetryAt = null;
                providerAttempt.attempts += 1;
            } else {
                providerAttempt.markSent(result.response.msg_id ? String(result.response.msg_id) : undefined);
            }
            providerAttempt.providerAcceptanceState = "accepted";
            providerAttempt.providerAcceptedAt = new Date(Date.now());
            if (providerAttempt.aligoMid) {
                // Reserved sends are delivered at the reserved time, so the
                // 30-minute carrier check counts from then; otherwise from now.
                providerAttempt.scheduleCarrierCheck(
                    isScheduledInFuture && schedule.scheduledAtMs !== null
                        ? new Date(schedule.scheduledAtMs)
                        : providerAttempt.providerAcceptedAt,
                );
            }
            await this.logRepository.update(providerAttempt);
            this.logger.log(confidential ? `[Retry] SMS log ${providerAttempt.id} accepted`
                : `[Retry] Successfully resent SMS ${providerAttempt.templateKey} to ${providerAttempt.receiver.split(",").map(maskSmsRecipient).join(",")}`);
            return providerAttempt;
        } catch (error) {
            if (isSmsPreSendError(error)) {
                this.markSmsRetryRejected(providerAttempt,
                    bundleReminder ? "제공기록지 링크 문자 발송이 거절되었습니다" : error.message, invocation, retryDelayMs);
                providerAttempt.nextRetryAt = null;
                providerAttempt.variables = { ...providerAttempt.variables, retrySafety: "permanent-provider-rejected" };
                await this.logRepository.update(providerAttempt);
                return providerAttempt;
            }
            const errorMessage = standalone ? "Standalone receipt delivery outcome unavailable"
                : confidentialRecordLink ? "제공기록지 링크 문자 발송 결과를 확인할 수 없습니다"
                : error instanceof Error ? error.message : String(error);
            this.markSmsRetryUncertain(providerAttempt, errorMessage);
            await this.logRepository.update(providerAttempt);
            await this.fenceSourceLogAfterUnidentifiableOutcome(
                sourceLog,
                "uncertain",
                UNCERTAIN_RETRY_SUPERSEDED_REASON,
            );
            this.logger.warn(
                `[Retry] SMS result uncertain for log ${providerAttempt.id}; automatic retry stopped: ${errorMessage}`,
            );
            return providerAttempt;
        }
    }

    /**
     * Whether the rule's CURRENT 실패 시 재전송 still allows scheduling another
     * automatic attempt after a provider rejection (the provider call has
     * already happened). Off means no; a missing rule row means yes. A failed
     * read is not permission: the rejection is final. Never throws, so the
     * caller's outcome handling cannot misread a lookup failure as uncertain.
     */
    private async ruleStillPermitsAutomaticRetry(sourceLog: MessageLogEntity): Promise<boolean> {
        if (sourceLog.variables["origin"] === "ADMIN_DIRECT" && sourceLog.variables["manualQueueMode"] === "internal") return false;
        if (!this.messageAutomationActivationService || !sourceLog.branchId || !sourceLog.triggerJobId) return true;
        try {
            return await this.messageAutomationActivationService
                .readJobRuleRetryPermission(sourceLog.branchId, sourceLog.triggerJobId) !== "off";
        } catch (error) {
            this.logger.warn(
                `[Retry] Could not read the current retry policy for log ${sourceLog.id}; the rejection is final: ${
                    error instanceof Error ? error.name : "unknown error"
                }`,
            );
            return false;
        }
    }

    /**
     * Persist the whole-list resend ban on the row the user can still retry.
     * A retry attempt is a separate history row; without this fence the source
     * row stays an ordinary retryable failure and a restarted process (or a
     * second manual request) would replay the full recipient list even though
     * a prior attempt's per-recipient outcome cannot be accounted for.
     */
    private async fenceSourceLogAfterUnidentifiableOutcome(
        sourceLog: MessageLogEntity,
        retrySafety: (typeof SMS_PARTIAL_RETRY_SAFETY) | "uncertain",
        reason: string,
    ): Promise<void> {
        try {
            sourceLog.status = "failed";
            sourceLog.nextRetryAt = null;
            sourceLog.errorMessage = reason;
            sourceLog.variables = {
                ...sourceLog.variables,
                retrySafety,
            };
            await this.logRepository.update(sourceLog);
        } catch (fenceError) {
            // The attempt row is already fenced; never mask its outcome with a
            // source-fence persistence failure, but keep the gap visible.
            this.logger.warn(
                `[Retry] Failed to fence source log ${sourceLog.id} after an unidentifiable outcome: ${fenceError}`,
            );
        }
    }

    async reconcileById(
        branchId: string,
        logId: number,
        outcome: SmsProviderReconciliationInput["outcome"],
        actor: string,
        reason: string,
        providerMessageId?: string | null,
    ): Promise<MessageLogEntity> {
        if (!this.acceptanceService) {
            throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        }
        return this.acceptanceService.reconcile({
            branchId,
            logId,
            outcome,
            actor,
            reason,
            providerMessageId,
        });
    }

    private createRetryAttempt(sourceLog: MessageLogEntity, retryDelayMs: number, phone?: ClientRetryPhone): MessageLogEntity {
        const now = new Date(Date.now());
        const recoveryAt = new Date(now.getTime() + retryDelayMs);
        const retryAttempt = sourceLog.attempts + 1;
        const providerAcceptanceKey = buildSmsProviderAcceptanceKey(
            "retry",
            `${sourceLog.providerAcceptanceKey ?? `legacy:${sourceLog.id}`}:revision:${sourceLog.updatedAt.toISOString()}:attempt:${retryAttempt}`,
        );
        const sourceVariables = withoutAligoHistoryBookkeeping(sourceLog.variables);
        delete sourceVariables["retryInvocation"];
        delete sourceVariables["retrySenderIdentity"];
        const variables = {
            ...sourceVariables,
            retryOfLogId: String(sourceLog.id),
            retryAttempt: String(retryAttempt),
            // Persist conservatively so a crash before the result can't cause a second submission.
            retrySafety: "uncertain",
        };
        const readdress = phone?.kind === "readdress" ? phone : undefined;
        const receiver = readdress?.receiver ?? sourceLog.receiver;
        const providerAcceptanceFingerprint = (readdress ? null : sourceLog.providerAcceptanceFingerprint)
            ?? buildSmsProviderAcceptanceFingerprint({
                branchId: sourceLog.branchId,
                triggerJobId: sourceLog.triggerJobId,
                templateKey: sourceLog.templateKey,
                receiver,
                message: sourceLog.messageBody,
                variables: readdress ? variables : sourceLog.variables,
                retryAttempt,
            });
        return MessageLogEntity.reconstitute(
            0,
            sourceLog.branchId,
            sourceLog.provider,
            sourceLog.templateKey,
            sourceLog.triggerJobId,
            receiver,
            sourceLog.clientId,
            sourceLog.messageBody,
            variables,
            "pending",
            null,
            null,
            sourceLog.attempts,
            null,
            recoveryAt,
            now,
            now,
            sourceLog.recipientName,
            readdress ? receiver : sourceLog.recipientPhone,
            providerAcceptanceKey,
            providerAcceptanceFingerprint,
            "prepared",
        );
    }

    private parseRetrySchedule(log: MessageLogEntity): RetrySchedule | null {
        const rawDate: unknown = log.variables["scheduledDate"];
        const rawTime: unknown = log.variables["scheduledTime"];
        const isExplicitlyScheduled = log.variables["triggerType"] === "scheduled";
        const hasDate = rawDate !== undefined && rawDate !== null;
        const hasTime = rawTime !== undefined && rawTime !== null;

        if (!hasDate && !hasTime) {
            // 내부 큐 예약은 job의 due 시각에 이미 실행되므로 제공자 예약 필드가 없다.
            if (log.templateKey === "manual_sms" && log.triggerJobId
                && log.variables["origin"] === "ADMIN_DIRECT" && log.variables["manualQueueMode"] === "internal") {
                return { scheduledAtMs: null };
            }
            return isExplicitlyScheduled ? null : { scheduledAtMs: null };
        }
        if (!hasDate || !hasTime || typeof rawDate !== "string" || typeof rawTime !== "string") {
            return null;
        }
        if (!/^\d{8}$/.test(rawDate) || !/^\d{4}$/.test(rawTime)) {
            return null;
        }

        const isoDate = `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`;
        const isoTime = `${rawTime.slice(0, 2)}:${rawTime.slice(2, 4)}`;
        const scheduledAt = parseKstSchedule(isoDate, isoTime);
        if (!scheduledAt) {
            return null;
        }

        return {
            scheduledDate: rawDate,
            scheduledTime: rawTime,
            scheduledAtMs: scheduledAt.getTime(),
        };
    }

    private markSmsRetryRejected(
        log: MessageLogEntity,
        errorMessage: string,
        invocation: MessageRetryInvocation,
        retryDelayMs: number,
    ): void {
        log.status = "failed";
        log.providerAcceptanceState = "rejected";
        log.providerAcceptedAt = null;
        log.errorMessage = errorMessage;
        log.attempts += 1;
        log.lastAttemptAt = new Date(Date.now());
        log.variables = {
            ...log.variables,
            retrySafety: invocation === "manual"
                ? SMS_MANUAL_PROVIDER_REJECTED_RETRY_SAFETY
                : "provider-rejected",
        };
        if (invocation === "manual") {
            // A user-initiated history retry is a separate authorization event.
            // Keep the failed row available for a later deliberate retry, but
            // do not turn the provider's definitive rejection into an
            // unannounced worker submission.
            log.nextRetryAt = null;
            return;
        }
        // Trigger-delivery retries retain their existing bounded automatic
        // policy. Their provider-rejected marker remains distinct from the
        // manual marker above so a scheduler tick can continue that path.
        // 규칙 메시지-04: this attempt was admitted with the rule's 실패 시 재전송
        // on; sendRetryAttempt re-checks the rule's CURRENT value before keeping
        // this schedule, and the next pick is superseded at the boundary too.
        log.nextRetryAt = log.canRetry()
            ? new Date(Date.now() + retryDelayMs)
            : null;
    }

    private markSmsRetryPartial(log: MessageLogEntity, errorMessage: string): void {
        log.status = "failed";
        log.providerAcceptanceState = "uncertain";
        log.providerAcceptedAt = null;
        log.errorMessage = `${errorMessage} ${PARTIAL_RETRY_SUPERSEDED_REASON}`.trim();
        log.attempts += 1;
        log.lastAttemptAt = new Date(Date.now());
        log.nextRetryAt = null;
        log.variables = {
            ...log.variables,
            retrySafety: SMS_PARTIAL_RETRY_SAFETY,
        };
    }

    private markSmsRetryUncertain(log: MessageLogEntity, errorMessage: string): void {
        log.status = "failed";
        log.errorMessage = `${errorMessage} 문자 발송 결과가 불확실하여 자동 재전송을 중단했습니다. 제공자 이력 확인 후 수동 확인이 필요합니다.`;
        log.attempts += 1;
        log.lastAttemptAt = new Date(Date.now());
        log.nextRetryAt = null;
        log.variables = {
            ...log.variables,
            retrySafety: "uncertain",
        };
        log.providerAcceptanceState = log.providerAcceptanceState === "started"
            ? "uncertain"
            : log.providerAcceptanceState;
    }

    private beginProviderCall(log: MessageLogEntity, transaction?: Prisma.TransactionClient): Promise<MessageLogEntity> {
        if (!this.acceptanceService) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        return this.acceptanceService.beginProviderCall(log, transaction);
    }

    private providerResponseMessage(result: unknown): string {
        if (!this.isRecord(result)) {
            return "문자 발송 요청이 실패했습니다.";
        }
        const response = result["response"];
        if (!this.isRecord(response)) {
            return "문자 발송 요청이 실패했습니다.";
        }
        const message = response["message"];
        return typeof message === "string" && message.trim()
            ? message
            : "문자 발송 요청이 실패했습니다.";
    }

    private isRecord(value: unknown): value is Record<string, unknown> {
        return typeof value === "object" && value !== null && !Array.isArray(value);
    }

    private stringVariable(log: MessageLogEntity, key: string): string | undefined {
        const value = log.variables[key];
        return typeof value === "string" && value.trim() ? value : undefined;
    }

    private smsMessageTypeVariable(
        log: MessageLogEntity,
        key: string,
    ): "SMS" | "LMS" | "AUTO" | undefined {
        const value = this.stringVariable(log, key);
        return value === "SMS" || value === "LMS" || value === "AUTO" ? value : undefined;
    }

    private booleanVariable(log: MessageLogEntity, key: string): boolean {
        return this.stringVariable(log, key) === "true";
    }
}
