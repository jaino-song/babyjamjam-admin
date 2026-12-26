import { allowsLegacyServiceRecordLink } from "./service-record-legacy-link-target";
import { RECEIPT_RECOVERY_PREFIX, isReceiptRecoveryReason, readReceiptObservation, receiptRuleSlot } from "domain/constants/receipt-job-recovery";
import { MessageTriggerRecipientResolverService, describeCaregiverMessageEffect } from "./message-trigger-recipient-resolver.service";
import { isCaregiverTriggerTemplate } from "domain/constants/message-trigger-catalog";
import { Injectable, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";
import { AgentAutomationAuthorityService, type AgentAutomationAuthorityCheck, type DescribeCurrentAutomationEffect } from "application/agent/agent-automation-authority.service";
import { AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY, isReservedAutomationJob } from "domain/constants/agent-automation-storage";
import { MessageTriggerEventType, MessageTriggerOffsetType, MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { isManualMessageTriggerJob } from "domain/constants/message-trigger-job-ownership";
import { SERVICE_RECORD_LINK_RULE_ID } from "domain/constants/service-record-link-message";
import { isServiceRecordReminderRuleId } from "domain/constants/service-record-reminder-message";
import type { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import { AligoDefaultSenderPolicyService } from "./aligo-default-sender-policy.service";
import { ClientAutomationSourceReader } from "./client-automation-source.reader";
import { describeClientMessageEffect } from "./client-message-effect-recipe";
import { buildEmployeeAssignmentMessageEffect } from "./employee-assignment-message-effect-recipe";
import {
    describeServiceRecordLinkEffect,
    DEFAULT_MOBILE_SERVICE_RECORD_BASE_URL,
    type ServiceRecordLinkCaseSource,
    type ServiceRecordLinkScheduleSource,
    type ServiceRecordLinkTokenSource,
} from "./service-record-link-automation-effect-recipe";
import type { SmsTriggerDeliverySnapshot } from "./sms-trigger-delivery.service";
import { agentAutomationConcreteJobDigest, agentAutomationSourcePayload } from "./agent-automation-job-binding";
import { buildClientMessageRecipe, buildEmployeeAssignmentMessageRecipe, buildMessageRecipeDedupeKey } from "./message-trigger-recipes";
import { withServiceEndNoticePreviewLink } from "./service-end-notice-preview";
import { z } from "zod";
import { parseAgentAutomationTaskCommitReference } from "application/agent/agent-automation-storage.schema";
import type { AgentAutomationTaskCommitReference } from "domain/entities/agent-automation-consent";

const catchUpSchema = z.object({ batchId: z.string(), sequence: z.number().int().positive(),
    intervalMinutes: z.number().int().nonnegative(), originalScheduledFor: z.iso.datetime(),
    predecessorDedupeKey: z.string().min(1).nullable() }).strict();
type CatchUpMetadata = z.infer<typeof catchUpSchema>;

const MAX_CATCH_UP_PREDECESSOR_CHAIN = 500;
const CATCH_UP_PREDECESSOR_STATUSES = new Set([
    "pending", "processing", "dispatching", "sent", "failed", "canceled", "needs_setup",
]);

export type CanonicalAutomationRenderer = (job: MessageTriggerJobEntity, transaction: Prisma.TransactionClient) => Promise<Readonly<SmsTriggerDeliverySnapshot>>;

/**
 * Reads the actual source recipe for the authority resolver. The delivery owner
 * supplies its canonical renderer, avoiding a trigger/delivery dependency cycle.
 * Callers retain the branch lock through job generation or final dispatch CAS.
 * This adapter does not stamp jobs, persist cancellation, or send a message.
 */
@Injectable()
export class AgentAutomationJobAuthorityService {
    constructor(
        private readonly authority: AgentAutomationAuthorityService,
        private readonly sources: ClientAutomationSourceReader,
        private readonly sender: AligoDefaultSenderPolicyService,
        @Optional()
        private readonly configService?: ConfigService,
        private readonly caregiverRecipients?: MessageTriggerRecipientResolverService,
    ) {}

    async checkAutomaticJob(
        transaction: Prisma.TransactionClient,
        job: MessageTriggerJobEntity,
        mode: "materialize" | "dispatch",
        render: CanonicalAutomationRenderer,
        preparedSnapshotHash?: string,
    ): Promise<AgentAutomationAuthorityCheck> {
        const refuse = (): AgentAutomationAuthorityCheck => ({ status: "refused", reason: "automation-authority-unavailable" });
        try {
            if (isReservedAutomationJob(job) || isManualMessageTriggerJob(job) || !job.branchId || !job.clientId) return refuse();
            const recipientType = job.recipientType === MessageTriggerRecipientType.CLIENT ? "client"
                : job.recipientType === MessageTriggerRecipientType.PRIMARY_EMPLOYEE ? "primary-employee"
                    : job.recipientType === MessageTriggerRecipientType.SECONDARY_EMPLOYEE ? "secondary-employee" : null;
            if (!recipientType) return refuse();
            const kind = job.ruleId === SERVICE_RECORD_LINK_RULE_ID ? "service-record-link"
                : isServiceRecordReminderRuleId(job.ruleId) ? "service-record-reminder"
                : isCaregiverTriggerTemplate(job.templateKey) ? "caregiver-service" : job.employeeScheduleId === null ? "client-rule" : "employee-assignment";
            const payload = job.payload as unknown as Record<string, unknown>;
            const seal = Object.prototype.hasOwnProperty.call(payload, AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY)
                ? payload[AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY] : undefined;
            const hasTaskReference = Object.prototype.hasOwnProperty.call(payload, "taskAutomationReference");
            const parsedTaskReference = hasTaskReference
                ? parseAgentAutomationTaskCommitReference(payload["taskAutomationReference"])
                : undefined;
            if (hasTaskReference && !parsedTaskReference) return refuse();
            const taskReference: AgentAutomationTaskCommitReference | undefined = parsedTaskReference ?? undefined;
            if (kind === "caregiver-service" && !await this.currentCaregiverRecipe(transaction, job, render, preparedSnapshotHash)) return refuse();
            const concreteJobDigest = agentAutomationConcreteJobDigest(job);
            // A transient/copied object cannot authorize another row. Materializers
            // insert/upsert, validate, then stamp within their existing transaction.
            const stored = await transaction.message_trigger_job.findFirst({ where: { id: job.id, branchId: job.branchId } });
            if (!stored || isReservedAutomationJob(stored) || agentAutomationConcreteJobDigest(stored) !== concreteJobDigest) return refuse();
            if (mode === "dispatch" && agentBindingHash((stored.payload as Record<string, unknown>)[AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY]) !== agentBindingHash(seal)) return refuse();
            return this.authority.check(transaction, {
                target: { branchId: job.branchId, clientId: job.clientId, kind, ruleId: job.ruleId, scheduleId: job.employeeScheduleId, recipientType },
                mode, seal, concreteJobDigest, taskReference,
            }, async (input) => this.describeCurrentClientEffect(transaction, job, input, render, preparedSnapshotHash, taskReference));
        } catch {
            return refuse();
        }
    }

    private async currentCaregiverRecipe(transaction: Prisma.TransactionClient, job: MessageTriggerJobEntity, render: CanonicalAutomationRenderer, preparedSnapshotHash?: string) {
        if (!this.caregiverRecipients || !job.branchId || !job.clientId || job.payload.caregiverSourceSnapshot?.version !== 1) return null;
        const settings = await this.sources.readClientAutomationSettings(job.branchId, transaction);
        if (settings.status !== "available") return null;
        const rule = settings.rules.find((entry) => entry.id === job.ruleId && entry.branchId === job.branchId && entry.isActive);
        if (!rule || !rule.groupId || rule.templateKey !== job.templateKey || rule.recipientType !== job.recipientType) return null;
        const set = await this.caregiverRecipients.resolve(job.branchId, job.clientId,
            settings.rules.filter((entry) => entry.isActive && entry.groupId === rule.groupId), transaction);
        const row = set.recipients.find((entry) => entry.ruleId === job.ruleId && entry.employeeScheduleId === job.employeeScheduleId && entry.recipe?.dedupeKey === job.dedupeKey);
        if (!set.complete || row?.outcome !== "ready" || !row.recipe) return null;
        const recipe = row.recipe;
        const catchUp = job.payload.catchUp === undefined ? undefined : catchUpSchema.parse(job.payload.catchUp);
        if (catchUp) {
            const client = await this.sources.readClientAutomationSource(job.branchId, job.clientId, transaction);
            if (!client) return null;
            const prefix = `client:${client.id}:`;
            const batchTime = catchUp.batchId.startsWith(prefix) ? new Date(catchUp.batchId.slice(prefix.length)) : new Date(NaN);
            if (!settings.pastTriggerEnabled || Number.isNaN(batchTime.getTime())
                || catchUp.batchId !== `${prefix}${batchTime.toISOString()}`
                || catchUp.intervalMinutes !== settings.pastTriggerConfig.sendIntervalMinutes
                || catchUp.originalScheduledFor !== recipe.scheduledFor.toISOString()
                || (catchUp.sequence === 1) !== (catchUp.predecessorDedupeKey === null)
                || catchUp.sequence > MAX_CATCH_UP_PREDECESSOR_CHAIN
                // Predecessor waits use nextAttemptAt, an operational eligibility
                // field. The source-bound slot and its seal must stay exact.
                || job.scheduledFor.getTime() !== batchTime.getTime() + (catchUp.sequence - 1) * catchUp.intervalMinutes * 60_000) return null;
            if (catchUp.sequence > 1 && !await this.hasCanonicalCatchUpPredecessorChain(transaction, job, catchUp, settings.rules,
                client, batchTime, job.payload.taskAutomationReference, settings.pastTriggerConfig.ruleOrder)) return null;
        }
        const payload = { ...recipe.payload, ...(catchUp ? { catchUp } : {}),
            ...(job.payload.taskAutomationReference ? { taskAutomationReference: job.payload.taskAutomationReference } : {}) };
        if ((!catchUp && job.scheduledFor.getTime() !== recipe.scheduledFor.getTime()) || job.recipientPhone !== recipe.recipientPhone
            || agentBindingHash(agentAutomationSourcePayload(job.payload, job.templateKey)) !== agentBindingHash(payload)) return null;
        const snapshot = await render(job, transaction);
        if (snapshot.message !== row.body || snapshot.receiver !== recipe.recipientPhone || preparedSnapshotHash !== undefined && snapshot.snapshotHash !== preparedSnapshotHash) return null;
        return { rule, recipe, snapshot, settings };
    }

    private async describeCurrentClientEffect(
        transaction: Prisma.TransactionClient,
        job: MessageTriggerJobEntity,
        input: Parameters<DescribeCurrentAutomationEffect>[0],
        render: CanonicalAutomationRenderer,
        preparedSnapshotHash?: string,
        taskReference?: AgentAutomationTaskCommitReference,
    ) {
        // Dedicated schedule/link owners require their bounded recipe adapters;
        // a known task scope cannot acquire authority from a generic substitute.
        if (input.scope.kind === "caregiver-service") {
            const current = await this.currentCaregiverRecipe(transaction, job, render, preparedSnapshotHash);
            if (!current) return null;
            const sender = this.sender.read();
            return describeCaregiverMessageEffect({ branchId: input.scope.branchId, subject: input.subject, rule: current.rule,
                recipe: current.recipe, snapshot: current.snapshot, change: input.change, policy: {
                    dispatchEnabled: current.settings.dispatchEnabled, senderApproved: current.settings.senderApproved,
                    senderIdentityDigest: sender.availability === "available" ? sender.identityDigest : null,
                    senderApprovedAt: current.settings.senderApprovedAt?.toISOString() ?? null,
                    pastTriggerEnabled: current.settings.pastTriggerEnabled, pastTriggerConfig: current.settings.pastTriggerConfig,
                } });
        }
        if (input.scope.kind === "employee-assignment") {
            return this.describeCurrentEmployeeAssignmentEffect(transaction, job, input, render, preparedSnapshotHash, taskReference);
        }
        if (input.scope.kind === "service-record-link") {
            return this.describeCurrentServiceRecordLinkEffect(transaction, job, input, render, preparedSnapshotHash, taskReference);
        }
        if (input.scope.kind !== "client-rule") return null;
        const settings = await this.sources.readClientAutomationSettings(input.scope.branchId, transaction);
        if (settings.status !== "available") return null;
        const rule = settings.rules.find(({ id, branchId }) => id === input.scope.ruleId && branchId === input.scope.branchId);
        const client = await this.sources.readClientAutomationSource(input.scope.branchId, input.scope.clientId, transaction);
        if (!rule || !client || rule.templateKey !== job.templateKey || rule.recipientType !== job.recipientType) return null;
        // Immediate jobs retain their original materialization time at dispatch.
        // Catch-up jobs retain the raw recipe time plus the final stable batch
        // schedule. Neither is rebuilt from the dispatch wall clock.
        const source = agentAutomationSourcePayload(job.payload, job.templateKey);
        const catchUp = source["catchUp"] === undefined ? undefined : catchUpSchema.parse(source["catchUp"]);
        const recovered = job.dedupeKey.startsWith(RECEIPT_RECOVERY_PREFIX)
            ? await this.readReceiptRecoveryBinding(transaction, job, rule) : undefined;
        if (recovered === null) return null;
        const recipeTime = new Date(recovered?.originalDue ?? catchUp?.originalScheduledFor ?? job.scheduledFor);
        const concrete = buildClientMessageRecipe(rule, client, recipeTime);
        if (!concrete) return null;
        if (catchUp) {
            const prefix = `client:${client.id}:`;
            const batchTime = catchUp.batchId.startsWith(prefix) ? new Date(catchUp.batchId.slice(prefix.length)) : new Date(NaN);
            if (!settings.pastTriggerEnabled || Number.isNaN(batchTime.getTime())
                || catchUp.batchId !== `${prefix}${batchTime.toISOString()}`
                || catchUp.intervalMinutes !== settings.pastTriggerConfig.sendIntervalMinutes
                || catchUp.originalScheduledFor !== concrete.scheduledFor.toISOString()
                || (catchUp.sequence === 1) !== (catchUp.predecessorDedupeKey === null)
                || catchUp.sequence > MAX_CATCH_UP_PREDECESSOR_CHAIN
                || job.scheduledFor.getTime() !== batchTime.getTime() + (catchUp.sequence - 1) * catchUp.intervalMinutes * 60_000) return null;
            if (catchUp.sequence > 1 && !await this.hasCanonicalCatchUpPredecessorChain(
                transaction, job, catchUp, settings.rules, client, batchTime, taskReference,
                settings.pastTriggerConfig.ruleOrder,
            )) return null;
            concrete.scheduledFor = job.scheduledFor;
            concrete.dedupeKey = buildMessageRecipeDedupeKey(rule.id, `client:${client.id}`, job.scheduledFor, rule.recipientType);
            concrete.payload = { ...concrete.payload, catchUp };
        }
        if (recovered) {
            concrete.scheduledFor = new Date(Math.max(recovered.originalDue.getTime(), recovered.admittedAt.getTime(), concrete.scheduledFor.getTime()));
            concrete.dedupeKey = RECEIPT_RECOVERY_PREFIX + recovered.parentId;
        }
        if (taskReference) {
            concrete.payload = { ...concrete.payload, taskAutomationReference: taskReference };
        }
        if (job.scheduledFor.getTime() !== concrete.scheduledFor.getTime() || job.dedupeKey !== concrete.dedupeKey
            || job.recipientPhone !== concrete.recipientPhone || agentBindingHash(source) !== agentBindingHash(concrete.payload)) return null;
        const sender = this.sender.read();
        const described = await describeClientMessageEffect({ branchId: input.scope.branchId, subject: input.subject,
            rule, client, change: input.change, now: recovered?.originalDue ?? new Date(), policy: {
                dispatchEnabled: settings.dispatchEnabled, senderApproved: settings.senderApproved,
                senderIdentityDigest: sender.availability === "available" ? sender.identityDigest : null,
                senderApprovedAt: settings.senderApprovedAt?.toISOString() ?? null,
                pastTriggerEnabled: settings.pastTriggerEnabled, pastTriggerConfig: settings.pastTriggerConfig,
            }, delivery: { resolveCanonicalDeliverySnapshot: async (currentJob) => {
                // SERVICE_END_NOTICE's receiptUrl/buttonUrl are enricher-owned:
                // absent pre-enrichment (materialize, and always on the
                // recipe-built `currentJob`, which never carries them) and
                // real post-enrichment (dispatch, on the actual `job`). The
                // system template requires receiptUrl, so rendering either
                // side with its real/missing value would throw (missing
                // required variable) or make the two renders diverge on link
                // text alone. Substituting the SAME fixed preview value on
                // both sides for this structural (recipe-vs-job) comparison
                // keeps it a text comparison only. `describeClientMessageEffect`
                // already applies this same substitution to the recipe-built
                // `currentJob` before handing it to us, so patching it again
                // here is a redundant no-op (the helper is idempotent) kept
                // for defensive clarity -- `job` (candidate) is the render
                // this callback owns and must patch itself.
                const current = await render(withServiceEndNoticePreviewLink(currentJob), transaction);
                const candidate = await render(withServiceEndNoticePreviewLink(job), transaction);
                if (current.snapshotHash !== candidate.snapshotHash) {
                    throw new Error("Automation job no longer matches its current source");
                }
                if (preparedSnapshotHash !== undefined) {
                    // The prepared-snapshot check must prove the REAL staged
                    // render (with the real, enricher-issued link) is exactly
                    // what is about to be authorized, so it renders the job
                    // unpatched. By the time preparedSnapshotHash is supplied
                    // (authorizeDispatch, after prepareJob has enriched and
                    // staged the job), the real link is present and this
                    // render does not throw.
                    const realCandidate = await render(job, transaction);
                    if (realCandidate.snapshotHash !== preparedSnapshotHash) {
                        throw new Error("Automation job no longer matches its current source");
                    }
                }
                return current;
            } } });
        return described.status === "effect" ? described.effect : null;
    }

    private async readReceiptRecoveryBinding(transaction: Prisma.TransactionClient, job: MessageTriggerJobEntity,
        rule: { id: string; groupId: string | null; eventType: string }) {
        const child = await transaction.message_trigger_job.findFirst({
            where: { id: job.id, branchId: job.branchId, clientId: job.clientId, ruleId: job.ruleId,
                recipientType: MessageTriggerRecipientType.CLIENT, templateKey: MessageTriggerTemplateKey.SERVICE_END_NOTICE },
            include: { originalJob: true },
        });
        const parent = child?.originalJob;
        const proof = parent && readReceiptObservation(parent.payload);
        if (!child || !parent || parent.originalJobId !== null || parent.status !== "canceled" || parent.canceledByUser
            || parent.recoveryState !== "admitted" || !isReceiptRecoveryReason(parent.recoveryReason)
            || child.recoveryReason !== parent.recoveryReason || !child.recoveryEpoch || !parent.recoveryEpoch
            || child.recoveryEpoch.getTime() !== parent.recoveryEpoch.getTime()
            || parent.branchId !== child.branchId || parent.clientId !== child.clientId || parent.ruleId !== child.ruleId
            || parent.recipientType !== child.recipientType || parent.templateKey !== child.templateKey
            || job.dedupeKey !== RECEIPT_RECOVERY_PREFIX + parent.id || proof?.event !== rule.eventType
            || proof.slot !== receiptRuleSlot(rule)) return null;
        return { parentId: parent.id, originalDue: parent.scheduledFor, admittedAt: child.createdAt };
    }

    /**
     * Resolve the dedicated link owner under the caller's transaction. The
     * token service has write-oriented APIs and a non-transactional resolver;
     * this path deliberately reads only the rows needed to prove the exact
     * current assignment and URL, then asks the delivery owner for its snapshot.
     */
    private async describeCurrentEmployeeAssignmentEffect(
        transaction: Prisma.TransactionClient,
        job: MessageTriggerJobEntity,
        input: Parameters<DescribeCurrentAutomationEffect>[0],
        render: CanonicalAutomationRenderer,
        preparedSnapshotHash?: string,
        taskReference?: AgentAutomationTaskCommitReference,
    ) {
        const settings = await this.sources.readClientAutomationSettings(input.scope.branchId, transaction);
        if (settings.status !== "available" || input.scope.scheduleId === null || job.employeeScheduleId !== input.scope.scheduleId) {
            return null;
        }
        const rule = settings.rules.find(({ id, branchId }) => id === input.scope.ruleId && branchId === input.scope.branchId);
        if (!rule) return null;

        // The source reader is branch/client scoped and excludes replaced or
        // terminated schedules. It also carries the immutable incarnation
        // needed to keep numeric schedule-id reuse from inheriting authority.
        const schedules = await this.sources.readClientAutomationSchedules(input.scope.branchId, input.scope.clientId, transaction);
        const schedule = schedules.find(({ id }) => id === input.scope.scheduleId);
        if (!schedule || rule.templateKey !== job.templateKey || rule.recipientType !== job.recipientType) return null;

        const source = agentAutomationSourcePayload(job.payload, job.templateKey);
        const concrete = buildEmployeeAssignmentMessageRecipe(rule, schedule, job.scheduledFor);
        if (concrete && taskReference) concrete.payload = { ...concrete.payload, taskAutomationReference: taskReference };
        if (!concrete || job.scheduledFor.getTime() !== concrete.scheduledFor.getTime()
            || job.dedupeKey !== concrete.dedupeKey || job.recipientPhone !== concrete.recipientPhone
            || agentBindingHash(source) !== agentBindingHash(concrete.payload)) return null;

        const sender = this.sender.read();
        const policy = {
            dispatchEnabled: settings.dispatchEnabled,
            senderApproved: settings.senderApproved,
            senderIdentityDigest: sender.availability === "available" ? sender.identityDigest : null,
            senderApprovedAt: settings.senderApprovedAt?.toISOString() ?? null,
            pastTriggerEnabled: settings.pastTriggerEnabled,
            pastTriggerConfig: settings.pastTriggerConfig,
        };
        let snapshot: Readonly<SmsTriggerDeliverySnapshot>;
        try {
            snapshot = await render(job, transaction);
        } catch {
            // EMPLOYEE_ASSIGNED currently has no generic SMS provider mapping;
            // a future bounded delivery owner may supply one. Until then this
            // path remains fail-closed, just like service-record-link.
            return null;
        }
        if (preparedSnapshotHash !== undefined && snapshot.snapshotHash !== preparedSnapshotHash) return null;
        return buildEmployeeAssignmentMessageEffect({
            branchId: input.scope.branchId,
            subject: input.subject,
            rule,
            schedule,
            scheduleIdentity: input.scope.scheduleIdentity ?? "",
            recipe: concrete,
            snapshot,
            change: input.change,
            policy,
        });
    }


    private async describeCurrentServiceRecordLinkEffect(
        transaction: Prisma.TransactionClient,
        job: MessageTriggerJobEntity,
        input: Parameters<DescribeCurrentAutomationEffect>[0],
        render: CanonicalAutomationRenderer,
        preparedSnapshotHash?: string,
        taskReference?: AgentAutomationTaskCommitReference,
    ) {
        if (input.scope.scheduleId === null || job.employeeScheduleId !== input.scope.scheduleId
            || job.ruleId !== SERVICE_RECORD_LINK_RULE_ID
            || job.recipientType !== MessageTriggerRecipientType.PRIMARY_EMPLOYEE
            || job.templateKey !== MessageTriggerTemplateKey.SERVICE_RECORD_LINK) return null;

        const settings = await this.sources.readClientAutomationSettings(input.scope.branchId, transaction);
        if (settings.status !== "available") return null;
        const rule = settings.rules.find(({ id, branchId }) => id === SERVICE_RECORD_LINK_RULE_ID && branchId === null);
        if (!rule || rule.eventType !== MessageTriggerEventType.SERVICE_START
            || rule.offsetType !== MessageTriggerOffsetType.SAME_DAY || rule.offsetDays !== 0
            || rule.recipientType !== MessageTriggerRecipientType.PRIMARY_EMPLOYEE
            || rule.templateKey !== MessageTriggerTemplateKey.SERVICE_RECORD_LINK || !rule.isActive
            || !settings.dispatchEnabled) return null;

        const schedule = await transaction.employee_schedule.findFirst({
            where: {
                id: input.scope.scheduleId,
                branchId: input.scope.branchId,
                clientId: input.scope.clientId,
                replaced: false,
                terminatedAt: null,
            },
            select: {
                id: true,
                incarnationId: true,
                branchId: true,
                clientId: true,
                startDate: true,
                endDate: true,
                replaced: true,
                terminatedAt: true,
                primaryEmployeeId: true,
                client: {
                    select: {
                        id: true,
                        name: true,
                        branchId: true,
                        createdAt: true,
                        serviceStatus: true,
                        fetalConfirmation: true,
                    },
                },
                primaryEmployee: {
                    select: {
                        id: true,
                        name: true,
                        phone: true,
                        branchId: true,
                        deletedAt: true,
                    },
                },
            },
        });
        if (!schedule || !schedule.primaryEmployee || !schedule.client
            || !await allowsLegacyServiceRecordLink(transaction, schedule)) return null;

        // ServiceRecordTokenService.currentProvider selects the latest active
        // assignment for the client. Mirror that check inside this transaction
        // so an older schedule cannot inherit a newer assignment's link.
        const latestSchedule = await transaction.employee_schedule.findFirst({
            where: { branchId: input.scope.branchId, clientId: input.scope.clientId, replaced: false },
            orderBy: { id: "desc" },
            select: { id: true },
        });
        if (!latestSchedule || latestSchedule.id !== schedule.id) return null;

        const cases = await transaction.service_record_case.findMany({
            where: { branchId: input.scope.branchId, clientId: input.scope.clientId },
            select: {
                id: true,
                branchId: true,
                clientId: true,
                status: true,
                startDate: true,
                endDate: true,
                requiredSessionCount: true,
                formVersion: true,
                version: true,
                finalizedAt: true,
                updatedAt: true,
            },
            take: 2,
        });
        if (cases.length > 1) return null;
        const [serviceRecordCase = null] = cases;

        const payload = agentAutomationSourcePayload(job.payload, job.templateKey);
        const variables = payload["templateVariables"];
        if (!variables || typeof variables !== "object" || Array.isArray(variables)) return null;
        const buttonUrl = payload["buttonUrl"];
        const serviceRecordUrl = (variables as Record<string, unknown>)["serviceRecordUrl"];
        if (typeof buttonUrl !== "string" || typeof serviceRecordUrl !== "string"
            || buttonUrl.length === 0 || buttonUrl !== serviceRecordUrl) return null;

        const tokenValue = this.readServiceRecordLinkToken(buttonUrl);
        if (!tokenValue || !this.matchesConfiguredServiceRecordBase(buttonUrl, tokenValue)) return null;
        const token = await transaction.service_record_token.findFirst({
            where: { branchId: input.scope.branchId, linkTokenHash: tokenValue },
            select: {
                id: true,
                branchId: true,
                scheduleId: true,
                employeeId: true,
                serviceRecordCaseId: true,
                linkTokenHash: true,
                expectedPhoneHash: true,
                expiresAt: true,
                active: true,
                revokedAt: true,
                lockedAt: true,
                failedAttempts: true,
                createdAt: true,
            },
        });
        if (!token) return null;

        let snapshot: Readonly<SmsTriggerDeliverySnapshot>;
        try {
            snapshot = await render(job, transaction);
        } catch {
            return null;
        }
        if (preparedSnapshotHash !== undefined && snapshot.snapshotHash !== preparedSnapshotHash) return null;

        const sender = this.sender.read();
        const policy = {
            dispatchEnabled: settings.dispatchEnabled,
            senderApproved: settings.senderApproved,
            senderIdentityDigest: sender.availability === "available" ? sender.identityDigest : null,
            senderApprovedAt: settings.senderApprovedAt?.toISOString() ?? null,
            pastTriggerEnabled: settings.pastTriggerEnabled,
            pastTriggerConfig: settings.pastTriggerConfig,
        };
        const effectSourcePayload = { ...payload };
        if (taskReference) delete effectSourcePayload["taskAutomationReference"];
        return describeServiceRecordLinkEffect({
            branchId: input.scope.branchId,
            subject: input.subject,
            rule,
            schedule: schedule as ServiceRecordLinkScheduleSource,
            serviceRecordCase: serviceRecordCase as ServiceRecordLinkCaseSource | null,
            token: token as ServiceRecordLinkTokenSource,
            scheduleIdentity: input.scope.scheduleIdentity ?? "",
            serviceRecordUrl,
            sourcePayload: effectSourcePayload,
            scheduledFor: job.scheduledFor,
            dedupeKey: job.dedupeKey,
            snapshot,
            change: input.change,
            policy,
            now: new Date(),
        });
    }

    private readServiceRecordLinkToken(value: string): string | null {
        try {
            const parsed = new URL(value);
            const prefix = "/service-record/";
            if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash
                || !parsed.pathname.startsWith(prefix)) return null;
            const token = parsed.pathname.slice(prefix.length);
            return token && !token.includes("/") ? token : null;
        } catch {
            return null;
        }
    }

    private matchesConfiguredServiceRecordBase(value: string, token: string): boolean {
        const configured = this.configService?.get<string>(
            "MOBILE_SERVICE_RECORD_BASE_URL",
            DEFAULT_MOBILE_SERVICE_RECORD_BASE_URL,
        ) ?? DEFAULT_MOBILE_SERVICE_RECORD_BASE_URL;
        const base = configured.trim().replace(/\/+$/, "");
        if (!base) return false;
        try {
            const expected = new URL(`${base}/service-record/${token}`);
            const candidate = new URL(value);
            return expected.protocol === "https:" && candidate.protocol === expected.protocol
                && expected.username === "" && expected.password === ""
                && candidate.username === "" && candidate.password === ""
                && expected.search === "" && expected.hash === ""
                && candidate.search === "" && candidate.hash === ""
                && candidate.origin === expected.origin
                && candidate.pathname === expected.pathname;
        } catch {
            return false;
        }
    }

    private async hasCanonicalCatchUpPredecessorChain(
        transaction: Prisma.TransactionClient,
        job: MessageTriggerJobEntity,
        catchUp: CatchUpMetadata,
        rules: ReadonlyArray<Parameters<typeof buildClientMessageRecipe>[0]>,
        client: Parameters<typeof buildClientMessageRecipe>[1],
        batchTime: Date,
        taskReference?: AgentAutomationTaskCommitReference,
        ruleOrder: readonly string[] = [],
    ): Promise<boolean> {
        if (catchUp.sequence <= 1 || !catchUp.predecessorDedupeKey) return false;

        const intervalMs = catchUp.intervalMinutes * 60_000;
        let expectedSequence = catchUp.sequence - 1;
        let expectedDedupeKey: string | null = catchUp.predecessorDedupeKey;
        const clientScope = `client:${client.id}`;
        // The existing canonical chain also spans CARE and CLIENT children in
        // a single client batch. Resolve schedule recipes from current facts;
        // a stored predecessor payload never supplies its own source authority.
        const caregiverRules = rules.filter((rule) => rule.isActive && isCaregiverTriggerTemplate(rule.templateKey));
        const caregivers = caregiverRules.length && this.caregiverRecipients
            ? await this.caregiverRecipients.resolve(job.branchId!, client.id, [...caregiverRules], transaction)
            : undefined;
        if (caregiverRules.length && !caregivers?.complete) return false;
        let successorRule = rules.find((rule) => rule.id === job.ruleId);
        let successorRawTime = new Date(catchUp.originalScheduledFor).getTime();
        const orderMap = new Map(ruleOrder.map((id, index) => [id, index]));

        while (expectedSequence >= 1 && expectedDedupeKey) {
            const predecessor = await transaction.message_trigger_job.findUnique({
                where: { dedupeKey: expectedDedupeKey },
                select: {
                    id: true,
                    branchId: true,
                    ruleId: true,
                    status: true,
                    scheduledFor: true,
                    sentAt: true,
                    canceledAt: true,
                    clientId: true,
                    employeeScheduleId: true,
                    recipientType: true,
                    recipientPhone: true,
                    templateKey: true,
                    dedupeKey: true,
                    payload: true,
                },
            });
            if (!predecessor
                || isReservedAutomationJob(predecessor)
                || isManualMessageTriggerJob(predecessor)
                || !CATCH_UP_PREDECESSOR_STATUSES.has(predecessor.status)
                || predecessor.branchId !== job.branchId
                || predecessor.clientId !== job.clientId
                || (predecessor.status === "sent" && predecessor.sentAt === null)
                || (predecessor.status === "canceled" && predecessor.canceledAt === null)
                || (["pending", "processing", "dispatching"].includes(predecessor.status)
                    && (predecessor.sentAt !== null || predecessor.canceledAt !== null))) return false;

            const predecessorSource = agentAutomationSourcePayload(predecessor.payload, predecessor.templateKey);
            const parsed = catchUpSchema.safeParse(predecessorSource["catchUp"]);
            if (!parsed.success) return false;
            const predecessorCatchUp = parsed.data;
            const predecessorRule = rules.find(({ id, branchId }) => id === predecessor.ruleId && branchId === job.branchId);
            if (!predecessorRule || predecessor.recipientType !== predecessorRule.recipientType
                || predecessor.templateKey !== predecessorRule.templateKey) return false;
            const predecessorRecipeTime = new Date(predecessorCatchUp.originalScheduledFor);
            const caregiver = isCaregiverTriggerTemplate(predecessor.templateKey);
            const predecessorRow = caregiver ? caregivers?.recipients.find((row) => row.ruleId === predecessor.ruleId
                && row.employeeScheduleId === predecessor.employeeScheduleId && row.recipe?.dedupeKey === predecessor.dedupeKey) : undefined;
            const predecessorConcrete = caregiver
                ? predecessorRow?.outcome === "ready" ? predecessorRow.recipe : null
                : predecessor.employeeScheduleId === null ? buildClientMessageRecipe(predecessorRule, client, predecessorRecipeTime) : null;
            if (!predecessorConcrete || !successorRule) return false;
            const predecessorOrder = orderMap.get(predecessorRule.id);
            const successorOrder = orderMap.get(successorRule.id);
            const ordering = predecessorOrder !== undefined && successorOrder !== undefined ? predecessorOrder - successorOrder
                : predecessorOrder !== undefined ? -1 : successorOrder !== undefined ? 1
                    : predecessorConcrete.scheduledFor.getTime() - successorRawTime || predecessorRule.createdAt.getTime() - successorRule.createdAt.getTime();
            if (ordering > 0) return false;
            const expectedScheduledFor = new Date(batchTime.getTime() + (expectedSequence - 1) * intervalMs);
            if (predecessorCatchUp.batchId !== catchUp.batchId
                || predecessorCatchUp.sequence !== expectedSequence
                || predecessorCatchUp.intervalMinutes !== catchUp.intervalMinutes
                || predecessorCatchUp.originalScheduledFor !== predecessorConcrete.scheduledFor.toISOString()
                || predecessor.scheduledFor.getTime() !== expectedScheduledFor.getTime()
                || predecessor.dedupeKey !== (caregiver ? predecessorConcrete.dedupeKey
                    : buildMessageRecipeDedupeKey(predecessorRule.id, clientScope, expectedScheduledFor, predecessorRule.recipientType))
                || predecessor.recipientPhone !== predecessorConcrete.recipientPhone
                || agentBindingHash(predecessorSource) !== agentBindingHash({ ...predecessorConcrete.payload, catchUp: predecessorCatchUp,
                    ...(taskReference ? { taskAutomationReference: taskReference } : {}) })) return false;

            if (expectedSequence === 1) return predecessorCatchUp.predecessorDedupeKey === null;
            if (!predecessorCatchUp.predecessorDedupeKey) return false;
            successorRule = predecessorRule;
            successorRawTime = predecessorConcrete.scheduledFor.getTime();
            expectedDedupeKey = predecessorCatchUp.predecessorDedupeKey;
            expectedSequence -= 1;
        }

        return false;
    }
}
