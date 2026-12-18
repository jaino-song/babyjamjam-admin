import type { Prisma } from "@prisma/client";

import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";

const branchId = "11111111-1111-4111-8111-111111111111";
const serviceRecordCaseId = "22222222-2222-4222-8222-222222222222";
const expectedRevisionId = "33333333-3333-4333-8333-333333333333";
const newRevisionId = "44444444-4444-4444-8444-444444444444";
const actorUserId = "55555555-5555-4555-8555-555555555555";
const clientId = 19;
const requiredSessionCount = 18;
const endDate = "2026-04-18";
const previousEndDate = "2026-04-22";
const input = { branchId, clientId, serviceRecordCaseId, expectedRevisionId, actorUserId, requiredSessionCount, endDate, previousEndDate };

const plannedSessions = Array.from({ length: 20 }, (_, index) => {
    const serviceDate = `2026-04-${String(index + 1).padStart(2, "0")}`;
    return { sessionIndex: index + 1, serviceDate, originalDate: serviceDate };
});
const oldRevision = {
    id: expectedRevisionId, branchId, serviceRecordCaseId, revisionNumber: 5, plannedSessions,
    payload: {
        requiredSessionCount: 20, plannedSessions, startDate: "2026-04-01", endDate: "2026-04-20",
        header: { momName: "Customer" }, completeness: "partial",
        sessions: [plannedSessions[0]!, plannedSessions[1]!, plannedSessions[2]!, plannedSessions[18]!],
    },
    provenance: { source: "wizard" }, formVersionAtConfirm: 3, snapshotReference: "old-reference",
};

function harness({ revisions = [oldRevision], blocking = false }: { revisions?: typeof oldRevision[]; blocking?: boolean } = {}) {
    const tx = {
        $queryRaw: jest.fn(async (query: Prisma.Sql) => {
            if (query.sql.includes('FROM "service_record_revision_document_state" AS state')) {
                return blocking ? [{ id: "state", status: "pending" }] : [];
            }
            if (query.sql.includes("FROM service_record_case")) return [{ id: serviceRecordCaseId }];
            return [];
        }),
        $executeRaw: jest.fn(),
        service_record_revision: {
            findFirst: jest.fn(async ({ where }: { where: { id?: string; branchId: string; serviceRecordCaseId: string } }) =>
                revisions.find((row) => row.branchId === where.branchId && row.serviceRecordCaseId === where.serviceRecordCaseId
                    && (where.id === undefined || row.id === where.id)) ?? null),
            create: jest.fn(({ data }: { data: object }) => ({ ...data, id: newRevisionId, confirmedAt: new Date() })),
            update: jest.fn(),
        },
        service_record_case: { update: jest.fn(), updateMany: jest.fn() },
        service_record_revision_document_state: { create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
        eformsign_document_job: { create: jest.fn(), updateMany: jest.fn() },
        message_trigger_job: { upsert: jest.fn() },
    };
    const prisma = { $transaction: jest.fn() };
    const repository = new ServiceRecordEditRepository(prisma as never);
    return { tx, prisma, append: () => repository.appendEndDateTrimRevisionInTransaction(tx as never, input) };
}

describe("ServiceRecordEditRepository.appendEndDateTrimRevisionInTransaction", () => {
    it("locks revisions and blocking states, then appends only the next immutable revision on the supplied transaction", async () => {
        const { tx, prisma, append } = harness();

        await expect(append()).resolves.toEqual({ status: "appended", revisionId: newRevisionId, revisionNumber: 6 });

        const [revisionLock, stateLock, caseLock] = tx.$queryRaw.mock.calls.map(([query]) => query);
        expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
        expect(revisionLock?.strings.join("")).toMatch(/FROM service_record_revision\s+WHERE[\s\S]*FOR UPDATE/);
        expect(revisionLock?.values).toEqual([branchId, serviceRecordCaseId]);
        expect(stateLock?.strings.join("")).toMatch(/FROM "service_record_revision_document_state"[\s\S]*FOR UPDATE OF state/);
        expect(stateLock?.values.slice(0, 3)).toEqual([branchId, clientId, serviceRecordCaseId]);
        expect(caseLock?.strings.join("")).toMatch(/FROM service_record_case[\s\S]*FOR UPDATE/);
        expect(tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(tx.service_record_revision.findFirst.mock.invocationCallOrder[0]!);
        expect(tx.service_record_revision.findFirst).toHaveBeenNthCalledWith(1, expect.objectContaining({
            where: { id: expectedRevisionId, branchId, serviceRecordCaseId },
        }));
        expect(tx.service_record_revision.findFirst).toHaveBeenNthCalledWith(2, {
            where: { branchId, serviceRecordCaseId }, orderBy: { revisionNumber: "desc" }, select: { revisionNumber: true },
        });
        const trimmedPlan = plannedSessions.slice(0, 18);
        expect(tx.service_record_revision.create).toHaveBeenCalledTimes(1);
        expect(tx.service_record_revision.create).toHaveBeenCalledWith({ data: {
            branchId, serviceRecordCaseId, revisionNumber: 6, confirmedByUserId: actorUserId,
            provenance: oldRevision.provenance, formVersionAtConfirm: 3, snapshotReference: null,
            payload: { ...oldRevision.payload, requiredSessionCount: 18, endDate, plannedSessions: trimmedPlan, sessions: oldRevision.payload.sessions.slice(0, 3) },
            plannedSessions: trimmedPlan,
            beforeSnapshot: {
                snapshotVersion: 1, startDate: oldRevision.payload.startDate, endDate: previousEndDate,
                header: oldRevision.payload.header, plannedSessions,
                sessions: oldRevision.payload.sessions.map(({ sessionIndex, serviceDate }) => ({
                    sessionIndex, serviceDate, answers: null, etcService: null, notes: null, paymentConfirmed: null,
                    employeeId: null, employeeNameSnapshot: null, clientSignatureFingerprint: null,
                })),
            },
        } });
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(tx.$executeRaw).not.toHaveBeenCalled();
        for (const write of [tx.service_record_revision.update, ...Object.values(tx.service_record_case),
            ...Object.values(tx.service_record_revision_document_state), ...Object.values(tx.eformsign_document_job),
            ...Object.values(tx.message_trigger_job)]) {
            expect(write).not.toHaveBeenCalled();
        }
    });

    it("stops at a blocking state row without reading or writing a revision", async () => {
        const { tx, append } = harness({ blocking: true });
        await expect(append()).resolves.toEqual({ status: "blocked" });
        expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
        expect(tx.service_record_revision.findFirst).not.toHaveBeenCalled();
        expect(tx.service_record_revision.create).not.toHaveBeenCalled();
    });

    it.each([
        ["missing", []],
        ["foreign branch", [{ ...oldRevision, branchId: "foreign-branch" }]],
        ["foreign case", [{ ...oldRevision, serviceRecordCaseId: "foreign-case" }]],
    ] as const)("does not append when the expected revision is %s", async (_reason, revisions) => {
        const { tx, append } = harness({ revisions: [...revisions] });
        await expect(append()).resolves.toEqual({ status: "blocked" });
        expect(tx.service_record_revision.findFirst).toHaveBeenCalledTimes(1);
        expect(tx.service_record_revision.create).not.toHaveBeenCalled();
    });

    it("does not append an unreadable revision", async () => {
        const { tx, append } = harness({ revisions: [{ ...oldRevision, payload: { ...oldRevision.payload, plannedSessions: [] } }] });
        await expect(append()).resolves.toEqual({ status: "unreadable" });
        expect(tx.service_record_revision.findFirst).toHaveBeenCalledTimes(1);
        expect(tx.service_record_revision.create).not.toHaveBeenCalled();
    });
});
