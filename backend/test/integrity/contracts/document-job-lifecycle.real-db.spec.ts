import { Prisma, PrismaClient } from "@prisma/client";

import { ContractAutoFinalizeSchedulerService } from "application/services/contract-auto-finalize-scheduler.service";
import { EformsignDocumentJobService } from "application/services/eformsign-document-job.service";
import { EformsignDocumentJobReconciliationService } from "application/services/eformsign-document-job-reconciliation.service";
import { FetchEformsignDocFromApiUsecase } from "application/usecases/eformsign-doc/fetch-eformsign-doc-from-api.usecase";
import { SbEformsignDocumentJobRepository } from "infrastructure/database/repositories/sb.eformsign-document-job.repository";
import { SbEformsignDocRepository } from "infrastructure/database/repositories/sb.eformsign-doc.repository";
import { CANCELLED_PROGRESS_STEP } from "domain/entities/eformsign-document-job.entity";
import { DEFAULT_CONTRACT_AUTO_FINALIZE_CONFIG } from "domain/entities/system-setting.entity";
import { isoDateInKorea } from "domain/utils/business-days";

import { createContractDoc, mirrorDetail } from "./contracts-fixture";
import { closeIntegrityPrisma, createIntegrityPrisma, describeReal, assertThrowawayTarget, type IntegrityPrisma } from "../helpers/real-db";
import { invariant } from "../helpers/known-defect";
import { RowTracker } from "../helpers/tracker";

/**
 * SI-CONTRACT-05 / SI-CONTRACT-06 — document job lifecycle over the real
 * database: requestKey/activeKey idempotency, the `FOR UPDATE SKIP LOCKED`
 * lease claim, lease-token-guarded terminal writes, activeKey release on
 * terminal, the auto-finalize attempt accounting, the nightly job that ends
 * because its contract is no longer due, and a staff request taking over a
 * nightly job that is only waiting. The job repository and
 * service are the real production classes; only the client repository
 * collaborator (not used by the finalize path) is stubbed. Every job a case
 * creates is driven to a terminal state before the case ends, so the global
 * processing-job cap and the claim queue stay deterministic.
 */

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describeReal("eformsign document job lifecycle (real PostgreSQL)", () => {
    let handle: IntegrityPrisma;
    let raw: PrismaClient;
    let tracker: RowTracker;
    let jobService: EformsignDocumentJobService;
    let jobRepository: SbEformsignDocumentJobRepository;
    let branchId: string;

    beforeAll(async () => {
        assertThrowawayTarget();
        handle = await createIntegrityPrisma();
        raw = handle.raw;
        tracker = new RowTracker();
        const branchRow = await raw.branch.create({
            data: { name: "무결성 작업 지점", slug: `throwaway-si-contracts-jobs-${Date.now().toString(36)}` },
        });
        tracker.track("branch", branchRow.id);
        branchId = branchRow.id;
        jobRepository = new SbEformsignDocumentJobRepository(handle.service);
        jobService = new EformsignDocumentJobService(
            jobRepository,
            new SbEformsignDocRepository(handle.service),
            { findById: async () => null } as never,
        );
    });

    afterAll(async () => {
        if (tracker) {
            await tracker.cleanup(raw);
        }
        if (handle) {
            await closeIntegrityPrisma(handle);
        }
    });

    /**
     * Claims exactly the one due job with the given id through the real
     * `claimDue` (which may legitimately surface other queued jobs first) and
     * returns its lease token. Any other job claimed on the way is completed
     * again so it cannot block later claims.
     */
    async function claimOnce(expectedJobId: string): Promise<string | null> {
        for (let attempt = 0; attempt < 10; attempt += 1) {
            const claimed = await jobRepository.claimDue(1);
            if (claimed.length === 0) {
                await sleep(25);
                continue;
            }
            for (const job of claimed) {
                if (job.id === expectedJobId) {
                    return job.leaseToken;
                }
                await jobRepository.markCompleted(job.id, job.leaseToken ?? "", job.documentId ?? undefined);
            }
        }
        return null;
    }

    /** Drives a queued job to `completed` so it never blocks later cases. */
    async function drainJob(jobId: string): Promise<void> {
        const lease = await claimOnce(jobId);
        if (lease) {
            await jobRepository.markCompleted(jobId, lease);
        }
    }

    invariant("SI-CONTRACT-05", "the same requestKey enqueued twice creates exactly one job and returns the existing one", async () => {
        const doc = await createContractDoc(handle, tracker, branchId, { clientId: null });
        const requestKey = `si-job-request-${doc.documentId}`;
        const first = await jobService.enqueueFinalizeDocument({
            branchId,
            documentId: doc.documentId,
            requestKey,
            source: "staff",
        });
        expect(first.existing).toBe(false);
        const second = await jobService.enqueueFinalizeDocument({
            branchId,
            documentId: doc.documentId,
            requestKey,
            source: "staff",
        });
        expect(second.existing).toBe(true);
        expect(second.job.id).toBe(first.job.id);
        expect(await raw.eformsign_document_job.count({ where: { requestKey } })).toBe(1);
        await drainJob(first.job.id);
    });

    invariant("SI-CONTRACT-05", "a different requestKey with the same activeKey cannot create a second active job", async () => {
        const doc = await createContractDoc(handle, tracker, branchId, { clientId: null });
        const first = await jobService.enqueueFinalizeDocument({
            branchId,
            documentId: doc.documentId,
            requestKey: `si-active-a-${doc.documentId}`,
            source: "staff",
        });
        // A retried caller that generates a new request key still converges on
        // the one active job for the document.
        const second = await jobService.enqueueFinalizeDocument({
            branchId,
            documentId: doc.documentId,
            requestKey: `si-active-b-${doc.documentId}`,
            source: "staff",
        });
        expect(second.existing).toBe(true);
        expect(second.job.id).toBe(first.job.id);
        expect(await raw.eformsign_document_job.count({ where: { documentId: doc.documentId } })).toBe(1);
        await drainJob(first.job.id);
    });

    invariant("SI-CONTRACT-05", "an expired lease reclaimed by the recovery sweep leaves the old worker's terminal write rejected and the new lease in charge", async () => {
        const doc = await createContractDoc(handle, tracker, branchId, { clientId: null });
        const job = (
            await jobService.enqueueFinalizeDocument({
                branchId,
                documentId: doc.documentId,
                requestKey: `si-lease-${doc.documentId}`,
                source: "staff",
            })
        ).job;

        const oldLease = await claimOnce(job.id);
        expect(oldLease).not.toBeNull();
        expect((await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("processing");

        // The old worker dies. The recovery sweep requeues the job (progress
        // step is still null) and clears the lease.
        const recovered = await jobRepository.recoverStale(new Date(Date.now() + 60 * 60 * 1000));
        expect(recovered.map((row) => row.id)).toContain(job.id);
        const afterRecovery = await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: job.id } });
        expect(afterRecovery.status).toBe("queued");
        expect(afterRecovery.leaseToken).toBeNull();

        // Another worker claims the reclaimed job and holds a NEW live lease:
        // now the lease_token predicate is decisive (the status is `processing`
        // again), and the dead worker's terminal writes must all be rejected.
        const newLease = await claimOnce(job.id);
        expect(newLease).not.toBeNull();
        expect(newLease).not.toBe(oldLease);
        expect((await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("processing");

        // The expired worker waking up very late: with a live status and a
        // different lease in charge, markCompleted returns null...
        expect(await jobRepository.markCompleted(job.id, oldLease!)).toBeNull();
        // ...as does markFailed with its error path.
        expect(await jobRepository.markFailed(job.id, oldLease!, "SI_LATE")).toBeNull();
        // Status and the live lease were untouched by both writes.
        const stillNewLease = await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: job.id } });
        expect(stillNewLease.status).toBe("processing");
        expect(stillNewLease.leaseToken).toBe(newLease);

        // The new lease finishes the job.
        expect(await jobRepository.markCompleted(job.id, newLease!, doc.documentId)).not.toBeNull();
        const terminal = await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: job.id } });
        expect(terminal.status).toBe("completed");
        expect(terminal.activeKey).toBeNull();
        expect(terminal.leaseToken).toBeNull();

        // A terminal write from the old lease stays rejected even now.
        expect(await jobRepository.markFailed(job.id, oldLease!, "SI_LATE")).toBeNull();
        expect((await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("completed");
    });

    invariant("SI-CONTRACT-05", "after a terminal job the same document can get a new job: the active key was released", async () => {
        const doc = await createContractDoc(handle, tracker, branchId, { clientId: null });
        const firstJob = (
            await jobService.enqueueFinalizeDocument({
                branchId,
                documentId: doc.documentId,
                requestKey: `si-terminal-${doc.documentId}`,
                source: "staff",
            })
        ).job;
        const lease = await claimOnce(firstJob.id);
        expect(lease).not.toBeNull();
        expect(await jobRepository.markCompleted(firstJob.id, lease!, doc.documentId)).not.toBeNull();

        const second = await jobService.enqueueFinalizeDocument({
            branchId,
            documentId: doc.documentId,
            requestKey: `si-terminal-2-${doc.documentId}`,
            source: "staff",
        });
        expect(second.existing).toBe(false);
        expect(second.job.id).not.toBe(firstJob.id);
        expect(await raw.eformsign_document_job.count({ where: { documentId: doc.documentId } })).toBe(2);
        await drainJob(second.job.id);
    });

    invariant("SI-CONTRACT-05", "a claimDue arriving while another transaction holds a queued row skips it (FOR UPDATE SKIP LOCKED) and takes a different job", async () => {
        // Two queued jobs of two DIFFERENT documents (the same document would
        // converge on one active job). Any queued job the claim takes must be
        // driven to terminal before the case ends.
        const docA = await createContractDoc(handle, tracker, branchId, { clientId: null });
        const docB = await createContractDoc(handle, tracker, branchId, { clientId: null });
        const jobA = (
            await jobService.enqueueFinalizeDocument({
                branchId,
                documentId: docA.documentId,
                requestKey: `si-skip-a-${docA.documentId}`,
                source: "staff",
            })
        ).job;
        const jobB = (
            await jobService.enqueueFinalizeDocument({
                branchId,
                documentId: docB.documentId,
                requestKey: `si-skip-b-${docB.documentId}`,
                source: "staff",
            })
        ).job;

        // A separate connection holds the row lock of jobA WITHOUT the
        // repository's advisory gate, so the next claimDue really reaches its
        // `FOR UPDATE SKIP LOCKED` scan while jobA's row is locked.
        const holderConnection = new PrismaClient();
        await holderConnection.$connect();
        try {
            let release!: () => void;
            let locked!: () => void;
            const lockedPromise = new Promise<void>((resolve) => {
                locked = resolve;
            });
            const held = holderConnection.$transaction(async (tx) => {
                await tx.$executeRaw(Prisma.sql`
                    SELECT id FROM "eformsign_document_job" WHERE id = ${jobA.id}::uuid FOR UPDATE
                `);
                locked();
                await new Promise<void>((resolve) => {
                    release = resolve;
                });
            });
            // Only start the claim once the row lock of jobA is really held.
            await lockedPromise;

            const claimed = await jobRepository.claimDue(2);
            // The locked jobA was skipped, not waited on and not stolen: the
            // claim only took the unlocked job.
            expect(claimed.map((row) => row.id)).toEqual([jobB.id]);
            expect((await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: jobB.id } })).status).toBe("processing");
            expect((await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: jobA.id } })).status).toBe("queued");

            release();
            await held;

            // Leave both jobs terminal for the later cases.
            const leaseB = claimed[0]?.leaseToken ?? "";
            await jobRepository.markCompleted(jobB.id, leaseB, docB.documentId);
            const leaseA = await claimOnce(jobA.id);
            if (leaseA) {
                await jobRepository.markCompleted(jobA.id, leaseA, docA.documentId);
            }
        } finally {
            await holderConnection.$disconnect();
        }
    });

    invariant("SI-CONTRACT-06", "an auto-finalize failure increments the document attempt counter exactly once per failed job and releases the active key while the budget lasts", async () => {
        const doc = await createContractDoc(handle, tracker, branchId, { clientId: null });

        const firstJob = (
            await jobService.enqueueFinalizeDocument({
                branchId,
                documentId: doc.documentId,
                requestKey: `si-auto-1-${doc.documentId}`,
                source: "auto_finalize",
            })
        ).job;
        const firstLease = await claimOnce(firstJob.id);
        const failed = await jobRepository.markFailed(firstJob.id, firstLease!, "SI_PROVIDER_DOWN");
        expect(failed).not.toBeNull();
        expect(failed?.autoFinalizeOutcomeAttempts).toBe(1);
        expect((await raw.eformsign_doc.findUniqueOrThrow({ where: { documentId: doc.documentId } })).autoFinalizeAttempts).toBe(1);
        // Budget not exhausted (1 < default 3): the active key was released so
        // the next scheduler tick can queue the retry, and the outcome is
        // recorded exactly once for the job.
        const failedRow = await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: firstJob.id } });
        expect(failedRow.activeKey).toBeNull();
        expect(failedRow.autoFinalizeOutcomeRecordedAt).not.toBeNull();

        // The dead lease cannot record a second outcome for the same job.
        expect(await jobRepository.markFailed(firstJob.id, firstLease!, "SI_PROVIDER_DOWN")).toBeNull();
        expect((await raw.eformsign_doc.findUniqueOrThrow({ where: { documentId: doc.documentId } })).autoFinalizeAttempts).toBe(1);
    });

    invariant("SI-CONTRACT-06", "the auto-finalize attempt counter reaches its budget and then the exhausted job keeps its active key", async () => {
        const doc = await createContractDoc(handle, tracker, branchId, { clientId: null });
        const maxAttempts = DEFAULT_CONTRACT_AUTO_FINALIZE_CONFIG.maxAttempts;

        let lastJobId = "";
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
            const job = (
                await jobService.enqueueFinalizeDocument({
                    branchId,
                    documentId: doc.documentId,
                    requestKey: `si-auto-x-${attempt}-${doc.documentId}`,
                    source: "auto_finalize",
                })
            ).job;
            lastJobId = job.id;
            const lease = await claimOnce(job.id);
            expect(lease).not.toBeNull();
            expect(await jobRepository.markFailed(job.id, lease!, "SI_PROVIDER_DOWN")).not.toBeNull();
            expect((await raw.eformsign_doc.findUniqueOrThrow({ where: { documentId: doc.documentId } })).autoFinalizeAttempts).toBe(attempt);
        }

        // Budget exhausted: the last failure keeps its active key, so no new
        // auto-finalize job for the document can be enqueued past it.
        const exhaustedJob = await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: lastJobId } });
        expect(exhaustedJob.activeKey).not.toBeNull();
        const blocked = await jobService.enqueueFinalizeDocument({
            branchId,
            documentId: doc.documentId,
            requestKey: `si-auto-x-over-${doc.documentId}`,
            source: "auto_finalize",
        });
        expect(blocked.existing).toBe(true);
        expect(blocked.job.id).toBe(lastJobId);
        expect(await raw.eformsign_document_job.count({ where: { documentId: doc.documentId } })).toBe(maxAttempts);
    });

    /** A counted vendor double: records every call, so "no second provider call" is an assertion. */
    function countingProviderStub(completedUpdatedAt: Date) {
        const calls = { reads: 0, writes: 0 };
        const client = {
            getDocument: async (_token: string, documentId: string) => {
                calls.reads += 1;
                return mirrorDetail({ documentId, statusType: "050", updatedDate: completedUpdatedAt });
            },
            createDocument: async () => {
                calls.writes += 1;
                throw new Error("PROVIDER_WRITE_DURING_RECONCILIATION");
            },
        };
        return { calls, client };
    }

    invariant("SI-CONTRACT-06", "a crash between the provider finalize and the terminal write is recovered to `reconciling` with an orphan lease, keeps the active key and the attempt budget, and is reconciled without a second provider call", async () => {
        const doc = await createContractDoc(handle, tracker, branchId, { clientId: null });
        const job = (
            await jobService.enqueueFinalizeDocument({
                branchId,
                documentId: doc.documentId,
                requestKey: `si-crash-${doc.documentId}`,
                source: "auto_finalize",
            })
        ).job;

        const crashLease = await claimOnce(job.id);
        expect(crashLease).not.toBeNull();
        // The real worker reports the same headless progress steps for
        // finalize runs; `sent` is the step recorded after the provider send
        // was accepted. The run then died before markCompleted.
        expect(await jobRepository.updateProgress(job.id, crashLease!, "sent")).not.toBeNull();

        // Recovery: progress past the requeue fence -> status `reconciling`
        // with a NEW orphan lease, the active key retained for the document,
        // and the attempt budget untouched (no failed outcome was recorded).
        const recovered = await jobRepository.recoverStale(new Date(Date.now() + 60 * 60 * 1000));
        const recoveredJob = recovered.find((row) => row.id === job.id);
        expect(recoveredJob?.status).toBe("reconciling");
        expect(recoveredJob?.leaseToken).not.toBeNull();
        expect(recoveredJob?.leaseToken).not.toBe(crashLease);
        expect(recoveredJob?.activeKey).not.toBeNull();
        expect((await raw.eformsign_doc.findUniqueOrThrow({ where: { documentId: doc.documentId } })).autoFinalizeAttempts).toBe(0);

        // Reconciliation drives the REAL job repository and the REAL provider
        // read usecase over a counted vendor double: one document read, zero
        // mutating provider calls, then the terminal write with the orphan lease.
        const { calls, client } = countingProviderStub(new Date());
        const reconciliationService = new EformsignDocumentJobReconciliationService(
            jobRepository,
            {
                withCredentials: async (_principal: unknown, _capability: string, fn: (token: { accessToken: string }) => Promise<unknown>) =>
                    fn({ accessToken: "si-integrity-token" }),
            } as never,
            { execute: async () => [] } as never,
            new FetchEformsignDocFromApiUsecase(client as never),
            { execute: async () => undefined } as never,
            undefined,
            undefined,
        );
        const result = await reconciliationService.reconcile(recoveredJob!, { branchId } as never);
        expect(result.status).toBe("completed");
        expect(result.documentId).toBe(doc.documentId);
        expect(calls.reads).toBe(1);
        expect(calls.writes).toBe(0);

        const done = await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: job.id } });
        expect(done.status).toBe("completed");
        expect(done.activeKey).toBeNull();
        expect(done.leaseToken).toBeNull();
        // The completed reconciliation records no failed attempt: the
        // counter still says the crash never burned budget.
        expect((await raw.eformsign_doc.findUniqueOrThrow({ where: { documentId: doc.documentId } })).autoFinalizeAttempts).toBe(0);
    });

    invariant("SI-CONTRACT-06", "a nightly job whose contract is no longer due ends cancelled, counts no attempt and frees the key for the same contract", async () => {
        const doc = await createContractDoc(handle, tracker, branchId, { clientId: null });
        const job = (
            await jobService.enqueueFinalizeDocument({
                branchId,
                documentId: doc.documentId,
                requestKey: `si-not-due-${doc.documentId}`,
                source: "auto_finalize",
                prefillEndDate: "2026-10-16",
            })
        ).job;
        const lease = await claimOnce(job.id);
        expect(lease).not.toBeNull();

        expect(await jobRepository.markNoLongerDue(job.id, lease!)).not.toBeNull();

        const ended = await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: job.id } });
        expect(ended.status).toBe("failed");
        expect(ended.progressStep).toBe(CANCELLED_PROGRESS_STEP);
        expect(ended.activeKey).toBeNull();
        expect(ended.leaseToken).toBeNull();
        expect(ended.payload).toBeNull();
        expect(ended.completedAt).not.toBeNull();
        expect((await raw.eformsign_doc.findUniqueOrThrow({ where: { documentId: doc.documentId } })).autoFinalizeAttempts).toBe(0);
        expect(await raw.eformsign_document_job_failure_events.count({ where: { jobId: job.id } })).toBe(0);

        const next = await jobService.enqueueFinalizeDocument({
            branchId,
            documentId: doc.documentId,
            requestKey: `si-not-due-next-${doc.documentId}`,
            source: "auto_finalize",
        });
        expect(next.existing).toBe(false);
        expect(next.job.id).not.toBe(job.id);
        await drainJob(next.job.id);
    });

    invariant("SI-CONTRACT-05", "a worker whose lease was taken over cannot end the job as no longer due", async () => {
        const doc = await createContractDoc(handle, tracker, branchId, { clientId: null });
        const job = (
            await jobService.enqueueFinalizeDocument({
                branchId,
                documentId: doc.documentId,
                requestKey: `si-not-due-lease-${doc.documentId}`,
                source: "auto_finalize",
            })
        ).job;
        const oldLease = await claimOnce(job.id);
        expect(oldLease).not.toBeNull();
        await jobRepository.recoverStale(new Date(Date.now() + 60 * 60 * 1000));
        const newLease = await claimOnce(job.id);
        expect(newLease).not.toBeNull();
        const held = await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: job.id } });

        expect(await jobRepository.markNoLongerDue(job.id, oldLease!)).toBeNull();

        expect(await raw.eformsign_document_job.findUniqueOrThrow({ where: { id: job.id } })).toEqual(held);
        expect(held.status).toBe("processing");
        expect(held.activeKey).not.toBeNull();
        expect(await jobRepository.markCompleted(job.id, newLease!, doc.documentId)).not.toBeNull();
    });

    /** A nightly finalize job for a fresh contract, as the scheduler queues it. */
    async function enqueueNightly() {
        const doc = await createContractDoc(handle, tracker, branchId, { clientId: null });
        const nightly = {
            branchId,
            documentId: doc.documentId,
            requestKey: `auto_finalize:${doc.documentId}:2026-12-29`,
            source: "auto_finalize" as const,
            prefillEndDate: "2026-12-10",
        };
        const job = (await jobService.enqueueFinalizeDocument(nightly)).job;
        const staff = {
            branchId,
            documentId: doc.documentId,
            requestKey: `si-staff-${doc.documentId}`,
            source: "staff" as const,
            prefillEndDate: "2026-12-20",
        };
        return { doc, job, nightly, staff };
    }
    const readJob = (id: string) => raw.eformsign_document_job.findUniqueOrThrow({ where: { id } });

    invariant("SI-CONTRACT-05", "a staff finalize request takes over a nightly job waiting for its retry and runs at once", async () => {
        const { doc, job, nightly, staff } = await enqueueNightly();
        const lease = await claimOnce(job.id);
        expect(lease).not.toBeNull();
        expect(await jobRepository.scheduleRetry(job.id, lease!, new Date(Date.now() + 60 * 60 * 1000), "SI_PRE_SEND")).not.toBeNull();

        const taken = await jobService.enqueueFinalizeDocument(staff);

        expect(taken.existing).toBe(false);
        expect(taken.job.id).toBe(job.id);
        const row = await readJob(job.id);
        expect(row).toEqual(expect.objectContaining({
            source: "staff", status: "queued", requestKey: staff.requestKey, activeKey: `finalize:${doc.documentId}`,
            attempts: 0, progressStep: "queued", progressDetail: null, lastErrorCode: null, startedAt: null,
        }));
        expect(row.payload).toEqual({ documentId: doc.documentId, prefillEndDate: "2026-12-20" });
        expect(row.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);

        // The same request sent again finds its own job, and tonight's key converges on it
        // without changing it.
        expect((await jobService.enqueueFinalizeDocument(staff)).existing).toBe(true);
        const again = await jobService.enqueueFinalizeDocument(nightly);
        expect(again.existing).toBe(true);
        expect(again.job.id).toBe(job.id);
        expect(await readJob(job.id)).toEqual(row);
        expect(await raw.eformsign_document_job.count({ where: { documentId: doc.documentId } })).toBe(1);
        // Runnable now, although the retry it took over was an hour away.
        const staffLease = await claimOnce(job.id);
        expect(staffLease).not.toBeNull();
        await jobRepository.markCompleted(job.id, staffLease!, doc.documentId);
    });

    invariant("SI-CONTRACT-05", "a staff finalize request leaves a claimed nightly job and one marked sent untouched", async () => {
        const { doc, job, staff } = await enqueueNightly();
        const lease = await claimOnce(job.id);
        expect(lease).not.toBeNull();
        const claimed = await readJob(job.id);

        expect((await jobService.enqueueFinalizeDocument(staff)).existing).toBe(true);
        expect(await readJob(job.id)).toEqual(claimed);
        expect(await jobRepository.markCompleted(job.id, lease!, doc.documentId)).not.toBeNull();

        // No normal path requeues a job that has sent; the row predicate refuses it anyway.
        const sent = await enqueueNightly();
        await raw.eformsign_document_job.update({ where: { id: sent.job.id }, data: { progressStep: "sent" } });
        const queuedSent = await readJob(sent.job.id);
        expect((await jobService.enqueueFinalizeDocument(sent.staff)).existing).toBe(true);
        expect(await readJob(sent.job.id)).toEqual(queuedSent);
        await drainJob(sent.job.id);
    });

    invariant("SI-CONTRACT-05", "a claim committing while a staff request is being queued wins over the takeover", async () => {
        const { job, staff } = await enqueueNightly();
        const holderConnection = new PrismaClient();
        await holderConnection.$connect();
        try {
            let release!: () => void;
            let locked!: () => void;
            const lockedPromise = new Promise<void>((resolve) => {
                locked = resolve;
            });
            const leaseToken = "00000000-0000-4000-8000-00000000c1a1";
            const held = holderConnection.$transaction(async (tx) => {
                await tx.eformsign_document_job.update({ where: { id: job.id }, data: { status: "processing", leaseToken } });
                locked();
                await new Promise<void>((resolve) => {
                    release = resolve;
                });
            });
            await lockedPromise;

            const pending = jobService.enqueueFinalizeDocument(staff);
            await sleep(300);
            release();
            await held;

            expect((await pending).existing).toBe(true);
            expect(await readJob(job.id)).toEqual(expect.objectContaining({
                source: "auto_finalize", status: "processing", leaseToken,
            }));
            await jobRepository.markCompleted(job.id, leaseToken);
        } finally {
            await holderConnection.$disconnect();
        }
    });

    invariant("SI-CONTRACT-06", "findDueEndDate agrees with the nightly selection for a due and a not-due contract", async () => {
        const kstDaysAgo = (days: number) => isoDateInKorea(new Date(Date.now() - days * 24 * 60 * 60 * 1000));
        // The default grace is 7 days: an end date ten days ago is due, today is not.
        const dueEndDate = kstDaysAgo(10);
        const contractEnding = async (endDate: string, statusType: string) => {
            const doc = await createContractDoc(handle, tracker, branchId, {
                clientId: null,
                statusType,
                stepType: "06",
                stepName: "제공기관 확인",
            });
            const [year, month, day] = endDate.split("-") as [string, string, string];
            await raw.eformsign_doc.update({
                where: { documentId: doc.documentId },
                data: {
                    detailPayload: mirrorDetail({
                        documentId: doc.documentId,
                        statusType,
                        updatedDate: new Date(),
                        endDate: { year, month, day },
                    }) as unknown as Prisma.InputJsonValue,
                },
            });
            return doc.documentId;
        };
        // 001 at the reviewer step is how 문서 수정 leaves a contract.
        const due = await contractEnding(dueEndDate, "001");
        const notDue = await contractEnding(kstDaysAgo(0), "070");

        const enqueued = new Map<string, string | undefined>();
        const config: Record<string, string> = {
            CONTRACT_AUTO_FINALIZE_ENABLED: "true",
            CONTRACT_AUTO_FINALIZE_SINCE: "2020-01-01",
            EFORMSIGN_DOCUMENT_JOBS_ACCEPTING_ENABLED: "true",
        };
        const scheduler = new ContractAutoFinalizeSchedulerService(
            { get: (key: string) => config[key] } as never,
            new SbEformsignDocRepository(handle.service),
            {
                enqueueFinalizeDocument: async (input: { documentId: string; prefillEndDate?: string }) => {
                    enqueued.set(input.documentId, input.prefillEndDate);
                    return { job: { id: "si-selection", status: "queued" }, existing: false };
                },
            } as never,
            { sendToBranchUsers: async () => ({ sent: 0, failed: 0 }) } as never,
            { holdsLease: () => true } as never,
        );

        await scheduler.autoFinalizeDueContracts();

        expect(enqueued.get(due)).toBe(dueEndDate);
        expect(enqueued.has(notDue)).toBe(false);
        expect(await scheduler.findDueEndDate(due)).toBe(dueEndDate);
        expect(await scheduler.findDueEndDate(notDue)).toBeNull();
    });
});
