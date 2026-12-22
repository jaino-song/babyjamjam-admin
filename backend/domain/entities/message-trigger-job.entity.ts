import type { StandaloneReceiptRequest } from "./standalone-receipt-request";
import {
    MessageTriggerRecipientType,
    type MessageTriggerJobTemplateKey,
} from "domain/constants/message-trigger-catalog";
import {
    TRIGGER_JOB_MAX_ATTEMPTS,
    TRIGGER_JOB_RETRY_DELAY_MS,
} from "domain/constants/message-automation-policy";
import type { MessageQuietHold } from "domain/message-policy-evaluator";
import type { AgentAutomationJobSeal, AgentAutomationTaskCommitReference } from "./agent-automation-consent";
import type { ServiceRecordRevisionDispatchContext } from "@babyjamjam/shared/types/service-record";

export type MessageTriggerJobStatus =
    | "pending"
    | "processing"
    | "dispatching"
    | "sent"
    | "failed"
    | "needs_setup"
    | "canceled";

export interface MessageTriggerCatchUpMetadata {
    batchId: string;
    sequence: number;
    intervalMinutes: number;
    originalScheduledFor: string;
    predecessorDedupeKey: string | null;
}

export interface CaregiverSourceSnapshot {
    version: 1;
    groupId: string;
    groupVersion: number;
    ruleId: string;
    eventType: "SERVICE_START" | "SERVICE_END";
    schedule: { id: number; incarnationId: string; startDate: string; endDate: string; replaced: false; terminatedAt: null };
    employee: { id: number; branchId: string; name: string; phone: string; deletedAt: null; smsAutomationEnabled: true };
    client: { id: number; branchId: string; name: string; createdAt: string; deletedAt: null; serviceStatus: string | null;
        startDate: string | null; endDate: string | null; bookingConfirmedAt: string | null };
    branchName: string;
    variables: Record<string, string>;
}

export interface RecordLinkGroupSnapshot {
    version: 1;
    sourceHash: string;
    members: Array<{ caseId: string; tokenId: string }>;
    previewHash?: string;
    /** IDs of staff presses this job serves, including IDs carried over from jobs it replaced. */
    requestIds?: string[];
}

export interface MessageTriggerJobPayload {
    recordLinkGroup?: RecordLinkGroupSnapshot;
    residualOfManualJobId?: string;
    existingMessageLogId?: number;
    origin?: "ADMIN_DIRECT";
    caregiverSourceSnapshot?: CaregiverSourceSnapshot;
    /** Private server-derived authority. Presence is not proof without terminal-record validation. */
    agentAutomationSeal?: AgentAutomationJobSeal;
    /** Digest-only task commit/coverage lookup; never contains customer or message data. */
    taskAutomationReference?: AgentAutomationTaskCommitReference;
    clientId?: number | null;
    clientName?: string | null;
    employeeId?: number | null;
    scheduleId?: number;
    scheduleIncarnationId?: string;
    employeeName?: string | null;
    /**
     * Hash of the schedule and assignment source used to build an employee
     * assignment job. It is intentionally opaque so address data is not
     * duplicated into the dispatch payload.
     */
    employeeScheduleFingerprint?: string;
    memberId: string;
    recipientName: string;
    recipientPhone: string;
    templateVariables: Record<string, string>;
    buttonUrl?: string | null;
    messageBody?: string | null;
    catchUp?: MessageTriggerCatchUpMetadata;
    serviceRecordCompletion?: true;
    /** The staff user who triggered a manual send, when applicable. Absent for automatic jobs. */
    sentByUserId?: string | null;
    /**
     * The exact contract document (numeric `eformsign_doc.id`) a manual send resolved at
     * enqueue time. `ReceiptLinkDeliveryEnricher` forwards this to
     * `ReceiptLinkIssueService.issue()` so the receipt renders that document even if
     * `client.eDocId` has since moved on (e.g. after a contract re-issue). Absent for automatic
     * jobs, which keep deriving the document from the client at delivery time.
     */
    receiptEformsignDocId?: number | null;
    standaloneReceipt?: StandaloneReceiptRequest;
    /**
     * Immutable service-record revision context captured when this message was
     * scheduled. The dispatcher revalidates it under the service-record write
     * lock before crossing the SMS provider boundary.
     */
    serviceRecordRevisionContext?: ServiceRecordRevisionDispatchContext;
}

export class MessageTriggerJobEntity {
    /** Validated repository projection; never source payload or public input. */
    quietHold?: MessageQuietHold;

    constructor(
        public readonly id: string,
        public branchId: string | null,
        public ruleId: string,
        public status: MessageTriggerJobStatus,
        public scheduledFor: Date,
        public sentAt: Date | null,
        public canceledAt: Date | null,
        public cancelReason: string | null,
        public clientId: number | null,
        public employeeScheduleId: number | null,
        public recipientType: MessageTriggerRecipientType,
        public recipientPhone: string | null,
        public templateKey: MessageTriggerJobTemplateKey,
        public dedupeKey: string,
        public payload: MessageTriggerJobPayload,
        public attempts: number,
        public nextAttemptAt: Date | null,
        public createdAt: Date,
        public updatedAt: Date,
        /** Immutable token for the currently claimed processing attempt. */
        public claimToken: string | null = null,
        /** Policy snapshot stored with a processing claim; legacy rows may be null. */
        public processingDeadlineAt: Date | null = null,
        public readonly standaloneRequestId: string | null = null,
    ) {}

    static create(params: {
        branchId?: string;
        ruleId: string;
        scheduledFor: Date;
        clientId?: number | null;
        employeeScheduleId?: number | null;
        recipientType: MessageTriggerRecipientType;
        recipientPhone?: string | null;
        templateKey: MessageTriggerJobTemplateKey;
        dedupeKey: string;
        payload: MessageTriggerJobPayload;
    }): MessageTriggerJobEntity {
        const now = new Date();
        return new MessageTriggerJobEntity(
            "",
            params.branchId ?? null,
            params.ruleId,
            "pending",
            params.scheduledFor,
            null,
            null,
            null,
            params.clientId ?? null,
            params.employeeScheduleId ?? null,
            params.recipientType,
            params.recipientPhone ?? null,
            params.templateKey,
            params.dedupeKey,
            params.payload,
            0,
            null,
            now,
            now,
            null,
        );
    }

    static reconstitute(
        id: string,
        branchId: string | null,
        ruleId: string,
        status: MessageTriggerJobStatus,
        scheduledFor: Date,
        sentAt: Date | null,
        canceledAt: Date | null,
        cancelReason: string | null,
        clientId: number | null,
        employeeScheduleId: number | null,
        recipientType: MessageTriggerRecipientType,
        recipientPhone: string | null,
        templateKey: MessageTriggerJobTemplateKey,
        dedupeKey: string,
        payload: MessageTriggerJobPayload,
        createdAt: Date,
        updatedAt: Date,
        attempts = 0,
        nextAttemptAt: Date | null = null,
        claimToken: string | null = null,
        processingDeadlineAt: Date | null = null,
        standaloneRequestId: string | null = null,
    ): MessageTriggerJobEntity {
        return new MessageTriggerJobEntity(
            id,
            branchId,
            ruleId,
            status,
            scheduledFor,
            sentAt,
            canceledAt,
            cancelReason,
            clientId,
            employeeScheduleId,
            recipientType,
            recipientPhone,
            templateKey,
            dedupeKey,
            payload,
            attempts,
            nextAttemptAt,
            createdAt,
            updatedAt,
            claimToken,
            processingDeadlineAt,
            standaloneRequestId,
        );
    }

    markProcessing(claimToken?: string | null, processingDeadlineAt?: Date): void {
        if (this.isTerminal()) return;
        this.status = "processing";
        if (processingDeadlineAt !== undefined) this.processingDeadlineAt = processingDeadlineAt;
        if (claimToken !== undefined) {
            this.claimToken = claimToken;
        }
        this.updatedAt = new Date();
    }

    /**
     * The dispatching state is an irreversible authorization boundary. Once a
     * claim reaches it, the provider path may open its own database connection
     * without holding the claim row lock; terminal completion remains fenced
     * by the immutable claim token.
     */
    markDispatchAuthorized(): void {
        if (this.isTerminal()) return;
        this.status = "dispatching";
        this.updatedAt = new Date();
    }

    defer(kind: "transient", reason: string, retryDelayMs = TRIGGER_JOB_RETRY_DELAY_MS): void {
        if (this.isTerminal()) return;
        const now = new Date();

        this.attempts += 1;
        if (this.attempts >= TRIGGER_JOB_MAX_ATTEMPTS) {
            this.markFailed(reason);
            return;
        }

        this.status = "pending";
        this.nextAttemptAt = new Date(now.getTime() + retryDelayMs);
        this.updatedAt = now;
    }

    markSent(): void {
        if (this.isTerminal()) return;
        this.status = "sent";
        // A manual resend keeps its setup reason on the in-flight row as the
        // durable resend mark; a sent job reports none.
        this.cancelReason = null;
        this.sentAt = new Date();
        this.nextAttemptAt = null;
        this.updatedAt = new Date();
    }

    markFailed(reason?: string): void {
        if (this.isTerminal()) return;
        this.status = "failed";
        this.cancelReason = reason ?? null;
        this.updatedAt = new Date();
    }

    cancel(reason: string): void {
        if (this.isTerminal()) return;
        this.status = "canceled";
        this.cancelReason = reason;
        this.canceledAt = new Date();
        this.updatedAt = new Date();
    }

    markNeedsSetup(reason: string): void {
        if (this.isTerminal()) return;
        this.status = "needs_setup";
        this.cancelReason = reason;
        this.nextAttemptAt = null;
        // Retain the claim token: repository.update() uses it as the write fence.
        this.updatedAt = new Date();
    }

    private isTerminal(): boolean {
        return this.status === "sent" || this.status === "canceled";
    }

    /**
     * A new entity with the same identity/lifecycle fields but a shallow-merged
     * payload. Used to build a throwaway rendering/comparison view of a job
     * (e.g. substituting a fixed preview value for an enricher-owned field)
     * without mutating the original instance or its payload.
     */
    withPayloadOverride(overrides: Partial<MessageTriggerJobPayload>): MessageTriggerJobEntity {
        return MessageTriggerJobEntity.reconstitute(
            this.id, this.branchId, this.ruleId, this.status, this.scheduledFor, this.sentAt, this.canceledAt,
            this.cancelReason, this.clientId, this.employeeScheduleId, this.recipientType, this.recipientPhone,
            this.templateKey, this.dedupeKey, { ...this.payload, ...overrides }, this.createdAt, this.updatedAt,
            this.attempts, this.nextAttemptAt, this.claimToken, this.processingDeadlineAt, this.standaloneRequestId,
        );
    }
}
