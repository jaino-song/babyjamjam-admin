import {
    hasSingleServiceRecordBundleUrl, isRecordLinkGroupSnapshotV2, renderServiceRecordLinks, serviceRecordBundleTokenFromUrl,
} from "@babyjamjam/shared/message/service-record-links";
import { ConfigService } from "@nestjs/config";
import { MESSAGE_AUTOMATION_DATABASE, type MessageAutomationDatabase } from "domain/repositories/message-automation-database.repository.interface";
import { hasApprovedRecordLinkSender, lockRecordLinkSchedule } from "infrastructure/database/repositories/record-link-recovery.repository";
import { isRecordLinkGroup, recordLinkHash, resolveRecordLinkGroup, RECORD_LINK_GROUP_CHANGED, RECORD_LINK_GROUP_LOG_MARKER } from "./service-record-link-group-source";
import { serviceRecordGroupUrl } from "./service-record-link-group.service";
import { RECEIPT_RECOVERY_PREFIX, type ReceiptRecoveryProof } from "domain/constants/receipt-job-recovery";
import type { ReceiptDeliveryCheck, ReceiptReadiness } from "./sms-trigger-payload-enricher.registry";
import {
    isStandaloneReceiptJob, standaloneReceiptReference, STANDALONE_RECEIPT_HISTORY_PLACEHOLDER, STANDALONE_RECEIPT_LOG_REFERENCE,
    type StandaloneReceiptRequest,
} from "domain/entities/standalone-receipt-request";
import {
    MANUAL_DEDUPE_MARKER, SERVICE_END_NOTICE_RULE_ID, SERVICE_END_NOTICE_BUTTON_URL_PAYLOAD_KEY,
    SERVICE_END_NOTICE_RECEIPT_URL_TEMPLATE_VARIABLE, SERVICE_END_NOTICE_SMS_LOG_TEMPLATE_KEY,
} from "domain/constants/service-end-notice-message";
import { RECEIPT_LINK_KIND } from "domain/repositories/receipt-link-token.repository.interface";
import { AUTOMATION_CONSENT_CANCEL_REASON, MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON } from "domain/constants/message-automation-policy";
import { SMS_TEMPLATE_DELIVERY, type SmsTemplateDeliveryConfig } from "domain/constants/sms-template-delivery";
import { OCCURRENCE_ALREADY_ACCEPTED, SMS_OCCURRENCE_HOLD_FIELD } from "domain/entities/message-occurrence";
import { AligoDefaultSenderPolicyService } from "./aligo-default-sender-policy.service";
import { normalizePhone } from "application/utils/normalize-phone";
import { MANUAL_SMS_TEMPLATE_KEY, MANUAL_SMS_RULE_PREFIX, type MessageTriggerJobTemplateKey } from "domain/constants/message-trigger-catalog";
import { publicMessageVariables, messageQuietHoldVariables, parseMessageQuietHold, type MessageQuietHold } from "domain/message-policy-evaluator";
import { MESSAGE_TRIGGER_JOB_REPOSITORY, type IMessageTriggerJobRepository } from "domain/repositories/message-trigger-job.repository.interface";
import { agentAutomationConcreteJobDigest } from "./agent-automation-job-binding";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import { MessageQuietHoursService, isQuietHoursCanceled, recordQuietHoursRefusal, runSmsQuietHoursAdmission, QUIET_HOURS_CANCEL_REASON } from "./message-quiet-hours.service";
import { MessageTriggerRecipientType } from "domain/constants/message-trigger-catalog";
import { isCaregiverTriggerTemplate } from "domain/constants/message-trigger-catalog";
import { CaregiverTemplateResolverService } from "./caregiver-template-resolver.service";
import { isCaregiverSystemTemplateKey } from "domain/constants/system-template-registry";
import { Prisma, type message_log, type message_trigger_job, type receipt_link_token } from "@prisma/client";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { createHash } from "node:crypto";
import { SystemSettingService } from "./system-setting.service";
import { AligoService } from "application/services/aligo.service";
import { SystemTemplateService } from "application/services/system-template.service";
import {
    resolveAligoSmsMessageType,
    type AligoSmsMessageType,
} from "application/dto/aligo/send-sms.dto";
import { SYSTEM_TEMPLATE_REGISTRY, SystemTemplateKey } from "domain/constants/system-template-registry";
import { MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { MessageTriggerJobEntity, type MessageTriggerJobPayload } from "domain/entities/message-trigger-job.entity";
import { SmsAutomationSafeguardService, smsAutomationSafeguardReason } from "./sms-automation-safeguard.service";
import { BranchSystemTemplateSnapshotError } from "domain/entities/branch-system-template-snapshot";
import { SMS_DELIVERY_SNAPSHOT_VARIABLE } from "domain/constants/sms-delivery-snapshot";
import { SERVICE_RECORD_REMINDER_LINKS_VARIABLE } from "domain/constants/service-record-reminder-message";
import { isReservedAutomationJob } from "domain/constants/agent-automation-storage";
import { isManualMessageTriggerJob } from "domain/constants/message-trigger-job-ownership";
import { AgentAutomationDispatchUncertainError } from "domain/errors/agent-automation-dispatch-uncertain.error";
import { AgentAutomationDeliveryGateService } from "./agent-automation-delivery-gate.service";
import { TriggerJobDeferredError } from "domain/errors/trigger-job-deferred.error";
import {
    MESSAGE_TRIGGER_RULE_REPOSITORY,
    IMessageTriggerRuleRepository,
} from "domain/repositories/message-trigger-rule.repository.interface";
import { resolveRuleRetryPermission } from "application/services/message-automation-activation.service";
import {
    MessageLogEntity,
    MessageLogStatus,
} from "domain/entities/message-log.entity";
import {
    MESSAGE_LOG_REPOSITORY,
    IMessageLogRepository,
} from "domain/repositories/message-log.repository.interface";
import { isTransientPrismaConnectivityError } from "infrastructure/database/prisma-error.utils";
import {
    buildSmsProviderAcceptanceFingerprint,
    buildSmsProviderAcceptanceKey,
    SmsProviderAcceptanceService,
    SmsOccurrenceBlockedError,
} from "./sms-provider-acceptance.service";
import { SmsTriggerDeliverySkipError, SmsTriggerPayloadEnricherRegistry } from "./sms-trigger-payload-enricher.registry";
import { buildAutomationRetrySealVariables } from "./automation-retry-seal";
import { classifySmsProviderOutcome, classifySmsProviderRejection, countSmsRecipients, isSmsPreSendError } from "./sms-provider-outcome.service";

type QuietDraft = Pick<message_log, "id" | "branchId" | "triggerJobId" | "provider" | "status" | "attempts" | "nextRetryAt"
    | "providerAcceptanceState" | "providerCallStartedAt" | "providerAcceptedAt" | "aligoMid" | "providerAcceptanceKey"
    | "providerAcceptanceFingerprint" | "updatedAt" | "variables">;

type ManualSourceCancellation = { valid: false; reason: "Manual sender changed" | "Manual recipient changed"; canceledAt: Date };
type ManualSourceValidation = { valid: true } | ManualSourceCancellation;

type StandaloneReceiptHistoryJob = Pick<message_trigger_job,
    "id" | "branchId" | "clientId" | "ruleId" | "templateKey" | "dedupeKey" | "recipientType" | "recipientPhone"
    | "employeeScheduleId" | "standaloneRequestId" | "standaloneIssuedTokenId" | "payload">;
type StandaloneReceiptHistoryToken = Pick<receipt_link_token,
    "id" | "jobId" | "branchId" | "clientId" | "kind" | "linkTokenHash">;
type StandaloneReceiptHistoryCandidate = {
    log: MessageLogEntity;
    job: Pick<MessageTriggerJobEntity, "id" | "branchId" | "templateKey" | "payload">;
    request: StandaloneReceiptRequest;
    tokenId: string;
    reference: string;
};

/**
 * Bump this whenever the catalog-to-provider mapping changes. The value is
 * included in the approval fingerprint so an approved retry cannot silently
 * adopt a different title, template key, or provider routing rule.
 */
export const SMS_DELIVERY_CONFIG_VERSION = "sms-template-delivery-v1";
export { SMS_DELIVERY_SNAPSHOT_VARIABLE, SMS_TEMPLATE_DELIVERY };
export type { SmsTemplateDeliveryConfig };

export interface SmsTriggerDeliverySnapshot {
    readonly templateKey: MessageTriggerJobTemplateKey;
    /** The exact receiver value passed to AligoService (before provider normalization). */
    readonly receiver: string;
    readonly maskedReceiver: string;
    readonly recipientName: string;
    readonly message: string;
    readonly title: string;
    readonly requestedDeliveryType: "AUTO" | AligoSmsMessageType;
    readonly deliveryType: AligoSmsMessageType;
    readonly estimatedCost: string;
    readonly templateVersion: string;
    readonly templateHash: string;
    readonly configVersion: string;
    readonly configHash: string;
    readonly snapshotHash: string;
    readonly systemTemplateKey?: SystemTemplateKey;
    readonly standaloneLink?: { reference: string; url: string };
}

/**
 * The provider-bound values prepared before the dispatch authorization fence.
 * `serializedSnapshot` (a digest for bundle jobs) is persisted before the common
 * client/source lock is acquired so authorization can prove that the worker
 * will send exactly the values that were prepared.
 */
export interface SmsTriggerDeliveryPreparation {
    readonly snapshot: Readonly<SmsTriggerDeliverySnapshot>;
    readonly serializedSnapshot: string;
}

interface ResolvedSmsTemplate {
    content: string;
    version: string;
    hash: string;
    requiredVariableKeys: string[];
}

/** The two caregiver reminders: their links are not a record-link group and are written at send time. */
function isServiceRecordReminderTemplate(templateKey: string): boolean {
    return templateKey === MessageTriggerTemplateKey.SERVICE_RECORD_REMINDER
        || templateKey === MessageTriggerTemplateKey.SERVICE_RECORD_MISSED_DATES;
}

function reminderBundleUrl(job: MessageTriggerJobEntity): string | null {
    const url = job.payload.templateVariables["serviceRecordUrl"];
    return isServiceRecordReminderTemplate(job.templateKey) && url && serviceRecordBundleTokenFromUrl(url) ? url : null;
}

/** The labelled links the reminder enricher stored for a caregiver who has several; null for one link or none. */
function readReminderLinks(job: MessageTriggerJobEntity): { householdBabyCount: number; members: Array<{ activeRank: number; url: string }> } | null {
    const stored = job.payload.templateVariables[SERVICE_RECORD_REMINDER_LINKS_VARIABLE];
    if (!isServiceRecordReminderTemplate(job.templateKey) || !stored) return null;
    try {
        const parsed = JSON.parse(stored) as { householdBabyCount?: unknown; members?: unknown };
        const members = Array.isArray(parsed.members) ? parsed.members : [];
        if (!Number.isSafeInteger(parsed.householdBabyCount) || members.length < 2
            || members.some((member) => !Number.isSafeInteger(member?.activeRank) || typeof member?.url !== "string")) return null;
        return {
            householdBabyCount: parsed.householdBabyCount as number,
            members: members.map(({ activeRank, url }: { activeRank: number; url: string }) => ({ activeRank, url })),
        };
    } catch {
        return null;
    }
}

export class MissingSmsTemplateVariablesError extends Error {
    constructor(readonly variableKeys: string[]) {
        super(`SMS template is missing required values: ${variableKeys.join(", ")}`);
        this.name = "MissingSmsTemplateVariablesError";
    }
}

@Injectable()
export class SmsTriggerDeliveryService {
    private readonly logger = new Logger(SmsTriggerDeliveryService.name);

    private readonly receiptRefusals = new WeakMap<MessageTriggerJobEntity, ReceiptRecoveryProof | null>();
    private readonly receiptProviderFences = new WeakMap<MessageTriggerJobEntity,
        (transaction: Prisma.TransactionClient) => Promise<"allow" | "canceled" | "released" | "reopened" | "lost">>();

    receiptRefusal(job: MessageTriggerJobEntity): ReceiptRecoveryProof | null | undefined {
        return this.receiptRefusals.get(job);
    }

    checkReceiptRecovery(branchId: string, clientId: number, check: ReceiptDeliveryCheck,
        transaction: Prisma.TransactionClient): Promise<ReceiptReadiness> {
        return this.enricherRegistry?.get(MessageTriggerTemplateKey.SERVICE_END_NOTICE)?.checkRecovery?.(
            branchId, clientId, check, transaction,
        ) ?? Promise.resolve({ kind: "terminal" });
    }

    setReceiptProviderFence(job: MessageTriggerJobEntity,
        fence: (transaction: Prisma.TransactionClient) => Promise<"allow" | "canceled" | "released" | "reopened" | "lost">): void {
        this.receiptProviderFences.set(job, fence);
    }

    constructor(
        private readonly aligoService: AligoService,
        private readonly systemTemplateService: SystemTemplateService,
        @Inject(MESSAGE_LOG_REPOSITORY)
        private readonly logRepository: IMessageLogRepository,
        @Optional()
        private readonly acceptanceService?: SmsProviderAcceptanceService,
        @Optional()
        private readonly enricherRegistry?: SmsTriggerPayloadEnricherRegistry,
        @Optional()
        private readonly automationDeliveryGate?: AgentAutomationDeliveryGateService,
        @Optional()
        @Inject(MESSAGE_TRIGGER_RULE_REPOSITORY)
        private readonly ruleRepository?: IMessageTriggerRuleRepository,
        // Mandatory Nest dependency; timing never falls back after a failed read.
        private readonly systemSettingService?: SystemSettingService,
        private readonly caregiverTemplates?: CaregiverTemplateResolverService,
        // Required Nest provider; direct legacy builders must prove validated quiet-OFF.
        private readonly quietHours?: MessageQuietHoursService,
        @Inject(MESSAGE_TRIGGER_JOB_REPOSITORY) private readonly jobRepository?: IMessageTriggerJobRepository,
        private readonly defaultSender?: AligoDefaultSenderPolicyService,
        @Optional() @Inject(MESSAGE_AUTOMATION_DATABASE) private readonly groupDatabase?: MessageAutomationDatabase,
        @Optional() private readonly groupConfig?: ConfigService,
        @Optional() private readonly groupSafeguard?: SmsAutomationSafeguardService,
    ) {}

    /**
     * 규칙 메시지-04: the rule's CURRENT 실패 시 재전송, read BEFORE any provider
     * bookkeeping starts. The rule being off means a rejection is final; a
     * missing rule row (or no repository) means on. A failed read is neither:
     * nothing has been sent yet, so the job is deferred as a transient
     * infrastructure failure instead of guessing a permission.
     *
     * Manual-owned jobs (agent-approved retries and scheduled sends, manual
     * service-record-link and service-end sends) are not governed by the
     * automatic rule retry policy: the read is skipped, so an unreadable policy
     * can neither defer nor fail them.
     */
    private async readRuleRetryOnFailureOrDefer(job: MessageTriggerJobEntity): Promise<boolean> {
        if (job.ruleId.startsWith(MANUAL_SMS_RULE_PREFIX)) return false;
        if (isManualMessageTriggerJob(job)) return true;
        if (!this.ruleRepository || !job.branchId) return true;
        try {
            const rule = await this.ruleRepository.findByIdIncludingGlobal(job.branchId, job.ruleId);
            return resolveRuleRetryPermission(rule) !== "off";
        } catch (error) {
            this.logger.warn(
                `Failed to read retryOnFailure for rule ${job.ruleId}; deferring job ${job.id}: ${this.formatErrorMessage(error)}`,
            );
            throw new TriggerJobDeferredError("transient", "Rule retry policy could not be read");
        }
    }

    /**
     * Same read for a job whose dispatch is already committed (the prepared
     * path): deferring would re-queue a `dispatching` job for a second send, so a
     * failed read here is final instead - the provider is still called once, but
     * a rejection schedules nothing.
     */
    private async readRuleRetryOnFailureForDispatchedJob(job: MessageTriggerJobEntity): Promise<boolean> {
        try {
            return await this.readRuleRetryOnFailureOrDefer(job);
        } catch (error) {
            if (error instanceof TriggerJobDeferredError) return false;
            throw error;
        }
    }

    canHandle(templateKey: MessageTriggerJobTemplateKey): boolean {
        return templateKey === MANUAL_SMS_TEMPLATE_KEY || Boolean(SMS_TEMPLATE_DELIVERY[templateKey]);
    }

    /**
     * Resolve the exact provider-bound values without mutating the job or
     * calling Aligo. Agent approval, revalidation, and retry execution all use
     * this resolver so they share one immutable snapshot contract.
     */
    async resolveDeliverySnapshot(job: MessageTriggerJobEntity): Promise<Readonly<SmsTriggerDeliverySnapshot>> {
        this.assertDeliveryJob(job);
        if (!job.branchId) {
            throw new Error(`SMS trigger job ${job.id} is missing branchId`);
        }

        const config = job.templateKey === MANUAL_SMS_TEMPLATE_KEY
            ? { smsLogTemplateKey: "manual_sms", automationKey: "ADMIN_DIRECT", triggerType: "manual", title: job.payload.templateVariables["title"] ?? "", usePayloadMessage: true }
            : SMS_TEMPLATE_DELIVERY[job.templateKey];
        if (!config) {
            throw new Error(`SMS trigger template ${job.templateKey} is not supported`);
        }

        if (isStandaloneReceiptJob(job)) {
            const link = await this.resolveStandaloneLink(job);
            const staged = this.readStagedSnapshot(job, {
                receiver: job.payload.recipientPhone,
                maskedReceiver: this.maskedReceiver(job.payload.recipientPhone),
                requestedDeliveryType: "AUTO",
            }, link);
            if (staged) return Object.freeze(staged);

            const smsJob = job.withPayloadOverride({
                buttonUrl: link.url,
                templateVariables: { ...job.payload.templateVariables, [SERVICE_END_NOTICE_RECEIPT_URL_TEMPLATE_VARIABLE]: link.url },
            });
            const resolved = await this.resolveCanonicalSnapshot(smsJob, config);
            if (!resolved.message.includes(link.url) || resolved.message.includes(link.reference)) {
                throw new SmsTriggerDeliverySkipError("standalone_receipt_template_invalid");
            }
            return Object.freeze({ ...resolved, standaloneLink: link });
        }
        const canonical = await this.resolveCanonicalSnapshot(job, config);
        if (isRecordLinkGroupSnapshotV2(job.payload.recordLinkGroup)) {
            const staged = job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE];
            if (staged !== undefined && staged !== this.serializeBundleSnapshot(canonical)) {
                throw new SmsTriggerDeliverySkipError(RECORD_LINK_GROUP_CHANGED);
            }
            return canonical;
        }
        const staged = this.readStagedSnapshot(job, canonical);
        if (staged) {
            if (staged.snapshotHash !== canonical.snapshotHash) {
                throw new Error("SMS delivery template or provider configuration changed after staging");
            }
            return staged;
        }

        return canonical;
    }

    private async resolveStandaloneLink(job: MessageTriggerJobEntity): Promise<NonNullable<SmsTriggerDeliverySnapshot["standaloneLink"]>> {
        const enricher = this.enricherRegistry?.get(MessageTriggerTemplateKey.SERVICE_END_NOTICE);
        if (job.templateKey !== MessageTriggerTemplateKey.SERVICE_END_NOTICE || !enricher?.resolveStandaloneReceiptUrl) {
            throw new SmsTriggerDeliverySkipError("standalone_receipt_unusable");
        }
        return Object.freeze({ reference: standaloneReceiptReference(job.id), url: await enricher.resolveStandaloneReceiptUrl(job) });
    }

    standaloneReceiptHistoryCandidate(
        branchId: string, clientId: number, log: MessageLogEntity, row: StandaloneReceiptHistoryJob,
    ): StandaloneReceiptHistoryCandidate | undefined {
        if (log.branchId !== branchId || log.clientId !== clientId || log.triggerJobId !== row.id
            || log.status !== "sent" || log.provider !== "aligo_sms" || log.templateKey !== SERVICE_END_NOTICE_SMS_LOG_TEMPLATE_KEY
            || row.branchId !== branchId || row.clientId !== clientId
            || row.templateKey !== MessageTriggerTemplateKey.SERVICE_END_NOTICE || row.ruleId !== SERVICE_END_NOTICE_RULE_ID
            || row.recipientType !== MessageTriggerRecipientType.CLIENT || row.employeeScheduleId !== null
            || row.dedupeKey !== `${SERVICE_END_NOTICE_RULE_ID}:client:${clientId}${MANUAL_DEDUPE_MARKER}${row.id}`
            || !row.standaloneRequestId || !row.standaloneIssuedTokenId) return;

        const payload = row.payload as unknown as MessageTriggerJobPayload | null;
        const request = payload?.standaloneReceipt;
        const reference = standaloneReceiptReference(row.id);
        if (!request || request.version !== 1 || request.requestId !== row.standaloneRequestId
            || request.jobId !== row.id || request.branchId !== branchId || request.clientId !== clientId
            || typeof request.nonce !== "string" || !/^[a-f0-9]{64}$/.test(request.nonce)
            || typeof request.recipientPhone !== "string" || !request.recipientPhone
            || request.recipientPhone !== row.recipientPhone || request.recipientPhone !== payload.recipientPhone
            || request.recipientPhone !== log.recipientPhone || request.recipientPhone !== log.receiver
            || payload.clientId !== clientId || payload[SERVICE_END_NOTICE_BUTTON_URL_PAYLOAD_KEY] !== reference
            || payload.templateVariables?.[SERVICE_END_NOTICE_RECEIPT_URL_TEMPLATE_VARIABLE] !== reference
            || !payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE]
            || log.variables?.[STANDALONE_RECEIPT_LOG_REFERENCE] !== reference) return;

        const job = { id: row.id, branchId, templateKey: row.templateKey, payload };
        return { log, job, request, tokenId: row.standaloneIssuedTokenId, reference };
    }

    /** Recover historical text with persisted proof only. A token's current validity is irrelevant here. */
    readStandaloneReceiptHistoryMessage(
        { log, job, request, tokenId, reference }: StandaloneReceiptHistoryCandidate,
        token: StandaloneReceiptHistoryToken | undefined,
    ): string | undefined {
        if (!token || token.id !== tokenId || token.jobId !== job.id || token.branchId !== request.branchId
            || token.clientId !== request.clientId || token.kind !== RECEIPT_LINK_KIND.STANDALONE) return;

        try {
            const enricher = this.enricherRegistry?.get(MessageTriggerTemplateKey.SERVICE_END_NOTICE);
            const url = enricher?.deriveStandaloneReceiptHistoryUrl?.(request, token.linkTokenHash);
            if (!url) return;
            const snapshot = this.readStagedSnapshot(job, {
                receiver: request.recipientPhone,
                maskedReceiver: this.maskedReceiver(request.recipientPhone),
                requestedDeliveryType: "AUTO",
            }, { reference, url });
            if (snapshot && log.messageBody === this.historyMessage(snapshot)
                && log.variables["standaloneReceiptSnapshotHash"] === snapshot.snapshotHash
                && log.variables["title"] === snapshot.title && log.variables["msgType"] === snapshot.requestedDeliveryType
                && log.providerAcceptanceFingerprint === this.providerFingerprint(job, log.templateKey, snapshot)) {
                return snapshot.message;
            }
        } catch {
            // Invalid proof and changed derivation settings both leave the stored history usable.
        }
    }

    async validateStandaloneHandoff(
        job: MessageTriggerJobEntity,
        snapshot: Readonly<SmsTriggerDeliverySnapshot>,
        tx: Prisma.TransactionClient,
    ): Promise<void> {
        const enricher = this.enricherRegistry?.get(MessageTriggerTemplateKey.SERVICE_END_NOTICE);
        if (!snapshot.standaloneLink || !enricher?.validateStandaloneHandoff) {
            throw new SmsTriggerDeliverySkipError("standalone_receipt_unusable");
        }
        await enricher.validateStandaloneHandoff(job, snapshot.standaloneLink.url, tx);
    }

    /** Reconstruct an exact provider-bound snapshot for a persisted transport retry. */
    async resolveStandaloneLogRetry(
        job: MessageTriggerJobEntity,
        log: MessageLogEntity,
        verified?: Readonly<SmsTriggerDeliverySnapshot>,
    ): Promise<Readonly<SmsTriggerDeliverySnapshot>> {
        if (!this.hasStagedDeliverySnapshot(job)) throw new SmsTriggerDeliverySkipError("standalone_receipt_retry_unusable");
        const snapshot = verified ?? await this.resolveDeliverySnapshot(job);
        if (!snapshot.standaloneLink
            || (verified && this.serializeSnapshot(verified) !== job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE]) || log.branchId !== job.branchId
            || log.triggerJobId !== job.id || log.clientId !== job.clientId || log.provider !== "aligo_sms"
            || log.templateKey !== SERVICE_END_NOTICE_SMS_LOG_TEMPLATE_KEY
            || log.variables[STANDALONE_RECEIPT_LOG_REFERENCE] !== snapshot.standaloneLink.reference
            || log.receiver !== snapshot.receiver || log.messageBody !== this.historyMessage(snapshot)
            || log.variables["standaloneReceiptSnapshotHash"] !== snapshot.snapshotHash
            || log.variables["title"] !== snapshot.title || log.variables["msgType"] !== snapshot.requestedDeliveryType
            || log.providerAcceptanceFingerprint !== this.providerFingerprint(job, log.templateKey, snapshot)) {
            throw new SmsTriggerDeliverySkipError("standalone_receipt_retry_unusable");
        }
        return snapshot;
    }

    /** Only the locked date reconciler may rebind a never-started, exact-job DEFER draft. */
    async refreshPendingQuietAttempt(previous: MessageTriggerJobEntity, job: MessageTriggerJobEntity,
        transaction: Prisma.TransactionClient): Promise<void> {
        const refuse = () => { throw new AgentAutomationDispatchUncertainError(); };
        if (!job.branchId || previous.id !== job.id || previous.branchId !== job.branchId
            || previous.ruleId !== job.ruleId || previous.clientId !== job.clientId
            || previous.employeeScheduleId !== job.employeeScheduleId || previous.recipientType !== job.recipientType
            || previous.templateKey !== job.templateKey || previous.dedupeKey !== job.dedupeKey
            || previous.scheduledFor.getTime() !== job.scheduledFor.getTime()
            || [previous, job].some(row => row.status !== "pending" || row.claimToken !== null
                || row.processingDeadlineAt !== null || isManualMessageTriggerJob(row) || isReservedAutomationJob(row)
                || row.payload.taskAutomationReference)) return refuse();
        await transaction.$queryRaw(Prisma.sql`SELECT id FROM "message_log"
            WHERE branch_id = ${job.branchId}::uuid AND trigger_job_id = ${job.id}
              AND provider = 'aligo_sms' ORDER BY id FOR UPDATE`);
        const logs = await transaction.message_log.findMany({
            where: { branchId: job.branchId, triggerJobId: job.id, provider: "aligo_sms" }, orderBy: { id: "asc" },
        });
        if (!logs.length) return;
        const draft = this.proveQuietDraft(job, logs);
        if (!draft || previous.attempts !== job.attempts
            || !previous.nextAttemptAt || previous.nextAttemptAt < draft.hold.releaseAt
            || job.nextAttemptAt?.getTime() !== previous.nextAttemptAt.getTime()
            || (previous.payload.existingMessageLogId !== undefined && previous.payload.existingMessageLogId !== draft.log.id)
            || (job.payload.existingMessageLogId !== undefined && job.payload.existingMessageLogId !== draft.log.id)) return refuse();

        if (!await this.rewriteQuietDraft(job, draft, transaction)) return refuse();
        job.quietHold = draft.hold;
    }

    /** The caller has already locked this processing job and owns the rollback boundary. */
    async refreshClaimedQuietAttempt(
        job: MessageTriggerJobEntity,
        storedPayload: Prisma.JsonValue,
        transaction: Prisma.TransactionClient,
        writeRecipe: () => Promise<MessageTriggerJobEntity | null>,
    ): Promise<"rebound" | "protected" | "lost"> {
        const logs = await transaction.$queryRaw<QuietDraft[]>(Prisma.sql`
            SELECT id, branch_id AS "branchId", trigger_job_id AS "triggerJobId", provider, status, attempts,
                next_retry_at AS "nextRetryAt", variables, updated_at AS "updatedAt",
                provider_acceptance_state AS "providerAcceptanceState", provider_acceptance_key AS "providerAcceptanceKey",
                provider_acceptance_fingerprint AS "providerAcceptanceFingerprint",
                provider_call_started_at AS "providerCallStartedAt", provider_accepted_at AS "providerAcceptedAt", aligo_mid AS "aligoMid"
            FROM message_log WHERE branch_id = ${job.branchId}::uuid AND trigger_job_id = ${job.id}
              AND provider = 'aligo_sms' ORDER BY id FOR UPDATE
        `);
        // Waiting for the draft lock may have exhausted this claim's lease.
        if (!job.processingDeadlineAt || job.processingDeadlineAt.getTime() <= Date.now()) return "lost";

        const draft = this.proveQuietDraft(job, logs);
        if (!draft || !job.quietHold || draft.hold.releaseAt.getTime() !== job.quietHold.releaseAt.getTime()
            || draft.hold.policyRevision !== job.quietHold.policyRevision
            || (storedPayload && typeof storedPayload === "object" && "existingMessageLogId" in storedPayload
                && storedPayload["existingMessageLogId"] !== draft.log.id)) return "protected";

        const rebound = await writeRecipe();
        return rebound && await this.rewriteQuietDraft(rebound, draft, transaction) ? "rebound" : "lost";
    }

    private proveQuietDraft(job: MessageTriggerJobEntity, logs: QuietDraft[]): { log: QuietDraft; hold: MessageQuietHold } | null {
        const [log] = logs;
        if (logs.length !== 1 || !log) return null;
        const hold = parseMessageQuietHold(log.variables);
        const variables = log.variables && typeof log.variables === "object" && !Array.isArray(log.variables) ? log.variables : {};
        // Trigger preparation may have deferred, but the provider draft must never have started or retried.
        if (!hold || log.branchId !== job.branchId || log.triggerJobId !== job.id || log.provider !== "aligo_sms"
            || hold.originalScheduledFor.getTime() !== job.scheduledFor.getTime()
            || log.status !== "pending" || log.attempts !== 0 || log.nextRetryAt !== null
            || log.providerAcceptanceState !== "prepared" || log.providerCallStartedAt !== null
            || log.providerAcceptedAt !== null || log.aligoMid !== null
            || log.providerAcceptanceKey !== buildSmsProviderAcceptanceKey("automation", `${job.branchId}:${job.id}`)
            || !log.providerAcceptanceFingerprint?.trim()
            || ["partial", "uncertain", "delivered", "manual-provider-rejected"].includes(String(variables["retrySafety"] ?? ""))) return null;
        return { log, hold };
    }

    private async rewriteQuietDraft(job: MessageTriggerJobEntity, { log, hold }: { log: QuietDraft; hold: MessageQuietHold },
        transaction: Prisma.TransactionClient): Promise<boolean> {
        this.assertDeliveryJob(job);
        const config = SMS_TEMPLATE_DELIVERY[job.templateKey as MessageTriggerTemplateKey];
        if (!config) return false;
        const snapshot = await this.resolveCanonicalDeliverySnapshot(job, transaction);
        const refreshed = this.buildSmsLog({ job, config, snapshot, receiver: snapshot.receiver, status: "pending",
            aligoMid: null, errorMessage: null, msgType: snapshot.requestedDeliveryType,
            templateVariables: job.payload.templateVariables, retryDelayMs: 0 });
        const changed = await transaction.message_log.updateMany({
            where: { id: log.id, branchId: job.branchId, triggerJobId: job.id, provider: "aligo_sms",
                status: "pending", attempts: 0, nextRetryAt: null, providerAcceptanceState: "prepared",
                providerCallStartedAt: null, providerAcceptedAt: null, aligoMid: null, updatedAt: log.updatedAt,
                providerAcceptanceKey: log.providerAcceptanceKey, providerAcceptanceFingerprint: log.providerAcceptanceFingerprint,
                variables: { equals: log.variables as Prisma.InputJsonValue } },
            data: { receiver: refreshed.receiver, messageBody: refreshed.messageBody,
                recipientName: refreshed.recipientName, recipientPhone: refreshed.recipientPhone,
                templateKey: refreshed.templateKey, providerAcceptanceFingerprint: refreshed.providerAcceptanceFingerprint,
                variables: { ...refreshed.variables, ...messageQuietHoldVariables(hold) } },
        });
        return changed.count === 1;
    }

    async hasAcceptedOccurrence(job: MessageTriggerJobEntity, transaction?: Prisma.TransactionClient): Promise<boolean> {
        return await this.jobRepository?.hasAcceptedOccurrence?.(job, transaction) ?? false;
    }

    /** Resolve the current provider-bound target without trusting staged data. */
    async resolveCanonicalDeliverySnapshot(job: MessageTriggerJobEntity, transaction?: Prisma.TransactionClient): Promise<Readonly<SmsTriggerDeliverySnapshot>> {
        this.assertDeliveryJob(job);
        if (!job.branchId) {
            throw new Error(`SMS trigger job ${job.id} is missing branchId`);
        }
        const config = job.templateKey === MANUAL_SMS_TEMPLATE_KEY
            ? { smsLogTemplateKey: "manual_sms", automationKey: "ADMIN_DIRECT", triggerType: "manual", title: job.payload.templateVariables["title"] ?? "", usePayloadMessage: true }
            : SMS_TEMPLATE_DELIVERY[job.templateKey];
        if (!config) {
            throw new Error(`SMS trigger template ${job.templateKey} is not supported`);
        }
        return this.resolveCanonicalSnapshot(job, config, transaction);
    }

    /**
     * Validate the exact target that was shown to the approver and rebuild it
     * with the current receiver identity. The durable target never contains a
     * raw phone number.
     */
    approvedSnapshotForExecution(
        job: MessageTriggerJobEntity,
        targetSnapshot: Record<string, unknown>,
        canonical: SmsTriggerDeliverySnapshot,
    ): Readonly<SmsTriggerDeliverySnapshot> {
        const readString = (key: string): string => {
            const value = targetSnapshot[key];
            if (typeof value !== "string") throw new Error(`approved SMS snapshot field ${key} is invalid`);
            return value;
        };
        if (readString("templateKey") !== job.templateKey) throw new Error("approved SMS template key changed");
        if (readString("receiver") !== canonical.maskedReceiver) throw new Error("approved SMS recipient changed");
        if (targetSnapshot["requestedDeliveryType"] !== "AUTO") throw new Error("approved SMS requested delivery type changed");
        const deliveryType = readString("deliveryType") as AligoSmsMessageType;
        if (deliveryType !== "SMS" && deliveryType !== "LMS") throw new Error("approved SMS delivery type is invalid");

        const candidateWithoutHash: Omit<SmsTriggerDeliverySnapshot, "snapshotHash"> = {
            templateKey: job.templateKey,
            receiver: canonical.receiver,
            maskedReceiver: canonical.maskedReceiver,
            recipientName: canonical.recipientName,
            message: readString("messageBody"),
            title: readString("title"),
            requestedDeliveryType: "AUTO",
            deliveryType,
            estimatedCost: readString("estimatedCost"),
            templateVersion: readString("templateVersion"),
            templateHash: readString("templateHash"),
            configVersion: readString("configVersion"),
            configHash: readString("configHash"),
            ...(typeof targetSnapshot["systemTemplateKey"] === "string"
                ? { systemTemplateKey: targetSnapshot["systemTemplateKey"] as SystemTemplateKey }
                : {}),
        };
        const snapshotHash = readString("snapshotHash");
        if (this.hashSnapshot(candidateWithoutHash) !== snapshotHash || snapshotHash !== canonical.snapshotHash) {
            throw new Error("approved SMS snapshot does not match the current provider-bound target");
        }

        return Object.freeze({ ...candidateWithoutHash, snapshotHash });
    }

    /** Return only fields safe to persist in an approval target snapshot. */
    snapshotForApproval(snapshot: SmsTriggerDeliverySnapshot): Record<string, unknown> {
        return {
            templateKey: snapshot.templateKey,
            receiver: snapshot.maskedReceiver,
            messageBody: this.historyMessage(snapshot),
            title: snapshot.title,
            requestedDeliveryType: snapshot.requestedDeliveryType,
            deliveryType: snapshot.deliveryType,
            estimatedCost: snapshot.estimatedCost,
            templateVersion: snapshot.templateVersion,
            templateHash: snapshot.templateHash,
            configVersion: snapshot.configVersion,
            configHash: snapshot.configHash,
            snapshotHash: snapshot.snapshotHash,
            ...(snapshot.systemTemplateKey ? { systemTemplateKey: snapshot.systemTemplateKey } : {}),
        };
    }

    /**
     * Stage exact rendered values on an agent retry job. The serialized form
     * intentionally omits the raw receiver so persisted approval/log payloads
     * cannot disclose it.
     */
    serializeSnapshot(snapshot: SmsTriggerDeliverySnapshot): string {
        return JSON.stringify({
            templateKey: snapshot.templateKey,
            maskedReceiver: snapshot.maskedReceiver,
            recipientName: snapshot.recipientName,
            message: snapshot.standaloneLink
                ? snapshot.message.replaceAll(snapshot.standaloneLink.url, snapshot.standaloneLink.reference)
                : snapshot.message,
            ...(snapshot.standaloneLink ? { standaloneReceiptLinkReference: snapshot.standaloneLink.reference } : {}),
            title: snapshot.title,
            requestedDeliveryType: snapshot.requestedDeliveryType,
            deliveryType: snapshot.deliveryType,
            estimatedCost: snapshot.estimatedCost,
            templateVersion: snapshot.templateVersion,
            templateHash: snapshot.templateHash,
            configVersion: snapshot.configVersion,
            configHash: snapshot.configHash,
            snapshotHash: snapshot.snapshotHash,
            ...(snapshot.systemTemplateKey ? { systemTemplateKey: snapshot.systemTemplateKey } : {}),
        });
    }

    private serializeBundleSnapshot(snapshot: SmsTriggerDeliverySnapshot): string {
        // The job proof identifies the bundle. Persist only the provider-bound
        // digest so preparation never copies the link into the queue payload.
        return JSON.stringify({ snapshotHash: snapshot.snapshotHash });
    }

    async sendJob(job: MessageTriggerJobEntity): Promise<boolean> {
        this.assertDeliveryJob(job);
        if (!this.automationDeliveryGate || !await this.automationDeliveryGate.permitsDirectManualJob(job)) {
            if (job.status === "dispatching") throw new AgentAutomationDispatchUncertainError();
            job.cancel(AUTOMATION_CONSENT_CANCEL_REASON);
            return false;
        }
        if (!job.branchId) {
            throw new Error(`SMS trigger job ${job.id} is missing branchId`);
        }

        const config = job.templateKey === MANUAL_SMS_TEMPLATE_KEY
            ? { smsLogTemplateKey: "manual_sms", automationKey: "ADMIN_DIRECT", triggerType: "manual", title: job.payload.templateVariables["title"] ?? "", usePayloadMessage: true }
            : SMS_TEMPLATE_DELIVERY[job.templateKey];
        if (!config) {
            return false;
        }

        try {
            // A staged snapshot (agent-approved retry: message-external-agent-capabilities.provider.ts)
            // already carries a message body that was hashed and approved before this dispatch.
            // Enriching now would change job.payload.templateVariables and make the canonical
            // re-render diverge from what was approved, so resolveDeliverySnapshot's staged-vs-canonical
            // hash check would reject with "changed after staging" and the provider would never be
            // called. Skip mutating enrichment for a staged snapshot, while allowing its enricher
            // to validate that an approved external capability is still usable.
            const hasStagedSnapshot = this.hasStagedDeliverySnapshot(job);
            const enricher = job.templateKey === MANUAL_SMS_TEMPLATE_KEY ? null : this.enricherRegistry?.get(job.templateKey) ?? null;
            if (hasStagedSnapshot && (isStandaloneReceiptJob(job) || job.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE
                || isServiceRecordReminderTemplate(job.templateKey))) {
                if (!enricher?.validateStagedSnapshot) {
                    throw new SmsTriggerDeliverySkipError(
                        "receipt_link_validation_unavailable",
                        "승인된 영수증 링크를 확인할 수 없어 재시도하지 않았습니다",
                    );
                }
                await enricher.validateStagedSnapshot(job);
            } else if (!hasStagedSnapshot && enricher) {
                await enricher.enrich(job);
            }
            if (isStandaloneReceiptJob(job)) {
                const snapshot = await this.resolveDeliverySnapshot(job);
                if (!hasStagedSnapshot) job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = this.serializeSnapshot(snapshot);
                return await this.sendSmsJob(job, config, snapshot);
            }
            return await this.sendSmsJob(job, config);
        } catch (error) {
            if (error instanceof SmsTriggerDeliverySkipError) {
                job.cancel(this.deliverySkipReason(job, error));
                this.logger.warn(`[SMS Automation] ${job.templateKey} skipped for job ${job.id}: ${error.reason}`);
                return false;
            }
            if (error instanceof MissingSmsTemplateVariablesError) {
                const reason = `필수 정보 누락 (${error.variableKeys.join(", ")})`;
                if (isManualMessageTriggerJob(job)) job.cancel(`메시지 발송 건너뜀: ${reason}`);
                else job.markNeedsSetup(reason);
                this.logger.warn(
                    `[SMS Automation] ${job.templateKey} skipped for job ${job.id}: missing ${error.variableKeys.join(", ")}`,
                );
                return false;
            }
            if (error instanceof BranchSystemTemplateSnapshotError && !isManualMessageTriggerJob(job)) {
                job.markNeedsSetup("템플릿을 찾을 수 없습니다");
                return false;
            }
            throw error;
        }
    }

    /**
     * Prepare a provider-bound delivery before the caller commits its durable
     * dispatch marker. Receipt/document enrichers run here, while the
     * subsequent `sendPreparedJob` path is intentionally side-effect free
     * until the caller has completed its atomic source/claim fence.
     *
     * The existing `sendJob` API remains unchanged for direct callers and
     * retries. The message-trigger scheduler uses this two-step API so a
     * failed preparation can never leave a job in `dispatching`.
     */
    async prepareJob(job: MessageTriggerJobEntity): Promise<SmsTriggerDeliveryPreparation | null> {
        this.assertDeliveryJob(job);
        if (!this.automationDeliveryGate || !await this.automationDeliveryGate.consumePreparation(job)) {
            job.cancel(AUTOMATION_CONSENT_CANCEL_REASON);
            return null;
        }
        if (!job.branchId) {
            throw new Error(`SMS trigger job ${job.id} is missing branchId`);
        }

        const config = job.templateKey === MANUAL_SMS_TEMPLATE_KEY
            ? { smsLogTemplateKey: "manual_sms", automationKey: "ADMIN_DIRECT", triggerType: "manual", title: job.payload.templateVariables["title"] ?? "", usePayloadMessage: true }
            : SMS_TEMPLATE_DELIVERY[job.templateKey];
        if (!config) {
            return null;
        }
        // Probe only: an unreadable policy defers the job here, before the
        // irreversible dispatch marker. sendPreparedJob reads it again, fresh.
        await this.readRuleRetryOnFailureOrDefer(job);

        const previousVariables = { ...job.payload.templateVariables };
        const previousButtonUrl = job.payload.buttonUrl;
        try {
            // A staged snapshot is already approved and immutable. Validate
            // its receipt capability without running a mutating enricher;
            // the canonical snapshot check below still verifies the staged
            // values against the current recipient/template contract.
            const hasStagedSnapshot = this.hasStagedDeliverySnapshot(job);
            const enricher = job.templateKey === MANUAL_SMS_TEMPLATE_KEY ? null : this.enricherRegistry?.get(job.templateKey) ?? null;
            if (hasStagedSnapshot && (isStandaloneReceiptJob(job) || job.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE
                || isServiceRecordReminderTemplate(job.templateKey))) {
                if (!enricher?.validateStagedSnapshot) {
                    throw new SmsTriggerDeliverySkipError(
                        "receipt_link_validation_unavailable",
                        "승인된 영수증 링크를 확인할 수 없어 재시도하지 않았습니다",
                    );
                }
                await enricher.validateStagedSnapshot(job);
            } else if (!hasStagedSnapshot && enricher) {
                await enricher.enrich(job);
            }

            const snapshot = await this.resolveDeliverySnapshot(job);
            const receiptGeneration = enricher?.receiptSnapshotProof?.(job);
            let serializedSnapshot = job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE];
            if (isRecordLinkGroupSnapshotV2(job.payload.recordLinkGroup)) {
                serializedSnapshot = this.serializeBundleSnapshot(snapshot);
            } else if (!hasStagedSnapshot) {
                serializedSnapshot = this.serializeSnapshot(snapshot);
                if (receiptGeneration) serializedSnapshot = JSON.stringify({ ...JSON.parse(serializedSnapshot), receiptGeneration });
            }
            if (!serializedSnapshot) {
                throw new Error("SMS delivery snapshot could not be serialized");
            }

            // The dispatch fence compares the persisted preparation with the
            // worker's current snapshot before allowing the provider call.
            job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = serializedSnapshot;
            return Object.freeze({ snapshot, serializedSnapshot });
        } catch (error) {
            // Preparation is provisional. Restore the payload so a failed
            // receipt render/upload/token issuance leaves no staged snapshot
            // or mutable URL for a later retry to mistake as authorized.
            job.payload.templateVariables = previousVariables;
            job.payload.buttonUrl = previousButtonUrl;

            if (error instanceof SmsTriggerDeliverySkipError) {
                const standalone = isStandaloneReceiptJob(job);
                if (!standalone && job.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE) {
                    this.receiptRefusals.set(job, error.receiptRecoveryProof ?? null);
                }
                job.cancel(this.deliverySkipReason(job, error));
                this.logger.warn(`[SMS Automation] ${job.templateKey} skipped for job ${job.id}: ${error.reason}`);
                return null;
            }
            if (error instanceof MissingSmsTemplateVariablesError) {
                const reason = `필수 정보 누락 (${error.variableKeys.join(", ")})`;
                if (isManualMessageTriggerJob(job)) job.cancel(`메시지 발송 건너뜀: ${reason}`);
                else job.markNeedsSetup(reason);
                this.logger.warn(
                    `[SMS Automation] ${job.templateKey} skipped for job ${job.id}: missing ${error.variableKeys.join(", ")}`,
                );
                return null;
            }
            if (error instanceof BranchSystemTemplateSnapshotError && !isManualMessageTriggerJob(job)) {
                job.markNeedsSetup("템플릿을 찾을 수 없습니다");
                return null;
            }
            throw error;
        }
    }

    private deliverySkipReason(job: MessageTriggerJobEntity, error: SmsTriggerDeliverySkipError): string {
        if (isStandaloneReceiptJob(job)
            || (error.reason === RECORD_LINK_GROUP_CHANGED && isRecordLinkGroupSnapshotV2(job.payload.recordLinkGroup))) {
            return error.reason;
        }
        return `메시지 발송 건너뜀: ${error.message}`;
    }

    /**
     * Send the exact snapshot produced by `prepareJob`. No enricher,
     * template lookup, receipt issuance, token minting, or fresh recipient
     * resolution occurs after the caller's durable authorization fence.
     */
    async sendPreparedJob(
        job: MessageTriggerJobEntity,
        preparation: SmsTriggerDeliveryPreparation,
    ): Promise<boolean> {
        this.assertDeliveryJob(job);
        if (!this.automationDeliveryGate) throw new AgentAutomationDispatchUncertainError();
        await this.automationDeliveryGate.consumeDispatch(job, preparation);
        if (!job.branchId) {
            throw new Error(`SMS trigger job ${job.id} is missing branchId`);
        }
        const config = job.templateKey === MANUAL_SMS_TEMPLATE_KEY
            ? { smsLogTemplateKey: "manual_sms", automationKey: "ADMIN_DIRECT", triggerType: "manual", title: job.payload.templateVariables["title"] ?? "", usePayloadMessage: true }
            : SMS_TEMPLATE_DELIVERY[job.templateKey];
        if (!config) {
            return false;
        }
        if (job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] !== preparation.serializedSnapshot) {
            throw new AgentAutomationDispatchUncertainError();
        }
        if (isStandaloneReceiptJob(job)) {
            try {
                const snapshot = await this.resolveDeliverySnapshot(job);
                if (snapshot.snapshotHash !== preparation.snapshot.snapshotHash) throw new AgentAutomationDispatchUncertainError();
                return await this.sendSmsJob(job, config, snapshot);
            } catch (error) {
                if (!(error instanceof SmsTriggerDeliverySkipError)) throw error;
                job.cancel(error.reason);
                return false;
            }
        }
        try {
            return await this.sendSmsJob(job, config, preparation.snapshot);
        } catch (error) {
            if (!reminderBundleUrl(job) || !(error instanceof SmsTriggerDeliverySkipError)) throw error;
            job.cancel(this.deliverySkipReason(job, error));
            return false;
        }
    }

    private assertDeliveryJob(job: MessageTriggerJobEntity): void {
        if (isStandaloneReceiptJob(job) && job.templateKey !== MessageTriggerTemplateKey.SERVICE_END_NOTICE) {
            throw new SmsTriggerDeliverySkipError("standalone_receipt_unusable");
        }
        if (job.templateKey === MANUAL_SMS_TEMPLATE_KEY || job.ruleId.startsWith(MANUAL_SMS_RULE_PREFIX)) {
            if (!job.branchId || job.ruleId !== MANUAL_SMS_RULE_PREFIX + job.branchId || job.templateKey !== MANUAL_SMS_TEMPLATE_KEY
                || job.payload.origin !== "ADMIN_DIRECT" || !Number.isSafeInteger(job.payload.existingMessageLogId)
                || !job.payload.existingMessageLogId || job.payload.agentAutomationSeal || job.payload.taskAutomationReference
                || job.employeeScheduleId !== null || !job.dedupeKey.startsWith(`manual-sms:${job.branchId}:`)
                || job.recipientPhone !== job.payload.recipientPhone || typeof job.payload.messageBody !== "string"
                || !job.payload.messageBody.trim()) throw new SmsTriggerDeliverySkipError("Invalid manual SMS holder");
        }
        if (isCaregiverTriggerTemplate(job.templateKey)) {
            const source = job.payload.caregiverSourceSnapshot;
            if (isManualMessageTriggerJob(job) || !job.employeeScheduleId || !source || source.version !== 1
                || !source.groupId || source.ruleId !== job.ruleId || source.schedule.id !== job.employeeScheduleId
                || source.employee.id !== job.payload.employeeId
                || ![MessageTriggerRecipientType.PRIMARY_EMPLOYEE, MessageTriggerRecipientType.SECONDARY_EMPLOYEE].includes(job.recipientType)) {
                throw new SmsTriggerDeliverySkipError("Caregiver service source is unavailable");
            }
        }
        if (isReservedAutomationJob(job)) throw new SmsTriggerDeliverySkipError("Internal automation records cannot be delivered");
    }

    /**
     * True when this job's payload already carries a staged delivery snapshot
     * (SMS_DELIVERY_SNAPSHOT_VARIABLE) — i.e. an agent-approved retry whose message
     * body was already resolved, hashed, and approved before this dispatch.
     */
    private hasStagedDeliverySnapshot(job: MessageTriggerJobEntity): boolean {
        return Boolean(job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE]);
    }

    private async sendSmsJob(
        job: MessageTriggerJobEntity,
        config: SmsTemplateDeliveryConfig,
        preparedSnapshot?: Readonly<SmsTriggerDeliverySnapshot>,
    ): Promise<boolean> {
        const payload = job.payload;
        // Before any attempt row or provider bookkeeping. A prepared send has
        // already crossed the irreversible dispatch marker and cannot be deferred.
        const retryOnFailure = preparedSnapshot
            ? await this.readRuleRetryOnFailureForDispatchedJob(job)
            : await this.readRuleRetryOnFailureOrDefer(job);
        if (!this.systemSettingService || !job.branchId) {
            throw new Error("SMS retry timing policy is unavailable");
        }
        const { configuration } = await this.systemSettingService.getMessageAutomationPolicyConfig(job.branchId);
        const retryDelayMs = configuration.smsRetryIntervalMinutes * 60 * 1000;
        const snapshot = preparedSnapshot ?? await this.resolveDeliverySnapshot(job);
        const bundleReminder = Boolean(reminderBundleUrl(job));
        const validateBundleReminder = async (tx?: Prisma.TransactionClient) => {
            if (!bundleReminder) return;
            const enricher = this.enricherRegistry?.get(job.templateKey as MessageTriggerTemplateKey);
            if (!enricher?.validateStagedSnapshot) throw new AgentAutomationDispatchUncertainError();
            await enricher.validateStagedSnapshot(job, tx);
        };

        const pendingAttempt = this.buildSmsLog({
            job,
            config,
            snapshot,
            receiver: snapshot.receiver,
            status: "pending",
            aligoMid: null,
            errorMessage: null,
            msgType: snapshot.requestedDeliveryType,
            templateVariables: payload.templateVariables,
            retryDelayMs,
        });
        // A few legacy in-process adapters return void from save even though
        // the repository contract returns the persisted entity. Treat that as
        // the newly staged attempt; production repositories always return the
        // mapped row and therefore retain duplicate convergence semantics.
        const manualLog = job.templateKey === MANUAL_SMS_TEMPLATE_KEY
            ? await this.logRepository.findByIdInBranch(job.branchId, job.payload.existingMessageLogId!) : null;
        if (job.templateKey === MANUAL_SMS_TEMPLATE_KEY && (!manualLog || manualLog.triggerJobId !== job.id
            || manualLog.providerAcceptanceState !== "prepared" || manualLog.providerCallStartedAt !== null
            || manualLog.receiver !== snapshot.receiver || manualLog.messageBody !== snapshot.message)) throw new AgentAutomationDispatchUncertainError();
        const grouped = isRecordLinkGroup(job);
        const persistedAttempt = grouped
            ? await runSmsQuietHoursAdmission(this.quietHours, this.systemSettingService, job.branchId, snapshot.receiver,
                async (_decision, tx) => {
                    if (!tx || !this.acceptanceService) throw new AgentAutomationDispatchUncertainError();
                    const claim = await tx.message_trigger_job.findFirst({
                        where: { id: job.id, branchId: job.branchId, status: "dispatching", claimToken: job.claimToken },
                        select: { id: true },
                    });
                    if (!claim || !job.claimToken) throw new AgentAutomationDispatchUncertainError();
                    return this.acceptanceService.prepare(pendingAttempt, tx);
                })
            : manualLog ?? (this.acceptanceService
                ? await this.acceptanceService.prepare(pendingAttempt)
                : await this.logRepository.save(pendingAttempt)) ?? pendingAttempt;
        // A duplicate dispatch converges on the existing durable row. Never
        // cross the provider boundary again once that row is started,
        // uncertain, or already has a result.
        if (persistedAttempt !== pendingAttempt
            && persistedAttempt.providerAcceptanceState !== "prepared") {
            if (persistedAttempt.providerAcceptanceState === "accepted"
                || persistedAttempt.providerAcceptanceState === "reconciled_delivered"
                || persistedAttempt.status === "sent") {
                return true;
            }
            throw new Error(
                "SMS provider attempt is already in progress or requires reconciliation; automatic resend is disabled",
            );
        }

        const admission = await runSmsQuietHoursAdmission(this.quietHours, this.systemSettingService, job.branchId, snapshot.receiver,
            async (decision, transaction): Promise<
                | { kind: "receipt-fenced"; result: "canceled" | "released" | "reopened" }
                | { kind: "ready"; attempt: MessageLogEntity }
                | { kind: "held"; hold: MessageQuietHold }
                | { kind: "link-denied"; reason: string }
                | { kind: "duplicate" }
                | { kind: "occurrence"; disposition: "accepted" | "held"; at: Date }
                | { kind: "source-canceled"; cancellation: ManualSourceCancellation }
                | { kind: "refused"; decision: { action: "CANCEL"; reevaluateAt: null }; canceledAt: Date | null; durableCancellation?: true }
            > => {
                const receiptFence = this.receiptProviderFences.get(job);
                if (!receiptFence && job.dedupeKey.startsWith(RECEIPT_RECOVERY_PREFIX)) throw new AgentAutomationDispatchUncertainError();
                if (receiptFence) {
                    if (!transaction) throw new AgentAutomationDispatchUncertainError();
                    const result = await receiptFence(transaction);
                    if (result === "lost") throw new AgentAutomationDispatchUncertainError();
                    if (result === "canceled") {
                        const canceled = await transaction.message_trigger_job.findFirst({
                            where: { id: job.id, branchId: job.branchId, status: "canceled" }, select: { cancelReason: true },
                        });
                        const where = { id: persistedAttempt.id, branchId: job.branchId, triggerJobId: job.id,
                            providerAcceptanceKey: persistedAttempt.providerAcceptanceKey,
                            providerAcceptanceFingerprint: persistedAttempt.providerAcceptanceFingerprint,
                            providerAcceptanceState: "prepared", providerCallStartedAt: null };
                        const unsent = await transaction.message_log.findFirst({ where, select: { variables: true } });
                        const draft = await transaction.message_log.updateMany({ where, data: {
                            status: "failed", errorMessage: canceled?.cancelReason, nextRetryAt: null,
                            // A refused receipt's draft is outdated: with this marker retryById refuses to resend it.
                            variables: { ...(unsent?.variables as Prisma.JsonObject), supersededTriggerJobId: job.id },
                        } });
                        if (!canceled || draft.count !== 1) throw new AgentAutomationDispatchUncertainError();
                    }
                    if (result !== "allow") return { kind: "receipt-fenced", result };
                }
                if (!transaction) {
                    if (snapshot.standaloneLink || isRecordLinkGroup(job)) throw new AgentAutomationDispatchUncertainError();
                    await validateBundleReminder();
                    // Only the explicit schema-valid OFF direct-builder compatibility path.
                    if (isQuietHoursCanceled(persistedAttempt)) return { kind: "refused", decision: { action: "CANCEL", reevaluateAt: null }, canceledAt: null };
                    return { kind: "ready", attempt: (this.acceptanceService
                        ? await this.acceptanceService.beginProviderCall(persistedAttempt)
                        : this.beginProviderCallWithoutBoundary()) ?? persistedAttempt };
                }
                if (!persistedAttempt.providerAcceptanceKey || !persistedAttempt.providerAcceptanceFingerprint) throw new AgentAutomationDispatchUncertainError();
                const current = await transaction.message_log.findUnique({ where: {
                    id: persistedAttempt.id, branchId: job.branchId,
                    providerAcceptanceKey: persistedAttempt.providerAcceptanceKey,
                    providerAcceptanceFingerprint: persistedAttempt.providerAcceptanceFingerprint,
                } });
                if (!current || current.id !== persistedAttempt.id || current.branchId !== job.branchId
                    || current.provider !== "aligo_sms" || current.triggerJobId !== job.id
                    || !persistedAttempt.providerAcceptanceKey || current.providerAcceptanceKey !== persistedAttempt.providerAcceptanceKey
                    || !persistedAttempt.providerAcceptanceFingerprint || current.providerAcceptanceFingerprint !== persistedAttempt.providerAcceptanceFingerprint
                    || current.providerAcceptanceState !== "prepared" || current.providerCallStartedAt !== null) {
                    throw new AgentAutomationDispatchUncertainError();
                }
                if (isRecordLinkGroup(job)) {
                    if (!job.branchId || !job.claimToken) throw new AgentAutomationDispatchUncertainError();
                    const group = await resolveRecordLinkGroup(transaction, job, true);
                    await lockRecordLinkSchedule(transaction, job.employeeScheduleId!);
                    const senderApproved = await hasApprovedRecordLinkSender(transaction, job.branchId!);
                    const manual = isManualMessageTriggerJob(job);
                    const safeguard = manual ? undefined : await this.groupSafeguard?.check(job, transaction);
                    let allowed = false;
                    if (group && senderApproved && (manual || safeguard?.allowed === true)) {
                        try {
                            const latest = await this.resolveCanonicalDeliverySnapshot(job, transaction);
                            allowed = latest.snapshotHash === snapshot.snapshotHash;
                        } catch (error) {
                            if (!(error instanceof SmsTriggerDeliverySkipError)) throw error;
                        }
                    }
                    if (!allowed) {
                        const reason = !senderApproved ? MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON
                            : safeguard?.allowed === false && safeguard.level !== "recipient" ? smsAutomationSafeguardReason(safeguard.level)
                                : RECORD_LINK_GROUP_CHANGED;
                        const canceled = await transaction.message_trigger_job.updateMany({
                            where: { id: job.id, branchId: job.branchId, status: "dispatching", claimToken: job.claimToken },
                            data: { status: "canceled", canceledAt: new Date(), cancelReason: reason,
                                claimToken: null, processingDeadlineAt: null, nextAttemptAt: null },
                        });
                        if (canceled.count !== 1) throw new AgentAutomationDispatchUncertainError();
                        const failed = await transaction.message_log.updateMany({
                            where: { id: current.id, branchId: job.branchId, providerAcceptanceState: "prepared", providerCallStartedAt: null },
                            data: { status: "failed", errorMessage: reason, nextRetryAt: null },
                        });
                        if (failed.count !== 1) throw new AgentAutomationDispatchUncertainError();
                        return { kind: "link-denied", reason };
                    }
                }
                const variables = current.variables && typeof current.variables === "object" && !Array.isArray(current.variables)
                    ? current.variables : {};
                const currentHold = parseMessageQuietHold(variables);
                if (variables["quietHoursDisposition"] === "DEFER" && !currentHold) throw new AgentAutomationDispatchUncertainError();
                const canceled = variables["quietHoursDisposition"] === "CANCEL";
                if (canceled && (current.status !== "failed" || current.errorMessage !== QUIET_HOURS_CANCEL_REASON || current.nextRetryAt !== null)) {
                    throw new AgentAutomationDispatchUncertainError();
                }
                const currentJob = await transaction.message_trigger_job.findFirst({ where: { id: job.id, branchId: job.branchId } });
                if (!currentJob || !this.matchesQuietCancellationJob(job, currentJob)
                    || !(currentJob.status === "dispatching" && job.claimToken && currentJob.claimToken === job.claimToken
                        && currentJob.processingDeadlineAt?.getTime() === job.processingDeadlineAt?.getTime())
                    && !(canceled && currentJob.status === "canceled" && currentJob.cancelReason === QUIET_HOURS_CANCEL_REASON)) {
                    throw new AgentAutomationDispatchUncertainError();
                }
                const finish = async (finalDecision: typeof decision, _tx?: Prisma.TransactionClient, revision?: string | null) => {
                    if (finalDecision.action === "CANCEL") {
                        if (currentJob.status === "canceled") return { kind: "refused" as const, decision: finalDecision, canceledAt: currentJob.canceledAt, durableCancellation: true as const };
                        const canceledAt = new Date(Date.now());
                        const canceledJob = await transaction.message_trigger_job.updateMany({
                            where: { id: job.id, branchId: job.branchId, status: "dispatching", claimToken: job.claimToken,
                                processingDeadlineAt: job.processingDeadlineAt, updatedAt: currentJob.updatedAt,
                                ruleId: job.ruleId, clientId: job.clientId, employeeScheduleId: job.employeeScheduleId,
                                recipientType: job.recipientType, recipientPhone: job.recipientPhone, templateKey: job.templateKey,
                                dedupeKey: job.dedupeKey, scheduledFor: job.scheduledFor,
                                payload: { equals: currentJob.payload as Prisma.InputJsonValue } },
                            data: { status: "canceled", cancelReason: QUIET_HOURS_CANCEL_REASON, canceledAt,
                                nextAttemptAt: null, claimToken: null, processingDeadlineAt: null },
                        });
                        if (canceledJob.count !== 1) throw new AgentAutomationDispatchUncertainError();
                        const canceledVariables = { ...variables };
                        delete canceledVariables[SMS_OCCURRENCE_HOLD_FIELD];
                        const refused = await transaction.message_log.updateMany({
                            where: { id: current.id, branchId: job.branchId, providerAcceptanceState: "prepared",
                                providerAcceptanceKey: current.providerAcceptanceKey, providerAcceptanceFingerprint: current.providerAcceptanceFingerprint,
                                updatedAt: current.updatedAt, variables: { equals: current.variables as Prisma.InputJsonValue } },
                            data: { status: "failed", nextRetryAt: null, errorMessage: QUIET_HOURS_CANCEL_REASON,
                                variables: { ...canceledVariables, quietHoursDisposition: "CANCEL",
                                    ...(job.templateKey === MANUAL_SMS_TEMPLATE_KEY
                                        ? { manualQueueStatus: "canceled", manualQueueReason: QUIET_HOURS_CANCEL_REASON } : {}) } },
                        });
                        if (refused.count !== 1) throw new AgentAutomationDispatchUncertainError();
                        return { kind: "refused" as const, decision: finalDecision, canceledAt, durableCancellation: true as const };
                    }
                    if (snapshot.standaloneLink || bundleReminder) {
                        let refusal: string | null = null;
                        if (snapshot.standaloneLink) {
                            const branch = await transaction.$queryRaw<Array<{ id: string }>>`
                                SELECT id FROM "branch" WHERE id = ${job.branchId}::uuid AND is_active
                                    AND sms_sender_approval_status = 'approved' FOR SHARE
                            `;
                            if (!branch.length) refusal = MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON;
                        }
                        if (!refusal) {
                            try {
                                if (snapshot.standaloneLink) await this.validateStandaloneHandoff(job, snapshot, transaction);
                                else await validateBundleReminder(transaction);
                            } catch (error) {
                                if (!(error instanceof SmsTriggerDeliverySkipError)) throw error;
                                refusal = this.deliverySkipReason(job, error);
                            }
                        }
                        if (refusal) {
                            const canceled = await transaction.message_trigger_job.updateMany({
                                where: { id: job.id, branchId: job.branchId, status: "dispatching", claimToken: job.claimToken,
                                    processingDeadlineAt: job.processingDeadlineAt, updatedAt: currentJob.updatedAt },
                                data: { status: "canceled", cancelReason: refusal,
                                    canceledAt: new Date(), nextAttemptAt: null, claimToken: null, processingDeadlineAt: null },
                            });
                            if (canceled.count !== 1) throw new AgentAutomationDispatchUncertainError();
                            await transaction.message_log.update({
                                where: { id: current.id, branchId: job.branchId, providerAcceptanceState: "prepared" },
                                data: { status: "failed", nextRetryAt: null, errorMessage: refusal },
                            });
                            return { kind: "link-denied" as const, reason: refusal };
                        }
                    }
                    if (finalDecision.action === "DEFER") {
                        if (!this.jobRepository || !revision) throw new AgentAutomationDispatchUncertainError();
                        const hold = await this.jobRepository.transitionQuietHold(job, current.id,
                            persistedAttempt.providerAcceptanceKey!, persistedAttempt.providerAcceptanceFingerprint!, finalDecision, revision, transaction);
                        if (!hold) throw new AgentAutomationDispatchUncertainError();
                        return { kind: "held" as const, hold };
                    }
                    if (!job.claimToken || !job.processingDeadlineAt) throw new AgentAutomationDispatchUncertainError();
                    const fence = await transaction.message_trigger_job.updateMany({
                        where: { id: job.id, branchId: job.branchId, status: "dispatching", claimToken: job.claimToken,
                            processingDeadlineAt: { equals: job.processingDeadlineAt, gt: new Date(Date.now()) },
                            updatedAt: currentJob.updatedAt },
                        data: { updatedAt: currentJob.updatedAt },
                    });
                    if (fence.count !== 1) throw new AgentAutomationDispatchUncertainError();
                    try {
                        const attempt = this.acceptanceService
                            ? await this.acceptanceService.beginProviderCall(persistedAttempt, transaction)
                            : this.beginProviderCallWithoutBoundary();
                        if (job.processingDeadlineAt.getTime() <= Date.now()) throw new AgentAutomationDispatchUncertainError();
                        return { kind: "ready" as const, attempt: attempt ?? persistedAttempt };
                    } catch (error) {
                        if (!(error instanceof SmsOccurrenceBlockedError)) throw error;
                        if (job.processingDeadlineAt.getTime() <= Date.now()) throw new AgentAutomationDispatchUncertainError();
                        const done = error.disposition === "accepted";
                        const at = new Date(Date.now() + (done ? 0 : 60_000));
                        await transaction.message_trigger_job.update({
                            where: { id: job.id, branchId: job.branchId, status: "dispatching", claimToken: job.claimToken },
                            data: { status: done ? "canceled" : "pending", claimToken: null, processingDeadlineAt: null,
                                cancelReason: done ? OCCURRENCE_ALREADY_ACCEPTED : null,
                                canceledAt: done ? at : null, nextAttemptAt: done ? null : at },
                        });
                        return { kind: "occurrence" as const, disposition: error.disposition, at };
                    }
                };
                if (job.templateKey === MANUAL_SMS_TEMPLATE_KEY) {
                    const validation = await this.validateManualInlineSource(job, transaction);
                    if (!validation.valid) return { kind: "source-canceled" as const, cancellation: validation };
                    const duplicatesEnabled = await this.systemSettingService!.getMessageSettingsPolicyEnabled(job.branchId!, "duplicate-send-confirmation", async key => {
                        const stored = await transaction.system_setting.findUnique({ where: { key } });
                        if (stored && stored.value !== "true" && stored.value !== "false") throw new AgentAutomationDispatchUncertainError();
                        return stored?.value ?? null;
                    });
                    if (duplicatesEnabled) {
                        const policy = await this.systemSettingService!.getMessageAutomationPolicyConfig(job.branchId!, transaction);
                        const now = new Date(Date.now());
                        const matches = await this.logRepository.findSmsDuplicateMatches({ branchId: job.branchId!, receivers: [snapshot.receiver],
                            messageBody: snapshot.message.replace(/\r\n/g, "\n").trim(),
                            from: new Date(now.getTime() - policy.configuration.duplicateWindowHours * 3_600_000), to: now }, transaction);
                        let confirmed: number[] = [];
                        if (typeof variables["duplicateDecision"] === "string") {
                            const previous = JSON.parse(variables["duplicateDecision"]);
                            if (previous.confirmed === true && previous.payloadHash === current.providerAcceptanceFingerprint && Array.isArray(previous.matchIds)) confirmed = previous.matchIds;
                        }
                        if (matches.some(match => !confirmed.includes(match.id))) {
                            if (!this.jobRepository) throw new AgentAutomationDispatchUncertainError();
                            await this.jobRepository.transitionQuietHold(job, current.id, current.providerAcceptanceKey!, current.providerAcceptanceFingerprint!,
                                { action: "CANCEL", reevaluateAt: null }, policy.version ?? "", transaction, "duplicate_at_release");
                            return { kind: "duplicate" as const };
                        }
                    }
                }
                if (canceled) return finish({ action: "CANCEL", reevaluateAt: null });
                // Fresh DB reads above may wait. Reuse the final gate in this SAME
                // transaction so its actual clock is sampled immediately before CAS.
                return runSmsQuietHoursAdmission(this.quietHours, this.systemSettingService, job.branchId, snapshot.receiver, finish, transaction, currentHold?.releaseAt);
            });
        if (admission.kind === "receipt-fenced") {
            // The source/epoch transaction already persisted the disposition.
            job.status = admission.result === "released" ? "pending" : "canceled";
            job.claimToken = null;
            job.processingDeadlineAt = null;
            return false;
        }
        if (admission.kind === "occurrence") {
            if (admission.disposition === "accepted") {
                job.cancel(OCCURRENCE_ALREADY_ACCEPTED);
                job.canceledAt = admission.at;
                job.nextAttemptAt = null;
            } else {
                job.status = "pending";
                job.nextAttemptAt = admission.at;
            }
            job.claimToken = null;
            job.processingDeadlineAt = null;
            return false;
        }
        if (admission.kind === "source-canceled") {
            this.applyManualSourceCancellation(job, admission.cancellation);
            return false;
        }
        if (admission.kind === "link-denied") {
            job.cancel(admission.reason);
            job.nextAttemptAt = null;
            job.claimToken = null;
            job.processingDeadlineAt = null;
            return false;
        }
        if (admission.kind === "duplicate") {
            job.cancel("duplicate_at_release"); job.nextAttemptAt = null; job.claimToken = null; job.processingDeadlineAt = null;
            persistedAttempt.markRetrySuperseded("duplicate_at_release");
            return false;
        }
        if (admission.kind === "held") {
            job.status = "pending";
            job.nextAttemptAt = admission.hold.releaseAt;
            job.claimToken = null;
            job.processingDeadlineAt = null;
            job.quietHold = admission.hold;
            persistedAttempt.variables = { ...persistedAttempt.variables, ...messageQuietHoldVariables(admission.hold) };
            persistedAttempt.status = "pending";
            persistedAttempt.nextRetryAt = null;
            return false;
        }
        if (admission.kind === "refused") {
            // No in-memory terminal transition is visible until the transaction commits.
            recordQuietHoursRefusal(persistedAttempt, admission.decision);
            if (admission.decision.action === "CANCEL") {
                job.cancel(QUIET_HOURS_CANCEL_REASON);
                job.nextAttemptAt = null;
                if (admission.durableCancellation) {
                    job.claimToken = null;
                    job.processingDeadlineAt = null;
                }
                if (admission.canceledAt) job.canceledAt = admission.canceledAt;
            }
            return false;
        }
        const attempt = admission.attempt;
        const confidentialRecordLink = grouped || bundleReminder;

        try {
            const result = await this.aligoService.sendSms({
                receiver: snapshot.receiver,
                message: snapshot.message,
                recipientName: snapshot.recipientName,
                title: snapshot.title,
                msgType: snapshot.requestedDeliveryType,
                ...(snapshot.standaloneLink || confidentialRecordLink ? { confidential: true } : {}),
                ...(job.templateKey === MANUAL_SMS_TEMPLATE_KEY ? { testMode: job.payload.templateVariables["testMode"] === "true" } : {}),
            });
            const outcome = classifySmsProviderOutcome(result, countSmsRecipients(snapshot.receiver));
            attempt.aligoMid = result?.response?.msg_id ? String(result.response.msg_id) : null;
            if (outcome === "unknown") {
                // 기존 예외 경로에서 uncertain을 기록하고 작업에도 같은 실패를 전달한다.
                attempt.nextRetryAt = null;
                throw new Error("문자 발송 결과를 확인할 수 없어 자동 재전송을 중단했습니다.");
            }
            const isAccepted = outcome === "accepted";
            const rejection = outcome === "rejected" ? classifySmsProviderRejection(result) : null;
            const isPermanent = rejection?.kind === "permanent";
            attempt.receiver = result.request.receiver;
            attempt.providerAcceptanceState = isAccepted ? "accepted" : "rejected";
            attempt.providerAcceptedAt = isAccepted ? new Date(Date.now()) : null;
            attempt.errorMessage = isAccepted ? null : isPermanent
                ? `발송 실패: ${rejection.reason}`
                : snapshot.standaloneLink ? "Standalone receipt delivery rejected"
                    : confidentialRecordLink ? "제공기록지 링크 문자 발송이 거절되었습니다" : result.response.message;
            attempt.status = isAccepted ? "sent" : "failed";
            attempt.attempts += 1;
            attempt.lastAttemptAt = new Date(Date.now());
            attempt.nextRetryAt = !isAccepted && !isPermanent && retryOnFailure && attempt.canRetry()
                ? new Date(Date.now() + retryDelayMs)
                : null;
            attempt.updatedAt = new Date(Date.now());
            if (isAccepted && attempt.aligoMid) {
                attempt.scheduleCarrierCheck(attempt.providerAcceptedAt ?? new Date(Date.now()));
            }
            job.payload.templateVariables["retrySafety"] = isAccepted ? "delivered"
                : isPermanent ? "permanent-provider-rejected" : "provider-rejected";
            if (isPermanent) {
                attempt.variables = { ...attempt.variables, retrySafety: "permanent-provider-rejected" };
            }
            await this.persistAttempt(attempt);
            return isAccepted;
        } catch (error) {
            if (isSmsPreSendError(error) && attempt.providerAcceptanceState === "started") {
                const now = new Date();
                attempt.status = "failed";
                attempt.providerAcceptanceState = "rejected";
                attempt.providerAcceptedAt = null;
                attempt.errorMessage = bundleReminder ? "제공기록지 링크 문자 발송이 거절되었습니다" : error.message;
                attempt.attempts += 1;
                attempt.lastAttemptAt = now;
                attempt.nextRetryAt = null;
                attempt.updatedAt = now;
                attempt.variables = { ...attempt.variables, retrySafety: "permanent-provider-rejected" };
                job.payload.templateVariables["retrySafety"] = "permanent-provider-rejected";
                await this.persistAttempt(attempt);
                if (bundleReminder) throw new Error(attempt.errorMessage);
                throw error;
            }
            job.payload.templateVariables["retrySafety"] = "uncertain";
            const errorMessage = snapshot.standaloneLink ? "Standalone receipt delivery outcome unavailable"
                : confidentialRecordLink ? "제공기록지 링크 문자 발송 결과를 확인할 수 없습니다" : this.formatErrorMessage(error);
            try {
                if (attempt.providerAcceptanceState === "started") {
                    attempt.markProviderOutcomeUncertain(errorMessage);
                }
                await this.persistAttempt(attempt);
            } catch (logError) {
                this.logger.warn(
                    snapshot.standaloneLink || confidentialRecordLink ? "Failed to record confidential SMS delivery" : `Failed to record SMS log: ${this.formatErrorMessage(logError)}`,
                );
            }
            if (snapshot.standaloneLink || confidentialRecordLink) throw new Error(errorMessage);
            throw error;
        }
    }

    private matchesQuietCancellationJob(job: MessageTriggerJobEntity,
        current: Awaited<ReturnType<Prisma.TransactionClient["message_trigger_job"]["findFirstOrThrow"]>>): boolean {
        try {
            const payload = current.payload as unknown as MessageTriggerJobEntity["payload"];
            return agentAutomationConcreteJobDigest(current) === agentAutomationConcreteJobDigest(job)
                && agentBindingHash(payload.agentAutomationSeal) === agentBindingHash(job.payload.agentAutomationSeal)
                && payload.templateVariables?.[SMS_DELIVERY_SNAPSHOT_VARIABLE] === job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE];
        } catch { return false; }
    }

    private beginProviderCallWithoutBoundary(): never {
        throw new AgentAutomationDispatchUncertainError();
    }

    private async persistAttempt(log: MessageLogEntity): Promise<void> {
        const repository = this.logRepository as IMessageLogRepository & {
            update?: (attempt: MessageLogEntity) => Promise<MessageLogEntity>;
        };
        if (typeof repository.update === "function") {
            await repository.update(log);
        }
    }

    private async resolveCanonicalSnapshot(
        job: MessageTriggerJobEntity,
        config: SmsTemplateDeliveryConfig,
        transaction?: Prisma.TransactionClient,
    ): Promise<Readonly<SmsTriggerDeliverySnapshot>> {
        const branchId = job.branchId;
        if (!branchId) {
            throw new Error(`SMS trigger job ${job.id} is missing branchId`);
        }
        const payload = job.payload;
        if (job.templateKey === MANUAL_SMS_TEMPLATE_KEY) {
            const validation = await this.validateManualInlineSource(job, transaction);
            if (!validation.valid) throw new SmsTriggerDeliverySkipError(validation.reason);
        }
        const group = isRecordLinkGroup(job);
        const groupSource = group && (transaction ?? this.groupDatabase) && await resolveRecordLinkGroup((transaction ?? this.groupDatabase)!, job);
        if (group && (!groupSource || !this.groupConfig)) throw new SmsTriggerDeliverySkipError(RECORD_LINK_GROUP_CHANGED);
        const baseVariables: Record<string, string> = {
            name: payload.recipientName,
            employeeName: payload.recipientName,
            clientName: payload.recipientName,
            buttonUrl: payload.buttonUrl ?? "",
            serviceRecordUrl: payload.buttonUrl ?? "",
            ...publicMessageVariables(payload.templateVariables),
            ...(groupSource ? groupSource.variables : {}),
        };
        const usesPayloadMessage = config.usePayloadMessage || payload.templateVariables["triggerType"] === "agent_scheduled";
        const template = job.templateKey === MANUAL_SMS_TEMPLATE_KEY
            ? { content: payload.messageBody!, version: "manual-inline-v1", hash: this.hash(payload.messageBody), requiredVariableKeys: [] }
            : usesPayloadMessage ? this.resolvePayloadTemplate(job)
            : await this.resolveSystemTemplate(config.systemTemplateKey, branchId, transaction);
        // A caregiver reminder carries its own link(s), written by its enricher: one link fills
        // serviceRecordUrl, several are rendered below. It is never a record-link group.
        const reminderLinks = readReminderLinks(job);
        const reminderTemplate = isServiceRecordReminderTemplate(job.templateKey);
        const bundleUrl = reminderBundleUrl(job);
        if ((!group && job.templateKey === MessageTriggerTemplateKey.SERVICE_RECORD_LINK) || (reminderTemplate && !reminderLinks)) {
            baseVariables["serviceRecordLinks"] = baseVariables["serviceRecordUrl"] ?? "";
        }
        const missingVariableKeys = template.requiredVariableKeys.filter(
            (key) => !((group || reminderLinks) && ["buttonUrl", "serviceRecordUrl", "serviceRecordLinks"].includes(key))
                && !baseVariables[key]?.trim(),
        );
        if (((!group && job.templateKey === MessageTriggerTemplateKey.SERVICE_RECORD_LINK) || (reminderTemplate && !reminderLinks))
            && !baseVariables["serviceRecordUrl"]?.trim() && !missingVariableKeys.includes("serviceRecordUrl")) {
            missingVariableKeys.push("serviceRecordUrl");
        }
        if (missingVariableKeys.length > 0) {
            throw new MissingSmsTemplateVariablesError(missingVariableKeys);
        }
        // Payload messages retain the legacy trim/no-render behavior in
        // resolvePayloadTemplate; editable system templates are rendered
        // byte-for-byte so approval and provider requests remain equivalent.
        let message: string;
        if (groupSource) {
            const rendered = renderServiceRecordLinks({
                version: groupSource.version, template: template.content, variables: baseVariables,
                householdBabyCount: groupSource.householdBabyCount,
                members: groupSource.links.map(({ activeRank, linkToken }) => ({ activeRank, url: serviceRecordGroupUrl(this.groupConfig!, linkToken) })),
            });
            if (!rendered.ok) throw new Error(`제공기록지 링크 템플릿 오류 (${rendered.reason})`);
            const previewHash = payload.recordLinkGroup?.previewHash;
            if (previewHash && previewHash !== recordLinkHash(rendered.content)) throw new SmsTriggerDeliverySkipError(RECORD_LINK_GROUP_CHANGED);
            message = rendered.content;
        } else if (bundleUrl) {
            const rendered = renderServiceRecordLinks({
                template: template.content.replace(/\{\{\s*buttonUrl\s*\}\}/g, "{{serviceRecordUrl}}"),
                variables: baseVariables, householdBabyCount: null, members: [{ activeRank: null, url: bundleUrl }],
            });
            if (!rendered.ok || !hasSingleServiceRecordBundleUrl(rendered.content, bundleUrl)) {
                throw new Error("제공기록지 링크 템플릿 오류");
            }
            message = rendered.content;
        } else if (reminderLinks) {
            const rendered = renderServiceRecordLinks({
                template: template.content, variables: baseVariables, householdBabyCount: reminderLinks.householdBabyCount,
                members: reminderLinks.members,
            });
            if (!rendered.ok) throw new Error(`제공기록지 링크 템플릿 오류 (${rendered.reason})`);
            message = rendered.content;
        } else {
            message = usesPayloadMessage ? template.content : this.renderTemplate(template.content, baseVariables);
        }
        const title = usesPayloadMessage
            ? payload.templateVariables["title"]?.trim() || config.title
            : config.title;
        const receiver = payload.recipientPhone?.trim() || job.recipientPhone?.trim() || "";
        if (!receiver) {
            throw new Error(`SMS recipient is missing for job ${job.id}`);
        }

        const requestedDeliveryType: "AUTO" | AligoSmsMessageType = job.templateKey === MANUAL_SMS_TEMPLATE_KEY && (payload.templateVariables["msgType"] === "SMS" || payload.templateVariables["msgType"] === "LMS")
            ? payload.templateVariables["msgType"] as AligoSmsMessageType : "AUTO";
        const deliveryType = resolveAligoSmsMessageType({ message, title, requestedType: requestedDeliveryType });
        const configHash = this.hash({
            version: SMS_DELIVERY_CONFIG_VERSION,
            templateKey: job.templateKey,
            config,
            title,
            requestedDeliveryType,
        });
        const snapshotWithoutHash = {
            templateKey: job.templateKey,
            receiver,
            maskedReceiver: this.maskedReceiver(receiver),
            recipientName: payload.recipientName,
            message,
            title,
            requestedDeliveryType,
            deliveryType,
            estimatedCost: `${deliveryType} 요금제 기준`,
            templateVersion: template.version,
            templateHash: template.hash,
            configVersion: SMS_DELIVERY_CONFIG_VERSION,
            configHash,
            ...(config.systemTemplateKey ? { systemTemplateKey: config.systemTemplateKey } : {}),
        };
        return Object.freeze({
            ...snapshotWithoutHash,
            snapshotHash: this.hashSnapshot(snapshotWithoutHash),
        });
    }

    private applyManualSourceCancellation(job: MessageTriggerJobEntity, cancellation: ManualSourceCancellation): void {
        job.cancel(`메시지 발송 건너뜀: ${cancellation.reason}`);
        job.canceledAt = cancellation.canceledAt;
        job.nextAttemptAt = null;
        job.claimToken = null;
        job.processingDeadlineAt = null;
    }

    private async validateManualInlineSource(job: MessageTriggerJobEntity, transaction?: Prisma.TransactionClient): Promise<ManualSourceValidation> {
        if (!transaction) {
            if (!this.quietHours) throw new AgentAutomationDispatchUncertainError();
            const validation = await this.quietHours.runAdmission(job.branchId!, job.recipientPhone!, async (_decision, tx) => {
                if (!tx) throw new AgentAutomationDispatchUncertainError();
                return this.validateManualInlineSource(job, tx);
            });
            // 실패 결과는 트랜잭션 밖에서 전달해 terminal job/log 쓰기를 롤백하지 않는다.
            if (!validation.valid) this.applyManualSourceCancellation(job, validation);
            return validation;
        }
        const holder = await transaction.message_trigger_rule.findFirst({ where: { id: job.ruleId, branchId: job.branchId,
            templateKey: MANUAL_SMS_TEMPLATE_KEY, isActive: false, groupId: null, deletedAt: null, retryOnFailure: false, jobsStale: false } });
        const log = await transaction.message_log.findFirst({ where: { id: job.payload.existingMessageLogId, branchId: job.branchId,
            triggerJobId: job.id, provider: "aligo_sms", providerAcceptanceState: "prepared", providerCallStartedAt: null } });
        const v = log?.variables && typeof log.variables === "object" && !Array.isArray(log.variables) ? log.variables : {};
        let fingerprint: Record<string, unknown>;
        try { fingerprint = JSON.parse(String(v["manualQueueFingerprintInput"])); }
        catch { throw new AgentAutomationDispatchUncertainError(); }
        const requestKey = v["manualQueueRequestKey"];
        const ordinal = Number(v["manualQueueOrdinal"]);
        const rootKey = typeof requestKey === "string" && requestKey.length
            ? buildSmsProviderAcceptanceKey("manual", `${job.branchId}:${requestKey}`) : null;
        const expectedKey = rootKey && Number.isSafeInteger(ordinal) && ordinal >= 0
            ? ordinal === 0 ? rootKey : buildSmsProviderAcceptanceKey("manual", `${rootKey}:ordinal:${ordinal}`) : null;
        if (!holder || !log || !expectedKey || log.providerAcceptanceKey !== expectedKey
            || job.dedupeKey !== `manual-sms:${job.branchId}:${expectedKey}` || !log.providerAcceptanceFingerprint
            || String(ordinal) !== v["manualQueueOrdinal"] || ordinal >= Number(v["manualQueueCount"])
            || v["origin"] !== "ADMIN_DIRECT" || v["manualQueueMode"] !== "internal"
            || fingerprint["branchId"] !== job.branchId || fingerprint["message"] !== job.payload.messageBody
            || typeof fingerprint["receiver"] !== "string" || !fingerprint["receiver"].split(",").includes(job.recipientPhone!)
            || fingerprint["title"] !== (job.payload.templateVariables["title"]?.trim() || null)
            || fingerprint["msgType"] !== (job.payload.templateVariables["msgType"] ?? "AUTO")
            || fingerprint["testMode"] !== (job.payload.templateVariables["testMode"] === "true")
            || (fingerprint["templateRef"] === undefined ? v["verifiedSmsTemplateRef"] !== undefined
                : JSON.stringify(fingerprint["templateRef"]) !== v["verifiedSmsTemplateRef"])
            || buildSmsProviderAcceptanceFingerprint(fingerprint) !== log.providerAcceptanceFingerprint
            || log.recipientPhone !== job.recipientPhone || log.receiver !== job.recipientPhone
            || log.messageBody !== job.payload.messageBody || log.clientId !== job.clientId) throw new AgentAutomationDispatchUncertainError();
        const sender = this.defaultSender?.read();
        if (!sender || sender.availability !== "available" || sender.identityDigest !== job.payload.templateVariables["senderIdentityDigest"]
            || sender.identityDigest !== v["manualQueueSenderIdentity"]) {
            return this.cancelManualInlineSource(job, log, "Manual sender changed", transaction);
        }
        const identity = job.payload.employeeId != null
            ? await transaction.employee.findFirst({ where: { id: job.payload.employeeId, branchId: job.branchId!, deletedAt: null }, select: { phone: true } })
            : job.clientId != null ? await transaction.client.findFirst({ where: { id: job.clientId, branchId: job.branchId!, deletedAt: null }, select: { phone: true } }) : null;
        if (identity && normalizePhone(identity.phone) === job.recipientPhone) return { valid: true };
        return this.cancelManualInlineSource(job, log, "Manual recipient changed", transaction);
    }

    private async cancelManualInlineSource(job: MessageTriggerJobEntity,
        log: Awaited<ReturnType<Prisma.TransactionClient["message_log"]["findFirstOrThrow"]>>,
        rawReason: ManualSourceCancellation["reason"], transaction: Prisma.TransactionClient): Promise<ManualSourceCancellation> {
        const current = await transaction.message_trigger_job.findFirst({ where: { id: job.id, branchId: job.branchId } });
        const canceledAt = new Date(Date.now());
        const reason = `메시지 발송 건너뜀: ${rawReason}`;
        const variables = log.variables && typeof log.variables === "object" && !Array.isArray(log.variables) ? log.variables : {};
        if (!current || !this.matchesQuietCancellationJob(job, current) || current.status !== job.status
            || !["processing", "dispatching"].includes(current.status) || !job.claimToken || !job.processingDeadlineAt
            || current.claimToken !== job.claimToken || current.processingDeadlineAt?.getTime() !== job.processingDeadlineAt.getTime()
            || job.processingDeadlineAt.getTime() <= canceledAt.getTime() || current.attempts !== 0
            || log.status !== "pending" || log.attempts !== 0 || log.providerAcceptanceState !== "prepared"
            || log.providerCallStartedAt !== null || log.providerAcceptedAt !== null || log.aligoMid !== null) {
            throw new AgentAutomationDispatchUncertainError();
        }
        const canceledJob = await transaction.message_trigger_job.updateMany({
            where: { id: job.id, branchId: job.branchId, status: current.status, claimToken: job.claimToken,
                processingDeadlineAt: job.processingDeadlineAt, updatedAt: current.updatedAt, attempts: 0,
                ruleId: current.ruleId, templateKey: current.templateKey, dedupeKey: current.dedupeKey,
                clientId: current.clientId, employeeScheduleId: current.employeeScheduleId,
                recipientType: current.recipientType, recipientPhone: current.recipientPhone,
                scheduledFor: current.scheduledFor, payload: { equals: current.payload as Prisma.InputJsonValue } },
            data: { status: "canceled", cancelReason: reason, canceledAt,
                nextAttemptAt: null, claimToken: null, processingDeadlineAt: null },
        });
        if (canceledJob.count !== 1) throw new AgentAutomationDispatchUncertainError();
        const canceledLog = await transaction.message_log.updateMany({
            where: { id: log.id, branchId: job.branchId, triggerJobId: job.id, status: "pending", attempts: 0,
                providerAcceptanceKey: log.providerAcceptanceKey, providerAcceptanceFingerprint: log.providerAcceptanceFingerprint,
                providerAcceptanceState: "prepared", providerCallStartedAt: null, providerAcceptedAt: null, aligoMid: null,
                updatedAt: log.updatedAt, variables: { equals: log.variables as Prisma.InputJsonValue } },
            data: { status: "failed", nextRetryAt: null, errorMessage: reason,
                variables: { ...variables, quietHoursDisposition: "CANCEL", manualQueueStatus: "canceled", manualQueueReason: reason } },
        });
        if (canceledLog.count !== 1) throw new AgentAutomationDispatchUncertainError();
        return { valid: false, reason: rawReason, canceledAt };
    }

    private async resolveSystemTemplate(
        systemTemplateKey: SystemTemplateKey | undefined,
        branchId: string,
        transaction?: Prisma.TransactionClient,
    ): Promise<ResolvedSmsTemplate> {
        if (!systemTemplateKey) {
            throw new Error("systemTemplateKey is required for templated SMS delivery");
        }
        if (isCaregiverSystemTemplateKey(systemTemplateKey)) {
            if (!this.caregiverTemplates) throw new BranchSystemTemplateSnapshotError(branchId, systemTemplateKey, "resolver unavailable");
            return this.caregiverTemplates.resolve(branchId, systemTemplateKey, transaction);
        }
        try {
            const template = transaction ? await this.systemTemplateService.getByKeyForBranch(branchId, systemTemplateKey, transaction)
                : await this.systemTemplateService.getByKeyForBranch(branchId, systemTemplateKey);
            const { id, content, updatedAt } = template;
            const hash = this.hash(content);
            // Registry defaults get fresh timestamps on each read.
            const versionSuffix = id && updatedAt instanceof Date && !Number.isNaN(updatedAt.getTime())
                ? updatedAt.toISOString()
                : `content:${hash}`;
            const requiredVariableKeys = new Set<string>([
                ...SYSTEM_TEMPLATE_REGISTRY[systemTemplateKey].requiredVariables
                    .filter((variable) => variable.required)
                    .map((variable) => variable.key),
                ...(template.requiredVariables ?? [])
                    .filter((variable) => variable.required)
                    .map((variable) => variable.key),
                ...(template.customVariables ?? [])
                    .filter((variable) => variable.required)
                    .map((variable) => variable.key),
            ]);
            return {
                content,
                version: `${id || systemTemplateKey}:${versionSuffix}`,
                hash,
                requiredVariableKeys: [...requiredVariableKeys],
            };
        } catch (error) {
            if (isTransientPrismaConnectivityError(error)) {
                throw new TriggerJobDeferredError(
                    "transient",
                    error instanceof Error ? error.message : String(error),
                );
            }

            // Missing rows are normalized by the branch resolver. Any failure
            // here means the effective content is unknown and must not be sent.
            throw error;
        }
    }

    private resolvePayloadTemplate(job: MessageTriggerJobEntity): ResolvedSmsTemplate {
        const content = job.payload.messageBody?.trim();
        if (!content) {
            throw new Error(`SMS payload message is missing for job ${job.id}`);
        }
        const hash = this.hash(content);
        return { content, version: `payload:${hash}`, hash, requiredVariableKeys: [] };
    }

    private renderTemplate(template: string, variables: Record<string, string>): string {
        return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, key) => variables[key] ?? "");
    }

    private buildSmsLog(params: {
        job: MessageTriggerJobEntity;
        config: SmsTemplateDeliveryConfig;
        snapshot: SmsTriggerDeliverySnapshot;
        receiver: string;
        status: MessageLogStatus;
        aligoMid: string | null;
        errorMessage: string | null;
        msgType: string;
        templateVariables: Record<string, string>;
        retryDelayMs: number;
    }): MessageLogEntity {
        const now = new Date();
        const variables: Record<string, string> = {
            ...this.sanitizeLogVariables(params.templateVariables),
            ...(params.snapshot.standaloneLink ? {
                [STANDALONE_RECEIPT_LOG_REFERENCE]: params.snapshot.standaloneLink.reference,
                standaloneReceiptSnapshotHash: params.snapshot.snapshotHash,
            } : {}),
            ...(params.job.quietHold ? messageQuietHoldVariables(params.job.quietHold) : {}),
            automationKey: params.config.automationKey,
            recipientName: params.job.payload.recipientName,
            title: params.snapshot.title,
            triggerType: params.config.triggerType,
            msgType: params.msgType,
            deliveryType: params.snapshot.deliveryType,
            estimatedCost: params.snapshot.estimatedCost,
            templateVersion: params.snapshot.templateVersion,
            templateHash: params.snapshot.templateHash,
            configVersion: params.snapshot.configVersion,
            configHash: params.snapshot.configHash,
            recipientDisplay: params.snapshot.maskedReceiver,
            ...(params.job.payload.sentByUserId ? { sentByUserId: params.job.payload.sentByUserId } : {}),
            ...(isRecordLinkGroup(params.job) ? { [RECORD_LINK_GROUP_LOG_MARKER]: String(params.job.payload.recordLinkGroup?.version ?? 1) } : {}),
        };
        if (params.config.systemTemplateKey) {
            variables["systemTemplateKey"] = params.config.systemTemplateKey;
        }
        Object.assign(variables, buildAutomationRetrySealVariables(params.job, params.snapshot.snapshotHash));

        const providerAcceptanceKey = buildSmsProviderAcceptanceKey(
            "automation",
            `${params.job.branchId}:${params.job.id}`,
        );
        const providerAcceptanceFingerprint = this.providerFingerprint(params.job, params.config.smsLogTemplateKey, params.snapshot);
        return MessageLogEntity.reconstitute(
            0,
            params.job.branchId,
            "aligo_sms",
            params.config.smsLogTemplateKey,
            params.job.id,
            params.receiver,
            params.job.clientId,
            this.historyMessage(params.snapshot),
            variables,
            params.status,
            params.aligoMid,
            params.errorMessage,
            params.status === "pending" ? 0 : 1,
            params.status === "pending" ? null : now,
            params.status === "failed"
                ? new Date(now.getTime() + params.retryDelayMs)
                : null,
            now,
            now,
            params.job.payload.recipientName,
            params.job.payload.recipientPhone,
            providerAcceptanceKey,
            providerAcceptanceFingerprint,
            params.status === "pending" ? "prepared" : "legacy",
            null,
            null,
        );
    }

    private historyMessage(snapshot: SmsTriggerDeliverySnapshot): string {
        return snapshot.standaloneLink
            ? snapshot.message.replaceAll(snapshot.standaloneLink.url, STANDALONE_RECEIPT_HISTORY_PLACEHOLDER)
            : snapshot.message;
    }

    private providerFingerprint(job: Pick<MessageTriggerJobEntity, "id" | "branchId">, templateKey: string, snapshot: SmsTriggerDeliverySnapshot): string {
        return buildSmsProviderAcceptanceFingerprint({
            branchId: job.branchId,
            triggerJobId: job.id,
            templateKey,
            receiver: snapshot.receiver,
            message: snapshot.message,
            title: snapshot.title,
            msgType: snapshot.requestedDeliveryType,
            snapshotHash: snapshot.snapshotHash,
        });
    }

    private readStagedSnapshot(
        job: Pick<MessageTriggerJobEntity, "templateKey" | "payload">,
        canonical: Pick<SmsTriggerDeliverySnapshot, "receiver" | "maskedReceiver" | "requestedDeliveryType">,
        standaloneLink?: SmsTriggerDeliverySnapshot["standaloneLink"],
    ): SmsTriggerDeliverySnapshot | null {
        const serialized = job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE];
        if (!serialized) {
            return null;
        }

        try {
            const parsed = JSON.parse(serialized) as Partial<SmsTriggerDeliverySnapshot> & { standaloneReceiptLinkReference?: string };
            if (
                parsed.templateKey !== job.templateKey
                || typeof parsed.message !== "string"
                || parsed.standaloneReceiptLinkReference !== standaloneLink?.reference
                || (standaloneLink && (!parsed.message.includes(standaloneLink.reference) || parsed.message.includes(standaloneLink.url)))
                || typeof parsed.title !== "string"
                || parsed.requestedDeliveryType !== (job.templateKey === MANUAL_SMS_TEMPLATE_KEY ? canonical.requestedDeliveryType : "AUTO")
                || (parsed.deliveryType !== "SMS" && parsed.deliveryType !== "LMS")
                || typeof parsed.maskedReceiver !== "string"
                || parsed.maskedReceiver !== canonical.maskedReceiver
                || typeof parsed.recipientName !== "string"
                || typeof parsed.estimatedCost !== "string"
                || typeof parsed.templateVersion !== "string"
                || typeof parsed.templateHash !== "string"
                || typeof parsed.configVersion !== "string"
                || typeof parsed.configHash !== "string"
                || typeof parsed.snapshotHash !== "string"
            ) {
                throw new Error("invalid staged SMS delivery snapshot");
            }

            const snapshotWithoutHash: Omit<SmsTriggerDeliverySnapshot, "snapshotHash"> = {
                templateKey: parsed.templateKey,
                receiver: canonical.receiver,
                maskedReceiver: canonical.maskedReceiver,
                recipientName: parsed.recipientName,
                message: standaloneLink ? parsed.message.replaceAll(standaloneLink.reference, standaloneLink.url) : parsed.message,
                title: parsed.title,
                requestedDeliveryType: canonical.requestedDeliveryType,
                deliveryType: parsed.deliveryType as AligoSmsMessageType,
                estimatedCost: parsed.estimatedCost,
                templateVersion: parsed.templateVersion,
                templateHash: parsed.templateHash,
                configVersion: parsed.configVersion,
                configHash: parsed.configHash,
                ...(parsed.systemTemplateKey ? { systemTemplateKey: parsed.systemTemplateKey } : {}),
            };
            if (this.hashSnapshot(snapshotWithoutHash) !== parsed.snapshotHash) {
                throw new Error("staged SMS delivery snapshot hash mismatch");
            }
            return { ...snapshotWithoutHash, snapshotHash: parsed.snapshotHash, ...(standaloneLink ? { standaloneLink } : {}) };
        } catch (error) {
            if (standaloneLink) throw new SmsTriggerDeliverySkipError("standalone_receipt_snapshot_invalid");
            throw new Error(`SMS delivery snapshot is invalid: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private sanitizeLogVariables(templateVariables: Record<string, string>): Record<string, string> {
        return Object.fromEntries(
            Object.entries(publicMessageVariables(templateVariables)).filter(([key]) =>
                key !== SMS_DELIVERY_SNAPSHOT_VARIABLE
                && !/(phone|receiver|telephone|mobile)/i.test(key)),
        );
    }

    private maskedReceiver(value: string): string {
        const digits = value.replace(/\D/g, "");
        return digits.length >= 4 ? `••••${digits.slice(-4)}` : "마스킹된 번호";
    }

    private hash(value: unknown): string {
        return createHash("sha256").update(JSON.stringify(value)).digest("hex");
    }

    private hashSnapshot(snapshot: Omit<SmsTriggerDeliverySnapshot, "snapshotHash">): string {
        return this.hash({
            templateKey: snapshot.templateKey,
            receiver: snapshot.receiver,
            maskedReceiver: snapshot.maskedReceiver,
            recipientName: snapshot.recipientName,
            message: snapshot.message,
            title: snapshot.title,
            requestedDeliveryType: snapshot.requestedDeliveryType,
            deliveryType: snapshot.deliveryType,
            estimatedCost: snapshot.estimatedCost,
            templateVersion: snapshot.templateVersion,
            templateHash: snapshot.templateHash,
            configVersion: snapshot.configVersion,
            configHash: snapshot.configHash,
            ...(snapshot.systemTemplateKey ? { systemTemplateKey: snapshot.systemTemplateKey } : {}),
        });
    }

    private formatErrorMessage(error: unknown): string {
        if (error instanceof Error && error.message.trim()) {
            return error.message;
        }
        const message = String(error ?? "").trim();
        return message || "문자 발송 요청이 실패했습니다.";
    }
}
