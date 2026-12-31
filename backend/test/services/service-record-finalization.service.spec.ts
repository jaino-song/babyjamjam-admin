import { Logger } from "@nestjs/common";
import { ServiceRecordFinalizationService } from "application/services/service-record-finalization.service";
import {
    SERVICE_RECORD_CASE_STATUS,
    ServiceRecordLifecycleService,
} from "application/services/service-record-lifecycle.service";
import { isServiceRecordAccessTokenUsable } from "application/services/service-record-token.service";
import { CreateAndSendServiceRecordSnapshotUsecase } from "application/usecases/eformsign-doc/create-and-send-service-record-snapshot.usecase";
import { getServiceRecordFinalizationDueAt, getServiceRecordTokenExpiresAt } from "domain/constants/service-record-link-message";
import { PrismaService } from "infrastructure/database/prisma.service";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";

const mockCaptureServiceRecordError = jest.fn();
const workerPrincipal = { branchId: "branch-1", source: "worker" as const };

jest.mock("infrastructure/observability/service-record-sentry", () => ({
    captureServiceRecordError: (...args: unknown[]) => mockCaptureServiceRecordError(...args),
}));

function setup(options: {
    claimCount?: number;
    tombstonedAtSend?: boolean;
    snapshotError?: Error;
    staleCount?: number;
    includeCandidate?: boolean;
    cutoff?: Date;
} = {}) {
    const candidate = {
        id: "case-1",
        branchId: "branch-1",
        finalizationAttempts: 0,
        status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE,
        nextAttemptAt: null,
        finalizationStartedAt: null,
        lastError: null,
    };
    const prisma = {
        system_setting: { findUnique: async ({ where: { key } }: { where: { key: string } }) => {
            if (key !== "service_record_in_house_cutoff_at") throw new Error("Unexpected system setting read");
            return options.cutoff ? { value: options.cutoff.toISOString() } : null;
        } },
        service_record_case: {
            count: jest.fn().mockResolvedValue(options.tombstonedAtSend ? 1 : 0),
            findMany: jest.fn()
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce(options.includeCandidate === false ? [] : [candidate]),
            updateMany: jest.fn().mockImplementation(({ where }) => {
                if (where.status === SERVICE_RECORD_CASE_STATUS.FINALIZING && where.finalizationStartedAt) {
                    return Promise.resolve({ count: options.staleCount ?? 0 });
                }
                if (where.id === candidate.id && where.OR) {
                    return Promise.resolve({ count: options.claimCount ?? 1 });
                }
                return Promise.resolve({ count: 1 });
            }),
        },
        service_record_snapshot_chunk: {
            count: jest.fn().mockResolvedValue(0),
        },
        service_record_token: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
    };
    const transaction = jest.fn(async (callback: (tx: typeof prisma) => Promise<unknown>) => callback(prisma));
    const prismaWithTransaction = Object.assign(prisma, { $transaction: transaction });
    const lifecycle = {
        completeServiceRecordSnapshotIfReady: jest.fn().mockResolvedValue(false),
        recompute: jest.fn(),
    };
    const snapshot = {
        executeCase: options.snapshotError
            ? jest.fn().mockRejectedValue(options.snapshotError)
            : jest.fn().mockResolvedValue({
                documentIds: ["doc-1", "doc-2"],
                documentId: "doc-1",
                chunkCount: 2,
            }),
    };
    const service = new ServiceRecordFinalizationService(
        prismaWithTransaction as unknown as PrismaService,
        lifecycle as unknown as ServiceRecordLifecycleService,
        snapshot as unknown as CreateAndSendServiceRecordSnapshotUsecase, createHolidayCalendarStub(),
    );
    return { service, prisma: prismaWithTransaction, lifecycle, snapshot, candidate };
}

const NOT_TOMBSTONED = { OR: [{ clientId: null }, { client: { is: { deletedAt: null } } }] };
const NOT_RETIRED = { OR: [{ babyId: null }, { baby: { is: { active: true } } }] };

function setupClientCompletion(endDate = new Date("2026-12-11"), completedAt = new Date("2026-12-14T15:00:00+09:00")) {
    const fixture = setup();
    const { prisma, candidate } = fixture;
    const client = {
        startDate: new Date("2026-11-20"),
        endDate,
        serviceStatus: "active",
        bookingConfirmedAt: new Date("2026-11-01"),
    };
    const firstCase = {
        ...candidate,
        clientId: 11,
        client: { endDate, deletedAt: null },
        completedAt,
        finalizationDueAt: getServiceRecordFinalizationDueAt(endDate),
        currentRevisionId: null,
    };
    const countedCase = {
        startDate: client.startDate,
        endDate,
        status: firstCase.status,
        finalizedAt: null,
        completedAt,
        requiredSessionCount: 1,
        days: [{ serviceDate: endDate, caseSessionIndex: 1 }],
    };
    const readCountableCases = jest.fn(async () => [countedCase]);
    const readLatch = jest.fn().mockResolvedValue(null);
    const findOpenSibling = jest.fn().mockResolvedValue(null);
    let cases: Array<Omit<typeof firstCase, "status" | "completedAt"> & {
        status: string;
        completedAt: Date | null;
    }> = [firstCase];
    const token = {
        active: true,
        revokedAt: null,
        verifiedAt: completedAt,
        lockedAt: null,
        failedAttempts: 0,
        expiresAt: new Date("2026-12-15T00:00:00+09:00"),
    };
    Object.assign(prisma, {
        admin_audit_event: { findFirst: readLatch },
        client: { findFirst: jest.fn(async () => client) },
    });
    Object.assign(prisma.service_record_case, {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
            cases.find(record => record.id === where.id) ?? null),
        findFirst: findOpenSibling,
    });
    prisma.service_record_case.findMany.mockReset().mockImplementation(async ({ where, select, cursor, take }) => {
        if (select?.days) return readCountableCases();
        if (!where.snapshotChunks) return [];
        const candidates = cases.filter(record => where.OR.some(
            (condition: { status: string }) => condition.status === record.status,
        ));
        const offset = cursor ? candidates.findIndex(({ id }) => id === cursor.id) + 1 : 0;
        return candidates.slice(offset, offset + take);
    });
    prisma.service_record_token.updateMany.mockImplementation(async ({ where, data }) => {
        if (where.serviceRecordCaseId === firstCase.id) Object.assign(token, data);
        return { count: 1 };
    });
    return {
        ...fixture,
        firstCase,
        client,
        countedCase,
        readCountableCases,
        readLatch,
        findOpenSibling,
        token,
        setCandidates: (records: typeof cases) => { cases = records; },
    };
}

function setupSkippedClientCompletion() {
    const fixture = setupClientCompletion();
    fixture.client.startDate = new Date("2026-12-10");
    fixture.countedCase.startDate = fixture.client.startDate;
    fixture.countedCase.days = [{ serviceDate: new Date("2026-12-09"), caseSessionIndex: 1 }];
    fixture.token.expiresAt = getServiceRecordTokenExpiresAt(fixture.client.endDate);
    return fixture;
}

describe("automatic finalization after client completion", () => {
    it("holds a skipped completion before and after the next KST midnight", async () => {
        const { service, prisma, token, snapshot } = setupSkippedClientCompletion();

        for (const time of ["2026-12-14T15:01:00+09:00", "2026-12-15T00:01:00+09:00"]) {
            const now = new Date(time);
            await expect(service.processDueCases(now)).resolves.toBe(0);
            expect(snapshot.executeCase).not.toHaveBeenCalled();
            expect(prisma.$transaction).not.toHaveBeenCalled();
            expect(token.active).toBe(true);
            expect(isServiceRecordAccessTokenUsable(token, now.getTime())).toBe(true);
        }
    });

    it("finalizes a skipped completion at the original caregiver link expiry", async () => {
        const { service, client, token, snapshot } = setupSkippedClientCompletion();
        const expiry = getServiceRecordTokenExpiresAt(client.endDate);

        await expect(service.processDueCases(new Date(expiry.getTime() - 1))).resolves.toBe(0);
        expect(snapshot.executeCase).not.toHaveBeenCalled();
        await expect(service.processDueCases(expiry)).resolves.toBe(1);
        expect(snapshot.executeCase).toHaveBeenCalledTimes(1);
        expect(token.active).toBe(false);
    });

    it("finalizes an unlatched client immediately when the last counted day is on the start date", async () => {
        const { service, client, countedCase, snapshot } = setupSkippedClientCompletion();
        countedCase.days = [{ serviceDate: client.startDate, caseSessionIndex: 1 }];

        await expect(service.processDueCases(new Date("2026-12-14T15:01:00+09:00"))).resolves.toBe(1);
        expect(snapshot.executeCase).toHaveBeenCalledTimes(1);
    });

    it("holds a skipped completion first seen in the claim transaction", async () => {
        const { service, prisma, countedCase, readCountableCases, token, snapshot } = setupSkippedClientCompletion();
        readCountableCases.mockResolvedValueOnce([{
            ...countedCase,
            days: [{ serviceDate: countedCase.startDate, caseSessionIndex: 1 }],
        }]);

        await expect(service.processDueCases(new Date("2026-12-14T15:01:00+09:00"))).resolves.toBe(0);
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(readCountableCases).toHaveBeenCalledTimes(2);
        expect(snapshot.executeCase).not.toHaveBeenCalled();
        expect(token.active).toBe(true);
    });

    it("finalizes a terminated client immediately even when the last counted day precedes the start date", async () => {
        const { service, client, snapshot } = setupSkippedClientCompletion();
        client.serviceStatus = "terminated";

        await expect(service.processDueCases(new Date("2026-12-14T15:01:00+09:00"))).resolves.toBe(1);
        expect(snapshot.executeCase).toHaveBeenCalledTimes(1);
    });

    it("preserves caregiver access through the completion day and revokes it at the next KST midnight", async () => {
        const { service, prisma, firstCase, readLatch, token, snapshot } = setupClientCompletion();
        readLatch.mockResolvedValue({
            createdAt: firstCase.completedAt,
            afterPayload: { completedAt: firstCase.completedAt.toISOString() },
        });

        for (const time of ["2026-12-14T20:00:00+09:00", "2026-12-14T23:59:59.999+09:00"]) {
            const now = new Date(time);
            expect(firstCase.finalizationDueAt.getTime()).toBeLessThan(now.getTime());
            await expect(service.processDueCases(now)).resolves.toBe(0);
            expect(prisma.$transaction).not.toHaveBeenCalled();
            expect(prisma.service_record_token.updateMany).not.toHaveBeenCalled();
            expect(isServiceRecordAccessTokenUsable(token, now.getTime())).toBe(true);
            expect(snapshot.executeCase).not.toHaveBeenCalled();
        }

        const midnight = new Date("2026-12-15T00:00:00+09:00");
        expect(isServiceRecordAccessTokenUsable(token, midnight.getTime())).toBe(false);
        await expect(service.processDueCases(midnight)).resolves.toBe(1);
        expect(snapshot.executeCase).toHaveBeenCalledTimes(1);
        expect(token).toMatchObject({ active: false, revokedAt: expect.any(Date) });
    });

    it("waits for an open twin and uses the last completion instant for both cases", async () => {
        const { service, prisma, firstCase, readLatch, findOpenSibling, snapshot, setCandidates } = setupClientCompletion();
        findOpenSibling.mockResolvedValueOnce({ id: "case-2" });
        await expect(service.processDueCases(new Date("2026-12-16T09:00:00+09:00"))).resolves.toBe(0);
        expect(findOpenSibling).toHaveBeenCalledWith({
            where: {
                branchId: firstCase.branchId, clientId: firstCase.clientId, id: { not: firstCase.id },
                AND: [
                    { status: { notIn: ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] }, ...NOT_RETIRED },
                    { completedAt: null, status: { notIn: ["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"] } },
                ],
            },
            select: { id: true },
        });
        const completedAt = new Date("2026-12-16T15:00:00+09:00");
        setCandidates([firstCase, { ...firstCase, id: "case-2", completedAt }]);
        readLatch.mockResolvedValue({ createdAt: completedAt, afterPayload: { completedAt: completedAt.toISOString() } });

        await expect(service.processDueCases(new Date("2026-12-16T23:59:59+09:00"))).resolves.toBe(0);
        expect(prisma.$transaction).not.toHaveBeenCalled();
        await expect(service.processDueCases(new Date("2026-12-17T00:00:00+09:00"))).resolves.toBe(2);
        expect(snapshot.executeCase).toHaveBeenNthCalledWith(1, firstCase.branchId, firstCase.id, workerPrincipal);
        expect(snapshot.executeCase).toHaveBeenNthCalledWith(2, firstCase.branchId, "case-2", workerPrincipal);
    });

    it("finalizes only the completed twin at the unlatched client's link expiry", async () => {
        const { service, prisma, firstCase, findOpenSibling, snapshot, setCandidates } = setupClientCompletion();
        const openSibling = {
            ...firstCase,
            id: "case-2",
            status: SERVICE_RECORD_CASE_STATUS.AWAITING_COMPLETION,
            completedAt: null,
        };
        setCandidates([firstCase, openSibling]);
        findOpenSibling.mockResolvedValue({ id: openSibling.id });

        await expect(service.processDueCases(new Date("2026-12-18T23:59:59.999+09:00"))).resolves.toBe(0);
        expect(prisma.$transaction).not.toHaveBeenCalled();

        await expect(service.processDueCases(new Date("2026-12-19T00:00:00+09:00"))).resolves.toBe(1);
        const claims = prisma.service_record_case.updateMany.mock.calls.filter(
            ([{ data }]) => data.status === SERVICE_RECORD_CASE_STATUS.FINALIZING,
        );
        expect(claims.map(([{ where }]) => where.id)).toEqual([firstCase.id]);
        expect(snapshot.executeCase).toHaveBeenCalledTimes(1);
        expect(snapshot.executeCase).toHaveBeenCalledWith(firstCase.branchId, firstCase.id, workerPrincipal);
    });

    it("finalizes a backfilled client on the next tick using the stored completion instant", async () => {
        const { service, readLatch, token } = setupClientCompletion(new Date("2026-11-28"));
        const backfilledAt = new Date("2026-12-18T11:00:00+09:00");
        readLatch.mockResolvedValue({
            createdAt: backfilledAt,
            afterPayload: { completedAt: "2026-12-14T06:00:00.000Z" },
        });

        await expect(service.processDueCases(new Date("2026-12-18T11:01:00+09:00"))).resolves.toBe(1);
        expect(token.active).toBe(false);
    });

    it("keeps immediate finalization for an unlatched client whose original end date predates the rule", async () => {
        const { service, findOpenSibling, token } = setupClientCompletion(new Date("2026-11-30"));
        await expect(service.processDueCases(new Date("2026-12-14T15:01:00+09:00"))).resolves.toBe(1);
        expect(findOpenSibling).not.toHaveBeenCalled();
        expect(token.active).toBe(false);
    });

    it("rechecks the deadline when a client completes between selection and claiming", async () => {
        const { service, prisma, firstCase, readLatch, snapshot } = setupClientCompletion();
        readLatch.mockResolvedValueOnce(null).mockResolvedValueOnce({
            createdAt: firstCase.completedAt,
            afterPayload: { completedAt: firstCase.completedAt.toISOString() },
        });

        await expect(service.processDueCases(new Date("2026-12-14T20:00:00+09:00"))).resolves.toBe(0);
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.service_record_case.updateMany).toHaveBeenCalledTimes(1); // stale-claim recovery only
        expect(snapshot.executeCase).not.toHaveBeenCalled();
    });

    it("scans past deferred cases when the first page fills before any case is due", async () => {
        const { service, firstCase, readLatch, snapshot, setCandidates } = setupClientCompletion();
        setCandidates([firstCase, { ...firstCase, id: "case-2", clientId: 12 }]);
        readLatch.mockImplementation(async ({ where: { targetId } }) => targetId === "11" ? {
            createdAt: firstCase.completedAt,
            afterPayload: { completedAt: firstCase.completedAt.toISOString() },
        } : null);

        await expect(service.processDueCases(new Date("2026-12-14T20:00:00+09:00"), 1)).resolves.toBe(1);
        expect(snapshot.executeCase).toHaveBeenCalledTimes(1);
        expect(snapshot.executeCase).toHaveBeenCalledWith(firstCase.branchId, "case-2", workerPrincipal);
    });
});

describe("ServiceRecordFinalizationService", () => {
    beforeEach(() => {
        mockCaptureServiceRecordError.mockClear();
    });
    it("continues the batch after a claim freeze fails without changing that case outcome", async () => {
        const { service, prisma, snapshot } = setup();
        const candidates = ["case-1", "case-2"].map(id => ({ id, branchId: "branch-1", finalizationAttempts: 0,
            status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE, nextAttemptAt: null, finalizationStartedAt: null, lastError: null }));
        prisma.service_record_case.findMany.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce(candidates);
        const update = prisma.service_record_case.updateMany.getMockImplementation()!;
        const error = new Error("GENERATION_SCOPE_CHANGED: sensitive provider detail");
        prisma.service_record_case.updateMany.mockImplementation(args => {
            if (args.where.id === "case-1" && args.where.OR) return Promise.reject(error);
            return update(args);
        });
        const log = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        try {
            await expect(service.processDueCases()).resolves.toBe(1);
            expect(snapshot.executeCase).toHaveBeenCalledTimes(1);
            expect(snapshot.executeCase).toHaveBeenCalledWith("branch-1", "case-2", workerPrincipal);
            expect(prisma.service_record_case.updateMany.mock.calls.filter(([args]) => args.where.id === "case-1")).toHaveLength(1);
            expect(prisma.service_record_token.updateMany).toHaveBeenCalledTimes(1);
            expect(mockCaptureServiceRecordError).toHaveBeenCalledWith(error, { operation: "auto-finalize", handled: true, caseId: "case-1" });
            expect(log).toHaveBeenCalledWith({ message: "Service record finalization claim failed", caseId: "case-1" });
        } finally { log.mockRestore(); }
    });
    it("waits before claiming a case again after its claim transaction failed, and gives that transaction 30 seconds", async () => {
        const { service, prisma, candidate, snapshot } = setup();
        const update = prisma.service_record_case.updateMany.getMockImplementation()!;
        let timedOut = true;
        prisma.service_record_case.updateMany.mockImplementation(args => {
            if (timedOut && args.where.id === candidate.id && args.where.OR) return Promise.reject(new Error("Transaction already closed"));
            return update(args);
        });
        const run = (at: string) => {
            prisma.service_record_case.findMany.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([candidate]);
            return service.processDueCases(new Date(at));
        };
        const claims = () => prisma.service_record_case.updateMany.mock.calls.filter(([args]) => args.where.id === candidate.id && args.where.OR).length;
        const log = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        try {
            await expect(run("2026-12-30T00:00:00+09:00")).resolves.toBe(0);
            expect(prisma.$transaction).toHaveBeenLastCalledWith(expect.any(Function), { maxWait: 5_000, timeout: 30_000 });
            await expect(run("2026-12-30T00:04:00+09:00")).resolves.toBe(0);
            expect(claims()).toBe(1);

            await expect(run("2026-12-30T00:05:00+09:00")).resolves.toBe(0);
            expect(claims()).toBe(2);
            // The second failure doubles the wait.
            await expect(run("2026-12-30T00:14:00+09:00")).resolves.toBe(0);
            expect(claims()).toBe(2);

            timedOut = false;
            await expect(run("2026-12-30T00:15:00+09:00")).resolves.toBe(1);
            expect(snapshot.executeCase).toHaveBeenCalledTimes(1);
        } finally { log.mockRestore(); }
    });
    it.each(["tombstone lookup", "claim release", "failure recording"])("continues after %s throws without changing the first case outcome", async stage => {
        const { service, prisma, snapshot } = setup();
        const candidates = ["case-1", "case-2"].map(id => ({ id, branchId: "branch-1", finalizationAttempts: 0,
            status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE, nextAttemptAt: null, finalizationStartedAt: null, lastError: null }));
        prisma.service_record_case.findMany.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce(candidates);
        const error = new Error("sensitive provider detail");
        if (stage === "tombstone lookup") prisma.service_record_case.count.mockRejectedValueOnce(error);
        if (stage === "claim release") prisma.service_record_case.count.mockResolvedValueOnce(1);
        if (stage === "failure recording") snapshot.executeCase.mockRejectedValueOnce(new Error("snapshot failed"));
        const update = prisma.service_record_case.updateMany.getMockImplementation()!;
        prisma.service_record_case.updateMany.mockImplementation(args => {
            if (args.where.id === "case-1" && !args.where.OR && stage !== "tombstone lookup") return Promise.reject(error);
            return update(args);
        });
        const log = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        try {
            await expect(service.processDueCases()).resolves.toBe(1);
            expect(snapshot.executeCase).toHaveBeenLastCalledWith("branch-1", "case-2", workerPrincipal);
            expect(snapshot.executeCase).toHaveBeenCalledTimes(stage === "failure recording" ? 2 : 1);
            expect(prisma.service_record_token.updateMany).toHaveBeenCalledTimes(1);
            const firstCaseWrites = prisma.service_record_case.updateMany.mock.calls.filter(([args]) => args.where.id === "case-1");
            expect(firstCaseWrites).toHaveLength(stage === "tombstone lookup" ? 1 : 2);
            expect(firstCaseWrites[0]![0].data.status).toBe(SERVICE_RECORD_CASE_STATUS.FINALIZING);
            if (stage !== "tombstone lookup") {
                expect(firstCaseWrites[1]![0].data.status).toBe(stage === "claim release"
                    ? SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE : SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED);
            }
            expect(mockCaptureServiceRecordError).toHaveBeenCalledWith(error, { operation: "auto-finalize", handled: true, caseId: "case-1" });
            expect(log).toHaveBeenCalledWith({ message: "Service record finalization candidate failed", caseId: "case-1" });
            expect(JSON.stringify(log.mock.calls)).not.toContain(error.message);
        } finally { log.mockRestore(); }
    });
    it("claims a ready case once, creates every chunk, and revokes remaining links", async () => {
        const { service, prisma, snapshot } = setup();

        await expect(service.processDueCases(new Date("2026-07-13T00:00:00.000Z"))).resolves.toBe(1);

        expect(snapshot.executeCase).toHaveBeenCalledWith("branch-1", "case-1", workerPrincipal);
        expect(prisma.service_record_case.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ id: "case-1" }),
                data: expect.objectContaining({ status: SERVICE_RECORD_CASE_STATUS.FINALIZING }),
            }),
        );
        expect(prisma.service_record_case.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: "case-1", status: SERVICE_RECORD_CASE_STATUS.FINALIZING },
                data: expect.objectContaining({ status: SERVICE_RECORD_CASE_STATUS.DOCUMENTS_CREATED }),
            }),
        );
        expect(prisma.service_record_token.updateMany).toHaveBeenCalledWith({
            where: { serviceRecordCaseId: "case-1", active: true },
            data: { active: false, revokedAt: expect.any(Date) },
        });
        expect(prisma.service_record_case.findMany).toHaveBeenNthCalledWith(3, expect.objectContaining({
            where: {
                snapshotChunks: { none: { status: "MANUAL_REVIEW" } },
                AND: [NOT_TOMBSTONED, NOT_RETIRED],
                OR: [
                    { status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE },
                    {
                        status: SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED,
                        nextAttemptAt: { lte: new Date("2026-07-13T00:00:00.000Z") },
                    },
                ],
            },
        }));
        expect(prisma.service_record_case.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
            where: {
                AND: [NOT_TOMBSTONED, NOT_RETIRED],
                OR: [
                    { status: SERVICE_RECORD_CASE_STATUS.WAITING_FOR_END },
                    {
                        finalizationDueAt: { lte: new Date("2026-07-13T00:00:00.000Z") },
                        status: {
                            in: [
                                SERVICE_RECORD_CASE_STATUS.SCHEDULED,
                                SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                            ],
                        },
                    },
                ],
            },
        }));
    });

    it("still selects and claims a legacy case when the in-house close candidate query fails", async () => {
        const cutoff = new Date("2026-07-01T00:00:00.000Z");
        const referenceDate = new Date("2026-07-13T00:00:00.000Z");
        const error = new Error("in-house close candidate query failed");
        const emptyQuery = jest.fn().mockResolvedValue([]);
        const failingQuery = jest.fn().mockRejectedValue(error);
        const control = setup({ cutoff });
        const failing = setup({ cutoff });
        Object.assign(control.prisma, { $queryRaw: emptyQuery });
        Object.assign(failing.prisma, { $queryRaw: failingQuery });
        const log = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

        try {
            for (const { service, prisma, snapshot } of [control, failing]) {
                await expect(service.processDueCases(referenceDate)).resolves.toBe(1);
                expect(prisma.service_record_case.findMany).toHaveBeenNthCalledWith(3, expect.objectContaining({
                    where: expect.objectContaining({ createdAt: { lt: cutoff } }),
                }));
                const claims = prisma.service_record_case.updateMany.mock.calls.filter(
                    ([{ data }]) => data.status === SERVICE_RECORD_CASE_STATUS.FINALIZING,
                );
                expect(claims).toEqual([[expect.objectContaining({
                    where: expect.objectContaining({ id: "case-1" }),
                })]]);
                expect(snapshot.executeCase).toHaveBeenCalledTimes(1);
                expect(snapshot.executeCase).toHaveBeenCalledWith("branch-1", "case-1", workerPrincipal);
            }
            expect(emptyQuery).toHaveBeenCalledTimes(1);
            expect(failingQuery).toHaveBeenCalledTimes(1);
            expect(failing.prisma.service_record_case.findMany.mock.calls)
                .toEqual(control.prisma.service_record_case.findMany.mock.calls);
            expect(log).toHaveBeenCalledTimes(1);
            expect(log).toHaveBeenCalledWith("Service record in-house close could not read candidates");
            expect(mockCaptureServiceRecordError).toHaveBeenCalledTimes(1);
            expect(mockCaptureServiceRecordError).toHaveBeenCalledWith(error, { operation: "auto-finalize", handled: true });
        } finally {
            log.mockRestore();
        }
    });

    it("never selects or claims a case whose client is a tombstone", async () => {
        const { service, prisma } = setup();

        await service.processDueCases();

        expect(prisma.service_record_case.findMany).toHaveBeenNthCalledWith(3, expect.objectContaining({
            where: expect.objectContaining({ AND: [NOT_TOMBSTONED, NOT_RETIRED] }),
        }));
        expect(prisma.service_record_case.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ id: "case-1", AND: [NOT_TOMBSTONED, NOT_RETIRED] }),
                data: expect.objectContaining({ status: SERVICE_RECORD_CASE_STATUS.FINALIZING }),
            }),
        );
    });

    it("sends nothing and leaves the case as it was when the client is deleted after the claim", async () => {
        const { service, prisma, snapshot } = setup({ tombstonedAtSend: true });

        await expect(service.processDueCases()).resolves.toBe(0);

        expect(snapshot.executeCase).not.toHaveBeenCalled();
        expect(prisma.service_record_case.count).toHaveBeenCalledWith({
            where: { id: "case-1", client: { is: { deletedAt: { not: null } } } },
        });
        expect(prisma.service_record_case.updateMany).toHaveBeenCalledWith({
            where: { id: "case-1", status: SERVICE_RECORD_CASE_STATUS.FINALIZING },
            data: expect.objectContaining({
                status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE,
                nextAttemptAt: null,
                finalizationAttempts: 0,
                lastError: null,
            }),
        });
        expect(prisma.service_record_case.updateMany).not.toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ id: "case-1" }),
                data: expect.objectContaining({ status: SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED }),
            }),
        );
        expect(prisma.service_record_token.updateMany).not.toHaveBeenCalled();
        expect(mockCaptureServiceRecordError).not.toHaveBeenCalled();
    });

    it("does not call eformsign when another instance already owns the DB claim", async () => {
        const { service, snapshot } = setup({ claimCount: 0 });

        await expect(service.processDueCases()).resolves.toBe(0);
        expect(snapshot.executeCase).not.toHaveBeenCalled();
    });

    it("does not complete reviewed snapshots until the lifecycle mirror-readiness gate allows it", async () => {
        const { service, prisma, lifecycle } = setup({ includeCandidate: false });
        prisma.service_record_case.findMany.mockReset()
            .mockResolvedValueOnce([{
                branchId: "branch-1",
                eformsignDocs: [{ documentId: "snapshot-062" }],
            }])
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([]);

        await expect(service.processDueCases()).resolves.toBe(0);

        expect(lifecycle.completeServiceRecordSnapshotIfReady).toHaveBeenCalledWith({
            branchId: "branch-1",
            documentId: "snapshot-062",
        });
        expect(prisma.service_record_case.updateMany).not.toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ status: SERVICE_RECORD_CASE_STATUS.COMPLETED }),
            }),
        );
    });

    it("records a retryable case failure when snapshot creation fails", async () => {
        const snapshotError = new Error("network failed");
        const { service, prisma } = setup({ snapshotError });

        await expect(service.processDueCases()).resolves.toBe(0);

        expect(prisma.service_record_case.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { id: "case-1", status: SERVICE_RECORD_CASE_STATUS.FINALIZING },
                data: expect.objectContaining({
                    status: SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED,
                    nextAttemptAt: expect.any(Date),
                    lastError: "network failed",
                }),
            }),
        );
        expect(mockCaptureServiceRecordError).toHaveBeenCalledTimes(1);
        expect(mockCaptureServiceRecordError).toHaveBeenCalledWith(snapshotError, {
            operation: "auto-finalize",
            handled: true,
            caseId: "case-1",
            retryCount: 1,
        });
    });

    it("recovers a stale FINALIZING claim for a later reconciliation run", async () => {
        const { service, prisma, snapshot } = setup({ staleCount: 1, includeCandidate: false });
        const referenceDate = new Date("2026-07-13T00:00:00.000Z");

        await expect(service.processDueCases(referenceDate)).resolves.toBe(0);

        expect(prisma.service_record_case.updateMany).toHaveBeenCalledWith({
            where: {
                status: SERVICE_RECORD_CASE_STATUS.FINALIZING,
                AND: [NOT_TOMBSTONED, NOT_RETIRED],
                finalizationStartedAt: { lte: new Date("2026-07-12T23:40:00.000Z") },
                snapshotChunks: {
                    none: {
                        status: "CREATE_REQUESTED",
                        createAttemptedAt: { gt: new Date("2026-07-12T23:40:00.000Z") },
                    },
                },
            },
            data: {
                status: SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED,
                nextAttemptAt: referenceDate,
                lastError: "Recovered stale finalization claim",
                version: { increment: 1 },
            },
        });
        expect(snapshot.executeCase).not.toHaveBeenCalled();
    });
});
