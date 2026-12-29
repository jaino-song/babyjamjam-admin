import type { InitialNoProviderDocumentProjection } from "domain/constants/service-record-initial-no-provider-document";
import {
    EformsignDocumentJobEntity,
    EformsignDocumentJobPayload,
    EformsignDocumentJobSource,
    EformsignDocumentJobStatus,
    EformsignDocumentJobType,
} from "domain/entities/eformsign-document-job.entity";
import type { Prisma } from "@prisma/client";
import type {
    ServiceRecordDispatchAuthorizationResult,
    ServiceRecordRevisionDispatchContext,
} from "@babyjamjam/shared/types/service-record";

export interface EnqueueEformsignDocumentJobInput {
    branchId: string;
    clientId?: number | null;
    documentId?: string | null;
    jobType: EformsignDocumentJobType;
    source: EformsignDocumentJobSource;
    requestKey: string;
    activeKey: string;
    payload: EformsignDocumentJobPayload;
    payloadFingerprint: string;
    createdByUserId?: string | null;
    /** Validated explicit date from a new creation request. Retries omit it. */
    copaymentReceivedDate?: Date;
}

export interface InitialDocumentRegenerationProjection {
    stateId: string;
    revisionId: string;
    generation: string;
    clientId: number;
    ready: boolean;
    reasonCode: string | null;
}

/** Branch-scoped failure history; ordinals are decimal strings because they are bigint. */
export interface EformsignDocumentJobFailureHistory {
    head: string;
    /** Latest recorded ordinal for each id in `unresolvedJobIds` that has one. */
    liveJobOrdinals: Record<string, string>;
}

export interface EformsignDocumentJobSummary {
    initialRegenerations?: InitialDocumentRegenerationProjection[];
    noProviderDocumentConfirmable?: InitialNoProviderDocumentProjection[];
    activeCount: number;
    /** 종류와 기간에 관계없이 모든 `requires_attention` 작업 수. */
    requiresAttentionCount: number;
    /** `completed_at`이 최근 7일 이내인 계약 `failed` 작업 수. `superseded`도 포함하고 `cancelled`는 제외한다. */
    failedCount: number;
    /**
     * `completed_at`이 최근 7일 이내인 계약 `failed` 작업(`superseded`·`cancelled` 제외)과
     * 기간 제한 없는 모든 계약 `requires_attention` 작업 수.
     */
    unresolvedCount: number;
    /** Ids behind `unresolvedCount`, newest `completed_at` first, at most 50. */
    unresolvedJobIds: string[];
    failureHistory?: EformsignDocumentJobFailureHistory;
}

export interface ManualRecoveryInput {
    jobId: string;
    branchId: string;
    userId: string;
    now: Date;
}

export type RetryDocumentJobResult =
    | { kind: "retried"; jobId: string; status: EformsignDocumentJobStatus }
    | { kind: "not_found" }
    | { kind: "not_retryable" };

export type CancelDocumentJobResult =
    | { kind: "cancelled" | "already_cancelled" | "not_found" }
    | { kind: "not_cancellable"; reason: string };

export type ClaimRecoveryResult =
    | { kind: "claimed"; job: EformsignDocumentJobEntity }
    | { kind: "not_found" }
    | { kind: "claimed_by_other"; expiresAt: Date }
    | { kind: "invalid_state"; status: EformsignDocumentJobStatus };

export type ResolveManuallyResult =
    | { kind: "resolved"; job: EformsignDocumentJobEntity }
    | { kind: "already_resolved"; job: EformsignDocumentJobEntity }
    | { kind: "not_found" }
    | { kind: "claimed_by_other"; expiresAt: Date }
    | { kind: "invalid_state"; status: EformsignDocumentJobStatus };

export interface EformsignDocumentJobList {
    initialRegenerations?: InitialDocumentRegenerationProjection[];
    noProviderDocumentConfirmable?: InitialNoProviderDocumentProjection[];
    active: EformsignDocumentJobEntity[];
    requiresAttention: EformsignDocumentJobEntity[];
    recent: EformsignDocumentJobEntity[];
}

/**
 * Claim a live worker lease for the irreversible provider boundary while the
 * caller's transaction still owns the common service-record lock set.
 * `expectedContext` is omitted only for legacy create/finalize jobs that do
 * not carry a service-record revision intent; those jobs still require the
 * matching live lease and processing status.
 */
export interface AuthorizeEformsignDocumentJobForDispatchInput {
    jobId: string;
    leaseToken: string;
    expectedContext?: ServiceRecordRevisionDispatchContext | null;
}

export type RequeueInitialFinalizationJobResult =
    | { kind: "requeued"; job: EformsignDocumentJobEntity }
    | { kind: "not_found" }
    | { kind: "not_requeueable"; reason: string };

export type DiagnoseInitialFinalizationJobResult =
    | { kind: "not_found" }
    | {
        kind: "diagnosed";
        jobId: string;
        verifier: boolean;
        reason?: string;
        jobEligible: boolean;
        jobReason?: string;
        stateStatus: string | null;
        progressStep: string | null;
        /** In-process shape checks only; never log or print the payload. */
        payload: unknown;
    };

export interface IEformsignDocumentJobRepository {
    retry(input: ManualRecoveryInput): Promise<RetryDocumentJobResult>;
    cancel(input: ManualRecoveryInput): Promise<CancelDocumentJobResult>;
    /** Read-only diagnosis without write-set or row locks. */
    diagnoseInitialFinalizationJob(input: { jobId: string; branchId: string }): Promise<DiagnoseInitialFinalizationJobResult>;
    requeueInitialFinalizationJob(input: { jobId: string; branchId: string }): Promise<RequeueInitialFinalizationJobResult>;
    enqueue(input: EnqueueEformsignDocumentJobInput): Promise<{ job: EformsignDocumentJobEntity; existing: boolean }>;
    /** Read one immutable request-key row inside an already-owned transaction. */
    findByRequestKeyInTransaction(
        tx: Prisma.TransactionClient,
        requestKey: string,
    ): Promise<EformsignDocumentJobEntity | null>;
    /** Insert or replay a job using the caller's active transaction. */
    enqueueInTransaction(
        tx: Prisma.TransactionClient,
        input: EnqueueEformsignDocumentJobInput,
    ): Promise<{ job: EformsignDocumentJobEntity; existing: boolean }>;
    /**
     * Authorize a claimed provider job through the repository-owned
     * transaction. The repository discovers the durable job owner, acquires
     * the service-record lock set, rereads authoritative source rows, and
     * commits the irreversible marker through the caller-Tx seam.
     */
    authorizeForDispatch(
        input: AuthorizeEformsignDocumentJobForDispatchInput,
    ): Promise<ServiceRecordDispatchAuthorizationResult>;
    authorizeForDispatchInTransaction(
        tx: Prisma.TransactionClient,
        input: AuthorizeEformsignDocumentJobForDispatchInput,
    ): Promise<ServiceRecordDispatchAuthorizationResult>;
    claimDue(limit?: number): Promise<EformsignDocumentJobEntity[]>;
    updateProgress(id: string, leaseToken: string, progressStep: string, heartbeatAt?: Date, progressDetail?: string): Promise<EformsignDocumentJobEntity | null>;
    scheduleRetry(id: string, leaseToken: string, nextAttemptAt: Date, errorCode: string): Promise<EformsignDocumentJobEntity | null>;
    markReconciling(id: string, leaseToken: string, progressStep?: string): Promise<EformsignDocumentJobEntity | null>;
    markCompleted(id: string, leaseToken: string, documentId?: string): Promise<EformsignDocumentJobEntity | null>;
    markFailed(id: string, leaseToken: string, errorCode: string): Promise<EformsignDocumentJobEntity | null>;
    /**
     * Ends a claimed nightly job that has nothing left to send: it is left out of lists and
     * alerts like a cancelled job, counts no attempt and frees its active key.
     */
    markNoLongerDue(id: string, leaseToken: string): Promise<EformsignDocumentJobEntity | null>;
    markRequiresAttention(id: string, leaseToken: string, errorCode: string): Promise<EformsignDocumentJobEntity | null>;
    recoverStale(cutoff: Date): Promise<EformsignDocumentJobEntity[]>;
    getSummary(branchId: string): Promise<EformsignDocumentJobSummary>;
    listForBranch(branchId: string, terminalSince: Date, terminalLimit?: number): Promise<EformsignDocumentJobList>;
    deleteExpiredTerminal(cutoff: Date): Promise<number>;
    /**
     * Atomically take (or renew) the 10-minute manual-recovery claim on a staff
     * contract job that ended `failed` or `requires_attention`. The payload on the
     * returned job may be null; the caller decides what that means.
     */
    claimRecovery(input: ManualRecoveryInput): Promise<ClaimRecoveryResult>;
    /** Mark a stuck staff contract job as handled by hand. Idempotent. */
    resolveManually(input: ManualRecoveryInput): Promise<ResolveManuallyResult>;
    /** Null the payload of contract `requires_attention` jobs older than 7 days; the active key is kept. */
    purgeExpiredAttentionPayloads(now: Date): Promise<number>;
    /** Contract jobs that ended `failed` or `requires_attention` since `since`, oldest first. */
    listRecentStaffFailures(since: Date): Promise<EformsignDocumentJobEntity[]>;
}

export const EFORMSIGN_DOCUMENT_JOB_REPOSITORY = "EFORMSIGN_DOCUMENT_JOB_REPOSITORY";
