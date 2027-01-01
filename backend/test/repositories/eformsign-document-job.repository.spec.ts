jest.mock("infrastructure/database/utils/eformsign-contract-authority", () => ({
    ...jest.requireActual("infrastructure/database/utils/eformsign-contract-authority"),
    reserveAuthority: jest.fn().mockResolvedValue(undefined),
}));
import type { Prisma } from "@prisma/client";
import { ConflictException, HttpException } from "@nestjs/common";
import { ContractRecoveryError, EMBEDDED_CONTRACT_CREATE_EXPOSED } from "domain/repositories/eformsign-contract-recovery.repository.interface";
import { runtimeFixture, B, J, U, F, data, worker, intentInput, workflowPlan } from "../utils/eformsign-contract-recovery.fixture";
import { PrismaService } from "infrastructure/database/prisma.service";
import { isEntityChangeHintsSuppressed } from "infrastructure/database/entity-change-suppression";
import { SbEformsignDocumentJobRepository } from "infrastructure/database/repositories/sb.eformsign-document-job.repository";

const sqlText = (value: unknown): string => {
    if (value && typeof value === "object" && "strings" in value) {
        return ((value as { strings: string[] }).strings ?? []).join("");
    }
    return String(value);
};

const contractFragment = (alias = "") => {
    const column = (name: string) => (alias ? `${alias}.${name}` : name);
    return `(${column("source")} = 'staff'`
        + ` AND ${column("job_type")} IN ('create_document', 'finalize_document')`
        + ` AND ${column("request_key")} NOT LIKE 'service-record-%'`
        + ` AND NOT COALESCE(jsonb_typeof(${column("payload")}) = 'object' AND ${column("payload")} ? 'kind', false))`;
};
const CONTRACT_FRAGMENT = contractFragment();
const CONTRACT_FRAGMENT_J = contractFragment("j");
const CONTRACT_FRAGMENT_THEN = `WHEN ${CONTRACT_FRAGMENT} THEN payload`;

const row = (overrides: Record<string, unknown> = {}) => ({
    id: "00000000-0000-0000-0000-000000000001",
    branch_id: "00000000-0000-0000-0000-000000000010",
    client_id: 7,
    document_id: null,
    job_type: "create_document",
    source: "staff",
    status: "queued",
    request_key: "request-1",
    active_key: "create:branch:7",
    payload: { clientId: 7 },
    payload_fingerprint: "a".repeat(64),
    progress_step: "queued",
    attempts: 0,
    next_attempt_at: new Date("2026-08-13T00:00:00Z"),
    heartbeat_at: null,
    lease_token: null,
    auto_finalize_outcome_recorded_at: null,
    started_at: null,
    completed_at: null,
    last_error_code: null as string | null,
    created_by_user_id: null,
    created_at: new Date("2026-08-13T00:00:00Z"),
    updated_at: new Date("2026-08-13T00:00:00Z"),
    ...overrides,
});

const dispatchJobId = "00000000-0000-4000-8000-000000000001";
const dispatchLeaseToken = "00000000-0000-4000-8000-000000000099";
const dispatchBranchId = "00000000-0000-4000-8000-000000000010";
const dispatchCaseId = "00000000-0000-4000-8000-000000000020";

const dispatchContext = {
    branchId: dispatchBranchId,
    clientId: 7,
    serviceRecordCaseId: dispatchCaseId,
    revisionId: null,
    revisionNumber: null,
    businessFingerprint: "a".repeat(64),
    plannedSessionCount: 1,
    plannedSessionDates: [{ sessionIndex: 1, serviceDate: "2026-09-01" }],
    documentSyncStatus: "pending" as const,
    lifecycleStatus: "IN_PROGRESS",
    formVersion: 3,
};

describe("enqueue authority refusal HTTP boundary", () => {
    const input = { branchId: B, clientId: 2, jobType: "create_document" as const, source: "staff" as const,
        requestKey: "next", activeKey: "next-active", payload: { clientId: 2, contractData: data }, payloadFingerprint: F };
    async function ready(site: "normalize" | "retire") {
        const f = runtimeFixture();
        await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        if (site === "normalize") {
            Object.assign(f.state.intents[0], { status: "accepted", providerDocumentId: "bound-doc" });
            f.forward(); await f.service.completeAutomatic(worker, "bound-doc", { branchId: B, source: "worker" });
            Object.assign(f.state.authorities[0], { phase: "verified", claimUserId: U });
            Object.assign(f.state.intents[0], { status: "uncertain", reconciledAt: null, reconciledByUserId: null, reconciledOutcome: null });
        } else {
            f.manual();
        }
        return f;
    }
    it.each(["normalize", "retire"] as const)("maps only the %s helper refusal to exact 409 REQUEST_CONFLICT and rolls back", async site => {
        const f = await ready(site);
        if (site === "normalize") f.state.authorities[0].claimUserId = null;
        else f.state.intents[0].branchId = J;
        const before = structuredClone(f.state);
        const error = await new SbEformsignDocumentJobRepository(f.prisma).enqueue(input).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ConflictException);
        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(409);
        expect((error as HttpException).getResponse()).toEqual({ code: "REQUEST_CONFLICT" });
        expect(f.state).toEqual(before);
    });
    it.each(["normalize", "retire"] as const)("does not mask unexpected database/internal errors inside %s", async site => {
        const f = await ready(site), error = new Error("unexpected database failure"), before = structuredClone(f.state);
        f.tx.eformsign_document_job.findUnique.mockRejectedValueOnce(error);
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(input)).rejects.toBe(error);
        expect(f.state).toEqual(before);
    });
    it("does not translate a ContractRecoveryError from outside the two helper calls", async () => {
        const f = await ready("retire"), error = new ContractRecoveryError("RECOVERY_UNAVAILABLE"), before = structuredClone(f.state);
        f.tx.eformsign_dispatch_intent.findFirst.mockResolvedValueOnce(null).mockRejectedValueOnce(error);
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(input)).rejects.toBe(error);
        expect(f.state).toEqual(before);
    });
});

describe("SbEformsignDocumentJobRepository", () => {
    let queryRaw: jest.Mock;
    let executeRaw: jest.Mock;
    let repository: SbEformsignDocumentJobRepository;

    beforeEach(() => {
        queryRaw = jest.fn().mockResolvedValue([]);
        executeRaw = jest.fn();
        const prisma = {
            $queryRaw: queryRaw,
            $executeRaw: executeRaw,
            $transaction: jest.fn(async (operation: (tx: unknown) => Promise<unknown>) => operation({
                $queryRaw: queryRaw,
                $executeRaw: executeRaw,
                client: { findUnique: jest.fn().mockResolvedValue({ eDocId: null }) },
                eformsign_dispatch_intent: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
            })),
        } as unknown as PrismaService;
        repository = new SbEformsignDocumentJobRepository(prisma);
    });

    afterEach(() => {
        // All authorization/recovery/terminal paths preserve display detail; only a
        // fresh attempt and updateProgress own writes to this column.
        for (const [query] of [...queryRaw.mock.calls, ...executeRaw.mock.calls]) {
            const statement = sqlText(query);
            if (!/UPDATE "eformsign_document_job"/.test(statement)) continue;
            if (statement.includes("FROM picked WHERE job.id = picked.id") || statement.includes("SET progress_step = CASE")) continue;
            // A staff request taking over a waiting nightly job starts a fresh attempt too.
            if (statement.includes("SET source =")) continue;
            expect(statement).not.toContain("progress_detail");
        }
    });

    it("returns the inserted job and never exposes the payload in a log path", async () => {
        queryRaw.mockResolvedValueOnce([{ id: 7, e_doc_id: null }]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([])
            .mockResolvedValueOnce([row({ contract_generation: "33333333-3333-4333-8333-333333333333" })]);
        const result = await repository.enqueue({
            branchId: row().branch_id,
            clientId: 7,
            jobType: "create_document",
            source: "staff",
            requestKey: "request-1",
            activeKey: "create:branch:7",
            payload: { clientId: 7 },
            payloadFingerprint: "a".repeat(64),
        });
        expect(result.existing).toBe(false);
        expect(result.job.status).toBe("queued");
        expect(sqlText(queryRaw.mock.calls[4][0])).toContain("ON CONFLICT DO NOTHING");
    });

    it("returns the existing request or active job after a matching unique conflict", async () => {
        queryRaw.mockResolvedValueOnce([{ id: 7, e_doc_id: null }]).mockResolvedValueOnce([]).mockResolvedValueOnce([row()]);
        const result = await repository.enqueue({
            branchId: row().branch_id,
            clientId: 7,
            jobType: "create_document",
            source: "staff",
            requestKey: "request-1",
            activeKey: "create:branch:7",
            payload: {},
            payloadFingerprint: "a".repeat(64),
        });
        expect(result.existing).toBe(true);
        expect(sqlText(queryRaw.mock.calls[2][0])).toContain("request_key");
        expect(sqlText(queryRaw.mock.calls[2][0])).not.toContain("active_key");
    });

    it("rejects a reused request key with a different payload fingerprint", async () => {
        queryRaw.mockResolvedValueOnce([{ id: 7, e_doc_id: null }]).mockResolvedValueOnce([]).mockResolvedValueOnce([row()]);
        await expect(repository.enqueue({
            branchId: row().branch_id,
            clientId: 7,
            jobType: "create_document",
            source: "staff",
            requestKey: "request-1",
            activeKey: "create:branch:7",
            payload: {},
            payloadFingerprint: "b".repeat(64),
        })).rejects.toThrow("EFORMSIGN_DOCUMENT_JOB_IDEMPOTENCY_MISMATCH");
    });

    it("authorizes a live lease and commits the dispatch_authorized marker in the caller transaction", async () => {
        queryRaw
            .mockResolvedValueOnce([row({
                id: dispatchJobId,
                branch_id: dispatchBranchId,
                status: "processing",
                progress_step: "preparing",
                lease_token: dispatchLeaseToken,
                payload: { context: dispatchContext },
            })])
            .mockResolvedValueOnce([{ id: dispatchJobId }]);

        const tx = { $queryRaw: queryRaw } as never;
        await expect(repository.authorizeForDispatchInTransaction(tx, {
            jobId: dispatchJobId,
            leaseToken: dispatchLeaseToken,
            expectedContext: dispatchContext,
        })).resolves.toEqual({ kind: "allow" });

        expect(queryRaw).toHaveBeenCalledTimes(2);
        expect(sqlText(queryRaw.mock.calls[0][0])).toContain("FOR UPDATE");
        const claim = queryRaw.mock.calls[1][0] as { values: unknown[] };
        // The authorization marker is the exclusivity marker, not send evidence:
        // it is written as dispatch_authorized and never as `creating`, and it is
        // absent from the NOT IN guard so a re-claimed row authorizes again.
        expect(sqlText(claim)).toContain("SET progress_step = ");
        expect(sqlText(claim)).not.toContain("progress_step = 'creating'");
        expect(claim.values).toContain("dispatch_authorized");
        expect(claim.values).not.toContain("creating");
        expect(sqlText(claim)).toContain("COALESCE(progress_step, '') NOT IN ('creating', 'sent')");
        expect(sqlText(claim)).not.toMatch(/NOT IN \([^)]*dispatch_authorized/);
        expect(sqlText(claim)).toContain("status = 'processing'");
    });

    it("authorizes again a row that still carries dispatch_authorized from an earlier attempt", async () => {
        queryRaw
            .mockResolvedValueOnce([row({
                id: dispatchJobId,
                branch_id: dispatchBranchId,
                status: "processing",
                progress_step: "dispatch_authorized",
                lease_token: dispatchLeaseToken,
                payload: { context: dispatchContext },
            })])
            .mockResolvedValueOnce([{ id: dispatchJobId }]);

        await expect(repository.authorizeForDispatchInTransaction({ $queryRaw: queryRaw } as never, {
            jobId: dispatchJobId,
            leaseToken: dispatchLeaseToken,
            expectedContext: dispatchContext,
        })).resolves.toEqual({ kind: "allow" });
        expect(queryRaw).toHaveBeenCalledTimes(2);
    });

    it("returns stale without claiming when the locked revision context changed", async () => {
        queryRaw.mockResolvedValueOnce([row({
            id: dispatchJobId,
            branch_id: dispatchBranchId,
            status: "processing",
            progress_step: "preparing",
            lease_token: dispatchLeaseToken,
            payload: { context: dispatchContext },
        })]);

        await expect(repository.authorizeForDispatchInTransaction({ $queryRaw: queryRaw } as never, {
            jobId: dispatchJobId,
            leaseToken: dispatchLeaseToken,
            expectedContext: { ...dispatchContext, businessFingerprint: "b".repeat(64) },
        })).resolves.toEqual({ kind: "stale", reason: "revision_or_business_state_changed" });
        expect(queryRaw).toHaveBeenCalledTimes(1);
    });

    it("owns the root legacy authorization transaction and commits the marker after the client lock", async () => {
        const legacy = row({
            id: dispatchJobId,
            branch_id: dispatchBranchId,
            client_id: 7,
            status: "processing",
            progress_step: "preparing",
            lease_token: dispatchLeaseToken,
            payload: { clientId: 7 },
        });
        queryRaw.mockImplementation(async (query: unknown) => {
            const statement = sqlText(query);
            if (statement.includes("UPDATE \"eformsign_document_job\"")) return [{ id: dispatchJobId }];
            if (statement.includes("FROM \"eformsign_document_job\"")) return [legacy];
            if (statement.includes("FROM \"client\"")) return [{ id: 7 }];
            return [];
        });

        const result = await repository.authorizeForDispatch({
            jobId: dispatchJobId,
            leaseToken: dispatchLeaseToken,
            expectedContext: null,
        });

        expect(result).toEqual({ kind: "allow" });
        const statements = queryRaw.mock.calls.map(([query]) => sqlText(query));
        const clientLockIndex = statements.findIndex((statement) => statement.includes("FROM \"client\""));
        const markerIndex = statements.findIndex((statement) => statement.includes("SET progress_step = ")
            && statement.includes("NOT IN ('creating', 'sent')"));
        expect(clientLockIndex).toBeGreaterThanOrEqual(0);
        expect(markerIndex).toBeGreaterThan(clientLockIndex);
        expect(statements[markerIndex]).toContain("status = 'processing'");
    });

    it("rereads the current case under the common lock before authorizing a revision job", async () => {
        const revisionJob = row({
            id: dispatchJobId,
            branch_id: dispatchBranchId,
            client_id: 7,
            status: "processing",
            progress_step: "preparing",
            lease_token: dispatchLeaseToken,
            payload: { context: dispatchContext },
        });
        const currentCase = {
            id: dispatchCaseId,
            branchId: dispatchBranchId,
            clientId: 7,
            requiredSessionCount: 1,
            plannedSessions: [{ sessionIndex: 1, serviceDate: "2026-09-01" }],
            currentRevisionId: null,
            formVersion: 3,
            status: "IN_PROGRESS",
        };
        queryRaw.mockImplementation(async (query: unknown) => {
            const statement = sqlText(query);
            if (statement.includes("UPDATE \"eformsign_document_job\"")) return [{ id: dispatchJobId }];
            if (statement.includes("FROM \"eformsign_document_job\"")) return [revisionJob];
            if (statement.includes("FROM \"client\"")) return [{ id: 7 }];
            if (statement.includes("FROM \"service_record_case\"")) return [{ id: dispatchCaseId }];
            return [];
        });
        const transaction = {
            $queryRaw: queryRaw,
            service_record_case: {
                findUnique: jest.fn().mockResolvedValue(currentCase),
            },
        };
        const prisma = {
            $transaction: jest.fn(async (operation: (tx: unknown) => Promise<unknown>) => operation(transaction)),
        } as unknown as PrismaService;
        const revisionRepository = new SbEformsignDocumentJobRepository(prisma);

        await expect(revisionRepository.authorizeForDispatch({
            jobId: dispatchJobId,
            leaseToken: dispatchLeaseToken,
            expectedContext: dispatchContext,
        })).resolves.toEqual({ kind: "allow" });

        expect(transaction.service_record_case.findUnique).toHaveBeenCalledTimes(1);
        const statements = queryRaw.mock.calls.map(([query]) => sqlText(query));
        const markerIndex = statements.findIndex((statement) => statement.includes("SET progress_step = ")
            && statement.includes("NOT IN ('creating', 'sent')"));
        const caseLockIndex = statements.findIndex((statement) => statement.includes("FROM \"service_record_case\""));
        expect(caseLockIndex).toBeGreaterThanOrEqual(0);
        expect(markerIndex).toBeGreaterThan(caseLockIndex);
        expect(transaction.service_record_case.findUnique.mock.invocationCallOrder[0])
            .toBeGreaterThan(queryRaw.mock.invocationCallOrder[caseLockIndex]!);
    });

    it("fails closed before the marker when a legacy finalize document has no client owner", async () => {
        const finalizeJob = row({
            id: dispatchJobId,
            branch_id: dispatchBranchId,
            client_id: null,
            document_id: "legacy-finalize",
            job_type: "finalize_document",
            status: "processing",
            progress_step: "preparing",
            lease_token: dispatchLeaseToken,
            payload: { documentId: "legacy-finalize" },
        });
        queryRaw.mockResolvedValueOnce([finalizeJob]);
        const transaction = {
            $queryRaw: queryRaw,
            eformsign_doc: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 91,
                    documentId: "legacy-finalize",
                    branchId: dispatchBranchId,
                    clientId: null,
                    serviceRecordCaseId: null,
                }),
            },
        };
        const prisma = {
            $transaction: jest.fn(async (operation: (tx: unknown) => Promise<unknown>) => operation(transaction)),
        } as unknown as PrismaService;
        const finalizeRepository = new SbEformsignDocumentJobRepository(prisma);

        await expect(finalizeRepository.authorizeForDispatch({
            jobId: dispatchJobId,
            leaseToken: dispatchLeaseToken,
            expectedContext: null,
        })).resolves.toEqual({
            kind: "stale",
            reason: "SERVICE_RECORD_FINALIZE_OWNER_UNAVAILABLE",
        });
        expect(transaction.eformsign_doc.findUnique).toHaveBeenCalledTimes(1);
        expect(queryRaw).toHaveBeenCalledTimes(1);
    });

    it.each([
        { status: "failed", lease_token: dispatchLeaseToken, progress_step: "preparing" },
        { status: "processing", lease_token: "00000000-0000-4000-8000-000000000098", progress_step: "preparing" },
        { status: "processing", lease_token: dispatchLeaseToken, progress_step: "creating" },
        { status: "processing", lease_token: dispatchLeaseToken, progress_step: "sent" },
        { status: "reconciling", lease_token: dispatchLeaseToken, progress_step: "reconciling" },
    ])("fails closed for a non-dispatchable job state %#", async (state) => {
        queryRaw.mockResolvedValueOnce([row({
            id: dispatchJobId,
            branch_id: dispatchBranchId,
            payload: { context: dispatchContext },
            ...state,
        })]);

        await expect(repository.authorizeForDispatchInTransaction({ $queryRaw: queryRaw } as never, {
            jobId: dispatchJobId,
            leaseToken: dispatchLeaseToken,
            expectedContext: dispatchContext,
        })).resolves.toMatchObject({ kind: "lost" });
        expect(queryRaw).toHaveBeenCalledTimes(1);
    });

    it("serializes replicas and refuses a fourth global active job", async () => {
        executeRaw.mockResolvedValue(1);
        queryRaw.mockResolvedValueOnce([{ count: 3 }]);
        await expect(repository.claimDue(2)).resolves.toEqual([]);
        expect(sqlText(executeRaw.mock.calls[0][0])).toContain("pg_advisory_xact_lock");
        expect(queryRaw).toHaveBeenCalledTimes(1);
    });

    it("claims only available capacity with SKIP LOCKED", async () => {
        executeRaw.mockResolvedValue(1);
        queryRaw.mockResolvedValueOnce([{ count: 2 }]).mockResolvedValueOnce([
            row({ status: "processing", attempts: 1 }),
        ]);
        const claimed = await repository.claimDue(3);
        expect(claimed).toHaveLength(1);
        const claimSql = sqlText(queryRaw.mock.calls[1][0]);
        expect(claimSql).toContain("FOR UPDATE SKIP LOCKED");
        expect(claimSql).toMatch(/next_contract AS \([\s\S]*active\.status IN \('processing', 'reconciling'\)[\s\S]*ORDER BY c\.next_attempt_at ASC, c\.created_at ASC, c\.id ASC[\s\S]*LIMIT 1/);
        expect(claimSql).toMatch(/picked AS \([\s\S]*j\.id = \(SELECT id FROM next_contract\)[\s\S]*ORDER BY j\.next_attempt_at ASC, j\.created_at ASC, j\.id ASC[\s\S]*LIMIT/);
        expect(claimSql).toContain("attempts = attempts + 1");
        expect(claimSql).toContain("progress_detail = NULL");
        expect(claimed[0]?.progressDetail).toBeNull();
        expect(claimSql).toContain("lease_token = gen_random_uuid()");
    });

    it("clears payload and active key on safe terminal transitions", async () => {
        queryRaw.mockResolvedValueOnce([row({ status: "completed", payload: null, active_key: null })]);
        await repository.markCompleted(row().id, "00000000-0000-0000-0000-000000000099", "doc-1");
        const statement = sqlText(queryRaw.mock.calls[0][0]);
        expect(statement).toContain("payload = CASE");
        expect(statement).toContain("service_record_revision");
        expect(statement).toContain("active_key = NULL");
    });

    it("ends a no-longer-due nightly job as hidden, with its key free and nothing counted", async () => {
        queryRaw.mockResolvedValueOnce([row({ status: "failed", progress_step: "cancelled", active_key: null })]);

        await repository.markNoLongerDue(row().id, "00000000-0000-0000-0000-000000000099");

        expect(queryRaw).toHaveBeenCalledTimes(1);
        const query = queryRaw.mock.calls[0][0] as Prisma.Sql;
        const statement = sqlText(query);
        expect(statement).toContain("status = 'failed'");
        expect(statement).toContain("active_key = NULL");
        expect(statement).toContain("payload = NULL");
        expect(statement).toContain("source = 'auto_finalize'");
        expect(statement).not.toContain("eformsign_doc\"");
        // Lists, summaries and failure popups all leave out a cancelled step.
        expect(query.values).toContain("cancelled");
    });

    it("retains the active key for attention jobs while clearing sensitive payload", async () => {
        queryRaw.mockResolvedValueOnce([row({ status: "requires_attention", payload: null })]);
        await repository.markRequiresAttention(
            row().id,
            "00000000-0000-0000-0000-000000000099",
            "AMBIGUOUS_PROVIDER_STATE",
        );
        const statement = sqlText(queryRaw.mock.calls[0][0]);
        expect(statement).toContain("payload = CASE");
        expect(statement).toContain("service_record_revision");
        expect(statement).not.toContain("active_key = NULL");
    });

    it("appends the actual job identity after the lease transition using only the transaction", async () => {
        const actual = row({ status: "failed" });
        const transition = jest.fn().mockResolvedValueOnce([actual]).mockResolvedValueOnce([
            { id: actual.id, branch_id: actual.branch_id, status: actual.status },
        ]);
        const write = jest.fn().mockResolvedValue(1);
        const transaction = jest.fn(async (run: (tx: unknown) => Promise<unknown>) =>
            run({ $queryRaw: transition, $executeRaw: write }));
        const rootQuery = jest.fn();
        const repo = new SbEformsignDocumentJobRepository({ $transaction: transaction, $queryRaw: rootQuery } as never);

        await expect(repo.markFailed(actual.id, dispatchLeaseToken, "EXAMPLE")).resolves.toMatchObject({ id: actual.id });
        expect(rootQuery).not.toHaveBeenCalled();
        expect(transition).toHaveBeenCalledTimes(2);
        const eligibility = transition.mock.calls[1][0] as Prisma.Sql;
        expect(eligibility.values.slice(0, 3)).toEqual([actual.id, actual.branch_id, "failed"]);
        expect(eligibility.text).toContain(CONTRACT_FRAGMENT_J);
        expect(eligibility.text).toContain("j.lease_token IS NULL");
        expect(eligibility.text).toContain("JOB_CANCELLED_AFTER_DISPATCH");
        expect(eligibility.text).toContain("j.progress_step IS DISTINCT FROM");
        expect(write).toHaveBeenCalledTimes(2);
        const lock = write.mock.calls[0][0] as Prisma.Sql;
        expect(lock.text).toContain("pg_advisory_xact_lock");
        expect(lock.values).toEqual([240814, actual.branch_id]);
        const insert = write.mock.calls[1][0] as Prisma.Sql;
        expect(insert.text).toMatch(/INSERT INTO "eformsign_document_job_failure_events"/);
        expect(insert.text).toMatch(/COALESCE\(MAX\(ordinal\), 0\) \+ 1/);
        expect(insert.values).toEqual([actual.branch_id, actual.id, "failed", actual.branch_id]);
        // The append is the last database operation before the transaction callback returns.
        expect(write.mock.invocationCallOrder[0]).toBeGreaterThan(transition.mock.invocationCallOrder[1]!);
        expect(write.mock.invocationCallOrder[1]).toBeGreaterThan(write.mock.invocationCallOrder[0]!);
    });

    it("records nothing and takes no lock when the transitioned row is not popup-eligible", async () => {
        const actual = row({ status: "requires_attention", source: "auto_finalize" });
        const transition = jest.fn().mockResolvedValueOnce([actual]).mockResolvedValueOnce([]);
        const write = jest.fn().mockResolvedValue(1);
        const repo = new SbEformsignDocumentJobRepository({
            $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({
                $queryRaw: transition, $executeRaw: write,
                eformsign_doc: { update: jest.fn().mockResolvedValue({ autoFinalizeAttempts: 1 }) },
            }),
        } as never);
        await repo.markRequiresAttention(actual.id, dispatchLeaseToken, "EXAMPLE");
        expect(transition.mock.calls[1][0].values.slice(0, 3)).toEqual([actual.id, actual.branch_id, "requires_attention"]);
        expect(write.mock.calls.some(([query]) => /failure_events|advisory/.test((query as Prisma.Sql).text))).toBe(false);
    });

    it("requires the TS INITIAL context proof as well as the SQL eligibility", async () => {
        const initial = row({ status: "failed", source: "auto_finalize", payload: { kind: "service_record_revision" } });
        const eligibility = async (job: ReturnType<typeof row>) => {
            const transition = jest.fn().mockResolvedValueOnce([job]).mockResolvedValueOnce([]);
            const repo = new SbEformsignDocumentJobRepository({
                $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({
                    $queryRaw: transition, $executeRaw: jest.fn().mockResolvedValue(1),
                    eformsign_doc: { update: jest.fn().mockResolvedValue({ autoFinalizeAttempts: 1 }) },
                    system_setting: { findUnique: jest.fn().mockResolvedValue(null) },
                }),
            } as never);
            await repo.markFailed(job.id, dispatchLeaseToken, "EXAMPLE");
            return transition.mock.calls[1][0] as Prisma.Sql;
        };
        expect((await eligibility(initial)).values).toContain(false);
        const mismatched = row({ status: "failed", source: "auto_finalize", client_id: 8,
            payload: { kind: "service_record_revision", context: { ...dispatchContext, clientId: 7 } } });
        expect((await eligibility(mismatched)).values).toContain(false);
        // The SQL half of the proof is the cancellable-INITIAL state binding itself.
        expect((await eligibility(initial)).text).toContain("service_record_revision_document_state");
    });

    it("rolls the transition back when the history append is rejected", async () => {
        const actual = row({ status: "failed" });
        const rejected = new Error("history rejected");
        const transition = jest.fn().mockResolvedValueOnce([actual]).mockResolvedValueOnce([
            { id: actual.id, branch_id: actual.branch_id, status: "failed" },
        ]);
        const write = jest.fn().mockResolvedValueOnce(1).mockRejectedValueOnce(rejected);
        const repo = new SbEformsignDocumentJobRepository({
            $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ $queryRaw: transition, $executeRaw: write }),
        } as never);
        await expect(repo.markFailed(actual.id, dispatchLeaseToken, "EXAMPLE")).rejects.toBe(rejected);
    });

    it("does not append when the worker lease update matches no rows", async () => {
        await expect(repository.markFailed(row().id, dispatchLeaseToken, "EXAMPLE")).resolves.toBeNull();
        expect(queryRaw).toHaveBeenCalledTimes(1);
        expect(executeRaw).not.toHaveBeenCalled();
    });

    it.each([
        "markReconciling",
        "markCompleted",
        "markFailed",
        "markRequiresAttention",
    ] as const)("retains a revision immutable payload through %s", async (transition) => {
        const immutablePayload = {
            kind: "service_record_revision",
            context: { revisionId: dispatchCaseId },
            immutablePayload: { generationId: "generation-1" },
            payloadFingerprint: "b".repeat(64),
            completeness: "complete",
        };
        queryRaw.mockResolvedValueOnce([row({
            status: transition === "markReconciling"
                ? "reconciling"
                : transition === "markCompleted"
                    ? "completed"
                    : transition === "markFailed"
                        ? "failed"
                        : "requires_attention",
            payload: immutablePayload,
            payload_fingerprint: immutablePayload.payloadFingerprint,
            active_key: transition === "markCompleted" ? null : row().active_key,
        })]);

        const transitioned = transition === "markReconciling"
            ? await repository.markReconciling(row().id, "00000000-0000-0000-0000-000000000099")
            : transition === "markCompleted"
                ? await repository.markCompleted(row().id, "00000000-0000-0000-0000-000000000099")
                : transition === "markFailed"
                    ? await repository.markFailed(
                        row().id,
                        "00000000-0000-0000-0000-000000000099",
                        "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED",
                    )
                    : await repository.markRequiresAttention(
                        row().id,
                        "00000000-0000-0000-0000-000000000099",
                        "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED",
                    );

        expect(transitioned?.payload).toEqual(immutablePayload);
        expect(transitioned?.payloadFingerprint).toBe(immutablePayload.payloadFingerprint);
        expect(sqlText(queryRaw.mock.calls[0][0])).toContain("jsonb_typeof(payload)");
    });

    it.each([
        ["one", JSON.stringify({ enabled: true, graceDays: 7, maxAttempts: 1 }), 1, "finalize:doc-1"],
        ["three", JSON.stringify({ enabled: true, graceDays: 7, maxAttempts: 3 }), 2, null],
        ["five", JSON.stringify({ enabled: true, graceDays: 7, maxAttempts: 5 }), 5, "finalize:doc-1"],
    ] as const)("honors the branch maxAttempts setting (%s)", async (_label, settingValue, recordedAttempts, expectedActiveKey) => {
        const executeRawInTransaction = jest.fn().mockResolvedValue(1);
        const queryRawInTransaction = jest.fn().mockResolvedValueOnce([row({
            job_type: "finalize_document",
            source: "auto_finalize",
            status: "failed",
            document_id: "doc-1",
            active_key: "finalize:doc-1",
            lease_token: "00000000-0000-0000-0000-000000000099",
        })]).mockResolvedValue([]); // not a popup-eligible source: no history append
        const prisma = {
            $transaction: jest.fn(async (operation: (tx: unknown) => Promise<unknown>) => operation({
                $queryRaw: queryRawInTransaction,
                $executeRaw: executeRawInTransaction,
                eformsign_doc: {
                    update: jest.fn().mockResolvedValue({ autoFinalizeAttempts: recordedAttempts }),
                },
                system_setting: {
                    findUnique: jest.fn().mockResolvedValue({ value: settingValue }),
                },
            })),
        } as unknown as PrismaService;
        const autoRepository = new SbEformsignDocumentJobRepository(prisma);

        const transitioned = await autoRepository.markFailed(
            row().id,
            "00000000-0000-0000-0000-000000000099",
            "PRE_SEND_RETRY_EXHAUSTED",
        );

        expect(transitioned).toEqual(expect.objectContaining({
            autoFinalizeOutcomeAttempts: recordedAttempts,
            activeKey: expectedActiveKey,
        }));
        expect(executeRawInTransaction).toHaveBeenCalledTimes(2);
    });

    it.each([
        ["the default limit of three", JSON.stringify({ enabled: true, graceDays: 7, maxAttempts: 3 }), 3],
        ["a branch limit of one", JSON.stringify({ enabled: true, graceDays: 7, maxAttempts: 1 }), 1],
    ] as const)("frees the nightly job's key at %s for a refused end date, and keeps it for another code", async (_label, settingValue, recordedAttempts) => {
        const run = async (errorCode: string) => {
            const executeRawInTransaction = jest.fn().mockResolvedValue(1);
            const queryRawInTransaction = jest.fn().mockResolvedValueOnce([row({
                job_type: "finalize_document", source: "auto_finalize", status: "failed", document_id: "doc-1",
                active_key: "finalize:doc-1", lease_token: "00000000-0000-0000-0000-000000000099",
            })]).mockResolvedValue([]);
            const prisma = {
                $transaction: jest.fn(async (operation: (tx: unknown) => Promise<unknown>) => operation({
                    $queryRaw: queryRawInTransaction,
                    $executeRaw: executeRawInTransaction,
                    eformsign_doc: { update: jest.fn().mockResolvedValue({ autoFinalizeAttempts: recordedAttempts }) },
                    system_setting: { findUnique: jest.fn().mockResolvedValue({ value: settingValue }) },
                })),
            } as unknown as PrismaService;
            const transitioned = await new SbEformsignDocumentJobRepository(prisma)
                .markFailed(row().id, "00000000-0000-0000-0000-000000000099", errorCode);
            // The key write is the second raw statement (after the attempt-recorded marker).
            const keyWrite = executeRawInTransaction.mock.calls[1][0] as Prisma.Sql;
            return { transitioned, keyWrite };
        };

        const refused = await run("END_DATE_BEFORE_CONTRACT_START");
        expect(refused.transitioned).toEqual(expect.objectContaining({
            activeKey: null,
            // The used-up attempts still stop the nightly run.
            autoFinalizeOutcomeAttempts: recordedAttempts,
        }));
        expect(refused.keyWrite.values).toEqual([null, row().id]);

        const other = await run("PRE_SEND_RETRY_EXHAUSTED");
        expect(other.transitioned).toEqual(expect.objectContaining({
            activeKey: "finalize:doc-1",
            autoFinalizeOutcomeAttempts: recordedAttempts,
        }));
        expect(other.keyWrite.values).toEqual(["finalize:doc-1", row().id]);
    });

    it.each([
        ["missing", null, 2, null],
        ["malformed", "{malformed", 3, "finalize:doc-1"],
        ["noninteger", JSON.stringify({ maxAttempts: "5" }), 3, "finalize:doc-1"],
        ["below-bound", JSON.stringify({ maxAttempts: 0 }), 1, "finalize:doc-1"],
        ["above-bound", JSON.stringify({ maxAttempts: 99 }), 3, null],
    ] as const)("uses the normalized cap for %s branch settings", async (_label, settingValue, recordedAttempts, expectedActiveKey) => {
        const executeRawInTransaction = jest.fn().mockResolvedValue(1);
        const queryRawInTransaction = jest.fn().mockResolvedValueOnce([row({
            job_type: "finalize_document",
            source: "auto_finalize",
            status: "failed",
            document_id: "doc-1",
            active_key: "finalize:doc-1",
            lease_token: "00000000-0000-0000-0000-000000000099",
        })]).mockResolvedValue([]); // not a popup-eligible source: no history append
        const findUnique = jest.fn().mockResolvedValue({ value: settingValue });
        const prisma = {
            $transaction: jest.fn(async (operation: (tx: unknown) => Promise<unknown>) => operation({
                $queryRaw: queryRawInTransaction,
                $executeRaw: executeRawInTransaction,
                eformsign_doc: {
                    update: jest.fn().mockResolvedValue({ autoFinalizeAttempts: recordedAttempts }),
                },
                system_setting: {
                    findUnique,
                },
            })),
        } as unknown as PrismaService;
        const autoRepository = new SbEformsignDocumentJobRepository(prisma);

        const transitioned = await autoRepository.markFailed(
            row().id,
            "00000000-0000-0000-0000-000000000099",
            "PRE_SEND_RETRY_EXHAUSTED",
        );

        expect(transitioned).toEqual(expect.objectContaining({
            autoFinalizeOutcomeAttempts: recordedAttempts,
            activeKey: expectedActiveKey,
        }));
        expect(findUnique).toHaveBeenCalledWith({
            where: { key: "branch:00000000-0000-0000-0000-000000000010:contract_automation:auto_finalize" },
            select: { value: true },
        });
    });

    it("recovers only pre-send progress to queued and reconciles possible sends", async () => {
        const revisionPayload = {
            kind: "service_record_revision",
            context: { revisionId: dispatchCaseId },
            immutablePayload: { generationId: "generation-1" },
            payloadFingerprint: "b".repeat(64),
            completeness: "complete",
        };
        queryRaw.mockResolvedValueOnce([
            row({ progress_step: "validating", status: "queued" }),
            row({
                id: "00000000-0000-0000-0000-000000000002",
                progress_step: "creating",
                status: "reconciling",
                payload: revisionPayload,
                payload_fingerprint: revisionPayload.payloadFingerprint,
            }),
        ]);
        const recovered = await repository.recoverStale(new Date());
        expect(recovered.map((job) => job.status)).toEqual(["queued", "reconciling"]);
        expect(recovered[1]?.payload).toEqual(revisionPayload);
        const statement = sqlText(queryRaw.mock.calls[0][0]);
        expect(statement).toContain("progress_step IS NULL");
        expect(statement).toContain("ELSE 'reconciling'");
        // dispatch_authorized is deliberately absent from the requeue list: a crash
        // could have happened mid-click before `creating` persisted, so a stale
        // job carrying it goes to reconciling.
        expect(statement).toContain("progress_step IN ('queued', 'validating', 'preparing')");
        expect(statement).not.toContain("dispatch_authorized");
        expect((queryRaw.mock.calls[0][0] as { values: unknown[] }).values).not.toContain("dispatch_authorized");
        expect(statement).toContain("jsonb_typeof(payload)");
        expect(statement).toContain("status IN ('processing', 'reconciling')");
    });

    it("retains revision generation rows during terminal retention cleanup", async () => {
        executeRaw.mockResolvedValueOnce(1);

        await expect(repository.deleteExpiredTerminal(new Date("2026-09-01T00:00:00Z"))).resolves.toBe(1);

        const statement = sqlText(executeRaw.mock.calls[0][0]);
        expect(statement).toContain("jsonb_typeof(payload)");
        expect(statement).toContain("payload->>'kind' = 'service_record_revision'");
        expect(statement).toContain("COALESCE");
        expect(statement).toContain("NOT (");
    });

    it("scopes summary and every list section to the authenticated branch", async () => {
        queryRaw
            .mockResolvedValueOnce([{ active_count: 2, attention_count: 1, failed_count: 0, unresolved_count: 0 }])
            .mockResolvedValueOnce([]);
        await expect(repository.getSummary(row().branch_id)).resolves.toEqual({
            initialRegenerations: [],
            noProviderDocumentConfirmable: [],
            activeCount: 2,
            requiresAttentionCount: 1,
            failedCount: 0,
            unresolvedCount: 0,
            unresolvedJobIds: [],
            failureHistory: { head: "0", liveJobOrdinals: {} },
        });
        expect(queryRaw).toHaveBeenCalledTimes(4);
        expect(queryRaw.mock.calls.every((call) => sqlText(call[0]).includes("branch_id = "))).toBe(true);

        queryRaw.mockReset().mockResolvedValue([]);
        queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
        queryRaw.mockResolvedValueOnce([]);
        await repository.listForBranch(row().branch_id, new Date(), 100);
        // One merged popup-selection statement, then active, attention and recent.
        expect(queryRaw).toHaveBeenCalledTimes(6);
        expect(queryRaw.mock.calls.every((call) => sqlText(call[0]).includes("branch_id = "))).toBe(true);
    });

    describe("updateProgress monotonic marker", () => {
        it.each([
            ...["client-started", "info-inserted", "creating", "sent", "unknown", undefined].map(detail => ({ step: "dispatch_authorized", detail })),
            { step: "creating", detail: "info-inserted" },
        ])(
            "orders incoming step $step and display detail $detail independently of the fence", async ({ step, detail }) => {
                queryRaw.mockResolvedValueOnce([row({ status: "processing", progress_step: "dispatch_authorized", progress_detail: "info-inserted" })]);
                const heartbeat = new Date();
                await repository.updateProgress(dispatchJobId, dispatchLeaseToken, step, heartbeat, detail);
                const query = queryRaw.mock.calls[0][0] as { text: string; values: unknown[] };
                const statement = query.text.replace(/\s+/g, " ");
                expect(statement).toContain("progress_detail = CASE WHEN array_position(ARRAY['client-started', 'info-inserted', 'creating', 'sent']::text[],");
                expect(statement).toContain("> COALESCE(array_position(ARRAY['client-started', 'info-inserted', 'creating', 'sent']::text[], progress_detail), 0) THEN");
                expect(statement).toContain("::text ELSE progress_detail END");
                expect(statement).toContain("AND (progress_step IS DISTINCT FROM");
                expect(statement).toContain("OR progress_detail IS DISTINCT FROM (CASE");
                expect(query.values).toContain(detail ?? null);
                queryRaw.mockResolvedValueOnce([row({ status: "processing", progress_step: "dispatch_authorized", progress_detail: "info-inserted" })]);
                await repository.updateProgress(dispatchJobId, dispatchLeaseToken, step, heartbeat);
                const baseline = queryRaw.mock.calls[1][0] as { text: string; values: unknown[] };
                const stepAssignment = (sql: { text: string; values: unknown[] }) => {
                    const fragment = sql.text.match(/SET progress_step = CASE[\s\S]*?(?=,\s*progress_detail =)/)?.[0];
                    expect(fragment).toBeDefined();
                    return { text: fragment, values: [...(fragment ?? "").matchAll(/\$(\d+)/g)].map(match => sql.values[Number(match[1]) - 1]) };
                };
                const assignment = stepAssignment(query);
                expect(assignment).toEqual(stepAssignment(baseline));
                if (detail !== undefined) expect(assignment.values).not.toContain(detail);
            },
        );

        it("emits an unsuppressed hint when only display detail moves", async () => {
            const suppressed: boolean[] = [];
            queryRaw.mockImplementationOnce(async () => {
                suppressed.push(isEntityChangeHintsSuppressed());
                return [row({ status: "processing", progress_step: "dispatch_authorized", progress_detail: "info-inserted" })];
            });
            const updated = await repository.updateProgress(dispatchJobId, dispatchLeaseToken, "dispatch_authorized", new Date(), "info-inserted");
            expect(updated?.progressDetail).toBe("info-inserted"); expect(suppressed).toEqual([false]); expect(queryRaw).toHaveBeenCalledTimes(1);
            expect(sqlText(queryRaw.mock.calls[0][0])).toContain("OR progress_detail IS DISTINCT FROM");
        });

        it("decides the step ordering in SQL while still advancing the heartbeat under the lease", async () => {
            queryRaw.mockResolvedValueOnce([row({ status: "processing", progress_step: "sent" })]);
            const heartbeatAt = new Date("2026-10-28T00:00:00Z");

            await repository.updateProgress(dispatchJobId, dispatchLeaseToken, "dispatch_authorized", heartbeatAt);

            const call = queryRaw.mock.calls[0][0];
            const statement = sqlText(call).replace(/\s+/g, " ");
            expect(statement).toContain("SET progress_step = CASE WHEN progress_step = 'sent' THEN progress_step");
            expect(statement).toContain("WHEN progress_step = 'creating' AND ");
            expect(statement).toContain("::text <> 'sent' THEN progress_step");
            expect(statement).toContain("WHEN progress_step = ");
            expect(statement).toContain("::text NOT IN ('creating', 'sent') THEN progress_step");
            expect(statement).toContain("ELSE ");
            expect(statement).toContain("END, heartbeat_at = ");
            expect(statement).toContain("updated_at = now()");
            expect(statement).toContain("lease_token = ");
            expect(statement).toContain("status IN ('processing', 'reconciling')");
            const values = (call as { values: unknown[] }).values;
            expect(values).toContain(heartbeatAt);
            expect(values).toContain("dispatch_authorized");
            expect(values).toContain(dispatchJobId);
            expect(values).toContain(dispatchLeaseToken);
        });

        const observeSuppression = (results: unknown[][]) => {
            const observed: boolean[] = [];
            queryRaw.mockReset();
            for (const result of results) {
                queryRaw.mockImplementationOnce(async () => {
                    observed.push(isEntityChangeHintsSuppressed());
                    return result;
                });
            }
            return observed;
        };

        it("a step change is announced: the step-moving statement runs unsuppressed and matches only a different step", async () => {
            const observed = observeSuppression([[row({ status: "processing", progress_step: "creating" })]]);

            const updated = await repository.updateProgress(dispatchJobId, dispatchLeaseToken, "creating");

            expect(updated?.progressStep).toBe("creating");
            expect(queryRaw).toHaveBeenCalledTimes(1);
            expect(observed).toEqual([false]);
            expect(sqlText(queryRaw.mock.calls[0][0]).replace(/\s+/g, " ")).toContain("progress_step IS DISTINCT FROM");
        });

        it("a heartbeat-only update (step unchanged) moves only heartbeat_at/updated_at and is suppressed", async () => {
            const observed = observeSuppression([[], [row({ status: "processing", progress_step: "creating" })]]);
            const heartbeatAt = new Date("2026-10-28T00:00:30Z");

            const updated = await repository.updateProgress(dispatchJobId, dispatchLeaseToken, "creating", heartbeatAt);

            expect(updated?.id).toBe(row().id);
            expect(queryRaw).toHaveBeenCalledTimes(2);
            // First statement (step would move) is not suppressed; the heartbeat-only one is.
            expect(observed).toEqual([false, true]);
            const heartbeatOnly = sqlText(queryRaw.mock.calls[1][0]).replace(/\s+/g, " ");
            expect(heartbeatOnly).toContain("SET heartbeat_at = ");
            expect(heartbeatOnly).not.toContain("progress_step");
            expect(heartbeatOnly).toContain("lease_token = ");
            expect(heartbeatOnly).toContain("status IN ('processing', 'reconciling')");
            expect((queryRaw.mock.calls[1][0] as { values: unknown[] }).values).toContain(heartbeatAt);
        });

        it("returns null and writes nothing visible when the lease is gone", async () => {
            const observed = observeSuppression([[], []]);

            await expect(repository.updateProgress(dispatchJobId, dispatchLeaseToken, "creating")).resolves.toBeNull();

            expect(observed).toEqual([false, true]);
        });
    });

    describe("contract job payload retention", () => {
        const leaseToken = "00000000-0000-4000-8000-000000000099";

        it.each(["markFailed", "markRequiresAttention"] as const)(
            "keeps a contract job payload through %s and clears every other kind",
            async (transition) => {
                queryRaw.mockResolvedValueOnce([row({
                    status: transition === "markFailed" ? "failed" : "requires_attention",
                })]);
                const transitioned = transition === "markFailed"
                    ? await repository.markFailed(row().id, leaseToken, "PRE_SEND_RETRY_EXHAUSTED")
                    : await repository.markRequiresAttention(row().id, leaseToken, "AMBIGUOUS_PROVIDER_STATE");

                expect(transitioned?.payload).toEqual({ clientId: 7 });
                const statement = sqlText(queryRaw.mock.calls[0][0]);
                const payloadCase = statement.slice(
                    statement.indexOf("payload = CASE"),
                    statement.indexOf("END,", statement.indexOf("payload = CASE")),
                );
                // Exactly two keep-branches, then NULL: the revision row, and a contract job.
                expect(payloadCase.match(/WHEN /g)).toHaveLength(2);
                expect(payloadCase).toContain("payload->>'kind' = 'service_record_revision' THEN payload");
                expect(payloadCase).toContain(CONTRACT_FRAGMENT_THEN);
                expect(payloadCase.trim().endsWith("ELSE NULL")).toBe(true);
                expect(payloadCase.indexOf(CONTRACT_FRAGMENT_THEN)).toBeLessThan(payloadCase.indexOf("ELSE NULL"));
            },
        );

        it("limits the contract keep-branch to staff jobs, so auto finalize and revision operation payloads are cleared", async () => {
            queryRaw.mockResolvedValueOnce([row({ status: "failed" })]);
            await repository.markFailed(row().id, leaseToken, "PRE_SEND_RETRY_EXHAUSTED");
            const statement = sqlText(queryRaw.mock.calls[0][0]);
            expect(statement).toContain("source = 'staff'");
            expect(statement).toContain("request_key NOT LIKE 'service-record-%'");
            expect(statement).toContain("NOT COALESCE(jsonb_typeof(payload) = 'object' AND payload ? 'kind', false)");
            // No branch other than the exact revision kind may keep a payload that has a kind.
            expect(statement).not.toContain("service_record_revision_operations");
        });

        it("records the end-date refusal as the job's own code and frees a staff job's active key", async () => {
            queryRaw.mockResolvedValueOnce([row({
                job_type: "finalize_document", document_id: "doc-1", status: "failed",
                active_key: null, last_error_code: "END_DATE_BEFORE_CONTRACT_START",
            })]);
            const transitioned = await repository.markFailed(row().id, leaseToken, "END_DATE_BEFORE_CONTRACT_START");
            const statement = sqlText(queryRaw.mock.calls[0][0]);
            const values = (queryRaw.mock.calls[0][0] as Prisma.Sql).values;
            expect(values).toContain("END_DATE_BEFORE_CONTRACT_START");
            expect(values).not.toContain("PRE_SEND_RETRY_EXHAUSTED");
            // Only the nightly source keeps its key; a staff job's key is released.
            expect(statement).toContain("AND source <> 'auto_finalize' THEN NULL");
            expect(transitioned).toMatchObject({
                status: "failed", lastErrorCode: "END_DATE_BEFORE_CONTRACT_START", activeKey: null,
            });
        });

        it("accepts a corrected finalize job for the same document once the refused job has released its key", async () => {
            // The refused job no longer holds `finalize:doc-1`, so the insert is not blocked by the
            // unique active key and returns the new job instead of the old one.
            const corrected = row({
                id: "00000000-0000-0000-0000-000000000002", job_type: "finalize_document", document_id: "doc-1",
                request_key: "corrected-request", active_key: "finalize:doc-1",
                payload: { documentId: "doc-1", prefillEndDate: "2026-12-30" },
            });
            queryRaw.mockResolvedValueOnce([corrected]);
            const result = await repository.enqueue({
                branchId: row().branch_id,
                clientId: 7,
                documentId: "doc-1",
                jobType: "finalize_document",
                source: "staff",
                requestKey: "corrected-request",
                activeKey: "finalize:doc-1",
                payload: { documentId: "doc-1", prefillEndDate: "2026-12-30" },
                payloadFingerprint: "c".repeat(64),
            });
            expect(result.existing).toBe(false);
            expect(result.job.id).toBe(corrected.id);
            expect(queryRaw).toHaveBeenCalledTimes(1);
        });

        it("keeps the terminal active_key rules unchanged", async () => {
            queryRaw.mockResolvedValueOnce([row({ status: "failed", active_key: null })]);
            await repository.markFailed(row().id, leaseToken, "PRE_SEND_RETRY_EXHAUSTED");
            const statement = sqlText(queryRaw.mock.calls[0][0]);
            expect(statement).toContain("AND source <> 'auto_finalize' THEN NULL");
            expect(statement).toContain("ELSE active_key");
        });
    });

    it("normalizes a caller-supplied retry code in the SQL parameters", async () => {
        queryRaw.mockResolvedValueOnce([row({ status: "queued" })]);
        await repository.scheduleRetry(dispatchJobId, dispatchLeaseToken, new Date(), "operation_lock_unavailable");
        const statement = queryRaw.mock.calls[0][0] as Prisma.Sql;
        expect(statement.values).toContain("OPERATION_LOCK_UNAVAILABLE");
        expect(statement.values).not.toContain("operation_lock_unavailable");
    });

    it.each(["markRequiresAttention", "markFailed"] as const)("normalizes a caller-supplied terminal code through %s", async (transition) => {
        queryRaw.mockResolvedValueOnce([row({ status: "requires_attention" })]);
        await repository[transition](dispatchJobId, dispatchLeaseToken, "ownership_changed");
        const statement = queryRaw.mock.calls[0][0] as Prisma.Sql;
        expect(statement.values).toContain("OWNERSHIP_CHANGED");
        expect(statement.values).not.toContain("ownership_changed");
    });

    it("scheduleRetry preserves the failed attempt's display detail", async () => {
        queryRaw.mockResolvedValueOnce([row({ status: "queued", progress_detail: "info-inserted" })]);
        const retried = await repository.scheduleRetry(dispatchJobId, dispatchLeaseToken, new Date(), "PRE_SEND_FAILURE");
        expect(retried?.progressDetail).toBe("info-inserted");
        expect(sqlText(queryRaw.mock.calls[0][0])).not.toContain("progress_detail");
    });

    describe("a staff finalize request meeting a waiting nightly job", () => {
        const staffUserId = "33333333-3333-4333-8333-333333333333";
        const nightly = (overrides: Record<string, unknown> = {}) => row({
            job_type: "finalize_document", source: "auto_finalize", document_id: "doc-1",
            request_key: "auto_finalize:doc-1:2026-12-29", active_key: "finalize:doc-1",
            payload: { documentId: "doc-1", prefillEndDate: "2026-12-10" }, attempts: 1,
            last_error_code: "HEADLESS_EXECUTION_FAILURE", ...overrides,
        });
        const staffPayload = { documentId: "doc-1", prefillEndDate: "2026-12-20" };
        const staffInput = {
            branchId: row().branch_id, clientId: 7, documentId: "doc-1", jobType: "finalize_document" as const,
            source: "staff" as const, requestKey: "staff-request", activeKey: "finalize:doc-1",
            payload: staffPayload, payloadFingerprint: "c".repeat(64), createdByUserId: staffUserId,
        };

        it("turns the waiting job into the staff's own job in one guarded update", async () => {
            const taken = nightly({
                source: "staff", request_key: "staff-request", payload: staffPayload, attempts: 0, last_error_code: null,
            });
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([nightly()]).mockResolvedValueOnce([taken]);

            const result = await repository.enqueue(staffInput);

            expect(result.existing).toBe(false);
            expect(result.job.source).toBe("staff");
            expect(queryRaw).toHaveBeenCalledTimes(3);
            const update = queryRaw.mock.calls[2][0] as Prisma.Sql;
            const statement = sqlText(update).replace(/\s+/g, " ");
            expect(statement).toContain("SET source =");
            expect(statement).toContain("attempts = 0, next_attempt_at = now()");
            expect(statement).toContain("status = 'queued' AND source = 'auto_finalize' AND job_type = 'finalize_document'");
            expect(statement).toContain("COALESCE(progress_step, '') NOT IN ('creating', 'sent')");
            expect(statement).toContain("COALESCE(progress_detail, '') NOT IN ('creating', 'sent')");
            expect(statement).not.toContain("SET active_key");
            expect(update.values).toEqual(expect.arrayContaining([
                "staff", "staff-request", JSON.stringify(staffPayload), "c".repeat(64), staffUserId, row().id,
            ]));
        });

        it("returns the nightly job as it is when the guarded update finds it claimed or already sent", async () => {
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([nightly()]).mockResolvedValueOnce([]);
            const result = await repository.enqueue(staffInput);
            expect(queryRaw).toHaveBeenCalledTimes(3);
            expect(result.existing).toBe(true);
            expect(result.job.source).toBe("auto_finalize");
        });

        it.each(["processing", "reconciling", "failed", "requires_attention"])("does not try to change a %s nightly job", async (status) => {
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([nightly({ status })]);
            const result = await repository.enqueue(staffInput);
            expect(result.existing).toBe(true);
            expect(queryRaw).toHaveBeenCalledTimes(2);
        });

        it("never lets a nightly request change a staff job", async () => {
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([nightly({ source: "staff", request_key: "staff-request" })]);
            const result = await repository.enqueue({
                ...staffInput, source: "auto_finalize", requestKey: "auto_finalize:doc-1:2026-12-30", createdByUserId: null,
            });
            expect(result.existing).toBe(true);
            expect(result.job.source).toBe("staff");
            expect(queryRaw).toHaveBeenCalledTimes(2);
        });

        it("replays the staff's own request key without rewriting the job", async () => {
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([nightly({
                source: "staff", request_key: "staff-request", payload_fingerprint: "c".repeat(64),
            })]);
            const result = await repository.enqueue(staffInput);
            expect(result.existing).toBe(true);
            expect(queryRaw).toHaveBeenCalledTimes(2);
        });
    });

    describe("claimRecovery", () => {
        const jobId = "00000000-0000-4000-8000-000000000001";
        const branchId = "00000000-0000-4000-8000-000000000010";
        const userId = "11111111-1111-4111-8111-111111111111";
        const now = new Date("2026-10-22T03:00:00.000Z");
        const input = { jobId, branchId, userId, now };
        const failedRow = (overrides: Record<string, unknown> = {}) => row({
            id: jobId,
            branch_id: branchId,
            status: "failed",
            active_key: null,
            progress_step: "preparing",
            completed_at: new Date("2026-10-22T02:00:00Z"),
            last_error_code: "PRE_SEND_RETRY_EXHAUSTED",
            client_name: "김산모",
            ...overrides,
        });

        it("claims atomically with every guard in the UPDATE", async () => {
            queryRaw.mockResolvedValueOnce([failedRow({
                progress_step: `manual_in_progress:${userId}:${now.getTime() + 600_000}`,
            })]);

            const result = await repository.claimRecovery(input);

            expect(result.kind).toBe("claimed");
            if (result.kind === "claimed") {
                expect(result.job.payload).toEqual({ clientId: 7 });
                expect(result.job.clientName).toBe("김산모");
            }
            expect(queryRaw).toHaveBeenCalledTimes(1);
            const call = queryRaw.mock.calls[0][0];
            const statement = sqlText(call);
            expect(statement).toContain("UPDATE \"eformsign_document_job\" AS j");
            expect(statement).toContain("j.branch_id = ");
            expect(statement).toContain(CONTRACT_FRAGMENT_J);
            expect(statement).toContain("j.status IN ('failed', 'requires_attention')");
            expect(statement).toContain("COALESCE(j.progress_step, '') NOT LIKE 'manual_in_progress:%'");
            expect(statement).toContain(
                "CASE WHEN j.progress_step ~ '^manual_in_progress:[^:]+:[0-9]{1,15}$'",
            );
            expect(statement).toContain("THEN split_part(j.progress_step, ':', 3)::bigint");
            expect(statement).toContain("ELSE 0 END) < ");
            expect(statement).toContain("j.progress_step LIKE 'manual_in_progress:' || ");
            expect(statement).toContain("LEFT JOIN \"client\" c ON c.id = claimed.client_id");
            expect(statement).toContain("updated_at = now()");
            const values = (call as { values: unknown[] }).values;
            expect(values).toContain(`manual_in_progress:${userId}:${now.getTime() + 600_000}`);
            expect(values).toContain(String(now.getTime()));
            expect(values).toContain(userId);
            expect(values).toContain(jobId);
            expect(values).toContain(branchId);
        });

        it("keeps generation-bound manual_send jobs out of the legacy resend claim path", async () => {
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([failedRow({
                contract_generation: "33333333-3333-4333-8333-333333333333",
                status: "requires_attention", cancellable: true,
            })]);
            await expect(repository.claimRecovery(input)).resolves.toEqual({ kind: "invalid_state", status: "requires_attention" });
            expect(sqlText(queryRaw.mock.calls[0][0])).toContain("j.contract_generation IS NULL");
        });

        it("reports not_found when the follow-up select finds no staff contract row for that branch", async () => {
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
            await expect(repository.claimRecovery(input)).resolves.toEqual({ kind: "not_found" });
            const followUp = sqlText(queryRaw.mock.calls[1][0]);
            expect(followUp).toContain("j.branch_id = ");
            expect(followUp).toContain(CONTRACT_FRAGMENT_J);
        });

        it("reports claimed_by_other with the live claim expiry", async () => {
            const expiresAt = now.getTime() + 300_000;
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([failedRow({
                status: "requires_attention",
                progress_step: `manual_in_progress:22222222-2222-4222-8222-222222222222:${expiresAt}`,
            })]);
            await expect(repository.claimRecovery(input)).resolves.toEqual({
                kind: "claimed_by_other",
                expiresAt: new Date(expiresAt),
            });
        });

        it.each([
            ["queued", "queued"],
            ["processing", "processing"],
            ["reconciling", "reconciling"],
            ["completed", "completed"],
        ])("reports invalid_state for a %s job", async (_label, status) => {
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([failedRow({ status })]);
            await expect(repository.claimRecovery(input)).resolves.toEqual({ kind: "invalid_state", status });
        });

        it("never reports an already resolved job as claimed", async () => {
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([failedRow({
                status: "completed",
                progress_step: "manual_resolved",
            })]);
            await expect(repository.claimRecovery(input)).resolves.toEqual({ kind: "invalid_state", status: "completed" });
        });

        it("rejects ids and users that could not be cast or would break the claim string", async () => {
            await expect(repository.claimRecovery({ ...input, jobId: "not-a-uuid" })).resolves.toEqual({ kind: "not_found" });
            await expect(repository.claimRecovery({ ...input, branchId: "x" })).resolves.toEqual({ kind: "not_found" });
            await expect(repository.claimRecovery({ ...input, userId: "a:b" })).rejects.toThrow("INVALID_MANUAL_CLAIM_USER");
            await expect(repository.claimRecovery({ ...input, userId: "a%" })).rejects.toThrow("INVALID_MANUAL_CLAIM_USER");
            expect(queryRaw).not.toHaveBeenCalled();
        });
    });

    describe("resolveManually", () => {
        const jobId = "00000000-0000-4000-8000-000000000001";
        const branchId = "00000000-0000-4000-8000-000000000010";
        const userId = "11111111-1111-4111-8111-111111111111";
        const now = new Date("2026-10-22T03:00:00.000Z");
        const input = { jobId, branchId, userId, now };
        const stuckRow = (overrides: Record<string, unknown> = {}) => row({
            id: jobId,
            branch_id: branchId,
            status: "requires_attention",
            progress_step: "reconciling",
            payload: null,
            completed_at: new Date("2026-10-22T02:00:00Z"),
            last_error_code: "AMBIGUOUS_PROVIDER_STATE",
            ...overrides,
        });

        it("resolves atomically, clearing payload and active key and keeping the error code", async () => {
            queryRaw.mockResolvedValueOnce([stuckRow({
                status: "completed",
                progress_step: "manual_resolved",
                active_key: null,
                client_name: "김산모",
            })]);

            const result = await repository.resolveManually(input);

            expect(result).toMatchObject({ kind: "resolved", job: { status: "completed", clientName: "김산모" } });
            const call = queryRaw.mock.calls[0][0];
            const statement = sqlText(call);
            expect(statement).toContain("SET status = 'completed', progress_step = ");
            expect(statement).toContain("active_key = NULL");
            expect(statement).toContain("payload = NULL");
            expect(statement).toContain("heartbeat_at = NULL, lease_token = NULL, updated_at = now()");
            expect(statement).not.toContain("last_error_code");
            expect(statement).toContain("j.branch_id = ");
            expect(statement).toContain(CONTRACT_FRAGMENT_J);
            expect(statement).toContain("j.status IN ('failed', 'requires_attention')");
            expect(statement).toContain("COALESCE(j.progress_step, '') NOT LIKE 'manual_in_progress:%'");
            expect(statement).toContain("CASE WHEN j.progress_step ~ '^manual_in_progress:[^:]+:[0-9]{1,15}$'");
            expect(statement).toContain("j.progress_step LIKE 'manual_in_progress:' || ");
            const values = (call as { values: unknown[] }).values;
            expect(values).toContain("manual_resolved");
            expect(values).toContain(now);
            expect(values).toContain(userId);
            expect(queryRaw).toHaveBeenCalledTimes(1);
        });

        it("is idempotent for a job staff already resolved", async () => {
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([stuckRow({
                status: "completed",
                progress_step: "manual_resolved",
                active_key: null,
            })]);
            await expect(repository.resolveManually(input)).resolves.toMatchObject({
                kind: "already_resolved",
                job: { status: "completed", progressStep: "manual_resolved" },
            });
        });

        it("maps the remaining misses", async () => {
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
            await expect(repository.resolveManually(input)).resolves.toEqual({ kind: "not_found" });

            const expiresAt = now.getTime() + 60_000;
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([stuckRow({
                progress_step: `manual_in_progress:22222222-2222-4222-8222-222222222222:${expiresAt}`,
            })]);
            await expect(repository.resolveManually(input)).resolves.toEqual({
                kind: "claimed_by_other",
                expiresAt: new Date(expiresAt),
            });

            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([stuckRow({ status: "processing" })]);
            await expect(repository.resolveManually(input)).resolves.toEqual({ kind: "invalid_state", status: "processing" });

            // A completed job that was not resolved by hand is not "already resolved".
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([stuckRow({ status: "completed", progress_step: "sent" })]);
            await expect(repository.resolveManually(input)).resolves.toEqual({ kind: "invalid_state", status: "completed" });
        });

        it("rejects malformed ids as not_found without querying", async () => {
            await expect(repository.resolveManually({ ...input, jobId: "nope" })).resolves.toEqual({ kind: "not_found" });
            expect(queryRaw).not.toHaveBeenCalled();
        });
    });

    describe("purgeExpiredAttentionPayloads", () => {
        it("nulls only contract requires_attention payloads older than seven days and keeps the active key", async () => {
            executeRaw.mockResolvedValueOnce(3);
            const now = new Date("2026-10-22T03:00:00.000Z");

            await expect(repository.purgeExpiredAttentionPayloads(now)).resolves.toBe(3);

            const call = executeRaw.mock.calls[0][0];
            const statement = sqlText(call);
            expect(statement).toContain(CONTRACT_FRAGMENT);
            expect(statement).toContain("status = 'requires_attention'");
            expect(statement).toContain("payload IS NOT NULL");
            expect(statement).toContain("SET payload = NULL, updated_at = now()");
            expect(statement).not.toContain("active_key");
            expect((call as { values: unknown[] }).values).toEqual([new Date("2026-10-15T03:00:00.000Z")]);
        });
    });

    describe("listRecentStaffFailures", () => {
        it.each([true, false])("projects cancellable=%s for the recovery notification sweep", async cancellable => {
            queryRaw.mockResolvedValueOnce([row({ status: "requires_attention", cancellable })]);

            const jobs = await repository.listRecentStaffFailures(new Date("2026-10-22T00:00:00.000Z"));

            expect(jobs[0]?.cancellable).toBe(cancellable);
            const statement = sqlText(queryRaw.mock.calls[0][0]);
            expect(statement).toContain("AS cancellable");
            expect(statement).toContain("FROM eformsign_contract_authority a");
        });

        it("selects contract failed and requires_attention rows since the cutoff with the client name", async () => {
            queryRaw.mockResolvedValueOnce([row({ status: "failed", client_name: "김산모" })]);
            const since = new Date("2026-10-22T00:00:00.000Z");

            const jobs = await repository.listRecentStaffFailures(since);

            expect(jobs).toHaveLength(1);
            expect(jobs[0]?.clientName).toBe("김산모");
            const call = queryRaw.mock.calls[0][0] as Prisma.Sql;
            const statement = sqlText(call);
            expect(statement).toContain(CONTRACT_FRAGMENT_J);
            expect(statement).toContain("j.status IN ('failed', 'requires_attention')");
            expect(statement).toContain("j.completed_at >= ");
            expect(statement).toContain("ORDER BY j.completed_at");
            expect(statement).toContain("LEFT JOIN \"client\" c ON c.id = j.client_id");
            const cutoff = call.text.match(/j\.completed_at >= \$(\d+)/);
            expect(call.values[Number(cutoff?.[1]) - 1]).toEqual(since);
        });
    });

    describe("summary and list for recoverable contract jobs", () => {
        const branchId = "00000000-0000-4000-8000-000000000010";

        it("counts contract failed rows from the last 7 days and unresolved rows, and lists their ids", async () => {
            queryRaw
                .mockResolvedValueOnce([{ active_count: 1, attention_count: 4, failed_count: 2, unresolved_count: 3 }])
                .mockResolvedValueOnce([
                    { head: "9", latest_ordinal: "9", id: "job-newest", completed_at: new Date("2026-11-03") },
                    { head: "9", latest_ordinal: "4", id: "job-middle", completed_at: new Date("2026-11-02") },
                    { head: "9", latest_ordinal: null, id: "job-oldest", completed_at: new Date("2026-11-01") },
                ]);

            await expect(repository.getSummary(branchId)).resolves.toEqual({
                initialRegenerations: [],
                noProviderDocumentConfirmable: [],
                activeCount: 1,
                requiresAttentionCount: 4,
                failedCount: 2,
                unresolvedCount: 3,
                unresolvedJobIds: ["job-newest", "job-middle", "job-oldest"],
                failureHistory: { head: "9", liveJobOrdinals: { "job-newest": "9", "job-middle": "4" } },
            });
            expect(queryRaw).toHaveBeenCalledTimes(4);

            const countsQuery = queryRaw.mock.calls[0][0] as Prisma.Sql;
            const counts = countsQuery.text;
            expect(counts).toContain("::int AS attention_count");
            expect(counts).toContain("JOB_CANCELLED_AFTER_DISPATCH");
            expect(counts).toContain("generationKind");
            expect(counts).toMatch(/FILTER \(\s*WHERE \(source = 'staff'[\s\S]*?\) AND status = 'failed'\s+AND progress_step IS DISTINCT FROM \$\d+\s+AND completed_at >= now\(\) - interval '7 days'\s*\)::int AS failed_count/);
            expect(counts).toContain("a.creation_job_id = eformsign_document_job.id");
            expect(counts).toContain("a.branch_id = eformsign_document_job.branch_id");
            expect(counts).toContain("a.client_id = eformsign_document_job.client_id AND a.phase <> 'closed'");
            expect(counts).toMatch(/OR status = 'requires_attention'[\s\S]*AS unresolved_count/);
            expect(countsQuery.values).toEqual(["cancelled", "superseded", branchId]);
            const ids = sqlText(queryRaw.mock.calls[1][0]);
            expect(ids).toContain(CONTRACT_FRAGMENT);
            expect(ids).toContain("ORDER BY completed_at DESC");
            expect((queryRaw.mock.calls[1][0] as Prisma.Sql).text).toMatch(/LIMIT \$\d+/);
            expect((queryRaw.mock.calls[1][0] as Prisma.Sql).values).toContain(50);
            // Head, ids and per-job ordinals come from one branch-scoped statement.
            expect(ids).toContain("MAX(ordinal)");
            expect(ids).toContain("e.job_id = live.id");
            expect((queryRaw.mock.calls[1][0] as Prisma.Sql).values.filter(value => typeof value === "string" && /^[0-9a-f-]{36}$/.test(value)))
                .toEqual(expect.arrayContaining([branchId]));
            expect((queryRaw.mock.calls[1][0] as Prisma.Sql).values.every(value => typeof value !== "string" || !/^[0-9a-f-]{36}$/.test(value) || value === branchId)).toBe(true);
        });

        it("moves recent contract failures into requiresAttention and out of recent", async () => {
            const terminalSince = new Date("2026-10-21T03:00:00.000Z");
            queryRaw.mockResolvedValueOnce([])
                .mockResolvedValueOnce([row({ status: "queued", client_name: "A" })])
                .mockResolvedValueOnce([
                    row({ id: "job-failed", status: "failed", client_name: "B" }),
                    row({ id: "job-attention", status: "requires_attention", payload: null, client_name: null }),
                ])
                .mockResolvedValueOnce([row({ id: "job-done", status: "completed", client_name: "C" })]);

            const list = await repository.listForBranch(branchId, terminalSince, 20);

            expect(list.active.map((job) => job.clientName)).toEqual(["A"]);
            expect(list.requiresAttention.map((job) => job.id)).toEqual(["job-failed", "job-attention"]);
            expect(list.requiresAttention[1]?.clientName).toBeNull();
            expect(list.recent.map((job) => job.id)).toEqual(["job-done"]);

            const attention = sqlText(queryRaw.mock.calls[2][0]);
            expect(attention).toContain("j.status = 'requires_attention'");
            expect(attention).toContain(`j.status = 'failed' AND ${CONTRACT_FRAGMENT_J}`);
            expect(attention).toContain("j.completed_at >= now() - interval '7 days'");
            expect(attention).toContain("ORDER BY NULL::int ASC NULLS LAST");
            expect(attention).toContain("j.completed_at DESC NULLS LAST, j.created_at DESC, j.id ASC");
            expect((queryRaw.mock.calls[2][0] as Prisma.Sql).text).toMatch(/LIMIT \$\d+/);
            expect((queryRaw.mock.calls[2][0] as Prisma.Sql).values.at(-1)).toBe(50);
            // The 7-day window is the repository's; terminalSince never narrows the attention list.
            expect((queryRaw.mock.calls[2][0] as { values: unknown[] }).values).not.toContain(terminalSince);

            const recent = sqlText(queryRaw.mock.calls[3][0]);
            expect(recent).toContain(`NOT (j.status = 'failed' AND (${CONTRACT_FRAGMENT_J} OR`);
            expect(recent).toContain("j.completed_at >= ");
            expect((queryRaw.mock.calls[3][0] as { values: unknown[] }).values).toContain(terminalSince);
            expect(queryRaw.mock.calls.slice(1, 4).every((call) => sqlText(call[0]).includes("LEFT JOIN \"client\" c ON c.id = j.client_id"))).toBe(true);
        });

        it("excludes superseded failures from popup counts and ids, retaining their recent history", async () => {
            queryRaw.mockResolvedValueOnce([{ unresolved_count: 0 }]).mockResolvedValueOnce([]);
            const summary = await repository.getSummary(branchId);
            expect(summary.unresolvedCount).toBe(0); expect(summary.unresolvedJobIds).toEqual([]);
            // The first two queries cover the popup counts and the merged contract/INITIAL id selection.
            for (const [query] of queryRaw.mock.calls.slice(0, 2)) {
                const statement = query as Prisma.Sql;
                const marker = statement.text.match(/status = 'failed' AND progress_step IS DISTINCT FROM \$(\d+)/);
                expect(marker).not.toBeNull();
                expect(statement.values[Number(marker?.[1]) - 1]).toBe("superseded");
            }
            queryRaw.mockReset().mockResolvedValue([]);
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([
                row({ id: "superseded", status: "failed", progress_step: "superseded", last_error_code: "PRE_SEND_RETRY_EXHAUSTED" }),
            ]);
            const list = await repository.listForBranch(branchId, new Date(0));
            expect(list.requiresAttention).toEqual([]); expect(list.recent[0]?.status).toBe("failed");
            const attention = queryRaw.mock.calls[2][0] as Prisma.Sql;
            const marker = attention.text.match(/j\.progress_step IS DISTINCT FROM \$(\d+)/);
            expect(attention.values[Number(marker?.[1]) - 1]).toBe("superseded");
            expect(attention.values).toContain("contract_gate_idle_before_click");
            expect(attention.values.slice(-3)).toEqual([branchId, "superseded", 50]);
            expect(queryRaw.mock.calls[3][0]).toMatchObject({
                text: expect.stringContaining("OR j.progress_step = $3"),
                values: [branchId, new Date(0), "superseded", 50],
            });
        });

        it("filters cancelled rows in summary and both history lists and maps the eligibility hint", async () => {
            queryRaw.mockResolvedValueOnce([{ failed_count: 0, unresolved_count: 0 }]).mockResolvedValueOnce([]);
            await repository.getSummary(branchId);
            for (const [query] of queryRaw.mock.calls.slice(0, 2)) expect((query as Prisma.Sql).text).toContain("JOB_CANCELLED_AFTER_DISPATCH");
            queryRaw.mockReset().mockResolvedValue([]);
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...row({ status: "requires_attention" }), cancellable: true }]).mockResolvedValueOnce([]);
            const list = await repository.listForBranch(branchId, new Date(0));
            expect(list.requiresAttention[0]?.cancellable).toBe(true);
            const attention = queryRaw.mock.calls[2][0] as Prisma.Sql, recent = queryRaw.mock.calls[3][0] as Prisma.Sql;
            expect(attention.text).toContain("JOB_CANCELLED_AFTER_DISPATCH"); expect(recent.text).toContain("JOB_CANCELLED_AFTER_DISPATCH");
            expect(attention.text).toContain("a.creation_job_id = j.id");
            expect(attention.text).toContain("a.generation = j.contract_generation");
            expect(attention.text).toContain("u.provider_document_id IS NULL OR u.provider_document_id ~ U&'^[");
            expect(attention.text).toContain("AS cancellable");
            expect(attention.text).toContain("AS retryable");
            const [cancellableSql, afterCancellableSql] = attention.text.split("AS cancellable");
            expect(cancellableSql).not.toContain("claim_expires_at");
            expect(cancellableSql).toContain("NOT IN ('creating', 'sent', 'superseded', 'cancelled')");
            const retryableSql = afterCancellableSql?.split("AS retryable")[0];
            expect(retryableSql).toContain("claim_expires_at");
            expect(retryableSql).not.toContain("'creating'");
            expect(retryableSql).not.toContain("PRE_SEND_RETRY_EXHAUSTED");
            expect((queryRaw.mock.calls[1][0] as Prisma.Sql).text).toContain("false AS retryable");
            expect(recent.text).toContain("false AS retryable");
        });

        it("vetoes linked and historical draft exposures in both list actions", async () => {
            queryRaw.mockResolvedValue([]);
            await repository.listForBranch(branchId, new Date(0));
            const statement = queryRaw.mock.calls[2][0] as Prisma.Sql;
            const [cancellable, retryable] = statement.text.split(/AS cancellable|AS retryable/);
            for (const action of [cancellable!, retryable!]) {
                const linked = action.match(/i\.uncertain_reason IS DISTINCT FROM \$(\d+)/);
                const historical = action.match(/u\.action = 'create_draft' AND u\.uncertain_reason = \$(\d+)\s+AND \(u\.status NOT IN \(([^)]+)\) OR \(u\.provider_document_id IS NULL OR u\.provider_document_id ~ U&/);
                expect(statement.values[Number(linked?.[1]) - 1]).toBe(EMBEDDED_CONTRACT_CREATE_EXPOSED);
                expect(statement.values[Number(historical?.[1]) - 1]).toBe(EMBEDDED_CONTRACT_CREATE_EXPOSED);
                const statuses = historical?.[2]?.match(/\d+/g)?.map(index => statement.values[Number(index) - 1]);
                expect(statuses).toEqual(["accepted", "reconciled_delivered"]);
            }
        });

        it("matches the SQL receipt character class to ECMAScript trim whitespace", async () => {
            queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
            await repository.listForBranch(branchId, new Date(0));
            const statement = queryRaw.mock.calls[2][0] as Prisma.Sql;
            const trimCodePoints = [
                0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x0020, 0x00a0, 0x1680,
                0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007,
                0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
            ];
            const whitespace = String.fromCodePoint(...trimCodePoints);
            const receipts = ["", ...trimCodePoints.map(code => String.fromCodePoint(code)), whitespace,
                "prior-accepted-normal-id", `${whitespace}prior-accepted-normal-id${whitespace}`,
                "\u0000", "\u0085", "\u180e", "\u200b", "\uffff"];
            const [cancellable, retryable] = statement.text.split(/AS cancellable|AS retryable/);
            for (const action of [cancellable!, retryable!]) {
                const patterns = [...action.matchAll(/u\.provider_document_id ~ U&'([^']+)'/g)];
                expect(patterns).toHaveLength(2);
                for (const [, pattern] of patterns) {
                    // Decode PostgreSQL U& four-digit escapes from the actual Prisma SQL text.
                    const sqlBlank = new RegExp(pattern!.replace(/\\([0-9a-f]{4})/gi,
                        (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16))), "u");
                    for (const receipt of receipts) {
                        expect({ receipt, blank: sqlBlank.test(receipt) }).toEqual({ receipt, blank: receipt.trim() === "" });
                    }
                }
            }
        });

        it("maps rows that carry no client_name column", async () => {
            queryRaw.mockResolvedValueOnce([row({ status: "queued" })]);
            const [job] = await repository.recoverStale(new Date());
            expect(job?.clientName).toBeNull();
        });
    });
});

describe("PLAN5 enqueue integrity refusals use the existing 409 boundary", () => {
    const next = { branchId: B, clientId: 2, jobType: "create_document" as const, source: "staff" as const,
        requestKey: "plan5-next", activeKey: "plan5-next", payload: { clientId: 2, contractData: data }, payloadFingerprint: F };
    it.each(["released-draft", "zero-ref"])("maps %s integrity refusal and keeps exact request replay first", async path => {
        const f = runtimeFixture();
        if (path === "released-draft") {
            await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan }); f.manual();
            const opened = await f.repository.open(J, B, U), claim = { jobId: J, branchId: B, userId: U, claimEpoch: opened.claimEpoch };
            const draft = await f.repository.beginDraft(claim, "template_ABC", { companyId: "company-abc", creatorId: "service@example.test", workflow: workflowPlan });
            await f.repository.releaseDraftBeforeOpen(claim, draft.id); f.state.authorities[0].claimExpiresAt = new Date(0);
            f.state.intents[1].fingerprint = "b".repeat(64);
        } else {
            await f.repository.markAutomaticUncertain(worker);
            Object.assign(f.state.jobs[0], { status: "requires_attention", leaseToken: null, payloadFingerprint: "b".repeat(64) });
        }
        const before = structuredClone(f.state), repo = new SbEformsignDocumentJobRepository(f.prisma);
        const replay = await repo.enqueue({ ...next, requestKey: "request", payloadFingerprint: f.state.jobs[0].payloadFingerprint });
        expect(replay).toMatchObject({ existing: true, job: { id: J } }); expect(f.state).toEqual(before);
        const error = await repo.enqueue(next).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ConflictException); expect((error as ConflictException).getStatus()).toBe(409);
        expect((error as ConflictException).getResponse()).toEqual({ code: "REQUEST_CONFLICT" }); expect(f.state).toEqual(before);
    });
});

describe("stored INITIAL finalization authorization and requeue", () => {
    const revisionId = "00000000-0000-4000-8000-000000000021";
    const stateId = "00000000-0000-4000-8000-000000000022";
    const requestKey = `service-record-initial-finalization:${revisionId}`;
    const immutablePayload = { frozen: true };
    const fingerprint = jest.requireActual<typeof import("application/services/eformsign-document-job.service")>(
        "application/services/eformsign-document-job.service").sha256CanonicalJson(immutablePayload);
    const context = { ...dispatchContext, revisionId, revisionNumber: 1, businessFingerprint: fingerprint,
        documentSyncStatus: "capability_unverified" as const, lifecycleStatus: "READY_TO_FINALIZE" };
    function setup(options: { job?: Record<string, unknown>; state?: Record<string, unknown>; owner?: Record<string, unknown>; stateCas?: number; jobCas?: boolean; superseded?: boolean } = {}) {
        const stored = row({ id: dispatchJobId, branch_id: dispatchBranchId, status: "processing", progress_step: "preparing",
            lease_token: dispatchLeaseToken, source: "auto_finalize", request_key: requestKey, payload_fingerprint: fingerprint,
            payload: { kind: "service_record_revision", generationKind: "INITIAL_FINALIZATION", revisionId,
                context, documentStateId: stateId, generation: "generation-1", documentVersion: 3,
                snapshotReference: requestKey, immutablePayload, payloadFingerprint: fingerprint }, ...options.job });
        if (["failed", "requires_attention"].includes(stored.status)) stored.lease_token = null;
        stored.last_error_code = "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED";
        const state = { id: stateId, branchId: dispatchBranchId, clientId: 7, serviceRecordCaseId: dispatchCaseId,
            revisionId, operation: "record_snapshot", generation: "generation-1", documentVersion: 3,
            inputFingerprint: fingerprint, workflowScope: { generationKind: "INITIAL_FINALIZATION", requestKey },
            status: "capability_unverified", version: 0, ...options.state };
        const owner = { currentRevisionId: revisionId, currentUsableRevisionId: null, currentUsableDocumentVersion: null,
            status: "READY_TO_FINALIZE", revisionNumber: 1, formVersion: 3, formVersionAtConfirm: 3, ...options.owner };
        const statements: string[] = [];
        const queryRaw = jest.fn(async (query: unknown) => {
            const sql = sqlText(query); statements.push(sql);
            if (sql.includes('UPDATE "eformsign_document_job"')) {
                return options.jobCas === false ? [] : [row({ ...stored, status: "queued", attempts: 0 })];
            }
            if (sql.includes('FROM "eformsign_document_job"')) return [stored];
            if (sql.includes('FROM "service_record_revision_document_state"')) return options.superseded ? [] : [state];
            if (sql.includes('FROM "service_record_case" AS record')) return [owner];
            if (sql.includes('FROM "client"')) return [{ id: 7 }];
            if (sql.includes('FROM "service_record_case"')) return [{ id: dispatchCaseId }];
            return [];
        });
        const executeRaw = jest.fn(async (query: unknown) => { statements.push(sqlText(query)); return options.stateCas ?? 1; });
        const tx = { $queryRaw: queryRaw, $executeRaw: executeRaw };
        const prisma = { $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)) };
        return { repository: new SbEformsignDocumentJobRepository(prisma as never), stored, state, statements, queryRaw, executeRaw, tx, prisma };
    }
    const authorize = (f: ReturnType<typeof setup>) => f.repository.authorizeForDispatch({ jobId: dispatchJobId, leaseToken: dispatchLeaseToken, expectedContext: context });
    it("refuses dispatch/requeue when a newer INITIAL generation supersedes the payload state", async () => {
        const f = setup({ superseded: true });
        await expect(authorize(f)).resolves.toMatchObject({ kind: "stale", reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED" });
        expect(f.statements.find(sql => sql.includes('FROM "service_record_revision_document_state"'))).toContain("newer_initial.created_at");
        expect(f.executeRaw).not.toHaveBeenCalled();
    });
    it.each([dispatchBranchId, "other-branch"])("refuses non-INITIAL revision operations before ownership checks or locks for branch %s", async (branchId) => {
        const f = setup({ job: {
            source: "staff", request_key: `service-record-revision-operations:${revisionId}`,
            payload: { kind: "service_record_revision_operations", context, operations: {} },
        } });
        await expect(f.repository.authorizeForDispatch({ jobId: dispatchJobId, leaseToken: dispatchLeaseToken,
            expectedContext: { ...context, branchId } })).resolves.toEqual({
            kind: "stale", reason: "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED",
        });
        expect(f.queryRaw).toHaveBeenCalledTimes(1);
        expect(f.statements.join("\n")).not.toMatch(/FOR\s+UPDATE|pg_(?:try_)?advisory/i);
        expect(f.executeRaw).not.toHaveBeenCalled();
    });
    it.each([{ branchId: "other-branch" }, { clientId: 99 }])("returns INITIAL scope changed for an expected owner mismatch %j", async (owner) => {
        const f = setup();
        await expect(f.repository.authorizeForDispatch({ jobId: dispatchJobId, leaseToken: dispatchLeaseToken,
            expectedContext: { ...context, ...owner } })).resolves.toEqual({
            kind: "stale", reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED",
        });
        expect(f.queryRaw).toHaveBeenCalledTimes(1);
        expect(f.executeRaw).not.toHaveBeenCalled();
    });
    it("returns INITIAL scope changed when the locked job reread has a different branch", async () => {
        const f = setup();
        const read = f.queryRaw.getMockImplementation()!; // setup always installs the SQL mock.
        f.queryRaw.mockImplementation(async (query: unknown) => {
            const result = await read(query);
            const sql = sqlText(query);
            return sql.includes('FROM "eformsign_document_job"') && sql.includes("FOR UPDATE")
                ? [{ ...f.stored, branch_id: "other-branch" }] : result;
        });
        await expect(authorize(f)).resolves.toEqual({
            kind: "stale", reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED",
        });
        expect(f.statements.some((sql) => sql.includes('FROM "eformsign_document_job"') && sql.includes("FOR UPDATE"))).toBe(true);
        expect(f.executeRaw).not.toHaveBeenCalled();
        expect(f.statements.some((sql) => sql.includes('UPDATE "eformsign_document_job"'))).toBe(false);
    });
    it("keeps lost ownership_changed for a non-revision create owner mismatch", async () => {
        const f = setup({ job: { source: "staff", request_key: "legacy-create", payload: { clientId: 7 } } });
        await expect(f.repository.authorizeForDispatch({ jobId: dispatchJobId, leaseToken: dispatchLeaseToken,
            expectedContext: { ...dispatchContext, branchId: "other-branch" } })).resolves.toEqual({
            kind: "lost", reason: "ownership_changed",
        });
        expect(f.queryRaw).toHaveBeenCalledTimes(1);
        expect(f.executeRaw).not.toHaveBeenCalled();
    });
    const requeue = (f: ReturnType<typeof setup>) => f.repository.requeueInitialFinalizationJob({ jobId: dispatchJobId, branchId: dispatchBranchId });
    const diagnose = (f: ReturnType<typeof setup>) => f.repository.diagnoseInitialFinalizationJob({ jobId: dispatchJobId, branchId: dispatchBranchId });
    function expectReadOnly(f: ReturnType<typeof setup>) {
        expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(f.statements[0]).toBe("SET TRANSACTION READ ONLY");
        expect(f.executeRaw).toHaveBeenCalledTimes(1);
        expect(sqlText(f.executeRaw.mock.calls[0]?.[0])).toBe("SET TRANSACTION READ ONLY");
        for (const sql of f.statements) {
            expect(sql).not.toMatch(/FOR\s+UPDATE|pg_(?:try_)?advisory|\b(?:UPDATE|INSERT|DELETE)\b/i);
            expect(sql).not.toMatch(/FROM "(?:client|employee_schedule|service_record_assignment|service_record_day|eformsign_doc)"/);
        }
    }
    it("diagnoses in one transaction with READ ONLY first and no write-set or row locks or writes", async () => {
        const f = setup({ job: { status: "requires_attention" } });
        await expect(diagnose(f)).resolves.toEqual({ kind: "diagnosed", jobId: dispatchJobId,
            verifier: true, jobEligible: true, stateStatus: "capability_unverified", progressStep: "preparing",
            payload: f.stored.payload });
        expectReadOnly(f);
        expect(f.statements.filter((sql) => sql.includes('FROM "eformsign_document_job"'))).toHaveLength(1);
        expect(f.statements.filter((sql) => sql.includes('FROM "service_record_revision_document_state"'))).toHaveLength(2);
        expect(f.statements.some((sql) => sql.includes('FROM "service_record_case" AS record'))).toBe(true);
        const statusRead = f.queryRaw.mock.calls.at(-1)?.[0] as Prisma.Sql;
        expect(statusRead.text).toContain('SELECT status FROM "service_record_revision_document_state"');
        expect(statusRead.values).toEqual([stateId, dispatchBranchId, 7, dispatchCaseId]);
    });
    it.each([
        { job: { request_key: "service-record-revision:revision-1" }, reason: "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED" },
        { state: { workflowScope: { requestKey } }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED" },
        { state: { status: "processing" }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_STATE_NOT_READY" },
        { owner: { currentRevisionId: "other" }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED" },
        { owner: { currentUsableRevisionId: "other", currentUsableDocumentVersion: 2 }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED" },
        { job: { payload_fingerprint: "c".repeat(64) }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED" },
    ])("preserves verifier refusals without locks or writes in diagnosis %#", async ({ reason, ...options }) => {
        const f = setup({ ...options, job: { status: "failed", ...options.job } });
        await expect(diagnose(f)).resolves.toMatchObject({ kind: "diagnosed", verifier: false, reason,
            jobEligible: true, stateStatus: options.state?.status ?? "capability_unverified" });
        expectReadOnly(f);
    });
    it.each([
        { branch_id: "other" },
        { client_id: 99 },
        { payload: { context: { ...context, branchId: "other" } } },
        { payload: { context: { ...context, formVersion: 0 } } },
        { payload: { context: { ...context, plannedSessionDates: [] } } },
        { payload: null },
        { payload: "invalid-json" },
    ])("hides out-of-scope or invalid dispatch contexts before verification %#", async (job) => {
        const f = setup({ job });
        await expect(diagnose(f)).resolves.toEqual({ kind: "not_found" });
        expectReadOnly(f);
        expect(f.statements).toHaveLength(2);
    });
    it("returns not_found for a missing job and null stateStatus for a missing state", async () => {
        const missingJob = setup();
        missingJob.queryRaw.mockResolvedValueOnce([]);
        await expect(diagnose(missingJob)).resolves.toEqual({ kind: "not_found" });
        expectReadOnly(missingJob);
        const missingState = setup({ job: { status: "failed" } });
        missingState.queryRaw.mockResolvedValueOnce([missingState.stored]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
        await expect(diagnose(missingState)).resolves.toMatchObject({ kind: "diagnosed", verifier: false,
            reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED", stateStatus: null });
        expectReadOnly(missingState);
    });
    it("allows INITIAL with client -> job -> state -> marker -> processing order and selects durable identity", async () => {
        const f = setup();
        await expect(authorize(f)).resolves.toEqual({ kind: "allow" });
        const clientLock = f.statements.findIndex((sql) => sql.includes('FROM "client"') && sql.includes("FOR UPDATE"));
        const jobLock = f.statements.findIndex((sql) => sql.includes('FROM "eformsign_document_job"') && sql.includes("FOR UPDATE"));
        const stateLock = f.statements.findIndex((sql) => sql.includes('FROM "service_record_revision_document_state"') && sql.includes("FOR UPDATE"));
        const marker = f.statements.findIndex((sql) => sql.includes('UPDATE "eformsign_document_job"'));
        const processing = f.statements.findIndex((sql) => sql.includes("status = 'processing', step = 'dispatch_authorized'"));
        expect(clientLock).toBeGreaterThanOrEqual(0);
        expect(jobLock).toBeGreaterThan(clientLock); expect(stateLock).toBeGreaterThan(jobLock);
        expect(marker).toBeGreaterThan(stateLock); expect(processing).toBeGreaterThan(marker);
        expect(f.statements[jobLock]).toContain('"source", "request_key"');
        expect(f.statements.find((sql) => sql.includes('FROM "service_record_case" AS record'))).toContain("client.deleted_at IS NULL");
    });
    it.each([
        { job: { request_key: "service-record-revision:revision-1" }, reason: "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED" },
        { state: { workflowScope: { requestKey } }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED" },
        { state: { status: "processing" }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_STATE_NOT_READY" },
        { owner: { currentRevisionId: "other" }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED" },
        { owner: { currentUsableRevisionId: "other", currentUsableDocumentVersion: 2 }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED" },
        { job: { payload_fingerprint: "c".repeat(64) }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED" },
    ])("rejects stale INITIAL without writes %#", async ({ reason, ...options }) => {
        const f = setup(options);
        await expect(authorize(f)).resolves.toEqual({ kind: "stale", reason });
        expect(f.statements.some((sql) => sql.includes("UPDATE" ) && !sql.includes("FOR UPDATE"))).toBe(false);
    });
    it("retains the public caller-transaction revision refusal", async () => {
        const f = setup();
        await expect(f.repository.authorizeForDispatchInTransaction(f.tx as never, { jobId: dispatchJobId,
            leaseToken: dispatchLeaseToken, expectedContext: context })).resolves.toEqual({ kind: "stale", reason: "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED" });
        expect(f.queryRaw).not.toHaveBeenCalled();
    });
    it("rolls back a lost state authorization CAS as lost rather than pre-send failure", async () => {
        const f = setup({ stateCas: 0 });
        await expect(authorize(f)).resolves.toEqual({ kind: "lost", reason: "SERVICE_RECORD_WRITE_TARGET_CHANGED" });
    });
    it("requeues a safe stopped INITIAL with pending state and zero job attempts", async () => {
        const f = setup({ job: { status: "requires_attention" } });
        await expect(requeue(f)).resolves.toMatchObject({ kind: "requeued", job: { status: "queued", attempts: 0 } });
        const stateUpdate = f.statements.find((sql) => sql.includes('UPDATE "service_record_revision_document_state"'));
        expect(stateUpdate).toContain("status = 'pending'"); expect(stateUpdate).toContain("attempts = attempts + 1");
        const jobUpdate = f.statements.find((sql) => sql.includes('UPDATE "eformsign_document_job"'));
        expect(jobUpdate).toContain("attempts = 0"); expect(jobUpdate).not.toContain("active_key =");
    });
    it("retains state FOR UPDATE locking during requeue", async () => {
        const f = setup({ job: { status: "failed" } });
        await requeue(f);
        expect(f.statements.find((sql) => sql.includes('FROM "service_record_revision_document_state"'))).toContain("FOR UPDATE");
        expect(f.statements).not.toContain("SET TRANSACTION READ ONLY");
    });
    it.each([
        { change: { progress_step: "creating" }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SEND_EVIDENCE_PRESENT" },
        { change: { progress_step: "dispatch_authorized" }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SEND_EVIDENCE_PRESENT" },
        { change: { status: "processing" }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_JOB_NOT_STOPPED" },
        { change: { status: "queued" }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_JOB_NOT_STOPPED" },
        { change: { status: "completed" }, reason: "SERVICE_RECORD_INITIAL_FINALIZATION_JOB_NOT_STOPPED" },
        { change: { source: "staff" }, reason: "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED" },
    ])("does not requeue unsafe or non-INITIAL jobs %#", async ({ change, reason }) => {
        const f = setup({ job: { status: "requires_attention", ...change } });
        await expect(requeue(f)).resolves.toMatchObject({ kind: "not_requeueable", reason });
        expect(f.executeRaw).not.toHaveBeenCalled();
        expect(f.statements.some((sql) => sql.includes('UPDATE "eformsign_document_job"'))).toBe(false);
    });
    it.each([
        { status: "processing", progress_step: "creating", reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SEND_EVIDENCE_PRESENT" },
        { status: "completed", progress_step: "dispatch_authorized", reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SEND_EVIDENCE_PRESENT" },
        { status: "failed", progress_step: "sent", reason: "SERVICE_RECORD_INITIAL_FINALIZATION_SEND_EVIDENCE_PRESENT" },
        { status: "queued", progress_step: "queued", reason: "SERVICE_RECORD_INITIAL_FINALIZATION_JOB_NOT_STOPPED" },
    ])("diagnosis and requeue share job ineligibility, checking send evidence first %#", async ({ reason, ...job }) => {
        const diagnostic = setup({ job });
        await expect(diagnose(diagnostic)).resolves.toMatchObject({ kind: "diagnosed", verifier: true,
            jobEligible: false, jobReason: reason });
        expectReadOnly(diagnostic);
        const stopped = setup({ job });
        await expect(requeue(stopped)).resolves.toEqual({ kind: "not_requeueable", reason });
        expect(stopped.executeRaw).not.toHaveBeenCalled();
    });
    it.each([null, "", "queued", "validating", "preparing"])("diagnoses pre-dispatch step %s as eligible for both stopped statuses", async (progress_step) => {
        for (const status of ["requires_attention", "failed"]) {
            const f = setup({ job: { status, progress_step } });
            await expect(diagnose(f)).resolves.toMatchObject({ kind: "diagnosed", verifier: true, jobEligible: true });
            expectReadOnly(f);
        }
    });
    it("hides cross-branch jobs before locking", async () => {
        const f = setup({ job: { branch_id: "other" } });
        await expect(requeue(f)).resolves.toEqual({ kind: "not_found" });
        expect(f.statements).toHaveLength(1); expect(f.executeRaw).not.toHaveBeenCalled();
    });
    it("throws when either requeue CAS loses", async () => {
        for (const change of [{ stateCas: 0 }, { jobCas: false }]) {
            const f = setup({ job: { status: "failed" }, ...change });
            await expect(requeue(f)).rejects.toBeInstanceOf(ConflictException);
        }
    });
});
