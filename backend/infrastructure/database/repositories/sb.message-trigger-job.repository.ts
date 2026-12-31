import { isRecordLinkGroup } from "application/services/service-record-link-group-source";
import { RECEIPT_RECOVERY_PREFIX, RECEIPT_RECOVERY_REASONS, RECEIPT_RECOVERY_REFUSED } from "domain/constants/receipt-job-recovery";
import { OCCURRENCE_ALREADY_ACCEPTED, SMS_OCCURRENCE_HOLD_FIELD } from "domain/entities/message-occurrence";
import { hasAcceptedJobOccurrence } from "./message-occurrence-ledger";
import { protectedReceiptOriginalSql, receiptRecoveryChildSql } from "./receipt-job-recovery.repository";
import { fenceRecordLinkAttempt, lockRecordLinkSchedule } from "./record-link-recovery.repository";
import { isManualMessageTriggerJob } from "domain/constants/message-trigger-job-ownership";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import { agentAutomationSourcePayload } from "application/services/agent-automation-job-binding";
import { buildSmsProviderAcceptanceKey } from "application/services/sms-provider-acceptance.service";
import { MANUAL_SMS_TEMPLATE_KEY, MANUAL_SMS_RULE_PREFIX } from "domain/constants/message-trigger-catalog";
import { parseMessageQuietHold, messageQuietHoldVariables, type MessageQuietHold, type MessageQuietHoursDecision } from "domain/message-policy-evaluator";
import type { MessageQuietHeldJob } from "domain/repositories/message-trigger-job.repository.interface";
import type { MessageTriggerRuleBranchOverride } from "domain/repositories/message-trigger-rule-branch-override.repository.interface";
import type { MessagePolicyPreviewCandidate } from "domain/message-policy-evaluator";
import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { PrismaService } from "infrastructure/database/prisma.service";
import {
    IMessageTriggerJobRepository,
    MessageDispatchBranchEligibility,
    MessageDispatchSelectedJob,
    MessageTriggerClaimSnapshot,
    CancelPendingJobsResult,
    MessageTriggerJobCancellationScope,
    MessageTriggerJobReviewSnapshot,
    ReplacePendingJobsResult,
    ClaimProviderRejectedForRetryResult,
    ScheduleFenceLinkOptions,
    ClientUpcomingMessageTriggerJobCursor,
    ClientUpcomingMessageTriggerJobRecord,
    ClientUpcomingMessageTriggerJobStatus,
} from "domain/repositories/message-trigger-job.repository.interface";
import type { ClientHistoryScope, MessageHistoryPageQuery } from "domain/repositories/message-log.repository.interface";
import {
    koreanPhoneStoredDigitCandidates,
    storedPhoneMatchesSql,
} from "./stored-phone-lookup";
import {
    MessageTriggerJobEntity,
    MessageTriggerJobPayload,
    MessageTriggerJobStatus,
} from "domain/entities/message-trigger-job.entity";
import {
    AGENT_SMS_RULE_ID_PREFIX,
    MessageTriggerRecipientType,
    MessageTriggerTemplateKey,
} from "domain/constants/message-trigger-catalog";
import { MESSAGE_AUTOMATION_INTENT_RULE_ID, MESSAGE_AUTOMATION_INTENT_RETRY_REASON,
    getClientAutomationIntentDedupeKey, getScheduleAutomationIntentDedupeKey } from "domain/constants/message-automation-intent";
import { isSenderApprovalCancellation, MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON, PAST_OCCURRENCE_GRACE_MS } from "domain/constants/message-automation-policy";
import { clientMessageOriginalSlot } from "application/services/message-trigger-recipes";
import {
    SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON,
    SERVICE_RECORD_LINK_RESCHEDULED_REASON,
    SERVICE_RECORD_LINK_ENDED_REASON,
    SERVICE_RECORD_LINK_PRE_BOOKING_REASON,
    SERVICE_RECORD_LINK_RULE_ID,
    serviceRecordAutomaticJobKey,
    SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON,
} from "domain/constants/service-record-link-message";
import { manualMessageTriggerJobPredicate } from "application/utils/message-trigger-job-ownership-sql";
import { AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY, isReservedAutomationJob } from "domain/constants/agent-automation-storage";
import { ordinaryAutomationJobSql, ordinaryAutomationJobWhere } from "application/utils/message-automation-record-sql";

type MessageTriggerJobPrismaRow = {
    id: string;
    branchId: string | null;
    ruleId: string;
    status: string;
    scheduledFor: Date;
    attempts: number;
    nextAttemptAt: Date | null;
    sentAt: Date | null;
    canceledAt: Date | null;
    cancelReason: string | null;
    clientId: number | null;
    employeeScheduleId: number | null;
    recipientType: string;
    recipientPhone: string | null;
    templateKey: string;
    dedupeKey: string;
    payload: Prisma.JsonValue;
    createdAt: Date;
    updatedAt: Date;
    claimToken: string | null;
    processingDeadlineAt: Date | null;
    standaloneRequestId?: string | null;
};

type MessageTriggerJobRawRow = {
    id: string;
    branch_id: string | null;
    rule_id: string;
    status: string;
    scheduled_for: Date | string;
    attempts: number;
    next_attempt_at: Date | string | null;
    sent_at: Date | string | null;
    canceled_at: Date | string | null;
    cancel_reason: string | null;
    client_id: number | null;
    employee_schedule_id: number | null;
    recipient_type: string;
    recipient_phone: string | null;
    template_key: string;
    dedupe_key: string;
    payload: Prisma.JsonValue | string;
    created_at: Date | string;
    updated_at: Date | string;
    claim_token: string | null;
    processing_deadline_at: Date | string | null;
    standalone_request_id?: string | null;
};

type ClientUpcomingMessageTriggerJobRawRow = {
    id: string;
    ruleName: string;
    templateKey: string;
    status: string;
    scheduledFor: Date | string;
    nextAttemptAt: Date | string | null;
    effectiveDueAt: Date | string;
    recipientType: string;
    recipientName: string | null;
};

/**
 * PostgreSQL `lock_not_available` (55P03), raised when a statement waited past
 * `lock_timeout`. Prisma reports a failed raw statement as P2010 and keeps the
 * server's SQLSTATE in `meta.code`.
 */
function isLockNotAvailable(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError
        && error.code === "P2010"
        && (error.meta as { code?: unknown } | undefined)?.code === "55P03";
}

/**
 * Per-schedule advisory lock key shared by every taker of the schedule fence:
 * a manual send (`replacePendingJobsUnlessInFlight`) and the promotion of an
 * automatic scheduling claim (`promoteAutomaticSchedulingClaim`).
 */
function scheduleFenceLockKey(ruleId: string, employeeScheduleId: number): string {
    return `message-trigger-job-replace:${ruleId}:${employeeScheduleId}`;
}

/**
 * Whether the link token a job is about to carry is still usable for the
 * schedule. Read under the schedule fence AFTER the job rows are locked: a
 * revoke holds that same fence (advisory lock, then jobs, then tokens) for its
 * whole cancel + token revocation, so once this transaction owns the fence a
 * committed revoke is visible here and a pending one has not started. A plain
 * read is enough; no token row lock is taken.
 */
async function activeLinkTokenExists(
    client: Prisma.TransactionClient,
    linkToken: string,
    employeeScheduleId: number,
    branchId?: string,
): Promise<boolean> {
    const rows = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id
        FROM "service_record_token"
        WHERE "link_token_hash" = ${linkToken}
          AND "schedule_id" = ${employeeScheduleId}
          ${branchId ? Prisma.sql`AND "branch_id" = ${branchId}::uuid` : Prisma.empty}
          AND "active" = true
          AND "revoked_at" IS NULL
    `);
    return rows.length > 0;
}

/**
 * Rows that make an automatic service-record scheduling claim impossible, or
 * that mean a send now exists for the schedule. The claim INSERT refuses to
 * start behind any such row and the claim promotion refuses to proceed when
 * one appeared after the claim, so both decide with this one predicate.
 * `columns` are the (qualified) columns of the candidate blocker row.
 */
export function serviceRecordScheduleBlockerSql(columns: {
    status: Prisma.Sql;
    cancelReason: Prisma.Sql;
    canceledByUser: Prisma.Sql;
    payload?: Prisma.Sql;
    employeeId?: number | null;
}): Prisma.Sql {
    const sameRecipient = columns.payload && columns.employeeId != null
        ? Prisma.sql`AND (jsonb_typeof(${columns.payload}->'employeeId') IS DISTINCT FROM 'number'
            OR ${columns.payload}->>'employeeId' = ${String(columns.employeeId)})`
        : Prisma.empty;
    return Prisma.sql`((
        ${columns.status} IN ('pending', 'processing', 'dispatching', 'sent', 'needs_setup')
        OR (
            ${columns.status} = 'failed'
            AND ${columns.cancelReason} IS DISTINCT FROM ${SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON}
        )
        OR (
            ${columns.status} = 'canceled'
            AND (
                ${columns.canceledByUser} = true
                OR ${columns.cancelReason} IS NULL
                OR ${columns.cancelReason} NOT IN (
                    ${SERVICE_RECORD_LINK_RESCHEDULED_REASON},
                    ${SERVICE_RECORD_LINK_ENDED_REASON},
                    ${SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON}
                )
            )
        )
    ) ${sameRecipient})`;
}

function isAutomaticReceiptJob(job: MessageTriggerJobEntity): boolean {
    return job.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE
        && job.recipientType === MessageTriggerRecipientType.CLIENT && job.ruleId !== "system:service_end_notice"
        && !isManualMessageTriggerJob(job) && !isReservedAutomationJob(job);
}

/**
 * Ends the unsent drafts of a refused or canceled receipt job. They stay attached to it, and their marker
 * makes retryById refuse to resend their outdated content.
 */
export async function failHeldReceiptDrafts(tx: Prisma.TransactionClient, branchId: string, jobId: string,
    reason: string | null): Promise<void> {
    await tx.$executeRaw(Prisma.sql`
        UPDATE message_log SET status = 'failed', next_retry_at = NULL, error_message = ${reason},
            updated_at = clock_timestamp(),
            variables = variables || jsonb_build_object('supersededTriggerJobId', ${jobId}::text)
        WHERE branch_id = ${branchId}::uuid AND trigger_job_id = ${jobId} AND provider = 'aligo_sms'
          AND provider_acceptance_state = 'prepared' AND provider_call_started_at IS NULL
    `);
}

function senderApprovalCancellationSql(status: Prisma.Sql, reason: Prisma.Sql): Prisma.Sql {
    return Prisma.sql`(${status} = 'canceled' AND ${reason} IS NOT DISTINCT FROM ${MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON})`;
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

function sameRetrySource(current: MessageTriggerJobEntity, expected: MessageTriggerJobEntity): boolean {
    return current.id === expected.id
        && current.branchId === expected.branchId
        && current.ruleId === expected.ruleId
        && current.status === expected.status
        && current.scheduledFor.getTime() === expected.scheduledFor.getTime()
        && (current.sentAt?.getTime() ?? null) === (expected.sentAt?.getTime() ?? null)
        && (current.canceledAt?.getTime() ?? null) === (expected.canceledAt?.getTime() ?? null)
        && current.cancelReason === expected.cancelReason
        && current.clientId === expected.clientId
        && current.employeeScheduleId === expected.employeeScheduleId
        && current.recipientType === expected.recipientType
        && current.recipientPhone === expected.recipientPhone
        && current.templateKey === expected.templateKey
        && current.dedupeKey === expected.dedupeKey
        && stableJson(current.payload) === stableJson(expected.payload)
        && current.attempts === expected.attempts
        && (current.nextAttemptAt?.getTime() ?? null) === (expected.nextAttemptAt?.getTime() ?? null)
        && current.createdAt.getTime() === expected.createdAt.getTime()
        && current.updatedAt.getTime() === expected.updatedAt.getTime();
}

function jobTargetVersion(job: MessageTriggerJobEntity, snapshotHash: string): string {
    return createHash("sha256").update(JSON.stringify({
        id: job.id,
        branchId: job.branchId,
        ruleId: job.ruleId,
        status: job.status,
        scheduledFor: job.scheduledFor.toISOString(),
        sentAt: job.sentAt?.toISOString() ?? null,
        canceledAt: job.canceledAt?.toISOString() ?? null,
        cancelReason: job.cancelReason,
        clientId: job.clientId,
        employeeScheduleId: job.employeeScheduleId,
        recipientType: job.recipientType,
        recipientPhone: job.recipientPhone,
        templateKey: job.templateKey,
        payload: job.payload,
        attempts: job.attempts,
        nextAttemptAt: job.nextAttemptAt?.toISOString() ?? null,
        createdAt: job.createdAt.toISOString(),
        updatedAt: job.updatedAt.toISOString(),
        deliverySnapshotHash: snapshotHash,
    })).digest("hex");
}

@Injectable()
export class SbMessageTriggerJobRepository implements IMessageTriggerJobRepository {
    private readonly logger = new Logger(SbMessageTriggerJobRepository.name);
    // JS Date loses PostgreSQL microseconds. Preserve the exact observed clock
    // for reclaim CAS, including claims created by older app versions.
    private readonly reclaimClocks = new WeakMap<MessageTriggerJobEntity, { updatedAt: string; deadline: string | null }>();

    constructor(private readonly prisma: PrismaService) {}

    /**
     * Build the branch-pinning fragment for a bare-id where clause. `message_trigger_job.branchId`
     * is nullable for legacy rows: when the entity carries no branch, fall back to an
     * id-only where instead of filtering on `branchId: null`, and warn so the legacy write
     * path stays visible.
     */
    private branchWhereFragment(job: MessageTriggerJobEntity): { branchId?: string } {
        if (job.branchId == null) {
            this.logger.warn(`message_trigger_job_null_branch_write id=${job.id}`);
            return {};
        }
        return { branchId: job.branchId };
    }

    async createManualSmsJob(job: MessageTriggerJobEntity, existingMessageLogId: number, transaction: Prisma.TransactionClient): Promise<MessageTriggerJobEntity> {
        if (!job.branchId || job.ruleId !== MANUAL_SMS_RULE_PREFIX + job.branchId || job.templateKey !== MANUAL_SMS_TEMPLATE_KEY
            || job.payload.origin !== "ADMIN_DIRECT" || job.payload.existingMessageLogId !== existingMessageLogId
            || job.payload.agentAutomationSeal || job.payload.taskAutomationReference
            || !job.recipientPhone || job.recipientPhone !== job.payload.recipientPhone || job.employeeScheduleId !== null
            || !job.dedupeKey.startsWith(`manual-sms:${job.branchId}:`) || job.attempts !== 0 || job.claimToken !== null) throw new Error("Invalid manual SMS holder job");
        const log = await transaction.message_log.findFirst({ where: { id: existingMessageLogId, branchId: job.branchId,
            provider: "aligo_sms", providerAcceptanceState: "prepared", providerCallStartedAt: null, triggerJobId: null } });
        if (!log || log.recipientPhone !== job.recipientPhone || log.messageBody !== job.payload.messageBody
            || !log.providerAcceptanceKey || !log.providerAcceptanceFingerprint) throw new Error("Invalid manual SMS acceptance");
        const holder = await transaction.message_trigger_rule.upsert({
            where: { id: job.ruleId }, update: {}, create: { id: job.ruleId, branchId: job.branchId,
                name: "수동 문자 예약", isActive: false, eventType: "CLIENT_CREATED", offsetType: "IMMEDIATE", offsetDays: 0,
                recipientType: "CLIENT", templateKey: MANUAL_SMS_TEMPLATE_KEY, isDefault: false, groupId: null, retryOnFailure: false },
        });
        if (holder.branchId !== job.branchId || holder.templateKey !== MANUAL_SMS_TEMPLATE_KEY || holder.groupId !== null
            || holder.isActive !== false || holder.retryOnFailure !== false || holder.deletedAt !== null || holder.jobsStale) throw new Error("Manual SMS holder changed");
        const persisted = await transaction.message_trigger_job.create({ data: this.toCreate(job) });
        const linked = await transaction.message_log.updateMany({ where: { id: log.id, branchId: job.branchId,
            triggerJobId: null, providerAcceptanceState: "prepared", providerCallStartedAt: null,
            providerAcceptanceKey: log.providerAcceptanceKey, providerAcceptanceFingerprint: log.providerAcceptanceFingerprint },
            data: { triggerJobId: persisted.id } });
        if (linked.count !== 1) throw new Error("Manual SMS acceptance link changed");
        return this.toDomain(persisted);
    }

    async readQuietHold(job: MessageTriggerJobEntity, transaction?: Prisma.TransactionClient): Promise<MessageQuietHold | null> {
        const rows = await (transaction ?? this.prisma).message_log.findMany({
            where: { branchId: job.branchId, triggerJobId: job.id, provider: "aligo_sms" }, orderBy: { id: "desc" },
        });
        if (!rows.length) return null;
        let latest: MessageQuietHold | null = null;
        for (const log of rows) {
            const variables = log.variables && typeof log.variables === "object" && !Array.isArray(log.variables) ? log.variables : {};
            const hasHold = Object.keys(variables).some(key => key.startsWith("quietHours"));
            if (!hasHold) {
                const occurrenceHold = variables[SMS_OCCURRENCE_HOLD_FIELD];
                if (typeof occurrenceHold === "string" && /^[a-f0-9]{64}$/.test(occurrenceHold)) continue;
                if (job.attempts === 0 && job.nextAttemptAt !== null && log.providerAcceptanceState === "prepared" && log.providerCallStartedAt === null) throw new Error("Quiet hold metadata is missing");
                continue;
            }
            const hold = parseMessageQuietHold(log.variables);
            if (!hold || !log.providerAcceptanceKey || !log.providerAcceptanceFingerprint
                || hold.originalScheduledFor.getTime() !== job.scheduledFor.getTime()
                || (job.payload.existingMessageLogId !== undefined && job.payload.existingMessageLogId !== log.id)) {
                throw new Error("Invalid quiet hold association");
            }
            if (!latest || hold.releaseAt > latest.releaseAt) latest = hold;
        }
        return latest;
    }

    async findQuietHeldJobs(branchId: string, transaction?: Prisma.TransactionClient): Promise<MessageQuietHeldJob[]> {
        const rows = await (transaction ?? this.prisma).message_trigger_job.findMany({
            where: { branchId, status: "pending", attempts: 0, claimToken: null, processingDeadlineAt: null,
                logs: { some: { branchId, provider: "aligo_sms", providerAcceptanceState: "prepared", providerCallStartedAt: null,
                    variables: { path: ["quietHoursDisposition"], equals: "DEFER" } } } },
            include: { logs: { where: { branchId, provider: "aligo_sms", providerAcceptanceState: "prepared", providerCallStartedAt: null,
                variables: { path: ["quietHoursDisposition"], equals: "DEFER" } } } },
            orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
        });
        return rows.map(row => {
            const job = this.toDomain(row);
            const log = row.logs[0];
            const hold = parseMessageQuietHold(log?.variables);
            if (row.logs.length !== 1 || !log || !hold || !log.providerAcceptanceKey || !log.providerAcceptanceFingerprint
                || hold.originalScheduledFor.getTime() !== job.scheduledFor.getTime()
                || !job.nextAttemptAt || job.nextAttemptAt < hold.releaseAt
                || (job.payload.existingMessageLogId !== undefined && job.payload.existingMessageLogId !== log.id)) {
                throw new Error("Invalid quiet hold association");
            }
            job.quietHold = hold;
            return { job, logId: log.id, acceptanceKey: log.providerAcceptanceKey, fingerprint: log.providerAcceptanceFingerprint, hold };
        });
    }

    async findQuietHeldClientJobs(branchId: string, clientId: number, ruleIds: string[]): Promise<MessageTriggerJobEntity[]> {
        if (!ruleIds.length) return [];
        // The draft alone identifies a hold for client sync. Do not require a
        // validated release association or exclude pending retries.
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(), branchId, clientId, ruleId: { in: ruleIds },
                status: "pending", claimToken: null, processingDeadlineAt: null,
                NOT: { dedupeKey: { startsWith: RECEIPT_RECOVERY_PREFIX } },
                logs: { some: { branchId, provider: "aligo_sms", providerAcceptanceState: "prepared", providerCallStartedAt: null,
                    variables: { path: ["quietHoursDisposition"], equals: "DEFER" } } } },
        });
        return rows.map((row) => this.toDomain(row));
    }

    async lockClaimedQuietJob(job: MessageTriggerJobEntity, transaction: Prisma.TransactionClient):
        Promise<Pick<MessageTriggerJobPrismaRow, "scheduledFor" | "nextAttemptAt" | "payload"> | null> {
        const { id, branchId, claimToken, processingDeadlineAt } = job;
        if (job.status !== "processing" || !branchId || !claimToken || !processingDeadlineAt) return null;
        // Lock the job before its logs. A new log association takes a foreign-key lock on this row.
        const [current] = await transaction.$queryRaw<Array<Pick<MessageTriggerJobPrismaRow, "scheduledFor" | "nextAttemptAt" | "payload">>>(Prisma.sql`
            SELECT scheduled_for AS "scheduledFor", next_attempt_at AS "nextAttemptAt", payload
            FROM message_trigger_job
            WHERE id = ${id} AND branch_id = ${branchId}::uuid AND status = 'processing'
              AND claim_token = ${claimToken} AND processing_deadline_at = ${processingDeadlineAt}
              AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`, payload: Prisma.sql`payload` })}
            FOR UPDATE
        `);
        return current ?? null;
    }

    async updateClaimedRecipe(job: MessageTriggerJobEntity, transaction: Prisma.TransactionClient): Promise<boolean> {
        this.assertOrdinaryJob(job);
        if (job.status !== "processing" || !job.branchId || !job.claimToken || !job.processingDeadlineAt) return false;
        const changed = await transaction.message_trigger_job.updateMany({
            where: { id: job.id, branchId: job.branchId, status: "processing", claimToken: job.claimToken,
                processingDeadlineAt: job.processingDeadlineAt, ...ordinaryAutomationJobWhere() },
            data: { payload: job.payload as unknown as Prisma.InputJsonValue, recipientPhone: job.recipientPhone },
        });
        return changed.count === 1;
    }

    /** Caller owns the existing branch transaction. No entity mutation before commit. */
    async transitionQuietHold(job: MessageTriggerJobEntity, logId: number, acceptanceKey: string, fingerprint: string,
        decision: Exclude<MessageQuietHoursDecision, { action: "ALLOW" }>, revision: string,
        transaction: Prisma.TransactionClient, cancellationReason?: "duplicate_at_release" | "expired_after_quiet"): Promise<MessageQuietHold | null> {
        const current = await transaction.message_trigger_job.findFirst({ where: { id: job.id, branchId: job.branchId } });
        const log = await transaction.message_log.findFirst({ where: { id: logId, branchId: job.branchId, triggerJobId: job.id,
            provider: "aligo_sms", providerAcceptanceKey: acceptanceKey, providerAcceptanceFingerprint: fingerprint,
            providerAcceptanceState: "prepared", providerCallStartedAt: null } });
        if (!current || !log || !job.branchId || log.status !== "pending" || log.attempts !== 0
            || log.providerAcceptedAt != null || log.aligoMid != null || current.status !== job.status
            || current.claimToken !== job.claimToken || current.processingDeadlineAt?.getTime() !== job.processingDeadlineAt?.getTime()
            || current.attempts !== 0 || current.ruleId !== job.ruleId || current.dedupeKey !== job.dedupeKey
            || current.templateKey !== job.templateKey || current.recipientPhone !== job.recipientPhone
            || current.clientId !== job.clientId || current.employeeScheduleId !== job.employeeScheduleId || current.recipientType !== job.recipientType
            || current.scheduledFor.getTime() !== job.scheduledFor.getTime() || stableJson(current.payload) !== stableJson(job.payload)
            || (current.status !== "pending" && current.status !== "dispatching" && current.status !== "processing")
            || (current.status !== "pending" && !job.claimToken)
            || (current.status === "pending" && (current.claimToken !== null || current.processingDeadlineAt !== null))) {
            throw new Error("Quiet hold claim changed");
        }
        const variables = log.variables && typeof log.variables === "object" && !Array.isArray(log.variables) ? { ...log.variables } : {};
        const oldHold = parseMessageQuietHold(variables);
        if (variables["quietHoursDisposition"] === "CANCEL"
            || (variables["quietHoursDisposition"] === "DEFER" && !oldHold)
            || (oldHold && oldHold.originalScheduledFor.getTime() !== job.scheduledFor.getTime())) throw new Error("Quiet hold metadata changed");
        delete variables[SMS_OCCURRENCE_HOLD_FIELD];
        const hold: MessageQuietHold | null = decision.action === "DEFER" ? {
            releaseAt: new Date(Math.max(oldHold?.releaseAt.getTime() ?? 0, decision.reevaluateAt.getTime(), job.scheduledFor.getTime())),
            originalScheduledFor: oldHold?.originalScheduledFor ?? job.scheduledFor,
            policyRevision: oldHold && decision.reevaluateAt <= oldHold.releaseAt ? oldHold.policyRevision : revision, reason: "message_quiet_hours:DEFER",
        } : null;
        const reason = cancellationReason ?? `message_quiet_hours:${decision.action}`;
        const jobWrite = await transaction.message_trigger_job.updateMany({
            where: { id: job.id, branchId: job.branchId, status: current.status, claimToken: current.claimToken,
                processingDeadlineAt: current.processingDeadlineAt, updatedAt: current.updatedAt, attempts: 0,
                payload: { equals: current.payload as Prisma.InputJsonValue }, scheduledFor: current.scheduledFor,
                ruleId: current.ruleId, dedupeKey: current.dedupeKey, templateKey: current.templateKey,
                recipientPhone: current.recipientPhone, recipientType: current.recipientType,
                clientId: current.clientId, employeeScheduleId: current.employeeScheduleId },
            data: { status: hold ? "pending" : "canceled", nextAttemptAt: hold?.releaseAt ?? null,
                claimToken: null, processingDeadlineAt: null, cancelReason: hold ? null : reason,
                canceledAt: hold ? null : new Date(Date.now()) },
        });
        if (jobWrite.count !== 1) throw new Error("Quiet hold job CAS lost");
        const logWrite = await transaction.message_log.updateMany({
            where: { id: log.id, branchId: job.branchId, triggerJobId: job.id, updatedAt: log.updatedAt,
                providerAcceptanceKey: acceptanceKey, providerAcceptanceFingerprint: fingerprint,
                providerAcceptanceState: "prepared", providerCallStartedAt: null,
                variables: { equals: log.variables as Prisma.InputJsonValue } },
            data: { status: hold ? "pending" : "failed", nextRetryAt: null, errorMessage: hold ? null : reason,
                variables: { ...variables, ...(hold ? messageQuietHoldVariables(hold) : { quietHoursDisposition: "CANCEL" }),
                    ...(job.templateKey === MANUAL_SMS_TEMPLATE_KEY ? hold ? { manualQueueStatus: "deferred", manualQueueScheduledAt: hold.releaseAt.toISOString() } : { manualQueueStatus: "canceled", manualQueueReason: reason } : {}) } },
        });
        if (logWrite.count !== 1) throw new Error("Quiet hold log CAS lost");
        return hold;
    }

    async create(job: MessageTriggerJobEntity): Promise<MessageTriggerJobEntity> {
        this.assertOrdinaryJob(job);
        const accepted = job.status === "pending" && await this.hasAcceptedOccurrence(job);
        if (accepted) job.cancel(OCCURRENCE_ALREADY_ACCEPTED);
        const row = await this.prisma.message_trigger_job.create({
            data: this.toCreate(job),
        });
        return this.toDomain(row);
    }

    async update(job: MessageTriggerJobEntity): Promise<MessageTriggerJobEntity> {
        this.assertOrdinaryJob(job);
        const branchWhere = this.branchWhereFragment(job);
        if (job.claimToken) {
            const result = await this.prisma.message_trigger_job.updateMany({
                where: {
                    id: job.id, claimToken: job.claimToken,
                    status: { in: ["processing", "dispatching"] },
                    processingDeadlineAt: job.processingDeadlineAt,
                    ...branchWhere, ...ordinaryAutomationJobWhere(),
                },
                data: this.toUpdate(job),
            });
            if (result.count !== 1) {
                const current = await this.prisma.message_trigger_job.findUnique({
                    where: { id: job.id, ...branchWhere, ...ordinaryAutomationJobWhere() },
                });
                if (!current) {
                    throw new Error(`Message trigger job not found: ${job.id}`);
                }
                return this.toDomain(current);
            }
            const current = await this.prisma.message_trigger_job.findUnique({
                where: { id: job.id, ...branchWhere, ...ordinaryAutomationJobWhere() },
            });
            if (!current) {
                throw new Error(`Message trigger job not found: ${job.id}`);
            }
            return this.toDomain(current);
        }
        // Token-less callers may hold a stale non-terminal snapshot. Do not
        // overwrite a terminal row even if the entity itself was not terminal.
        await this.prisma.message_trigger_job.updateMany({
            where: { id: job.id, status: { notIn: ["sent", "canceled"] }, ...branchWhere, ...ordinaryAutomationJobWhere() },
            data: this.toUpdate(job),
        });
        const row = await this.prisma.message_trigger_job.findUnique({
            where: { id: job.id, ...branchWhere, ...ordinaryAutomationJobWhere() },
        });
        if (!row) throw new Error(`Message trigger job not found: ${job.id}`);
        return this.toDomain(row);
    }

    async findByIdInBranch(branchId: string, id: string, transaction?: Prisma.TransactionClient): Promise<MessageTriggerJobEntity | null> {
        const row = await (transaction ?? this.prisma).message_trigger_job.findFirst({ where: { id, branchId, ...ordinaryAutomationJobWhere() } });
        return row && !isReservedAutomationJob(row) ? this.toDomain(row) : null;
    }

    async claimPendingWithRuleFence(
        id: string,
        branchId: string | null,
        transaction?: Prisma.TransactionClient,
        processingDeadlineAt?: Date,
    ): Promise<string | null> {
        return this.claimWithRuleFence("pending", id, branchId, transaction, processingDeadlineAt);
    }

    /**
     * Manual resend of a '추가 정보 필요' (needs_setup) job (BJJ-444): the same rule fence and
     * token-minting claim as the pending claim, but the predicate is
     * `needs_setup`. `attempts` is untouched; a lost race, an inactive rule or
     * branch override, or a stale rule generation returns null and leaves the
     * row exactly as it was.
     */
    async claimNeedsSetupWithRuleFence(
        id: string,
        branchId: string | null,
        transaction?: Prisma.TransactionClient,
        processingDeadlineAt?: Date,
    ): Promise<string | null> {
        return this.claimWithRuleFence("needs_setup", id, branchId, transaction, processingDeadlineAt);
    }

    private async claimWithRuleFence(
        expectedStatus: "pending" | "needs_setup",
        id: string,
        branchId: string | null,
        transaction?: Prisma.TransactionClient,
        processingDeadlineAt?: Date,
    ): Promise<string | null> {
        const statusPredicate = expectedStatus === "pending"
            ? Prisma.sql`job.status = 'pending'`
            : Prisma.sql`job.status = 'needs_setup'`;
        // A resend claim leaves `cancel_reason` (the setup reason) on the
        // `processing` row: that non-null reason is the durable mark that the
        // in-flight row came from a resend, which the stale-processing reclaim
        // returns to `needs_setup` instead of deferring it to `pending`. The
        // ordinary claim therefore clears the column, so a `processing` row
        // that carries a reason can only be a resend claim.
        const claimedReasonAssignment = expectedStatus === "pending"
            ? Prisma.sql`, cancel_reason = NULL`
            : Prisma.empty;
        const jobBranchPredicate = branchId === null
            ? Prisma.sql`job.branch_id IS NULL`
            : Prisma.sql`job.branch_id = ${branchId}::uuid`;
        const ruleBranchPredicate = branchId === null
            ? Prisma.sql`rule.branch_id IS NULL`
            : Prisma.sql`(rule.branch_id = ${branchId}::uuid OR rule.branch_id IS NULL)`;
        const manualJob = manualMessageTriggerJobPredicate({
            templateKey: Prisma.sql`candidate.template_key`, ruleId: Prisma.sql`candidate.rule_id`, dedupeKey: Prisma.sql`candidate.dedupe_key`,
        });
        const ruleActivationPredicate = branchId === null
            ? Prisma.sql`
                (
                    ${manualJob}
                    OR rule.is_active = true
                )
            `
            : Prisma.sql`
                (
                    ${manualJob}
                    OR (
                        rule.is_active = true
                        AND (
                            rule.branch_id = ${branchId}::uuid
                            OR NOT EXISTS (
                                SELECT 1
                                FROM "message_trigger_rule_branch_override" AS branch_override
                                WHERE branch_override.branch_id = ${branchId}::uuid
                                  AND branch_override.rule_id = rule.id
                                  AND branch_override.is_active = false
                            )
                        )
                    )
                )
            `;

        // Keep the rule-then-job lock order while avoiding a long-lived Prisma
        // interactive transaction on the shared production pool. The data-
        // modifying CTE depends on locked_rule, so PostgreSQL acquires the rule
        // lock before it can claim the pending job.
        // The production schema already carries
        // message_trigger_job_processing_claim_token_check
        // (status <> 'processing' OR claim_token IS NOT NULL) from the claim-token
        // migration that reached the database ahead of this branch. A claim that
        // leaves claim_token NULL is rejected by PostgreSQL and every manual
        // send-link surfaces as a 500, so the claim mints a token here and
        // returns it: the token is the CAS fence every later write on this
        // job must present, so a stale owner cannot overwrite a newer claim.
        const client = transaction ?? this.prisma;
        const claimed = await client.$queryRaw<Array<{ id: string; claim_token: string }>>(Prisma.sql`
            WITH candidate_job AS MATERIALIZED (
                SELECT job.rule_id, job.template_key, job.dedupe_key
                FROM "message_trigger_job" AS job
                WHERE job.id = ${id}
                  AND ${jobBranchPredicate}
                  AND ${statusPredicate}
                  AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`, payload: Prisma.sql`job.payload` })}
            ),
            locked_rule AS MATERIALIZED (
                SELECT rule.id
                FROM "message_trigger_rule" AS rule
                INNER JOIN candidate_job AS candidate
                    ON candidate.rule_id = rule.id
                WHERE ${ruleBranchPredicate}
                  AND rule.deleted_at IS NULL
                  AND (rule.jobs_stale = false OR ${manualJob})
                  AND ${ruleActivationPredicate}
                FOR UPDATE OF rule
            )
            UPDATE "message_trigger_job" AS job
            SET status = 'processing', claim_token = gen_random_uuid()::text, updated_at = date_trunc('milliseconds', now()),
                processing_deadline_at = ${processingDeadlineAt ?? new Date(Date.now() + 600_000)}${claimedReasonAssignment}
            FROM locked_rule AS rule
            WHERE job.id = ${id}
              AND job.rule_id = rule.id
              AND ${jobBranchPredicate}
              AND ${statusPredicate}
              AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`, payload: Prisma.sql`job.payload` })}
            RETURNING job.id, job.claim_token
        `);
        return claimed[0]?.claim_token ?? null;
    }

    async findDueDispatchBranchIds(now: Date): Promise<string[]> {
        const rows = await this.prisma.$queryRaw<Array<{ branch_id: string }>>(Prisma.sql`
            SELECT DISTINCT job.branch_id
            FROM message_trigger_job job
            WHERE job.status = 'pending' AND job.branch_id IS NOT NULL
              AND job.scheduled_for <= ${now} AND (job.next_attempt_at IS NULL OR job.next_attempt_at <= ${now})
              AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`, payload: Prisma.sql`job.payload` })}
        `);
        return rows.map(row => row.branch_id);
    }

    fenceServiceRecordLinkAttempt(
        transaction: Prisma.TransactionClient, job: MessageTriggerJobEntity, now: Date,
        stage: "pending" | "processing", senderOnly?: boolean,
    ) {
        return fenceRecordLinkAttempt(transaction, job, now, stage, senderOnly);
    }

    async findDueRecordLinkJobsForSenderCheck(branchIds: string[], now: Date): Promise<MessageTriggerJobEntity[]> {
        if (branchIds.length === 0) return [];
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(), branchId: { in: branchIds },
                ruleId: SERVICE_RECORD_LINK_RULE_ID, status: "pending", scheduledFor: { lte: now },
                AND: [
                    { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
                    { NOT: [{ dedupeKey: { contains: ":manual:" } }, { dedupeKey: { startsWith: "agent-sms-retry:" } }] },
                ] },
            orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
            take: 100,
        });
        return rows.map(row => this.toDomain(row));
    }

    async findReceiptRecoveryCandidates(now: Date, client?: { branchId: string; clientId: number }) {
        // A bounded index range per reason preserves next-check ordering even
        // when one reason has a large backlog of due rows.
        const bounds = client
            ? Prisma.sql`branch_id = ${client.branchId}::uuid AND client_id = ${client.clientId}`
            : Prisma.sql`next_check_at <= ${now}`;
        const scans = RECEIPT_RECOVERY_REASONS.map(reason => Prisma.sql`
            (SELECT id, branch_id AS "branchId", next_check_at
             FROM message_trigger_job
             WHERE recovery_reason = ${reason} AND recovery_state = 'eligible'
                AND recovery_epoch IS NOT NULL AND next_check_at IS NOT NULL AND ${bounds}
             ORDER BY next_check_at, id LIMIT 100)
        `);
        return this.prisma.$queryRaw<Array<{ id: string; branchId: string }>>(Prisma.sql`
            SELECT id, "branchId" FROM (${Prisma.join(scans, " UNION ALL ")}) AS recovery
            ORDER BY next_check_at, id LIMIT 100
        `);
    }

    async cancelDueReceiptJobsForDeniedSender(branchId: string, now: Date, transaction: Prisma.TransactionClient,
        jobId?: string): Promise<string[]> {
        const ownership = { ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`, templateKey: Prisma.sql`template_key`,
            payload: Prisma.sql`payload` };
        const canceled = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            UPDATE message_trigger_job SET status = 'canceled', canceled_at = ${now},
                cancel_reason = ${MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON}, next_attempt_at = NULL,
                updated_at = date_trunc('milliseconds', clock_timestamp())
            WHERE branch_id = ${branchId}::uuid AND status = 'pending' AND scheduled_for <= ${now}
              AND (next_attempt_at IS NULL OR next_attempt_at <= ${now})
              AND template_key = 'SERVICE_END_NOTICE' AND recipient_type = 'CLIENT'
              AND rule_id <> 'system:service_end_notice' AND NOT canceled_by_user
              AND ${ordinaryAutomationJobSql(ownership)} AND NOT ${manualMessageTriggerJobPredicate(ownership)}
              ${jobId ? Prisma.sql`AND id = ${jobId}` : Prisma.empty}
            RETURNING id
        `);
        return canceled.map(row => row.id);
    }

    private quietReleaseSql(): Prisma.Sql {
        return Prisma.sql`(SELECT MAX((quiet.variables->>'quietHoursReleaseAt')::timestamptz)
            FROM message_log quiet
            WHERE quiet.branch_id = job.branch_id AND quiet.trigger_job_id = job.id AND quiet.provider = 'aligo_sms'
              AND quiet.provider_acceptance_key IS NOT NULL AND quiet.provider_acceptance_fingerprint IS NOT NULL
              AND quiet.variables->>'quietHoursDisposition' = 'DEFER'
              AND quiet.variables->>'quietHoursReason' = 'message_quiet_hours:DEFER'
              AND length(quiet.variables->>'quietHoursPolicyRevision') > 0
              AND quiet.variables->>'quietHoursReleaseAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}.[0-9]{3}Z$'
              AND quiet.variables->>'quietHoursOriginalScheduledFor' = to_char(job.scheduled_for AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;
    }

    async findDueQuietQueueJobs(eligibility: MessageDispatchBranchEligibility[], now: Date, limit = 100): Promise<MessageDispatchSelectedJob[]> {
        if (eligibility.length === 0 || limit <= 0) return [];
        const eligibleValues = Prisma.join(eligibility.map(branch => Prisma.sql`(
            ${branch.branchId}::uuid, ${branch.automaticEnabled}::boolean
        )`));
        const manualJob = manualMessageTriggerJobPredicate({
            templateKey: Prisma.sql`job.template_key`, ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`,
        });
        const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            WITH policy(branch_id, automatic_enabled) AS (VALUES ${eligibleValues}),
            ranked AS (
                SELECT job.id, job.branch_id, COALESCE(job.next_attempt_at, job.scheduled_for) AS due,
                    row_number() OVER (PARTITION BY job.branch_id ORDER BY COALESCE(job.next_attempt_at, job.scheduled_for), job.id) AS ordinal
                FROM message_trigger_job job
                INNER JOIN policy ON policy.branch_id = job.branch_id
                WHERE job.status = 'pending' AND job.attempts = 0 AND job.branch_id IS NOT NULL
                  AND (policy.automatic_enabled OR ${manualJob})
                  AND job.claim_token IS NULL AND job.processing_deadline_at IS NULL
                  AND job.scheduled_for <= ${now} AND (job.next_attempt_at IS NULL OR job.next_attempt_at <= ${now})
                  AND ((job.template_key = 'MANUAL_SMS' AND job.rule_id = 'system:manual-sms:' || job.branch_id::text
                        AND job.payload->>'origin' = 'ADMIN_DIRECT')
                    OR (${this.quietReleaseSql()} IS NOT NULL AND EXISTS (
                        SELECT 1 FROM message_log quiet WHERE quiet.trigger_job_id = job.id AND quiet.branch_id = job.branch_id
                        AND quiet.provider_acceptance_state = 'prepared' AND quiet.provider_call_started_at IS NULL
                        AND quiet.variables->>'quietHoursDisposition' = 'DEFER')))
                  AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`, payload: Prisma.sql`job.payload` })}
            ) SELECT id FROM ranked ORDER BY ordinal, due, branch_id, id LIMIT ${limit}
        `);
        if (!rows.length) return [];
        const jobs = await this.prisma.message_trigger_job.findMany({ where: { id: { in: rows.map(row => row.id) }, status: "pending" } });
        const byId = new Map(jobs.map(row => [row.id, this.toDomain(row)]));
        return rows.flatMap(row => byId.get(row.id) ?? []);
    }

    async consumeDispatchSlotsAndFindDueJobs(
        eligibility: MessageDispatchBranchEligibility[], now: Date, limit = 100,
        excludedJobIds: readonly string[] = [],
    ): Promise<MessageDispatchSelectedJob[]> {
        if (eligibility.length === 0 || limit <= 0) return [];
        const eligibleValues = Prisma.join(eligibility.map((branch) => Prisma.sql`(
            ${branch.branchId}::uuid, ${branch.automaticEnabled}::boolean,
            ${branch.retryEnabled}::boolean, ${branch.intervalMinutes}::integer,
            ${branch.pastExpiryHours ?? 24}::integer
        )`));
        const manualJob = manualMessageTriggerJobPredicate({
            templateKey: Prisma.sql`job.template_key`, ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`,
        });
        const excludedJobs = excludedJobIds.length > 0
            ? Prisma.sql`AND job.id NOT IN (${Prisma.join(excludedJobIds)})`
            : Prisma.empty;
        // Eligibility is applied before both branch selection and the job limit.
        // Selected quiet jobs must not rank or consume an ordinary cadence slot.
        // Rank one job per branch first, then the second per branch, etc. Oldest
        // consumed cadence slots lead so >100 active branches rotate across ticks.
        // The INSERT conflict predicate is the cross-process cadence CAS.
        const selected = await this.prisma.$queryRaw<Array<{
            id: string; expired: boolean; expiry_anchor: Date; past_expiry_hours: number; selected_at: Date;
        }>>(Prisma.sql`
            WITH policy(branch_id, automatic_enabled, retry_enabled, interval_minutes, past_expiry_hours) AS (VALUES ${eligibleValues}),
            eligible AS MATERIALIZED (
                SELECT job.id, job.branch_id, job.scheduled_for, GREATEST(job.scheduled_for, ${this.quietReleaseSql()}) AS expiry_anchor, job.created_at, policy.interval_minutes,
                    GREATEST(job.scheduled_for, ${this.quietReleaseSql()}) <= ${now}::timestamptz - policy.past_expiry_hours * interval '1 hour' AS expired,
                    policy.past_expiry_hours,
                    row_number() OVER (PARTITION BY job.branch_id ORDER BY job.scheduled_for, job.created_at, job.id) AS ordinal
                FROM "message_trigger_job" AS job
                INNER JOIN policy ON policy.branch_id = job.branch_id
                WHERE job.status = 'pending' AND job.scheduled_for <= ${now}
                  ${excludedJobs}
                  AND (job.next_attempt_at IS NULL OR job.next_attempt_at <= ${now})
                  AND (policy.automatic_enabled OR ${manualJob})
                  AND (policy.retry_enabled OR (job.attempts = 0 AND (
                      job.next_attempt_at IS NULL OR (
                          -- Unattempted CARE predecessor waits are operational eligibility, not failure retries.
                          -- The trim character set matches JavaScript String.trim at the consumer.
                          (job.template_key IN (${MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE}, ${MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE})
                           OR (job.recipient_type = 'CLIENT' AND job.employee_schedule_id IS NULL AND job.client_id IS NOT NULL
                               AND jsonb_typeof(job.payload #> '{catchUp,batchId}') = 'string'
                               AND length(btrim(job.payload #>> '{catchUp,batchId}', ${" \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"})) > 0
                               AND EXISTS (
                                   SELECT 1 FROM "message_trigger_job" AS mixed_care
                                   WHERE mixed_care.branch_id = job.branch_id AND mixed_care.client_id = job.client_id
                                     AND mixed_care.employee_schedule_id IS NOT NULL
                                     AND mixed_care.recipient_type IN ('PRIMARY_EMPLOYEE', 'SECONDARY_EMPLOYEE')
                                     AND mixed_care.template_key IN (${MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE}, ${MessageTriggerTemplateKey.CAREGIVER_SERVICE_END_NOTICE})
                                     AND mixed_care.payload #> '{catchUp,batchId}' = job.payload #> '{catchUp,batchId}'
                                     AND mixed_care.payload #> '{caregiverSourceSnapshot,version}' = '1'::jsonb
                               )))
                          AND jsonb_typeof(job.payload #> '{catchUp,predecessorDedupeKey}') = 'string'
                          AND length(btrim(job.payload #>> '{catchUp,predecessorDedupeKey}', ${" \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"})) > 0
                      )
                  )))
                  AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`, payload: Prisma.sql`job.payload` })}
            ),
            branches AS MATERIALIZED (
                SELECT eligible.branch_id, eligible.interval_minutes, setting.value AS last_dispatch_at
                FROM eligible
                LEFT JOIN "system_setting" AS setting
                  ON setting.key = 'branch:' || eligible.branch_id::text || ':message_automation:last_dispatch_at'
                WHERE eligible.ordinal = 1
                  AND (setting.value IS NULL OR setting.value::timestamptz <= ${now} - eligible.interval_minutes * interval '1 minute')
                ORDER BY setting.value::timestamptz ASC NULLS FIRST, eligible.scheduled_for, eligible.branch_id
                LIMIT ${limit}
            ),
            consumed AS (
                INSERT INTO "system_setting" AS setting (key, value, updated_at)
                SELECT 'branch:' || branch_id::text || ':message_automation:last_dispatch_at', ${now.toISOString()}, ${now}
                FROM branches
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
                WHERE setting.value::timestamptz <= ${now} - (
                    SELECT interval_minutes FROM policy
                    WHERE setting.key = 'branch:' || policy.branch_id::text || ':message_automation:last_dispatch_at'
                ) * interval '1 minute'
                RETURNING key
            )
            SELECT eligible.id, eligible.expired, eligible.expiry_anchor,
                eligible.past_expiry_hours, ${now}::timestamptz AS selected_at
            FROM eligible
            INNER JOIN branches ON branches.branch_id = eligible.branch_id
            INNER JOIN consumed ON consumed.key = 'branch:' || eligible.branch_id::text || ':message_automation:last_dispatch_at'
            ORDER BY eligible.ordinal, branches.last_dispatch_at::timestamptz ASC NULLS FIRST,
                eligible.scheduled_for, eligible.created_at, eligible.id
            LIMIT ${limit}
        `);
        if (selected.length === 0) return [];
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { id: { in: selected.map((row) => row.id) }, status: "pending", ...ordinaryAutomationJobWhere() },
        });
        const byId = new Map(rows.map((row) => [row.id, this.toDomain(row)]));
        return selected.flatMap((selection) => {
            const job = byId.get(selection.id);
            if (!job) return [];
            // Use SQL facts from the selection, not the later materialization read:
            // a reschedule in between must invalidate this optimization at claim time.
            Object.defineProperty(job, "dispatchSelection", { value: Object.freeze({
                expired: selection.expired,
                anchor: selection.expiry_anchor,
                pastExpiryHours: selection.past_expiry_hours,
                selectedAt: selection.selected_at,
            }), enumerable: false });
            return [job];
        });
    }

    async reclaimWithClaimFence(job: MessageTriggerJobEntity, snapshot: MessageTriggerClaimSnapshot): Promise<boolean> {
        this.assertOrdinaryJob(job);
        if (snapshot.status !== "processing" && snapshot.status !== "dispatching") return false;
        const clock = this.reclaimClocks.get(job);
        const branch = job.branchId === null ? Prisma.sql`job.branch_id IS NULL` : Prisma.sql`job.branch_id = ${job.branchId}::uuid`;
        const changed = await this.prisma.$executeRaw(Prisma.sql`
            UPDATE "message_trigger_job" AS job
            SET status = ${job.status}, sent_at = ${job.sentAt}, canceled_at = ${job.canceledAt},
                cancel_reason = ${job.cancelReason}, attempts = ${job.attempts}, next_attempt_at = ${job.nextAttemptAt},
                updated_at = ${job.updatedAt}, claim_token = NULL, processing_deadline_at = NULL
            WHERE job.id = ${job.id} AND ${branch}
              AND job.status = ${snapshot.status}
              AND job.claim_token IS NOT DISTINCT FROM ${snapshot.claimToken}::text
              AND job.updated_at = ${clock?.updatedAt ?? snapshot.updatedAt}::timestamptz
              AND job.processing_deadline_at IS NOT DISTINCT FROM ${clock ? clock.deadline : snapshot.processingDeadlineAt}::timestamptz
              AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`, payload: Prisma.sql`job.payload` })}
        `);
        return changed === 1;
    }

    async findDuePendingSystemScope(limit = 100): Promise<MessageTriggerJobEntity[]> {
        const now = new Date();
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(),
                status: "pending",
                scheduledFor: { lte: now },
                OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
            },
            orderBy: [
                { scheduledFor: "asc" },
                { createdAt: "asc" },
            ],
            take: limit,
        });
        return rows.map((row) => this.toDomain(row));
    }

    async findStaleProcessingSystemScope(cutoff: Date, limit = 50): Promise<MessageTriggerJobEntity[]> {
        const now = new Date(cutoff.getTime() + 600_000);
        const rows = await this.prisma.$queryRaw<Array<MessageTriggerJobRawRow & { exact_updated_at: string; exact_deadline: string | null }>>(Prisma.sql`
            SELECT job.id, job.branch_id, job.rule_id, job.status, job.scheduled_for, job.attempts,
                job.next_attempt_at, job.sent_at, job.canceled_at, job.cancel_reason, job.client_id,
                job.employee_schedule_id, job.recipient_type, job.recipient_phone, job.template_key,
                job.dedupe_key, job.payload, job.created_at, job.updated_at, job.claim_token, job.processing_deadline_at,
                job.standalone_request_id,
                job.updated_at::text AS exact_updated_at, job.processing_deadline_at::text AS exact_deadline
            FROM "message_trigger_job" AS job
            WHERE job.status IN ('processing', 'dispatching')
              AND (job.processing_deadline_at <= ${now}
                OR (job.processing_deadline_at IS NULL AND job.updated_at <= ${cutoff}))
              AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`, payload: Prisma.sql`job.payload` })}
            ORDER BY COALESCE(job.processing_deadline_at, job.updated_at + interval '10 minutes'), job.id
            LIMIT ${limit}
        `);
        return rows.map((row) => {
            const job = this.rawRowToDomain(row);
            this.reclaimClocks.set(job, { updatedAt: row.exact_updated_at, deadline: row.exact_deadline });
            return job;
        });
    }

    async findPolicyRuleBranchOverrides(
        branchId: string,
        transaction?: Prisma.TransactionClient,
    ): Promise<MessageTriggerRuleBranchOverride[]> {
        // Same persisted three-column read as ClientAutomationSourceReader. An
        // existing branch-lock transaction must never fall back to the pool.
        return (transaction ?? this.prisma).message_trigger_rule_branch_override.findMany({
            where: { branchId }, select: { branchId: true, ruleId: true, isActive: true },
        });
    }

    async findPolicyPreviewCandidates(branchId: string, transaction?: Prisma.TransactionClient): Promise<MessagePolicyPreviewCandidate[]> {
        const rows = await (transaction ?? this.prisma).message_trigger_job.findMany({
            where: { branchId, status: { in: ["pending", "processing", "dispatching"] } },
        });
        return Promise.all(rows.map(async row => {
            const job = this.toDomain(row);
            const quietHold = await this.readQuietHold(job, transaction) ?? undefined;
            return {
                dueAt: new Date(Math.max(row.scheduledFor.getTime(), row.nextAttemptAt?.getTime() ?? 0)),
                recipientGroups: row.recipientType === "CLIENT" ? ["CLIENT" as const]
                    : ["PRIMARY_EMPLOYEE", "SECONDARY_EMPLOYEE"].includes(row.recipientType) ? ["CAREGIVER" as const] : [],
                recipientPhone: row.recipientPhone, quietHold,
            };
        }));
    }

    async findUpcomingPendingByBranch(
        branchId: string,
        limit = 200,
    ): Promise<MessageTriggerJobEntity[]> {
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(),
                branchId,
                status: { in: ["pending", "processing", "dispatching"] },
            },
            orderBy: { scheduledFor: "asc" },
            take: limit,
        });
        return rows.map((row) => this.toDomain(row));
    }

    async findUpcomingByClient(
        branchId: string,
        clientId: number,
        limit: number,
        cursor?: ClientUpcomingMessageTriggerJobCursor,
    ): Promise<ClientUpcomingMessageTriggerJobRecord[]> {
        const ordinaryJob = ordinaryAutomationJobSql({
            ruleId: Prisma.sql`job.rule_id`,
            dedupeKey: Prisma.sql`job.dedupe_key`,
            payload: Prisma.sql`job.payload`,
        });
        const manualJob = manualMessageTriggerJobPredicate({
            templateKey: Prisma.sql`job.template_key`,
            ruleId: Prisma.sql`job.rule_id`,
            dedupeKey: Prisma.sql`job.dedupe_key`,
        });
        const after = cursor
            ? Prisma.sql`(
                "effectiveDueAt" > ${cursor.effectiveDueAt}
                OR ("effectiveDueAt" = ${cursor.effectiveDueAt} AND id > ${cursor.id})
            )`
            : Prisma.sql`TRUE`;

        const rows = await this.prisma.$queryRaw<ClientUpcomingMessageTriggerJobRawRow[]>(Prisma.sql`
            WITH visible_jobs AS (
                SELECT
                    job.id,
                    rule.name AS "ruleName",
                    job.template_key AS "templateKey",
                    job.status,
                    job.scheduled_for AS "scheduledFor",
                    job.next_attempt_at AS "nextAttemptAt",
                    CASE
                        WHEN job.status = 'pending'
                            THEN GREATEST(job.scheduled_for, COALESCE(job.next_attempt_at, job.scheduled_for))
                        ELSE job.scheduled_for
                    END AS "effectiveDueAt",
                    job.recipient_type AS "recipientType",
                    CASE
                        WHEN jsonb_typeof(job.payload->'recipientName') = 'string'
                            THEN job.payload->>'recipientName'
                        ELSE NULL
                    END AS "recipientName"
                FROM "message_trigger_job" AS job
                INNER JOIN "message_trigger_rule" AS rule ON rule.id = job.rule_id
                WHERE ${ordinaryJob}
                  AND rule.deleted_at IS NULL
                  AND NOT ${manualJob}
                  AND job.branch_id = ${branchId}::uuid
                  AND job.client_id = ${clientId}
                  AND job.status IN ('pending', 'processing', 'dispatching')
            )
            SELECT
                id,
                "ruleName",
                "templateKey",
                status,
                "scheduledFor",
                "nextAttemptAt",
                "effectiveDueAt",
                "recipientType",
                "recipientName"
            FROM visible_jobs
            WHERE ${after}
            ORDER BY "effectiveDueAt" ASC, id ASC
            LIMIT ${limit}
        `);

        return rows.map((row) => ({
            id: row.id,
            ruleName: row.ruleName,
            templateKey: row.templateKey,
            status: row.status as ClientUpcomingMessageTriggerJobStatus,
            scheduledFor: this.toDate(row.scheduledFor),
            nextAttemptAt: this.toNullableDate(row.nextAttemptAt),
            effectiveDueAt: this.toDate(row.effectiveDueAt),
            recipientType: row.recipientType,
            recipientName: typeof row.recipientName === "string" ? row.recipientName : null,
        }));
    }

    async findTerminalByBranch(
        branchId: string,
        limit = 200,
    ): Promise<MessageTriggerJobEntity[]> {
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(),
                branchId,
                ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
                status: { in: ["failed", "canceled", "needs_setup"] },
            },
            orderBy: { updatedAt: "desc" },
            take: limit,
        });
        return rows.map((row) => this.toDomain(row));
    }

    async findHistoryPageByBranch(
        branchId: string,
        query: MessageHistoryPageQuery,
    ): Promise<MessageTriggerJobEntity[]> {
        const after = query.after;
        const afterWhere = after?.source === "job"
            ? { id: { lt: after.nativeId } }
            : undefined;

        const rows = await this.prisma.message_trigger_job.findMany({
            where: {
                branchId,
                ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
                // History is a current-state view. The application cutoff
                // fences immutable creation only; current status changes may
                // appear or disappear between page requests and are allowed
                // to settle on the next poll.
                status: { in: ["failed", "canceled", "needs_setup"] },
                // A post-cutoff log must not hide a job that is currently
                // terminal; suppress only logs present at this cutoff.
                logs: { none: { branchId, createdAt: { lte: query.snapshotAt } } },
                // Native UUID ordering is the continuation key. The createdAt
                // cutoff is eligibility only; it is never serialized into or
                // compared as a cursor position.
                createdAt: { lte: query.snapshotAt },
                ...(afterWhere ? { AND: [afterWhere] } : {}),
            },
            orderBy: { id: "desc" },
            take: query.limit,
        });
        return rows.map((row) => this.toDomain(row));
    }

    /**
     * Ids of this branch's terminal jobs that carry no client id and whose
     * recipient phone (column, else the payload copy the history view shows)
     * normalises to the client's phone key.
     *
     * The continuation cursor and the "already has a log at the cutoff" exclusion
     * are applied here, before the limit, and the limit is the page size. A
     * fixed cap taken first would let already-logged jobs fill it and hide the
     * only older job that still belongs in the history.
     */
    private async findUnownedTerminalIdsByPhone(
        branchId: string,
        phoneKey: string | null,
        snapshotAt: Date,
        afterId: string | null,
        limit: number,
    ): Promise<string[]> {
        const candidates = koreanPhoneStoredDigitCandidates(phoneKey);
        if (candidates.length === 0) return [];

        const afterFilter = afterId === null ? Prisma.empty : Prisma.sql`AND job.id < ${afterId}`;
        const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT job.id
            FROM "message_trigger_job" AS job
            WHERE job.branch_id = ${branchId}::uuid
              AND job.client_id IS NULL
              AND job.rule_id <> ${MESSAGE_AUTOMATION_INTENT_RULE_ID}
              AND job.status IN ('failed', 'canceled', 'needs_setup')
              AND job.created_at <= ${snapshotAt}
              ${afterFilter}
              AND NOT EXISTS (
                SELECT 1
                FROM "message_log" AS log
                WHERE log.trigger_job_id = job.id
                  AND log.branch_id = ${branchId}::uuid
                  AND log.created_at <= ${snapshotAt}
              )
              AND ${storedPhoneMatchesSql(
                  Prisma.sql`COALESCE(job.recipient_phone, job.payload->>'recipientPhone')`,
                  candidates,
              )}
            ORDER BY job.id DESC
            LIMIT ${limit}
        `);
        return rows.map((row) => row.id);
    }

    async findClientHistoryPageByBranch(
        branchId: string,
        scope: ClientHistoryScope,
        query: MessageHistoryPageQuery,
    ): Promise<MessageTriggerJobEntity[]> {
        const after = query.after;
        const afterWhere = after?.source === "job"
            ? { id: { lt: after.nativeId } }
            : undefined;
        const unownedIds = await this.findUnownedTerminalIdsByPhone(
            branchId,
            scope.phoneKey,
            query.snapshotAt,
            after?.source === "job" ? after.nativeId : null,
            query.limit,
        );
        const ownerWhere = unownedIds.length > 0
            ? { OR: [{ clientId: scope.clientId }, { clientId: null, id: { in: unownedIds } }] }
            : { clientId: scope.clientId };

        const rows = await this.prisma.message_trigger_job.findMany({
            where: {
                branchId,
                ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
                // Same current-state view as findHistoryPageByBranch.
                status: { in: ["failed", "canceled", "needs_setup"] },
                logs: { none: { branchId, createdAt: { lte: query.snapshotAt } } },
                createdAt: { lte: query.snapshotAt },
                AND: [...(afterWhere ? [afterWhere] : []), ownerWhere],
            },
            orderBy: { id: "desc" },
            take: query.limit,
        });
        return rows.map((row) => this.toDomain(row));
    }

    /**
     * Terminal jobs for a branch whose terminal transition landed at or
     * in `[since, until)` — `canceledAt` for a canceled row, `updatedAt` for a
     * failed row (there is no dedicated failedAt column; markFailed()
     * always bumps updatedAt at the moment of failure). A row the user
     * canceled themselves (canceledByUser = true) is excluded: that cancel
     * is a deliberate user decision, never a problem to report back to them.
     */
    async findRecentUndeliveredByBranch(
        branchId: string,
        since: Date,
        until: Date,
        limit: number,
    ): Promise<MessageTriggerJobEntity[]> {
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(),
                branchId,
                ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
                canceledByUser: false,
                OR: [
                    { status: "canceled", canceledAt: { gte: since, lt: until } },
                    { status: "failed", updatedAt: { gte: since, lt: until } },
                    { status: "needs_setup", updatedAt: { gte: since, lt: until } },
                ],
            },
            orderBy: { updatedAt: "desc" },
            take: limit,
        });
        return rows.map((row) => this.toDomain(row));
    }

    async countRecentUndeliveredByBranch(
        branchId: string,
        since: Date,
        until: Date,
    ): Promise<number> {
        return this.prisma.message_trigger_job.count({
            where: { ...ordinaryAutomationJobWhere(),
                branchId,
                ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
                canceledByUser: false,
                OR: [
                    { status: "canceled", canceledAt: { gte: since, lt: until } },
                    { status: "failed", updatedAt: { gte: since, lt: until } },
                    { status: "needs_setup", updatedAt: { gte: since, lt: until } },
                ],
            },
        });
    }

    async findHistoryByBranch(
        branchId: string,
        limit = 50,
        beforeId?: string,
    ): Promise<MessageTriggerJobEntity[]> {
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(),
                branchId,
                ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
            },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            take: limit,
            ...(beforeId ? { cursor: { id: beforeId }, skip: 1 } : {}),
        });
        return rows.map((row) => this.toDomain(row));
    }

    async hasActiveJobsBefore(branchId: string, ruleId: string, before: Date): Promise<boolean> {
        const row = await this.prisma.message_trigger_job.findFirst({
            where: { ...ordinaryAutomationJobWhere(),
                branchId,
                ruleId,
                status: { in: ["pending", "processing", "dispatching"] },
                // A stale rebuild may reactivate the same dedupe row. Its
                // immutable createdAt belongs to the obsolete generation, so
                // the mutable DB-updated timestamp is the generation fence.
                updatedAt: { lt: before },
            },
            select: { id: true },
        });
        return row !== null;
    }

    async hasNewerClientRuleSibling(params: {
        branchId: string;
        clientId: number;
        ruleId: string;
        recipientType: MessageTriggerRecipientType;
        excludeJobId: string;
        createdAfter: Date;
    }): Promise<boolean> {
        const row = await this.prisma.message_trigger_job.findFirst({
            where: { ...ordinaryAutomationJobWhere(),
                branchId: params.branchId,
                clientId: params.clientId,
                ruleId: params.ruleId,
                id: { not: params.excludeJobId },
                employeeScheduleId: null,
                recipientType: params.recipientType,
                status: { in: ["pending", "processing", "dispatching", "sent"] },
                createdAt: { gt: params.createdAfter },
            },
            select: { id: true },
        });
        return row !== null;
    }

    async findPendingByRuleIdsAndClientId(
        ruleIds: string[],
        clientId: number,
    ): Promise<MessageTriggerJobEntity[]> {
        if (ruleIds.length === 0) return [];
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(),
                ruleId: { in: ruleIds },
                clientId,
                status: { in: ["pending", "processing", "needs_setup"] },
            },
        });
        return rows.map((row) => this.toDomain(row));
    }

    async findForClientAutomationReview(branchId: string, clientId: number, ruleIds: string[], transaction?: Prisma.TransactionClient): Promise<MessageTriggerJobReviewSnapshot[]> {
        if (ruleIds.length === 0) return [];
        const rows = await (transaction ?? this.prisma).message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(), branchId, clientId, ruleId: { in: ruleIds } },
            orderBy: { id: "asc" }, take: 501,
        });
        return rows.map((row) => Object.assign(this.toDomain(row), { canceledByUser: row.canceledByUser }));
    }

    async findOutstandingDateIntents(branchId: string, clientId: number, transaction: Prisma.TransactionClient): Promise<Array<Pick<MessageTriggerJobEntity,
        "dedupeKey" | "employeeScheduleId" | "payload">>> {
        // A worker lease changes nextAttemptAt, not whether the source edit is outstanding.
        const rows = await transaction.message_trigger_job.findMany({
            where: { branchId, clientId, ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID, status: "failed",
                cancelReason: MESSAGE_AUTOMATION_INTENT_RETRY_REASON, canceledByUser: false,
                OR: [
                    { dedupeKey: { startsWith: `${getClientAutomationIntentDedupeKey(branchId, clientId)}:dates:` },
                        payload: { path: ["templateVariables", "intentKind"], equals: "client_dates" } },
                    { payload: { path: ["templateVariables", "refreshServiceRecordLink"], equals: "true" } },
                ] },
            select: { dedupeKey: true, employeeScheduleId: true, payload: true },
        });
        return rows.filter((row) => row.employeeScheduleId === null || row.dedupeKey.startsWith(
            `${getScheduleAutomationIntentDedupeKey(branchId, row.employeeScheduleId)}:dates:`,
        )).map((row) => ({ ...row, payload: row.payload as unknown as MessageTriggerJobPayload }));
    }

    async releaseProcessingForDateRefresh(job: MessageTriggerJobEntity, transaction: Prisma.TransactionClient): Promise<boolean> {
        if (!job.branchId || job.clientId === null || !job.claimToken) return false;
        // Match stale-claim recovery: only a needs_setup claim retains its
        // persisted setup reason. Ordinary claims clear it at claim time.
        const rows = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            UPDATE "message_trigger_job" AS job
            SET status = CASE WHEN job.cancel_reason IS NOT NULL THEN 'needs_setup' ELSE 'pending' END,
                claim_token = NULL, processing_deadline_at = NULL,
                updated_at = date_trunc('milliseconds', clock_timestamp())
            WHERE job.id = ${job.id} AND job.branch_id = ${job.branchId}::uuid AND job.client_id = ${job.clientId}
              AND job.rule_id = ${job.ruleId} AND job.dedupe_key = ${job.dedupeKey}
              AND job.employee_schedule_id IS NOT DISTINCT FROM ${job.employeeScheduleId}::integer
              AND job.recipient_type = ${job.recipientType} AND job.template_key = ${job.templateKey}
              AND job.status = 'processing' AND job.claim_token = ${job.claimToken} AND job.canceled_by_user = false
              AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`, payload: Prisma.sql`job.payload` })}
              AND NOT (${manualMessageTriggerJobPredicate({ ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`, templateKey: Prisma.sql`job.template_key` })})
              AND NOT (job.payload ? 'taskAutomationReference')
              AND NOT EXISTS (SELECT 1 FROM "message_log" AS log
                  WHERE log.branch_id = job.branch_id AND log.trigger_job_id = job.id
                    AND (log.status = 'sent'
                        OR (log.provider_call_started_at IS NOT NULL
                            AND log.provider_acceptance_state NOT IN ('rejected', 'reconciled_not_delivered'))
                        OR log.provider_accepted_at IS NOT NULL OR log.aligo_mid IS NOT NULL
                        OR log.provider_acceptance_state IN ('started', 'accepted', 'uncertain', 'reconciled_delivered')
                        OR log.variables->>'retrySafety' IN ('uncertain', 'partial')))
            RETURNING job.id
        `);
        return rows.length === 1;
    }

    async findPendingByRuleIdsAndEmployeeScheduleId(
        ruleIds: string[],
        employeeScheduleId: number,
    ): Promise<MessageTriggerJobEntity[]> {
        if (ruleIds.length === 0) return [];
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(),
                ruleId: { in: ruleIds },
                employeeScheduleId,
                status: { in: ["pending", "processing"] },
            },
        });
        return rows.map((row) => this.toDomain(row));
    }

    async findSentByRuleIdAndEmployeeScheduleId(
        ruleId: string,
        employeeScheduleId: number,
    ): Promise<MessageTriggerJobEntity[]> {
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(),
                ruleId,
                employeeScheduleId,
                status: "sent",
            },
        });
        return rows.map((row) => this.toDomain(row));
    }

    async cancelPendingByRuleAndEmployeeSchedule(
        ruleId: string,
        employeeScheduleId: number,
        reason: string,
    ): Promise<CancelPendingJobsResult> {
        return this.cancelPendingByRuleAndEmployeeScheduleWith(this.prisma, ruleId, employeeScheduleId, reason);
    }

    async cancelPendingUnderScheduleFence(
        ruleId: string,
        employeeScheduleId: number,
        reason: string,
        afterCancel?: (transaction: Prisma.TransactionClient) => Promise<void>,
    ): Promise<CancelPendingJobsResult> {
        // Lock order: schedule advisory lock -> job rows (`ORDER BY id FOR
        // UPDATE`, inside the cancel statement) -> whatever `afterCancel` writes
        // (the token rows). Deliberately NO rule `FOR UPDATE` and NO `lock_timeout`:
        // a revoke must not fail on a conflict, and a rule lock held by a rule
        // normalisation (seconds) must not push it past the transaction limit.
        // The advisory lock is the same key a manual send and an automatic
        // promotion take first, so a revoke is serialized with both: it either
        // runs wholly before them (they then see the revoked token and refuse) or
        // wholly after (it cancels what they enqueued). The interactive
        // transaction gets a limit well past Prisma's 5 s default because the
        // advisory wait can outlast a promotion that is itself waiting on the rule.
        return this.prisma.$transaction(async (transaction) => {
            await transaction.$executeRaw(Prisma.sql`
                SELECT pg_advisory_xact_lock(hashtextextended(${scheduleFenceLockKey(ruleId, employeeScheduleId)}, 0))
            `);
            const result = await this.cancelPendingByRuleAndEmployeeScheduleWith(
                transaction,
                ruleId,
                employeeScheduleId,
                reason,
            );
            if (afterCancel) await afterCancel(transaction);
            return result;
        }, { timeout: 30_000, maxWait: 30_000 });
    }

    async cancelProcessingClaim(id: string, claimToken: string, reason: string): Promise<boolean> {
        // ONE statement: the row lock the UPDATE takes re-checks `status` and the
        // claim token on the locked version. A job the dispatcher moved on to
        // `dispatching` (that step leaves the claim token unchanged) while the
        // caller was deciding is skipped, never overwritten.
        const canceled = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            UPDATE "message_trigger_job"
            SET status = 'canceled',
                canceled_at = date_trunc('milliseconds', clock_timestamp()),
                cancel_reason = ${reason},
                claim_token = NULL,
                updated_at = date_trunc('milliseconds', clock_timestamp())
            WHERE id = ${id}
              AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`, payload: Prisma.sql`payload` })}
              AND status = 'processing'
              AND claim_token = ${claimToken}
            RETURNING id
        `);
        return canceled.length === 1;
    }

    private async cancelPendingByRuleAndEmployeeScheduleWith(
        client: PrismaService | Prisma.TransactionClient,
        ruleId: string,
        employeeScheduleId: number,
        reason: string,
    ): Promise<CancelPendingJobsResult> {
        // ONE statement, no advisory/rule lock and no lock_timeout of its own
        // (revoke/reset must never fail on a conflict). The CTE
        // row-locks the cancellable jobs in id order (the same job-lock order as
        // `replacePendingJobsUnlessInFlight`); the UPDATE then re-checks the
        // status on the locked version, so a job the dispatcher moved to
        // `dispatching` while this statement waited is skipped, never overwritten.
        // `processing` is cancelled on purpose: clearing its claim token is what
        // makes the dispatcher's `processing -> dispatching` authorization lose.
        const canceled = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            WITH locked AS (
                SELECT id
                FROM "message_trigger_job"
                WHERE ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`, payload: Prisma.sql`payload` })}
                  AND rule_id = ${ruleId}
                  AND employee_schedule_id = ${employeeScheduleId}
                  AND status IN ('pending', 'processing', 'needs_setup')
                ORDER BY id
                FOR UPDATE
            )
            UPDATE "message_trigger_job" AS job
            SET status = 'canceled',
                canceled_at = date_trunc('milliseconds', clock_timestamp()),
                cancel_reason = ${reason},
                claim_token = NULL,
                updated_at = date_trunc('milliseconds', clock_timestamp())
            FROM locked
            WHERE job.id = locked.id
              AND job.status IN ('pending', 'processing', 'needs_setup')
            RETURNING job.id
        `);
        const inFlight = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT id
            FROM "message_trigger_job"
            WHERE ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`, payload: Prisma.sql`payload` })}
              AND rule_id = ${ruleId}
              AND employee_schedule_id = ${employeeScheduleId}
              AND status = 'dispatching'
            ORDER BY id
        `);
        return {
            canceledJobIds: canceled.map((row) => row.id),
            inFlightJobIds: inFlight.map((row) => row.id),
        };
    }

    async cancelPendingByClientContext(
        branchId: string,
        clientId: number,
        reason: string,
    ): Promise<number> {
        const result = await this.prisma.message_trigger_job.updateMany({
            where: { ...ordinaryAutomationJobWhere(),
                branchId,
                status: { in: ["pending", "processing", "needs_setup"] },
                OR: [
                    { clientId },
                    { employeeSchedule: { is: { clientId } } },
                ],
            },
            data: {
                status: "canceled",
                canceledAt: new Date(),
                cancelReason: reason,
                claimToken: null,
            },
        });
        return result.count;
    }

    async cancelOrphanedPending(reason: string, branchId?: string): Promise<number> {
        const result = await this.prisma.message_trigger_job.updateMany({
            where: { ...ordinaryAutomationJobWhere(),
                ...(branchId ? { branchId } : {}),
                status: { in: ["pending", "processing", "needs_setup"] },
                clientId: null,
                employeeScheduleId: null,
                NOT: [
                    { ruleId: { startsWith: AGENT_SMS_RULE_ID_PREFIX } },
                    { ruleId: { startsWith: MANUAL_SMS_RULE_PREFIX } },
                ],
            },
            data: {
                status: "canceled",
                canceledAt: new Date(),
                cancelReason: reason,
                claimToken: null,
            },
        });
        return result.count;
    }

    async findRecoverableOrphanedClientJobs(
        branchId: string,
        limit = 200,
    ): Promise<MessageTriggerJobEntity[]> {
        const rows = await this.prisma.message_trigger_job.findMany({
            where: { ...ordinaryAutomationJobWhere(),
                branchId,
                clientId: null,
                employeeScheduleId: null,
                recipientType: MessageTriggerRecipientType.CLIENT,
                NOT: { ruleId: { startsWith: AGENT_SMS_RULE_ID_PREFIX } },
                OR: [
                    { status: "pending" },
                    {
                        status: "canceled",
                        cancelReason: {
                            in: ["Client deleted", "Related client or schedule deleted"],
                        },
                    },
                ],
            },
            orderBy: { createdAt: "asc" },
            take: limit,
        });
        return rows.map((row) => this.toDomain(row));
    }

    async markOrphanedJobsReconciled(
        jobIds: string[],
        replacementClientId: number,
    ): Promise<number> {
        if (jobIds.length === 0) return 0;

        const result = await this.prisma.message_trigger_job.updateMany({
            where: { ...ordinaryAutomationJobWhere(),
                id: { in: jobIds },
                status: "canceled",
                clientId: null,
                employeeScheduleId: null,
            },
            data: {
                cancelReason: `Reconciled to replacement client:${replacementClientId}`,
            },
        });
        return result.count;
    }

    async cancelPendingByRuleId(ruleId: string, reason: string): Promise<number> {
        const result = await this.prisma.message_trigger_job.updateMany({
            where: { ...ordinaryAutomationJobWhere(), ruleId, status: { in: ["pending", "processing"] } },
            data: {
                status: "canceled",
                canceledAt: new Date(),
                cancelReason: reason,
                claimToken: null,
            },
        });
        return result.count;
    }

    async cancelPendingOlderThan(ruleId: string, cutoff: Date, reason: string): Promise<number> {
        const result = await this.prisma.message_trigger_job.updateMany({
            where: { ...ordinaryAutomationJobWhere(),
                ruleId,
                status: { in: ["pending", "processing"] },
                scheduledFor: { lt: cutoff },
            },
            data: {
                status: "canceled",
                canceledAt: new Date(),
                cancelReason: reason,
                claimToken: null,
            },
        });
        return result.count;
    }

    async cancelPendingByUser(id: string, branchId: string, reason: string): Promise<boolean> {
        return this.prisma.$transaction(async transaction => {
            const target = await transaction.message_trigger_job.findFirst({
                where: { id, branchId, ruleId: SERVICE_RECORD_LINK_RULE_ID },
                select: { employeeScheduleId: true, dedupeKey: true, recipientEmployeeId: true, payload: true },
            });
            if (target?.employeeScheduleId && isRecordLinkGroup(target)) {
                await lockRecordLinkSchedule(transaction, target.employeeScheduleId);
            }
            const result = await transaction.message_trigger_job.updateMany({
                where: { ...ordinaryAutomationJobWhere(), id, branchId, status: { in: ["pending", "processing"] } },
                data: { status: "canceled", canceledAt: new Date(), cancelReason: reason, canceledByUser: true,
                    nextAttemptAt: null, claimToken: null },
            });
            if (result.count !== 1) return false;
            const current = await transaction.message_trigger_job.findFirst({ where: { id, branchId, status: "canceled", canceledByUser: true } });
            // A held automatic receipt leaves no draft pending on its canceled job.
            if (current?.templateKey === MessageTriggerTemplateKey.SERVICE_END_NOTICE && isAutomaticReceiptJob(this.toDomain(current))) {
                await failHeldReceiptDrafts(transaction, branchId, id, reason);
            }
            if (current?.templateKey === MANUAL_SMS_TEMPLATE_KEY) {
                const payload = this.toPayload(current.payload);
                const cleared = await transaction.message_trigger_job.updateMany({ where: { id, branchId, status: "canceled", claimToken: null,
                    processingDeadlineAt: current.processingDeadlineAt, updatedAt: current.updatedAt }, data: { processingDeadlineAt: null } });
                if (cleared.count !== 1) throw new Error("Manual cancellation claim changed");
                const log = await transaction.message_log.findFirst({ where: { id: payload.existingMessageLogId,
                    triggerJobId: id, branchId, provider: "aligo_sms", providerAcceptanceState: "prepared", providerCallStartedAt: null } });
                if (!log || !payload.existingMessageLogId) throw new Error("Manual cancellation acceptance changed");
                const variables = log.variables && typeof log.variables === "object" && !Array.isArray(log.variables) ? log.variables : {};
                const written = await transaction.message_log.updateMany({ where: { id: log.id, branchId, triggerJobId: id,
                    providerAcceptanceState: "prepared", providerCallStartedAt: null, updatedAt: log.updatedAt,
                    providerAcceptanceKey: log.providerAcceptanceKey, providerAcceptanceFingerprint: log.providerAcceptanceFingerprint },
                    data: { status: "failed", nextRetryAt: null, errorMessage: reason,
                        variables: { ...variables, quietHoursDisposition: "CANCEL", manualQueueStatus: "canceled", manualQueueReason: reason } } });
                if (written.count !== 1) throw new Error("Manual cancellation log CAS lost");
            }
            return true;
        });
    }

    async cancelFailedServiceRecordLinkJobForPreBooking(id: string, branchId: string): Promise<boolean> {
        const result = await this.prisma.message_trigger_job.updateMany({
            where: {
                id,
                branchId,
                status: "failed",
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                NOT: { cancelReason: SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON },
            },
            data: {
                status: "canceled",
                cancelReason: SERVICE_RECORD_LINK_PRE_BOOKING_REASON,
                // Provider-attempt rows have no originating recovery observation.
                canceledByUser: false,
                canceledAt: new Date(),
                nextAttemptAt: null,
            },
        });
        return result.count === 1;
    }

    async cancelPendingForRuleGeneration(
        branchId: string,
        ruleId: string,
        expectedUpdatedAt: Date,
        expectedJobsStale: boolean,
        reason: string,
        scope: MessageTriggerJobCancellationScope = {},
        transaction?: Prisma.TransactionClient,
    ): Promise<number | string[] | null> {
        if (ruleId === MESSAGE_AUTOMATION_INTENT_RULE_ID) return null;
        const cancel = async (writeTransaction: Prisma.TransactionClient) => {
            // Generation-aware cancellation uses the same rule-then-job lock
            // order as the producer and dispatcher fences.
            const rules = await writeTransaction.$queryRaw<Array<{
                id: string;
                branch_id: string | null;
                jobs_stale: boolean;
                updated_at: Date | string;
            }>>(Prisma.sql`
                SELECT id, branch_id, jobs_stale, updated_at
                FROM "message_trigger_rule"
                WHERE id = ${ruleId}
                  AND branch_id = ${branchId}::uuid
                  AND deleted_at IS NULL
                FOR UPDATE
            `);
            const rule = rules[0];
            if (!rule || rule.branch_id !== branchId || rule.jobs_stale !== expectedJobsStale) {
                return null;
            }

            const updatedAt = rule.updated_at instanceof Date
                ? rule.updated_at
                : new Date(rule.updated_at);
            if (updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
                return null;
            }

            const exceptUnchangedJobs = scope.exceptUnchangedJobs ?? [];
            if (exceptUnchangedJobs.length > 0) {
                // Wait by id so the following UPDATE sees any committed changes to the reviewed rows.
                await writeTransaction.$queryRaw(Prisma.sql`
                    SELECT id FROM "message_trigger_job"
                    WHERE id IN (${Prisma.join(exceptUnchangedJobs.map((job) => job.id))})
                    ORDER BY id
                    FOR NO KEY UPDATE
                `);
            }

            const predicates = [
                ordinaryAutomationJobSql({ ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`, payload: Prisma.sql`payload` }),
                Prisma.sql`branch_id = ${branchId}::uuid`,
                Prisma.sql`rule_id = ${ruleId}`,
                scope.needsSetup === "all"
                    ? Prisma.sql`(status IN ('pending', 'processing') OR status = 'needs_setup')`
                    : scope.needsSetup === "within_window"
                        ? Prisma.sql`(status IN ('pending', 'processing') OR (status = 'needs_setup'
                            AND scheduled_for > clock_timestamp() - ${PAST_OCCURRENCE_GRACE_MS} * interval '1 millisecond'))`
                        : Prisma.sql`status IN ('pending', 'processing')`,
                Prisma.sql`NOT ${manualMessageTriggerJobPredicate({
                    templateKey: Prisma.sql`template_key`, ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`,
                })}`,
            ];
            if (scope.preserveReceiptRecoveryChild) predicates.push(Prisma.sql`NOT ${receiptRecoveryChildSql()}`);
            if (scope.clientId !== undefined) {
                predicates.push(Prisma.sql`client_id = ${scope.clientId}`);
            }
            if (scope.employeeScheduleId !== undefined) {
                predicates.push(Prisma.sql`employee_schedule_id = ${scope.employeeScheduleId}`);
            }
            if (scope.scheduledBefore !== undefined) {
                predicates.push(Prisma.sql`scheduled_for < ${scope.scheduledBefore}`);
            }
            for (const job of exceptUnchangedJobs) {
                let payload: string | undefined;
                try {
                    payload = JSON.stringify(job.payload);
                } catch {
                    // Without a comparable payload, the row remains eligible for cancellation.
                    continue;
                }
                if (payload === undefined) continue;

                predicates.push(Prisma.sql`NOT (id = ${job.id}
                    AND status = 'pending'
                    AND recipient_phone IS NOT DISTINCT FROM ${job.recipientPhone}
                    AND scheduled_for = ${job.scheduledFor}
                    AND payload = ${payload}::jsonb)`);
            }

            const canceled = await writeTransaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                UPDATE "message_trigger_job"
                SET status = 'canceled',
                    canceled_at = date_trunc('milliseconds', clock_timestamp()),
                    cancel_reason = ${reason},
                    claim_token = NULL,
                    updated_at = date_trunc('milliseconds', clock_timestamp())
                WHERE ${Prisma.join(predicates, " AND ")}
                RETURNING id
            `);
            return scope.reportCanceledJobIds ? canceled.map(({ id }) => id) : canceled.length;
        };
        return transaction ? cancel(transaction) : this.prisma.$transaction(cancel);
    }

    async upsertPending(job: MessageTriggerJobEntity): Promise<MessageTriggerJobEntity> {
        this.assertOrdinaryJob(job);
        const previous = await this.findPermissionDeniedPredecessor(this.prisma, job);
        if (previous) return this.toDomain(previous);
        return this.upsertPendingWithClient(this.prisma, job);
    }

    async insertPendingIfAbsent(job: MessageTriggerJobEntity): Promise<{ created: boolean; job: MessageTriggerJobEntity }> {
        this.assertOrdinaryJob(job);
        // The same two predecessor checks upsertPending makes before it writes.
        const protectedReceipt = await this.findProtectedReceiptPredecessor(this.prisma, job);
        if (protectedReceipt) return { created: false, job: protectedReceipt };
        const previous = await this.findPermissionDeniedPredecessor(this.prisma, job);
        if (previous) return { created: false, job: this.toDomain(previous) };

        const rows = await this.prisma.$queryRaw<MessageTriggerJobRawRow[]>(Prisma.sql`
            INSERT INTO "message_trigger_job" (
                branch_id, rule_id, status, scheduled_for, sent_at, canceled_at, cancel_reason, client_id,
                employee_schedule_id, recipient_type, recipient_phone, template_key, dedupe_key, payload,
                attempts, next_attempt_at, claim_token, updated_at
            )
            VALUES (
                ${job.branchId}::uuid, ${job.ruleId}, 'pending', ${job.scheduledFor}, NULL, NULL, NULL, ${job.clientId},
                ${job.employeeScheduleId}, ${job.recipientType}, ${job.recipientPhone}, ${job.templateKey}, ${job.dedupeKey},
                ${JSON.stringify(job.payload)}::jsonb, 0, NULL, NULL, date_trunc('milliseconds', clock_timestamp())
            )
            ON CONFLICT ("dedupe_key") DO NOTHING
            RETURNING *;
        `);
        const [row] = rows;
        if (row) return { created: true, job: this.rawRowToDomain(row) };

        const existing = await this.prisma.message_trigger_job.findUnique({
            where: { dedupeKey: job.dedupeKey, ...ordinaryAutomationJobWhere() },
        });
        if (!existing) throw new Error(`Message trigger job insert returned no row: ${job.dedupeKey}`);
        return { created: false, job: this.toDomain(existing) };
    }

    async replacePendingJobsUnlessInFlight(
        replacement: MessageTriggerJobEntity,
        reason: string,
        options: ScheduleFenceLinkOptions = {},
        afterReplace?: (transaction: Prisma.TransactionClient) => Promise<void>,
    ): Promise<ReplacePendingJobsResult> {
        this.assertOrdinaryJob(replacement);
        const { ruleId, employeeScheduleId } = replacement;
        if (employeeScheduleId === null) {
            throw new Error("replacePendingJobsUnlessInFlight requires an employee schedule scope");
        }

        try {
            const run = async (transaction: Prisma.TransactionClient): Promise<ReplacePendingJobsResult> => {
                // Never wait on another transaction's lock for longer than this: past
                // it the request is answered as a conflict instead of running into the
                // interactive transaction's own timeout (a bare P2028, an HTTP 500).
                // It also bounds the advisory-lock wait below. The error is not caught
                // in here: it must abort the transaction so nothing is written.
                await transaction.$executeRaw(Prisma.sql`SET LOCAL lock_timeout = '1s'`);
                // Serializes concurrent replacements for one schedule, including the
                // case where no live row exists yet to lock (a row lock cannot stop
                // two double-clicks from both inserting).
                await transaction.$executeRaw(Prisma.sql`
                    SELECT pg_advisory_xact_lock(hashtextextended(${scheduleFenceLockKey(ruleId, employeeScheduleId)}, 0))
                `);
                // Lock order is rule row, then job rows: the same order as the
                // dispatcher claim (`claimPendingWithRuleFence` takes
                // `FOR UPDATE OF rule` before its job UPDATE) and as
                // `cancelPendingForRuleGeneration`. It is also what the replacement's
                // own INSERT needs: the foreign key takes a KEY SHARE lock on the
                // rule row, which conflicts with the dispatcher's FOR UPDATE. Locking
                // job rows first and the rule only at INSERT time is a lock-order
                // inversion (replacement: job -> rule, claim: rule -> job) that
                // PostgreSQL resolves by aborting one side with 40P01.
                //
                // Serialization with a claim, in both orders:
                //  - claim first: it holds the rule lock, so this statement waits; once
                //    the claim commits, the job read below sees it as processing and
                //    the send is refused with nothing written.
                //  - replacement first: it holds the rule lock to commit, so a claim
                //    waits at its own rule lock (it has not touched the job row yet);
                //    when it resumes the candidate job is canceled, `status = 'pending'`
                //    no longer matches and it claims nothing.
                const rules = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                    SELECT id
                    FROM "message_trigger_rule"
                    WHERE id = ${ruleId}
                      AND deleted_at IS NULL
                      ${options.automaticOnly ? Prisma.sql`AND branch_id IS NULL AND is_active = true` : Prisma.empty}
                    FOR UPDATE
                `);
                if (rules.length !== 1) {
                    if (options.automaticOnly) return { kind: "protected" };
                    throw new Error(`Message trigger rule not found: ${ruleId}`);
                }
                if (await this.findProtectedReceiptPredecessor(transaction, replacement)) return { kind: "protected" };

                if (options.automaticOnly) {
                    if (!replacement.branchId || ruleId !== SERVICE_RECORD_LINK_RULE_ID
                        || (replacement.dedupeKey !== serviceRecordAutomaticJobKey(employeeScheduleId)
                            && (!replacement.payload.employeeId
                                || replacement.dedupeKey !== serviceRecordAutomaticJobKey(employeeScheduleId, replacement.payload.employeeId)))) {
                        throw new Error("Automatic replacement requires the canonical service-record link key");
                    }
                    const rows = await transaction.$queryRaw<Array<{ id: string; status: string; canceled_by_user: boolean; cancel_reason: string | null; payload: unknown; scheduled_for: Date; recipient_phone: string | null;
                        attempts: number; next_attempt_at: Date | null; claim_token: string | null; processing_deadline_at: Date | null }>>(Prisma.sql`
                        SELECT id, status, canceled_by_user, cancel_reason, payload, scheduled_for, recipient_phone,
                            attempts, next_attempt_at, claim_token, processing_deadline_at FROM "message_trigger_job"
                        WHERE branch_id = ${replacement.branchId}::uuid AND client_id = ${replacement.clientId}
                          AND rule_id = ${ruleId} AND employee_schedule_id = ${employeeScheduleId}
                          AND dedupe_key = ${replacement.dedupeKey} FOR UPDATE
                    `);
                    const existing = rows[0];
                    if (!existing || existing.canceled_by_user || isReservedAutomationJob({ payload: existing.payload })
                        || (existing.payload && typeof existing.payload === "object" && "taskAutomationReference" in existing.payload)) return { kind: "protected" };
                    if (["processing", "dispatching"].includes(existing.status)) return { kind: "in_flight", inFlightJobIds: [existing.id] };
                    // Match the base automatic claim's explicit system-cancellation allow-list.
                    // Operator revocations and historical revision cancellations stay protected.
                    const reclaimableCancellation = existing.status === "canceled" && existing.cancel_reason !== null
                        && [SERVICE_RECORD_LINK_RESCHEDULED_REASON, SERVICE_RECORD_LINK_ENDED_REASON,
                            SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON].includes(existing.cancel_reason);
                    if (!["pending", "needs_setup"].includes(existing.status) && !reclaimableCancellation) return { kind: "protected" };
                    if (reclaimableCancellation) {
                        // Reclaiming must honor the base scheduler's schedule-wide blockers:
                        // a manual send may have committed while this automatic row was canceled.
                        const blockers = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                            SELECT blocker.id
                            FROM "message_trigger_job" AS blocker
                            WHERE blocker.branch_id = ${replacement.branchId}::uuid
                              AND blocker.rule_id = ${ruleId}
                              AND blocker.employee_schedule_id = ${employeeScheduleId}
                              AND blocker.id <> ${existing.id}
                              AND ${serviceRecordScheduleBlockerSql({
                                  status: Prisma.sql`blocker."status"`,
                                  cancelReason: Prisma.sql`blocker."cancel_reason"`,
                                  canceledByUser: Prisma.sql`blocker."canceled_by_user"`,
                                  payload: Prisma.sql`blocker.payload`, employeeId: replacement.payload.employeeId,
                              })}
                            ORDER BY blocker.id
                            FOR UPDATE
                        `);
                        if (blockers.length > 0) return { kind: "protected" };
                    }
                    if (options.requireActiveLinkToken !== undefined
                        && !(await activeLinkTokenExists(transaction, options.requireActiveLinkToken, employeeScheduleId, replacement.branchId))) return { kind: "link_revoked" };
                    const sameTime = new Date(existing.scheduled_for).getTime() === replacement.scheduledFor.getTime();
                    if (!reclaimableCancellation && sameTime && existing.recipient_phone === replacement.recipientPhone
                        && agentBindingHash(agentAutomationSourcePayload(existing.payload, replacement.templateKey))
                            === agentBindingHash(agentAutomationSourcePayload(replacement.payload, replacement.templateKey))) {
                        return { kind: "protected" };
                    }
                    // Lock exactly bound attempts. Unbound schedule logs and manual attempts never enter this set.
                    const logs = await transaction.$queryRaw<Array<{ id: number; safe: boolean; status: string; variables: Prisma.JsonValue;
                        attempts: number; nextRetryAt: Date | null; providerAcceptanceKey: string | null; providerAcceptanceFingerprint: string | null;
                        providerAcceptanceState: string; providerCallStartedAt: Date | null; providerAcceptedAt: Date | null; aligoMid: string | null;
                        updatedAt: Date }>>(Prisma.sql`
                        SELECT id, status, variables, attempts, next_retry_at AS "nextRetryAt",
                            provider_acceptance_key AS "providerAcceptanceKey", provider_acceptance_fingerprint AS "providerAcceptanceFingerprint",
                            provider_acceptance_state AS "providerAcceptanceState", provider_call_started_at AS "providerCallStartedAt",
                            provider_accepted_at AS "providerAcceptedAt", aligo_mid AS "aligoMid", updated_at AS "updatedAt", (
                            status IN ('pending', 'failed') AND next_retry_at IS NOT NULL
                            AND provider_accepted_at IS NULL AND aligo_mid IS NULL
                            AND COALESCE(variables->>'retrySafety', '') NOT IN ('partial', 'uncertain', 'delivered', 'manual-provider-rejected')
                            AND (provider_acceptance_state IN ('rejected', 'reconciled_not_delivered')
                                OR (provider_acceptance_state = 'prepared' AND provider_call_started_at IS NULL)
                                OR (provider_acceptance_state = 'legacy' AND variables->>'retrySafety' IN ('provider-rejected', 'reconciled-not-delivered')))
                        ) AS safe FROM "message_log"
                        WHERE branch_id = ${replacement.branchId}::uuid AND trigger_job_id = ${existing.id}
                          AND provider = 'aligo_sms' ORDER BY id FOR UPDATE
                    `);
                    const quietLogs = logs.filter((log) => {
                        const hold = parseMessageQuietHold(log.variables);
                        const variables = log.variables as Record<string, unknown> | null;
                        // A trigger-side DEFER can land before any provider call, so a deferred
                        // hold may carry nonzero job attempts. The new date supersedes it like a retry.
                        return hold && (existing.status === "pending" || reclaimableCancellation)
                            && existing.claim_token === null && existing.processing_deadline_at === null
                            && existing.next_attempt_at !== null && existing.next_attempt_at >= hold.releaseAt
                            && hold.originalScheduledFor.getTime() === new Date(existing.scheduled_for).getTime()
                            && (!(existing.payload && typeof existing.payload === "object" && "existingMessageLogId" in existing.payload)
                                || existing.payload.existingMessageLogId === log.id)
                            && log.status === "pending" && log.attempts === 0 && log.nextRetryAt === null
                            && log.providerAcceptanceState === "prepared" && log.providerCallStartedAt === null
                            && log.providerAcceptedAt === null && log.aligoMid === null
                            && log.providerAcceptanceKey === buildSmsProviderAcceptanceKey("automation", `${replacement.branchId}:${existing.id}`)
                            && !!log.providerAcceptanceFingerprint?.trim()
                            && !["partial", "uncertain", "delivered", "manual-provider-rejected"].includes(String(variables?.["retrySafety"] ?? ""));
                    });
                    if (quietLogs.length > 1 || logs.some((log) => !log.safe && !quietLogs.includes(log))) return { kind: "protected" };
                    // Snapshot before the cancel/upsert below rewrite the row.
                    const setup = existing.status === "needs_setup"
                        ? { cancelReason: existing.cancel_reason, attempts: existing.attempts } : null;
                    // Both the reservation and its proven retry attempts change in this transaction.
                    const canceled = await transaction.message_trigger_job.updateMany({
                        where: { id: existing.id, branchId: replacement.branchId, employeeScheduleId,
                            dedupeKey: replacement.dedupeKey, status: existing.status, canceledByUser: false,
                            ...(reclaimableCancellation ? { cancelReason: existing.cancel_reason } : {}) },
                        data: { status: "canceled", canceledAt: new Date(), cancelReason: reason, claimToken: null },
                    });
                    if (canceled.count !== 1) throw new Error("Automatic reservation changed while locked");
                    // Like the base link scheduler, catch up while the service is still eligible.
                    // The caller rechecks the current service window under its source locks.
                    for (const log of quietLogs) {
                        // The upsert keeps the job id. Retire both live associations so
                        // readQuietHold and acceptance preparation cannot reuse this old snapshot.
                        const retired = await transaction.message_log.updateMany({
                            where: { id: log.id, branchId: replacement.branchId, triggerJobId: existing.id, provider: "aligo_sms",
                                status: "pending", attempts: 0, nextRetryAt: null, providerAcceptanceState: "prepared",
                                providerCallStartedAt: null, providerAcceptedAt: null, aligoMid: null, updatedAt: log.updatedAt,
                                providerAcceptanceKey: log.providerAcceptanceKey, providerAcceptanceFingerprint: log.providerAcceptanceFingerprint,
                                variables: { equals: log.variables as Prisma.JsonObject } },
                            data: { status: "failed", errorMessage: reason, nextRetryAt: null, triggerJobId: null,
                                providerAcceptanceKey: null, providerAcceptanceFingerprint: null,
                                variables: { ...(log.variables as Prisma.JsonObject), supersededTriggerJobId: existing.id,
                                    supersededProviderAcceptanceKey: log.providerAcceptanceKey,
                                    supersededProviderAcceptanceFingerprint: log.providerAcceptanceFingerprint } },
                        });
                        if (retired.count !== 1) throw new Error("Automatic quiet hold changed while locked");
                    }
                    const job = await this.upsertPendingWithClient(transaction, replacement);
                    if (setup) {
                        // needs_setup is operator-only (claimed only through resend). Refresh the
                        // dates and payload but keep the row out of the automatic claim.
                        const restored = await transaction.message_trigger_job.updateMany({
                            where: { id: job.id, branchId: replacement.branchId, dedupeKey: replacement.dedupeKey,
                                status: "pending", attempts: 0, nextAttemptAt: null, claimToken: null },
                            data: { status: "needs_setup", cancelReason: setup.cancelReason, attempts: setup.attempts },
                        });
                        if (restored.count !== 1) throw new Error("Automatic needs_setup reservation changed while locked");
                        job.status = "needs_setup";
                        job.cancelReason = setup.cancelReason;
                        job.attempts = setup.attempts;
                    }
                    const retries = logs.filter((log) => !quietLogs.includes(log));
                    if (retries.length) {
                        const superseded = await transaction.message_log.updateMany({
                            where: { branchId: replacement.branchId, triggerJobId: existing.id, id: { in: retries.map((log) => log.id) } },
                            data: { status: "failed", errorMessage: reason, nextRetryAt: null },
                        });
                        if (superseded.count !== retries.length) throw new Error("Automatic retry attempts changed while locked");
                    }
                    return { kind: "replaced", job, canceledJobIds: [existing.id] };
                }
                // Row-lock every live job. A claim that already committed is seen here
                // as processing (refuse); none can start while the rule lock is held.
                const live = await transaction.$queryRaw<Array<{ id: string; status: string }>>(Prisma.sql`
                    SELECT id, status
                    FROM "message_trigger_job"
                    WHERE ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`, payload: Prisma.sql`payload` })}
                      AND rule_id = ${ruleId}
                      AND employee_schedule_id = ${employeeScheduleId}
                      AND (status IN ('pending', 'processing', 'dispatching', 'needs_setup')
                          OR (dedupe_key = ${replacement.dedupeKey}
                              AND ${senderApprovalCancellationSql(Prisma.sql`status`, Prisma.sql`cancel_reason`)}))
                    ORDER BY id
                    FOR UPDATE
                `);
                const inFlightJobIds = live.filter((row) => row.status === "processing" || row.status === "dispatching").map((row) => row.id);
                if (inFlightJobIds.length > 0) {
                    return { kind: "in_flight", inFlightJobIds };
                }
                if (live.some((row) => row.status === "canceled")
                    || await this.findPermissionDeniedPredecessor(transaction, replacement, false)) return { kind: "protected" };

                // A revoke that committed while the link was being prepared has
                // already cancelled every job; enqueueing now would queue a send
                // whose link is dead. Read after the job locks, like a revoke
                // writes its token rows after its job locks.
                if (
                    options.requireActiveLinkToken !== undefined
                    && !(await activeLinkTokenExists(transaction, options.requireActiveLinkToken, employeeScheduleId))
                ) {
                    return { kind: "link_revoked" };
                }

                const pendingIds = live.map((row) => row.id);
                if (pendingIds.length > 0) {
                    const canceled = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                        UPDATE "message_trigger_job"
                        SET status = 'canceled',
                            canceled_at = date_trunc('milliseconds', clock_timestamp()),
                            cancel_reason = ${reason},
                            claim_token = NULL,
                            updated_at = date_trunc('milliseconds', clock_timestamp())
                        WHERE id IN (${Prisma.join(pendingIds)})
                          AND status IN ('pending', 'needs_setup')
                        RETURNING id
                    `);
                    if (canceled.length !== pendingIds.length) {
                        // The rows are locked by this transaction, so this cannot
                        // happen; if it ever does, roll back rather than enqueue.
                        throw new Error("Pending message trigger jobs changed while locked");
                    }
                }

                const job = await this.upsertPendingWithClient(transaction, replacement);
                if (isSenderApprovalCancellation(job)) return { kind: "protected" };
                // Last statement of the transaction, after the schedule advisory
                // lock, the rule row and the job rows: the caller's follow-up
                // (retry-log supersession) can only fail by rolling this whole
                // replacement back, never after it committed.
                await afterReplace?.(transaction);
                return { kind: "replaced", job, canceledJobIds: pendingIds };
            };
            return options.transaction ? await run(options.transaction) : await this.prisma.$transaction(run, { timeout: 10_000 });
        } catch (error) {
            if (isLockNotAvailable(error)) return { kind: "lock_timeout" };
            throw error;
        }
    }

    async promoteAutomaticSchedulingClaim(
        markerId: string,
        expectedClaimVersion: string,
        job: MessageTriggerJobEntity,
        transaction?: Prisma.TransactionClient,
        options: ScheduleFenceLinkOptions = {},
    ): Promise<MessageTriggerJobEntity | null> {
        if (isReservedAutomationJob(job)) return null;
        // Automatic service-record scheduling uses a failed row as a durable
        // lease. It must not go through upsertPending: ordinary failed rows
        // belong to provider-delivery retry and are intentionally immutable.
        // The marker id plus full-precision updated_at value form the CAS that
        // prevents an expired owner from reviving a newer claim.
        if (!job.branchId || job.employeeScheduleId === null || !expectedClaimVersion) return null;

        const { branchId, ruleId, employeeScheduleId } = job;
        const promote = async (client: Prisma.TransactionClient): Promise<MessageTriggerJobEntity | null> => {
            // Same schedule fence as a manual send, in the same order: schedule
            // advisory lock -> rule row -> job rows. The caller's branch lock (the
            // outermost lock, never taken by a manual send) is held already. A
            // manual send that landed while the link was being prepared is either
            // committed and seen below, or waits for this transaction and then
            // replaces the job promoted here.
            await client.$executeRaw(Prisma.sql`
                SELECT pg_advisory_xact_lock(hashtextextended(${scheduleFenceLockKey(ruleId, employeeScheduleId)}, 0))
            `);
            const rules = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                SELECT id
                FROM "message_trigger_rule"
                WHERE id = ${ruleId}
                  AND deleted_at IS NULL
                FOR UPDATE
            `);
            if (rules.length !== 1) return null;
            // The claim only started because no blocker existed, so any row seen
            // here appeared afterwards: a manual send, a dispatcher claim of one,
            // or a message that already went out. Promoting would queue a second
            // send, so refuse and let the caller release the lease.
            const blockers = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                SELECT blocker.id
                FROM "message_trigger_job" AS blocker
                WHERE blocker.rule_id = ${ruleId}
                  AND blocker.branch_id = ${branchId}::uuid
                  AND blocker.employee_schedule_id = ${employeeScheduleId}
                  AND blocker.id <> ${markerId}
                  AND ${serviceRecordScheduleBlockerSql({
                      status: Prisma.sql`blocker."status"`,
                      cancelReason: Prisma.sql`blocker."cancel_reason"`,
                      canceledByUser: Prisma.sql`blocker."canceled_by_user"`,
                      payload: Prisma.sql`blocker.payload`, employeeId: job.payload.employeeId,
                  })}
                ORDER BY blocker.id
                FOR UPDATE
            `);
            if (blockers.length > 0) return null;

            // A revoke that committed while the link was being prepared left the
            // lease alone (it is `failed`, not cancellable) and revoked the
            // token. Promoting would queue a send whose link is dead; refuse and
            // let the caller release the lease. Read after the job locks above.
            if (
                options.requireActiveLinkToken !== undefined
                && !(await activeLinkTokenExists(client, options.requireActiveLinkToken, employeeScheduleId))
            ) {
                return null;
            }

            const rows = await client.$queryRaw<MessageTriggerJobRawRow[]>(Prisma.sql`
                UPDATE "message_trigger_job"
                SET status = 'pending',
                    scheduled_for = ${job.scheduledFor},
                    sent_at = NULL,
                    canceled_at = NULL,
                    cancel_reason = NULL,
                    canceled_by_user = false,
                    client_id = ${job.clientId},
                    employee_schedule_id = ${employeeScheduleId},
                    recipient_type = ${job.recipientType},
                    recipient_phone = ${job.recipientPhone},
                    template_key = ${job.templateKey},
                    payload = ${JSON.stringify(job.payload)}::jsonb,
                    attempts = 0,
                    next_attempt_at = NULL,
                    claim_token = NULL,
                    updated_at = clock_timestamp()
                WHERE id = ${markerId}
                  AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`, payload: Prisma.sql`payload` })}
                  AND branch_id = ${branchId}::uuid
                  AND rule_id = ${ruleId}
                  AND client_id = ${job.clientId}
                  AND employee_schedule_id = ${employeeScheduleId}
                  AND dedupe_key = ${job.dedupeKey}
                  AND status = 'failed'
                  AND cancel_reason = ${SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON}
                  AND canceled_by_user = false
                  AND updated_at = ${expectedClaimVersion}::timestamptz
                RETURNING *;
            `);

            const [row] = rows;
            return row ? this.rawRowToDomain(row) : null;
        };
        return transaction ? promote(transaction) : this.prisma.$transaction(promote);
    }

    async upsertPendingForRuleGeneration(
        job: MessageTriggerJobEntity,
        expectedUpdatedAt: Date,
        expectedJobsStale: boolean,
        preserveExisting = false,
        transaction?: Prisma.TransactionClient,
        pendingOccurrence?: MessageTriggerJobReviewSnapshot,
    ): Promise<MessageTriggerJobEntity | null> {
        if (isReservedAutomationJob(job)) return null;
        const branchPredicate = job.branchId === null
            ? Prisma.sql`branch_id IS NULL`
            : Prisma.sql`branch_id = ${job.branchId}::uuid`;

        const run = async (transactionClient: Prisma.TransactionClient): Promise<MessageTriggerJobEntity | null> => {
            // All generation-aware producers lock the rule before touching a job row.
            // A producer that read an obsolete generation returns without any job write.
            const rules = await transactionClient.$queryRaw<Array<{
                id: string;
                branch_id: string | null;
                jobs_stale: boolean;
                updated_at: Date | string;
            }>>(Prisma.sql`
                SELECT id, branch_id, jobs_stale, updated_at
                FROM "message_trigger_rule"
                WHERE id = ${job.ruleId}
                  AND ${branchPredicate}
                  AND deleted_at IS NULL
                FOR UPDATE
            `);
            const rule = rules[0];
            if (!rule || rule.branch_id !== job.branchId || rule.jobs_stale !== expectedJobsStale) {
                return null;
            }

            const updatedAt = rule.updated_at instanceof Date
                ? rule.updated_at
                : new Date(rule.updated_at);
            if (updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
                return null;
            }

            if (pendingOccurrence) {
                const protectedReceipt = await this.findProtectedReceiptPredecessor(transactionClient, job);
                if (protectedReceipt) return protectedReceipt;
                const old = pendingOccurrence;
                if (!transaction || preserveExisting || old.status !== "pending" || old.canceledByUser
                    || old.claimToken !== null || old.processingDeadlineAt !== null
                    || isManualMessageTriggerJob(old) || isManualMessageTriggerJob(job)
                    || isReservedAutomationJob(old) || old.payload.taskAutomationReference || job.payload.taskAutomationReference
                    || old.branchId !== job.branchId || old.ruleId !== job.ruleId || old.clientId !== job.clientId
                    || old.employeeScheduleId !== job.employeeScheduleId || old.recipientType !== job.recipientType
                    || old.templateKey !== job.templateKey || old.dedupeKey !== job.dedupeKey
                    || old.scheduledFor.getTime() !== job.scheduledFor.getTime()) return null;
                this.assertOrdinaryJob(job);
                // UPDATE, never INSERT/revive. Source/branch locks belong to the date reconciler;
                // this generation and exact reviewed-row CAS also fence claims and source drift.
                const rows = await transactionClient.$queryRaw<MessageTriggerJobRawRow[]>(Prisma.sql`
                    UPDATE "message_trigger_job" AS job
                    SET recipient_phone = ${job.recipientPhone}, payload = ${JSON.stringify(job.payload)}::jsonb,
                        updated_at = date_trunc('milliseconds', clock_timestamp())
                    WHERE job.id = ${old.id} AND job.branch_id = ${job.branchId}::uuid
                      AND job.rule_id = ${job.ruleId} AND job.client_id IS NOT DISTINCT FROM ${job.clientId}
                      AND job.employee_schedule_id IS NOT DISTINCT FROM ${job.employeeScheduleId}
                      AND job.recipient_type = ${job.recipientType} AND job.template_key = ${job.templateKey}
                      AND job.dedupe_key = ${job.dedupeKey} AND job.scheduled_for = ${job.scheduledFor}
                      AND NOT ${receiptRecoveryChildSql("job")}
                      AND job.status = 'pending' AND job.canceled_by_user = false
                      AND job.claim_token IS NULL AND job.processing_deadline_at IS NULL
                      AND job.updated_at = ${old.updatedAt} AND job.payload = ${JSON.stringify(old.payload)}::jsonb
                      AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`job.rule_id`, dedupeKey: Prisma.sql`job.dedupe_key`, payload: Prisma.sql`job.payload` })}
                    RETURNING job.*
                `);
                return rows[0] ? this.rawRowToDomain(rows[0]) : null;
            }
            const previous = await this.findPermissionDeniedPredecessor(transactionClient, job);
            return previous ? this.toDomain(previous) : this.upsertPendingWithClient(transactionClient, job, preserveExisting);
        };
        return transaction ? run(transaction) : this.prisma.$transaction(run);
    }

    private async upsertPendingWithClient(
        client: PrismaService | Prisma.TransactionClient,
        job: MessageTriggerJobEntity,
        preserveExisting = false,
    ): Promise<MessageTriggerJobEntity> {
        this.assertOrdinaryJob(job);
        const protectedReceipt = await this.findProtectedReceiptPredecessor(client, job);
        if (protectedReceipt) return protectedReceipt;
        const accepted = job.status === "pending" && await this.hasAcceptedOccurrence(job, client);
        const ordinaryConflict = ordinaryAutomationJobSql({ ruleId: Prisma.sql`"message_trigger_job"."rule_id"`,
            dedupeKey: Prisma.sql`"message_trigger_job"."dedupe_key"`, payload: Prisma.sql`"message_trigger_job"."payload"` });
        const terminalCancellation = senderApprovalCancellationSql(Prisma.sql`"message_trigger_job"."status"`, Prisma.sql`"message_trigger_job"."cancel_reason"`);
        const protectedConflict = Prisma.sql`NOT ${protectedReceiptOriginalSql('"message_trigger_job"')}
            AND NOT ${receiptRecoveryChildSql('"message_trigger_job"')}`;
        const conflictAction = accepted
            ? Prisma.sql`DO UPDATE SET status = 'canceled', canceled_at = EXCLUDED.canceled_at,
                cancel_reason = EXCLUDED.cancel_reason, next_attempt_at = NULL,
                updated_at = date_trunc('milliseconds', clock_timestamp())
              WHERE ${ordinaryConflict} AND ${protectedConflict} AND "message_trigger_job"."status" = 'pending'
                AND "message_trigger_job"."claim_token" IS NULL`
            : preserveExisting
            ? Prisma.sql`DO NOTHING`
            : Prisma.sql`DO UPDATE SET
                status = 'pending',
                scheduled_for = EXCLUDED.scheduled_for,
                sent_at = NULL,
                canceled_at = NULL,
                cancel_reason = NULL,
                recipient_type = EXCLUDED.recipient_type,
                recipient_phone = EXCLUDED.recipient_phone,
                template_key = EXCLUDED.template_key,
                payload = CASE
                    WHEN "message_trigger_job"."payload" ? 'taskAutomationReference'
                      AND NOT (EXCLUDED.payload ? 'taskAutomationReference')
                    THEN jsonb_set(
                        EXCLUDED.payload,
                        '{taskAutomationReference}',
                        "message_trigger_job"."payload"->'taskAutomationReference',
                        true
                    )
                    ELSE EXCLUDED.payload
                END,
                attempts = 0,
                next_attempt_at = NULL,
                claim_token = NULL,
                updated_at = date_trunc('milliseconds', clock_timestamp())
            WHERE ${ordinaryConflict} AND ${protectedConflict} AND "message_trigger_job"."status" IN ('pending', 'canceled')
              AND NOT ("message_trigger_job"."status" = 'canceled' AND "message_trigger_job"."canceled_by_user" = true)
              AND NOT ${terminalCancellation}
              AND NOT ("message_trigger_job"."rule_id" = ${SERVICE_RECORD_LINK_RULE_ID}
                AND "message_trigger_job"."status" = 'canceled'
                AND "message_trigger_job"."cancel_reason" IS NOT DISTINCT FROM ${SERVICE_RECORD_LINK_PRE_BOOKING_REASON})`;
        const rows = await client.$queryRaw<MessageTriggerJobRawRow[]>(Prisma.sql`
            INSERT INTO "message_trigger_job" (
                branch_id,
                rule_id,
                status,
                scheduled_for,
                sent_at,
                canceled_at,
                cancel_reason,
                client_id,
                employee_schedule_id,
                recipient_type,
                recipient_phone,
                template_key,
                dedupe_key,
                payload,
                attempts,
                next_attempt_at,
                claim_token,
                updated_at
            )
            VALUES (
                ${job.branchId}::uuid,
                ${job.ruleId},
                ${accepted ? Prisma.sql`'canceled'` : Prisma.sql`'pending'`},
                ${job.scheduledFor},
                NULL,
                ${accepted ? Prisma.sql`clock_timestamp()` : Prisma.sql`NULL`},
                ${accepted ? Prisma.sql`${OCCURRENCE_ALREADY_ACCEPTED}` : Prisma.sql`NULL`},
                ${job.clientId},
                ${job.employeeScheduleId},
                ${job.recipientType},
                ${job.recipientPhone},
                ${job.templateKey},
                ${job.dedupeKey},
                ${JSON.stringify(job.payload)}::jsonb,
                0,
                NULL,
                NULL,
                date_trunc('milliseconds', clock_timestamp())
            )
            ON CONFLICT ("dedupe_key") ${conflictAction}
            RETURNING *;
        `);

        const [row] = rows;
        if (row) {
            return this.rawRowToDomain(row);
        }

        const existing = await client.message_trigger_job.findUnique({
            where: { dedupeKey: job.dedupeKey, ...ordinaryAutomationJobWhere() },
        });
        if (!existing) {
            throw new Error(`Message trigger job upsert returned no row: ${job.dedupeKey}`);
        }

        return this.toDomain(existing);
    }

    async hasAcceptedOccurrence(job: MessageTriggerJobEntity, transaction?: Prisma.TransactionClient): Promise<boolean> {
        const tx = transaction ?? this.prisma;
        if (!tx.message_occurrence_claim) return false;
        return hasAcceptedJobOccurrence(tx, { ...job, payload: job.payload as unknown as Prisma.JsonValue });
    }

    async fenceOrdinaryReceiptPending(transaction: Prisma.TransactionClient, job: MessageTriggerJobEntity, now: Date): Promise<boolean> {
        const current = await transaction.message_trigger_job.findFirst({
            where: { id: job.id, branchId: job.branchId, clientId: job.clientId, status: "pending",
                originalJobId: null, canceledByUser: false, scheduledFor: { lte: now },
                OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
            select: { updatedAt: true, scheduledFor: true },
        });
        if (!current || current.scheduledFor.getTime() !== job.scheduledFor.getTime()) return false;
        const previous = await this.findProtectedReceiptPredecessor(transaction, job);
        if (!previous) return true;
        const canceled = await transaction.message_trigger_job.updateMany({
            where: { id: job.id, branchId: job.branchId, status: "pending", updatedAt: current.updatedAt, canceledByUser: false },
            data: { status: "canceled", canceledAt: now, cancelReason: RECEIPT_RECOVERY_REFUSED, nextAttemptAt: null },
        });
        if (canceled.count === 1) await failHeldReceiptDrafts(transaction, job.branchId!, job.id, RECEIPT_RECOVERY_REFUSED);
        return false;
    }

    private async findProtectedReceiptPredecessor(
        transaction: Prisma.TransactionClient, job: MessageTriggerJobEntity,
    ): Promise<MessageTriggerJobEntity | null> {
        if (!isAutomaticReceiptJob(job) || !job.branchId || job.clientId === null) return null;
        const [row] = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT predecessor.id
            FROM message_trigger_job AS predecessor
            JOIN message_trigger_rule AS previous_rule ON previous_rule.id = predecessor.rule_id
            JOIN message_trigger_rule AS next_rule ON next_rule.id = ${job.ruleId}
            WHERE predecessor.branch_id = ${job.branchId}::uuid AND predecessor.client_id = ${job.clientId}
              AND predecessor.employee_schedule_id IS NOT DISTINCT FROM ${job.employeeScheduleId}
              AND ${protectedReceiptOriginalSql("predecessor")}
              AND COALESCE(predecessor.payload->'receiptRecovery'->>'event', previous_rule.event_type) = next_rule.event_type
              AND COALESCE(predecessor.payload->'receiptRecovery'->>'slot',
                  CASE WHEN previous_rule.group_id IS NULL THEN 'rule:' || previous_rule.id ELSE 'group:' || previous_rule.group_id::text END)
                = CASE WHEN next_rule.group_id IS NULL THEN 'rule:' || next_rule.id ELSE 'group:' || next_rule.group_id::text END
            ORDER BY predecessor.canceled_at, predecessor.id
            LIMIT 1
            FOR UPDATE OF predecessor
        `);
        return row ? this.findByIdInBranch(job.branchId, row.id, transaction) : null;
    }

    private async findPermissionDeniedPredecessor(
        client: PrismaService | Prisma.TransactionClient, job: MessageTriggerJobEntity, checkRecordLinkOccurrence = true,
    ) {
        if (checkRecordLinkOccurrence && job.ruleId === SERVICE_RECORD_LINK_RULE_ID && job.employeeScheduleId !== null && !isManualMessageTriggerJob(job)) {
            return client.message_trigger_job.findFirst({
                where: { ...ordinaryAutomationJobWhere(), branchId: job.branchId, ruleId: job.ruleId, clientId: job.clientId,
                    employeeScheduleId: job.employeeScheduleId, recipientType: job.recipientType,
                    status: "canceled", cancelReason: { in: [MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON, SERVICE_RECORD_LINK_PRE_BOOKING_REASON] },
                    NOT: { dedupeKey: { contains: ":manual:" } } },
                orderBy: [{ canceledAt: "asc" }, { id: "asc" }],
            });
        }
        const original = clientMessageOriginalSlot(job);
        const employeeId = job.payload.employeeId;
        let alternateKeys: Prisma.message_trigger_jobWhereInput[];
        if (original) {
            alternateKeys = [
                { payload: { path: ["catchUp", "originalScheduledFor"], equals: original.time } },
                { dedupeKey: original.key, payload: { path: ["catchUp", "originalScheduledFor"], equals: Prisma.AnyNull } },
            ];
            // A committed task has one client occurrence per rule even when
            // retrying an immediate recipe computes a new original timestamp.
            const commitDigest = job.payload.taskAutomationReference?.commitDigest;
            if (typeof commitDigest === "string" && /^[a-f0-9]{64}$/.test(commitDigest)) {
                alternateKeys.push({ payload: { path: ["taskAutomationReference", "commitDigest"], equals: commitDigest } });
            }
        } else if (job.clientId !== null && job.employeeScheduleId !== null && typeof employeeId === "number"
            && job.dedupeKey === `${job.ruleId}:schedule:${job.employeeScheduleId}:employee:${employeeId}:${job.recipientType}`) {
            // Older date reconciliation could turn an assignment key into a client catch-up key.
            alternateKeys = [{ dedupeKey: { startsWith: `${job.ruleId}:client:${job.clientId}:${job.recipientType}:` },
                payload: { path: ["employeeId"], equals: employeeId } }];
        } else {
            return null;
        }

        // Generation-aware callers hold the rule lock. The same-key conflict
        // action handles ordinary replays independently of source metadata.
        return client.message_trigger_job.findFirst({
            where: {
                ...ordinaryAutomationJobWhere(), branchId: job.branchId, ruleId: job.ruleId, clientId: job.clientId,
                employeeScheduleId: job.employeeScheduleId, recipientType: job.recipientType,
                status: "canceled", cancelReason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON,
                dedupeKey: { not: job.dedupeKey },
                OR: alternateKeys,
            },
            orderBy: { id: "asc" },
        });
    }

    async claimProviderRejectedForRetry(
        branchId: string,
        sourceJobId: string,
        expectedTargetVersion: string,
        expectedSnapshotHash: string,
        expectedSource: MessageTriggerJobEntity,
        retryJob: MessageTriggerJobEntity,
    ): Promise<ClaimProviderRejectedForRetryResult> {
        if (isReservedAutomationJob(expectedSource) || isReservedAutomationJob(retryJob)) return { kind: "not_claimable" };
        // The target version is computed by the capability from the canonical
        // provider snapshot. The row lock below is the linearization point at
        // which that approved source is compared and the retry is claimed.
        if (!expectedTargetVersion || jobTargetVersion(expectedSource, expectedSnapshotHash) !== expectedTargetVersion) {
            return { kind: "not_claimable" };
        }
        try {
            return await this.prisma.$transaction(async (transaction): Promise<ClaimProviderRejectedForRetryResult> => {
                // Never wait on another transaction's lock for longer than this: a
                // branch that is normalising a large rule holds the rule row for
                // seconds, and waiting past the interactive transaction's own
                // timeout ends in a bare P2028 that leaves the caller unable to
                // tell whether the retry was created. Past this the request is
                // answered as a definite "nothing written, try again". The error is
                // not caught in here: it must abort the transaction.
                await transaction.$executeRaw(Prisma.sql`SET LOCAL lock_timeout = '1s'`);
                // Rule row first, then the source job row, then the retry INSERT (whose
                // foreign key takes a KEY SHARE lock on its rule row): the same order as
                // the dispatcher claim, the manual send fence and the automatic
                // promotion. Taking the job row first and the rule only at INSERT time
                // inverts it against a transaction that holds the rule row and waits on
                // this failed row (PostgreSQL aborts one side with 40P01). The source's
                // rule is re-verified against the locked row below (`sameRetrySource`);
                // the retry job's rule, if it differs, is locked too, in id order.
                const ruleIds = [...new Set([expectedSource.ruleId, retryJob.ruleId])].sort();
                const rules = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                    SELECT id
                    FROM "message_trigger_rule"
                    WHERE id IN (${Prisma.join(ruleIds)})
                      AND deleted_at IS NULL
                    ORDER BY id
                    FOR UPDATE
                `);
                if (rules.length !== ruleIds.length) return { kind: "not_claimable" };
                const rows = await transaction.$queryRaw<MessageTriggerJobRawRow[]>(Prisma.sql`
                    SELECT *
                    FROM "message_trigger_job"
                    WHERE "id" = ${sourceJobId}
                      AND "branch_id" = ${branchId}::uuid
                      AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`, payload: Prisma.sql`payload` })}
                    FOR UPDATE
                `);
                const row = rows[0];
                if (!row) return { kind: "not_claimable" };

                const current = this.rawRowToDomain(row);
                const retrySafety = current.payload.templateVariables?.["retrySafety"];
                if (
                    current.status !== "failed"
                    || retrySafety !== "provider-rejected"
                    || !sameRetrySource(current, expectedSource)
                    || jobTargetVersion(current, expectedSnapshotHash) !== expectedTargetVersion
                ) {
                    return { kind: "not_claimable" };
                }

                const existing = await transaction.message_trigger_job.findUnique({
                    where: { dedupeKey: retryJob.dedupeKey, ...ordinaryAutomationJobWhere() },
                });
                if (existing) return { kind: "claimed", job: this.toDomain(existing) };

                const created = await transaction.message_trigger_job.create({
                    data: this.toCreate(retryJob),
                });
                return { kind: "claimed", job: this.toDomain(created) };
            }, { timeout: 10_000 });
        } catch (error) {
            // Only 55P03 is proof that nothing was written. A P2028 (interactive
            // transaction timeout) is not: it is rethrown and stays uncertain.
            if (isLockNotAvailable(error)) return { kind: "lock_timeout" };
            throw error;
        }
    }

    async rescheduleDebugPending(id: string, branchId: string, scheduledFor: Date): Promise<boolean> {
        // Conditional on `pending` so it cannot race a claim (a claimed row is
        // `processing`), and on the CURRENT `scheduled_for` being more than one
        // minute away by the database clock. The dispatcher's claim fences only
        // on status, not on `scheduled_for`: it selects due jobs, and if we moved
        // a selected job before its claim ran, the claim would still succeed and
        // preparation would then see the schedule mismatch as `lost`, leaving the
        // job `processing`. The one-minute lead keeps this endpoint out of the
        // dispatcher's way in practice, but it is not a fence: a row lock held
        // past the lead, or a dispatcher clock more than a minute ahead, can
        // still let a selected job be moved before its claim. That job then sits
        // `processing` until the stale-processing reclaim (10 minutes) defers it
        // back to `pending`, and its next claim runs the safeguard again — a late
        // send, never a wrong one. Accepted for this owner-only debug tool
        // (2026-10-19) instead of changing the claim every send goes through.
        // Sealed agent-automation jobs and manual jobs are never moved: a sealed
        // job's `scheduled_for` is part of its authority digest, so moving one
        // makes dispatch cancel it (`automation-authority-unavailable`), and a
        // manual job was scheduled by a person, not by an automation rule.
        // `updateMany` cannot express `clock_timestamp()`, hence raw SQL. Keep
        // the one-minute lead in step with RESCHEDULE_MIN_LEAD_MS in the service.
        //
        // `next_attempt_at` is cleared: due selection treats `null` as "no retry
        // delay" and otherwise requires `next_attempt_at <= now`, so a stale retry
        // delay would keep the moved job from being picked up at the new time.
        const moved = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            UPDATE "message_trigger_job"
            SET scheduled_for = ${scheduledFor}::timestamptz,
                next_attempt_at = NULL,
                updated_at = date_trunc('milliseconds', clock_timestamp())
            WHERE id = ${id}
              AND branch_id = ${branchId}::uuid
              AND status = 'pending'
              AND scheduled_for > clock_timestamp() + interval '1 minute'
              AND NOT ${receiptRecoveryChildSql()}
              AND ${ordinaryAutomationJobSql({ ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`, payload: Prisma.sql`payload` })}
              AND NOT (payload ? ${AGENT_AUTOMATION_JOB_SEAL_PAYLOAD_KEY})
              AND NOT ${manualMessageTriggerJobPredicate({
                  templateKey: Prisma.sql`template_key`, ruleId: Prisma.sql`rule_id`, dedupeKey: Prisma.sql`dedupe_key`,
              })}
            RETURNING id
        `);
        return moved.length === 1;
    }

    private toCreate(job: MessageTriggerJobEntity) {
        return {
            branchId: job.branchId,
            ruleId: job.ruleId,
            status: job.status,
            scheduledFor: job.scheduledFor,
            sentAt: job.sentAt,
            canceledAt: job.canceledAt,
            cancelReason: job.cancelReason,
            clientId: job.clientId,
            employeeScheduleId: job.employeeScheduleId,
            recipientType: job.recipientType,
            recipientPhone: job.recipientPhone,
            templateKey: job.templateKey,
            dedupeKey: job.dedupeKey,
            payload: job.payload as unknown as Prisma.InputJsonValue,
            attempts: job.attempts,
            nextAttemptAt: job.nextAttemptAt,
            claimToken: job.claimToken,
            processingDeadlineAt: job.processingDeadlineAt,
        };
    }

    private toUpdate(job: MessageTriggerJobEntity) {
        return {
            status: job.status,
            scheduledFor: job.scheduledFor,
            sentAt: job.sentAt,
            canceledAt: job.canceledAt,
            cancelReason: job.cancelReason,
            recipientType: job.recipientType,
            recipientPhone: job.recipientPhone,
            templateKey: job.templateKey,
            payload: job.payload as unknown as Prisma.InputJsonValue,
            attempts: job.attempts,
            nextAttemptAt: job.nextAttemptAt,
            claimToken: job.claimToken,
            processingDeadlineAt: job.processingDeadlineAt,
        };
    }

    private toDomain(row: MessageTriggerJobPrismaRow): MessageTriggerJobEntity {
        this.assertOrdinaryJob(row);
        return MessageTriggerJobEntity.reconstitute(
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
            ((row.payload as unknown as MessageTriggerJobPayload) ?? {
                memberId: "",
                recipientName: "",
                recipientPhone: "",
                templateVariables: {},
            }),
            row.createdAt,
            row.updatedAt,
            row.attempts,
            row.nextAttemptAt,
            row.claimToken,
            row.processingDeadlineAt ?? null,
            row.standaloneRequestId ?? null,
        );
    }

    private rawRowToDomain(row: MessageTriggerJobRawRow): MessageTriggerJobEntity {
        this.assertOrdinaryJob({ ruleId: row.rule_id, dedupeKey: row.dedupe_key, payload: this.toPayload(row.payload) });
        return MessageTriggerJobEntity.reconstitute(
            row.id,
            row.branch_id,
            row.rule_id,
            row.status as MessageTriggerJobStatus,
            this.toDate(row.scheduled_for),
            this.toNullableDate(row.sent_at),
            this.toNullableDate(row.canceled_at),
            row.cancel_reason,
            row.client_id,
            row.employee_schedule_id,
            row.recipient_type as MessageTriggerRecipientType,
            row.recipient_phone,
            row.template_key as MessageTriggerTemplateKey,
            row.dedupe_key,
            this.toPayload(row.payload),
            this.toDate(row.created_at),
            this.toDate(row.updated_at),
            row.attempts,
            this.toNullableDate(row.next_attempt_at),
            row.claim_token,
            this.toNullableDate(row.processing_deadline_at),
            row.standalone_request_id ?? null,
        );
    }

    private toDate(value: Date | string): Date {
        return value instanceof Date ? value : new Date(value);
    }

    private assertOrdinaryJob(job: { ruleId?: string; dedupeKey?: string; payload?: unknown }): void {
        if (isReservedAutomationJob(job)) throw new Error("Internal automation records are not delivery jobs");
    }

    private toNullableDate(value: Date | string | null): Date | null {
        return value ? this.toDate(value) : null;
    }

    private toPayload(value: Prisma.JsonValue | string): MessageTriggerJobPayload {
        if (typeof value === "string") {
            return JSON.parse(value) as MessageTriggerJobPayload;
        }

        return (value as unknown as MessageTriggerJobPayload) ?? {
            memberId: "",
            recipientName: "",
            recipientPhone: "",
            templateVariables: {},
        };
    }
}
