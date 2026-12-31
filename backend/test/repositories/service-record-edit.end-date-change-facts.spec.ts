import { Prisma, type service_record_case } from "@prisma/client";
import { CLIENT_LIVE_SCHEDULE_ORDER, clientLiveScheduleWhere } from "application/policies/employee-schedule-invariants.policy";
import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";

const branchId = "11111111-1111-4111-8111-111111111111";
const otherBranch = "22222222-2222-4222-8222-222222222222";
const caseId = "33333333-3333-4333-8333-333333333333";
const clientId = 19;
const start = new Date("2026-04-03T00:00:00Z");
const end = new Date("2026-04-30T00:00:00Z");
const client = {
    id: clientId, branchId, deletedAt: null, name: "Customer",
    duration: 20, startDate: start, endDate: end, fetalConfirmation: "CONFIRMED",
    fullPrice: "2049600", grant: "1216133", actualPrice: "833467",
    originalDuration: 21, originalFullPrice: "2196000", originalGrant: "1303000", originalActualPrice: "893000",
    allowSaturdayService: true, allowHolidayService: null, serviceStatus: null, eDocId: null,
};
const rows = [
    { branchId, locked: true, serviceDate: new Date("2026-04-07T00:00:00Z") },
    { branchId, locked: false, serviceDate: new Date("2026-04-06T00:00:00Z") },
    { branchId: otherBranch, locked: true, serviceDate: new Date("2026-04-09T00:00:00Z") },
    { branchId, locked: true, serviceDate: new Date("2026-04-03T00:00:00Z") },
];

type RevisionPointers = Pick<service_record_case,
    "currentRevisionId" | "currentUsableRevisionId" | "currentUsableDocumentVersion">;

function factsReader(
    storedClient: Omit<typeof client, "deletedAt"> & { deletedAt: Date | null } = client,
    revisionPointers: Partial<RevisionPointers> = {},
) {
    const findClient = jest.fn(async ({ where }: { where: { id: number; branchId: string; deletedAt: Date | null } }) =>
        storedClient.id === where.id && storedClient.branchId === where.branchId && storedClient.deletedAt === where.deletedAt
            ? storedClient : null);
    const findCases = jest.fn(async ({ select: { days } }: {
        select: { days: { where: { branchId: string }; orderBy: { serviceDate: "asc" | "desc" } } };
    }) => [{
        id: caseId, status: "IN_PROGRESS", version: 7, babyId: null,
        currentRevisionId: null, currentUsableRevisionId: null, currentUsableDocumentVersion: null,
        ...revisionPointers,
        days: rows.filter((row) => row.branchId === days.where.branchId)
            .sort((a, b) => (days.orderBy.serviceDate === "asc" ? 1 : -1) * (a.serviceDate.getTime() - b.serviceDate.getTime()))
            .map(({ serviceDate, locked }) => ({ serviceDate, locked })),
    }]);
    const findBabies = jest.fn().mockResolvedValue([{ id: "baby", active: true }]);
    return {
        client: { findFirst: findClient },
        service_record_case: { findMany: findCases },
        client_baby: { findMany: findBabies },
        employee_schedule: { findFirst: jest.fn().mockResolvedValue(null) },
        service_record_day_archive: { findFirst: jest.fn().mockResolvedValue(null) },
        $queryRaw: jest.fn<Promise<unknown[]>, [Prisma.Sql]>().mockResolvedValue([]),
        $transaction: jest.fn(),
    };
}

function expectFactsWhere(db: ReturnType<typeof factsReader>) {
    expect(db.client.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: clientId, branchId, deletedAt: null },
        select: expect.objectContaining({
            fullPrice: true, grant: true, actualPrice: true,
            originalDuration: true, originalFullPrice: true, originalGrant: true, originalActualPrice: true,
        }),
    }));
    expect(db.service_record_case.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { branchId, clientId, client: { branchId, deletedAt: null } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: expect.objectContaining({
            currentRevisionId: true, currentUsableRevisionId: true, currentUsableDocumentVersion: true,
            version: true,
            days: { where: { branchId }, orderBy: { serviceDate: "asc" }, select: { serviceDate: true, locked: true } },
        }),
    }));
    expect(db.client_baby.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { branchId, clientId }, orderBy: { ordinal: "asc" },
    }));
}

function expectUnused(db: ReturnType<typeof factsReader>) {
    expect(db.client.findFirst).not.toHaveBeenCalled();
    expect(db.service_record_case.findMany).not.toHaveBeenCalled();
    expect(db.client_baby.findMany).not.toHaveBeenCalled();
    expect(db.employee_schedule.findFirst).not.toHaveBeenCalled();
    expect(db.service_record_day_archive.findFirst).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
}

describe("ServiceRecordEditRepository.loadClientEndDateChangeFacts", () => {
    it.each([
        ["another branch", { ...client, branchId: otherBranch }],
        ["deleted", { ...client, deletedAt: end }],
    ])("does not return a client that is %s", async (_label, storedClient) => {
        const db = factsReader(storedClient);
        const repository = new ServiceRecordEditRepository(db as never);
        await expect(repository.loadClientEndDateChangeFacts(null, branchId, clientId)).resolves.toBeNull();
        expect(db.client.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: clientId, branchId, deletedAt: null } }));
        expect(db.service_record_case.findMany).not.toHaveBeenCalled();
        expect(db.client_baby.findMany).not.toHaveBeenCalled();
        expect(db.$transaction).not.toHaveBeenCalled();
    });

    it.each([true, false])("uses the selected reader only and never starts a transaction (has tx %s)", async (hasTx) => {
        const db = factsReader();
        const tx = factsReader();
        const repository = new ServiceRecordEditRepository(db as never);
        const facts = await repository.loadClientEndDateChangeFacts(hasTx ? tx as never : null, branchId, clientId);
        expect(facts).toEqual({
            client: {
                startDate: "2026-04-03", endDate: "2026-04-30", duration: 20, fetalConfirmation: "CONFIRMED",
                fullPrice: "2049600", grant: "1216133", actualPrice: "833467",
                originalDuration: 21, originalFullPrice: "2196000", originalGrant: "1303000", originalActualPrice: "893000",
                allowSaturdayService: true, allowSundayService: false, allowHolidayService: false,
            },
            liveSchedule: null,
            cases: [{
                caseId, status: "IN_PROGRESS", version: 7, babyId: null, documentsBlockTrim: false,
                submittedDates: ["2026-04-03", "2026-04-07"], sessionDates: ["2026-04-03", "2026-04-06", "2026-04-07"],
            }],
            babies: [{ id: "baby", active: true }],
            hasArchivedSubmission: false,
        });
        expectFactsWhere(hasTx ? tx : db);
        expect((hasTx ? tx : db).employee_schedule.findFirst).toHaveBeenCalledTimes(1);
        expect((hasTx ? tx : db).service_record_day_archive.findFirst).toHaveBeenCalledTimes(1);
        expectUnused(hasTx ? db : tx);
        expect(db.$transaction).not.toHaveBeenCalled();
        expect(tx.$transaction).not.toHaveBeenCalled();
    });

    it("returns the live schedule the save aligns", async () => {
        const db = factsReader();
        const scheduleStart = new Date("2026-04-08T00:00:00Z");
        db.service_record_case.findMany.mockResolvedValue([]);
        const findSchedule = db.employee_schedule.findFirst.mockResolvedValueOnce({ id: 31, startDate: scheduleStart, endDate: end });
        const repository = new ServiceRecordEditRepository(db as never);

        const facts = await repository.loadClientEndDateChangeFacts(null, branchId, clientId);

        expect(facts).toMatchObject({ cases: [], liveSchedule: { scheduleId: 31, startDate: "2026-04-08", endDate: "2026-04-30" } });
        expect(findSchedule.mock.calls).toStrictEqual([[{
            where: clientLiveScheduleWhere({ branchId, clientId }),
            orderBy: CLIENT_LIVE_SCHEDULE_ORDER,
            select: { id: true, startDate: true, endDate: true },
        }]]);
        expect(findSchedule.mock.calls[0]?.[0].where).toStrictEqual({ branchId, clientId, replaced: false, terminatedAt: null });
        await expect(repository.loadClientEndDateChangeFacts(null, branchId, clientId)).resolves.toMatchObject({ liveSchedule: null });
    });

    it("reports an archived submitted row", async () => {
        const db = factsReader();
        const findArchive = db.service_record_day_archive.findFirst.mockResolvedValueOnce({ id: "archive" });
        const repository = new ServiceRecordEditRepository(db as never);

        const facts = await repository.loadClientEndDateChangeFacts(null, branchId, clientId);

        expect(facts?.hasArchivedSubmission).toBe(true);
        expect(findArchive).toHaveBeenCalledTimes(1);
        expect(findArchive).toHaveBeenCalledWith({
            where: { branchId, clientId, serviceRecordCaseId: { in: [caseId] }, payload: { path: ["locked"], equals: true } },
            select: { id: true },
        });
    });

    it("answers false and skips the archive read without cases", async () => {
        const db = factsReader();
        db.service_record_case.findMany.mockResolvedValueOnce([]);
        const repository = new ServiceRecordEditRepository(db as never);

        const facts = await repository.loadClientEndDateChangeFacts(null, branchId, clientId);

        expect(facts?.hasArchivedSubmission).toBe(false);
        expect(db.service_record_day_archive.findFirst).not.toHaveBeenCalled();
    });

    it("answers false when no archive row matches", async () => {
        const db = factsReader();
        const repository = new ServiceRecordEditRepository(db as never);

        const facts = await repository.loadClientEndDateChangeFacts(null, branchId, clientId);

        expect(facts?.hasArchivedSubmission).toBe(false);
        expect(db.service_record_day_archive.findFirst).toHaveBeenCalledTimes(1);
    });

    it.each<[Partial<RevisionPointers>, boolean]>([
        [{ currentRevisionId: "draft" }, false],
        [{ currentUsableRevisionId: "usable" }, true],
        [{ currentUsableDocumentVersion: 1 }, true],
        [{}, false],
    ])("reports document blockers with pointers %j", async (revisionPointers, documentsBlockTrim) => {
        const db = factsReader(client, revisionPointers);
        const repository = new ServiceRecordEditRepository(db as never);
        const facts = await repository.loadClientEndDateChangeFacts(null, branchId, clientId);
        expect(facts?.cases[0]?.documentsBlockTrim).toBe(documentsBlockTrim);
        expect(db.$queryRaw).toHaveBeenCalledTimes(revisionPointers.currentRevisionId ? 1 : 0);
    });

    it.each([false, true])("reads blocking states without a row lock on the selected reader (has tx %s)", async (hasTx) => {
        const db = factsReader(client, { currentRevisionId: "revision" });
        const tx = factsReader(client, { currentRevisionId: "revision" });
        const reader = hasTx ? tx : db;
        reader.$queryRaw.mockResolvedValue([{ id: "state", status: "pending" }]);
        const repository = new ServiceRecordEditRepository(db as never);

        const facts = await repository.loadClientEndDateChangeFacts(hasTx ? tx as never : null, branchId, clientId);

        expect(facts?.cases[0]?.documentsBlockTrim).toBe(true);
        expect(reader.$queryRaw).toHaveBeenCalledTimes(1);
        expect((hasTx ? db : tx).$queryRaw).not.toHaveBeenCalled();
        const [query] = reader.$queryRaw.mock.calls[0]!;
        expect(query.strings.join("")).toContain('FROM "service_record_revision_document_state" AS state');
        expect(query.strings.join("")).not.toContain("FOR UPDATE");
        expect(query.values.slice(0, 3)).toEqual([branchId, clientId, caseId]);
    });
});

describe("ServiceRecordEditRepository.loadSourceInTransaction", () => {
    it("returns the same source as loadSource without opening a transaction", async () => {
        const caseRow = {
            id: caseId, clientId, babyId: null, branch: { name: "QA" }, requiredSessionCount: 20,
            startDate: start, endDate: end, version: 3, formVersion: 1, status: "IN_PROGRESS",
            plannedSessions: null, days: [],
            momName: "Customer", momBirth: null, babyName: "Baby", babyBirth: null, deliveryType: null, babyWeight: null,
        };
        const makeReader = () => ({
            client: { findFirst: jest.fn().mockResolvedValue(client) },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ id: caseId, babyId: null }]),
                findFirst: jest.fn().mockResolvedValue(caseRow),
            },
            client_baby: { findMany: jest.fn().mockResolvedValue([]) },
            employee_schedule: { findMany: jest.fn().mockResolvedValue([]) },
            service_record_assignment: { findMany: jest.fn().mockResolvedValue([]) },
            $transaction: jest.fn(),
        });
        const implicit = makeReader();
        const explicit = makeReader();
        const prisma = { $transaction: jest.fn((callback: (tx: typeof implicit) => Promise<unknown>) => callback(implicit)) };
        const repository = new ServiceRecordEditRepository(prisma as never);
        const target = { clientId, caseId };
        const direct = await repository.loadSourceInTransaction(explicit as never, branchId, target);
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(explicit.$transaction).not.toHaveBeenCalled();
        expect(direct).toMatchObject({ caseId, caseVersion: 3, plannedSessions: null, startDate: "2026-04-03" });
        await expect(repository.loadSource(branchId, target)).resolves.toEqual(direct);
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
            isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        });
    });
});
