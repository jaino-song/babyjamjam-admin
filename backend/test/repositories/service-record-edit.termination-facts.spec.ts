import { Prisma } from "@prisma/client";
import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";

const branchId = "11111111-1111-4111-8111-111111111111";
const caseId = "22222222-2222-4222-8222-222222222222";
const clientId = 19;
const finalizedAt = new Date("2026-12-10T04:00:00.000Z");
const terminatedAt = new Date("2026-12-10T06:00:00.000Z");
const closesAt = new Date("2026-12-10T15:00:00.000Z");
const client = {
    serviceStatus: "terminated",
    startDate: new Date("2026-12-01T00:00:00.000Z"),
    endDate: new Date("2026-12-14T00:00:00.000Z"),
    duration: 10,
    fullPrice: "2848000", grant: "2614000", actualPrice: "234000",
    originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
    allowSaturdayService: true, allowSundayService: null, allowHolidayService: false,
};

function factsReader() {
    return {
        client: { findFirst: jest.fn().mockResolvedValue(client) },
        service_record_case: { findMany: jest.fn().mockResolvedValue([{
            id: caseId, status: "DOCUMENTS_CREATED", version: 7, babyId: "baby", requiredSessionCount: 10, finalizedAt,
            currentRevisionId: "revision", currentUsableRevisionId: null, currentUsableDocumentVersion: null,
            days: [
                { caseSessionIndex: 5, sessionIndex: 1, locked: true, serviceDate: new Date("2026-12-07T00:00:00.000Z") },
                { caseSessionIndex: null, sessionIndex: 6, locked: false, serviceDate: new Date("2026-12-09T00:00:00.000Z") },
            ],
        }]) },
        client_baby: { findMany: jest.fn().mockResolvedValue([{ id: "baby", active: true }]) },
        employee_schedule: {
            findFirst: jest.fn().mockResolvedValue({ id: 31 }),
            findMany: jest.fn().mockResolvedValue([]),
        },
        service_record_day_archive: { findFirst: jest.fn(), findMany: jest.fn() },
        admin_audit_event: { findFirst: jest.fn() },
        $queryRaw: jest.fn<Promise<unknown[]>, [Prisma.Sql]>().mockResolvedValue([{ id: "unresolved" }]),
        $transaction: jest.fn(),
    };
}

function requestedMarker() {
    return {
        id: "requested",
        actorUserId: branchId,
        createdAt: terminatedAt,
        beforePayload: {
            cases: [{ id: caseId, status: "MIGRATION_REVIEW_REQUIRED", version: 6, count: 10 }],
            snapshot: {
                client: {
                    startDate: "2026-12-01", endDate: "2026-12-14", duration: 10,
                    fullPrice: "2848000", grant: "2614000", actualPrice: "234000",
                    originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
                },
                schedules: [],
            },
        },
        afterPayload: {
            terminatedAt: terminatedAt.toISOString(), closesAt: closesAt.toISOString(),
            window: { scheduleId: 31, employeeIds: [41] }, stampedScheduleIds: [31],
        },
    };
}

describe("ServiceRecordEditRepository.loadClientTerminationFacts", () => {
    it("returns exact termination facts from the supplied transaction and reads only live rows", async () => {
        const prisma = factsReader();
        const tx = factsReader();
        const repository = new ServiceRecordEditRepository(prisma as never);
        await expect(repository.loadClientTerminationFacts(tx as never, branchId, clientId)).resolves.toEqual({
            client: { ...client, startDate: "2026-12-01", endDate: "2026-12-14", allowSundayService: false },
            hasLiveSchedule: true,
            cases: [{
                caseId, status: "DOCUMENTS_CREATED", version: 7, babyId: "baby", requiredSessionCount: 10,
                finalizedAt: finalizedAt.toISOString(), hasCurrentRevision: true, documentsBlockTrim: true,
                rows: [
                    { sessionIndex: 5, serviceDate: "2026-12-07", submitted: true },
                    { sessionIndex: 6, serviceDate: "2026-12-09", submitted: false },
                ],
            }],
            babies: [{ id: "baby", active: true }],
        });
        expect(tx.client.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: clientId, branchId, deletedAt: null },
            select: expect.objectContaining({ serviceStatus: true }),
        }));
        expect(tx.service_record_case.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { branchId, clientId, client: { branchId, deletedAt: null } },
            select: expect.objectContaining({
                requiredSessionCount: true, finalizedAt: true, currentRevisionId: true,
                days: expect.objectContaining({
                    where: { branchId },
                    select: { caseSessionIndex: true, sessionIndex: true, serviceDate: true, locked: true },
                }),
            }),
        }));
        expect(tx.client_baby.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { branchId, clientId } }));
        expect(tx.employee_schedule.findFirst).toHaveBeenCalledWith({
            where: { branchId, clientId, replaced: false, terminatedAt: null, client: { branchId, deletedAt: null } },
            orderBy: { id: "desc" },
            select: { id: true },
        });
        expect(tx.service_record_day_archive.findMany).not.toHaveBeenCalled();
        expect(tx.service_record_day_archive.findFirst).not.toHaveBeenCalled();
        expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
        const [query] = tx.$queryRaw.mock.calls[0]!;
        expect(query.strings.join("")).not.toContain("FOR UPDATE");
        expect(query.values.slice(0, 3)).toEqual([branchId, clientId, caseId]);
        expect(prisma.client.findFirst).not.toHaveBeenCalled();
        expect(prisma.$queryRaw).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(tx.$transaction).not.toHaveBeenCalled();
    });

    it("reads without a transaction and reports when no schedule is live", async () => {
        const prisma = factsReader();
        prisma.employee_schedule.findFirst.mockResolvedValue(null);
        const repository = new ServiceRecordEditRepository(prisma as never);
        await expect(repository.loadClientTerminationFacts(null, branchId, clientId))
            .resolves.toMatchObject({ hasLiveSchedule: false });
        expect(prisma.client.findFirst).toHaveBeenCalledTimes(1);
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it("returns null before reading related data for a missing branch-owned live client", async () => {
        const prisma = factsReader();
        prisma.client.findFirst.mockResolvedValue(null);
        const repository = new ServiceRecordEditRepository(prisma as never);
        await expect(repository.loadClientTerminationFacts(null, branchId, clientId)).resolves.toBeNull();
        expect(prisma.service_record_case.findMany).not.toHaveBeenCalled();
        expect(prisma.employee_schedule.findFirst).not.toHaveBeenCalled();
    });
});

describe("ServiceRecordEditRepository.loadClientTerminationPreviewMarker", () => {
    it.each([
        ["2848000", false, []],
        ["2500000", true, ["client.fullPrice"]],
    ])("compares current amount %s with the press snapshot", async (fullPrice, changed, differences) => {
        const prisma = factsReader();
        const request = requestedMarker();
        prisma.admin_audit_event.findFirst.mockResolvedValueOnce(request).mockResolvedValueOnce(null);
        prisma.client.findFirst.mockResolvedValue({ ...client, fullPrice });
        const repository = new ServiceRecordEditRepository(prisma as never);

        await expect(repository.loadClientTerminationPreviewMarker(branchId, clientId)).resolves.toMatchObject({
            kind: "pending",
            actorUserId: request.actorUserId,
            cases: [{ id: caseId, status: "MIGRATION_REVIEW_REQUIRED" }],
            terminatedAt,
            recordWindowClosesAt: closesAt,
            snapshotComparison: { changed, differences },
        });
        const auditScope = { branchId, tenantId: branchId, targetType: "client", targetId: "19" };
        expect(prisma.admin_audit_event.findFirst).toHaveBeenNthCalledWith(1, expect.objectContaining({
            where: { ...auditScope, action: "client.service_termination_requested" },
        }));
        expect(prisma.admin_audit_event.findFirst).toHaveBeenNthCalledWith(2, expect.objectContaining({
            where: { ...auditScope, action: { in: [
                "client.service_termination_settled", "client.service_termination_skipped",
            ] }, correlationId: request.id },
        }));
        expect(prisma.employee_schedule.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { branchId, clientId, replaced: false },
        }));
    });

    it("reports no record window when the requested marker has no binding", async () => {
        const prisma = factsReader();
        const request = requestedMarker();
        prisma.admin_audit_event.findFirst.mockResolvedValueOnce({
            ...request, afterPayload: { ...request.afterPayload, window: null },
        }).mockResolvedValueOnce(null);
        const repository = new ServiceRecordEditRepository(prisma as never);
        await expect(repository.loadClientTerminationPreviewMarker(branchId, clientId))
            .resolves.toMatchObject({ kind: "pending", recordWindowClosesAt: null });
    });

    it.each([null, { ...requestedMarker(), afterPayload: { terminatedAt: "malformed" } }])(
        "maps a missing or unparseable newest request to a null marker",
        async (row) => {
            const prisma = factsReader();
            prisma.admin_audit_event.findFirst.mockResolvedValue(row);
            const repository = new ServiceRecordEditRepository(prisma as never);
            await expect(repository.loadClientTerminationPreviewMarker(branchId, clientId)).resolves.toBeNull();
            expect(prisma.admin_audit_event.findFirst).toHaveBeenCalledTimes(1);
            expect(prisma.client.findFirst).not.toHaveBeenCalled();
        },
    );

    it("reads a resolution without comparing the current snapshot", async () => {
        const prisma = factsReader();
        const marker = {
            id: "resolution", action: "client.service_termination_skipped", reason: "reverted",
            createdAt: closesAt, beforePayload: { count: 10 }, afterPayload: null,
        };
        prisma.admin_audit_event.findFirst.mockResolvedValueOnce(requestedMarker()).mockResolvedValueOnce(marker);
        const repository = new ServiceRecordEditRepository(prisma as never);
        await expect(repository.loadClientTerminationPreviewMarker(branchId, clientId)).resolves.toEqual({
            kind: "skipped", reason: "reverted", resolvedAt: closesAt, beforePayload: { count: 10 }, afterPayload: null,
        });
        expect(prisma.client.findFirst).not.toHaveBeenCalled();
    });
});
