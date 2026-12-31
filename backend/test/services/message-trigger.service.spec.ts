import { describeClientMessageEffect } from "application/services/client-message-effect-recipe";
import { BranchSystemTemplateSnapshotError } from "domain/entities/branch-system-template-snapshot";
import { SmsTriggerDeliverySkipError } from "application/services/sms-trigger-payload-enricher.registry";
import { memoryQueue } from "../fixtures/message-quiet-queue.fixture";
import { buildSmsProviderAcceptanceKey, SmsProviderAcceptanceService } from "application/services/sms-provider-acceptance.service";
import { MessageQuietHoursService } from "application/services/message-quiet-hours.service";
import { messageQuietHoldVariables, parseMessageQuietHold } from "domain/message-policy-evaluator";
import { isBeforeServiceEndReminder, isSelectedMessageJobExpired } from "application/services/message-trigger-recipes";
import { MessageAutomationIntentService } from "application/services/message-automation-intent.service";
import { persistClientDateMessageAutomationIntent, persistScheduleMessageAutomationIntent } from "application/services/message-automation-intent-writer";
import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { CLIENT_DATE_AUTOMATION_CHANGED_REASON, MESSAGE_AUTOMATION_INTENT_RULE_ID, MESSAGE_AUTOMATION_INTENT_RETRY_REASON } from "domain/constants/message-automation-intent";
import { MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON } from "domain/constants/message-automation-policy";
import type { SmsTriggerDeliveryPreparation } from "application/services/sms-trigger-delivery.service";
import { ClientAutomationImpactService } from "application/services/client-automation-impact.service";
import { ClientAutomationSourceReader } from "application/services/client-automation-source.reader";
import { ReceiptLinkManualSendService, buildManualReceiptLinkRule } from "application/services/receipt-link-manual-send.service";
import { SERVICE_END_NOTICE_RULE_ID } from "domain/constants/service-end-notice-message";
import { CaregiverTemplateResolverService } from "application/services/caregiver-template-resolver.service";
import { MessageTriggerRecipientResolverService } from "application/services/message-trigger-recipient-resolver.service";
import { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import { AgentAutomationRecordStoreService, agentAutomationTaskCommitReference } from "application/agent/agent-automation-record-store.service";
import { AgentAutomationAuthorityService } from "application/agent/agent-automation-authority.service";
import { AgentAutomationJobAuthorityService } from "application/services/agent-automation-job-authority.service";
import { AgentAutomationDeliveryGateService } from "application/services/agent-automation-delivery-gate.service";
import { SmsTriggerDeliveryService } from "application/services/sms-trigger-delivery.service";
import { fulfillClientMessageAutomationIntent } from "application/services/client-message-automation-intent-fulfiller";
import { agentAutomationCoverageRecordDigest, agentAutomationCoverageScope, agentAutomationGrandfatheredFingerprint } from "application/agent/agent-automation-coverage";
import { agentAutomationRecordDigest, agentAutomationEffectDigest, agentAutomationScheduleIdentity } from "application/agent/agent-automation-consent";
import { createAgentAutomationTerminalRecord, agentAutomationRecordKey } from "application/agent/agent-automation-terminal-record";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import type { AgentAutomationAuthority, AgentAutomationCoverage, AgentAutomationScope, AgentAutomationTaskCommitReference } from "domain/entities/agent-automation-consent";
import { SystemSettingService } from "application/services/system-setting.service";
import { defaultMessageAutomationPolicy } from "domain/entities/system-setting.entity";
import { AgentAutomationDispatchUncertainError } from "../../domain/errors/agent-automation-dispatch-uncertain.error";
import { createLegacyAutomationDeliveryGate } from "../fixtures/legacy-automation-delivery-gate";
import { buildClientMessageRecipe, buildEmployeeAssignmentMessageRecipe, buildClientTemplateVariables, buildMessageRecipeDedupeKey } from "../../application/services/message-trigger-recipes";
import { BadRequestException, ConflictException, Logger, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import {
    MessageTriggerService,
    validateMessageTriggerRule,
} from "application/services/message-trigger.service";
import {
    CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS,
    EVENT_OFFSET_OPTIONS,
    MESSAGE_TRIGGER_TEMPLATE_CATALOG,
    MANUAL_SMS_TEMPLATE_KEY,
    MANUAL_SMS_RULE_PREFIX,
    MessageTriggerEventType,
    MessageTriggerOffsetType,
    MessageTriggerRecipientType,
    MessageTriggerTargetClientStatus,
    MessageTriggerTemplateKey,
} from "domain/constants/message-trigger-catalog";
import { SystemTemplateKey } from "domain/constants/system-template-registry";
import {
    SEND_HOUR_KST,
    AUTOMATION_CONSENT_CANCEL_REASON,
    PAST_OCCURRENCE_GRACE_MS,
    TRIGGER_JOB_MAX_ATTEMPTS,
} from "domain/constants/message-automation-policy";
import {
    MessageTriggerJobEntity,
    MessageTriggerJobStatus,
} from "domain/entities/message-trigger-job.entity";
import { MessageLogEntity } from "domain/entities/message-log.entity";
import { MessageTriggerRuleEntity } from "domain/entities/message-trigger-rule.entity";
import type { MessageTriggerJobCancellationScope, MessageTriggerJobReviewSnapshot } from "domain/repositories/message-trigger-job.repository.interface";
import { TriggerJobDeferredError } from "domain/errors/trigger-job-deferred.error";
import {
    SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON,
    SERVICE_RECORD_LINK_ENDED_REASON,
    SERVICE_RECORD_LINK_RULE_ID,
    SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON,
} from "domain/constants/service-record-link-message";
import { SMS_DELIVERY_SNAPSHOT_VARIABLE } from "application/services/sms-trigger-delivery.service";
import { createAgentAutomationTaskCommitReference } from "application/agent/agent-automation-storage.schema";
import { SbMessageLogRepository } from "infrastructure/database/repositories/sb.message-log.repository";
import { SbMessageTriggerJobRepository } from "infrastructure/database/repositories/sb.message-trigger-job.repository";
import { SmsAutomationSafeguardService } from "application/services/sms-automation-safeguard.service";
import { RECEIPT_RECOVERY_PREFIX, RECEIPT_RECOVERY_REASONS, RECEIPT_RECOVERY_REFUSED, receiptRuleSlot, type ReceiptObservation, type ReceiptRecoveryReason } from "domain/constants/receipt-job-recovery";

// Manual receipt enqueue stubs issuance and does not render a PDF.
jest.mock("@napi-rs/canvas", () => ({ createCanvas: jest.fn() }));

jest.mock("infrastructure/database/schema-capabilities", () => ({
    hasColumn: jest.fn().mockResolvedValue(true),
    hasTable: jest.fn().mockResolvedValue(true),
}));

function lockCandidateJobStatuses(
    query: Prisma.Sql,
    rows: Iterable<Pick<MessageTriggerJobEntity, "branchId" | "ruleId" | "id" | "status">>,
) {
    if (!query.sql?.includes('SELECT id, status FROM "message_trigger_job"')) return [];
    const [branchId, ruleId, ...ids] = query.values;
    return [...rows]
        .filter((row) => row.branchId === branchId && row.ruleId === ruleId && ids.includes(row.id))
        .map(({ id, status }) => ({ id, status }));
}

describe("MessageTriggerService", () => {
    const branchId = "branch-1";
    type EmployeeAssignmentScheduleSource = {
        id: number;
        branchId: string | null;
        clientId: number;
        workAddress: string;
        startDate: Date;
        endDate: Date;
        replaced: boolean;
        terminatedAt: Date | null;
        primaryEmployeeId: number;
        secondaryEmployeeId: number | null;
        client: { id: number; name: string };
        primaryEmployee: { id: number; name: string; phone: string; deletedAt: Date | null } | null;
        secondaryEmployee: { id: number; name: string; phone: string; deletedAt: Date | null } | null;
    };

    type ServiceInternals = {
        hasTriggerSchema: () => Promise<boolean>;
        rebuildJobsForRule: (
            branchId: string | null,
            rule: MessageTriggerRuleEntity,
            includePast: boolean,
        ) => Promise<void>;
        applyRetroactiveSendConfig: (
            branchId: string,
            candidates: Array<{ rule: MessageTriggerRuleEntity; job: MessageTriggerJobEntity }>,
            stableBatchAt?: Date,
        ) => Promise<Array<{ rule: MessageTriggerRuleEntity; job: MessageTriggerJobEntity }>>;
        recoverApprovedBranches: () => Promise<void>;
        processStaleRuleRebuilds: () => Promise<void>;
        buildEmployeeAssignmentJob: (
            rule: MessageTriggerRuleEntity,
            schedule: EmployeeAssignmentScheduleSource,
        ) => MessageTriggerJobEntity | null;
        fenceServiceRecordRevisionBeforeProviderSend: (
            job: MessageTriggerJobEntity,
            transaction: Prisma.TransactionClient,
        ) => Promise<{ kind: "allow" | "stale" | "lost"; reason?: string }>;
    };

    const createRule = (overrides: Partial<{
        id: string;
        name: string;
        eventType: MessageTriggerEventType;
        offsetType: MessageTriggerOffsetType;
        offsetDays: number;
        recipientType: MessageTriggerRecipientType;
        templateKey: MessageTriggerTemplateKey;
        isActive: boolean;
        branchId: string | null;
        isDefault: boolean;
        jobsStale: boolean;
        targetClientStatus: MessageTriggerTargetClientStatus;
        retryOnFailure: boolean;
        createdAt: Date;
        updatedAt: Date;
    }> = {}) =>
        MessageTriggerRuleEntity.reconstitute(
            overrides.id ?? "rule-1",
            overrides.branchId ?? branchId,
            overrides.name ?? "기존 규칙",
            overrides.isActive ?? true,
            overrides.eventType ?? MessageTriggerEventType.CLIENT_CREATED,
            overrides.offsetType ?? MessageTriggerOffsetType.IMMEDIATE,
            overrides.offsetDays ?? 0,
            overrides.recipientType ?? MessageTriggerRecipientType.CLIENT,
            overrides.templateKey ?? MessageTriggerTemplateKey.CLIENT_GREETING,
            overrides.createdAt ?? new Date("2026-06-01T00:00:00.000Z"),
            overrides.updatedAt ?? new Date("2026-06-01T00:00:00.000Z"),
            overrides.isDefault ?? false,
            overrides.jobsStale ?? false,
            "09:00",
            overrides.targetClientStatus ?? "all",
            overrides.retryOnFailure ?? true,
        );

    const createJob = (overrides: Partial<{
        id: string;
        ruleId: string;
        status: MessageTriggerJobStatus;
        scheduledFor: Date;
        clientId: number | null;
        employeeScheduleId: number | null;
        recipientType: MessageTriggerRecipientType;
        recipientPhone: string | null;
        templateKey: MessageTriggerTemplateKey;
        dedupeKey: string;
        payload: MessageTriggerJobEntity["payload"];
        attempts: number;
        nextAttemptAt: Date | null;
        canceledAt: Date | null;
        cancelReason: string | null;
        createdAt: Date;
    }> = {}) =>
        MessageTriggerJobEntity.reconstitute(
            overrides.id ?? "job-1",
            branchId,
            overrides.ruleId ?? "rule-1",
            overrides.status ?? "pending",
            overrides.scheduledFor ?? new Date(),
            null,
            overrides.canceledAt ?? null,
            overrides.cancelReason ?? null,
            overrides.clientId === undefined ? 1 : overrides.clientId,
            overrides.employeeScheduleId ?? null,
            overrides.recipientType ?? MessageTriggerRecipientType.CLIENT,
            overrides.recipientPhone ?? "010-1234-5678",
            overrides.templateKey ?? MessageTriggerTemplateKey.CLIENT_GREETING,
            overrides.dedupeKey ?? `dedupe-${overrides.id ?? "job-1"}`,
            overrides.payload ?? {
                memberId: "member-1",
                recipientName: "김산모",
                recipientPhone: overrides.recipientPhone ?? "010-1234-5678",
                templateVariables: {},
            },
            overrides.createdAt ?? new Date("2026-06-01T00:00:00.000Z"),
            new Date("2026-06-01T00:00:00.000Z"),
            overrides.attempts ?? 0,
            overrides.nextAttemptAt ?? null,
        );

    const createLog = (overrides: Partial<{
        id: number;
        triggerJobId: string | null;
        createdAt: Date;
        updatedAt: Date;
    }> = {}) => MessageLogEntity.reconstitute(
        overrides.id ?? 1,
        branchId,
        "aligo_sms",
        "CLIENT_GREETING",
        overrides.triggerJobId ?? null,
        "010-1234-5678",
        1,
        "안녕하세요",
        {},
        "sent",
        null,
        null,
        1,
        overrides.updatedAt ?? new Date("2026-06-01T00:00:00.000Z"),
        null,
        overrides.createdAt ?? new Date("2026-06-01T00:00:00.000Z"),
        overrides.updatedAt ?? new Date("2026-06-01T00:00:00.000Z"),
        "고객",
        "010-1234-5678",
    );

    const createMessageLogRepository = () => ({
        findRetryFamiliesInBranch: jest.fn().mockResolvedValue(new Map()),
        findSentTriggerJobIdsSystemScope: jest.fn<Promise<Set<string>>, [string[]]>().mockResolvedValue(
            new Set<string>(),
        ),
        // Present by default so reclaim tests exercise the production branch
        // that fences jobs whose provider attempt is started/uncertain.
        findUncertainTriggerJobIdsSystemScope: jest.fn<Promise<Set<string>>, [string[]]>().mockResolvedValue(
            new Set<string>(),
        ),
        findRecentByBranch: jest.fn().mockResolvedValue([]),
        findHistoryPageByBranch: jest.fn().mockResolvedValue([]),
        findClientHistoryPageByBranch: jest.fn().mockResolvedValue([]),
    });

    /** Default: no branch override present, matching pre-feature behaviour (global rule always governs). */
    const createOverrideRepository = () => ({
        findOne: jest.fn().mockResolvedValue(null),
        findAllByBranch: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockImplementation(async (branchId: string, ruleId: string, isActive: boolean) => (
            { branchId, ruleId, isActive }
        )),
        cancelJobsForBranchRule: jest.fn().mockResolvedValue(undefined),
    });

    const createMessageSenderApprovalService = () => ({
        ensureApproved: jest.fn().mockResolvedValue(undefined),
        isApproved: jest.fn().mockResolvedValue(true),
        getApprovedBranchIds: jest
            .fn<Promise<Set<string>>, [string[]]>()
            .mockImplementation(async (branchIds) => new Set(branchIds)),
        getApprovedBranches: jest
            .fn<Promise<Map<string, Date | null>>, [string[]]>()
            .mockImplementation(async (branchIds) =>
                new Map(branchIds.map((id) => [id, new Date("2026-06-05T00:00:00.000Z")]))
        ),
    });

    const createAutomationActivationService = () => ({
        getTriggerDispatchEnabled: jest.fn().mockResolvedValue(true),
        assertTriggerDispatchEnabled: jest.fn().mockResolvedValue(undefined),
        setTriggerDispatchEnabled: jest.fn().mockResolvedValue(undefined),
        setGlobalRuleBranchActivation: jest.fn().mockResolvedValue(undefined),
        activateRuleWithParent: jest.fn(),
    });

    const createSystemTemplateService = () => {
        const getTemplate = async (templateKey: string) => ({
            id: `template-${templateKey}`,
            templateKey,
            customVariables: [],
        });

        return {
            getByKey: jest.fn().mockImplementation(getTemplate),
            getByKeyForBranch: jest.fn().mockImplementation(
                async (_branchId: string, templateKey: string) => getTemplate(templateKey),
            ),
        };
    };

    const createTemplateAutomationLock = (prisma?: unknown) => ({
        runExclusive: jest.fn().mockImplementation(async (
            _templateKey: string,
            work: (transaction: unknown) => Promise<unknown>,
            transaction?: unknown,
        ) => {
            if (transaction) return work(transaction);
            const runTransaction = (prisma as {
                $transaction?: (operation: (transaction: unknown) => Promise<unknown>) => Promise<unknown>;
            } | undefined)?.$transaction;
            if (runTransaction) return runTransaction(work);
            return work({});
        }),
    });

    const createBranchLock = (prisma?: unknown) => ({
        runExclusive: jest.fn().mockImplementation(async (
            _branchId: string,
            work: (transaction: unknown) => Promise<unknown>,
            transaction?: unknown,
        ) => {
            if (transaction) return work(transaction);
            const runTransaction = (prisma as {
                $transaction?: (operation: (transaction: unknown) => Promise<unknown>) => Promise<unknown>;
            } | undefined)?.$transaction;
            if (runTransaction) return runTransaction(work);
            return work(prisma ?? {});
        }),
    });

    const createService = (systemSettingService?: {
        getMessageSettingsPolicyEnabled: jest.Mock;
        getMessageAutomationPolicyConfig?: jest.Mock;
    }) => {
        const timingSettings = {
            ...systemSettingService,
            getMessageAutomationPolicyConfig: systemSettingService?.getMessageAutomationPolicyConfig
                ?? jest.fn().mockResolvedValue({ configuration: defaultMessageAutomationPolicy() }),
        };
        const durableGroups: Array<{ id: string; branchId: string; name: string; recipientMode: string }> = [];
        const ruleRepository = {
            findGroupDuplicateCandidates: jest.fn().mockResolvedValue([]),
            createGroup: jest.fn(async (groupBranchId: string, name: string, recipientMode: string) => {
                const group = { id: `group-${durableGroups.length}`, branchId: groupBranchId, name, recipientMode };
                durableGroups.push(group);
                return group;
            }),
            findAll: jest.fn(),
            findById: jest.fn(),
            findByIdIncludingGlobal: jest.fn().mockResolvedValue(null),
            findActiveByEventTypes: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
            updateIfTargetMatches: jest.fn(),
            updateIfTargetMatchesAndFenceJobs: jest.fn(),
            delete: jest.fn(),
            deleteIfTargetMatches: jest.fn(),
            deleteIfTargetMatchesAndFenceJobs: jest.fn(),
            markJobsStale: jest.fn().mockResolvedValue(undefined),
            findInactiveDefaultRules: jest.fn().mockResolvedValue([]),
            findStaleRules: jest.fn().mockResolvedValue([]),
            clearJobsStaleIfUnchanged: jest.fn().mockResolvedValue(true),
        };
        const jobRepository = {
            findOutstandingDateIntents: jest.fn().mockResolvedValue([]),
            cancelOrphanedPending: jest.fn().mockResolvedValue(0),
            findRecoverableOrphanedClientJobs: jest.fn().mockResolvedValue([]),
            markOrphanedJobsReconciled: jest.fn().mockResolvedValue(0),
            cancelPendingByRuleId: jest.fn().mockResolvedValue(0),
            cancelPendingOlderThan: jest.fn().mockResolvedValue(0),
            cancelPendingForRuleGeneration: jest.fn().mockImplementation(async (
                _branchId: string,
                ruleId: string,
                _expectedUpdatedAt: Date,
                _expectedJobsStale: boolean,
                reason: string,
            ) => {
                await jobRepository.cancelPendingByRuleId(ruleId, reason);
                return 0;
            }),
            findUpcomingPendingByBranch: jest.fn().mockResolvedValue([]),
            findTerminalByBranch: jest.fn().mockResolvedValue([]),
            findHistoryPageByBranch: jest.fn().mockResolvedValue([]),
            findClientHistoryPageByBranch: jest.fn().mockResolvedValue([]),
            hasActiveJobsBefore: jest.fn().mockResolvedValue(false),
            upsertPending: jest.fn().mockResolvedValue(undefined),
            cancelPendingByUser: jest.fn().mockResolvedValue(true),
            upsertPendingForRuleGeneration: jest.fn().mockImplementation(async (job: MessageTriggerJobEntity) => {
                await jobRepository.upsertPending(job);
                return job;
            }),
        };
        const writeTransaction = { message_trigger_rule: {} };
        const prisma = {
            client: {
                findMany: jest.fn().mockResolvedValue([]),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            message_log: {
                findMany: jest.fn().mockResolvedValue([]),
            },
            message_trigger_job: {
                findMany: jest.fn().mockResolvedValue([]),
            },
            // updateRuleBranchActivation reads the fixed global rule directly (not through
            // ruleRepository), to check whether a global kill switch blocks re-enabling.
            message_trigger_rule: {
                findUnique: jest.fn().mockResolvedValue(null),
            },
            $transaction: jest.fn().mockImplementation(
                async (operation: (transaction: typeof writeTransaction) => Promise<unknown>) =>
                    operation(writeTransaction),
            ),
        };
        const messageSenderApprovalService = createMessageSenderApprovalService();
        const messageLogRepository = createMessageLogRepository();
        const systemTemplateService = createSystemTemplateService();
        const templateAutomationLock = createTemplateAutomationLock(prisma);
        const overrideRepository = createOverrideRepository();
        const messageAutomationActivationService = createAutomationActivationService();
        const messageAutomationBranchLockService = createBranchLock(prisma);
        messageAutomationActivationService.setGlobalRuleBranchActivation.mockImplementation(
            async (targetBranchId: string, ruleId: string, isActive: boolean) => {
                const global = await prisma.message_trigger_rule.findUnique({ where: { id: ruleId } });
                if (!global || global.branchId !== null) throw new NotFoundException(`Trigger rule ${ruleId} not found`);
                if (isActive && global.isActive === false) throw new ConflictException("Global rule is disabled");
                await overrideRepository.upsert(targetBranchId, ruleId, isActive);
                if (!isActive) {
                    await overrideRepository.cancelJobsForBranchRule(
                        targetBranchId,
                        ruleId,
                        SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON,
                        SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON,
                    );
                }
                return createRule({
                    id: ruleId,
                    branchId: null,
                    isActive: global.isActive === true && isActive,
                });
            },
        );
        const service = new MessageTriggerService(
            prisma as never,
            {} as never,
            messageSenderApprovalService as never,
            ruleRepository as never,
            jobRepository as never,
            messageLogRepository as never,
            systemTemplateService as never,
            templateAutomationLock as never,
            timingSettings as never,
            overrideRepository as never,
            messageAutomationActivationService as never,
            messageAutomationBranchLockService as never,
        undefined, createLegacyAutomationDeliveryGate(prisma as never, messageAutomationBranchLockService as never));

        const internals = service as unknown as ServiceInternals;
        jest.spyOn(internals, "hasTriggerSchema").mockResolvedValue(true);
        jest.spyOn(internals, "rebuildJobsForRule").mockResolvedValue(undefined);

        return {
            durableGroups,
            service,
            internals,
            prisma,
            ruleRepository,
            jobRepository,
            messageLogRepository,
            messageSenderApprovalService,
            systemTemplateService,
            overrideRepository,
            templateAutomationLock,
            messageAutomationActivationService,
            messageAutomationBranchLockService,
        };
    };

    const createDispatchService = (systemSettingService?: {
        getMessageSettingsPolicyEnabled: jest.Mock;
        getMessageAutomationPolicyConfig?: jest.Mock;
    }) => {
        const timingSettings = {
            ...systemSettingService,
            getMessageAutomationPolicyConfig: systemSettingService?.getMessageAutomationPolicyConfig
                ?? jest.fn().mockResolvedValue({ configuration: defaultMessageAutomationPolicy() }),
        };
        const sendJob = jest.fn().mockResolvedValue(true);
        const deliveryService: { sendJob: jest.Mock; prepareJob: jest.Mock; sendPreparedJob: jest.Mock } = {
            sendJob,
            prepareJob: jest.fn(async (job: MessageTriggerJobEntity) => {
                job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = "synthetic-trigger-prepared";
                return { serializedSnapshot: "synthetic-trigger-prepared", snapshot: { snapshotHash: "synthetic" } };
            }),
            sendPreparedJob: jest.fn(async (job: MessageTriggerJobEntity) => sendJob(job)),
        };
        const jobRepository = {
            findOutstandingDateIntents: jest.fn().mockResolvedValue([]),
            cancelOrphanedPending: jest.fn().mockResolvedValue(0),
            findDueDispatchBranchIds: jest.fn().mockResolvedValue([branchId]),
            consumeDispatchSlotsAndFindDueJobs: jest.fn().mockResolvedValue([]),
            reclaimWithClaimFence: jest.fn().mockResolvedValue(true),
            findByIdInBranch: jest.fn().mockResolvedValue(null),
            findStaleProcessingSystemScope: jest.fn().mockResolvedValue([]),
            claimPendingWithRuleFence: jest.fn().mockResolvedValue("claim-a"),
            claimNeedsSetupWithRuleFence: jest.fn().mockResolvedValue("claim-a"),
            findForClientAutomationReview: jest.fn().mockResolvedValue([]),
            hasNewerClientRuleSibling: jest.fn().mockResolvedValue(false),
            update: jest.fn().mockResolvedValue(undefined),
            cancelPendingByRuleId: jest.fn().mockResolvedValue(0),
            cancelPendingOlderThan: jest.fn().mockResolvedValue(0),
            cancelPendingForRuleGeneration: jest.fn().mockImplementation(async (
                _branchId: string,
                ruleId: string,
                _expectedUpdatedAt: Date,
                _expectedJobsStale: boolean,
                reason: string,
            ) => {
                await jobRepository.cancelPendingByRuleId(ruleId, reason);
                return 0;
            }),
        };
        const ruleRepository = {
            findByIdIncludingGlobal: jest.fn().mockResolvedValue(null),
            findInactiveDefaultRules: jest.fn().mockResolvedValue([]),
            update: jest.fn(),
            markJobsStale: jest.fn().mockResolvedValue(undefined),
            findStaleRules: jest.fn().mockResolvedValue([]),
            clearJobsStaleIfUnchanged: jest.fn().mockResolvedValue(true),
        };
        const messageSenderApprovalService = createMessageSenderApprovalService();
        const messageLogRepository = createMessageLogRepository();
        const employeeScheduleFindFirst = jest.fn().mockResolvedValue(null);
        // Backs the raw prisma re-read `dispatchClaimedJob` does inside its transaction
        // (message-trigger.service.ts:2109, `transaction.message_trigger_job.findUnique`).
        // That re-read bypasses the repository interface entirely, so this is a plain
        // standalone mock rather than a jobRepository method.
        const claimedJobRead = jest.fn().mockResolvedValue(null);
        type DispatchTransaction = {
            $queryRaw: jest.Mock;
            message_trigger_job: { findUnique: jest.Mock; updateMany: jest.Mock };
            employee_schedule: { findFirst: jest.Mock };
            // The send-time end-notice hold reads the client and its record cases inside the claim transaction.
            client: { findFirst: jest.Mock };
            service_record_case: { findMany: jest.Mock };
        };
        const transaction: DispatchTransaction = {
            $queryRaw: jest.fn().mockResolvedValue([{ payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: "synthetic-trigger-prepared" } }, status: "processing", claim_token: "claim-a" }]),
            message_trigger_job: {
                findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
                    claimedJobRead(where.id)),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            employee_schedule: {
                findFirst: employeeScheduleFindFirst,
            },
            client: { findFirst: jest.fn().mockResolvedValue(null) },
            service_record_case: { findMany: jest.fn().mockResolvedValue([]) },
        };
        const messageAutomationActivationService = createAutomationActivationService();
        const storedCatchUpSiblings: MessageTriggerJobEntity[] = [];
        const prisma = {
            message_trigger_job: {
                findFirst: jest.fn(async (query: unknown) => {
                    const { where } = query as { where: { branchId: string; clientId: number; AND: Array<{ payload: { equals: unknown } }> } };
                    const row = storedCatchUpSiblings.find(candidate => candidate.branchId === where.branchId && candidate.clientId === where.clientId
                        && candidate.employeeScheduleId !== null && ["PRIMARY_EMPLOYEE", "SECONDARY_EMPLOYEE"].includes(candidate.recipientType)
                        && ["CAREGIVER_SERVICE_START_NOTICE", "CAREGIVER_SERVICE_END_NOTICE"].includes(candidate.templateKey)
                        && candidate.payload.catchUp?.batchId === where.AND[0]!.payload.equals
                        && candidate.payload.caregiverSourceSnapshot?.version === where.AND[1]!.payload.equals);
                    return row ? { id: row.id } : null;
                }),
                findUnique: jest.fn().mockResolvedValue(null),
            },
            employee_schedule: {
                findFirst: employeeScheduleFindFirst,
            },
            client: {
                findFirst: jest.fn().mockResolvedValue(null),
            },
            service_record_case: { findMany: jest.fn().mockResolvedValue([]) },
            $transaction: jest.fn().mockImplementation(
                async (operation: (transaction: DispatchTransaction) => Promise<unknown>) => operation(transaction),
            ),
        };
        const messageAutomationBranchLockService = createBranchLock(prisma);
        const service = new MessageTriggerService(
            prisma as never,
            deliveryService as never,
            messageSenderApprovalService as never,
            ruleRepository as never,
            jobRepository as never,
            messageLogRepository as never,
            createSystemTemplateService() as never,
            createTemplateAutomationLock(prisma) as never,
            timingSettings as never,
            createOverrideRepository() as never,
            messageAutomationActivationService as never,
            messageAutomationBranchLockService as never,
        undefined, createLegacyAutomationDeliveryGate(prisma as never, messageAutomationBranchLockService as never));

        jest.spyOn(service as unknown as ServiceInternals, "hasTriggerSchema").mockResolvedValue(true);

        return {
            service,
            deliveryService,
            timingSettings,
            ruleRepository,
            jobRepository,
            messageLogRepository,
            messageSenderApprovalService,
            prisma,
            transaction,
            claimedJobRead,
            storedCatchUpSiblings,
            messageAutomationActivationService,
            messageAutomationBranchLockService,
        };
    };

    // Phase7 C5: inspect the actual consumer independently of repository eligibility.
    describe("Phase7 C5 retry classification at the consumer", () => {
        const due = new Date("2026-11-05T12:06:00Z");
        beforeEach(() => jest.useFakeTimers().setSystemTime(due));
        afterEach(() => jest.useRealTimers());
        it.each([
            ["START wait", false, "start", "predecessor", 0, 1],
            ["END wait", false, "end", "predecessor", 0, 1],
            ["failure OFF", false, "start", "predecessor", 1, 0],
            ["failure ON", true, "start", "predecessor", 1, 1],
            ["CLIENT", false, "client", "predecessor", 0, 0],
            ["assignment", false, "assignment", "predecessor", 0, 0],
            ["agent", false, "agent", "predecessor", 0, 0],
            ["ordinary END", false, "ordinaryEnd", "predecessor", 0, 0],
            ["link", false, "link", "predecessor", 0, 0],
            ["numeric key", false, "start", 12, 0, 0],
            ["object key", false, "start", {}, 0, 0],
            ["null key", false, "start", null, 0, 0],
            ["empty key", false, "start", "", 0, 0],
            ["whitespace key", false, "start", " \t\n\r\v\f\u00a0\u3000\ufeff", 0, 0],
        ])("keeps %s classification", async (_label, retry, kind, predecessor, attempts, expected) => {
            const settings = { getMessageSettingsPolicyEnabled: jest.fn(async (_branch: string, key: string) => key !== "trigger-job-retry" || retry === true) };
            const fx = createDispatchService(settings);
            const templates = { start: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE, end: MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE,
                client: MessageTriggerTemplateKey.SERVICE_INFO, assignment: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
                link: MessageTriggerTemplateKey.SERVICE_RECORD_LINK, agent: MessageTriggerTemplateKey.CLIENT_GREETING,
                ordinaryEnd: MessageTriggerTemplateKey.SERVICE_END_NOTICE };
            const job = createJob({ scheduledFor: new Date("2026-11-05T12:03:00Z"), templateKey: templates[kind as keyof typeof templates] });
            if (kind === "agent") Object.assign(job, { ruleId: `${"agent_sms:"}fixture` });
            job.nextAttemptAt = due; job.attempts = Number(attempts);
            Object.assign(job.payload, { catchUp: { predecessorDedupeKey: predecessor } });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            const reached = jest.spyOn(fx.service as unknown as { dispatchClaimedJob: () => Promise<boolean> }, "dispatchClaimedJob").mockResolvedValue(true);
            await fx.service.dispatchDueJobs(); expect(reached).toHaveBeenCalledTimes(Number(expected));
            expect(job.attempts).toBe(Number(attempts)); expect(job.nextAttemptAt).toEqual(due);
        });
        it.each(["future wait", "future canonical", "canceled", "cross branch"])("does not admit %s as a due unattempted wait", async (change) => {
            const fx = createDispatchService({ getMessageSettingsPolicyEnabled: jest.fn(async (_branch: string, key: string) => key !== "trigger-job-retry") });
            const job = createJob({ scheduledFor: new Date("2026-11-05T12:03:00Z"), templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE });
            job.nextAttemptAt = due; Object.assign(job.payload, { catchUp: { predecessorDedupeKey: "predecessor" } });
            if (change === "future wait") job.nextAttemptAt = new Date("2026-11-05T12:06:00.001Z");
            if (change === "future canonical") job.scheduledFor = new Date("2026-11-05T12:06:00.001Z");
            if (change === "canceled") job.status = "canceled";
            if (change === "cross branch") job.branchId = "another-branch";
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            const reached = jest.spyOn(fx.service as unknown as { dispatchClaimedJob: () => Promise<boolean> }, "dispatchClaimedJob").mockResolvedValue(true);
            await fx.service.dispatchDueJobs(); expect(reached).not.toHaveBeenCalled();
        });
    });

    // Phase7 C6: stored sibling classification at the real consumer boundary.
    describe("Phase7 C6 mixed CLIENT operational eligibility", () => {
        beforeEach(() => jest.useFakeTimers().setSystemTime(new Date("2026-11-05T12:06:00Z")));
        afterEach(() => jest.useRealTimers());
        it.each(["valid downstream", "terminal inactive history", "branch", "client", "batch", "snapshot", "template", "recipient", "schedule", "missing", "blank batch", "numeric batch", "failure OFF", "failure ON", "future"])("classifies %s from actual stored rows", async change => {
            const fx = createDispatchService({ getMessageSettingsPolicyEnabled: jest.fn(async (_branch: string, key: string) => key !== "trigger-job-retry" || change === "failure ON") });
            const batchId = "client:1:2026-11-05T12:00:00.000Z";
            const job = createJob({ scheduledFor: new Date("2026-11-05T12:03:00Z"), clientId: 1 });
            Object.assign(job.payload, { catchUp: { batchId, predecessorDedupeKey: "client-before-client", sequence: 2, intervalMinutes: 3, originalScheduledFor: "2026-11-05T00:00:00Z" } });
            job.nextAttemptAt = new Date("2026-11-05T12:06:00Z");
            const sibling = createJob({ id: "downstream-care", clientId: 1, employeeScheduleId: 91, recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE, scheduledFor: new Date("2026-11-05T12:09:00Z") });
            Object.assign(sibling.payload, { catchUp: { batchId }, caregiverSourceSnapshot: { version: 1 } });
            if (change === "terminal inactive history") sibling.status = "canceled";
            if (change === "branch") sibling.branchId = "other-branch";
            if (change === "client") sibling.clientId = 2;
            if (change === "batch") sibling.payload.catchUp!.batchId = "client:1:2026-11-05T13:00:00.000Z";
            if (change === "snapshot") Object.assign(sibling.payload.caregiverSourceSnapshot!, { version: "1" });
            if (change === "template") sibling.templateKey = MessageTriggerTemplateKey.INFO;
            if (change === "recipient") sibling.recipientType = MessageTriggerRecipientType.CLIENT;
            if (change === "schedule") sibling.employeeScheduleId = null;
            if (change === "blank batch") job.payload.catchUp!.batchId = " \t";
            if (change === "numeric batch") Object.assign(job.payload.catchUp!, { batchId: 12 });
            if (change !== "missing") fx.storedCatchUpSiblings.push(sibling);
            if (change.startsWith("failure")) job.defer("transient", "synthetic failure", 0);
            if (change === "future") job.nextAttemptAt = new Date("2026-11-05T12:06:00.001Z");
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            const reached = jest.spyOn(fx.service as unknown as { dispatchClaimedJob: () => Promise<boolean> }, "dispatchClaimedJob").mockResolvedValue(true);
            await fx.service.dispatchDueJobs();
            expect(reached).toHaveBeenCalledTimes(["valid downstream", "terminal inactive history", "failure ON"].includes(change) ? 1 : 0);
        });
        it("propagates a scoped read failure without a legacy eligibility fallback", async () => {
            const fx = createDispatchService({ getMessageSettingsPolicyEnabled: jest.fn(async (_branch: string, key: string) => key !== "trigger-job-retry") });
            const job = createJob({ clientId: 1 }); job.nextAttemptAt = new Date("2026-11-05T12:06:00Z");
            Object.assign(job.payload, { catchUp: { batchId: "client:1:2026-11-05T12:00:00.000Z", predecessorDedupeKey: "previous-client" } });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]); fx.prisma.message_trigger_job.findFirst.mockRejectedValue(new Error("mixed history unavailable"));
            await expect(fx.service.dispatchDueJobs()).rejects.toThrow("mixed history unavailable");
        });
    });

    describe("TIME-3 branch past expiry", () => {
        const at21 = new Date("2026-11-03T12:00:00.000Z");
        const settings = (hours = 24) => ({
            getMessageSettingsPolicyEnabled: jest.fn().mockResolvedValue(true),
            getMessageAutomationPolicyConfig: jest.fn().mockResolvedValue({
                configuration: { ...defaultMessageAutomationPolicy(), pastExpiryHours: hours },
            }),
        });
        beforeEach(() => jest.useFakeTimers().setSystemTime(at21));
        afterEach(() => jest.useRealTimers());

        describe.each(["tick", "immediate"] as const)("%s dispatch", entry => {
            it.each([
                [24, "2026-11-02T12:00:00.001Z", "sent"],
                [24, "2026-11-02T12:00:00.000Z", "canceled"],
                [24, "2026-11-02T11:59:59.999Z", "canceled"],
                [48, "2026-11-02T11:59:59.999Z", "sent"],
                [48, "2026-11-01T12:00:00.001Z", "sent"],
                [48, "2026-11-01T12:00:00.000Z", "canceled"],
                [48, "2026-11-01T11:59:59.999Z", "canceled"],
            ] as const)("%ih policy at %s resolves %s without advancing attempts", async (hours, scheduledFor, status) => {
                const fx = createDispatchService(settings(hours));
                const job = createJob({ scheduledFor: new Date(scheduledFor) });
                fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
                fx.jobRepository.findByIdInBranch.mockResolvedValue(job);
                if (entry === "tick") await fx.service.dispatchDueJobs();
                else await fx.service.dispatchPendingJobNow(job.id, { expectedBranchId: branchId });
                expect(fx.jobRepository.claimPendingWithRuleFence).toHaveBeenCalledTimes(1);
                expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(status === "sent" ? 1 : 0);
                expect(job.status).toBe(status);
                expect(job.attempts).toBe(0);
                if (status === "canceled") {
                    expect(job.cancelReason).toBe(`기존 발송 예정 ${hours}시간 경과`);
                    expect(fx.jobRepository.update).toHaveBeenCalledTimes(1);
                    expect(fx.jobRepository.update).toHaveBeenCalledWith(expect.objectContaining({
                        id: job.id, status: "canceled", claimToken: "claim-a", attempts: 0,
                    }));
                    expect(fx.jobRepository.claimPendingWithRuleFence.mock.invocationCallOrder[0])
                        .toBeLessThan(fx.jobRepository.update.mock.invocationCallOrder[0]!);
                }
            });
        });

        it.each([
            ["matching", "2026-11-02T12:00:00.000Z", 24, "2026-11-02T12:00:00.000Z", 24, "canceled"],
            ["rescheduled", "2026-11-02T12:00:00.001Z", 24, "2026-11-01T12:00:00.000Z", 24, "sent"],
            ["policy changed", "2026-11-02T11:59:59.999Z", 48, "2026-11-02T11:59:59.999Z", 24, "sent"],
        ] as const)("uses a true SQL decision only while %s anchor and policy match", async (_label, currentAt, hours, selectedAt, selectedHours, status) => {
            const fx = createDispatchService(settings(hours));
            const job = createJob({ scheduledFor: new Date(currentAt) });
            Object.defineProperty(job, "dispatchSelection", { value: {
                expired: true, anchor: new Date(selectedAt), pastExpiryHours: selectedHours, selectedAt: at21,
            } });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            await fx.service.dispatchDueJobs();
            expect(job.status).toBe(status);
            expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(status === "sent" ? 1 : 0);
        });

        it("rechecks a false SQL decision after processing delay crosses the inclusive cutoff", async () => {
            const fx = createDispatchService(settings());
            const job = createJob({ scheduledFor: new Date("2026-11-02T12:00:00.001Z") });
            Object.defineProperty(job, "dispatchSelection", { value: {
                expired: false, anchor: new Date("2026-11-02T12:00:00.001Z"), pastExpiryHours: 24, selectedAt: at21,
            } });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockImplementation(async () => {
                jest.setSystemTime(new Date("2026-11-03T12:00:00.001Z"));
                return [job];
            });
            await fx.service.dispatchDueJobs();
            expect(job.status).toBe("canceled");
            expect(job.attempts).toBe(0);
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it("recomputes a true SQL decision if the clock moves back before its selection time", async () => {
            const fx = createDispatchService(settings());
            const job = createJob({ scheduledFor: new Date("2026-11-02T12:00:00.001Z") });
            Object.defineProperty(job, "dispatchSelection", { value: {
                expired: true, anchor: new Date("2026-11-02T12:00:00.001Z"), pastExpiryHours: 24,
                selectedAt: new Date("2026-11-03T12:00:00.001Z"),
            } });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            await fx.service.dispatchDueJobs();
            expect(job.status).toBe("sent");
            expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(1);
        });

        it("reads fresh validated hours after waiting for the branch claim lock", async () => {
            const policy = settings();
            const fx = createDispatchService(policy);
            const job = createJob({ scheduledFor: new Date("2026-11-02T11:59:59.999Z") });
            fx.jobRepository.findByIdInBranch.mockResolvedValue(job);
            const original = fx.messageAutomationBranchLockService.runExclusive.getMockImplementation()!;
            fx.messageAutomationBranchLockService.runExclusive.mockImplementation(async (...args: Parameters<typeof original>) => {
                policy.getMessageAutomationPolicyConfig.mockResolvedValue({ configuration: {
                    ...defaultMessageAutomationPolicy(), pastExpiryHours: 48,
                } });
                return original(...args);
            });
            await fx.service.dispatchPendingJobNow(job.id, { expectedBranchId: branchId });
            expect(job.status).toBe("sent");
            expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(1);
        });

        it.each([null, 48])("uses the real validated getter for legacy entity-only selection with stored hours %s", async hours => {
            const read = jest.fn().mockResolvedValue(hours === null ? null : JSON.stringify({
                ...defaultMessageAutomationPolicy(), pastExpiryHours: hours,
            }));
            const realSettings = new SystemSettingService({ execute: read } as never, {} as never);
            const policy = settings();
            policy.getMessageAutomationPolicyConfig.mockImplementation(id => realSettings.getMessageAutomationPolicyConfig(id));
            const fx = createDispatchService(policy);
            const job = createJob({ scheduledFor: new Date("2026-11-02T11:59:59.999Z") });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            await fx.service.dispatchDueJobs();
            expect(job.status).toBe(hours === null ? "canceled" : "sent");
            expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(hours === null ? 0 : 1);
            expect(job).not.toHaveProperty("dispatchSelection");
            expect(fx.jobRepository.consumeDispatchSlotsAndFindDueJobs).toHaveBeenCalledWith([
                expect.objectContaining({ branchId, pastExpiryHours: hours === null ? 24 : 48 }),
            ], at21, 100, []);
        });

        it.each([
            ["corrupt", "tick"], ["unavailable", "tick"], ["missing", "tick"],
            ["corrupt", "immediate"], ["unavailable", "immediate"], ["missing", "immediate"],
        ] as const)("fails closed before claim or provider when policy is %s in %s dispatch", async (failure, entry) => {
            const read = jest.fn().mockResolvedValue(JSON.stringify({ ...defaultMessageAutomationPolicy(), pastExpiryHours: 0 }));
            if (failure === "unavailable") read.mockRejectedValue(new Error("synthetic storage failure"));
            const realSettings = new SystemSettingService({ execute: read } as never, {} as never);
            const policy = settings();
            policy.getMessageAutomationPolicyConfig.mockImplementation(id => realSettings.getMessageAutomationPolicyConfig(id));
            const fx = createDispatchService(policy);
            if (failure === "missing") Object.assign(fx.service, { systemSettingService: undefined });
            const job = createJob({ scheduledFor: new Date("2026-11-02T12:00:00.001Z") });
            fx.jobRepository.findByIdInBranch.mockResolvedValue(job);
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            await expect(entry === "tick" ? fx.service.dispatchDueJobs()
                : fx.service.dispatchPendingJobNow(job.id, { expectedBranchId: branchId }))
                .rejects.toBeInstanceOf(ServiceUnavailableException);
            expect(fx.jobRepository.claimPendingWithRuleFence).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(job.status).toBe("pending");
            expect(job.attempts).toBe(0);
        });

        it("saving interval and expiry settings preserves old due/occurrence and sent-log history; repeat sends zero", async () => {
            const fx = createDispatchService(settings());
            const existing = createJob({ id: "old-due", scheduledFor: new Date("2026-11-03T12:05:00.000Z"),
                dedupeKey: "old-rule:client:1:CLIENT:2026-11-03T12:05:00.000Z" });
            const landed = createJob({ id: "landed", scheduledFor: new Date("2026-11-01T12:00:00.000Z"),
                dedupeKey: "landed-rule:client:1:CLIENT:2026-11-01T12:00:00.000Z" });
            const oldSnapshot = JSON.stringify(existing);
            const sentHistory = new Set(["landed"]);
            let stored: string | null = null;
            const realSettings = new SystemSettingService(
                { execute: jest.fn(async () => stored) } as never,
                { executeIfVersion: jest.fn(async (_key: string, value: string) => {
                    stored = value;
                    return { value };
                }) } as never,
                undefined, undefined, undefined, undefined, undefined,
                fx.messageAutomationBranchLockService as never,
            );
            fx.timingSettings.getMessageAutomationPolicyConfig.mockImplementation(id => realSettings.getMessageAutomationPolicyConfig(id));
            await realSettings.setMessageAutomationPolicyConfig(branchId, null, {
                ...defaultMessageAutomationPolicy(), pastSendIntervalMinutes: 3, pastExpiryHours: 48,
            });
            expect((await realSettings.getMessageAutomationPastTriggerConfig(branchId)).sendIntervalMinutes).toBe(3);
            expect(JSON.stringify(existing)).toBe(oldSnapshot);
            expect(existing.scheduledFor.toISOString()).toBe("2026-11-03T12:05:00.000Z");
            expect(existing.dedupeKey).toBe("old-rule:client:1:CLIENT:2026-11-03T12:05:00.000Z");
            expect(fx.jobRepository.update).not.toHaveBeenCalled();
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([landed]);
            fx.messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(sentHistory);
            await fx.service.dispatchDueJobs();
            fx.jobRepository.findByIdInBranch.mockResolvedValue(landed);
            await fx.service.dispatchPendingJobNow(landed.id, { expectedBranchId: branchId });
            expect(landed.id).toBe("landed");
            expect(landed.status).toBe("sent");
            expect(landed.dedupeKey).toBe("landed-rule:client:1:CLIENT:2026-11-01T12:00:00.000Z");
            expect([...sentHistory]).toEqual(["landed"]);
            expect(fx.jobRepository.claimPendingWithRuleFence).toHaveBeenCalledTimes(1);
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(JSON.stringify(existing)).toBe(oldSnapshot);
        });

        it("reconciles a sent log before expiry and never sends again", async () => {
            const fx = createDispatchService(settings());
            const job = createJob({ scheduledFor: new Date("2026-11-01T12:00:00.000Z") });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            fx.messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(new Set([job.id]));
            await fx.service.dispatchDueJobs();
            expect(job.status).toBe("sent");
            expect(job.attempts).toBe(0);
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });
    });

    describe("TIME-1 runtime timing", () => {
        const at21 = new Date("2026-07-09T12:00:00.000Z");
        const settings = (configuration = defaultMessageAutomationPolicy()) => ({
            getMessageSettingsPolicyEnabled: jest.fn().mockResolvedValue(true),
            getMessageAutomationPolicyConfig: jest.fn().mockResolvedValue({ configuration }),
        });
        beforeEach(() => jest.useFakeTimers().setSystemTime(at21));
        afterEach(() => jest.useRealTimers());

        it("uses seven minutes only for a new retry and preserves an existing 21:05 due", async () => {
            const policy = { ...defaultMessageAutomationPolicy(), triggerRetryIntervalMinutes: 7 };
            const fx = createDispatchService(settings(policy));
            const due = new Date("2026-07-09T12:05:00.000Z");
            const existing = createJob({ id: "existing", nextAttemptAt: due });
            const job = createJob({ id: "new-retry" });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            fx.deliveryService.sendJob.mockRejectedValue(new TriggerJobDeferredError("transient", "temporary"));
            await fx.service.dispatchDueJobs();
            expect(job.nextAttemptAt?.toISOString()).toBe("2026-07-09T12:07:00.000Z");
            expect(job.attempts).toBe(1);
            expect(existing.nextAttemptAt).toBe(due);
            expect(existing.nextAttemptAt?.toISOString()).toBe("2026-07-09T12:05:00.000Z");
            expect(fx.jobRepository.update).toHaveBeenCalledTimes(2);
            expect(fx.jobRepository.update).not.toHaveBeenCalledWith(existing);
        });

        it("uses 10:30 for omitted creates, preserves explicit times and existing 09:00 rules", async () => {
            const fx = createService(settings({ ...defaultMessageAutomationPolicy(), defaultRuleSendTime: "10:30" }));
            const existing = createRule();
            existing.sendTime = "09:00";
            fx.ruleRepository.create.mockImplementation(async (_branch, rule) => Object.assign(rule, { id: "new-rule" }));
            const params = {
                name: "new", isActive: false, eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS, offsetDays: 1,
                recipientType: MessageTriggerRecipientType.CLIENT, templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            };
            const omitted = await fx.service.createRule(branchId, params, {} as never);
            const explicit = await fx.service.createRule(branchId, { ...params, sendTime: "11:45" }, {} as never);
            expect(omitted.sendTime).toBe("10:30");
            expect(explicit.sendTime).toBe("11:45");
            expect(existing.sendTime).toBe("09:00");
            expect(fx.ruleRepository.update).not.toHaveBeenCalled();
        });

        it("createRule reads an omitted default send time through the caller's transaction", async () => {
            const transaction = {} as never;
            const policy = settings({ ...defaultMessageAutomationPolicy(), defaultRuleSendTime: "10:30" });
            const fx = createService(policy);
            fx.ruleRepository.create.mockImplementation(async (_branch, rule) => Object.assign(rule, { id: "new-rule" }));
            await fx.service.createRule(branchId, {
                name: "new", isActive: false, eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS, offsetDays: 1,
                recipientType: MessageTriggerRecipientType.CLIENT, templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            }, transaction);
            expect(policy.getMessageAutomationPolicyConfig).toHaveBeenCalledWith(branchId, transaction);
        });

        it.each([undefined, "11:45"])("creates caregiver groups without reentering an exhausted pool (sendTime=%s)", async (sendTime) => {
            const transaction = { message_trigger_rule: {} };
            let transactionHeld = false;
            const policy = settings({ ...defaultMessageAutomationPolicy(), defaultRuleSendTime: "10:30" });
            policy.getMessageAutomationPolicyConfig.mockImplementation(async (_branchId: string, tx?: unknown) => {
                // Other group writers hold the remaining connections while waiting on locks.
                if (transactionHeld && tx !== transaction) throw new Error("Synthetic connection pool exhausted");
                return { configuration: { ...defaultMessageAutomationPolicy(), defaultRuleSendTime: "10:30" } };
            });
            const fx = createService(policy);
            fx.prisma.$transaction.mockImplementation(async (work) => {
                transactionHeld = true;
                try { return await work(transaction); }
                finally { transactionHeld = false; }
            });
            const children: MessageTriggerRuleEntity[] = [];
            fx.ruleRepository.create.mockImplementation(async (_branchId, rule) => {
                Object.assign(rule, { id: `child-${children.length}` });
                children.push(rule);
                return rule;
            });
            Object.assign(fx.ruleRepository, {
                findGroupRules: jest.fn(async () => children),
                findGroups: jest.fn(async () => fx.durableGroups),
            });
            jest.spyOn(fx.service, "listRulesReadOnly").mockResolvedValue(children);

            const group = await fx.service.createRuleGroup(branchId, {
                name: "Caregiver group", isActive: false, eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS, offsetDays: 1, recipientMode: "BOTH_EMPLOYEES",
                recipientTemplates: {
                    [MessageTriggerRecipientType.PRIMARY_EMPLOYEE]: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE,
                    [MessageTriggerRecipientType.SECONDARY_EMPLOYEE]: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE,
                },
                ...(sendTime === undefined ? {} : { sendTime }),
            });

            expect(group.sendTime).toBe(sendTime ?? "10:30");
            expect(group.rules).toHaveLength(2);
            expect(group.rules.map((rule) => rule.sendTime)).toEqual([sendTime ?? "10:30", sendTime ?? "10:30"]);
            expect(fx.prisma.$transaction).toHaveBeenCalledTimes(1);
            expect(fx.templateAutomationLock.runExclusive).toHaveBeenCalledWith(expect.any(String), expect.any(Function), transaction);
            expect(fx.ruleRepository.createGroup).toHaveBeenCalledWith(branchId, "Caregiver group", "BOTH_EMPLOYEES", transaction);
            expect(fx.ruleRepository.create).toHaveBeenCalledTimes(2);
            for (const child of children) expect(fx.ruleRepository.create).toHaveBeenCalledWith(branchId, child, transaction);
            if (sendTime === undefined) {
                expect(policy.getMessageAutomationPolicyConfig).toHaveBeenCalledTimes(2);
                expect(policy.getMessageAutomationPolicyConfig).toHaveBeenCalledWith(branchId, transaction);
            } else {
                expect(policy.getMessageAutomationPolicyConfig).not.toHaveBeenCalled();
            }
        });

        it("keeps legacy 09:00 for a missing stored policy and applies no cadence to immediate sends", async () => {
            const fx = createService(settings());
            fx.ruleRepository.create.mockImplementation(async (_branch, rule) => Object.assign(rule, { id: "new-rule" }));
            const rule = await fx.service.createRule(branchId, {
                name: "legacy", isActive: false, eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS, offsetDays: 1,
                recipientType: MessageTriggerRecipientType.CLIENT, templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            }, {} as never);
            expect(rule.sendTime).toBe("09:00");
            const dispatch = createDispatchService(settings());
            const job = createJob();
            dispatch.jobRepository.findByIdInBranch.mockResolvedValue(job);
            await dispatch.service.dispatchPendingJobNow(job.id, { expectedBranchId: branchId });
            expect(dispatch.deliveryService.sendJob).toHaveBeenCalledTimes(1);
            expect(dispatch.jobRepository.consumeDispatchSlotsAndFindDueJobs).not.toHaveBeenCalled();
        });

        it("captures the claim deadline once, unaffected by a later policy edit", async () => {
            const configuration = { ...defaultMessageAutomationPolicy(), processingReclaimMinutes: 15 };
            const fx = createDispatchService(settings(configuration));
            const job = createJob();
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            fx.deliveryService.prepareJob.mockImplementation(async () => {
                configuration.processingReclaimMinutes = 60;
                return { serializedSnapshot: "synthetic-trigger-prepared", snapshot: { snapshotHash: "synthetic" } };
            });
            await fx.service.dispatchDueJobs();
            const deadline = new Date("2026-07-09T12:15:00.000Z");
            expect(fx.jobRepository.claimPendingWithRuleFence).toHaveBeenCalledWith(job.id, branchId, expect.any(Object), deadline);
            expect(job.processingDeadlineAt).toEqual(deadline);
        });

        it("passes approved branch activation and retry gates into the limited DB selection", async () => {
            const fx = createDispatchService(settings({ ...defaultMessageAutomationPolicy(), dispatchCheckIntervalMinutes: 7 }));
            fx.jobRepository.findDueDispatchBranchIds.mockResolvedValue(["disabled", branchId, "unapproved"]);
            fx.messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set(["disabled", branchId]));
            fx.messageAutomationActivationService.getTriggerDispatchEnabled.mockImplementation(async (id: string) => id !== "disabled");
            await fx.service.dispatchDueJobs();
            expect(fx.jobRepository.consumeDispatchSlotsAndFindDueJobs).toHaveBeenCalledWith([
                { branchId: "disabled", automaticEnabled: false, retryEnabled: true, intervalMinutes: 7, pastExpiryHours: 24 },
                { branchId, automaticEnabled: true, retryEnabled: true, intervalMinutes: 7, pastExpiryHours: 24 },
            ], at21, 100, []);
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it.each([false, true])("rechecks a due record link under the denied branch lock (live approved=%s)", async approved => {
            const fx = createDispatchService(settings());
            const approvedBranch = "approved-branch";
            const job = createJob({ ruleId: SERVICE_RECORD_LINK_RULE_ID, templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE, employeeScheduleId: 10, scheduledFor: at21 });
            fx.jobRepository.findDueDispatchBranchIds.mockResolvedValue([branchId, approvedBranch]);
            fx.messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([approvedBranch]));
            const persistedJobs = {
                findFirst: jest.fn().mockResolvedValue({ id: job.id, canceledByUser: false, employeeScheduleId: 10, clientId: job.clientId }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            };
            const transaction = Object.assign(fx.transaction, { message_trigger_job: { ...fx.transaction.message_trigger_job, ...persistedJobs } });
            transaction.$queryRaw.mockResolvedValue([{ approved }]);
            const repository = new SbMessageTriggerJobRepository(fx.prisma as never);
            const findDue = jest.fn().mockResolvedValue([job]);
            const fence = jest.fn(repository.fenceServiceRecordLinkAttempt.bind(repository));
            Object.assign(fx.jobRepository, { findDueRecordLinkJobsForSenderCheck: findDue, fenceServiceRecordLinkAttempt: fence });

            await fx.service.dispatchDueJobs();

            expect(findDue).toHaveBeenCalledWith([branchId], at21);
            expect(fx.messageAutomationBranchLockService.runExclusive).toHaveBeenCalledWith(branchId, expect.any(Function));
            expect(fence).toHaveBeenCalledTimes(1);
            expect(fence).toHaveBeenCalledWith(transaction, job, at21, "pending", true);
            expect(transaction.$queryRaw).toHaveBeenCalledTimes(1);
            expect(transaction.employee_schedule.findFirst).not.toHaveBeenCalled();
            if (approved) {
                expect(persistedJobs.updateMany).not.toHaveBeenCalled();
            } else {
                expect(persistedJobs.updateMany).toHaveBeenCalledTimes(1);
                expect(persistedJobs.updateMany).toHaveBeenCalledWith({
                    where: expect.objectContaining({ id: job.id, branchId, status: "pending", scheduledFor: { lte: at21 } }),
                    data: { status: "canceled", cancelReason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON, canceledAt: at21,
                        claimToken: null, processingDeadlineAt: null, nextAttemptAt: null },
                });
            }
            expect(fx.jobRepository.consumeDispatchSlotsAndFindDueJobs).toHaveBeenCalledWith([
                expect.objectContaining({ branchId: approvedBranch }),
            ], at21, 100, []);
            expect(fx.jobRepository.claimPendingWithRuleFence).not.toHaveBeenCalled();
            expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendPreparedJob).not.toHaveBeenCalled();
        });

        it("fails closed on corrupt policy reads before cadence consumption or provider calls", async () => {
            const config = settings();
            config.getMessageAutomationPolicyConfig.mockRejectedValue(new ServiceUnavailableException("corrupt policy"));
            const fx = createDispatchService(config);
            await expect(fx.service.dispatchDueJobs()).rejects.toThrow(ServiceUnavailableException);
            expect(fx.jobRepository.consumeDispatchSlotsAndFindDueJobs).not.toHaveBeenCalled();
            expect(fx.jobRepository.claimPendingWithRuleFence).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it("fails closed when the timing policy dependency is absent", async () => {
            const fx = createDispatchService();
            Object.assign(fx.service, { systemSettingService: undefined });
            await expect(fx.service.dispatchDueJobs()).rejects.toThrow(ServiceUnavailableException);
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it("refuses an old owner at the provider fence after reclaim clears its token", async () => {
            const fx = createDispatchService(settings());
            const job = createJob();
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            fx.transaction.$queryRaw.mockResolvedValue([{ status: "pending", claim_token: null }]);
            await fx.service.dispatchDueJobs();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(fx.jobRepository.update).not.toHaveBeenCalled();
        });
    });

    it("cancels orphaned pending jobs before returning the upcoming list", async () => {
        const { service, jobRepository } = createService();

        await service.listUpcomingJobs(branchId);

        expect(jobRepository.cancelOrphanedPending).toHaveBeenCalledWith(
            "Related client or schedule deleted",
            branchId,
        );
        expect(jobRepository.findUpcomingPendingByBranch).toHaveBeenCalledWith(branchId, 200);
    });

    it("rebuilds stale rule generations before loading due jobs in the same scheduler tick", async () => {
        const { service, jobRepository } = createDispatchService();
        const internals = service as unknown as ServiceInternals;
        const rebuildSpy = jest.spyOn(internals, "processStaleRuleRebuilds").mockResolvedValue(undefined);

        await service.dispatchDueJobs();

        expect(rebuildSpy).toHaveBeenCalledTimes(1);
        expect(jobRepository.consumeDispatchSlotsAndFindDueJobs).toHaveBeenCalledTimes(1);
        expect(rebuildSpy.mock.invocationCallOrder[0]!).toBeLessThan(
            jobRepository.consumeDispatchSlotsAndFindDueJobs.mock.invocationCallOrder[0]!,
        );
    });

    it("omits private automation authority from upcoming jobs without changing stored payload", async () => {
        const { service, jobRepository, ruleRepository } = createService();
        const job = createJob({ id: "job-private-authority", status: "pending" });
        // Projection must omit malformed carriers too; parsing is a delivery boundary.
        job.payload.agentAutomationSeal = { private: "synthetic-authority" } as never;
        const stored = structuredClone(job.payload);
        jobRepository.findUpcomingPendingByBranch.mockResolvedValue([job]);
        ruleRepository.findAll.mockResolvedValue([createRule({ id: job.ruleId })]);
        const result = await service.listUpcomingJobs(branchId);
        expect(result).toHaveLength(1);
        expect(result[0]!.payload).not.toHaveProperty("agentAutomationSeal");
        expect(result[0]!.payload.recipientName).toBe(job.payload.recipientName);
        expect(job.payload).toEqual(stored);
    });

    it("includes manual scheduled SMS logs in the upcoming list", async () => {
        const { service, prisma } = createService();
        prisma.message_log.findMany.mockResolvedValue([{
            id: 91,
            branchId,
            provider: "aligo_sms",
            templateKey: "안내",
            receiver: "01012345678",
            clientId: 7,
            recipientName: "김고객",
            recipientPhone: "01012345678",
            messageBody: "예약 안내",
            variables: {
                triggerType: "scheduled",
                scheduledDate: "20260720",
                scheduledTime: "1530",
                title: "예약 안내",
            },
            status: "pending",
            createdAt: new Date("2026-07-16T00:00:00.000Z"),
            updatedAt: new Date("2026-07-16T00:00:00.000Z"),
        }]);

        const result = await service.listUpcomingJobs(branchId);

        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({
            id: "log:91",
            ruleName: "예약 안내",
            status: "pending",
            recipientPhone: "01012345678",
        });
        expect(result[0]?.scheduledFor.toISOString()).toBe("2026-07-20T06:30:00.000Z");
    });

    it("exposes canceled and failed jobs in history when no message log exists", async () => {
        const { service, jobRepository, ruleRepository } = createService();
        const canceledJob = createJob({
            id: "job-canceled",
            status: "canceled",
            cancelReason: "메시지 발송 승인 필요",
            canceledAt: new Date("2026-07-16T01:00:00.000Z"),
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        const failedJob = createJob({
            id: "job-failed",
            status: "failed",
            cancelReason: "provider timeout",
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        jobRepository.findTerminalByBranch.mockResolvedValue([canceledJob, failedJob]);
        ruleRepository.findAll.mockResolvedValue([
            createRule({ id: "rule-1", name: "서비스 안내 자동 발송" }),
        ]);

        const result = await service.listHistory(branchId);

        expect(result.map((record) => record.id)).toEqual([
            "job:job-canceled",
            "job:job-failed",
        ]);
        expect(result).toEqual(expect.arrayContaining([
            expect.objectContaining({
                triggerJobId: "job-canceled",
                status: "canceled",
                errorMessage: "메시지 발송 승인 필요",
            }),
            expect.objectContaining({
                triggerJobId: "job-failed",
                status: "failed",
                errorMessage: "provider timeout",
            }),
        ]));
    });

    it("returns needs_setup and its actionable reason through all three history mappers", async () => {
        const { service, jobRepository, prisma, ruleRepository } = createService();
        const job = createJob({ status: "needs_setup", cancelReason: "필수 정보 누락 (name)" });
        ruleRepository.findAll.mockResolvedValue([]);
        jobRepository.findTerminalByBranch.mockResolvedValue([job]);
        jobRepository.findHistoryPageByBranch.mockResolvedValue([job]);
        jobRepository.findClientHistoryPageByBranch.mockResolvedValue([job]);
        prisma.client.findFirst.mockResolvedValue({ id: 1, phone: "010-1234-5678" });
        const rows = [
            ...(await service.listHistory(branchId)),
            ...(await service.listHistoryPage(branchId)).items,
            ...(await service.listClientHistoryPage(branchId, 1)).items,
        ];
        expect(rows).toHaveLength(3);
        for (const row of rows) {
            expect(row.status).toBe("needs_setup");
            expect(row.errorMessage).toBe("필수 정보 누락 (name)");
        }
    });

    it("rebuilds jobs for a newer client with the same phone as a canceled orphan", async () => {
        const { service, prisma, jobRepository } = createService();
        const orphanedJob = createJob({
            id: "orphaned-job",
            status: "canceled",
            clientId: null,
            canceledAt: new Date("2026-07-12T00:00:00.000Z"),
            cancelReason: "Related client or schedule deleted",
            recipientPhone: "010-1234-5678",
            createdAt: new Date("2026-07-01T00:00:00.000Z"),
        });
        jobRepository.findRecoverableOrphanedClientJobs.mockResolvedValue([orphanedJob]);
        prisma.client.findMany.mockResolvedValue([
            {
                id: 42,
                phone: "01012345678",
                createdAt: new Date("2026-07-12T01:00:00.000Z"),
                suppressGreetingSms: false,
            },
        ]);
        jest.spyOn(service, "syncClientRulesForClient").mockResolvedValue(undefined);

        await service.listUpcomingJobs(branchId);

        expect(service.syncClientRulesForClient).toHaveBeenCalledWith(branchId, 42, true, false);
        expect(jobRepository.markOrphanedJobsReconciled).toHaveBeenCalledWith(
            ["orphaned-job"],
            42,
        );
    });

    it("reconciles a replacement client without creating greeting jobs when SMS greeting is suppressed", async () => {
        const { service, prisma, jobRepository } = createService();
        const orphanedJob = createJob({
            id: "orphaned-suppressed-greeting",
            clientId: null,
            recipientPhone: "010-1234-5678",
            createdAt: new Date("2026-07-01T00:00:00.000Z"),
        });
        jobRepository.findRecoverableOrphanedClientJobs.mockResolvedValue([orphanedJob]);
        prisma.client.findMany.mockResolvedValue([{
            id: 42,
            phone: "01012345678",
            createdAt: new Date("2026-07-12T01:00:00.000Z"),
            suppressGreetingSms: true,
        }]);
        jest.spyOn(service, "syncClientRulesForClient").mockResolvedValue(undefined);

        await service.listUpcomingJobs(branchId);

        expect(service.syncClientRulesForClient).toHaveBeenCalledWith(branchId, 42, true, true);
    });

    it("does not reuse an orphan for a client that predates the old job", async () => {
        const { service, prisma, jobRepository } = createService();
        const orphanedJob = createJob({
            id: "orphaned-job",
            status: "canceled",
            clientId: null,
            canceledAt: new Date("2026-07-12T00:00:00.000Z"),
            cancelReason: "Related client or schedule deleted",
            recipientPhone: "010-1234-5678",
            createdAt: new Date("2026-07-10T00:00:00.000Z"),
        });
        jobRepository.findRecoverableOrphanedClientJobs.mockResolvedValue([orphanedJob]);
        prisma.client.findMany.mockResolvedValue([
            {
                id: 7,
                phone: "010-1234-5678",
                createdAt: new Date("2026-07-01T00:00:00.000Z"),
            },
        ]);
        jest.spyOn(service, "syncClientRulesForClient").mockResolvedValue(undefined);

        await service.listUpcomingJobs(branchId);

        expect(service.syncClientRulesForClient).not.toHaveBeenCalled();
        expect(jobRepository.markOrphanedJobsReconciled).not.toHaveBeenCalled();
    });

    it("cancels orphaned pending jobs before dispatching due jobs", async () => {
        const { service, jobRepository } = createDispatchService();

        await service.dispatchDueJobs();

        expect(jobRepository.cancelOrphanedPending).toHaveBeenCalledWith(
            "Related client or schedule deleted",
        );
    });

    it("ensures the default service information trigger on rule listing", async () => {
        const { service, internals, ruleRepository } = createService();
        const existingGreeting = createRule({
            id: "rule-existing-greeting",
            name: "신규 고객 인사 메시지",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        const createdServiceInfo = createRule({
            id: "rule-service-info",
            name: "서비스 시작 7일 전 서비스 안내",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        // CLIENT_GREETING already exists; only SERVICE_INFO will be created
        ruleRepository.findAll.mockResolvedValue([existingGreeting]);
        ruleRepository.create.mockResolvedValue(createdServiceInfo);

        const rules = await service.listRules(branchId);

        expect(ruleRepository.create).toHaveBeenCalledWith(
            branchId,
            expect.objectContaining({
                name: "서비스 시작 7일 전 서비스 안내",
                isActive: true,
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
                offsetDays: 7,
                recipientType: MessageTriggerRecipientType.CLIENT,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            }),
            expect.any(Object),
        );
        expect(internals.rebuildJobsForRule).toHaveBeenCalledWith(branchId, createdServiceInfo, false);
        expect(rules).toContainEqual(createdServiceInfo);
        expect(rules).toContainEqual(existingGreeting);
    });

    it("ensures the default CLIENT_GREETING trigger on rule listing", async () => {
        const { service, ruleRepository } = createService();
        const existingServiceInfo = createRule({
            id: "rule-existing-service-info",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        const createdGreeting = createRule({
            id: "rule-greeting",
            name: "신규 고객 인사 메시지",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        // SERVICE_INFO already exists; only CLIENT_GREETING will be created
        ruleRepository.findAll.mockResolvedValue([existingServiceInfo]);
        ruleRepository.create.mockResolvedValue(createdGreeting);

        const rules = await service.listRules(branchId);

        expect(ruleRepository.create).toHaveBeenCalledWith(
            branchId,
            expect.objectContaining({
                name: "신규 고객 인사 메시지",
                isActive: true,
                eventType: MessageTriggerEventType.CLIENT_CREATED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE,
                offsetDays: 0,
                recipientType: MessageTriggerRecipientType.CLIENT,
                templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
            }),
            expect.any(Object),
        );
        expect(rules).toContainEqual(createdGreeting);
        expect(rules).toContainEqual(existingServiceInfo);
    });

    it("does not duplicate existing default triggers when both already exist", async () => {
        const { service, internals, ruleRepository } = createService();
        const existingServiceInfo = createRule({
            id: "rule-existing-service-info",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        const existingGreeting = createRule({
            id: "rule-existing-greeting",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        ruleRepository.findAll.mockResolvedValue([existingServiceInfo, existingGreeting]);

        const rules = await service.listRules(branchId);

        expect(ruleRepository.create).not.toHaveBeenCalled();
        expect(internals.rebuildJobsForRule).not.toHaveBeenCalled();
        expect(rules).toEqual([existingServiceInfo, existingGreeting]);
    });

    it("does not provision default rules for an unapproved branch", async () => {
        const { service, internals, ruleRepository, messageSenderApprovalService } = createService();
        const existingRule = createRule({
            id: "rule-existing",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 3,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        ruleRepository.findAll.mockResolvedValue([existingRule]);
        messageSenderApprovalService.isApproved.mockResolvedValue(false);

        const rules = await service.listRules(branchId);

        expect(messageSenderApprovalService.isApproved).toHaveBeenCalledWith(branchId);
        expect(ruleRepository.create).not.toHaveBeenCalled();
        expect(internals.rebuildJobsForRule).not.toHaveBeenCalled();
        expect(rules).toEqual([existingRule]);
    });

    describe("branch-activation overlay on listRules", () => {
        it("marks a global rule isLockedByGlobal when it is disabled and no branch override exists", async () => {
            const { service, ruleRepository, overrideRepository, messageSenderApprovalService } = createService();
            const globalRule = createRule({ id: "rule-global", isActive: false });
            globalRule.branchId = null;
            ruleRepository.findAll.mockResolvedValue([globalRule]);
            // Skip default-trigger provisioning so this test stays focused on the overlay.
            messageSenderApprovalService.isApproved.mockResolvedValue(false);

            const rules = await service.listRules(branchId);

            expect(overrideRepository.findAllByBranch).toHaveBeenCalledWith(branchId);
            expect(rules).toHaveLength(1);
            expect(rules[0]?.isLockedByGlobal).toBe(true);
            expect(rules[0]?.isActive).toBe(false);
        });

        it("keeps isLockedByGlobal true and effective isActive false even when the branch opted back in — a global kill switch cannot be overridden by an opt-out-only override", async () => {
            const { service, ruleRepository, overrideRepository, messageSenderApprovalService } = createService();
            const globalRule = createRule({ id: "rule-global", isActive: false });
            globalRule.branchId = null;
            ruleRepository.findAll.mockResolvedValue([globalRule]);
            messageSenderApprovalService.isApproved.mockResolvedValue(false);
            overrideRepository.findAllByBranch.mockResolvedValue([
                { branchId, ruleId: "rule-global", isActive: true },
            ]);

            const rules = await service.listRules(branchId);

            expect(rules[0]?.isLockedByGlobal).toBe(true);
            expect(rules[0]?.isActive).toBe(false);
        });

        it("reports effective isActive false for a branch that opted out of an active global rule, without locking it", async () => {
            const { service, ruleRepository, overrideRepository, messageSenderApprovalService } = createService();
            const globalRule = createRule({ id: "rule-global", isActive: true });
            globalRule.branchId = null;
            ruleRepository.findAll.mockResolvedValue([globalRule]);
            messageSenderApprovalService.isApproved.mockResolvedValue(false);
            overrideRepository.findAllByBranch.mockResolvedValue([
                { branchId, ruleId: "rule-global", isActive: false },
            ]);

            const rules = await service.listRules(branchId);

            expect(rules[0]?.isLockedByGlobal).toBe(false);
            expect(rules[0]?.isActive).toBe(false);
        });
    });

    describe("updateRuleBranchActivation", () => {
        it("rejects re-enabling a branch (409) when the global rule itself is disabled", async () => {
            const { service, prisma } = createService();
            prisma.message_trigger_rule.findUnique.mockResolvedValue({
                id: "rule-global",
                branchId: null,
                isActive: false,
            });

            await expect(service.updateRuleBranchActivation(branchId, "rule-global", true))
                .rejects.toBeInstanceOf(ConflictException);
        });

        it("rejects (404) a branch-owned rule id — branch-activation only applies to global rules", async () => {
            const { service, prisma } = createService();
            prisma.message_trigger_rule.findUnique.mockResolvedValue({
                id: "rule-1",
                branchId: "branch-1",
                isActive: true,
            });

            await expect(service.updateRuleBranchActivation(branchId, "rule-1", false))
                .rejects.toBeInstanceOf(NotFoundException);
        });

        it("rejects (404) when the rule id does not exist at all", async () => {
            const { service, prisma } = createService();
            prisma.message_trigger_rule.findUnique.mockResolvedValue(null);

            await expect(service.updateRuleBranchActivation(branchId, "missing-rule", false))
                .rejects.toBeInstanceOf(NotFoundException);
        });

        it("opting out upserts the override and cancels the branch's jobs with the disabled reason", async () => {
            const { service, prisma, ruleRepository, overrideRepository, messageSenderApprovalService } =
                createService();
            prisma.message_trigger_rule.findUnique.mockResolvedValue({
                id: "rule-global",
                branchId: null,
                isActive: true,
            });
            const globalRule = createRule({ id: "rule-global", isActive: true });
            globalRule.branchId = null;
            ruleRepository.findAll.mockResolvedValue([globalRule]);
            messageSenderApprovalService.isApproved.mockResolvedValue(false);

            await service.updateRuleBranchActivation(branchId, "rule-global", false);

            expect(overrideRepository.upsert).toHaveBeenCalledWith(branchId, "rule-global", false);
            expect(overrideRepository.cancelJobsForBranchRule).toHaveBeenCalledWith(
                branchId,
                "rule-global",
                SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON,
                SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON,
            );
        });

        it("opting back in upserts the override without canceling any jobs", async () => {
            const { service, prisma, ruleRepository, overrideRepository, messageSenderApprovalService } =
                createService();
            prisma.message_trigger_rule.findUnique.mockResolvedValue({
                id: "rule-global",
                branchId: null,
                isActive: true,
            });
            const globalRule = createRule({ id: "rule-global", isActive: true });
            globalRule.branchId = null;
            ruleRepository.findAll.mockResolvedValue([globalRule]);
            messageSenderApprovalService.isApproved.mockResolvedValue(false);

            await service.updateRuleBranchActivation(branchId, "rule-global", true);

            expect(overrideRepository.upsert).toHaveBeenCalledWith(branchId, "rule-global", true);
            expect(overrideRepository.cancelJobsForBranchRule).not.toHaveBeenCalled();
        });
    });

    it("rejects an explicit automatic activation while the branch parent is disabled before writing the rule", async () => {
        const {
            prisma,
            ruleRepository,
            jobRepository,
            messageSenderApprovalService,
            systemTemplateService,
            overrideRepository,
            templateAutomationLock,
            messageLogRepository,
        } = createService();
        const parentDisabled = new ConflictException({
            code: "MESSAGE_AUTOMATION_PARENT_DISABLED",
            message: "Message automation parent is disabled",
        });
        const activationService = {
            getTriggerDispatchEnabled: jest.fn().mockResolvedValue(true),
            assertTriggerDispatchEnabled: jest.fn().mockRejectedValue(parentDisabled),
        };
        const branchLock = {
            runExclusive: jest.fn(async (
                _branchId: string,
                work: (transaction: unknown) => Promise<unknown>,
            ) => work({})),
        };
        const service = new MessageTriggerService(
            prisma as never,
            {} as never,
            messageSenderApprovalService as never,
            ruleRepository as never,
            jobRepository as never,
            messageLogRepository as never,
            systemTemplateService as never,
            templateAutomationLock as never,
            undefined,
            overrideRepository as never,
            activationService as never,
            branchLock as never,
        undefined, createLegacyAutomationDeliveryGate(prisma as never, branchLock as never));
        jest.spyOn(service as unknown as ServiceInternals, "hasTriggerSchema").mockResolvedValue(true);
        ruleRepository.findById.mockResolvedValue(createRule({ id: "rule-parent-off", isActive: false }));

        await expect(service.updateRule("branch-1", "rule-parent-off", { isActive: true }))
            .rejects.toMatchObject({ response: { code: "MESSAGE_AUTOMATION_PARENT_DISABLED" } });

        expect(activationService.assertTriggerDispatchEnabled).toHaveBeenCalled();
        expect(ruleRepository.update).not.toHaveBeenCalled();
        expect(jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    it.each([undefined, "16:09"])("uses the locked rule time unless a new time is requested (%s)", async (sendTime) => {
        const { service, ruleRepository } = createService();
        const staleRule = createRule({ id: "rule-send-time-lock", isActive: false });
        staleRule.sendTime = "10:00";
        const rule = createRule({ id: "rule-send-time-lock", isActive: false });
        rule.sendTime = "14:37";
        ruleRepository.findById.mockResolvedValueOnce(staleRule).mockResolvedValue(rule);
        ruleRepository.update.mockImplementation(async (
            _branchId: string,
            persisted: MessageTriggerRuleEntity,
        ) => persisted);

        await service.updateRule(branchId, rule.id, { name: "Changed under lock", sendTime });

        expect(ruleRepository.update).toHaveBeenCalledWith(
            branchId,
            expect.objectContaining({ id: rule.id, sendTime: sendTime ?? "14:37", isActive: false }),
            expect.any(Object),
        );
    });

    it("clamps a metadata-only update to the locked inactive row after a concurrent parent-off fence", async () => {
        const { service, ruleRepository } = createService();
        const staleActiveRule = createRule({
            id: "rule-metadata-race",
            isActive: true,
            jobsStale: false,
        });
        const lockedInactiveRule = createRule({
            id: staleActiveRule.id,
            isActive: false,
            jobsStale: false,
        });
        ruleRepository.findById
            .mockResolvedValueOnce(staleActiveRule)
            .mockResolvedValueOnce(lockedInactiveRule)
            .mockResolvedValueOnce(lockedInactiveRule);
        ruleRepository.update.mockImplementation(async (
            _branchId: string,
            persisted: MessageTriggerRuleEntity,
        ) => persisted);

        await service.updateRule(branchId, staleActiveRule.id, { name: "메타데이터만 수정" });

        expect(ruleRepository.update).toHaveBeenCalledWith(
            branchId,
            expect.objectContaining({
                id: staleActiveRule.id,
                name: "메타데이터만 수정",
                isActive: false,
            }),
            expect.any(Object),
        );
    });

    it("validates the candidate read after the branch lock when its template changes", async () => {
        const {
            service,
            ruleRepository,
            systemTemplateService,
            templateAutomationLock,
            messageAutomationActivationService,
            messageAutomationBranchLockService,
        } = createService();
        const lockedCandidate = createRule({
            id: "rule-template-race",
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            recipientType: MessageTriggerRecipientType.CLIENT,
        });
        let lockHeld = false;
        messageAutomationBranchLockService.runExclusive.mockImplementationOnce(async (
            _branchId: string,
            work: (transaction: unknown) => Promise<unknown>,
        ) => {
            lockHeld = true;
            return work({});
        });
        ruleRepository.findAll.mockImplementation(async () => {
            expect(lockHeld).toBe(true);
            return [lockedCandidate];
        });
        messageAutomationActivationService.activateRuleWithParent.mockResolvedValue(lockedCandidate);

        await expect(service.activateRuleWithParent(branchId, lockedCandidate.id)).resolves.toBe(lockedCandidate);

        expect(templateAutomationLock.runExclusive).toHaveBeenCalledWith(
            SystemTemplateKey.GREETING,
            expect.any(Function),
            expect.any(Object),
        );
        expect(systemTemplateService.getByKeyForBranch).toHaveBeenCalledWith(branchId, SystemTemplateKey.GREETING);
        expect(messageAutomationActivationService.activateRuleWithParent).toHaveBeenCalledWith(
            branchId,
            lockedCandidate.id,
            undefined,
            expect.any(Object),
        );
    });

    it("createRule synchronously reconciles the new rule generation before returning", async () => {
        const {
            service,
            internals,
            ruleRepository,
            jobRepository,
            templateAutomationLock,
        } = createService();
        const createdRule = createRule({
            id: "rule-created",
            name: "신규 고객 인사",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        const staleRule = createRule({
            id: createdRule.id,
            name: createdRule.name,
            eventType: createdRule.eventType,
            offsetType: createdRule.offsetType,
            offsetDays: createdRule.offsetDays,
            templateKey: createdRule.templateKey,
            jobsStale: true,
            updatedAt: new Date("2026-06-01T00:00:01.000Z"),
        });
        const reconciledRule = createRule({
            id: createdRule.id,
            name: createdRule.name,
            eventType: createdRule.eventType,
            offsetType: createdRule.offsetType,
            offsetDays: createdRule.offsetDays,
            templateKey: createdRule.templateKey,
            jobsStale: false,
            updatedAt: staleRule.updatedAt,
        });
        ruleRepository.create.mockResolvedValue(createdRule);
        ruleRepository.findById
            .mockResolvedValueOnce(staleRule)
            .mockResolvedValueOnce(reconciledRule);

        const result = await service.createRule(branchId, {
            name: "신규 고객 인사",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.CLIENT,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });

        expect(result).toBe(reconciledRule);
        expect(templateAutomationLock.runExclusive).toHaveBeenCalledWith(
            SystemTemplateKey.GREETING,
            expect.any(Function),
            expect.any(Object),
        );
        expect(ruleRepository.markJobsStale).toHaveBeenCalledWith(
            branchId,
            createdRule.id,
            expect.any(Object),
        );
        expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
            branchId,
            staleRule.id,
            staleRule.updatedAt,
            true,
            "규칙 재생성",
            expect.any(Object),
            expect.any(Object),
        );
        expect(internals.rebuildJobsForRule).toHaveBeenCalledWith(
            branchId,
            staleRule,
            false,
            expect.any(Object),
        );
        expect(ruleRepository.clearJobsStaleIfUnchanged).toHaveBeenCalledWith(
            staleRule.id,
            staleRule.updatedAt,
            expect.any(Object),
        );
    });

    it.each(["initial", "final"] as const)(
        "returns the one persisted rule when the %s post-write reconciliation read fails",
        async (failedRead) => {
            const { service, ruleRepository } = createService();
            const createdRule = createRule({
                id: `rule-read-failure-${failedRead}`,
                name: "중복 방지 규칙",
                eventType: MessageTriggerEventType.CLIENT_CREATED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE,
                offsetDays: 0,
                templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
            });
            const staleRule = createRule({
                id: createdRule.id,
                name: createdRule.name,
                eventType: createdRule.eventType,
                offsetType: createdRule.offsetType,
                offsetDays: createdRule.offsetDays,
                templateKey: createdRule.templateKey,
                jobsStale: true,
                updatedAt: new Date("2026-06-01T00:00:01.000Z"),
            });
            ruleRepository.create.mockResolvedValue(createdRule);
            if (failedRead === "initial") {
                ruleRepository.findById.mockRejectedValueOnce(new Error("temporary read failure"));
            } else {
                ruleRepository.findById
                    .mockResolvedValueOnce(staleRule)
                    .mockRejectedValueOnce(new Error("temporary read failure"));
            }

            await expect(service.createRule(branchId, {
                name: createdRule.name,
                eventType: createdRule.eventType,
                offsetType: createdRule.offsetType,
                recipientType: createdRule.recipientType,
                templateKey: createdRule.templateKey,
            })).resolves.toBe(createdRule);

            expect(ruleRepository.create).toHaveBeenCalledTimes(1);
            expect(ruleRepository.markJobsStale).toHaveBeenCalledTimes(1);
        },
    );

    it("rolls back the inserted rule when its stale marker fails so a retry cannot duplicate it", async () => {
        const { service, prisma, ruleRepository } = createService();
        const durableRules: MessageTriggerRuleEntity[] = [];
        const durableGroups: unknown[] = [];
        ruleRepository.createGroup.mockImplementation(async (groupBranchId, name, recipientMode) => {
            const group = { id: `group-${durableGroups.length}`, branchId: groupBranchId, name, recipientMode };
            durableGroups.push(group);
            return group;
        });
        let failStaleMarker = true;
        prisma.$transaction.mockImplementation(async (
            operation: (transaction: { id: string }) => Promise<MessageTriggerRuleEntity>,
        ) => {
            const snapshot = [...durableRules];
            const groupSnapshot = [...durableGroups];
            try {
                return await operation({ id: `tx-${prisma.$transaction.mock.calls.length}` });
            } catch (error) {
                durableRules.splice(0, durableRules.length, ...snapshot);
                durableGroups.splice(0, durableGroups.length, ...groupSnapshot);
                throw error;
            }
        });
        ruleRepository.create.mockImplementation(async (
            _branchId: string,
            candidate: MessageTriggerRuleEntity,
        ) => {
            const persisted = createRule({
                id: "rule-atomic-create",
                name: candidate.name,
                eventType: candidate.eventType,
                offsetType: candidate.offsetType,
                offsetDays: candidate.offsetDays,
                recipientType: candidate.recipientType,
                templateKey: candidate.templateKey,
            });
            durableRules.push(persisted);
            return persisted;
        });
        ruleRepository.markJobsStale.mockImplementation(async () => {
            if (failStaleMarker) {
                failStaleMarker = false;
                throw new Error("temporary stale-marker failure");
            }
        });
        const input = {
            name: "원자 생성 규칙",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.CLIENT,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        };

        await expect(service.createRule(branchId, input)).rejects.toThrow(
            "temporary stale-marker failure",
        );
        expect(durableRules).toHaveLength(0);

        await expect(service.createRule(branchId, input)).resolves.toEqual(
            expect.objectContaining({ id: "rule-atomic-create" }),
        );
        expect(durableRules).toHaveLength(1);
        expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    });

    it("rejects a fake template without an SMS provider when creating a rule", async () => {
        const { service, ruleRepository } = createService();
        const fakeTemplateKey = "FAKE_SMS_DISABLED" as MessageTriggerTemplateKey;
        const catalog = MESSAGE_TRIGGER_TEMPLATE_CATALOG as Record<string, unknown>;
        catalog[fakeTemplateKey] = {
            key: fakeTemplateKey,
            name: "가짜 템플릿",
            description: "SMS provider 가드 테스트",
            allowedEventTypes: [MessageTriggerEventType.CLIENT_CREATED],
            allowedRecipientTypes: [MessageTriggerRecipientType.CLIENT],
            requiredVariables: [],
            providers: {},
        };

        try {
            await expect(service.createRule(branchId, {
                name: "가짜 규칙",
                eventType: MessageTriggerEventType.CLIENT_CREATED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE,
                recipientType: MessageTriggerRecipientType.CLIENT,
                templateKey: fakeTemplateKey,
            })).rejects.toThrow("SMS 발송 채널이 없는 템플릿입니다.");
            expect(ruleRepository.create).not.toHaveBeenCalled();
        } finally {
            delete catalog[fakeTemplateKey];
        }
    });

    it.each([
        MessageTriggerTemplateKey.CLIENT_WELCOME,
        MessageTriggerTemplateKey.SERVICE_START_REMINDER,
        MessageTriggerTemplateKey.SERVICE_END_REMINDER,
        MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
    ])("does not expose or accept non-configurable template %s in the generic rule builder", async (templateKey) => {
        const { service, ruleRepository } = createService();

        const listedTemplateKeys = service.listTemplates({}).map((template) => template.key);

        expect(listedTemplateKeys).not.toContain(templateKey);
        await expect(service.createRule(branchId, {
            name: "숨은 템플릿 일반 규칙",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.CLIENT,
            templateKey,
        })).rejects.toThrow(
            templateKey === MessageTriggerTemplateKey.SERVICE_RECORD_LINK
                ? "일반 자동 전송 규칙에서 사용할 수 없는 템플릿입니다."
                : "SMS 발송 채널이 없는 템플릿입니다.",
        );
        expect(ruleRepository.create).not.toHaveBeenCalled();
    });

    it("rejects an active rule before persistence when its required custom variable has no automatic source", async () => {
        const { service, ruleRepository, systemTemplateService } = createService();
        systemTemplateService.getByKeyForBranch.mockResolvedValue({
            id: "template-service-info",
            templateKey: "SERVICE_INFO",
            customVariables: [
                { key: "reservationCode", label: "예약 코드", required: true },
            ],
        });

        await expect(service.createRule(branchId, {
            name: "지원되지 않는 사용자 변수 규칙",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.SAME_DAY,
            recipientType: MessageTriggerRecipientType.CLIENT,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        })).rejects.toMatchObject({
            response: expect.objectContaining({
                unsupportedVariables: ["reservationCode"],
            }),
        });

        expect(ruleRepository.create).not.toHaveBeenCalled();
        expect(ruleRepository.markJobsStale).not.toHaveBeenCalled();
    });

    it("rejects list-toggle activation when a required custom variable has no automatic source", async () => {
        const { service, ruleRepository, systemTemplateService } = createService();
        const inactiveRule = createRule({
            id: "rule-inactive-unsupported-variable",
            isActive: false,
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.SAME_DAY,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        ruleRepository.findById.mockResolvedValue(inactiveRule);
        systemTemplateService.getByKeyForBranch.mockResolvedValue({
            id: "template-service-info",
            templateKey: "SERVICE_INFO",
            customVariables: [
                { key: "reservationCode", label: "예약 코드", required: true },
            ],
        });

        await expect(service.updateRule(branchId, inactiveRule.id, {
            isActive: true,
        })).rejects.toMatchObject({
            response: expect.objectContaining({
                unsupportedVariables: ["reservationCode"],
            }),
        });

        expect(ruleRepository.update).not.toHaveBeenCalled();
        expect(ruleRepository.markJobsStale).not.toHaveBeenCalled();
    });

    it.each(
        CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS.flatMap((templateKey) =>
            MESSAGE_TRIGGER_TEMPLATE_CATALOG[templateKey].allowedEventTypes.flatMap((eventType) =>
                MESSAGE_TRIGGER_TEMPLATE_CATALOG[templateKey].allowedRecipientTypes.flatMap((recipientType) =>
                    EVENT_OFFSET_OPTIONS[eventType].map((offsetType) => ({
                        templateKey,
                        eventType,
                        recipientType,
                        offsetType,
                    })),
                ),
            ),
        ),
    )(
        "accepts configurable rule combination $templateKey / $eventType / $recipientType / $offsetType",
        ({ templateKey, eventType, recipientType, offsetType }) => {
            expect(() => validateMessageTriggerRule({
                templateKey,
                eventType,
                recipientType,
                offsetType,
                offsetDays:
                    offsetType === MessageTriggerOffsetType.BEFORE_DAYS
                    || offsetType === MessageTriggerOffsetType.AFTER_DAYS
                        ? 1
                        : 0,
            })).not.toThrow();
        },
    );

    it.each(CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS.filter((key) => MESSAGE_TRIGGER_TEMPLATE_CATALOG[key].allowedRecipientTypes.includes(MessageTriggerRecipientType.CLIENT)))(
        "rejects invalid employee-recipient creation for %s without persisting a rule",
        async (templateKey) => {
            const { service, ruleRepository } = createService();

            await expect(service.createRule(branchId, {
                name: `잘못된 ${templateKey} 규칙`,
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.SAME_DAY,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey,
            })).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });

            expect(ruleRepository.create).not.toHaveBeenCalled();
            expect(ruleRepository.markJobsStale).not.toHaveBeenCalled();
        },
    );

    it("rejects an approved automation update whose snapshot no longer matches as VALIDATION_FAILED", async () => {
        const { service } = createService();
        const existingRule = createRule({ id: "rule-approved-stale" });
        const staleSnapshot = {
            id: existingRule.id,
            branchId,
            name: "바뀐 이름",
            isActive: existingRule.isActive,
            eventType: existingRule.eventType,
            offsetType: existingRule.offsetType,
            offsetDays: existingRule.offsetDays,
            recipientType: existingRule.recipientType,
            templateKey: existingRule.templateKey,
            isDefault: existingRule.isDefault,
            jobsStale: existingRule.jobsStale,
            createdAt: existingRule.createdAt.toISOString(),
            updatedAt: existingRule.updatedAt.toISOString(),
        };
        const targetVersion = (service as unknown as { ruleTargetVersion(rule: MessageTriggerRuleEntity): string }).ruleTargetVersion(existingRule);

        await expect(service.updateRuleApprovedTarget(branchId, existingRule.id, { name: "승인된 변경" }, targetVersion, staleSnapshot))
            .rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
    });

    describe("rule 대상 고객 상태 / 실패 시 재전송 fields (규칙 메시지-04)", () => {
        const echoUpdate = (ruleRepository: ReturnType<typeof createService>["ruleRepository"]) => {
            ruleRepository.update.mockImplementation(async (_branch: string, updated: MessageTriggerRuleEntity) => updated);
        };

        it("update without the fields leaves both unchanged", async () => {
            const { service, ruleRepository } = createService();
            const rule = createRule({ targetClientStatus: "waiting", retryOnFailure: false });
            ruleRepository.findById.mockResolvedValue(rule);
            echoUpdate(ruleRepository);

            await service.updateRule(branchId, rule.id, { name: "이름만 변경" });

            expect(ruleRepository.update).toHaveBeenCalledWith(
                branchId,
                expect.objectContaining({ name: "이름만 변경", targetClientStatus: "waiting", retryOnFailure: false }),
                expect.any(Object),
            );
        });

        it("an activation toggle (no fields) leaves both unchanged", async () => {
            const { service, ruleRepository } = createService();
            const rule = createRule({ isActive: false, targetClientStatus: "active", retryOnFailure: false });
            ruleRepository.findById.mockResolvedValue(rule);
            echoUpdate(ruleRepository);

            await service.updateRule(branchId, rule.id, { isActive: true });

            expect(ruleRepository.update).toHaveBeenCalledWith(
                branchId,
                expect.objectContaining({ targetClientStatus: "active", retryOnFailure: false }),
                expect.any(Object),
            );
        });

        it("update persists the values it is given", async () => {
            const { service, ruleRepository } = createService();
            const rule = createRule();
            ruleRepository.findById.mockResolvedValue(rule);
            echoUpdate(ruleRepository);

            await service.updateRule(branchId, rule.id, { targetClientStatus: "pre_booking", retryOnFailure: false });

            expect(ruleRepository.update).toHaveBeenCalledWith(
                branchId,
                expect.objectContaining({ targetClientStatus: "pre_booking", retryOnFailure: false }),
                expect.any(Object),
            );
        });

        it.each([
            [{}, "all", true],
            [{ targetClientStatus: "active", retryOnFailure: false }, "active", false],
        ] as const)("create %j persists %s / %s", async (extra, status, retry) => {
            const { service, ruleRepository } = createService();
            const created = createRule({ id: "rule-created" });
            ruleRepository.create.mockResolvedValue(created);
            ruleRepository.findById.mockResolvedValue(created);

            await service.createRule(branchId, {
                name: "신규", eventType: MessageTriggerEventType.CLIENT_CREATED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE, recipientType: MessageTriggerRecipientType.CLIENT,
                templateKey: MessageTriggerTemplateKey.CLIENT_GREETING, ...extra,
            });

            expect(ruleRepository.create).toHaveBeenCalledWith(
                branchId,
                expect.objectContaining({ targetClientStatus: status, retryOnFailure: retry }),
                expect.any(Object),
            );
        });

        it("rejects an unknown status with the validation-failed problem shape (service level)", () => {
            expect(() => validateMessageTriggerRule({
                eventType: MessageTriggerEventType.CLIENT_CREATED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE,
                recipientType: MessageTriggerRecipientType.CLIENT,
                templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
                targetClientStatus: "completed" as never,
            })).toThrow(BadRequestException);
            expect(() => validateMessageTriggerRule({
                eventType: MessageTriggerEventType.CLIENT_CREATED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE,
                recipientType: MessageTriggerRecipientType.CLIENT,
                templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
                targetClientStatus: "waiting",
                retryOnFailure: false,
            })).not.toThrow();
        });

        const approvedSnapshot = (rule: MessageTriggerRuleEntity, omit: string[] = []) => {
            const snapshot: Record<string, unknown> = {
                id: rule.id, branchId, name: rule.name, isActive: rule.isActive, eventType: rule.eventType,
                offsetType: rule.offsetType, offsetDays: rule.offsetDays, sendTime: rule.sendTime,
                recipientType: rule.recipientType, templateKey: rule.templateKey, isDefault: rule.isDefault,
                jobsStale: rule.jobsStale, targetClientStatus: rule.targetClientStatus, retryOnFailure: rule.retryOnFailure,
                createdAt: rule.createdAt.toISOString(), updatedAt: rule.updatedAt.toISOString(),
            };
            for (const key of omit) delete snapshot[key];
            return snapshot;
        };
        const versionOf = (service: unknown, rule: MessageTriggerRuleEntity) =>
            (service as { ruleTargetVersion(rule: MessageTriggerRuleEntity): string }).ruleTargetVersion(rule);

        it("an approved update of the name leaves 대상 고객 상태 and 실패 시 재전송 unchanged", async () => {
            const { service, ruleRepository } = createService();
            const rule = createRule({ id: "rule-approved-fields", targetClientStatus: "waiting", retryOnFailure: false });
            ruleRepository.updateIfTargetMatchesAndFenceJobs.mockImplementation(
                async (_b: string, _expected: MessageTriggerRuleEntity, next: MessageTriggerRuleEntity) => next,
            );

            await service.updateRuleApprovedTarget(
                branchId, rule.id, { name: "승인된 이름 변경" }, versionOf(service, rule), approvedSnapshot(rule),
            );

            expect(ruleRepository.updateIfTargetMatchesAndFenceJobs).toHaveBeenCalledWith(
                branchId,
                expect.objectContaining({ targetClientStatus: "waiting", retryOnFailure: false }),
                expect.objectContaining({ name: "승인된 이름 변경", targetClientStatus: "waiting", retryOnFailure: false }),
                "Rule updated",
                expect.any(Date),
                expect.any(Object),
            );
        });

        it.each([["targetClientStatus"], ["retryOnFailure"]])(
            "rejects an approval snapshot issued without %s as stale instead of defaulting it",
            async (missing) => {
                const { service, ruleRepository } = createService();
                const rule = createRule({ id: "rule-approved-stale", targetClientStatus: "waiting", retryOnFailure: false });

                await expect(service.updateRuleApprovedTarget(
                    branchId, rule.id, { name: "x" }, versionOf(service, rule), approvedSnapshot(rule, [missing]),
                )).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
                expect(ruleRepository.updateIfTargetMatchesAndFenceJobs).not.toHaveBeenCalled();
            },
        );

        it("the approval version changes when either field changes", () => {
            const { service } = createService();
            const base = createRule({ id: "rule-version" });
            const versions = new Set([
                versionOf(service, base),
                versionOf(service, createRule({ id: "rule-version", targetClientStatus: "active" })),
                versionOf(service, createRule({ id: "rule-version", retryOnFailure: false })),
            ]);
            expect(versions.size).toBe(3);
        });
    });

    it.each([undefined, "23:59"])("preserves or updates sendTime without losing the generation fence (%s)", async (sendTime) => {
        const { service, ruleRepository, jobRepository } = createService();
        const rule = createRule();
        rule.sendTime = "14:37";
        ruleRepository.findById.mockResolvedValue(rule);
        ruleRepository.update.mockImplementation(async (_branch, updated) => updated);
        await service.updateRule(branchId, rule.id, { name: "시간 검증", ...(sendTime === undefined ? {} : { sendTime }) });
        expect(ruleRepository.update).toHaveBeenCalledWith(branchId, expect.objectContaining({ sendTime: sendTime ?? "14:37" }), expect.any(Object));
        expect(jobRepository.cancelPendingByRuleId).toHaveBeenCalledWith(rule.id, "Rule updated");
    });

    it("updateRule cancels the old generation and reconciles the new generation before returning", async () => {
        const { service, internals, ruleRepository, jobRepository } = createService();
        const existingRule = createRule({
            id: "rule-updated",
            name: "기존 규칙",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        const updatedRule = createRule({
            id: existingRule.id,
            name: "수정된 규칙",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        const staleRule = createRule({
            id: updatedRule.id,
            name: updatedRule.name,
            eventType: updatedRule.eventType,
            offsetType: updatedRule.offsetType,
            offsetDays: updatedRule.offsetDays,
            templateKey: updatedRule.templateKey,
            jobsStale: true,
            updatedAt: new Date("2026-06-01T00:00:01.000Z"),
        });
        const reconciledRule = createRule({
            id: staleRule.id,
            name: staleRule.name,
            eventType: staleRule.eventType,
            offsetType: staleRule.offsetType,
            offsetDays: staleRule.offsetDays,
            templateKey: staleRule.templateKey,
            jobsStale: false,
            updatedAt: staleRule.updatedAt,
        });
        ruleRepository.findById
            .mockResolvedValueOnce(existingRule)
            .mockResolvedValueOnce(staleRule)
            .mockResolvedValueOnce(staleRule)
            .mockResolvedValueOnce(reconciledRule);
        ruleRepository.update.mockResolvedValue(updatedRule);

        const result = await service.updateRule(branchId, existingRule.id, {
            name: "수정된 규칙",
        });

        expect(result).toBe(reconciledRule);
        expect(jobRepository.cancelPendingByRuleId).toHaveBeenCalledWith(
            existingRule.id,
            "Rule updated",
        );
        expect(ruleRepository.markJobsStale).toHaveBeenCalledWith(
            branchId,
            existingRule.id,
            expect.any(Object),
        );
        expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
            branchId,
            staleRule.id,
            staleRule.updatedAt,
            true,
            "규칙 재생성",
            expect.any(Object),
            expect.any(Object),
        );
        expect(internals.rebuildJobsForRule).toHaveBeenCalledWith(
            branchId,
            staleRule,
            false,
            expect.any(Object),
        );
        expect(ruleRepository.clearJobsStaleIfUnchanged).toHaveBeenCalledWith(
            staleRule.id,
            staleRule.updatedAt,
            expect.any(Object),
        );
    });

    it.each([
        [MessageTriggerEventType.CLIENT_CREATED, MessageTriggerOffsetType.IMMEDIATE, MessageTriggerTemplateKey.CLIENT_GREETING],
        [MessageTriggerEventType.EMPLOYEE_ASSIGNED, MessageTriggerOffsetType.IMMEDIATE, MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED],
    ])("preserves needs_setup on saving a non-rebuilt %s rule", async (eventType, offsetType, templateKey) => {
        const { service, ruleRepository, jobRepository } = createService();
        const rule = createRule({ eventType, offsetType, templateKey, recipientType: eventType === MessageTriggerEventType.EMPLOYEE_ASSIGNED
            ? MessageTriggerRecipientType.PRIMARY_EMPLOYEE : MessageTriggerRecipientType.CLIENT, jobsStale: true });
        const waiting = createJob({ ruleId: rule.id, status: "needs_setup" });
        ruleRepository.findById.mockResolvedValue(rule);
        ruleRepository.update.mockResolvedValue(rule);
        jobRepository.cancelPendingForRuleGeneration.mockImplementation(async (
            _branchId: string, _ruleId: string, _updatedAt: Date, _stale: boolean, _reason: string, scope?: MessageTriggerJobCancellationScope,
        ) => {
            if (scope?.needsSetup) waiting.cancel("unexpected supersession");
            return 0;
        });
        if (eventType === MessageTriggerEventType.EMPLOYEE_ASSIGNED) {
            // 이 레거시 종류는 현재 편집 validator에서 거부되지만 stale rebuild는 여전히 처리한다.
            ruleRepository.findStaleRules.mockResolvedValue([rule]);
            await (service as unknown as ServiceInternals).processStaleRuleRebuilds();
        } else {
            await service.updateRule(branchId, rule.id, { name: "수정된 규칙" });
        }
        expect(waiting.status).toBe("needs_setup");
        expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledTimes(eventType === MessageTriggerEventType.EMPLOYEE_ASSIGNED ? 1 : 2);
        for (const call of jobRepository.cancelPendingForRuleGeneration.mock.calls) expect(call[5]?.needsSetup).toBeUndefined();
    });

    it.each(["deactivated", "parent disabled"])("supersedes needs_setup when its rule is %s", async (source) => {
        const { service, ruleRepository, jobRepository, messageAutomationActivationService } = createDispatchService();
        const rule = createRule({ jobsStale: true, isActive: source !== "deactivated", offsetType: MessageTriggerOffsetType.IMMEDIATE });
        const waiting = createJob({ status: "needs_setup" });
        ruleRepository.findStaleRules.mockResolvedValue([rule]);
        messageAutomationActivationService.getTriggerDispatchEnabled.mockResolvedValue(source !== "parent disabled");
        jobRepository.cancelPendingForRuleGeneration.mockImplementation(async (
            _branchId: string, _ruleId: string, _updatedAt: Date, _stale: boolean, reason: string, scope?: MessageTriggerJobCancellationScope,
        ) => {
            if (scope?.needsSetup === "all") waiting.cancel(reason);
            return 1;
        });
        await (service as unknown as ServiceInternals).processStaleRuleRebuilds();
        expect(waiting.status).toBe("canceled");
    });

    it.each(["agent-sms:branch-1", "system:service_record_link", "system:service_end_notice", "system:message_automation_intent"])("refuses reserved carrier deletion with RESOURCE_NOT_FOUND before canceling jobs (%s)", async (id) => {
        const { service, ruleRepository, jobRepository } = createService();
        const refusal = { status: 404, response: { code: "RESOURCE_NOT_FOUND" } };
        await expect(service.deleteRule(branchId, id)).rejects.toMatchObject(refusal);
        await expect(service.deleteRuleApprovedTarget(branchId, id, "ignored", undefined)).rejects.toMatchObject(refusal);
        expect(ruleRepository.delete).not.toHaveBeenCalled();
        expect(ruleRepository.deleteIfTargetMatchesAndFenceJobs).not.toHaveBeenCalled();
        expect(jobRepository.cancelPendingByRuleId).not.toHaveBeenCalled();
    });

    it("refuses default rule deletion with a catalog conflict before canceling jobs", async () => {
        const { service, ruleRepository, jobRepository } = createService();
        const rule = createRule({ isDefault: true });
        ruleRepository.findById.mockResolvedValue(rule);
        const snapshot = { ...rule, createdAt: rule.createdAt.toISOString(), updatedAt: rule.updatedAt.toISOString() };
        const version = (service as unknown as { ruleTargetVersion(rule: MessageTriggerRuleEntity): string }).ruleTargetVersion(rule);
        const refusal = { status: 409, response: { code: "MESSAGE_DEFAULT_RULE_DELETE_BLOCKED", outcome: "NOT_APPLIED", message: "기본 문자 규칙은 삭제할 수 없어요. 대신 비활성화해 주세요." } };
        await expect(service.deleteRule(branchId, rule.id)).rejects.toMatchObject(refusal);
        await expect(service.deleteRuleApprovedTarget(branchId, rule.id, version, snapshot)).rejects.toMatchObject(refusal);
        expect(ruleRepository.delete).not.toHaveBeenCalled();
        expect(ruleRepository.deleteIfTargetMatchesAndFenceJobs).not.toHaveBeenCalled();
        expect(jobRepository.cancelPendingByRuleId).not.toHaveBeenCalled();
        expect(jobRepository.cancelPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    it("uses branch-scoped CAS hooks for approved automation updates and deletes", async () => {
        const { service, ruleRepository, jobRepository } = createService();
        const existingRule = createRule({ id: "rule-approved-target" });
        const updatedRule = createRule({ id: existingRule.id, name: "승인된 변경" });
        const snapshot = {
            id: existingRule.id,
            branchId,
            name: existingRule.name,
            isActive: existingRule.isActive,
            eventType: existingRule.eventType,
            offsetType: existingRule.offsetType,
            offsetDays: existingRule.offsetDays,
            sendTime: existingRule.sendTime,
            recipientType: existingRule.recipientType,
            templateKey: existingRule.templateKey,
            isDefault: existingRule.isDefault,
            jobsStale: existingRule.jobsStale,
            targetClientStatus: existingRule.targetClientStatus,
            retryOnFailure: existingRule.retryOnFailure,
            createdAt: existingRule.createdAt.toISOString(),
            updatedAt: existingRule.updatedAt.toISOString(),
        };
        const targetVersion = (service as unknown as { ruleTargetVersion(rule: MessageTriggerRuleEntity): string }).ruleTargetVersion(existingRule);
        ruleRepository.updateIfTargetMatchesAndFenceJobs.mockResolvedValue(updatedRule);
        ruleRepository.deleteIfTargetMatchesAndFenceJobs.mockResolvedValue(true);

        await expect(service.updateRuleApprovedTarget(branchId, existingRule.id, { name: "승인된 변경" }, targetVersion, snapshot))
            .resolves.toBe(updatedRule);
        expect(ruleRepository.updateIfTargetMatchesAndFenceJobs).toHaveBeenCalledWith(
            branchId,
            expect.objectContaining({ id: existingRule.id }),
            expect.objectContaining({ name: "승인된 변경" }),
            "Rule updated",
            expect.any(Date),
            expect.any(Object),
        );
        expect(jobRepository.cancelPendingByRuleId).not.toHaveBeenCalledWith(existingRule.id, "Rule updated");

        await expect(service.deleteRuleApprovedTarget(branchId, existingRule.id, targetVersion, snapshot)).resolves.toBeUndefined();
        expect(ruleRepository.deleteIfTargetMatchesAndFenceJobs).toHaveBeenCalledWith(
            branchId,
            expect.objectContaining({ id: existingRule.id }),
            "Rule deleted",
            expect.any(Date),
        );
        expect(jobRepository.cancelPendingByRuleId).not.toHaveBeenCalledWith(existingRule.id, "Rule deleted");
    });

    it("does not call the provider when an approved rule update linearizes before a dispatcher claim", async () => {
        const mutation = createService();
        const dispatcher = createDispatchService();
        const existingRule = createRule({ id: "rule-interleaving" });
        const updatedRule = createRule({ id: existingRule.id, name: "원자 변경", jobsStale: true });
        const snapshot = {
            id: existingRule.id,
            branchId,
            name: existingRule.name,
            isActive: existingRule.isActive,
            eventType: existingRule.eventType,
            offsetType: existingRule.offsetType,
            offsetDays: existingRule.offsetDays,
            sendTime: existingRule.sendTime,
            recipientType: existingRule.recipientType,
            templateKey: existingRule.templateKey,
            isDefault: existingRule.isDefault,
            jobsStale: existingRule.jobsStale,
            targetClientStatus: existingRule.targetClientStatus,
            retryOnFailure: existingRule.retryOnFailure,
            createdAt: existingRule.createdAt.toISOString(),
            updatedAt: existingRule.updatedAt.toISOString(),
        };
        const targetVersion = (mutation.service as unknown as { ruleTargetVersion(rule: MessageTriggerRuleEntity): string }).ruleTargetVersion(existingRule);
        const job = createJob({ id: "job-interleaving", ruleId: existingRule.id });
        dispatcher.jobRepository.findByIdInBranch.mockResolvedValue(job);
        let mutationWon = false;
        const mutationEntered = new Promise<void>((resolve) => {
            mutation.ruleRepository.updateIfTargetMatchesAndFenceJobs.mockImplementation(async () => {
                mutationWon = true;
                resolve();
                return updatedRule;
            });
        });
        dispatcher.jobRepository.claimPendingWithRuleFence.mockImplementation(async () => mutationWon ? null : "claim-a");

        const updatePromise = mutation.service.updateRuleApprovedTarget(
            branchId,
            existingRule.id,
            { name: "원자 변경" },
            targetVersion,
            snapshot,
        );
        await mutationEntered;
        await dispatcher.service.dispatchPendingJobNow(job.id, { expectedBranchId: job.branchId! });
        await expect(updatePromise).resolves.toBe(updatedRule);

        expect(dispatcher.jobRepository.claimPendingWithRuleFence).toHaveBeenCalledWith(
            job.id,
            job.branchId,
            expect.any(Object),
            expect.any(Date),
        );
        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
    });

    it("reactivates cleanup-deactivated default rules once their branch is approved and marks them stale", async () => {
        const { internals, ruleRepository, messageSenderApprovalService } = createService();
        const approvedAt = new Date("2026-06-05T00:00:00.000Z");
        const inactiveDefault = createRule({
            id: "rule-default-approved",
            isActive: false,
            isDefault: true,
            branchId,
            updatedAt: new Date("2026-06-04T00:00:00.000Z"),
        });
        ruleRepository.findInactiveDefaultRules.mockResolvedValue([inactiveDefault]);
        messageSenderApprovalService.getApprovedBranches.mockResolvedValue(new Map([[branchId, approvedAt]]));
        ruleRepository.update.mockResolvedValue(inactiveDefault);

        await internals.recoverApprovedBranches();

        expect(ruleRepository.findInactiveDefaultRules).toHaveBeenCalledWith(50);
        expect(messageSenderApprovalService.getApprovedBranches).toHaveBeenCalledWith([branchId]);
        expect(inactiveDefault.isActive).toBe(true);
        expect(ruleRepository.update).toHaveBeenCalledWith(
            branchId,
            inactiveDefault,
            expect.any(Object),
        );
        expect(ruleRepository.markJobsStale).toHaveBeenCalledWith(
            inactiveDefault.branchId,
            inactiveDefault.id,
            expect.any(Object),
        );
    });

    it("keeps a recovered default inactive when its required custom variable has no automatic source", async () => {
        const {
            internals,
            ruleRepository,
            messageSenderApprovalService,
            systemTemplateService,
        } = createService();
        const approvedAt = new Date("2026-06-05T00:00:00.000Z");
        const inactiveDefault = createRule({
            id: "rule-default-unsupported-variable",
            isActive: false,
            isDefault: true,
            branchId,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            updatedAt: new Date("2026-06-04T00:00:00.000Z"),
        });
        ruleRepository.findInactiveDefaultRules.mockResolvedValue([inactiveDefault]);
        messageSenderApprovalService.getApprovedBranches.mockResolvedValue(new Map([[branchId, approvedAt]]));
        systemTemplateService.getByKeyForBranch.mockResolvedValue({
            id: "template-service-info",
            templateKey: "SERVICE_INFO",
            customVariables: [
                { key: "reservationCode", label: "예약 코드", required: true },
            ],
        });

        await internals.recoverApprovedBranches();

        expect(inactiveDefault.isActive).toBe(false);
        expect(ruleRepository.update).not.toHaveBeenCalled();
        expect(ruleRepository.markJobsStale).not.toHaveBeenCalled();
    });

    it("does not reactivate a default rule disabled after branch approval", async () => {
        const { internals, ruleRepository, messageSenderApprovalService } = createService();
        const approvedAt = new Date("2026-06-05T00:00:00.000Z");
        const adminDisabledDefault = createRule({
            id: "rule-default-admin-disabled",
            isActive: false,
            isDefault: true,
            branchId,
            updatedAt: new Date("2026-06-06T00:00:00.000Z"),
        });
        ruleRepository.findInactiveDefaultRules.mockResolvedValue([adminDisabledDefault]);
        messageSenderApprovalService.getApprovedBranches.mockResolvedValue(new Map([[branchId, approvedAt]]));

        await internals.recoverApprovedBranches();

        expect(messageSenderApprovalService.getApprovedBranches).toHaveBeenCalledWith([branchId]);
        expect(ruleRepository.update).not.toHaveBeenCalled();
        expect(ruleRepository.markJobsStale).not.toHaveBeenCalled();
        expect(adminDisabledDefault.isActive).toBe(false);
    });

    it("leaves inactive default rules of unapproved branches untouched", async () => {
        const { internals, ruleRepository, messageSenderApprovalService } = createService();
        const inactiveDefault = createRule({
            id: "rule-default-unapproved",
            isActive: false,
            isDefault: true,
            branchId,
        });
        ruleRepository.findInactiveDefaultRules.mockResolvedValue([inactiveDefault]);
        messageSenderApprovalService.getApprovedBranches.mockResolvedValue(new Map());

        await internals.recoverApprovedBranches();

        expect(messageSenderApprovalService.getApprovedBranches).toHaveBeenCalledWith([branchId]);
        expect(ruleRepository.update).not.toHaveBeenCalled();
        expect(ruleRepository.markJobsStale).not.toHaveBeenCalled();
        expect(inactiveDefault.isActive).toBe(false);
    });

    it("does not enqueue jobs for existing clients when an IMMEDIATE CLIENT_GREETING rule is created", async () => {
        // Do NOT spy on rebuildJobsForRule — let the real guard run.
        const jobRepository = {
            upsertPending: jest.fn(),
            upsertPendingForRuleGeneration: jest.fn(),
        };
        const messageSenderApprovalService = createMessageSenderApprovalService();
        const messageLogRepository = createMessageLogRepository();
        const service = new MessageTriggerService(
            {} as never,  // prisma — should not be reached past the IMMEDIATE guard
            {} as never,
            messageSenderApprovalService as never,
            {} as never,
            jobRepository as never,
            messageLogRepository as never,
            createSystemTemplateService() as never,
            createTemplateAutomationLock() as never,
            undefined,
            createOverrideRepository() as never,
            createAutomationActivationService() as never,
            createBranchLock() as never,
        undefined, createLegacyAutomationDeliveryGate({} as never, createBranchLock() as never));

        const greetingRule = createRule({
            id: "rule-greeting-new",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });

        // Call the private method directly — IMMEDIATE guard must return before touching DB
        await (service as unknown as ServiceInternals).rebuildJobsForRule(branchId, greetingRule, false);

        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
    });

    it("cancelJobByUser cancels a pending job scoped to the caller's branch and returns the canceled status", async () => {
        const { service, jobRepository } = createService();

        await expect(service.cancelJobByUser(branchId, "job-1")).resolves.toEqual({
            id: "job-1",
            status: "canceled",
        });
        expect(jobRepository.cancelPendingByUser).toHaveBeenCalledWith(
            "job-1",
            branchId,
            "사용자가 발송을 취소함",
        );
    });

    it("cancelJobByUser rejects with a conflict when the repository finds no cancelable pending job (already sent, processing, already canceled, or missing)", async () => {
        const { service, jobRepository } = createService();
        jobRepository.cancelPendingByUser.mockResolvedValue(false);

        const failure: ConflictException = await service
            .cancelJobByUser(branchId, "job-1")
            .catch((error) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect(failure.message).toBe("이미 발송되었거나 취소할 수 없는 상태입니다");
        expect(failure.getStatus()).toBe(409);
        expect(failure.getResponse()).toMatchObject({ code: "REQUEST_CONFLICT" });
    });

    describe("rescheduleJobForDebug", () => {
        const future = () => new Date(Date.now() + 5 * 60 * 1000);
        const rescheduleFixture = (jobOverrides: Parameters<typeof createJob>[0] = {}) => {
            const fx = createService();
            const job = createJob({ id: "job-1", status: "pending", scheduledFor: new Date("2099-06-01T00:00:00.000Z"), ...jobOverrides });
            const jobRepository = Object.assign(fx.jobRepository, {
                findByIdInBranch: jest.fn().mockResolvedValue(job),
                rescheduleDebugPending: jest.fn().mockResolvedValue(true),
            });
            const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
            return { ...fx, job, jobRepository, warn };
        };
        afterEach(() => jest.restoreAllMocks());

        it("moves a pending job in the caller's branch, logs once and returns the new time", async () => {
            const { service, job, jobRepository, warn } = rescheduleFixture();
            const target = future();

            await expect(service.rescheduleJobForDebug(branchId, "job-1", target, "user-9")).resolves.toEqual({
                id: "job-1",
                status: "pending",
                scheduledFor: target.toISOString(),
            });
            expect(jobRepository.findByIdInBranch).toHaveBeenCalledWith(branchId, "job-1");
            expect(jobRepository.rescheduleDebugPending).toHaveBeenCalledWith("job-1", branchId, target);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenCalledWith(
                `[debug] message trigger job job-1 rescheduled ${job.scheduledFor.toISOString()} -> ${target.toISOString()} by user-9`,
            );
        });

        it.each([
            ["the past", () => new Date(Date.now() - 1000)],
            ["now", () => new Date()],
            ["30 seconds ahead", () => new Date(Date.now() + 30_000)],
            ["exactly 60 seconds ahead", () => new Date(Date.now() + 60_000)],
            ["an invalid date", () => new Date("nope")],
        ])("rejects %s with 400 before touching the repository", async (_label, makeTime) => {
            const { service, jobRepository, warn } = rescheduleFixture();

            const failure = await service.rescheduleJobForDebug(branchId, "job-1", makeTime(), "user-9").catch((e) => e);

            expect(failure).toBeInstanceOf(BadRequestException);
            expect(jobRepository.findByIdInBranch).not.toHaveBeenCalled();
            expect(jobRepository.rescheduleDebugPending).not.toHaveBeenCalled();
            expect(warn).not.toHaveBeenCalled();
        });

        it("answers 404 when the job is not in the caller's branch", async () => {
            const { service, jobRepository, warn } = rescheduleFixture();
            jobRepository.findByIdInBranch.mockResolvedValue(null);

            const failure = await service.rescheduleJobForDebug("other-branch", "job-1", future(), "user-9").catch((e) => e);

            expect(failure).toBeInstanceOf(NotFoundException);
            expect(jobRepository.findByIdInBranch).toHaveBeenCalledWith("other-branch", "job-1");
            expect(jobRepository.rescheduleDebugPending).not.toHaveBeenCalled();
            expect(warn).not.toHaveBeenCalled();
        });

        it.each(["processing", "sent", "canceled", "failed", "needs_setup"] as const)(
            "answers 409 for a %s job without updating it",
            async (status) => {
                const { service, jobRepository, warn } = rescheduleFixture({ status });

                const failure = await service.rescheduleJobForDebug(branchId, "job-1", future(), "user-9").catch((e) => e);

                expect(failure).toBeInstanceOf(ConflictException);
                expect(failure.getStatus()).toBe(409);
                expect(jobRepository.rescheduleDebugPending).not.toHaveBeenCalled();
                expect(warn).not.toHaveBeenCalled();
            },
        );

        it.each([
            ["already due", () => new Date(Date.now() - 60_000)],
            ["due in 30 seconds", () => new Date(Date.now() + 30_000)],
            ["due in exactly 60 seconds", () => new Date(Date.now() + 60_000)],
        ])("answers 409 with the too-soon message for a pending job that is %s, without updating it", async (_label, makeTime) => {
            const { service, jobRepository, warn } = rescheduleFixture({ scheduledFor: makeTime() });

            const failure = await service.rescheduleJobForDebug(branchId, "job-1", future(), "user-9").catch((e) => e);

            expect(failure).toBeInstanceOf(ConflictException);
            expect(failure.getStatus()).toBe(409);
            expect(failure.message).toContain("곧 발송될 예정");
            expect(jobRepository.rescheduleDebugPending).not.toHaveBeenCalled();
            expect(warn).not.toHaveBeenCalled();
        });

        it.each([
            ["a sealed agent-automation job", { payload: { memberId: "m", agentAutomationSeal: { digest: "x" } } }],
            ["a job whose seal key is null", { payload: { memberId: "m", agentAutomationSeal: null } }],
            ["a manual agent-sms job (rule prefix)", { ruleId: "agent-sms:abc" }],
            ["a manual agent-sms retry job (dedupe prefix)", { dedupeKey: "agent-sms-retry:1" }],
        ] as const)("answers 409 with the automatic-rules-only message for %s, without updating it", async (_label, overrides) => {
            const { service, jobRepository, warn } = rescheduleFixture(overrides as Parameters<typeof createJob>[0]);

            const failure = await service.rescheduleJobForDebug(branchId, "job-1", future(), "user-9").catch((e) => e);

            expect(failure).toBeInstanceOf(ConflictException);
            expect(failure.getStatus()).toBe(409);
            expect(failure.message).toBe("자동 발송 규칙으로 만든 대기 문자만 시간을 바꿀 수 있어요.");
            expect(jobRepository.rescheduleDebugPending).not.toHaveBeenCalled();
            expect(warn).not.toHaveBeenCalled();
        });

        it("moves a pending job that is just over a minute from due", async () => {
            const { service, jobRepository } = rescheduleFixture({ scheduledFor: new Date(Date.now() + 61_000) });

            await expect(service.rescheduleJobForDebug(branchId, "job-1", future(), "user-9")).resolves.toMatchObject({ status: "pending" });
            expect(jobRepository.rescheduleDebugPending).toHaveBeenCalledTimes(1);
        });

        it("answers 409 and does not log when the conditional update loses a race (count 0)", async () => {
            const { service, jobRepository, warn } = rescheduleFixture();
            jobRepository.rescheduleDebugPending.mockResolvedValue(false);

            const failure = await service.rescheduleJobForDebug(branchId, "job-1", future(), "user-9").catch((e) => e);

            expect(failure).toBeInstanceOf(ConflictException);
            expect(failure.getResponse()).toMatchObject({ code: "REQUEST_CONFLICT" });
            expect(warn).not.toHaveBeenCalled();
        });
    });

    it("cancelJobByUser scopes the cancel to the caller's branch, so a job from another branch is refused", async () => {
        const { service, jobRepository } = createService();
        jobRepository.cancelPendingByUser.mockResolvedValueOnce(false);

        await expect(service.cancelJobByUser("other-branch", "job-1")).rejects.toBeInstanceOf(ConflictException);
        expect(jobRepository.cancelPendingByUser).toHaveBeenCalledWith(
            "job-1",
            "other-branch",
            "사용자가 발송을 취소함",
        );
    });

    it("skips a job whose claim was lost to another instance", async () => {
        const { service, deliveryService, jobRepository } = createDispatchService();
        const job = createJob();
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        jobRepository.claimPendingWithRuleFence.mockResolvedValue(false);

        await service.dispatchDueJobs();

        expect(jobRepository.claimPendingWithRuleFence).toHaveBeenCalledWith(
            job.id,
            job.branchId,
            expect.any(Object),
            expect.any(Date),
        );
        expect(deliveryService.sendJob).not.toHaveBeenCalled();
        expect(jobRepository.update).not.toHaveBeenCalled();
    });

    it("marks a job sent without calling the provider when a sent message_log exists", async () => {
        const { service, deliveryService, jobRepository, messageLogRepository } =
            createDispatchService();
        const job = createJob();
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(new Set([job.id]));

        await service.dispatchDueJobs();

        expect(deliveryService.sendJob).not.toHaveBeenCalled();
        expect(job.status).toBe("sent");
        expect(jobRepository.update).toHaveBeenCalledWith(job);
    });

    it("excludes an unapproved branch before claiming and calling the provider", async () => {
        const { service, deliveryService, jobRepository, messageSenderApprovalService } = createDispatchService();
        const job = createJob();
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set());
        await service.dispatchDueJobs();
        expect(messageSenderApprovalService.getApprovedBranchIds).toHaveBeenCalledWith([branchId]);
        expect(jobRepository.consumeDispatchSlotsAndFindDueJobs).toHaveBeenCalledWith([], expect.any(Date), 100, []);
        expect(jobRepository.claimPendingWithRuleFence).not.toHaveBeenCalled();
        expect(deliveryService.sendJob).not.toHaveBeenCalled();
        expect(job.status).toBe("pending");
        expect(jobRepository.update).not.toHaveBeenCalled();
    });

    it("dispatch sends normally for approved branches", async () => {
        const { service, deliveryService, jobRepository, messageSenderApprovalService } =
            createDispatchService();
        const job = createJob();
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([branchId]));

        await service.dispatchDueJobs();

        expect(messageSenderApprovalService.getApprovedBranchIds).toHaveBeenCalledWith([branchId]);
        expect(deliveryService.sendJob).toHaveBeenCalledWith(job);
        expect(job.status).toBe("sent");
        expect(jobRepository.update).toHaveBeenCalledWith(job);
    });

    describe("Phase9 selected quiet jobs do not consume ordinary cadence", () => {
        const now = new Date("2026-11-05T12:00:00.000Z");
        beforeEach(() => jest.useFakeTimers().setSystemTime(now));
        afterEach(() => jest.useRealTimers());

        it("forwards only selected quiet IDs and still dispatches an unselected quiet candidate", async () => {
            const fx = createDispatchService();
            const selected = createJob({ id: "quiet-selected" });
            const unselected = createJob({ id: "quiet-unselected" });
            const quietSelector = jest.fn().mockResolvedValue([selected]);
            Object.assign(fx.jobRepository, { findDueQuietQueueJobs: quietSelector });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([unselected]);

            await fx.service.dispatchDueJobs();

            expect(quietSelector).toHaveBeenCalledWith(expect.any(Array), now, 100);
            expect(fx.jobRepository.consumeDispatchSlotsAndFindDueJobs).toHaveBeenCalledWith(
                expect.any(Array), now, 99, [selected.id],
            );
            expect(fx.deliveryService.sendJob.mock.calls.map(([job]) => job.id)).toEqual([selected.id, unselected.id]);
            expect([selected.status, unselected.status]).toEqual(["sent", "sent"]);
        });

        it.each([99, 100])("dispatches 100 distinct jobs when %s quiet jobs take the first slots", async quietCount => {
            const fx = createDispatchService();
            const quietJobs = Array.from({ length: quietCount }, (_, index) => createJob({ id: `quiet-${index}` }));
            const ordinary = createJob({ id: "ordinary" });
            Object.assign(fx.jobRepository, { findDueQuietQueueJobs: jest.fn().mockResolvedValue(quietJobs) });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockImplementation(async (
                _eligibility: unknown, _now: Date, limit: number, excludedJobIds: readonly string[] = [],
            ) => [...quietJobs, ordinary].filter(job => !excludedJobIds.includes(job.id)).slice(0, limit));

            await fx.service.dispatchDueJobs();

            expect(fx.jobRepository.consumeDispatchSlotsAndFindDueJobs).toHaveBeenCalledTimes(1);
            expect(fx.jobRepository.consumeDispatchSlotsAndFindDueJobs).toHaveBeenCalledWith(
                expect.any(Array), now, 100 - quietCount, quietJobs.map(job => job.id),
            );
            const sentIds = fx.deliveryService.sendJob.mock.calls.map(([job]) => job.id);
            expect(sentIds).toHaveLength(100);
            expect(new Set(sentIds).size).toBe(100);
            expect(sentIds.filter(id => id === ordinary.id)).toHaveLength(quietCount === 99 ? 1 : 0);
            expect(quietJobs.every(job => job.status === "sent")).toBe(true);
            expect(ordinary.status).toBe(quietCount === 99 ? "sent" : "pending");
        });

        it("retains the consumer dedupe if ordinary selection returns a selected quiet job", async () => {
            const fx = createDispatchService();
            const quiet = createJob({ id: "quiet" });
            const ordinary = createJob({ id: "ordinary" });
            Object.assign(fx.jobRepository, { findDueQuietQueueJobs: jest.fn().mockResolvedValue([quiet]) });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([quiet, ordinary]);

            await fx.service.dispatchDueJobs();

            expect(fx.deliveryService.sendJob.mock.calls.map(([job]) => job.id)).toEqual([quiet.id, ordinary.id]);
            expect(fx.jobRepository.claimPendingWithRuleFence).toHaveBeenCalledTimes(2);
        });
    });

    it("queues, claims, and sends a manual service-end notice for a terminated client", async () => {
        const dispatcher = createDispatchService();
        const client = { id: 7, name: "QA-수동 영수증", phone: "010-1234-5678", serviceStatus: "terminated" };
        const rule = buildManualReceiptLinkRule(new Date());
        const ensureSystemRule = jest.fn();
        const upsertPending = jest.fn(async (job: MessageTriggerJobEntity) => job);
        const manualReceipt = new ReceiptLinkManualSendService(
            { findByDocumentId: jest.fn().mockResolvedValue({ id: 19, clientId: client.id }) } as never,
            { ensureSystemRule } as never,
            { preflight: jest.fn().mockResolvedValue({ client }) } as never,
            { upsertPending } as never,
            dispatcher.messageSenderApprovalService as never,
        );
        dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
        dispatcher.prisma.client.findFirst.mockResolvedValue(client);
        await manualReceipt.send({ branchId, documentId: "doc-19", userId: null });
        expect(ensureSystemRule).toHaveBeenCalledWith(expect.objectContaining({ id: SERVICE_END_NOTICE_RULE_ID }));
        const [job] = upsertPending.mock.calls[0]!;
        expect(job.ruleId).toBe(SERVICE_END_NOTICE_RULE_ID);
        expect(job.dedupeKey).toMatch(/^system:service_end_notice:client:7:manual:[\da-f-]{36}$/);
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.claimedJobRead.mockResolvedValue(job);

        await dispatcher.service.dispatchDueJobs();

        expect(dispatcher.jobRepository.claimPendingWithRuleFence).toHaveBeenCalledWith(job.id, branchId, expect.anything(), expect.any(Date));
        expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledWith(job);
        expect(job.status).toBe("sent");
    });

    it.each([false, true])("preserves a receipt recovery recipe for a terminated client only when manual=%s", async manual => {
        const dispatcher = createDispatchService();
        const now = new Date();
        const rule = manual ? buildManualReceiptLinkRule(now) : createRule({
            eventType: MessageTriggerEventType.SERVICE_END,
            offsetType: MessageTriggerOffsetType.SAME_DAY,
            templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE,
        });
        dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
        const parent = {
            branchId, clientId: 7, employeeScheduleId: null, ruleId: rule.id, templateKey: rule.templateKey,
            dedupeKey: manual ? "system:service_end_notice:client:7:manual:70000000-0000-4000-8000-000000000001" : "automatic-receipt",
            scheduledFor: now, recoveryEpoch: now,
        };
        const client = { id: 7, name: "QA-영수증 복구", phone: "010-1234-5678", type: null,
            startDate: now, endDate: now, serviceEndNoticeSentAt: null, serviceRecordIncomplete: false, serviceStatus: "terminated" };
        jest.spyOn(dispatcher.service, "readClientAutomationSource").mockResolvedValue(client);
        Object.assign(dispatcher.service, { receiptRetrySettings: { readMemberEpoch: jest.fn().mockResolvedValue(now) } });
        const tx = { $queryRaw: jest.fn().mockResolvedValue([{ id: client.id }]) };
        const recovery = dispatcher.service as unknown as {
            readReceiptRecipe: (transaction: typeof tx, job: typeof parent, proof: ReceiptObservation, reason: ReceiptRecoveryReason)
                => Promise<{ job: MessageTriggerJobEntity; targetMatches: boolean } | null>;
        };

        const result = await recovery.readReceiptRecipe(tx, parent,
            { event: rule.eventType, slot: receiptRuleSlot(rule), documentId: null }, "missing_birthday");

        if (manual) {
            expect(result).toMatchObject({ job: { ruleId: SERVICE_END_NOTICE_RULE_ID, clientId: client.id }, targetMatches: true });
        } else {
            expect(result).toBeNull();
        }
    });

    it.each([
        [MessageTriggerTemplateKey.SERVICE_END_NOTICE, "terminated"],
        [MessageTriggerTemplateKey.SURVEY, "terminated"],
        [MessageTriggerTemplateKey.SERVICE_END_NOTICE, "active"],
        [MessageTriggerTemplateKey.SURVEY, "active"],
    ] as const)("applies the termination policy to a claimed %s job for a %s client", async (templateKey, serviceStatus) => {
        const dispatcher = createDispatchService();
        const rule = createRule({ eventType: MessageTriggerEventType.SERVICE_END,
            offsetType: MessageTriggerOffsetType.SAME_DAY, templateKey });
        const job = createJob({ ruleId: rule.id, templateKey });
        const terminated = serviceStatus === "terminated";
        // A changed phone would otherwise make refresh rebuild and cancel from
        // the missing recipe, before a misplaced termination gate could run.
        const phone = terminated ? "010-0000-0007" : job.recipientPhone;
        dispatcher.prisma.client.findFirst.mockImplementation(async ({ select }: { select: { serviceStatus?: boolean } }) =>
            select.serviceStatus ? { serviceStatus } : { phone });
        Object.assign(dispatcher.prisma, { message_log: { findFirst: jest.fn().mockResolvedValue(null) } });
        jest.spyOn(dispatcher.service, "readClientAutomationSource").mockResolvedValue({
            id: 1, name: "QA-종료 메시지", phone, serviceStatus, type: null,
            startDate: null, endDate: job.scheduledFor, serviceEndNoticeSentAt: null, serviceRecordIncomplete: false,
        });
        dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);

        await dispatcher.service.dispatchDueJobs();

        expect(dispatcher.jobRepository.claimPendingWithRuleFence).toHaveBeenCalled();
        if (terminated) {
            expect(job.cancelReason).toBe("서비스 중단으로 취소");
            expect(job.status).toBe("canceled");
            expect(dispatcher.deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        } else {
            expect(job.status).toBe("sent");
            expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledWith(job);
        }
    });

    it("leaves initial pending jobs untouched while branch dispatch is disabled", async () => {
        const systemSettingService = {
            getMessageSettingsPolicyEnabled: jest.fn().mockResolvedValue(false),
        };
        const { service, deliveryService, jobRepository, messageAutomationActivationService } = createDispatchService(systemSettingService);
        const job = createJob();
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        messageAutomationActivationService.getTriggerDispatchEnabled.mockResolvedValue(false);

        await service.dispatchDueJobs();

        expect(messageAutomationActivationService.getTriggerDispatchEnabled).toHaveBeenCalledWith(branchId);
        expect(jobRepository.claimPendingWithRuleFence).not.toHaveBeenCalled();
        expect(deliveryService.sendJob).not.toHaveBeenCalled();
        expect(job.status).toBe("pending");
    });

    it("leaves retry jobs pending while only trigger retry is disabled", async () => {
        const systemSettingService = {
            getMessageSettingsPolicyEnabled: jest.fn(async (
                _branchId: string,
                policyId: string,
            ) => policyId !== "trigger-job-retry"),
        };
        const { service, deliveryService, jobRepository } = createDispatchService(systemSettingService);
        const job = createJob({ attempts: 1, nextAttemptAt: new Date() });
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);

        await service.dispatchDueJobs();

        expect(jobRepository.claimPendingWithRuleFence).not.toHaveBeenCalled();
        expect(deliveryService.sendJob).not.toHaveBeenCalled();
        expect(job.status).toBe("pending");
    });

    it("drops past-due catch-up candidates while past-trigger handling is disabled", async () => {
        const systemSettingService = {
            getMessageSettingsPolicyEnabled: jest.fn().mockResolvedValue(false),
        };
        const { internals } = createService(systemSettingService);
        const past = { rule: createRule(), job: createJob({ scheduledFor: new Date(Date.now() - 1_000) }) };
        const future = { rule: createRule({ id: "rule-2" }), job: createJob({ id: "job-2", scheduledFor: new Date(Date.now() + 60_000) }) };

        await expect(
            internals.applyRetroactiveSendConfig(branchId, [past, future]),
        ).resolves.toEqual([future]);
        expect(systemSettingService.getMessageSettingsPolicyEnabled).toHaveBeenCalledWith(
            branchId,
            "past-trigger",
        );
    });

    it("keeps a post-CAS admission refusal dispatching for uncertain reconciliation", async () => {
        const { service, deliveryService, jobRepository } = createDispatchService();
        const job = createJob(); jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        deliveryService.sendPreparedJob.mockRejectedValue(new AgentAutomationDispatchUncertainError());
        await service.dispatchDueJobs();
        expect(job.status).toBe("dispatching");
        expect(job.attempts).toBe(0); expect(job.nextAttemptAt).toBeNull();
        expect(deliveryService.sendJob).not.toHaveBeenCalled();
        // Only the pre-CAS prepared snapshot is written, never the stale result.
        expect(jobRepository.update).toHaveBeenCalledTimes(1);
    });

    it("refuses the automatic one-step compatibility path before provider authorization", async () => {
        const { service, deliveryService, jobRepository, transaction } = createDispatchService();
        Object.assign(deliveryService, { prepareJob: undefined, sendPreparedJob: undefined });
        const job = createJob(); jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        await service.dispatchDueJobs();
        expect(job.status).toBe("canceled");
        expect(deliveryService.sendJob).not.toHaveBeenCalled();
        expect(transaction.$queryRaw).not.toHaveBeenCalled();
    });

    it("persists preparation before authorization and sends only the frozen snapshot", async () => {
        const dispatcher = createDispatchService();
        const job = createJob();
        const events: string[] = [];
        const serializedSnapshot = "prepared-snapshot";
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([branchId]));
        dispatcher.jobRepository.update.mockImplementation(async () => {
            events.push("persist-preparation");
            return job;
        });
        const preparedDelivery = dispatcher.deliveryService as typeof dispatcher.deliveryService & {
            prepareJob: jest.Mock;
            sendPreparedJob: jest.Mock;
        };
        const preparation = {
            snapshot: { snapshotHash: "snapshot-hash" },
            serializedSnapshot,
        };
        preparedDelivery.prepareJob = jest.fn(async (jobArg: MessageTriggerJobEntity) => {
            events.push("prepare");
            jobArg.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = serializedSnapshot;
            return preparation;
        });
        preparedDelivery.sendPreparedJob = jest.fn(async () => {
            events.push("send-prepared");
            return true;
        });
        dispatcher.deliveryService.sendJob.mockImplementation(async () => {
            events.push("legacy-send");
            return true;
        });
        let queryCount = 0;
        dispatcher.transaction.$queryRaw.mockImplementation(async () => {
            queryCount += 1;
            events.push(
                queryCount === 1
                    ? "preparation-claim-read"
                    : queryCount === 2
                        ? "claim-read"
                        : "authorize-cas",
            );
            return queryCount === 1 || queryCount === 2
                ? [{
                    status: "processing",
                    claim_token: "claim-a",
                    payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: serializedSnapshot } },
                }]
                : [{ id: job.id }];
        });

        await dispatcher.service.dispatchDueJobs();

        expect(events).toEqual([
            "preparation-claim-read",
            "prepare",
            "persist-preparation",
            "claim-read",
            "authorize-cas",
            "send-prepared",
            "persist-preparation",
        ]);
        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        expect(preparedDelivery.sendPreparedJob).toHaveBeenCalledWith(job, preparation);
        expect(job.status).toBe("sent");
    });

    it("does not prepare a legacy receipt when its claim is lost before preparation", async () => {
        const dispatcher = createDispatchService();
        const job = createJob();
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([branchId]));
        const prepareJob = jest.fn().mockResolvedValue({
            snapshot: { snapshotHash: "must-not-prepare" },
            serializedSnapshot: "must-not-prepare",
        });
        const sendPreparedJob = jest.fn().mockResolvedValue(true);
        Object.assign(dispatcher.deliveryService, { prepareJob, sendPreparedJob });
        dispatcher.transaction.$queryRaw.mockResolvedValueOnce([{
            status: "canceled",
            claim_token: null,
        }]);

        await dispatcher.service.dispatchDueJobs();

        expect(prepareJob).not.toHaveBeenCalled();
        expect(sendPreparedJob).not.toHaveBeenCalled();
        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        expect(dispatcher.jobRepository.update).not.toHaveBeenCalled();
    });

    it.each([
        {
            name: "already stale synchronization",
            expectedDocumentSyncStatus: "pending" as const,
            expectedReason: "revision_or_business_state_changed",
        },
        {
            name: "revision capability is unverified",
            expectedDocumentSyncStatus: "completed" as const,
            expectedReason: "SERVICE_RECORD_DOCUMENT_SYNC_UNVERIFIED",
        },
    ])("rejects $name before receipt preparation", async ({
        expectedDocumentSyncStatus,
        expectedReason,
    }) => {
        const dispatcher = createDispatchService();
        const businessFingerprint = createHash("sha256").update("{}").digest("hex");
        const expectedContext = {
            branchId,
            clientId: 1,
            serviceRecordCaseId: "case-1",
            revisionId: "revision-1",
            revisionNumber: 1,
            businessFingerprint,
            plannedSessionCount: 1,
            plannedSessionDates: [{ sessionIndex: 1, serviceDate: "2026-09-10" }],
            documentSyncStatus: expectedDocumentSyncStatus,
            lifecycleStatus: "ACTIVE",
            formVersion: 1,
        };
        const job = createJob({
            payload: {
                memberId: "member-1",
                recipientName: "김산모",
                recipientPhone: "010-1234-5678",
                templateVariables: {},
                serviceRecordRevisionContext: expectedContext,
            },
        });
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([branchId]));
        const prepareJob = jest.fn().mockResolvedValue({
            snapshot: { snapshotHash: "must-not-prepare" },
            serializedSnapshot: "must-not-prepare",
        });
        const sendPreparedJob = jest.fn().mockResolvedValue(true);
        Object.assign(dispatcher.deliveryService, { prepareJob, sendPreparedJob });

        const currentCase = {
            id: "case-1",
            branchId,
            clientId: 1,
            requiredSessionCount: 1,
            plannedSessions: expectedContext.plannedSessionDates,
            currentRevisionId: "revision-1",
            currentUsableRevisionId: "revision-1",
            currentUsableDocumentVersion: 1,
            formVersion: 1,
            status: "ACTIVE",
        };
        const transaction = dispatcher.transaction as unknown as {
            $queryRaw: jest.Mock;
            service_record_case: { findUnique: jest.Mock };
            service_record_revision: { findUnique: jest.Mock };
        };
        transaction.service_record_case = {
            findUnique: jest.fn().mockResolvedValue(currentCase),
        };
        transaction.service_record_revision = {
            findUnique: jest.fn().mockResolvedValue({ revisionNumber: 1, payload: {} }),
        };
        let queryCount = 0;
        transaction.$queryRaw.mockImplementation(async () => {
            queryCount += 1;
            if (queryCount === 1) return [{ id: 1 }]; // client lock
            if (queryCount === 2) return [{ id: "case-1" }]; // case lock
            if (queryCount === 3 || queryCount === 4) return []; // assignments/days
            if (queryCount === 5) {
                return [{
                    payload: {
                        revisionId: "revision-1",
                        completeness: "complete",
                        manualReviewRequired: false,
                    },
                    payload_fingerprint: "b".repeat(64),
                    status: "completed",
                    progress_step: "sent",
                }];
            }
            throw new Error(`unexpected query ${queryCount}`);
        });

        await dispatcher.service.dispatchDueJobs();

        expect(prepareJob).not.toHaveBeenCalled();
        expect(sendPreparedJob).not.toHaveBeenCalled();
        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        expect(job.status).toBe("canceled");
        expect(job.cancelReason).toBe(expectedReason);
        expect(dispatcher.jobRepository.update).toHaveBeenCalledWith(job);
    });

    it("derives the observed document sync state from the locked revision job", async () => {
        const service = createDispatchService().service;
        const internals = service as unknown as ServiceInternals;
        const revisionPayload = {};
        const businessFingerprint = createHash("sha256").update("{}").digest("hex");
        const expectedContext = {
            branchId,
            clientId: 1,
            serviceRecordCaseId: "case-1",
            revisionId: "revision-1",
            revisionNumber: 1,
            businessFingerprint,
            plannedSessionCount: 1,
            plannedSessionDates: [{ sessionIndex: 1, serviceDate: "2026-09-10" }],
            documentSyncStatus: "pending" as const,
            lifecycleStatus: "ACTIVE",
            formVersion: 1,
        };
        const job = createJob({
            clientId: 1,
            payload: {
                memberId: "member-1",
                recipientName: "김산모",
                recipientPhone: "010-1234-5678",
                templateVariables: {},
                serviceRecordRevisionContext: expectedContext,
            },
        });
        const currentCase = {
            id: "case-1",
            branchId,
            clientId: 1,
            requiredSessionCount: 1,
            plannedSessions: expectedContext.plannedSessionDates,
            currentRevisionId: "revision-1",
            currentUsableRevisionId: "revision-1",
            currentUsableDocumentVersion: 1,
            formVersion: 1,
            status: "ACTIVE",
        };
        let rawQueryCount = 0;
        const transaction = {
            $queryRaw: jest.fn().mockImplementation(async () => {
                rawQueryCount += 1;
                if (rawQueryCount === 1) return [{ id: 1 }]; // client lock
                if (rawQueryCount === 2) return [{ id: "case-1" }]; // case lock
                if (rawQueryCount === 3 || rawQueryCount === 4) return []; // assignments/days
                return [{
                    payload: {
                        revisionId: "revision-1",
                        completeness: "complete",
                        manualReviewRequired: false,
                    },
                    payload_fingerprint: "b".repeat(64),
                    status: "completed",
                    progress_step: "sent",
                }];
            }),
            service_record_case: {
                findUnique: jest.fn().mockResolvedValue(currentCase),
            },
            service_record_revision: {
                findUnique: jest.fn().mockResolvedValue({ revisionNumber: 1, payload: revisionPayload }),
            },
        };

        const result = await internals.fenceServiceRecordRevisionBeforeProviderSend(
            job,
            transaction as unknown as Prisma.TransactionClient,
        );

        // The expected context says pending, but the locked durable job is
        // already completed. The previous implementation copied the expected
        // status into `observed` and incorrectly allowed the send.
        expect(result).toEqual({ kind: "stale", reason: "revision_or_business_state_changed" });
    });

    it("does not call the provider when cancellation invalidates a claim before the fence", async () => {
        const { service, deliveryService, jobRepository, transaction } = createDispatchService();
        const job = createJob();
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        jobRepository.claimPendingWithRuleFence.mockResolvedValue("claim-a");
        transaction.$queryRaw.mockResolvedValueOnce([{
            status: "canceled",
            claim_token: null,
        }]);

        await service.dispatchDueJobs();

        expect(deliveryService.sendJob).not.toHaveBeenCalled();
        expect(jobRepository.update).not.toHaveBeenCalled();
    });

    it("does not call the provider when a newer claim token replaced the active attempt", async () => {
        const { service, deliveryService, jobRepository, transaction } = createDispatchService();
        const job = createJob();
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        jobRepository.claimPendingWithRuleFence.mockResolvedValue("claim-a");
        transaction.$queryRaw.mockResolvedValueOnce([{ payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: "synthetic-trigger-prepared" } },
            status: "processing",
            claim_token: "claim-b",
        }]);

        await service.dispatchDueJobs();

        expect(deliveryService.sendJob).not.toHaveBeenCalled();
        expect(jobRepository.update).not.toHaveBeenCalled();
    });

    it("does not call the provider when cancellation wins the authorization CAS", async () => {
        const { service, deliveryService, jobRepository, transaction } = createDispatchService();
        const job = createJob();
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        jobRepository.claimPendingWithRuleFence.mockResolvedValue("claim-a");
        let authorizationReadStarted!: () => void;
        const authorizationRead = new Promise<void>((resolve) => {
            authorizationReadStarted = resolve;
        });
        let releaseAuthorizationRead!: () => void;
        const authorizationReadReleased = new Promise<void>((resolve) => {
            releaseAuthorizationRead = resolve;
        });
        let cancellationWon = false;
        let queryCount = 0;
        transaction.$queryRaw.mockImplementation(async () => {
            queryCount += 1;
            if (queryCount === 1) { return [{ payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: "synthetic-trigger-prepared" } }, status: "processing", claim_token: "claim-a" }]; }
            if (queryCount === 2) {
                authorizationReadStarted();
                await authorizationReadReleased;
                return [{ payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: "synthetic-trigger-prepared" } }, status: "processing", claim_token: "claim-a" }];
            }
            return cancellationWon ? [] : [{ id: job.id }];
        });

        const dispatchPromise = service.dispatchDueJobs();
        await authorizationRead;
        cancellationWon = true;
        // Release the mocked claim read only after the concurrent cancellation
        // has committed; the following CAS must therefore return no row.
        releaseAuthorizationRead();
        await dispatchPromise;

        expect(deliveryService.sendJob).not.toHaveBeenCalled();
        expect(jobRepository.update).toHaveBeenCalledTimes(1); // Only the pre-CAS snapshot write.
        expect(job.status).toBe("processing");
    });

    it("dispatchPendingJobNow claims and sends only the requested job, fetching through the required branch-scoped read", async () => {
        const { service, deliveryService, jobRepository, messageSenderApprovalService } =
            createDispatchService();
        const job = createJob({ id: "manual-job" });
        jobRepository.findByIdInBranch.mockResolvedValue(job);
        messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([branchId]));

        const result = await service.dispatchPendingJobNow(job.id, { expectedBranchId: job.branchId! });

        expect(jobRepository.findByIdInBranch).toHaveBeenCalledWith(job.branchId, job.id);
        expect(jobRepository.consumeDispatchSlotsAndFindDueJobs).not.toHaveBeenCalled();
        expect(jobRepository.claimPendingWithRuleFence).toHaveBeenCalledWith(
            job.id,
            job.branchId,
            expect.any(Object),
            expect.any(Date),
        );
        expect(deliveryService.sendJob).toHaveBeenCalledWith(job);
        expect(job.status).toBe("sent");
        expect(result.status).toBe("sent");
    });

    describe("service-record link token fence before the dispatching CAS", () => {
        const linkJob = (dedupeKey: string, payloadOverrides: Record<string, unknown> = {}) => createJob({
            id: "link-job",
            templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            employeeScheduleId: 10,
            dedupeKey,
            payload: {
                memberId: "employee:30",
                recipientName: "제공인력",
                recipientPhone: "010-1234-5678",
                buttonUrl: "https://mobile.test/service-record/efl_link",
                templateVariables: { serviceRecordUrl: "https://mobile.test/service-record/efl_link" },
                ...payloadOverrides,
            } as MessageTriggerJobEntity["payload"],
        });
        const isSql = (query: unknown, fragment: string) => {
            const strings = (query as { strings?: readonly string[] }).strings?.join("?") ?? "";
            return strings.includes(fragment);
        };
        /** Routes the authorization transaction's statements: the token read answers `tokenRows`. */
        const route = (transaction: { $queryRaw: jest.Mock }, tokenRows: unknown[], job: MessageTriggerJobEntity) => {
            const seen: string[] = [];
            transaction.$queryRaw.mockImplementation(async (query: unknown) => {
                if (isSql(query, "service_record_token")) { seen.push("token"); return tokenRows; }
                if (isSql(query, "SET status = 'canceled'")) { seen.push("cancel"); return [{ id: job.id }]; }
                if (isSql(query, "SET status = 'dispatching'")) { seen.push("dispatching"); return [{ id: job.id }]; }
                seen.push("claim");
                return [{ payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: "synthetic-trigger-prepared" } }, status: "processing", claim_token: "claim-a" }];
            });
            return seen;
        };

        it.each([
            ["a manual link job", "system:service_record_link:schedule:10:primary:manual:abc"],
            ["an agent retry copy of a failed link job", "agent-sms-retry:action-1"],
        ])("cancels %s whose token is revoked instead of dispatching it", async (_label, dedupeKey) => {
            const { service, deliveryService, jobRepository, transaction, messageSenderApprovalService } = createDispatchService();
            const job = linkJob(dedupeKey);
            jobRepository.findByIdInBranch.mockResolvedValue(job);
            messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([branchId]));
            const seen = route(transaction, [], job);

            const result = await service.dispatchPendingJobNow(job.id, { expectedBranchId: job.branchId! });

            expect(seen).toEqual(["claim", "claim", "token", "cancel"]);
            expect(seen).not.toContain("dispatching");
            expect(deliveryService.sendJob).not.toHaveBeenCalled();
            expect(result.status).toBe("canceled");
            expect(result.cancelReason).toBe("제공기록지 링크가 철회되어 발송하지 않았습니다");
        });

        it("dispatches as before when the token row is active (read after the job lock, before the CAS)", async () => {
            const { service, deliveryService, jobRepository, transaction, messageSenderApprovalService } = createDispatchService();
            const job = linkJob("agent-sms-retry:action-2");
            jobRepository.findByIdInBranch.mockResolvedValue(job);
            messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([branchId]));
            const seen = route(transaction, [{ id: "token-row" }], job);

            const result = await service.dispatchPendingJobNow(job.id, { expectedBranchId: job.branchId! });

            expect(seen).toEqual(["claim", "claim", "token", "dispatching"]);
            expect(deliveryService.sendJob).toHaveBeenCalledWith(job);
            expect(result.status).toBe("sent");
        });

        it("fails closed when the job carries no readable link", async () => {
            const { service, deliveryService, jobRepository, transaction, messageSenderApprovalService } = createDispatchService();
            const job = linkJob("agent-sms-retry:action-3", { buttonUrl: null, templateVariables: {} });
            jobRepository.findByIdInBranch.mockResolvedValue(job);
            messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([branchId]));
            const seen = route(transaction, [{ id: "token-row" }], job);

            const result = await service.dispatchPendingJobNow(job.id, { expectedBranchId: job.branchId! });

            expect(seen).toEqual(["claim", "claim", "cancel"]);
            expect(deliveryService.sendJob).not.toHaveBeenCalled();
            expect(result.status).toBe("canceled");
        });

        it("does not read the token table for other templates", async () => {
            const { service, jobRepository, transaction, messageSenderApprovalService } = createDispatchService();
            const job = createJob({ id: "other-job" });
            jobRepository.findByIdInBranch.mockResolvedValue(job);
            messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([branchId]));
            const seen = route(transaction, [], job);

            await service.dispatchPendingJobNow(job.id, { expectedBranchId: job.branchId! });

            expect(seen).not.toContain("token");
        });
    });

    it("dispatchPendingJobNow fails not-found when the job does not belong to the expected branch", async () => {
        const { service, deliveryService, jobRepository } = createDispatchService();
        jobRepository.findByIdInBranch.mockResolvedValue(null);

        await expect(
            service.dispatchPendingJobNow("manual-job", { expectedBranchId: "some-other-branch" }),
        ).rejects.toMatchObject({ response: { code: "RESOURCE_NOT_FOUND" } });

        expect(jobRepository.findByIdInBranch).toHaveBeenCalledWith("some-other-branch", "manual-job");
        expect(deliveryService.sendJob).not.toHaveBeenCalled();
    });

    // Send-time SMS automation safeguard: rule + recipient flag + branch switch.
    interface SafeguardWorld {
        ruleActive: boolean;
        /** Per client id; an id absent from the map answers `clientDefault`. */
        clientFlags: Map<number, boolean>;
        clientDefault: boolean;
        employeeEnabled: boolean;
        phoneClientDisabled: boolean;
        branchOn: boolean;
    }
    const attachSafeguard = (
        fx: ReturnType<typeof createDispatchService>,
        overrides: Partial<SafeguardWorld> = {},
    ) => {
        const world: SafeguardWorld = {
            ruleActive: true, clientFlags: new Map(), clientDefault: true, employeeEnabled: true,
            phoneClientDisabled: false, branchOn: true, ...overrides,
        };
        const models = {
            message_trigger_rule: { findFirst: jest.fn(async () => ({ isActive: world.ruleActive, branchId })) },
            message_trigger_rule_branch_override: { findFirst: jest.fn(async () => null) },
            client: {
                findFirst: jest.fn(async ({ where }: { where: { id?: number; smsAutomationEnabled?: boolean } }) => {
                    if (where.smsAutomationEnabled === false) return world.phoneClientDisabled ? { id: 1 } : null;
                    return {
                        smsAutomationEnabled: world.clientFlags.get(where.id ?? -1) ?? world.clientDefault,
                        phone: "010-1234-5678",
                    };
                }),
            },
            employee: { findFirst: jest.fn(async () => null) },
            user: { findMany: jest.fn(async () => []) },
        };
        const updateMany = jest.fn(async () => ({ count: 1 }));
        jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        for (const db of [fx.prisma, fx.transaction] as Array<Record<string, unknown>>) {
            Object.assign(db, models);
            db["message_trigger_job"] = { ...(db["message_trigger_job"] as object), updateMany };
            // The deleted-client raw-phone lookup finds no tombstone; every other raw query (the claim) keeps its fixture.
            const fixtureQueryRaw = db["$queryRaw"] as ((...args: unknown[]) => unknown) | undefined;
            db["$queryRaw"] = jest.fn(async (...args: unknown[]) => {
                const sql = (args[0] as { strings?: string[]; sql?: string } | undefined);
                const text = sql?.sql ?? sql?.strings?.join("?") ?? "";
                if (text.includes("deleted_at IS NOT NULL")) return [];
                return fixtureQueryRaw?.(...args);
            });
        }
        fx.messageAutomationActivationService.getTriggerDispatchEnabled.mockImplementation(async () => world.branchOn);
        const safeguard = new SmsAutomationSafeguardService(
            fx.prisma as never,
            fx.messageAutomationActivationService as never,
        );
        Object.assign(fx.service, { smsAutomationSafeguard: safeguard });
        return { world, models, updateMany };
    };
    const safeguardCancel = (level: string) => expect.objectContaining({
        where: { id: expect.any(String), status: "pending" },
        data: expect.objectContaining({ status: "canceled", cancelReason: `sms_automation_safeguard:${level}`, canceledByUser: false }),
    });

    describe("SMS automation safeguard at dispatch", () => {
        const agentJob = (overrides: Parameters<typeof createJob>[0] = {}) => createJob({
            id: "agent-job", ruleId: `agent-sms:${branchId}`, dedupeKey: "agent-sms:action-1",
            clientId: null, templateKey: MessageTriggerTemplateKey.INFO, ...overrides,
        });
        const adminDirectJob = () => createJob({
            id: "admin-direct", ruleId: "system:service_end_notice", clientId: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE,
            dedupeKey: "system:service_end_notice:client:7:manual:3f2b1c9e-0a4d-4b6e-9d11-5c7a8e2f4b10",
        });

        it("cancels a CLIENT rule job whose client flag is off, before any claim or provider call", async () => {
            const fx = createDispatchService();
            const { updateMany } = attachSafeguard(fx, { clientFlags: new Map([[1, false]]) });
            const job = createJob({ clientId: 1 });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);

            await fx.service.dispatchDueJobs();

            expect(updateMany).toHaveBeenCalledWith(safeguardCancel("recipient"));
            expect(fx.jobRepository.claimPendingWithRuleFence).not.toHaveBeenCalled();
            expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(job.status).toBe("canceled");
            expect(job.cancelReason).toBe("sms_automation_safeguard:recipient");
        });

        it("cancels the automatic service-record-link job of an employee whose flag is off (incident case)", async () => {
            const fx = createDispatchService();
            const { updateMany } = attachSafeguard(fx);
            fx.prisma.employee_schedule.findFirst.mockResolvedValue({
                primaryEmployee: { smsAutomationEnabled: false }, secondaryEmployee: null,
            });
            const job = createJob({
                id: "link-auto", ruleId: "system:service_record_link", employeeScheduleId: 10,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
                dedupeKey: "system:service_record_link:schedule:10:primary",
            });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);

            await fx.service.dispatchDueJobs();

            expect(updateMany).toHaveBeenCalledWith(safeguardCancel("recipient"));
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(job.status).toBe("canceled");
        });

        it("cancels a rule job whose rule was deactivated after the job was created", async () => {
            const fx = createDispatchService();
            const { updateMany } = attachSafeguard(fx, { ruleActive: false });
            const job = createJob();
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);

            await fx.service.dispatchDueJobs();

            expect(updateMany).toHaveBeenCalledWith(safeguardCancel("rule"));
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(job.status).toBe("canceled");
        });

        it("keeps an ordinary job blocked only by the branch switch pending", async () => {
            const fx = createDispatchService();
            const { updateMany } = attachSafeguard(fx, { branchOn: false });
            const job = createJob();
            fx.jobRepository.findByIdInBranch.mockResolvedValue(job);

            await fx.service.dispatchPendingJobNow(job.id, { expectedBranchId: branchId });

            expect(updateMany).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(job.status).toBe("pending");
        });

        it("does not send an agent-sms job dispatched now while the branch switch is off, and cancels it", async () => {
            const fx = createDispatchService();
            const { updateMany } = attachSafeguard(fx, { branchOn: false });
            const job = agentJob();
            fx.jobRepository.findByIdInBranch.mockResolvedValue(job);

            const result = await fx.service.dispatchPendingJobNow(job.id, { expectedBranchId: branchId });

            expect(updateMany).toHaveBeenCalledWith(safeguardCancel("branch"));
            expect(fx.jobRepository.claimPendingWithRuleFence).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(result.status).toBe("canceled");
            expect(result.cancelReason).toBe("sms_automation_safeguard:branch");
        });

        it("blocks an agent-sms job to a phone matching a client whose automation is off", async () => {
            const fx = createDispatchService();
            const { updateMany } = attachSafeguard(fx, { phoneClientDisabled: true });
            const job = agentJob();
            fx.jobRepository.findByIdInBranch.mockResolvedValue(job);

            await fx.service.dispatchPendingJobNow(job.id, { expectedBranchId: branchId });

            expect(updateMany).toHaveBeenCalledWith(safeguardCancel("recipient"));
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it("sends an agent-sms job when branch and recipient allow, without reading its intentionally inactive rule", async () => {
            const fx = createDispatchService();
            const { models } = attachSafeguard(fx, { ruleActive: false });
            const job = agentJob();
            fx.jobRepository.findByIdInBranch.mockResolvedValue(job);

            const result = await fx.service.dispatchPendingJobNow(job.id, { expectedBranchId: branchId });

            expect(models.message_trigger_rule.findFirst).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).toHaveBeenCalledWith(job);
            expect(result.status).toBe("sent");
        });

        it("sends an admin direct manual job with every level off, without consulting the safeguard", async () => {
            const fx = createDispatchService();
            const { models, updateMany } = attachSafeguard(fx, {
                ruleActive: false, clientDefault: false, phoneClientDisabled: true, branchOn: false,
            });
            const job = adminDirectJob();
            fx.jobRepository.findByIdInBranch.mockResolvedValue(job);

            const result = await fx.service.dispatchPendingJobNow(job.id, { expectedBranchId: branchId });

            expect(models.message_trigger_rule.findFirst).not.toHaveBeenCalled();
            expect(models.client.findFirst).not.toHaveBeenCalled();
            expect(updateMany).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).toHaveBeenCalledWith(job);
            expect(result.status).toBe("sent");
        });

        it("cancels in the authorize transaction when a flag flips off between claim and authorize: no send, no message_log", async () => {
            const fx = createDispatchService();
            const { world, updateMany } = attachSafeguard(fx);
            const job = createJob({ clientId: 1 });
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            fx.deliveryService.prepareJob.mockImplementation(async (prepared: MessageTriggerJobEntity) => {
                prepared.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = "synthetic-trigger-prepared";
                world.clientFlags.set(1, false); // admin turns the client off while the message is prepared
                return { serializedSnapshot: "synthetic-trigger-prepared", snapshot: { snapshotHash: "synthetic" } };
            });
            const statements: string[] = [];
            fx.transaction.$queryRaw.mockImplementation(async (query: unknown) => {
                const text = (query as { strings?: readonly string[] }).strings?.join("?") ?? "";
                if (text.includes("SET status = 'canceled'")) {
                    statements.push(`cancel:${(query as { values: unknown[] }).values[0]}`);
                    return [{ id: job.id }];
                }
                if (text.includes("SET status = 'dispatching'")) { statements.push("dispatching"); return [{ id: job.id }]; }
                return [{ payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: "synthetic-trigger-prepared" } }, status: "processing", claim_token: "claim-a" }];
            });

            await fx.service.dispatchDueJobs();

            expect(fx.jobRepository.claimPendingWithRuleFence).toHaveBeenCalled();
            expect(updateMany).not.toHaveBeenCalled();
            expect(statements).toEqual(["cancel:sms_automation_safeguard:recipient"]);
            expect(fx.deliveryService.sendPreparedJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(job.status).toBe("canceled");
            expect(job.cancelReason).toBe("sms_automation_safeguard:recipient");
        });

        it("does not let recipient-blocked jobs starve an eligible job: blocked ones are canceled, the next tick sends it", async () => {
            const fx = createDispatchService();
            const flags = new Map<number, boolean>();
            const blocked = Array.from({ length: 100 }, (_, index) => {
                flags.set(index + 1, false);
                return createJob({
                    id: `blocked-${index}`, clientId: index + 1,
                    scheduledFor: new Date(Date.now() - 60_000 - (100 - index) * 1000),
                });
            });
            flags.set(500, true);
            const eligible = createJob({ id: "eligible", clientId: 500, scheduledFor: new Date(Date.now() - 1000) });
            attachSafeguard(fx, { clientFlags: flags });
            const all = [...blocked, eligible];
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockImplementation(async (_eligibility: unknown, _now: Date, limit: number) =>
                all.filter((job) => job.status === "pending").slice(0, limit));

            await fx.service.dispatchDueJobs();
            expect(blocked.every((job) => job.status === "canceled")).toBe(true);
            expect(eligible.status).toBe("pending");
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();

            await fx.service.dispatchDueJobs();
            expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(1);
            expect(fx.deliveryService.sendJob).toHaveBeenCalledWith(eligible);
            expect(eligible.status).toBe("sent");
        });
    });

    describe("history resentByLogId", () => {
        const fixture = () => {
            const fx = createDispatchService();
            const failed = createLog({ id: 10 });
            failed.status = "failed";
            const sent = createLog({ id: 20 });
            Object.assign(fx.jobRepository, {
                findTerminalByBranch: jest.fn().mockResolvedValue([]),
                findHistoryPageByBranch: jest.fn().mockResolvedValue([]),
                findClientHistoryPageByBranch: jest.fn().mockResolvedValue([]),
            });
            (fx.prisma.client.findFirst as jest.Mock).mockResolvedValue({ id: 1, phone: "010-1234-5678" });
            Object.assign(fx.messageLogRepository, {
                findRecentByBranch: jest.fn().mockResolvedValue([failed, sent]),
                findHistoryPageByBranch: jest.fn().mockResolvedValue([failed, sent]),
                findClientHistoryPageByBranch: jest.fn().mockResolvedValue([failed, sent]),
            });
            Object.assign(fx.ruleRepository, { findAll: jest.fn().mockResolvedValue([]) });
            return { ...fx, failed, sent };
        };
        const allPages = async (fx: ReturnType<typeof fixture>) => [
            await fx.service.listHistory(branchId),
            (await fx.service.listHistoryPage(branchId)).items,
            (await fx.service.listClientHistoryPage(branchId, 1)).items,
        ];

        it("marks sent retry children on all three endpoints, never non-failed rows", async () => {
            const fx = fixture();
            fx.sent.variables = { retryOfLogId: "10" };
            fx.messageLogRepository.findRetryFamiliesInBranch.mockResolvedValue(new Map([[10, [fx.failed, fx.sent]]]));
            for (const rows of await allPages(fx)) {
                expect(rows.find((row) => row.id === 10)).toMatchObject({ resentByLogId: 20, retryBlockedByLogId: 20 });
                expect(rows.find((row) => row.id === 20)).toMatchObject({ resentByLogId: null, retryBlockedByLogId: null });
            }
            expect(fx.messageLogRepository.findRetryFamiliesInBranch.mock.calls).toEqual([
                [branchId, [10]], [branchId, [10]], [branchId, [10]],
            ]);
        });

        it("chooses the largest blocker across siblings and grandchildren despite a failed direct child", async () => {
            const fx = fixture();
            const child = createLog({ id: 30 });
            child.status = "failed";
            child.variables = { retryOfLogId: "10" };
            const grandchild = createLog({ id: 40 });
            grandchild.variables = { retryOfLogId: "30" };
            const sibling = createLog({ id: 50 });
            sibling.variables = { retryOfLogId: "10" };
            fx.messageLogRepository.findRetryFamiliesInBranch.mockResolvedValue(
                new Map([[10, [sibling, child, fx.failed, grandchild]]]),
            );
            for (const rows of await allPages(fx)) {
                expect(rows.find((row) => row.id === 10)).toMatchObject({ resentByLogId: 50, retryBlockedByLogId: 50 });
            }
        });

        it("allows another retry when every other family member failed", async () => {
            const fx = fixture();
            fx.sent.status = "failed";
            fx.messageLogRepository.findRetryFamiliesInBranch.mockResolvedValue(new Map([
                [10, [fx.failed, fx.sent]], [20, [fx.failed, fx.sent]],
            ]));
            for (const rows of await allPages(fx)) {
                expect(rows.every((row) => row.resentByLogId === null && row.retryBlockedByLogId === null)).toBe(true);
            }
        });

        it.each(["partial", "uncertain", "started", "provider_uncertain", "reconciled_delivered", "pending"])("disables without a resent label for blocker %s", async (kind) => {
            const fx = fixture();
            const blocker = createLog({ id: 30 });
            blocker.status = kind === "pending" ? "pending" : "failed";
            if (kind === "reconciled_delivered" || kind === "started") blocker.providerAcceptanceState = kind;
            else if (kind === "provider_uncertain") blocker.providerAcceptanceState = "uncertain";
            else if (kind !== "pending") blocker.variables = { retrySafety: kind };
            fx.messageLogRepository.findRetryFamiliesInBranch.mockResolvedValue(new Map([[10, [fx.failed, blocker]]]));
            for (const rows of await allPages(fx)) {
                expect(rows.find((row) => row.id === 10)).toMatchObject({ resentByLogId: null, retryBlockedByLogId: 30 });
            }
        });

        it.each(["reconciled_delivered", "partial", "uncertain", "started", "provider_uncertain"])("checks landed safety even for sent attempts: %s", async (kind) => {
            const fx = fixture();
            if (kind === "reconciled_delivered" || kind === "started") fx.sent.providerAcceptanceState = kind;
            else if (kind === "provider_uncertain") fx.sent.providerAcceptanceState = "uncertain";
            else fx.sent.variables = { retrySafety: kind };
            fx.messageLogRepository.findRetryFamiliesInBranch.mockResolvedValue(new Map([[10, [fx.failed, fx.sent]]]));
            for (const rows of await allPages(fx)) {
                expect(rows.find((row) => row.id === 10)).toMatchObject({
                    resentByLogId: kind === "reconciled_delivered" ? 20 : null,
                    retryBlockedByLogId: 20,
                });
            }
        });

        it.each(["partial", "sent"])("does not label a newer failed row resent when an older %s ancestor blocks", async (kind) => {
            const fx = fixture();
            fx.failed.status = kind === "sent" ? "sent" : "failed";
            fx.failed.variables = kind === "partial" ? { retrySafety: "partial" } : {};
            fx.sent.status = "failed";
            fx.sent.variables = { retryOfLogId: "10", retrySafety: "partial" };
            fx.messageLogRepository.findRetryFamiliesInBranch.mockResolvedValue(new Map([
                [10, [fx.failed, fx.sent]], [20, [fx.failed, fx.sent]],
            ]));
            for (const rows of await allPages(fx)) {
                expect(rows.find((row) => row.id === 20)).toMatchObject({ resentByLogId: null, retryBlockedByLogId: 10 });
            }
        });

        it("chooses landed and blocker maxima independently of family ordering", async () => {
            const fx = fixture();
            const landed = createLog({ id: 30 });
            const pending = createLog({ id: 40 });
            pending.status = "pending";
            const uncertain = createLog({ id: 50 });
            uncertain.variables = { retrySafety: "uncertain" };
            fx.messageLogRepository.findRetryFamiliesInBranch.mockResolvedValue(new Map([
                [10, [uncertain, landed, fx.failed, pending, fx.sent]],
            ]));
            for (const rows of await allPages(fx)) {
                expect(rows.find((row) => row.id === 10)).toMatchObject({ resentByLogId: 30, retryBlockedByLogId: 50 });
            }
        });

        it("keeps non-SMS rows unstamped even when failed", async () => {
            const fx = fixture();
            fx.failed.provider = "other";
            for (const rows of await allPages(fx)) {
                expect(rows.every((row) => row.resentByLogId === null && row.retryBlockedByLogId === null)).toBe(true);
            }
            expect(fx.messageLogRepository.findRetryFamiliesInBranch).not.toHaveBeenCalled();
        });

        it("keeps failed job rows out of the batch on merged client history", async () => {
            const fx = fixture();
            Object.assign(fx.jobRepository, {
                findClientHistoryPageByBranch: jest.fn().mockResolvedValue([createJob({ id: "failed-job", status: "failed", clientId: 1 })]),
            });
            const page = await fx.service.listClientHistoryPage(branchId, 1);
            expect(page.items.find((row) => row.id === "job:failed-job")).toMatchObject({ resentByLogId: null, retryBlockedByLogId: null, status: "failed" });
            expect(fx.messageLogRepository.findRetryFamiliesInBranch).toHaveBeenCalledWith(branchId, [10]);
        });

        it("preserves every page with null stamps and a warning when lookup fails", async () => {
            const fx = fixture();
            const warning = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
            fx.messageLogRepository.findRetryFamiliesInBranch.mockRejectedValue(new Error("db down"));
            for (const rows of await allPages(fx)) {
                expect(rows).toHaveLength(2);
                expect(rows.every((row) => row.resentByLogId === null && row.retryBlockedByLogId === null)).toBe(true);
            }
            expect(warning).toHaveBeenCalledWith("Failed to resolve retry families for message history");
            warning.mockRestore();
        });
    });

    // 규칙 메시지-04 / BJJ-444: manual, one-at-a-time resend of a '추가 정보 필요' job.
    describe("history resendBlockedBy", () => {
        const historyFixture = (
            safeguardOverrides: Parameters<typeof attachSafeguard>[1] = {},
            jobOverrides: Parameters<typeof createJob>[0] = {},
        ) => {
            const fx = createDispatchService();
            const { world } = attachSafeguard(fx, safeguardOverrides);
            const job = createJob({ id: "waiting-job", status: "needs_setup", cancelReason: "필수 정보 누락 (name)", clientId: 1, ...jobOverrides });
            Object.assign(fx.jobRepository, {
                findTerminalByBranch: jest.fn().mockResolvedValue([job]),
                findHistoryPageByBranch: jest.fn().mockResolvedValue([job]),
                findClientHistoryPageByBranch: jest.fn().mockResolvedValue([job]),
            });
            Object.assign(fx.ruleRepository, { findAll: jest.fn().mockResolvedValue([]) });
            (fx.prisma.client.findFirst as jest.Mock).mockImplementation(async ({ where }: { where: { id?: number; smsAutomationEnabled?: boolean } }) => {
                if (where.smsAutomationEnabled === false) return null;
                return { id: 1, phone: "010-1234-5678", smsAutomationEnabled: world.clientFlags.get(where.id ?? -1) ?? world.clientDefault };
            });
            return { ...fx, job };
        };
        const allRows = async (fx: ReturnType<typeof historyFixture>) => [
            ...(await fx.service.listHistory(branchId)),
            ...(await fx.service.listHistoryPage(branchId)).items,
            ...(await fx.service.listClientHistoryPage(branchId, 1)).items,
        ];

        it("is null on every history mapper when no safeguard level blocks a resend", async () => {
            const rows = await allRows(historyFixture());
            expect(rows).toHaveLength(3);
            for (const row of rows) expect(row).toMatchObject({ status: "needs_setup", resendBlockedBy: null });
        });

        it("names the recipient level when the client's automatic-SMS flag is off", async () => {
            const rows = await allRows(historyFixture({ clientFlags: new Map([[1, false]]) }));
            expect(rows).toHaveLength(3);
            for (const row of rows) {
                expect(row.resendBlockedBy).toBe("recipient");
                expect(row.resendBlockedRecipient).toEqual({ kind: "client", id: 1 });
            }
        });

        it("carries no recipient entity for a rule or branch block", async () => {
            for (const rows of [
                await allRows(historyFixture({ ruleActive: false })),
                await allRows(historyFixture({ branchOn: false })),
            ]) {
                for (const row of rows) expect(row).not.toHaveProperty("resendBlockedRecipient");
            }
        });

        it("checks the safeguard only for the rows of the returned slice, not the whole over-read window", async () => {
            const fx = historyFixture();
            const jobs = Array.from({ length: 7 }, (_, index) => createJob({
                id: `waiting-${index}`, status: "needs_setup", cancelReason: "필수 정보 누락 (name)", clientId: 1,
            }));
            (fx.jobRepository as unknown as Record<string, jest.Mock>)["findTerminalByBranch"]!.mockResolvedValue(jobs);

            const rows = await fx.service.listHistory(branchId, 2, 1);

            expect(rows.map((row) => row.triggerJobId)).toEqual(["waiting-1", "waiting-2"]);
            for (const row of rows) expect(row.resendBlockedBy).toBeNull();
            // The branch level is the last check a passing job reaches: one call per returned row only.
            expect(fx.messageAutomationActivationService.getTriggerDispatchEnabled).toHaveBeenCalledTimes(2);
        });

        it("skips the lookahead job of a history page and never checks more than five jobs at once", async () => {
            const fx = historyFixture();
            const jobs = Array.from({ length: 13 }, (_, index) => createJob({
                id: `waiting-${index}`, status: "needs_setup", cancelReason: "필수 정보 누락 (name)", clientId: 1,
            }));
            // 12 rows requested, 13 read: the 13th is the lookahead row and is not returned.
            (fx.jobRepository as unknown as Record<string, jest.Mock>)["findHistoryPageByBranch"]!.mockResolvedValue(jobs);
            let inFlight = 0;
            let maxInFlight = 0;
            fx.messageAutomationActivationService.getTriggerDispatchEnabled.mockImplementation(async () => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise((resolve) => setTimeout(resolve, 0));
                inFlight -= 1;
                return true;
            });

            const page = await fx.service.listHistoryPage(branchId, 12);

            expect(page.items).toHaveLength(12);
            expect(fx.messageAutomationActivationService.getTriggerDispatchEnabled).toHaveBeenCalledTimes(12);
            expect(maxInFlight).toBeGreaterThan(1);
            expect(maxInFlight).toBeLessThanOrEqual(5);
        });

        it("names the branch level when the branch trigger-dispatch switch is off", async () => {
            const rows = await allRows(historyFixture({ branchOn: false }));
            for (const row of rows) expect(row.resendBlockedBy).toBe("branch");
        });

        it("names the rule level when the automation rule is off", async () => {
            const rows = await allRows(historyFixture({ ruleActive: false }));
            for (const row of rows) expect(row.resendBlockedBy).toBe("rule");
        });

        it("gives non-needs_setup job rows no resendBlockedBy and never runs the safeguard for them", async () => {
            const fx = historyFixture({ branchOn: false }, { status: "failed" });
            const rows = await allRows(fx);
            expect(rows).toHaveLength(3);
            for (const row of rows) {
                expect(row.status).toBe("failed");
                expect(row).not.toHaveProperty("resendBlockedBy");
            }
            expect(fx.messageAutomationActivationService.getTriggerDispatchEnabled).not.toHaveBeenCalled();
        });

        it("is null for an admin-direct job, which bypasses the safeguard", async () => {
            const fx = historyFixture({ branchOn: false }, {
                ruleId: "system:service_end_notice", templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE,
                dedupeKey: "system:service_end_notice:client:7:manual:3f2b1c9e-0a4d-4b6e-9d11-5c7a8e2f4b10",
            });
            for (const row of await allRows(fx)) expect(row.resendBlockedBy).toBeNull();
        });

        it("falls back to null and still returns the list when the safeguard check throws", async () => {
            const fx = historyFixture();
            fx.messageAutomationActivationService.getTriggerDispatchEnabled.mockRejectedValue(new Error("db down"));
            const rows = await allRows(fx);
            expect(rows).toHaveLength(3);
            for (const row of rows) expect(row.resendBlockedBy).toBeNull();
        });
    });

    describe("ordinary client dispatch after a phone edit", () => {
        const due = new Date("2026-06-10T03:00:00Z");
        const oldPhone = "010-1234-5678";
        const newPhone = "010-9999-8888";

        beforeEach(() => jest.useFakeTimers().setSystemTime(due));
        afterEach(() => jest.useRealTimers());

        const phoneEditFixture = (
            shape: "dated" | "immediate" | "catch-up" = "dated",
            templateKey = MessageTriggerTemplateKey.SERVICE_INFO,
        ) => {
            const fx = createDispatchService();
            const serviceEnd = templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE;
            const oldClient = {
                id: 1, name: "이전 고객 이름", phone: oldPhone as string | null, type: null,
                startDate: new Date(shape === "catch-up" ? "2026-06-08" : "2026-06-10"),
                endDate: serviceEnd ? new Date("2026-06-10") : null,
                serviceEndNoticeSentAt: null, serviceRecordIncomplete: false, createdAt: new Date("2026-06-01"),
            };
            const client = { ...oldClient, name: "현재 고객 이름", phone: newPhone as string | null };
            const rule = shape === "immediate" ? createRule() : createRule({
                eventType: serviceEnd ? MessageTriggerEventType.SERVICE_END : MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.AFTER_DAYS,
                offsetDays: 0,
                templateKey,
            });
            const recipe = buildClientMessageRecipe(rule, oldClient, new Date(due.getTime() - 60_000))!;
            const job = Object.assign(MessageTriggerJobEntity.create({ ...recipe, branchId }),
                { id: "30000000-0000-4000-8000-000000000001" });
            if (shape === "catch-up") {
                job.payload.catchUp = {
                    batchId: `client:${oldClient.id}:${due.toISOString()}`, sequence: 1, intervalMinutes: 3,
                    originalScheduledFor: recipe.scheduledFor.toISOString(), predecessorDedupeKey: null,
                };
                job.scheduledFor = due;
                job.dedupeKey = buildMessageRecipeDedupeKey(rule.id, `client:${oldClient.id}`, due, rule.recipientType);
            }
            const findProviderLog = jest.fn().mockResolvedValue(null);
            Object.assign(fx.prisma, { message_log: { findFirst: findProviderLog } });
            fx.prisma.client.findFirst.mockImplementation(async ({ select }: { select: { serviceStatus?: boolean } }) =>
                select.serviceStatus ? { serviceStatus: "active" } : { phone: client.phone });
            const readRecipeSource = jest.spyOn(fx.service, "readClientAutomationSource").mockResolvedValue(client);
            fx.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            const writes: MessageTriggerJobEntity[] = [];
            fx.jobRepository.update.mockImplementation(async (written: MessageTriggerJobEntity) => {
                writes.push(structuredClone(written));
                return written;
            });
            const prepared: Array<{ payload: MessageTriggerJobEntity["payload"]; phone: string | null; writeCount: number }> = [];
            const preparedHolds: Array<MessageTriggerJobEntity["quietHold"]> = [];
            const prepare = fx.deliveryService.prepareJob.getMockImplementation()!;
            fx.deliveryService.prepareJob.mockImplementation(async (candidate: MessageTriggerJobEntity) => {
                prepared.push({ payload: structuredClone(candidate.payload), phone: candidate.recipientPhone, writeCount: writes.length });
                preparedHolds.push(structuredClone(candidate.quietHold));
                return prepare(candidate);
            });
            const sendToProvider = jest.fn();
            fx.deliveryService.sendJob.mockImplementation(async (candidate: MessageTriggerJobEntity) => {
                sendToProvider(candidate.payload.recipientPhone?.trim() || candidate.recipientPhone);
                return true;
            });
            return { ...fx, client, job, rule, recipe, readRecipeSource, findProviderLog, writes, prepared, preparedHolds, sendToProvider };
        };

        it.each([
            ["dated", "both stale"],
            ["immediate", "both stale"],
            ["catch-up", "both stale"],
            ["dated", "payload stale"],
            ["dated", "column stale"],
        ] as const)("rewrites the claimed %s job and sends only to the current phone (%s)", async (shape, storedReceiver) => {
            const fx = phoneEditFixture(shape);
            const { job, client, rule } = fx;
            if (storedReceiver === "payload stale") job.recipientPhone = newPhone;
            if (storedReceiver === "column stale") job.payload.recipientPhone = "  ";
            const { scheduledFor, dedupeKey } = job;
            const expected = {
                ...buildClientMessageRecipe(rule, client, fx.recipe.scheduledFor)!.payload,
                ...(job.payload.catchUp ? { catchUp: job.payload.catchUp } : {}),
            };

            await fx.service.dispatchDueJobs();

            expect(fx.sendToProvider.mock.calls).toEqual([[newPhone]]);
            expect(fx.prisma.client.findFirst).toHaveBeenCalledWith({
                where: { id: client.id, branchId, deletedAt: null }, select: { phone: true },
            });
            expect(fx.findProviderLog).toHaveBeenCalledTimes(1);
            expect(fx.findProviderLog).toHaveBeenCalledWith({
                where: { branchId, triggerJobId: job.id, provider: "aligo_sms" }, select: { id: true },
            });
            expect(fx.writes[0]).toMatchObject({
                status: "processing", claimToken: "claim-a", recipientPhone: newPhone, scheduledFor, dedupeKey,
            });
            expect(fx.writes[0]!.payload).toEqual(expected);
            expect(fx.prepared).toEqual([{ payload: expected, phone: newPhone, writeCount: 1 }]);
            expect(job.status).toBe("sent");
        });

        const expectUnchangedDispatch = async (fx: ReturnType<typeof phoneEditFixture>, job = fx.job) => {
            const stored = structuredClone(job.payload);
            const receiver = stored.recipientPhone?.trim() || job.recipientPhone;
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);

            await fx.service.dispatchDueJobs();

            expect(fx.sendToProvider.mock.calls).toEqual([[receiver]]);
            expect(fx.prepared).toEqual([{ payload: stored, phone: job.recipientPhone, writeCount: 0 }]);
            expect(fx.findProviderLog).not.toHaveBeenCalled();
            expect(fx.readRecipeSource).not.toHaveBeenCalled();
            expect(job.status).toBe("sent");
        };

        const expectStatusThenPhoneReads = (fx: ReturnType<typeof phoneEditFixture>) => {
            const where = { id: fx.client.id, branchId, deletedAt: null };
            expect(fx.prisma.client.findFirst.mock.calls).toEqual([
                [{ where, select: { serviceStatus: true } }],
                [{ where, select: { phone: true } }],
            ]);
        };

        it.each([
            ["same phone", oldPhone],
            ["formatting-only edit", "01012345678"],
            ["both unnormalized raw strings match", " fixture extension "],
        ])("dispatches as before for %s", async (_label, phone) => {
            const fx = phoneEditFixture();
            fx.client.phone = phone;
            if (phone === " fixture extension ") fx.job.payload.recipientPhone = "fixture extension";
            await expectUnchangedDispatch(fx);
            expectStatusThenPhoneReads(fx);
        });

        it("rewrites and sends to the current phone when both unnormalized raw strings differ", async () => {
            const fx = phoneEditFixture();
            const storedPhone = "02-12";
            const currentPhone = "02-34";
            fx.job.recipientPhone = storedPhone;
            fx.job.payload.recipientPhone = storedPhone;
            fx.client.phone = currentPhone;

            await fx.service.dispatchDueJobs();

            expect(fx.sendToProvider.mock.calls).toEqual([[currentPhone]]);
            expect(fx.writes[0]).toMatchObject({
                status: "processing", claimToken: "claim-a", recipientPhone: currentPhone,
                payload: { recipientPhone: currentPhone },
            });
            expect(fx.job.status).toBe("sent");
        });

        it("leaves a client row that was not found to the existing safeguard", async () => {
            const fx = phoneEditFixture();
            fx.prisma.client.findFirst.mockResolvedValue(null);
            await expectUnchangedDispatch(fx);
            expectStatusThenPhoneReads(fx);
        });

        const applyExistingPreparation = (fx: ReturnType<typeof phoneEditFixture>) => {
            fx.findProviderLog.mockResolvedValue({ id: 123 });
        };

        const applyQuietPreparation = (fx: ReturnType<typeof phoneEditFixture>) => {
            const hold = {
                originalScheduledFor: fx.job.scheduledFor, releaseAt: due,
                policyRevision: "fixture-policy", reason: "message_quiet_hours:DEFER",
            };
            const draft = {
                id: 123, branchId, triggerJobId: fx.job.id, provider: "aligo_sms", status: "pending", errorMessage: null,
                attempts: 0, nextRetryAt: null, updatedAt: due, providerAcceptanceState: "prepared",
                providerAcceptanceKey: buildSmsProviderAcceptanceKey("automation", `${branchId}:${fx.job.id}`),
                providerAcceptanceFingerprint: "original-quiet-fingerprint", providerAcceptedAt: null, aligoMid: null,
                providerCallStartedAt: null as Date | null, variables: messageQuietHoldVariables(hold),
            };
            const logs = [draft];
            fx.job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = "original-quiet-prepared";
            const current = { scheduledFor: fx.job.scheduledFor, nextAttemptAt: due as Date | null,
                recipientPhone: fx.job.recipientPhone, payload: structuredClone(fx.job.payload) };
            const draftWrite = jest.fn(async ({ data }: { data: Prisma.message_logUpdateManyMutationInput }) => {
                Object.assign(draft, data);
                return { count: 1 };
            });
            const recipeWrite = jest.fn(async ({ data }: { data: Prisma.message_trigger_jobUpdateManyMutationInput }) => {
                Object.assign(current, { recipientPhone: data.recipientPhone, payload: structuredClone(data.payload) });
                fx.writes.push({ ...fx.job, ...current } as MessageTriggerJobEntity);
                return { count: 1 };
            });
            const readClaim = jest.fn().mockImplementation(async () => [current]);
            const readLogs = jest.fn().mockImplementation(async () => logs);
            const raw = fx.transaction.$queryRaw.getMockImplementation()!;
            fx.transaction.$queryRaw.mockImplementation((sql: Prisma.Sql) => {
                if (sql.sql.includes('SELECT scheduled_for AS "scheduledFor"')) return readClaim();
                if (sql.sql.includes("FROM message_log WHERE branch_id")) return readLogs();
                return raw(sql);
            });
            Object.assign(fx.transaction, { message_log: { updateMany: draftWrite } });
            Object.assign(fx.transaction.message_trigger_job, { findFirst: jest.fn().mockResolvedValue(current), updateMany: recipeWrite });
            const rootWrite = jest.fn(() => { throw new Error("Job recipe write escaped the transaction"); });
            Object.assign(fx.prisma.message_trigger_job, { updateMany: rootWrite });
            const rollback = jest.fn();
            fx.prisma.$transaction.mockImplementation(async (work: (tx: typeof fx.transaction) => Promise<unknown>) => {
                const before = structuredClone(current);
                const draftBefore = structuredClone(draft);
                try { return await work(fx.transaction); }
                catch (error) { rollback(); Object.assign(current, before); Object.assign(draft, draftBefore); throw error; }
            });
            const repository = new SbMessageTriggerJobRepository(fx.prisma as never);
            const lock = jest.fn(repository.lockClaimedQuietJob.bind(repository));
            const write = jest.fn((job: MessageTriggerJobEntity, tx: Prisma.TransactionClient) => {
                expect(tx).toBe(fx.transaction);
                return repository.updateClaimedRecipe(job, tx);
            });
            Object.assign(fx.jobRepository, {
                readQuietHold: jest.fn().mockResolvedValue(hold), lockClaimedQuietJob: lock, updateClaimedRecipe: write,
            });
            const template = jest.fn().mockResolvedValue({ content: "{{name}} 안내", updatedAt: new Date(0) });
            const sms = new SmsTriggerDeliveryService({} as never, { getByKeyForBranch: template } as never, {} as never);
            const rebind = jest.spyOn(sms, "refreshClaimedQuietAttempt");
            Object.assign(fx.service, { smsDelivery: sms });
            fx.findProviderLog.mockResolvedValue(draft);
            return { draft, logs, hold, current, readClaim, readLogs, recipeWrite, draftWrite, rootWrite, lock, write, rebind, rollback, template };
        };

        const expectQuietRebind = (fx: ReturnType<typeof phoneEditFixture>,
            quiet: ReturnType<typeof applyQuietPreparation>, phone: string) => {
            const rebuilt = buildClientMessageRecipe(fx.rule, fx.client, fx.recipe.scheduledFor)!.payload;
            expect(fx.sendToProvider.mock.calls).toEqual([[phone]]);
            expect(quiet.rebind).toHaveBeenCalledTimes(1);
            const order = [quiet.lock, quiet.readLogs, quiet.recipeWrite, quiet.draftWrite].map(mock => mock.mock.invocationCallOrder[0]!);
            expect(order).toEqual([...order].sort((a, b) => a - b));
            expect(quiet.rootWrite).not.toHaveBeenCalled();
            expect(quiet.draft).toMatchObject({ id: 123, triggerJobId: fx.job.id, status: "pending", providerAcceptanceState: "prepared",
                messageBody: "현재 고객 이름 안내", errorMessage: null, receiver: phone, variables: messageQuietHoldVariables(quiet.hold) });
            expect(quiet.draft.providerAcceptanceFingerprint).not.toBe("original-quiet-fingerprint");
            expect(fx.writes[0]).toMatchObject({ status: "processing", claimToken: "claim-a", recipientPhone: phone, payload: rebuilt });
            expect(fx.prepared).toEqual([{ payload: rebuilt, phone, writeCount: 1 }]);
            expect(fx.preparedHolds).toEqual([quiet.hold]);
            expect(fx.job.status).toBe("sent");
        };

        const expectPhoneChangeCancellation = async (fx: ReturnType<typeof phoneEditFixture>) => {
            await fx.service.dispatchDueJobs();

            expect(fx.job).toMatchObject({
                status: "canceled", cancelReason: "고객 전화번호가 변경되어 이전 번호로 발송하지 않았습니다",
            });
            expect(fx.writes).toEqual([expect.objectContaining({
                status: "canceled", cancelReason: "고객 전화번호가 변경되어 이전 번호로 발송하지 않았습니다",
                claimToken: "claim-a",
            })]);
            expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(fx.sendToProvider).not.toHaveBeenCalled();
        };

        it.each(["missing phone", "different slot", "newer sibling"] as const)("cancels on a phone mismatch with a %s", async (cause) => {
            const fx = phoneEditFixture();
            if (cause === "missing phone") fx.client.phone = null;
            if (cause === "different slot") fx.client.startDate = new Date("2026-06-11");
            if (cause === "newer sibling") fx.jobRepository.hasNewerClientRuleSibling.mockResolvedValue(true);
            await expectPhoneChangeCancellation(fx);
        });

        it("rebinds the quiet draft and sends once to the new client phone", async () => {
            const fx = phoneEditFixture();
            const quiet = applyQuietPreparation(fx);

            await fx.service.dispatchDueJobs();

            expectQuietRebind(fx, quiet, newPhone);
        });

        it("rebinds the quiet draft and sends the current name when only content changed", async () => {
            const fx = phoneEditFixture();
            fx.client.phone = oldPhone;
            const quiet = applyQuietPreparation(fx);

            await fx.service.dispatchDueJobs();

            expectQuietRebind(fx, quiet, oldPhone);
            expect(fx.prepared[0]?.payload.templateVariables["name"]).toBe("현재 고객 이름");
        });

        it("cancels an occurrence hold with a prepared log if the phone changed", async () => {
            const fx = phoneEditFixture();
            applyExistingPreparation(fx);
            await expectPhoneChangeCancellation(fx);
            expect(fx.findProviderLog).toHaveBeenCalledTimes(1);
            expect(fx.readRecipeSource).not.toHaveBeenCalled();
        });

        const unsafeRetrySafetyCases = new Map<string, string>(
            ["partial", "uncertain", "delivered", "manual-provider-rejected"].map(value => [`unsafe retrySafety ${value}`, value]),
        );
        it.each([
            "started", "second provider log", "missing log", "wrong job", "wrong branch", "wrong provider", "wrong acceptance key",
            "missing fingerprint", ...unsafeRetrySafetyCases.keys(), "original time", "release time", "policy revision", "early next attempt",
            "missing next attempt", "changed stored schedule", "other existing log", "not pending", "log attempts", "log retry time",
            "acceptance state", "accepted at", "provider id", "malformed hold",
        ])("leaves a protected quiet draft untouched: %s", async failure => {
            const fx = phoneEditFixture();
            const quiet = applyQuietPreparation(fx);
            const { draft, current, logs } = quiet;
            if (failure === "started") draft.providerCallStartedAt = due;
            if (failure === "second provider log") logs.push({ ...draft, id: 124 });
            if (failure === "missing log") logs.length = 0;
            if (failure === "wrong job") draft.triggerJobId = "other-job";
            if (failure === "wrong branch") draft.branchId = "other-branch";
            if (failure === "wrong provider") draft.provider = "other-provider";
            if (failure === "wrong acceptance key") draft.providerAcceptanceKey = "another-job";
            if (failure === "missing fingerprint") draft.providerAcceptanceFingerprint = " ";
            const retrySafety = unsafeRetrySafetyCases.get(failure);
            if (retrySafety !== undefined) draft.variables["retrySafety"] = retrySafety;
            if (failure === "original time") draft.variables["quietHoursOriginalScheduledFor"] = new Date(0).toISOString();
            if (failure === "release time") draft.variables["quietHoursReleaseAt"] = new Date(due.getTime() + 1000).toISOString();
            if (failure === "policy revision") draft.variables["quietHoursPolicyRevision"] = "different-policy";
            if (failure === "early next attempt") current.nextAttemptAt = new Date(due.getTime() - 1);
            if (failure === "missing next attempt") current.nextAttemptAt = null;
            if (failure === "changed stored schedule") current.scheduledFor = new Date(due.getTime() - 1);
            if (failure === "other existing log") current.payload.existingMessageLogId = 999;
            if (failure === "not pending") draft.status = "failed";
            if (failure === "log attempts") draft.attempts = 1;
            if (failure === "log retry time") Object.assign(draft, { nextRetryAt: due });
            if (failure === "acceptance state") draft.providerAcceptanceState = "started";
            if (failure === "accepted at") Object.assign(draft, { providerAcceptedAt: due });
            if (failure === "provider id") Object.assign(draft, { aligoMid: "already-handed-off" });
            if (failure === "malformed hold") draft.variables = {};
            const beforeLogs = structuredClone(logs);
            const beforeRecipe = structuredClone(current);
            const refresh = fx.service as unknown as { refreshClaimedClientRecipient(job: MessageTriggerJobEntity): Promise<boolean> };
            const result = jest.spyOn(refresh, "refreshClaimedClientRecipient");

            await expectPhoneChangeCancellation(fx);

            expect(await result.mock.results[0]!.value).toBe(false);
            expect(quiet.rollback).toHaveBeenCalledTimes(1);
            expect(quiet.write).not.toHaveBeenCalled();
            expect(quiet.draftWrite).not.toHaveBeenCalled();
            expect(logs).toEqual(beforeLogs);
            expect(current).toEqual(beforeRecipe);
        });

        it.each(["missing phone", "different slot", "newer sibling", "missing rule"])(
            "cancels a held phone mismatch without touching the draft when the message has a %s", async cause => {
                const fx = phoneEditFixture();
                const quiet = applyQuietPreparation(fx);
                const before = structuredClone(quiet.draft);
                if (cause === "missing phone") fx.client.phone = null;
                if (cause === "different slot") fx.client.startDate = new Date("2026-06-11");
                if (cause === "newer sibling") fx.jobRepository.hasNewerClientRuleSibling.mockResolvedValue(true);
                if (cause === "missing rule") fx.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(null);

                await expectPhoneChangeCancellation(fx);

                expect(quiet.lock).not.toHaveBeenCalled();
                expect(quiet.draft).toEqual(before);
            },
        );

        it.each(["claim disappeared", "deadline at job lock", "deadline at draft lock", "job CAS", "draft CAS"] as const)(
            "rolls back the rebind and returns false on lost fence: %s", async failure => {
                const fx = phoneEditFixture();
                const quiet = applyQuietPreparation(fx);
                const { current, draft } = quiet;
                const beforeRecipe = structuredClone(current);
                const beforeDraft = structuredClone(draft);
                if (failure === "claim disappeared") quiet.readClaim.mockResolvedValueOnce([]);
                const afterDeadline = () => jest.setSystemTime(new Date(due.getTime() + 86_400_000));
                if (failure === "deadline at job lock") quiet.readClaim.mockImplementationOnce(async () => { afterDeadline(); return [current]; });
                if (failure === "deadline at draft lock") quiet.readLogs.mockImplementationOnce(async () => { afterDeadline(); return [draft]; });
                if (failure === "job CAS") quiet.recipeWrite.mockResolvedValueOnce({ count: 0 });
                if (failure === "draft CAS") quiet.draftWrite.mockResolvedValueOnce({ count: 0 });
                const refresh = jest.spyOn(fx.service as unknown as {
                    refreshClaimedClientRecipient(job: MessageTriggerJobEntity): Promise<boolean>;
                }, "refreshClaimedClientRecipient");

                await fx.service.dispatchDueJobs();

                expect(await refresh.mock.results[0]!.value).toBe(false);
                expect(quiet.readLogs).toHaveBeenCalledTimes(failure === "claim disappeared" || failure === "deadline at job lock" ? 0 : 1);
                expect(quiet.recipeWrite).toHaveBeenCalledTimes(failure === "job CAS" || failure === "draft CAS" ? 1 : 0);
                expect(quiet.draftWrite).toHaveBeenCalledTimes(failure === "draft CAS" ? 1 : 0);
                expect(quiet.rootWrite).not.toHaveBeenCalled();
                expect(fx.jobRepository.update).not.toHaveBeenCalled();
                expect(current).toEqual(beforeRecipe);
                expect(draft).toEqual(beforeDraft);
                expect(fx.job.payload).toEqual(beforeRecipe.payload);
                expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
                expect(fx.sendToProvider).not.toHaveBeenCalled();
            },
        );

        it.each([
            ["missing variable", "needs_setup", "필수 정보 누락 (requiredFixtureValue)"],
            ["branch snapshot", "needs_setup", "템플릿을 찾을 수 없습니다"],
            ["render skip", "canceled", "메시지 발송 건너뜀: render refused"],
            ["template deferral", "pending", null],
        ])("rolls back the rebind on %s before applying the preparation outcome", async (failure, status, reason) => {
            const fx = phoneEditFixture();
            const quiet = applyQuietPreparation(fx);
            if (failure === "missing variable") quiet.template.mockResolvedValueOnce({
                content: "{{name}}", requiredVariables: [{ key: "requiredFixtureValue", required: true }],
            });
            if (failure === "branch snapshot") quiet.template.mockRejectedValueOnce(new BranchSystemTemplateSnapshotError(branchId));
            if (failure === "render skip") quiet.template.mockRejectedValueOnce(new SmsTriggerDeliverySkipError("fixture", "render refused"));
            if (failure === "template deferral") quiet.template.mockRejectedValueOnce(
                new Prisma.PrismaClientKnownRequestError("fixture template unavailable", { code: "P1001", clientVersion: "test" }));
            const beforeRecipe = structuredClone(quiet.current);
            const beforeDraft = structuredClone(quiet.draft);

            await fx.service.dispatchDueJobs();

            expect(quiet.write).toHaveBeenCalledTimes(1);
            expect(quiet.draftWrite).not.toHaveBeenCalled();
            expect(quiet.current).toEqual(beforeRecipe);
            expect(quiet.draft).toEqual(beforeDraft);
            expect(fx.jobRepository.update).toHaveBeenCalledTimes(1);
            expect(fx.jobRepository.update).toHaveBeenCalledWith(expect.objectContaining({
                status, cancelReason: reason, payload: beforeRecipe.payload, recipientPhone: oldPhone, claimToken: "claim-a",
            }));
            if (failure === "template deferral") expect(fx.job).toMatchObject({
                attempts: 1, nextAttemptAt: new Date(due.getTime() + defaultMessageAutomationPolicy().triggerRetryIntervalMinutes * 60_000),
            });
            expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(fx.sendToProvider).not.toHaveBeenCalled();
        });

        it.each(["prepared log", "missing phone", "newer sibling"] as const)(
            "persists the base-compatible service-end phone cancellation with a %s",
            async (cause) => {
                const fx = phoneEditFixture("dated", MessageTriggerTemplateKey.SERVICE_END_NOTICE);
                if (cause === "prepared log") applyExistingPreparation(fx);
                if (cause === "missing phone") fx.client.phone = null;
                if (cause === "newer sibling") fx.jobRepository.hasNewerClientRuleSibling.mockResolvedValue(true);

                await fx.service.dispatchDueJobs();

                // This reason must stay in ordinaryRematerializationReasons at the rollout base (60f1193cc).
                expect(fx.writes).toEqual([expect.objectContaining({
                    status: "canceled", cancelReason: "Client data changed", claimToken: "claim-a",
                })]);
                expect(fx.jobRepository.hasNewerClientRuleSibling).toHaveBeenCalledTimes(cause === "newer sibling" ? 1 : 0);
                expect(fx.sendToProvider).not.toHaveBeenCalled();
            },
        );

        it("dispatches an occurrence hold as before if the phone stayed the same", async () => {
            const fx = phoneEditFixture();
            fx.client.phone = oldPhone;
            applyExistingPreparation(fx);
            await expectUnchangedDispatch(fx);
        });

        it.each(["dated", "catch-up", "missing client", "missing rule", "different slot"] as const)(
            "releases a same-phone quiet hold through its original draft: %s", async shape => {
                const fx = phoneEditFixture(shape === "catch-up" ? shape : "dated");
                fx.client.phone = oldPhone;
                fx.client.name = fx.job.payload.clientName!;
                const quiet = applyQuietPreparation(fx);
                if (shape === "missing client") fx.prisma.client.findFirst.mockResolvedValue(null);
                if (shape === "missing rule") fx.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(null);
                if (shape === "different slot") fx.client.startDate = new Date("2026-06-11");
                const payload = structuredClone(fx.job.payload);
                const draft = structuredClone(quiet.draft);

                await fx.service.dispatchDueJobs();

                expect(fx.sendToProvider.mock.calls).toEqual([[oldPhone]]);
                expect(fx.prepared).toEqual([{ payload, phone: oldPhone, writeCount: 0 }]);
                expect(fx.preparedHolds).toEqual([quiet.hold]);
                expect(quiet.lock).not.toHaveBeenCalled();
                expect(quiet.draft).toEqual(draft);
                expect(fx.job.status).toBe("sent");
            },
        );

        it("stops before preparation when the rebuild write returns another owner's claim", async () => {
            const fx = phoneEditFixture();
            fx.jobRepository.update.mockResolvedValueOnce({ ...fx.job, status: "processing", claimToken: "claim-b" });

            await fx.service.dispatchDueJobs();

            expect(fx.jobRepository.update).toHaveBeenCalledTimes(1);
            expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(fx.sendToProvider).not.toHaveBeenCalled();
        });

        it("stops before preparation when the rebuild write returns the same claim token with a different deadline", async () => {
            const fx = phoneEditFixture();
            fx.jobRepository.update.mockImplementationOnce(async (written: MessageTriggerJobEntity) => ({
                ...written, processingDeadlineAt: due,
            }));

            await fx.service.dispatchDueJobs();

            expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(fx.sendToProvider).not.toHaveBeenCalled();
            expect(fx.jobRepository.update).toHaveBeenCalledTimes(1);
        });

        it("leaves a sealed job's phone and payload to the existing authority gate", async () => {
            const fx = phoneEditFixture();
            fx.job.payload.agentAutomationSeal = { private: "synthetic-seal" } as never;
            const payload = structuredClone(fx.job.payload);
            const authority = fx.service as unknown as {
                authorizeClaimedJobBeforePreparation: () => Promise<{ kind: "stale"; reason: string }>;
            };
            jest.spyOn(authority, "authorizeClaimedJobBeforePreparation").mockResolvedValue({ kind: "stale", reason: "sealed refusal" });

            await fx.service.dispatchDueJobs();

            expect(fx.job).toMatchObject({ recipientPhone: oldPhone, status: "canceled", cancelReason: "sealed refusal" });
            expect(fx.job.payload).toEqual(payload);
            expect(fx.prisma.client.findFirst.mock.calls).toEqual([[{
                where: { id: fx.client.id, branchId, deletedAt: null }, select: { serviceStatus: true },
            }]]);
            expect(fx.readRecipeSource).not.toHaveBeenCalled();
            expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(fx.sendToProvider).not.toHaveBeenCalled();
        });

        it.each([
            ["caregiver", { employeeScheduleId: 10, recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE }],
            ["manual", { ruleId: `${MANUAL_SMS_RULE_PREFIX}fixture` }],
        ] as const)("dispatches a %s message to its original recipient", async (_label, overrides) => {
            const fx = phoneEditFixture();
            await expectUnchangedDispatch(fx, createJob(overrides));
            expect(fx.prisma.client.findFirst).not.toHaveBeenCalled();
        });

        it("dispatches an employee assignment to the employee's original phone", async () => {
            const fx = phoneEditFixture();
            const schedule = createEmployeeSchedule();
            const rule = createRule({
                eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            });
            const job = MessageTriggerJobEntity.create({ ...buildEmployeeAssignmentMessageRecipe(rule, schedule, due)!, branchId });
            fx.claimedJobRead.mockResolvedValue(job);
            fx.prisma.employee_schedule.findFirst.mockResolvedValue(schedule);

            await expectUnchangedDispatch(fx, job);

            expect(fx.prisma.client.findFirst).not.toHaveBeenCalled();
        });
    });

    describe("resendNeedsSetupJob", () => {
        const SETUP_REASON = "필수 정보 누락 (name)";
        const DAY_MS = 24 * 60 * 60 * 1000;

        const resendFixture = (jobOverrides: Parameters<typeof createJob>[0] = {}) => {
            const dispatcher = createDispatchService();
            const client = { id: 1, name: "현재 산모", phone: "010-9999-8888", type: null,
                startDate: new Date("2026-10-01"), endDate: new Date("2026-10-20"),
                serviceEndNoticeSentAt: null, serviceRecordIncomplete: false, createdAt: new Date("2026-06-01") };
            const rule = createRule({ id: jobOverrides.ruleId ?? "rule-1" });
            dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
            jest.spyOn(dispatcher.service, "readClientAutomationSource").mockResolvedValue(client);
            jest.spyOn(dispatcher.service, "readClientAutomationSchedules").mockResolvedValue([]);
            const scheduledFor = jobOverrides.scheduledFor ?? new Date(Date.now() - 3 * DAY_MS);
            const recipe = buildClientMessageRecipe(rule, client, scheduledFor)!;
            const job = createJob({
                id: "waiting-job", status: "needs_setup", cancelReason: SETUP_REASON, attempts: 1,
                scheduledFor, dedupeKey: recipe.dedupeKey, ...jobOverrides,
            });
            job.claimToken = "claim-old";
            dispatcher.jobRepository.findByIdInBranch.mockResolvedValue(job);
            dispatcher.messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([branchId]));
            const writtenStatuses: string[] = [];
            const writes: Array<{ status: string; cancelReason: string | null }> = [];
            dispatcher.jobRepository.update.mockImplementation(async (written: MessageTriggerJobEntity) => {
                writtenStatuses.push(written.status);
                writes.push({ status: written.status, cancelReason: written.cancelReason });
            });
            return { ...dispatcher, job, client, rule, writtenStatuses, writes };
        };
        const linkJobOverrides = (): Parameters<typeof createJob>[0] => ({
            ruleId: "system:service_record_link", employeeScheduleId: 10,
            templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            dedupeKey: "system:service_record_link:schedule:10:primary",
            payload: { memberId: "employee:30", recipientName: "제공인력", recipientPhone: "010-1234-5678",
                buttonUrl: "https://mobile.test/service-record/efl_link",
                templateVariables: { serviceRecordUrl: "https://mobile.test/service-record/efl_link" } },
        });

        describe("current-value rebuild", () => {
            const identityReason = "발송 대상 일정이 변경되어 재전송하지 않았습니다";
            const datedFixture = (catchUp = false) => {
                const fx = resendFixture();
                const rule = createRule({ eventType: MessageTriggerEventType.SERVICE_START,
                    offsetType: MessageTriggerOffsetType.BEFORE_DAYS, offsetDays: 1 });
                fx.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
                const recipe = buildClientMessageRecipe(rule, fx.client, fx.job.scheduledFor)!;
                fx.job.scheduledFor = recipe.scheduledFor;
                fx.job.dedupeKey = recipe.dedupeKey;
                if (catchUp) {
                    fx.job.payload.catchUp = { batchId: "batch", sequence: 1, intervalMinutes: 3,
                        originalScheduledFor: recipe.scheduledFor.toISOString(), predecessorDedupeKey: null };
                    fx.job.scheduledFor = new Date("2026-10-10T00:00:00Z");
                    fx.job.dedupeKey = "catch-up-batch-key";
                }
                return fx;
            };

            it.each([false, true])("persists exactly CURRENT IMMEDIATE recipe values before the gate (prepared=%s), retaining time, key and reason", async (prepared) => {
                const fx = resendFixture();
                const reference = createAgentAutomationTaskCommitReference({
                    actionId: "70000000-0000-4000-8000-000000000004",
                    taskId: "70000000-0000-4000-8000-000000000005", taskRevision: 1,
                    authorities: [{ id: "70000000-0000-4000-8000-000000000001", recordDigest: "a".repeat(64), scopeDigest: "b".repeat(64) }], coverages: [],
                });
                fx.job.payload.taskAutomationReference = reference;
                fx.job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = "stale-snapshot";
                fx.job.payload.templateVariables["receiptUrl"] = "https://stale.test/receipt";
                fx.job.payload.buttonUrl = "https://stale.test/button";
                const expected = { ...buildClientMessageRecipe(fx.rule, fx.client, fx.job.scheduledFor)!.payload,
                    taskAutomationReference: reference };
                const scheduledFor = fx.job.scheduledFor;
                const dedupeKey = fx.job.dedupeKey;
                let stored: { payload: MessageTriggerJobEntity["payload"]; recipientPhone: string | null;
                    status: string; cancelReason: string | null } | undefined;
                fx.jobRepository.update.mockImplementation(async (job: MessageTriggerJobEntity) => {
                    stored = structuredClone({ payload: job.payload, recipientPhone: job.recipientPhone,
                        status: job.status, cancelReason: job.cancelReason });
                });
                const internals = fx.service as unknown as {
                    authorizeClaimedJobBeforePreparation: (job: MessageTriggerJobEntity) => Promise<{ kind: "allow" | "lost" }>;
                    authorizeClaimedJobForDispatch: (job: MessageTriggerJobEntity) => Promise<{ kind: "allow" | "lost" }>;
                };
                const gate = jest.spyOn(internals, prepared ? "authorizeClaimedJobBeforePreparation" : "authorizeClaimedJobForDispatch")
                    .mockImplementation(async (job) => {
                        expect(stored).toEqual({ payload: expected, recipientPhone: fx.client.phone,
                            status: "processing", cancelReason: SETUP_REASON });
                        return { kind: JSON.stringify(stored?.payload) === JSON.stringify(job.payload) ? "allow" : "lost" };
                    });
                if (!prepared) Object.assign(fx.deliveryService, { prepareJob: undefined, sendPreparedJob: undefined });
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(gate).toHaveBeenCalled();
                expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(1);
                expect(fx.job.payload.templateVariables["name"]).toBe(fx.client.name);
                expect(fx.job.scheduledFor).toBe(scheduledFor);
                expect(fx.job.dedupeKey).toBe(dedupeKey);
                expect(fx.job.status).toBe("sent");
            });

            it.each([false, true])("accepts an unchanged dated source, including catch-up=%s", async (catchUp) => {
                const fx = datedFixture(catchUp);
                const preserved = structuredClone(fx.job.payload.catchUp);
                const time = fx.job.scheduledFor;
                const key = fx.job.dedupeKey;
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(fx.job.status).toBe("sent");
                expect(fx.job.payload.catchUp).toEqual(preserved);
                expect(fx.job.scheduledFor).toBe(time);
                expect(fx.job.dedupeKey).toBe(key);
            });

            it.each([false, true])("cancels a changed start date, including catch-up=%s", async (catchUp) => {
                const fx = datedFixture(catchUp);
                fx.client.startDate = new Date("2026-11-01");
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(fx.job.cancelReason).toBe(identityReason);
                expect(fx.job.status).toBe("canceled");
                expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
                expect(fx.jobRepository.hasNewerClientRuleSibling).not.toHaveBeenCalled();
                expect(fx.jobRepository.findForClientAutomationReview).not.toHaveBeenCalled();
            });

            it.each(["key", "time"])("requires the client occurrence's %s independently", async (changed) => {
                const fx = datedFixture();
                if (changed === "key") fx.job.dedupeKey = "different-key";
                else fx.job.scheduledFor = new Date(fx.job.scheduledFor.getTime() + 1);
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(fx.job.status).toBe("canceled");
                expect(fx.job.cancelReason).toBe(identityReason);
                expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            });

            it.each(["client", "rule", "schedule"])("cancels when the %s source is gone", async (source) => {
                const fx = resendFixture(source === "schedule" ? { employeeScheduleId: 10 } : {});
                if (source === "client") jest.mocked(fx.service.readClientAutomationSource).mockResolvedValue(null);
                if (source === "rule") fx.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(null);
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(fx.job.cancelReason).toBe(identityReason);
                expect(fx.job.status).toBe("canceled");
                expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            });

            it("cancels the resend without delivery when the database reports a newer sibling", async () => {
                const fx = resendFixture();
                fx.jobRepository.hasNewerClientRuleSibling.mockResolvedValue(true);
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(fx.jobRepository.hasNewerClientRuleSibling).toHaveBeenCalledTimes(1);
                expect(fx.jobRepository.hasNewerClientRuleSibling).toHaveBeenCalledWith({
                    branchId,
                    clientId: fx.job.clientId,
                    ruleId: fx.job.ruleId,
                    recipientType: fx.job.recipientType,
                    excludeJobId: fx.job.id,
                    createdAfter: fx.job.createdAt,
                });
                expect(fx.jobRepository.findForClientAutomationReview).not.toHaveBeenCalled();
                expect(fx.job.status).toBe("canceled");
                expect(fx.job.cancelReason).toBe("새 예약 메시지가 있어 재전송하지 않았습니다");
                expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            });

            it("resends when the database reports no newer sibling", async () => {
                const fx = resendFixture();
                fx.jobRepository.hasNewerClientRuleSibling.mockResolvedValue(false);
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(fx.jobRepository.hasNewerClientRuleSibling).toHaveBeenCalledTimes(1);
                expect(fx.jobRepository.findForClientAutomationReview).not.toHaveBeenCalled();
                expect(fx.job.status).toBe("sent");
                expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(1);
            });

            it.each([false, true])("checks assignment identity (changed key=%s) without checking a second schedule's sibling", async (changedKey) => {
                const fx = resendFixture({ employeeScheduleId: 10 });
                const rule = createRule({ eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
                    recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE, templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED });
                const schedule: EmployeeAssignmentScheduleSource = { id: 10, branchId, clientId: 1,
                    workAddress: "주소", startDate: new Date("2026-10-01"), endDate: new Date("2026-10-20"),
                    replaced: false, terminatedAt: null, primaryEmployeeId: 30, secondaryEmployeeId: null,
                    client: { id: 1, name: "현재 산모" }, primaryEmployee: { id: 30, name: "현재 직원", phone: "010-9999-8888", deletedAt: null }, secondaryEmployee: null };
                fx.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
                jest.mocked(fx.service.readClientAutomationSchedules).mockResolvedValue([{ ...schedule, incarnationId: "schedule-generation" }]);
                const recipe = buildEmployeeAssignmentMessageRecipe(rule, schedule, fx.job.scheduledFor)!;
                Object.assign(fx.job, { dedupeKey: recipe.dedupeKey, recipientType: recipe.recipientType, templateKey: recipe.templateKey });
                if (changedKey) fx.job.dedupeKey = "previous-assignment-key";
                fx.jobRepository.hasNewerClientRuleSibling.mockResolvedValue(true);
                // The existing assignment fence independently re-reads the same current schedule.
                fx.prisma.employee_schedule.findFirst.mockResolvedValue(schedule);
                fx.claimedJobRead.mockImplementation(async () => ({ ...fx.job, status: "processing" }));
                const time = fx.job.scheduledFor;
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                if (changedKey) {
                    expect(fx.job.status).toBe("canceled");
                    expect(fx.job.cancelReason).toBe(identityReason);
                    expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
                    expect(fx.jobRepository.hasNewerClientRuleSibling).not.toHaveBeenCalled();
                    expect(fx.jobRepository.findForClientAutomationReview).not.toHaveBeenCalled();
                    return;
                }
                expect(fx.job.payload.templateVariables["employeeName"]).toBe("현재 직원");
                expect(fx.job.dedupeKey).toBe(recipe.dedupeKey);
                expect(fx.job.scheduledFor).toBe(time);
                expect(fx.jobRepository.hasNewerClientRuleSibling).not.toHaveBeenCalled();
                expect(fx.jobRepository.findForClientAutomationReview).not.toHaveBeenCalled();
                expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(1);
            });

            const caregiverResendFixture = async (catchUp = false) => {
                const fx = resendFixture({ employeeScheduleId: 91 });
                const primaryRule = Object.assign(createRule({ eventType: MessageTriggerEventType.SERVICE_START,
                    offsetType: MessageTriggerOffsetType.SAME_DAY, recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                    templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE }), { groupId: "caregiver-group" });
                const secondaryRule = Object.assign(createRule({ id: "secondary-rule", eventType: primaryRule.eventType,
                    offsetType: primaryRule.offsetType, recipientType: MessageTriggerRecipientType.SECONDARY_EMPLOYEE,
                    templateKey: primaryRule.templateKey }), { groupId: primaryRule.groupId });
                const rules = [primaryRule, secondaryRule];
                const client = { ...fx.client, branchId, deletedAt: null, serviceStatus: "in_progress",
                    bookingConfirmedAt: new Date("2026-09-01"), endDate: new Date("2027-01-20") };
                const schedule = { id: 91, incarnationId: "97000000-0000-4000-8000-000000000091", branchId, clientId: client.id,
                    workAddress: "합성 주소", replaced: false, terminatedAt: null, startDate: new Date("2026-10-01"), endDate: client.endDate,
                    primaryEmployeeId: 11, secondaryEmployeeId: 12,
                    primaryEmployee: { id: 11, branchId, name: "주 직원", phone: "01000000011", deletedAt: null, smsAutomationEnabled: true },
                    secondaryEmployee: { id: 12, branchId, name: "보조 직원", phone: "01000000011", deletedAt: null, smsAutomationEnabled: true } };
                const sources = { readCaregiverSource: jest.fn(async () => ({ branch: { id: branchId, name: "합성 지점" }, client, schedules: [schedule] })) };
                const templates = { resolve: jest.fn(async () => ({ content: "{{employeeName}} {{clientName}} 안내", requiredVariableKeys: ["employeeName", "clientName"] })) };
                const groupRules = Object.assign(fx.ruleRepository, {
                    findGroup: jest.fn(async () => ({ id: primaryRule.groupId, version: 1 })),
                    findGroupRules: jest.fn(async () => rules),
                });
                const resolver = new MessageTriggerRecipientResolverService(sources as never, templates as never, groupRules as never);
                Object.assign(fx.service, { caregiverRecipients: resolver });
                fx.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(primaryRule);
                const initial = await resolver.resolve(branchId, client.id, rules);
                expect(initial.recipients.map((row) => row.reason)).toEqual(["recipient_phone_conflict", "recipient_phone_conflict"]);
                const recipe = initial.recipients[0]!.recipe!;
                Object.assign(fx.job, { ...recipe, payload: structuredClone(recipe.payload), cancelReason: "recipient_phone_conflict" });
                if (catchUp) {
                    fx.job.payload.catchUp = { batchId: `client:${client.id}:2026-11-05T12:00:00.000Z`, sequence: 1, intervalMinutes: 3,
                        originalScheduledFor: recipe.scheduledFor.toISOString(), predecessorDedupeKey: null };
                    fx.job.scheduledFor = new Date("2026-11-05T12:00:00Z");
                }
                jest.mocked(fx.service.readClientAutomationSchedules).mockResolvedValue([{ ...schedule, client: { id: client.id, name: client.name } }]);
                fx.prisma.employee_schedule.findFirst.mockResolvedValue(schedule);
                fx.claimedJobRead.mockImplementation(async () => ({ ...fx.job, status: "processing" }));
                return { ...fx, schedule, resolver, rules, sources };
            };

            it.each([false, true])("resends a caregiver after the other employee's phone conflict is fixed (catch-up=%s)", async (catchUp) => {
                const fx = await caregiverResendFixture(catchUp);
                fx.schedule.secondaryEmployee.phone = "01000000012";
                fx.schedule.primaryEmployee.name = "현재 주 직원";
                const selectedTime = fx.job.scheduledFor;
                const selectedKey = fx.job.dedupeKey;
                const selectedCatchUp = structuredClone(fx.job.payload.catchUp);
                const expected = (await fx.resolver.resolve(branchId, fx.job.clientId!, fx.rules)).recipients[0]!.recipe!;
                fx.deliveryService.prepareJob.mockImplementation(async (job: MessageTriggerJobEntity) => {
                    expect(job.payload).toEqual({ ...expected.payload, ...(selectedCatchUp ? { catchUp: selectedCatchUp } : {}) });
                    job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = "synthetic-trigger-prepared";
                    return { serializedSnapshot: "synthetic-trigger-prepared", snapshot: { snapshotHash: "synthetic" } };
                });

                const result = await fx.service.resendNeedsSetupJob(branchId, fx.job.id);

                expect(result.status).toBe("sent");
                expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(1);
                expect(fx.job.payload.caregiverSourceSnapshot).toEqual(expected.payload.caregiverSourceSnapshot);
                expect(fx.job.payload.catchUp).toEqual(selectedCatchUp);
                expect(fx.job.scheduledFor).toBe(selectedTime);
                expect(fx.job.dedupeKey).toBe(selectedKey);
                expect(fx.jobRepository.hasNewerClientRuleSibling).not.toHaveBeenCalled();
            });

            it("keeps a caregiver in needs_setup while the phone conflict remains", async () => {
                const fx = await caregiverResendFixture();
                const result = await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(result).toEqual({ id: fx.job.id, status: "needs_setup", reason: "recipient_phone_conflict" });
                expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
                expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            });

            it.each(["date", "employee", "incarnation", "key"])("cancels a caregiver catch-up when its selected %s changes", async (changed) => {
                const fx = await caregiverResendFixture(true);
                fx.schedule.secondaryEmployee.phone = "01000000012";
                if (changed === "date") fx.schedule.startDate = new Date("2026-10-02");
                if (changed === "employee") { fx.schedule.primaryEmployeeId = 13; fx.schedule.primaryEmployee.id = 13; }
                if (changed === "incarnation") fx.schedule.incarnationId = "97000000-0000-4000-8000-000000000092";
                if (changed === "key") fx.job.dedupeKey = "previous-caregiver-key";
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(fx.job.status).toBe("canceled");
                expect(fx.job.cancelReason).toBe(identityReason);
                expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            });

            it("returns an unavailable caregiver source to needs_setup without delivery", async () => {
                const fx = await caregiverResendFixture();
                fx.sources.readCaregiverSource.mockRejectedValue(new Error("synthetic source unavailable"));
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(fx.job.status).toBe("needs_setup");
                expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            });

            it("returns to needs_setup with the existing reason if the rebuild persist throws", async () => {
                const fx = resendFixture();
                fx.jobRepository.update.mockRejectedValueOnce(new Error("persist failed"));
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(fx.job.status).toBe("needs_setup");
                expect(fx.job.cancelReason).toBe(SETUP_REASON);
                expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
                expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
                expect(fx.writtenStatuses).toEqual(["needs_setup"]);
            });

            it.each(["link", "sealed", "manual"])("keeps the %s stored payload unchanged", async (kind) => {
                const fx = resendFixture(kind === "link" ? linkJobOverrides() : kind === "manual" ? { dedupeKey: "agent-sms-retry:stored" } : {});
                if (kind === "link") fx.prisma.employee_schedule.findFirst.mockResolvedValue({
                    endDate: new Date(Date.now() + DAY_MS), replaced: false, terminatedAt: null, client: null });
                if (kind === "sealed") fx.job.payload.agentAutomationSeal = { private: "synthetic-seal" } as never;
                const stored = structuredClone(fx.job.payload);
                fx.deliveryService.prepareJob.mockImplementation(async (job: MessageTriggerJobEntity) => {
                    expect(job.payload).toEqual(stored);
                    return { serializedSnapshot: "synthetic-trigger-prepared", snapshot: { snapshotHash: "synthetic" } };
                });
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(1);
                expect(fx.service.readClientAutomationSource).not.toHaveBeenCalled();
                expect(fx.job.payload).toEqual(stored);
            });

            it("leaves a sealed job to the gate, whose refusal cancels it", async () => {
                const fx = resendFixture();
                fx.job.payload.agentAutomationSeal = { private: "synthetic-seal" } as never;
                const stored = structuredClone(fx.job.payload);
                const internals = fx.service as unknown as { authorizeClaimedJobBeforePreparation: () => Promise<{ kind: "stale"; reason: string }> };
                jest.spyOn(internals, "authorizeClaimedJobBeforePreparation").mockResolvedValue({ kind: "stale", reason: "sealed refusal" });
                await fx.service.resendNeedsSetupJob(branchId, fx.job.id);
                expect(fx.job.status).toBe("canceled");
                expect(fx.job.payload).toEqual(stored);
                expect(fx.service.readClientAutomationSource).not.toHaveBeenCalled();
                expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            });
        });

        it("is a 404 for an unknown id or another branch's job, through the caller's branch-scoped read", async () => {
            const { service, jobRepository, deliveryService } = resendFixture();
            jobRepository.findByIdInBranch.mockResolvedValue(null);

            await expect(service.resendNeedsSetupJob("other-branch", "waiting-job"))
                .rejects.toMatchObject({ response: { code: "RESOURCE_NOT_FOUND" } });

            expect(jobRepository.findByIdInBranch).toHaveBeenCalledWith("other-branch", "waiting-job");
            expect(jobRepository.claimNeedsSetupWithRuleFence).not.toHaveBeenCalled();
            expect(deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it.each(["pending", "processing", "dispatching", "sent", "canceled", "failed"] as const)(
            "is a 409 for a %s job, without claiming or sending",
            async (status) => {
                const { service, job, jobRepository, deliveryService } = resendFixture({ status });

                const failure = await service.resendNeedsSetupJob(branchId, job.id).catch((error: unknown) => error);

                expect(failure).toBeInstanceOf(ConflictException);
                expect((failure as ConflictException).getStatus()).toBe(409);
                expect((failure as ConflictException).getResponse()).toMatchObject({ code: "REQUEST_CONFLICT" });
                expect(jobRepository.claimNeedsSetupWithRuleFence).not.toHaveBeenCalled();
                expect(jobRepository.claimPendingWithRuleFence).not.toHaveBeenCalled();
                expect(deliveryService.sendJob).not.toHaveBeenCalled();
                expect(jobRepository.update).not.toHaveBeenCalled();
                expect(job.status).toBe(status);
            },
        );

        it.each([
            ["a lost concurrent claim", "claim"],
            ["an inactive rule, inactive branch override or stale rule (the rule fence refuses)", "claim"],
            ["trigger dispatch being off", "dispatch-off"],
        ])("is a 409 with the row unchanged and no provider call for %s", async (_label, cause) => {
            const { service, job, jobRepository, deliveryService, messageAutomationActivationService } = resendFixture();
            jobRepository.claimNeedsSetupWithRuleFence.mockResolvedValue(null);
            if (cause === "dispatch-off") messageAutomationActivationService.getTriggerDispatchEnabled.mockResolvedValue(false);

            const failure = await service.resendNeedsSetupJob(branchId, job.id).catch((error: unknown) => error);

            expect(failure).toBeInstanceOf(ConflictException);
            expect((failure as ConflictException).getResponse()).toMatchObject({
                code: "REQUEST_CONFLICT",
                message: "지금은 재전송할 수 없습니다. 자동 전송 설정과 받는 사람의 자동 문자 설정을 확인해 주세요.",
            });
            if (cause === "dispatch-off") expect(jobRepository.claimNeedsSetupWithRuleFence).not.toHaveBeenCalled();
            expect(deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(deliveryService.sendJob).not.toHaveBeenCalled();
            expect(jobRepository.update).not.toHaveBeenCalled();
            expect(job.status).toBe("needs_setup");
            expect(job.cancelReason).toBe(SETUP_REASON);
            expect(job.claimToken).toBe("claim-old");
        });

        it("sends the stored payload unchanged through the needs_setup claim and reports sent", async () => {
            const storedVariables = { name: "김산모", counselorName: "홍길동", visitDate: "2026-10-01" };
            const { service, job, jobRepository, deliveryService, writtenStatuses, writes } = resendFixture({
                payload: {
                    memberId: "member-1", recipientName: "김산모", recipientPhone: "010-1234-5678",
                    buttonUrl: "https://mobile.test/stored", messageBody: "저장된 본문",
                    templateVariables: { ...storedVariables },
                },
                dedupeKey: "agent-sms-retry:stored",
            });
            const payloadBefore = structuredClone(job.payload);
            const scheduledFor = job.scheduledFor;
            const dedupeKey = job.dedupeKey;
            // Capture BY VALUE at call time: the job reference is shared and mutable, so a copy taken
            // afterwards would hide a mutation made on the way to delivery.
            let delivered: MessageTriggerJobEntity["payload"] | null = null;
            deliveryService.sendJob.mockImplementation(async (handed: MessageTriggerJobEntity) => {
                delivered = structuredClone(handed.payload);
                return true;
            });

            const result = await service.resendNeedsSetupJob(branchId, job.id);

            expect(jobRepository.claimNeedsSetupWithRuleFence).toHaveBeenCalledWith(job.id, job.branchId, undefined, expect.any(Date));
            expect(jobRepository.claimPendingWithRuleFence).not.toHaveBeenCalled();
            expect(deliveryService.sendJob).toHaveBeenCalledWith(job);
            // prepareJob freezes the delivery snapshot into the variables; every stored value is unchanged.
            const { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: snapshot, ...deliveredVariables } = delivered!.templateVariables;
            expect(snapshot).toBe("synthetic-trigger-prepared");
            expect(deliveredVariables).toEqual(storedVariables);
            expect({ ...delivered!, templateVariables: undefined }).toEqual({ ...payloadBefore, templateVariables: undefined });
            expect(job.claimToken).toBe("claim-a");
            expect(job.scheduledFor).toBe(scheduledFor);
            expect(job.dedupeKey).toBe(dedupeKey);
            expect(job.attempts).toBe(1);
            expect(writtenStatuses[writtenStatuses.length - 1]).toBe("sent");
            // A sent job reports no reason: the setup reason is dropped at the sent transition.
            expect(writes[writes.length - 1]).toEqual({ status: "sent", cancelReason: null });
            expect(result).toEqual({ id: job.id, status: "sent", reason: null });
        });

        it("keeps the setup reason on the in-flight row after the claim, as the durable resend mark", async () => {
            const { service, job, deliveryService, writes } = resendFixture();
            let inFlight: { status: string; cancelReason: string | null } | null = null;
            deliveryService.sendJob.mockImplementation(async (handed: MessageTriggerJobEntity) => {
                inFlight = { status: handed.status, cancelReason: handed.cancelReason };
                return true;
            });

            await service.resendNeedsSetupJob(branchId, job.id);

            expect(inFlight).toEqual({ status: "dispatching", cancelReason: SETUP_REASON });
            // Every write before the terminal one (the frozen-snapshot write) still carries the mark.
            const beforeTerminal = writes.slice(0, -1);
            expect(beforeTerminal.length).toBeGreaterThan(0);
            for (const written of beforeTerminal) expect(written.cancelReason).toBe(SETUP_REASON);
        });

        it("returns '추가 정보 필요' with the fresh reason, attempts unchanged, when the cause is still there", async () => {
            const { service, job, deliveryService, writtenStatuses } = resendFixture();
            deliveryService.sendJob.mockImplementation(async () => {
                job.markNeedsSetup("템플릿을 찾을 수 없습니다");
                return false;
            });

            const result = await service.resendNeedsSetupJob(branchId, job.id);

            expect(result).toEqual({ id: job.id, status: "needs_setup", reason: "템플릿을 찾을 수 없습니다" });
            expect(job.attempts).toBe(1);
            expect(job.nextAttemptAt).toBeNull();
            expect(writtenStatuses[writtenStatuses.length - 1]).toBe("needs_setup");
            expect(writtenStatuses).not.toContain("pending");
        });

        it("resends a job whose scheduled time is far more than 24 hours old, while the ordinary dispatcher still expires an old pending job", async () => {
            const resend = resendFixture({ scheduledFor: new Date(Date.now() - 30 * DAY_MS) });
            const result = await resend.service.resendNeedsSetupJob(branchId, resend.job.id);
            expect(result.status).toBe("sent");
            expect(resend.deliveryService.sendJob).toHaveBeenCalledTimes(1);

            const ordinary = createDispatchService();
            const oldPending = createJob({ scheduledFor: new Date(Date.now() - 30 * DAY_MS) });
            ordinary.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([oldPending]);
            await ordinary.service.dispatchDueJobs();
            expect(oldPending.status).toBe("canceled");
            expect(oldPending.cancelReason).toBe("기존 발송 예정 24시간 경과");
            expect(ordinary.deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it("still cancels an automatic service-record-link job whose link token window has ended", async () => {
            const { service, job, prisma, deliveryService } = resendFixture(linkJobOverrides());
            prisma.employee_schedule.findFirst.mockResolvedValue({
                endDate: new Date("2026-01-01"), replaced: false, terminatedAt: null,
                client: { serviceStatus: "waiting", bookingConfirmedAt: new Date("2026-01-01"), startDate: new Date(), endDate: new Date() },
            });

            const result = await service.resendNeedsSetupJob(branchId, job.id);

            expect(result).toEqual({ id: job.id, status: "canceled", reason: SERVICE_RECORD_LINK_ENDED_REASON });
            expect(deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it("still blocks the pre-booking service-record-link gate (200, canceled)", async () => {
            const { service, job, prisma, deliveryService } = resendFixture(linkJobOverrides());
            prisma.employee_schedule.findFirst.mockResolvedValue({
                endDate: new Date(Date.now() + DAY_MS), replaced: false, terminatedAt: null,
                client: { serviceStatus: "pre_booking", bookingConfirmedAt: null, startDate: new Date(), endDate: new Date(Date.now() + DAY_MS) },
            });

            const result = await service.resendNeedsSetupJob(branchId, job.id);

            expect(result).toEqual({
                id: job.id, status: "canceled", reason: "예약 전 고객이라 제공기록지 링크를 발송하지 않았습니다",
            });
            expect(deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it("still skips a client outside the rule's 대상 고객 상태 (200, canceled)", async () => {
            const { service, job, ruleRepository, prisma, deliveryService } = resendFixture({ ruleId: "rule-target" });
            ruleRepository.findByIdIncludingGlobal.mockResolvedValue(createRule({ id: "rule-target", targetClientStatus: "active" }));
            prisma.client.findFirst.mockResolvedValue({
                serviceStatus: null, bookingConfirmedAt: new Date("2026-01-01"),
                startDate: new Date(Date.now() + 3 * DAY_MS), endDate: new Date(Date.now() + 20 * DAY_MS),
            });

            const result = await service.resendNeedsSetupJob(branchId, job.id);

            expect(result.status).toBe("canceled");
            expect(result.reason).toContain("target_client_status_mismatch");
            expect(deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it("resends a job of a global rule", async () => {
            const { service, job, ruleRepository, jobRepository, deliveryService } = resendFixture({ ruleId: "rule-global" });
            ruleRepository.findByIdIncludingGlobal.mockResolvedValue(createRule({ id: "rule-global", branchId: null }));

            const result = await service.resendNeedsSetupJob(branchId, job.id);

            expect(jobRepository.claimNeedsSetupWithRuleFence).toHaveBeenCalledWith(job.id, branchId, expect.any(Object), expect.any(Date));
            expect(deliveryService.sendJob).toHaveBeenCalledTimes(1);
            expect(result.status).toBe("sent");
        });

        it("keeps a sender-approval block terminal (200, canceled)", async () => {
            const { service, job, messageSenderApprovalService, deliveryService } = resendFixture();
            messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set<string>());

            const result = await service.resendNeedsSetupJob(branchId, job.id);

            expect(result.status).toBe("canceled");
            expect(deliveryService.sendJob).not.toHaveBeenCalled();
        });

        describe("a transient deferral never leaves the job pending", () => {
            it("from preparation: back to '추가 정보 필요' with the transient reason, attempts and schedule unchanged", async () => {
                const { service, job, deliveryService, writtenStatuses } = resendFixture();
                const scheduledFor = job.scheduledFor;
                deliveryService.prepareJob.mockRejectedValue(new TriggerJobDeferredError("transient", "Rule retry policy could not be read"));

                const result = await service.resendNeedsSetupJob(branchId, job.id);

                expect(result).toEqual({ id: job.id, status: "needs_setup", reason: "Rule retry policy could not be read" });
                expect(job.attempts).toBe(1);
                expect(job.scheduledFor).toBe(scheduledFor);
                expect(job.nextAttemptAt).toBeNull();
                expect(writtenStatuses).not.toContain("pending");
                expect(deliveryService.sendJob).not.toHaveBeenCalled();
            });

            it("from delivery: back to '추가 정보 필요' with the transient reason, attempts and schedule unchanged", async () => {
                const { service, job, deliveryService, writtenStatuses } = resendFixture();
                const scheduledFor = job.scheduledFor;
                deliveryService.sendJob.mockRejectedValue(new TriggerJobDeferredError("transient", "Provider timeout"));

                const result = await service.resendNeedsSetupJob(branchId, job.id);

                expect(result).toEqual({ id: job.id, status: "needs_setup", reason: "Provider timeout" });
                expect(job.attempts).toBe(1);
                expect(job.scheduledFor).toBe(scheduledFor);
                expect(writtenStatuses[writtenStatuses.length - 1]).toBe("needs_setup");
                expect(writtenStatuses).not.toContain("pending");
            });

            it("does not terminal-fail on the attempts cap, because attempts are not incremented", async () => {
                const { service, job, deliveryService } = resendFixture({ attempts: TRIGGER_JOB_MAX_ATTEMPTS - 1 });
                deliveryService.sendJob.mockRejectedValue(new TriggerJobDeferredError("transient", "Provider timeout"));

                const result = await service.resendNeedsSetupJob(branchId, job.id);

                expect(result.status).toBe("needs_setup");
                expect(job.attempts).toBe(TRIGGER_JOB_MAX_ATTEMPTS - 1);
            });

            it("from a catch-up postponement: back to '추가 정보 필요', scheduledFor unchanged", async () => {
                const scheduledFor = new Date(Date.now() - 3 * DAY_MS);
                const { service, job, prisma, deliveryService, writtenStatuses } = resendFixture({
                    scheduledFor,
                    payload: {
                        memberId: "1", recipientName: "김산모", recipientPhone: "010-1234-5678", templateVariables: {},
                        catchUp: {
                            batchId: "client:1:batch", sequence: 2, intervalMinutes: 3,
                            originalScheduledFor: "2026-07-07T00:00:00.000Z", predecessorDedupeKey: "dedupe-predecessor",
                        },
                    },
                });
                prisma.message_trigger_job.findUnique.mockResolvedValue({
                    status: "pending", scheduledFor: new Date(), sentAt: null, canceledAt: null,
                    nextAttemptAt: null, updatedAt: new Date(),
                });

                const result = await service.resendNeedsSetupJob(branchId, job.id);

                expect(result.status).toBe("needs_setup");
                expect(job.scheduledFor).toBe(scheduledFor);
                expect(job.attempts).toBe(1);
                expect(writtenStatuses).toEqual(["needs_setup"]);
                expect(deliveryService.sendJob).not.toHaveBeenCalled();
            });

            it("control: the ordinary dispatcher still defers the same error to pending with one more attempt", async () => {
                const { service, deliveryService, jobRepository } = createDispatchService();
                const job = createJob({ attempts: 1 });
                jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
                deliveryService.sendJob.mockRejectedValue(new TriggerJobDeferredError("transient", "Provider timeout"));

                await service.dispatchDueJobs();

                expect(job.status).toBe("pending");
                expect(job.attempts).toBe(2);
            });
        });

        describe("an in-flight resend that is reclaimed returns to '추가 정보 필요', never pending", () => {
            const processingResendRow = (overrides: Parameters<typeof createJob>[0] = {}) => {
                const row = createJob({
                    id: "waiting-job", status: "processing", cancelReason: SETUP_REASON, attempts: 1,
                    scheduledFor: new Date(Date.now() - 30 * DAY_MS), ...overrides,
                });
                row.claimToken = "claim-resend";
                return row;
            };

            it("reclaims a stale resend claim to needs_setup with attempts and schedule unchanged, fenced by its claim token", async () => {
                const { service, jobRepository, messageLogRepository } = createDispatchService();
                const row = processingResendRow();
                const scheduledFor = row.scheduledFor;
                jobRepository.findStaleProcessingSystemScope.mockResolvedValue([row]);
                messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(new Set());

                await service.dispatchDueJobs();

                expect(row.status).toBe("needs_setup");
                expect(row.cancelReason).toBe(SETUP_REASON);
                expect(row.attempts).toBe(1);
                expect(row.scheduledFor).toBe(scheduledFor);
                expect(row.nextAttemptAt).toBeNull();
                expect(row.claimToken).toBeNull();
                expect(jobRepository.reclaimWithClaimFence).toHaveBeenCalledWith(row, expect.objectContaining({
                    status: "processing", claimToken: "claim-resend",
                }));
                expect(jobRepository.update).not.toHaveBeenCalled();
            });

            it("control: an ordinary stale processing row (no resend mark) is still deferred to pending with one more attempt", async () => {
                const { service, jobRepository, messageLogRepository } = createDispatchService();
                const row = createJob({ id: "ordinary-job", status: "processing", attempts: 1 });
                row.claimToken = "claim-ordinary";
                jobRepository.findStaleProcessingSystemScope.mockResolvedValue([row]);
                messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(new Set());

                await service.dispatchDueJobs();

                expect(row.status).toBe("pending");
                expect(row.attempts).toBe(2);
                expect(row.nextAttemptAt).toBeInstanceOf(Date);
            });

            it("a stale resend row already dispatching keeps the uncertain-outcome handling", async () => {
                const { service, jobRepository, messageLogRepository } = createDispatchService();
                const row = processingResendRow({ status: "dispatching" });
                jobRepository.findStaleProcessingSystemScope.mockResolvedValue([row]);
                messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(new Set());

                await service.dispatchDueJobs();

                expect(row.status).toBe("failed");
                expect(row.cancelReason).toContain("불확실");
            });

            it("a stale resend row with a sent message log is reconciled to sent with no reason", async () => {
                const { service, jobRepository, messageLogRepository } = createDispatchService();
                const row = processingResendRow();
                jobRepository.findStaleProcessingSystemScope.mockResolvedValue([row]);
                messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(new Set([row.id]));

                await service.dispatchDueJobs();

                expect(row.status).toBe("sent");
                expect(row.cancelReason).toBeNull();
            });

            it("a reclaim that wins the race against a running resend: the fenced rebuild cannot overwrite it, calls no provider, and reports needs_setup", async () => {
                const { service, job, jobRepository, deliveryService, transaction, writtenStatuses } = resendFixture();
                const reclaimed = createJob({
                    id: job.id, status: "needs_setup", cancelReason: SETUP_REASON, attempts: 1,
                    scheduledFor: new Date(Date.now() - 30 * DAY_MS),
                });
                jobRepository.findByIdInBranch.mockResolvedValueOnce(job).mockResolvedValue(reclaimed);
                jobRepository.update.mockResolvedValue(reclaimed);
                // The pre-preparation gate re-reads the row: the reclaim already moved it out of `processing`.
                transaction.$queryRaw.mockResolvedValueOnce([{ status: "needs_setup", claim_token: null }]);

                const result = await service.resendNeedsSetupJob(branchId, job.id);

                expect(result).toEqual({ id: job.id, status: "needs_setup", reason: SETUP_REASON });
                expect(deliveryService.prepareJob).not.toHaveBeenCalled();
                expect(deliveryService.sendJob).not.toHaveBeenCalled();
                expect(jobRepository.update).toHaveBeenCalledTimes(1);
                expect(reclaimed.status).toBe("needs_setup");
                expect(writtenStatuses).not.toContain("pending");
            });

            it("a request that dies after the claim is reclaimed to needs_setup, and a second resend then succeeds", async () => {
                const fx = resendFixture();
                fx.ruleRepository.findByIdIncludingGlobal.mockRejectedValueOnce(new Error("read failed after the claim"));

                await expect(fx.service.resendNeedsSetupJob(branchId, fx.job.id)).rejects.toThrow("read failed after the claim");
                // The claim left the setup reason in place: the row sits in `processing` carrying it.
                expect(fx.job.cancelReason).toBe(SETUP_REASON);
                expect(fx.jobRepository.update).not.toHaveBeenCalled();
                const stuck = processingResendRow({ cancelReason: fx.job.cancelReason, attempts: fx.job.attempts });

                fx.jobRepository.findStaleProcessingSystemScope.mockResolvedValueOnce([stuck]);
                fx.messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(new Set());
                await fx.service.dispatchDueJobs();
                expect(stuck.status).toBe("needs_setup");
                expect(stuck.attempts).toBe(1);

                fx.jobRepository.findByIdInBranch.mockResolvedValue(stuck);
                stuck.dedupeKey = buildClientMessageRecipe(fx.rule, fx.client, stuck.scheduledFor)!.dedupeKey;
                const result = await fx.service.resendNeedsSetupJob(branchId, stuck.id);

                expect(result).toEqual({ id: stuck.id, status: "sent", reason: null });
                expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(1);
            });
        });

        it("refuses an admin resend when the recipient flag is off: 409, row kept needs_setup, no provider call", async () => {
            const fx = resendFixture();
            const { updateMany } = attachSafeguard(fx, { clientDefault: false });

            const failure = await fx.service.resendNeedsSetupJob(branchId, fx.job.id).catch((error: unknown) => error);

            expect(failure).toBeInstanceOf(ConflictException);
            expect((failure as ConflictException).getResponse()).toMatchObject({
                code: "REQUEST_CONFLICT",
                message: expect.stringContaining("받는 사람의 자동 문자 설정"),
            });
            expect(fx.jobRepository.claimNeedsSetupWithRuleFence).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(fx.jobRepository.update).not.toHaveBeenCalled();
            expect(fx.job.status).toBe("needs_setup");
            expect(updateMany).not.toHaveBeenCalled();
        });

        it("refuses an admin resend when the branch switch is off, keeping the row needs_setup", async () => {
            const fx = resendFixture();
            const { updateMany } = attachSafeguard(fx, { branchOn: false });

            const failure = await fx.service.resendNeedsSetupJob(branchId, fx.job.id).catch((error: unknown) => error);

            expect(failure).toBeInstanceOf(ConflictException);
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(fx.job.status).toBe("needs_setup");
            expect(updateMany).not.toHaveBeenCalled();
        });

        it("returns a resend to needs_setup with a 409 when the recipient flag flips off after the claim", async () => {
            const fx = resendFixture();
            const { world } = attachSafeguard(fx, { clientDefault: true });
            const claim = fx.jobRepository.claimNeedsSetupWithRuleFence.getMockImplementation();
            fx.jobRepository.claimNeedsSetupWithRuleFence.mockImplementation(async (...args: unknown[]) => {
                const token = claim ? await (claim as (...a: unknown[]) => Promise<unknown>)(...args) : "claim-a";
                world.clientDefault = false;
                return token;
            });
            const sql: string[] = [];
            const queryRaw = fx.transaction.$queryRaw.getMockImplementation();
            fx.transaction.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }, ...rest: unknown[]) => {
                sql.push((query.strings ?? []).join("?"));
                return queryRaw ? queryRaw(query, ...rest) : [{ id: fx.job.id, status: "processing", claim_token: "claim-a" }];
            });

            const failure = await fx.service.resendNeedsSetupJob(branchId, fx.job.id).catch((error: unknown) => error);

            expect(failure).toBeInstanceOf(ConflictException);
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendPreparedJob).not.toHaveBeenCalled();
            expect(fx.job.status).toBe("needs_setup");
            expect(fx.job.cancelReason).toBe(SETUP_REASON);
            expect(sql.some((text) => text.includes("SET status = 'needs_setup'"))).toBe(true);
            expect(sql.some((text) => text.includes("SET status = 'canceled'"))).toBe(false);
            expect(fx.writtenStatuses).not.toContain("canceled");
        });

        it("still sends an admin resend when rule, recipient and branch all allow it", async () => {
            const fx = resendFixture();
            attachSafeguard(fx, { clientDefault: true });

            const result = await fx.service.resendNeedsSetupJob(branchId, fx.job.id);

            expect(result).toEqual({ id: fx.job.id, status: "sent", reason: null });
            expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(1);
        });
    });

    it("binds employee-assignment jobs to the schedule source generation", () => {
        const { internals } = createService();
        const employeeRule = createRule({
            id: "rule-employee-pre-send-fence",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const job = internals.buildEmployeeAssignmentJob(employeeRule, createEmployeeSchedule());

        expect((job?.payload as unknown as Record<string, unknown>)["employeeScheduleFingerprint"])
            .toEqual(expect.any(String));
    });

    it("performs the schedule fence after claim and before sending an unchanged assignment", async () => {
        const builder = createService();
        const employeeRule = createRule({
            id: "rule-employee-pre-send-accept",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const schedule = createEmployeeSchedule();
        const job = builder.internals.buildEmployeeAssignmentJob(employeeRule, schedule)!;
        const dispatcher = createDispatchService();
        const events: string[] = [];
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.claimedJobRead.mockImplementation(async () => {
            events.push("job-read");
            return job;
        });
        dispatcher.jobRepository.claimPendingWithRuleFence.mockImplementation(async () => {
            events.push("claim");
            return "claim-a";
        });
        let queryCount = 0;
        dispatcher.transaction.$queryRaw.mockImplementation(async () => {
            queryCount += 1;
            if (queryCount === 1) { return [{ payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: "synthetic-trigger-prepared" } }, status: "processing", claim_token: "claim-a" }]; }
            if (queryCount === 2) {
                events.push("schedule-lock");
                return [{ id: schedule.id }];
            }
            if (queryCount === 3) {
                return [{ payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: "synthetic-trigger-prepared" } }, status: "processing", claim_token: "claim-a" }];
            }
            return [{ id: job.id }];
        });
        dispatcher.prisma.employee_schedule.findFirst.mockImplementation(async () => {
            events.push("schedule-read");
            return schedule;
        });
        dispatcher.deliveryService.sendJob.mockImplementation(async () => {
            events.push("provider");
            return true;
        });

        await dispatcher.service.dispatchDueJobs();

        expect(events).toEqual(["claim", "job-read", "schedule-lock", "schedule-read", "provider"]);
        expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledWith(job);
        expect(job.status).toBe("sent");
    });

    it("commits dispatch authorization before the provider call begins", async () => {
        const builder = createService();
        const employeeRule = createRule({
            id: "rule-employee-dispatch-authorization",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const schedule = createEmployeeSchedule();
        const job = builder.internals.buildEmployeeAssignmentJob(employeeRule, schedule)!;
        const dispatcher = createDispatchService();
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.claimedJobRead.mockResolvedValue(job);
        dispatcher.prisma.employee_schedule.findFirst.mockResolvedValue(schedule);

        let transactionOpen = false;
        dispatcher.prisma.$transaction.mockImplementation(async (operation: (transaction: typeof dispatcher.transaction) => Promise<unknown>) => {
            transactionOpen = true;
            try {
                return await operation(dispatcher.transaction);
            } finally {
                transactionOpen = false;
            }
        });

        let providerEntered!: () => void;
        const providerStarted = new Promise<void>((resolve) => {
            providerEntered = resolve;
        });
        dispatcher.deliveryService.sendJob.mockImplementation(async () => {
            expect(transactionOpen).toBe(false);
            providerEntered();
            return true;
        });

        await dispatcher.service.dispatchDueJobs();
        await providerStarted;
        expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledWith(job);
        expect(transactionOpen).toBe(false);
        expect(job.status).toBe("sent");
    });

    it("cancels without a provider call when a replacement commits before the dispatcher acquires the schedule lock", async () => {
        const builder = createService();
        const employeeRule = createRule({
            id: "rule-employee-pre-send-replacement-wins",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const schedule = createEmployeeSchedule();
        const job = builder.internals.buildEmployeeAssignmentJob(employeeRule, schedule)!;
        const dispatcher = createDispatchService();
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.claimedJobRead.mockResolvedValue(job);
        dispatcher.prisma.employee_schedule.findFirst.mockResolvedValue(schedule);

        let lockWaitStarted!: () => void;
        const lockWait = new Promise<void>((resolve) => {
            lockWaitStarted = resolve;
        });
        let replacementCommitted!: () => void;
        const replacementDone = new Promise<void>((resolve) => {
            replacementCommitted = resolve;
        });
        let queryCount = 0;
        dispatcher.transaction.$queryRaw.mockImplementation(async () => {
            queryCount += 1;
            if (queryCount === 1) { return [{ payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: "synthetic-trigger-prepared" } }, status: "processing", claim_token: "claim-a" }]; }
            if (queryCount === 2) {
                lockWaitStarted();
                await replacementDone;
                return [{ id: schedule.id }];
            }
            if (queryCount === 3) {
                return [{ payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: "synthetic-trigger-prepared" } }, status: "processing", claim_token: "claim-a" }];
            }
            return [{ id: job.id }];
        });

        const dispatchPromise = dispatcher.service.dispatchDueJobs();
        await lockWait;
        schedule.replaced = true;
        replacementCommitted();
        await dispatchPromise;

        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        expect(job.status).toBe("canceled");
        expect(job.sentAt).toBeNull();
        expect(dispatcher.jobRepository.update).toHaveBeenCalledWith(job);
    });

    it.each([
        ["start date", { startDate: new Date("2026-07-16T00:00:00.000Z") }],
        ["end date", { endDate: new Date("2026-08-16T00:00:00.000Z") }],
        ["work address", { workAddress: "서울 강남구" }],
        ["replacement state", { replaced: true }],
        // Termination is NOT a fingerprint input, so this case only passes because the
        // fence checks terminatedAt explicitly. Until the contracted period was
        // preserved, terminating rewrote end_date and staled the job by accident.
        ["termination", { terminatedAt: new Date("2026-07-20T00:00:00.000Z") }],
        ["employee assignment", {
            primaryEmployeeId: 31,
            primaryEmployee: { id: 31, name: "박신규", phone: "010-2222-3333", deletedAt: null },
        }],
        ["branch ownership", { branchId: "branch-2" }],
    ] as const)("refuses a claimed assignment when the schedule %s changed", async (_label, change) => {
        const builder = createService();
        const employeeRule = createRule({
            id: "rule-employee-pre-send-stale",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const originalSchedule = createEmployeeSchedule();
        const currentSchedule = createEmployeeSchedule(change);
        const job = builder.internals.buildEmployeeAssignmentJob(employeeRule, originalSchedule)!;
        const dispatcher = createDispatchService();
        const events: string[] = [];
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.claimedJobRead.mockImplementation(async () => {
            events.push("job-read");
            return job;
        });
        dispatcher.jobRepository.claimPendingWithRuleFence.mockImplementation(async () => {
            events.push("claim");
            return "claim-a";
        });
        dispatcher.prisma.employee_schedule.findFirst.mockImplementation(async () => {
            events.push("schedule-read");
            return currentSchedule;
        });
        dispatcher.deliveryService.sendJob.mockImplementation(async () => {
            events.push("provider");
            return true;
        });

        await dispatcher.service.dispatchDueJobs();

        expect(events).toEqual(["claim", "job-read", "schedule-read"]);
        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        expect(job.status).toBe("canceled");
        expect(job.sentAt).toBeNull();
        expect(dispatcher.jobRepository.update).toHaveBeenCalledWith(job);
    });

    it("refuses a legacy assignment job when the schedule has been replaced", async () => {
        const dispatcher = createDispatchService();
        const job = createJob({
            id: "legacy-replaced-assignment",
            employeeScheduleId: 77,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            recipientPhone: "010-1111-2222",
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            payload: {
                clientId: 1,
                clientName: "김산모",
                employeeId: 30,
                employeeName: "홍제공",
                memberId: "employee:30",
                recipientName: "홍제공",
                recipientPhone: "010-1111-2222",
                templateVariables: {
                    employeeName: "홍제공",
                    clientName: "김산모",
                    serviceStartDate: "2026-07-15",
                },
            },
        });
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.claimedJobRead.mockResolvedValue(job);
        dispatcher.prisma.employee_schedule.findFirst.mockResolvedValue(
            createEmployeeSchedule({ replaced: true }),
        );

        await dispatcher.service.dispatchDueJobs();

        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        expect(job.status).toBe("canceled");
        expect(job.sentAt).toBeNull();
        expect(dispatcher.jobRepository.update).toHaveBeenCalledWith(job);
    });

    it("refuses a legacy assignment job when an existing recipient field is stale", async () => {
        const dispatcher = createDispatchService();
        const job = createJob({
            id: "legacy-stale-recipient-assignment",
            employeeScheduleId: 77,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            recipientPhone: "010-1111-2222",
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            payload: {
                clientId: 1,
                clientName: "김산모",
                employeeId: 30,
                employeeName: "이전 담당자명",
                memberId: "employee:30",
                recipientName: "이전 담당자명",
                recipientPhone: "010-1111-2222",
                templateVariables: {
                    employeeName: "이전 담당자명",
                    clientName: "김산모",
                    serviceStartDate: "2026-07-15",
                },
            },
        });
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.claimedJobRead.mockResolvedValue(job);
        dispatcher.prisma.employee_schedule.findFirst.mockResolvedValue(createEmployeeSchedule());

        await dispatcher.service.dispatchDueJobs();

        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        expect(job.status).toBe("canceled");
        expect(job.sentAt).toBeNull();
        expect(dispatcher.jobRepository.update).toHaveBeenCalledWith(job);
    });

    it("delivers an unchanged legacy assignment job", async () => {
        const dispatcher = createDispatchService();
        const job = createJob({
            id: "legacy-valid-assignment",
            employeeScheduleId: 77,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            recipientPhone: "010-1111-2222",
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            payload: {
                clientId: 1,
                clientName: "김산모",
                employeeId: 30,
                employeeName: "홍제공",
                memberId: "employee:30",
                recipientName: "홍제공",
                recipientPhone: "010-1111-2222",
                templateVariables: {
                    employeeName: "홍제공",
                    clientName: "김산모",
                    serviceStartDate: "2026-07-15",
                },
            },
        });
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.claimedJobRead.mockResolvedValue(job);
        dispatcher.prisma.employee_schedule.findFirst.mockResolvedValue(createEmployeeSchedule());

        await dispatcher.service.dispatchDueJobs();

        expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledWith(job);
        expect(job.status).toBe("sent");
        expect(job.sentAt).not.toBeNull();
    });

    it("does not overwrite a claimed job when the final job read observes a concurrent cancellation", async () => {
        const builder = createService();
        const employeeRule = createRule({
            id: "rule-employee-pre-send-lost",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const job = builder.internals.buildEmployeeAssignmentJob(employeeRule, createEmployeeSchedule())!;
        const dispatcher = createDispatchService();
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.claimedJobRead.mockResolvedValue({
            ...job,
            status: "canceled",
            canceledAt: new Date("2026-08-01T00:00:00.000Z"),
            cancelReason: "사용자가 발송을 취소함",
        } as MessageTriggerJobEntity);

        await dispatcher.service.dispatchDueJobs();

        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        expect(dispatcher.prisma.employee_schedule.findFirst).not.toHaveBeenCalled();
        expect(dispatcher.jobRepository.update).toHaveBeenCalledTimes(1); // Only the pre-CAS snapshot write.
    });

    it("leaves a claimed assignment retryable when the final schedule read fails", async () => {
        const builder = createService();
        const employeeRule = createRule({
            id: "rule-employee-pre-send-read-failure",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const job = builder.internals.buildEmployeeAssignmentJob(employeeRule, createEmployeeSchedule())!;
        const dispatcher = createDispatchService();
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.claimedJobRead.mockResolvedValue(job);
        dispatcher.prisma.employee_schedule.findFirst.mockRejectedValue(new Error("schedule read failed"));

        await dispatcher.service.dispatchDueJobs();

        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        expect(dispatcher.jobRepository.update).toHaveBeenCalledTimes(1); // Only the pre-CAS snapshot write.
        expect(job.status).toBe("processing");
    });

    it("refuses a claimed assignment when its schedule was deleted", async () => {
        const builder = createService();
        const employeeRule = createRule({
            id: "rule-employee-pre-send-deleted",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const job = builder.internals.buildEmployeeAssignmentJob(employeeRule, createEmployeeSchedule())!;
        const dispatcher = createDispatchService();
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.claimedJobRead.mockResolvedValue(job);
        dispatcher.prisma.employee_schedule.findFirst.mockResolvedValue(null);

        await dispatcher.service.dispatchDueJobs();

        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        expect(job.status).toBe("canceled");
        expect(job.sentAt).toBeNull();
        expect(dispatcher.jobRepository.update).toHaveBeenCalledWith(job);
    });

    it.each([
        ["late link", "system:service_record_link", { endDate: new Date("2026-11-14T00:00:00.000Z"), replaced: false, terminatedAt: null }, true],
        ["link on end date", "system:service_record_link", { endDate: new Date("2026-11-05T00:00:00.000Z"), replaced: false, terminatedAt: null }, true],
        ["expired link", "system:service_record_link", { endDate: new Date("2026-11-04T00:00:00.000Z"), replaced: false, terminatedAt: null }, false],
        ["expired link at midnight", "system:service_record_link", { endDate: new Date("2026-11-04T00:00:00.000Z"), replaced: false, terminatedAt: null }, false, "2026-11-04T15:00:00.000Z"],
        ["link one millisecond before midnight", "system:service_record_link", { endDate: new Date("2026-11-04T00:00:00.000Z"), replaced: false, terminatedAt: null }, true, "2026-11-04T14:59:59.999Z"],
        ["replaced link", "system:service_record_link", { endDate: new Date("2026-11-14T00:00:00.000Z"), replaced: true, terminatedAt: null }, false],
        ["terminated link", "system:service_record_link", { endDate: new Date("2026-11-14T00:00:00.000Z"), replaced: false, terminatedAt: new Date() }, false],
        ["replaced past-end link", "system:service_record_link", { endDate: new Date("2026-11-04T00:00:00.000Z"), replaced: true, terminatedAt: null }, false],
        ["terminated past-end link", "system:service_record_link", { endDate: new Date("2026-11-04T00:00:00.000Z"), replaced: false, terminatedAt: new Date() }, false],
        ["deleted link schedule", "system:service_record_link", null, false],
        ["another rule", "rule-1", null, false],
    ])("dispatches three-day-old jobs only for an eligible automatic link: %s", async (_name, ruleId, schedule, sends, now = "2026-11-05T03:00:00.000Z") => {
        jest.useFakeTimers().setSystemTime(new Date(now));
        try {
            const dispatcher = createDispatchService();
            const job = createJob({ ruleId, employeeScheduleId: 10,
                templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
                payload: { memberId: "employee:30", recipientName: "제공인력", recipientPhone: "010-1234-5678",
                    buttonUrl: "https://mobile.test/service-record/efl_link",
                    templateVariables: { serviceRecordUrl: "https://mobile.test/service-record/efl_link" } },
                scheduledFor: new Date("2026-11-02T03:00:00.000Z") });
            dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            dispatcher.prisma.employee_schedule.findFirst.mockResolvedValue(schedule && {
                ...schedule,
                client: { serviceStatus: "waiting", bookingConfirmedAt: new Date("2026-01-01"), startDate: new Date("2026-11-03T00:00:00.000Z"), endDate: new Date("2026-11-14T00:00:00.000Z") },
            });

            await dispatcher.service.dispatchDueJobs();

            expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledTimes(sends ? 1 : 0);
            expect(job.status).toBe(sends ? "sent" : "canceled");
            if (!sends && ruleId === "system:service_record_link") {
                expect(job.cancelReason).toBe(_name.startsWith("expired link")
                    ? SERVICE_RECORD_LINK_ENDED_REASON
                    : "Service record link schedule ended or replaced");
            }
            if (ruleId === "rule-1") expect(job.cancelReason).toBe("기존 발송 예정 24시간 경과");
            else {
                expect(job.cancelReason).not.toBe("기존 발송 예정 24시간 경과");
                expect(dispatcher.prisma.employee_schedule.findFirst).toHaveBeenCalledWith({
                    where: { id: 10, branchId },
                    select: { endDate: true, replaced: true, terminatedAt: true,
                        client: { select: { serviceStatus: true, startDate: true, endDate: true, bookingConfirmedAt: true } } },
                });
            }
        } finally {
            jest.useRealTimers();
        }
    });

    it.each([
        ["automatic", "pre_booking", true],
        ["automatic", "waiting", false],
        ["automatic", "active", false],
        ["manual", "pre_booking", true],
        ["manual", "waiting", false],
        ["retry", "pre_booking", true],
        ["retry", "waiting", false],
        ["automatic", "waiting", true, "end"],
        ["manual", "waiting", true, "start"],
        ["retry", "waiting", true, "end"],
        ["manual", "waiting", false, "client"],
        ["automatic", "waiting", true, "confirmation"],
    ])("dispatch gates %s link jobs for %s clients (missing %s)", async (kind, serviceStatus, cancels, missing = "none") => {
        const dispatcher = createDispatchService();
        const job = createJob({
            ruleId: "system:service_record_link", employeeScheduleId: 10,
            templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            dedupeKey: kind === "automatic" ? "system:service_record_link:schedule:10:primary"
                : kind === "manual" ? "system:service_record_link:schedule:10:primary:manual:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
                    : "agent-sms-retry:synthetic-copy",
            payload: { memberId: "employee:30", recipientName: "제공인력", recipientPhone: "010-1234-5678",
                buttonUrl: "https://mobile.test/service-record/efl_link",
                templateVariables: { serviceRecordUrl: "https://mobile.test/service-record/efl_link" } },
        });
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.prisma.employee_schedule.findFirst.mockResolvedValue({
            endDate: new Date(Date.now() + 86400000), replaced: false, terminatedAt: null,
            client: missing === "client" ? null : {
                serviceStatus,
                bookingConfirmedAt: missing === "confirmation" || serviceStatus === "pre_booking" ? null : new Date("2026-01-01"),
                startDate: missing === "start" ? null : new Date(),
                endDate: missing === "end" ? null : new Date(Date.now() + 86400000),
            },
        });
        await dispatcher.service.dispatchDueJobs();
        expect(job.status).toBe(cancels ? "canceled" : "sent");
        expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledTimes(cancels ? 0 : 1);
        if (cancels) {
            expect(job.cancelReason).toBe("예약 전 고객이라 제공기록지 링크를 발송하지 않았습니다");
            expect(dispatcher.deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(job.nextAttemptAt).toBeNull();
            expect(dispatcher.jobRepository.update).toHaveBeenCalledWith(job);
        }
    });

    // 규칙 메시지-04: 대상 고객 상태 send-time gate.
    describe("target client status gate", () => {
        const kstDay = (offsetDays: number): Date => {
            const kst = new Date(Date.now() + 9 * 60 * 60 * 1000 + offsetDays * 86_400_000);
            return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate()));
        };
        const EFFECTIVE_STATUSES = [
            "pre_booking", "waiting", "active", "completed", "terminated", "replacement_requested",
        ] as const;
        type EffectiveStatus = (typeof EFFECTIVE_STATUSES)[number];
        const clientStatusFacts = (status: EffectiveStatus) => {
            switch (status) {
                case "pre_booking":
                    return { serviceStatus: null, bookingConfirmedAt: null, startDate: kstDay(3), endDate: kstDay(20) };
                case "waiting":
                    return { serviceStatus: null, bookingConfirmedAt: new Date("2026-01-01"), startDate: kstDay(3), endDate: kstDay(20) };
                case "active":
                    return { serviceStatus: null, bookingConfirmedAt: new Date("2026-01-01"), startDate: kstDay(-3), endDate: kstDay(10) };
                case "completed":
                    return { serviceStatus: null, bookingConfirmedAt: new Date("2026-01-01"), startDate: kstDay(-20), endDate: kstDay(-2) };
                case "terminated":
                case "replacement_requested":
                    return { serviceStatus: status, bookingConfirmedAt: new Date("2026-01-01"), startDate: kstDay(-3), endDate: kstDay(10) };
            }
        };
        const clientFacts = (status: EffectiveStatus) => ({ ...clientStatusFacts(status), phone: "010-1234-5678" });
        const targets: MessageTriggerTargetClientStatus[] = ["all", "pre_booking", "waiting", "active"];

        const dispatchWith = async (
            target: MessageTriggerTargetClientStatus,
            status: EffectiveStatus,
            jobOverrides: Parameters<typeof createJob>[0] = {},
        ) => {
            const dispatcher = createDispatchService();
            const job = createJob({ ruleId: "rule-target", ...jobOverrides });
            dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(
                createRule({ id: "rule-target", targetClientStatus: target }),
            );
            const readClientStatus = jest.fn().mockResolvedValue(clientFacts(status));
            dispatcher.prisma.client.findFirst.mockImplementation(async ({ select }: { select: { phone?: boolean } }) =>
                select.phone ? { phone: clientFacts(status).phone } : readClientStatus());
            dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            await dispatcher.service.dispatchDueJobs();
            return { dispatcher, job, readClientStatus };
        };

        it.each(targets.flatMap((target) => EFFECTIVE_STATUSES.map((status) => [
            target, status, target === "all" || target === status,
        ] as const)))("target %s with an effective %s client sends=%s", async (target, status, sends) => {
            const { dispatcher, job, readClientStatus } = await dispatchWith(target, status);

            expect(job.status).toBe(sends ? "sent" : "canceled");
            expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledTimes(sends ? 1 : 0);
            if (target === "all") {
                // 전체 skips the client status read and sends for every status.
                expect(readClientStatus).not.toHaveBeenCalled();
            }
            if (!sends) {
                expect(job.cancelReason).toContain("target_client_status_mismatch");
                expect(dispatcher.deliveryService.prepareJob).not.toHaveBeenCalled();
                expect(dispatcher.deliveryService.sendPreparedJob).not.toHaveBeenCalled();
                expect(job.attempts).toBe(0);
                expect(job.nextAttemptAt).toBeNull();
                expect(dispatcher.jobRepository.update).toHaveBeenCalledWith(job);
            }
        });

        it.each([
            ["open after end", "2026-12-08", null, "canceled"],
            ["open before end", "2026-12-20", null, "sent"],
            ["submitted before end", "2026-12-20", new Date("2026-12-08"), "canceled"],
        ] as const)("applies the active target to a client with records %s", async (_scenario, end, completedAt, expected) => {
            jest.useFakeTimers({ now: new Date("2026-12-09T03:00:00Z") });
            try {
                const dispatcher = createDispatchService();
                const job = createJob({ ruleId: "rule-target" });
                dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(
                    createRule({ id: "rule-target", targetClientStatus: "active" }),
                );
                dispatcher.prisma.client.findFirst.mockResolvedValue({
                    ...clientFacts("active"), serviceStatus: "active", endDate: new Date(end),
                });
                dispatcher.prisma.service_record_case.findMany.mockResolvedValue([{ clientId: job.clientId, completedAt, status: "IN_PROGRESS" }]);
                dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);

                await dispatcher.service.dispatchDueJobs();

                expect(job.status).toBe(expected);
                expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledTimes(expected === "sent" ? 1 : 0);
                if (end === "2026-12-20") {
                    expect(dispatcher.prisma.service_record_case.findMany).toHaveBeenCalledWith(expect.objectContaining({
                        where: expect.objectContaining({ branchId, clientId: { in: [job.clientId] } }),
                    }));
                }
            } finally {
                jest.useRealTimers();
            }
        });

        it("counts an unconfirmed client WITH dates as pre_booking, whatever the stored column says", async () => {
            const facts = { serviceStatus: "waiting", bookingConfirmedAt: null, startDate: kstDay(3), endDate: kstDay(20),
                phone: "010-1234-5678" };
            for (const [target, sends] of [["pre_booking", true], ["waiting", false]] as const) {
                const dispatcher = createDispatchService();
                const job = createJob({ ruleId: "rule-target" });
                dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(
                    createRule({ id: "rule-target", targetClientStatus: target }),
                );
                dispatcher.prisma.client.findFirst.mockResolvedValue(facts);
                dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
                await dispatcher.service.dispatchDueJobs();
                expect(job.status).toBe(sends ? "sent" : "canceled");
            }
        });

        it("reads the rule row at dispatch (including a global rule) and the client fresh by the job's client and branch", async () => {
            const { dispatcher, job } = await dispatchWith("waiting", "waiting");

            expect(job.status).toBe("sent");
            expect(dispatcher.ruleRepository.findByIdIncludingGlobal).toHaveBeenCalledWith(branchId, "rule-target");
            expect(dispatcher.prisma.client.findFirst).toHaveBeenCalledWith({
                where: { id: 1, branchId, deletedAt: null },
                select: { serviceStatus: true, startDate: true, endDate: true, bookingConfirmedAt: true },
            });
        });

        it("applies a global rule's target status (branch-scoped lookups cannot see it)", async () => {
            const dispatcher = createDispatchService();
            const job = createJob({ ruleId: "rule-global" });
            // findById is branch-scoped and returns null for a branchless rule;
            // only the global-aware lookup may be consulted.
            dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(
                createRule({ id: "rule-global", branchId: null, targetClientStatus: "active" }),
            );
            dispatcher.prisma.client.findFirst.mockResolvedValue(clientFacts("waiting"));
            dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            await dispatcher.service.dispatchDueJobs();

            expect(job.status).toBe("canceled");
            expect(job.cancelReason).toContain("target_client_status_mismatch");
        });

        it("uses the rule's value at dispatch time, not anything stored on the job", async () => {
            const dispatcher = createDispatchService();
            const job = createJob({ ruleId: "rule-target" });
            dispatcher.prisma.client.findFirst.mockResolvedValue(clientFacts("waiting"));
            dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);

            // First tick: the admin has set 진행 only.
            dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(
                createRule({ id: "rule-target", targetClientStatus: "active" }),
            );
            await dispatcher.service.dispatchDueJobs();
            expect(job.status).toBe("canceled");

            // The routine is then switched to 전체 and a resync re-pends the
            // system-canceled job; the gate re-reads the rule and now sends.
            job.status = "pending";
            job.cancelReason = null;
            job.canceledAt = null;
            dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(
                createRule({ id: "rule-target", targetClientStatus: "all" }),
            );
            await dispatcher.service.dispatchDueJobs();
            expect(job.status).toBe("sent");
        });

        it("sends a 대기-only job after 예약 확정 revives the skipped job (예약 전 -> 대기)", async () => {
            const dispatcher = createDispatchService();
            const job = createJob({ ruleId: "rule-target" });
            dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(
                createRule({ id: "rule-target", targetClientStatus: "waiting" }),
            );
            dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);

            // 09:00 — the client is still 예약 전.
            dispatcher.prisma.client.findFirst.mockResolvedValue(clientFacts("pre_booking"));
            await dispatcher.service.dispatchDueJobs();
            expect(job.status).toBe("canceled");
            expect(job.cancelReason).toContain("target_client_status_mismatch");
            expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();

            // 14:00 — [예약 확정]; the resync's upsert flips the (non-user)
            // canceled row back to pending, which dispatch evaluates again.
            job.status = "pending";
            job.cancelReason = null;
            job.canceledAt = null;
            dispatcher.prisma.client.findFirst.mockResolvedValue(clientFacts("waiting"));
            await dispatcher.service.dispatchDueJobs();
            expect(job.status).toBe("sent");
            expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledTimes(1);
        });

        it("does not apply the gate to a job with no client", async () => {
            const { dispatcher, job } = await dispatchWith("waiting", "pre_booking", { clientId: null });

            expect(job.status).toBe("sent");
            expect(dispatcher.prisma.client.findFirst).not.toHaveBeenCalled();
        });

        it("applies the gate for an employee-recipient job that has a client", async () => {
            const { job } = await dispatchWith("active", "waiting", {
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            });

            expect(job.status).toBe("canceled");
        });

        it.each([
            ["an agent-approved manual retry (agent-sms-retry dedupe key, original rule)", { ruleId: "rule-target", dedupeKey: "agent-sms-retry:approved-1" }],
            ["an agent-scheduled send (agent-sms rule id)", { ruleId: "agent-sms:approved-2", dedupeKey: "agent-sms:approved-2:client:1" }],
        ])("does not apply the gate to %s", async (_name, jobOverrides) => {
            const { dispatcher, job } = await dispatchWith("active", "waiting", jobOverrides);

            expect(job.status).toBe("sent");
            expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledTimes(1);
            expect(dispatcher.ruleRepository.findByIdIncludingGlobal).not.toHaveBeenCalled();
            expect(dispatcher.prisma.client.findFirst).not.toHaveBeenCalled();
        });

        it("still skips an automatic job with the same non-matching target and client", async () => {
            const { dispatcher, job } = await dispatchWith("active", "waiting", { dedupeKey: "rule-target:client:1:auto" });

            expect(job.status).toBe("canceled");
            expect(job.cancelReason).toContain("target_client_status_mismatch");
            expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it("skips a non-all target when the client row can no longer be read", async () => {
            const dispatcher = createDispatchService();
            const job = createJob({ ruleId: "rule-target" });
            dispatcher.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(
                createRule({ id: "rule-target", targetClientStatus: "active" }),
            );
            dispatcher.prisma.client.findFirst.mockResolvedValue(null);
            dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            await dispatcher.service.dispatchDueJobs();

            expect(job.status).toBe("canceled");
            expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        });
    });

    it("does not apply the pre_booking gate to a link job without a schedule id", async () => {
        const dispatcher = createDispatchService();
        const job = createJob({ templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            dedupeKey: "agent-sms-retry:synthetic-no-schedule",
            payload: { memberId: "employee:30", recipientName: "제공인력", recipientPhone: "010-1234-5678",
                buttonUrl: "https://mobile.test/service-record/efl_link",
                templateVariables: { serviceRecordUrl: "https://mobile.test/service-record/efl_link" } } });
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        await dispatcher.service.dispatchDueJobs();
        expect(job.cancelReason).toBe("제공기록지 링크가 철회되어 발송하지 않았습니다");
        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
        expect(dispatcher.prisma.employee_schedule.findFirst).not.toHaveBeenCalled();
    });

    it.each([
        ["replaced", { replaced: true }, "Service record link schedule ended or replaced"],
        ["terminated", { terminatedAt: new Date() }, "Service record link schedule ended or replaced"],
        ["expired", { endDate: new Date("2026-01-01") }, SERVICE_RECORD_LINK_ENDED_REASON],
        ["missing", null, "Service record link schedule ended or replaced"],
    ])("keeps %s cancellation ahead of pre_booking", async (_name, overrides, reason) => {
        const dispatcher = createDispatchService();
        const job = createJob({ ruleId: "system:service_record_link", employeeScheduleId: 10,
            templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            dedupeKey: "system:service_record_link:schedule:10:primary" });
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.prisma.employee_schedule.findFirst.mockResolvedValue(overrides && {
            endDate: new Date(Date.now() + 86400000), replaced: false, terminatedAt: null,
            client: { serviceStatus: "pre_booking", bookingConfirmedAt: null, startDate: new Date(), endDate: new Date() },
            ...overrides,
        });
        await dispatcher.service.dispatchDueJobs();
        expect(job.cancelReason).toBe(reason);
        expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
    });

    it("cancels a pending automatic link at dispatch when all records are submitted", async () => {
        const now = new Date("2026-12-09T03:00:00Z");
        const endDate = new Date("2026-12-20");
        jest.useFakeTimers({ now });
        try {
            const { service, prisma, jobRepository, deliveryService } = createDispatchService();
            const job = createJob({
                ruleId: SERVICE_RECORD_LINK_RULE_ID, employeeScheduleId: 10,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
                dedupeKey: "system:service_record_link:schedule:10:primary",
            });
            jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            prisma.employee_schedule.findFirst.mockResolvedValue({
                endDate, replaced: false, terminatedAt: null,
                client: {
                    endDate, serviceStatus: "active", startDate: new Date("2026-12-01"),
                    bookingConfirmedAt: new Date("2026-11-30"),
                },
            });
            prisma.service_record_case.findMany.mockResolvedValue([{ clientId: job.clientId, completedAt: now, status: "IN_PROGRESS" }]);

            await service.dispatchDueJobs();

            expect(job).toMatchObject({ status: "canceled", cancelReason: SERVICE_RECORD_LINK_ENDED_REASON });
            expect(jobRepository.update).toHaveBeenCalledWith(job);
            expect(deliveryService.sendJob).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it.each(["manual", "retry"])("does not apply automatic schedule/expiry cancels to a %s link", async (kind) => {
        const dispatcher = createDispatchService();
        const job = createJob({ ruleId: "system:service_record_link", employeeScheduleId: 10,
            templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            dedupeKey: kind === "manual" ? "system:service_record_link:schedule:10:primary:manual:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" : "agent-sms-retry:synthetic-copy",
            payload: { memberId: "employee:30", recipientName: "제공인력", recipientPhone: "010-1234-5678",
                buttonUrl: "https://mobile.test/service-record/efl_link",
                templateVariables: { serviceRecordUrl: "https://mobile.test/service-record/efl_link" } },
        });
        dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        dispatcher.prisma.employee_schedule.findFirst.mockResolvedValue({
            replaced: true, terminatedAt: new Date(), endDate: new Date("2026-01-01"),
            client: { serviceStatus: "waiting", bookingConfirmedAt: new Date("2026-01-01"), startDate: new Date(), endDate: new Date() },
        });
        await dispatcher.service.dispatchDueJobs();
        expect(job.status).toBe("sent");
        expect(dispatcher.deliveryService.sendJob).toHaveBeenCalledWith(job);
        expect(dispatcher.prisma.employee_schedule.findFirst).toHaveBeenCalledTimes(1);
        expect(dispatcher.prisma.employee_schedule.findFirst).toHaveBeenCalledWith({
            where: { id: 10, branchId },
            select: { client: { select: { serviceStatus: true, startDate: true, endDate: true, bookingConfirmedAt: true } } },
        });
    });

    it("cancels an existing pending job once its scheduled time is at least 24 hours old", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T12:00:00.000Z"));
        try {
            const { service, deliveryService, jobRepository } = createDispatchService();
            const job = createJob({
                scheduledFor: new Date("2026-07-08T12:00:00.000Z"),
            });
            jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);

            await service.dispatchDueJobs();

            expect(jobRepository.claimPendingWithRuleFence).toHaveBeenCalledWith(
                job.id,
                job.branchId,
                expect.any(Object),
                expect.any(Date),
            );
            expect(deliveryService.sendJob).not.toHaveBeenCalled();
            expect(job.status).toBe("canceled");
            expect(job.cancelReason).toBe("기존 발송 예정 24시간 경과");
            expect(jobRepository.update).toHaveBeenCalledWith(job);
        } finally {
            jest.useRealTimers();
        }
    });

    it("does not exempt a three-day-old manual service-record link job from the generic expiry", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-11-05T03:00:00.000Z"));
        try {
            const dispatcher = createDispatchService();
            const job = createJob({
                ruleId: "system:service_record_link", employeeScheduleId: 10,
                templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
                dedupeKey: "system:service_record_link:schedule:10:primary:manual:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                scheduledFor: new Date("2026-11-02T03:00:00.000Z"),
            });
            dispatcher.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            await dispatcher.service.dispatchDueJobs();
            expect(dispatcher.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(job.cancelReason).toBe("기존 발송 예정 24시간 경과");
            expect(dispatcher.prisma.employee_schedule.findFirst).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it("keeps a catch-up job behind its predecessor by the configured interval after downtime", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T12:10:00.000Z"));
        try {
            const { service, deliveryService, jobRepository, prisma } = createDispatchService();
            const job = createJob({
                scheduledFor: new Date("2026-07-09T12:03:00.000Z"),
                payload: {
                    memberId: "1",
                    recipientName: "김산모",
                    recipientPhone: "010-1234-5678",
                    templateVariables: {},
                    catchUp: {
                        batchId: "client:1:2026-07-09T12:00:00.000Z",
                        sequence: 2,
                        intervalMinutes: 3,
                        originalScheduledFor: "2026-07-07T00:00:00.000Z",
                        predecessorDedupeKey: "dedupe-predecessor",
                    },
                },
            });
            jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            prisma.message_trigger_job.findUnique.mockResolvedValue({
                status: "sent",
                sentAt: new Date("2026-07-09T12:10:00.000Z"),
                canceledAt: null,
                nextAttemptAt: null,
                updatedAt: new Date("2026-07-09T12:10:00.000Z"),
            });

            await service.dispatchDueJobs();

            expect(prisma.message_trigger_job.findUnique).toHaveBeenCalledWith({
                where: { dedupeKey: "dedupe-predecessor" },
                select: {
                    status: true,
                    scheduledFor: true,
                    sentAt: true,
                    canceledAt: true,
                    nextAttemptAt: true,
                    updatedAt: true,
                },
            });
            expect(deliveryService.sendJob).not.toHaveBeenCalled();
            expect(job.status).toBe("pending");
            expect(job.scheduledFor).toEqual(new Date("2026-07-09T12:13:00.000Z"));
            expect(jobRepository.update).toHaveBeenCalledWith(job);
        } finally {
            jest.useRealTimers();
        }
    });

    it("persists a settings refusal without incrementing attempts", async () => {
        const { service, deliveryService, jobRepository } = createDispatchService();
        const job = createJob({ attempts: 2 });
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        deliveryService.sendJob.mockImplementation(async () => {
            job.markNeedsSetup("필수 정보 누락 (name)");
            return false;
        });

        await service.dispatchDueJobs();

        expect(job.status).toBe("needs_setup");
        expect(job.attempts).toBe(2);
        expect(job.nextAttemptAt).toBeNull();
        expect(jobRepository.update).toHaveBeenCalledWith(job);
    });

    it("persists an automatic preparation refusal under its retained claim without authorizing dispatch", async () => {
        const { service, deliveryService, jobRepository, transaction } = createDispatchService();
        const job = createJob({ attempts: 2 });
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        deliveryService.prepareJob.mockImplementation(async () => {
            job.markNeedsSetup("필수 정보 누락 (name)");
            return null;
        });
        await service.dispatchDueJobs();
        expect(jobRepository.update).toHaveBeenCalledWith(expect.objectContaining({
            status: "needs_setup", claimToken: "claim-a", attempts: 2, nextAttemptAt: null,
        }));
        expect(deliveryService.sendPreparedJob).not.toHaveBeenCalled();
        expect(transaction.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it("terminal-fails after TRIGGER_JOB_MAX_ATTEMPTS transient defers", async () => {
        const { service, deliveryService, jobRepository } = createDispatchService();
        const job = createJob({ attempts: TRIGGER_JOB_MAX_ATTEMPTS - 1 });
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        deliveryService.sendJob.mockRejectedValue(
            new TriggerJobDeferredError("transient", "Provider timeout"),
        );

        await service.dispatchDueJobs();

        expect(job.status).toBe("failed");
        expect(job.attempts).toBe(TRIGGER_JOB_MAX_ATTEMPTS);
        expect(job.cancelReason).toBe("Provider timeout");
    });

    it("marks a raw transient Prisma delivery error failed instead of deferring", async () => {
        const { service, deliveryService, jobRepository } = createDispatchService();
        const job = createJob({ attempts: 0 });
        const prismaError = new Prisma.PrismaClientKnownRequestError("Can't reach database server", {
            code: "P1001",
            clientVersion: "test",
        });
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
        deliveryService.sendJob.mockRejectedValue(prismaError);

        await service.dispatchDueJobs();

        expect(job.status).toBe("failed");
        expect(job.attempts).toBe(0);
        expect(job.nextAttemptAt).toBeNull();
        expect(job.cancelReason).toContain("Can't reach database server");
        expect(jobRepository.update).toHaveBeenCalledWith(job);
    });

    it("reclaim marks stale processing job sent when a sent log exists; re-queues pending otherwise", async () => {
        const { service, jobRepository, messageLogRepository } = createDispatchService();
        const deliveredJob = createJob({ id: "job-delivered", status: "processing" });
        const unsentJob = createJob({ id: "job-unsent", status: "processing" });
        jobRepository.findStaleProcessingSystemScope.mockResolvedValue([deliveredJob, unsentJob]);
        messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(new Set([deliveredJob.id]));

        await service.dispatchDueJobs();

        expect(deliveredJob.status).toBe("sent");
        expect(unsentJob.status).toBe("pending");
        expect(unsentJob.attempts).toBe(1);
        expect(unsentJob.nextAttemptAt).toBeInstanceOf(Date);
        expect(jobRepository.reclaimWithClaimFence).toHaveBeenCalledTimes(2);
    });

    describe("reclaim of an unattempted manual reservation or quiet hold", () => {
        const createReclaimFixture = () => {
            const fx = createDispatchService();
            const job = Object.assign(createJob({
                id: "manual-reservation", status: "processing", attempts: 0,
                scheduledFor: new Date("2026-11-05T12:00:00.000Z"),
            }), {
                templateKey: MANUAL_SMS_TEMPLATE_KEY,
                claimToken: "claim-manual-reservation",
                processingDeadlineAt: new Date("2026-11-05T12:05:00.000Z"),
            });
            job.payload.existingMessageLogId = 17;
            const snapshot = {
                status: job.status, claimToken: job.claimToken,
                updatedAt: job.updatedAt, processingDeadlineAt: job.processingDeadlineAt,
            };
            const acceptance = {
                id: 17, branchId: job.branchId, triggerJobId: job.id, provider: "aligo_sms",
                providerAcceptanceState: "prepared", providerCallStartedAt: null as Date | null,
                providerAcceptanceKey: "acceptance-reservation",
                providerAcceptanceFingerprint: "reservation-fingerprint",
            };
            const findFirst = jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
                Object.entries(where).every(([key, value]) => acceptance[key as keyof typeof acceptance] === value)
                    ? acceptance : null);
            Object.assign(fx.prisma, { message_log: { findFirst } });
            const readQuietHold = jest.fn().mockResolvedValue(null);
            Object.assign(fx.jobRepository, { readQuietHold });
            fx.jobRepository.findStaleProcessingSystemScope.mockResolvedValue([job]);
            return { ...fx, job, snapshot, acceptance, findFirst, readQuietHold };
        };

        it("reclaims a captured unheld manual reservation with its null retry marker and original content intact", async () => {
            const fx = createReclaimFixture();
            const payload = structuredClone(fx.job.payload);
            const scheduledFor = fx.job.scheduledFor;
            const dedupeKey = fx.job.dedupeKey;

            await fx.service.dispatchDueJobs();

            expect(fx.readQuietHold).toHaveBeenCalledWith(fx.job);
            expect(fx.findFirst).toHaveBeenCalledWith({ where: {
                branchId: fx.job.branchId, triggerJobId: fx.job.id, id: 17,
                provider: "aligo_sms", providerAcceptanceState: "prepared", providerCallStartedAt: null,
            } });
            expect(fx.jobRepository.reclaimWithClaimFence).toHaveBeenCalledWith(fx.job, fx.snapshot);
            expect(fx.jobRepository.reclaimWithClaimFence).toHaveBeenCalledTimes(1);
            expect(fx.job.status).toBe("pending");
            expect(fx.job.nextAttemptAt).toBeNull();
            expect(fx.job.attempts).toBe(0);
            expect(fx.job.payload).toEqual(payload);
            expect(fx.job.scheduledFor).toBe(scheduledFor);
            expect(fx.job.dedupeKey).toBe(dedupeKey);
            expect(fx.job.claimToken).toBeNull();
            expect(fx.job.processingDeadlineAt).toBeNull();
            expect(fx.jobRepository.update).not.toHaveBeenCalled();
            expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendPreparedJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it.each([false, true])("retains a genuine hold release time (existing retry marker=%s)", async existing => {
            const fx = createReclaimFixture();
            // Exercise the hold condition independently of the manual-template condition.
            fx.job.templateKey = MessageTriggerTemplateKey.CLIENT_GREETING;
            const releaseAt = new Date("2026-11-05T23:00:00.000Z");
            const nextAttemptAt = existing ? new Date("2026-11-05T23:05:00.000Z") : null;
            fx.job.nextAttemptAt = nextAttemptAt;
            fx.readQuietHold.mockResolvedValue({ releaseAt });

            await fx.service.dispatchDueJobs();

            expect(fx.job.status).toBe("pending");
            expect(fx.job.nextAttemptAt).toBe(nextAttemptAt ?? releaseAt);
            expect(fx.job.attempts).toBe(0);
            expect(fx.jobRepository.reclaimWithClaimFence).toHaveBeenCalledWith(fx.job, fx.snapshot);
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it.each(["missing", "missing key", "missing fingerprint", "started", "uncertain", "dispatching"])(
            "refuses an unsafe manual reservation: %s", async condition => {
                const fx = createReclaimFixture();
                if (condition === "missing") fx.acceptance.id = 18;
                if (condition === "missing key") fx.acceptance.providerAcceptanceKey = "";
                if (condition === "missing fingerprint") fx.acceptance.providerAcceptanceFingerprint = "";
                if (condition === "started") fx.acceptance.providerCallStartedAt = new Date("2026-11-05T12:01:00.000Z");
                if (condition === "uncertain") {
                    fx.messageLogRepository.findUncertainTriggerJobIdsSystemScope.mockResolvedValue(new Set([fx.job.id]));
                }
                if (condition === "dispatching") {
                    fx.job.status = "dispatching";
                    fx.snapshot.status = "dispatching";
                }

                await fx.service.dispatchDueJobs();

                expect(fx.job.status).toBe("failed");
                expect(fx.job.cancelReason).toContain("불확실");
                expect(fx.job.nextAttemptAt).toBeNull();
                expect(fx.job.attempts).toBe(0);
                expect(fx.jobRepository.reclaimWithClaimFence).toHaveBeenCalledWith(fx.job, fx.snapshot);
                if (condition === "started") {
                    expect(fx.findFirst).toHaveBeenCalledWith({ where: expect.objectContaining({
                        providerAcceptanceState: "prepared", providerCallStartedAt: null,
                    }) });
                }
                if (condition === "uncertain" || condition === "dispatching") {
                    expect(fx.findFirst).not.toHaveBeenCalled();
                }
                expect(fx.jobRepository.update).not.toHaveBeenCalled();
                expect(fx.deliveryService.sendPreparedJob).not.toHaveBeenCalled();
                expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            },
        );

        it("does not overwrite a newer holder or clear the stale claim when the reclaim fence refuses", async () => {
            const fx = createReclaimFixture();
            fx.jobRepository.reclaimWithClaimFence.mockResolvedValue(false);

            await fx.service.dispatchDueJobs();

            expect(fx.jobRepository.reclaimWithClaimFence).toHaveBeenCalledWith(fx.job, fx.snapshot);
            expect(fx.job.claimToken).toBe(fx.snapshot.claimToken);
            expect(fx.job.processingDeadlineAt).toBe(fx.snapshot.processingDeadlineAt);
            expect(fx.jobRepository.update).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendPreparedJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });
    });

    it("does not requeue a stale dispatch-authorized job after a worker crash", async () => {
        const { service, jobRepository, messageLogRepository } = createDispatchService();
        const dispatchingJob = createJob({ id: "job-dispatching", status: "dispatching" });
        jobRepository.findStaleProcessingSystemScope.mockResolvedValue([dispatchingJob]);
        messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(new Set());

        await service.dispatchDueJobs();

        expect(dispatchingJob.status).toBe("failed");
        expect(dispatchingJob.cancelReason).toContain("불확실");
        expect(dispatchingJob.nextAttemptAt).toBeNull();
        expect(jobRepository.reclaimWithClaimFence).toHaveBeenCalledWith(dispatchingJob, expect.objectContaining({ status: "dispatching" }));
    });

    it("reclaim terminal-fails a stale job whose provider attempt is uncertain instead of resending it", async () => {
        // Provider accepted (or the call went ambiguous) but the local result
        // save failed: the message_log row stays started/uncertain. Reclaiming
        // that job into pending would cross the provider boundary a second
        // time for an attempt that may already be accepted.
        const { service, jobRepository, messageLogRepository } = createDispatchService();
        const uncertainJob = createJob({ id: "job-uncertain", status: "processing" });
        const unsentJob = createJob({ id: "job-plain-unsent", status: "processing" });
        jobRepository.findStaleProcessingSystemScope.mockResolvedValue([uncertainJob, unsentJob]);
        messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(new Set());
        messageLogRepository.findUncertainTriggerJobIdsSystemScope.mockResolvedValue(
            new Set([uncertainJob.id]),
        );

        await service.dispatchDueJobs();

        expect(uncertainJob.status).toBe("failed");
        expect(uncertainJob.cancelReason).toContain("불확실");
        expect(uncertainJob.nextAttemptAt).toBeNull();
        // The job without an uncertain log still follows the bounded requeue path.
        expect(unsentJob.status).toBe("pending");
        expect(unsentJob.nextAttemptAt).toBeInstanceOf(Date);
        expect(jobRepository.reclaimWithClaimFence).toHaveBeenCalledTimes(2);
    });

    it("an externally approved branch recovers via the scheduler tick without any page load", async () => {
        const { service, ruleRepository, jobRepository, messageSenderApprovalService } =
            createDispatchService();
        const inactiveDefault = createRule({
            id: "rule-default-approved-by-admin",
            isActive: false,
            isDefault: true,
            jobsStale: true,
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            updatedAt: new Date("2026-07-08T00:00:00.000Z"),
        });
        const order: string[] = [];
        jobRepository.findStaleProcessingSystemScope.mockImplementation(async () => {
            order.push("reclaim");
            return [];
        });
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockImplementation(async () => {
            order.push("due");
            return [];
        });
        ruleRepository.findInactiveDefaultRules.mockImplementation(async () => {
            order.push("recover");
            return [inactiveDefault];
        });
        ruleRepository.findStaleRules.mockImplementation(async () => {
            order.push("stale");
            return [inactiveDefault];
        });
        messageSenderApprovalService.getApprovedBranches.mockResolvedValue(
            new Map([[branchId, new Date("2026-07-09T00:00:00.000Z")]]),
        );
        ruleRepository.update.mockResolvedValue(inactiveDefault);
        const internals = service as unknown as ServiceInternals;
        const rebuildSpy = jest.spyOn(internals, "rebuildJobsForRule").mockResolvedValue(undefined);

        await service.dispatchDueJobs();

        expect(order).toEqual(["reclaim", "recover", "stale", "due"]);
        expect(ruleRepository.update).toHaveBeenCalledWith(
            branchId,
            inactiveDefault,
            expect.any(Object),
        );
        expect(ruleRepository.markJobsStale).toHaveBeenCalledWith(
            inactiveDefault.branchId,
            inactiveDefault.id,
            expect.any(Object),
        );
        expect(rebuildSpy).toHaveBeenCalledWith(
            inactiveDefault.branchId,
            inactiveDefault,
            false,
            expect.any(Object),
        );
    });

    it("a failing per-job status write does not abort the rest of the batch", async () => {
        const { service, deliveryService, jobRepository } = createDispatchService();
        const firstJob = createJob({ id: "job-first" });
        const secondJob = createJob({ id: "job-second" });
        const logger = (service as unknown as {
            logger: { error: (message: string, stack?: string) => void };
        }).logger;
        jest.spyOn(logger, "error").mockImplementation(() => undefined);
        jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([firstJob, secondJob]);
        jobRepository.update.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("write failed"));

        await service.dispatchDueJobs();

        expect(deliveryService.sendJob).toHaveBeenCalledTimes(2);
        expect(firstJob.status).toBe("sent");
        expect(secondJob.status).toBe("sent");
        expect(jobRepository.update).toHaveBeenCalledTimes(4);
    });

    it("processStaleRuleRebuilds rebuilds an active stale rule and clears the flag when unchanged", async () => {
        const { service, ruleRepository, jobRepository } = createDispatchService();
        const staleRule = createRule({
            id: "rule-stale-active",
            jobsStale: true,
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            updatedAt: new Date("2026-06-02T00:00:00.000Z"),
        });
        ruleRepository.findStaleRules.mockResolvedValue([staleRule]);
        const internals = service as unknown as ServiceInternals;
        const rebuildSpy = jest.spyOn(internals, "rebuildJobsForRule").mockResolvedValue(undefined);

        await internals.processStaleRuleRebuilds();

        expect(ruleRepository.findStaleRules).toHaveBeenCalledWith(10);
        expect(jobRepository.cancelPendingByRuleId).toHaveBeenCalledWith(staleRule.id, "규칙 재생성");
        expect(rebuildSpy).toHaveBeenCalledWith(
            staleRule.branchId,
            staleRule,
            false,
            expect.any(Object),
        );
        expect(ruleRepository.clearJobsStaleIfUnchanged).toHaveBeenCalledWith(
            staleRule.id,
            staleRule.updatedAt,
            expect.any(Object),
        );
        expect(jobRepository.cancelPendingOlderThan).not.toHaveBeenCalled();
    });

    it("reconciles a rebuilt same-dedupe pending job using the rule update fence", async () => {
        const { service, ruleRepository, jobRepository } = createService();
        const ruleUpdatedAt = new Date("2026-07-09T00:00:00.000Z");
        const rebuiltRule = createRule({
            id: "rule-rebuilt-dedupe",
            jobsStale: false,
            updatedAt: ruleUpdatedAt,
        });
        ruleRepository.findById.mockResolvedValue(rebuiltRule);
        jobRepository.hasActiveJobsBefore.mockResolvedValue(false);

        await expect(service.isRuleMutationComplete(
            branchId,
            rebuiltRule.id,
            { name: rebuiltRule.name },
        )).resolves.toBe(true);

        expect(jobRepository.hasActiveJobsBefore).toHaveBeenCalledWith(
            branchId,
            rebuiltRule.id,
            ruleUpdatedAt,
        );
    });

    it("stale rebuild batch-cancels pending jobs before rebuilding and does not recreate jobs older than the grace window", async () => {
        const now = new Date("2026-07-09T12:00:00.000Z");
        jest.useFakeTimers().setSystemTime(now);
        try {
            const ruleRepository = {
                findStaleRules: jest.fn(),
                clearJobsStaleIfUnchanged: jest.fn().mockResolvedValue(true),
            };
            const jobRepository = {
                cancelPendingByRuleId: jest.fn().mockResolvedValue(2),
                cancelPendingOlderThan: jest.fn().mockResolvedValue(0),
                cancelPendingForRuleGeneration: jest.fn().mockImplementation(async (
                    _branchId: string,
                    ruleId: string,
                    _expectedUpdatedAt: Date,
                    _expectedJobsStale: boolean,
                    reason: string,
                ) => {
                    await jobRepository.cancelPendingByRuleId(ruleId, reason);
                    return 2;
                }),
                upsertPending: jest.fn().mockResolvedValue(undefined),
                upsertPendingForRuleGeneration: jest.fn().mockImplementation(async (job: MessageTriggerJobEntity) => {
                    await jobRepository.upsertPending(job);
                    return job;
                }),
            };
            const messageSenderApprovalService = createMessageSenderApprovalService();
            const prisma = {
                client: {
                    findMany: jest.fn().mockResolvedValue([
                        {
                            id: 1,
                            name: "김산모",
                            phone: "010-1234-5678",
                            type: null,
                            startDate: new Date("2026-07-07T00:00:00.000Z"),
                            endDate: null,
                            duration: null,
                            fullPrice: null,
                            grant: null,
                            actualPrice: null,
                            createdAt: new Date("2026-07-01T00:00:00.000Z"),
                            area: null,
                        },
                    ]),
                },
            };
            const service = new MessageTriggerService(
                prisma as never,
                {} as never,
                messageSenderApprovalService as never,
                ruleRepository as never,
                jobRepository as never,
                createMessageLogRepository() as never,
                createSystemTemplateService() as never,
                createTemplateAutomationLock() as never,
                undefined,
                createOverrideRepository() as never,
                createAutomationActivationService() as never,
                createBranchLock(prisma) as never,
            undefined, createLegacyAutomationDeliveryGate(prisma as never, createBranchLock(prisma) as never));
            const staleRule = createRule({
                id: "rule-stale-past-cleanup",
                jobsStale: true,
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.SAME_DAY,
                offsetDays: 0,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
                updatedAt: new Date("2026-07-08T00:00:00.000Z"),
            });
            ruleRepository.findStaleRules.mockResolvedValue([staleRule]);
            const internals = service as unknown as ServiceInternals;

            await internals.processStaleRuleRebuilds();

            expect(jobRepository.cancelPendingByRuleId).toHaveBeenCalledWith(staleRule.id, "규칙 재생성");
            expect(prisma.client.findMany).toHaveBeenCalledTimes(1);
            expect(jobRepository.upsertPending).not.toHaveBeenCalled();
            expect(jobRepository.cancelPendingOlderThan).not.toHaveBeenCalled();
            expect(ruleRepository.clearJobsStaleIfUnchanged).toHaveBeenCalledWith(
                staleRule.id,
                staleRule.updatedAt,
                expect.any(Object),
            );
        } finally {
            jest.useRealTimers();
        }
    });

    it("processStaleRuleRebuilds leaves the flag set when the rule changed mid-rebuild and the next pass converges", async () => {
        const { service, ruleRepository } = createDispatchService();
        const staleRule = createRule({
            id: "rule-stale-changed",
            jobsStale: true,
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            updatedAt: new Date("2026-06-03T00:00:00.000Z"),
        });
        const editedRule = createRule({
            id: "rule-stale-changed",
            jobsStale: true,
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.AFTER_DAYS,
            offsetDays: 1,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            updatedAt: new Date("2026-06-03T00:01:00.000Z"),
        });
        ruleRepository.findStaleRules
            .mockResolvedValueOnce([staleRule])
            .mockResolvedValueOnce([editedRule]);
        ruleRepository.clearJobsStaleIfUnchanged
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);
        const internals = service as unknown as ServiceInternals;
        jest.spyOn(internals, "rebuildJobsForRule").mockResolvedValue(undefined);

        await internals.processStaleRuleRebuilds();
        await internals.processStaleRuleRebuilds();

        expect(ruleRepository.clearJobsStaleIfUnchanged).toHaveBeenCalledWith(
            staleRule.id,
            staleRule.updatedAt,
            expect.any(Object),
        );
        expect(ruleRepository.clearJobsStaleIfUnchanged).toHaveBeenCalledWith(
            editedRule.id,
            editedRule.updatedAt,
            expect.any(Object),
        );
        expect(internals.rebuildJobsForRule).toHaveBeenNthCalledWith(
            2,
            editedRule.branchId,
            editedRule,
            false,
            expect.any(Object),
        );
    });

    it("processStaleRuleRebuilds re-cancels pending jobs for a deactivated stale rule", async () => {
        const { service, ruleRepository, jobRepository } = createDispatchService();
        const inactiveRule = createRule({
            id: "rule-stale-inactive",
            isActive: false,
            jobsStale: true,
            updatedAt: new Date("2026-06-04T00:00:00.000Z"),
        });
        ruleRepository.findStaleRules.mockResolvedValue([inactiveRule]);
        const internals = service as unknown as ServiceInternals;
        const rebuildSpy = jest.spyOn(internals, "rebuildJobsForRule").mockResolvedValue(undefined);

        await internals.processStaleRuleRebuilds();

        expect(jobRepository.cancelPendingByRuleId).toHaveBeenCalledWith(
            inactiveRule.id,
            "Rule deactivated",
        );
        expect(rebuildSpy).not.toHaveBeenCalled();
        expect(ruleRepository.clearJobsStaleIfUnchanged).toHaveBeenCalledWith(
            inactiveRule.id,
            inactiveRule.updatedAt,
            expect.any(Object),
        );
    });

    it("drains older OFF-branch rules so the bounded stale queue reaches an enabled branch", async () => {
        const { service, ruleRepository, messageAutomationActivationService } = createDispatchService();
        const disabledRules = Array.from({ length: 12 }, (_, index) => createRule({
            id: `off-rule-${index}`,
            branchId,
            isActive: index === 0, // Legacy active bits must not rebuild under an OFF parent.
            jobsStale: true,
        }));
        const enabledRule = createRule({ id: "enabled-branch-rule", branchId: "other-branch", jobsStale: true });
        const queue = [...disabledRules, enabledRule];
        messageAutomationActivationService.getTriggerDispatchEnabled.mockImplementation(async (id: string) => id !== branchId);
        ruleRepository.findStaleRules.mockImplementation(async () => queue.filter((rule) => rule.jobsStale).slice(0, 10));
        ruleRepository.clearJobsStaleIfUnchanged.mockImplementation(async (id: string) => {
            queue.find((rule) => rule.id === id)!.jobsStale = false;
            return true;
        });
        const internals = service as unknown as ServiceInternals;
        const rebuildSpy = jest.spyOn(internals, "rebuildJobsForRule").mockResolvedValue(undefined);

        await internals.processStaleRuleRebuilds();
        await internals.processStaleRuleRebuilds();

        expect(queue.every((rule) => !rule.jobsStale)).toBe(true);
        expect(rebuildSpy).toHaveBeenCalledTimes(1);
        expect(rebuildSpy).toHaveBeenCalledWith(enabledRule.branchId, enabledRule, false, expect.any(Object));
    });

    it("does not rebuild or clear when a second stale worker loses the generation fence", async () => {
        const { service, ruleRepository, jobRepository } = createDispatchService();
        const staleRule = createRule({
            id: "rule-stale-worker-b",
            jobsStale: true,
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            updatedAt: new Date("2026-06-07T00:00:00.000Z"),
        });
        ruleRepository.findStaleRules.mockResolvedValue([staleRule]);
        jobRepository.cancelPendingForRuleGeneration.mockResolvedValue(null);
        const internals = service as unknown as ServiceInternals;
        const rebuildSpy = jest.spyOn(internals, "rebuildJobsForRule").mockResolvedValue(undefined);

        await internals.processStaleRuleRebuilds();

        expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
            staleRule.branchId,
            staleRule.id,
            staleRule.updatedAt,
            true,
            "규칙 재생성",
            expect.any(Object),
            expect.any(Object),
        );
        expect(rebuildSpy).not.toHaveBeenCalled();
        expect(ruleRepository.clearJobsStaleIfUnchanged).not.toHaveBeenCalled();
    });

    it("a throwing rebuild for one stale rule does not block the others", async () => {
        const { service, ruleRepository } = createDispatchService();
        const firstRule = createRule({
            id: "rule-stale-first",
            jobsStale: true,
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            updatedAt: new Date("2026-06-05T00:00:00.000Z"),
        });
        const secondRule = createRule({
            id: "rule-stale-second",
            jobsStale: true,
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            updatedAt: new Date("2026-06-06T00:00:00.000Z"),
        });
        ruleRepository.findStaleRules.mockResolvedValue([firstRule, secondRule]);
        const internals = service as unknown as ServiceInternals;
        jest.spyOn(internals, "rebuildJobsForRule")
            .mockRejectedValueOnce(new Error("rebuild failed"))
            .mockResolvedValueOnce(undefined);
        const logger = (service as unknown as {
            logger: { error: (message: string, stack?: string) => void };
        }).logger;
        jest.spyOn(logger, "error").mockImplementation(() => undefined);

        await internals.processStaleRuleRebuilds();

        expect(internals.rebuildJobsForRule).toHaveBeenCalledTimes(2);
        expect(ruleRepository.clearJobsStaleIfUnchanged).not.toHaveBeenCalledWith(
            firstRule.id,
            firstRule.updatedAt,
        );
        expect(ruleRepository.clearJobsStaleIfUnchanged).toHaveBeenCalledWith(
            secondRule.id,
            secondRule.updatedAt,
            expect.any(Object),
        );
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining(firstRule.id),
            expect.any(String),
        );
    });

    it("maps the service information name variable from the client name", () => {
        const rule = createRule({
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });

        const variables = buildClientTemplateVariables(rule, {
            name: "김지니",
            phone: "010-1234-5678",
            type: "A가1형",
            startDate: new Date("2026-06-12T00:00:00.000Z"),
            endDate: null,
            createdAt: new Date("2026-06-01T00:00:00.000Z"),
        });

        expect(variables).toEqual({
            name: "김지니",
            clientName: "김지니",
            phone: "010-1234-5678",
        });
    });

    it("maps CLIENT_GREETING template variables from the client", () => {
        const rule = createRule({
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });

        const variables = buildClientTemplateVariables(rule, {
            name: "김산모",
            phone: "010-9999-0000",
            type: null,
            startDate: null,
            endDate: null,
            createdAt: new Date("2026-06-27T00:00:00.000Z"),
        });

        expect(variables).toEqual({
            name: "김산모",
            clientName: "김산모",
            phone: "010-9999-0000",
        });
    });

    it("maps PRICE_INFO template variables including price/bank fields (data-minimization scoping)", () => {
        const rule = createRule({
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.PRICE_INFO,
        });

        const variables = buildClientTemplateVariables(rule, {
            name: "이고객",
            phone: "010-5555-6666",
            type: "B형",
            startDate: new Date("2026-07-01T00:00:00.000Z"),
            endDate: null,
            createdAt: null,
            fullPrice: "3000000",
            grant: "2000000",
            actualPrice: "1000000",
            area: { bankAccountInfo: { bankName: "신한은행", accNum: "110-123-456789" } },
        });

        expect(variables).toEqual({
            name: "이고객",
            clientName: "이고객",
            phone: "010-5555-6666",
            weeks: "0",
            duration: "",
            type: "B형",
            fullPrice: "3000000",
            grant: "2000000",
            actualPrice: "1000000",
            bankName: "신한은행",
            accNum: "110-123-456789",
        });
    });

    // Variables these templates deliberately do NOT get from buildClientTemplateVariables:
    // they are injected into the payload later by the delivery-time enricher (e.g. a signed
    // receipt URL), not derived from the client record at rule-build time.
    const DELIVERY_TIME_VARIABLES: Partial<Record<MessageTriggerTemplateKey, readonly string[]>> = {
        [MessageTriggerTemplateKey.SERVICE_END_NOTICE]: ["receiptUrl"],
    };

    // Tripwire: today buildClientTemplateVariables does NOT produce receiptUrl for
    // SERVICE_END_NOTICE (a later delivery-time enricher task injects it into the job
    // payload). If a future change makes the builder start supplying it, this must fail
    // so DELIVERY_TIME_VARIABLES above is consciously updated rather than silently stale.
    it("does not derive receiptUrl for SERVICE_END_NOTICE from the client record today", () => {
        const rule = createRule({
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE,
        });

        const variables = buildClientTemplateVariables(rule, {
            name: "자동발송 테스트",
            phone: "010-0000-6621",
            type: "A가1형",
            duration: 10,
            startDate: new Date("2026-08-31T00:00:00.000Z"),
            endDate: new Date("2026-09-11T00:00:00.000Z"),
            createdAt: new Date("2026-08-24T00:00:00.000Z"),
            fullPrice: "3000000",
            grant: "2000000",
            actualPrice: "1000000",
            area: { bankAccountInfo: { bankName: "신한은행", accNum: "110-123-456789" } },
        });

        expect(variables["receiptUrl"]).toBeUndefined();
    });

    it.each(CONFIGURABLE_SMS_TRIGGER_TEMPLATE_KEYS.filter((key) => MESSAGE_TRIGGER_TEMPLATE_CATALOG[key].allowedRecipientTypes.includes(MessageTriggerRecipientType.CLIENT)))(
        "builds every required %s variable from a complete client record",
        (templateKey) => {
            const rule = createRule({
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
                offsetDays: 7,
                templateKey,
            });

            const variables = buildClientTemplateVariables(rule, {
                name: "자동발송 테스트",
                phone: "010-0000-6621",
                type: "A가1형",
                duration: 10,
                startDate: new Date("2026-08-31T00:00:00.000Z"),
                endDate: new Date("2026-09-11T00:00:00.000Z"),
                createdAt: new Date("2026-08-24T00:00:00.000Z"),
                fullPrice: "3000000",
                grant: "2000000",
                actualPrice: "1000000",
                area: { bankAccountInfo: { bankName: "신한은행", accNum: "110-123-456789" } },
            });

            const deliveryTimeKeys = new Set(DELIVERY_TIME_VARIABLES[templateKey] ?? []);
            const missingRequiredVariables = MESSAGE_TRIGGER_TEMPLATE_CATALOG[templateKey]
                .requiredVariables
                .map((variable) => variable.key)
                .filter((key) => !deliveryTimeKeys.has(key))
                .filter((key) => !variables[key]?.trim());

            expect(missingRequiredVariables).toEqual([]);
        },
    );

    const createSyncService = (clientOverrides: Partial<{
        id: number;
        name: string;
        phone: string | null;
        type: string | null;
        startDate: Date | null;
        endDate: Date | null;
        serviceStatus: string | null;
        serviceEndNoticeSentAt: Date | null;
        createdAt: Date | null;
    }> = {}) => {
        const ruleRepository = {
            findAll: jest.fn(),
            findActiveByEventTypes: jest.fn(),
            findByIdIncludingGlobal: jest.fn(),
            create: jest.fn(),
        };
        // C4b: snapshot only rows actually submitted to this synthetic persistence boundary.
        const history = new Map<string, MessageTriggerJobEntity & { canceledByUser: boolean }>();
        const jobRepository = {
            upsertPending: jest.fn().mockResolvedValue(undefined),
            upsertPendingForRuleGeneration: jest.fn().mockImplementation(async (job: MessageTriggerJobEntity) => {
                await jobRepository.upsertPending(job);
                history.set(job.dedupeKey, Object.assign(structuredClone(job), { canceledByUser: false }));
                return job;
            }),
            findForClientAutomationReview: jest.fn(async (scope: string, clientId: number, ruleIds: string[]) =>
                [...history.values()].filter((row) => row.branchId === scope && row.clientId === clientId && ruleIds.includes(row.ruleId)).map((row) => structuredClone(row))),
            findPendingByRuleIdsAndClientId: jest.fn().mockResolvedValue([]),
            findQuietHeldClientJobs: jest.fn().mockResolvedValue([]),
            hasNewerClientRuleSibling: jest.fn().mockResolvedValue(false),
            cancelPendingByClientContext: jest.fn().mockResolvedValue(0),
            cancelProcessingClaim: jest.fn().mockResolvedValue(true),
            cancelPendingForRuleGeneration: jest.fn().mockImplementation(async (
                _branchId: string,
                ruleId: string,
                _expectedUpdatedAt: Date,
                _expectedJobsStale: boolean,
                reason: string,
                scope?: MessageTriggerJobCancellationScope,
            ) => {
                if (scope?.clientId === undefined) return 0;
                const jobs = await jobRepository.findPendingByRuleIdsAndClientId([ruleId], scope.clientId);
                for (const job of jobs) {
                    if (job.status === "needs_setup" && scope.needsSetup !== "all"
                        && !(scope.needsSetup === "within_window" && job.scheduledFor.getTime() > Date.now() - PAST_OCCURRENCE_GRACE_MS)) continue;
                    job.cancel(reason);
                    await jobRepository.update(job);
                }
                return jobs.length;
            }),
            update: jest.fn().mockResolvedValue(undefined),
        };
        const prisma = {
            $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
            $queryRaw: jest.fn(async (query: Prisma.Sql) => lockCandidateJobStatuses(query, history.values())),
            message_log: { findMany: jest.fn().mockResolvedValue([]) },
            // The client source reader reads the completion state of the client's record cases.
            service_record_case: { findMany: jest.fn().mockResolvedValue([]) },
            message_trigger_job: { findUnique: jest.fn(async ({ where }: { where: { dedupeKey: string } }) => {
                const row = history.get(where.dedupeKey); return row ? structuredClone(row) : null;
            }) },
            client: {
                findFirst: jest.fn().mockResolvedValue({
                    id: 1,
                    name: "김산모",
                    phone: "010-1234-5678",
                    type: null,
                    startDate: null,
                    endDate: null,
                    serviceEndNoticeSentAt: null, serviceRecordIncomplete: false,
                    createdAt: new Date("2026-06-27T00:00:00.000Z"),
                    ...clientOverrides,
                }),
            },
        };
        const messageLogRepository = createMessageLogRepository();
        const messageSenderApprovalService = createMessageSenderApprovalService();
        const systemSettingService = {
            getMessageAutomationPastTriggerConfig: jest.fn().mockResolvedValue({
                sendIntervalMinutes: 1,
                ruleOrder: [],
            }),
        };
        const messageAutomationActivationService = createAutomationActivationService();
        const messageAutomationBranchLockService = createBranchLock(prisma);
        const service = new MessageTriggerService(
            prisma as never,
            {} as never,
            messageSenderApprovalService as never,
            ruleRepository as never,
            jobRepository as never,
            messageLogRepository as never,
            createSystemTemplateService() as never,
            createTemplateAutomationLock(prisma) as never,
            systemSettingService as never,
            createOverrideRepository() as never,
            messageAutomationActivationService as never,
            messageAutomationBranchLockService as never,
        undefined, createLegacyAutomationDeliveryGate(prisma as never, messageAutomationBranchLockService as never));
        return {
            service,
            history,
            ruleRepository,
            jobRepository,
            prisma,
            messageSenderApprovalService,
            systemSettingService,
            messageAutomationActivationService,
            messageAutomationBranchLockService,
        };
    };

    describe("end notice held for an open service record (rebuild paths)", () => {
        const endDate = new Date("2026-12-26T00:00:00.000Z");
        const booked = new Date("2026-12-01T00:00:00.000Z");
        const open = (clientId: number) => ({ clientId, completedAt: null, status: "IN_PROGRESS" });
        const complete = (clientId: number) => ({ clientId, completedAt: booked, status: "SUBMITTED" });
        beforeEach(() => jest.useFakeTimers().setSystemTime(new Date("2026-12-20T00:00:00.000Z")));
        afterEach(() => jest.useRealTimers());
        const noticeRule = (overrides: Parameters<typeof createRule>[0] = {}) => createRule({
            eventType: MessageTriggerEventType.SERVICE_END, offsetType: MessageTriggerOffsetType.SAME_DAY,
            templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE, ...overrides });
        const clientRow = (id: number, extra: Record<string, unknown> = {}) => ({ id, name: `고객${id}`, phone: `010-0000-000${id}`,
            type: null, startDate: null, endDate, serviceStatus: "active", serviceEndNoticeSentAt: null, bookingConfirmedAt: booked,
            createdAt: new Date("2026-12-01T00:00:00.000Z"), ...extra });
        // 1 open and booked (held), 2 open but not booked, 3 complete, 4 no case, 5 latched with an open case.
        const rebuildFixture = (rule = noticeRule({ jobsStale: true })) => {
            const sync = createSyncService();
            const rows = [clientRow(1), clientRow(2, { bookingConfirmedAt: null }), clientRow(3), clientRow(4), clientRow(5)];
            Object.assign(sync.prisma.client, { findMany: jest.fn().mockResolvedValue(rows) });
            sync.prisma.service_record_case.findMany.mockResolvedValue([open(1), open(2), complete(3), open(5)]);
            Object.assign(sync.prisma, { admin_audit_event: { findMany: jest.fn().mockResolvedValue([{ targetId: "5" }]) } });
            const clearJobsStaleIfUnchanged = jest.fn().mockResolvedValue(true);
            Object.assign(sync.ruleRepository, { findStaleRules: jest.fn().mockResolvedValue([rule]), clearJobsStaleIfUnchanged });
            return { ...sync, rule, rows, clearJobsStaleIfUnchanged };
        };
        const upsertedClients = (sync: ReturnType<typeof rebuildFixture>) =>
            sync.jobRepository.upsertPendingForRuleGeneration.mock.calls.map((call) => (call[0] as MessageTriggerJobEntity).clientId);

        it("fills the source field of every client from one completion read and skips the latched one", async () => {
            const sync = rebuildFixture();
            await (sync.service as unknown as ServiceInternals).rebuildJobsForRule(branchId, sync.rule, false);

            expect(sync.prisma.service_record_case.findMany).toHaveBeenCalledTimes(1);
            expect(sync.prisma.service_record_case.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ branchId, clientId: { in: [1, 2, 3, 4, 5] } }) }));
            // Only the booked client with an open record is held; the latched client is skipped as before.
            expect(upsertedClients(sync)).toEqual([2, 3, 4]);
        });

        it("reads no completion state for a rule that is not an end-date rule", async () => {
            const sync = rebuildFixture(createRule({ eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS, offsetDays: 1, templateKey: MessageTriggerTemplateKey.SERVICE_INFO }));
            Object.assign(sync.rows[0]!, { startDate: new Date("2027-01-10T00:00:00.000Z") });
            await (sync.service as unknown as ServiceInternals).rebuildJobsForRule(branchId, sync.rule, false);
            expect(sync.prisma.service_record_case.findMany).not.toHaveBeenCalled();
        });

        it("a rule edit rebuilds no end-date job for the held client, keeps one for the others and cancels with a reversible reason", async () => {
            const sync = rebuildFixture();
            const reasons: string[] = [];
            sync.jobRepository.cancelPendingForRuleGeneration.mockImplementation(async (_b: string, _r: string, _u: Date, _s: boolean, reason: string) => {
                reasons.push(reason); return 1;
            });

            await (sync.service as unknown as ServiceInternals).processStaleRuleRebuilds();

            // processStaleRule cancels every pending job of the rule ("규칙 재생성", an ordinary rematerialization reason), then rebuilds.
            expect(reasons).toEqual(["규칙 재생성"]);
            expect(upsertedClients(sync)).toEqual([2, 3, 4]);
            expect(sync.clearJobsStaleIfUnchanged).toHaveBeenCalledTimes(1);
        });

        it("a client edit cancels the pending end-date job with 'Client data changed' and builds none while held", async () => {
            const sync = createSyncService({ endDate });
            const rule = noticeRule();
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
            sync.prisma.service_record_case.findMany.mockResolvedValue([]);
            await sync.service.syncClientRulesForClient(branchId, 1, false);
            expect(sync.history.size).toBe(1);

            sync.prisma.service_record_case.findMany.mockResolvedValue([open(1)]);
            sync.prisma.client.findFirst.mockResolvedValue({ ...(await sync.prisma.client.findFirst()), bookingConfirmedAt: booked, serviceStatus: "active" });
            sync.jobRepository.cancelPendingForRuleGeneration.mockClear();
            sync.jobRepository.upsertPendingForRuleGeneration.mockClear();
            await sync.service.syncClientRulesForClient(branchId, 1, false);

            expect(sync.jobRepository.cancelPendingForRuleGeneration.mock.calls.map((call) => call[4])).toEqual(["Client data changed"]);
            expect(sync.jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        });

        it("the same client without a record case keeps its end-date job through the same edit", async () => {
            const sync = createSyncService({ endDate });
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([noticeRule()]);
            sync.prisma.service_record_case.findMany.mockResolvedValue([]);
            await sync.service.syncClientRulesForClient(branchId, 1, false);
            sync.jobRepository.upsertPendingForRuleGeneration.mockClear();
            await sync.service.syncClientRulesForClient(branchId, 1, false);
            expect(sync.jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(1);
            expect((sync.jobRepository.upsertPendingForRuleGeneration.mock.calls[0]![0] as MessageTriggerJobEntity).scheduledFor.toISOString())
                .toBe("2026-12-26T00:00:00.000Z");
        });
    });

    describe("end notice held for an open service record (send time)", () => {
        const due = new Date("2026-12-26T00:00:00.000Z");
        const booked = new Date("2026-12-01T00:00:00.000Z");
        const jobId = "50000000-0000-4000-8000-000000000001";
        const open = [{ clientId: 1, completedAt: null, status: "IN_PROGRESS" }];
        const SETUP_REASON = "필수 정보 누락 (name)";
        beforeEach(() => jest.useFakeTimers().setSystemTime(due));
        afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

        type Facts = { cases?: object[]; latched?: boolean; booking?: Date | null; serviceStatus?: string; endDate?: Date; receipt?: boolean; beforeEnd?: boolean };
        const fixture = (facts: Facts = {}, jobPatch: Partial<MessageTriggerJobEntity> = {}) => {
            const fx = createDispatchService();
            const receipt = facts.receipt ?? true;
            if (receipt) Object.assign(fx.service, { receiptRetrySettings: {}, smsDelivery: {} });
            const rule = createRule({ id: "rule-end", eventType: MessageTriggerEventType.SERVICE_END,
                offsetType: facts.beforeEnd ? MessageTriggerOffsetType.BEFORE_DAYS : MessageTriggerOffsetType.SAME_DAY,
                ...(facts.beforeEnd ? { offsetDays: 2 } : {}), templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE });
            const source = { id: 1, name: "김산모", phone: "010-1234-5678", type: null, startDate: null, endDate: facts.endDate ?? due,
                serviceEndNoticeSentAt: null, serviceRecordIncomplete: false };
            const recipe = buildClientMessageRecipe(rule, source, new Date(due.getTime() - 60_000))!;
            const job = Object.assign(MessageTriggerJobEntity.create({ ...recipe, branchId }), { id: jobId }, jobPatch);
            fx.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
            fx.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([job]);
            // The pool-side reads of the ordinary dispatch path (terminated-client check, recipient refresh, provider log).
            fx.prisma.client.findFirst.mockImplementation(async ({ select }: { select: { serviceStatus?: boolean } }) =>
                select.serviceStatus ? { serviceStatus: "active" } : { phone: source.phone });
            Object.assign(fx.prisma, { message_log: { findFirst: jest.fn().mockResolvedValue(null) } });
            jest.spyOn(fx.service, "readClientAutomationSource").mockResolvedValue(source);
            // Keep the default claimed-row read of the dispatch gate and add the receipt sender approval row.
            fx.transaction.$queryRaw.mockResolvedValue([{ approved: true, status: "processing", claim_token: "claim-a",
                payload: { templateVariables: { [SMS_DELIVERY_SNAPSHOT_VARIABLE]: "synthetic-trigger-prepared" } } }]);
            fx.transaction.client.findFirst.mockResolvedValue({ serviceStatus: facts.serviceStatus ?? "active",
                endDate: facts.endDate ?? due, bookingConfirmedAt: facts.booking === undefined ? booked : facts.booking });
            fx.transaction.service_record_case.findMany.mockResolvedValue(facts.cases ?? open);
            if (facts.latched) Object.assign(fx.transaction, { admin_audit_event: { findMany: jest.fn().mockResolvedValue([{ targetId: "1" }]) } });
            const fenceOrdinaryReceiptPending = jest.fn().mockResolvedValue(false);
            Object.assign(fx.jobRepository, { fenceOrdinaryReceiptPending });
            return { ...fx, rule, job, fenceOrdinaryReceiptPending, cancelWrites: () => fx.transaction.message_trigger_job.updateMany.mock.calls };
        };

        it("cancels a due held job with the reversible reason before any receipt fence and sends nothing", async () => {
            const log = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
            const fx = fixture();
            fx.fenceOrdinaryReceiptPending.mockImplementation(() => { throw new Error("receipt fence reached"); });
            const childFence = jest.spyOn(fx.service as unknown as { fenceReceiptChild: () => unknown }, "fenceReceiptChild");

            await fx.service.dispatchDueJobs();

            expect(fx.transaction.message_trigger_job.updateMany).toHaveBeenCalledTimes(1);
            // Exactly the date reconciler's stale shape: no first_blocked_at, recovery_* or next_check_at.
            expect(fx.transaction.message_trigger_job.updateMany).toHaveBeenCalledWith({
                where: { id: jobId, branchId, clientId: 1, status: "pending", canceledByUser: false },
                data: { status: "canceled", canceledAt: expect.any(Date), cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON,
                    claimToken: null, nextAttemptAt: null },
            });
            expect(CLIENT_DATE_AUTOMATION_CHANGED_REASON).toBe("Service record dates changed");
            expect(fx.fenceOrdinaryReceiptPending).not.toHaveBeenCalled();
            expect(childFence).not.toHaveBeenCalled();
            expect(fx.jobRepository.claimPendingWithRuleFence).not.toHaveBeenCalled();
            expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(fx.job).toMatchObject({ status: "canceled", cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON });
            const line = log.mock.calls.map(([message]) => String(message)).find((message) => message.includes(jobId))!;
            expect(line).toContain(`branch ${branchId}`);
            expect(line).toContain("client 1");
            expect(line).not.toContain("김산모");
            expect(line).not.toContain("010-1234-5678");
        });

        it.each<[string, Facts]>([
            ["no record case", { cases: [] }],
            ["every case complete", { cases: [{ clientId: 1, completedAt: booked, status: "SUBMITTED" }] }],
            ["latched", { latched: true }],
            ["booking not confirmed", { booking: null }],
            ["replacement requested", { serviceStatus: "replacement_requested" }],
            ["end date before the rule starts", { endDate: new Date("2026-11-30T00:00:00.000Z") }],
        ])("goes on to the receipt checks when %s", async (_label, facts) => {
            const fx = fixture(facts);

            await fx.service.dispatchDueJobs();

            expect(fx.fenceOrdinaryReceiptPending).toHaveBeenCalledTimes(1);
            expect(fx.transaction.message_trigger_job.updateMany).not.toHaveBeenCalled();
            expect(fx.job.status).toBe("pending");
        });

        it("never holds a due end notice of a rule that sends before the end date: it goes on to the receipt checks", async () => {
            const fx = fixture({ beforeEnd: true });
            expect(isBeforeServiceEndReminder(fx.rule)).toBe(true);
            expect(fx.job).toMatchObject({ templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE, status: "pending" });

            await fx.service.dispatchDueJobs();

            // Same facts as the held-cancel test (open record, booked, active, end date in the rule), only the rule differs.
            expect(fx.transaction.message_trigger_job.updateMany).not.toHaveBeenCalled();
            expect(fx.fenceOrdinaryReceiptPending).toHaveBeenCalledTimes(1);
            expect(fx.job.status).toBe("pending");
        });

        it.each<[string, Partial<MessageTriggerJobEntity>]>([
            ["a manual job", { ruleId: SERVICE_END_NOTICE_RULE_ID, dedupeKey: "system:service_end_notice:client:1:manual:70000000-0000-4000-8000-000000000001" }],
            ["a task job", { payload: { memberId: "1", recipientName: "x", recipientPhone: "01", templateVariables: {},
                taskAutomationReference: { version: 1 } as never } }],
            ["a receipt recovery child", { dedupeKey: `${RECEIPT_RECOVERY_PREFIX}00000000-0000-4000-8000-000000000009` }],
        ])("never holds %s", async (_label, patch) => {
            const fx = fixture({}, patch);
            jest.spyOn(fx.service as unknown as { fenceReceiptChild: () => Promise<string> }, "fenceReceiptChild").mockResolvedValue("lost");

            await fx.service.dispatchDueJobs();

            expect(fx.transaction.client.findFirst).not.toHaveBeenCalledWith(expect.objectContaining({ select: { serviceStatus: true, endDate: true, bookingConfirmedAt: true } }));
            expect(fx.transaction.message_trigger_job.updateMany).not.toHaveBeenCalled();
        });

        it("marks a held job that the provider already accepted as sent instead of cancelling it", async () => {
            const fx = fixture();
            fx.messageLogRepository.findSentTriggerJobIdsSystemScope.mockResolvedValue(new Set([jobId]));

            await fx.service.dispatchDueJobs();

            expect(fx.transaction.message_trigger_job.updateMany).not.toHaveBeenCalled();
            expect(fx.transaction.client.findFirst).not.toHaveBeenCalled();
            expect(fx.job.status).toBe("sent");
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it("refuses a resend of a held needs_setup job: 409, row untouched, no rebuild", async () => {
            const fx = fixture({}, { status: "needs_setup", cancelReason: SETUP_REASON, attempts: 1, claimToken: "claim-old" });
            fx.jobRepository.findByIdInBranch.mockResolvedValue(fx.job);
            fx.messageSenderApprovalService.getApprovedBranchIds.mockResolvedValue(new Set([branchId]));
            const rebuild = jest.spyOn(fx.service as unknown as { rebuildClaimedJobFromRecipe: () => unknown }, "rebuildClaimedJobFromRecipe");

            await expect(fx.service.resendNeedsSetupJob(branchId, jobId)).rejects.toMatchObject({ status: 409 });

            expect(fx.transaction.message_trigger_job.updateMany).not.toHaveBeenCalled();
            expect(fx.jobRepository.claimNeedsSetupWithRuleFence).not.toHaveBeenCalled();
            expect(fx.jobRepository.update).not.toHaveBeenCalled();
            expect(rebuild).not.toHaveBeenCalled();
            expect(fx.fenceOrdinaryReceiptPending).not.toHaveBeenCalled();
            expect(fx.job).toMatchObject({ status: "needs_setup", cancelReason: SETUP_REASON });
        });

        it("sends the end-date job of a client without a record case as before", async () => {
            const fx = fixture({ cases: [], receipt: false });
            await fx.service.dispatchDueJobs();

            expect(fx.transaction.message_trigger_job.updateMany).not.toHaveBeenCalled();
            expect(fx.job.status).toBe("sent");
            expect(fx.deliveryService.sendJob).toHaveBeenCalledTimes(1);
        });

        it("ends a held job that reaches the claimed-recipe rebuild in a race with a reversible reason", async () => {
            const fx = fixture();
            jest.spyOn(fx.service, "readClientAutomationSource").mockResolvedValue({ id: 1, name: "김산모", phone: "010-1234-5678", type: null,
                startDate: null, endDate: due, serviceEndNoticeSentAt: null, serviceStatus: "active", serviceRecordIncomplete: true });

            const rebuilt = await (fx.service as unknown as { rebuildClaimedJobFromRecipe: (job: MessageTriggerJobEntity, resend: boolean) => Promise<boolean> })
                .rebuildClaimedJobFromRecipe(fx.job, false);

            // deriveDispatchRecipe finds no recipe -> "target-changed" -> cancelled with the end notice's client-change reason.
            expect(rebuilt).toBe(false);
            expect(fx.job).toMatchObject({ status: "canceled", cancelReason: "Client data changed" });
        });
    });

    describe("receipt recovery of a client held for an open service record", () => {
        const endDate = new Date("2026-12-26T00:00:00.000Z");
        const parentDue = endDate; // 09:00 KST on the original end date
        const laterEnd = new Date("2027-01-25T00:00:00.000Z"); // the end date moved 30 days later
        const day = 24 * 60 * 60_000;
        const epoch = new Date("2026-12-20T00:00:00.000Z");
        beforeEach(() => jest.useFakeTimers().setSystemTime(parentDue));
        afterEach(() => jest.useRealTimers());

        const fixture = (source: { endDate?: Date; serviceRecordIncomplete?: boolean; phone?: string | null; latch?: Date } = {}) => {
            const fx = createDispatchService();
            const rule = createRule({ id: "rule-end", eventType: MessageTriggerEventType.SERVICE_END,
                offsetType: MessageTriggerOffsetType.SAME_DAY, templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE });
            const checkReceiptRecovery = jest.fn().mockResolvedValue({ kind: "ready", documentId: 5 });
            Object.assign(fx.service, { receiptRetrySettings: { readMemberEpoch: jest.fn().mockResolvedValue(epoch) },
                smsDelivery: { checkReceiptRecovery } });
            fx.ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
            jest.spyOn(fx.service, "readClientAutomationSource").mockResolvedValue({ id: 1, name: "김산모",
                phone: source.phone === undefined ? "010-1234-5678" : source.phone, type: null, startDate: null,
                endDate: source.endDate ?? endDate, serviceStatus: "active", serviceEndNoticeSentAt: null,
                serviceRecordIncomplete: source.serviceRecordIncomplete ?? true,
                ...(source.latch ? { serviceRecordCompletedForDispatchAt: source.latch } : {}) });
            const payload = { receiptRecovery: { event: rule.eventType, slot: receiptRuleSlot(rule), documentId: 5, admittedDocumentId: 5 } };
            const parent = { id: "parent-1", branchId, clientId: 1, ruleId: rule.id, employeeScheduleId: null, status: "canceled",
                originalJobId: null, recoveryState: "eligible", nextCheckAt: parentDue, recoveryReason: "live_unsigned_contract",
                recoveryEpoch: epoch, canceledByUser: false, scheduledFor: parentDue, templateKey: rule.templateKey,
                recipientType: "CLIENT", dedupeKey: "automatic-parent", payload };
            const child = { ...parent, id: "child-1", originalJobId: parent.id, dedupeKey: RECEIPT_RECOVERY_PREFIX + parent.id,
                status: "pending", recoveryState: null, nextCheckAt: null, claimToken: null, createdAt: parentDue, updatedAt: parentDue,
                recipientPhone: "010-1234-5678", scheduledFor: parentDue, payload: { memberId: "1" } };
            const tx = {
                $queryRaw: jest.fn().mockResolvedValue([{ id: 1, approved: true }]),
                message_trigger_job: {
                    findFirst: jest.fn(async ({ where }: { where: { id: string } }) =>
                        where.id === child.id ? child : where.id === parent.id ? { ...parent, recoveryState: "admitted" } : null),
                    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                    create: jest.fn(),
                    delete: jest.fn(),
                },
                message_log: { findFirst: jest.fn().mockResolvedValue(null) },
                $executeRaw: jest.fn().mockResolvedValue(0),
                client: { findFirst: jest.fn() },
            };
            const internals = fx.service as unknown as {
                admitReceiptRecovery: (tx: unknown, id: string, branchId: string, now: Date, eager: boolean) => Promise<void>;
                fenceReceiptChild: (tx: unknown, selected: unknown, stage: string, prepared?: unknown, expire?: boolean,
                    skipMessage?: string) => Promise<string>;
            };
            const admit = async (now: Date) => {
                tx.message_trigger_job.findFirst.mockImplementation(async () => parent);
                tx.message_trigger_job.updateMany.mockClear();
                await internals.admitReceiptRecovery(tx, parent.id, branchId, now, true);
                const [call] = tx.message_trigger_job.updateMany.mock.calls;
                return call?.[0]?.data as { recoveryState: string; nextCheckAt: Date | null } | undefined;
            };
            return { ...fx, rule, parent, child, tx, admit, internals, checkReceiptRecovery };
        };

        it("keeps the waiting parent eligible with a later check and sends nothing while the client is held", async () => {
            const fx = fixture();
            const now = new Date(parentDue.getTime() + day);

            const data = await fx.admit(now);

            expect(data).toMatchObject({ recoveryState: "eligible" });
            expect(data!.nextCheckAt!.getTime()).toBe(now.getTime() + 60_000);
            expect(fx.tx.message_trigger_job.create).not.toHaveBeenCalled();
            expect(fx.checkReceiptRecovery).not.toHaveBeenCalled();
        });

        it("keeps a held parent without a phone waiting as well", async () => {
            const fx = fixture({ phone: null });
            expect(await fx.admit(new Date(parentDue.getTime() + day))).toMatchObject({ recoveryState: "eligible" });
        });

        it("counts the 90 days from the later end-date due time, not from the original slot", async () => {
            const fx = fixture({ endDate: laterEnd });
            expect(await fx.admit(new Date(parentDue.getTime() + 90 * day + 60_000))).toMatchObject({ recoveryState: "eligible" });
            expect(await fx.admit(new Date(laterEnd.getTime() + 90 * day - 60_000))).toMatchObject({ recoveryState: "eligible" });
            expect(await fx.admit(new Date(laterEnd.getTime() + 90 * day + 60_000))).toMatchObject({ recoveryState: "ineligible_terminal", nextCheckAt: null });
        });

        it("once the client is latched the existing recovery behaviour applies (the readiness check runs)", async () => {
            const fx = fixture({ serviceRecordIncomplete: false, latch: new Date(parentDue.getTime() + day) });
            fx.checkReceiptRecovery.mockResolvedValue({ kind: "waiting" });
            const now = new Date(parentDue.getTime() + 2 * day);

            await fx.admit(now);

            expect(fx.checkReceiptRecovery).toHaveBeenCalledTimes(1);
        });

        it("does not permit a transport retry of a held client's child", async () => {
            const fx = fixture();
            const job = MessageTriggerJobEntity.reconstitute(fx.child.id, branchId, fx.rule.id, "processing", parentDue, null, null, null, 1, null,
                MessageTriggerRecipientType.CLIENT, "010-1234-5678", MessageTriggerTemplateKey.SERVICE_END_NOTICE, fx.child.dedupeKey,
                { memberId: "1", recipientName: "김산모", recipientPhone: "010-1234-5678", templateVariables: {} }, parentDue, parentDue, 0, null);
            fx.tx.message_trigger_job.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) =>
                where.id === fx.parent.id ? { ...fx.parent, recoveryState: "admitted" } : null);

            await expect(fx.service.permitsReceiptTransportRetry(fx.tx as never, fx.child as never, job)).resolves.toBe(false);
            expect(fx.checkReceiptRecovery).not.toHaveBeenCalled();
        });

        it("cancels a held client's pending child with RECEIPT_RECOVERY_REFUSED", async () => {
            const fx = fixture();

            await expect(fx.internals.fenceReceiptChild(fx.tx, fx.child, "pending", undefined, true)).resolves.toBe("canceled");

            expect(fx.tx.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ status: "canceled", cancelReason: RECEIPT_RECOVERY_REFUSED }) }));
        });

        it("does not send a held client's refused child back to waiting: parent stays admitted, child row stays canceled, nothing retired or sent", async () => {
            const fx = fixture();

            await expect(fx.internals.fenceReceiptChild(fx.tx, fx.child, "pending", undefined, true)).resolves.toBe("canceled");

            // The only write is the child's own cancel; the parent (recovery state, reopenings) is never updated.
            const writes = fx.tx.message_trigger_job.updateMany.mock.calls.map(([arg]) => arg as
                { where: { id: string }; data: { status?: string; cancelReason?: string; recoveryState?: string; payload?: unknown } });
            expect(writes).toHaveLength(1);
            expect(writes[0]!.where.id).toBe(fx.child.id);
            expect(writes[0]!.data).toMatchObject({ status: "canceled", cancelReason: RECEIPT_RECOVERY_REFUSED });
            expect(writes.some(({ where, data }) => where.id === fx.parent.id || data.recoveryState !== undefined
                || JSON.stringify(data.payload ?? {}).includes("reopenings"))).toBe(false);
            // The child row is kept (a reopen deletes it), no draft is retired, the readiness check and the provider are not reached.
            expect(fx.tx.message_trigger_job.delete).not.toHaveBeenCalled();
            // The only raw statement fails the canceled child's unsent draft; it does not detach (retire) it.
            expect(fx.tx.$executeRaw).toHaveBeenCalledTimes(1);
            const [draftUpdate] = fx.tx.$executeRaw.mock.calls[0] as unknown as [Prisma.Sql];
            expect(draftUpdate.sql).toContain("UPDATE message_log SET status = 'failed'");
            expect(draftUpdate.sql).not.toContain("trigger_job_id = NULL");
            expect(draftUpdate.values).toEqual([RECEIPT_RECOVERY_REFUSED, fx.child.id, branchId, fx.child.id]);
            expect(fx.checkReceiptRecovery).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendPreparedJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
        });

        it("does not send a held client's child refused during its preparation back to waiting: only the child is canceled, readiness is not asked", async () => {
            const fx = fixture();

            await expect(fx.internals.fenceReceiptChild(fx.tx, fx.child, "processing", undefined, false, "메시지 발송 건너뜀: 영수증 링크")).resolves.toBe("canceled");

            // The only write is the child's own cancel; the parent (recovery state, reopenings) is never updated.
            const writes = fx.tx.message_trigger_job.updateMany.mock.calls.map(([arg]) => arg as
                { where: { id: string }; data: { status?: string; cancelReason?: string; recoveryState?: string; payload?: unknown } });
            expect(writes).toHaveLength(1);
            expect(writes[0]!.where.id).toBe(fx.child.id);
            expect(writes[0]!.data).toMatchObject({ status: "canceled", cancelReason: RECEIPT_RECOVERY_REFUSED });
            expect(writes.some(({ where, data }) => where.id === fx.parent.id || data.recoveryState !== undefined
                || JSON.stringify(data.payload ?? {}).includes("reopenings"))).toBe(false);
            // The child row is kept (a reopen deletes it), no draft is retired, the readiness check and the provider are not reached.
            expect(fx.tx.message_trigger_job.delete).not.toHaveBeenCalled();
            // The only raw statement fails the canceled child's unsent draft; it does not detach (retire) it.
            expect(fx.tx.$executeRaw).toHaveBeenCalledTimes(1);
            const [draftUpdate] = fx.tx.$executeRaw.mock.calls[0] as unknown as [Prisma.Sql];
            expect(draftUpdate.sql).toContain("UPDATE message_log SET status = 'failed'");
            expect(draftUpdate.sql).not.toContain("trigger_job_id = NULL");
            expect(draftUpdate.values).toEqual([RECEIPT_RECOVERY_REFUSED, fx.child.id, branchId, fx.child.id]);
            expect(fx.checkReceiptRecovery).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.sendPreparedJob).not.toHaveBeenCalled();
            expect(fx.deliveryService.prepareJob).not.toHaveBeenCalled();
        });

        it("control: the same child of a client that is not held is reopened when readiness answers waiting", async () => {
            const fx = fixture({ serviceRecordIncomplete: false });
            fx.checkReceiptRecovery.mockResolvedValue({ kind: "waiting" });
            // Make the child identical to what the recipe would send, so the fence reaches the readiness check.
            const proof = { event: fx.rule.eventType, slot: receiptRuleSlot(fx.rule), documentId: 5, admittedDocumentId: 5 };
            const recipe = await (fx.service as unknown as { readReceiptRecipe: (...args: unknown[]) => Promise<{ job: MessageTriggerJobEntity }> })
                .readReceiptRecipe(fx.tx, fx.parent, proof, "live_unsigned_contract");
            Object.assign(fx.child, { payload: recipe.job.payload, recipientPhone: recipe.job.recipientPhone, scheduledFor: recipe.job.scheduledFor,
                createdAt: recipe.job.scheduledFor });

            await expect(fx.internals.fenceReceiptChild(fx.tx, fx.child, "pending")).resolves.toBe("reopened");

            expect(fx.checkReceiptRecovery).toHaveBeenCalledTimes(1);
            const writes = fx.tx.message_trigger_job.updateMany.mock.calls.map(([arg]) => arg as
                { where: { id: string }; data: { recoveryState?: string; payload?: { receiptRecovery?: { reopenings?: number } } } });
            expect(writes.find(({ where }) => where.id === fx.parent.id)?.data).toMatchObject({
                recoveryState: "eligible", payload: { receiptRecovery: { reopenings: 1 } } });
            expect(fx.tx.message_trigger_job.delete).toHaveBeenCalledWith({ where: { id: fx.child.id, branchId } });
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });

        it("control: the same child of a client that is not held, refused during its preparation, reopens its original without asking readiness", async () => {
            const fx = fixture({ serviceRecordIncomplete: false });
            // Make the child identical to what the recipe would send, so the fence does not refresh it first.
            const proof = { event: fx.rule.eventType, slot: receiptRuleSlot(fx.rule), documentId: 5, admittedDocumentId: 5 };
            const recipe = await (fx.service as unknown as { readReceiptRecipe: (...args: unknown[]) => Promise<{ job: MessageTriggerJobEntity }> })
                .readReceiptRecipe(fx.tx, fx.parent, proof, "live_unsigned_contract");
            Object.assign(fx.child, { payload: recipe.job.payload, recipientPhone: recipe.job.recipientPhone, scheduledFor: recipe.job.scheduledFor,
                createdAt: recipe.job.scheduledFor });

            await expect(fx.internals.fenceReceiptChild(fx.tx, fx.child, "processing", undefined, false, "메시지 발송 건너뜀: 영수증 링크")).resolves.toBe("reopened");

            // The skip message replaces the readiness question.
            expect(fx.checkReceiptRecovery).not.toHaveBeenCalled();
            const writes = fx.tx.message_trigger_job.updateMany.mock.calls.map(([arg]) => arg as
                { where: { id: string }; data: { status?: string; cancelReason?: string; recoveryState?: string; payload?: { receiptRecovery?: { reopenings?: number } } } });
            expect(writes.find(({ where }) => where.id === fx.child.id)?.data).toMatchObject({
                status: "canceled", cancelReason: "메시지 발송 건너뜀: 영수증 링크" });
            expect(writes.find(({ where }) => where.id === fx.parent.id)?.data).toMatchObject({
                recoveryState: "eligible", payload: { receiptRecovery: { reopenings: 1 } } });
            expect(fx.tx.message_trigger_job.delete).toHaveBeenCalledWith({ where: { id: fx.child.id, branchId } });
            expect(fx.deliveryService.sendJob).not.toHaveBeenCalled();
        });
    });

    describe("service date jobs after client termination", () => {
        const now = new Date("2026-12-16T00:00:00Z");
        const dates = {
            startDate: new Date("2026-12-24T00:00:00Z"),
            endDate: new Date("2027-01-15T00:00:00Z"),
            createdAt: now,
        };
        const serviceDateRules = () => [
            createRule({ id: "start", eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS, offsetDays: 7, templateKey: MessageTriggerTemplateKey.SERVICE_INFO }),
            createRule({ id: "receipt", eventType: MessageTriggerEventType.SERVICE_END,
                offsetType: MessageTriggerOffsetType.SAME_DAY, templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE }),
            createRule({ id: "survey", eventType: MessageTriggerEventType.SERVICE_END,
                offsetType: MessageTriggerOffsetType.SAME_DAY, templateKey: MessageTriggerTemplateKey.SURVEY }),
        ];
        beforeEach(() => jest.useFakeTimers().setSystemTime(now));
        afterEach(() => jest.useRealTimers());

        it.each(["active", "terminated"])("sync inserts only eligible jobs for a %s client", async serviceStatus => {
            const sync = createSyncService({ ...dates, serviceStatus });
            const rules = [createRule({ id: "greeting" }), ...serviceDateRules()];
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue(rules);

            await sync.service.syncClientRulesForClient(branchId, 1, true);

            const insertedIds = sync.jobRepository.upsertPending.mock.calls.map(([job]) => job.ruleId);
            expect(insertedIds.sort()).toEqual(serviceStatus === "active" ? ["greeting", "receipt", "start", "survey"] : ["greeting"]);
        });

        it("does not revive canceled automatic start and end jobs during client sync", async () => {
            const sync = createSyncService({ ...dates, serviceStatus: "active" });
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue(serviceDateRules());
            await sync.service.syncClientRulesForClient(branchId, 1, true);
            expect(sync.history.size).toBe(3);
            for (const job of sync.history.values()) {
                job.status = "canceled";
                job.canceledAt = now;
                job.cancelReason = "서비스 중단으로 취소";
            }
            const canceledKeys = [...sync.history.keys()];
            const source = await sync.service.readClientAutomationSource(branchId, 1);
            sync.prisma.client.findFirst.mockResolvedValue({ ...source, serviceStatus: "terminated" });
            sync.jobRepository.upsertPending.mockClear();

            await sync.service.syncClientRulesForClient(branchId, 1, true);

            expect(sync.jobRepository.upsertPending).not.toHaveBeenCalled();
            expect([...sync.history.keys()]).toEqual(canceledKeys);
            expect([...sync.history.values()].map(({ status, cancelReason }) => ({ status, cancelReason }))).toEqual(
                canceledKeys.map(() => ({ status: "canceled", cancelReason: "서비스 중단으로 취소" })),
            );
        });

        it("rebuilds a stale end rule only for the active client", async () => {
            const sync = createSyncService(dates);
            const rule = serviceDateRules().find(({ id }) => id === "receipt")!;
            rule.jobsStale = true;
            const clients = [
                { ...dates, id: 1, name: "QA-중단", phone: "010-0000-0001", serviceStatus: "terminated" },
                { ...dates, id: 2, name: "QA-진행", phone: "010-0000-0002", serviceStatus: "active" },
            ];
            const findMany = jest.fn(async ({ select }: { select: Record<string, unknown> }) => clients.map(client =>
                Object.fromEntries(Object.entries(client).filter(([field]) => select[field]))));
            Object.assign(sync.prisma.client, { findMany });
            Object.assign(sync.ruleRepository, {
                findStaleRules: jest.fn().mockResolvedValue([rule]),
                clearJobsStaleIfUnchanged: jest.fn().mockResolvedValue(true),
            });

            await (sync.service as unknown as ServiceInternals).processStaleRuleRebuilds();

            expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ serviceStatus: true }) }));
            expect(sync.jobRepository.upsertPending.mock.calls.map(([job]) => job.clientId)).toEqual([2]);
        });
    });

    const createEmployeeSchedule = (
        overrides: Partial<EmployeeAssignmentScheduleSource> = {},
    ): EmployeeAssignmentScheduleSource => ({
        id: 77,
        branchId,
        clientId: 1,
        workAddress: "인천 미추홀구",
        startDate: new Date("2026-07-15T00:00:00.000Z"),
        endDate: new Date("2026-08-15T00:00:00.000Z"),
        replaced: false,
        terminatedAt: null,
        primaryEmployeeId: 30,
        secondaryEmployeeId: null,
        client: { id: 1, name: "김산모" },
        primaryEmployee: { id: 30, name: "홍제공", phone: "010-1111-2222", deletedAt: null },
        secondaryEmployee: null,
        ...overrides,
    });

    const createEmployeeSyncService = (
        scheduleOverrides: Partial<EmployeeAssignmentScheduleSource> = {},
    ) => {
        const ruleRepository = {
            findAll: jest.fn(),
            findActiveByEventTypes: jest.fn(),
            create: jest.fn(),
        };
        const jobRepository = {
            upsertPending: jest.fn().mockResolvedValue(undefined),
            upsertPendingForRuleGeneration: jest.fn().mockImplementation(async (job: MessageTriggerJobEntity) => {
                await jobRepository.upsertPending(job);
                return job;
            }),
            findPendingByRuleIdsAndEmployeeScheduleId: jest.fn().mockResolvedValue([]),
            findSentByRuleIdAndEmployeeScheduleId: jest.fn().mockResolvedValue([]),
            cancelPendingForRuleGeneration: jest.fn().mockImplementation(async (
                _branchId: string,
                ruleId: string,
                _expectedUpdatedAt: Date,
                _expectedJobsStale: boolean,
                reason: string,
                scope?: MessageTriggerJobCancellationScope,
            ) => {
                if (scope?.employeeScheduleId === undefined) return 0;
                const jobs = await jobRepository.findPendingByRuleIdsAndEmployeeScheduleId(
                    [ruleId],
                    scope.employeeScheduleId,
                );
                for (const job of jobs) {
                    if (job.status === "needs_setup" && scope.needsSetup !== "all") continue;
                    job.cancel(reason);
                    await jobRepository.update(job);
                }
                return jobs.length;
            }),
            update: jest.fn().mockResolvedValue(undefined),
        };
        const prisma = {
            employee_schedule: {
                findFirst: jest.fn().mockResolvedValue(createEmployeeSchedule(scheduleOverrides)),
                findMany: jest.fn().mockResolvedValue([]),
            },
        };
        const messageLogRepository = createMessageLogRepository();
        const messageSenderApprovalService = createMessageSenderApprovalService();
        const messageAutomationActivationService = createAutomationActivationService();
        const messageAutomationBranchLockService = createBranchLock(prisma);
        const service = new MessageTriggerService(
            prisma as never,
            {} as never,
            messageSenderApprovalService as never,
            ruleRepository as never,
            jobRepository as never,
            messageLogRepository as never,
            createSystemTemplateService() as never,
            createTemplateAutomationLock(prisma) as never,
            undefined,
            createOverrideRepository() as never,
            messageAutomationActivationService as never,
            messageAutomationBranchLockService as never,
        undefined, createLegacyAutomationDeliveryGate(prisma as never, messageAutomationBranchLockService as never));
        return {
            service,
            ruleRepository,
            jobRepository,
            prisma,
            messageSenderApprovalService,
            messageAutomationActivationService,
            messageAutomationBranchLockService,
        };
    };

    it("syncClientRulesForClient is a no-op for an unapproved branch", async () => {
        const sync = createSyncService();
        sync.messageSenderApprovalService.isApproved.mockResolvedValue(false);

        await sync.service.syncClientRulesForClient(branchId, 1, true);

        expect(sync.messageSenderApprovalService.isApproved).toHaveBeenCalledWith(branchId);
        expect(sync.prisma.client.findFirst).not.toHaveBeenCalled();
        expect(sync.ruleRepository.findActiveByEventTypes).not.toHaveBeenCalled();
        expect(sync.jobRepository.upsertPending).not.toHaveBeenCalled();
    });

    it("refreshes assignment jobs for every active schedule owned by a client", async () => {
        const sync = createEmployeeSyncService();
        sync.prisma.employee_schedule.findMany.mockResolvedValue([{ id: 77 }, { id: 88 }]);
        const scheduleSync = jest
            .spyOn(sync.service, "syncEmployeeAssignmentRulesForSchedule")
            .mockResolvedValue(true);

        await sync.service.syncEmployeeAssignmentRulesForClient(branchId, 1);

        expect(sync.prisma.employee_schedule.findMany).toHaveBeenCalledWith({
            where: { branchId, clientId: 1, replaced: false, terminatedAt: null },
            select: { id: true },
            orderBy: { id: "asc" },
        });
        expect(scheduleSync).toHaveBeenNthCalledWith(
            1,
            branchId,
            77,
            true,
        );
        expect(scheduleSync).toHaveBeenNthCalledWith(
            2,
            branchId,
            88,
            true,
        );
    });

    it("refreshes assignment jobs for every active schedule owned by an employee", async () => {
        const sync = createEmployeeSyncService();
        sync.prisma.employee_schedule.findMany.mockResolvedValue([{ id: 77 }, { id: 88 }]);
        const scheduleSync = jest
            .spyOn(sync.service, "syncEmployeeAssignmentRulesForSchedule")
            .mockResolvedValue(true);

        await sync.service.syncEmployeeAssignmentRulesForEmployee(branchId, 30);

        expect(sync.prisma.employee_schedule.findMany).toHaveBeenCalledWith({
            where: {
                branchId,
                replaced: false,
                terminatedAt: null,
                OR: [
                    { primaryEmployeeId: 30 },
                    { secondaryEmployeeId: 30 },
                ],
            },
            select: { id: true },
            orderBy: { id: "asc" },
        });
        expect(scheduleSync).toHaveBeenCalledTimes(2);
        expect(scheduleSync).toHaveBeenNthCalledWith(1, branchId, 77, true);
        expect(scheduleSync).toHaveBeenNthCalledWith(2, branchId, 88, true);
    });

    it("returns a retryable result when any employee schedule refresh is stale", async () => {
        const sync = createEmployeeSyncService();
        sync.prisma.employee_schedule.findMany.mockResolvedValue([{ id: 77 }, { id: 88 }]);
        const scheduleSync = jest
            .spyOn(sync.service, "syncEmployeeAssignmentRulesForSchedule")
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);

        await expect(sync.service.syncEmployeeAssignmentRulesForEmployee(branchId, 30)).resolves.toBe(false);

        expect(scheduleSync).toHaveBeenCalledTimes(2);
    });

    it("returns a retryable result when assignment job persistence reports a stale generation", async () => {
        const employeeRule = createRule({
            id: "rule-employee-retry",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const sync = createEmployeeSyncService();
        sync.prisma.employee_schedule.findMany.mockResolvedValue([{ id: 77 }]);
        sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([employeeRule]);
        sync.jobRepository.upsertPendingForRuleGeneration.mockResolvedValue(null);

        await expect(sync.service.syncEmployeeAssignmentRulesForEmployee(branchId, 30)).resolves.toBe(false);
        expect(sync.jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(1);
    });

    it("does not query schedules when assignment refresh is not approved", async () => {
        const sync = createEmployeeSyncService();
        sync.messageSenderApprovalService.isApproved.mockResolvedValue(false);

        await sync.service.syncEmployeeAssignmentRulesForClient(branchId, 1);
        await sync.service.syncEmployeeAssignmentRulesForEmployee(branchId, 30);

        expect(sync.prisma.employee_schedule.findMany).not.toHaveBeenCalled();
    });

    it("updates one deterministic pending assignment job when a profile changes repeatedly", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T00:00:00.000Z"));
        try {
            const employeeRule = createRule({
                id: "rule-employee-profile",
                eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            });
            const sync = createEmployeeSyncService();
            let schedule = createEmployeeSchedule();
            sync.prisma.employee_schedule.findMany.mockResolvedValue([{ id: schedule.id }]);
            sync.prisma.employee_schedule.findFirst.mockImplementation(async () => schedule);
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([employeeRule]);

            const persistedByDedupe = new Map<string, MessageTriggerJobEntity>();
            sync.jobRepository.upsertPending.mockImplementation(async (job: MessageTriggerJobEntity) => {
                persistedByDedupe.set(job.dedupeKey, job);
                return job;
            });

            await sync.service.syncEmployeeAssignmentRulesForClient(branchId, schedule.clientId);
            schedule = createEmployeeSchedule({
                client: { id: 1, name: "새 고객 이름" },
                primaryEmployee: { id: 30, name: "새 직원 이름", phone: "010-9999-0000", deletedAt: null },
            });
            await sync.service.syncEmployeeAssignmentRulesForClient(branchId, schedule.clientId);

            expect(persistedByDedupe.size).toBe(1);
            const [job] = [...persistedByDedupe.values()];
            if (!job) throw new Error("Expected a persisted assignment job");
            expect(job).toMatchObject({
                dedupeKey: "rule-employee-profile:schedule:77:employee:30:PRIMARY_EMPLOYEE",
                recipientPhone: "010-9999-0000",
                payload: {
                    clientName: "새 고객 이름",
                    employeeName: "새 직원 이름",
                    recipientName: "새 직원 이름",
                    recipientPhone: "010-9999-0000",
                    templateVariables: {
                        clientName: "새 고객 이름",
                        employeeName: "새 직원 이름",
                    },
                },
            });
            expect(job.payload.employeeScheduleFingerprint).toBeDefined();
        } finally {
            jest.useRealTimers();
        }
    });

    it("cancels every pending job tied to a client before client deletion", async () => {
        const sync = createSyncService();

        await sync.service.cancelPendingJobsForClientDeletion(branchId, 42);

        expect(sync.jobRepository.cancelPendingByClientContext).toHaveBeenCalledWith(
            branchId,
            42,
            "Client deleted",
        );
    });

    it("uses the new client id when the same phone is registered after deletion", async () => {
        const serviceEndRule = createRule({
            id: "rule-service-end",
            eventType: MessageTriggerEventType.SERVICE_END,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 1,
            templateKey: MessageTriggerTemplateKey.SERVICE_END_REMINDER,
        });
        const recreated = createSyncService({
            id: 42,
            phone: "010-1234-5678",
            endDate: new Date("2026-08-01T00:00:00.000Z"),
        });
        recreated.ruleRepository.findActiveByEventTypes.mockResolvedValue([serviceEndRule]);

        await recreated.service.syncClientRulesForClient(branchId, 42, true);

        const persistedJob = recreated.jobRepository.upsertPending.mock.calls[0]?.[0];
        expect(persistedJob?.clientId).toBe(42);
        expect(persistedJob?.dedupeKey).toContain(":client:42:");
    });

    it("passes a service-end notice candidate to the occurrence-aware repository even with a legacy stamp", async () => {
        const serviceEndNoticeRule = createRule({
            id: "rule-service-end-notice",
            eventType: MessageTriggerEventType.SERVICE_END,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE,
        });
        const sync = createSyncService({
            endDate: new Date("2026-08-01T00:00:00.000Z"),
            serviceEndNoticeSentAt: new Date("2026-07-31T03:00:00.000Z"),
        });
        sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([serviceEndNoticeRule]);

        await sync.service.syncClientRulesForClient(branchId, 1, true);

        expect(sync.jobRepository.upsertPending).toHaveBeenCalledWith(expect.objectContaining({ templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE }));
    });

    it("stamps a task commit reference on every materialized task-origin client job", async () => {
        const greetingRule = createRule({
            id: "rule-task-reference",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        const sync = createSyncService({ createdAt: new Date("2026-06-27T00:00:00.000Z") });
        sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([greetingRule]);
        const taskAutomationReference = createAgentAutomationTaskCommitReference({
            actionId: "70000000-0000-4000-8000-000000000004",
            taskId: "70000000-0000-4000-8000-000000000005",
            taskRevision: 4,
            authorities: [{ id: "70000000-0000-4000-8000-000000000001", recordDigest: "a".repeat(64), scopeDigest: agentBindingHash({ branchId, clientId: 1,
                clientIdentity: agentBindingHash({ version: 1, resource: "client", id: 1, createdAt: "2026-06-27T00:00:00.000Z" }),
                kind: "client-rule", ruleId: "rule-task-reference", scheduleId: null, scheduleIdentity: null, recipientType: "client" }) }],
            coverages: [],
        });

        await sync.service.syncClientRulesForClient(branchId, 1, true, false, {
            stableBatchAt: new Date("2026-06-27T00:00:00.000Z"),
            preserveExisting: true,
            taskOrigin: true,
            taskAutomationReference,
        });

        const materialized = sync.jobRepository.upsertPending.mock.calls[0]?.[0] as MessageTriggerJobEntity | undefined;
        expect(materialized?.payload.taskAutomationReference).toEqual(taskAutomationReference);
    });

    it("rebuildJobsForRule is a no-op for an unapproved branch", async () => {
        const prisma = {
            client: {
                findMany: jest.fn(),
            },
        };
        const jobRepository = {
            upsertPending: jest.fn(),
            upsertPendingForRuleGeneration: jest.fn(),
        };
        const messageSenderApprovalService = createMessageSenderApprovalService();
        messageSenderApprovalService.isApproved.mockResolvedValue(false);
        const service = new MessageTriggerService(
            prisma as never,
            {} as never,
            messageSenderApprovalService as never,
            {} as never,
            jobRepository as never,
            createMessageLogRepository() as never,
            createSystemTemplateService() as never,
            createTemplateAutomationLock(prisma) as never,
            undefined,
            createOverrideRepository() as never,
            createAutomationActivationService() as never,
            createBranchLock(prisma) as never,
        undefined, createLegacyAutomationDeliveryGate(prisma as never, createBranchLock(prisma) as never));
        const serviceInfoRule = createRule({
            id: "rule-service-info",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });

        await (service as unknown as ServiceInternals).rebuildJobsForRule(
            branchId,
            serviceInfoRule,
            false,
        );

        expect(messageSenderApprovalService.isApproved).toHaveBeenCalledWith(branchId);
        expect(prisma.client.findMany).not.toHaveBeenCalled();
        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
    });

    describe("client re-evaluation tick without caregiver rules", () => {
        const stableBatchAt = new Date("2026-07-15T00:00:00.000Z");
        const tickOptions = { preserveExisting: true, stableBatchAt };

        beforeEach(() => jest.useFakeTimers().setSystemTime(stableBatchAt));
        afterEach(() => jest.useRealTimers());

        const endDate = new Date("2026-07-17T00:00:00.000Z");
        const setupScheduledRule = async (templateKey = MessageTriggerTemplateKey.SERVICE_END_NOTICE, includePast = false) => {
            const rule = createRule({
                eventType: MessageTriggerEventType.SERVICE_END,
                offsetType: MessageTriggerOffsetType.SAME_DAY,
                templateKey,
            });
            const sync = createSyncService({ endDate });
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
            await sync.service.syncClientRulesForClient(branchId, 1, includePast);
            const [existing] = sync.history.values();
            if (!existing) throw new Error("Direct sync did not seed a scheduled job");
            Object.assign(existing, { id: "existing-scheduled-job" });
            sync.jobRepository.cancelPendingForRuleGeneration.mockClear();
            sync.jobRepository.upsertPendingForRuleGeneration.mockClear();
            return { ...sync, rule, existing };
        };

        const cancelScope = (rule: MessageTriggerRuleEntity) => ({
            clientId: 1,
            ...(rule.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE ? { preserveReceiptRecoveryChild: true } : {}),
            needsSetup: "within_window",
        });

        const reviewedState = ({ id, recipientPhone, scheduledFor, payload }: MessageTriggerJobEntity) =>
            ({ id, recipientPhone, scheduledFor, payload });

        const canceledForClientChange = (job: MessageTriggerJobReviewSnapshot): MessageTriggerJobReviewSnapshot =>
            Object.assign(structuredClone(job), { status: "canceled", cancelReason: "Client data changed" });

        const arrangeQuietHeldScheduledJob = async (change: Record<string, unknown> = {}, held = true, catchUp = false, attempts = 0) => {
            if (catchUp) jest.setSystemTime(new Date("2026-07-17T12:00:00Z"));
            const sync = await setupScheduledRule(MessageTriggerTemplateKey.SERVICE_END_NOTICE, catchUp);
            const { existing, jobRepository, prisma, rule, ruleRepository, history } = sync;
            ruleRepository.findByIdIncludingGlobal.mockImplementation(async (_branchId, id) => id === rule.id ? rule : null);
            existing.attempts = attempts;
            if (held) {
                existing.nextAttemptAt = new Date(existing.scheduledFor.getTime() + 60 * 60_000);
                jobRepository.findQuietHeldClientJobs.mockImplementation(async () => [structuredClone(existing)]);
                prisma.message_log.findMany.mockResolvedValue([{ triggerJobId: existing.id }]);
            }
            const old = structuredClone(existing);
            const source = { ...await prisma.client.findFirst(), ...change };
            prisma.client.findFirst.mockResolvedValue(source);
            const canceledIds: string[] = [];
            jobRepository.cancelPendingForRuleGeneration.mockImplementation(async (_branch, ruleId, _updated, _stale, _reason, scope?: MessageTriggerJobCancellationScope) => {
                if (ruleId !== rule.id || scope?.exceptUnchangedJobs?.some((row) => JSON.stringify(row) === JSON.stringify(reviewedState(old)))) return 0;
                canceledIds.push(old.id);
                history.set(old.dedupeKey, canceledForClientChange(old));
                return 1;
            });
            const persistedJobs: MessageTriggerJobEntity[] = [];
            jobRepository.upsertPendingForRuleGeneration.mockImplementation(async (job: MessageTriggerJobEntity, _updated, _stale, preserve) => {
                persistedJobs.push(structuredClone(job));
                if (preserve && history.has(job.dedupeKey)) return history.get(job.dedupeKey);
                const row = Object.assign(structuredClone(job), { id: history.get(job.dedupeKey)?.id ?? job.id, canceledByUser: false });
                history.set(job.dedupeKey, row);
                return row;
            });
            return { ...sync, canceledIds, persistedJobs, old, source };
        };

        it("leaves a quiet-held scheduled job alone on direct sync after a phone change", async () => {
            const { service, history, old, canceledIds, persistedJobs, jobRepository } =
                await arrangeQuietHeldScheduledJob({ phone: "010-9999-1111" });

            await service.syncClientRulesForClient(branchId, 1, false);

            expect(canceledIds).toEqual([]);
            expect(persistedJobs).toEqual([]);
            expect(history.get(old.dedupeKey)).toEqual(old);
            expect(jobRepository.update).not.toHaveBeenCalled();
        });

        const phoneChange = { phone: "010-9999-1111" };
        const nameChange = { name: "김수정" };
        const scheduledPaths = [
            { path: "direct", includePast: false, options: undefined },
            { path: "preserving", includePast: false, options: tickOptions },
            { path: "includePast", includePast: true, options: undefined },
        ];
        const scheduledVariants = scheduledPaths.flatMap((path) => [
            { ...path, edit: "phone changed", change: phoneChange },
            { ...path, edit: "name changed", change: nameChange },
            { ...path, edit: "unchanged", change: {} },
        ]);

        it.each(scheduledVariants.filter(({ path, edit }) => path !== "includePast" && (path !== "direct" || edit !== "phone changed")))(
            "keeps the held row entirely unchanged on $path sync ($edit)", async ({ includePast, options, change }) => {
                const { service, history, old, canceledIds, persistedJobs, jobRepository, prisma } = await arrangeQuietHeldScheduledJob(change);

                await service.syncClientRulesForClient(branchId, 1, includePast, false, options);

                expect(canceledIds).toEqual([]);
                expect(persistedJobs).toEqual([]);
                expect(history.get(old.dedupeKey)).toEqual(old);
                expect(jobRepository.update).not.toHaveBeenCalled();
                expect(prisma.message_log.findMany).not.toHaveBeenCalled();
                expect(prisma.$queryRaw.mock.calls.flatMap(([query]) => query.values)).not.toContain(old.id);
            },
        );

        it.each(scheduledVariants)("keeps ordinary scheduled behavior on $path sync ($edit)", async ({ includePast, options, change, edit }) => {
            const { service, history, old, canceledIds, persistedJobs, source, jobRepository } = await arrangeQuietHeldScheduledJob(change, false);
            const preserved = !!options && edit === "unchanged";

            await service.syncClientRulesForClient(branchId, 1, includePast, false, options);

            expect(canceledIds).toEqual(preserved ? [] : [old.id]);
            expect(persistedJobs).toEqual([expect.objectContaining({ dedupeKey: old.dedupeKey, recipientPhone: source.phone,
                payload: expect.objectContaining({ recipientName: source.name }) })]);
            expect(jobRepository.upsertPendingForRuleGeneration.mock.calls[0]?.[3]).toBe(preserved);
            if (preserved) expect(history.get(old.dedupeKey)).toEqual(old);
            else expect(history.get(old.dedupeKey)).toMatchObject({ status: "pending", recipientPhone: source.phone });
        });

        it.each([
            { label: "no phone", change: { phone: null }, persists: false },
            { label: "the slot moved", change: { endDate: new Date("2026-07-19T00:00:00Z") }, persists: true },
        ])("takes the ordinary direct sync path when a held message no longer exists ($label)", async ({ change, persists }) => {
            const { service, history, old, rule, canceledIds, persistedJobs } = await arrangeQuietHeldScheduledJob(change);

            await service.syncClientRulesForClient(branchId, 1, false);

            expect(canceledIds).toEqual([old.id]);
            expect(history.get(old.dedupeKey)?.status).toBe("canceled");
            expect(persistedJobs).toEqual(persists ? [expect.objectContaining({ ruleId: rule.id })] : []);
            expect(persistedJobs.map(({ dedupeKey }) => dedupeKey)).not.toContain(old.dedupeKey);
        });

        it("uses ordinary sync for the row whose recipe read failed and continues with the other rules", async () => {
            const { service, rule, ruleRepository, history, old, canceledIds, persistedJobs } = await arrangeQuietHeldScheduledJob(phoneChange);
            const other = createRule({ id: "another-rule", eventType: MessageTriggerEventType.SERVICE_END,
                offsetType: MessageTriggerOffsetType.SAME_DAY, templateKey: MessageTriggerTemplateKey.SURVEY });
            ruleRepository.findActiveByEventTypes.mockResolvedValue([rule, other]);
            ruleRepository.findByIdIncludingGlobal.mockRejectedValueOnce(new Error("Recipe read failed"));

            await service.syncClientRulesForClient(branchId, 1, false);

            expect(canceledIds).toEqual([old.id]);
            expect(persistedJobs.map(({ ruleId }) => ruleId)).toEqual([rule.id, other.id]);
            expect(history.get(old.dedupeKey)?.recipientPhone).toBe(phoneChange.phone);
        });

        const createSameDaySurvey = () => createRule({
            id: "same-day-survey",
            eventType: MessageTriggerEventType.SERVICE_END,
            offsetType: MessageTriggerOffsetType.SAME_DAY,
            templateKey: MessageTriggerTemplateKey.SURVEY,
        });

        it.each([
            { path: "direct", options: undefined },
            { path: "preserving", options: tickOptions },
        ])("rebuilds another dated rule at the held slot on $path sync", async ({ options }) => {
            const sync = await arrangeQuietHeldScheduledJob(phoneChange);
            const { service, rule, ruleRepository, history, old, canceledIds, persistedJobs, jobRepository, source } = sync;
            const survey = createSameDaySurvey();
            const recipe = buildClientMessageRecipe(survey, { ...source, phone: old.recipientPhone }, old.scheduledFor);
            if (!recipe) throw new Error("Expected a survey recipe");
            const existingSurvey = Object.assign(MessageTriggerJobEntity.create(recipe), { id: "existing-survey", canceledByUser: false });
            const cancelHeld = jobRepository.cancelPendingForRuleGeneration.getMockImplementation();
            if (!cancelHeld) throw new Error("Expected a cancellation fixture");
            history.set(existingSurvey.dedupeKey, existingSurvey);
            ruleRepository.findActiveByEventTypes.mockResolvedValue([rule, survey]);
            jobRepository.cancelPendingForRuleGeneration.mockImplementation(async (
                ...args: [string, string, Date, boolean, string, MessageTriggerJobCancellationScope?, Prisma.TransactionClient?]
            ) => {
                const [, ruleId, , , , scope] = args;
                if (ruleId !== survey.id) return cancelHeld(...args);
                if (scope?.exceptUnchangedJobs?.some(({ id }) => id === existingSurvey.id)) return 0;
                canceledIds.push(existingSurvey.id);
                history.set(existingSurvey.dedupeKey, canceledForClientChange(existingSurvey));
                return 1;
            });

            await service.syncClientRulesForClient(branchId, 1, false, false, options);

            expect(existingSurvey.scheduledFor).toEqual(old.scheduledFor);
            expect(canceledIds).toEqual([existingSurvey.id]);
            expect(persistedJobs).toEqual([expect.objectContaining({
                ruleId: survey.id, dedupeKey: existingSurvey.dedupeKey, recipientPhone: phoneChange.phone,
            })]);
            expect(history.get(existingSurvey.dedupeKey)).toMatchObject({ status: "pending", recipientPhone: phoneChange.phone });
            expect(history.get(old.dedupeKey)).toEqual(old);
        });

        it.each([
            { path: "direct", options: undefined },
            { path: "preserving", options: tickOptions },
        ])("refreshes another immediate rule at the held slot on $path sync", async ({ options }) => {
            const { service, rule, ruleRepository, history, old, persistedJobs, jobRepository, source } =
                await arrangeQuietHeldScheduledJob(phoneChange);
            const greetingRule = createRule({ id: "other-immediate-rule" });
            const recipe = buildClientMessageRecipe(greetingRule, { ...source, phone: old.recipientPhone }, old.scheduledFor);
            if (!recipe) throw new Error("Expected a greeting recipe");
            const greeting = MessageTriggerJobEntity.create(recipe);
            ruleRepository.findActiveByEventTypes.mockResolvedValue([rule, greetingRule]);
            jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([greeting]);
            jest.setSystemTime(new Date(old.scheduledFor.getTime() + 60_000));

            await service.syncClientRulesForClient(branchId, 1, false, false, options);

            expect(recipe.scheduledFor).toEqual(old.scheduledFor);
            expect(persistedJobs).toEqual([expect.objectContaining({
                id: greeting.id, dedupeKey: greeting.dedupeKey, recipientPhone: phoneChange.phone,
            })]);
            expect(history.get(old.dedupeKey)).toEqual(old);
        });

        it("retains both allocated rule keys when replaying an intent with a held first slot", async () => {
            const endNotice = createRule({
                id: "same-day-end-notice",
                eventType: MessageTriggerEventType.SERVICE_END,
                offsetType: MessageTriggerOffsetType.SAME_DAY,
                templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE,
            });
            const survey = createSameDaySurvey();
            const sync = createSyncService({ endDate });
            const batchAt = new Date("2026-07-17T12:00:00Z");
            const surveyAt = new Date("2026-07-17T12:01:00Z");
            const options = { preserveExisting: true, stableBatchAt: batchAt };
            const slot = (rule: MessageTriggerRuleEntity, scheduledFor: Date) => ({
                ruleId: rule.id, scheduledFor,
                dedupeKey: buildMessageRecipeDedupeKey(rule.id, "client:1", scheduledFor, rule.recipientType),
            });
            const firstSlot = slot(endNotice, batchAt);
            const slots = [firstSlot, slot(survey, surveyAt)];
            const readSlots = () => [...sync.history.values()].map(({ ruleId, scheduledFor, dedupeKey }) => ({ ruleId, scheduledFor, dedupeKey }));
            jest.setSystemTime(batchAt);
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([endNotice, survey]);
            sync.ruleRepository.findByIdIncludingGlobal.mockImplementation(async (_branch, id) => id === endNotice.id ? endNotice : survey);
            sync.jobRepository.upsertPendingForRuleGeneration.mockImplementation(async (job: MessageTriggerJobEntity, _updated, _stale, preserve) => {
                const existing = sync.history.get(job.dedupeKey);
                if (preserve && existing) return existing;
                const row = Object.assign(structuredClone(job), { canceledByUser: false });
                sync.history.set(job.dedupeKey, row);
                return row;
            });

            await sync.service.syncClientRulesForClient(branchId, 1, true, false, options);
            expect(readSlots()).toEqual(slots);
            const held = sync.history.get(firstSlot.dedupeKey);
            if (!held) throw new Error("The end notice did not get a batch slot");
            held.nextAttemptAt = new Date("2026-07-17T13:00:00Z");
            sync.jobRepository.findQuietHeldClientJobs.mockResolvedValue([structuredClone(held)]);

            await sync.service.syncClientRulesForClient(branchId, 1, true, false, options);

            expect(readSlots()).toEqual(slots);
            expect(sync.history.get(held.dedupeKey)?.nextAttemptAt).toEqual(held.nextAttemptAt);
            expect(sync.jobRepository.cancelPendingForRuleGeneration).not.toHaveBeenCalled();
        });

        it.each([true, false])("preserves retry state only for a quiet-held row (held=%s)", async (held) => {
            const { service, history, old, canceledIds, persistedJobs } = await arrangeQuietHeldScheduledJob(phoneChange, held, false, 1);

            await service.syncClientRulesForClient(branchId, 1, false);

            expect(old.attempts).toBe(1);
            expect(canceledIds).toEqual(held ? [] : [old.id]);
            if (held) {
                expect(persistedJobs).toEqual([]);
                expect(history.get(old.dedupeKey)).toEqual(old);
            } else {
                expect(persistedJobs).toHaveLength(1);
                expect(history.get(old.dedupeKey)).toMatchObject({ status: "pending", attempts: 0, recipientPhone: phoneChange.phone });
            }
        });

        const withActiveCaregiverRule = (sync: ReturnType<typeof createSyncService> & { rule: MessageTriggerRuleEntity }) => {
            const { service, rule, ruleRepository } = sync;
            const careRule = Object.assign(createRule({ id: "active-caregiver", eventType: MessageTriggerEventType.SERVICE_END,
                offsetType: MessageTriggerOffsetType.SAME_DAY, recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE }), { groupId: "caregiver-group" });
            const job = createJob({ id: "caregiver-job", ruleId: careRule.id, recipientType: careRule.recipientType,
                templateKey: careRule.templateKey, employeeScheduleId: 77, scheduledFor: endDate });
            job.payload.employeeId = 77;
            job.payload.caregiverSourceSnapshot = {
                version: 1, groupId: careRule.groupId, groupVersion: 1, ruleId: careRule.id, eventType: "SERVICE_END",
                schedule: { id: 77, incarnationId: "caregiver-schedule", startDate: stableBatchAt.toISOString(), endDate: endDate.toISOString(), replaced: false, terminatedAt: null },
                employee: { id: 77, branchId, name: "Caregiver", phone: "010-0000-0077", deletedAt: null, smsAutomationEnabled: true },
                client: { id: 1, branchId, name: "Client", createdAt: stableBatchAt.toISOString(), deletedAt: null,
                    serviceStatus: null, startDate: null, endDate: endDate.toISOString(), bookingConfirmedAt: null },
                branchName: "Branch", variables: {},
            };
            const recipe = { ...job, branchId, clientId: 1, employeeScheduleId: 77 };
            ruleRepository.findActiveByEventTypes.mockResolvedValue([rule, careRule]);
            ruleRepository.findAll.mockResolvedValue([rule, careRule]);
            Object.assign(ruleRepository, { findGroupRules: jest.fn().mockResolvedValue([careRule]) });
            Object.assign(service, { caregiverRecipients: { resolve: jest.fn().mockResolvedValue({ complete: true,
                recipients: [{ recipe, outcome: "ready" }] }) } });
            const internals = service as unknown as { syncCaregiverRulesForClient: (...args: unknown[]) => Promise<void> };
            const runBatch = internals.syncCaregiverRulesForClient.bind(service);
            const clientCandidatesAtEntry: unknown[] = [];
            const batch = jest.spyOn(internals, "syncCaregiverRulesForClient").mockImplementation(async (...args) => {
                clientCandidatesAtEntry.push(structuredClone(args[5]));
                await runBatch(...args);
            });
            return { careRule, batch, clientCandidatesAtEntry };
        };

        it.each([true, false].flatMap((held) => [
            { held, edit: "phone changed", change: phoneChange }, { held, edit: "unchanged", change: {} },
        ]))("routes the client message into the real caregiver batch only when not held ($held, $edit)", async ({ held, change }) => {
            const sync = await arrangeQuietHeldScheduledJob(change, held);
            const { careRule, batch } = withActiveCaregiverRule(sync);

            await sync.service.syncClientRulesForClient(branchId, 1, false);

            expect(batch.mock.calls[0]?.[5]).toEqual(held ? [] : [expect.objectContaining({ job: expect.objectContaining({ dedupeKey: sync.old.dedupeKey }) })]);
            expect(sync.canceledIds).toEqual(held ? [] : [sync.old.id]);
            expect(sync.persistedJobs.map(({ ruleId }) => ruleId)).toEqual(held ? [careRule.id] : [sync.rule.id, careRule.id]);
            if (held) expect(sync.history.get(sync.old.dedupeKey)).toEqual(sync.old);
        });

        const staleHoldSyncPaths = [false, true].flatMap((preserve) => [false, true].map((mixed) => ({ preserve, mixed })));
        const cancelReport = (scope: MessageTriggerJobCancellationScope | undefined, canceledIds: string[]) =>
            scope?.reportCanceledJobIds ? canceledIds : canceledIds.length;

        it.each(staleHoldSyncPaths)("persists a stale quiet-hold candidate only after cancellation (preserve=$preserve, caregiver=$mixed)", async ({ preserve, mixed }) => {
            const sync = await arrangeQuietHeldScheduledJob(phoneChange);
            const { service, rule, old, history, jobRepository, source } = sync;
            if (mixed) withActiveCaregiverRule(sync);
            const options = preserve ? tickOptions : undefined;
            const upsert = jobRepository.upsertPendingForRuleGeneration;
            const callsForClient = () => upsert.mock.calls.filter(([job]) => job.ruleId === rule.id);
            const cancel = jobRepository.cancelPendingForRuleGeneration;
            const cancelUnlessUnchanged = (current: MessageTriggerJobReviewSnapshot, scope?: MessageTriggerJobCancellationScope) => {
                if (scope?.exceptUnchangedJobs?.some((row) => JSON.stringify(row) === JSON.stringify(reviewedState(current)))) {
                    return cancelReport(scope, []);
                }
                history.set(current.dedupeKey, canceledForClientChange(current));
                return cancelReport(scope, [current.id]);
            };
            cancel.mockImplementationOnce(async (_branch, _rule, _date, _stale, _reason, scope?: MessageTriggerJobCancellationScope) =>
                cancelUnlessUnchanged(old, scope));

            await service.syncClientRulesForClient(branchId, 1, false, false, options);

            expect(callsForClient()).toEqual([]);
            expect(history.get(old.dedupeKey)).toEqual(old);

            // Keep the original snapshot, but simulate a date reconciler updating the same row
            // and its attached draft after that snapshot was taken.
            jobRepository.findQuietHeldClientJobs.mockResolvedValue([old]);
            const current = Object.assign(structuredClone(old), {
                recipientPhone: source.phone, payload: { ...old.payload, recipientPhone: source.phone },
            });
            cancel.mockImplementationOnce(async (_branch, _rule, _date, _stale, _reason, scope?: MessageTriggerJobCancellationScope) => {
                history.set(current.dedupeKey, current);
                return cancelUnlessUnchanged(current, scope);
            });
            upsert.mockClear();

            await service.syncClientRulesForClient(branchId, 1, false, false, options);

            expect(callsForClient()).toEqual([[
                expect.objectContaining({ dedupeKey: old.dedupeKey, scheduledFor: old.scheduledFor, recipientPhone: source.phone,
                    payload: expect.objectContaining({ recipientPhone: source.phone }) }),
                rule.updatedAt, false, preserve, sync.prisma,
            ]]);
            expect(history.get(old.dedupeKey)).toMatchObject({ id: old.id, status: preserve ? "canceled" : "pending", recipientPhone: source.phone });
        });

        it.each(staleHoldSyncPaths)("persists only the canceled candidate across two held rules (preserve=$preserve, caregiver=$mixed)", async ({ preserve, mixed }) => {
            const sync = await arrangeQuietHeldScheduledJob(phoneChange);
            const { service, rule, old, history, jobRepository, ruleRepository, source, persistedJobs } = sync;
            const caregiver = mixed ? withActiveCaregiverRule(sync) : undefined;
            const survey = createSameDaySurvey();
            const recipe = buildClientMessageRecipe(survey, { ...source, phone: old.recipientPhone }, old.scheduledFor);
            if (!recipe) throw new Error("Expected a survey recipe");
            const heldSurvey = Object.assign(MessageTriggerJobEntity.create(recipe), {
                id: "held-survey", canceledByUser: false, nextAttemptAt: old.nextAttemptAt,
            });
            history.set(heldSurvey.dedupeKey, structuredClone(heldSurvey));
            ruleRepository.findActiveByEventTypes.mockResolvedValue([rule, survey, ...(caregiver ? [caregiver.careRule] : [])]);
            ruleRepository.findByIdIncludingGlobal.mockImplementation(async (_branch, id) => id === rule.id ? rule : id === survey.id ? survey : null);
            jobRepository.findQuietHeldClientJobs.mockResolvedValue([old, heldSurvey]);
            sync.prisma.message_log.findMany.mockResolvedValue([{ triggerJobId: old.id }, { triggerJobId: heldSurvey.id }]);
            jobRepository.cancelPendingForRuleGeneration
                .mockImplementationOnce(async (_branch, _rule, _date, _stale, _reason, scope?: MessageTriggerJobCancellationScope) =>
                    cancelReport(scope, []))
                .mockImplementationOnce(async (_branch, _rule, _date, _stale, _reason, scope?: MessageTriggerJobCancellationScope) => {
                    const claimed = Object.assign(structuredClone(heldSurvey), { status: "processing" as const });
                    history.set(claimed.dedupeKey, canceledForClientChange(claimed));
                    return cancelReport(scope, [heldSurvey.id]);
                });

            await service.syncClientRulesForClient(branchId, 1, false, false, preserve ? tickOptions : undefined);

            expect(persistedJobs.filter(({ recipientType }) => recipientType === MessageTriggerRecipientType.CLIENT)).toEqual([
                expect.objectContaining({ dedupeKey: heldSurvey.dedupeKey, recipientPhone: source.phone }),
            ]);
            expect(history.get(old.dedupeKey)).toEqual(old);
            expect(history.get(heldSurvey.dedupeKey)?.status).toBe(preserve ? "canceled" : "pending");
            expect(jobRepository.cancelPendingForRuleGeneration.mock.calls.slice(0, 2).map((call) => [call[1], call[5]?.reportCanceledJobIds]))
                .toEqual([[rule.id, true], [survey.id, true]]);
        });

        it.each([false, true].flatMap((mixed) => [
            { mixed, kind: "dated", catchUp: false, held: true, change: phoneChange },
            { mixed, kind: "catch-up", catchUp: true, held: true, change: phoneChange },
            { mixed, kind: "catch-up", catchUp: true, held: false, change: phoneChange },
            { mixed, kind: "catch-up unchanged phone", catchUp: true, held: false, change: {} },
        ]))("applies the ordinary includePast batch to a $kind row (mixed=$mixed, held=$held)", async ({ mixed, catchUp, held, change }) => {
            const sync = await arrangeQuietHeldScheduledJob(change, held, catchUp);
            const { old, rule, jobRepository } = sync;
            const caregiver = mixed ? withActiveCaregiverRule(sync) : undefined;
            const originalScheduledFor = endDate.toISOString();
            const batchAt = new Date("2026-07-17T12:10:00Z");
            jest.setSystemTime(batchAt);
            jobRepository.findQuietHeldClientJobs.mockClear();

            await sync.service.syncClientRulesForClient(branchId, 1, true);

            expect(jobRepository.cancelPendingForRuleGeneration.mock.calls.map(([, ruleId, , , , scope]) => [ruleId, scope]))
                .toEqual([[rule.id, cancelScope(rule)]]);
            expect(sync.canceledIds).toEqual([old.id]);
            expect(sync.history.get(old.dedupeKey)?.status).toBe("canceled");
            if (caregiver) expect(caregiver.clientCandidatesAtEntry).toEqual([[expect.objectContaining({
                rule: expect.objectContaining({ id: rule.id }),
                job: expect.objectContaining({
                    recipientPhone: sync.source.phone, scheduledFor: endDate,
                    dedupeKey: buildMessageRecipeDedupeKey(rule.id, "client:1", endDate, rule.recipientType),
                }),
            })]]);
            expect(sync.persistedJobs.map(({ ruleId }) => ruleId)).toEqual(caregiver ? [rule.id, caregiver.careRule.id] : [rule.id]);
            expect(sync.persistedJobs[0]).toMatchObject({
                dedupeKey: buildMessageRecipeDedupeKey(rule.id, "client:1", batchAt, rule.recipientType),
                scheduledFor: batchAt,
                recipientPhone: sync.source.phone,
                payload: { catchUp: { originalScheduledFor, sequence: 1, predecessorDedupeKey: null } },
            });
            expect(sync.persistedJobs[0]?.dedupeKey).not.toBe(old.dedupeKey);
            if (held) expect(jobRepository.findQuietHeldClientJobs).not.toHaveBeenCalled();
        });

        it("takes the ordinary direct sync path for a held catch-up row", async () => {
            const { service, rule, history, old, canceledIds, persistedJobs, jobRepository } = await arrangeQuietHeldScheduledJob(phoneChange, true, true);

            await service.syncClientRulesForClient(branchId, 1, false);

            expect(jobRepository.cancelPendingForRuleGeneration.mock.calls.map(([, , , , , scope]) => scope)).toEqual([cancelScope(rule)]);
            expect(canceledIds).toEqual([old.id]);
            expect(history.get(old.dedupeKey)?.status).toBe("canceled");
            expect(persistedJobs).toEqual([expect.objectContaining({
                dedupeKey: buildMessageRecipeDedupeKey(rule.id, "client:1", endDate, rule.recipientType),
                scheduledFor: endDate, recipientPhone: phoneChange.phone,
            })]);
            expect(persistedJobs[0]?.payload.catchUp).toBeUndefined();
        });

        it.each([
            { scenario: "refreshes an older immediate catch-up hold", status: "pending", catchUp: true },
            { scenario: "recovers an older immediate catch-up needs_setup job", status: "needs_setup", catchUp: true },
            { scenario: "leaves an older non-catch-up immediate needs_setup job dormant", status: "needs_setup", catchUp: false },
        ])("$scenario without touching a newer non-batched hold of the same rule", async ({ status, catchUp }) => {
            const rule = createRule();
            const { service, ruleRepository, jobRepository, prisma, history } = createSyncService();
            const source = await prisma.client.findFirst();
            const heldAt = new Date();
            const olderAt = new Date(heldAt.getTime() - 5 * 60_000);
            const heldRecipe = buildClientMessageRecipe(rule, source, heldAt);
            const olderRecipe = buildClientMessageRecipe(rule, source, olderAt);
            if (!heldRecipe || !olderRecipe) throw new Error("Expected both greeting recipes");
            const held = Object.assign(MessageTriggerJobEntity.create(heldRecipe), {
                id: "held-immediate-greeting", nextAttemptAt: new Date(heldAt.getTime() + 60 * 60_000),
            });
            const older = Object.assign(MessageTriggerJobEntity.create(olderRecipe), {
                id: "older-immediate-greeting", createdAt: olderAt, nextAttemptAt: held.nextAttemptAt,
            });
            if (status === "needs_setup") older.markNeedsSetup("필수 정보 누락 (name)");
            if (catchUp) older.payload.catchUp = {
                batchId: `client:1:${olderAt.toISOString()}`, sequence: 1, intervalMinutes: 1,
                originalScheduledFor: olderAt.toISOString(), predecessorDedupeKey: null,
            };
            const heldBefore = Object.assign(structuredClone(held), { canceledByUser: false });
            const olderBefore = Object.assign(structuredClone(older), { canceledByUser: false });
            history.set(held.dedupeKey, heldBefore);
            history.set(older.dedupeKey, olderBefore);
            ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
            ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
            jobRepository.findQuietHeldClientJobs.mockResolvedValue(status === "pending"
                ? [structuredClone(older), structuredClone(held)] : [structuredClone(held)]);
            jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([older, held]);
            const cancel = jobRepository.cancelPendingForRuleGeneration;
            cancel.mockImplementationOnce(async (scopeBranch, ruleId, _date, _stale, reason, scope?: MessageTriggerJobCancellationScope) => {
                const ids: string[] = [];
                for (const row of history.values()) {
                    if (row.branchId !== scopeBranch || row.ruleId !== ruleId || row.clientId !== scope?.clientId) continue;
                    if (row.status === "needs_setup" && (scope?.needsSetup !== "within_window"
                        || row.scheduledFor.getTime() <= Date.now() - PAST_OCCURRENCE_GRACE_MS)) continue;
                    if (row.status === "pending" && scope?.exceptUnchangedJobs?.some((exception) =>
                        JSON.stringify(exception) === JSON.stringify(reviewedState(row)))) continue;
                    history.set(row.dedupeKey, Object.assign(structuredClone(row), { status: "canceled" as const, cancelReason: reason }));
                    ids.push(row.id);
                }
                return cancelReport(scope, ids);
            });
            prisma.client.findFirst.mockResolvedValue({ ...source, ...phoneChange });

            await service.syncClientRulesForClient(branchId, 1, false);

            expect(history.get(held.dedupeKey)).toEqual(heldBefore);
            expect(structuredClone(held)).toEqual(expect.objectContaining(reviewedState(heldBefore)));
            if (catchUp && status === "needs_setup") {
                expect(cancel).toHaveBeenCalledTimes(1);
                expect(cancel).toHaveBeenCalledWith(branchId, rule.id, rule.updatedAt, false, "Client data changed", {
                    clientId: 1, needsSetup: "within_window", exceptUnchangedJobs: [reviewedState(heldBefore)], reportCanceledJobIds: true,
                });
            } else {
                expect(cancel).not.toHaveBeenCalled();
            }
            expect(jobRepository.upsertPendingForRuleGeneration.mock.calls.map(([job]) => job)).toEqual(catchUp ? [expect.objectContaining({
                id: older.id, dedupeKey: older.dedupeKey, status: "pending", recipientPhone: phoneChange.phone,
                payload: expect.objectContaining({ catchUp: olderBefore.payload.catchUp }),
            })] : []);
            if (!catchUp) expect([...history.values()]).toEqual([heldBefore, olderBefore]);
        });

        it.each([
            { outcome: "reports the held id", canceled: true },
            { outcome: "reports no canceled ids", canceled: false },
        ])("re-evaluates the immediate candidate when needs_setup cancellation $outcome", async ({ canceled }) => {
            const rule = createRule();
            const { service, ruleRepository, jobRepository, prisma } = createSyncService();
            const source = await prisma.client.findFirst();
            const heldAt = new Date(stableBatchAt.getTime() - 5 * 60_000);
            const waitingAt = new Date(stableBatchAt.getTime() - 60_000);
            const heldRecipe = buildClientMessageRecipe(rule, source, heldAt);
            const waitingRecipe = buildClientMessageRecipe(rule, source, waitingAt);
            if (!heldRecipe || !waitingRecipe) throw new Error("Expected both greeting recipes");
            const held = Object.assign(MessageTriggerJobEntity.create(heldRecipe), {
                id: "held-greeting", nextAttemptAt: new Date(stableBatchAt.getTime() + 60 * 60_000),
            });
            const waiting = createJob({
                id: "waiting-greeting", ruleId: rule.id, status: "needs_setup", scheduledFor: waitingAt,
                dedupeKey: waitingRecipe.dedupeKey, cancelReason: "필수 정보 누락 (name)",
                payload: { ...waitingRecipe.payload, catchUp: {
                    batchId: `client:1:${waitingAt.toISOString()}`, sequence: 1, intervalMinutes: 1,
                    originalScheduledFor: waitingAt.toISOString(), predecessorDedupeKey: null,
                } },
            });
            ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
            ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
            jobRepository.findQuietHeldClientJobs.mockResolvedValue([structuredClone(held)]);
            jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([held, waiting]);
            prisma.client.findFirst.mockResolvedValue({ ...source, ...phoneChange });
            const cancel = jobRepository.cancelPendingForRuleGeneration;
            cancel.mockImplementationOnce(async (_branch, _rule, _date, _stale, _reason, scope?: MessageTriggerJobCancellationScope) =>
                cancelReport(scope, canceled ? [held.id, waiting.id] : []));
            // Observe the real materialization check: direct sync must not enqueue a fresh immediate job.
            const persist = jest.spyOn(service as unknown as {
                persistPendingJob: (job: MessageTriggerJobEntity, rule: MessageTriggerRuleEntity, includePast: boolean) => Promise<unknown>;
            }, "persistPendingJob");

            await service.syncClientRulesForClient(branchId, 1, false);

            const candidateKey = buildMessageRecipeDedupeKey(rule.id, "client:1", stableBatchAt, rule.recipientType);
            expect(persist.mock.calls.map(([job, , includePast]) => [job.dedupeKey, includePast])).toEqual(canceled ? [
                [waiting.dedupeKey, true], [candidateKey, false],
            ] : []);
            expect(cancel).toHaveBeenCalledTimes(1);
            expect(cancel).toHaveBeenCalledWith(branchId, rule.id, rule.updatedAt, false, "Client data changed", {
                clientId: 1, needsSetup: "within_window", exceptUnchangedJobs: [reviewedState(held)], reportCanceledJobIds: true,
            });
            expect(jobRepository.upsertPendingForRuleGeneration.mock.calls.map(([job]) => job)).toEqual(canceled ? [
                expect.objectContaining({ id: waiting.id, status: "pending", recipientPhone: phoneChange.phone }),
            ] : []);
        });

        it.each([true, false].flatMap((held) => [false, true].flatMap((includePast) => [
            { held, includePast, mixed: false, edit: "phone changed", change: phoneChange },
            { held, includePast, mixed: false, edit: "unchanged", change: {} },
        ])).concat([{ held: true, includePast: true, mixed: true, edit: "phone changed", change: phoneChange }]))(
            "handles an existing immediate greeting (held=$held, includePast=$includePast, mixed=$mixed, $edit)", async ({ held, includePast, change, mixed }) => {
            const rule = createRule();
            const sync = createSyncService();
            const { service, ruleRepository, jobRepository, prisma } = sync;
            const source = await prisma.client.findFirst();
            const recipe = buildClientMessageRecipe(rule, source, new Date())!;
            const greeting = Object.assign(MessageTriggerJobEntity.create(recipe), { id: "existing-greeting",
                nextAttemptAt: held ? new Date(Date.now() + 60 * 60_000) : null });
            const old = structuredClone(greeting);
            ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
            ruleRepository.findByIdIncludingGlobal.mockResolvedValue(rule);
            jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([greeting]);
            jobRepository.findQuietHeldClientJobs.mockResolvedValue(held ? [structuredClone(greeting)] : []);
            const canceledIds: string[] = [];
            jobRepository.cancelPendingForRuleGeneration.mockImplementation(async (_branch, _rule, _updated, _stale, reason, scope?: MessageTriggerJobCancellationScope) => {
                if (scope?.exceptUnchangedJobs?.some((row) => JSON.stringify(row) === JSON.stringify(reviewedState(greeting)))) return 0;
                canceledIds.push(greeting.id);
                greeting.cancel(reason);
                return 1;
            });
            prisma.client.findFirst.mockResolvedValue({ ...source, ...change });
            jest.setSystemTime(new Date(Date.now() + 5 * 60_000));
            const caregiver = mixed ? withActiveCaregiverRule({ ...sync, rule }) : undefined;

            await service.syncClientRulesForClient(branchId, 1, includePast, false);

            expect(canceledIds).toEqual(includePast ? [greeting.id] : []);
            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledTimes(includePast ? 1 : 0);
            if (includePast) expect(jobRepository.cancelPendingForRuleGeneration.mock.calls[0]?.[5]).toEqual({
                clientId: 1, needsSetup: undefined,
            });
            expect(jobRepository.update).not.toHaveBeenCalled();
            if (held && !includePast) {
                expect(jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
                expect(structuredClone(greeting)).toEqual(old);
                expect(sync.history.size).toBe(0);
            } else {
                expect(jobRepository.upsertPendingForRuleGeneration.mock.calls.map(([job]) => job.ruleId))
                    .toEqual(caregiver ? [rule.id, caregiver.careRule.id] : [rule.id]);
                if (caregiver) expect(caregiver.clientCandidatesAtEntry).toEqual([[expect.objectContaining({
                    rule: expect.objectContaining({ id: rule.id }),
                    job: expect.objectContaining({ recipientPhone: phoneChange.phone, scheduledFor: new Date() }),
                })]]);
                const persisted = jobRepository.upsertPendingForRuleGeneration.mock.calls[0]![0] as MessageTriggerJobEntity;
                expect(persisted.recipientPhone).toBe("phone" in change ? change.phone : source.phone);
                if (includePast) {
                    expect(persisted.dedupeKey).not.toBe(old.dedupeKey);
                    expect(persisted.payload.catchUp?.originalScheduledFor).toBe(new Date().toISOString());
                } else {
                    expect(persisted.dedupeKey).toBe(old.dedupeKey);
                    expect(persisted.id).toBe(old.id);
                }
            }
        });

        it("leaves receipt-recovery child refresh and draft retirement on the receipt path", async () => {
            const { service, rule, old, source, prisma, jobRepository } = await arrangeQuietHeldScheduledJob(phoneChange, false);
            const originalJobId = "original-receipt-job";
            const child = { ...old, id: "receipt-child", originalJobId, dedupeKey: `${RECEIPT_RECOVERY_PREFIX}${originalJobId}`,
                recoveryReason: RECEIPT_RECOVERY_REASONS[0], nextAttemptAt: new Date(old.scheduledFor.getTime() + 60 * 60_000) };
            const parent = { ...old, id: originalJobId, payload: { ...old.payload, receiptRecovery: {
                event: rule.eventType, slot: `rule:${rule.id}`, documentId: null, admittedDocumentId: 42,
            } } };
            const draft: { triggerJobId: string | null; variables: { quietHoursDisposition: string } } = {
                triggerJobId: child.id, variables: { quietHoursDisposition: "DEFER" },
            };
            const updateMany = jest.fn(async ({ data }) => { Object.assign(child, data); return { count: 1 }; });
            const executeRaw = jest.fn(async (query: Prisma.Sql) => {
                if (query.sql.includes("UPDATE message_log") && query.values.includes(draft.triggerJobId)) draft.triggerJobId = null;
                return 1;
            });
            Object.assign(prisma, { $executeRaw: executeRaw, $queryRaw: jest.fn().mockResolvedValue([{ approved: true }]) });
            const readJobs = Object.assign(prisma.message_trigger_job, {
                findMany: jest.fn(async () => [{ id: child.id }]),
                findFirst: jest.fn(async ({ where }) => where.id === child.id ? child : parent), updateMany,
            });
            Object.assign(prisma.message_log, { findFirst: jest.fn().mockResolvedValue(null) });
            Object.assign(service, { receiptRetrySettings: {}, smsDelivery: {} });
            jest.spyOn(service, "wakeReceiptRecovery").mockResolvedValue(undefined);
            const receipt = service as unknown as { readReceiptRecipe: () => Promise<{ job: MessageTriggerJobEntity; targetMatches: boolean }>; bindReceiptChild: () => Promise<void> };
            jest.spyOn(receipt, "readReceiptRecipe").mockResolvedValue({
                job: MessageTriggerJobEntity.create(buildClientMessageRecipe(rule, source, old.scheduledFor)!), targetMatches: true,
            });
            const bind = jest.spyOn(receipt, "bindReceiptChild").mockResolvedValue(undefined);
            jobRepository.findQuietHeldClientJobs.mockImplementation(async () => {
                expect(draft.triggerJobId).toBeNull();
                return [];
            });

            await service.syncClientRulesForClient(branchId, 1, false);

            expect(readJobs.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ branchId, clientId: 1 }) }));
            expect(updateMany).toHaveBeenCalledTimes(1);
            expect(child).toMatchObject({ status: "pending", recipientPhone: phoneChange.phone });
            expect(draft.triggerJobId).toBeNull();
            expect(bind).toHaveBeenCalledWith(prisma, branchId, child.id);
            expect(jobRepository.upsertPendingForRuleGeneration.mock.calls.map(([job]) => job.dedupeKey)).not.toContain(child.dedupeKey);
        });

        const arrangeTickRebuild = async () => {
            const sync = await setupScheduledRule();
            const { existing, jobRepository, prisma, service } = sync;
            const phone = "010-9999-1111";
            const source = { ...await prisma.client.findFirst(), phone,
                area: { bankAccountInfo: { bankName: "Test bank", accNum: "111-111" } } };
            const tx = {
                ...prisma,
                $queryRaw: jest.fn(prisma.$queryRaw.getMockImplementation()),
                client: { findFirst: jest.fn().mockResolvedValue({
                    ...source, area: { bankAccountInfo: { ...source.area.bankAccountInfo } },
                }) },
                message_log: { findMany: jest.fn().mockResolvedValue([]) },
            };
            prisma.client.findFirst.mockResolvedValue(source);
            const readSource = jest.spyOn(service, "readClientAutomationSource");
            jobRepository.cancelPendingForRuleGeneration.mockImplementationOnce(async () => {
                sync.history.set(existing.dedupeKey, canceledForClientChange(existing));
                return 1;
            });
            return { ...sync, tx, phone, source, readSource };
        };

        it("locks the rule before reading freshness and rebuilds the key once inside the cancel transaction", async () => {
            const { service, rule, existing, phone, tx, prisma, readSource, jobRepository, messageAutomationBranchLockService } =
                await arrangeTickRebuild();
            messageAutomationBranchLockService.runExclusive.mockClear().mockImplementationOnce(
                async (_branchId, work) => work(tx),
            );

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
            expect(tx.$queryRaw).toHaveBeenNthCalledWith(1, expect.objectContaining({
                sql: expect.stringMatching(/SELECT id FROM "message_trigger_rule"\s+WHERE branch_id = \?::uuid AND id = \? FOR UPDATE/),
                values: [branchId, rule.id],
            }));
            expect(tx.$queryRaw).toHaveBeenNthCalledWith(2, expect.objectContaining({
                sql: expect.stringMatching(/SELECT id, status FROM "message_trigger_job"\s+WHERE branch_id = \?::uuid AND rule_id = \?\s+AND id IN \(\?\)\s+ORDER BY id FOR NO KEY UPDATE/),
                values: [branchId, rule.id, existing.id],
            }));
            expect(prisma.$queryRaw).not.toHaveBeenCalled();
            expect(readSource).toHaveBeenNthCalledWith(2, branchId, 1, tx);
            expect(tx.client.findFirst).toHaveBeenCalledTimes(1);
            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed", cancelScope(rule), tx,
            );
            expect(jobRepository.findForClientAutomationReview).toHaveBeenNthCalledWith(2, branchId, 1, [rule.id], tx);
            expect(tx.message_log.findMany).toHaveBeenCalledWith({
                where: { branchId, triggerJobId: { in: [existing.id] }, provider: "aligo_sms" },
                select: { triggerJobId: true },
            });
            expect(prisma.message_log.findMany).not.toHaveBeenCalled();
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(1);
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ dedupeKey: existing.dedupeKey, recipientPhone: phone }),
                rule.updatedAt, false, false, tx,
            );
            const order = [
                messageAutomationBranchLockService.runExclusive.mock.invocationCallOrder[0],
                tx.$queryRaw.mock.invocationCallOrder[0],
                readSource.mock.invocationCallOrder[1],
                tx.$queryRaw.mock.invocationCallOrder[1],
                jobRepository.cancelPendingForRuleGeneration.mock.invocationCallOrder[0],
                jobRepository.findForClientAutomationReview.mock.invocationCallOrder[1],
                tx.message_log.findMany.mock.invocationCallOrder[0],
                jobRepository.upsertPendingForRuleGeneration.mock.invocationCallOrder[0],
            ];
            expect(order).toEqual([...order].sort((a, b) => Number(a) - Number(b)));
        });

        it.each([false, true])("drops a send-time phone cancel from tick re-creation (with sibling=%s)", async (withSibling) => {
            const { service, rule, existing, tx, prisma, readSource, source, jobRepository, messageAutomationBranchLockService } =
                await arrangeTickRebuild();
            const processing = structuredClone(existing);
            processing.status = "processing";
            // A synthetic same-key sibling exercises per-ID filtering even though production dedupe keys are unique.
            const sibling = Object.assign(structuredClone(existing), { id: "sibling-job", status: "pending" });
            const rows = withSibling ? [processing, sibling] : [processing];
            jobRepository.findForClientAutomationReview.mockImplementation(async () => structuredClone(rows));
            readSource.mockImplementation(async (_branch, _client, transaction) => {
                if (transaction === (tx as unknown as Prisma.TransactionClient)) {
                    Object.assign(processing, canceledForClientChange(processing));
                }
                return source;
            });
            tx.$queryRaw.mockImplementation(async (query) => lockCandidateJobStatuses(query, rows));
            jobRepository.cancelPendingForRuleGeneration
                .mockReset()
                .mockImplementation(async () => {
                    if (withSibling) Object.assign(sibling, canceledForClientChange(sibling));
                    return withSibling ? 1 : 0;
                });
            messageAutomationBranchLockService.runExclusive.mockImplementationOnce(
                async (_branchId, work) => work(tx),
            );

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(tx.message_log.findMany).toHaveBeenCalledTimes(withSibling ? 1 : 0);
            if (withSibling) {
                expect(tx.message_log.findMany).toHaveBeenCalledWith({
                    where: { branchId, triggerJobId: { in: [sibling.id] }, provider: "aligo_sms" },
                    select: { triggerJobId: true },
                });
            }
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(1);
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ dedupeKey: existing.dedupeKey }), rule.updatedAt, false, !withSibling, withSibling ? tx : prisma,
            );
        });

        it.each(["second review", "rebuild upsert"])("rejects a failing %s from inside the cancel transaction", async (step) => {
            const { service, existing, tx, jobRepository, messageAutomationBranchLockService } = await arrangeTickRebuild();
            const error = new Error(`${step} unavailable`);
            if (step === "second review") {
                jobRepository.findForClientAutomationReview.mockResolvedValueOnce([structuredClone(existing)])
                    .mockRejectedValueOnce(error);
            } else {
                jobRepository.upsertPendingForRuleGeneration.mockRejectedValueOnce(error);
            }
            const callbackFailures: unknown[] = [];
            messageAutomationBranchLockService.runExclusive.mockImplementation(async (_branchId, work, transaction?) => {
                if (transaction) return work(transaction);
                const callbackTransaction = { ...tx };
                try {
                    return await work(callbackTransaction);
                } catch (failure) {
                    if (jobRepository.cancelPendingForRuleGeneration.mock.calls[0]?.[6] === callbackTransaction) {
                        callbackFailures.push(failure);
                    }
                    throw failure;
                }
            });

            await expect(service.syncClientRulesForClient(branchId, 1, false, true, tickOptions)).rejects.toBe(error);

            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledTimes(1);
            expect(callbackFailures).toEqual([error]);
        });

        it.each(["changed nested bank account", "missing client"])("retries before cancel or upsert when freshness finds a %s", async (change) => {
            const { service, source, tx, jobRepository, messageAutomationBranchLockService } = await arrangeTickRebuild();
            tx.client.findFirst.mockResolvedValue(change === "missing client" ? null : {
                ...source,
                area: { bankAccountInfo: { ...source.area.bankAccountInfo, accNum: "111-222" } },
            });
            messageAutomationBranchLockService.runExclusive.mockImplementation(
                async (_branchId, work, transaction?) => work(transaction ?? tx),
            );

            await expect(service.syncClientRulesForClient(branchId, 1, false, true, tickOptions)).rejects.toMatchObject({
                name: "ClientAutomationSourceChangedError",
            });

            expect(jobRepository.cancelPendingForRuleGeneration).not.toHaveBeenCalled();
            expect(jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        });

        it("cancels each scheduled rule inside its own branch lock transaction on the tick", async () => {
            const { service, ruleRepository, jobRepository, messageAutomationBranchLockService, prisma, rule } = await setupScheduledRule();
            const secondRule = createRule({
                id: "second-scheduled-rule",
                eventType: MessageTriggerEventType.SERVICE_END,
                offsetType: MessageTriggerOffsetType.SAME_DAY,
                templateKey: MessageTriggerTemplateKey.SURVEY,
            });
            ruleRepository.findActiveByEventTypes.mockResolvedValue([rule, secondRule]);

            let activeLock: { branchId: string; transaction: object } | undefined;
            messageAutomationBranchLockService.runExclusive.mockImplementation(async (
                lockedBranchId: string,
                work: (transaction: object) => Promise<unknown>,
            ) => {
                const transaction = { $queryRaw: prisma.$queryRaw, client: prisma.client, message_log: prisma.message_log,
                    service_record_case: prisma.service_record_case };
                activeLock = { branchId: lockedBranchId, transaction };
                try {
                    return await work(transaction);
                } finally {
                    activeLock = undefined;
                }
            });

            const locksDuringCancel: Array<typeof activeLock> = [];
            const locksAtCancelCompletion: Array<typeof activeLock> = [];
            jobRepository.cancelPendingForRuleGeneration.mockImplementation(async () => {
                const index = locksDuringCancel.push(activeLock) - 1;
                for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
                locksAtCancelCompletion[index] = activeLock;
                return 0;
            });

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(jobRepository.cancelPendingForRuleGeneration.mock.calls.map((call) => call[1]))
                .toEqual([rule.id, secondRule.id]);
            for (const [index, call] of jobRepository.cancelPendingForRuleGeneration.mock.calls.entries()) {
                expect(locksDuringCancel[index]).toEqual({ branchId, transaction: expect.any(Object) });
                expect(call[6]).toBe(locksDuringCancel[index]?.transaction);
                expect(locksAtCancelCompletion[index]).toBe(locksDuringCancel[index]);
            }
            expect(locksDuringCancel[0]?.transaction).not.toBe(locksDuringCancel[1]?.transaction);
        });

        it("rebuilds an outdated same-key job and preserves an unrelated new candidate", async () => {
            const { service, jobRepository, ruleRepository, history, prisma, rule, existing } = await setupScheduledRule();
            const unrelatedRule = createRule({
                id: "unrelated-scheduled-rule",
                eventType: MessageTriggerEventType.SERVICE_END,
                offsetType: MessageTriggerOffsetType.AFTER_DAYS,
                offsetDays: 1,
                templateKey: MessageTriggerTemplateKey.SURVEY,
            });
            ruleRepository.findActiveByEventTypes.mockResolvedValue([rule, unrelatedRule]);
            const phone = "010-9999-1111";
            const current = await prisma.client.findFirst();
            prisma.client.findFirst.mockResolvedValue({ ...current, phone });
            jobRepository.cancelPendingForRuleGeneration.mockImplementationOnce(async () => {
                history.set(existing.dedupeKey, canceledForClientChange(existing));
                return 1;
            });

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed", cancelScope(rule), expect.anything(),
            );
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ dedupeKey: existing.dedupeKey, recipientPhone: phone, status: "pending" }),
                rule.updatedAt, false, false, expect.anything(),
            );
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ ruleId: unrelatedRule.id }), unrelatedRule.updatedAt, false, true, expect.anything(),
            );
        });

        it.each([
            { status: "pending", outcome: "kept", caseId: "A1" },
            { status: "processing", outcome: "eligible for cancellation", caseId: "A6" },
        ] as const)("$status exact match is $outcome on the tick ($caseId)", async ({ status }) => {
            const { service, jobRepository, rule, existing } = await setupScheduledRule();
            existing.status = status;
            if (status === "processing") {
                jobRepository.findForClientAutomationReview.mockResolvedValueOnce([structuredClone(existing)])
                    .mockResolvedValueOnce([canceledForClientChange(existing)]);
            }

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed",
                { ...cancelScope(rule), ...(status === "pending" ? { exceptUnchangedJobs: [reviewedState(existing)] } : {}) },
                expect.anything(),
            );
            expect(jobRepository.findForClientAutomationReview).toHaveBeenCalledWith(branchId, 1, [rule.id]);
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ dedupeKey: existing.dedupeKey }), rule.updatedAt, false, status === "pending", expect.anything(),
            );
        });

        it("passes the stored payload, recipient and slot in the tick cancellation exception", async () => {
            const { service, jobRepository, rule, existing } = await setupScheduledRule();
            existing.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = "stored-delivery-snapshot";

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed",
                { ...cancelScope(rule), exceptUnchangedJobs: [reviewedState(existing)] },
                expect.anything(),
            );
            const candidate = jobRepository.upsertPendingForRuleGeneration.mock.calls[0][0] as MessageTriggerJobEntity;
            expect(candidate.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE]).toBeUndefined();
        });

        it.each([
            { label: "the phone changed", change: { phone: "010-9999-1111" } },
            { label: "the name changed", change: { name: "변경 산모" } },
            { label: "the end date moved", change: { endDate: new Date("2026-07-24T00:00:00.000Z") } },
        ])("does not except the old row when $label", async ({ change }) => {
            const { service, jobRepository, history, prisma, rule, existing } = await setupScheduledRule();
            const current = await prisma.client.findFirst();
            prisma.client.findFirst.mockResolvedValue({ ...current, ...change });
            jobRepository.cancelPendingForRuleGeneration.mockImplementationOnce(async () => {
                history.set(existing.dedupeKey, canceledForClientChange(existing));
                return 1;
            });

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed", cancelScope(rule), expect.anything(),
            );
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ ruleId: rule.id, status: "pending" }), rule.updatedAt, false, "endDate" in change, expect.anything(),
            );
            const candidate = jobRepository.upsertPendingForRuleGeneration.mock.calls[0][0] as MessageTriggerJobEntity;
            if ("endDate" in change) {
                expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(1);
                expect(history.get(existing.dedupeKey)?.status).toBe("canceled");
                expect(candidate.dedupeKey).not.toBe(existing.dedupeKey);
                expect(candidate.scheduledFor).toEqual(new Date(existing.scheduledFor.getTime() + 7 * 24 * 60 * 60 * 1000));
            } else {
                expect(candidate.dedupeKey).toBe(existing.dedupeKey);
                expect(candidate.recipientPhone).toBe("phone" in change ? change.phone : existing.recipientPhone);
                if ("name" in change) expect(candidate.payload.clientName).toBe(change.name);
            }
        });

        it.each([
            { label: "needs_setup", change: { status: "needs_setup" } },
            { label: "malformed payload", change: { payload: {} } },
            { label: "different-template", change: { templateKey: MessageTriggerTemplateKey.SURVEY } },
        ])("does not except a $label row", async ({ change }) => {
            const { service, jobRepository, rule, existing } = await setupScheduledRule();
            Object.assign(existing, change);
            const canceled = !("status" in change);
            if (canceled) {
                jobRepository.findForClientAutomationReview.mockResolvedValueOnce([structuredClone(existing)])
                    .mockResolvedValueOnce([canceledForClientChange(existing)]);
            }

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed", cancelScope(rule), expect.anything(),
            );
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ ruleId: rule.id }), rule.updatedAt, false, !canceled, expect.anything(),
            );
        });

        it.each([
            { status: "needs_setup", canceledByUser: false, after: {}, preserve: false, label: "recent setup" },
            { status: "needs_setup", canceledByUser: false, after: { status: "needs_setup" }, preserve: true, label: "setup outside the window" },
            { status: "pending", canceledByUser: false, after: {}, preserve: false, label: "invalidated exception" },
            { status: "pending", canceledByUser: false, after: { canceledByUser: true }, preserve: true, label: "new user cancellation" },
            { status: "pending", canceledByUser: false, after: { cancelReason: "Rule deactivated" }, preserve: true, label: "different cancellation reason" },
            { status: "canceled", canceledByUser: false, after: {}, preserve: true, label: "previous system cancellation" },
            { status: "canceled", canceledByUser: true, after: {}, preserve: true, label: "previous user cancellation" },
            { status: "sent", canceledByUser: false, after: {}, preserve: true, label: "sent" },
            { status: "dispatching", canceledByUser: false, after: {}, preserve: true, label: "dispatching" },
            { status: "failed", canceledByUser: false, after: {}, preserve: true, label: "failed" },
        ] as const)("uses preserveExisting=$preserve for $label on the tick", async (
            { status, canceledByUser, after, preserve },
        ) => {
            const { service, jobRepository, prisma, rule, existing } = await setupScheduledRule();
            Object.assign(existing, { status, canceledByUser });
            jobRepository.findForClientAutomationReview.mockResolvedValueOnce([structuredClone(existing)])
                .mockResolvedValueOnce([Object.assign(canceledForClientChange(existing), { canceledByUser: false, ...after })]);

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            if (status === "pending" || status === "needs_setup") {
                expect(jobRepository.findForClientAutomationReview).toHaveBeenNthCalledWith(2, branchId, 1, [rule.id], prisma);
            }
            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed",
                { ...cancelScope(rule), ...(status === "pending" ? { exceptUnchangedJobs: [reviewedState(existing)] } : {}) },
                expect.anything(),
            );
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ dedupeKey: existing.dedupeKey }), rule.updatedAt, false, preserve, expect.anything(),
            );
        });

        it.each(["before", "after"] as const)("preserves the same-key candidate when 501 rows are read %s cancellation", async (overLimitRead) => {
            const { service, jobRepository, rule, existing } = await setupScheduledRule();
            const canceled = canceledForClientChange(existing);
            const olderRows = Array.from({ length: 500 }, (_, index) =>
                Object.assign(structuredClone(canceled), { id: `old-${index}`, dedupeKey: `old-${index}` }),
            );
            jobRepository.findForClientAutomationReview
                .mockResolvedValueOnce(overLimitRead === "before" ? [existing, ...olderRows] : [existing])
                .mockResolvedValueOnce(overLimitRead === "after" ? [canceled, ...olderRows] : [canceled]);

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ dedupeKey: existing.dedupeKey }), rule.updatedAt, false, true, expect.anything(),
            );
        });

        it.each([
            { reviewCount: 500, keepsMatchingJob: true },
            { reviewCount: 501, keepsMatchingJob: false },
        ])("applies the cancellation exception limit to a review of $reviewCount rows", async ({ reviewCount, keepsMatchingJob }) => {
            const { service, jobRepository, history, rule, existing } = await setupScheduledRule();
            for (let i = 0; i < reviewCount - 1; i += 1) {
                const dedupeKey = `historical-slot-${i}`;
                history.set(dedupeKey, { ...existing, id: dedupeKey, dedupeKey } as typeof existing);
            }

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(jobRepository.findForClientAutomationReview).toHaveBeenCalledWith(branchId, 1, [rule.id]);
            expect(await jobRepository.findForClientAutomationReview.mock.results[0]?.value).toHaveLength(reviewCount);
            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed",
                { ...cancelScope(rule), ...(keepsMatchingJob ? { exceptUnchangedJobs: [reviewedState(existing)] } : {}) },
                expect.anything(),
            );
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ ruleId: rule.id }), rule.updatedAt, false, true, expect.anything(),
            );
        });

        it.each([true, false])("rebuilds a canceled same-key row only without a provider log (has log=%s)", async (hasLog) => {
            const { service, jobRepository, prisma, messageAutomationBranchLockService, rule, existing } = await setupScheduledRule();
            const tx = { ...prisma, message_log: { findMany: jest.fn().mockResolvedValue(hasLog ? [{ triggerJobId: existing.id }] : []) } };
            messageAutomationBranchLockService.runExclusive.mockImplementation(async (
                _branchId: string, work: (transaction: object) => Promise<unknown>,
            ) => work(tx));
            existing.status = "processing";
            jobRepository.findForClientAutomationReview.mockResolvedValueOnce([structuredClone(existing)])
                .mockResolvedValueOnce([canceledForClientChange(existing)]);

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed", cancelScope(rule), tx,
            );
            expect(jobRepository.findForClientAutomationReview).toHaveBeenNthCalledWith(2, branchId, 1, [rule.id], tx);
            expect(tx.message_log.findMany).toHaveBeenCalledTimes(1);
            expect(tx.message_log.findMany).toHaveBeenCalledWith({
                where: { branchId, triggerJobId: { in: [existing.id] }, provider: "aligo_sms" },
                select: { triggerJobId: true },
            });
            expect(tx.message_log.findMany.mock.invocationCallOrder[0]).toBeGreaterThan(
                jobRepository.findForClientAutomationReview.mock.invocationCallOrder[1]!,
            );
            expect(prisma.message_log.findMany).not.toHaveBeenCalled();
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ dedupeKey: existing.dedupeKey }), rule.updatedAt, false, hasLog, tx,
            );
        });

        it("does not look up provider logs when the rule cancel leaves no eligible job", async () => {
            const { service, prisma } = await setupScheduledRule();

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(prisma.message_log.findMany).not.toHaveBeenCalled();
        });

        it.each(["first", "second"] as const)("excludes a task reference found on the %s review", async (read) => {
            const { service, jobRepository, prisma, rule, existing } = await setupScheduledRule();
            existing.status = "processing";
            const first = structuredClone(existing);
            const second = canceledForClientChange(existing);
            (read === "first" ? first : second).payload.taskAutomationReference = { version: 1 } as AgentAutomationTaskCommitReference;
            jobRepository.findForClientAutomationReview.mockResolvedValueOnce([first]).mockResolvedValueOnce([second]);

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed", cancelScope(rule), prisma,
            );
            expect(prisma.message_log.findMany).not.toHaveBeenCalled();
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ dedupeKey: existing.dedupeKey }), rule.updatedAt, false, true, prisma,
            );
        });

        it("propagates a review read failure before canceling or persisting", async () => {
            const { service, jobRepository } = await setupScheduledRule();
            const error = new Error("review unavailable");
            jobRepository.findForClientAutomationReview.mockRejectedValueOnce(error);

            await expect(service.syncClientRulesForClient(branchId, 1, false, true, tickOptions)).rejects.toBe(error);

            expect(jobRepository.cancelPendingForRuleGeneration).not.toHaveBeenCalled();
            expect(jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        });

        it("preserves existing jobs without canceling them when includePast is true", async () => {
            const { service, jobRepository, rule } = await setupScheduledRule();

            await service.syncClientRulesForClient(branchId, 1, true, false, tickOptions);

            expect(jobRepository.cancelPendingForRuleGeneration).not.toHaveBeenCalled();
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ ruleId: rule.id }), rule.updatedAt, false, true, expect.anything(),
            );
        });

        it("still cancels and rebuilds scheduled jobs on a direct sync without options", async () => {
            const { service, jobRepository, rule } = await setupScheduledRule();

            await service.syncClientRulesForClient(branchId, 1, false);

            expect(jobRepository.findForClientAutomationReview).not.toHaveBeenCalled();
            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed", cancelScope(rule),
            );
            expect(jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
                expect.objectContaining({ ruleId: rule.id, status: "pending" }), rule.updatedAt, false, false, expect.anything(),
            );
        });

        it("uses only the original source read and repository lock path on a direct sync", async () => {
            const { service, prisma } = await setupScheduledRule();
            const readSource = jest.spyOn(service, "readClientAutomationSource");

            await service.syncClientRulesForClient(branchId, 1, false);

            expect(readSource.mock.calls).toEqual([[branchId, 1]]);
            expect(prisma.$queryRaw).not.toHaveBeenCalled();
        });

        it("retains the cancel-first fallback when the branch lock is unavailable", async () => {
            const { service, rule, prisma, jobRepository, readSource } = await arrangeTickRebuild();
            Object.assign(service, { messageAutomationBranchLockService: undefined });

            await expect(service.syncClientRulesForClient(branchId, 1, false, true, tickOptions))
                .rejects.toThrow(ServiceUnavailableException);

            expect(readSource.mock.calls).toEqual([[branchId, 1]]);
            expect(prisma.$queryRaw).not.toHaveBeenCalled();
            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed", cancelScope(rule),
            );
            expect(jobRepository.findForClientAutomationReview).toHaveBeenNthCalledWith(2, branchId, 1, [rule.id], undefined);
            expect(jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        });

        it("neither cancels nor inserts an immediate candidate on the tick", async () => {
            const rule = createRule({ templateKey: MessageTriggerTemplateKey.INFO });
            const sync = createSyncService();
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);

            await sync.service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(sync.jobRepository.findPendingByRuleIdsAndClientId).toHaveBeenCalledWith([rule.id], 1);
            expect(sync.jobRepository.cancelPendingForRuleGeneration).not.toHaveBeenCalled();
            expect(sync.jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        });

        it.each([
            ["exact match", true],
            ["different phone", false],
        ] as const)("does not persist a suppressed scheduled greeting with %s (A7)", async (_label, matches) => {
            const { service, jobRepository, rule, existing } = await setupScheduledRule(MessageTriggerTemplateKey.CLIENT_GREETING);
            if (!matches) existing.recipientPhone = "010-9999-1111";

            await service.syncClientRulesForClient(branchId, 1, false, true, tickOptions);

            expect(jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed",
                { ...cancelScope(rule), ...(matches ? { exceptUnchangedJobs: [reviewedState(existing)] } : {}) },
                expect.anything(),
            );
            expect(jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        });

        it.each([
            { templateKey: MessageTriggerTemplateKey.CLIENT_GREETING, eventType: MessageTriggerEventType.SERVICE_END, suppressGreeting: true },
            { templateKey: MessageTriggerTemplateKey.INFO, eventType: MessageTriggerEventType.CLIENT_CREATED, suppressGreeting: false },
        ])("does not rebuild a canceled $templateKey candidate filtered out of the batch ($eventType)", async ({
            templateKey, eventType, suppressGreeting,
        }) => {
            const { service, existing, ruleRepository, jobRepository, history, prisma } = await setupScheduledRule(templateKey);
            const rule = createRule({ id: existing.ruleId, eventType, templateKey, offsetType: MessageTriggerOffsetType.SAME_DAY });
            ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
            const source = await prisma.client.findFirst();
            prisma.client.findFirst.mockResolvedValue({ ...source, createdAt: null, phone: "010-9999-1111" });
            if (eventType === MessageTriggerEventType.CLIENT_CREATED) {
                // The recipe also requires an anchor. Supply one to exercise the sync-level createdAt filter itself.
                jest.spyOn(service as unknown as { buildClientJob: () => MessageTriggerJobEntity }, "buildClientJob")
                    .mockReturnValue(existing);
                existing.recipientPhone = "010-0000-0000";
                existing.status = "processing";
            }
            jobRepository.cancelPendingForRuleGeneration.mockImplementationOnce(async () => {
                history.set(existing.dedupeKey, canceledForClientChange(existing));
                return 1;
            });

            await service.syncClientRulesForClient(branchId, 1, false, suppressGreeting, tickOptions);

            expect(history.get(existing.dedupeKey)?.status).toBe("canceled");
            expect(jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        });
    });

    it("does not enqueue a new IMMEDIATE greeting on re-sync (includePast=false) but fires it on create (includePast=true)", async () => {
        const greetingRule = createRule({
            id: "rule-greeting-active",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });

        // Re-sync path (client update / due-date scheduler): no new greeting job is created.
        const reSync = createSyncService();
        reSync.ruleRepository.findActiveByEventTypes.mockResolvedValue([greetingRule]);
        await reSync.service.syncClientRulesForClient(branchId, 1, false);
        expect(reSync.jobRepository.upsertPending).not.toHaveBeenCalled();

        // Create path: greeting must fire exactly once.
        const create = createSyncService();
        create.ruleRepository.findActiveByEventTypes.mockResolvedValue([greetingRule]);
        await create.service.syncClientRulesForClient(branchId, 1, true);
        expect(create.jobRepository.upsertPending).toHaveBeenCalledTimes(1);
    });

    it("keeps the still-pending IMMEDIATE greeting alive on an includePast=false resync", async () => {
        const greetingRule = createRule({
            id: "rule-greeting-active",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        const pendingGreeting = createJob({
            id: "job-greeting-pending",
            ruleId: greetingRule.id,
        });
        const reSync = createSyncService();
        reSync.ruleRepository.findActiveByEventTypes.mockResolvedValue([greetingRule]);
        reSync.jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([pendingGreeting]);

        await reSync.service.syncClientRulesForClient(branchId, 1, false);

        expect(reSync.jobRepository.findPendingByRuleIdsAndClientId).toHaveBeenCalledWith(
            [greetingRule.id],
            1,
        );
        expect(pendingGreeting.status).toBe("pending");
        expect(pendingGreeting.canceledAt).toBeNull();
        expect(pendingGreeting.cancelReason).toBeNull();
        expect(reSync.jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(1);
    });

    it("supersedes an immediate needs_setup job after client data is fixed and sends the fresh payload", async () => {
        const rule = createRule({ id: "rule-greeting-active", eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE, templateKey: MessageTriggerTemplateKey.CLIENT_GREETING });
        const waiting = createJob({ ruleId: rule.id, status: "needs_setup", cancelReason: "필수 정보 누락 (name)",
            payload: { memberId: "1", recipientName: "", recipientPhone: "010-1234-5678", templateVariables: { name: "" } } });
        const sync = createSyncService({ name: "김수정" });
        sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
        sync.jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([waiting]);
        await sync.service.syncClientRulesForClient(branchId, 1, false);
        expect(sync.jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
            branchId, rule.id, rule.updatedAt, false, "Client data changed", { clientId: 1, needsSetup: "within_window" },
        );
        expect(waiting.status).toBe("pending");
        expect(waiting.payload.templateVariables["name"]).toBe("김수정");
        const dispatch = createDispatchService();
        waiting.scheduledFor = new Date();
        dispatch.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([waiting]);
        await dispatch.service.dispatchDueJobs();
        expect(dispatch.deliveryService.sendJob).toHaveBeenCalledTimes(1);
        expect(waiting.status).toBe("sent");
    });

    it("leaves an immediate needs_setup job alone on repeated unchanged client resync", async () => {
        const rule = createRule({ id: "rule-greeting-active", eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE, templateKey: MessageTriggerTemplateKey.CLIENT_GREETING });
        const job = createJob({ ruleId: rule.id });
        const sync = createSyncService();
        sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
        sync.jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([job]);
        await sync.service.syncClientRulesForClient(branchId, 1, false);
        job.markNeedsSetup("필수 정보 누락 (custom)");
        sync.jobRepository.upsertPendingForRuleGeneration.mockClear();
        for (let attempt = 0; attempt < 3; attempt += 1) await sync.service.syncClientRulesForClient(branchId, 1, false);
        expect(job.status).toBe("needs_setup");
        expect(sync.jobRepository.cancelPendingForRuleGeneration).not.toHaveBeenCalled();
        expect(sync.jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    it("leaves an expired immediate needs_setup job untouched even after client data is fixed", async () => {
        const rule = createRule({ eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE, templateKey: MessageTriggerTemplateKey.CLIENT_GREETING });
        const job = createJob({ ruleId: rule.id, status: "needs_setup", scheduledFor: new Date(Date.now() - 24 * 60 * 60 * 1000),
            payload: { memberId: "1", recipientName: "", recipientPhone: "010-1234-5678", templateVariables: { name: "" } } });
        const sync = createSyncService({ name: "김수정" });
        sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
        sync.jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([job]);
        await sync.service.syncClientRulesForClient(branchId, 1, false);
        expect(job.status).toBe("needs_setup");
        expect(job.payload.templateVariables["name"]).toBe("");
        expect(sync.jobRepository.cancelPendingForRuleGeneration).not.toHaveBeenCalled();
        expect(sync.jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    it.each([false, true])("preserves an aged non-immediate needs_setup on client fix (includePast=%s)", async (includePast) => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T01:00:00.000Z"));
        try {
            const rule = createRule({ eventType: MessageTriggerEventType.SERVICE_START, offsetType: MessageTriggerOffsetType.SAME_DAY,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO });
            const waiting = createJob({ ruleId: rule.id, status: "needs_setup", scheduledFor: new Date("2026-07-07T00:00:00.000Z") });
            const sync = createSyncService({ name: "김수정", startDate: new Date("2026-07-07T00:00:00.000Z") });
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
            sync.jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([waiting]);
            await sync.service.syncClientRulesForClient(branchId, 1, includePast);
            expect(waiting.status).toBe("needs_setup");
            expect(sync.jobRepository.update).not.toHaveBeenCalled();
            expect(sync.jobRepository.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
                branchId, rule.id, rule.updatedAt, false, "Client data changed", { clientId: 1, needsSetup: "within_window" },
            );
        } finally { jest.useRealTimers(); }
    });

    it("supersedes and revives a within-window non-immediate refusal with a sendable fresh payload", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T01:00:00.000Z"));
        try {
            const rule = createRule({ eventType: MessageTriggerEventType.SERVICE_START, offsetType: MessageTriggerOffsetType.SAME_DAY,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO });
            const waiting = createJob({ ruleId: rule.id, status: "needs_setup", scheduledFor: new Date("2026-07-09T00:00:00.000Z"),
                dedupeKey: buildMessageRecipeDedupeKey(rule.id, "client:1", new Date("2026-07-09T00:00:00.000Z"), rule.recipientType),
                payload: { memberId: "1", recipientName: "", recipientPhone: "010-1234-5678", templateVariables: { name: "" } } });
            const sync = createSyncService({ name: "김수정", startDate: new Date("2026-07-09T00:00:00.000Z") });
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
            sync.jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([waiting]);
            sync.jobRepository.upsertPendingForRuleGeneration.mockImplementation(async (rebuilt: MessageTriggerJobEntity) => {
                expect(waiting.status).toBe("canceled");
                expect(rebuilt.dedupeKey).toBe(waiting.dedupeKey);
                Object.assign(waiting, rebuilt, { id: waiting.id });
                return waiting;
            });
            await sync.service.syncClientRulesForClient(branchId, 1, false);
            expect(waiting.status).toBe("pending");
            expect(waiting.payload.templateVariables["name"]).toBe("김수정");
            const dispatch = createDispatchService();
            dispatch.jobRepository.consumeDispatchSlotsAndFindDueJobs.mockResolvedValue([waiting]);
            await dispatch.service.dispatchDueJobs();
            expect(dispatch.deliveryService.sendPreparedJob).toHaveBeenCalledTimes(1);
            expect(waiting.status).toBe("sent");
        } finally { jest.useRealTimers(); }
    });

    it("invalidates a claimed (processing) IMMEDIATE job with ONE status-predicated cancel under the token it read, never a read-then-update", async () => {
        const greetingRule = createRule({
            id: "rule-greeting-active",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        const claimed = createJob({ id: "job-greeting-claimed", ruleId: greetingRule.id });
        claimed.markProcessing("claim-token-1");
        const reSync = createSyncService();
        reSync.ruleRepository.findActiveByEventTypes.mockResolvedValue([greetingRule]);
        reSync.jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([claimed]);

        await reSync.service.syncClientRulesForClient(branchId, 1, false);

        expect(reSync.jobRepository.cancelProcessingClaim).toHaveBeenCalledWith(
            "job-greeting-claimed",
            "claim-token-1",
            "Client data changed",
        );
        // No id-only write of the stale in-memory copy, and no pending refresh of a claimed job.
        expect(reSync.jobRepository.update).not.toHaveBeenCalled();
        expect(reSync.jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        expect(claimed.status).toBe("processing");
    });

    it("refreshes the pending IMMEDIATE job's recipient phone and payload from the edited client", async () => {
        const greetingRule = createRule({
            id: "rule-greeting-active",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        const scheduledFor = new Date("2026-06-27T00:00:00.000Z");
        const pendingGreeting = createJob({
            id: "job-greeting-pending",
            ruleId: greetingRule.id,
            scheduledFor,
            recipientPhone: "010-0000-0000",
            payload: {
                memberId: "1",
                recipientName: "김산모",
                recipientPhone: "010-0000-0000",
                templateVariables: {
                    name: "김산모",
                    clientName: "김산모",
                    phone: "010-0000-0000",
                },
                catchUp: {
                    batchId: "client:1:batch",
                    sequence: 2,
                    intervalMinutes: 3,
                    originalScheduledFor: "2026-06-27T00:00:00.000Z",
                    predecessorDedupeKey: "dedupe-predecessor",
                },
            },
        });
        const reSync = createSyncService({
            name: "김수정",
            phone: "010-9999-0000",
        });
        reSync.ruleRepository.findActiveByEventTypes.mockResolvedValue([greetingRule]);
        reSync.jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([pendingGreeting]);

        await reSync.service.syncClientRulesForClient(branchId, 1, false);

        expect(reSync.jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
            pendingGreeting,
            greetingRule.updatedAt,
            false,
            false,
            expect.any(Object),
        );
        expect(pendingGreeting.recipientPhone).toBe("010-9999-0000");
        expect(pendingGreeting.payload).toMatchObject({
            clientId: 1,
            clientName: "김수정",
            memberId: "1",
            recipientName: "김수정",
            recipientPhone: "010-9999-0000",
            templateVariables: {
                name: "김수정",
                clientName: "김수정",
                phone: "010-9999-0000",
            },
            catchUp: {
                batchId: "client:1:batch",
                sequence: 2,
                intervalMinutes: 3,
                originalScheduledFor: "2026-06-27T00:00:00.000Z",
                predecessorDedupeKey: "dedupe-predecessor",
            },
        });
        expect(pendingGreeting.status).toBe("pending");
        expect(pendingGreeting.scheduledFor).toBe(scheduledFor);
        expect(pendingGreeting.dedupeKey).toBe("dedupe-job-greeting-pending");
        expect(pendingGreeting.attempts).toBe(0);
    });

    it("still cancels and rebuilds non-IMMEDIATE jobs on the same resync", async () => {
        // Pin the clock like sibling tests: resync/rebuild logic is relative to "now",
        // so without this the test is date-brittle (passed on the service-start day, failed after).
        jest.useFakeTimers().setSystemTime(new Date("2026-07-15T00:00:00.000Z"));
        try {
        const greetingRule = createRule({
            id: "rule-greeting-active",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        const serviceInfoRule = createRule({
            id: "rule-service-info-active",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.SAME_DAY,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        const pendingGreeting = createJob({
            id: "job-greeting-pending",
            ruleId: greetingRule.id,
        });
        const pendingServiceInfo = createJob({
            id: "job-service-info-pending",
            ruleId: serviceInfoRule.id,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        const reSync = createSyncService({
            startDate: new Date("2026-07-15T00:00:00.000Z"),
        });
        reSync.ruleRepository.findActiveByEventTypes.mockResolvedValue([
            greetingRule,
            serviceInfoRule,
        ]);
        reSync.jobRepository.findPendingByRuleIdsAndClientId.mockImplementation(
            async (ruleIds: string[]) => {
                if (ruleIds.includes(serviceInfoRule.id)) return [pendingServiceInfo];
                if (ruleIds.includes(greetingRule.id)) return [pendingGreeting];
                return [];
            },
        );

            await reSync.service.syncClientRulesForClient(branchId, 1, false);

        expect(reSync.jobRepository.findPendingByRuleIdsAndClientId).toHaveBeenNthCalledWith(
            1,
            [serviceInfoRule.id],
            1,
        );
        expect(reSync.jobRepository.findPendingByRuleIdsAndClientId).toHaveBeenNthCalledWith(
            2,
            [greetingRule.id],
            1,
        );
        expect(pendingServiceInfo.status).toBe("canceled");
        expect(pendingServiceInfo.cancelReason).toBe("Client data changed");
        expect(pendingGreeting.status).toBe("pending");
        expect(reSync.jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(2);
        expect(reSync.jobRepository.upsertPendingForRuleGeneration.mock.calls[1][0]).toMatchObject({
            ruleId: serviceInfoRule.id,
            status: "pending",
            clientId: 1,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        } finally {
            jest.useRealTimers();
        }
    });

    it.each([
        [MessageTriggerOffsetType.SAME_DAY, 0, "00:00", "2026-07-14T15:00:00.000Z"],
        [MessageTriggerOffsetType.BEFORE_DAYS, 1, "10:37", "2026-07-14T01:37:00.000Z"],
        [MessageTriggerOffsetType.AFTER_DAYS, 2, "23:59", "2026-07-17T14:59:00.000Z"],
    ])("schedules %s at configured KST time %s %s", async (offsetType, offsetDays, sendTime, expected) => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T00:00:00.000Z"));
        try {
            const rule = createRule({
                id: "rule-configured-time",
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType, offsetDays,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            });
            Object.assign(rule, { sendTime });
            const sync = createSyncService({ startDate: new Date("2026-07-14T16:30:00.000Z") });
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([rule]);
            await sync.service.syncClientRulesForClient(branchId, 1, false);
            const job = sync.jobRepository.upsertPending.mock.calls[0][0];
            expect(job.scheduledFor.toISOString()).toBe(expected);
            expect(job.dedupeKey).toContain(expected);
        } finally {
            jest.useRealTimers();
        }
    });

    it("schedules offset jobs at 09:00 KST regardless of process timezone", async () => {
        const originalTimeZone = process.env["TZ"];
        process.env["TZ"] = "UTC";
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T00:00:00.000Z"));
        try {
            const serviceInfoRule = createRule({
                id: "rule-service-info-active",
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
                offsetDays: 1,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            });
            const reSync = createSyncService({
                startDate: new Date("2026-07-14T16:30:00.000Z"),
            });
            reSync.ruleRepository.findActiveByEventTypes.mockResolvedValue([serviceInfoRule]);

            await reSync.service.syncClientRulesForClient(branchId, 1, false);

            expect(reSync.jobRepository.upsertPending).toHaveBeenCalledTimes(1);
            const expectedDate = "2026-07-14";
            const expectedHour = String(SEND_HOUR_KST).padStart(2, "0");
            const expectedScheduledFor = new Date(`${expectedDate}T${expectedHour}:00:00+09:00`);
            const persistedJob = reSync.jobRepository.upsertPending.mock.calls[0][0];
            expect(persistedJob.scheduledFor).toEqual(expectedScheduledFor);
            expect(persistedJob.dedupeKey).toContain(expectedScheduledFor.toISOString());
        } finally {
            if (originalTimeZone === undefined) {
                delete process.env["TZ"];
            } else {
                process.env["TZ"] = originalTimeZone;
            }
            jest.useRealTimers();
        }
    });

    it("includePast=false resync does not materialize occurrences older than the grace window", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T12:00:00.000Z"));
        try {
            const serviceInfoRule = createRule({
                id: "rule-service-info-active",
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.SAME_DAY,
                offsetDays: 0,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            });
            const reSync = createSyncService({
                startDate: new Date("2026-07-07T00:00:00.000Z"),
            });
            reSync.ruleRepository.findActiveByEventTypes.mockResolvedValue([serviceInfoRule]);

            await reSync.service.syncClientRulesForClient(branchId, 1, false);

            expect(reSync.jobRepository.upsertPending).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it("includePast=false resync still materializes an occurrence due within the grace window", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T01:00:00.000Z"));
        try {
            const serviceInfoRule = createRule({
                id: "rule-service-info-active",
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.SAME_DAY,
                offsetDays: 0,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            });
            const reSync = createSyncService({
                startDate: new Date("2026-07-09T00:00:00.000Z"),
            });
            reSync.ruleRepository.findActiveByEventTypes.mockResolvedValue([serviceInfoRule]);

            await reSync.service.syncClientRulesForClient(branchId, 1, false);

            expect(reSync.jobRepository.upsertPending).toHaveBeenCalledTimes(1);
            const persistedJob = reSync.jobRepository.upsertPending.mock.calls[0][0];
            expect(persistedJob.scheduledFor).toEqual(new Date("2026-07-09T09:00:00+09:00"));
        } finally {
            jest.useRealTimers();
        }
    });

    it("includePast=true catches up a pre-start notice when registration is late but service has not started", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T12:00:00.000Z"));
        try {
            const serviceInfoRule = createRule({
                id: "rule-service-info-active",
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
                offsetDays: 7,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            });
            const create = createSyncService({
                startDate: new Date("2026-07-14T00:00:00.000Z"),
                createdAt: new Date("2026-07-09T00:00:00.000Z"),
            });
            create.ruleRepository.findActiveByEventTypes.mockResolvedValue([serviceInfoRule]);

            await create.service.syncClientRulesForClient(branchId, 1, true);

            expect(create.jobRepository.upsertPending).toHaveBeenCalledTimes(1);
            const persistedJob = create.jobRepository.upsertPending.mock.calls[0][0];
            expect(persistedJob.scheduledFor).toEqual(new Date("2026-07-09T12:00:00.000Z"));
            expect(persistedJob.dedupeKey).toContain("2026-07-09T12:00:00.000Z");
        } finally {
            jest.useRealTimers();
        }
    });

    it("includePast=true skips pre-start notices once the service start date has arrived", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T12:00:00.000Z"));
        try {
            const serviceInfoRule = createRule({
                id: "rule-service-info-active",
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
                offsetDays: 7,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            });
            const create = createSyncService({
                startDate: new Date("2026-07-09T00:00:00.000Z"),
                createdAt: new Date("2026-07-09T01:00:00.000Z"),
            });
            create.ruleRepository.findActiveByEventTypes.mockResolvedValue([serviceInfoRule]);

            await create.service.syncClientRulesForClient(branchId, 1, true);

            expect(create.jobRepository.upsertPending).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it("TIME-3 resolves saved canonical order and interval3 into literal 21:00, 21:03 and 21:06 new catchups", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-11-03T12:00:00.000Z"));
        try {
            const rules = ["time3-first", "time3-second", "time3-third"].map(id => createRule({ id }));
            const read = jest.fn().mockResolvedValue(JSON.stringify({
                ...defaultMessageAutomationPolicy(), pastSendIntervalMinutes: 3,
                pastRuleOrder: ["time3-third", "time3-first", "time3-second"],
            }));
            const realSettings = new SystemSettingService({ execute: read } as never, {} as never);
            const sync = createSyncService({ createdAt: new Date("2026-11-02T00:00:00.000Z") });
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue(rules);
            sync.systemSettingService.getMessageAutomationPastTriggerConfig.mockImplementation(id => realSettings.getMessageAutomationPastTriggerConfig(id));
            await sync.service.syncClientRulesForClient(branchId, 1, true);
            const jobs = sync.jobRepository.upsertPending.mock.calls.map(([job]) => job);
            expect(jobs.map(job => job.ruleId)).toEqual(["time3-third", "time3-first", "time3-second"]);
            expect(jobs.map(job => job.scheduledFor.toISOString())).toEqual([
                "2026-11-03T12:00:00.000Z", "2026-11-03T12:03:00.000Z", "2026-11-03T12:06:00.000Z",
            ]);
            expect(jobs.map(job => job.dedupeKey)).toEqual([
                "time3-third:client:1:CLIENT:2026-11-03T12:00:00.000Z",
                "time3-first:client:1:CLIENT:2026-11-03T12:03:00.000Z",
                "time3-second:client:1:CLIENT:2026-11-03T12:06:00.000Z",
            ]);
            expect(jobs.map(job => job.payload.catchUp?.sequence)).toEqual([1, 2, 3]);
            expect(jobs.map(job => job.payload.catchUp?.intervalMinutes)).toEqual([3, 3, 3]);
        } finally { jest.useRealTimers(); }
    });

    it("includePast=true applies saved retroactive order and interval to due client jobs", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T12:00:00.000Z"));
        try {
            const firstRule = createRule({
                id: "rule-first",
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
                offsetDays: 7,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
                createdAt: new Date("2026-06-02T00:00:00.000Z"),
            });
            const secondRule = createRule({
                id: "rule-second",
                eventType: MessageTriggerEventType.CLIENT_CREATED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE,
                offsetDays: 0,
                templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
                createdAt: new Date("2026-06-01T00:00:00.000Z"),
            });
            const create = createSyncService({
                startDate: new Date("2026-07-14T00:00:00.000Z"),
                createdAt: new Date("2026-07-09T00:00:00.000Z"),
            });
            create.systemSettingService.getMessageAutomationPastTriggerConfig.mockResolvedValue({
                sendIntervalMinutes: 3,
                ruleOrder: [secondRule.id, firstRule.id],
            });
            create.ruleRepository.findActiveByEventTypes.mockResolvedValue([firstRule, secondRule]);

            await create.service.syncClientRulesForClient(branchId, 1, true);

            expect(create.jobRepository.upsertPending).toHaveBeenCalledTimes(2);
            const firstPersistedJob = create.jobRepository.upsertPending.mock.calls[0][0];
            const secondPersistedJob = create.jobRepository.upsertPending.mock.calls[1][0];
            expect(firstPersistedJob.ruleId).toBe(secondRule.id);
            expect(firstPersistedJob.scheduledFor).toEqual(new Date("2026-07-09T12:00:00.000Z"));
            expect(secondPersistedJob.ruleId).toBe(firstRule.id);
            expect(secondPersistedJob.scheduledFor).toEqual(new Date("2026-07-09T12:03:00.000Z"));
            expect(firstPersistedJob.payload.catchUp).toMatchObject({
                sequence: 1,
                intervalMinutes: 3,
                predecessorDedupeKey: null,
            });
            expect(secondPersistedJob.payload.catchUp).toMatchObject({
                batchId: firstPersistedJob.payload.catchUp.batchId,
                sequence: 2,
                intervalMinutes: 3,
                predecessorDedupeKey: firstPersistedJob.dedupeKey,
            });
        } finally {
            jest.useRealTimers();
        }
    });

    it("replays a client intent with stable keys without canceling an existing pending job", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T12:00:00.000Z"));
        try {
            const stableBatchAt = new Date("2026-07-09T11:58:00.000Z");
            const greetingRule = createRule({
                id: "rule-greeting-intent",
                eventType: MessageTriggerEventType.CLIENT_CREATED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE,
                offsetDays: 0,
                templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
            });
            const serviceInfoRule = createRule({
                id: "rule-service-info-intent",
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
                offsetDays: 7,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            });
            const existingServiceInfo = createJob({
                id: "job-service-info-existing",
                ruleId: serviceInfoRule.id,
                clientId: 1,
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            });
            const sync = createSyncService({
                startDate: new Date("2026-07-14T00:00:00.000Z"),
                createdAt: new Date("2026-07-09T00:00:00.000Z"),
            });
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([
                greetingRule,
                serviceInfoRule,
            ]);
            sync.jobRepository.findPendingByRuleIdsAndClientId.mockResolvedValue([
                existingServiceInfo,
            ]);

            await sync.service.syncClientRulesForClient(
                branchId,
                1,
                true,
                false,
                { stableBatchAt, preserveExisting: true },
            );
            await sync.service.syncClientRulesForClient(
                branchId,
                1,
                true,
                false,
                { stableBatchAt, preserveExisting: true },
            );

            expect(sync.jobRepository.cancelPendingForRuleGeneration).not.toHaveBeenCalled();
            expect(sync.jobRepository.findPendingByRuleIdsAndClientId).not.toHaveBeenCalled();
            expect(existingServiceInfo.status).toBe("pending");
            expect(sync.jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(4);

            const firstAttempt = sync.jobRepository.upsertPendingForRuleGeneration.mock.calls
                .slice(0, 2)
                .map(([job, , , preserveExisting]) => ({
                    dedupeKey: job.dedupeKey,
                    scheduledFor: job.scheduledFor,
                    preserveExisting,
                }));
            const secondAttempt = sync.jobRepository.upsertPendingForRuleGeneration.mock.calls
                .slice(2, 4)
                .map(([job, , , preserveExisting]) => ({
                    dedupeKey: job.dedupeKey,
                    scheduledFor: job.scheduledFor,
                    preserveExisting,
                }));
            expect(secondAttempt).toEqual(firstAttempt);
            expect(firstAttempt.every(({ preserveExisting }) => preserveExisting === true)).toBe(true);
        } finally {
            jest.useRealTimers();
        }
    });

    it("replays an employee-assignment intent without canceling its stable job", async () => {
        const employeeRule = createRule({
            id: "rule-employee-intent",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const existingAssignment = createJob({
            id: "job-employee-existing",
            ruleId: employeeRule.id,
            employeeScheduleId: 77,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const sync = createEmployeeSyncService();
        sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([employeeRule]);
        sync.jobRepository.findPendingByRuleIdsAndEmployeeScheduleId.mockResolvedValue([
            existingAssignment,
        ]);

        await sync.service.syncEmployeeAssignmentRulesForSchedule(
            branchId,
            77,
            true,
            { preserveExisting: true },
        );

        expect(sync.jobRepository.cancelPendingForRuleGeneration).not.toHaveBeenCalled();
        expect(sync.jobRepository.findPendingByRuleIdsAndEmployeeScheduleId).not.toHaveBeenCalled();
        expect(existingAssignment.status).toBe("pending");
        expect(sync.jobRepository.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
            expect.objectContaining({
                dedupeKey: "rule-employee-intent:schedule:77:employee:30:PRIMARY_EMPLOYEE",
            }),
            employeeRule.updatedAt,
            false,
            true,
            expect.any(Object),
        );
    });

    it("cancels the old pending assignment job before rebuilding the current schedule generation", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-08-01T00:00:00.000Z"));
        try {
            const employeeRule = createRule({
                id: "rule-employee-update",
                eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            });
            const pendingOldGeneration = createJob({
                id: "job-employee-old-generation",
                ruleId: employeeRule.id,
                employeeScheduleId: 77,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            });
            const sync = createEmployeeSyncService({
                startDate: new Date("2026-08-04T00:00:00.000Z"),
            });
            sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([employeeRule]);
            sync.jobRepository.findPendingByRuleIdsAndEmployeeScheduleId.mockResolvedValue([
                pendingOldGeneration,
            ]);

            await sync.service.syncEmployeeAssignmentRulesForSchedule(branchId, 77, true);

            expect(pendingOldGeneration.status).toBe("canceled");
            expect(pendingOldGeneration.cancelReason).toBe("Employee assignment changed");
            expect(sync.jobRepository.upsertPending).toHaveBeenCalledTimes(1);
            const rebuilt = sync.jobRepository.upsertPending.mock.calls[0]?.[0] as MessageTriggerJobEntity;
            expect(rebuilt).toMatchObject({
                employeeScheduleId: 77,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                scheduledFor: new Date("2026-08-01T00:00:00.000Z"),
                payload: {
                    employeeId: 30,
                    templateVariables: { serviceStartDate: "2026-08-04" },
                },
            });
            const cancellationCall = sync.jobRepository.cancelPendingForRuleGeneration.mock.invocationCallOrder[0];
            const rebuildCall = sync.jobRepository.upsertPending.mock.invocationCallOrder[0];
            expect(cancellationCall).toBeDefined();
            expect(rebuildCall).toBeDefined();
            expect(cancellationCall!).toBeLessThan(rebuildCall!);
        } finally {
            jest.useRealTimers();
        }
    });

    it("cancels but does not rebuild assignment jobs for a replaced schedule", async () => {
        const employeeRule = createRule({
            id: "rule-employee-replaced",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const pendingAssignment = createJob({
            id: "job-employee-replaced",
            status: "needs_setup",
            ruleId: employeeRule.id,
            employeeScheduleId: 77,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const sync = createEmployeeSyncService({ replaced: true });
        sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([employeeRule]);
        sync.jobRepository.findPendingByRuleIdsAndEmployeeScheduleId.mockResolvedValue([
            pendingAssignment,
        ]);

        await sync.service.syncEmployeeAssignmentRulesForSchedule(branchId, 77, true);

        expect(pendingAssignment.status).toBe("canceled");
        expect(pendingAssignment.cancelReason).toBe("Employee assignment changed");
        expect(sync.jobRepository.upsertPending).not.toHaveBeenCalled();
        expect(sync.jobRepository.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    it("does not cancel or rebuild assignment jobs while sender approval is absent", async () => {
        const sync = createEmployeeSyncService();
        sync.messageSenderApprovalService.isApproved.mockResolvedValue(false);

        await sync.service.syncEmployeeAssignmentRulesForSchedule(branchId, 77, true);

        expect(sync.prisma.employee_schedule.findFirst).not.toHaveBeenCalled();
        expect(sync.jobRepository.cancelPendingForRuleGeneration).not.toHaveBeenCalled();
        expect(sync.jobRepository.upsertPending).not.toHaveBeenCalled();
    });

    it("re-approving a schedule change for the same employee does not create a second assignment job", async () => {
        const employeeRule = createRule({
            id: "rule-employee-assigned",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const sentOldFormatJob = createJob({
            id: "job-sent-old-format",
            ruleId: employeeRule.id,
            status: "sent",
            employeeScheduleId: 77,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            recipientPhone: "010-1111-2222",
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            dedupeKey: "rule-employee-assigned:schedule:77:PRIMARY_EMPLOYEE:2026-07-09T00:00:00.000Z",
            payload: {
                memberId: "employee:30",
                recipientName: "홍제공",
                recipientPhone: "010-1111-2222",
                templateVariables: {},
            },
        });
        const sync = createEmployeeSyncService();
        sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([employeeRule]);
        sync.jobRepository.findSentByRuleIdAndEmployeeScheduleId.mockResolvedValue([sentOldFormatJob]);

        await sync.service.syncEmployeeAssignmentRulesForSchedule(branchId, 77, true);

        expect(sync.jobRepository.findSentByRuleIdAndEmployeeScheduleId).toHaveBeenCalledWith(
            employeeRule.id,
            77,
        );
        expect(sync.jobRepository.upsertPending).not.toHaveBeenCalled();
    });

    it("re-assignment to a new employee creates a new assignment job", async () => {
        const employeeRule = createRule({
            id: "rule-employee-assigned",
            eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        });
        const sentOldEmployeeJob = createJob({
            id: "job-sent-old-employee",
            ruleId: employeeRule.id,
            status: "sent",
            employeeScheduleId: 77,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            recipientPhone: "010-1111-2222",
            templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            dedupeKey: "rule-employee-assigned:schedule:77:PRIMARY_EMPLOYEE:2026-07-09T00:00:00.000Z",
            payload: {
                memberId: "employee:30",
                recipientName: "홍제공",
                recipientPhone: "010-1111-2222",
                templateVariables: {},
            },
        });
        const sync = createEmployeeSyncService({
            primaryEmployeeId: 31,
            primaryEmployee: { id: 31, name: "박신규", phone: "010-2222-3333", deletedAt: null },
        });
        sync.ruleRepository.findActiveByEventTypes.mockResolvedValue([employeeRule]);
        sync.jobRepository.findSentByRuleIdAndEmployeeScheduleId.mockResolvedValue([sentOldEmployeeJob]);

        await sync.service.syncEmployeeAssignmentRulesForSchedule(branchId, 77, true);

        expect(sync.jobRepository.upsertPending).toHaveBeenCalledTimes(1);
        const persistedJob = sync.jobRepository.upsertPending.mock.calls[0][0];
        expect(persistedJob.dedupeKey).toBe(
            "rule-employee-assigned:schedule:77:employee:31:PRIMARY_EMPLOYEE",
        );
        expect(persistedJob.payload.employeeId).toBe(31);
        expect(persistedJob.recipientPhone).toBe("010-2222-3333");
    });

    it("assignment dedupe key is deterministic for the same rule/schedule/employee/recipient", () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-09T00:00:00.000Z"));
        try {
            const { internals } = createService();
            const employeeRule = createRule({
                id: "rule-employee-assigned",
                eventType: MessageTriggerEventType.EMPLOYEE_ASSIGNED,
                offsetType: MessageTriggerOffsetType.IMMEDIATE,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            });
            const schedule = createEmployeeSchedule();

            const firstJob = internals.buildEmployeeAssignmentJob(employeeRule, schedule);
            jest.setSystemTime(new Date("2026-07-09T00:05:00.000Z"));
            const secondJob = internals.buildEmployeeAssignmentJob(employeeRule, schedule);

            expect(firstJob?.dedupeKey).toBe(secondJob?.dedupeKey);
            expect(firstJob?.dedupeKey).toBe(
                "rule-employee-assigned:schedule:77:employee:30:PRIMARY_EMPLOYEE",
            );
        } finally {
            jest.useRealTimers();
        }
    });

    it("does not re-create the CLIENT_GREETING default when a non-default (AFTER_DAYS) greeting rule already exists", async () => {
        const { service, ruleRepository, internals } = createService();

        const existingServiceInfo = createRule({
            id: "rule-existing-service-info",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        // Admin-created greeting rule with a NON-default offset (AFTER_DAYS, not IMMEDIATE).
        const existingGreetingAfterDays = createRule({
            id: "rule-greeting-after-days",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.AFTER_DAYS,
            offsetDays: 3,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        ruleRepository.findAll.mockResolvedValue([existingServiceInfo, existingGreetingAfterDays]);

        await service.listRules(branchId);

        // The IMMEDIATE greeting default must NOT be auto-created — that would yield two
        // active greeting rules and double-greet every new client.
        expect(ruleRepository.create).not.toHaveBeenCalled();
        expect(internals.rebuildJobsForRule).not.toHaveBeenCalled();
    });

    it("does not re-create the SERVICE_INFO default after the default rule was edited", async () => {
        const { service, ruleRepository, internals } = createService();

        const editedServiceInfo = createRule({
            id: "rule-service-info-edited",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 3,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        const existingGreeting = createRule({
            id: "rule-existing-greeting",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        ruleRepository.findAll.mockResolvedValue([editedServiceInfo, existingGreeting]);

        const rules = await service.listRules(branchId);

        expect(ruleRepository.create).not.toHaveBeenCalled();
        expect(internals.rebuildJobsForRule).not.toHaveBeenCalled();
        expect(rules).toEqual([editedServiceInfo, existingGreeting]);
    });

    it("provisioning race: P2002 on create resolves to the existing default instead of throwing", async () => {
        const { service, ruleRepository, internals } = createService();
        const existingServiceInfo = createRule({
            id: "rule-service-info-winner",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        const existingGreeting = createRule({
            id: "rule-existing-greeting",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        const p2002 = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
            code: "P2002",
            clientVersion: "test",
        });
        ruleRepository.findAll
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([existingServiceInfo, existingGreeting]);
        ruleRepository.create.mockRejectedValueOnce(p2002);

        await expect(service.listRules(branchId)).resolves.toEqual([
            existingServiceInfo,
            existingGreeting,
        ]);
        expect(ruleRepository.create).toHaveBeenCalledTimes(1);
        expect(ruleRepository.findAll).toHaveBeenCalledTimes(2);
        expect(internals.rebuildJobsForRule).not.toHaveBeenCalled();
    });

    it("provisioned defaults are created with isDefault true", async () => {
        const { service, ruleRepository } = createService();
        const createdServiceInfo = createRule({
            id: "rule-service-info-new",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        const createdGreeting = createRule({
            id: "rule-greeting-new",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        ruleRepository.findAll.mockResolvedValue([]);
        ruleRepository.create
            .mockResolvedValueOnce(createdServiceInfo)
            .mockResolvedValueOnce(createdGreeting);

        await service.listRules(branchId);

        expect(ruleRepository.create).toHaveBeenNthCalledWith(
            1,
            branchId,
            expect.objectContaining({
                templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
                isDefault: true,
            }),
            expect.any(Object),
        );
        expect(ruleRepository.create).toHaveBeenNthCalledWith(
            2,
            branchId,
            expect.objectContaining({
                templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
                isDefault: true,
            }),
            expect.any(Object),
        );
    });

    it("ensureDefaultRulesForBranch creates missing default rules (same logic as listRules)", async () => {
        const { service, internals, ruleRepository } = createService();
        const createdGreeting = createRule({
            id: "rule-greeting-new",
            name: "신규 고객 인사 메시지",
            eventType: MessageTriggerEventType.CLIENT_CREATED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
            offsetDays: 0,
            templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
        });
        const createdServiceInfo = createRule({
            id: "rule-service-info-new",
            name: "서비스 시작 7일 전 서비스 안내",
            eventType: MessageTriggerEventType.SERVICE_START,
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS,
            offsetDays: 7,
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        });
        // No rules exist yet — both defaults must be created
        ruleRepository.findAll.mockResolvedValue([]);
        ruleRepository.create
            .mockResolvedValueOnce(createdServiceInfo)
            .mockResolvedValueOnce(createdGreeting);

        await service.ensureDefaultRulesForBranch(branchId);

        expect(ruleRepository.findAll).toHaveBeenCalledWith(branchId);
        expect(ruleRepository.create).toHaveBeenCalledTimes(2);
        expect(internals.rebuildJobsForRule).toHaveBeenCalledTimes(2);
    });

    describe("listHistoryPage", () => {
        it("fills a page boundary from terminal jobs after the log source", async () => {
            const { service, ruleRepository, messageLogRepository, jobRepository } = createService();
            ruleRepository.findAll.mockResolvedValue([]);
            messageLogRepository.findHistoryPageByBranch.mockResolvedValue([
                createLog({ id: 40 }),
            ]);
            jobRepository.findHistoryPageByBranch.mockResolvedValue([
                createJob({ id: "00000000-0000-4000-8000-0000000000f0", status: "failed" }),
                createJob({ id: "00000000-0000-4000-8000-0000000000a0", status: "canceled" }),
            ]);

            const result = await service.listHistoryPage(branchId, 2);

            expect(result.items.map((item) => item.id)).toEqual([
                40,
                "job:00000000-0000-4000-8000-0000000000f0",
            ]);
            expect(result.page.hasMore).toBe(true);
            expect(messageLogRepository.findHistoryPageByBranch).toHaveBeenCalledWith(
                branchId,
                expect.objectContaining({ after: null, limit: 3 }),
            );
            expect(jobRepository.findHistoryPageByBranch).toHaveBeenCalledWith(
                branchId,
                expect.objectContaining({ after: null, limit: 2 }),
            );
        });

        it.each(["pending", "processing", "sent"])(
            "keeps current-state pagination usable when a terminal row becomes %s midwalk",
            async (nextStatus) => {
                const { service, prisma, ruleRepository } = createService();
                ruleRepository.findAll.mockResolvedValue([]);
                const firstJob = createJob({
                    id: "00000000-0000-4000-8000-0000000000f0",
                    status: "failed",
                    createdAt: new Date("2024-01-01T00:00:00.000Z"),
                });
                const lookaheadJob = createJob({
                    id: "00000000-0000-4000-8000-0000000000a0",
                    status: "failed",
                    createdAt: new Date("2024-01-02T00:00:00.000Z"),
                });
                const mutableUpdate = new Date(Date.now() + 60_000);
                firstJob.updatedAt = mutableUpdate;
                lookaheadJob.updatedAt = mutableUpdate;
                const rows = [firstJob, lookaheadJob];
                type HistoryJobQuery = {
                    where: {
                        branchId?: string;
                        status?: { in?: string[] };
                        createdAt?: { lte?: Date };
                        updatedAt?: { lte?: Date };
                        OR?: unknown[];
                        AND?: Array<{ id?: { lt?: string } }>;
                    };
                    take?: number;
                };
                prisma.message_trigger_job.findMany.mockImplementation(async (query: HistoryJobQuery) => {
                    const cutoff = query.where.createdAt?.lte;
                    const afterId = query.where.AND?.[0]?.id?.lt;
                    const candidates = rows.filter((row) => {
                        if (row.branchId !== query.where.branchId) return false;
                        if (afterId !== undefined && row.id >= afterId) return false;
                        if (cutoff !== undefined && row.createdAt > cutoff) return false;
                        if (query.where.status?.in && !query.where.status.in.includes(row.status)) return false;
                        if (query.where.OR) {
                            return row.status === "failed"
                                ? row.updatedAt <= cutoff!
                                : row.status === "canceled"
                                    && row.canceledAt !== null
                                    && row.canceledAt <= cutoff!;
                        }
                        return true;
                    });
                    return candidates
                        .sort((left, right) => right.id.localeCompare(left.id))
                        .slice(0, query.take ?? candidates.length);
                });

                const serviceInternals = service as unknown as {
                    messageLogRepository: unknown;
                    jobRepository: unknown;
                };
                serviceInternals.messageLogRepository = new SbMessageLogRepository(prisma as never);
                serviceInternals.jobRepository = new SbMessageTriggerJobRepository(prisma as never);

                const firstPage = await service.listHistoryPage(branchId, 1);
                expect(firstPage.items.map((item) => item.id)).toEqual([
                    "job:00000000-0000-4000-8000-0000000000f0",
                ]);
                expect(firstPage.page.hasMore).toBe(true);

                lookaheadJob.status = nextStatus as MessageTriggerJobStatus;
                const continuation = await service.listHistoryPage(
                    branchId,
                    1,
                    firstPage.page.nextCursor ?? undefined,
                );
                expect(continuation.items).toEqual([]);
                expect(continuation.page.hasMore).toBe(false);
            },
        );

        it("includes a pending row that becomes failed below the cursor and defers one above it to a fresh poll", async () => {
            const { service, prisma, ruleRepository } = createService();
            ruleRepository.findAll.mockResolvedValue([]);
            const rows = [
                createJob({
                    id: "00000000-0000-4000-8000-0000000000f0",
                    status: "failed",
                    createdAt: new Date("2024-01-01T00:00:00.000Z"),
                }),
                createJob({
                    id: "00000000-0000-4000-8000-0000000000e0",
                    status: "failed",
                    createdAt: new Date("2024-01-02T00:00:00.000Z"),
                }),
                createJob({
                    id: "00000000-0000-4000-8000-0000000000a0",
                    status: "pending",
                    createdAt: new Date("2024-01-03T00:00:00.000Z"),
                }),
                createJob({
                    id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
                    status: "pending",
                    createdAt: new Date("2024-01-04T00:00:00.000Z"),
                }),
            ];
            type HistoryJobQuery = {
                where: {
                    branchId?: string;
                    status?: { in?: string[] };
                    createdAt?: { lte?: Date };
                    AND?: Array<{ id?: { lt?: string } }>;
                };
                take?: number;
            };
            prisma.message_trigger_job.findMany.mockImplementation(async (query: HistoryJobQuery) => {
                const cutoff = query.where.createdAt?.lte;
                const afterId = query.where.AND?.[0]?.id?.lt;
                return rows
                    .filter((row) => row.branchId === query.where.branchId)
                    .filter((row) => query.where.status?.in?.includes(row.status) ?? false)
                    .filter((row) => cutoff === undefined || row.createdAt <= cutoff)
                    .filter((row) => afterId === undefined || row.id < afterId)
                    .sort((left, right) => right.id.localeCompare(left.id))
                    .slice(0, query.take ?? rows.length);
            });

            const serviceInternals = service as unknown as {
                messageLogRepository: unknown;
                jobRepository: unknown;
            };
            serviceInternals.messageLogRepository = new SbMessageLogRepository(prisma as never);
            serviceInternals.jobRepository = new SbMessageTriggerJobRepository(prisma as never);

            const firstPage = await service.listHistoryPage(branchId, 1);
            expect(firstPage.items.map((item) => item.id)).toEqual([
                "job:00000000-0000-4000-8000-0000000000f0",
            ]);
            expect(firstPage.page.hasMore).toBe(true);

            const snapshotAt = new Date(firstPage.page.snapshotAt);
            rows[2]!.status = "failed";
            rows[2]!.updatedAt = new Date(snapshotAt.getTime() + 1_000);
            rows[3]!.status = "failed";
            rows[3]!.updatedAt = new Date(snapshotAt.getTime() + 1_000);

            const continuation = await service.listHistoryPage(
                branchId,
                2,
                firstPage.page.nextCursor ?? undefined,
            );
            expect(continuation.items.map((item) => item.id)).toEqual([
                "job:00000000-0000-4000-8000-0000000000e0",
                "job:00000000-0000-4000-8000-0000000000a0",
            ]);
            expect(continuation.items.some((item) => item.id === "job:ffffffff-ffff-4fff-8fff-ffffffffffff")).toBe(false);

            const freshPage = await service.listHistoryPage(branchId, 2);
            expect(freshPage.items.map((item) => item.id)).toEqual([
                "job:ffffffff-ffff-4fff-8fff-ffffffffffff",
                "job:00000000-0000-4000-8000-0000000000f0",
            ]);
        });

        it("walks more than 200 static records while an ordinary pending job becomes processing and sent", async () => {
            const { service, prisma, ruleRepository } = createService();
            ruleRepository.findAll.mockResolvedValue([]);
            const logRows = Array.from({ length: 205 }, (_, index) => {
                const id = 205 - index;
                return createLog({
                    id,
                    createdAt: new Date(1_704_067_200_000 + index * 60_000),
                    updatedAt: new Date(1_704_067_200_000 + index * 60_000),
                });
            });
            const terminalRows = [
                createJob({ id: "00000000-0000-4000-8000-0000000000f0", status: "failed" }),
                createJob({ id: "00000000-0000-4000-8000-0000000000e0", status: "canceled" }),
                createJob({ id: "00000000-0000-4000-8000-0000000000d0", status: "failed" }),
            ];
            const ordinaryJob = createJob({
                id: "00000000-0000-4000-8000-0000000000b0",
                status: "pending",
            });
            const jobRows = [...terminalRows, ordinaryJob];
            type LogHistoryQuery = {
                where?: { AND?: Array<{ id?: { lt?: number } }> };
                take?: number;
            };
            type JobHistoryQuery = {
                where: {
                    branchId?: string;
                    status?: { in?: string[] };
                    createdAt?: { lte?: Date };
                    updatedAt?: { gte?: Date; lte?: Date };
                    AND?: Array<{ id?: { lt?: string } }>;
                };
                take?: number;
            };
            prisma.message_log.findMany.mockImplementation(async (query: LogHistoryQuery) => {
                const afterId = query.where?.AND?.[0]?.id?.lt;
                return logRows
                    .filter((row) => afterId === undefined || row.id < afterId)
                    .slice(0, query.take ?? logRows.length);
            });
            prisma.message_trigger_job.findMany.mockImplementation(async (query: JobHistoryQuery) => {
                const afterId = query.where.AND?.[0]?.id?.lt;
                const cutoff = query.where.createdAt?.lte;
                return jobRows
                    .filter((row) => row.branchId === query.where.branchId)
                    .filter((row) => query.where.status?.in === undefined || query.where.status.in.includes(row.status))
                    .filter((row) => cutoff === undefined || row.createdAt <= cutoff)
                    .filter((row) => query.where.updatedAt?.gte === undefined || row.updatedAt >= query.where.updatedAt.gte)
                    .filter((row) => query.where.updatedAt?.lte === undefined || row.updatedAt <= query.where.updatedAt.lte)
                    .filter((row) => afterId === undefined || row.id < afterId)
                    .sort((left, right) => right.id.localeCompare(left.id))
                    .slice(0, query.take ?? terminalRows.length);
            });

            const serviceInternals = service as unknown as {
                messageLogRepository: unknown;
                jobRepository: unknown;
            };
            serviceInternals.messageLogRepository = new SbMessageLogRepository(prisma as never);
            serviceInternals.jobRepository = new SbMessageTriggerJobRepository(prisma as never);

            const ids: Array<number | string> = [];
            let cursor: string | undefined;
            let firstSnapshotAt: Date | undefined;
            type HistoryPageResult = Awaited<ReturnType<MessageTriggerService["listHistoryPage"]>>;
            let finalPage: HistoryPageResult | undefined;
            for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
                ordinaryJob.status = pageIndex === 0
                    ? "pending"
                    : pageIndex === 1
                        ? "processing"
                        : "sent";
                if (pageIndex > 0 && firstSnapshotAt) {
                    ordinaryJob.updatedAt = new Date(firstSnapshotAt.getTime() + pageIndex * 1_000);
                }
                const result = await service.listHistoryPage(branchId, 50, cursor);
                if (pageIndex === 0) {
                    firstSnapshotAt = new Date(result.page.snapshotAt);
                }
                finalPage = result;
                ids.push(...result.items.map((item) => item.id));
                if (!result.page.hasMore) break;
                cursor = result.page.nextCursor ?? undefined;
            }

            expect(ids).toHaveLength(208);
            expect(new Set(ids.map(String)).size).toBe(208);
            expect(ids.slice(0, 3)).toEqual([205, 204, 203]);
            expect(ids.slice(-3)).toEqual([
                "job:00000000-0000-4000-8000-0000000000f0",
                "job:00000000-0000-4000-8000-0000000000e0",
                "job:00000000-0000-4000-8000-0000000000d0",
            ]);
            expect(ids).not.toContain("job:00000000-0000-4000-8000-0000000000b0");
            expect(ordinaryJob.status).toBe("sent");
            expect(finalPage?.page.hasMore).toBe(false);
            expect(prisma.message_log.findMany).toHaveBeenCalledTimes(5);
        });

        it("walks older-created logs exactly once through the real service and repositories", async () => {
            const { service, prisma, ruleRepository } = createService();
            ruleRepository.findAll.mockResolvedValue([]);
            const logRows = [5, 4, 3, 2, 1].map((id) => createLog({
                id,
                createdAt: new Date(`2024-01-0${id}T00:00:00.000Z`),
                // A retry/update timestamp must not move the immutable id
                // cursor or cause an older row to disappear.
                updatedAt: new Date("2026-09-17T00:00:00.000Z"),
            }));
            prisma.message_log.findMany.mockImplementation(async (query: { where?: { AND?: Array<{ id?: { lt?: number } }> } }) => {
                const beforeId = query.where?.AND?.[0]?.id?.lt;
                return logRows.filter((row) => beforeId === undefined || row.id < beforeId);
            });
            prisma.message_trigger_job.findMany.mockResolvedValue([]);

            const serviceInternals = service as unknown as {
                messageLogRepository: unknown;
                jobRepository: unknown;
            };
            serviceInternals.messageLogRepository = new SbMessageLogRepository(prisma as never);
            serviceInternals.jobRepository = new SbMessageTriggerJobRepository(prisma as never);

            const ids: Array<number | string> = [];
            let cursor: string | undefined;
            for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
                const result = await service.listHistoryPage(branchId, 2, cursor);
                ids.push(...result.items.map((item) => item.id));
                if (!result.page.hasMore) break;
                cursor = result.page.nextCursor ?? undefined;
            }

            expect(ids).toEqual([5, 4, 3, 2, 1]);
            expect(new Set(ids.map(String)).size).toBe(5);
            expect(prisma.message_log.findMany).toHaveBeenCalledTimes(3);
        });

        it("does not query logs after a terminal-job cursor and preserves repository UUID order", async () => {
            const { service, ruleRepository, messageLogRepository, jobRepository } = createService();
            ruleRepository.findAll.mockResolvedValue([]);
            messageLogRepository.findHistoryPageByBranch.mockResolvedValue([]);
            jobRepository.findHistoryPageByBranch.mockResolvedValue([
                createJob({ id: "00000000-0000-4000-8000-0000000000ff", status: "failed" }),
                createJob({ id: "ffffffff-ffff-4fff-8fff-ffffffffffff", status: "failed" }),
                createJob({ id: "00000000-0000-4000-8000-000000000001", status: "failed" }),
            ]);

            const firstPage = await service.listHistoryPage(branchId, 2);
            expect(firstPage.items.map((item) => item.id)).toEqual([
                "job:00000000-0000-4000-8000-0000000000ff",
                "job:ffffffff-ffff-4fff-8fff-ffffffffffff",
            ]);
            expect(firstPage.page.nextCursor).toBeTruthy();

            messageLogRepository.findHistoryPageByBranch.mockClear();
            jobRepository.findHistoryPageByBranch.mockResolvedValue([]);
            await service.listHistoryPage(branchId, 2, firstPage.page.nextCursor!);

            expect(messageLogRepository.findHistoryPageByBranch).not.toHaveBeenCalled();
            expect(jobRepository.findHistoryPageByBranch).toHaveBeenLastCalledWith(
                branchId,
                expect.objectContaining({
                    after: {
                        source: "job",
                        nativeId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
                    },
                    limit: 3,
                }),
            );
        });

        it("rejects a cursor whose snapshot is in the future", async () => {
            const { service } = createService();
            const futureCursor = Buffer.from(JSON.stringify({
                v: 1,
                branchId,
                snapshotAt: new Date(Date.now() + 60_000).toISOString(),
                source: "job",
                nativeId: "00000000-0000-4000-8000-000000000001",
            })).toString("base64url");

            await expect(service.listHistoryPage(branchId, 2, futureCursor)).rejects.toThrow(
                "메시지 발송 기록 페이지 커서가 올바르지 않습니다.",
            );
        });

        it("rejects a malformed terminal-job cursor before querying either source", async () => {
            const { service, messageLogRepository, jobRepository } = createService();
            const malformedCursor = Buffer.from(JSON.stringify({
                v: 1,
                branchId,
                snapshotAt: new Date(Date.now() - 60_000).toISOString(),
                source: "job",
                nativeId: "not-a-uuid",
            })).toString("base64url");

            await expect(service.listHistoryPage(branchId, 2, malformedCursor)).rejects.toThrow(
                "메시지 발송 기록 페이지 커서가 올바르지 않습니다.",
            );
            expect(messageLogRepository.findHistoryPageByBranch).not.toHaveBeenCalled();
            expect(jobRepository.findHistoryPageByBranch).not.toHaveBeenCalled();
        });
    });

    describe("listClientHistoryPage", () => {
        const clientId = 42;
        const withClient = (
            ctx: ReturnType<typeof createService>,
            phone: string | null = "010-1234-5678",
        ) => {
            ctx.prisma.client.findFirst.mockResolvedValue({ id: clientId, phone });
            ctx.ruleRepository.findAll.mockResolvedValue([]);
            return ctx;
        };

        it("reads the client's own history in SQL instead of slicing the branch-wide window", async () => {
            const ctx = withClient(createService());
            ctx.messageLogRepository.findClientHistoryPageByBranch.mockResolvedValue([
                createLog({ id: 9, createdAt: new Date("2025-01-01T00:00:00.000Z") }),
            ]);

            const result = await ctx.service.listClientHistoryPage(branchId, clientId, 50);

            expect(result.items.map((item) => item.id)).toEqual([9]);
            expect(result.page.hasMore).toBe(false);
            expect(ctx.messageLogRepository.findClientHistoryPageByBranch).toHaveBeenCalledWith(
                branchId,
                { clientId, phoneKey: "01012345678" },
                expect.objectContaining({ after: null, limit: 51 }),
            );
            // The branch-wide window the old UI sliced is never touched.
            expect(ctx.messageLogRepository.findRecentByBranch).not.toHaveBeenCalled();
            expect(ctx.messageLogRepository.findHistoryPageByBranch).not.toHaveBeenCalled();
        });

        it("resolves a client of another branch to 404 before reading any history", async () => {
            const ctx = createService();
            ctx.prisma.client.findFirst.mockResolvedValue(null);

            await expect(ctx.service.listClientHistoryPage(branchId, clientId)).rejects.toBeInstanceOf(NotFoundException);

            expect(ctx.prisma.client.findFirst).toHaveBeenCalledWith({
                where: { id: clientId, branchId },
                select: { id: true, phone: true },
            });
            expect(ctx.messageLogRepository.findClientHistoryPageByBranch).not.toHaveBeenCalled();
            expect(ctx.jobRepository.findClientHistoryPageByBranch).not.toHaveBeenCalled();
        });

        it("uses the branch-fenced client repository when it is wired", async () => {
            const ctx = withClient(createService());
            const findById = jest.fn().mockResolvedValue({ id: clientId, phone: "+82 10-1234-5678" });
            (ctx.service as unknown as { clientRepository: unknown }).clientRepository = { findById };

            await ctx.service.listClientHistoryPage(branchId, clientId);

            expect(findById).toHaveBeenCalledWith(branchId, clientId);
            expect(ctx.prisma.client.findFirst).not.toHaveBeenCalled();
            expect(ctx.messageLogRepository.findClientHistoryPageByBranch).toHaveBeenCalledWith(
                branchId,
                { clientId, phoneKey: "01012345678" },
                expect.anything(),
            );
        });

        it("passes no phone key for a client without a usable phone", async () => {
            const ctx = withClient(createService(), null);

            await ctx.service.listClientHistoryPage(branchId, clientId);

            expect(ctx.messageLogRepository.findClientHistoryPageByBranch).toHaveBeenCalledWith(
                branchId,
                { clientId, phoneKey: null },
                expect.anything(),
            );
        });

        it("paginates: a full page yields a client-pinned cursor and the continuation resumes after it", async () => {
            const ctx = withClient(createService());
            ctx.messageLogRepository.findClientHistoryPageByBranch.mockResolvedValue([
                createLog({ id: 30 }),
                createLog({ id: 20 }),
                createLog({ id: 10 }),
            ]);

            const first = await ctx.service.listClientHistoryPage(branchId, clientId, 2);

            expect(first.items.map((item) => item.id)).toEqual([30, 20]);
            expect(first.page.hasMore).toBe(true);
            const decoded = JSON.parse(Buffer.from(first.page.nextCursor!, "base64url").toString("utf8"));
            expect(decoded).toMatchObject({ branchId, clientId, source: "log", nativeId: "20" });

            ctx.messageLogRepository.findClientHistoryPageByBranch.mockResolvedValue([createLog({ id: 10 })]);
            const second = await ctx.service.listClientHistoryPage(branchId, clientId, 2, first.page.nextCursor!);

            expect(second.items.map((item) => item.id)).toEqual([10]);
            expect(second.page.hasMore).toBe(false);
            expect(second.page.nextCursor).toBeNull();
            expect(ctx.messageLogRepository.findClientHistoryPageByBranch).toHaveBeenLastCalledWith(
                branchId,
                { clientId, phoneKey: "01012345678" },
                expect.objectContaining({
                    after: { source: "log", nativeId: "20" },
                    snapshotAt: new Date(first.page.snapshotAt),
                    limit: 3,
                }),
            );
        });

        it("fills the rest of a page with the client's terminal jobs that never produced a log", async () => {
            const ctx = withClient(createService());
            ctx.messageLogRepository.findClientHistoryPageByBranch.mockResolvedValue([createLog({ id: 40 })]);
            ctx.jobRepository.findClientHistoryPageByBranch.mockResolvedValue([
                createJob({ id: "00000000-0000-4000-8000-0000000000f0", status: "failed", clientId }),
            ]);

            const result = await ctx.service.listClientHistoryPage(branchId, clientId, 5);

            expect(result.items.map((item) => item.id)).toEqual([40, "job:00000000-0000-4000-8000-0000000000f0"]);
            expect(ctx.jobRepository.findClientHistoryPageByBranch).toHaveBeenCalledWith(
                branchId,
                { clientId, phoneKey: "01012345678" },
                expect.objectContaining({ limit: 5 }),
            );
        });

        it("refuses a cursor minted for another client, another branch, or the branch-wide endpoint's shape", async () => {
            const ctx = withClient(createService());
            const mint = (overrides: Record<string, unknown>) => Buffer.from(JSON.stringify({
                v: 1,
                branchId,
                clientId,
                snapshotAt: new Date(Date.now() - 60_000).toISOString(),
                source: "log",
                nativeId: "20",
                ...overrides,
            })).toString("base64url");

            for (const cursor of [
                mint({ clientId: clientId + 1 }),
                mint({ branchId: "other-branch" }),
                mint({ clientId: undefined }),
                "not-a-cursor",
            ]) {
                await expect(ctx.service.listClientHistoryPage(branchId, clientId, 2, cursor)).rejects.toThrow(
                    "메시지 발송 기록 페이지 커서가 올바르지 않습니다.",
                );
            }
            expect(ctx.messageLogRepository.findClientHistoryPageByBranch).not.toHaveBeenCalled();
        });

        it("rejects invalid client ids and page sizes before any lookup", async () => {
            const ctx = withClient(createService());

            await expect(ctx.service.listClientHistoryPage(branchId, 0)).rejects.toBeInstanceOf(BadRequestException);
            await expect(ctx.service.listClientHistoryPage(branchId, 1.5)).rejects.toBeInstanceOf(BadRequestException);
            await expect(ctx.service.listClientHistoryPage(branchId, clientId, 0)).rejects.toBeInstanceOf(BadRequestException);
            await expect(ctx.service.listClientHistoryPage(branchId, clientId, 101)).rejects.toBeInstanceOf(BadRequestException);
            expect(ctx.prisma.client.findFirst).not.toHaveBeenCalled();
        });
    });
});


// Phase7 C3 B: real impact, committed-record verification, fulfiller, core and final gates over synthetic persistence.
async function deferredCaregiverIntentFixture(clientFuture = false, coverageOnly = false, denied = false) {
    const id = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const branchId = id(1);
    const client = { id: 7, branchId, name: "합성 고객", phone: "01000000007", createdAt: new Date("2026-10-01T00:00:00Z"), deletedAt: null,
        serviceStatus: "waiting", bookingConfirmedAt: new Date("2026-10-01T00:00:00Z"), startDate: new Date(clientFuture ? "2026-11-06T00:00:00Z" : "2026-09-10T00:00:00Z"), endDate: new Date("2027-01-20T00:00:00Z") };
    const clientRule = Object.assign(MessageTriggerRuleEntity.create({ branchId, name: "Existing CLIENT", isActive: true, eventType: MessageTriggerEventType.SERVICE_START,
        offsetType: MessageTriggerOffsetType.SAME_DAY, offsetDays: 0, sendTime: "10:30", recipientType: MessageTriggerRecipientType.CLIENT,
        templateKey: MessageTriggerTemplateKey.INFO, groupId: id(2) }), { id: id(3), jobsStale: false });
    const careRule = Object.assign(MessageTriggerRuleEntity.create({ branchId, name: "Reviewed CARE", isActive: true, eventType: MessageTriggerEventType.SERVICE_START,
        offsetType: MessageTriggerOffsetType.SAME_DAY, offsetDays: 0, sendTime: "10:30", recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
        templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE, groupId: id(4) }), { id: id(5), jobsStale: false });
    const schedule = { id: 91, incarnationId: id(10), branchId, clientId: 7, replaced: false, terminatedAt: null,
        startDate: new Date("2026-11-06T00:00:00Z"), endDate: new Date("2027-01-20T00:00:00Z"), primaryEmployeeId: 11, secondaryEmployeeId: null,
        primaryEmployee: { id: 11, branchId, name: "합성 주", phone: "01000000011", deletedAt: null, smsAutomationEnabled: true }, secondaryEmployee: null };
    const rows: MessageTriggerJobEntity[] = [];
    const terminalRows: Array<Record<string, unknown>> = [];
    const db = { $queryRaw: jest.fn(async (query: Prisma.Sql): Promise<unknown[]> => lockCandidateJobStatuses(query, rows)),
        $queryRawUnsafe: jest.fn(async () => [{ exists: true }]), $executeRaw: jest.fn(async () => 1),
        $transaction: async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> => work(db as never),
        service_record_case: { findMany: jest.fn().mockResolvedValue([]) },
        message_log: { findMany: jest.fn().mockResolvedValue([]) },
        client: { findFirst: jest.fn(async () => client) }, branch: { findUnique: jest.fn(async () => ({ id: branchId, name: "합성 지점", systemTemplateSnapshot: null, smsSenderApprovalStatus: "approved" })) },
        employee_schedule: { findMany: jest.fn(async () => [schedule]), findFirst: jest.fn(async () => schedule) },
        message_trigger_job: { deleteMany: jest.fn(async () => ({ count: 1 })),
            findFirst: jest.fn(async ({ where }: { where: { id: string } }) => structuredClone(rows.find((row) => row.id === where.id) ?? null)),
            findMany: jest.fn(async ({ where }: { where: { id?: { in: string[] }; dedupeKey?: { startsWith: string } } }) => where.id
                ? terminalRows.filter((row) => where.id!.in.includes(String(row["id"]))) : where.dedupeKey ? terminalRows.filter((row) => String(row["dedupeKey"]).startsWith(where.dedupeKey!.startsWith)) : terminalRows),
            updateMany: jest.fn(async ({ where, data }: { where: { id: string; status?: string }; data: Partial<MessageTriggerJobEntity> }) => {
                const row = rows.find((row) => row.id === where.id && (!where.status || row.status === where.status));
                if (!row) return { count: 0 }; Object.assign(row, structuredClone(data)); return { count: 1 };
            }),
        } };
    const rules = { findActiveByEventTypes: jest.fn(async () => [clientRule, ...(careRule.isActive ? [careRule] : [])]), findAll: jest.fn(async () => [clientRule, careRule]),
        findGroup: jest.fn(async (_branch: string, group: string) => ({ id: group, version: 1 })), findGroupRules: jest.fn(async (_branch: string, group: string) => [clientRule, careRule].filter((rule) => rule.groupId === group)) };
    const jobs = { findQuietHeldClientJobs: jest.fn().mockResolvedValue([]),
        findForClientAutomationReview: jest.fn(async (): Promise<MessageTriggerJobReviewSnapshot[]> => []), cancelPendingForRuleGeneration: jest.fn().mockResolvedValue(0),
        upsertPendingForRuleGeneration: jest.fn(async (job: MessageTriggerJobEntity, _version: Date, _stale: boolean, preserve: boolean, tx: unknown) => {
        expect(preserve).toBe(true);
        expect(tx).toBe(db);
        const previous = rows.find((row) => row.dedupeKey === job.dedupeKey);
        if (previous) return Object.assign(Object.create(MessageTriggerJobEntity.prototype), structuredClone(previous)) as MessageTriggerJobEntity;
        const saved: MessageTriggerJobEntity = Object.assign(Object.create(MessageTriggerJobEntity.prototype), structuredClone(job), { id: id(20 + rows.length) }); rows.push(structuredClone(saved)); return saved;
    }) };
    const approval = { isApproved: jest.fn(async () => true) }; const activation = { getTriggerDispatchEnabled: jest.fn(async () => true) };
    const sources = new ClientAutomationSourceReader(db as never, rules as never, {} as never, approval as never, undefined, activation as never);
    jest.spyOn(sources, "readClientAutomationSettings").mockImplementation(async () => ({ status: "available", rules: [clientRule, careRule], defaultsPresent: true,
        dispatchEnabled: true, senderApproved: true, senderApprovedAt: null, pastTriggerEnabled: true, pastTriggerConfig: { sendIntervalMinutes: 3, ruleOrder: [] } }));
    jest.spyOn(sources, "readClientAutomationSchedules").mockResolvedValue([]); jest.spyOn(sources, "readClientAutomationServiceRecordLinks").mockResolvedValue([]);
    const templates = new CaregiverTemplateResolverService(db as never), recipients = new MessageTriggerRecipientResolverService(sources, templates, rules as never);
    const lock = new MessageAutomationBranchLockService(db as never), records = new AgentAutomationRecordStoreService(lock);
    const sender = { read: () => ({ availability: "available", identityDigest: "a".repeat(64) }) };
    const authority = new AgentAutomationJobAuthorityService(new AgentAutomationAuthorityService(records), sources, sender as never, undefined, recipients);
    const gate = new AgentAutomationDeliveryGateService(db as never, lock, authority);
    const aligo = { sendSms: jest.fn(async (request: unknown) => ({ response: { result_code: 1, message: "성공", msg_id: 9876, success_cnt: 1, error_cnt: 0 }, request })) };
    const delivery = new SmsTriggerDeliveryService(aligo as never, { getByKeyForBranch: async () => ({ id: "synthetic-info", content: "{{clientName}} 안내", requiredVariables: [], customVariables: [], updatedAt: new Date("2026-10-01T00:00:00Z") }) } as never,
        { save: async (log: unknown) => log } as never, {
            prepare: async (log: MessageLogEntity) => log,
            beginProviderCall: async (log: MessageLogEntity) => { log.markProviderCallStarted(); return log; },
        } as SmsProviderAcceptanceService, undefined, gate, undefined, { getMessageAutomationPolicyConfig: async () => ({ configuration: defaultMessageAutomationPolicy() }) } as never, templates);
    const core = new MessageTriggerService(db as never, delivery as never, approval as never, rules as never, jobs as never, {} as never, {} as never, {} as never,
        undefined, undefined, activation as never, lock, sources, gate, undefined, undefined, recipients, templates);
    const impact = new ClientAutomationImpactService(sources, delivery, sender as never, jobs as never, undefined, recipients);
    const planned = await impact.planClientWrite(branchId, { kind: "update", clientId: 7, values: { name: "변경 합성 고객" } });
    expect(planned.availability).toBe("available"); expect(planned.complete).toBe(true);
    expect(planned.effects.map((effect) => effect.kind).sort()).toEqual(clientFuture ? ["caregiver-service", "client-rule"] : ["caregiver-service"]);
    const origin = { kind: "task" as const, userId: id(11), actionId: id(6), taskId: id(7), taskRevision: 2, consentEventId: id(12) };
    const recordedAt = "2026-11-05T12:00:00.000Z";
    const authorities: AgentAutomationAuthority[] = [], coverages: AgentAutomationCoverage[] = [];
    for (const [index, effect] of planned.effects.entries()) {
        const scope: AgentAutomationScope = { branchId, clientId: 7, clientIdentity: agentBindingHash({ version: 1, resource: "client", id: 7, createdAt: client.createdAt.toISOString() }),
            kind: effect.kind, ruleId: effect.ruleId, scheduleId: effect.scheduleId, scheduleIdentity: effect.scheduleId === null ? null : agentAutomationScheduleIdentity(id(10)), recipientType: effect.recipientType };
        const coverage: AgentAutomationCoverage = { kind: "coverage", version: 1, id: id(100 + index), scope: agentAutomationCoverageScope(scope), sequence: 1, previousId: null, origin,
            mutationDigest: "a".repeat(64), grandfatheredScopes: coverageOnly ? [{ scope, fingerprint: agentAutomationGrandfatheredFingerprint(effect) }] : [], recordedAt, recordDigest: "" };
        coverage.recordDigest = agentAutomationCoverageRecordDigest(coverage); coverages.push(coverage);
        if (!coverageOnly || effect.kind !== "client-rule") {
            const record: AgentAutomationAuthority = { version: 1, id: id(110 + index), scope, sequence: 1, previousId: null, origin, decision: denied ? "deny" : "allow", noSend: denied,
                effects: [effect], scopeEffectDigest: agentAutomationEffectDigest([effect]), reviewedEffectDigest: agentAutomationEffectDigest([effect]), reviewedPolicyDigest: effect.policyDigest, recordedAt, recordDigest: "" };
            record.recordDigest = agentAutomationRecordDigest(record); authorities.push(record);
        }
    }
    for (const record of [...authorities, ...coverages]) {
        const terminal = createAgentAutomationTerminalRecord(record, { version: 1, kind: "task", actionId: id(6), userId: id(11), taskId: id(7), taskRevision: 2,
            questionRef: id(13), inputHash: "a".repeat(64), capability: "clients.update", resourceId: 7, receiptDigest: "a".repeat(64), recordedAt });
        terminalRows.push({ id: record.id, branchId, ruleId: "system:message_automation_intent", dedupeKey: agentAutomationRecordKey(record), status: "canceled", cancelReason: "agent_automation_authority_record",
            canceledAt: new Date(recordedAt), scheduledFor: new Date(recordedAt), sentAt: null, clientId: null, employeeScheduleId: null, recipientPhone: null, recipientType: "CLIENT", templateKey: "CLIENT_GREETING",
            nextAttemptAt: null, claimToken: null, attempts: 0, canceledByUser: false, payload: { agentAutomationRecord: terminal } });
    }
    const reference = agentAutomationTaskCommitReference({ actionId: id(6), taskId: id(7), taskRevision: 2, batch: { authorities, coverages } });
    expect(await records.verifyTaskCommitReference(db as never, reference, branchId)).toBe(true);
    client.name = "변경 합성 고객";
    const fulfill = (...args: [taskReference?: AgentAutomationTaskCommitReference, taskOrigin?: boolean]) => {
        const taskReference = args.length === 0 ? reference : args[0];
        const taskOrigin = args[1] ?? true;
        const includePast = true;
        const suppressGreeting = false;
        const claimedAt = new Date("2026-11-05T12:00:00Z");
        db.$queryRaw.mockResolvedValueOnce([{
            id: id(99),
            scheduled_for: claimedAt,
            updated_at: claimedAt,
            claim_token: id(98),
            payload: {
                clientId: client.id,
                memberId: `client:${client.id}`,
                recipientName: "메시지 자동화 복구",
                recipientPhone: "",
                templateVariables: {
                    intentKind: "client",
                    includePast: String(includePast),
                    suppressGreeting: String(suppressGreeting),
                    replaceExisting: "false",
                    ...(taskOrigin ? { taskOrigin: "true" } : {}),
                },
                ...(taskReference ? { taskAutomationReference: structuredClone(taskReference) } : {}),
            },
        }]);
        return fulfillClientMessageAutomationIntent({
            prisma: db as never,
            triggerService: core,
            branchId,
            clientId: client.id,
            includePast,
            suppressGreeting,
            taskOrigin,
            taskAutomationReference: taskReference,
        });
    };
    const send = async (ruleId: string) => {
        const stored = rows.find((row) => row.ruleId === ruleId)!;
        const job: MessageTriggerJobEntity = Object.assign(Object.create(MessageTriggerJobEntity.prototype), structuredClone(stored));
        job.markProcessing("isolation-claim"); Object.assign(stored, structuredClone(job));
        const render = (candidate: MessageTriggerJobEntity, tx: Parameters<typeof delivery.resolveCanonicalDeliverySnapshot>[1]) => delivery.resolveCanonicalDeliverySnapshot(candidate, tx);
        if ((await gate.authorizePreparation(job, render as never, async () => ({ kind: "allow" }))).kind !== "allow") return false;
        const prepared = await delivery.prepareJob(job); if (!prepared) return false; Object.assign(stored, structuredClone(job));
        const permission = await gate.authorizeDispatch(job, prepared, render as never, async (tx) => {
            const result = await tx.message_trigger_job.updateMany({ where: { id: job.id, status: "processing", claimToken: job.claimToken }, data: { status: "dispatching" } });
            return result.count === 1 ? { kind: "allow" } : { kind: "lost" };
        });
        if (permission.kind !== "allow") return false; job.status = "dispatching";
        return delivery.sendPreparedJob(job, prepared);
    };
    return { branchId, client, clientRule, careRule, rows, terminalRows, db, jobs, rules, core, planned, records, reference, fulfill, aligo, delivery, gate, authority, send };
}

describe("Phase7 C3 deferred reviewed-family isolation", () => {
    beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date("2026-11-05T12:00:00Z")); });
    afterEach(() => jest.useRealTimers());
    it("preserves client and caregiver jobs on a client re-evaluation tick with both rules", async () => {
        const f = await deferredCaregiverIntentFixture(true);

        await f.core.syncClientRulesForClient(f.branchId, f.client.id, false, true, {
            preserveExisting: true,
            stableBatchAt: new Date(),
        });

        expect(f.jobs.cancelPendingForRuleGeneration).toHaveBeenCalledTimes(1);
        expect(f.jobs.cancelPendingForRuleGeneration).toHaveBeenCalledWith(
            f.branchId, f.clientRule.id, f.clientRule.updatedAt, false, "Client data changed", { clientId: f.client.id, needsSetup: "within_window" },
            f.db,
        );
        const preserveByRule = f.jobs.upsertPendingForRuleGeneration.mock.calls.map(([job, , , preserve]) => [job.ruleId, preserve]);
        expect(preserveByRule).toHaveLength(2);
        expect(preserveByRule).toEqual(expect.arrayContaining([[f.clientRule.id, true], [f.careRule.id, true]]));
    });
    it("leaves a claimed CLIENT row with a task reference canceled on the tick and preserves the CARE row", async () => {
        const f = await deferredCaregiverIntentFixture(true);
        expect(await f.fulfill()).toBe(true);
        const clientJob = f.rows.find(({ ruleId }) => ruleId === f.clientRule.id);
        const careJob = f.rows.find(({ ruleId }) => ruleId === f.careRule.id);
        if (!clientJob || !careJob) throw new Error("Expected materialized CLIENT and CARE jobs");
        const originalCareJob = structuredClone(careJob);
        const taskReference = clientJob.payload.taskAutomationReference;
        expect(taskReference).toEqual(f.reference);
        Object.assign(clientJob, { status: "processing", claimToken: "previous-claim" });
        const reviewClientJob = () => [Object.assign(structuredClone(clientJob), { canceledByUser: false })];
        f.jobs.findForClientAutomationReview.mockImplementationOnce(async () => reviewClientJob());
        f.jobs.cancelPendingForRuleGeneration.mockImplementationOnce(async () => {
            Object.assign(clientJob, { status: "canceled", cancelReason: "Client data changed", claimToken: null });
            return 1;
        });
        f.jobs.upsertPendingForRuleGeneration.mockClear();

        await f.core.syncClientRulesForClient(f.branchId, f.client.id, false, true, {
            preserveExisting: true,
            stableBatchAt: new Date(),
        });

        expect(f.jobs.upsertPendingForRuleGeneration.mock.calls.map(([job, , , preserve]) => [job.ruleId, preserve]))
            .toEqual([[f.clientRule.id, true], [f.careRule.id, true]]);
        expect(careJob).toEqual(originalCareJob);
        expect(clientJob).toMatchObject({ status: "canceled", cancelReason: "Client data changed", claimToken: null,
            payload: { taskAutomationReference: taskReference } });
        expect(f.db.message_log.findMany).not.toHaveBeenCalled();
    });

    it("rebuilds the ordinary CLIENT key in its cancel transaction before the caregiver batch", async () => {
        const f = await deferredCaregiverIntentFixture(true);
        expect(await f.fulfill()).toBe(true);
        const existing = f.rows.find(({ ruleId }) => ruleId === f.clientRule.id);
        if (!existing) throw new Error("Expected a materialized CLIENT job");
        delete existing.payload.taskAutomationReference;
        jest.spyOn(f.authority, "checkAutomaticJob").mockResolvedValue({ status: "legacy" });
        const phone = "01000000019";
        f.client.phone = phone;
        const review = () => [Object.assign(structuredClone(existing), { canceledByUser: false })];
        f.jobs.findForClientAutomationReview.mockImplementationOnce(async () => review())
            .mockImplementationOnce(async () => review());

        let transaction = 0;
        jest.spyOn(f.db, "$transaction").mockImplementation(async (work) => {
            transaction += 1;
            return work(f.db as never);
        });
        let cancelTransaction: number | undefined;
        f.jobs.cancelPendingForRuleGeneration.mockImplementationOnce(async () => {
            cancelTransaction = transaction;
            Object.assign(existing, { status: "canceled", cancelReason: "Client data changed" });
            return 1;
        });
        const rebuildTransactions: number[] = [];
        f.jobs.upsertPendingForRuleGeneration.mockClear().mockImplementation(async (job, _version, _stale, preserve) => {
            if (job.dedupeKey === existing.dedupeKey && !preserve) {
                rebuildTransactions.push(transaction);
                Object.assign(existing, { ...job, id: existing.id });
            }
            const persisted = f.rows.find((row) => row.dedupeKey === job.dedupeKey);
            if (!persisted) throw new Error("Expected an existing job");
            return Object.assign(Object.create(MessageTriggerJobEntity.prototype), structuredClone(persisted)) as MessageTriggerJobEntity;
        });

        await f.core.syncClientRulesForClient(f.branchId, f.client.id, false, true, {
            preserveExisting: true, stableBatchAt: new Date(),
        });

        expect(cancelTransaction).toBe(1);
        expect(rebuildTransactions).toEqual([1]);
        expect(f.jobs.upsertPendingForRuleGeneration).toHaveBeenCalledWith(
            expect.objectContaining({ ruleId: f.careRule.id }), f.careRule.updatedAt, false, true, f.db,
        );
        expect(existing).toMatchObject({ status: "pending", recipientPhone: phone });
    });

    it.each([true, false])("rebuilds and rebinds the same sealed CLIENT row on the tick and direct sync (authority allowed=%s)", async (allowed) => {
        const run = async (tick: boolean) => {
            const f = await deferredCaregiverIntentFixture(true);
            expect(await f.fulfill()).toBe(true);
            const clientJob = f.rows.find(({ ruleId }) => ruleId === f.clientRule.id);
            if (!clientJob) throw new Error("Expected a materialized CLIENT job");
            delete clientJob.payload.taskAutomationReference;
            const seal = clientJob.payload.agentAutomationSeal;
            if (!seal) throw new Error("Expected a sealed CLIENT job");
            // Use the real binding write for both outcomes. Override the task-rooted
            // authority in the allowed case to model an ordinary successor.
            if (allowed) jest.spyOn(f.authority, "checkAutomaticJob").mockResolvedValue({ status: "allowed", seal });
            Object.assign(clientJob, { status: "processing", claimToken: "previous-claim" });
            const before = structuredClone(clientJob);
            const review = () => [Object.assign(structuredClone(clientJob), { canceledByUser: false })];
            if (tick) {
                f.jobs.findForClientAutomationReview.mockImplementationOnce(async () => review())
                    .mockImplementationOnce(async () => review());
            }
            f.jobs.cancelPendingForRuleGeneration.mockImplementationOnce(async () => {
                Object.assign(clientJob, { status: "canceled", cancelReason: "Client data changed", claimToken: null });
                return 1;
            });
            f.jobs.upsertPendingForRuleGeneration.mockClear().mockImplementation(async (job, _version, _stale, preserve, tx) => {
                if (job.ruleId !== f.clientRule.id || preserve) return null as never;
                expect(tx).toBe(f.db);
                Object.assign(clientJob, { ...job, id: clientJob.id, createdAt: clientJob.createdAt });
                return Object.assign(Object.create(MessageTriggerJobEntity.prototype), structuredClone(clientJob)) as MessageTriggerJobEntity;
            });
            const bind = jest.spyOn(f.gate, "bindMaterialization");

            await f.core.syncClientRulesForClient(f.branchId, f.client.id, false, true,
                tick ? { preserveExisting: true, stableBatchAt: new Date() } : undefined);

            const rebuildCalls = f.jobs.upsertPendingForRuleGeneration.mock.calls.filter(([job, , , preserve]) =>
                job.ruleId === f.clientRule.id && !preserve);
            expect(rebuildCalls).toHaveLength(1);
            expect(bind).toHaveBeenCalledTimes(1);
            expect(bind).toHaveBeenCalledWith(f.db, expect.objectContaining({ id: clientJob.id }), expect.any(Function));
            expect(clientJob).toMatchObject({
                id: before.id, claimToken: null,
                status: allowed ? "pending" : "canceled",
                cancelReason: allowed ? null : AUTOMATION_CONSENT_CANCEL_REASON,
            });
            expect(clientJob.payload.agentAutomationSeal).toEqual(allowed ? seal : undefined);
            return { before, candidate: rebuildCalls[0]![0], persisted: clientJob, bound: bind.mock.calls[0]![1] };
        };

        expect(await run(true)).toEqual(await run(false));
    });
    it.each([false, true])("caregiver active=%s never admits an unreviewed CLIENT during actual intent consumption", async (active) => {
        const f = await deferredCaregiverIntentFixture(); f.careRule.isActive = active;
        expect(await f.fulfill()).toBe(true);
        expect(f.jobs.upsertPendingForRuleGeneration.mock.calls.filter(([job]) => job.recipientType === "CLIENT")).toEqual([]);
        expect(f.rows.map((job) => [job.ruleId, job.status])).toEqual(active ? [[f.careRule.id, "pending"]] : []);
        expect(f.db.message_trigger_job.deleteMany).toHaveBeenCalledTimes(1); expect(f.aligo.sendSms).not.toHaveBeenCalled();
    });
    it.each([false, true])("permits real mixed CLIENT+CARE committed authority, coverage-only=%s", async (coverage) => {
        const f = await deferredCaregiverIntentFixture(true, coverage); expect(await f.fulfill()).toBe(true);
        expect(f.rows.map((job) => [job.ruleId, job.status]).sort()).toEqual([[f.clientRule.id, "pending"], [f.careRule.id, "pending"]].sort());
        expect(f.jobs.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(2); expect(f.aligo.sendSms).not.toHaveBeenCalled();
        expect(await f.send(f.clientRule.id)).toBe(true);
        expect(f.aligo.sendSms).toHaveBeenCalledTimes(1); expect(f.aligo.sendSms).toHaveBeenCalledWith(expect.objectContaining({ receiver: "01000000007", message: "변경 합성 고객 안내" }));
    });
    it.each(["unknown", "non-client-coverage", "wrong-client", "missing"])("refuses %s CLIENT carrier before any CLIENT upsert", async (mode) => {
        const f = await deferredCaregiverIntentFixture(); f.careRule.isActive = false;
        const altered = createAgentAutomationTaskCommitReference({ ...f.reference, authorities: mode === "non-client-coverage" ? [] : f.reference.authorities.map((ref) => ({ ...ref, scopeDigest: "b".repeat(64) })),
            coverages: mode === "missing" ? f.reference.coverages : f.reference.coverages.map((ref) => ({ ...ref, scopeDigest: mode === "non-client-coverage" ? ref.scopeDigest : "c".repeat(64) })) });
        await f.core.syncClientRulesForClient(f.branchId, 7, true, false, { preserveExisting: true, stableBatchAt: new Date("2026-11-05T12:00:00Z"), taskOrigin: true,
            ...(mode !== "missing" ? { taskAutomationReference: altered } : {}) });
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled(); expect(f.db.message_trigger_job.updateMany).not.toHaveBeenCalled(); expect(f.aligo.sendSms).not.toHaveBeenCalled();
    });
    it("preserves ordinary legacy CLIENT processing and final delivery without task records", async () => {
        const f = await deferredCaregiverIntentFixture(true); f.careRule.isActive = false; f.terminalRows.splice(0);
        await f.core.syncClientRulesForClient(f.branchId, 7, true, false, { preserveExisting: true, stableBatchAt: new Date("2026-11-05T12:00:00Z") });
        expect(f.rows.map((job) => [job.ruleId, job.status])).toEqual([[f.clientRule.id, "pending"]]);
        expect(await f.send(f.clientRule.id)).toBe(true); expect(f.aligo.sendSms).toHaveBeenCalledTimes(1);
    });
    it("does not touch any unrelated existing CLIENT/assignment/link rows after the last CARE deactivation", async () => {
        const f = await deferredCaregiverIntentFixture(); f.careRule.isActive = false;
        const old = ["old-client", "old-assignment", "system:service_record_link"].map((ruleId, index) => MessageTriggerJobEntity.create({ branchId: f.branchId, ruleId, clientId: 7,
            employeeScheduleId: index === 0 ? null : 91, recipientType: index === 0 ? MessageTriggerRecipientType.CLIENT : MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: index === 0 ? MessageTriggerTemplateKey.INFO : index === 1 ? MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED : MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            scheduledFor: new Date("2026-09-10T00:00:00Z"), dedupeKey: ruleId, payload: { memberId: "7", recipientName: "old", recipientPhone: "01000000007", templateVariables: {} } }));
        f.rows.push(...old); const before = structuredClone(f.rows);
        expect(await f.fulfill()).toBe(true); expect(f.rows).toEqual(before);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled(); expect(f.db.message_trigger_job.updateMany).not.toHaveBeenCalled(); expect(f.aligo.sendSms).not.toHaveBeenCalled();
    });


    it.each(["stale-id", "wrong-digest", "coverage-digest"])("refuses %s with the real authoritative lineage retained", async (mode) => {
        const f = await deferredCaregiverIntentFixture(true, mode === "coverage-digest"); f.careRule.isActive = false;
        const altered = createAgentAutomationTaskCommitReference({ ...f.reference,
            authorities: f.reference.authorities.map((ref, index) => mode === "stale-id" ? { ...ref, id: index === 0 ? "97000000-0000-4000-8000-000000000999" : "97000000-0000-4000-8000-000000000998" } : mode === "wrong-digest" ? { ...ref, recordDigest: "b".repeat(64) } : ref),
            coverages: f.reference.coverages.map((ref) => mode === "coverage-digest" ? { ...ref, recordDigest: "b".repeat(64) } : ref) });
        expect(f.terminalRows.length).toBeGreaterThan(0); expect(await f.fulfill(altered)).toBe(true);
        expect(f.rows.map((job) => [job.ruleId, job.status])).toEqual([[f.clientRule.id, "canceled"]]); expect(f.aligo.sendSms).not.toHaveBeenCalled();
    });
    it("retains no-send denial through actual committed records and materialization authority", async () => {
        const f = await deferredCaregiverIntentFixture(true, false, true); f.careRule.isActive = false;
        expect(await f.fulfill()).toBe(true);
        expect(f.rows.map((job) => [job.ruleId, job.status])).toEqual([[f.clientRule.id, "canceled"]]); expect(f.aligo.sendSms).not.toHaveBeenCalled();
    });
    it("rechecks retained consent and current source before the final CLIENT provider permit", async () => {
        const f = await deferredCaregiverIntentFixture(true, true); f.careRule.isActive = false;
        expect(await f.fulfill()).toBe(true); expect(f.rows[0]?.status).toBe("pending");
        f.client.name = "승인 이후 다른 이름";
        expect(await f.send(f.clientRule.id)).toBe(false); expect(f.aligo.sendSms).not.toHaveBeenCalled();
    });

    it("replays the same real committed CLIENT reference and stable batch without a second occurrence", async () => {
        const f = await deferredCaregiverIntentFixture(true, true); f.careRule.isActive = false;
        expect(await f.fulfill()).toBe(true); const before = structuredClone(f.rows);
        await f.core.syncClientRulesForClient(f.branchId, 7, true, false, { preserveExisting: true, taskOrigin: true, taskAutomationReference: f.reference,
            stableBatchAt: new Date("2026-11-05T12:00:00Z") });
        expect(f.rows).toEqual(before); expect(f.rows).toHaveLength(1); expect(f.aligo.sendSms).not.toHaveBeenCalled();
    });

});

describe("service-record date reconciliation", () => {
    const branchId = "98000000-0000-4000-8000-000000000001";
    const scope = { startDate: false, endDate: true, scheduleIds: [] as number[] };
    beforeEach(() => jest.useFakeTimers().setSystemTime(new Date("2026-11-01T00:00:00Z")));
    afterEach(() => jest.useRealTimers());
    function fixture() {
        const client = { id: 7, branchId, name: "QA-synthetic", phone: "01000000007", type: null,
            createdAt: new Date("2026-10-01Z"), deletedAt: null, serviceStatus: "waiting", bookingConfirmedAt: new Date("2026-10-01Z"),
            startDate: new Date("2026-11-10Z"), endDate: new Date("2026-11-20Z"), serviceEndNoticeSentAt: null, serviceRecordIncomplete: false };
        const schedule = { id: 91, branchId, clientId: 7, incarnationId: "98000000-0000-4000-8000-000000000091",
            primaryEmployeeId: 11, secondaryEmployeeId: null, startDate: new Date(client.startDate), endDate: new Date(client.endDate),
            client, workAddress: "QA-address", replaced: false, terminatedAt: null,
            primaryEmployee: { id: 11, branchId, name: "QA-care", phone: "01000000011", deletedAt: null, smsAutomationEnabled: true }, secondaryEmployee: null };
        const rule = (id: string, eventType = MessageTriggerEventType.SERVICE_END, caregiver = false) => Object.assign(MessageTriggerRuleEntity.create({
            branchId, name: id, isActive: true, eventType, offsetType: MessageTriggerOffsetType.SAME_DAY, offsetDays: 0, sendTime: "10:30",
            recipientType: caregiver ? MessageTriggerRecipientType.PRIMARY_EMPLOYEE : MessageTriggerRecipientType.CLIENT,
            templateKey: caregiver ? MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE : MessageTriggerTemplateKey.INFO,
            ...(caregiver ? { groupId: "care-group" } : {}),
        }), { id });
        const endRule = rule("end"), createdRule = rule("created", MessageTriggerEventType.CLIENT_CREATED);
        const careRule = rule("care", MessageTriggerEventType.SERVICE_START, true);
        const activeRules = [endRule, createdRule];
        const rows: Array<MessageTriggerJobEntity & { canceledByUser: boolean }> = [];
        const tx = {
            $queryRaw: jest.fn(async () => [{ id: 7 }]),
            client: { findFirst: jest.fn(async () => client) },
            employee_schedule: { findMany: jest.fn(async () => [schedule]), findFirst: jest.fn(async () => schedule) },
            message_trigger_job: { updateMany: jest.fn(async ({ where, data }: {
                where: { id: { in: string[] } | string; branchId: string; clientId: number; ruleId: string; status: string } & Record<string, unknown>;
                data: Partial<MessageTriggerJobEntity>;
            }) => {
                const matches = rows.filter((row) => (typeof where.id === "string" ? row.id === where.id : where.id.in.includes(row.id))
                    && row.branchId === where.branchId && row.clientId === where.clientId && row.ruleId === where.ruleId
                    && row.status === where.status && !row.canceledByUser
                    && Object.entries(where).every(([key, value]) => key === "id" || row[key as keyof typeof row] === value));
                if (data.dedupeKey && matches.some((row) => rows.some((other) => other.id !== row.id && other.dedupeKey === data.dedupeKey))) {
                    throw new Error("Unique dedupe key conflict");
                }
                matches.forEach((row) => Object.assign(row, data)); return { count: matches.length };
            }) },
        };
        const rules = { findAll: jest.fn(async () => activeRules), findGroup: jest.fn(async () => ({ id: "care-group", version: 1 })) };
        const sources = {
            readClientAutomationSource: jest.fn(async () => client),
            getMessagePolicyEnabled: jest.fn(async () => false),
            getRetroactiveSendConfig: jest.fn(async () => ({ sendIntervalMinutes: 3, ruleOrder: ["end"] })),
            readCaregiverSource: jest.fn(async () => ({ client, branch: { id: branchId, name: "QA-branch" }, schedules: [schedule] })),
            readClientAutomationSettings: jest.fn(async () => ({ status: "available", rules: activeRules })),
        };
        const templates = { resolve: jest.fn(async () => ({ content: "{{clientName}} {{serviceEndDate}}", requiredVariableKeys: [] })) };
        const recipients = new MessageTriggerRecipientResolverService(sources as never, templates as never, rules as never);
        const jobs = {
            findQuietHeldClientJobs: jest.fn().mockResolvedValue([]),
            findForClientAutomationReview: jest.fn(async () => rows),
            upsertPendingForRuleGeneration: jest.fn(async (job: MessageTriggerJobEntity, _generation?: Date, _stale?: boolean,
                _preserve?: boolean, _tx?: unknown, pendingOccurrence?: MessageTriggerJobEntity) => {
                const previous = rows.find((row) => row.dedupeKey === job.dedupeKey);
                if (previous) {
                    const retry = pendingOccurrence ? { attempts: previous.attempts, nextAttemptAt: previous.nextAttemptAt } : {};
                    Object.assign(previous, job, { id: previous.id }, retry); return previous;
                }
                const saved = Object.assign(job, { id: `saved-${rows.length}`, canceledByUser: false }); rows.push(saved); return saved;
            }),
        };
        const gate = { bindMaterialization: jest.fn() };
        const lock = { runExclusive: async (_branchId: string, work: (transaction: typeof tx) => Promise<unknown>) => {
            const before = rows.map((row) => Object.assign(Object.create(MessageTriggerJobEntity.prototype) as typeof row, row));
            try { return await work(tx); } catch (error) { rows.splice(0, rows.length, ...before); throw error; }
        } };
        const service = new MessageTriggerService(tx as never, {} as never, { isApproved: async () => true } as never, rules as never, jobs as never,
            {} as never, {} as never, {} as never, undefined, undefined,
            { getTriggerDispatchEnabled: async () => true } as never, lock as never, sources as never, gate as never,
            undefined, undefined, recipients, templates as never, { refreshPendingQuietAttempt: jest.fn() } as never);
        const seed = (selected = endRule, changes: Partial<MessageTriggerJobEntity> & { canceledByUser?: boolean } = {}) => {
            const recipe = buildClientMessageRecipe(selected, client, new Date())!;
            const job = Object.assign(MessageTriggerJobEntity.create(recipe), { id: `seed-${rows.length}`, canceledByUser: false }, changes);
            rows.push(job); return job;
        };
        return { client, schedule, rule, endRule, createdRule, careRule, activeRules, rows, tx, jobs, sources, recipients, gate, service, seed };
    }

    function dispatchFixture() {
        const f = fixture();
        const intents: Array<Record<string, unknown>> = [];
        const events: string[] = [];
        const acceptance = new Set<string>();
        const id = (n: number) => `98000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
        const find = (where: Record<string, unknown>) => f.rows.find((row) => row["id"] === where["id"]
            && (!where["branchId"] || row["branchId"] === where["branchId"]) && (!where["status"] || row["status"] === where["status"])
            && (!where["claimToken"] || row["claimToken"] === where["claimToken"]));
        const raw = jest.fn(async (sql: Prisma.Sql) => {
            const query = sql.sql, values = sql.values;
            if (query.includes("SET next_attempt_at = clock_timestamp()")) {
                const intent = intents.find((row) => values.includes(row["dedupeKey"] as string) && row["status"] === "failed");
                if (!intent) return [];
                Object.assign(intent, { nextAttemptAt: new Date(Date.now() + 600_000), updatedAt: new Date() });
                events.push("intent-leased");
                return [{ id: intent["id"], scheduled_for: intent["scheduledFor"], updated_at: intent["updatedAt"] }];
            }
            if (query.includes("WITH candidate_job AS MATERIALIZED")) {
                const expected = query.includes("job.status = 'needs_setup'") ? "needs_setup" : "pending";
                const row = f.rows.find((row) => values.includes(row.id) && values.includes(row.branchId!) && row.status === expected);
                if (!row) return [];
                if (query.includes("cancel_reason = NULL")) row.cancelReason = null;
                row.markProcessing(`claim-${row.id}`, values.find((value) => value instanceof Date) as Date);
                events.push(`claimed-${expected}`);
                return [{ id: row.id, claim_token: row.claimToken }];
            }
            if (query.includes('UPDATE "message_trigger_job" AS job')) {
                const row = f.rows.find((row) => values.includes(row["id"]) && values.includes(row["claimToken"]!)
                    && row["status"] === "processing" && !row["canceledByUser"] && !acceptance.has(row["id"]));
                if (!row) return [];
                const operator = query.includes("WHEN job.cancel_reason IS NOT NULL THEN 'needs_setup'") && row.cancelReason !== null;
                Object.assign(row, { status: operator ? "needs_setup" : "pending", claimToken: null, processingDeadlineAt: null });
                events.push("claim-released"); return [{ id: row["id"] }];
            }
            if (query.includes("SELECT status,")) {
                events.push("claim-locked");
                const row = f.rows.find((row) => values.includes(row["id"]));
                return row ? [{ status: row["status"], claim_token: row["claimToken"], branch_id: row["branchId"], rule_id: row["ruleId"],
                    client_id: row["clientId"], employee_schedule_id: row["employeeScheduleId"], recipient_type: row["recipientType"],
                    template_key: row["templateKey"], payload: structuredClone(row["payload"]) }] : [];
            }
            if (query.includes("SET status = 'dispatching'")) {
                const row = f.rows.find((row) => values.includes(row["id"]) && values.includes(row["claimToken"]!) && row["status"] === "processing");
                if (!row) return [];
                row["status"] = "dispatching"; events.push("dispatch-authorized"); return [{ id: row["id"] }];
            }
            if (query.includes('FROM "client"')) events.push("client-source-locked");
            return [{ id: 7 }];
        });
        const db = Object.assign(f.tx, {
            $queryRaw: raw,
            $executeRaw: jest.fn(async () => { events.push("branch-locked"); return 1; }),
            $transaction: async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> => work(db as never),
            service_record_case: { findUnique: jest.fn(async () => null), findMany: jest.fn().mockResolvedValue([]) },
            message_trigger_rule: { findUnique: jest.fn(async () => ({ id: MESSAGE_AUTOMATION_INTENT_RULE_ID })) },
            branch: { findUnique: jest.fn(async () => ({ smsSenderApprovalStatus: "approved" })) },
        });
        const reconcileUpdate = f.tx.message_trigger_job.updateMany;
        Object.assign(db.message_trigger_job, {
            findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => structuredClone(find(where) ?? null)),
            findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
                events.push("binding-read"); return structuredClone(find(where) ?? null);
            }),
            findMany: jest.fn(async ({ where }: { where: Prisma.message_trigger_jobWhereInput }) => {
                if (!where["OR"]) return []; // No consent records: exercise the existing real legacy authority path.
                events.push("outstanding-intents-read");
                return intents.filter((row) => row["branchId"] === where["branchId"] && row["clientId"] === where["clientId"]
                    && row["status"] === "failed" && row["cancelReason"] === MESSAGE_AUTOMATION_INTENT_RETRY_REASON && !row["canceledByUser"]);
            }),
            upsert: jest.fn(async ({ create }: { create: Record<string, unknown> }) => {
                const existing = intents.find((row) => row["dedupeKey"] === create["dedupeKey"]);
                if (existing) return existing;
                const row = { ...structuredClone(create), id: id(900 + intents.length), updatedAt: new Date() };
                intents.push(row); return row;
            }),
            deleteMany: jest.fn(async ({ where }: { where: { id: string } }) => {
                const index = intents.findIndex((row) => row["id"] === where["id"]);
                if (index < 0) return { count: 0 }; intents.splice(index, 1); return { count: 1 };
            }),
            updateMany: jest.fn(async (input: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                if (typeof input.where["id"] !== "string" || input.where["dedupeKey"] !== undefined) return reconcileUpdate(input as never);
                const row = find(input.where); if (!row) return { count: 0 };
                Object.assign(row, structuredClone(input.data)); return { count: 1 };
            }),
        });
        const repository = new SbMessageTriggerJobRepository(db as never);
        const jobs = Object.assign(f.jobs, {
            findOutstandingDateIntents: repository.findOutstandingDateIntents.bind(repository),
            releaseProcessingForDateRefresh: jest.fn(repository.releaseProcessingForDateRefresh.bind(repository)),
            claimNeedsSetupWithRuleFence: jest.fn(repository.claimNeedsSetupWithRuleFence.bind(repository)),
            claimPendingWithRuleFence: jest.fn(repository.claimPendingWithRuleFence.bind(repository)),
            findByIdInBranch: async (_branch: string, jobId: string) => {
                const row = find({ id: jobId, branchId: _branch });
                return row ? Object.assign(Object.create(MessageTriggerJobEntity.prototype), structuredClone(row)) as MessageTriggerJobEntity : null;
            },
            hasNewerClientRuleSibling: jest.fn(async () => false),
            update: jest.fn(async (job: MessageTriggerJobEntity) => {
                const row = find({ id: job.id, claimToken: job.claimToken });
                if (!row || !["processing", "dispatching"].includes(row.status)) throw new Error("Claim lost"); Object.assign(row, structuredClone(job)); return job;
            }),
        });
        f.jobs.upsertPendingForRuleGeneration.mockImplementation(async (job: MessageTriggerJobEntity) => {
            const row = f.rows.find((row) => row["dedupeKey"] === job.dedupeKey);
            if (row) { Object.assign(row, job, { id: row["id"] }); return row; }
            const saved = Object.assign(job, { id: id(101 + f.rows.length), canceledByUser: false }); f.rows.push(saved); return saved;
        });
        const rules = { findAll: async () => f.activeRules, findByIdIncludingGlobal: async (_branch: string, ruleId: string) => f.activeRules.find((rule) => rule.id === ruleId) ?? null };
        const lock = new MessageAutomationBranchLockService(db as never);
        const authority = new AgentAutomationJobAuthorityService(new AgentAutomationAuthorityService(new AgentAutomationRecordStoreService(lock)),
            f.sources as never, {} as never, undefined, f.recipients);
        const gate = new AgentAutomationDeliveryGateService(db as never, lock, authority);
        const provider = jest.fn<Promise<boolean>, [unknown]>().mockResolvedValue(true);
        const snapshot = { snapshotHash: "synthetic-frozen" };
        const delivery = {
            resolveCanonicalDeliverySnapshot: async (job: MessageTriggerJobEntity) => {
                if (job.templateKey !== MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE) {
                    return f.activeRules.find((rule) => rule.id === job.ruleId)?.eventType === MessageTriggerEventType.SERVICE_END
                        ? { ...snapshot, message: `${f.client.name} ${f.client.endDate.toISOString()}`, receiver: f.client.phone }
                        : snapshot;
                }
                const set = await f.recipients.resolve(branchId, 7, [f.careRule], db as never);
                const recipient = set.recipients.find((row) => row.employeeScheduleId === job.employeeScheduleId);
                return { ...snapshot, message: recipient?.body, receiver: recipient?.recipe?.recipientPhone };
            },
            prepareJob: jest.fn(async (job: MessageTriggerJobEntity): Promise<SmsTriggerDeliveryPreparation | null> => {
                if (!await gate.consumePreparation(job)) return null;
                const currentSnapshot = await delivery.resolveCanonicalDeliverySnapshot(job);
                const serializedSnapshot = JSON.stringify(currentSnapshot);
                job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = serializedSnapshot;
                return { snapshot: currentSnapshot, serializedSnapshot } as SmsTriggerDeliveryPreparation;
            }),
            sendPreparedJob: async (job: MessageTriggerJobEntity, preparation: SmsTriggerDeliveryPreparation) => {
                await gate.consumeDispatch(job, preparation); events.push("provider"); return provider(preparation.snapshot);
            },
        };
        Object.assign(f.service, { prisma: db, ruleRepository: rules, deliveryService: delivery,
            messageAutomationBranchLockService: lock, automationDeliveryGate: gate,
            messageAutomationActivationService: { getTriggerDispatchEnabled: async () => true, assertTriggerDispatchEnabled: async () => undefined } });
        Object.assign(f.sources, { hasTriggerSchema: async () => true });
        Object.assign(f.service, {
            messageSenderApprovalService: { getApprovedBranchIds: async () => new Set([branchId]) },
            messageLogRepository: { findSentTriggerJobIdsSystemScope: async () => new Set() },
            getDispatchTimingPolicy: async () => ({ pastExpiryHours: 24, processingReclaimMinutes: 10, dispatchCheckIntervalMinutes: 1 }),
        });
        type Fence = { kind: string };
        const core = f.service as unknown as {
            authorizeClaimedJobBeforePreparation: (job: MessageTriggerJobEntity) => Promise<Fence>;
            authorizeClaimedJobForDispatch: (job: MessageTriggerJobEntity, prepared: SmsTriggerDeliveryPreparation) => Promise<Fence>;
            persistPreparedDelivery: (job: MessageTriggerJobEntity) => Promise<boolean>;
        };
        const seed = (rule = f.endRule, changes: Partial<MessageTriggerJobEntity> = {}) => Object.assign(f.seed(rule, changes), { id: id(100 + f.rows.length) });
        const prepare = async (row: MessageTriggerJobEntity) => {
            row["markProcessing"](`claim-${row["id"]}`);
            const job = Object.assign(Object.create(MessageTriggerJobEntity.prototype) as MessageTriggerJobEntity, structuredClone(row));
            if ((await core.authorizeClaimedJobBeforePreparation(job)).kind !== "allow") return null;
            const preparation = await delivery.prepareJob(job); if (!preparation) return null;
            expect(await core.persistPreparedDelivery(job)).toBe(true);
            return { job, preparation };
        };
        const authorize = async (prepared: NonNullable<Awaited<ReturnType<typeof prepare>>>) => {
            const result = await core.authorizeClaimedJobForDispatch(prepared.job, prepared.preparation);
            if (result.kind !== "allow") return false;
            prepared.job.markDispatchAuthorized(); return true;
        };
        const confirm = async (dateScope = scope, owner = { branchId, clientId: 7 }, endDate = "2026-11-25Z") => {
            await db.$transaction(async (tx) => {
                await lockServiceRecordWriteSet(tx, owner);
                if (owner.branchId === branchId && owner.clientId === 7) {
                    f.client.endDate = new Date(endDate);
                    if (dateScope.scheduleIds.includes(f.schedule.id)) f.schedule.endDate = new Date(f.client.endDate);
                }
                await persistClientDateMessageAutomationIntent(tx, { ...owner, confirmation: "confirm-1", dateScope, intentAt: new Date() });
            });
            events.push("confirmation-committed");
        };
        return { ...f, jobs, db, intents, events, acceptance, core, provider, delivery, prepare, authorize, confirm, seed };
    }

    function collisionWorker(f: ReturnType<typeof dispatchFixture>) {
        const worker = new MessageAutomationIntentService(f.db as never, f.service, {} as never, {} as never);
        const intent = f.intents[0]!;
        const write = jest.mocked(f.db.message_trigger_job.updateMany);
        const apply = write.getMockImplementation()!;
        write.mockImplementation(async (input) => {
            if (input.where["id"] === intent["id"] && input.where["ruleId"] === MESSAGE_AUTOMATION_INTENT_RULE_ID
                && input.where["scheduledFor"] === intent["scheduledFor"] && input.where["updatedAt"] === intent["updatedAt"]) {
                Object.assign(intent, input.data); return { count: 1 };
            }
            return apply(input);
        });
        return { intent, fulfill: () => worker.fulfillClientDateIntent({ branchId, clientId: 7, dedupeKey: String(intent["dedupeKey"]),
            intentAt: intent["scheduledFor"] as Date, dateScope: scope }) };
    }

    it("drains a legacy canceled-key revert without suppressing independent current-date delivery", async () => {
        const f = dispatchFixture();
        f.client.startDate = new Date("2026-10-10Z");
        f.client.endDate = new Date("2026-10-25Z");
        f.sources.getMessagePolicyEnabled.mockResolvedValue(true);
        Object.assign((f.service as unknown as { messageSenderApprovalService: object }).messageSenderApprovalService,
            { isApproved: async () => true });
        Object.assign((f.service as unknown as { ruleRepository: object }).ruleRepository,
            { findActiveByEventTypes: async () => [f.endRule] });
        const original = f.seed();
        Object.assign(f.jobs, { cancelPendingForRuleGeneration: async (_branch: string, id: string, _generation: Date, _stale: boolean, reason: string) => {
            expect(id).toBe(f.endRule.id); original.cancel(reason); return 1;
        } });
        await f.service.syncClientRulesForClient(branchId, 7, true);
        expect(original).toMatchObject({ status: "canceled", cancelReason: "Client data changed" });
        const oldHistory = structuredClone(original);
        const operator = f.rows.find((row) => row.status === "pending")!;
        expect(operator.payload.catchUp?.originalScheduledFor).toBe("2026-10-25T01:30:00.000Z");
        operator.markNeedsSetup("QA-operator");
        f.client.endDate = new Date("2026-11-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        const operatorBefore = structuredClone(operator);
        const obsolete = f.seed(f.endRule, { dedupeKey: "QA-obsolete-sibling" });
        const independent = f.rule("independent");
        f.activeRules.push(independent);
        const independentStale = f.seed(independent);
        const fresh = f.seed(f.createdRule), freshBefore = structuredClone(fresh);
        await f.confirm(scope, { branchId, clientId: 7 }, "2026-10-25Z");
        const recovery = collisionWorker(f);
        await expect(recovery.fulfill()).resolves.toBe(true);
        expect(f.intents).toEqual([]);
        expect(original).toEqual(oldHistory);
        expect(operator).toEqual(operatorBefore);
        expect(fresh).toEqual(freshBefore);
        expect(obsolete.status).toBe("canceled");
        expect(independentStale.status).toBe("canceled");
        expect(f.rows.filter(row => row.ruleId === f.endRule.id && row.status === "pending")).toEqual([]);
        const current = f.rows.find(row => row.ruleId === independent.id && row.status === "pending")!;
        expect(current.payload.catchUp?.originalScheduledFor).toBe("2026-10-25T01:30:00.000Z");
        jest.setSystemTime(current.scheduledFor);
        const due = (await f.prepare(current))!;
        expect(due).not.toBeNull();
        expect(await f.authorize(due)).toBe(true);
        await f.delivery.sendPreparedJob(due.job, due.preparation);
        expect(f.provider).toHaveBeenCalledTimes(1);
        expect(f.provider).toHaveBeenCalledWith(expect.objectContaining({message: "QA-synthetic 2026-10-25T00:00:00.000Z"}));
        jest.setSystemTime(obsolete.scheduledFor);
        for (const row of f.rows.filter(job => job.ruleId === f.endRule.id && job.status === "pending" && job.scheduledFor <= new Date())) {
            const staleDue = await f.prepare(row);
            if (staleDue && await f.authorize(staleDue)) await f.delivery.sendPreparedJob(staleDue.job, staleDue.preparation);
        }
        expect(f.provider).toHaveBeenCalledTimes(1);
    });

    it("keeps the intent retryable with a stale processing sibling despite a permanent operator collision", async () => {
        const f = dispatchFixture();
        const history = f.seed(f.endRule, {status: "canceled", cancelReason: "Client data changed"});
        const historyBefore = structuredClone(history);
        f.client.endDate = new Date("2026-11-25Z");
        const operator = f.seed(f.endRule, {status: "needs_setup", cancelReason: "QA-operator"});
        const operatorBefore = structuredClone(operator);
        const sibling = f.seed(f.endRule, {dedupeKey: "QA-processing-sibling"});
        const preparation = (await f.prepare(sibling))!;
        expect(preparation).not.toBeNull();
        await f.confirm(scope, {branchId, clientId: 7}, "2026-11-20Z");
        const recovery = collisionWorker(f);
        await expect(recovery.fulfill()).rejects.toThrow("processing reservation");
        expect(f.intents).toHaveLength(1);
        expect((recovery.intent["nextAttemptAt"] as Date).getTime()).toBeGreaterThan(Date.now());
        expect(sibling.status).toBe("processing");
        expect(await f.authorize(preparation)).toBe(false);
        expect(sibling.status).toBe("pending");
        jest.setSystemTime((recovery.intent["nextAttemptAt"] as Date).getTime() + 1);
        await expect(recovery.fulfill()).resolves.toBe(true);
        expect(f.intents).toEqual([]);
        expect(sibling.status).toBe("canceled");
        expect(history).toEqual(historyBefore);
        expect(operator).toEqual(operatorBefore);
        expect(f.provider).not.toHaveBeenCalled();
    });

    it.each([true, false])("handles a same-key ordinary destination with source drift=%s during an operator collision", async (drifted) => {
        const f = fixture();
        const operator = f.seed(f.endRule, {status: "needs_setup", cancelReason: "QA-operator"});
        const before = structuredClone(operator);
        f.client.endDate = new Date("2026-11-25Z");
        const destination = f.seed(f.endRule);
        if (drifted) destination.recipientPhone = "01000000099";
        const destinationBefore = structuredClone(destination);
        await expect(f.service.reconcileServiceRecordDateRules(branchId, 7, scope)).resolves.toBeUndefined();
        expect(operator).toEqual(before);
        expect(f.rows).toEqual([operator, destination]);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        if (drifted) {
            expect(destination).toMatchObject({id: destinationBefore.id, dedupeKey: destinationBefore.dedupeKey,
                status: "canceled", cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON});
        } else {
            expect(destination).toEqual(destinationBefore);
        }
    });

    it("keeps a movable operator intent retryable when its exact transition CAS loses", async () => {
        const f = dispatchFixture();
        const operator = f.seed(f.endRule, {status: "needs_setup", cancelReason: "QA-operator"});
        f.client.endDate = new Date("2026-11-25Z");
        const destination = f.seed(f.endRule, {status: "canceled", cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON});
        const before = structuredClone(operator);
        const destinationBefore = structuredClone(destination);
        const runTransaction = f.db.$transaction;
        f.db.$transaction = async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> => {
            const snapshot = f.rows.map(row => ({row, before: structuredClone(row)}));
            try { return await runTransaction(work); }
            catch (error) {
                for (const entry of snapshot) Object.assign(entry.row, entry.before);
                throw error;
            }
        };
        await f.confirm();
        const recovery = collisionWorker(f);
        const write = jest.mocked(f.db.message_trigger_job.updateMany);
        const apply = write.getMockImplementation()!;
        let failMove = true;
        write.mockImplementation(async (input) => {
            if (failMove && input.where["id"] === operator.id && input.where["status"] === "needs_setup") {
                expect(destination.dedupeKey).not.toBe(destinationBefore.dedupeKey);
                expect(destination.status).toBe("canceled");
                failMove = false; return {count: 0};
            }
            return apply(input);
        });
        await expect(recovery.fulfill()).rejects.toThrow("lost an operator reservation");
        expect(f.rows).toEqual([before, destinationBefore]);
        expect(f.intents).toHaveLength(1);
        expect((recovery.intent["nextAttemptAt"] as Date).getTime()).toBeGreaterThan(Date.now());
        jest.setSystemTime((recovery.intent["nextAttemptAt"] as Date).getTime() + 1);
        await expect(recovery.fulfill()).resolves.toBe(true);
        expect(f.intents).toEqual([]);
        expect(operator).toMatchObject({status: "needs_setup", cancelReason: "QA-operator",
            dedupeKey: destinationBefore.dedupeKey, scheduledFor: new Date("2026-11-25T01:30:00Z")});
        expect(destination.dedupeKey).not.toBe(destinationBefore.dedupeKey);
        expect({...destination, dedupeKey: destinationBefore.dedupeKey}).toEqual(destinationBefore);
        expect(f.provider).not.toHaveBeenCalled();
    });

    it("keeps a real needs_setup resend operator-only through date drift, intent drain and a due scan, then resends current content", async () => {
        const f = dispatchFixture();
        const reason = "QA-operator setup reason";
        const old = f.seed(f.endRule, { status: "needs_setup", cancelReason: reason });
        const originalKey = old.dedupeKey;
        const originalPrepare = f.delivery.prepareJob.getMockImplementation()!;
        f.delivery.prepareJob.mockImplementationOnce(async (job) => {
            const prepared = await originalPrepare(job);
            expect(old.status).toBe("processing"); expect(old.cancelReason).toBe(reason);
            await f.confirm();
            return prepared;
        });
        await f.service.resendNeedsSetupJob(branchId, old.id);
        expect(f.jobs.claimNeedsSetupWithRuleFence).toHaveBeenCalledTimes(1);
        expect(f.events).toContain("claimed-needs_setup");
        expect(old).toMatchObject({ status: "needs_setup", cancelReason: reason, claimToken: null, attempts: 0 });
        expect(f.provider).not.toHaveBeenCalled();
        const worker = new MessageAutomationIntentService(f.db as never, f.service, {} as never, {} as never);
        const intent = f.intents[0]!;
        expect(await worker.fulfillClientDateIntent({ branchId, clientId: 7, dedupeKey: String(intent["dedupeKey"]),
            intentAt: intent["scheduledFor"] as Date, dateScope: scope })).toBe(true);
        expect(f.intents).toEqual([]);
        expect(old).toMatchObject({ status: "needs_setup", cancelReason: reason, attempts: 0 });
        expect(old.dedupeKey).not.toBe(originalKey);
        expect(old.scheduledFor).toEqual(new Date("2026-11-25T01:30:00Z"));
        expect(f.rows).toHaveLength(1);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        const reconciled = structuredClone(old);
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(old).toEqual(reconciled);
        jest.setSystemTime(new Date("2026-11-25T01:31:00Z"));
        const due = jest.fn(async () => f.rows.filter((row) => row.status === "pending"
            && row.scheduledFor <= new Date() && (!row.nextAttemptAt || row.nextAttemptAt <= new Date())));
        Object.assign(f.jobs, { cancelOrphanedPending: async () => undefined,
            findDueDispatchBranchIds: async () => [branchId], consumeDispatchSlotsAndFindDueJobs: due });
        Object.assign(f.service, { reclaimStaleProcessingJobs: async () => undefined,
            recoverApprovedBranches: async () => undefined, processStaleRuleRebuilds: async () => undefined });
        f.sources.getMessagePolicyEnabled.mockResolvedValue(true);
        await f.service.dispatchDueJobs();
        expect(due).toHaveBeenCalledTimes(1);
        expect(f.provider).not.toHaveBeenCalled();
        expect(old).toMatchObject({ status: "needs_setup", cancelReason: reason, attempts: 0 });
        expect(await f.service.resendNeedsSetupJob(branchId, old.id)).toMatchObject({ status: "sent" });
        expect(f.provider).toHaveBeenCalledTimes(1);
        expect(f.provider).toHaveBeenCalledWith(expect.objectContaining({ message: "QA-synthetic 2026-11-25T00:00:00.000Z" }));
        expect(f.jobs.claimNeedsSetupWithRuleFence).toHaveBeenCalledTimes(2);
        expect(f.jobs.claimPendingWithRuleFence).not.toHaveBeenCalled();
    });

    it.each(["wrong-token", "sent", "canceled", "dispatching", "provider-uncertain"])("keeps a real resend claim safe after date drift and %s", async (mode) => {
        const f = dispatchFixture();
        const old = f.seed(f.endRule, { status: "needs_setup", cancelReason: "QA-setup" });
        let protectedRow: unknown;
        const update = f.jobs.update.getMockImplementation()!;
        f.jobs.update.mockImplementation(async (job) => {
            const written = await update(job);
            if (job.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE]) {
                await f.confirm();
                if (mode === "wrong-token") old.claimToken = "new-owner";
                else if (mode === "provider-uncertain") f.acceptance.add(old.id);
                else old.status = mode as MessageTriggerJobEntity["status"];
                protectedRow = structuredClone(old);
            }
            return written;
        });
        await f.service.resendNeedsSetupJob(branchId, old.id);
        expect(f.events).toContain("claimed-needs_setup");
        expect(old).toEqual(protectedRow);
        expect(f.events).not.toContain("claim-released");
        expect(f.provider).not.toHaveBeenCalled();
        expect(old.attempts).toBe(0);
    });

    it("drains a date revert into canceled history while keeping the real resend operator-only", async () => {
        const f = dispatchFixture();
        const canceled = f.seed();
        const originalKey = canceled.dedupeKey;
        const worker = new MessageAutomationIntentService(f.db as never, f.service, {} as never, {} as never);
        const drain = async () => {
            const intent = f.intents[0]!;
            expect(await worker.fulfillClientDateIntent({ branchId, clientId: 7, dedupeKey: String(intent["dedupeKey"]),
                intentAt: intent["scheduledFor"] as Date, dateScope: scope })).toBe(true);
            expect(f.intents).toEqual([]);
        };
        await f.confirm();
        await drain();
        expect(canceled).toMatchObject({ status: "canceled", cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON });
        const history = structuredClone(canceled);
        const operator = f.rows.find((row) => row.ruleId === "end" && row.status === "pending")!;
        const reason = "QA-operator setup reason";
        operator.markNeedsSetup(reason);
        const originalPrepare = f.delivery.prepareJob.getMockImplementation()!;
        f.delivery.prepareJob.mockImplementationOnce(async (job) => {
            const prepared = await originalPrepare(job);
            expect(operator).toMatchObject({ status: "processing", cancelReason: reason });
            await f.confirm(scope, { branchId, clientId: 7 }, "2026-11-20Z");
            return prepared;
        });
        await f.service.resendNeedsSetupJob(branchId, operator.id);
        expect(f.events).toContain("claimed-needs_setup");
        expect(operator).toMatchObject({ status: "needs_setup", cancelReason: reason, claimToken: null, attempts: 0 });
        expect(f.provider).not.toHaveBeenCalled();
        await drain();
        expect(operator).toMatchObject({ dedupeKey: originalKey, status: "needs_setup", cancelReason: reason,
            scheduledFor: new Date("2026-11-20T01:30:00Z"), attempts: 0 });
        expect(canceled.dedupeKey).not.toBe(originalKey);
        expect({ ...canceled, dedupeKey: originalKey }).toEqual(history);
        expect(f.rows).toHaveLength(2);
        expect(f.rows.filter((row) => row.status === "pending")).toEqual([]);
        const before = structuredClone(f.rows);
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(f.rows).toEqual(before);

        jest.setSystemTime(new Date("2026-11-20T01:31:00Z"));
        const due = jest.fn(async () => f.rows.filter((row) => row.status === "pending"
            && row.scheduledFor <= new Date() && (!row.nextAttemptAt || row.nextAttemptAt <= new Date())));
        Object.assign(f.jobs, { cancelOrphanedPending: async () => undefined,
            findDueDispatchBranchIds: async () => [branchId], consumeDispatchSlotsAndFindDueJobs: due });
        Object.assign(f.service, { reclaimStaleProcessingJobs: async () => undefined,
            recoverApprovedBranches: async () => undefined, processStaleRuleRebuilds: async () => undefined });
        f.sources.getMessagePolicyEnabled.mockResolvedValue(true);
        await f.service.dispatchDueJobs();
        expect(due).toHaveBeenCalledTimes(1);
        expect(f.provider).not.toHaveBeenCalled();
        expect(operator).toMatchObject({ status: "needs_setup", cancelReason: reason, attempts: 0 });
        expect(await f.service.resendNeedsSetupJob(branchId, operator.id)).toMatchObject({ status: "sent" });
        expect(f.provider).toHaveBeenCalledTimes(1);
        expect(f.provider).toHaveBeenCalledWith(expect.objectContaining({ message: "QA-synthetic 2026-11-20T00:00:00.000Z" }));
        expect(f.jobs.claimPendingWithRuleFence).not.toHaveBeenCalled();
    });

    it("moves an operator reservation into date-change history without suppressing an independent rule", async () => {
        const f = dispatchFixture();
        const operator = f.seed(f.endRule, { status: "needs_setup", cancelReason: "QA-setup" });
        f.client.endDate = new Date("2026-11-25Z");
        const destination = f.seed(f.endRule, { status: "canceled", cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON });
        f.client.endDate = new Date("2026-11-20Z");
        const independent = f.rule("independent"); f.activeRules.push(independent);
        await f.confirm();
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(operator).toMatchObject({ status: "needs_setup", cancelReason: "QA-setup", attempts: 0 });
        expect(f.rows.filter((row) => row.ruleId === "end")).toEqual([operator, destination]);
        expect(destination.status).toBe("canceled");
        expect(destination.dedupeKey).not.toBe(operator.dedupeKey);
        const automatic = f.rows.find((row) => row.ruleId === independent.id)!;
        expect(automatic.status).toBe("pending");
        jest.setSystemTime(automatic.scheduledFor);
        // Only the independent rule is eligible for the automatic claim.
        const prepared = (await f.prepare(automatic))!;
        expect(await f.authorize(prepared)).toBe(true);
        await f.delivery.sendPreparedJob(prepared.job, prepared.preparation);
        expect(f.provider).toHaveBeenCalledTimes(1);
        expect(operator.status).toBe("needs_setup");
    });

    it("protects an approval-canceled date destination from an operator reservation move", async () => {
        const f = dispatchFixture();
        const operator = f.seed(f.endRule, { status: "needs_setup", cancelReason: "QA-setup" });
        f.client.endDate = new Date("2026-11-25Z");
        const canceled = f.seed(f.endRule, { status: "canceled", cancelReason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON });
        const before = structuredClone(f.rows);
        const persist = jest.spyOn(f.service as unknown as { persistPendingJob: () => Promise<boolean> }, "persistPendingJob");

        for (let attempt = 0; attempt < 2; attempt++) {
            await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        }
        expect(persist).not.toHaveBeenCalled();
        expect(f.rows).toEqual(before);
        expect(f.rows).toEqual([operator, canceled]);
        expect(f.rows.filter((row) => row.status === "pending")).toHaveLength(0);
        await expect(f.service.dispatchPendingJobNow(canceled.id, { expectedBranchId: branchId })).resolves.toMatchObject({ status: "canceled" });
        expect(f.provider).not.toHaveBeenCalled();
    });

    it.each([false, true])("keeps an ordinary date destination canceled (previous catch-up key=%s)", async (catchUp) => {
        const f = dispatchFixture();
        const canceled = f.seed(f.endRule, { status: "canceled", cancelReason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON });
        if (catchUp) {
            const originalScheduledFor = canceled.scheduledFor.toISOString();
            canceled.scheduledFor = new Date("2026-11-21T01:30:00Z");
            canceled.dedupeKey = buildMessageRecipeDedupeKey(canceled.ruleId, "client:7", canceled.scheduledFor, canceled.recipientType);
            canceled.payload.catchUp = { originalScheduledFor, batchId: "prior", sequence: 1, intervalMinutes: 3, predecessorDedupeKey: null };
        }
        const before = structuredClone(canceled);
        const persist = jest.spyOn(f.service as unknown as { persistPendingJob: () => Promise<boolean> }, "persistPendingJob");
        for (let attempt = 0; attempt < 2; attempt++) {
            await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        }
        expect(persist).not.toHaveBeenCalled();
        expect(f.rows).toEqual([before]);
        expect(f.rows.filter((row) => row.status === "pending")).toHaveLength(0);
        await expect(f.service.dispatchPendingJobNow(canceled.id, { expectedBranchId: branchId })).resolves.toMatchObject({ status: "canceled" });
        expect(f.provider).not.toHaveBeenCalled();
    });

    it.each(["future", "catch-up"])("keeps the old occurrence canceled after approval and two catch-up re-keys, then sends a distinct %s occurrence", async (kind) => {
        const f = dispatchFixture();
        f.activeRules.splice(1);
        const old = f.seed();
        const originalScheduledFor = old.scheduledFor.toISOString();
        old.scheduledFor = new Date("2026-11-20T04:30:00Z");
        old.dedupeKey = buildMessageRecipeDedupeKey(old.ruleId, "client:7", old.scheduledFor, old.recipientType);
        old.payload.catchUp = { originalScheduledFor, batchId: "old-batch", sequence: 1, intervalMinutes: 3, predecessorDedupeKey: null };
        old.cancel(MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON);
        const before = structuredClone(old);

        const isApproved = jest.fn().mockResolvedValue(false);
        Object.assign(f.service["messageSenderApprovalService"], { isApproved });
        Object.assign(f.service["ruleRepository"], { findActiveByEventTypes: async () => f.activeRules });
        f.sources.getMessagePolicyEnabled.mockResolvedValue(true);
        const lookup = jest.spyOn(f.db.message_trigger_job as unknown as {
            findFirst: (query: { where: Prisma.message_trigger_jobWhereInput }) => Promise<unknown>;
        }, "findFirst");
        const read = lookup.getMockImplementation()!;
        lookup.mockImplementation(async (query) => {
            const { where } = query;
            if (where.status !== "canceled") return read(query);
            if (where.ruleId !== old.ruleId) return null;
            const clauses = where.OR!;
            expect(where).toMatchObject({ status: "canceled", branchId, clientId: 7, ruleId: old.ruleId, employeeScheduleId: null,
                recipientType: old.recipientType, cancelReason: old.cancelReason, dedupeKey: { not: expect.any(String) } });
            expect(where.dedupeKey).not.toEqual({ not: old.dedupeKey });
            return clauses.some((clause) => clause.payload && "equals" in clause.payload
                && clause.payload.equals === old.payload.catchUp?.originalScheduledFor) ? old : null;
        });
        const findUnique = jest.spyOn(f.db.message_trigger_job as unknown as {
            findUnique: (query: { where: Prisma.message_trigger_jobWhereUniqueInput }) => Promise<unknown>;
        }, "findUnique");
        const readUnique = findUnique.getMockImplementation()!;
        findUnique.mockImplementation(async (query) => {
            const { dedupeKey } = query.where;
            if (typeof dedupeKey !== "string") return readUnique(query);
            return structuredClone(f.rows.find((row) => row.dedupeKey === dedupeKey) ?? null);
        });
        const queryRaw = f.db.$queryRaw as unknown as jest.Mock<Promise<unknown[]>, [Prisma.Sql]>;
        const raw = queryRaw.getMockImplementation()!;
        const insert = jest.fn();
        queryRaw.mockImplementation(async (sql) => {
            if (sql.sql.includes("SELECT id, branch_id, jobs_stale")) {
                const rule = f.activeRules.find((rule) => sql.values.includes(rule.id))!;
                return [{ id: rule.id, branch_id: branchId, jobs_stale: false, updated_at: rule.updatedAt }];
            }
            if (sql.sql.includes('INSERT INTO "message_trigger_job"')) {
                const [, ruleId, scheduledFor, , , , , , dedupeKey, payload] = sql.values;
                if (f.rows.some((row) => row.dedupeKey === dedupeKey)) return [];
                insert(ruleId);
                const rule = f.activeRules.find((rule) => rule.id === ruleId)!;
                const job = f.seed(rule, { scheduledFor: scheduledFor as Date, dedupeKey: String(dedupeKey), payload: JSON.parse(String(payload)) });
                return [{ id: job.id, status: job.status, branch_id: job.branchId, client_id: job.clientId, rule_id: job.ruleId,
                    recipient_type: job.recipientType, template_key: job.templateKey, payload: job.payload, dedupe_key: job.dedupeKey,
                    scheduled_for: job.scheduledFor, created_at: job.createdAt, updated_at: job.updatedAt, recipient_phone: job.recipientPhone,
                    employee_schedule_id: null, sent_at: null, canceled_at: null, cancel_reason: null, attempts: 0, next_attempt_at: null,
                    claim_token: null, processing_deadline_at: null }];
            }
            return raw(sql);
        });
        const repo = new SbMessageTriggerJobRepository(f.db as never);
        f.jobs.upsertPendingForRuleGeneration.mockImplementation(repo.upsertPendingForRuleGeneration.bind(repo) as never);

        jest.setSystemTime(new Date("2026-11-21T01:30:00Z"));
        const sync = (preserveExisting: boolean) => f.service.syncClientRulesForClient(branchId, 7, true, false,
            { preserveExisting, stableBatchAt: new Date() });
        await sync(true);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        isApproved.mockResolvedValue(true);
        await sync(true);
        jest.setSystemTime(new Date("2026-11-21T01:31:00Z"));
        await sync(true);
        const attempted = f.jobs.upsertPendingForRuleGeneration.mock.calls.map(([job]) => job);
        expect(attempted).toHaveLength(2);
        expect(new Set(attempted.map((job) => job.dedupeKey)).size).toBe(2);
        for (const job of attempted) {
            expect(job.dedupeKey).not.toBe(old.dedupeKey);
            expect(job.payload.catchUp?.originalScheduledFor).toBe(originalScheduledFor);
        }
        expect(insert).not.toHaveBeenCalled();
        expect(f.rows).toEqual([before]);
        await expect(f.service.dispatchPendingJobNow(old.id, { expectedBranchId: branchId })).resolves.toMatchObject({ status: "canceled" });
        expect(f.provider).not.toHaveBeenCalled();

        const independent = kind === "catch-up" ? f.rule("independent") : f.endRule;
        if (kind === "catch-up") f.activeRules.push(independent);
        else f.client.endDate = new Date("2026-11-25Z");
        await sync(true);
        await sync(true);
        expect(insert).toHaveBeenCalledTimes(1);
        expect(insert).toHaveBeenCalledWith(independent.id);
        const pending = f.rows.filter((row) => row.status === "pending");
        expect(pending).toHaveLength(1);
        const next = pending[0]!;
        jest.setSystemTime(next.scheduledFor);
        await expect(f.service.dispatchPendingJobNow(next.id, { expectedBranchId: branchId })).resolves.toMatchObject({ status: "sent" });
        expect(f.provider).toHaveBeenCalledTimes(1);
        if (kind === "catch-up") expect(next.payload.catchUp).toMatchObject({ sequence: 1, predecessorDedupeKey: null });
        expect(old).toEqual(before);
    });

    it("refreshes only the exact operator row alongside protected history without creating automatic work", async () => {
        const f = fixture();
        f.client.endDate = new Date("2026-11-15Z");
        const history = f.seed(f.endRule, { status: "failed", attempts: 3 });
        const historyBefore = structuredClone(history);
        f.client.endDate = new Date("2026-11-20Z");
        const operator = f.seed(f.endRule, { status: "needs_setup", cancelReason: "QA-setup", attempts: 2 });
        const oldKey = operator.dedupeKey;
        f.client.endDate = new Date("2026-11-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(operator).toMatchObject({ status: "needs_setup", cancelReason: "QA-setup", attempts: 2,
            scheduledFor: new Date("2026-11-25T01:30:00Z") });
        expect(operator.dedupeKey).not.toBe(oldKey);
        expect(history).toEqual(historyBefore);
        expect(f.rows).toHaveLength(2);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    it("rejects a lost exact operator-row transition without creating an automatic replacement", async () => {
        const f = fixture();
        const operator = f.seed(f.endRule, { status: "needs_setup", cancelReason: "QA-setup" });
        const before = structuredClone(operator);
        f.client.endDate = new Date("2026-11-25Z");
        f.tx.message_trigger_job.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(f.service.reconcileServiceRecordDateRules(branchId, 7, scope)).rejects.toThrow("lost an operator reservation");
        expect(f.rows).toEqual([before]);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        expect(f.tx.message_trigger_job.updateMany).toHaveBeenCalledWith({
            where: { id: operator.id, branchId, clientId: 7, ruleId: f.endRule.id, status: "needs_setup",
                canceledByUser: false, cancelReason: "QA-setup", dedupeKey: operator.dedupeKey, employeeScheduleId: null,
                recipientType: operator.recipientType, templateKey: operator.templateKey, claimToken: null },
            data: { dedupeKey: expect.any(String), scheduledFor: new Date("2026-11-25T01:30:00Z"),
                recipientPhone: operator.recipientPhone, templateKey: operator.templateKey, payload: expect.any(Object) },
        });
    });

    it.each(["sent", "pending", "processing", "needs_setup", "task"])("isolates an operator move into a protected %s destination", async (status) => {
        const f = fixture();
        f.seed(f.endRule, { status: "needs_setup", cancelReason: "QA-setup" });
        f.client.endDate = new Date("2026-11-25Z");
        const destination = f.seed(f.endRule, { status: status === "task" ? "pending" : status as MessageTriggerJobEntity["status"] });
        if (status === "task") destination.payload.taskAutomationReference = { actionId: "reviewed" } as never;
        const before = structuredClone(f.rows);
        await expect(f.service.reconcileServiceRecordDateRules(branchId, 7, scope)).resolves.toBeUndefined();
        expect(f.rows).toEqual(before);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    it.each(["user", "other-reason", "legacy-sync", "task", "reserved", "manual", "other-schedule", "other-branch"])(
        "isolates an operator move into %s canceled history", async (mode) => {
            const f = fixture();
            f.seed(f.endRule, { status: "needs_setup", cancelReason: "QA-setup" });
            f.client.endDate = new Date("2026-11-25Z");
            const destination = f.seed(f.endRule, { status: "canceled", cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON });
            if (mode === "user") destination.canceledByUser = true;
            if (mode === "other-reason") destination.cancelReason = "SERVICE_RECORD_REVISION_SUPERSEDED";
            if (mode === "legacy-sync") destination.cancelReason = "Client data changed";
            if (mode === "task") destination.payload.taskAutomationReference = { actionId: "reviewed" } as never;
            if (mode === "reserved") Object.assign(destination.payload, { agentAutomationRecord: {} });
            if (mode === "manual") destination.ruleId = `${MANUAL_SMS_RULE_PREFIX}QA`;
            if (mode === "other-schedule") destination.employeeScheduleId = 92;
            if (mode === "other-branch") destination.branchId = "98000000-0000-4000-8000-000000000002";
            const before = structuredClone(f.rows);
            await expect(f.service.reconcileServiceRecordDateRules(branchId, 7, scope)).resolves.toBeUndefined();
            expect(f.rows).toEqual(before);
            expect(f.tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
            expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        },
    );

    it.each(["destination", "operator"])("rolls back canceled-key retirement if the %s fence is lost", async (lost) => {
        const f = fixture();
        f.seed(f.endRule, { status: "needs_setup", cancelReason: "QA-setup" });
        f.client.endDate = new Date("2026-11-25Z");
        const destination = f.seed(f.endRule, { status: "canceled", cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON });
        const before = structuredClone(f.rows);
        const update = f.tx.message_trigger_job.updateMany.getMockImplementation()!;
        if (lost === "operator") f.tx.message_trigger_job.updateMany.mockImplementationOnce(update);
        f.tx.message_trigger_job.updateMany.mockResolvedValueOnce({ count: 0 });
        await expect(f.service.reconcileServiceRecordDateRules(branchId, 7, scope)).rejects.toThrow(
            lost === "operator" ? "lost an operator reservation" : "lost a canceled reservation");
        expect(f.rows).toEqual(before);
        expect(f.tx.message_trigger_job.updateMany).toHaveBeenNthCalledWith(1, {
            where: { id: destination.id, branchId, clientId: 7, ruleId: f.endRule.id,
                status: "canceled", canceledByUser: false, cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON,
                dedupeKey: before[1]!.dedupeKey, employeeScheduleId: null, recipientType: destination.recipientType,
                templateKey: destination.templateKey, claimToken: destination.claimToken },
            data: { dedupeKey: `${before[1]!.dedupeKey}:superseded:${destination.id}` },
        });
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    it("holds an old occurrence after confirmation and a future intent lease, then authorizes the reconciled move", async () => {
        const f = dispatchFixture(); const old = f.seed();
        const prepared = (await f.prepare(old))!;
        expect(prepared).not.toBeNull();
        await f.confirm();
        let resume!: () => void;
        const paused = new Promise<void>((resolve) => { resume = resolve; });
        let leased!: () => void;
        const leaseObserved = new Promise<void>((resolve) => { leased = resolve; });
        const worker = new MessageAutomationIntentService(f.db as never, {
            reconcileServiceRecordDateRules: async () => { leased(); await paused; await f.service.reconcileServiceRecordDateRules(branchId, 7, scope); },
        } as never, {} as never, {} as never);
        const intent = f.intents[0]!;
        const recovery = worker.fulfillClientDateIntent({ branchId, clientId: 7, dedupeKey: String(intent["dedupeKey"]), intentAt: intent["scheduledFor"] as Date, dateScope: scope });
        await leaseObserved;
        expect(intent["nextAttemptAt"]).toEqual(new Date(Date.now() + 600_000));
        expect(await f.authorize(prepared)).toBe(false);
        expect(old.status).toBe("pending"); expect(old.claimToken).toBeNull();
        expect(f.provider).not.toHaveBeenCalled();
        expect(f.events.indexOf("confirmation-committed")).toBeLessThan(f.events.indexOf("intent-leased"));
        expect(f.events.indexOf("intent-leased")).toBeLessThan(f.events.indexOf("claim-released"));
        expect(f.events.lastIndexOf("client-source-locked")).toBeGreaterThan(f.events.indexOf("confirmation-committed"));
        expect(f.events.lastIndexOf("client-source-locked")).toBeLessThan(f.events.lastIndexOf("outstanding-intents-read"));
        resume(); expect(await recovery).toBe(true); expect(f.intents).toEqual([]);
        expect(old.status).toBe("canceled");
        const moved = f.rows.find((row) => row["ruleId"] === "end" && row["status"] === "pending")!;
        expect(moved.scheduledFor).toEqual(new Date("2026-11-25T01:30:00Z"));
        jest.setSystemTime(moved.scheduledFor);
        const current = (await f.prepare(moved))!;
        expect(await f.authorize(current)).toBe(true);
        await f.delivery.sendPreparedJob(current.job, current.preparation);
        expect(f.provider).toHaveBeenCalledTimes(1);
    });

    it("retires obsolete pending work despite failed history before a due second attempt after marker consumption", async () => {
        const f = dispatchFixture();
        f.client.endDate = new Date("2026-11-15Z");
        const failed = f.seed(f.endRule, { status: "failed", attempts: 3 });
        const failedBefore = structuredClone(failed);
        f.client.endDate = new Date("2026-11-20Z");
        const obsolete = f.seed(), originalDueAt = new Date(obsolete.scheduledFor);
        jest.setSystemTime(originalDueAt);
        await f.confirm();
        expect(await f.prepare(obsolete)).toBeNull();
        expect(obsolete.status).toBe("pending"); expect(obsolete.claimToken).toBeNull();
        expect(f.intents).toHaveLength(1);
        expect(f.delivery.prepareJob).not.toHaveBeenCalled(); expect(f.provider).not.toHaveBeenCalled();

        const worker = new MessageAutomationIntentService(f.db as never, f.service, {} as never, {} as never);
        const intent = f.intents[0]!;
        expect(await worker.fulfillClientDateIntent({ branchId, clientId: 7, dedupeKey: String(intent["dedupeKey"]),
            intentAt: intent["scheduledFor"] as Date, dateScope: scope })).toBe(true);
        expect(f.intents).toEqual([]);
        // Retry at a due instant: the base's surviving pending reservation reaches the provider here.
        jest.setSystemTime(new Date(originalDueAt.getTime() + 60_000));
        expect(originalDueAt.getTime()).toBeLessThan(Date.now());
        expect(obsolete.nextAttemptAt).toBeNull();
        for (const row of f.rows.filter((row) => row.status === "pending" && !row.canceledByUser
            && row.scheduledFor.getTime() <= Date.now() && (!row.nextAttemptAt || row.nextAttemptAt.getTime() <= Date.now()))) {
            const prepared = await f.prepare(row);
            if (prepared && await f.authorize(prepared)) await f.delivery.sendPreparedJob(prepared.job, prepared.preparation);
        }
        expect(f.provider).not.toHaveBeenCalled();
        expect(obsolete.status).toBe("canceled");
        expect(obsolete.cancelReason).toBe(CLIENT_DATE_AUTOMATION_CHANGED_REASON);
        expect(failed).toEqual(failedBefore); expect(f.rows).toHaveLength(2);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    it("retains a date marker for a stale processing sibling despite failed history until its claim is released", async () => {
        const f = dispatchFixture();
        f.client.endDate = new Date("2026-11-15Z");
        const failed = f.seed(f.endRule, { status: "failed" }), failedBefore = structuredClone(failed);
        f.client.endDate = new Date("2026-11-20Z");
        const obsolete = f.seed(), prepared = (await f.prepare(obsolete))!;
        expect(prepared).not.toBeNull();
        await f.confirm();
        const processingBefore = structuredClone(obsolete);
        const worker = new MessageAutomationIntentService(f.db as never, f.service, {} as never, {} as never);
        const intent = f.intents[0]!;
        const fulfill = () => worker.fulfillClientDateIntent({ branchId, clientId: 7, dedupeKey: String(intent["dedupeKey"]),
            intentAt: intent["scheduledFor"] as Date, dateScope: scope });
        await expect(fulfill()).rejects.toThrow("processing reservation");
        expect(f.intents).toHaveLength(1); expect(obsolete).toEqual(processingBefore);
        expect(failed).toEqual(failedBefore); expect(f.provider).not.toHaveBeenCalled();
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();

        expect(await f.authorize(prepared)).toBe(false);
        expect(obsolete.status).toBe("pending"); expect(obsolete.claimToken).toBeNull();
        expect(f.jobs.releaseProcessingForDateRefresh).toHaveBeenCalledTimes(1);
        jest.setSystemTime(new Date(Date.now() + 600_000));
        expect(await fulfill()).toBe(true); expect(f.intents).toEqual([]);
        expect(obsolete.status).toBe("canceled"); expect(failed).toEqual(failedBefore);
        expect(f.rows).toHaveLength(2); expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        expect(f.provider).not.toHaveBeenCalled();
    });

    it("holds a confirmation winner before preparation without canceling the reservation", async () => {
        const f = dispatchFixture(); const old = f.seed(); await f.confirm();
        expect(await f.prepare(old)).toBeNull();
        expect(old.status).toBe("pending"); expect(old.claimToken).toBeNull();
        expect(f.delivery.prepareJob).not.toHaveBeenCalled(); expect(f.provider).not.toHaveBeenCalled();
    });

    it("holds only the automatic link bound to a schedule-refresh intent", async () => {
        const f = dispatchFixture();
        const old = f.seed(f.endRule, { ruleId: "system:service_record_link", templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            employeeScheduleId: 91, recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE });
        await persistScheduleMessageAutomationIntent(f.db as never, { branchId, clientId: 7, scheduleId: 91,
            refreshServiceRecordLink: true, confirmation: "same-schedule", includePast: false, intentAt: new Date() });
        expect(await f.prepare(old)).toBeNull();
        expect(old.status).toBe("pending"); expect(old.claimToken).toBeNull(); expect(f.provider).not.toHaveBeenCalled();
    });

    it.each(["manual", "task"])("leaves the %s owner outside date-claim release", async (owner) => {
        const f = dispatchFixture(); const old = f.seed(); await f.confirm();
        old.markProcessing("owned-claim");
        if (owner === "manual") old.ruleId = "agent_sms:owned";
        else old.payload.taskAutomationReference = { actionId: "owned" } as never;
        const before = structuredClone(old);
        const fence = f.service as unknown as { fenceServiceRecordRevisionBeforeProviderSend: (job: MessageTriggerJobEntity, tx: Prisma.TransactionClient) => Promise<{ kind: string }> };
        expect(await fence.fenceServiceRecordRevisionBeforeProviderSend(old, f.db as never)).toEqual({ kind: "allow" });
        expect(old).toEqual(before); expect(f.events).not.toContain("claim-released"); expect(f.provider).not.toHaveBeenCalled();
    });

    it.each(["branch", "client"])("ignores an outstanding intent for a different %s", async (scopeKind) => {
        const f = dispatchFixture(); const old = f.seed(); const prepared = (await f.prepare(old))!;
        await f.confirm(scope, { branchId: scopeKind === "branch" ? "98000000-0000-4000-8000-000000000002" : branchId,
            clientId: scopeKind === "client" ? 8 : 7 });
        expect(await f.authorize(prepared)).toBe(true);
        await f.delivery.sendPreparedJob(prepared.job, prepared.preparation);
        expect(f.provider).toHaveBeenCalledTimes(1);
    });

    it.each([91, 92])("scopes final link authorization to refresh intent schedule %s", async (scheduleId) => {
        const f = dispatchFixture();
        const old = f.seed(f.endRule, { ruleId: "system:service_record_link", templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            employeeScheduleId: 91, recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE });
        old.payload.buttonUrl = "https://qa.invalid/service-record/QA-synthetic-token";
        const prepared = await f.prepare(old);
        expect(prepared).not.toBeNull();
        await persistScheduleMessageAutomationIntent(f.db as never, { branchId, clientId: 7, scheduleId,
            refreshServiceRecordLink: true, confirmation: "schedule-binding", includePast: false, intentAt: new Date() });
        expect(await f.authorize(prepared!)).toBe(scheduleId !== 91);
        if (scheduleId === 91) {
            expect(old.status).toBe("pending"); expect(old.claimToken).toBeNull();
            expect(f.jobs.releaseProcessingForDateRefresh).toHaveBeenCalledTimes(1);
            expect(f.provider).not.toHaveBeenCalled();
        } else {
            expect(old.status).toBe("dispatching");
            expect(f.jobs.releaseProcessingForDateRefresh).not.toHaveBeenCalled();
            await f.delivery.sendPreparedJob(prepared!.job, prepared!.preparation);
            expect(f.provider).toHaveBeenCalledTimes(1);
        }
    });

    it.each(["caregiver", "assignment"])("releases a stale %s claim for its outstanding schedule date edit before preparation", async (kind) => {
        const f = dispatchFixture();
        const rule = kind === "caregiver" ? f.careRule : Object.assign(f.rule("assignment", MessageTriggerEventType.EMPLOYEE_ASSIGNED), {
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE, templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
        });
        f.activeRules.push(rule);
        const recipe = kind === "caregiver"
            ? (await f.recipients.resolve(branchId, 7, [rule], f.db as never)).recipients[0]!.recipe!
            : buildEmployeeAssignmentMessageRecipe(rule, f.schedule, new Date())!;
        const old = f.seed(f.endRule, recipe);
        const untouched = f.seed(f.createdRule), untouchedBefore = structuredClone(untouched);
        const oldPayload = structuredClone(old.payload), oldDedupeKey = old.dedupeKey;
        await f.confirm({ ...scope, scheduleIds: [91] });
        expect(await f.prepare(old)).toBeNull();
        expect(old.status).toBe("pending"); expect(old.claimToken).toBeNull();
        expect(old.canceledByUser).toBe(false); expect(old.payload).toEqual(oldPayload);
        expect(f.jobs.releaseProcessingForDateRefresh).toHaveBeenCalledTimes(1);
        expect(f.delivery.prepareJob).not.toHaveBeenCalled(); expect(f.provider).not.toHaveBeenCalled();
        expect(untouched).toEqual(untouchedBefore);

        const worker = new MessageAutomationIntentService(f.db as never, f.service, {} as never, {} as never);
        const intent = f.intents[0]!;
        expect(await worker.fulfillClientDateIntent({ branchId, clientId: 7, dedupeKey: String(intent["dedupeKey"]),
            intentAt: intent["scheduledFor"] as Date, dateScope: { ...scope, scheduleIds: [91] } })).toBe(true);
        expect(f.intents).toEqual([]);
        const refreshed = f.rows.find((row) => row.ruleId === rule.id && row.status === "pending")!;
        expect(refreshed.dedupeKey).toBe(oldDedupeKey);
        expect(refreshed.payload).not.toEqual(oldPayload);
        if (kind === "caregiver") {
            expect(refreshed.payload.caregiverSourceSnapshot!.schedule.endDate).toBe("2026-11-25T00:00:00.000Z");
        }
        const current = await f.prepare(refreshed);
        expect(current).not.toBeNull(); expect(await f.authorize(current!)).toBe(true);
        await f.delivery.sendPreparedJob(current!.job, current!.preparation);
        expect(f.provider).toHaveBeenCalledTimes(1);
        expect(untouched).toEqual(untouchedBefore);
    });

    it("holds a prepared caregiver before canonical refusal, then sends its recovered latest snapshot", async () => {
        const f = dispatchFixture();
        f.activeRules.push(f.careRule);
        const recipe = (await f.recipients.resolve(branchId, 7, [f.careRule], f.db as never)).recipients[0]!.recipe!;
        const old = f.seed(f.endRule, recipe), oldDedupeKey = old.dedupeKey;
        const prepared = (await f.prepare(old))!;
        expect(prepared).not.toBeNull();
        const oldPayload = structuredClone(old.payload);
        const unaffected = f.seed(f.createdRule), unaffectedPrepared = (await f.prepare(unaffected))!;
        const changedScope = { ...scope, scheduleIds: [91] };
        await f.confirm(changedScope);
        const latestSnapshot = await f.delivery.resolveCanonicalDeliverySnapshot(prepared.job);
        expect(latestSnapshot).not.toEqual(prepared.preparation.snapshot);
        const finalEventsStart = f.events.length;
        expect(await f.authorize(prepared)).toBe(false);
        expect(old.status).toBe("pending"); expect(old.claimToken).toBeNull();
        expect(old.canceledAt).toBeNull(); expect(old.cancelReason).toBeNull();
        expect(old.payload).toEqual(oldPayload); expect(old.dedupeKey).toBe(oldDedupeKey);
        expect(f.jobs.releaseProcessingForDateRefresh).toHaveBeenCalledTimes(1);
        expect(f.events).not.toContain("dispatch-authorized"); expect(f.provider).not.toHaveBeenCalled();
        expect(f.intents).toHaveLength(1);
        const finalEvents = f.events.slice(finalEventsStart);
        expect(finalEvents.indexOf("branch-locked")).toBeLessThan(finalEvents.indexOf("client-source-locked"));
        expect(finalEvents.indexOf("client-source-locked")).toBeLessThan(finalEvents.indexOf("claim-locked"));
        expect(finalEvents.indexOf("claim-locked")).toBeLessThan(finalEvents.indexOf("binding-read"));
        expect(finalEvents.indexOf("binding-read")).toBeLessThan(finalEvents.indexOf("outstanding-intents-read"));
        expect(finalEvents.indexOf("outstanding-intents-read")).toBeLessThan(finalEvents.indexOf("claim-released"));

        // An outstanding marker must not freeze an unchanged scoped reservation.
        expect(await f.authorize(unaffectedPrepared)).toBe(true);
        await f.delivery.sendPreparedJob(unaffectedPrepared.job, unaffectedPrepared.preparation);
        expect(f.provider).toHaveBeenCalledTimes(1); expect(f.intents).toHaveLength(1);

        const worker = new MessageAutomationIntentService(f.db as never, f.service, {} as never, {} as never);
        const intent = f.intents[0]!;
        expect(await worker.fulfillClientDateIntent({ branchId, clientId: 7, dedupeKey: String(intent["dedupeKey"]),
            intentAt: intent["scheduledFor"] as Date, dateScope: changedScope })).toBe(true);
        expect(f.intents).toEqual([]);
        const refreshed = f.rows.find((row) => row.ruleId === f.careRule.id && row.status === "pending")!;
        expect(refreshed.dedupeKey).toBe(oldDedupeKey);
        expect(refreshed.payload.caregiverSourceSnapshot!.schedule.endDate).toBe("2026-11-25T00:00:00.000Z");
        const current = (await f.prepare(refreshed))!;
        expect(current.preparation.snapshot).toEqual(latestSnapshot);
        expect(current.preparation.serializedSnapshot).not.toBe(prepared.preparation.serializedSnapshot);
        expect(await f.authorize(current)).toBe(true);
        await f.delivery.sendPreparedJob(current.job, current.preparation);
        expect(f.provider).toHaveBeenCalledTimes(2);
    });

    it("releases an assignment changed after preparation before the existing stale-source cancellation", async () => {
        const f = dispatchFixture();
        const rule = Object.assign(f.rule("assignment", MessageTriggerEventType.EMPLOYEE_ASSIGNED), {
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE, templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
            offsetType: MessageTriggerOffsetType.IMMEDIATE,
        });
        f.activeRules.push(rule);
        const old = f.seed(f.endRule, buildEmployeeAssignmentMessageRecipe(rule, f.schedule, new Date())!);
        const prepared = await f.prepare(old);
        expect(prepared).not.toBeNull();
        await f.confirm({ ...scope, scheduleIds: [91] });
        expect(await f.authorize(prepared!)).toBe(false);
        expect(old.status).toBe("pending"); expect(old.claimToken).toBeNull();
        expect(f.jobs.releaseProcessingForDateRefresh).toHaveBeenCalledTimes(1);
        expect(f.events).not.toContain("dispatch-authorized"); expect(f.provider).not.toHaveBeenCalled();
    });

    it.each(["claim", "snapshot", "seal", "source"])("does not release a prepared caregiver with a mismatching stored %s", async (changed) => {
        const f = dispatchFixture(); f.activeRules.push(f.careRule);
        const recipe = (await f.recipients.resolve(branchId, 7, [f.careRule], f.db as never)).recipients[0]!.recipe!;
        const old = f.seed(f.endRule, recipe), prepared = (await f.prepare(old))!;
        expect(prepared).not.toBeNull();
        await f.confirm({ ...scope, scheduleIds: [91] });
        if (changed === "claim") old.claimToken = "other-worker";
        if (changed === "snapshot") old.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = "other-snapshot";
        if (changed === "seal") old.payload.agentAutomationSeal = { version: 2 } as never;
        if (changed === "source") old.payload.recipientName = "QA-changed";
        const before = structuredClone(old);
        expect(await f.authorize(prepared)).toBe(false);
        expect(old).toEqual(before); expect(f.intents).toHaveLength(1);
        expect(f.jobs.releaseProcessingForDateRefresh).not.toHaveBeenCalled();
        expect(f.events).not.toContain("dispatch-authorized"); expect(f.provider).not.toHaveBeenCalled();
    });

    it("still refuses caregiver authority while an unchanged date scope is outstanding", async () => {
        const f = dispatchFixture(); f.activeRules.push(f.careRule);
        const recipe = (await f.recipients.resolve(branchId, 7, [f.careRule], f.db as never)).recipients[0]!.recipe!;
        const old = f.seed(f.endRule, recipe), prepared = (await f.prepare(old))!;
        expect(prepared).not.toBeNull();
        await persistClientDateMessageAutomationIntent(f.db as never, { branchId, clientId: 7,
            confirmation: "unchanged-dates", dateScope: { ...scope, scheduleIds: [91] }, intentAt: new Date() });
        f.sources.readClientAutomationSettings.mockRejectedValue(new Error("Settings unavailable"));
        expect(await f.authorize(prepared)).toBe(false);
        expect(old.status).toBe("canceled"); expect(old.claimToken).toBeNull();
        expect(f.intents).toHaveLength(1); expect(f.jobs.releaseProcessingForDateRefresh).not.toHaveBeenCalled();
        expect(f.events).not.toContain("dispatch-authorized"); expect(f.provider).not.toHaveBeenCalled();
    });

    it("still cancels a changed caregiver canonical snapshot without an outstanding date marker", async () => {
        const f = dispatchFixture(); f.activeRules.push(f.careRule);
        const recipe = (await f.recipients.resolve(branchId, 7, [f.careRule], f.db as never)).recipients[0]!.recipe!;
        const old = f.seed(f.endRule, recipe), prepared = (await f.prepare(old))!;
        expect(prepared).not.toBeNull();
        f.client.endDate = new Date("2026-11-25Z"); f.schedule.endDate = new Date(f.client.endDate);
        expect(await f.authorize(prepared)).toBe(false);
        expect(old.status).toBe("canceled"); expect(f.jobs.releaseProcessingForDateRefresh).not.toHaveBeenCalled();
        expect(f.events).not.toContain("dispatch-authorized"); expect(f.provider).not.toHaveBeenCalled();
    });

    it("keeps an unchanged start SMS independent of an end-date intent", async () => {
        const f = dispatchFixture(); const start = f.rule("start", MessageTriggerEventType.SERVICE_START); f.activeRules.push(start);
        const old = f.seed(start), prepared = (await f.prepare(old))!;
        await f.confirm(); expect(await f.authorize(prepared)).toBe(true);
        await f.delivery.sendPreparedJob(prepared.job, prepared.preparation);
        expect(f.provider).toHaveBeenCalledTimes(1);
    });

    it("allows a genuinely authorized occurrence to cross the provider boundary after a later confirmation", async () => {
        const f = dispatchFixture(); const old = f.seed(), prepared = (await f.prepare(old))!;
        expect(await f.authorize(prepared)).toBe(true); expect(old.status).toBe("dispatching");
        await f.confirm(); await f.delivery.sendPreparedJob(prepared.job, prepared.preparation);
        expect(f.provider).toHaveBeenCalledTimes(1); expect(old.status).toBe("dispatching");
    });

    it.each(["user-canceled", "uncertain", "accepted"])("does not return a protected %s occurrence to pending", async (mode) => {
        const f = dispatchFixture(); const old = f.seed(), prepared = (await f.prepare(old))!;
        await f.confirm();
        if (mode === "user-canceled") { old.status = "canceled"; old.canceledByUser = true; old.claimToken = null; }
        else f.acceptance.add(old.id);
        const before = structuredClone(old);
        expect(await f.authorize(prepared)).toBe(false);
        expect(old).toEqual(before); expect(f.provider).not.toHaveBeenCalled();
    });

    it("dispatches the unsent end notice on completion, leaves sent history alone, and cancels the before-end reminder", async () => {
        const f = fixture();
        const endNotice = Object.assign(f.endRule, { templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE });
        const sentRule = f.rule("sent-end");
        const reminder = Object.assign(f.rule("before-end"), {
            offsetType: MessageTriggerOffsetType.BEFORE_DAYS, offsetDays: 2,
            templateKey: MessageTriggerTemplateKey.SERVICE_END_REMINDER,
        });
        const caregiverEnd = Object.assign(f.careRule, {
            eventType: MessageTriggerEventType.SERVICE_END,
            templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE,
        });
        f.activeRules.push(sentRule, reminder, caregiverEnd);
        const caregiverRecipe = (await f.recipients.resolve(branchId, 7, [caregiverEnd], f.tx as never)).recipients[0]!.recipe!;
        f.rows.push(Object.assign(MessageTriggerJobEntity.create(caregiverRecipe), { id: "caregiver-end-original", canceledByUser: false }));
        const oldNotice = f.seed(endNotice);
        const alreadySent = f.seed(sentRule, { status: "sent" });
        const oldReminder = f.seed(reminder);
        const completedAt = new Date("2026-11-18T03:01:02Z");
        jest.setSystemTime(completedAt);
        Object.assign(f.client, { serviceRecordCompletedForDispatchAt: completedAt });
        const caregiverSource = await f.sources.readCaregiverSource();
        f.sources.readCaregiverSource.mockResolvedValue(Object.assign(caregiverSource, { serviceRecordCompletedForDispatchAt: completedAt }));
        const dispatch = jest.spyOn(f.service, "dispatchPendingJobNow").mockImplementation(async (id) => {
            const job = f.rows.find((row) => row.id === id)!;
            job.status = "sent";
            return job;
        });

        const completionScope = { ...scope, recordCompletion: true } as const;
        await f.service.reconcileServiceRecordDateRules(branchId, 7, completionScope);
        await f.service.reconcileServiceRecordDateRules(branchId, 7, completionScope);

        expect(oldReminder.status).toBe("canceled");
        expect(oldNotice.status).toBe("canceled");
        expect(alreadySent.status).toBe("sent");
        expect(f.rows.filter((row) => row.ruleId === sentRule.id)).toEqual([alreadySent]);
        const sentNotice = f.rows.find((row) => row.ruleId === endNotice.id && row.status === "sent")!;
        expect(sentNotice.scheduledFor).toEqual(completedAt);
        const sentCaregiverNotice = f.rows.find((row) => row.ruleId === caregiverEnd.id && row.status === "sent")!;
        expect(sentCaregiverNotice.scheduledFor).toEqual(completedAt);
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(dispatch).toHaveBeenCalledWith(sentNotice.id, { expectedBranchId: branchId });
        expect(dispatch).toHaveBeenCalledWith(sentCaregiverNotice.id, { expectedBranchId: branchId });
    });

    describe("end notice held until the service record is complete", () => {
        const dueAt = new Date("2026-12-10T01:30:00.000Z"); // 10:30 KST on the end date
        const completedAt = new Date("2026-12-14T03:01:02.000Z");
        const completionScope = { ...scope, recordCompletion: true } as const;

        /**
         * The reconciliation dispatch fixture (fake job store, the real repository claim, the real delivery gate) plus the whole
         * ordinary dispatch path of an automatic receipt job. Stubbed: the provider send, the delivery snapshot, the receipt settings
         * and the housekeeping that precedes a dispatch tick. Real: `dispatchDueJobs`, `reconcileServiceRecordDateRules`,
         * `dispatchPendingJobNow`, `attemptDispatchClaimedJob` with its claim closure, and the repository's `fenceOrdinaryReceiptPending`.
         */
        function chainFixture() {
            const f = dispatchFixture();
            Object.assign(f.endRule, { templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE });
            f.client.startDate = new Date("2026-12-01Z"); f.client.endDate = new Date("2026-12-10Z");
            f.schedule.startDate = new Date(f.client.startDate); f.schedule.endDate = new Date(f.client.endDate);
            const record = { open: false, latched: false };
            const setRecord = (state: "none" | "open" | "latched") => {
                Object.assign(record, { open: state === "open", latched: state === "latched" });
                Object.assign(f.client, { serviceRecordIncomplete: state === "open",
                    ...(state === "latched" ? { serviceRecordCompletedForDispatchAt: completedAt } : {}) });
            };
            // The record the send-time check and the client source both read.
            Object.assign(f.db, {
                service_record_case: { findUnique: jest.fn(async () => null), findMany: jest.fn(async () => record.open
                    ? [{ clientId: 7, completedAt: null, status: "IN_PROGRESS" }]
                    : record.latched ? [{ clientId: 7, completedAt, status: "READY_TO_FINALIZE" }] : []) },
                admin_audit_event: { findMany: jest.fn(async () => record.latched ? [{ targetId: "7" }] : []),
                    findFirst: jest.fn(async () => record.latched ? { createdAt: completedAt, afterPayload: {} } : null) },
            });
            Object.assign(f.sources, { getMessagePolicyEnabled: jest.fn(async (_branch: string, policy: string) => policy === "trigger-dispatch") });
            Object.assign(f.service, {
                receiptRetrySettings: { readMemberEpoch: async () => null },
                smsDelivery: { setReceiptProviderFence: jest.fn(), receiptRefusal: () => undefined },
                messageSenderApprovalService: { isApproved: async () => true, getApprovedBranchIds: async () => new Set([branchId]) },
            });
            for (const housekeeping of ["reclaimStaleProcessingJobs", "recoverApprovedBranches", "processStaleRuleRebuilds", "sweepReceiptRecovery",
                "refreshReceiptChildren", "wakeReceiptRecovery"]) {
                jest.spyOn(f.service as unknown as Record<string, () => Promise<void>>, housekeeping).mockResolvedValue(undefined);
            }
            // The due-job query of the repository, answered from the fake store.
            Object.assign(f.jobs, {
                cancelOrphanedPending: jest.fn(async () => 0),
                findDueDispatchBranchIds: jest.fn(async () => [branchId]),
                // Copies, as the repository returns: the stored row changes only through the writes the service makes.
                consumeDispatchSlotsAndFindDueJobs: jest.fn(async (_eligibility: unknown, at: Date) =>
                    f.rows.filter((row) => row.status === "pending" && row.scheduledFor <= at)
                        .map((row) => Object.assign(Object.create(MessageTriggerJobEntity.prototype) as MessageTriggerJobEntity, structuredClone(row)))),
            });
            // The real repository fence. Its predecessor query is answered from the rows of the fake store: a row is protected exactly
            // when the SQL's own conditions say so, with the "ordinary rematerialisation" reason list read from the query's parameters.
            // The SQL text itself is proven against PostgreSQL by test/integrity/sms/end-notice-record-hold.real-db.spec.ts.
            const repository = new SbMessageTriggerJobRepository(f.db as never);
            jest.spyOn(repository, "findByIdInBranch").mockImplementation(async (_branch, id) => f.rows.find((row) => row.id === id) ?? null);
            const fence = jest.fn((tx: Prisma.TransactionClient, job: MessageTriggerJobEntity, at: Date) => repository.fenceOrdinaryReceiptPending(tx, job, at));
            Object.assign(f.jobs, { fenceOrdinaryReceiptPending: fence });
            const predecessorQueries: Prisma.Sql[] = [];
            const answered = f.db.$queryRaw;
            Object.assign(f.db, { $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
                if (sql.sql.includes("sms_sender_approval_status")) return [{ approved: true }];
                if (!sql.sql.includes("predecessor.id")) return answered(sql);
                predecessorQueries.push(sql);
                const reasons = new Set(sql.values.filter((value): value is string => typeof value === "string"));
                const protectedRow = f.rows.find((row) => {
                    const stored = row as unknown as Record<string, unknown>;
                    return row.status === "canceled" && row.branchId === branchId && sql.values.includes(row.ruleId)
                        && row.clientId === 7 && row.recipientType === MessageTriggerRecipientType.CLIENT
                        && row.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE
                        && (row as unknown as { originalJobId?: string | null }).originalJobId == null && !row.dedupeKey.includes(":manual:")
                        && (row.canceledByUser || row.cancelReason === MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON
                            || (stored["firstBlockedAt"] ?? null) !== null
                            || ((stored["recoveryReason"] ?? null) === null && (row.cancelReason === null || !reasons.has(row.cancelReason))));
                });
                return protectedRow ? [{ id: protectedRow.id }] : [];
            }) });
            const sentJobs = () => f.rows.filter((row) => row.ruleId === f.endRule.id);
            return { ...f, setRecord, fence, predecessorQueries, sentJobs };
        }

        it("holds the end notice while the record is open, cancels the due job at send time, and sends exactly one at completion", async () => {
            const f = chainFixture();
            const old = f.seed(f.endRule);
            expect(old).toMatchObject({ status: "pending", scheduledFor: dueAt });

            // The record is open when the end date arrives: the tick cancels the job; nothing is sent, built or fenced.
            f.setRecord("open");
            jest.setSystemTime(dueAt);
            await f.service.dispatchDueJobs();
            expect(old).toMatchObject({ status: "canceled", cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON });
            expect(f.provider).not.toHaveBeenCalled();
            expect(f.fence).not.toHaveBeenCalled();
            await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
            // Nothing was built while held: a reconcile that ignored the hold would revive the old row in place or add one.
            expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
            expect(f.sentJobs()).toEqual([old]);

            // Completion latches the client and runs the completion reconcile, which dispatches what it built.
            jest.setSystemTime(completedAt);
            f.setRecord("latched");
            await f.service.reconcileServiceRecordDateRules(branchId, 7, completionScope);

            const created = f.sentJobs().filter((row) => row !== old);
            expect(created).toHaveLength(1);
            expect(created[0]).toMatchObject({ status: "sent", scheduledFor: completedAt });
            expect(f.fence).toHaveBeenCalledTimes(1);
            expect(f.fence).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: created[0]!.id }), expect.any(Date));
            await expect(f.fence.mock.results[0]!.value).resolves.toBe(true);
            expect(f.predecessorQueries).toHaveLength(1);
            expect(f.provider).toHaveBeenCalledTimes(1);
            expect(old).toMatchObject({ status: "canceled", cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON });

            // A later tick finds nothing left to send.
            await f.service.dispatchDueJobs();
            expect(f.provider).toHaveBeenCalledTimes(1);
            expect(f.sentJobs()).toHaveLength(2);
        });

        it("cancels the pending end-date job of a held client on a date reconcile and builds no new one", async () => {
            const f = chainFixture();
            const old = f.seed(f.endRule);
            expect(old).toMatchObject({ status: "pending", scheduledFor: dueAt });
            f.setRecord("open");

            // The end date moves while the record is open: the date-reconcile path, not the completion path.
            jest.setSystemTime(new Date("2026-12-05T00:00:00.000Z"));
            f.client.endDate = new Date("2026-12-12Z"); f.schedule.endDate = new Date(f.client.endDate);
            await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);

            expect(old).toMatchObject({ status: "canceled", cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON });
            expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
            expect(f.sentJobs()).toEqual([old]);
            expect(f.sentJobs().filter((row) => row.status === "pending")).toEqual([]);
            expect(f.provider).not.toHaveBeenCalled();
        });

        it("refuses the completion job when the old row was cancelled with a protected reason", async () => {
            const f = chainFixture();
            const old = f.seed(f.endRule, { status: "canceled", cancelReason: "Some other reason" });
            jest.setSystemTime(completedAt);
            f.setRecord("latched");

            await f.service.reconcileServiceRecordDateRules(branchId, 7, completionScope);

            const created = f.sentJobs().filter((row) => row !== old);
            expect(created).toHaveLength(1);
            expect(created[0]).toMatchObject({ status: "canceled", cancelReason: RECEIPT_RECOVERY_REFUSED });
            expect(f.fence).toHaveBeenCalledTimes(1);
            await expect(f.fence.mock.results[0]!.value).resolves.toBe(false);
            expect(f.provider).not.toHaveBeenCalled();
        });
    });

    it("defers completion reconciliation while sender approval is off and realigns when it returns", async () => {
        const f = fixture();
        const previous = f.seed();
        const completedAt = new Date("2026-11-18T03:01:02Z");
        jest.setSystemTime(completedAt);
        Object.assign(f.client, { serviceRecordCompletedForDispatchAt: completedAt });
        const isApproved = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
        Object.assign(f.service, { messageSenderApprovalService: { isApproved } });
        const dispatch = jest.spyOn(f.service, "dispatchPendingJobNow").mockImplementation(async (id) =>
            f.rows.find((row) => row.id === id)!);
        const completionScope = { ...scope, recordCompletion: true } as const;

        await expect(f.service.reconcileServiceRecordDateRules(branchId, 7, completionScope)).resolves.toBe(false);
        expect(previous.status).toBe("pending");
        expect(dispatch).not.toHaveBeenCalled();

        await f.service.reconcileServiceRecordDateRules(branchId, 7, completionScope);
        expect(previous.status).toBe("canceled");
        expect(dispatch).toHaveBeenCalledTimes(1);
    });

    it("moves only an affected future reservation, preserves unrelated creation work, and repeats without rewriting", async () => {
        const f = fixture();
        const previous = f.seed(), unrelated = f.seed(f.createdRule);
        const unrelatedBefore = structuredClone(unrelated);
        f.client.endDate = new Date("2026-11-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(f.tx.client.findFirst).not.toHaveBeenCalled();
        expect(previous.status).toBe("canceled");
        expect(f.rows.filter((row) => row.ruleId === "end" && row.status === "pending")).toHaveLength(1);
        expect(unrelated).toEqual(unrelatedBefore);
        expect(f.jobs.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(1);
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(f.jobs.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(1);
        expect(f.tx.message_trigger_job.updateMany).toHaveBeenCalledTimes(1);
        expect(f.sources.readClientAutomationSource).toHaveBeenCalledWith(branchId, 7, f.tx);
    });

    it("reserves a moved active-target occurrence while waiting, retaining an unrelated nonmatching creation rule", async () => {
        const f = fixture();
        f.endRule.targetClientStatus = "active";
        f.createdRule.targetClientStatus = "pre_booking";
        const previous = f.seed(), unrelated = f.seed(f.createdRule);
        const before = structuredClone(unrelated);
        f.client.endDate = new Date("2026-11-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(previous.status).toBe("canceled");
        const moved = f.rows.find((row) => row.ruleId === "end" && row.status === "pending")!;
        expect(moved?.scheduledFor).toEqual(new Date("2026-11-25T01:30:00Z"));
        expect(unrelated).toEqual(before);
        const gate = f.service as unknown as { cancelJobOutsideRuleTargetClientStatus: (job: MessageTriggerJobEntity) => Promise<boolean> };
        Object.assign(f.service, { ruleRepository: { findByIdIncludingGlobal: async () => f.endRule },
            jobRepository: { update: jest.fn(async () => moved) } });
        // The dispatch predicate still rejects a send now, and admits it once the service starts.
        expect(await gate.cancelJobOutsideRuleTargetClientStatus(Object.assign(Object.create(MessageTriggerJobEntity.prototype), structuredClone(moved)))).toBe(true);
        jest.setSystemTime(new Date("2026-11-10T01:30:00Z"));
        expect(await gate.cancelJobOutsideRuleTargetClientStatus(moved)).toBe(false);
        expect(moved.status).toBe("pending");
    });

    it("keeps a current equivalent reservation while canceling stale older date keys", async () => {
        const f = fixture(); const stale = f.seed(); f.client.endDate = new Date("2026-11-25Z");
        const current = f.seed(); const before = structuredClone(current);
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(stale.status).toBe("canceled"); expect(current).toEqual(before);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    it("retires only the obsolete sibling alongside failed history and a fully matching pending occurrence", async () => {
        const f = fixture();
        f.client.endDate = new Date("2026-11-15Z");
        const failed = f.seed(f.endRule, { status: "failed" }), failedBefore = structuredClone(failed);
        f.client.endDate = new Date("2026-11-20Z");
        const obsolete = f.seed();
        f.client.endDate = new Date("2026-11-25Z");
        const current = f.seed(), currentBefore = structuredClone(current);
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(obsolete.status).toBe("canceled");
        expect(obsolete.cancelReason).toBe(CLIENT_DATE_AUTOMATION_CHANGED_REASON);
        expect(failed).toEqual(failedBefore); expect(current).toEqual(currentBefore);
        expect(f.rows).toHaveLength(3); expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        expect(f.tx.message_trigger_job.updateMany).toHaveBeenCalledTimes(1);
        expect(f.tx.message_trigger_job.updateMany).toHaveBeenCalledWith({
            where: { branchId, clientId: 7, ruleId: f.endRule.id, id: { in: [obsolete.id] }, status: "pending", canceledByUser: false },
            data: { status: "canceled", canceledAt: expect.any(Date), cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON,
                claimToken: null, nextAttemptAt: null },
        });
    });

    it.each(["source", "scheduled-time"])("retires a protected family's same-key pending reservation with %s drift without replay", async (drift) => {
        const f = fixture();
        // Synthetic generic schedule state: no template rendering or employee reassignment is needed.
        const rule = Object.assign(f.rule("generic-schedule", MessageTriggerEventType.EMPLOYEE_ASSIGNED), {
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            offsetType: drift === "source" ? MessageTriggerOffsetType.IMMEDIATE : MessageTriggerOffsetType.SAME_DAY,
        });
        f.activeRules.push(rule);
        f.sources.getMessagePolicyEnabled.mockResolvedValue(true);
        const recipe = buildEmployeeAssignmentMessageRecipe(rule, f.schedule, new Date())!;
        const failed = f.seed(f.endRule, { ...recipe, dedupeKey: `${recipe.dedupeKey}:earlier-occurrence`,
            scheduledFor: new Date(Date.now() - 120_000), status: "failed", attempts: 3 });
        const failedBefore = structuredClone(failed);
        const obsolete = f.seed(f.endRule, { ...structuredClone(recipe),
            scheduledFor: new Date(Date.now() - (drift === "source" ? 0 : 60_000)) });
        if (drift === "source") f.schedule.endDate = new Date("2026-11-25Z");
        const current = buildEmployeeAssignmentMessageRecipe(rule, f.schedule, new Date())!;
        expect(obsolete.dedupeKey).toBe(current.dedupeKey);
        expect(failed.dedupeKey).not.toBe(current.dedupeKey);
        if (drift === "source") {
            expect(obsolete.payload.employeeScheduleFingerprint).not.toBe(current.payload.employeeScheduleFingerprint);
            expect(obsolete.scheduledFor).toEqual(current.scheduledFor);
        } else {
            expect(obsolete.payload).toEqual(current.payload);
            expect(obsolete.scheduledFor).not.toEqual(current.scheduledFor);
        }

        const scheduleScope = { startDate: false, endDate: false, scheduleIds: [f.schedule.id] };
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scheduleScope);
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scheduleScope);
        expect(obsolete.status).toBe("canceled");
        expect(obsolete.cancelReason).toBe(CLIENT_DATE_AUTOMATION_CHANGED_REASON);
        expect(failed).toEqual(failedBefore);
        expect(f.rows).toHaveLength(2);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        expect(f.tx.message_trigger_job.updateMany).toHaveBeenCalledTimes(1);
        expect(f.tx.message_trigger_job.updateMany).toHaveBeenCalledWith({
            where: { branchId, clientId: 7, ruleId: rule.id, id: { in: [obsolete.id] }, status: "pending", canceledByUser: false },
            data: { status: "canceled", canceledAt: expect.any(Date), cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON,
                claimToken: null, nextAttemptAt: null },
        });
    });

    it("overlapping date scopes reconcile each event against the current source and leave another branch alone", async () => {
        const f = fixture(); const startRule = f.rule("start", MessageTriggerEventType.SERVICE_START); f.activeRules.push(startRule);
        const end = f.seed(), start = f.seed(startRule);
        const other = f.seed(f.endRule, { branchId: "other-branch" }); const otherBefore = structuredClone(other);
        f.client.startDate = new Date("2026-11-15Z"); f.client.endDate = new Date("2026-11-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(start.status).toBe("pending"); expect(end.status).toBe("canceled");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, { startDate: true, endDate: false, scheduleIds: [] });
        expect(start.status).toBe("canceled"); expect(other).toEqual(otherBefore);
        expect(f.rows.filter((row) => row.branchId === branchId && row.status === "pending").map((row) => row.scheduledFor.toISOString()).sort())
            .toEqual(["2026-11-15T01:30:00.000Z", "2026-11-25T01:30:00.000Z"]);
    });

    it.each(["sent-old", "sent-new", "user-old", "user-new", "dispatching", "failed", "task", "old-revision-cancel"])("protects logical terminal/owned scope across date keys: %s", async (variant) => {
        const f = fixture();
        if (variant.endsWith("new")) f.client.endDate = new Date("2026-11-25Z");
        const job = f.seed();
        if (variant.startsWith("sent")) job.status = "sent";
        if (variant.startsWith("user")) { job.status = "canceled"; job.canceledByUser = true; }
        if (variant === "dispatching" || variant === "failed") job.status = variant;
        if (variant === "task") job.payload.taskAutomationReference = { actionId: "reviewed" } as never;
        if (variant === "old-revision-cancel") { job.status = "canceled"; job.cancelReason = "SERVICE_RECORD_REVISION_SUPERSEDED"; }
        const before = structuredClone(job);
        f.client.endDate = new Date("2026-11-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(job).toEqual(before);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        expect(f.tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        ["within", "2026-10-31Z", true],
        ["outside", "2026-10-30Z", false],
    ] as const)("applies ordinary grace to a moved occurrence %s 24 hours when past triggers are disabled", async (_window, endDate, eligible) => {
        const f = fixture();
        const now = new Date();
        const previous = f.seed();
        expect(previous.scheduledFor.getTime()).toBeGreaterThan(now.getTime());
        f.client.endDate = new Date(endDate);
        const recipe = buildClientMessageRecipe(f.endRule, f.client, now)!;
        if (eligible) expect(now.getTime() - recipe.scheduledFor.getTime()).toBe(22.5 * 60 * 60 * 1000);

        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);

        expect(new Date()).toEqual(now);
        expect(previous).toMatchObject({ status: "canceled", cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON,
            canceledAt: now, claimToken: null, nextAttemptAt: null, canceledByUser: false });
        const pending = f.rows.filter((row) => row.status === "pending");
        expect(pending).toHaveLength(eligible ? 1 : 0);
        expect(f.rows).toHaveLength(eligible ? 2 : 1);
        expect(f.jobs.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(eligible ? 1 : 0);
        expect(f.sources.getMessagePolicyEnabled).toHaveBeenCalledWith(branchId, "past-trigger", f.tx);
        expect(f.sources.getRetroactiveSendConfig).not.toHaveBeenCalled();
        if (eligible) {
            expect(pending[0]).toMatchObject(recipe);
            expect(pending[0]!.dedupeKey).not.toBe(previous.dedupeKey);
            expect(pending[0]!.payload.catchUp).toBeUndefined();
        }

        const before = structuredClone(f.rows);
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(f.rows).toEqual(before);
        expect(f.jobs.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(eligible ? 1 : 0);
        expect(f.tx.message_trigger_job.updateMany).toHaveBeenCalledTimes(1);
    });

    it("does not create a catch-up reservation when the changed anchor is past and the branch disables past triggers", async () => {
        const f = fixture(); f.seed(); f.client.endDate = new Date("2026-10-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(f.rows[0]!.status).toBe("canceled");
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
        expect(f.sources.getMessagePolicyEnabled).toHaveBeenCalledWith(branchId, "past-trigger", f.tx);
    });

    it("catches up moved occurrences with branch ordering and spacing, retaining accepted slots on repeat", async () => {
        const f = fixture();
        f.sources.getMessagePolicyEnabled.mockResolvedValue(true);
        const secondRule = f.rule("second-end"); f.activeRules.unshift(secondRule);
        const previous = f.seed(), secondPrevious = f.seed(secondRule), unrelated = f.seed(f.createdRule);
        const unrelatedBefore = structuredClone(unrelated);
        f.client.endDate = new Date("2026-10-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(previous.status).toBe("canceled"); expect(secondPrevious.status).toBe("canceled");
        const pending = f.rows.filter((row) => row.ruleId !== "created" && row.status === "pending")
            .sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());
        expect(pending.map((row) => row.ruleId)).toEqual(["end", "second-end"]);
        expect(pending.map((row) => row.scheduledFor.toISOString())).toEqual(["2026-11-01T00:00:00.000Z", "2026-11-01T00:03:00.000Z"]);
        expect(pending[0]!.payload.catchUp).toMatchObject({ originalScheduledFor: "2026-10-25T01:30:00.000Z", sequence: 1, intervalMinutes: 3 });
        expect(pending[1]!.payload.catchUp).toMatchObject({ predecessorDedupeKey: pending[0]!.dedupeKey, sequence: 2 });
        expect(f.jobs.upsertPendingForRuleGeneration.mock.calls.map(([job]) => job.ruleId)).toEqual(["end", "second-end"]);
        expect(f.sources.getRetroactiveSendConfig).toHaveBeenCalledWith(branchId, f.tx);
        expect(unrelated).toEqual(unrelatedBefore);
        const before = structuredClone(pending);
        jest.setSystemTime(new Date("2026-11-01T00:10:00Z"));
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(pending).toEqual(before);
        expect(f.jobs.upsertPendingForRuleGeneration).toHaveBeenCalledTimes(2);
        expect(f.rows.filter((row) => row.ruleId !== "created" && row.status === "pending")).toHaveLength(2);
    });

    it("excludes a protected family from catch-up ordering for an eligible occurrence in the same recipient group", async () => {
        const f = fixture();
        f.sources.getMessagePolicyEnabled.mockResolvedValue(true);
        const eligibleRule = f.rule("second-end"); f.activeRules.push(eligibleRule);
        const protectedOccurrence = f.seed(f.endRule, { status: "sent" });
        const protectedBefore = structuredClone(protectedOccurrence);
        const previous = f.seed(eligibleRule);
        f.client.endDate = new Date("2026-10-25Z");

        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);

        expect(protectedOccurrence).toEqual(protectedBefore);
        expect(f.rows.filter((row) => row.ruleId === f.endRule.id)).toEqual([protectedOccurrence]);
        expect(previous.status).toBe("canceled");
        const pending = f.rows.filter((row) => row.status === "pending");
        expect(pending).toHaveLength(1);
        expect(pending[0]).toMatchObject({
            ruleId: eligibleRule.id,
            clientId: protectedOccurrence.clientId,
            recipientType: protectedOccurrence.recipientType,
            scheduledFor: new Date("2026-11-01T00:00:00Z"),
            payload: { catchUp: { originalScheduledFor: "2026-10-25T01:30:00.000Z",
                sequence: 1, intervalMinutes: 3, predecessorDedupeKey: null } },
        });
        expect(f.jobs.upsertPendingForRuleGeneration.mock.calls.map(([job]) => job.ruleId)).toEqual([eligibleRule.id]);
    });

    it.each(["sent", "user-canceled"])("does not catch up a moved %s occurrence even when past triggers are enabled", async (status) => {
        const f = fixture(); f.sources.getMessagePolicyEnabled.mockResolvedValue(true);
        const previous = f.seed();
        if (status === "sent") previous.status = "sent";
        else { previous.status = "canceled"; previous.canceledByUser = true; }
        const before = structuredClone(previous);
        f.client.endDate = new Date("2026-10-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(previous).toEqual(before);
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    it("does not catch up an obsolete pre-start notice even when past triggers are enabled", async () => {
        const f = fixture(); f.sources.getMessagePolicyEnabled.mockResolvedValue(true);
        const startRule = f.rule("start", MessageTriggerEventType.SERVICE_START);
        startRule.offsetType = MessageTriggerOffsetType.BEFORE_DAYS; startRule.offsetDays = 3;
        f.activeRules.push(startRule); const previous = f.seed(startRule);
        f.client.startDate = new Date("2026-10-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, { startDate: true, endDate: false, scheduleIds: [] });
        expect(previous.status).toBe("canceled");
        expect(f.jobs.upsertPendingForRuleGeneration).not.toHaveBeenCalled();
    });

    async function quietRefreshFixture(quietEnabled = true) {
        const f = fixture(); f.activeRules.splice(0, f.activeRules.length, f.careRule);
        // At 22:00 KST, with 09:00 release the next day.
        jest.setSystemTime(new Date("2026-11-01T13:00:00Z"));
        f.schedule.startDate = new Date("2026-11-01Z");
        const recipe = (await f.recipients.resolve(branchId, 7, [f.careRule], f.tx as never)).recipients[0]!.recipe!;
        const job = Object.assign(MessageTriggerJobEntity.create(recipe), { id: "98000000-0000-4000-8000-000000000111", canceledByUser: false });
        f.rows.push(job);
        const logs: Array<Record<string, unknown>> = [];
        const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
        const matches = (row: Record<string, unknown>, where: Record<string, unknown>) => Object.entries(where).every(([key, value]) =>
            same(row[key], value && typeof value === "object" && "equals" in value ? value.equals : value));
        const logModel = {
            findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => structuredClone(logs.find(row => matches(row, where)) ?? null)),
            findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => structuredClone(logs.find(row => matches(row, where)) ?? null)),
            findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => structuredClone(logs.filter(row => matches(row, where)))),
            create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
                const row = { ...structuredClone(data), id: logs.length + 1, createdAt: new Date(), updatedAt: new Date() };
                logs.push(row); return structuredClone(row);
            }),
            updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                const selected = logs.filter(row => matches(row, where)); selected.forEach(row => Object.assign(row, structuredClone(data)));
                return { count: selected.length };
            }),
            update: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                const row = logs.find(row => matches(row, where)); if (!row) throw new Error("Missing log");
                Object.assign(row, structuredClone(data)); return structuredClone(row);
            }),
        };
        const sqls: Prisma.Sql[] = [];
        const tx = Object.assign(f.tx, { message_log: logModel,
            $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
                sqls.push(sql);
                if (sql.sql.includes("WITH policy(branch_id, automatic_enabled, retry_enabled")) {
                    const hold = parseMessageQuietHold(logs[0]?.["variables"]);
                    const retryEnabled = sql.values[2] === true;
                    return (retryEnabled || job.attempts === 0) && job.status === "pending" && job.nextAttemptAt && job.nextAttemptAt <= new Date()
                        ? [{ id: job.id, expired: isSelectedMessageJobExpired(job, 24, new Date(), hold?.releaseAt), expiry_anchor: hold?.releaseAt ?? job.scheduledFor,
                            past_expiry_hours: 24, selected_at: new Date() }] : [];
                }
                if (sql.sql.includes("WITH policy(branch_id, automatic_enabled)")) {
                    const hold = parseMessageQuietHold(logs[0]?.["variables"]);
                    return hold && job.status === "pending" && job.attempts === 0 && !job.claimToken
                        && job.nextAttemptAt && job.nextAttemptAt <= new Date() && logs[0]?.["providerAcceptanceState"] === "prepared"
                        ? [{ id: job.id }] : [];
                }
                return [{ id: job.id }];
            }),
            $transaction: async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> => work(tx as never),
        });
        Object.assign(tx.message_trigger_job, {
            findFirst: jest.fn(async () => structuredClone(job)),
            findMany: jest.fn(async () => [structuredClone(job)]),
            updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                if (!matches(job as unknown as Record<string, unknown>, where)) return { count: 0 };
                Object.assign(job, structuredClone(data)); return { count: 1 };
            }),
        });
        const repository = new SbMessageTriggerJobRepository(tx as never);
        const logRepository = new SbMessageLogRepository(tx as never);
        const settings = { getMessageAutomationPolicyConfig: async () => ({ version: "quiet-v1", configuration: {
            ...defaultMessageAutomationPolicy(), pastExpiryHours: 24,
            quietHours: { timezone: "Asia/Seoul", enabled: quietEnabled, start: "21:00", end: "09:00", action: "DEFER", recipientGroups: ["CAREGIVER"] },
        } }) };
        Object.assign(logRepository, {
            resolvePolicyRecipientGroups: async () => [{ recipientPhone: job.recipientPhone,
                recipientGroups: ["CAREGIVER"], dueAt: job.scheduledFor }],
            claimProviderAttempt: async (log: MessageLogEntity) => {
                const selector = { id: log.id, branchId: log.branchId, providerAcceptanceState: "prepared" };
                const started = await logModel.updateMany({ where: selector, data: {
                    providerAcceptanceState: "started", providerCallStartedAt: new Date(),
                } });
                if (started.count !== 1) return null;
                log.markProviderCallStarted();
                return log;
            },
        });
        const lock = { runExclusive: async (_branchId: string, work: (tx: Prisma.TransactionClient) => Promise<unknown>) => work(tx as never) };
        const quiet = new MessageQuietHoursService(settings as never, logRepository, lock as never);
        const provider = jest.fn(async () => ({ request: { receiver: job.recipientPhone, msgType: "LMS" },
            response: { result_code: 1, message: "success", msg_id: 123, success_cnt: 1, error_cnt: 0 } }));
        const templates = { resolve: async () => ({ content: "{{clientName}} {{serviceEndDate}}", version: "template-v1", hash: "template-hash", requiredVariableKeys: [] }) };
        const deliveryRules = { findByIdIncludingGlobal: jest.fn(async () => f.careRule) };
        const sms = new SmsTriggerDeliveryService({ sendSms: provider } as never, {} as never, logRepository,
            new SmsProviderAcceptanceService(logRepository), undefined,
            { consumePreparation: async () => true, consumeDispatch: async () => undefined } as never,
            deliveryRules as never, settings as never, templates as never, quiet, repository);
        Object.assign(f.service, { smsDelivery: sms, deliveryService: sms });
        const send = async () => {
            job.markProcessing("quiet-claim", new Date(Date.now() + 60_000));
            const prepared = await sms.prepareJob(job); if (!prepared) throw new Error("Missing preparation");
            job.markDispatchAuthorized();
            return sms.sendPreparedJob(job, prepared);
        };
        const eligibility = [{ branchId, automaticEnabled: true, retryEnabled: false, intervalMinutes: 1, pastExpiryHours: 24 }];
        return { ...f, job, logs, sms, send, provider, repository, eligibility, sqls, tx, deliveryRules };
    }

    it("defers the refreshed current caregiver body until its retained backoff expires", async () => {
        const f = await quietRefreshFixture(false);
        f.job.attempts = 2; f.job.nextAttemptAt = new Date(Date.now() + 600_000);
        const deadline = new Date(f.job.nextAttemptAt), scheduledFor = new Date(f.job.scheduledFor), key = f.job.dedupeKey;
        const expired = isSelectedMessageJobExpired(f.job, 24, new Date());
        f.schedule.endDate = new Date("2026-11-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(f.job).toMatchObject({ attempts: 2, nextAttemptAt: deadline, scheduledFor, dedupeKey: key });
        expect(isSelectedMessageJobExpired(f.job, 24, new Date())).toBe(expired);
        const eligibility = f.eligibility.map(branch => ({ ...branch, retryEnabled: true }));
        const poll = async () => {
            const selected = await f.repository.consumeDispatchSlotsAndFindDueJobs(eligibility, new Date());
            if (selected.length) expect(await f.send()).toBe(true);
        };
        await poll(); expect(f.provider).not.toHaveBeenCalled();
        jest.setSystemTime(new Date(deadline.getTime() - 1));
        await poll(); expect(f.provider).not.toHaveBeenCalled();
        jest.setSystemTime(deadline);
        await poll(); expect(f.provider).toHaveBeenCalledTimes(1);
        expect(f.provider).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("2026-11-25") }));
    });

    it("keeps a persisted quiet queue association through changed same-key caregiver source and real acceptance preparation", async () => {
        const f = await quietRefreshFixture();
        expect(await f.send()).toBe(false);
        const hold = parseMessageQuietHold(f.logs[0]!["variables"])!;
        expect(hold.releaseAt.toISOString()).toBe("2026-11-02T00:00:00.000Z");
        const key = f.logs[0]!["providerAcceptanceKey"], fingerprint = f.logs[0]!["providerAcceptanceFingerprint"];
        const originalTime = new Date(f.job.scheduledFor), originalKey = f.job.dedupeKey;
        f.schedule.endDate = new Date("2026-11-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(f.job).toMatchObject({ scheduledFor: originalTime, dedupeKey: originalKey, attempts: 0, nextAttemptAt: hold.releaseAt });
        expect(f.logs).toHaveLength(1);
        expect(f.logs[0]).toMatchObject({ status: "pending", providerAcceptanceState: "prepared", providerCallStartedAt: null,
            nextRetryAt: null, triggerJobId: f.job.id, providerAcceptanceKey: key });
        expect(f.logs[0]!["providerAcceptanceFingerprint"]).not.toBe(fingerprint);
        expect(parseMessageQuietHold(f.logs[0]!["variables"])).toEqual(hold);
        expect(f.logs[0]!["messageBody"]).toContain("2026-11-25");
        expect(await f.repository.findDueQuietQueueJobs(f.eligibility, new Date())).toEqual([]);
        expect(f.provider).not.toHaveBeenCalled();
        jest.setSystemTime(new Date(hold.releaseAt.getTime() - 60_000));
        expect(await f.repository.findDueQuietQueueJobs(f.eligibility, new Date())).toEqual([]);
        expect(f.provider).not.toHaveBeenCalled();
        expect(parseMessageQuietHold(f.logs[0]!["variables"])).toEqual(hold);
        // Beyond scheduled-time expiry, inside release-time expiry, retry policy OFF.
        jest.setSystemTime(new Date("2026-11-02T02:00:00Z"));
        expect(isSelectedMessageJobExpired(f.job, 24, new Date())).toBe(true);
        expect(isSelectedMessageJobExpired(f.job, 24, new Date(), hold.releaseAt)).toBe(false);
        expect((await f.repository.findDueQuietQueueJobs(f.eligibility, new Date())).map(job => job.id)).toEqual([f.job.id]);
        const queueSql = f.sqls.find(sql => sql.sql.includes("WITH policy(branch_id, automatic_enabled)"))!;
        expect(queueSql.sql).toContain("quietHoursOriginalScheduledFor");
        expect(queueSql.sql).not.toContain("retry_enabled");
        expect(await f.send()).toBe(true);
        expect(f.provider).toHaveBeenCalledTimes(1);
        expect(f.provider).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("2026-11-25") }));
        expect(f.logs).toHaveLength(1);
    });

    it("refreshes a never-started quiet hold after a release-time transient deferral without resetting its retry deadline", async () => {
        const f = await quietRefreshFixture();
        expect(await f.send()).toBe(false);
        const hold = parseMessageQuietHold(f.logs[0]!["variables"])!;
        const key = f.logs[0]!["providerAcceptanceKey"], fingerprint = f.logs[0]!["providerAcceptanceFingerprint"];
        const scheduledFor = new Date(f.job.scheduledFor), dedupeKey = f.job.dedupeKey;
        // A transient failure while preparing the released reservation increments
        // the trigger retry count without starting its prepared provider attempt.
        jest.setSystemTime(new Date("2026-11-02T02:00:00Z"));
        f.deliveryRules.findByIdIncludingGlobal.mockRejectedValueOnce(new Error("QA-transient rule read"));
        f.job.markProcessing();
        await expect(f.sms.prepareJob(f.job)).rejects.toThrow("Rule retry policy could not be read");
        f.job.defer("transient", "Rule retry policy could not be read", 300_000);
        const deadline = new Date(f.job.nextAttemptAt!);
        expect(f.job).toMatchObject({ status: "pending", attempts: 1, claimToken: null, processingDeadlineAt: null });
        expect(f.logs[0]).toMatchObject({ status: "pending", attempts: 0, nextRetryAt: null,
            providerAcceptanceState: "prepared", providerCallStartedAt: null });
        f.schedule.endDate = new Date("2026-11-25Z");

        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);

        expect(f.job).toMatchObject({ status: "pending", attempts: 1, nextAttemptAt: deadline, scheduledFor, dedupeKey });
        expect(f.job.payload.caregiverSourceSnapshot!.schedule.endDate).toBe("2026-11-25T00:00:00.000Z");
        expect(f.logs).toHaveLength(1);
        expect(f.logs[0]).toMatchObject({ status: "pending", attempts: 0, nextRetryAt: null,
            providerAcceptanceKey: key, providerAcceptanceState: "prepared", providerCallStartedAt: null });
        expect(f.logs[0]!["providerAcceptanceFingerprint"]).not.toBe(fingerprint);
        expect(parseMessageQuietHold(f.logs[0]!["variables"])).toEqual(hold);
        expect(f.logs[0]!["messageBody"]).toContain("2026-11-25");
        expect(isSelectedMessageJobExpired(f.job, 24, new Date())).toBe(true);
        expect(isSelectedMessageJobExpired(f.job, 24, new Date(), hold.releaseAt)).toBe(false);
        // After a transient trigger deferral, ordinary retry policy still governs
        // selection; the separate unattempted quiet queue must not revive it.
        expect(await f.repository.findDueQuietQueueJobs(f.eligibility, new Date())).toEqual([]);
        const eligibility = f.eligibility.map(branch => ({ ...branch, retryEnabled: true }));
        expect(await f.repository.consumeDispatchSlotsAndFindDueJobs(eligibility, new Date())).toEqual([]);
        jest.setSystemTime(new Date(deadline.getTime() - 1));
        expect(await f.repository.consumeDispatchSlotsAndFindDueJobs(eligibility, new Date())).toEqual([]);
        expect(f.provider).not.toHaveBeenCalled();
        jest.setSystemTime(deadline);
        expect(await f.repository.findDueQuietQueueJobs(f.eligibility, new Date())).toEqual([]);
        expect(await f.repository.consumeDispatchSlotsAndFindDueJobs(f.eligibility, new Date())).toEqual([]);
        const selected = await f.repository.consumeDispatchSlotsAndFindDueJobs(eligibility, new Date());
        expect(selected.map(job => job.id)).toEqual([f.job.id]);
        expect(selected[0]!.dispatchSelection).toMatchObject({ expired: false, anchor: hold.releaseAt });
        expect(await f.send()).toBe(true);
        expect(f.provider).toHaveBeenCalledTimes(1);
        expect(f.provider).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("2026-11-25") }));
        expect(f.logs).toHaveLength(1);
    });

    it("leaves another rule's hold and an unbound hold untouched while rebinding the current draft", async () => {
        const f = await quietRefreshFixture(); await f.send();
        const other = { ...structuredClone(f.logs[0]!), id: 99, triggerJobId: "other-rule-job", providerAcceptanceKey: "other-rule-key" };
        const unbound = { ...structuredClone(f.logs[0]!), id: 100, triggerJobId: null, providerAcceptanceKey: "unbound-key" };
        f.logs.push(other, unbound);
        const before = structuredClone([other, unbound]);
        f.schedule.endDate = new Date("2026-11-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(f.logs.slice(1)).toEqual(before);
        expect(f.logs[0]!["messageBody"]).toContain("2026-11-25");
        expect(f.provider).not.toHaveBeenCalled();
    });

    it.each(["sent", "started", "uncertain"])("refuses source regeneration for a physically unsafe bound %s log", async state => {
        const f = await quietRefreshFixture(); await f.send();
        if (state === "sent") Object.assign(f.logs[0]!, { status: "sent", aligoMid: "123", providerAcceptedAt: new Date() });
        else Object.assign(f.logs[0]!, { providerAcceptanceState: state, providerCallStartedAt: new Date() });
        const before = structuredClone(f.logs);
        f.schedule.endDate = new Date("2026-11-25Z");
        await expect(f.service.reconcileServiceRecordDateRules(branchId, 7, scope)).rejects.toThrow();
        expect(f.logs).toEqual(before);
        expect(f.provider).not.toHaveBeenCalled();
        expect(f.rows[0]!.payload.caregiverSourceSnapshot!.schedule.endDate).toBe("2026-11-20T00:00:00.000Z");
    });

    it("keeps attempts, backoff and expiry eligibility when current caregiver data changes at the same key and time", async () => {
        const f = fixture(); f.activeRules.splice(0, f.activeRules.length, f.careRule);
        f.schedule.startDate = new Date("2026-10-31Z");
        const recipe = (await f.recipients.resolve(branchId, 7, [f.careRule], f.tx as never)).recipients[0]!.recipe!;
        const deadline = new Date("2026-11-01T02:00:00Z");
        const previous = Object.assign(MessageTriggerJobEntity.create(recipe), { id: "care-backoff", canceledByUser: false,
            attempts: 2, nextAttemptAt: deadline });
        f.rows.push(previous);
        f.schedule.endDate = new Date("2026-11-25Z");
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        expect(previous).toMatchObject({ id: "care-backoff", attempts: 2, nextAttemptAt: deadline,
            scheduledFor: recipe.scheduledFor, dedupeKey: recipe.dedupeKey, status: "pending" });
        expect(previous.payload.caregiverSourceSnapshot!.schedule.endDate).toBe("2026-11-25T00:00:00.000Z");
        expect(f.jobs.upsertPendingForRuleGeneration).toHaveBeenCalledWith(expect.anything(), f.careRule.updatedAt,
            f.careRule.jobsStale, false, f.tx, expect.objectContaining({ id: "care-backoff", attempts: 2 }));
        expect(f.gate.bindMaterialization).toHaveBeenCalledTimes(1);
        expect(previous.scheduledFor.getTime() + 24 * 3_600_000 < deadline.getTime()).toBe(true);
    });

    it.each([false, true])("refreshes a same-key caregiver START snapshot on END change alongside a client move, retrying processing conflicts (due=%s)", async (due) => {
        const f = fixture(); f.activeRules.push(f.careRule); f.seed();
        if (due) f.schedule.startDate = new Date("2026-10-31Z");
        const oldRecipe = (await f.recipients.resolve(branchId, 7, [f.careRule], f.tx as never)).recipients[0]!.recipe!;
        const caregiver = Object.assign(MessageTriggerJobEntity.create(oldRecipe), { id: "care-job", canceledByUser: false, status: "processing" as const });
        f.rows.push(caregiver);
        f.client.endDate = new Date("2026-11-25Z"); f.schedule.endDate = new Date("2026-11-25Z");
        const authority = new AgentAutomationJobAuthorityService({} as never, f.sources as never, {} as never, undefined, f.recipients);
        const sourceGate = authority as unknown as { currentCaregiverRecipe: (tx: unknown, job: MessageTriggerJobEntity, render: unknown) => Promise<unknown> };
        const render = async () => ({ message: "QA-synthetic 2026-11-25", receiver: "01000000011" });
        expect(await sourceGate.currentCaregiverRecipe(f.tx, caregiver, render)).toBeNull();
        await expect(f.service.reconcileServiceRecordDateRules(branchId, 7, scope)).rejects.toThrow("processing reservation");
        expect(f.rows).toHaveLength(2);
        f.rows.find((row) => row.id === "care-job")!.status = "pending";
        await f.service.reconcileServiceRecordDateRules(branchId, 7, scope);
        const refreshed = f.rows.find((row) => row.id === "care-job")!;
        expect(refreshed.dedupeKey).toBe(oldRecipe.dedupeKey);
        expect(refreshed.scheduledFor).toEqual(oldRecipe.scheduledFor);
        expect(refreshed.payload.caregiverSourceSnapshot!.schedule.endDate).toBe("2026-11-25T00:00:00.000Z");
        expect(await sourceGate.currentCaregiverRecipe(f.tx, refreshed, render)).not.toBeNull();
        expect(f.rows.filter((row) => row.ruleId === "end" && row.status === "pending")).toHaveLength(1);
    });
});

describe("held client dispatch crash recovery", () => {
    const night = new Date("2026-11-03T13:00:00.000Z");
    const release = new Date("2026-11-03T23:00:00.000Z");

    beforeEach(() => jest.useFakeTimers({ now: night }));
    afterEach(() => jest.useRealTimers());

    async function setup() {
        const f = memoryQueue("안내 {{name}}");
        const rule = new MessageTriggerRuleEntity("rule-quiet-recovery", f.branchId, "Greeting", true,
            MessageTriggerEventType.CLIENT_CREATED, MessageTriggerOffsetType.IMMEDIATE, 0, MessageTriggerRecipientType.CLIENT,
            MessageTriggerTemplateKey.CLIENT_GREETING, night, night);
        f.tables["message_trigger_rule"]!.push({ ...rule, deletedAt: null });
        const client = { id: 7, name: "이전 이름", phone: "01000000011", createdAt: night, type: null,
            startDate: null, endDate: null, serviceEndNoticeSentAt: null, serviceRecordIncomplete: false };
        Object.assign(f.tables["client"]![0]!, client);
        jest.spyOn(f.core, "readClientAutomationSource").mockResolvedValue(client);
        Object.assign(f.core, { ruleRepository: { findByIdIncludingGlobal: async () => rule }, smsDelivery: f.sms });
        f.configuration.pastExpiryHours = 1;
        f.configure(f.configuration);
        const job = await f.jobs.create(MessageTriggerJobEntity.create({
            ...buildClientMessageRecipe(rule, client, night)!, branchId: f.branchId,
        }));
        const dispatch = () => f.core.dispatchPendingJobNow(job.id, { expectedBranchId: f.branchId });
        expect(await dispatch()).toMatchObject({ status: "pending", nextAttemptAt: release, attempts: 0 });
        const draft = structuredClone(f.tables["message_log"]![0]!);
        const transact = f.db.$transaction.getMockImplementation()!;
        const update = f.db.message_trigger_job.updateMany.getMockImplementation()!;
        const updateRecipe = f.jobs.updateClaimedRecipe.bind(f.jobs);
        let supplied: Prisma.TransactionClient | undefined;
        const recipeOnly = (data: Record<string, unknown>) => "recipientPhone" in data && "payload" in data && !("status" in data);
        f.db.message_trigger_job.updateMany.mockImplementation(async args => {
            expect(supplied && recipeOnly(args.data)).toBeFalsy();
            return update(args);
        });
        f.db.$transaction.mockImplementation(work => transact(async () => {
            const tx = { ...f.db, message_trigger_job: { ...f.db.message_trigger_job, updateMany: update } } as unknown as Prisma.TransactionClient;
            supplied = tx;
            try { return await work(tx); }
            finally { supplied = undefined; }
        }));
        jest.spyOn(f.jobs, "updateClaimedRecipe").mockImplementation(async (candidate, tx) => {
            expect(tx).toBe(supplied);
            expect(tx).not.toBe(f.db);
            return updateRecipe(candidate, tx);
        });
        const read = async () => (await f.jobs.findByIdInBranch(f.branchId, job.id))!;
        jest.spyOn(f.jobs, "findStaleProcessingSystemScope").mockImplementation(async () => {
            const stale = await read();
            return stale.status === "processing" && stale.processingDeadlineAt!.getTime() <= Date.now() ? [stale] : [];
        });
        jest.spyOn(f.jobs, "reclaimWithClaimFence").mockImplementation(async (reclaimed, snapshot) => {
            const row = f.tables["message_trigger_job"]![0]!;
            expect(row).toMatchObject(snapshot);
            Object.assign(row, { status: reclaimed.status, attempts: reclaimed.attempts, nextAttemptAt: reclaimed.nextAttemptAt,
                claimToken: null, processingDeadlineAt: null });
            return true;
        });
        client.name = "현재 이름";
        Object.assign(f.tables["client"]![0]!, client);
        f.configuration.quietHours.enabled = false;
        f.configure(f.configuration);
        jest.setSystemTime(release);
        return { ...f, client, rule, draft, dispatch, read };
    }

    const internal = (core: MessageTriggerService) => core as unknown as {
        refreshClaimedClientRecipient(job: MessageTriggerJobEntity): Promise<boolean>;
        reclaimStaleProcessingJobs(): Promise<void>;
    };

    it("reclaims a committed name-only quiet rebind at its release and sends through the original draft", async () => {
        const f = await setup();
        const dispatcher = internal(f.core);
        const refresh = dispatcher.refreshClaimedClientRecipient.bind(dispatcher);
        const writes = jest.spyOn(f.jobs, "updateClaimedRecipe");
        const crash = jest.spyOn(dispatcher, "refreshClaimedClientRecipient").mockImplementationOnce(async job => {
            expect(await refresh(job)).toBe(true);
            throw new Error("worker stopped after updating held recipient");
        });
        await expect(f.dispatch()).rejects.toThrow("worker stopped after updating held recipient");
        expect(f.aligo.sendSms).not.toHaveBeenCalled();
        const processing = await f.read();
        jest.setSystemTime(processing.processingDeadlineAt!);
        await dispatcher.reclaimStaleProcessingJobs();

        expect(await f.read()).toMatchObject({ status: "pending", attempts: 0, nextAttemptAt: release });
        expect(await f.dispatch()).toMatchObject({ status: "sent" });
        expect(crash).toHaveBeenCalledTimes(2);
        expect(writes).toHaveBeenCalledTimes(1);
        expect(f.aligo.sendSms).toHaveBeenCalledTimes(1);
        expect(f.aligo.sendSms).toHaveBeenCalledWith(expect.objectContaining({ receiver: f.client.phone, message: "안내 현재 이름" }));
        expect(f.tables["message_log"]).toEqual([expect.objectContaining({ id: f.draft["id"], providerAcceptanceState: "accepted" })]);
    });

    it("reclaims the original quiet draft if a crash aborts the rebind transaction, then rebinds and sends once", async () => {
        const f = await setup();
        const dispatcher = internal(f.core);
        const writes = jest.spyOn(f.jobs, "updateClaimedRecipe");
        const before = await f.read();
        f.db.message_log.updateMany.mockRejectedValueOnce(new Error("worker stopped before committing the draft rewrite"));

        await expect(f.dispatch()).rejects.toThrow("worker stopped before committing the draft rewrite");

        expect(f.tables["message_log"]).toEqual([f.draft]);
        expect(await f.read()).toMatchObject({ status: "processing", payload: before.payload, recipientPhone: before.recipientPhone });
        const processing = await f.read();
        jest.setSystemTime(processing.processingDeadlineAt!);
        await dispatcher.reclaimStaleProcessingJobs();

        expect(await f.read()).toMatchObject({ status: "pending", attempts: 0, nextAttemptAt: release });
        expect(await f.dispatch()).toMatchObject({ status: "sent" });
        expect(writes).toHaveBeenCalledTimes(2);
        expect(f.aligo.sendSms.mock.calls).toEqual([[expect.objectContaining({ receiver: f.client.phone, message: "안내 현재 이름" })]]);
        expect(f.tables["message_log"]).toEqual([expect.objectContaining({ id: f.draft["id"], providerAcceptanceState: "accepted" })]);
    });

    it("defers an already retried quiet job on stale reclaim but still uses the release as expiry anchor", async () => {
        const f = await setup();
        const dispatcher = internal(f.core);
        f.tables["message_trigger_job"]![0]!["attempts"] = 1;
        const refresh = dispatcher.refreshClaimedClientRecipient.bind(dispatcher);
        const writes = jest.spyOn(f.jobs, "updateClaimedRecipe");
        jest.spyOn(dispatcher, "refreshClaimedClientRecipient").mockImplementationOnce(async job => {
            expect(await refresh(job)).toBe(true);
            throw new Error("worker stopped after committing a rebind with one prior deferral");
        });
        await expect(f.dispatch()).rejects.toThrow("worker stopped after committing a rebind with one prior deferral");

        const { processingDeadlineAt: deadline } = await f.read();
        jest.setSystemTime(deadline!);
        await dispatcher.reclaimStaleProcessingJobs();
        const retryAt = new Date(Date.now() + f.configuration.triggerRetryIntervalMinutes * 60_000);
        expect(await f.read()).toMatchObject({ status: "pending", attempts: 2, nextAttemptAt: retryAt });
        expect(await f.jobs.readQuietHold(await f.read())).toMatchObject({ releaseAt: release });
        expect(retryAt.getTime() - night.getTime()).toBeGreaterThan(3_600_000);
        expect(retryAt.getTime() - release.getTime()).toBeLessThan(3_600_000);

        jest.setSystemTime(retryAt);
        expect(await f.dispatch()).toMatchObject({ status: "sent", attempts: 2 });
        expect(writes).toHaveBeenCalledTimes(1);
        expect(f.aligo.sendSms.mock.calls).toEqual([[expect.objectContaining({ receiver: f.client.phone, message: "안내 현재 이름" })]]);
        expect(f.tables["message_log"]).toEqual([expect.objectContaining({ id: f.draft["id"], providerAcceptanceState: "accepted" })]);
    });

    it("refuses preparation of a rebound phone that is outside the task's grandfathered coverage", async () => {
        const f = await setup();
        const oldClient = { ...f.client, name: "이전 이름" };
        Object.assign(f.client, oldClient);
        const id = (tail: number) => `99000000-0000-4000-8000-${String(tail).padStart(12, "0")}`;
        const scope: AgentAutomationScope = { branchId: f.branchId, clientId: f.client.id,
            clientIdentity: agentBindingHash({ version: 1, resource: "client", id: f.client.id, createdAt: oldClient.createdAt.toISOString() }),
            kind: "client-rule", ruleId: f.rule.id, scheduleId: null, scheduleIdentity: null, recipientType: "client" };
        const policy = { dispatchEnabled: true, senderApproved: true, senderIdentityDigest: "a".repeat(64),
            senderApprovedAt: null, pastTriggerEnabled: true, pastTriggerConfig: { sendIntervalMinutes: 3, ruleOrder: [] } };
        const render = f.sms.resolveCanonicalDeliverySnapshot.bind(f.sms);
        const describe = () => describeClientMessageEffect({ branchId: f.branchId,
            subject: { kind: "client", clientId: scope.clientId, clientIdentity: scope.clientIdentity },
            rule: f.rule, client: f.client, change: "create", policy, now: night,
            delivery: { resolveCanonicalDeliverySnapshot: render } });
        const reviewed = await describe();
        if (reviewed.status !== "effect") throw new Error("Expected a grandfatherable old recipe");
        const coverage: AgentAutomationCoverage = { kind: "coverage", version: 1, id: id(1), scope: agentAutomationCoverageScope(scope),
            origin: { kind: "task", userId: id(2), actionId: id(3), taskId: id(4), taskRevision: 1, consentEventId: id(5) },
            mutationDigest: "b".repeat(64), sequence: 1, previousId: null, recordedAt: night.toISOString(), recordDigest: "",
            grandfatheredScopes: [{ scope, fingerprint: agentAutomationGrandfatheredFingerprint(reviewed.effect) }] };
        coverage.recordDigest = agentAutomationCoverageRecordDigest(coverage);
        const reference = agentAutomationTaskCommitReference({ actionId: id(3), taskId: id(4), taskRevision: 1,
            batch: { authorities: [], coverages: [coverage] } });
        const verifyTaskCommitReference = jest.fn().mockResolvedValue(true);
        const authority = new AgentAutomationAuthorityService({ verifyTaskCommitReference,
            readLineageEvidence: async () => ({ batch: { authorities: [], coverages: [coverage] }, creationSubjects: [] }),
        } as never);
        const sources = { readClientAutomationSource: async () => f.client,
            readClientAutomationSettings: async () => ({ status: "available", rules: [f.rule], ...policy }) };
        const jobAuthority = new AgentAutomationJobAuthorityService(authority, sources as never, f.sender as never);
        const gate = new AgentAutomationDeliveryGateService(f.db as never, f.lock, jobAuthority);
        const stored = f.tables["message_trigger_job"]![0]!;
        const job = await f.read();
        job.payload.taskAutomationReference = reference;
        job.markProcessing("fixture-coverage-claim", new Date(release.getTime() + 60_000));
        job.quietHold = parseMessageQuietHold(f.draft["variables"])!;
        Object.assign(stored, structuredClone(job));

        expect(await gate.authorizePreparation(job, render, async () => ({ kind: "allow" }))).toEqual({ kind: "allow" });
        f.client.phone = "01000000022";
        Object.assign(f.tables["client"]![0]!, f.client);
        const current = await describe();
        if (current.status !== "effect") throw new Error("Expected a canonical recipe for the new phone");
        expect(agentAutomationGrandfatheredFingerprint(current.effect)).not.toBe(coverage.grandfatheredScopes[0]!.fingerprint);

        const originalJob = structuredClone(stored);
        const rebound = Object.assign(Object.create(MessageTriggerJobEntity.prototype) as MessageTriggerJobEntity, job, {
            payload: { ...buildClientMessageRecipe(f.rule, f.client, night)!.payload, taskAutomationReference: reference },
            recipientPhone: f.client.phone,
        });
        const fenced = jest.spyOn(authority, "check");
        expect(await f.db.$transaction(async tx => {
            const locked = await f.jobs.lockClaimedQuietJob(job, tx);
            expect(locked).not.toBeNull();
            return f.sms.refreshClaimedQuietAttempt(job, locked!.payload, tx, async () =>
                await f.jobs.updateClaimedRecipe(rebound, tx) ? rebound : null);
        })).toBe("rebound");

        expect(await gate.authorizePreparation(rebound, render, async () => ({ kind: "allow" }))).toEqual({
            kind: "stale", reason: AUTOMATION_CONSENT_CANCEL_REASON,
        });
        expect(await fenced.mock.results[0]!.value).toEqual({ status: "refused", reason: "automation-consent-denied" });
        expect(verifyTaskCommitReference).toHaveBeenCalledTimes(2);

        // The live dispatcher must preserve the original draft instead of
        // rebinding a message whose old task authority no longer covers it.
        Object.assign(stored, originalJob, { status: "pending", claimToken: null, processingDeadlineAt: null });
        f.tables["message_log"]![0] = f.draft;
        Object.assign(f.core, { automationDeliveryGate: gate });
        const rebind = jest.mocked(f.jobs.updateClaimedRecipe).mockClear();
        expect(await f.dispatch()).toMatchObject({ status: "canceled", recipientPhone: oldClient.phone,
            cancelReason: "고객 전화번호가 변경되어 이전 번호로 발송하지 않았습니다", payload: { taskAutomationReference: reference } });
        expect(rebind).not.toHaveBeenCalled();
        expect(f.tables["message_log"]).toEqual([f.draft]);
        expect(f.aligo.sendSms).not.toHaveBeenCalled();
    });
});
