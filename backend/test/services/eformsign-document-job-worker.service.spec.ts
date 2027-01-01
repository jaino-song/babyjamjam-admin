import { ConflictException, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { ContractSupersedeService } from "application/services/contract-supersede.service";
import {
    EformsignDocumentJobWorkerService,
    type ServiceRecordRevisionOperationCoordinatorPort,
} from "application/services/eformsign-document-job-worker.service";
import { classifyRecovery, EformsignDocumentJobEntity } from "domain/entities/eformsign-document-job.entity";
import { toJobErrorCode } from "domain/value-objects/eformsign-job-error-code";
import * as sentryReporting from "infrastructure/observability/service-record-sentry";
import { createSchedulerLeaseMock } from "../utils/mocks/scheduler-lease.mock";

const mockSentryScope = {
    setLevel: jest.fn(), setTag: jest.fn(), setContext: jest.fn(), setFingerprint: jest.fn(),
};
const mockSentryCapture = jest.fn((error: unknown) => {
    void error;
    return "event-id";
});
jest.mock("@sentry/nestjs", () => ({
    withScope: (callback: (scope: typeof mockSentryScope) => unknown) => callback(mockSentryScope),
    captureException: (error: unknown) => mockSentryCapture(error),
}));

const branchId = "00000000-0000-0000-0000-000000000010";
const workerPrincipal = { branchId, source: "worker" as const };

function job(overrides: Partial<EformsignDocumentJobEntity> = {}): EformsignDocumentJobEntity {
    return new EformsignDocumentJobEntity({
        id: "00000000-0000-0000-0000-000000000001",
        branchId,
        clientId: 7,
        documentId: null,
        jobType: "create_document",
        source: "staff",
        status: "processing",
        requestKey: "request-1",
        activeKey: "create:branch:7",
        payload: {
            clientId: 7,
            contractData: contractData(),
        },
        payloadFingerprint: "a".repeat(64),
        progressDetail: null, progressStep: null,
        attempts: 1,
        nextAttemptAt: new Date(),
        heartbeatAt: new Date(),
        leaseToken: "00000000-0000-0000-0000-000000000099",
        autoFinalizeOutcomeRecordedAt: null,
        autoFinalizeOutcomeAttempts: null,
        startedAt: new Date(),
        completedAt: null,
        lastErrorCode: null,
        createdByUserId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
    });
}

function contractData() {
    return {
        customerName: "고객",
        customerContact: "010-0000-0000",
        customerDOB: "1990-01-01",
        customerAddress: "주소",
        caretaker1Name: "담당자",
        caretaker1Contact: "010-1111-1111",
        type: "A",
        days: "5",
        area: "서울",
        contractDuration: "5",
        startYear: "2026",
        startMonth: "08",
        startDay: "13",
        startDate: "2026-08-13",
        endYear: "2026",
        endMonth: "08",
        endDay: "17",
        endDate: "2026-08-17",
        paymentYear: "2026",
        paymentMonth: "08",
        paymentDay: "13",
        fullPrice: "100",
        grant: "50",
        actualPrice: "50",
    };
}

function revisionOperationPayload(overrides: {
    context?: Record<string, unknown>;
    operations?: Record<string, unknown>;
} = {}) {
    return {
        kind: "service_record_revision_operations",
        context: {
            branchId,
            clientId: 7,
            serviceRecordCaseId: "00000000-0000-0000-0000-000000000020",
            revisionId: "00000000-0000-0000-0000-000000000021",
            revisionNumber: 1,
            businessFingerprint: "a".repeat(64),
            plannedSessionCount: null,
            plannedSessionDates: [],
            documentSyncStatus: "waiting_for_completion",
            lifecycleStatus: "IN_PROGRESS",
            formVersion: 1,
            ...overrides.context,
        },
        operations: {
            contract: {
                documentStateId: "00000000-0000-0000-0000-000000000022",
                generation: "00000000-0000-0000-0000-000000000023",
            },
            receipt: {
                documentStateId: "00000000-0000-0000-0000-000000000024",
                expectedGeneration: "00000000-0000-0000-0000-000000000025",
            },
            ...overrides.operations,
        },
    };
}

function buildWorker(overrides: {
    repository?: Record<string, jest.Mock>;
    dispatch?: Record<string, jest.Mock>;
    finalize?: Record<string, jest.Mock>;
    reconciliation?: Record<string, jest.Mock>;
    schedulerLease?: ReturnType<typeof createSchedulerLeaseMock>;
    revisionGenerator?: { executeRevision: jest.Mock };
    revisionOperationCoordinator?: ServiceRecordRevisionOperationCoordinatorPort;
    contractSupersede?: Record<string, jest.Mock> | ContractSupersedeService;
    notification?: Record<string, jest.Mock>;
    client?: Record<string, jest.Mock>;
    contractRecovery?: { recoverBeforeCreation: jest.Mock };
    contractReviewEdit?: { syncEndDate: jest.Mock };
} = {}) {
    const repository = {
        recoverStale: jest.fn().mockResolvedValue([]),
        claimDue: jest.fn().mockResolvedValue([]),
        authorizeForDispatch: jest.fn().mockResolvedValue({ kind: "allow" }),
        updateProgress: jest.fn().mockImplementation(async () => job()),
        scheduleRetry: jest.fn().mockResolvedValue(null),
        markReconciling: jest.fn().mockResolvedValue(null),
        markCompleted: jest.fn().mockResolvedValue(null),
        markFailed: jest.fn().mockResolvedValue(null),
        markNoLongerDue: jest.fn().mockResolvedValue(null),
        markRequiresAttention: jest.fn().mockResolvedValue(null),
        deleteExpiredTerminal: jest.fn().mockResolvedValue(0),
        purgeExpiredAttentionPayloads: jest.fn().mockResolvedValue(0),
        listRecentStaffFailures: jest.fn().mockResolvedValue([]),
        ...overrides.repository,
    };
    const dispatch = {
        execute: jest.fn(),
        ...overrides.dispatch,
    };
    const finalize = {
        execute: jest.fn(),
        ...overrides.finalize,
    };
    const reconciliation = {
        reconcile: jest.fn().mockResolvedValue({ status: "requires_attention" }),
        ...overrides.reconciliation,
    };
    const autoFinalizeScheduler = {
        recordTerminalFailure: jest.fn().mockResolvedValue(undefined),
        recordParked: jest.fn().mockResolvedValue(undefined),
        findDueEndDate: jest.fn().mockResolvedValue("2026-08-10"),
    };
    const eformsignDocRepository = {
        findByDocumentId: jest.fn().mockResolvedValue({ documentId: "doc" }),
    };
    // The default client is already linked to the replacement ("new-doc"), which the
    // supersede path requires before it cancels the old contract.
    const clientRepository = {
        findById: jest.fn().mockResolvedValue({ id: 7, eDocId: "new-doc" }),
        ...overrides.client,
    };
    const schedulerLease = overrides.schedulerLease ?? createSchedulerLeaseMock();
    const contractSupersedeService = (overrides.contractSupersede instanceof ContractSupersedeService
        ? overrides.contractSupersede
        : {
            supersede: jest.fn().mockResolvedValue({ documentId: "old-doc", superseded: true }),
            isDocumentVisibleToBranch: jest.fn().mockResolvedValue(true),
            ...overrides.contractSupersede,
        }) as unknown as { supersede: jest.Mock };
    const notificationService = {
        sendToBranchUsers: jest.fn().mockResolvedValue({ sent: 1, failed: 0 }),
        ...overrides.notification,
    };
    const revisionGenerator = overrides.revisionGenerator ?? {
        executeRevision: jest.fn().mockResolvedValue({
            documentIds: ["revision-document-1"],
            documentVersion: 3,
            chunkCount: 1,
        }),
    };
    const worker = new EformsignDocumentJobWorkerService(
        new ConfigService({ EFORMSIGN_DOCUMENT_JOBS_WORKER_ENABLED: "true" }),
        repository as never,
        dispatch as never,
        finalize as never,
        reconciliation as never,
        autoFinalizeScheduler as never,
        eformsignDocRepository as never,
        clientRepository as never,
        schedulerLease,
        contractSupersedeService as never,
        notificationService as never,
        revisionGenerator as never,
        overrides.revisionOperationCoordinator as never,
        undefined,
        overrides.contractRecovery as never,
        undefined,
        overrides.contractReviewEdit as never,
    );
    return {
        worker,
        repository,
        dispatch,
        finalize,
        reconciliation,
        autoFinalizeScheduler,
        eformsignDocRepository,
        clientRepository,
        schedulerLease,
        contractSupersedeService,
        notificationService,
        revisionGenerator,
        revisionOperationCoordinator: overrides.revisionOperationCoordinator,
    };
}

describe("EformsignDocumentJobWorkerService", () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    it("routes a complete revision generation payload to the immutable renderer", async () => {
        const claimed = job({
            payload: {
                kind: "service_record_revision",
                context: {
                    branchId,
                    clientId: 7,
                    serviceRecordCaseId: "00000000-0000-0000-0000-000000000011",
                    revisionId: null,
                    revisionNumber: null,
                    businessFingerprint: "a".repeat(64),
                    plannedSessionCount: 1,
                    plannedSessionDates: [{ sessionIndex: 1, serviceDate: "2026-08-13" }],
                    documentSyncStatus: "pending",
                    lifecycleStatus: "READY_TO_FINALIZE",
                    formVersion: 2,
                },
                immutablePayload: {
                    kind: "service_record_revision_input",
                    plannedSessions: [{ sessionIndex: 1, serviceDate: "2026-08-13" }],
                },
                payloadFingerprint: "b".repeat(64),
                completeness: "complete",
                documentStateId: "00000000-0000-0000-0000-000000000012",
                documentVersion: 3,
                snapshotReference: "service-record-revision:case:draft",
                generation: "00000000-0000-0000-0000-000000000013",
            },
        });
        const { worker, repository, dispatch, revisionGenerator } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
        });

        await worker.processDueJobs();

        expect(dispatch.execute).not.toHaveBeenCalled();
        expect(revisionGenerator.executeRevision).toHaveBeenCalledWith(
            expect.objectContaining({
                generationKind: "REVISION_SNAPSHOT",
                documentStateId: "00000000-0000-0000-0000-000000000012",
                documentVersion: 3,
                generation: "00000000-0000-0000-0000-000000000013",
                immutablePayload: expect.objectContaining({ kind: "service_record_revision_input" }),
            }),
            workerPrincipal,
        );
        expect(repository.markCompleted).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "revision-document-1",
        );
    });

    it("drains later claims after a persisted idle failure while processing a mixed batch", async () => {
        const idle = job({ contractGeneration: "00000000-0000-0000-0000-000000000011" });
        const review = job({ id: "00000000-0000-0000-0000-000000000003", jobType: "finalize_document",
            documentId: "doc-3", payload: { documentId: "doc-3" } });
        const next = job({ id: "00000000-0000-0000-0000-000000000012" });
        const claimDue = jest.fn().mockResolvedValueOnce([idle, review]).mockResolvedValueOnce([next]).mockResolvedValue([]);
        const contractRecovery = { recoverBeforeCreation: jest.fn() };
        const { worker, repository, dispatch, finalize } = buildWorker({
            repository: { claimDue },
            contractRecovery,
            dispatch: { execute: jest.fn()
                .mockResolvedValueOnce({ ok: false, idleCreationReleased: true, reason: "contract_gate_timeout", durationMs: 10 })
                .mockResolvedValueOnce({ ok: true, documentId: "next-contract", durationMs: 10 }) },
            finalize: { execute: jest.fn().mockResolvedValue({ ok: true, completed: true, documentId: review.documentId, durationMs: 10 }) },
        });

        await worker.processDueJobs();
        await worker.processDueJobs();
        await worker.processDueJobs();

        expect(claimDue.mock.calls).toEqual([[3], [3], [3]]);
        expect(dispatch.execute).toHaveBeenCalledTimes(2);
        expect(finalize.execute).toHaveBeenCalledTimes(1);
        expect(contractRecovery.recoverBeforeCreation).not.toHaveBeenCalled();
        expect(repository.scheduleRetry).not.toHaveBeenCalled();
        expect(repository.markCompleted).toHaveBeenCalledWith(next.id, next.leaseToken, "next-contract");
    });

    it("retries a pre-send provider failure after authorization: the dispatch_authorized marker is not send evidence", async () => {
        const claimed = job();
        const { worker, repository, dispatch } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            dispatch: {
                execute: jest.fn().mockResolvedValue({
                    ok: false,
                    reason: "editor timeout",
                    fallbackHint: "iframe",
                    durationMs: 10,
                }),
            },
        });

        await worker.processDueJobs();

        expect(dispatch.execute).toHaveBeenCalledWith(
            branchId,
            expect.objectContaining({ clientId: 7, contractData: expect.any(Object), onProgress: expect.any(Function) }),
            workerPrincipal,
        );
        // Authorization is mirrored onto the claim as dispatch_authorized, never
        // as `creating`, so the failure follows the pre-send retry path.
        expect(claimed.progressStep).toBe("dispatch_authorized");
        expect(repository.scheduleRetry).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            expect.any(Date),
            "HEADLESS_CREATE_PRE_SEND_FAILURE",
        );
        expect(repository.markReconciling).not.toHaveBeenCalled();
    });

    it("reconciles a provider failure when the claimed row already carries real creating evidence", async () => {
        const claimed = job({ progressStep: "creating" });
        const { worker, repository } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            dispatch: {
                execute: jest.fn().mockResolvedValue({
                    ok: false,
                    reason: "editor timeout",
                    fallbackHint: "iframe",
                    durationMs: 10,
                }),
            },
        });

        await worker.processDueJobs();

        expect(repository.scheduleRetry).not.toHaveBeenCalled();
        expect(repository.markReconciling).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "creating",
        );
    });

    it("classifies additive-envelope dispatch failures exactly as before", async () => {
        // Through this seam a permitted create job always carries the durable
        // dispatch_authorized marker, which is not send evidence, so the
        // observable classification boundary is: an ambiguous failure
        // reconciles on the live progress step ("reconciling" when none was
        // emitted), a non-ambiguous one takes the pre-send retry path. The
        // additive code/outcome/recovery fields must not move a failure across
        // that boundary in either direction.

        // An iframe-hint pre-send failure stays non-ambiguous even while
        // carrying NOT_APPLIED outcome fields: it retries as a pre-send
        // failure, not as an unknown-outcome run.
        const preSendClaim = job();
        const preSend = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([preSendClaim]) },
            dispatch: {
                execute: jest.fn().mockResolvedValue({
                    ok: false,
                    reason: "editor timeout",
                    fallbackHint: "iframe",
                    durationMs: 10,
                    code: "DOCUMENT_DISPATCH_FAILED",
                    outcome: "NOT_APPLIED",
                    recovery: { action: "NONE", retry: { mode: "NEVER" } },
                }),
            },
        });
        await preSend.worker.processDueJobs();
        expect(preSend.repository.markReconciling).not.toHaveBeenCalled();
        expect(preSend.repository.scheduleRetry).toHaveBeenCalledWith(
            preSendClaim.id,
            preSendClaim.leaseToken,
            expect.any(Date),
            "HEADLESS_CREATE_PRE_SEND_FAILURE",
        );

        // A manual_check failure carrying UNKNOWN outcome fields stays
        // ambiguous exactly as before: it reconciles on the (absent) live
        // progress step, not on the durable marker.
        const ambiguousClaim = job();
        const ambiguous = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([ambiguousClaim]),
                markReconciling: jest.fn().mockResolvedValue({ ...ambiguousClaim, status: "reconciling", payload: null }),
            },
            dispatch: {
                execute: jest.fn().mockResolvedValue({
                    ok: false,
                    reason: "remote_unconfirmed",
                    fallbackHint: "manual_check",
                    durationMs: 10,
                    code: "REMOTE_DOCUMENT_UNCONFIRMED",
                    outcome: "UNKNOWN",
                    recovery: { action: "CHECK_STATUS", retry: { mode: "NEVER" } },
                }),
            },
        });
        await ambiguous.worker.processDueJobs();
        expect(ambiguous.repository.markReconciling).toHaveBeenCalledWith(
            ambiguousClaim.id,
            ambiguousClaim.leaseToken,
            "reconciling",
        );
    });

    describe("operation-lock refusals before execution starts", () => {
        const lockUnavailable = {
            ok: false,
            reason: "operation_lock_unavailable",
            fallbackHint: "manual_check",
            durationMs: 1,
            code: "DOCUMENT_LOCK_UNAVAILABLE",
            outcome: "NOT_APPLIED",
            recovery: { action: "NONE", retry: { mode: "NEVER" } },
        };

        function finalizeJob(overrides: Partial<EformsignDocumentJobEntity> = {}) {
            return job({
                id: "00000000-0000-0000-0000-000000000003",
                jobType: "finalize_document",
                documentId: "doc-3",
                activeKey: "finalize:doc-3",
                payload: { documentId: "doc-3" },
                ...overrides,
            });
        }

        it("retries a create job on the pre-send schedule when the lock is unavailable", async () => {
            const claimed = job();
            const { worker, repository, reconciliation } = buildWorker({
                repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
                dispatch: { execute: jest.fn().mockResolvedValue(lockUnavailable) },
            });

            await worker.processDueJobs();

            expect(repository.markReconciling).not.toHaveBeenCalled();
            expect(reconciliation.reconcile).not.toHaveBeenCalled();
            expect(repository.scheduleRetry).toHaveBeenCalledTimes(1);
            const [id, token, nextAttemptAt, code] = repository.scheduleRetry.mock.calls[0];
            expect([id, token, code]).toEqual([claimed.id, claimed.leaseToken, "OPERATION_LOCK_UNAVAILABLE"]);
            expect((nextAttemptAt as Date).getTime() - Date.now()).toBeGreaterThan(50_000);
            expect((nextAttemptAt as Date).getTime() - Date.now()).toBeLessThanOrEqual(60_000);
        });

        it("retries a finalize job on the pre-send schedule when the lock is unavailable", async () => {
            const claimed = finalizeJob();
            const { worker, repository, reconciliation } = buildWorker({
                repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
                finalize: { execute: jest.fn().mockResolvedValue(lockUnavailable) },
            });

            await worker.processDueJobs();

            expect(repository.markReconciling).not.toHaveBeenCalled();
            expect(reconciliation.reconcile).not.toHaveBeenCalled();
            expect(repository.scheduleRetry).toHaveBeenCalledTimes(1);
            const [id, token, nextAttemptAt, code] = repository.scheduleRetry.mock.calls[0];
            expect([id, token, code]).toEqual([claimed.id, claimed.leaseToken, "OPERATION_LOCK_UNAVAILABLE"]);
            expect((nextAttemptAt as Date).getTime() - Date.now()).toBeGreaterThan(50_000);
            expect((nextAttemptAt as Date).getTime() - Date.now()).toBeLessThanOrEqual(60_000);
        });

        it("passes a normalized pre-send failure code to contract recovery", async () => {
            const claimed = job({ contractGeneration: "00000000-0000-0000-0000-000000000011" });
            const contractRecovery = { recoverBeforeCreation: jest.fn().mockResolvedValue("retry") };
            const { worker, repository, dispatch, reconciliation } = buildWorker({
                repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
                dispatch: { execute: jest.fn().mockResolvedValue(lockUnavailable) },
                contractRecovery,
            });

            await worker.processDueJobs();

            expect(dispatch.execute).toHaveBeenCalled();
            expect(contractRecovery.recoverBeforeCreation).toHaveBeenCalledWith(
                { jobId: claimed.id, leaseToken: claimed.leaseToken, contractGeneration: claimed.contractGeneration },
                expect.any(Date),
                "OPERATION_LOCK_UNAVAILABLE",
            );
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(reconciliation.reconcile).not.toHaveBeenCalled();
        });

        it("still reconciles a create job whose lock refusal arrives after creating was latched", async () => {
            const claimed = job();
            const { worker, repository } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
                dispatch: {
                    execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                        await onProgress?.("creating");
                        return lockUnavailable;
                    }),
                },
            });

            await worker.processDueJobs();

            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "creating");
        });

        it("still reconciles a finalize job whose lock refusal arrives after creating was latched", async () => {
            const claimed = finalizeJob();
            const { worker, repository } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
                finalize: {
                    execute: jest.fn().mockImplementation(async ({ onProgress }) => {
                        await onProgress?.("creating");
                        return lockUnavailable;
                    }),
                },
            });

            await worker.processDueJobs();

            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "creating");
        });

        it.each(["operation_lock_lost", "operation_in_progress", "uncertain_intent"])(
            "keeps reconciling a create manual_check result with reason %s",
            async (reason) => {
                const claimed = job();
                const { worker, repository } = buildWorker({
                    repository: {
                        claimDue: jest.fn().mockResolvedValue([claimed]),
                        markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                    },
                    dispatch: {
                        execute: jest.fn().mockResolvedValue({ ...lockUnavailable, reason }),
                    },
                });

                await worker.processDueJobs();

                expect(repository.scheduleRetry).not.toHaveBeenCalled();
                expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "reconciling");
            },
        );

        // A 문서 수정 holds the same lock and never sends, so the finalize only has to wait.
        const heldByReviewEdit = {
            ...lockUnavailable,
            reason: "operation_in_progress",
            code: "DOCUMENT_FINALIZE_IN_PROGRESS",
            heldByReviewEdit: true,
        };

        it.each(["auto_finalize", "staff"] as const)(
            "retries a %s finalize job that meets a 문서 수정 instead of parking it",
            async (source) => {
                const claimed = finalizeJob({ source });
                const { worker, repository, reconciliation } = buildWorker({
                    repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
                    finalize: { execute: jest.fn().mockResolvedValue(heldByReviewEdit) },
                });

                await worker.processDueJobs();

                expect(repository.markReconciling).not.toHaveBeenCalled();
                expect(reconciliation.reconcile).not.toHaveBeenCalled();
                expect(repository.scheduleRetry).toHaveBeenCalledTimes(1);
                expect(repository.scheduleRetry.mock.calls[0]![3]).toBe("OPERATION_IN_PROGRESS");
            },
        );

        it("still reconciles when an earlier step was sent before the 문서 수정 took the lock", async () => {
            const claimed = finalizeJob();
            const { worker, repository } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
                finalize: {
                    execute: jest.fn()
                        .mockImplementationOnce(async ({ onProgress }) => {
                            await onProgress?.("sent");
                            return { ok: true, completed: false, durationMs: 1 };
                        })
                        .mockResolvedValue(heldByReviewEdit),
                },
            });

            await worker.processDueJobs();

            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "sent");
        });

        it.each(["operation_lock_lost", "operation_in_progress", "uncertain_intent"])(
            "keeps reconciling a finalize manual_check result with reason %s",
            async (reason) => {
                const claimed = finalizeJob();
                const { worker, repository } = buildWorker({
                    repository: {
                        claimDue: jest.fn().mockResolvedValue([claimed]),
                        markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                    },
                    finalize: {
                        execute: jest.fn().mockResolvedValue({ ...lockUnavailable, reason }),
                    },
                });

                await worker.processDueJobs();

                expect(repository.scheduleRetry).not.toHaveBeenCalled();
                expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "reconciling");
            },
        );
    });

    it.each([
        "template_workflow_config_invalid",
        "template_workflow_unsupported",
        "template_workflow_config_unavailable",
    ])("keeps %s on the pre-send retry path even with a creating marker", async (reason) => {
        const claimed = job({ progressStep: "creating" });
        const { worker, repository, dispatch, reconciliation } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            dispatch: {
                execute: jest.fn().mockResolvedValue({
                    ok: false,
                    reason,
                    fallbackHint: "manual_check",
                    durationMs: 1,
                }),
            },
        });

        await worker.processDueJobs();

        expect(dispatch.execute).toHaveBeenCalled();
        expect(repository.scheduleRetry).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            expect.any(Date),
            toJobErrorCode(reason),
        );
        expect(repository.markReconciling).not.toHaveBeenCalled();
        expect(reconciliation.reconcile).not.toHaveBeenCalled();
    });

    it("does not retry after the provider send becomes ambiguous", async () => {
        const claimed = job();
        const { worker, repository, reconciliation } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([claimed]),
                markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
            },
            dispatch: {
                execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                    await onProgress?.("creating");
                    return { ok: false, reason: "browser disconnected", durationMs: 10 };
                }),
            },
        });

        await worker.processDueJobs();

        expect(repository.scheduleRetry).not.toHaveBeenCalled();
        expect(repository.markReconciling).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "creating",
        );
        expect(reconciliation.reconcile).toHaveBeenCalledWith(
            expect.objectContaining({ payload: claimed.payload }),
            workerPrincipal,
        );
    });

    it("keeps a send-progress marker when the headless call throws", async () => {
        const claimed = job();
        const { worker, repository, reconciliation } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([claimed]),
                markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
            },
            dispatch: {
                execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                    await onProgress?.("sent");
                    throw new Error("browser disconnected");
                }),
            },
        });

        await worker.processDueJobs();

        expect(repository.scheduleRetry).not.toHaveBeenCalled();
        expect(repository.markReconciling).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "sent",
        );
        expect(reconciliation.reconcile).toHaveBeenCalled();
    });

    it("does not retry a later finalize step after an earlier step was sent", async () => {
        const claimed = job({
            id: "00000000-0000-0000-0000-000000000003",
            jobType: "finalize_document",
            documentId: "doc-3",
            activeKey: "finalize:doc-3",
            payload: { documentId: "doc-3" },
        });
        const { worker, repository, finalize, reconciliation } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([claimed]),
                markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
            },
            finalize: {
                execute: jest.fn()
                    .mockImplementationOnce(async ({ onProgress }) => {
                        await onProgress?.("sent");
                        return { ok: true, completed: false, durationMs: 1 };
                    })
                    .mockResolvedValueOnce({
                        ok: false,
                        reason: "provider timeout",
                        fallbackHint: "iframe",
                        durationMs: 1,
                    }),
            },
        });

        await worker.processDueJobs();

        expect(finalize.execute).toHaveBeenCalledTimes(2);
        expect(repository.scheduleRetry).not.toHaveBeenCalled();
        expect(repository.markReconciling).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "sent",
        );
        expect(reconciliation.reconcile).toHaveBeenCalled();
    });

    describe("send evidence latched across finalize steps and attempts", () => {
        function finalizeClaim(overrides: Partial<EformsignDocumentJobEntity> = {}) {
            return job({
                id: "00000000-0000-0000-0000-000000000003",
                jobType: "finalize_document",
                documentId: "doc-3",
                activeKey: "finalize:doc-3",
                payload: { documentId: "doc-3" },
                ...overrides,
            });
        }

        function persistedSteps(repository: { updateProgress: jest.Mock }): string[] {
            return repository.updateProgress.mock.calls.map((call) => call[2] as string);
        }

        it("reconciles instead of failing when a later step reports progress and fails after an earlier step was sent", async () => {
            // Reproduced scenario: three authorization failures consumed the
            // pre-send retries (attempts is now 4). Step one sends; step two
            // reports `client-started` and fails before sending anything.
            const claimed = finalizeClaim({ attempts: 4 });
            const transitioned = finalizeClaim({ attempts: 4, status: "requires_attention", progressStep: "sent" });
            const { worker, repository, finalize, reconciliation } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
                finalize: {
                    execute: jest.fn()
                        .mockImplementationOnce(async ({ onProgress }) => {
                            await onProgress?.("sent");
                            return { ok: true, completed: false, durationMs: 1 };
                        })
                        .mockImplementationOnce(async ({ onProgress }) => {
                            await onProgress?.("client-started");
                            return { ok: false, reason: "browser closed before send", durationMs: 1 };
                        }),
                },
                reconciliation: {
                    reconcile: jest.fn().mockResolvedValue({ status: "requires_attention", transitioned }),
                },
            });

            await worker.processDueJobs();

            expect(finalize.execute).toHaveBeenCalledTimes(2);
            expect(repository.markFailed).not.toHaveBeenCalled();
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "sent");
            expect(reconciliation.reconcile).toHaveBeenCalled();
            // `sent` is never walked back by the later ordinary step.
            expect(persistedSteps(repository)).toEqual(["sent", "sent"]);
            expect(classifyRecovery(transitioned)).toBe("verify_result");
        });

        it("reconciles when a step that sent is followed by a later step that throws", async () => {
            const claimed = finalizeClaim({ attempts: 4 });
            const { worker, repository, reconciliation } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
                finalize: {
                    execute: jest.fn()
                        .mockImplementationOnce(async ({ onProgress }) => {
                            await onProgress?.("sent");
                            return { ok: true, completed: false, durationMs: 1 };
                        })
                        .mockImplementationOnce(async ({ onProgress }) => {
                            await onProgress?.("client-started");
                            throw new Error("browser disconnected");
                        }),
                },
            });

            await worker.processDueJobs();

            expect(repository.markFailed).not.toHaveBeenCalled();
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "sent");
            expect(reconciliation.reconcile).toHaveBeenCalled();
        });

        it("keeps a latched creating step from the same attempt through a later failing step", async () => {
            const claimed = finalizeClaim({ attempts: 2 });
            const { worker, repository } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
                finalize: {
                    execute: jest.fn()
                        .mockImplementationOnce(async ({ onProgress }) => {
                            await onProgress?.("creating");
                            return { ok: true, completed: false, durationMs: 1 };
                        })
                        .mockImplementationOnce(async ({ onProgress }) => {
                            await onProgress?.("client-started");
                            return { ok: false, reason: "boom", durationMs: 1 };
                        }),
                },
            });

            await worker.processDueJobs();

            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markFailed).not.toHaveBeenCalled();
            expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "creating");
        });

        it("reconciles a later attempt that inherited a sent marker instead of scheduling another retry", async () => {
            // Sent in attempt N; attempt N+1 is claimed with the durable `sent`
            // marker and its authorization fails before any step runs.
            const claimed = finalizeClaim({ attempts: 2, progressStep: "sent" });
            const { worker, repository, finalize } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    authorizeForDispatch: jest.fn().mockRejectedValue(new Error("database unavailable")),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
            });

            await worker.processDueJobs();

            expect(finalize.execute).not.toHaveBeenCalled();
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markFailed).not.toHaveBeenCalled();
            expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "sent");
        });

        it("reconciles a later attempt that inherited a sent marker when its finalize step fails pre-send", async () => {
            const claimed = finalizeClaim({ attempts: 4, progressStep: "sent" });
            const { worker, repository } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
                finalize: {
                    execute: jest.fn().mockImplementation(async ({ onProgress }) => {
                        await onProgress?.("client-started");
                        return { ok: false, reason: "boom", durationMs: 1 };
                    }),
                },
            });

            await worker.processDueJobs();

            expect(repository.markFailed).not.toHaveBeenCalled();
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "sent");
        });

        it("persists a latched creating step through the heartbeat and later progress for a send that began mid-attempt", async () => {
            const claimed = finalizeClaim({ attempts: 1 });
            const { worker, repository } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
                finalize: {
                    execute: jest.fn().mockImplementation(async ({ onProgress }) => {
                        await onProgress?.("sent");
                        await onProgress?.("info-inserted");
                        await onProgress?.("client-started");
                        return { ok: false, reason: "boom", durationMs: 1 };
                    }),
                },
            });

            await worker.processDueJobs();

            expect(persistedSteps(repository)).toEqual(["sent", "sent", "sent"]);
            expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "sent");
        });

        it("still retries a genuine pre-send failure at 1, 5 and 15 minutes and then fails it as manual_send", async () => {
            const delays = [60_000, 5 * 60_000, 15 * 60_000];
            for (const [index, delay] of delays.entries()) {
                const claimed = finalizeClaim({ attempts: index + 1 });
                const { worker, repository } = buildWorker({
                    repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
                    finalize: {
                        execute: jest.fn().mockImplementation(async ({ onProgress }) => {
                            await onProgress?.("client-started");
                            return { ok: false, reason: "boom", durationMs: 1 };
                        }),
                    },
                });
                const before = Date.now();

                await worker.processDueJobs();

                expect(repository.markReconciling).not.toHaveBeenCalled();
                expect(repository.markFailed).not.toHaveBeenCalled();
                const [id, lease, nextAttemptAt, code] = repository.scheduleRetry.mock.calls[0]!;
                expect([id, lease, code]).toEqual([claimed.id, claimed.leaseToken, "HEADLESS_FINALIZE_PRE_SEND_FAILURE"]);
                expect((nextAttemptAt as Date).getTime() - before).toBeGreaterThanOrEqual(delay - 50);
                expect((nextAttemptAt as Date).getTime() - before).toBeLessThan(delay + 5_000);
            }

            const claimed = finalizeClaim({ attempts: 4 });
            const failed = finalizeClaim({ attempts: 4, status: "failed", lastErrorCode: "PRE_SEND_RETRY_EXHAUSTED" });
            const { worker, repository } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markFailed: jest.fn().mockResolvedValue(failed),
                },
                finalize: {
                    execute: jest.fn().mockImplementation(async ({ onProgress }) => {
                        await onProgress?.("client-started");
                        return { ok: false, reason: "boom", durationMs: 1 };
                    }),
                },
            });

            await worker.processDueJobs();

            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markReconciling).not.toHaveBeenCalled();
            expect(repository.markFailed).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "PRE_SEND_RETRY_EXHAUSTED");
            expect(classifyRecovery(failed)).toBe("manual_send");
        });

        it("latches a send across the creation path's later progress steps too", async () => {
            const claimed = job({ attempts: 4 });
            const { worker, repository } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
                dispatch: {
                    execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                        await onProgress?.("sent");
                        await onProgress?.("client-started");
                        throw new Error("browser disconnected");
                    }),
                },
            });

            await worker.processDueJobs();

            expect(persistedSteps(repository)).toEqual(["sent", "sent"]);
            expect(repository.markFailed).not.toHaveBeenCalled();
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "sent");
        });
    });

    it("does not call eformsign for a revision whose capability is unverified", async () => {
        const claimed = job({
            payload: {
                kind: "service_record_revision",
                revisionId: "revision-1",
                revisionNumber: 1,
                context: {
                    branchId,
                    clientId: 7,
                    serviceRecordCaseId: "00000000-0000-0000-0000-000000000020",
                    revisionId: "00000000-0000-0000-0000-000000000021",
                    revisionNumber: 1,
                    businessFingerprint: "a".repeat(64),
                    plannedSessionCount: null,
                    plannedSessionDates: [],
                    documentSyncStatus: "capability_unverified",
                    lifecycleStatus: "IN_PROGRESS",
                    formVersion: 1,
                },
                immutablePayload: {},
                payloadFingerprint: "b".repeat(64),
                completeness: "complete",
            },
        });
        const { worker, repository, dispatch } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
        });

        await worker.processDueJobs();

        expect(dispatch.execute).not.toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "SERVICE_RECORD_REVISION_MANUAL_REVIEW_REQUIRED",
        );
    });

    it("routes partial revision operations to the coordinator with persisted state descriptors", async () => {
        const payload = revisionOperationPayload();
        const claimed = job({ payload });
        const coordinator: ServiceRecordRevisionOperationCoordinatorPort = {
            process: jest.fn().mockResolvedValue({
                revisionGeneration: null,
                status: "completed",
                reason: null,
                contract: null,
                receipt: null,
            }),
        };
        const { worker, repository, dispatch, finalize, revisionGenerator } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            revisionOperationCoordinator: coordinator,
        });

        await worker.processDueJobs();

        expect(repository.authorizeForDispatch).toHaveBeenCalledWith({
            jobId: claimed.id,
            leaseToken: claimed.leaseToken,
            expectedContext: payload.context,
        });
        expect(coordinator.process).toHaveBeenCalledWith({
            ...payload.context,
            contract: payload.operations.contract,
            receipt: payload.operations.receipt,
        });
        expect(dispatch.execute).not.toHaveBeenCalled();
        expect(finalize.execute).not.toHaveBeenCalled();
        expect(revisionGenerator.executeRevision).not.toHaveBeenCalled();
        expect(repository.markCompleted).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            undefined,
        );
    });

    it("reconciles instead of retrying when completing a coordinated revision operation throws", async () => {
        const claimed = job({ payload: revisionOperationPayload() });
        const coordinator: ServiceRecordRevisionOperationCoordinatorPort = {
            process: jest.fn().mockResolvedValue({
                revisionGeneration: null,
                status: "completed",
                reason: null,
                contract: null,
                receipt: null,
            }),
        };
        const { worker, repository } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([claimed]),
                markCompleted: jest.fn().mockRejectedValue(new Error("db down")),
            },
            revisionOperationCoordinator: coordinator,
        });

        await worker.processDueJobs();

        expect(repository.scheduleRetry).not.toHaveBeenCalled();
        expect(repository.markReconciling).toHaveBeenCalled();
    });

    it("does not route a stale operation claim to any renderer or coordinator", async () => {
        const claimed = job({ payload: revisionOperationPayload() });
        const coordinator: ServiceRecordRevisionOperationCoordinatorPort = {
            process: jest.fn(),
        };
        const { worker, repository, dispatch, revisionGenerator } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([claimed]),
                authorizeForDispatch: jest.fn().mockResolvedValue({
                    kind: "stale",
                    reason: "revision_or_business_state_changed",
                }),
            },
            revisionOperationCoordinator: coordinator,
        });

        await worker.processDueJobs();

        expect(coordinator.process).not.toHaveBeenCalled();
        expect(dispatch.execute).not.toHaveBeenCalled();
        expect(revisionGenerator.executeRevision).not.toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "SERVICE_RECORD_REVISION_DISPATCH_NOT_AUTHORIZED",
        );
    });

    it("does not route an ownership-lost operation claim to any renderer or coordinator", async () => {
        const claimed = job({ payload: revisionOperationPayload({ context: { clientId: 8 } }) });
        const coordinator: ServiceRecordRevisionOperationCoordinatorPort = {
            process: jest.fn(),
        };
        const { worker, repository, dispatch, revisionGenerator } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([claimed]),
                authorizeForDispatch: jest.fn().mockResolvedValue({
                    kind: "lost",
                    reason: "ownership_changed",
                }),
            },
            revisionOperationCoordinator: coordinator,
        });

        await worker.processDueJobs();

        expect(coordinator.process).not.toHaveBeenCalled();
        expect(dispatch.execute).not.toHaveBeenCalled();
        expect(revisionGenerator.executeRevision).not.toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "SERVICE_RECORD_REVISION_DISPATCH_NOT_AUTHORIZED",
        );
    });

    it.each([
        { kind: "lost", reason: "ownership_changed", expected: "SERVICE_RECORD_REVISION_DISPATCH_NOT_AUTHORIZED" },
        { kind: "stale", reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED", expected: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED" },
        { kind: "stale", reason: "A".repeat(80), expected: "A".repeat(80) },
        { kind: "lost", reason: "A".repeat(81), expected: "SERVICE_RECORD_REVISION_DISPATCH_NOT_AUTHORIZED" },
        { kind: "stale", reason: "VALID_CODE:SUFFIX-1", expected: "VALID_CODE:SUFFIX-1" },
        { kind: "stale", reason: undefined, expected: "SERVICE_RECORD_REVISION_DISPATCH_NOT_AUTHORIZED" },
    ])("persists the same valid authorization code for legacy attention and terminal outcome %#", async ({ kind, reason, expected }) => {
        const claimed = job({ source: "auto_finalize", jobType: "finalize_document", documentId: "legacy-doc",
            payload: { documentId: "legacy-doc" } });
        const transitioned = job({ status: "requires_attention", autoFinalizeOutcomeAttempts: 2 });
        const { worker, repository, autoFinalizeScheduler, finalize } = buildWorker({ repository: {
            claimDue: jest.fn().mockResolvedValue([claimed]),
            authorizeForDispatch: jest.fn().mockResolvedValue({ kind, reason }),
            markRequiresAttention: jest.fn().mockResolvedValue(transitioned),
        } });
        await worker.processDueJobs();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, expected);
        expect(autoFinalizeScheduler.recordParked).toHaveBeenCalledTimes(1);
        expect(autoFinalizeScheduler.recordParked).toHaveBeenCalledWith("legacy-doc", expected);
        expect(autoFinalizeScheduler.recordTerminalFailure).not.toHaveBeenCalled();
        expect(finalize.execute).not.toHaveBeenCalled();
    });

    it.each([
        { reason: "SERVICE_RECORD_REVISION_SNAPSHOT_FACT_MISSING:clientName", expected: "SERVICE_RECORD_REVISION_DISPATCH_NOT_AUTHORIZED" },
        { reason: "SERVICE_RECORD_REVISION_SNAPSHOT_FACT_MISSING", expected: "SERVICE_RECORD_REVISION_SNAPSHOT_FACT_MISSING" },
    ])("persists a valid coordinator refusal code %#", async ({ reason, expected }) => {
        const claimed = job({ payload: revisionOperationPayload() });
        const coordinator: ServiceRecordRevisionOperationCoordinatorPort = {
            process: jest.fn().mockResolvedValue({ status: "requires_attention", reason }),
        };
        const { worker, repository } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            revisionOperationCoordinator: coordinator,
        });
        await worker.processDueJobs();
        expect(coordinator.process).toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, expected);
        expect(repository.markReconciling).not.toHaveBeenCalled();
        expect(repository.scheduleRetry).not.toHaveBeenCalled();
    });

    it("fails closed for malformed operation descriptors without invoking the legacy creation path", async () => {
        const claimed = job({
            payload: revisionOperationPayload({
                operations: {
                    contract: {
                        documentStateId: "state-only",
                    },
                },
            }),
        });
        const coordinator: ServiceRecordRevisionOperationCoordinatorPort = {
            process: jest.fn(),
        };
        const { worker, repository, dispatch, revisionGenerator } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            revisionOperationCoordinator: coordinator,
        });

        await worker.processDueJobs();

        expect(repository.authorizeForDispatch).not.toHaveBeenCalled();
        expect(coordinator.process).not.toHaveBeenCalled();
        expect(dispatch.execute).not.toHaveBeenCalled();
        expect(revisionGenerator.executeRevision).not.toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "INVALID_SERVICE_RECORD_REVISION_OPERATION_JOB_PAYLOAD",
        );
    });

    it("fails closed when the operation coordinator is unavailable", async () => {
        const claimed = job({ payload: revisionOperationPayload() });
        const { worker, repository, dispatch, revisionGenerator } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
        });

        await worker.processDueJobs();

        expect(dispatch.execute).not.toHaveBeenCalled();
        expect(revisionGenerator.executeRevision).not.toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "SERVICE_RECORD_REVISION_OPERATION_COORDINATOR_UNAVAILABLE",
        );
    });

    it("blocks a recovered revision reconciliation before target or provider reads", async () => {
        const recovered = job({
            status: "reconciling",
            progressStep: "creating",
            requestKey: "service-record-initial-finalization:00000000-0000-4000-8000-000000000021",
            payload: {
                kind: "service_record_revision",
                generationKind: "INITIAL_FINALIZATION",
                revisionId: "00000000-0000-4000-8000-000000000021",
                revisionNumber: 1,
                context: {
                    branchId,
                    clientId: 7,
                    serviceRecordCaseId: "00000000-0000-4000-8000-000000000020",
                    revisionId: "00000000-0000-4000-8000-000000000021",
                    revisionNumber: 1,
                    businessFingerprint: "a".repeat(64),
                    plannedSessionCount: 1,
                    plannedSessionDates: [{ sessionIndex: 1, serviceDate: "2026-08-13" }],
                    documentSyncStatus: "capability_unverified",
                    lifecycleStatus: "READY_TO_FINALIZE",
                    formVersion: 1,
                },
                immutablePayload: { generationId: "generation-1" },
                payloadFingerprint: "b".repeat(64),
                completeness: "complete",
                manualReviewRequired: true,
            },
            payloadFingerprint: "b".repeat(64),
        });
        const { worker, repository, reconciliation, clientRepository } = buildWorker({
            repository: {
                recoverStale: jest.fn().mockResolvedValue([recovered]),
            },
        });

        await worker.processDueJobs();

        expect(reconciliation.reconcile).not.toHaveBeenCalled();
        expect(clientRepository.findById).not.toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(
            recovered.id,
            recovered.leaseToken,
            "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED",
        );
    });

    it("fails closed for a recovered revision marker with missing immutable evidence", async () => {
        const recovered = job({
            status: "reconciling",
            progressStep: "creating",
            requestKey: "service-record-initial-finalization:00000000-0000-4000-8000-000000000021",
            payload: {
                kind: "service_record_revision",
                revisionId: "00000000-0000-4000-8000-000000000021",
            },
        });
        const { worker, repository, reconciliation } = buildWorker({
            repository: {
                recoverStale: jest.fn().mockResolvedValue([recovered]),
            },
        });

        await worker.processDueJobs();

        expect(reconciliation.reconcile).not.toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(
            recovered.id,
            recovered.leaseToken,
            "INVALID_SERVICE_RECORD_REVISION_JOB_PAYLOAD",
        );
    });

    it("keeps a redacted operation job out of legacy reconciliation by its request namespace", async () => {
        const recovered = job({
            status: "reconciling",
            progressStep: "creating",
            requestKey: "service-record-revision-operations:revision-1:contract+receipt",
            payload: null,
        });
        const { worker, repository, reconciliation, clientRepository } = buildWorker({
            repository: {
                recoverStale: jest.fn().mockResolvedValue([recovered]),
            },
        });

        await worker.processDueJobs();

        expect(reconciliation.reconcile).not.toHaveBeenCalled();
        expect(clientRepository.findById).not.toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(
            recovered.id,
            recovered.leaseToken,
            "INVALID_SERVICE_RECORD_REVISION_JOB_PAYLOAD",
        );
    });

    it("commits the legacy create marker under the transaction before dispatch", async () => {
        const claimed = job();
        const authorizeForDispatch = jest.fn().mockResolvedValue({ kind: "allow" });
        const { worker } = buildWorker({ repository: { authorizeForDispatch } });

        const authorization = await (worker as unknown as {
            authorizeRevisionJob: (job: EformsignDocumentJobEntity) => Promise<unknown>;
        }).authorizeRevisionJob(claimed);

        expect(authorization).toEqual({ kind: "allow", irreversible: true });
        expect(authorizeForDispatch).toHaveBeenCalledWith({
            jobId: claimed.id,
            leaseToken: claimed.leaseToken,
            expectedContext: null,
        });
    });

    it("forwards revision authorization to the caller-transaction repository seam", async () => {
        const context = {
            branchId,
            clientId: 7,
            serviceRecordCaseId: "00000000-0000-0000-0000-000000000020",
            revisionId: null,
            revisionNumber: null,
            businessFingerprint: "b".repeat(64),
            plannedSessionCount: null,
            plannedSessionDates: [],
            documentSyncStatus: "pending" as const,
            lifecycleStatus: "IN_PROGRESS",
            formVersion: 1,
        };
        const claimed = job({
            payload: {
                kind: "service_record_revision",
                context,
                immutablePayload: { clientId: 7 },
                payloadFingerprint: "c".repeat(64),
                completeness: "complete",
            },
        });
        const authorizeForDispatch = jest.fn().mockResolvedValue({ kind: "allow" });
        const { worker, repository } = buildWorker({ repository: { authorizeForDispatch } });

        const authorization = await (worker as unknown as {
            authorizeRevisionJob: (job: EformsignDocumentJobEntity) => Promise<unknown>;
        }).authorizeRevisionJob(claimed);

        expect(authorization).toEqual({ kind: "allow", irreversible: true });
        expect(authorizeForDispatch).toHaveBeenCalledWith({
            jobId: claimed.id,
            leaseToken: claimed.leaseToken,
            expectedContext: context,
        });
        expect(repository.markRequiresAttention).not.toHaveBeenCalled();
    });

    it("delegates legacy finalize ownership to the repository boundary", async () => {
        const claimed = job({
            clientId: null,
            documentId: "legacy-finalize-document",
            jobType: "finalize_document",
            payload: { documentId: "legacy-finalize-document" },
        });
        const authorizeForDispatch = jest.fn().mockResolvedValue({
            kind: "stale",
            reason: "SERVICE_RECORD_FINALIZE_OWNER_UNAVAILABLE",
        });
        const { worker } = buildWorker({
            repository: { authorizeForDispatch },
        });

        const authorization = await (worker as unknown as {
            authorizeRevisionJob: (job: EformsignDocumentJobEntity) => Promise<unknown>;
        }).authorizeRevisionJob(claimed);

        expect(authorization).toEqual({
            kind: "stale",
            reason: "SERVICE_RECORD_FINALIZE_OWNER_UNAVAILABLE",
        });
        expect(authorizeForDispatch).toHaveBeenCalledWith({
            jobId: claimed.id,
            leaseToken: claimed.leaseToken,
            expectedContext: null,
        });
    });

    it("forwards a valid prefillAmounts payload to the finalize usecase", async () => {
        const prefillAmounts = {
            fullPrice: 1015000, grant: 812000, actualPrice: 203000, servicePeriod: "20261005 ~ 20261014",
        };
        const claimed = job({
            jobType: "finalize_document",
            documentId: "doc-amounts",
            activeKey: "finalize:doc-amounts",
            payload: { documentId: "doc-amounts", prefillAmounts },
        });
        const { worker, finalize } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            finalize: { execute: jest.fn().mockResolvedValue({ ok: true, completed: true, durationMs: 1 }) },
        });

        await worker.processDueJobs();

        expect(finalize.execute).toHaveBeenCalledWith(expect.objectContaining({
            documentId: "doc-amounts",
            prefillAmounts,
        }), workerPrincipal);
    });

    it.each([
        ["a non-object", "1000"],
        ["an array", [1, 2, 3]],
        ["null", null],
        ["a negative amount", { fullPrice: -1, grant: 0, actualPrice: 0 }],
        ["a fractional amount", { fullPrice: 1000.5, grant: 0, actualPrice: 0 }],
        ["a string amount", { fullPrice: "1000", grant: 0, actualPrice: 0 }],
        ["a missing amount", { fullPrice: 1000, grant: 0 }],
        ["an empty servicePeriod", { fullPrice: 1, grant: 1, actualPrice: 0, servicePeriod: "" }],
        ["a whitespace-only servicePeriod", { fullPrice: 1, grant: 1, actualPrice: 0, servicePeriod: "   " }],
        ["a non-string servicePeriod", { fullPrice: 1, grant: 1, actualPrice: 0, servicePeriod: 7 }],
        ["an oversized servicePeriod", { fullPrice: 1, grant: 1, actualPrice: 0, servicePeriod: "x".repeat(65) }],
    ])("routes a finalize payload with %s prefillAmounts to the invalid-payload path", async (_label, prefillAmounts) => {
        const claimed = job({
            jobType: "finalize_document",
            documentId: "doc-bad-amounts",
            activeKey: "finalize:doc-bad-amounts",
            payload: { documentId: "doc-bad-amounts", prefillAmounts },
        });
        const { worker, repository, finalize } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
        });

        await expect(worker.processDueJobs()).resolves.not.toThrow();

        expect(finalize.execute).not.toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "INVALID_FINALIZE_JOB_PAYLOAD",
        );
    });

    describe("cancelling the superseded contract after a server-side reissue", () => {
        const LEASE = "00000000-0000-0000-0000-000000000099";
        const reissueJob = (supersedeDocumentId: string | undefined, overrides: Partial<EformsignDocumentJobEntity> = {}) => job({
            payload: {
                clientId: 7,
                contractData: contractData(),
                ...(supersedeDocumentId ? { supersedeDocumentId } : {}),
            },
            ...overrides,
        });
        const completedJob = () => job({ status: "completed" });

        it("cancels the superseded contract after the new one is created", async () => {
            const claimed = reissueJob("old-doc");
            const { worker, repository, contractSupersedeService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markCompleted: jest.fn().mockResolvedValue(completedJob()),
                },
                dispatch: { execute: jest.fn().mockResolvedValue({ ok: true, documentId: "new-doc", durationMs: 1 }) },
            });

            await worker.processDueJobs();

            expect(repository.markCompleted).toHaveBeenCalledWith(claimed.id, LEASE, "new-doc");
            expect(contractSupersedeService.supersede).toHaveBeenCalledTimes(1);
            expect(contractSupersedeService.supersede).toHaveBeenCalledWith({
                branchId,
                clientId: 7,
                documentId: "old-doc",
                principal: workerPrincipal,
            });
            // Cancel runs only after the new contract is durably recorded.
            expect(repository.markCompleted.mock.invocationCallOrder[0]!)
                .toBeLessThan(contractSupersedeService.supersede.mock.invocationCallOrder[0]!);
        });

        it("notifies the branch when the old contract cannot be cancelled, without failing the job", async () => {
            const claimed = reissueJob("old-doc");
            const { worker, repository, notificationService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markCompleted: jest.fn().mockResolvedValue(completedJob()),
                },
                dispatch: { execute: jest.fn().mockResolvedValue({ ok: true, documentId: "new-doc", durationMs: 1 }) },
                contractSupersede: {
                    supersede: jest.fn().mockRejectedValue(new ConflictException({ code: "REQUEST_CONFLICT" })),
                },
            });

            await worker.processDueJobs();

            expect(repository.markCompleted).toHaveBeenCalledTimes(1);
            // A supersede failure never re-marks the already completed job.
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markReconciling).not.toHaveBeenCalled();
            expect(repository.markFailed).not.toHaveBeenCalled();
            expect(repository.markRequiresAttention).not.toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                branchId,
                "기존 계약서 취소 실패",
                "새 계약서는 보냈지만 기존 계약서를 취소하지 못했어요. 전자문서 목록에서 확인해 주세요",
                expect.objectContaining({ type: "contract-supersede-failed", documentId: "old-doc" }),
                expect.objectContaining({ dedupe: { type: "contract-supersede-failed", documentId: "old-doc" } }),
            );
        });

        it("still finishes the run and polls again when the failure notification itself rejects", async () => {
            const claimed = reissueJob("old-doc");
            const claimDue = jest.fn().mockResolvedValueOnce([claimed]).mockResolvedValue([]);
            const { worker, repository, notificationService } = buildWorker({
                repository: {
                    claimDue,
                    markCompleted: jest.fn().mockResolvedValue(completedJob()),
                },
                dispatch: { execute: jest.fn().mockResolvedValue({ ok: true, documentId: "new-doc", durationMs: 1 }) },
                contractSupersede: {
                    supersede: jest.fn().mockRejectedValue(new ConflictException({ code: "REQUEST_CONFLICT" })),
                },
                notification: {
                    sendToBranchUsers: jest.fn().mockRejectedValue(new Error("notification store down")),
                },
            });

            await expect(worker.processDueJobs()).resolves.toBeUndefined();
            await expect(worker.processDueJobs()).resolves.toBeUndefined();

            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
            expect(claimDue).toHaveBeenCalledTimes(2);
            expect(repository.markCompleted).toHaveBeenCalledTimes(1);
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markReconciling).not.toHaveBeenCalled();
            expect(repository.markFailed).not.toHaveBeenCalled();
            expect(repository.markRequiresAttention).not.toHaveBeenCalled();
        });

        // The real service over doubles, so the worker's own branch check is what is under test:
        // the stored document belongs to client 7 and is unsigned, so without the check the
        // cancel would go through.
        const realSupersedeService = (visibility: {
            headquarters: boolean;
            localDocument?: (lookupBranchId: string) => unknown;
            otherBranchDocumentIds?: string[];
        }) => {
            const cancelDocuments = jest.fn().mockResolvedValue({ result: { success_result: ["old-doc"], fail_result: [] } });
            const purgeDocuments = jest.fn().mockResolvedValue(undefined);
            const service = new ContractSupersedeService(
                {
                    isHeadquartersBranch: jest.fn().mockResolvedValue(visibility.headquarters),
                    findSupersedeCandidate: jest.fn().mockResolvedValue({
                        clientId: 7, documentKind: "contract", statusType: "030", stepType: "05", stepName: "고객 서명",
                    }),
                } as never,
                {
                    withCredentials: jest.fn(async (_p: unknown, _c: string, operation: (c: unknown) => unknown) => (
                        operation({ accessToken: "token", refreshToken: "refresh" })
                    )),
                } as never,
                {
                    cancelDocuments,
                    getDocumentById: jest.fn().mockResolvedValue({
                        current_status: { status_type: "030", step_type: "05", step_name: "고객 서명" },
                    }),
                } as never,
                { findTerminalDocumentIds: jest.fn().mockResolvedValue([]), purgeDocuments } as never,
                {
                    findByDocumentIdIncludingPurgePending: jest.fn(async (lookupBranchId: string) => (
                        visibility.localDocument?.(lookupBranchId) ?? null
                    )),
                    findDocumentIdsForOtherBranches: jest.fn().mockResolvedValue(visibility.otherBranchDocumentIds ?? []),
                } as never,
            );
            return { service, cancelDocuments, purgeDocuments };
        };
        const runWithRealService = async (service: ContractSupersedeService) => {
            const claimed = reissueJob("old-doc");
            const built = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markCompleted: jest.fn().mockResolvedValue(completedJob()),
                },
                dispatch: { execute: jest.fn().mockResolvedValue({ ok: true, documentId: "new-doc", durationMs: 1 }) },
                contractSupersede: service,
            });
            await built.worker.processDueJobs();
            return built;
        };

        it("does not cancel a document another branch owns and notifies the branch", async () => {
            const { service, cancelDocuments, purgeDocuments } = realSupersedeService({
                headquarters: false,
                // Only a different branch holds the document; this job's branch finds nothing.
                localDocument: (lookupBranchId) => (lookupBranchId === "other-branch-id" ? { documentId: "old-doc" } : null),
            });

            const { repository, notificationService } = await runWithRealService(service);

            expect(repository.markCompleted).toHaveBeenCalledTimes(1);
            expect(cancelDocuments).not.toHaveBeenCalled();
            expect(purgeDocuments).not.toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                branchId,
                "기존 계약서 취소 실패",
                expect.any(String),
                expect.objectContaining({ type: "contract-supersede-failed", documentId: "old-doc" }),
                expect.anything(),
            );
        });

        it("keeps a headquarters job out of a document another branch owns", async () => {
            const { service, cancelDocuments } = realSupersedeService({
                headquarters: true,
                otherBranchDocumentIds: ["old-doc"],
            });

            const { notificationService } = await runWithRealService(service);

            expect(cancelDocuments).not.toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
        });

        it("lets a headquarters job cancel an unassigned (null-branch) document", async () => {
            const { service, cancelDocuments, purgeDocuments } = realSupersedeService({
                headquarters: true,
                // A null-branch document is in nobody's "other branch" list.
                otherBranchDocumentIds: ["someone-elses-doc"],
            });

            const { notificationService } = await runWithRealService(service);

            expect(cancelDocuments).toHaveBeenCalledWith("token", ["old-doc"]);
            expect(purgeDocuments).toHaveBeenCalledWith(["old-doc"]);
            expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
        });

        it("logs only ids and the error class when the cancel fails", async () => {
            const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
            try {
                const claimed = reissueJob("old-doc");
                const { worker } = buildWorker({
                    repository: {
                        claimDue: jest.fn().mockResolvedValue([claimed]),
                        markCompleted: jest.fn().mockResolvedValue(completedJob()),
                    },
                    dispatch: { execute: jest.fn().mockResolvedValue({ ok: true, documentId: "new-doc", durationMs: 1 }) },
                    contractSupersede: {
                        supersede: jest.fn().mockRejectedValue(new Error("vendor said 010-9999-9999 is invalid")),
                    },
                });

                await worker.processDueJobs();

                const lines = warn.mock.calls.map((call) => String(call[0]));
                expect(lines.some((line) => line.includes("oldDocumentId=old-doc")
                    && line.includes("newDocumentId=new-doc") && line.includes("Error"))).toBe(true);
                expect(lines.join("\n")).not.toContain("010-9999-9999");
            } finally {
                warn.mockRestore();
            }
        });

        it("never cancels when the old id equals the new document id", async () => {
            const claimed = reissueJob("new-doc");
            const { worker, contractSupersedeService, notificationService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markCompleted: jest.fn().mockResolvedValue(completedJob()),
                },
                dispatch: { execute: jest.fn().mockResolvedValue({ ok: true, documentId: "new-doc", durationMs: 1 }) },
            });

            await worker.processDueJobs();

            expect(contractSupersedeService.supersede).not.toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
        });

        it("does nothing extra without supersedeDocumentId", async () => {
            const claimed = reissueJob(undefined);
            const { worker, contractSupersedeService, notificationService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markCompleted: jest.fn().mockResolvedValue(completedJob()),
                },
                dispatch: { execute: jest.fn().mockResolvedValue({ ok: true, documentId: "new-doc", durationMs: 1 }) },
            });

            await worker.processDueJobs();

            expect(contractSupersedeService.supersede).not.toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
        });

        it("does nothing when the lease was lost and the completion was not recorded", async () => {
            const claimed = reissueJob("old-doc");
            const { worker, contractSupersedeService, notificationService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markCompleted: jest.fn().mockResolvedValue(null),
                },
                dispatch: { execute: jest.fn().mockResolvedValue({ ok: true, documentId: "new-doc", durationMs: 1 }) },
            });

            await worker.processDueJobs();

            expect(contractSupersedeService.supersede).not.toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
        });

        it("skips the cancel and notifies when the payload client differs from the job's verified client", async () => {
            const claimed = reissueJob("old-doc", {
                payload: {
                    clientId: 99,
                    contractData: contractData(),
                    supersedeDocumentId: "old-doc",
                },
            });
            const { worker, contractSupersedeService, notificationService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markCompleted: jest.fn().mockResolvedValue(completedJob()),
                },
                dispatch: { execute: jest.fn().mockResolvedValue({ ok: true, documentId: "new-doc", durationMs: 1 }) },
            });

            await worker.processDueJobs();

            expect(contractSupersedeService.supersede).not.toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
        });

        it.each([
            ["the client still points at the old contract (link failed)", { id: 7, eDocId: "old-doc" }],
            ["the client has no linked contract", { id: 7, eDocId: null }],
            ["the client is not found in the branch", null],
        ])("skips the cancel and notifies once when %s", async (_label, client) => {
            const claimed = reissueJob("old-doc");
            const findById = jest.fn()
                // ownsTarget runs first and must still see the client to dispatch.
                .mockResolvedValueOnce({ id: 7, eDocId: "old-doc" })
                .mockResolvedValue(client);
            const { worker, repository, contractSupersedeService, notificationService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markCompleted: jest.fn().mockResolvedValue(completedJob()),
                },
                dispatch: { execute: jest.fn().mockResolvedValue({ ok: true, documentId: "new-doc", durationMs: 1 }) },
                client: { findById },
            });

            await worker.processDueJobs();

            expect(repository.markCompleted).toHaveBeenCalledTimes(1);
            expect(findById).toHaveBeenLastCalledWith(branchId, 7);
            expect(contractSupersedeService.supersede).not.toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                branchId,
                "기존 계약서 취소 실패",
                expect.any(String),
                expect.objectContaining({ type: "contract-supersede-failed", documentId: "old-doc" }),
                expect.objectContaining({ dedupe: { type: "contract-supersede-failed", documentId: "old-doc" } }),
            );
        });

        it("applies the same replacement-link guard after reconciliation completes an ambiguous send", async () => {
            const claimed = reissueJob("old-doc");
            const { worker, contractSupersedeService, notificationService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
                dispatch: {
                    execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                        await onProgress?.("creating");
                        return { ok: false, reason: "browser disconnected", durationMs: 10 };
                    }),
                },
                reconciliation: {
                    reconcile: jest.fn().mockResolvedValue({
                        status: "completed", documentId: "adopted-doc", completionRecorded: true,
                    }),
                },
                // Default client is linked to "new-doc", not the adopted replacement.
            });

            await worker.processDueJobs();

            expect(contractSupersedeService.supersede).not.toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
        });

        it("cancels the old contract when reconciliation later completes an ambiguous send", async () => {
            const claimed = reissueJob("old-doc");
            const { worker, contractSupersedeService, reconciliation } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                },
                dispatch: {
                    execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                        await onProgress?.("creating");
                        return { ok: false, reason: "browser disconnected", durationMs: 10 };
                    }),
                },
                reconciliation: {
                    reconcile: jest.fn().mockResolvedValue({
                        status: "completed", documentId: "adopted-doc", completionRecorded: true,
                    }),
                },
                client: { findById: jest.fn().mockResolvedValue({ id: 7, eDocId: "adopted-doc" }) },
            });

            await worker.processDueJobs();

            expect(reconciliation.reconcile).toHaveBeenCalledTimes(1);
            expect(contractSupersedeService.supersede).toHaveBeenCalledWith({
                branchId,
                clientId: 7,
                documentId: "old-doc",
                principal: workerPrincipal,
            });
        });

        it("does not cancel after reconciliation when its completion was not recorded or it needs attention", async () => {
            for (const outcome of [
                { status: "completed", documentId: "adopted-doc", completionRecorded: false },
                { status: "requires_attention", reason: "AMBIGUOUS_PROVIDER_STATE" },
            ]) {
                const claimed = reissueJob("old-doc");
                const { worker, contractSupersedeService } = buildWorker({
                    repository: {
                        claimDue: jest.fn().mockResolvedValue([claimed]),
                        markReconciling: jest.fn().mockResolvedValue({ ...claimed, status: "reconciling", payload: null }),
                    },
                    dispatch: {
                        execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                            await onProgress?.("creating");
                            return { ok: false, reason: "browser disconnected", durationMs: 10 };
                        }),
                    },
                    reconciliation: { reconcile: jest.fn().mockResolvedValue(outcome) },
                });

                await worker.processDueJobs();

                expect(contractSupersedeService.supersede).not.toHaveBeenCalled();
            }
        });
    });

    it("keeps the durable creating marker when a later provider step reports progress", async () => {
        const claimed = job({ progressStep: "creating" });
        const { worker, repository } = buildWorker();
        await (worker as unknown as {
            recordProgress: (
                jobId: string,
                leaseToken: string,
                step: string,
                dispatchFence?: "authorized" | "creating" | "sent",
            ) => Promise<void>;
        }).recordProgress(claimed.id, claimed.leaseToken!, "info-inserted", "creating");

        expect(repository.updateProgress).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "creating",
            expect.any(Date),
            "info-inserted",
        );
    });

    it("persists progress and sends a heartbeat while a provider operation is running", async () => {
        jest.useFakeTimers();
        const claimed = job();
        let resolveDispatch!: (value: unknown) => void;
        const dispatchPromise = new Promise((resolve) => {
            resolveDispatch = resolve;
        });
        const { worker, repository } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            dispatch: {
                execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                    await onProgress?.("info-inserted");
                    return dispatchPromise;
                }),
            },
        });

        const processing = worker.processDueJobs();
        for (let tick = 0; tick < 10 && repository.updateProgress.mock.calls.length === 0; tick += 1) {
            await Promise.resolve();
        }
        jest.advanceTimersByTime(30_000);
        await Promise.resolve();
        // The attempt holds only the authorization fence (no send evidence), so
        // progress and the heartbeat persist `dispatch_authorized`, never the raw
        // step and never `creating`.
        expect(repository.updateProgress.mock.calls.map((call) => call[2])).toEqual([
            "dispatch_authorized",
            "dispatch_authorized",
        ]);

        resolveDispatch({ ok: true, documentId: "doc-1", durationMs: 10 });
        await processing;
        expect(repository.markCompleted).toHaveBeenCalledWith(
            claimed.id,
            claimed.leaseToken,
            "doc-1",
        );
    });

    it("dispatches creation and consecutive finalization jobs through their typed payloads", async () => {
        const createJob = job();
        const finalizeJob = job({
            id: "00000000-0000-0000-0000-000000000002",
            jobType: "finalize_document",
            documentId: "doc-2",
            activeKey: "finalize:doc-2",
            payload: { documentId: "doc-2", prefillEndDate: "2026-08-17" },
        });
        const { worker, repository, dispatch, finalize } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([createJob, finalizeJob]) },
            dispatch: { execute: jest.fn().mockResolvedValue({ ok: true, documentId: "doc-1", durationMs: 1 }) },
            finalize: { execute: jest.fn().mockResolvedValue({ ok: true, completed: true, durationMs: 1 }) },
        });

        await worker.processDueJobs();

        expect(dispatch.execute).toHaveBeenCalledTimes(1);
        expect(finalize.execute).toHaveBeenCalledWith(expect.objectContaining({
            documentId: "doc-2",
            prefillEndDate: "2026-08-17",
        }), workerPrincipal);
        expect(repository.markCompleted).toHaveBeenNthCalledWith(
            1,
            createJob.id,
            createJob.leaseToken,
            "doc-1",
        );
        expect(repository.markCompleted).toHaveBeenNthCalledWith(
            2,
            finalizeJob.id,
            finalizeJob.leaseToken,
            "doc-2",
        );
    });

    it("starts all three claimed jobs immediately instead of holding stale in-memory claims", async () => {
        const claimed = [1, 2, 3].map((index) => job({
            id: `00000000-0000-0000-0000-00000000000${index}`,
            clientId: index,
            activeKey: `create:${branchId}:${index}`,
            payload: { clientId: index, contractData: contractData() },
        }));
        const started: number[] = [];
        const releases = new Map<number, () => void>();
        const { worker } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue(claimed) },
            dispatch: {
                execute: jest.fn().mockImplementation(async (_branchId, { clientId }) => {
                    started.push(clientId);
                    await new Promise<void>((resolve) => releases.set(clientId, resolve));
                    return { ok: true, documentId: `doc-${clientId}`, durationMs: 1 };
                }),
            },
        });

        const processing = worker.processDueJobs();
        for (let tick = 0; tick < 20 && started.length < 3; tick += 1) await Promise.resolve();
        expect(started.sort()).toEqual([1, 2, 3]);
        releases.forEach((release) => release());
        await processing;
    });

    it("skips the run when the scheduler lease is not held", async () => {
        const { worker, repository } = buildWorker({
            schedulerLease: createSchedulerLeaseMock(false),
        });

        await worker.processDueJobs();

        expect(repository.recoverStale).not.toHaveBeenCalled();
    });

    describe("staff contract failure notifications", () => {
        const JOB_ID = "00000000-0000-0000-0000-000000000001";
        const FAILED_TYPE = "eformsign-document-job-failed";
        const HOUR_MS = 60 * 60_000;
        const flush = async () => {
            for (let tick = 0; tick < 5; tick += 1) await new Promise<void>((resolve) => setImmediate(resolve));
        };
        const named = { findById: jest.fn().mockResolvedValue({ id: 7, name: "김산모" }) };

        function expectedCall(title: string, body: string, recoveryKind: string, id = JOB_ID) {
            const documentId = `eformsign-document-job:${id}`;
            return [
                branchId,
                title,
                body,
                {
                    type: FAILED_TYPE,
                    documentId,
                    jobId: id,
                    recoveryKind,
                    url: `/contracts?recoverJobId=${id}`,
                },
                { dedupe: { type: FAILED_TYPE, documentId } },
            ];
        }

        function exhaustedCreate() {
            return {
                claimed: job({ attempts: 4 }),
                failed: job({ attempts: 4, status: "failed", lastErrorCode: "PRE_SEND_RETRY_EXHAUSTED" }),
                dispatch: {
                    execute: jest.fn().mockResolvedValue({
                        ok: false,
                        reason: "template_workflow_config_invalid",
                        durationMs: 1,
                    }),
                },
            };
        }

        it("notifies the branch when a staff create job exhausts its pre-send retries", async () => {
            const { claimed, failed, dispatch } = exhaustedCreate();
            const { worker, repository, notificationService, clientRepository } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markFailed: jest.fn().mockResolvedValue(failed),
                },
                dispatch,
                client: { findById: jest.fn().mockResolvedValue({ id: 7, name: "김산모" }) },
            });

            await worker.processDueJobs();
            await flush();

            expect(repository.markFailed).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "PRE_SEND_RETRY_EXHAUSTED");
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                ...expectedCall(
                    "계약서 자동 전송 실패 · 김산모",
                    "자동 전송에 실패했어요. 눌러서 직접 작성해 주세요.",
                    "manual_send",
                ),
            );
            expect(clientRepository.findById).toHaveBeenCalledWith(branchId, 7);
        });

        it("uses the 검토완료 copy for a failed finalize job", async () => {
            const claimed = job({
                jobType: "finalize_document",
                documentId: "doc-1",
                payload: { documentId: "doc-1" },
                attempts: 4,
            });
            const failed = job({
                jobType: "finalize_document",
                documentId: "doc-1",
                payload: { documentId: "doc-1" },
                attempts: 4,
                status: "failed",
            });
            const { worker, repository, notificationService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markFailed: jest.fn().mockResolvedValue(failed),
                },
                finalize: { execute: jest.fn().mockResolvedValue({ ok: false, reason: "boom", durationMs: 1 }) },
                client: named,
            });

            await worker.processDueJobs();
            await flush();

            expect(repository.markFailed).toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                ...expectedCall(
                    "검토완료 자동 처리 실패 · 김산모",
                    "자동 처리에 실패했어요. 눌러서 직접 처리해 주세요.",
                    "manual_send",
                ),
            );
        });

        it("states the cause when a staff finalize job fails because the end date is before the contract start", async () => {
            const claimed = job({
                jobType: "finalize_document", documentId: "doc-1", payload: { documentId: "doc-1" }, attempts: 1,
            });
            const failed = job({
                jobType: "finalize_document", documentId: "doc-1", payload: { documentId: "doc-1" }, attempts: 1,
                status: "failed", lastErrorCode: "END_DATE_BEFORE_CONTRACT_START",
            });
            const { worker, repository, notificationService, finalize } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markFailed: jest.fn().mockResolvedValue(failed),
                },
                finalize: { execute: jest.fn().mockResolvedValue({
                    ok: false, reason: "end_date_before_contract_start", fallbackHint: "iframe", durationMs: 1,
                    code: "CONTRACT_END_DATE_BEFORE_START", outcome: "NOT_APPLIED",
                    recovery: { action: "NONE", retry: { mode: "NEVER" } },
                }) },
                client: named,
            });

            await worker.processDueJobs();
            await flush();

            expect(finalize.execute).toHaveBeenCalledTimes(1);
            expect(repository.markFailed).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "END_DATE_BEFORE_CONTRACT_START");
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                branchId,
                "검토완료 처리 실패 · 김산모",
                "종료일이 계약서에 적힌 시작일보다 빨라서 완료 처리하지 않았어요. 종료일을 확인한 뒤 다시 처리해 주세요. 서비스 시작일 자체가 바뀌었다면, 검토 필요 상태에서는 [문서 수정]으로 계약 시작일과 서비스 기간을 고치고 그 밖에는 계약서를 새로 작성해야 해요.",
                // Same entry as every other failed staff job: the recovery dialog, which can mark it handled.
                expect.objectContaining({
                    type: FAILED_TYPE, jobId: JOB_ID, recoveryKind: "manual_send", url: `/contracts?recoverJobId=${JOB_ID}`,
                }),
                expect.anything(),
            );
        });

        it("asks staff to verify the result when a payload-less create job needs attention", async () => {
            const claimed = job({ payload: {} });
            const attention = job({ payload: {}, status: "requires_attention" });
            const { worker, repository, notificationService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markRequiresAttention: jest.fn().mockResolvedValue(attention),
                },
                client: named,
            });

            await worker.processDueJobs();
            await flush();

            expect(repository.markRequiresAttention).toHaveBeenCalledWith(
                claimed.id,
                claimed.leaseToken,
                "INVALID_CREATE_JOB_PAYLOAD",
            );
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                ...expectedCall(
                    "전자문서 결과 확인 필요 · 김산모",
                    "전송 여부를 확인하지 못했어요. 눌러서 결과를 확인해 주세요.",
                    "verify_result",
                ),
            );
        });

        it("does not notify when the lease was lost and the transition returned null", async () => {
            const exhausted = exhaustedCreate();
            const lostFailed = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([exhausted.claimed]),
                    markFailed: jest.fn().mockResolvedValue(null),
                },
                dispatch: exhausted.dispatch,
            });
            await lostFailed.worker.processDueJobs();
            await flush();
            expect(lostFailed.repository.markFailed).toHaveBeenCalled();
            expect(lostFailed.notificationService.sendToBranchUsers).not.toHaveBeenCalled();

            const lostAttention = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([job({ payload: {} })]),
                    markRequiresAttention: jest.fn().mockResolvedValue(null),
                },
            });
            await lostAttention.worker.processDueJobs();
            await flush();
            expect(lostAttention.repository.markRequiresAttention).toHaveBeenCalled();
            expect(lostAttention.notificationService.sendToBranchUsers).not.toHaveBeenCalled();
        });

        it("does not re-notify a superseded contract failure retained in history", async () => {
            const failed = job({ status: "failed", progressStep: "superseded", lastErrorCode: "PRE_SEND_RETRY_EXHAUSTED" });
            const { worker, repository, notificationService, clientRepository } = buildWorker({
                repository: { listRecentStaffFailures: jest.fn().mockResolvedValue([failed]) },
            });
            await worker.processDueJobs(); await flush();
            expect(repository.listRecentStaffFailures).toHaveBeenCalled();
            expect(classifyRecovery(failed)).toBeNull();
            expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
            expect(clientRepository.findById).not.toHaveBeenCalled();
        });

        it.each([false, true])("does not re-notify a cancelled contract failure with cancellable=%s retained in history", async cancellable => {
            const failed = job({ status: "failed", progressStep: "cancelled", cancellable, lastErrorCode: "PRE_SEND_RETRY_EXHAUSTED" });
            const { worker, repository, notificationService, clientRepository } = buildWorker({
                repository: { listRecentStaffFailures: jest.fn().mockResolvedValue([failed]) },
            });
            await worker.processDueJobs(); await flush();
            expect(repository.listRecentStaffFailures).toHaveBeenCalled();
            expect(classifyRecovery(failed)).toBeNull();
            expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
            expect(clientRepository.findById).not.toHaveBeenCalled();
        });

        it("never notifies for auto_finalize or service-record revision jobs", async () => {
            const autoFinalize = job({
                source: "auto_finalize",
                payload: {},
                status: "requires_attention",
            });
            const autoRun = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([job({ source: "auto_finalize", payload: {} })]),
                    markRequiresAttention: jest.fn().mockResolvedValue(autoFinalize),
                },
            });
            await autoRun.worker.processDueJobs();
            await flush();
            expect(autoRun.repository.markRequiresAttention).toHaveBeenCalled();
            expect(autoRun.notificationService.sendToBranchUsers).not.toHaveBeenCalled();

            const revisionFields = {
                requestKey: "service-record-revision-operations:abc",
                payload: { kind: "service_record_revision_operations" },
            };
            const revisionRun = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([job(revisionFields)]),
                    markRequiresAttention: jest.fn().mockResolvedValue(
                        job({ ...revisionFields, status: "requires_attention" }),
                    ),
                },
            });
            await revisionRun.worker.processDueJobs();
            await flush();
            expect(revisionRun.repository.markRequiresAttention).toHaveBeenCalled();
            expect(revisionRun.notificationService.sendToBranchUsers).not.toHaveBeenCalled();

            const sweepRun = buildWorker({
                repository: {
                    listRecentStaffFailures: jest.fn().mockResolvedValue([
                        autoFinalize,
                        job({ ...revisionFields, status: "failed" }),
                    ]),
                },
            });
            await sweepRun.worker.processDueJobs();
            await flush();
            expect(sweepRun.repository.listRecentStaffFailures).toHaveBeenCalled();
            expect(sweepRun.notificationService.sendToBranchUsers).not.toHaveBeenCalled();
        });

        it("keeps the transition and the tick alive when the notification send rejects", async () => {
            const { claimed, failed, dispatch } = exhaustedCreate();
            const { worker, repository, notificationService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markFailed: jest.fn().mockResolvedValue(failed),
                },
                dispatch,
                notification: { sendToBranchUsers: jest.fn().mockRejectedValue(new Error("mail down")) },
                client: named,
            });

            await expect(worker.processDueJobs()).resolves.toBeUndefined();
            await flush();

            expect(repository.markFailed).toHaveBeenCalledTimes(1);
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
        });

        it.each([
            ["the client lookup throws", { findById: jest.fn().mockRejectedValue(new Error("db down")) }],
            ["the client is missing", { findById: jest.fn().mockResolvedValue(null) }],
        ])("falls back to 고객 when %s", async (_label, client) => {
            const exhausted = exhaustedCreate();
            // The ownership check also reads the client; let it pass, then fail the name lookup.
            const findById = jest.fn()
                .mockResolvedValueOnce({ id: 7 })
                .mockImplementation(client.findById);
            const { worker, repository, notificationService } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([exhausted.claimed]),
                    markFailed: jest.fn().mockResolvedValue(exhausted.failed),
                },
                dispatch: exhausted.dispatch,
                client: { findById },
            });

            await expect(worker.processDueJobs()).resolves.toBeUndefined();
            await flush();

            expect(repository.markFailed).toHaveBeenCalledTimes(1);
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                ...expectedCall(
                    "계약서 자동 전송 실패 · 고객",
                    "자동 전송에 실패했어요. 눌러서 직접 작성해 주세요.",
                    "manual_send",
                ),
            );
        });

        describe("reconciliation transitions", () => {
            function reconcilingRun(result: Record<string, unknown>) {
                const stale = job({ status: "reconciling" });
                return buildWorker({
                    repository: { recoverStale: jest.fn().mockResolvedValue([stale]) },
                    reconciliation: { reconcile: jest.fn().mockResolvedValue(result) },
                    client: named,
                });
            }

            it("keeps verify_result for an uncertain transition without a cancellation projection", async () => {
                const transitioned = job({ status: "requires_attention" });
                const { worker, reconciliation, notificationService } = reconcilingRun({
                    status: "requires_attention",
                    reason: "AMBIGUOUS_PROVIDER_STATE",
                    transitioned,
                });

                await worker.processDueJobs();
                await flush();

                expect(transitioned.cancellable).toBeUndefined();
                expect(reconciliation.reconcile).toHaveBeenCalledTimes(1);
                expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
                expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                    ...expectedCall(
                        "전자문서 결과 확인 필요 · 김산모",
                        "전송 여부를 확인하지 못했어요. 눌러서 결과를 확인해 주세요.",
                        "verify_result",
                    ),
                );
            });

            it("does not notify when the reconciliation lost the lease (transitioned null)", async () => {
                const { worker, reconciliation, notificationService } = reconcilingRun({
                    status: "requires_attention",
                    reason: "AMBIGUOUS_PROVIDER_STATE",
                    transitioned: null,
                });

                await worker.processDueJobs();
                await flush();

                expect(reconciliation.reconcile).toHaveBeenCalledTimes(1);
                expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
            });

            it("does not notify for the MISSING_JOB_LEASE result that never transitions", async () => {
                const { worker, reconciliation, notificationService } = reconcilingRun({
                    status: "requires_attention",
                    reason: "MISSING_JOB_LEASE",
                });

                await worker.processDueJobs();
                await flush();

                expect(reconciliation.reconcile).toHaveBeenCalledTimes(1);
                expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
            });
        });

        describe("hourly recovery sweep", () => {
            const T0 = 1_800_000_000_000;
            let nowSpy: jest.SpyInstance<number, []>;

            beforeEach(() => {
                nowSpy = jest.spyOn(Date, "now").mockReturnValue(T0);
            });
            afterEach(() => {
                nowSpy.mockRestore();
            });

            it.each([true, false])("uses the list recovery copy for requires_attention with cancellable=%s", async cancellable => {
                const failure = job({ status: "requires_attention", cancellable, clientName: "이산모" });
                const { worker, repository, notificationService, clientRepository } = buildWorker({
                    repository: { listRecentStaffFailures: jest.fn().mockResolvedValue([failure]) },
                });

                await worker.processDueJobs();
                await flush();

                expect(repository.listRecentStaffFailures).toHaveBeenCalledTimes(1);
                expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
                expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                    ...expectedCall(
                        cancellable ? "계약서 자동 전송 실패 · 이산모" : "전자문서 결과 확인 필요 · 이산모",
                        cancellable ? "자동 전송에 실패했어요. 눌러서 직접 작성해 주세요." : "전송 여부를 확인하지 못했어요. 눌러서 결과를 확인해 주세요.",
                        cancellable ? "manual_send" : "verify_result",
                    ),
                );
                expect(clientRepository.findById).not.toHaveBeenCalled();
            });

            it("purges and re-notifies once per hour, using the joined client name", async () => {
                const failure = job({ status: "failed", clientName: "이산모" });
                const { worker, repository, notificationService, clientRepository } = buildWorker({
                    repository: { listRecentStaffFailures: jest.fn().mockResolvedValue([failure]) },
                });

                await worker.processDueJobs();
                await flush();

                expect(repository.purgeExpiredAttentionPayloads).toHaveBeenCalledTimes(1);
                expect(repository.purgeExpiredAttentionPayloads).toHaveBeenCalledWith(new Date(T0));
                expect(repository.listRecentStaffFailures).toHaveBeenCalledTimes(1);
                expect(repository.listRecentStaffFailures).toHaveBeenCalledWith(new Date(T0 - 24 * HOUR_MS));
                expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
                expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                    ...expectedCall(
                        "계약서 자동 전송 실패 · 이산모",
                        "자동 전송에 실패했어요. 눌러서 직접 작성해 주세요.",
                        "manual_send",
                    ),
                );
                expect(clientRepository.findById).not.toHaveBeenCalled();

                nowSpy.mockReturnValue(T0 + HOUR_MS - 1);
                await worker.processDueJobs();
                await flush();
                expect(repository.purgeExpiredAttentionPayloads).toHaveBeenCalledTimes(1);
                expect(repository.listRecentStaffFailures).toHaveBeenCalledTimes(1);
                expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);

                nowSpy.mockReturnValue(T0 + HOUR_MS);
                await worker.processDueJobs();
                await flush();
                expect(repository.purgeExpiredAttentionPayloads).toHaveBeenCalledTimes(2);
                expect(repository.listRecentStaffFailures).toHaveBeenCalledTimes(2);
                expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(2);
            });

            it("still re-notifies when the purge throws, and still purges when the listing throws", async () => {
                const failure = job({ status: "requires_attention", clientName: "이산모" });
                const purgeFails = buildWorker({
                    repository: {
                        purgeExpiredAttentionPayloads: jest.fn().mockRejectedValue(new Error("db")),
                        listRecentStaffFailures: jest.fn().mockResolvedValue([failure]),
                    },
                });
                await expect(purgeFails.worker.processDueJobs()).resolves.toBeUndefined();
                await flush();
                expect(purgeFails.repository.claimDue).toHaveBeenCalled();
                expect(purgeFails.notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);

                const listFails = buildWorker({
                    repository: {
                        listRecentStaffFailures: jest.fn().mockRejectedValue(new Error("db")),
                    },
                });
                await expect(listFails.worker.processDueJobs()).resolves.toBeUndefined();
                await flush();
                expect(listFails.repository.claimDue).toHaveBeenCalled();
                expect(listFails.repository.purgeExpiredAttentionPayloads).toHaveBeenCalledTimes(1);
                expect(listFails.notificationService.sendToBranchUsers).not.toHaveBeenCalled();
            });

            it("keeps going through the listing when one notification fails", async () => {
                const first = job({ id: "00000000-0000-0000-0000-0000000000a1", status: "failed", clientName: "가" });
                const second = job({ id: "00000000-0000-0000-0000-0000000000a2", status: "failed", clientName: "나" });
                const { worker, notificationService } = buildWorker({
                    repository: { listRecentStaffFailures: jest.fn().mockResolvedValue([first, second]) },
                    notification: {
                        sendToBranchUsers: jest.fn()
                            .mockRejectedValueOnce(new Error("mail down"))
                            .mockResolvedValue({ sent: 1, failed: 0 }),
                    },
                });

                await worker.processDueJobs();
                await flush();

                expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(2);
            });
        });
    });

    describe("dispatch authorization marker is not send evidence", () => {
        type FakeStatus = "queued" | "processing" | "reconciling" | "failed" | "requires_attention" | "completed";

        /**
         * In-memory job repository whose rules come from the unit brief, not from
         * the SQL: claim = queued and due -> processing, attempts + 1, new lease;
         * authorize = single live owner, refused only for creating/sent;
         * scheduleRetry = back to queued with the lease cleared and progress_step
         * untouched; recoverStale = pre-send steps requeue, anything else (including
         * dispatch_authorized) goes to reconciling.
         */
        function createFakeRepository(options: { authorizeThrowsOn?: Set<number> } = {}) {
            const row = {
                status: "queued" as FakeStatus,
                attempts: 0,
                progressStep: null as string | null,
                progressDetail: null as string | null,
                leaseToken: null as string | null,
                nextAttemptAt: new Date(0),
                lastErrorCode: null as string | null,
            };
            const progressWrites: string[] = [];
            const retries: Array<{ delayMs: number; errorCode: string }> = [];
            const toEntity = () => job({
                status: row.status,
                attempts: row.attempts,
                progressStep: row.progressStep,
                progressDetail: row.progressDetail,
                leaseToken: row.leaseToken,
                lastErrorCode: row.lastErrorCode,
            });
            const holdsLease = (lease: string) => row.leaseToken !== null && row.leaseToken === lease;
            const repository = {
                recoverStale: jest.fn(async () => []),
                claimDue: jest.fn(async () => {
                    if (row.status !== "queued" || row.nextAttemptAt.getTime() > Date.now()) return [];
                    row.status = "processing";
                    row.progressDetail = null;
                    row.attempts += 1;
                    row.leaseToken = `00000000-0000-4000-8000-0000000001${String(row.attempts).padStart(2, "0")}`;
                    return [toEntity()];
                }),
                authorizeForDispatch: jest.fn(async ({ leaseToken }: { leaseToken: string }) => {
                    if (options.authorizeThrowsOn?.has(row.attempts)) throw new Error("transient authorization failure");
                    if (row.status !== "processing") return { kind: "lost", reason: "job_not_active" };
                    if (!holdsLease(leaseToken)) return { kind: "lost", reason: "lease_lost" };
                    if (row.progressStep === "creating" || row.progressStep === "sent") {
                        return { kind: "lost", reason: "dispatch_already_claimed" };
                    }
                    row.progressStep = "dispatch_authorized";
                    return { kind: "allow" };
                }),
                updateProgress: jest.fn(async (_id: string, leaseToken: string, step: string, _heartbeatAt?: Date, detail?: string) => {
                    if (!holdsLease(leaseToken) || (row.status !== "processing" && row.status !== "reconciling")) return null;
                    progressWrites.push(step);
                    const stages = ["client-started", "info-inserted", "creating", "sent"];
                    if (stages.indexOf(detail ?? "") > stages.indexOf(row.progressDetail ?? "")) row.progressDetail = detail!;
                    row.progressStep = step;
                    return toEntity();
                }),
                scheduleRetry: jest.fn(async (_id: string, leaseToken: string, nextAttemptAt: Date, errorCode: string) => {
                    if (!holdsLease(leaseToken) || row.status !== "processing") return null;
                    retries.push({ delayMs: nextAttemptAt.getTime() - Date.now(), errorCode });
                    row.status = "queued";
                    row.nextAttemptAt = nextAttemptAt;
                    row.lastErrorCode = errorCode;
                    row.leaseToken = null;
                    return toEntity();
                }),
                markReconciling: jest.fn(async (_id: string, leaseToken: string, step?: string) => {
                    if (!holdsLease(leaseToken)) return null;
                    row.status = "reconciling";
                    row.progressStep = step ?? "reconciling";
                    return toEntity();
                }),
                markFailed: jest.fn(async (_id: string, leaseToken: string, errorCode: string) => {
                    if (!holdsLease(leaseToken)) return null;
                    row.status = "failed";
                    row.lastErrorCode = errorCode;
                    return toEntity();
                }),
                markRequiresAttention: jest.fn(async (_id: string, leaseToken: string, errorCode: string) => {
                    if (!holdsLease(leaseToken)) return null;
                    row.status = "requires_attention";
                    row.lastErrorCode = errorCode;
                    return toEntity();
                }),
                markCompleted: jest.fn(async () => null),
            };
            return { repository, row, progressWrites, retries };
        }

        function failNonAmbiguously(...steps: Array<"client-started" | "info-inserted">) {
            return jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                for (const step of steps) await onProgress?.(step);
                return { ok: false, reason: "editor timeout", fallbackHint: "iframe", durationMs: 1 };
            });
        }

        beforeEach(() => {
            jest.useFakeTimers();
            jest.setSystemTime(new Date("2026-10-28T00:00:00Z"));
        });

        it("retries an authorized attempt that only emitted pre-send steps and leaves dispatch_authorized, not creating", async () => {
            const fake = createFakeRepository();
            const { worker, reconciliation } = buildWorker({
                repository: fake.repository as never,
                dispatch: { execute: failNonAmbiguously("client-started", "info-inserted") },
            });

            await worker.processDueJobs();

            expect(fake.row.status).toBe("queued");
            expect(fake.row.progressStep).toBe("dispatch_authorized");
            expect(fake.retries).toEqual([{ delayMs: 60_000, errorCode: "HEADLESS_CREATE_PRE_SEND_FAILURE" }]);
            expect(fake.repository.markReconciling).not.toHaveBeenCalled();
            expect(reconciliation.reconcile).not.toHaveBeenCalled();
        });

        it("re-authorizes the retried attempt, and a transient authorization failure on it retries at 5 minutes", async () => {
            const fake = createFakeRepository({ authorizeThrowsOn: new Set([2]) });
            const execute = failNonAmbiguously("client-started");
            const { worker } = buildWorker({
                repository: fake.repository as never,
                dispatch: { execute },
            });

            await worker.processDueJobs();
            expect(fake.retries.map((retry) => retry.delayMs)).toEqual([60_000]);
            expect(fake.row.progressStep).toBe("dispatch_authorized");

            // Attempt 2 is not claimable until the 1 minute delay has passed.
            await worker.processDueJobs();
            expect(fake.row.attempts).toBe(1);
            jest.setSystemTime(Date.now() + 60_000);
            await worker.processDueJobs();

            expect(fake.row.attempts).toBe(2);
            expect(execute).toHaveBeenCalledTimes(1);
            expect(fake.retries).toEqual([
                { delayMs: 60_000, errorCode: "HEADLESS_CREATE_PRE_SEND_FAILURE" },
                { delayMs: 5 * 60_000, errorCode: "SERVICE_RECORD_REVISION_AUTHORIZATION_FAILURE" },
            ]);
            expect(fake.row.status).toBe("queued");
            expect(fake.repository.markRequiresAttention).not.toHaveBeenCalled();
            expect(fake.repository.markReconciling).not.toHaveBeenCalled();

            // Attempt 3 authorizes again over the dispatch_authorized marker the
            // earlier attempt left (no dispatch_already_claimed) and runs the provider.
            jest.setSystemTime(Date.now() + 5 * 60_000);
            await worker.processDueJobs();
            expect(fake.row.attempts).toBe(3);
            expect(execute).toHaveBeenCalledTimes(2);
            expect(fake.retries[2]).toEqual({ delayMs: 15 * 60_000, errorCode: "HEADLESS_CREATE_PRE_SEND_FAILURE" });
        });

        it("re-authorizes over a leftover dispatch_authorized marker on the next attempt", async () => {
            const fake = createFakeRepository();
            const { worker } = buildWorker({
                repository: fake.repository as never,
                dispatch: { execute: failNonAmbiguously("client-started") },
            });

            await worker.processDueJobs();
            jest.setSystemTime(Date.now() + 60_000);
            await worker.processDueJobs();

            const results = await Promise.all(fake.repository.authorizeForDispatch.mock.results.map((result) => result.value));
            expect(results).toEqual([{ kind: "allow" }, { kind: "allow" }]);
            expect(fake.row.attempts).toBe(2);
        });

        it("exhausts four pre-send failures into failed / PRE_SEND_RETRY_EXHAUSTED with a notification and never reconciles", async () => {
            const fake = createFakeRepository();
            const { worker, notificationService, reconciliation } = buildWorker({
                repository: fake.repository as never,
                dispatch: { execute: failNonAmbiguously("client-started", "info-inserted") },
            });

            for (const delayMs of [60_000, 5 * 60_000, 15 * 60_000]) {
                await worker.processDueJobs();
                expect(fake.row.status).toBe("queued");
                expect(fake.retries.at(-1)?.delayMs).toBe(delayMs);
                jest.setSystemTime(Date.now() + delayMs);
            }
            await worker.processDueJobs();

            expect(fake.row.attempts).toBe(4);
            expect(fake.row.status).toBe("failed");
            expect(fake.row.lastErrorCode).toBe("PRE_SEND_RETRY_EXHAUSTED");
            expect(fake.repository.markFailed).toHaveBeenCalledWith(
                expect.any(String),
                expect.any(String),
                "PRE_SEND_RETRY_EXHAUSTED",
            );
            expect(fake.repository.markReconciling).not.toHaveBeenCalled();
            expect(reconciliation.reconcile).not.toHaveBeenCalled();
            await Promise.resolve();
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(1);
            expect(fake.progressWrites.every((step) => step === "dispatch_authorized")).toBe(true);
            expect(fake.row.progressDetail).toBe("info-inserted");
        });

        it("keeps the fence up for the whole attempt: every progress write and heartbeat persists dispatch_authorized", async () => {
            const fake = createFakeRepository();
            let finish!: (value: unknown) => void;
            const gate = new Promise((resolve) => {
                finish = resolve;
            });
            const { worker } = buildWorker({
                repository: fake.repository as never,
                dispatch: {
                    execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                        await onProgress?.("client-started");
                        await onProgress?.("info-inserted");
                        return gate;
                    }),
                },
            });

            const processing = worker.processDueJobs();
            for (let tick = 0; tick < 20 && fake.progressWrites.length < 2; tick += 1) await Promise.resolve();
            jest.advanceTimersByTime(30_000);
            await Promise.resolve();
            await Promise.resolve();

            expect(fake.progressWrites).toEqual(["dispatch_authorized", "dispatch_authorized", "dispatch_authorized"]);
            expect(fake.row.progressStep).toBe("dispatch_authorized");
            expect(fake.repository.updateProgress.mock.calls.map(call => [call[2], call[4]])).toEqual([
                ["dispatch_authorized", "client-started"], ["dispatch_authorized", "info-inserted"], ["dispatch_authorized", "info-inserted"],
            ]);
            expect(fake.row.progressDetail).toBe("info-inserted");

            finish({ ok: false, reason: "editor timeout", fallbackHint: "iframe", durationMs: 1 });
            await processing;
            expect(fake.row.status).toBe("queued");
            expect(fake.row.progressDetail).toBe("info-inserted");
        });

        it("reconciles and never retries when persisting the creating step fails, before the click can run", async () => {
            const fake = createFakeRepository();
            let clicked = false;
            const baseUpdate = fake.repository.updateProgress.getMockImplementation()!;
            fake.repository.updateProgress.mockImplementation(async (id, lease, step) => {
                if (step === "creating") throw new Error("database unavailable");
                return baseUpdate(id, lease, step);
            });
            const { worker } = buildWorker({
                repository: fake.repository as never,
                dispatch: {
                    execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                        await onProgress?.("client-started");
                        // The gate awaits `creating` before it clicks 전송: a rejection aborts the click.
                        await onProgress?.("creating");
                        clicked = true;
                        return { ok: true, documentId: "doc-1", durationMs: 1 };
                    }),
                },
            });

            await worker.processDueJobs();

            expect(clicked).toBe(false);
            expect(fake.repository.scheduleRetry).not.toHaveBeenCalled();
            expect(fake.repository.markReconciling).toHaveBeenCalledWith(expect.any(String), expect.any(String), "creating");
            expect(fake.row.status).toBe("reconciling");
        });

        it("reconciles and never retries an attempt that emitted creating and then failed; the next authorization is refused", async () => {
            const fake = createFakeRepository();
            const { worker } = buildWorker({
                repository: fake.repository as never,
                dispatch: {
                    execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                        await onProgress?.("client-started");
                        await onProgress?.("creating");
                        return { ok: false, reason: "browser disconnected", durationMs: 1 };
                    }),
                },
            });

            await worker.processDueJobs();

            expect(fake.repository.scheduleRetry).not.toHaveBeenCalled();
            expect(fake.row.status).toBe("reconciling");
            expect(fake.row.progressStep).toBe("creating");
            expect(fake.progressWrites).toEqual(["dispatch_authorized", "creating"]);

            // A row carrying real send evidence can never be authorized again.
            for (const step of ["creating", "sent"]) {
                fake.row.status = "processing";
                fake.row.progressStep = step;
                await expect(fake.repository.authorizeForDispatch({ leaseToken: fake.row.leaseToken! }))
                    .resolves.toEqual({ kind: "lost", reason: "dispatch_already_claimed" });
            }
        });

        it("never lets dispatch_authorized overwrite creating or sent through progress writes or the heartbeat", async () => {
            const fake = createFakeRepository();
            let finish!: (value: unknown) => void;
            const gate = new Promise((resolve) => {
                finish = resolve;
            });
            const { worker } = buildWorker({
                repository: fake.repository as never,
                dispatch: {
                    execute: jest.fn().mockImplementation(async (_branchId, { onProgress }) => {
                        await onProgress?.("client-started");
                        await onProgress?.("creating");
                        await onProgress?.("info-inserted");
                        await onProgress?.("sent");
                        await onProgress?.("client-started");
                        return gate;
                    }),
                },
            });

            const processing = worker.processDueJobs();
            for (let tick = 0; tick < 40 && fake.progressWrites.length < 6; tick += 1) await Promise.resolve();
            jest.advanceTimersByTime(30_000);
            await Promise.resolve();
            await Promise.resolve();

            expect(fake.progressWrites).toEqual([
                "dispatch_authorized",
                "creating",
                "creating",
                "sent",
                "sent",
                "sent",
            ]);
            finish({ ok: true, documentId: "doc-1", durationMs: 1 });
            await processing;
        });

        it("reconciles a job recovered from a crash that left dispatch_authorized", async () => {
            const recovered = job({ status: "reconciling", progressStep: "dispatch_authorized" });
            const { worker, reconciliation, repository } = buildWorker({
                repository: { recoverStale: jest.fn().mockResolvedValue([recovered]) },
            });

            await worker.processDueJobs();

            expect(reconciliation.reconcile).toHaveBeenCalledWith(recovered, workerPrincipal);
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
        });
    });
});

function initialFinalizationJob(overrides: Partial<EformsignDocumentJobEntity> = {}) {
    const revisionId = "00000000-0000-4000-8000-000000000021";
    const requestKey = `service-record-initial-finalization:${revisionId}`;
    return job({ source: "auto_finalize", requestKey, payload: {
        kind: "service_record_revision", generationKind: "INITIAL_FINALIZATION", revisionId, revisionNumber: 1,
        generation: "generation-1", documentStateId: "state-1", documentVersion: 3, snapshotReference: requestKey,
        context: { branchId, clientId: 7, serviceRecordCaseId: "00000000-0000-4000-8000-000000000020",
            revisionId, revisionNumber: 1, businessFingerprint: "b".repeat(64), plannedSessionCount: 1,
            plannedSessionDates: [{ sessionIndex: 1, serviceDate: "2026-08-13" }],
            documentSyncStatus: "capability_unverified", lifecycleStatus: "READY_TO_FINALIZE", formVersion: 1 },
        immutablePayload: { generation: "generation-1" }, payloadFingerprint: "b".repeat(64),
        completeness: "complete", manualReviewRequired: true,
    }, ...overrides });
}

describe("INITIAL finalization worker authorization", () => {
    it("passes the stored context to the repository and renders pending INITIAL only after allow", async () => {
        const claimed = initialFinalizationJob();
        const { worker, repository, revisionGenerator } = buildWorker({ repository: {
            claimDue: jest.fn().mockResolvedValue([claimed]),
        } });
        await worker.processDueJobs();
        expect(repository.authorizeForDispatch).toHaveBeenCalledWith({ jobId: claimed.id, leaseToken: claimed.leaseToken,
            expectedContext: claimed.payload!["context"] });
        expect(revisionGenerator.executeRevision).toHaveBeenCalledWith(expect.objectContaining({
            generationKind: "INITIAL_FINALIZATION", documentSyncStatus: "pending", snapshotReference: claimed.requestKey,
        }), workerPrincipal);
        expect(repository.markCompleted).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "revision-document-1");
    });
    it("keeps a repository stale reason and makes no renderer call", async () => {
        const claimed = initialFinalizationJob();
        const { worker, repository, revisionGenerator } = buildWorker({ repository: {
            claimDue: jest.fn().mockResolvedValue([claimed]),
            authorizeForDispatch: jest.fn().mockResolvedValue({ kind: "stale", reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED" }),
        } });
        await worker.processDueJobs();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED");
        expect(revisionGenerator.executeRevision).not.toHaveBeenCalled();
    });
    it.each([{ requestKey: "wrong" }, { source: "staff" as const }, { documentId: "doc-1" }])(
        "refuses a mismatched INITIAL identity %# before the repository", async (change) => {
            const claimed = initialFinalizationJob(change);
            const { worker, repository, revisionGenerator } = buildWorker({ repository: { claimDue: jest.fn().mockResolvedValue([claimed]) } });
            await worker.processDueJobs();
            expect(repository.authorizeForDispatch).not.toHaveBeenCalled();
            expect(revisionGenerator.executeRevision).not.toHaveBeenCalled();
            expect(repository.markRequiresAttention).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED");
        },
    );
    it("does not treat an INITIAL prefix as permission for REVISION_SNAPSHOT", async () => {
        const initial = initialFinalizationJob();
        const claimed = initialFinalizationJob({ payload: { ...initial.payload, generationKind: "REVISION_SNAPSHOT" } });
        const { worker, repository, revisionGenerator } = buildWorker({ repository: { claimDue: jest.fn().mockResolvedValue([claimed]) } });
        await worker.processDueJobs();
        expect(repository.authorizeForDispatch).not.toHaveBeenCalled();
        expect(revisionGenerator.executeRevision).not.toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "SERVICE_RECORD_REVISION_MANUAL_REVIEW_REQUIRED");
    });
    it("reconciles a renderer failure as manual review without automatic retry", async () => {
        const claimed = initialFinalizationJob();
        const { worker, repository, reconciliation } = buildWorker({ repository: {
            claimDue: jest.fn().mockResolvedValue([claimed]),
            markReconciling: jest.fn().mockResolvedValue(initialFinalizationJob({ status: "reconciling", progressStep: "creating" })),
        }, revisionGenerator: { executeRevision: jest.fn().mockRejectedValue(new Error("generation failed")) } });
        await worker.processDueJobs();
        expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "creating");
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "SERVICE_RECORD_REVISION_MANUAL_REVIEW_REQUIRED");
        expect(repository.scheduleRetry).not.toHaveBeenCalled();
        expect(reconciliation.reconcile).not.toHaveBeenCalled();
    });
    it("keeps a recovered genuine INITIAL reconciliation in manual review", async () => {
        const recovered = initialFinalizationJob({ status: "reconciling", progressStep: "creating" });
        const { worker, repository, clientRepository, reconciliation } = buildWorker({ repository: { recoverStale: jest.fn().mockResolvedValue([recovered]) } });
        await worker.processDueJobs();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(recovered.id, recovered.leaseToken, "SERVICE_RECORD_REVISION_MANUAL_REVIEW_REQUIRED");
        expect(clientRepository.findById).not.toHaveBeenCalled();
        expect(reconciliation.reconcile).not.toHaveBeenCalled();
    });
});

describe("nightly contract auto-finalization", () => {
    const FINALIZE_JOB = {
        jobType: "finalize_document",
        documentId: "doc-auto",
        activeKey: "finalize:doc-auto",
        payload: { documentId: "doc-auto", prefillEndDate: "2026-08-10" },
    } as const;
    const COMPLETED = { ok: true, completed: true, durationMs: 1 };
    const ADVANCED = { ok: true, completed: false, durationMs: 1 };
    const REFUSAL = {
        ok: false,
        reason: "not_provider_step",
        fallbackHint: "iframe",
        durationMs: 1,
        code: "DOCUMENT_FINALIZE_FAILED",
        outcome: "NOT_APPLIED",
        recovery: { action: "NONE", retry: { mode: "NEVER" } },
    };
    const PRE_SEND_FAILURE = "HEADLESS_FINALIZE_PRE_SEND_FAILURE";

    it("requires the live provider step for the nightly job", async () => {
        const claimed = job({ ...FINALIZE_JOB, source: "auto_finalize" });
        const { worker, finalize } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            finalize: { execute: jest.fn().mockResolvedValue(COMPLETED) },
        });

        await worker.processDueJobs();

        expect(finalize.execute).toHaveBeenCalledWith(expect.objectContaining({
            documentId: "doc-auto",
            requireProviderStep: true,
        }), workerPrincipal);
    });

    it("omits the provider-step requirement for a staff job", async () => {
        const claimed = job(FINALIZE_JOB);
        const { worker, finalize } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            finalize: { execute: jest.fn().mockResolvedValue(COMPLETED) },
        });

        await worker.processDueJobs();

        expect(finalize.execute).toHaveBeenCalledTimes(1);
        expect(finalize.execute.mock.calls[0]![0]).not.toHaveProperty("requireProviderStep");
    });

    it("schedules a pre-send retry when the first step is refused", async () => {
        const claimed = job({ ...FINALIZE_JOB, source: "auto_finalize" });
        const { worker, repository, finalize, reconciliation } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            finalize: { execute: jest.fn().mockResolvedValue(REFUSAL) },
        });

        await worker.processDueJobs();

        expect(finalize.execute).toHaveBeenCalledTimes(1);
        expect(repository.scheduleRetry).toHaveBeenCalledTimes(1);
        expect(repository.scheduleRetry.mock.calls[0]![3]).toBe(PRE_SEND_FAILURE);
        expect(repository.markReconciling).not.toHaveBeenCalled();
        expect(reconciliation.reconcile).not.toHaveBeenCalled();
    });

    it("reports retry exhaustion as a failed nightly job when the first step is refused", async () => {
        const claimed = job({ ...FINALIZE_JOB, source: "auto_finalize", attempts: 4 });
        const failed = job({ ...claimed, status: "failed", autoFinalizeOutcomeAttempts: 3 });
        const reason = "PRE_SEND_RETRY_EXHAUSTED";
        const { worker, repository, finalize, autoFinalizeScheduler } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([claimed]),
                markFailed: jest.fn().mockResolvedValue(failed),
            },
            finalize: { execute: jest.fn().mockResolvedValue(REFUSAL) },
        });

        await worker.processDueJobs();

        expect(finalize.execute).toHaveBeenCalledTimes(1);
        expect(repository.markFailed).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, reason);
        expect(autoFinalizeScheduler.recordTerminalFailure).toHaveBeenCalledTimes(1);
        expect(autoFinalizeScheduler.recordTerminalFailure).toHaveBeenCalledWith("doc-auto", reason, 3);
        expect(autoFinalizeScheduler.recordParked).not.toHaveBeenCalled();
    });

    // A 문서 수정 can move the end date after the job was queued, and completion cannot be
    // undone, so the queued date is not trusted by a run that has sent nothing yet.
    describe("a nightly job that has not sent anything", () => {
        const retried = (overrides: Partial<EformsignDocumentJobEntity> = {}) => job({
            ...FINALIZE_JOB,
            source: "auto_finalize",
            attempts: 2,
            lastErrorCode: "OPERATION_IN_PROGRESS",
            ...overrides,
        });
        const run = (claimed: EformsignDocumentJobEntity) => buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            finalize: { execute: jest.fn().mockResolvedValue(COMPLETED) },
        });

        it("completes with the date that is due now", async () => {
            const built = run(retried());
            built.autoFinalizeScheduler.findDueEndDate.mockResolvedValue("2026-08-07");

            await built.worker.processDueJobs();

            expect(built.autoFinalizeScheduler.findDueEndDate).toHaveBeenCalledWith("doc-auto");
            expect(built.finalize.execute).toHaveBeenCalledWith(
                expect.objectContaining({ prefillEndDate: "2026-08-07" }),
                workerPrincipal,
            );
        });

        it("ends without sending, counting or alerting when the contract is no longer due", async () => {
            const claimed = retried();
            const built = run(claimed);
            built.autoFinalizeScheduler.findDueEndDate.mockResolvedValue(null);

            await built.worker.processDueJobs();

            expect(built.finalize.execute).not.toHaveBeenCalled();
            expect(built.repository.markNoLongerDue).toHaveBeenCalledWith(claimed.id, claimed.leaseToken);
            expect(built.repository.markFailed).not.toHaveBeenCalled();
            expect(built.repository.markCompleted).not.toHaveBeenCalled();
            expect(built.repository.scheduleRetry).not.toHaveBeenCalled();
            expect(built.autoFinalizeScheduler.recordTerminalFailure).not.toHaveBeenCalled();
            expect(built.autoFinalizeScheduler.recordParked).not.toHaveBeenCalled();
        });

        it("retries, without sending, when the due date cannot be read", async () => {
            const built = run(retried());
            built.autoFinalizeScheduler.findDueEndDate.mockRejectedValue(new Error("db down"));

            await built.worker.processDueJobs();

            expect(built.finalize.execute).not.toHaveBeenCalled();
            expect(built.repository.markNoLongerDue).not.toHaveBeenCalled();
            expect(built.repository.scheduleRetry).toHaveBeenCalledTimes(1);
        });

        it("is checked on its first run too, since an edit can finish before the claim", async () => {
            const claimed = retried({ attempts: 1, lastErrorCode: null });
            const built = run(claimed);
            built.autoFinalizeScheduler.findDueEndDate.mockResolvedValue(null);

            await built.worker.processDueJobs();

            expect(built.finalize.execute).not.toHaveBeenCalled();
            expect(built.repository.markNoLongerDue).toHaveBeenCalledWith(claimed.id, claimed.leaseToken);
        });

        it.each(["creating", "sent"])(
            "is not checked or ended once the job has sent (%s), and reconciles as before",
            async (progressStep) => {
                const claimed = retried({ progressStep });
                const built = buildWorker({
                    repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
                    finalize: {
                        execute: jest.fn().mockResolvedValue({ ...REFUSAL, reason: "headless_timeout", outcome: "UNKNOWN" }),
                    },
                });
                built.autoFinalizeScheduler.findDueEndDate.mockResolvedValue(null);

                await built.worker.processDueJobs();

                expect(built.autoFinalizeScheduler.findDueEndDate).not.toHaveBeenCalled();
                expect(built.repository.markNoLongerDue).not.toHaveBeenCalled();
                expect(built.finalize.execute).toHaveBeenCalledWith(
                    expect.objectContaining({ prefillEndDate: "2026-08-10" }),
                    workerPrincipal,
                );
                expect(built.repository.markReconciling).toHaveBeenCalledWith(
                    claimed.id, claimed.leaseToken, progressStep,
                );
                expect(built.repository.scheduleRetry).not.toHaveBeenCalled();
            },
        );

        it("keeps the date the staff chose for a staff job", async () => {
            const built = run(retried({ source: "staff" }));

            await built.worker.processDueJobs();

            expect(built.autoFinalizeScheduler.findDueEndDate).not.toHaveBeenCalled();
            expect(built.finalize.execute).toHaveBeenCalledWith(
                expect.objectContaining({ prefillEndDate: "2026-08-10" }),
                workerPrincipal,
            );
        });
    });

    // A 문서 수정 holds the finalize lock and can change the start date the end date is checked
    // against, so a job can meet both refusals, in either order.
    describe("a 문서 수정 and a refused end date on one document", () => {
        const CAUSE_CODE = "END_DATE_BEFORE_CONTRACT_START";
        const HELD_BY_EDIT = {
            ...REFUSAL,
            reason: "operation_in_progress",
            fallbackHint: "manual_check",
            code: "DOCUMENT_FINALIZE_IN_PROGRESS",
            heldByReviewEdit: true,
        };
        const END_BEFORE_START = {
            ...REFUSAL,
            reason: "end_date_before_contract_start",
            code: "CONTRACT_END_DATE_BEFORE_START",
        };

        it.each(["staff", "auto_finalize"] as const)(
            "retries a %s job behind the edit, then closes it on the refusal",
            async (source) => {
                const first = job({ ...FINALIZE_JOB, source, attempts: 1 });
                const second = job({ ...FINALIZE_JOB, source, attempts: 2 });
                const failed = job({ ...second, status: "failed", lastErrorCode: CAUSE_CODE });
                const { worker, repository, reconciliation } = buildWorker({
                    repository: {
                        claimDue: jest.fn()
                            .mockResolvedValueOnce([first])
                            .mockResolvedValueOnce([second])
                            .mockResolvedValue([]),
                        markFailed: jest.fn().mockResolvedValue(failed),
                    },
                    finalize: {
                        execute: jest.fn().mockResolvedValueOnce(HELD_BY_EDIT).mockResolvedValue(END_BEFORE_START),
                    },
                });

                await worker.processDueJobs();
                expect(repository.scheduleRetry).toHaveBeenCalledTimes(1);
                expect(repository.markFailed).not.toHaveBeenCalled();

                await worker.processDueJobs();
                expect(repository.scheduleRetry).toHaveBeenCalledTimes(1);
                expect(repository.markFailed).toHaveBeenCalledWith(second.id, second.leaseToken, CAUSE_CODE);
                expect(reconciliation.reconcile).not.toHaveBeenCalled();
            },
        );

        it("lets the corrected submission after a refusal wait for an edit and then complete", async () => {
            const refused = job({ ...FINALIZE_JOB, attempts: 1 });
            const corrected = job({
                ...FINALIZE_JOB,
                id: "00000000-0000-0000-0000-000000000009",
                payload: { documentId: "doc-auto", prefillEndDate: "2026-08-20" },
            });
            const { worker, repository, finalize, reconciliation } = buildWorker({
                repository: {
                    claimDue: jest.fn()
                        .mockResolvedValueOnce([refused])
                        .mockResolvedValueOnce([corrected])
                        .mockResolvedValueOnce([corrected])
                        .mockResolvedValue([]),
                    markFailed: jest.fn().mockResolvedValue(
                        job({ ...refused, status: "failed", lastErrorCode: CAUSE_CODE }),
                    ),
                },
                finalize: {
                    execute: jest.fn()
                        .mockResolvedValueOnce(END_BEFORE_START)
                        .mockResolvedValueOnce(HELD_BY_EDIT)
                        .mockResolvedValue(COMPLETED),
                },
            });

            await worker.processDueJobs();
            await worker.processDueJobs();
            expect(repository.markFailed).toHaveBeenCalledTimes(1);
            expect(repository.scheduleRetry).toHaveBeenCalledTimes(1);
            expect(repository.scheduleRetry.mock.calls[0]![0]).toBe(corrected.id);

            await worker.processDueJobs();
            expect(finalize.execute).toHaveBeenCalledTimes(3);
            expect(repository.markCompleted).toHaveBeenCalledWith(corrected.id, corrected.leaseToken, "doc-auto");
            expect(reconciliation.reconcile).not.toHaveBeenCalled();
        });
    });

    describe("an end date before the contract start", () => {
        const CAUSE_CODE = "END_DATE_BEFORE_CONTRACT_START";
        const END_BEFORE_START = {
            ...REFUSAL,
            reason: "end_date_before_contract_start",
            code: "CONTRACT_END_DATE_BEFORE_START",
        };

        it("fails the nightly job on the first attempt with its own code, never retrying or reconciling", async () => {
            const claimed = job({ ...FINALIZE_JOB, source: "auto_finalize", attempts: 1 });
            const failed = job({ ...claimed, status: "failed", lastErrorCode: CAUSE_CODE, autoFinalizeOutcomeAttempts: 1 });
            const { worker, repository, finalize, reconciliation, autoFinalizeScheduler } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markFailed: jest.fn().mockResolvedValue(failed),
                },
                finalize: { execute: jest.fn().mockResolvedValue(END_BEFORE_START) },
            });

            await worker.processDueJobs();

            expect(finalize.execute).toHaveBeenCalledTimes(1);
            expect(repository.markFailed).toHaveBeenCalledTimes(1);
            expect(repository.markFailed).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, CAUSE_CODE);
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(repository.markReconciling).not.toHaveBeenCalled();
            expect(reconciliation.reconcile).not.toHaveBeenCalled();
            // The nightly attempt accounting and its staff notification keep their path,
            // now carrying the cause code instead of a generic one.
            expect(autoFinalizeScheduler.recordTerminalFailure).toHaveBeenCalledWith("doc-auto", CAUSE_CODE, 1);
            expect(autoFinalizeScheduler.recordParked).not.toHaveBeenCalled();
        });

        it("also fails when an earlier step of the same run already advanced the document", async () => {
            const claimed = job({ ...FINALIZE_JOB, source: "auto_finalize", attempts: 1 });
            const failed = job({ ...claimed, status: "failed", lastErrorCode: CAUSE_CODE });
            const execute = jest.fn()
                .mockImplementationOnce(async (params: { onProgress?: (step: string) => Promise<void> }) => {
                    await params.onProgress?.("creating");
                    await params.onProgress?.("sent");
                    return ADVANCED;
                })
                .mockResolvedValueOnce(END_BEFORE_START);
            const { worker, repository, reconciliation } = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    markFailed: jest.fn().mockResolvedValue(failed),
                },
                finalize: { execute },
            });

            await worker.processDueJobs();

            expect(execute).toHaveBeenCalledTimes(2);
            expect(repository.markFailed).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, CAUSE_CODE);
            expect(repository.markReconciling).not.toHaveBeenCalled();
            expect(reconciliation.reconcile).not.toHaveBeenCalled();
        });

        it("does not take this path for a refusal that is not NOT_APPLIED", async () => {
            const claimed = job({ ...FINALIZE_JOB, source: "auto_finalize", attempts: 1 });
            const { worker, repository } = buildWorker({
                repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
                finalize: { execute: jest.fn().mockResolvedValue({ ...END_BEFORE_START, outcome: "UNKNOWN" }) },
            });

            await worker.processDueJobs();

            expect(repository.markFailed).not.toHaveBeenCalledWith(claimed.id, claimed.leaseToken, CAUSE_CODE);
        });
    });

    it.each([
        { source: "auto_finalize", transition: "moved", reason: "PROVIDER_STATE_UNFINISHED" },
        { source: "auto_finalize", transition: "moved", reason: undefined },
        { source: "auto_finalize", transition: "lost", reason: "PROVIDER_STATE_UNFINISHED" },
        { source: "auto_finalize", transition: "absent", reason: "PROVIDER_STATE_UNFINISHED" },
        { source: "staff", transition: "moved", reason: "PROVIDER_STATE_UNFINISHED" },
    ] as const)("reports only newly parked nightly jobs after reconciliation ($source, $transition, $reason)", async ({
        source, transition, reason,
    }) => {
        const claimed = job({ ...FINALIZE_JOB, source });
        const reconciling = job({ ...claimed, status: "reconciling" });
        const attention = job({ ...claimed, status: "requires_attention", autoFinalizeOutcomeAttempts: 1 });
        const transitioned = transition === "moved" ? attention : transition === "lost" ? null : undefined;
        const { worker, reconciliation, autoFinalizeScheduler } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([claimed]),
                markReconciling: jest.fn().mockResolvedValue(reconciling),
            },
            finalize: { execute: jest.fn().mockResolvedValue({
                ...REFUSAL,
                reason: "dispatch_uncertain_manual_reconciliation_required",
                fallbackHint: "manual_check",
            }) },
            reconciliation: { reconcile: jest.fn().mockResolvedValue({
                status: "requires_attention", reason, recordedAttempts: 1, transitioned,
            }) },
        });

        await worker.processDueJobs();

        expect(reconciliation.reconcile).toHaveBeenCalledWith(reconciling, workerPrincipal);
        if (source === "auto_finalize" && transitioned) {
            expect(autoFinalizeScheduler.recordParked).toHaveBeenCalledTimes(1);
            expect(autoFinalizeScheduler.recordParked).toHaveBeenCalledWith(
                "doc-auto", reason ?? "RECONCILIATION_REQUIRES_ATTENTION",
            );
        } else {
            expect(autoFinalizeScheduler.recordParked).not.toHaveBeenCalled();
        }
        expect(autoFinalizeScheduler.recordTerminalFailure).not.toHaveBeenCalled();
    });

    it("reports a nightly job parked for an invalid finalize payload", async () => {
        const claimed = job({ ...FINALIZE_JOB, source: "auto_finalize", payload: { documentId: "" } });
        const attention = job({ ...claimed, status: "requires_attention" });
        const reason = "INVALID_FINALIZE_JOB_PAYLOAD";
        const { worker, repository, finalize, autoFinalizeScheduler } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([claimed]),
                markRequiresAttention: jest.fn().mockResolvedValue(attention),
            },
        });

        await worker.processDueJobs();

        expect(finalize.execute).not.toHaveBeenCalled();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, reason);
        expect(autoFinalizeScheduler.recordParked).toHaveBeenCalledTimes(1);
        expect(autoFinalizeScheduler.recordParked).toHaveBeenCalledWith("doc-auto", reason);
        expect(autoFinalizeScheduler.recordTerminalFailure).not.toHaveBeenCalled();
    });

    it.each(["auto_finalize", "staff"] as const)(
        "reports a reconciliation ownership refusal only for nightly jobs (%s)",
        async (source) => {
            const recovered = job({ ...FINALIZE_JOB, source, status: "reconciling" });
            const attention = job({ ...recovered, status: "requires_attention" });
            const reason = "JOB_TARGET_NOT_OWNED_BY_BRANCH";
            const { worker, repository, reconciliation, eformsignDocRepository, autoFinalizeScheduler } = buildWorker({
                repository: {
                    recoverStale: jest.fn().mockResolvedValue([recovered]),
                    markRequiresAttention: jest.fn().mockResolvedValue(attention),
                },
            });
            eformsignDocRepository.findByDocumentId.mockResolvedValue(null);

            await worker.processDueJobs();

            expect(eformsignDocRepository.findByDocumentId).toHaveBeenCalledWith(branchId, "doc-auto");
            expect(repository.markRequiresAttention).toHaveBeenCalledWith(recovered.id, recovered.leaseToken, reason);
            expect(reconciliation.reconcile).not.toHaveBeenCalled();
            if (source === "auto_finalize") {
                expect(autoFinalizeScheduler.recordParked).toHaveBeenCalledTimes(1);
                expect(autoFinalizeScheduler.recordParked).toHaveBeenCalledWith("doc-auto", reason);
            } else {
                expect(autoFinalizeScheduler.recordParked).not.toHaveBeenCalled();
            }
            expect(autoFinalizeScheduler.recordTerminalFailure).not.toHaveBeenCalled();
        },
    );

    it("requires the live provider step on each pass through consecutive steps", async () => {
        const claimed = job({ ...FINALIZE_JOB, source: "auto_finalize" });
        const { worker, finalize } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            finalize: { execute: jest.fn().mockResolvedValueOnce(ADVANCED).mockResolvedValueOnce(COMPLETED) },
        });

        await worker.processDueJobs();

        expect(finalize.execute).toHaveBeenCalledTimes(2);
        expect(finalize.execute.mock.calls.map(([params]) => params.requireProviderStep)).toEqual([true, true]);
    });

    function advanceThenFail(reason: string) {
        return jest.fn()
            .mockImplementationOnce(async ({ onProgress }) => {
                await onProgress("creating");
                await onProgress("sent");
                return ADVANCED;
            })
            .mockResolvedValueOnce({ ...REFUSAL, reason });
    }

    it("records and reports a terminal failure when a subsequent step is refused", async () => {
        mockSentryCapture.mockClear();
        const claimed = job({ ...FINALIZE_JOB, source: "auto_finalize" });
        const failed = job({
            source: "auto_finalize",
            jobType: "finalize_document",
            documentId: "doc-auto",
            activeKey: "finalize:doc-auto",
            status: "failed",
            lastErrorCode: PRE_SEND_FAILURE,
            autoFinalizeOutcomeAttempts: 3,
        });
        const { worker, repository, finalize, reconciliation, autoFinalizeScheduler } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([claimed]),
                markFailed: jest.fn().mockResolvedValue(failed),
            },
            finalize: { execute: advanceThenFail("not_provider_step") },
        });

        await worker.processDueJobs();

        expect(finalize.execute).toHaveBeenCalledTimes(2);
        expect(repository.markFailed).toHaveBeenCalledTimes(1);
        expect(repository.markFailed).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, PRE_SEND_FAILURE);
        expect(autoFinalizeScheduler.recordTerminalFailure).toHaveBeenCalledTimes(1);
        expect(autoFinalizeScheduler.recordTerminalFailure).toHaveBeenCalledWith("doc-auto", PRE_SEND_FAILURE, 3);
        expect(autoFinalizeScheduler.recordParked).not.toHaveBeenCalled();
        expect(mockSentryCapture).toHaveBeenCalledTimes(1);
        expect(repository.scheduleRetry).not.toHaveBeenCalled();
        expect(repository.markReconciling).not.toHaveBeenCalled();
        expect(reconciliation.reconcile).not.toHaveBeenCalled();
    });

    it("reports a parked job if persisting a later provider-step refusal fails", async () => {
        const claimed = job({ ...FINALIZE_JOB, source: "auto_finalize" });
        const reconciling = job({ ...claimed, status: "reconciling", progressStep: "sent" });
        const attention = job({ ...reconciling, status: "requires_attention", autoFinalizeOutcomeAttempts: 1 });
        const reason = "PROVIDER_STATE_UNFINISHED";
        const { worker, repository, finalize, reconciliation, autoFinalizeScheduler } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([claimed]),
                markFailed: jest.fn().mockRejectedValueOnce(new Error("terminal write unavailable")),
                markReconciling: jest.fn().mockResolvedValue(reconciling),
            },
            finalize: { execute: advanceThenFail("not_provider_step") },
            reconciliation: { reconcile: jest.fn().mockResolvedValue({
                status: "requires_attention", reason, recordedAttempts: 1, transitioned: attention,
            }) },
        });

        await worker.processDueJobs();

        expect(finalize.execute).toHaveBeenCalledTimes(2);
        expect(repository.markFailed).toHaveBeenCalledTimes(1);
        expect(repository.markFailed).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, PRE_SEND_FAILURE);
        expect(repository.markReconciling).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "sent");
        expect(reconciliation.reconcile).toHaveBeenCalledWith(reconciling, workerPrincipal);
        expect(autoFinalizeScheduler.recordParked).toHaveBeenCalledTimes(1);
        expect(autoFinalizeScheduler.recordParked).toHaveBeenCalledWith("doc-auto", reason);
        expect(autoFinalizeScheduler.recordTerminalFailure).not.toHaveBeenCalled();
    });

    it("keeps reconciling a later failure with another reason after an earlier step was sent", async () => {
        const claimed = job({ ...FINALIZE_JOB, source: "auto_finalize" });
        const { worker, repository } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([claimed]) },
            finalize: { execute: advanceThenFail("boom") },
        });

        await worker.processDueJobs();

        expect(repository.markReconciling).toHaveBeenCalledTimes(1);
        expect(repository.markFailed).not.toHaveBeenCalled();
    });
});

describe("document-job worker Sentry coverage", () => {
    beforeEach(() => jest.clearAllMocks());
    afterEach(() => jest.restoreAllMocks());

    type TransitionWorker = {
        notifyTransition(value: EformsignDocumentJobEntity | null): void;
        notifyStaffFailure(value: EformsignDocumentJobEntity): Promise<void>;
    };

    it("captures a provider-state transition once and still notifies staff on both paths", () => {
        const { worker } = buildWorker();
        const target = worker as unknown as TransitionWorker;
        const notify = jest.spyOn(target, "notifyStaffFailure").mockResolvedValue(undefined);
        const transitioned = job({
            id: "00000000-0000-0000-0000-000000000201",
            status: "requires_attention", lastErrorCode: "PROVIDER_STATE_UNAVAILABLE",
            completedAt: new Date("2026-11-18T00:00:00Z"),
        });
        target.notifyTransition(transitioned);
        target.notifyTransition(transitioned);
        expect(mockSentryCapture).toHaveBeenCalledTimes(1);
        expect(Object.fromEntries(mockSentryScope.setTag.mock.calls)).toEqual({
            feature: "document-jobs", app: "backend", runtime: "node", handled: "true",
            operation: "create_document", "job.status": "requires_attention",
            "job.error_code": "PROVIDER_STATE_UNAVAILABLE",
        });
        expect(mockSentryScope.setFingerprint).toHaveBeenCalledWith([
            "document-jobs", "create_document", "requires_attention", "PROVIDER_STATE_UNAVAILABLE",
        ]);
        expect(mockSentryScope.setContext).toHaveBeenCalledWith("job", {
            jobId: transitioned.id, jobType: "create_document", status: "requires_attention",
            errorCode: "PROVIDER_STATE_UNAVAILABLE", attempts: 1,
        });
        expect(notify).toHaveBeenCalledTimes(2);
        expect(notify).toHaveBeenCalledWith(transitioned);
    });

    it("reports non-contract revision jobs and finalization jobs too", () => {
        const { worker } = buildWorker();
        const target = worker as unknown as TransitionWorker;
        jest.spyOn(target, "notifyStaffFailure").mockResolvedValue(undefined);
        target.notifyTransition(job({
            id: "00000000-0000-0000-0000-000000000202",
            payload: revisionOperationPayload(), requestKey: "service-record-revision",
            status: "failed", lastErrorCode: "ADOPTION_FAILED",
        }));
        target.notifyTransition(job({
            id: "00000000-0000-0000-0000-000000000203",
            jobType: "finalize_document", source: "auto_finalize", status: "failed",
        }));
        expect(mockSentryCapture).toHaveBeenCalledTimes(2);
        expect(mockSentryScope.setTag).toHaveBeenCalledWith("operation", "finalize_document");
    });

    it("reports a requeued job again when only its completion time changed", () => {
        const { worker } = buildWorker();
        const target = worker as unknown as TransitionWorker;
        jest.spyOn(target, "notifyStaffFailure").mockResolvedValue(undefined);
        const first = job({
            id: "00000000-0000-0000-0000-000000000205", status: "failed",
            lastErrorCode: "PRE_SEND_RETRY_EXHAUSTED", attempts: 1,
            completedAt: new Date("2026-11-18T00:00:00Z"),
        });
        target.notifyTransition(first);
        target.notifyTransition(job({ ...first, completedAt: new Date("2026-11-18T00:01:00Z") }));
        expect(mockSentryCapture).toHaveBeenCalledTimes(2);
    });

    it("does not capture missing rows or non-failure transitions", () => {
        const { worker } = buildWorker();
        const target = worker as unknown as TransitionWorker;
        jest.spyOn(target, "notifyStaffFailure").mockResolvedValue(undefined);
        target.notifyTransition(null);
        target.notifyTransition(job({ status: "completed" }));
        expect(mockSentryCapture).not.toHaveBeenCalled();
    });

    it("preserves the transition and staff notification when Sentry throws", async () => {
        const transitioned = job({
            id: "00000000-0000-0000-0000-000000000204",
            status: "requires_attention", lastErrorCode: "PROVIDER_STATE_UNAVAILABLE",
        });
        const { worker, repository } = buildWorker({
            repository: {
                claimDue: jest.fn().mockResolvedValue([job({ payload: null })]),
                markRequiresAttention: jest.fn().mockResolvedValue(transitioned),
            },
        });
        const notify = jest.spyOn(worker as unknown as TransitionWorker, "notifyStaffFailure").mockResolvedValue(undefined);
        mockSentryCapture.mockImplementationOnce(() => { throw new Error("Sentry unavailable"); });
        await expect(worker.processDueJobs()).resolves.toBeUndefined();
        expect(repository.markRequiresAttention).toHaveBeenCalledWith(job().id, job().leaseToken, "MISSING_JOB_PAYLOAD");
        expect(notify).toHaveBeenCalledWith(transitioned);
        expect(repository.scheduleRetry).not.toHaveBeenCalled();
    });

    it("captures the execution cause while preserving the existing retry handling", async () => {
        const error = new Error("browser disconnected");
        const capture = jest.spyOn(sentryReporting, "captureBackendError");
        const { worker, repository } = buildWorker({
            repository: { claimDue: jest.fn().mockResolvedValue([job()]) },
            dispatch: { execute: jest.fn().mockRejectedValue(error) },
        });
        const handleFailure = jest.spyOn(worker as unknown as {
            handleExecutionFailure(job: EformsignDocumentJobEntity, evidence: { step?: string }, progress?: string): Promise<void>;
        }, "handleExecutionFailure");
        await worker.processDueJobs();
        expect(capture).toHaveBeenCalledWith(error, { handled: true, operation: "document-job-execution" });
        expect(handleFailure).toHaveBeenCalledWith(expect.objectContaining({ id: job().id }), { step: undefined }, undefined);
        expect(repository.scheduleRetry).toHaveBeenCalledWith(job().id, job().leaseToken, expect.any(Date), "HEADLESS_EXECUTION_FAILURE");
    });

    it("captures a swallowed tick failure and releases the running flag even when Sentry throws", async () => {
        const error = new Error("repository unavailable");
        const capture = jest.spyOn(sentryReporting, "captureBackendError").mockImplementation(() => { throw new Error("Sentry unavailable"); });
        const { worker, repository } = buildWorker({
            repository: { recoverStale: jest.fn().mockRejectedValueOnce(error).mockResolvedValue([]) },
        });
        await expect(worker.processDueJobs()).resolves.toBeUndefined();
        expect(capture).toHaveBeenCalledWith(error, { handled: true, operation: "document-job-tick" });
        await worker.processDueJobs();
        expect(repository.claimDue).toHaveBeenCalledTimes(1);
    });

    describe("contract end date sync", () => {
        const syncJob = (attempts = 1) => job({
            jobType: "finalize_document",
            documentId: "contract-1",
            clientName: "김고객",
            requestKey: "service-record-contract-end-date:contract-1:4b7e",
            activeKey: null,
            payload: { kind: "contract_end_date_sync", documentId: null },
            attempts,
        });
        const run = async (syncEndDate: jest.Mock, claimed = syncJob()) => {
            const built = buildWorker({
                repository: {
                    claimDue: jest.fn().mockResolvedValue([claimed]),
                    scheduleRetry: jest.fn().mockResolvedValue(claimed),
                    markFailed: jest.fn().mockResolvedValue(claimed),
                },
                contractReviewEdit: { syncEndDate },
            });
            await built.worker.processDueJobs();
            // Whatever happens, this job must never complete the contract or look like a send.
            expect(built.finalize.execute).not.toHaveBeenCalled();
            expect(built.repository.authorizeForDispatch).not.toHaveBeenCalled();
            return { ...built, claimed };
        };
        const problem = (code: string) => new ConflictException({ code });

        it.each(["applied", "unchanged", "not_applicable"])("completes when the outcome is %s", async (outcome) => {
            const syncEndDate = jest.fn().mockResolvedValue(outcome);
            const { repository, claimed, notificationService } = await run(syncEndDate);
            expect(syncEndDate).toHaveBeenCalledWith({ branchId, documentId: "contract-1" }, workerPrincipal);
            expect(repository.markCompleted).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, "contract-1");
            expect(notificationService.sendToBranchUsers).not.toHaveBeenCalled();
        });

        it.each([[1, 60_000], [2, 300_000], [3, 900_000], [4, 900_000], [500, 900_000]])(
            "keeps waiting for eformsign: attempt %i retries after %i ms",
            async (attempts, delayMs) => {
                jest.useFakeTimers({ now: new Date("2026-12-30T10:00:00Z") });
                const { repository, claimed, notificationService } = await run(
                    jest.fn().mockRejectedValue(problem("DEPENDENCY_UNAVAILABLE")), syncJob(attempts),
                );
                expect(repository.scheduleRetry).toHaveBeenCalledWith(
                    claimed.id, claimed.leaseToken, new Date(Date.now() + delayMs), "DEPENDENCY_UNAVAILABLE",
                );
                expect(repository.markFailed).not.toHaveBeenCalled();
                expect(notificationService.sendToBranchUsers).toHaveBeenCalledTimes(attempts === 4 ? 1 : 0);
            },
        );

        it("tells the branch about a refusal that follows a waiting notice", async () => {
            const waiting = await run(jest.fn().mockRejectedValue(problem("DEPENDENCY_UNAVAILABLE")), syncJob(4));
            const failed = await run(jest.fn().mockRejectedValue(problem("VALIDATION_FAILED")), syncJob(5));
            const [first, second] = [waiting, failed].map(({ notificationService }) =>
                notificationService.sendToBranchUsers.mock.calls[0]!);
            expect(first[1]).toContain("반영 대기");
            expect(second[1]).toContain("반영 실패");
            // Same job, so only the outcome keeps the second notice from being dropped as a repeat.
            expect(waiting.claimed.id).toBe(failed.claimed.id);
            expect(second[4].dedupe.documentId).not.toBe(first[4].dedupe.documentId);
        });

        it("retries an unexpected error too", async () => {
            const { repository } = await run(jest.fn().mockRejectedValue(new Error("boom")));
            expect(repository.scheduleRetry).toHaveBeenCalledWith(
                expect.anything(), expect.anything(), expect.any(Date), "CONTRACT_END_DATE_SYNC_FAILED",
            );
        });

        it.each([
            ["CONTRACT_END_DATE_BEFORE_START", "END_DATE_BEFORE_CONTRACT_START", "시작일보다 빨라서"],
            ["VALIDATION_FAILED", "VALIDATION_FAILED", "넣을 수 없었어요"],
        ])("fails at once and tells the branch when the date is refused (%s)", async (code, jobCode, body) => {
            const { repository, claimed, notificationService } = await run(jest.fn().mockRejectedValue(problem(code)));
            expect(repository.markFailed).toHaveBeenCalledWith(claimed.id, claimed.leaseToken, jobCode);
            expect(repository.scheduleRetry).not.toHaveBeenCalled();
            expect(notificationService.sendToBranchUsers).toHaveBeenCalledWith(
                branchId,
                "계약서 종료일 반영 실패 · 김고객",
                expect.stringContaining(body),
                expect.objectContaining({ type: "contract-end-date-sync", url: "/contracts?documentId=contract-1" }),
                expect.objectContaining({ dedupe: expect.objectContaining({ type: "contract-end-date-sync" }) }),
            );
        });
    });
});
