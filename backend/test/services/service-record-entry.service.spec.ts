import { checkWriteArgs } from "infrastructure/database/tenant-isolation.extension";
import { BadRequestException, ConflictException, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { validate } from "class-validator";

import { ServiceRecordEntryService } from "application/services/service-record-entry.service";
import type { MessageTriggerService } from "application/services/message-trigger.service";
import { ServiceRecordPeriodMismatchService } from "application/services/service-record-period-mismatch.service";
import {
    SERVICE_RECORD_CASE_STATUS,
    ServiceRecordLifecycleService,
} from "application/services/service-record-lifecycle.service";
import { isServiceRecordAccessTokenUsable, ServiceRecordTokenService, type ServiceRecordTokenContext } from "application/services/service-record-token.service";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { KOREAN_HOLIDAY_CALENDAR, createKrBusinessDayCalendar } from "domain/utils/business-days";
import type { IServiceRecordEditRepository, ServiceRecordEditSource } from "domain/repositories/service-record-edit.repository.interface";
import { PrismaService } from "infrastructure/database/prisma.service";
import { CLIENT_TERMINATION_REQUESTED_ACTION } from "infrastructure/database/utils/client-termination-latch";
import { UpsertSessionDto } from "interface/dto/service-record-entry.dto";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";

const CASE_ID = "case-1";
const BRANCH_ID = "11111111-1111-1111-1111-111111111111";
const SERVICE_DATE = new Date("2026-07-01T00:00:00.000Z");
const SIGNATURE = "data:image/png;base64,aGVsbG8=";

const context = {
    tokenId: "token-1",
    branchId: BRANCH_ID,
    scheduleId: 10,
    employeeId: 20,
    serviceRecordCaseId: CASE_ID,
};

function createRecord(overrides: Record<string, unknown> = {}) {
    return {
        id: CASE_ID,
        branchId: BRANCH_ID,
        status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
        requiredSessionCount: 5,
        startDate: new Date("2026-07-01T00:00:00.000Z"),
        endDate: new Date("2026-07-31T00:00:00.000Z"),
        formVersion: 1,
        momName: "김산모",
        momBirth: "900101",
        babyName: "아기",
        babyBirth: "260701",
        deliveryType: "자연분만",
        babyWeight: "3.2",
        createdAt: new Date("2026-06-01T00:00:00.000Z"),
        updatedAt: new Date("2026-06-01T00:00:00.000Z"),
        ...overrides,
    };
}

const realTokenService = new ServiceRecordTokenService({} as PrismaService);

/** Keep token-row fixtures using the real lock while stubbing provider resolution. */
async function currentEmployeeForWrite(tx: Prisma.TransactionClient, ctx: ServiceRecordTokenContext, caseId: string) {
    const token = await realTokenService.lockAccessTokenForWrite(tx, ctx.tokenId);
    return token && isServiceRecordAccessTokenUsable(token) && token.scheduleId === ctx.scheduleId
        && token.employeeId === ctx.employeeId && ctx.serviceRecordCaseId === caseId ? { name: "제공자" } : null;
}

function createToken(overrides: Record<string, unknown> = {}) {
    return {
        id: context.tokenId,
        branchId: BRANCH_ID,
        scheduleId: context.scheduleId,
        employeeId: context.employeeId,
        active: true,
        revokedAt: null,
        verifiedAt: new Date("2026-06-01T00:00:00.000Z"),
        lockedAt: null,
        failedAttempts: 0,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        ...overrides,
    };
}

function createDay(overrides: Record<string, unknown> = {}) {
    return {
        id: "day-1",
        branchId: BRANCH_ID,
        scheduleId: 10,
        serviceRecordCaseId: CASE_ID,
        caseSessionIndex: 1,
        sessionIndex: 1,
        employeeId: 20,
        employeeNameSnapshot: "제공자",
        formVersion: 1,
        serviceDate: SERVICE_DATE,
        answers: {},
        etcService: null,
        notes: null,
        paymentConfirmed: true,
        momApproval: "approved",
        locked: true,
        submittedAt: new Date("2026-07-01T01:00:00.000Z"),
        periodMismatchKeptAt: null as Date | null,
        clientSignature: SIGNATURE,
        clientSignedAt: new Date("2026-07-01T01:00:00.000Z"),
        ...overrides,
    };
}

function createDto(overrides: Partial<UpsertSessionDto> = {}): UpsertSessionDto {
    return {
        serviceDate: SERVICE_DATE.toISOString(),
        answers: {},
        paymentConfirmed: true,
        momApproval: "approved",
        clientSignature: SIGNATURE,
        ...overrides,
    };
}

describe("ServiceRecordEntryService.getCases", () => {
    const bundle = { ...context, babyId: "baby-a", babyRank: 2, bundle: { assignmentVersion: 5, linkTokenHash: "internal" } };
    const sibling = { ...bundle, serviceRecordCaseId: "case-2", babyId: "baby-b", babyRank: 3 };

    function listService(records: Array<ReturnType<typeof createRecord> & { days: ReturnType<typeof createDay>[] }>) {
        const prisma = {
            employee_schedule: { findFirst: jest.fn().mockResolvedValue({ clientId: 100, client: { serviceStatus: "active" } }) },
            service_record_case: { findMany: jest.fn().mockResolvedValue(records) },
        };
        const calendar = createHolidayCalendarStub();
        const service = new ServiceRecordEntryService(prisma as never, {} as never, {} as never, calendar);
        return { service, prisma, calendar };
    }

    it("batches only authorized cases, keeps household rank and projects progress without signatures", async () => {
        const { service, prisma, calendar } = listService([
            { ...createRecord({ id: "case-2", babyName: "", status: SERVICE_RECORD_CASE_STATUS.FINALIZING }), days: [] },
            { ...createRecord({ babyName: "아기 그대로", requiredSessionCount: 1 }), days: [createDay()] },
        ]);
        const result = await service.getCases([sibling, bundle]);
        expect(result).toEqual({ draftScopeId: "record-token-1", cases: [
            { caseId: CASE_ID, assignmentVersion: 5, rank: 2, displayName: "아기 그대로", status: "completed",
                progress: { submittedSessions: 1, totalSessions: 1 }, sameDateContinuations: [] },
            { caseId: "case-2", assignmentVersion: 5, rank: 3, displayName: "", status: "read_only",
                progress: { submittedSessions: 0, totalSessions: 5 }, sameDateContinuations: [] },
        ] });
        expect(prisma.service_record_case.findMany).toHaveBeenCalledTimes(1);
        expect(prisma.service_record_case.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { branchId: BRANCH_ID, clientId: 100, id: { in: ["case-2", CASE_ID] }, finalizedAt: null },
            select: expect.objectContaining({ days: { where: { branchId: BRANCH_ID }, select: {
                caseSessionIndex: true, sessionIndex: true, serviceDate: true, locked: true, submittedAt: true, momApproval: true,
            } } }),
        }));
        expect(calendar.forBranch).toHaveBeenCalledTimes(1);
        expect((await service.getCases([{ ...bundle, accessTokenHash: "another-session" }])).draftScopeId).toBe(result.draftScopeId);
    });

    it("offers the explicit next planned slot and omits a conflicting or currently unavailable date", async () => {
        const plannedSessions = ["2026-07-01", "2026-07-02", "2026-07-03"].map((serviceDate, index) => ({
            serviceDate, originalDate: serviceDate, sessionIndex: index + 1,
            assignmentId: "assignment", scheduleId: 10, employeeId: 20, provenanceVersion: "1",
        }));
        const record = createRecord({ requiredSessionCount: 3, plannedSessions });
        const draft = createDay({ locked: false, submittedAt: null, clientSignature: null });
        for (const [days, expectedDate] of [
            [[], "2026-07-01"], [[createDay()], "2026-07-02"],
            [[{ ...draft, serviceDate: new Date("2026-07-02") }], null],
            [[{ ...draft, caseSessionIndex: 2, serviceDate: new Date("2026-07-01") }], null],
        ] as const) {
            const { service } = listService([{ ...record, days: [...days] }]);
            const result = await service.getCases([bundle]);
            expect(result.cases[0]?.sameDateContinuations).toEqual(expectedDate
                ? [{ serviceDate: expectedDate, next: { kind: "session", sessionIndex: days.length + 1 } }] : []);
        }
    });
});

function createHarness(options: {
    existing?: ReturnType<typeof createDay> | null;
    days?: ReturnType<typeof createDay>[];
    transactionRecord?: ReturnType<typeof createRecord>;
    updateSignature?: (args: Record<string, unknown>) => Promise<{ count: number }>;
    schedule?: Record<string, unknown>;
    employeeScheduleFindFirst?: jest.Mock;
    ensureForClient?: jest.Mock;
    extendExpiryForCase?: jest.Mock;
    holidayCalendar?: HolidayCalendarService;
    /** Assert caregiver writes leave an existing review item untouched. */
    openReviewItem?: { id: string; recalculatedEnd: Date } | null;
    /** Overrides for the caregiver token row re-read inside the transaction. */
    token?: Record<string, unknown> | null;
    currentEmployeeForWrite?: jest.Mock;
} = {}) {
    const aggregate = createRecord();
    const existing = options.existing === undefined ? null : options.existing;
    const transactionRecord = options.transactionRecord ?? aggregate;
    const days = [...(options.days ?? [])];
    if (existing && !days.some((day) => day.serviceRecordCaseId === existing.serviceRecordCaseId
        && day.caseSessionIndex === existing.caseSessionIndex)) days.push(existing);
    const upsert = jest.fn().mockImplementation((args) => {
        expect(checkWriteArgs("upsert", args, BRANCH_ID)).toBeNull();
        return Promise.resolve({
            ...(existing ?? createDay({ locked: false, submittedAt: null, clientSignature: null, clientSignedAt: null })),
            ...(existing ? args.update : args.create),
        });
    });
    const editLogCreate = jest.fn().mockResolvedValue({});
    const updateMany = jest.fn(options.updateSignature ?? (() => Promise.resolve({
        count: existing?.clientSignature ? 0 : 1,
    })));
    const schedule = options.schedule ?? { primaryEmployee: { name: "제공자" } };
    const scheduleUpdate = jest.fn().mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...schedule, ...data }));
    const clientUpdate = jest.fn().mockResolvedValue({});
    const reviewItemFindFirst = jest.fn().mockResolvedValue(options.openReviewItem ?? null);
    const reviewItemUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const caseFindUnique = jest.fn().mockResolvedValue(transactionRecord);
    const ensureForClient = options.ensureForClient ?? jest.fn().mockResolvedValue(null);
    const transactionClient = {
        admin_audit_event: { findFirst: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0) },
        $queryRaw: jest.fn().mockResolvedValue([{ id: CASE_ID }]),
        service_record_token: {
            findUnique: jest.fn().mockResolvedValue(
                options.token === null ? null : createToken(options.token),
            ),
        },
        service_record_case: {
            findUnique: caseFindUnique,
            update: jest.fn().mockResolvedValue(transactionRecord),
        },
        employee_schedule: {
            findUnique: jest.fn().mockResolvedValue(schedule),
            update: scheduleUpdate,
            ...(options.employeeScheduleFindFirst ? { findFirst: options.employeeScheduleFindFirst } : {}),
        },
        client: {
            update: clientUpdate,
        },
        end_date_review_item: {
            findFirst: reviewItemFindFirst,
            updateMany: reviewItemUpdateMany,
        },
        service_record_day: {
            findUnique: jest.fn().mockImplementation(({ where }) => {
                const key = where.serviceRecordCaseId_caseSessionIndex;
                return Promise.resolve(days.find((day) => day.serviceRecordCaseId === key.serviceRecordCaseId
                    && day.caseSessionIndex === key.caseSessionIndex) ?? null);
            }),
            count: jest.fn().mockImplementation(({ where }: { where: {
                serviceRecordCaseId?: string;
                branchId?: string;
                caseSessionIndex?: { lt: number };
                locked?: boolean;
            } }) => Promise.resolve(days.filter((day) =>
                (where.serviceRecordCaseId === undefined || day.serviceRecordCaseId === where.serviceRecordCaseId)
                && (where.branchId === undefined || day.branchId === where.branchId)
                && (where.caseSessionIndex === undefined || (day.caseSessionIndex != null && day.caseSessionIndex < where.caseSessionIndex.lt))
                && (where.locked === undefined || day.locked === where.locked)).length)),
            upsert,
            findMany: jest.fn().mockResolvedValue(days),
            delete: jest.fn().mockResolvedValue(existing),
            updateMany,
        },
        service_record_day_archive: { create: jest.fn().mockResolvedValue({}), count: jest.fn().mockResolvedValue(0) },
        service_record_day_edit_log: {
            create: editLogCreate,
        },
    };
    const prisma = {
        service_record_case: {
            findFirst: jest.fn().mockResolvedValue(aggregate),
        },
        $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
            callback(transactionClient)),
    };
    const lifecycle = {
        recompute: jest.fn().mockResolvedValue(transactionRecord),
        ensureForClient,
    };
    const tokenService = {
        currentEmployeeForWrite: options.currentEmployeeForWrite ?? currentEmployeeForWrite,
        extendExpiryForCase: options.extendExpiryForCase ?? jest.fn().mockResolvedValue(undefined),
    };
    const service = new ServiceRecordEntryService(
        prisma as unknown as PrismaService,
        tokenService as unknown as ServiceRecordTokenService,
        lifecycle as unknown as ServiceRecordLifecycleService, options.holidayCalendar ?? createHolidayCalendarStub(),
    );

    return {
        service,
        prisma,
        transactionClient,
        upsert,
        updateMany,
        editLogCreate,
        lifecycle,
        tokenService,
        scheduleUpdate,
        clientUpdate,
        reviewItemFindFirst,
        reviewItemUpdateMany,
    };
}

/** A calendar service whose branch calendar is the built-in one plus the dates that branch added. */
function branchHolidayCalendar(...extraHolidays: string[]): HolidayCalendarService {
    const stub = createHolidayCalendarStub();
    const calendar = createKrBusinessDayCalendar(
        [...Object.values(KOREAN_HOLIDAY_CALENDAR).flat(), ...extraHolidays],
        { version: "kr-db-test", supportedYears: Object.keys(KOREAN_HOLIDAY_CALENDAR).map(Number) },
    );
    (stub.forBranch as jest.Mock).mockImplementation(async () => calendar);
    return stub;
}

function createContextPrisma(record: ReturnType<typeof createRecord>) {
    return {
        admin_audit_event: { findFirst: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0) },
        service_record_day_archive: { count: jest.fn().mockResolvedValue(0) },
        service_record_case: {
            findFirst: jest.fn().mockResolvedValue(record),
            findUnique: jest.fn().mockResolvedValue({ ...record, days: [] }),
        },
        employee_schedule: {
            findUnique: jest.fn().mockResolvedValue({
                client: { id: 100, name: "고객" },
                primaryEmployee: { id: 20, name: "제공자" },
            }),
        },
        schedule_change_request: {
            findFirst: jest.fn().mockResolvedValue(null),
        },
    };
}

describe("ServiceRecordEntryService insertion marker", () => {
    const shiftedDraft = createDay({
        id: "inserted-day",
        caseSessionIndex: 7,
        sessionIndex: 7,
        serviceDate: new Date("2026-12-15"),
        locked: false,
        submittedAt: null,
        clientSignature: null,
        clientSignedAt: null,
        momApproval: null,
    });

    const submittedDates = [
        "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14",
        "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23",
    ];
    const submittedRows = (shifted: boolean) => submittedDates.map((date, offset) => {
        const index = offset + 1 + (shifted && offset >= 6 ? 1 : 0);
        return createDay({ id: `original-${offset + 1}`, sessionIndex: index, caseSessionIndex: index, serviceDate: new Date(date) });
    });
    const record = createRecord({
        requiredSessionCount: 40,
        startDate: new Date("2026-12-07"),
        endDate: new Date("2027-01-25"),
    });
    const markerQuery = { where: {
        branchId: BRANCH_ID,
        targetType: "service_record_case",
        targetId: CASE_ID,
        action: "service_record.missing_session_insert",
        outcome: "success",
    } };
    const staleConflict = { status: 409, response: {
        code: "REQUEST_CONFLICT",
        errors: [expect.objectContaining({ pointer: "/insertionMarker" })],
    } };
    const rowConflict = { status: 409, response: {
        code: "REQUEST_CONFLICT",
        errors: [expect.objectContaining({ pointer: "/rowVersion" })],
    } };
    const archiveWhere = { where: { branchId: BRANCH_ID, serviceRecordCaseId: CASE_ID } };
    const empty14Before = "e22c41858ff6b4238f739fff2ff5c1b61e050371a384757895c228e4710d7974";
    const empty14After = "15bfd8585b81d20fc8b910ef887ec9cdf3519064ed43300376d026428e8df936";

    function readContext(days: object[], archiveCount = 0, caseRecord = record) {
        const prisma = createContextPrisma(caseRecord);
        prisma.admin_audit_event.count.mockResolvedValue(1);
        prisma.service_record_day_archive.count.mockResolvedValue(archiveCount);
        prisma.service_record_case.findUnique.mockResolvedValue({ ...caseRecord, days });
        const service = new ServiceRecordEntryService(prisma as never, {} as never, {} as never, createHolidayCalendarStub());
        return { prisma, service };
    }

    async function versionFor(day: object) {
        const result = await readContext([day]).service.getContext(context);
        return result.sessions[0]!.rowVersion;
    }

    async function persistedSubmit(h: ReturnType<typeof createHarness>) {
        const upserted = await h.upsert.mock.results[0]!.value;
        const signatureWrite = h.updateMany.mock.calls[0]?.[0]?.["data"] as object;
        return { ...upserted, ...signatureWrite };
    }

    it("re-reads the days if an insertion commits across the context read", async () => {
        const prisma = createContextPrisma(record);
        prisma.admin_audit_event.count.mockResolvedValueOnce(0).mockResolvedValue(1);
        prisma.service_record_case.findUnique
            .mockResolvedValueOnce({ ...record, days: submittedRows(false) })
            .mockResolvedValueOnce({ ...record, days: [...submittedRows(true), shiftedDraft] });
        const service = new ServiceRecordEntryService(prisma as never, {} as never, {} as never, createHolidayCalendarStub());

        const result = await service.getContext(context);

        expect(result.insertionMarker).toBe("1");
        expect(result.sessionWriteVersion).toBe(1);
        expect(result.totalSessions).toBe(40);
        expect(result.sessions.find((row) => row.sessionIndex === 7)).toMatchObject({
            id: shiftedDraft.id, locked: false, serviceDate: new Date("2026-12-15"),
            clientSignature: null, submittedAt: null, rowVersion: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
        expect(result.sessions.find((row) => row.sessionIndex === 8)).toMatchObject({
            id: "original-7", locked: true, serviceDate: new Date("2026-12-16"), clientSignature: SIGNATURE,
        });
        expect(prisma.admin_audit_event.count).toHaveBeenCalledTimes(3);
        expect(prisma.admin_audit_event.count).toHaveBeenCalledWith(markerQuery);
        expect(Object.keys(result.emptyRowVersions).map(Number)).toEqual(Array.from({ length: 27 }, (_, i) => i + 14));
        expect(result.emptyRowVersions[14]).toBe(empty14Before);
        expect(prisma.service_record_day_archive.count).toHaveBeenCalledTimes(3);
        expect(prisma.service_record_day_archive.count).toHaveBeenCalledWith(archiveWhere);
    });

    it.each([undefined, "1", "", "2, 2"])("checks stale marker %s before the row version on every mutation", async (marker) => {
        const h = createHarness({ existing: shiftedDraft, transactionRecord: record });
        const tx = h.transactionClient;
        tx.admin_audit_event.count.mockResolvedValue(2);

        await expect(h.service.upsertSession(context, 7, createDto(), false, marker, "malformed")).rejects.toMatchObject(staleConflict);
        await expect(h.service.upsertSession(context, 7, createDto(), true, marker, "malformed")).rejects.toMatchObject(staleConflict);
        await expect(h.service.deleteSession(context, 7, marker, "malformed")).rejects.toMatchObject(staleConflict);

        expect(tx.admin_audit_event.count).toHaveBeenCalledWith(markerQuery);
        expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.admin_audit_event.count.mock.invocationCallOrder[0]!);
        expect(tx.service_record_day.findUnique).not.toHaveBeenCalled();
        expect(h.upsert).not.toHaveBeenCalled();
        expect(h.editLogCreate).not.toHaveBeenCalled();
        expect(tx.service_record_day_archive.create).not.toHaveBeenCalled();
        expect(tx.service_record_day.delete).not.toHaveBeenCalled();
        expect(h.lifecycle.recompute).not.toHaveBeenCalled();
    });

    it("keeps insertion and row preconditions tied to the selected baby in a bundle", async () => {
        const siblingId = "case-2";
        const bundle = { assignmentVersion: 5, linkTokenHash: "bundle-fixture" };
        const first = { ...context, babyId: "baby-1", bundle };
        const second = { ...context, babyId: "baby-2", bundle, serviceRecordCaseId: siblingId };
        const siblingRecord = { ...record, id: siblingId };
        const siblingDay = createDay({
            ...shiftedDraft, id: "sibling-day", serviceRecordCaseId: siblingId,
        });
        const owner = jest.fn().mockResolvedValue({ name: "제공자" });
        const h = createHarness({
            existing: siblingDay, transactionRecord: siblingRecord, currentEmployeeForWrite: owner,
            days: submittedRows(false).slice(0, 6).map((day) => ({ ...day, serviceRecordCaseId: siblingId })),
        });
        h.prisma.service_record_case.findFirst.mockResolvedValue(siblingRecord);
        h.transactionClient.admin_audit_event.count.mockResolvedValue(2);
        const firstContext = await readContext([shiftedDraft]).service.getContext(first);
        const siblingRead = readContext([siblingDay], 0, siblingRecord);
        siblingRead.prisma.admin_audit_event.count.mockResolvedValue(2);
        const secondContext = await siblingRead.service.getContext(second);
        const originalVersion = firstContext.sessions[0]!.rowVersion;
        const siblingVersion = secondContext.sessions[0]!.rowVersion;
        const dto = createDto({ serviceDate: "2026-12-15" });

        await expect(h.service.upsertSession(second, 7, dto, false, firstContext.insertionMarker!, originalVersion))
            .rejects.toMatchObject(staleConflict);
        await expect(h.service.upsertSession(second, 7, dto, true, secondContext.insertionMarker!, originalVersion))
            .rejects.toMatchObject(rowConflict);
        expect(h.upsert).not.toHaveBeenCalled();
        expect(h.updateMany).not.toHaveBeenCalled();

        const saved = await h.service.upsertSession(second, 7, dto, false, secondContext.insertionMarker!, siblingVersion);
        expect(saved).toMatchObject({ id: siblingDay.id, serviceRecordCaseId: siblingId, locked: false, clientSignature: null });
        expect(h.transactionClient.admin_audit_event.count).toHaveBeenCalledWith({
            where: { ...markerQuery.where, targetId: siblingId },
        });
        expect(owner).toHaveBeenCalledTimes(3);
        expect(owner).toHaveBeenLastCalledWith(h.transactionClient, second, siblingId);
    });

    it.each([null, "fixture"])("blocks plain deletion and date changes of inserted drafts (notes: %s)", async (notes) => {
        const existing = createDay({ ...shiftedDraft, notes });
        const h = createHarness({ existing, days: submittedRows(true), transactionRecord: record });
        h.transactionClient.admin_audit_event.count.mockResolvedValue(1);
        const service = new ServiceRecordEntryService(
            h.prisma as never, h.tokenService as never, h.lifecycle as never, createHolidayCalendarStub(),
            undefined, undefined, undefined,
            { readInsertedBlanks: async () => new Map([[existing.id, {}]]) } as never,
        );
        await expect(service.deleteSession(context, 7, "1")).rejects.toMatchObject({ status: 409 });
        expect(h.transactionClient.service_record_day.delete).not.toHaveBeenCalled();
        await expect(service.upsertSession(context, 7, createDto({ serviceDate: "2026-12-16" }), false, "1"))
            .rejects.toMatchObject({ status: 409 });
        expect(h.upsert).not.toHaveBeenCalled();
    });

    it.each([true, false])("allows only the existing Sunday exception on submit (plan: %s)", async (explicit) => {
        const dates = ["2026-12-24", "2026-12-27", "2026-12-28"];
        const existing = { ...shiftedDraft, caseSessionIndex: 2, sessionIndex: 2, serviceDate: new Date(dates[1]!) };
        const transactionRecord = createRecord({
            requiredSessionCount: 3, startDate: new Date(dates[0]!), endDate: new Date(dates[2]!),
            plannedSessions: explicit ? caregiverVector(dates) : null,
        });
        const days = [createDay({ serviceDate: new Date(dates[0]!) }),
            createDay({ id: "later", caseSessionIndex: 3, sessionIndex: 3, serviceDate: new Date(dates[2]!) })];
        const h = createHarness({ existing, transactionRecord, days });
        h.transactionClient.admin_audit_event.count.mockResolvedValue(1);
        const version = await versionFor(existing);
        await expect(h.service.upsertSession(context, 2, createDto({ serviceDate: "2026-12-26" }), true, "1", version))
            .rejects.toMatchObject({ status: 400, response: { serviceDateReason: "NOT_SERVICE_DAY" } });
        await expect(h.service.upsertSession(context, 2, createDto({ serviceDate: dates[1] }), true, "1", version))
            .resolves.toMatchObject({ id: existing.id, locked: true, clientSignature: SIGNATURE, serviceDate: existing.serviceDate });
        expect(h.transactionClient.service_record_case.update).not.toHaveBeenCalled();
    });

    it.each([7, 20])("submits the new dated row with a fresh signature and aligns schedule index %s", async (scheduleIndex) => {
        const existing = { ...shiftedDraft, sessionIndex: scheduleIndex };
        const h = createHarness({ existing, days: submittedRows(true), transactionRecord: record });
        h.transactionClient.admin_audit_event.count.mockResolvedValue(1);
        const dto = createDto({ serviceDate: "2026-12-15" });
        const version = await versionFor(existing);

        await expect(h.service.upsertSession(context, 7, { ...dto, clientSignature: undefined }, true, "1", version))
            .rejects.toMatchObject({ status: 400, response: {
                code: "VALIDATION_FAILED", errors: [expect.objectContaining({ pointer: "/clientSignature" })],
            } });
        const saved = await h.service.upsertSession(context, 7, dto, true, "1", version);
        expect(saved).toMatchObject({
            id: shiftedDraft.id, caseSessionIndex: 7, sessionIndex: 7, locked: true,
            clientSignature: SIGNATURE, submittedAt: expect.any(Date), clientSignedAt: expect.any(Date),
        });
        expect(saved.rowVersion).not.toBe(version);
        expect(saved.rowVersion).toBe(await versionFor(await persistedSubmit(h)));
        expect(h.editLogCreate).not.toHaveBeenCalled();
        expect(h.upsert).toHaveBeenCalledWith(expect.objectContaining({
            update: expect.objectContaining({ scheduleId: context.scheduleId, sessionIndex: shiftedDraft.caseSessionIndex }),
        }));
        expect(h.updateMany).toHaveBeenCalledTimes(1);

        const next = createHarness({ days: submittedRows(true), transactionRecord: record });
        next.transactionClient.admin_audit_event.count.mockResolvedValue(1);
        await expect(next.service.upsertSession(context, 14, createDto({ serviceDate: "2026-12-24" }), true, "1"))
            .resolves.toMatchObject({ caseSessionIndex: 14, locked: true, clientSignature: SIGNATURE });
    });

    it("releases the first moved draft's schedule key before saving the next draft", async () => {
        const first = { ...shiftedDraft, id: "first-moved-draft", caseSessionIndex: 14, sessionIndex: 15, serviceDate: new Date("2026-12-24") };
        const second = { ...shiftedDraft, id: "second-moved-draft", caseSessionIndex: 15, sessionIndex: 31, serviceDate: new Date("2026-12-28") };
        const days = [...submittedRows(true), first, second];
        const submit = createHarness({ existing: first, days, transactionRecord: record });
        submit.transactionClient.admin_audit_event.count.mockResolvedValue(1);

        await submit.service.upsertSession(context, 14, createDto({ serviceDate: "2026-12-24" }), true, "1", await versionFor(first));
        const submitted = await persistedSubmit(submit);
        expect(submitted).toMatchObject({
            id: first.id, caseSessionIndex: 14, scheduleId: context.scheduleId, sessionIndex: 14,
            locked: true, clientSignature: SIGNATURE,
        });

        const draft = createHarness({ existing: second, days: [...submittedRows(true), submitted], transactionRecord: record });
        draft.transactionClient.admin_audit_event.count.mockResolvedValue(1);
        await draft.service.upsertSession(context, 15, createDto({ serviceDate: "2026-12-28" }), false, "1", await versionFor(second));

        expect(await draft.upsert.mock.results[0]?.value).toMatchObject({
            id: second.id, caseSessionIndex: 15, scheduleId: context.scheduleId, sessionIndex: 15,
            locked: false, clientSignature: null,
        });
        expect(draft.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        { action: "saving", lock: false },
        { action: "submitting", lock: true },
    ])("aligns the schedule key when $action a signed legacy draft after insertion", async ({ lock }) => {
        const clientSignedAt = new Date("2026-12-24T01:00:00.000Z");
        const existing = {
            ...shiftedDraft,
            caseSessionIndex: 14,
            scheduleId: 11,
            sessionIndex: 15,
            serviceDate: new Date("2026-12-24"),
            clientSignature: SIGNATURE,
            clientSignedAt,
        };
        const h = createHarness({ existing, days: submittedRows(true), transactionRecord: record });
        h.transactionClient.admin_audit_event.count.mockResolvedValue(1);
        const dto = createDto({ serviceDate: "2026-12-24", clientSignature: "data:image/png;base64,d29ybGQ=" });

        const saved = await h.service.upsertSession(context, 14, dto, lock, "1", await versionFor(existing));

        expect(h.upsert).toHaveBeenCalledWith(expect.objectContaining({
            update: expect.objectContaining({ scheduleId: context.scheduleId, sessionIndex: 14 }),
        }));
        expect(saved).toMatchObject({ id: existing.id, locked: lock, clientSignature: SIGNATURE, clientSignedAt });
    });

    it("re-reads an archive change before exposing an empty slot, and fails closed during churn", async () => {
        const days = submittedRows(true);
        const { prisma, service } = readContext(days, 1);
        prisma.service_record_case.findUnique.mockResolvedValueOnce({
            ...record, days: [...days, createDay({ caseSessionIndex: 14 })],
        });
        prisma.service_record_day_archive.count.mockResolvedValueOnce(0);

        const result = await service.getContext(context);
        expect(result.emptyRowVersions[14]).toBe(empty14After);
        expect(result.sessions.some((day) => day.sessionIndex === 14)).toBe(false);
        expect(prisma.service_record_case.findUnique).toHaveBeenCalledTimes(2);

        prisma.service_record_day_archive.count
            .mockResolvedValueOnce(1).mockResolvedValueOnce(2).mockResolvedValueOnce(3).mockResolvedValueOnce(4);
        await expect(service.getContext(context)).rejects.toMatchObject(rowConflict);
    });

    it("accepts the matching draft version with canonical JSON key ordering", async () => {
        const original = { ...shiftedDraft, answers: { outer: { b: 2, a: 1 }, list: [2, 1] } };
        const existing = { ...original, answers: { list: [2, 1], outer: { a: 1, b: 2 } } };
        const h = createHarness({ existing, days: submittedRows(true), transactionRecord: record });
        h.transactionClient.admin_audit_event.count.mockResolvedValue(1);
        const version = await versionFor(original);

        expect(await versionFor(existing)).toBe(version);
        await expect(h.service.upsertSession(context, 7, createDto({ serviceDate: "2026-12-15", notes: "draft edit" }),
            false, "1", version)).resolves.toMatchObject({ id: existing.id, locked: false, notes: "draft edit",
                rowVersion: expect.stringMatching(/^[0-9a-f]{64}$/) });
    });

    it("accepts a guarded signed edit while preserving signing, submission and row identity", async () => {
        const existing = { ...submittedRows(true)[7]!, scheduleId: 11, sessionIndex: 20, employeeId: 21 };
        const h = createHarness({ existing, transactionRecord: record });
        h.transactionClient.admin_audit_event.count.mockResolvedValue(1);
        const guarded = await versionFor(existing);
        const saved = await h.service.upsertSession(context, 9,
            createDto({ serviceDate: "2026-12-17", notes: "signed edit", clientSignature: undefined }), true, "1", guarded);

        expect(saved).toMatchObject({
            id: existing.id, notes: "signed edit", locked: true, momApproval: "approved",
            clientSignature: SIGNATURE, submittedAt: existing.submittedAt, clientSignedAt: existing.clientSignedAt,
        });
        expect(h.upsert).toHaveBeenCalledWith(expect.objectContaining({
            update: expect.objectContaining({ scheduleId: existing.scheduleId, sessionIndex: existing.sessionIndex, employeeId: existing.employeeId }),
        }));
        expect(saved.rowVersion).not.toBe(guarded);
        expect(h.editLogCreate).toHaveBeenCalledTimes(1);
        expect(h.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        ["content edit", { notes: "different", paymentConfirmed: false }],
        ["date realignment", { serviceDate: new Date("2026-12-14") }],
        ["a different row in the same slot", { id: "replacement-day" }],
        ["deletion", null],
    ])("rejects the original row version after %s before any effects", async (_description, change) => {
        const h = createHarness({ existing: change ? createDay({ ...shiftedDraft, ...change }) : null, transactionRecord: record });
        const tx = h.transactionClient;
        tx.admin_audit_event.count.mockResolvedValue(1);
        const version = await versionFor(shiftedDraft);
        const dto = createDto({ serviceDate: "2026-12-15" });

        await expect(h.service.upsertSession(context, 7, dto, false, "1", version)).rejects.toMatchObject(rowConflict);
        await expect(h.service.upsertSession(context, 7, dto, true, "1", version)).rejects.toMatchObject(rowConflict);
        await expect(h.service.deleteSession(context, 7, "1", version)).rejects.toMatchObject(rowConflict);

        expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.service_record_day.findUnique.mock.invocationCallOrder[0]!);
        expect(h.upsert).not.toHaveBeenCalled();
        expect(h.updateMany).not.toHaveBeenCalled();
        expect(h.editLogCreate).not.toHaveBeenCalled();
        expect(tx.service_record_case.update).not.toHaveBeenCalled();
        expect(tx.service_record_day_archive.create).not.toHaveBeenCalled();
        expect(tx.service_record_day.delete).not.toHaveBeenCalled();
        expect(h.lifecycle.recompute).not.toHaveBeenCalled();
    });

    it.each(["", "absent", "A".repeat(64), `${"0".repeat(63)}\n`, `${"0".repeat(64)}, ${"0".repeat(64)}`])(
        "rejects a malformed row-version header %j", async (version) => {
            const h = createHarness({ existing: shiftedDraft, transactionRecord: record });
            h.transactionClient.admin_audit_event.count.mockResolvedValue(1);
            await expect(h.service.deleteSession(context, 7, "1", version)).rejects.toMatchObject(rowConflict);
            expect(h.transactionClient.service_record_day_archive.create).not.toHaveBeenCalled();
        },
    );

    it("rejects empty-slot digests scoped to another slot or case", async () => {
        const local = await readContext([]).service.getContext(context);
        const otherCase = createRecord({ ...record, id: "different-case" });
        const other = await readContext([], 0, otherCase).service.getContext({ ...context, serviceRecordCaseId: otherCase.id });
        const h = createHarness({ days: submittedRows(true), transactionRecord: record });
        h.transactionClient.admin_audit_event.count.mockResolvedValue(1);
        for (const version of [local.emptyRowVersions[15]!, other.emptyRowVersions[14]!]) {
            await expect(h.service.upsertSession(context, 14, createDto({ serviceDate: "2026-12-24" }), true, "1", version))
                .rejects.toMatchObject(rowConflict);
        }
        expect(h.upsert).not.toHaveBeenCalled();
    });

    it("refuses to recreate #14 after a lost submit response and deletion with an unchanged case version", async () => {
        const reviewRecord = createRecord({ ...record, version: 9, status: SERVICE_RECORD_CASE_STATUS.MIGRATION_REVIEW_REQUIRED });
        const days = submittedRows(true);
        const { prisma, service } = readContext(days, 0, reviewRecord);
        const initial = await service.getContext(context);
        const origin = initial.emptyRowVersions[14]!;
        const h = createHarness({ days, transactionRecord: reviewRecord });
        const tx = h.transactionClient;
        tx.admin_audit_event.count.mockResolvedValue(1);
        const realLifecycle = new ServiceRecordLifecycleService(h.prisma as never, createHolidayCalendarStub());
        h.lifecycle.recompute.mockImplementation(realLifecycle.recompute.bind(realLifecycle));
        const dto = createDto({ serviceDate: "2026-12-24" });

        // The first request commits, but the originating client never gets its response.
        const submitted = await h.service.upsertSession(context, 14, dto, true, "1", origin);
        const persisted = await persistedSubmit(h);
        tx.service_record_day.findUnique.mockResolvedValue(persisted);
        await expect(h.service.upsertSession(context, 14, dto, true, "1", origin)).rejects.toMatchObject(rowConflict);
        expect(h.upsert).toHaveBeenCalledTimes(1);

        tx.service_record_day_archive.create.mockImplementation(async () => {
            tx.service_record_day_archive.count.mockResolvedValue(1);
            prisma.service_record_day_archive.count.mockResolvedValue(1);
            return {};
        });
        tx.service_record_day.delete.mockImplementation(async () => {
            tx.service_record_day.findUnique.mockResolvedValue(null);
            return persisted;
        });
        const otherTab = await readContext([...days, persisted], 0, reviewRecord).service.getContext(context);
        const submittedVersion = otherTab.sessions.find((day) => day.sessionIndex === 14)?.rowVersion;
        expect(submittedVersion).toBe(submitted.rowVersion);
        await expect(h.service.deleteSession(context, 14, "1", submittedVersion)).resolves.toEqual({ deleted: true, sessionIndex: 14 });
        expect(tx.service_record_day_archive.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            branchId: BRANCH_ID, serviceRecordCaseId: CASE_ID, caseSessionIndex: 14, originalDayId: submitted.id,
        }) });
        expect(tx.service_record_day_archive.create.mock.invocationCallOrder[0]).toBeLessThan(tx.service_record_day.delete.mock.invocationCallOrder[0]!);
        expect(tx.service_record_case.update).not.toHaveBeenCalled();
        await expect(h.lifecycle.recompute.mock.results.at(-1)?.value).resolves.toMatchObject({ version: 9 });

        await expect(h.service.upsertSession(context, 14, dto, true, "1", origin)).rejects.toMatchObject(rowConflict);
        expect(h.upsert).toHaveBeenCalledTimes(1);
        const refreshed = await service.getContext(context);
        expect(refreshed.emptyRowVersions[14]).toBe(empty14After);
        await expect(h.service.upsertSession(context, 14, dto, true, "1", refreshed.emptyRowVersions[14]))
            .resolves.toMatchObject({ caseSessionIndex: 14, locked: true });
        expect(h.upsert).toHaveBeenCalledTimes(2);
    });
});

function createConcurrentHarness() {
    type SessionWrite = Partial<ReturnType<typeof createDay>> & { locked: boolean };

    let persistedDay: ReturnType<typeof createDay> | null = null;
    let dayReadCount = 0;
    let caseLockObserved = false;
    let caseLockHeld = false;
    const lockQueries: unknown[] = [];
    const caseLockWaiters: Array<() => void> = [];
    let releaseSecondDayRead: (() => void) | undefined;
    const secondDayRead = new Promise<void>((resolve) => {
        releaseSecondDayRead = resolve;
    });
    let releaseSubmitWrite: (() => void) | undefined;
    const submitWrite = new Promise<void>((resolve) => {
        releaseSubmitWrite = resolve;
    });

    const acquireCaseLock = async () => {
        if (caseLockHeld) {
            await new Promise<void>((resolve) => caseLockWaiters.push(resolve));
        }
        caseLockHeld = true;
    };
    const releaseCaseLock = () => {
        const next = caseLockWaiters.shift();
        if (next) {
            next();
            return;
        }
        caseLockHeld = false;
    };

    const caseModel = {
        findUnique: jest.fn().mockResolvedValue(createRecord()),
    };
    const scheduleModel = {
        findUnique: jest.fn().mockResolvedValue({ primaryEmployee: { name: "제공자" } }),
    };
    const dayModel = {
        findMany: jest.fn(async () => persistedDay ? [{ ...persistedDay }] : []),
        findUnique: jest.fn(async () => {
            dayReadCount += 1;
            if (dayReadCount === 2) releaseSecondDayRead?.();
            return persistedDay ? { ...persistedDay } : null;
        }),
        upsert: jest.fn(async ({ create, update }: { create: SessionWrite; update: SessionWrite }) => {
            const data = persistedDay ? update : create;
            if (data.locked && !caseLockObserved) {
                await secondDayRead;
            }
            if (data.locked) {
                persistedDay = { ...(persistedDay ?? createDay({ locked: false, clientSignature: null, clientSignedAt: null })), ...data };
                releaseSubmitWrite?.();
            } else {
                await submitWrite;
                persistedDay = { ...(persistedDay ?? createDay({ locked: false, clientSignature: null, clientSignedAt: null })), ...data };
            }
            return persistedDay;
        }),
        updateMany: jest.fn(async ({ data }: { data: Partial<ReturnType<typeof createDay>> }) => {
            if (!persistedDay || persistedDay.clientSignature) return { count: 0 };
            persistedDay = { ...persistedDay, ...data };
            return { count: 1 };
        }),
    };
    const lifecycle = { recompute: jest.fn().mockResolvedValue(createRecord()) };
    const prisma = {
        service_record_case: {
            findFirst: jest.fn().mockResolvedValue(createRecord()),
        },
        $transaction: jest.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
            let acquired = false;
            const tx = {
                admin_audit_event: { count: jest.fn().mockResolvedValue(0) },
                $queryRaw: jest.fn(async (query: unknown) => {
                    lockQueries.push(query);
                    caseLockObserved = true;
                    await acquireCaseLock();
                    acquired = true;
                    return [{ id: CASE_ID }];
                }),
                service_record_case: caseModel,
                employee_schedule: scheduleModel,
                service_record_day: dayModel,
            };
            try {
                return await callback(tx);
            } finally {
                if (acquired) releaseCaseLock();
            }
        }),
    };
    const service = new ServiceRecordEntryService(
        prisma as unknown as PrismaService,
        { currentEmployeeForWrite: jest.fn().mockResolvedValue({ name: "제공자" }) } as unknown as ServiceRecordTokenService,
        lifecycle as unknown as ServiceRecordLifecycleService, createHolidayCalendarStub(),
    );

    return { service, prisma, dayModel, lockQueries, getPersistedDay: () => persistedDay };
}

function exceptionCode(error: unknown): unknown {
    if (error instanceof BadRequestException || error instanceof ConflictException) {
        return error.getResponse();
    }
    return null;
}

async function expectException(
    promise: Promise<unknown>,
    exceptionType: typeof BadRequestException | typeof ConflictException,
    code: string,
): Promise<void> {
    try {
        await promise;
        throw new Error(`Expected ${exceptionType.name}`);
    } catch (error) {
        expect(error).toBeInstanceOf(exceptionType);
        expect(exceptionCode(error)).toMatchObject({ code });
    }
}

describe("ServiceRecordEntryService context dates", () => {
    it.each([null, { invalid: true }, [{ sessionIndex: 1 }]])(
        "omits planned and pending-change fields even without a usable vector: %j", async (plannedSessions) => {
            const record = createRecord({ plannedSessions, currentRevisionId: "revision-1" });
            const prisma = createContextPrisma(record);
            const service = new ServiceRecordEntryService(
                prisma as unknown as PrismaService, {} as ServiceRecordTokenService,
                {} as ServiceRecordLifecycleService, createHolidayCalendarStub(),
            );
            const result = await service.getContext(context);
            expect(result).not.toHaveProperty("plannedSessionDates");
            expect(result).not.toHaveProperty("pendingScheduleChange");
            expect(result.totalSessions).toBe(5);
            expect(result.startDate).toEqual(record.startDate);
            expect(result.endDate).toEqual(record.endDate);
            expect(result.sessions).toEqual([]);
            expect(prisma.schedule_change_request.findFirst).not.toHaveBeenCalled();
        },
    );
});

describe("caregiver context session counts", () => {
    it.each([
        { startDate: new Date("2026-09-03"), endDate: new Date("2026-09-08"), requiredSessionCount: 13, currentRevisionId: "revision-1" },
        { startDate: new Date("2099-01-01"), endDate: new Date("2099-01-05"), requiredSessionCount: 5 },
    ])("preserves stored totals across short periods and unsupported years: %j", async (overrides) => {
        const record = createRecord(overrides);
        const service = new ServiceRecordEntryService(
            createContextPrisma(record) as unknown as PrismaService, {} as ServiceRecordTokenService,
            {} as ServiceRecordLifecycleService, createHolidayCalendarStub(),
        );
        expect(await service.getContext(context)).toMatchObject({
            totalSessions: overrides.requiredSessionCount, startDate: overrides.startDate, endDate: overrides.endDate,
        });
    });
});

describe("ServiceRecordEntryService.upsertSession", () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    it.each([true, false])("clears the keep timestamp only on an actual date change (locked=%s)", async (locked) => {
        const keptAt = new Date("2026-06-30T01:00:00.000Z");
        const existing = createDay({ locked, periodMismatchKeptAt: keptAt });
        const h = createHarness({ existing });
        const changed = await h.service.upsertSession(context, 1, createDto({ serviceDate: "2026-07-02", notes: "edited" }), locked);
        expect(changed.periodMismatchKeptAt).toBeNull();
        expect(h.upsert.mock.calls[0]![0].update.periodMismatchKeptAt).toBeNull();

        const same = createHarness({ existing });
        const unchanged = await same.service.upsertSession(context, 1, createDto({ notes: "edited" }), locked);
        expect(unchanged.periodMismatchKeptAt).toBe(keptAt);
        expect(same.upsert.mock.calls[0]![0].update).not.toHaveProperty("periodMismatchKeptAt");
    });

    it("does not count a legacy null-index row as a previously submitted session", async () => {
        const h = createHarness({ days: [createDay({ caseSessionIndex: null, sessionIndex: 1, serviceDate: new Date("2026-06-29T00:00:00Z") })] });
        await expect(h.service.upsertSession(context, 2, createDto({ serviceDate: "2026-07-02" }), false))
            .rejects.toMatchObject({ response: { code: "REQUEST_CONFLICT" } });
        expect(h.transactionClient.service_record_day.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { serviceRecordCaseId: CASE_ID, branchId: BRANCH_ID, locked: true },
        }));
        expect(h.upsert).not.toHaveBeenCalled();
    });

    it("uses the common client, employee, case, schedule, assignment, day lock order for an owned assignment", async () => {
        const schedule = {
            id: 10,
            clientId: 100,
            branchId: BRANCH_ID,
            primaryEmployeeId: 20,
            secondaryEmployeeId: null,
            startDate: new Date("2026-07-01T00:00:00.000Z"),
            endDate: new Date("2026-07-31T00:00:00.000Z"),
            replaced: false,
            primaryEmployee: { name: "제공자" },
        };
        const { service, transactionClient } = createHarness({ schedule });

        await service.upsertSession(context, 1, createDto(), false);

        const lockTables = transactionClient.$queryRaw.mock.calls
            .map(([query]) => (query as { strings?: string[] }).strings?.join(" ").toLowerCase() ?? "")
            .filter((query) => query.includes("for update"))
            .map((query) => {
                const match = query.match(/from\s+"?([a-z_]+)"?/);
                return match?.[1] ?? "unknown";
            });
        expect(lockTables.slice(0, 6)).toEqual([
            "client",
            "employee",
            "service_record_case",
            "employee_schedule",
            "service_record_assignment",
            "service_record_day",
        ]);
    });

    describe("current-provider re-check after the write-set lock", () => {
        const currentSchedule = {
            id: 10,
            clientId: 100,
            branchId: BRANCH_ID,
            primaryEmployeeId: 20,
            secondaryEmployeeId: null,
            startDate: new Date("2026-07-01T00:00:00.000Z"),
            endDate: new Date("2026-07-31T00:00:00.000Z"),
            replaced: false,
            primaryEmployee: { name: "제공자" },
        };

        /** The pre-lock read sees the current schedule; the post-lock reread sees `afterLock`. */
        function harnessWithPostLockSchedule(afterLock: Record<string, unknown>, existing?: ReturnType<typeof createDay>) {
            const harness = createHarness({ schedule: currentSchedule, existing });
            harness.transactionClient.employee_schedule.findUnique
                .mockResolvedValueOnce(currentSchedule)
                .mockResolvedValueOnce({ ...currentSchedule, ...afterLock });
            return harness;
        }

        function expectNoWrites(h: ReturnType<typeof createHarness>) {
            expect(h.upsert).not.toHaveBeenCalled();
            expect(h.updateMany).not.toHaveBeenCalled();
            expect(h.editLogCreate).not.toHaveBeenCalled();
            expect(h.lifecycle.recompute).not.toHaveBeenCalled();
            expect(h.scheduleUpdate).not.toHaveBeenCalled();
            expect(h.clientUpdate).not.toHaveBeenCalled();
        }

        it.each([
            ["replaced schedule", { replaced: true }],
            ["different primary employee", { primaryEmployeeId: 21 }],
        ])("refuses a first submit when the post-lock reread shows a %s", async (_name, afterLock) => {
            const h = harnessWithPostLockSchedule(afterLock);

            await expect(h.service.upsertSession(context, 1, createDto(), true)).rejects.toMatchObject({
                response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" },
            });
            expectNoWrites(h);
        });

        it.each([
            ["replaced schedule", { replaced: true }],
            ["different primary employee", { primaryEmployeeId: 21 }],
        ])("refuses a locked-session edit when the post-lock reread shows a %s", async (_name, afterLock) => {
            const h = harnessWithPostLockSchedule(afterLock, createDay());

            await expect(h.service.upsertSession(context, 1, createDto({ notes: "수정됨" }), true)).rejects.toMatchObject({
                response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" },
            });
            expectNoWrites(h);
        });

        it("refuses a draft save when the post-lock reread shows a replaced schedule", async () => {
            const h = harnessWithPostLockSchedule({ replaced: true });

            await expect(h.service.upsertSession(context, 1, createDto(), false)).rejects.toMatchObject({
                response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" },
            });
            expectNoWrites(h);
        });

        it("still accepts a first submit when the schedule and provider are unchanged", async () => {
            const h = harnessWithPostLockSchedule({});

            await expect(h.service.upsertSession(context, 1, createDto(), true)).resolves.toEqual(
                expect.objectContaining({ sessionIndex: 1, locked: true }),
            );
            expect(h.upsert).toHaveBeenCalledTimes(1);
        });

        it("still accepts a locked-session edit when the schedule and provider are unchanged", async () => {
            const h = harnessWithPostLockSchedule({}, createDay());

            await h.service.upsertSession(context, 1, createDto({ notes: "수정됨" }), true);

            expect(h.upsert).toHaveBeenCalledTimes(1);
            expect(h.editLogCreate).toHaveBeenCalledTimes(1);
        });
    });

    it("returns the four stored provider sessions for a transferred case with a 15-day voucher", async () => {
        const record = createRecord({
            requiredSessionCount: 4, days: [],
            startDate: new Date("2026-09-03"), endDate: new Date("2026-09-08"),
        });
        const prisma = {
            admin_audit_event: { count: jest.fn().mockResolvedValue(0) },
            service_record_day_archive: { count: jest.fn().mockResolvedValue(0) },
            service_record_case: {
                findFirst: jest.fn().mockResolvedValue(record),
                findUnique: jest.fn().mockResolvedValue(record),
            },
            employee_schedule: { findUnique: jest.fn().mockResolvedValue({
                primaryEmployee: { id: 20, name: "제공자" },
                client: { id: 100, name: "산모", duration: 15 },
            }) },
            schedule_change_request: { findFirst: jest.fn().mockResolvedValue(null) },
        };
        const service = new ServiceRecordEntryService(
            prisma as unknown as PrismaService,
            {} as ServiceRecordTokenService,
            {} as ServiceRecordLifecycleService, createHolidayCalendarStub(),
        );
        expect((await service.getContext(context)).totalSessions).toBe(4);
    });

    it("rejects a fifth session for a transferred four-day service period", async () => {
        const { service, upsert } = createHarness({ transactionRecord: createRecord({
            requiredSessionCount: 4,
            startDate: new Date("2026-09-03"), endDate: new Date("2026-09-08"),
        }) });
        await expect(service.upsertSession(context, 5, createDto({ serviceDate: "2026-09-09" }), false)).rejects.toMatchObject({
            response: { code: "VALIDATION_FAILED" },
        });
        expect(upsert).not.toHaveBeenCalled();
    });

    it("allows an unlocked session to be edited and submitted", async () => {
        const existing = createDay({ locked: false, clientSignature: null, clientSignedAt: null });
        const { service, upsert } = createHarness({ existing });

        await expect(service.upsertSession(context, 1, createDto({ notes: "수정" }), true)).resolves.toEqual(
            expect.objectContaining({ notes: "수정", locked: true }),
        );
        expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
            update: expect.objectContaining({ notes: "수정", locked: true }),
        }));
    });

    it("keeps the public flat-form auxiliary fields compatible with the shared answer validator", async () => {
        const { service, upsert } = createHarness();

        await service.upsertSession(context, 1, createDto({
            answers: {
                sitzBath: "실시",
                sleep: "잘 잠",
                stool: "정상변",
                perineum: ["이상없음"],
                meals_meal: "3",
                temperature_temp: "36.7",
                etcService: "flat 기타서비스",
                notes: "flat 특이사항",
                paymentConfirmed: true,
            },
            etcService: "flat 기타서비스",
            notes: "flat 특이사항",
            paymentConfirmed: true,
        }), true);

        expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
            create: expect.objectContaining({
                answers: {
                    sitzBath: "실시",
                    sleep: "잘 잠",
                    stool: "정상변",
                    perineum: ["이상없음"],
                    meals_meal: "3",
                    temperature_temp: "36.7",
                },
                etcService: "flat 기타서비스",
                notes: "flat 특이사항",
                paymentConfirmed: true,
            }),
        }));
    });

    it.each([
        ["meals_meal", "1.5"],
        ["temperature_temp", "36.75"],
        ["meals_meal", "NaN"],
    ])("rejects invalid numeric answer %s=%s before opening a write transaction", async (key, value) => {
        const { service, prisma, upsert } = createHarness();

        await expect(service.upsertSession(
            context,
            1,
            createDto({ answers: { [key]: value } }),
            false,
        )).rejects.toBeInstanceOf(BadRequestException);

        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(upsert).not.toHaveBeenCalled();
    });

    it.each([
        SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
        SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE,
    ])("rejects a draft save (PUT) on a locked session while the case is %s", async (status) => {
        const existing = createDay();
        const { service, prisma, upsert, updateMany, editLogCreate, lifecycle } = createHarness({
            existing,
            transactionRecord: createRecord({ status }),
        });

        await expectException(
            service.upsertSession(context, 1, createDto({ notes: "변조" }), false),
            ConflictException,
            "REQUEST_CONFLICT",
        );
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(upsert).not.toHaveBeenCalled();
        expect(updateMany).not.toHaveBeenCalled();
        expect(editLogCreate).not.toHaveBeenCalled();
        expect(lifecycle.recompute).not.toHaveBeenCalled();
    });

    it.each([
        SERVICE_RECORD_CASE_STATUS.FINALIZING,
        SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED,
        SERVICE_RECORD_CASE_STATUS.DOCUMENTS_CREATED,
        SERVICE_RECORD_CASE_STATUS.COMPLETED,
    ])("refuses a caregiver edit of a locked session once the case is %s", async (status) => {
        const { service, upsert, updateMany, editLogCreate, lifecycle } = createHarness({
            existing: createDay(),
            transactionRecord: createRecord({ status }),
        });

        await expectException(
            service.upsertSession(context, 1, createDto({ notes: "변조" }), true),
            ConflictException,
            "REQUEST_CONFLICT",
        );
        expect(upsert).not.toHaveBeenCalled();
        expect(updateMany).not.toHaveBeenCalled();
        expect(editLogCreate).not.toHaveBeenCalled();
        expect(lifecycle.recompute).not.toHaveBeenCalled();
    });

    describe("caregiver edit of a submitted (locked) session", () => {
        const ORIGINAL_SUBMITTED_AT = new Date("2026-07-01T01:00:00.000Z");

        it("writes the changed fields, keeps stored facts, ignores the request signature and logs one edit", async () => {
            jest.useFakeTimers({ now: new Date("2026-07-02T09:00:00.000Z") });
            const existing = createDay({
                answers: { sleep: "잘 잠" },
                notes: "처음",
                etcService: "기존",
                momApproval: "approved",
            });
            const { service, upsert, updateMany, editLogCreate, lifecycle } = createHarness({ existing });

            const result = await service.upsertSession(context, 1, createDto({
                answers: { sleep: "잘 못 잠" },
                notes: "수정됨",
                etcService: "기존",
                clientSignature: "data:image/png;base64,bmV3",
            }), true);

            expect(upsert).toHaveBeenCalledTimes(1);
            const args = upsert.mock.calls[0][0];
            for (const data of [args.create, args.update]) {
                expect(data).toEqual(expect.objectContaining({
                    answers: { sleep: "잘 못 잠" },
                    notes: "수정됨",
                    etcService: "기존",
                    paymentConfirmed: true,
                    locked: true,
                    momApproval: "approved",
                    submittedAt: ORIGINAL_SUBMITTED_AT,
                    employeeId: 20,
                    employeeNameSnapshot: "제공자",
                    scheduleId: 10,
                    formVersion: 1,
                    serviceDate: SERVICE_DATE,
                }));
                expect(data).not.toHaveProperty("clientSignature");
                expect(data).not.toHaveProperty("clientSignedAt");
            }
            expect(updateMany).not.toHaveBeenCalled();
            expect(result).toEqual(expect.objectContaining({
                sessionIndex: 1,
                notes: "수정됨",
                submittedAt: ORIGINAL_SUBMITTED_AT,
                clientSignature: SIGNATURE,
            }));
            expect(editLogCreate).toHaveBeenCalledTimes(1);
            expect(editLogCreate).toHaveBeenCalledWith({
                data: {
                    branchId: BRANCH_ID,
                    serviceRecordCaseId: CASE_ID,
                    caseSessionIndex: 1,
                    serviceRecordDayId: "day-1",
                    employeeId: 20,
                    employeeNameSnapshot: "제공자",
                    before: {
                        serviceDate: "2026-07-01",
                        answers: { sleep: "잘 잠" },
                        etcService: "기존",
                        notes: "처음",
                        paymentConfirmed: true,
                    },
                    after: {
                        serviceDate: "2026-07-01",
                        answers: { sleep: "잘 못 잠" },
                        etcService: "기존",
                        notes: "수정됨",
                        paymentConfirmed: true,
                    },
                },
            });
            expect(JSON.stringify(editLogCreate.mock.calls[0][0])).not.toContain("data:image");
            expect(lifecycle.recompute).toHaveBeenCalledTimes(1);
            expect(editLogCreate.mock.invocationCallOrder[0])
                .toBeLessThan(lifecycle.recompute.mock.invocationCallOrder[0] as number);
        });

        it("does not write or log when the resent draft equals the stored values after normalization", async () => {
            const existing = createDay({
                answers: { sleep: "잘 잠", stool: "정상변" },
                notes: null,
                etcService: null,
            });
            const { service, upsert, updateMany, editLogCreate, lifecycle, scheduleUpdate, clientUpdate } = createHarness({ existing });

            const result = await service.upsertSession(context, 1, createDto({
                // different key order, blank strings that normalize to null
                answers: { stool: "정상변", sleep: "잘 잠" },
                notes: "   ",
                etcService: "",
            }), true);

            expect(result).toEqual(expect.objectContaining({ sessionIndex: 1, notes: null, locked: true }));
            expect(upsert).not.toHaveBeenCalled();
            expect(updateMany).not.toHaveBeenCalled();
            expect(editLogCreate).not.toHaveBeenCalled();
            expect(lifecycle.recompute).not.toHaveBeenCalled();
            expect(scheduleUpdate).not.toHaveBeenCalled();
            expect(clientUpdate).not.toHaveBeenCalled();
        });

        it("treats the default locked+signed fixture resubmitted with the default dto as a no-change edit", async () => {
            const { service, upsert, editLogCreate } = createHarness({ existing: createDay() });

            await expect(service.upsertSession(context, 1, createDto(), true)).resolves.toEqual(
                expect.objectContaining({ locked: true, submittedAt: ORIGINAL_SUBMITTED_AT }),
            );
            expect(upsert).not.toHaveBeenCalled();
            expect(editLogCreate).not.toHaveBeenCalled();
        });

        it("logs a change of payment confirmation alone", async () => {
            const { service, upsert, editLogCreate } = createHarness({ existing: createDay() });

            await service.upsertSession(context, 1, createDto({ paymentConfirmed: false }), true);

            expect(upsert).toHaveBeenCalledTimes(1);
            expect(editLogCreate).toHaveBeenCalledTimes(1);
            expect(editLogCreate.mock.calls[0][0].data).toEqual(expect.objectContaining({
                before: expect.objectContaining({ paymentConfirmed: true }),
                after: expect.objectContaining({ paymentConfirmed: false }),
            }));
        });

        it("still requires the mom approval on an edit", async () => {
            const { service, upsert, editLogCreate } = createHarness({ existing: createDay() });

            await expectException(service.upsertSession(
                context,
                1,
                createDto({ notes: "수정", momApproval: "rejected" }),
                true,
            ), BadRequestException, "VALIDATION_FAILED");
            expect(upsert).not.toHaveBeenCalled();
            expect(editLogCreate).not.toHaveBeenCalled();
        });

        it("rejects a draft save (PUT) on a locked session with no writes", async () => {
            const { service, upsert, updateMany, editLogCreate, lifecycle } = createHarness({ existing: createDay() });

            await expectException(
                service.upsertSession(context, 1, createDto({ notes: "수정" }), false),
                ConflictException,
                "REQUEST_CONFLICT",
            );
            expect(upsert).not.toHaveBeenCalled();
            expect(updateMany).not.toHaveBeenCalled();
            expect(editLogCreate).not.toHaveBeenCalled();
            expect(lifecycle.recompute).not.toHaveBeenCalled();
        });

        it("allows the same calendar date sent with a non-midnight time of day and keeps the stored date", async () => {
            const { service, upsert, editLogCreate } = createHarness({ existing: createDay() });

            await service.upsertSession(context, 1, createDto({
                serviceDate: "2026-07-01T09:30:00.000Z",
                notes: "수정",
            }), true);

            expect(upsert).toHaveBeenCalledTimes(1);
            expect(upsert.mock.calls[0][0].update.serviceDate).toEqual(SERVICE_DATE);
            expect(editLogCreate).toHaveBeenCalledTimes(1);
        });

        it("allows a non-midnight time on the case end date without tripping the end-date check", async () => {
            const endDate = new Date("2027-12-31T00:00:00.000Z");
            const { service, upsert, editLogCreate } = createHarness({
                existing: createDay({ serviceDate: endDate }),
                transactionRecord: createRecord({
                    requiredSessionCount: 1,
                    startDate: new Date("2027-12-01T00:00:00.000Z"),
                    endDate,
                }),
            });

            await service.upsertSession(context, 1, createDto({
                serviceDate: "2027-12-31T09:00:00.000Z",
                notes: "수정",
            }), true);

            expect(upsert).toHaveBeenCalledTimes(1);
            expect(upsert.mock.calls[0][0].update.serviceDate).toEqual(endDate);
            expect(editLogCreate).toHaveBeenCalledTimes(1);
        });

        it("accepts an unlocked non-midnight service date on the inclusive end date", async () => {
            const h = createHarness({ transactionRecord: createRecord({
                requiredSessionCount: 1, startDate: new Date("2027-12-01"), endDate: new Date("2027-12-31"),
            }) });
            await h.service.upsertSession(context, 1, createDto({ serviceDate: "2027-12-31T09:00:00.000Z" }), true);
            expect(h.upsert.mock.calls[0][0].update.serviceDate).toEqual(new Date("2027-12-31"));
        });

        it.each([
            ["changed", { notes: "수정" }],
            ["unchanged", {}],
        ])("runs no extension calendar arithmetic for a %s edit (a holiday added at the supported-year boundary must not break it)", async (_label, fields) => {
            // Session 1 of 2 on 2027-12-30, end date 2027-12-31. Once the branch
            // adds 2027-12-31 as a holiday, the required end date would fall in
            // the unsupported year 2028 and the calendar throws. The extension
            // already ran at the first submit, so an edit must never ask.
            const serviceDate = new Date("2027-12-30T00:00:00.000Z");
            const calendarStub = branchHolidayCalendar("2027-12-31");
            const { service, upsert, scheduleUpdate, clientUpdate, editLogCreate } = createHarness({
                existing: createDay({ serviceDate }),
                transactionRecord: createRecord({
                    requiredSessionCount: 2,
                    startDate: new Date("2027-12-01T00:00:00.000Z"),
                    endDate: new Date("2027-12-31T00:00:00.000Z"),
                }),
                holidayCalendar: calendarStub,
            });
            const calendar = await calendarStub.forBranch(BRANCH_ID);
            expect(() => calendar.addBusinessDays("2027-12-30", 1)).toThrow();

            await expect(service.upsertSession(context, 1, createDto({
                serviceDate: serviceDate.toISOString(),
                ...fields,
            }), true)).resolves.toEqual(expect.objectContaining({ locked: true }));

            expect(scheduleUpdate).not.toHaveBeenCalled();
            expect(clientUpdate).not.toHaveBeenCalled();
            expect(upsert).toHaveBeenCalledTimes(Object.keys(fields).length ? 1 : 0);
            expect(editLogCreate).toHaveBeenCalledTimes(Object.keys(fields).length ? 1 : 0);
        });

        it("keeps the stored signature when the request carries a different one", async () => {
            const { service, upsert, updateMany } = createHarness({ existing: createDay() });

            const result = await service.upsertSession(context, 1, createDto({
                notes: "수정",
                clientSignature: "data:image/png;base64,b3RoZXI=",
            }), true);

            expect(updateMany).not.toHaveBeenCalled();
            expect(upsert.mock.calls[0][0].update).not.toHaveProperty("clientSignature");
            expect(result).toEqual(expect.objectContaining({ clientSignature: SIGNATURE }));
        });

        it("allows a different caregiver to resubmit and keeps the original caregiver snapshot", async () => {
            const storedCaregiver = { employeeId: 99, employeeNameSnapshot: "최초 제공자" };
            const { service, upsert, updateMany, editLogCreate, lifecycle } = createHarness({
                existing: createDay(storedCaregiver),
            });

            await expect(service.upsertSession(context, 1, createDto({ notes: "수정" }), true))
                .resolves.toEqual(expect.objectContaining({ ...storedCaregiver, locked: true, notes: "수정" }));
            expect(upsert).toHaveBeenCalledTimes(1);
            expect(upsert.mock.calls[0][0]).toMatchObject({
                create: storedCaregiver,
                update: storedCaregiver,
            });
            expect(updateMany).not.toHaveBeenCalled();
            expect(editLogCreate).toHaveBeenCalledTimes(1);
            expect(editLogCreate.mock.calls[0][0].data).toMatchObject({
                employeeId: context.employeeId,
                employeeNameSnapshot: "제공자",
            });
            expect(lifecycle.recompute).toHaveBeenCalledTimes(1);
        });

        it("allows a content edit by the original caregiver", async () => {
            const { service, upsert, editLogCreate } = createHarness({
                existing: createDay({ employeeId: context.employeeId }),
            });

            await service.upsertSession(context, 1, createDto({ notes: "수정" }), true);

            expect(upsert).toHaveBeenCalledTimes(1);
            expect(editLogCreate).toHaveBeenCalledTimes(1);
        });

        it("does not extend the end date, schedule, client or token on an edit, changed or not", async () => {
            // The planned service days extend past the period. A caregiver
            // content edit must leave the period and review items untouched.
            const transactionRecord = createRecord({
                requiredSessionCount: 5,
                endDate: new Date("2026-07-03T00:00:00.000Z"),
                startDate: new Date("2026-07-01T00:00:00.000Z"),
            });
            const schedule = {
                id: 10,
                clientId: 100,
                primaryEmployeeId: 20,
                secondaryEmployeeId: null,
                startDate: new Date("2026-07-01T00:00:00.000Z"),
                endDate: new Date("2026-07-03T00:00:00.000Z"),
                replaced: false,
                primaryEmployee: { name: "제공자" },
            };
            for (const notes of ["수정", null]) {
                const extendExpiryForCase = jest.fn();
                const harness = createHarness({
                    existing: createDay({ notes: null }),
                    transactionRecord,
                    schedule,
                    extendExpiryForCase,
                    openReviewItem: { id: "review-1", recalculatedEnd: new Date("2026-07-01T00:00:00.000Z") },
                });
                await harness.service.upsertSession(context, 1, createDto({ notes: notes ?? undefined }), true);

                expect(harness.scheduleUpdate).not.toHaveBeenCalled();
                expect(harness.clientUpdate).not.toHaveBeenCalled();
                expect(harness.reviewItemFindFirst).not.toHaveBeenCalled();
                expect(harness.reviewItemUpdateMany).not.toHaveBeenCalled();
                expect(harness.lifecycle.ensureForClient).not.toHaveBeenCalled();
                expect(extendExpiryForCase).not.toHaveBeenCalled();
            }
        });

        it("does not write an edit log for a first submit", async () => {
            const { service, editLogCreate } = createHarness({ existing: null });

            await service.upsertSession(context, 1, createDto(), true);

            expect(editLogCreate).not.toHaveBeenCalled();
        });
    });

    it("accepts 기타서비스 40자와 특이사항 80자를 정확히 입력할 수 있다", async () => {
        const { service, upsert } = createHarness();
        const etcService = "기".repeat(40);
        const notes = "특".repeat(80);

        await service.upsertSession(context, 1, createDto({ etcService, notes }), true);

        expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
            create: expect.objectContaining({ etcService, notes }),
        }));
    });

    it.each([
        ["기타서비스", { etcService: ` ${"기".repeat(40)}` }, 40],
        ["특이사항", { notes: ` ${"특".repeat(80)}` }, 80],
    ])("%s 길이 계산에 앞 공백을 포함한다", async (_label, fields, maxLength) => {
        const { service, upsert } = createHarness();

        await expect(service.upsertSession(
            context,
            1,
            createDto(fields),
            true,
        )).rejects.toThrow(`입력값은 ${maxLength}자를 넘을 수 없습니다.`);
        expect(upsert).not.toHaveBeenCalled();
    });

    it.each([
        SERVICE_RECORD_CASE_STATUS.FINALIZING,
        SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED,
        SERVICE_RECORD_CASE_STATUS.DOCUMENTS_CREATED,
        SERVICE_RECORD_CASE_STATUS.COMPLETED,
    ])("rejects %s after rechecking status inside the transaction", async (status) => {
        const { service, prisma, upsert } = createHarness({
            transactionRecord: createRecord({ status }),
        });

        await expectException(
            service.upsertSession(context, 1, createDto(), true),
            ConflictException,
            "REQUEST_CONFLICT",
        );
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(upsert).not.toHaveBeenCalled();
    });

    it("requires a signature for the first submission of a never-locked session", async () => {
        const { service, upsert } = createHarness({ existing: null });

        await expectException(service.upsertSession(
            context,
            1,
            createDto({ clientSignature: undefined }),
            true,
        ), BadRequestException, "VALIDATION_FAILED");
        expect(upsert).not.toHaveBeenCalled();
    });

    it("silently preserves an existing signature and signed timestamp", async () => {
        const signedAt = new Date("2026-07-01T01:00:00.000Z");
        const existing = createDay({
            locked: false, clientSignature: SIGNATURE, clientSignedAt: signedAt,
            scheduleId: 11, sessionIndex: 20, employeeId: 21, employeeNameSnapshot: "이전 제공자", formVersion: 2,
        });
        const { service, upsert, updateMany } = createHarness({
            existing,
            updateSignature: async () => ({ count: 0 }),
        });

        const saved = await service.upsertSession(context, 1, createDto({
            clientSignature: "data:image/png;base64,d29ybGQ=",
        }), true);

        const updateData = upsert.mock.calls[0][0].update;
        expect(updateData).toMatchObject({
            scheduleId: context.scheduleId, sessionIndex: 1, employeeId: context.employeeId,
            employeeNameSnapshot: "제공자", formVersion: 1,
        });
        expect(updateData).not.toHaveProperty("clientSignature");
        expect(updateData).not.toHaveProperty("clientSignedAt");
        expect(updateMany).toHaveBeenCalledWith({
            where: {
                serviceRecordCaseId: CASE_ID,
                branchId: BRANCH_ID,
                caseSessionIndex: 1,
                clientSignature: null,
            },
            data: {
                clientSignature: "data:image/png;base64,d29ybGQ=",
                clientSignedAt: expect.any(Date),
                updatedAt: expect.any(Date),
            },
        });
        expect(saved).toMatchObject({ clientSignature: SIGNATURE, clientSignedAt: signedAt });
    });

    it("uses a null-signature conditional write so only one concurrent first signature wins", async () => {
        let persistedSignature: string | null = null;
        const writeCounts: number[] = [];
        const updateSignature = async (args: Record<string, unknown>) => {
            const data = args["data"] as { clientSignature: string };
            const count = persistedSignature === null ? 1 : 0;
            if (count === 1) persistedSignature = data.clientSignature;
            writeCounts.push(count);
            return { count };
        };
        const { service, updateMany } = createHarness({ existing: null, updateSignature });

        await Promise.all([
            service.upsertSession(context, 1, createDto({ clientSignature: SIGNATURE }), true),
            service.upsertSession(context, 1, createDto({
                clientSignature: "data:image/png;base64,d29ybGQ=",
            }), true),
        ]);

        expect(writeCounts).toEqual([1, 0]);
        expect(updateMany).toHaveBeenCalledTimes(2);
        expect(updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
            where: expect.objectContaining({ clientSignature: null }),
        }));
        expect(updateMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
            where: expect.objectContaining({ clientSignature: null }),
        }));
    });

    it("refuses a stale draft after a concurrent submission locks the session", async () => {
        const { service, dayModel, lockQueries, getPersistedDay } = createConcurrentHarness();
        const submit = service.upsertSession(context, 1, createDto(), true);
        const draft = service.upsertSession(context, 1, createDto({ notes: "stale draft" }), false);

        await expect(submit).resolves.toEqual(expect.objectContaining({ locked: true }));
        await expect(draft).rejects.toMatchObject({
            response: { code: "REQUEST_CONFLICT" },
        });
        expect(dayModel.upsert).toHaveBeenCalledTimes(1);
        expect(lockQueries).toHaveLength(2);
        for (const query of lockQueries) {
            expect((query as { strings: string[] }).strings.join(" ")).toContain("FOR UPDATE");
        }
        expect(getPersistedDay()).toEqual(expect.objectContaining({ locked: true }));
    });

    it("records clientSignedAt only on the first successful signature write", async () => {
        jest.useFakeTimers({ now: new Date("2026-07-01T02:00:00.000Z") });
        let persistedSignedAt: Date | null = null;
        const updateSignature = async (args: Record<string, unknown>) => {
            const data = args["data"] as { clientSignedAt: Date };
            if (persistedSignedAt) return { count: 0 };
            persistedSignedAt = data.clientSignedAt;
            return { count: 1 };
        };
        const { service } = createHarness({ existing: null, updateSignature });

        await service.upsertSession(context, 1, createDto(), true);
        jest.setSystemTime(new Date("2026-07-01T03:00:00.000Z"));
        await service.upsertSession(context, 1, createDto({
            clientSignature: "data:image/png;base64,d29ybGQ=",
        }), true);

        expect(persistedSignedAt).toEqual(new Date("2026-07-01T02:00:00.000Z"));
    });

    it("does not grandfather a locked legacy session with no signature", async () => {
        const existing = createDay({ clientSignature: null, clientSignedAt: null });
        const { service, updateMany } = createHarness({ existing });

        await expectException(service.upsertSession(
            context,
            1,
            createDto({ clientSignature: undefined }),
            true,
        ), ConflictException, "REQUEST_CONFLICT");
        expect(updateMany).not.toHaveBeenCalled();
    });

    it("ignores a signature on draft save while the session remains unlocked", async () => {
        const existing = createDay({ locked: false, clientSignature: null, clientSignedAt: null });
        const { service, upsert, updateMany } = createHarness({ existing });

        await service.upsertSession(context, 1, createDto(), false);

        expect(updateMany).not.toHaveBeenCalled();
        expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
            update: expect.objectContaining({ locked: false }),
        }));
    });

    it("does not extend the end date when the service date fits within the current schedule", async () => {
        const schedule = {
            id: 10,
            clientId: 100,
            primaryEmployeeId: 20,
            secondaryEmployeeId: null,
            startDate: new Date("2026-07-01T00:00:00.000Z"),
            endDate: new Date("2026-07-31T00:00:00.000Z"),
            replaced: false,
            primaryEmployee: { name: "제공자" },
        };
        const ensureForClient = jest.fn().mockResolvedValue(null);
        const extendExpiryForCase = jest.fn().mockResolvedValue(undefined);
        const existing = createDay({ locked: false, clientSignature: null, clientSignedAt: null });
        const { service, scheduleUpdate, clientUpdate } = createHarness({
            existing,
            schedule,
            ensureForClient,
            extendExpiryForCase,
        });

        await service.upsertSession(context, 1, createDto({ notes: "정상 범위" }), false);

        expect(scheduleUpdate).not.toHaveBeenCalled();
        expect(clientUpdate).not.toHaveBeenCalled();
        expect(ensureForClient).not.toHaveBeenCalled();
        expect(extendExpiryForCase).not.toHaveBeenCalled();
    });

    it("lets the currently assigned caregiver submit a session dated before its own schedule start (backfill)", async () => {
        const handoverSchedule = {
            id: 702,
            clientId: 100,
            branchId: BRANCH_ID,
            primaryEmployeeId: 32,
            secondaryEmployeeId: null,
            startDate: new Date("2026-10-14T00:00:00.000Z"),
            endDate: new Date("2026-10-23T00:00:00.000Z"),
            replaced: false,
            primaryEmployee: { name: "임선녀" },
        };
        const { service, transactionClient, upsert, scheduleUpdate } = createHarness({
            schedule: handoverSchedule,
            token: { scheduleId: 702, employeeId: 32 },
            transactionRecord: createRecord({
                startDate: new Date("2026-10-01T00:00:00.000Z"),
                endDate: new Date("2026-10-23T00:00:00.000Z"),
            }),
        });
        // Session 2 has no row yet; session 1 was written and locked by the outgoing caregiver.
        transactionClient.service_record_day.findMany.mockResolvedValue([createDay({
            scheduleId: 701, employeeId: 31, serviceDate: new Date("2026-10-01T00:00:00.000Z"),
        })]);
        transactionClient.service_record_day.findUnique
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(createDay({
                scheduleId: 701,
                employeeId: 31,
                serviceDate: new Date("2026-10-01T00:00:00.000Z"),
            }));

        await service.upsertSession(
            { ...context, scheduleId: 702, employeeId: 32 },
            2,
            createDto({ serviceDate: "2026-10-02T00:00:00.000Z" }),
            false,
        );

        expect(scheduleUpdate).not.toHaveBeenCalled();
        expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
            create: expect.objectContaining({
                scheduleId: 702,
                employeeId: 32,
                caseSessionIndex: 2,
                serviceDate: new Date("2026-10-02T00:00:00.000Z"),
            }),
        }));
    });

    it("allows a caregiver to save a session while the case is AWAITING_COMPLETION, inside the link grace window", async () => {
        // Regression coverage for the link-expiry grace period: a case that
        // has already reached AWAITING_COMPLETION (end date passed, session
        // still owed) must not block the caregiver's write. AWAITING_COMPLETION
        // is intentionally absent from the blocked-status list in
        // upsertSession -- only FINALIZING/FINALIZATION_FAILED/
        // DOCUMENTS_CREATED/COMPLETED are. The wall-clock "now" (2026-09-05,
        // three days after the end date) is enforced at the link/token layer,
        // not here -- upsertSession itself does no time-based rejection.
        const transactionRecord = createRecord({
            status: SERVICE_RECORD_CASE_STATUS.AWAITING_COMPLETION,
            requiredSessionCount: 15,
            endDate: new Date("2026-09-02T00:00:00.000Z"),
        });
        const schedule = {
            id: 10,
            clientId: 100,
            primaryEmployeeId: 20,
            secondaryEmployeeId: null,
            startDate: new Date("2026-08-01T00:00:00.000Z"),
            endDate: new Date("2026-09-02T00:00:00.000Z"),
            replaced: false,
            primaryEmployee: { name: "제공자" },
        };
        const ensureForClient = jest.fn().mockResolvedValue(null);
        const extendExpiryForCase = jest.fn().mockResolvedValue(undefined);
        const { service, transactionClient } = createHarness({
            existing: null,
            transactionRecord,
            schedule,
            ensureForClient,
            extendExpiryForCase,
        });
        transactionClient.service_record_day.findMany.mockResolvedValue(Array.from({ length: 13 }, (_, index) => createDay({
            caseSessionIndex: index + 1, sessionIndex: index + 1, serviceDate: new Date("2026-08-28T00:00:00.000Z"),
        })));
        transactionClient.service_record_day.findUnique.mockImplementation(
            ({ where }: { where: { serviceRecordCaseId_caseSessionIndex: { caseSessionIndex: number } } }) => {
                const idx = where.serviceRecordCaseId_caseSessionIndex.caseSessionIndex;
                if (idx === 13) {
                    return Promise.resolve(createDay({
                        caseSessionIndex: 13,
                        sessionIndex: 13,
                        serviceDate: new Date("2026-08-28T00:00:00.000Z"),
                        locked: true,
                    }));
                }
                return Promise.resolve(null);
            },
        );

        await expect(service.upsertSession(
            context,
            14,
            createDto({ serviceDate: "2026-09-02T00:00:00.000Z" }),
            false,
        )).resolves.toEqual(expect.objectContaining({ sessionIndex: 14 }));
    });

});

describe("UpsertSessionDto.clientSignature", () => {
    it("rejects malformed or decoded signatures larger than 192KB", async () => {
        const invalidValues = [
            "aGVsbG8=",
            "data:image/png;base64,not-valid***",
            `data:image/png;base64,${Buffer.alloc(192 * 1024 + 1).toString("base64")}`,
        ];

        for (const clientSignature of invalidValues) {
            const dto = Object.assign(new UpsertSessionDto(), createDto({ clientSignature }));
            const errors = await validate(dto);
            expect(errors.some((error) => error.property === "clientSignature")).toBe(true);
        }
    });

    it("accepts a PNG data URI whose decoded body is exactly 192KB", async () => {
        const dto = Object.assign(new UpsertSessionDto(), createDto({
            clientSignature: `data:image/png;base64,${Buffer.alloc(192 * 1024).toString("base64")}`,
        }));

        await expect(validate(dto)).resolves.toHaveLength(0);
    });
});

describe("UpsertSessionDto service-record text limits", () => {
    it("accepts 기타서비스 40자와 특이사항 80자", async () => {
        const dto = Object.assign(new UpsertSessionDto(), createDto({
            etcService: "기".repeat(40),
            notes: "특".repeat(80),
        }));

        await expect(validate(dto)).resolves.toHaveLength(0);
    });

    it.each([
        ["etcService", { etcService: ` ${"기".repeat(40)}` }],
        ["notes", { notes: ` ${"특".repeat(80)}` }],
    ])("rejects %s when a leading space exceeds its limit", async (property, fields) => {
        const dto = Object.assign(new UpsertSessionDto(), createDto(fields));
        const errors = await validate(dto);

        expect(errors.some((error) => error.property === property)).toBe(true);
    });
});

describe("ServiceRecordEntryService.saveHeader", () => {
    it("revalidates the case status after the owning lock and performs no writes when finalized", async () => {
        const aggregate = createRecord({ status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS });
        const transactionRecord = createRecord({ status: SERVICE_RECORD_CASE_STATUS.FINALIZING });
        const transaction = {
            $queryRaw: jest.fn().mockResolvedValue([{ id: CASE_ID }]),
            employee_schedule: {
                findUnique: jest.fn().mockResolvedValue(null),
            },
            service_record_case: {
                findUnique: jest.fn().mockResolvedValue(transactionRecord),
                update: jest.fn().mockResolvedValue(transactionRecord),
            },
            service_record_day: {
                count: jest.fn().mockResolvedValue(0),
            },
            service_record: {
                findFirst: jest.fn().mockResolvedValue(null),
                create: jest.fn().mockResolvedValue({ ...transactionRecord, scheduleId: context.scheduleId }),
            },
        };
        const prisma = {
            service_record_case: {
                findFirst: jest.fn().mockResolvedValue(aggregate),
            },
            service_record_day: {
                count: jest.fn().mockResolvedValue(0),
            },
            $transaction: jest.fn((callback: (tx: typeof transaction) => Promise<unknown>) =>
                callback(transaction)),
        };
        const lifecycle = {
            recompute: jest.fn().mockResolvedValue(transactionRecord),
        };
        const service = new ServiceRecordEntryService(
            prisma as unknown as PrismaService,
            { currentEmployeeForWrite: jest.fn().mockResolvedValue({ name: "제공자" }) } as unknown as ServiceRecordTokenService,
            lifecycle as unknown as ServiceRecordLifecycleService, createHolidayCalendarStub(),
        );

        await expect(service.saveHeader(context, {
            momName: "산모",
            momBirth: "900101",
            babyName: "아기",
            babyBirth: "260701",
            deliveryType: "자연분만",
            babyWeight: "3.2",
        })).rejects.toMatchObject({
            response: { code: "REQUEST_CONFLICT" },
        });

        expect(transaction.service_record_case.update).not.toHaveBeenCalled();
        expect(transaction.service_record.create).not.toHaveBeenCalled();
        expect(lifecycle.recompute).not.toHaveBeenCalled();
    });
});

describe("ServiceRecordEntryService transaction recompute calendar", () => {
    it("saves an ordinary draft without acquiring the message automation branch lock", async () => {
        const h = createHarness();
        const executeRaw = jest.fn();
        Object.assign(h.transactionClient, { $executeRaw: executeRaw });

        await expect(h.service.upsertSession(context, 1, createDto(), false)).resolves.toMatchObject({ locked: false });

        expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(executeRaw).not.toHaveBeenCalled();
    });

    it("restarts a completing save with the branch lock before the entry write set", async () => {
        const h = createHarness();
        const executeRaw = jest.fn().mockResolvedValue(1);
        Object.assign(h.transactionClient, { $executeRaw: executeRaw });
        const dispatchCompletionMessages = jest.fn();
        Object.assign(h.lifecycle, { dispatchCompletionMessages });
        h.lifecycle.recompute.mockImplementation(async (_id, _tx, _calendar, options) => {
            options.beforeClientCompletion?.();
            options.onClientLatched(100);
        });

        await expect(h.service.upsertSession(context, 1, createDto(), true)).resolves.toMatchObject({ locked: true });

        expect(h.prisma.$transaction).toHaveBeenCalledTimes(2);
        expect(h.prisma.$transaction).toHaveBeenLastCalledWith(expect.any(Function), { maxWait: 5000, timeout: 15000 });
        expect(executeRaw).toHaveBeenCalledTimes(1);
        expect(executeRaw).toHaveBeenCalledWith(expect.objectContaining({ sql: expect.stringContaining("pg_advisory_xact_lock") }));
        expect(executeRaw.mock.invocationCallOrder[0]).toBeLessThan(h.upsert.mock.invocationCallOrder[1]!);
        expect(dispatchCompletionMessages).toHaveBeenCalledTimes(1);
        expect(dispatchCompletionMessages).toHaveBeenCalledWith(BRANCH_ID, 100);
    });

    it.each(["saveHeader", "upsertSession"] as const)("%s passes the preloaded calendar for a null legacy count", async (method) => {
        const record = createRecord({
            clientId: 1,
            requiredSessionCount: null,
            currentRevisionId: null,
            assignments: [],
            days: [],
        });
        let transactionOpen = false;
        const readsWhileOpen: boolean[] = [];
        const calendar = createKrBusinessDayCalendar([], { version: "test", supportedYears: [2026] });
        const holidayCalendar = createHolidayCalendarStub();
        (holidayCalendar.forBranch as jest.Mock).mockImplementation(async () => {
            readsWhileOpen.push(transactionOpen);
            return calendar;
        });
        const harness = createHarness({ transactionRecord: record, holidayCalendar });
        harness.prisma.service_record_case.findFirst.mockResolvedValue(record);
        Object.assign(harness.prisma, {
            client: { findUnique: jest.fn().mockResolvedValue({ ...record, employeeSchedules: [] }) },
        });
        Object.assign(harness.prisma.service_record_case, { findUnique: jest.fn().mockResolvedValue(record) });
        Object.assign(harness.transactionClient.service_record_case, {
            update: jest.fn().mockResolvedValue(record),
        });
        Object.assign(harness.transactionClient.service_record_day, { count: jest.fn().mockResolvedValue(0) });
        Object.assign(harness.transactionClient, { service_record: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) } });
        Object.assign(harness.prisma, { service_record_day: { count: jest.fn().mockResolvedValue(0) } });
        harness.prisma.$transaction.mockImplementation(async (callback) => {
            transactionOpen = true;
            try {
                return await callback(harness.transactionClient);
            } finally {
                transactionOpen = false;
            }
        });
        const realLifecycle = new ServiceRecordLifecycleService(harness.prisma as unknown as PrismaService, holidayCalendar);
        harness.lifecycle.recompute.mockImplementation(async (id, tx, passedCalendar, options) => {
            if (!tx) return record;
            return realLifecycle.recompute(id, tx, passedCalendar, options);
        });

        if (method === "saveHeader") {
            await harness.service.saveHeader(context, {
                momName: "산모", momBirth: "900101", babyName: "아기", babyBirth: "260701",
                deliveryType: "자연분만", babyWeight: "3.2",
            });
        } else {
            await harness.service.upsertSession(context, 1, createDto(), false);
        }

        expect(readsWhileOpen).toEqual([false]);
        expect(harness.lifecycle.recompute).toHaveBeenCalledWith(CASE_ID, harness.transactionClient, calendar, expect.objectContaining({ preserveVersion: false, onClientLatched: expect.any(Function) }));
    });
});

describe("ServiceRecordEntryService branch calendar", () => {
    const plannedThroughJuly6 = [
        "2026-07-01",
        "2026-07-02",
        "2026-07-03",
        "2026-07-06",
        "2026-07-07",
    ].map((serviceDate, offset) => ({
        sessionIndex: offset + 1,
        serviceDate,
        originalDate: serviceDate,
        assignmentId: `assignment-${offset + 1}`,
        scheduleId: 10,
        employeeId: 20,
        provenanceVersion: "revision-1",
    }));

    function contextService(record: ReturnType<typeof createRecord>, holidayCalendar: HolidayCalendarService) {
        return new ServiceRecordEntryService(
            createContextPrisma(record) as unknown as PrismaService,
            {} as ServiceRecordTokenService,
            {} as ServiceRecordLifecycleService,
            holidayCalendar,
        );
    }

    it("getContext counts a legacy case's sessions against a fresh branch calendar", async () => {
        // No N is stored yet, so it derives from the period: 2026-07-01..07-06
        // holds 4 business days; a branch holiday on 07-06 leaves 3.
        const record = createRecord({
            requiredSessionCount: null,
            endDate: new Date("2026-07-06T00:00:00.000Z"),
            plannedSessions: null,
        });
        const builtin = contextService(record, createHolidayCalendarStub());
        const holidayCalendar = branchHolidayCalendar("2026-07-06");
        const branch = contextService(record, holidayCalendar);

        expect((await builtin.getContext(context)).totalSessions).toBe(4);
        expect((await branch.getContext(context)).totalSessions).toBe(3);
        expect(holidayCalendar.forBranch).toHaveBeenCalledWith(BRANCH_ID, { fresh: true });
    });

    // Legacy case 2026-09-07..2026-09-29 stores N = 15 (추석 closes 09-24 and 09-25).
    // A branch holiday added inside the period must not shrink the stored N.
    it("getContext keeps a stored legacy N after the branch adds a holiday inside the period", async () => {
        const record = createRecord({
            requiredSessionCount: 15,
            startDate: new Date("2026-09-07T00:00:00.000Z"),
            endDate: new Date("2026-09-29T00:00:00.000Z"),
            plannedSessions: null,
        });

        expect((await contextService(record, branchHolidayCalendar("2026-09-14")).getContext(context)).totalSessions)
            .toBe(15);
    });

    it("upsertSession still saves session 15 after the branch adds a holiday inside the period", async () => {
        const record = createRecord({
            requiredSessionCount: 15,
            startDate: new Date("2026-09-07T00:00:00.000Z"),
            endDate: new Date("2026-09-29T00:00:00.000Z"),
            plannedSessions: null,
        });
        const harness = createHarness({
            existing: null,
            transactionRecord: record,
            holidayCalendar: branchHolidayCalendar("2026-09-14"),
        });
        // All 14 earlier sessions are submitted; session 15 has no row yet.
        harness.transactionClient.service_record_day.findMany.mockResolvedValue(Array.from({ length: 14 }, (_, index) => createDay({
            caseSessionIndex: index + 1, sessionIndex: index + 1, serviceDate: new Date("2026-09-28T00:00:00.000Z"),
        })));
        harness.transactionClient.service_record_day.findUnique
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(createDay({ caseSessionIndex: 14, sessionIndex: 14, serviceDate: new Date("2026-09-28T00:00:00.000Z") }));

        await expect(harness.service.upsertSession(
            context,
            15,
            createDto({ serviceDate: "2026-09-29T00:00:00.000Z" }),
            false,
        )).resolves.toEqual(expect.objectContaining({ sessionIndex: 15 }));
        expect(harness.upsert).toHaveBeenCalled();
    });

    it("getContext remains available after a branch holiday is added", async () => {
        const record = createRecord({ plannedSessions: plannedThroughJuly6 });

        await expect(contextService(record, createHolidayCalendarStub()).getContext(context)).resolves.toBeDefined();
        const result = await contextService(record, branchHolidayCalendar("2026-07-06")).getContext(context);
        expect(result).not.toHaveProperty("plannedSessionDates");
    });

    it("upsertSession preserves the existing vector after a branch holiday is added", async () => {
        const record = createRecord({ plannedSessions: plannedThroughJuly6 });
        const harness = createHarness({
            existing: null,
            transactionRecord: record,
            holidayCalendar: branchHolidayCalendar("2026-07-06"),
        });

        await expect(harness.service.upsertSession(context, 1, createDto(), false))
            .resolves.toEqual(expect.objectContaining({ sessionIndex: 1 }));
        expect(harness.upsert).toHaveBeenCalled();
    });
});

describe("ServiceRecordEntryService client service days", () => {
    const saturdayOnly = { allowSaturdayService: true, allowSundayService: false, allowHolidayService: false };
    const weekdayOnly = { allowSaturdayService: false, allowSundayService: false, allowHolidayService: false };

    function contextServiceFor(record: ReturnType<typeof createRecord>, clientFlags: Record<string, unknown>) {
        const prisma = createContextPrisma(record);
        prisma.employee_schedule.findUnique.mockResolvedValue({
            client: { id: 100, name: "고객", ...clientFlags },
            primaryEmployee: { id: 20, name: "제공자" },
        });
        return new ServiceRecordEntryService(
            prisma as unknown as PrismaService,
            {} as ServiceRecordTokenService,
            {} as ServiceRecordLifecycleService,
            createHolidayCalendarStub(),
        );
    }

    // A legacy case with no stored N and no planned vector: 2026-12-14..2026-12-24
    // holds nine weekdays, ten when Saturday 12-19 is a service day.
    const legacyRecord = () => createRecord({
        requiredSessionCount: null,
        startDate: new Date("2026-12-14T00:00:00.000Z"),
        endDate: new Date("2026-12-24T00:00:00.000Z"),
        plannedSessions: null,
    });

    it("getContext derives a legacy N on a Saturday-enabled client's service days and reports serviceDays", async () => {
        const result = await contextServiceFor(legacyRecord(), saturdayOnly).getContext(context);

        expect(result.totalSessions).toBe(10);
        expect(result.serviceDays).toEqual({ saturday: true, sunday: false, holiday: false });
    });

    it("getContext derives the same legacy N on weekdays only for a default client", async () => {
        const result = await contextServiceFor(legacyRecord(), weekdayOnly).getContext(context);

        expect(result.totalSessions).toBe(9);
        expect(result.serviceDays).toEqual({ saturday: false, sunday: false, holiday: false });
    });

    it("getContext reports false for service-day flags the client row does not carry", async () => {
        const result = await contextServiceFor(legacyRecord(), { allowSundayService: null }).getContext(context);

        expect(result.totalSessions).toBe(9);
        expect(result.serviceDays).toEqual({ saturday: false, sunday: false, holiday: false });
    });

});

describe("caregiver access token re-check inside the write transaction", () => {
    const ownedSchedule = {
        id: 10,
        clientId: 100,
        branchId: BRANCH_ID,
        primaryEmployeeId: 20,
        secondaryEmployeeId: null,
        startDate: new Date("2026-07-01T00:00:00.000Z"),
        endDate: new Date("2026-07-31T00:00:00.000Z"),
        replaced: false,
        primaryEmployee: { name: "제공자" },
    };
    const headerDto = {
        momName: "산모",
        momBirth: "900101",
        babyName: "아기",
        babyBirth: "260701",
        deliveryType: "자연분만",
        babyWeight: "3.2",
    };
    const unusableTokens: Array<[string, Record<string, unknown> | null]> = [
        ["revoked", { revokedAt: new Date("2026-06-02T00:00:00.000Z") }],
        ["inactive (replaced)", { active: false }],
        ["expired", { expiresAt: new Date(Date.now() - 1000) }],
        ["locked", { lockedAt: new Date("2026-06-02T00:00:00.000Z") }],
        ["unverified", { verifiedAt: null }],
        ["over the failed-attempt limit", { failedAttempts: 5 }],
        ["reassigned to another schedule", { scheduleId: 11 }],
        ["reassigned to another employee", { employeeId: 21 }],
        ["deleted", null],
    ];

    function expectGuardRefusal(promise: Promise<unknown>) {
        return expect(promise).rejects.toMatchObject({
            status: 401,
            response: { code: "AUTH_REQUIRED" },
        });
    }

    function expectNoUpsertWrites(h: ReturnType<typeof createHarness>) {
        expect(h.upsert).not.toHaveBeenCalled();
        expect(h.updateMany).not.toHaveBeenCalled();
        expect(h.editLogCreate).not.toHaveBeenCalled();
        expect(h.lifecycle.recompute).not.toHaveBeenCalled();
        expect(h.scheduleUpdate).not.toHaveBeenCalled();
        expect(h.clientUpdate).not.toHaveBeenCalled();
    }

    describe("upsertSession", () => {
        it.each(unusableTokens)("refuses a submit with a %s token and writes nothing", async (_name, token) => {
            const h = createHarness({ schedule: ownedSchedule, token: token === null ? null : token });

            await expectGuardRefusal(h.service.upsertSession(context, 1, createDto(), true));
            expectNoUpsertWrites(h);
        });

        it("refuses a draft save with a revoked token and writes nothing", async () => {
            const h = createHarness({ schedule: ownedSchedule, token: { revokedAt: new Date() } });

            await expectGuardRefusal(h.service.upsertSession(context, 1, createDto(), false));
            expectNoUpsertWrites(h);
        });

        it("refuses an edit of a locked session with a revoked token and writes nothing", async () => {
            const h = createHarness({
                schedule: ownedSchedule,
                existing: createDay(),
                token: { revokedAt: new Date() },
            });

            await expectGuardRefusal(h.service.upsertSession(context, 1, createDto({ notes: "수정됨" }), true));
            expectNoUpsertWrites(h);
        });

        it("locks the token row FOR UPDATE after the write-set locks and before any write", async () => {
            const h = createHarness({ schedule: ownedSchedule });

            await h.service.upsertSession(context, 1, createDto(), true);

            const forUpdateTables = h.transactionClient.$queryRaw.mock.calls
                .map(([query]) => (query as { strings?: string[] }).strings?.join(" ").toLowerCase() ?? "")
                .filter((query) => query.includes("for update"))
                .map((query) => query.match(/from\s+"?([a-z_]+)"?/)?.[1] ?? "unknown");
            expect(forUpdateTables[forUpdateTables.length - 1]).toBe("service_record_token");
            expect(forUpdateTables.indexOf("service_record_token")).toBeGreaterThan(
                forUpdateTables.indexOf("service_record_day"),
            );
            expect(forUpdateTables.filter((table) => table === "service_record_token")).toHaveLength(1);

            const tokenLockIndex = h.transactionClient.$queryRaw.mock.calls.findIndex(([query]) =>
                ((query as { strings?: string[] }).strings?.join(" ").toLowerCase() ?? "").includes("service_record_token"));
            const tokenLockOrder = h.transactionClient.$queryRaw.mock.invocationCallOrder[tokenLockIndex] ?? 0;
            const tokenLockValues = (h.transactionClient.$queryRaw.mock.calls[tokenLockIndex][0] as { values?: unknown[] }).values;
            expect(tokenLockValues).toEqual([context.tokenId]);
            expect(h.transactionClient.service_record_token.findUnique.mock.invocationCallOrder[0] ?? 0)
                .toBeGreaterThan(tokenLockOrder);
            expect(h.upsert.mock.invocationCallOrder[0] ?? 0).toBeGreaterThan(tokenLockOrder);
        });

        it("still accepts a submit with a valid token", async () => {
            const h = createHarness({ schedule: ownedSchedule });

            await expect(h.service.upsertSession(context, 1, createDto(), true)).resolves.toEqual(
                expect.objectContaining({ sessionIndex: 1, locked: true }),
            );
            expect(h.transactionClient.service_record_token.findUnique).toHaveBeenCalledWith({
                where: { id: context.tokenId },
            });
        });
    });

    describe("saveHeader", () => {
        function createHeaderHarness(token: Record<string, unknown> | null) {
            const aggregate = createRecord();
            const lockOrder: string[] = [];
            const transaction = {
                $queryRaw: jest.fn(async (query: { strings?: string[] }) => {
                    const sql = query.strings?.join(" ").toLowerCase() ?? "";
                    lockOrder.push(sql.match(/from\s+"?([a-z_]+)"?/)?.[1] ?? "unknown");
                    return [{ id: CASE_ID }];
                }),
                service_record_token: {
                    findUnique: jest.fn().mockResolvedValue(token === null ? null : createToken(token)),
                },
                employee_schedule: {
                    findUnique: jest.fn().mockResolvedValue(null),
                },
                service_record_case: {
                    findUnique: jest.fn().mockResolvedValue(aggregate),
                    update: jest.fn().mockResolvedValue(aggregate),
                },
                service_record_day: {
                    count: jest.fn().mockResolvedValue(0),
                },
                service_record: {
                    findFirst: jest.fn().mockResolvedValue(null),
                    create: jest.fn().mockResolvedValue({ ...aggregate, scheduleId: context.scheduleId }),
                },
            };
            const prisma = {
                service_record_case: { findFirst: jest.fn().mockResolvedValue(aggregate) },
                service_record_day: { count: jest.fn().mockResolvedValue(0) },
                $transaction: jest.fn((callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction)),
            };
            const lifecycle = { recompute: jest.fn().mockResolvedValue(aggregate) };
            const service = new ServiceRecordEntryService(
                prisma as unknown as PrismaService,
                { currentEmployeeForWrite } as unknown as ServiceRecordTokenService,
                lifecycle as unknown as ServiceRecordLifecycleService,
                createHolidayCalendarStub(),
            );
            return { service, transaction, lifecycle, lockOrder };
        }

        it.each(unusableTokens)("refuses a header save with a %s token and writes nothing", async (_name, token) => {
            const h = createHeaderHarness(token);

            await expectGuardRefusal(h.service.saveHeader(context, headerDto));
            expect(h.transaction.service_record_case.update).not.toHaveBeenCalled();
            expect(h.transaction.service_record.create).not.toHaveBeenCalled();
            expect(h.lifecycle.recompute).not.toHaveBeenCalled();
        });

        it("locks the token after the case lock and still saves with a valid token", async () => {
            const h = createHeaderHarness({});

            await h.service.saveHeader(context, headerDto);

            expect(h.lockOrder).toEqual(["service_record_case", "service_record_token"]);
            expect(h.transaction.service_record.create).toHaveBeenCalled();
        });
    });

    describe("finalize", () => {
        function createFinalizeHarness(token: Record<string, unknown> | null, serviceStatus = "in_progress") {
            const aggregate = createRecord({ clientId: 100 });
            const transaction = {
                $queryRaw: jest.fn().mockResolvedValue([{ id: context.tokenId }]),
                client: { findFirst: jest.fn().mockResolvedValue({ serviceStatus }) },
                service_record_token: {
                    findUnique: jest.fn().mockResolvedValue(token === null ? null : createToken(token)),
                },
            };
            const prisma = {
                service_record_case: { findFirst: jest.fn().mockResolvedValue(aggregate) },
                eformsign_doc: { findMany: jest.fn().mockResolvedValue([]) },
                $transaction: jest.fn((callback: (tx: typeof transaction) => Promise<unknown>) => callback(transaction)),
            };
            const lifecycle = { recompute: jest.fn().mockResolvedValue(aggregate) };
            const service = new ServiceRecordEntryService(
                prisma as unknown as PrismaService,
                { currentEmployeeForWrite } as unknown as ServiceRecordTokenService,
                lifecycle as unknown as ServiceRecordLifecycleService,
                createHolidayCalendarStub(),
            );
            return { service, transaction, lifecycle };
        }

        it.each(unusableTokens)("refuses finalize with a %s token before recompute", async (_name, token) => {
            const h = createFinalizeHarness(token);

            await expectGuardRefusal(h.service.finalize(context));
            expect(h.lifecycle.recompute).not.toHaveBeenCalled();
        });

        it("locks the token row and still finalizes with a valid token", async () => {
            const h = createFinalizeHarness({});

            await expect(h.service.finalize(context)).resolves.toEqual(
                expect.objectContaining({ status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS, chunkCount: 0 }),
            );
            const lockQueries = h.transaction.$queryRaw.mock.calls.map(([sql]) => (sql as Prisma.Sql).strings.join(""));
            expect(lockQueries.at(-1)).toContain('FROM "service_record_token"');
            expect(h.transaction.client.findFirst).toHaveBeenCalledWith({
                where: { id: 100, branchId: BRANCH_ID }, select: { serviceStatus: true },
            });
            expect(h.lifecycle.recompute).toHaveBeenCalledWith(CASE_ID, h.transaction, expect.anything(),
                expect.objectContaining({ beforeClientCompletion: expect.any(Function) }));
        });

        it("refuses a terminated client under the lock before recompute, even without a marker", async () => {
            const h = createFinalizeHarness({}, "terminated");

            await expect(h.service.finalize(context)).rejects.toMatchObject({
                status: 409, response: { code: "REQUEST_CONFLICT", reason: "client_terminated" },
            });
            expect(h.transaction.$queryRaw.mock.invocationCallOrder[0])
                .toBeLessThan(h.transaction.client.findFirst.mock.invocationCallOrder[0]!);
            expect(h.lifecycle.recompute).not.toHaveBeenCalled();
        });
    });
});

describe("ServiceRecordEntryService termination window", () => {
    const clientId = 100;
    const terminatedAt = "2026-12-10T06:00:00.000Z";
    const closesAt = "2026-12-10T15:00:00.000Z";
    const client = { id: clientId, name: "고객", fetalConfirmation: "UNCONFIRMED", serviceStatus: "terminated" };
    const schedule = {
        id: context.scheduleId, branchId: BRANCH_ID, clientId, primaryEmployeeId: context.employeeId,
        secondaryEmployeeId: null, replaced: false, terminatedAt: new Date(terminatedAt),
        primaryEmployee: { name: "제공자" }, client,
    };

    function mockTermination(findFirst: jest.Mock, press = terminatedAt) {
        const request = {
            id: "press-1", actorUserId: null, createdAt: new Date(press),
            beforePayload: { snapshot: { client: {
                startDate: null, endDate: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
                originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
            }, schedules: [] }, cases: [] },
            afterPayload: { terminatedAt: press, closesAt, stampedScheduleIds: [schedule.id],
                window: { scheduleId: schedule.id, employeeIds: [context.employeeId] } },
        };
        findFirst.mockImplementation(async ({ where }) =>
            where.action === CLIENT_TERMINATION_REQUESTED_ACTION ? request : null);
        return request;
    }

    function harness({
        serviceStatus = "terminated",
        existing = null,
        employee = { name: "제공자" },
        press = terminatedAt,
    }: {
        serviceStatus?: string;
        existing?: ReturnType<typeof createDay> | null;
        employee?: { name: string } | null;
        press?: string;
    } = {}) {
        const currentEmployeeForWrite = jest.fn().mockResolvedValue(employee);
        const h = createHarness({
            schedule: { ...schedule, terminatedAt: new Date(press), client: { ...client, serviceStatus } },
            transactionRecord: createRecord({ startDate: new Date("2026-12-01"), endDate: new Date("2026-12-15") }),
            existing, currentEmployeeForWrite,
        });
        mockTermination(h.transactionClient.admin_audit_event.findFirst, press);
        return { ...h, currentEmployeeForWrite };
    }

    beforeEach(() => jest.useFakeTimers().setSystemTime(new Date("2026-12-10T14:00:00.000Z")));
    afterEach(() => jest.useRealTimers());

    it("accepts a submit dated the termination day", async () => {
        const h = harness();
        await expect(h.service.upsertSession(context, 1, createDto({ serviceDate: "2026-12-10" }), true))
            .resolves.toMatchObject({ serviceDate: new Date("2026-12-10"), locked: true });
    });

    it("uses the KST termination day when the press falls on the previous UTC date", async () => {
        const press = "2026-12-09T23:00:00.000Z";
        const accepted = harness({ press });
        await expect(accepted.service.upsertSession(context, 1, createDto({ serviceDate: "2026-12-10" }), true))
            .resolves.toMatchObject({ serviceDate: new Date("2026-12-10"), employeeId: context.employeeId, locked: true });
        expect(accepted.currentEmployeeForWrite).toHaveBeenCalledWith(accepted.transactionClient, context, CASE_ID);
        expect(accepted.upsert).toHaveBeenCalledTimes(1);

        const refused = harness({ press });
        await expect(refused.service.upsertSession(context, 1, createDto({ serviceDate: "2026-12-11" }), true))
            .rejects.toMatchObject({ status: 400, response: { code: "VALIDATION_FAILED", serviceDateReason: "OUT_OF_RANGE" } });
        expect(refused.upsert).not.toHaveBeenCalled();
        expect(refused.editLogCreate).not.toHaveBeenCalled();
        expect(refused.updateMany).not.toHaveBeenCalled();
        expect(refused.transactionClient.service_record_case.update).not.toHaveBeenCalled();
        expect(refused.lifecycle.recompute).not.toHaveBeenCalled();
    });

    it.each([
        ["first submit", true, null],
        ["first save", false, null],
        ["unchanged-date edit of a submitted session", true, createDay({ serviceDate: new Date("2026-12-11") })],
        ["unchanged-date save of a draft", false, createDay({ serviceDate: new Date("2026-12-11"), locked: false })],
    ] as const)("refuses a %s dated after the termination day", async (_label, lock, existing) => {
        const h = harness({ existing });
        await expect(h.service.upsertSession(context, 1, createDto({ serviceDate: "2026-12-11", notes: "수정" }), lock))
            .rejects.toMatchObject({ status: 400, response: { code: "VALIDATION_FAILED", serviceDateReason: "OUT_OF_RANGE" } });
        expect(h.upsert).not.toHaveBeenCalled();
        expect(h.editLogCreate).not.toHaveBeenCalled();
        expect(h.updateMany).not.toHaveBeenCalled();
        expect(h.lifecycle.recompute).not.toHaveBeenCalled();
    });

    it("leaves the date rule unchanged for an active client", async () => {
        const h = harness({ serviceStatus: "in_progress" });
        await expect(h.service.upsertSession(context, 1, createDto({ serviceDate: "2026-12-11" }), true))
            .resolves.toMatchObject({ serviceDate: new Date("2026-12-11"), locked: true });
        expect(h.transactionClient.admin_audit_event.findFirst).not.toHaveBeenCalled();
    });

    it("maps a failed locked provider check to AUTH_REQUIRED without writing", async () => {
        const h = harness({ employee: null });
        await expect(h.service.upsertSession(context, 1, createDto({ serviceDate: "2026-12-10" }), true))
            .rejects.toMatchObject({ status: 401, response: { code: "AUTH_REQUIRED" } });
        expect(h.currentEmployeeForWrite).toHaveBeenCalledWith(h.transactionClient, context, CASE_ID);
        expect(h.upsert).not.toHaveBeenCalled();
        expect(h.updateMany).not.toHaveBeenCalled();
        expect(h.editLogCreate).not.toHaveBeenCalled();
        expect(h.lifecycle.recompute).not.toHaveBeenCalled();
    });

    it("reports the KST day and closing instant only while the window is open", async () => {
        const prisma = createContextPrisma(createRecord());
        prisma.employee_schedule.findUnique.mockResolvedValue(schedule);
        mockTermination(prisma.admin_audit_event.findFirst, "2026-12-09T18:00:00.000Z");
        const service = new ServiceRecordEntryService(prisma as never, {} as never, {} as never, createHolidayCalendarStub());

        await expect(service.getContext(context)).resolves.toMatchObject({ termination: { day: "2026-12-10", closesAt } });
        jest.setSystemTime(new Date(closesAt));
        expect(await service.getContext(context)).not.toHaveProperty("termination");
        prisma.admin_audit_event.findFirst.mockResolvedValue(null);
        jest.setSystemTime(new Date(terminatedAt));
        expect(await service.getContext(context)).not.toHaveProperty("termination");
    });

    it("allows two submits during the same window with the real post-commit fit doing no writes", async () => {
        const caseId = "33333333-3333-4333-8333-333333333333";
        const record = createRecord({ id: caseId, clientId, babyId: null,
            startDate: new Date("2026-12-01"), endDate: new Date("2026-12-08") });
        const writeContext = { ...context, serviceRecordCaseId: caseId };
        const currentEmployeeForWrite = jest.fn().mockResolvedValue({ name: "제공자" });
        const h = createHarness({ schedule, transactionRecord: record, currentEmployeeForWrite });
        h.prisma.service_record_case.findFirst.mockResolvedValue(record);
        const marker = mockTermination(h.transactionClient.admin_audit_event.findFirst);
        const submitted: ReturnType<typeof createDay>[] = [];
        const upsertDay = h.upsert.getMockImplementation()!;
        h.upsert.mockImplementation(async (args) => {
            const day = await upsertDay(args);
            submitted.push(day);
            return day;
        });
        h.transactionClient.service_record_day.findMany.mockResolvedValue(submitted);

        const fitTx = {
            ...h.transactionClient,
            client: { ...h.transactionClient.client, findFirst: jest.fn().mockResolvedValue(client), updateMany: jest.fn() },
            client_baby: { findMany: jest.fn().mockResolvedValue([]) },
            service_record_case: { ...h.transactionClient.service_record_case,
                findFirst: jest.fn().mockResolvedValue(record), findMany: jest.fn().mockResolvedValue([record]) },
            employee_schedule: { ...h.transactionClient.employee_schedule,
                findMany: jest.fn().mockResolvedValue([schedule]), updateMany: jest.fn() },
        };
        h.prisma.$transaction.mockImplementation((work) => work(fitTx));
        const fence = { appendScheduleWriteFence: jest.fn() };
        const fit = new ServiceRecordPeriodMismatchService(h.lifecycle as never,
            { loadSourceInTransaction: jest.fn().mockResolvedValue(null) }, fence as never);
        const fitSpy = jest.spyOn(fit, "fitInTransaction");
        const messages = { syncEmployeeAssignmentRulesForSchedule: jest.fn(), syncClientRulesForClient: jest.fn() };
        const service = new ServiceRecordEntryService(h.prisma as never, h.tokenService as never,
            h.lifecycle as never, createHolidayCalendarStub(), fit, messages as never);

        for (const [index, date] of [[1, "2026-12-09"], [2, "2026-12-10"]] as const) {
            await expect(service.upsertSession(writeContext, index, createDto({ serviceDate: date }), true))
                .resolves.toMatchObject({ sessionIndex: index, serviceDate: new Date(date), locked: true });
            await expect(fitSpy.mock.results[index - 1]?.value).resolves.toMatchObject({ changed: false, endDate: "2026-12-08" });
        }
        expect(currentEmployeeForWrite).toHaveBeenCalledTimes(4);
        expect(fitSpy).toHaveBeenCalledTimes(2);
        expect(fence.appendScheduleWriteFence).not.toHaveBeenCalled();
        expect(fitTx.client.updateMany).not.toHaveBeenCalled();
        expect(fitTx.employee_schedule.updateMany).not.toHaveBeenCalled();
        expect(fitTx.service_record_case.update).not.toHaveBeenCalled();
        expect(messages.syncEmployeeAssignmentRulesForSchedule).not.toHaveBeenCalled();
        expect(messages.syncClientRulesForClient).not.toHaveBeenCalled();
        expect(client.serviceStatus).toBe("terminated");
        expect(schedule.terminatedAt).toEqual(new Date(terminatedAt));
        expect(marker.afterPayload).toMatchObject({ terminatedAt, closesAt, window: { scheduleId: schedule.id } });
    });
});

describe("ServiceRecordEntryService.linkStatus", () => {
    function createLinkStatusService(resolved: object | null, exists: boolean) {
        const tokenService = {
            resolveLink: jest.fn().mockResolvedValue(resolved),
            linkTokenExists: jest.fn().mockResolvedValue(exists),
        };
        const service = new ServiceRecordEntryService(
            {} as PrismaService,
            tokenService as unknown as ServiceRecordTokenService,
            {} as ServiceRecordLifecycleService,
            createHolidayCalendarStub(),
        );
        return { service, tokenService };
    }

    it("reports a usable link as valid without an existence lookup", async () => {
        const { service, tokenService } = createLinkStatusService(createToken(), true);

        await expect(service.linkStatus("efl_token")).resolves.toEqual({ valid: true });
        expect(tokenService.linkTokenExists).not.toHaveBeenCalled();
    });

    it("reports not_found when no token row exists for the link", async () => {
        const { service, tokenService } = createLinkStatusService(null, false);

        await expect(service.linkStatus("efl_missing")).resolves.toEqual({ valid: false, reason: "not_found" });
        expect(tokenService.linkTokenExists).toHaveBeenCalledWith("efl_missing");
    });

    it("reports unavailable when the row exists but resolveLink rejects it", async () => {
        const { service } = createLinkStatusService(null, true);

        await expect(service.linkStatus("efl_expired")).resolves.toEqual({ valid: false, reason: "unavailable" });
    });
});

function caregiverVector(dates = ["2026-07-01", "2026-07-02", "2026-07-03", "2026-07-06", "2026-07-07"]) {
    return dates.map((serviceDate, index) => ({
        sessionIndex: index + 1, serviceDate, originalDate: serviceDate,
        assignmentId: `assignment-${index}`, scheduleId: 10, employeeId: 20, provenanceVersion: "revision-1",
        extra: "preserved",
    }));
}
const forwardDetail = "뒷 회차보다 늦게 바꿀 수 없어요. 뒷 회차를 먼저 변경해 주세요.";
const gapDetail = "사이에 아직 안 쓴 회차가 있어요. 그 회차의 날짜를 남겨 주세요.";
const backwardDetail = "앞 회차보다 이르게 바꿀 수 없어요. 앞 회차를 먼저 변경해 주세요.";
function expectDateFailure(promise: Promise<unknown>, detail: string, serviceDateReason: string) {
    return expect(promise).rejects.toMatchObject({
        status: 400,
        response: {
            code: "VALIDATION_FAILED",
            errors: [{ pointer: "/serviceDate", code: "INVALID_VALUE", detail, location: "body" }],
            serviceDateReason,
        },
    });
}

describe("caregiver-selected service dates", () => {
    const gapRecord = () => createRecord({
        startDate: new Date("2026-11-02"), endDate: new Date("2026-11-06"), requiredSessionCount: 5,
        plannedSessions: caregiverVector(["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"]),
    });
    const gapDays = () => [
        createDay({ serviceDate: new Date("2026-11-02") }),
        createDay({ caseSessionIndex: 4, sessionIndex: 4, serviceDate: new Date("2026-11-05") }),
    ];

    it.each([false, true])("refuses a date leaving no room for session 2 without writes (submit=%s)", async (lock) => {
        const h = createHarness({ days: gapDays(), transactionRecord: gapRecord() });
        await expectDateFailure(h.service.upsertSession(context, 3, createDto({ serviceDate: "2026-11-03" }), lock), gapDetail, "NO_ROOM_FOR_GAP");
        expect(h.upsert).not.toHaveBeenCalled();
        expect(h.transactionClient.service_record_case.update).not.toHaveBeenCalled();
        expect(h.lifecycle.recompute).not.toHaveBeenCalled();
    });

    it.each([false, true])("accepts a date leaving room for session 2 (submit=%s)", async (lock) => {
        const h = createHarness({ days: gapDays(), transactionRecord: gapRecord() });
        await expect(h.service.upsertSession(context, 3, createDto({ serviceDate: "2026-11-04" }), lock)).resolves.toBeDefined();
        expect(h.upsert).toHaveBeenCalledTimes(1);
    });

    describe("moving a locked session before a non-service Saturday", () => {
        const schedule = {
            id: 10, clientId: 100, branchId: BRANCH_ID, primaryEmployeeId: 20,
            primaryEmployee: { name: "제공자" },
            client: { allowSaturdayService: false, allowSundayService: false, allowHolidayService: false },
        };

        function setup(withDraft: boolean) {
            const existing = createDay({ id: "day-2", caseSessionIndex: 2, sessionIndex: 2, serviceDate: new Date("2026-07-02") });
            const draft = createDay({ id: "day-3", caseSessionIndex: 3, sessionIndex: 3, serviceDate: new Date("2026-07-04"),
                locked: false, submittedAt: null, clientSignature: null, clientSignedAt: null });
            const next = createDay({ id: "day-4", caseSessionIndex: 4, sessionIndex: 4, serviceDate: new Date("2026-07-06") });
            const days = [createDay(), existing, ...(withDraft ? [draft] : []), next];
            const h = createHarness({ existing, days, schedule, transactionRecord: createRecord({
                plannedSessions: caregiverVector(["2026-07-01", "2026-07-02", "2026-07-04", "2026-07-06", "2026-07-07"]),
            }) });
            return { h, draft, next };
        }

        it("counts the saved on-plan draft that stays before the next written session", async () => {
            const { h, draft, next } = setup(true);

            await expect(h.service.upsertSession(context, 2, createDto({ serviceDate: "2026-07-03" }), true))
                .resolves.toMatchObject({ caseSessionIndex: 2, locked: true, serviceDate: new Date("2026-07-03") });

            expect(h.transactionClient.service_record_case.update.mock.calls[0]![0].data.plannedSessions.slice(1, 4)
                .map(({ serviceDate }: { serviceDate: string }) => serviceDate))
                .toEqual(["2026-07-03", "2026-07-04", "2026-07-06"]);
            expect(h.updateMany).not.toHaveBeenCalled();
            expect(h.upsert).toHaveBeenCalledTimes(1);
            expect(draft.serviceDate).toEqual(new Date("2026-07-04"));
            expect(next.serviceDate).toEqual(new Date("2026-07-06"));
        });

        it("returns NO_ROOM_FOR_GAP when the intervening session has no saved row", async () => {
            const { h } = setup(false);

            await expectDateFailure(h.service.upsertSession(context, 2, createDto({ serviceDate: "2026-07-03" }), true),
                gapDetail, "NO_ROOM_FOR_GAP");

            expect(h.upsert).not.toHaveBeenCalled();
            expect(h.updateMany).not.toHaveBeenCalled();
            expect(h.transactionClient.service_record_case.update).not.toHaveBeenCalled();
        });

        it("counts the moved on-plan draft at its aligned date in the gap check", async () => {
            const existing = createDay({ id: "day-2", caseSessionIndex: 2, sessionIndex: 2, serviceDate: new Date("2026-07-02") });
            const draft = createDay({ id: "day-4", caseSessionIndex: 4, sessionIndex: 4, serviceDate: new Date("2026-07-06"),
                locked: false, submittedAt: null, clientSignature: null, clientSignedAt: null });
            const next = createDay({ id: "day-5", caseSessionIndex: 5, sessionIndex: 5, serviceDate: new Date("2026-07-10") });
            const h = createHarness({ existing, days: [createDay(), existing, draft, next], schedule, transactionRecord: createRecord({
                plannedSessions: caregiverVector(["2026-07-01", "2026-07-02", "2026-07-03", "2026-07-06", "2026-07-10"]),
            }) });
            h.updateMany.mockResolvedValue({ count: 1 });

            const saved = await h.service.upsertSession(context, 2, createDto({ serviceDate: "2026-07-06" }), true);

            expect(saved).toMatchObject({ caseSessionIndex: 2, locked: true, serviceDate: new Date("2026-07-06") });
            const write = h.transactionClient.service_record_case.update.mock.calls[0]![0];
            expect(write.data.plannedSessions.map(({ serviceDate }: { serviceDate: string }) => serviceDate))
                .toEqual(["2026-07-01", "2026-07-06", "2026-07-07", "2026-07-08", "2026-07-10"]);
            expect(h.updateMany).toHaveBeenCalledWith({
                where: { id: draft.id, branchId: BRANCH_ID, serviceRecordCaseId: CASE_ID, locked: false, submittedAt: null,
                    serviceDate: new Date("2026-07-06") },
                data: { serviceDate: new Date("2026-07-08") },
            });
        });
    });

    it("keeps an unchanged locked date editable even when an empty session has no room", async () => {
        const existing = createDay({ caseSessionIndex: 3, sessionIndex: 3, serviceDate: new Date("2026-11-03") });
        const h = createHarness({ existing, days: [gapDays()[0]!], transactionRecord: gapRecord() });
        await expect(h.service.upsertSession(context, 3, createDto({ serviceDate: "2026-11-03", notes: "내용만 수정" }), true)).resolves.toBeDefined();
        expect(h.upsert).toHaveBeenCalledTimes(1);
        expect(h.transactionClient.service_record_case.update).not.toHaveBeenCalled();
    });

    it.each([false, true])("enforces inclusive calendar-day window edges (submit=%s)", async (lock) => {
        for (const [date, accepted] of [["2026-06-23", false], ["2026-06-24", true], ["2026-08-07", true], ["2026-08-08", false]] as const) {
            const h = createHarness();
            const action = h.service.upsertSession(context, 1, createDto({ serviceDate: date }), lock);
            if (accepted) await expect(action).resolves.toBeDefined();
            else {
                await expectDateFailure(action, "고를 수 있는 기간이 아니에요.", "OUT_OF_RANGE");
                expect(h.upsert).not.toHaveBeenCalled();
            }
            expect(h.scheduleUpdate).not.toHaveBeenCalled();
            expect(h.clientUpdate).not.toHaveBeenCalled();
            expect(h.lifecycle.ensureForClient).not.toHaveBeenCalled();
            expect(h.tokenService.extendExpiryForCase).not.toHaveBeenCalled();
            expect(h.reviewItemFindFirst).not.toHaveBeenCalled();
        }
    });

    it.each(["startDate", "endDate"] as const)("treats null %s as unbounded", async (side) => {
        const holidayCalendar = createHolidayCalendarStub();
        const h = createHarness({ transactionRecord: createRecord({ [side]: null }), holidayCalendar });
        await expect(h.service.upsertSession(context, 1, createDto({
            serviceDate: side === "startDate" ? "2026-06-01" : "2026-09-01",
        }), false)).resolves.toBeDefined();
        expect(holidayCalendar.forBranch).toHaveBeenCalledWith(BRANCH_ID, { fresh: true });
    });

    it.each([
        ["2026-07-04", false, false], ["2026-07-04", true, true],
        ["2026-07-05", false, false], ["2026-07-05", true, true],
    ])("checks weekend service flags for %s (allowed=%s)", async (date, allowed, accepted) => {
        const h = createHarness({ schedule: {
            id: 10, clientId: 100, branchId: BRANCH_ID, primaryEmployeeId: 20,
            primaryEmployee: { name: "제공자" },
            client: { allowSaturdayService: allowed, allowSundayService: allowed, allowHolidayService: false },
        } });
        const action = h.service.upsertSession(context, 1, createDto({ serviceDate: date as string }), false);
        if (accepted) await expect(action).resolves.toBeDefined();
        else await expectDateFailure(action, "서비스를 하지 않는 날이에요.", "NOT_SERVICE_DAY");
    });

    it("refuses a holiday when holiday service is off", async () => {
        const holidayCalendar = branchHolidayCalendar("2026-07-02");
        const h = createHarness({ holidayCalendar });
        await expectDateFailure(h.service.upsertSession(context, 1, createDto({ serviceDate: "2026-07-02" }), false), "서비스를 하지 않는 날이에요.", "NOT_SERVICE_DAY");
        expect(holidayCalendar.forBranch).toHaveBeenCalledWith(BRANCH_ID, { fresh: true });
        expect(h.upsert).not.toHaveBeenCalled();
    });

    it("returns 400 for a year without holiday data", async () => {
        const h = createHarness({ transactionRecord: createRecord({ startDate: null, endDate: null }) });
        await expectDateFailure(h.service.upsertSession(context, 1, createDto({ serviceDate: "2099-07-01" }), false), "서비스를 하지 않는 날이에요.", "NOT_SERVICE_DAY");
        expect(h.upsert).not.toHaveBeenCalled();
    });

    it.each([
        ["2026-07-01", backwardDetail, "BEFORE_PREVIOUS"], ["2026-06-30", backwardDetail, "BEFORE_PREVIOUS"],
        ["2026-07-06", forwardDetail, "AFTER_NEXT"], ["2026-07-07", forwardDetail, "AFTER_NEXT"],
    ])("refuses out-of-order date %s with the exact field error", async (date, detail, serviceDateReason) => {
        const h = createHarness({ days: [
            createDay(), createDay({ caseSessionIndex: 3, serviceDate: new Date("2026-07-06") , locked: false }),
        ] });
        await expectDateFailure(h.service.upsertSession(context, 2, createDto({ serviceDate: date }), false), detail, serviceDateReason);
        expect(h.upsert).not.toHaveBeenCalled();
    });

    it("keeps an unchanged-date content edit working after calendar and period changes", async () => {
        const existing = createDay({ serviceDate: new Date("2026-07-04") });
        const h = createHarness({ existing, transactionRecord: createRecord({
            startDate: new Date("2026-08-01"), endDate: new Date("2026-08-31"), plannedSessions: caregiverVector(),
        }), holidayCalendar: branchHolidayCalendar("2026-07-04") });
        await h.service.upsertSession(context, 1, createDto({ serviceDate: "2026-07-04", notes: "수정" }), true);
        expect(h.upsert).toHaveBeenCalledTimes(1);
        expect(h.transactionClient.service_record_day.findMany).not.toHaveBeenCalled();
        expect(h.transactionClient.service_record_case.update).not.toHaveBeenCalled();
    });

    it("changes a locked session's date, preserves its author, logs the date and pushes unwritten slots", async () => {
        const plannedSessions = caregiverVector();
        const existing = createDay({ employeeId: 99, employeeNameSnapshot: "최초 제공자" });
        const h = createHarness({ existing, transactionRecord: createRecord({ plannedSessions }) });
        await h.service.upsertSession(context, 1, createDto({ serviceDate: "2026-07-03" }), true);
        expect(h.upsert.mock.calls[0][0].update).toMatchObject({ serviceDate: new Date("2026-07-03"), employeeId: 99, employeeNameSnapshot: "최초 제공자" });
        expect(h.editLogCreate.mock.calls[0][0].data).toMatchObject({
            before: { serviceDate: "2026-07-01" }, after: { serviceDate: "2026-07-03" },
        });
        const write = h.transactionClient.service_record_case.update.mock.calls[0]![0];
        expect(write).toMatchObject({ where: { id: CASE_ID, branchId: BRANCH_ID }, data: { version: { increment: 1 } } });
        expect(write.data.plannedSessions.map((e: { serviceDate: string }) => e.serviceDate)).toEqual(["2026-07-03", "2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09"]);
        expect(write.data.plannedSessions[0]).toMatchObject({ originalDate: "2026-07-01", extra: "preserved" });
        expect(h.transactionClient.service_record_case.update.mock.invocationCallOrder[0]).toBeLessThan(h.lifecycle.recompute.mock.invocationCallOrder[0]!);
    });

    it("edits locked session 3 after session 2 was deleted and pulls earlier unwritten entries back", async () => {
        const existing = createDay({ caseSessionIndex: 3, sessionIndex: 3, serviceDate: new Date("2026-07-03") });
        const h = createHarness({ existing, transactionRecord: createRecord({ plannedSessions: caregiverVector() }) });
        h.transactionClient.service_record_day.findUnique.mockImplementation(({ where }) =>
            Promise.resolve(where.serviceRecordCaseId_caseSessionIndex.caseSessionIndex === 3 ? existing : null));
        await h.service.upsertSession(context, 3, createDto({ serviceDate: "2026-07-01" }), true);
        expect(h.transactionClient.service_record_case.update.mock.calls[0]![0].data.plannedSessions.map((e: { serviceDate: string }) => e.serviceDate)).toEqual(["2026-06-29", "2026-06-30", "2026-07-01", "2026-07-02", "2026-07-03"]);
        expect(h.upsert).toHaveBeenCalledTimes(1);
        expect(h.editLogCreate).toHaveBeenCalledTimes(1);
    });

    it.each([
        { state: "on-plan draft", draftDate: "2026-07-07", plannedTail: ["2026-07-07", "2026-07-08", "2026-07-10"], submittedAt: null,
            expectedTail: ["2026-07-06", "2026-07-07", "2026-07-09"], movedDraftDate: "2026-07-06" },
        { state: "off-plan draft that the shift would cross", draftDate: "2026-07-08", plannedTail: ["2026-07-07", "2026-07-08", "2026-07-10"], submittedAt: null,
            expectedTail: ["2026-07-07", "2026-07-08", "2026-07-10"], movedDraftDate: null },
        { state: "off-plan draft that leaves room for the shift", draftDate: "2026-07-08", plannedTail: ["2026-07-07", "2026-07-10", "2026-07-13"], submittedAt: null,
            expectedTail: ["2026-07-06", "2026-07-09", "2026-07-10"], movedDraftDate: null },
        { state: "submitted but unlocked session", draftDate: "2026-07-07", plannedTail: ["2026-07-07", "2026-07-08", "2026-07-10"], submittedAt: new Date("2026-07-07"),
            expectedTail: ["2026-07-07", "2026-07-08", "2026-07-10"], movedDraftDate: null },
    ])("moves locked session 2 earlier with a $state in session 3", async ({ draftDate, plannedTail, submittedAt, expectedTail, movedDraftDate }) => {
        const existing = createDay({ id: "day-2", caseSessionIndex: 2, sessionIndex: 2, serviceDate: new Date("2026-07-03") });
        const draft = createDay({ id: "day-3", caseSessionIndex: 3, sessionIndex: 3, serviceDate: new Date(draftDate), locked: false, submittedAt });
        const h = createHarness({ existing, days: [createDay(), existing, draft], transactionRecord: createRecord({
            plannedSessions: caregiverVector(["2026-07-01", "2026-07-03", ...plannedTail]),
        }) });
        h.updateMany.mockImplementation(async ({ data }) => {
            Object.assign(draft, data);
            return { count: 1 };
        });

        await expect(h.service.upsertSession(context, 2, createDto({ serviceDate: "2026-07-02" }), true))
            .resolves.toMatchObject({ locked: true, serviceDate: new Date("2026-07-02") });

        const vectorWrite = h.transactionClient.service_record_case.update;
        expect(vectorWrite.mock.calls[0]![0].data.plannedSessions.slice(2).map((e: { serviceDate: string }) => e.serviceDate))
            .toEqual(expectedTail);
        expect(draft.serviceDate).toEqual(new Date(movedDraftDate ?? draftDate));
        if (movedDraftDate) {
            expect(h.updateMany).toHaveBeenCalledWith({
                where: { id: draft.id, branchId: BRANCH_ID, serviceRecordCaseId: CASE_ID, locked: false, submittedAt: null,
                    serviceDate: new Date(draftDate) },
                data: { serviceDate: new Date(movedDraftDate) },
            });
            expect(h.updateMany.mock.invocationCallOrder[0]).toBeLessThan(vectorWrite.mock.invocationCallOrder[0]!);
        } else {
            expect(h.updateMany).not.toHaveBeenCalled();
        }
        expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])("accepts new session 4 when session 1 was deleted but 2 and 3 are submitted (submit=%s)", async (lock) => {
        const h = createHarness({ days: [
            createDay({ caseSessionIndex: 2, sessionIndex: 2, serviceDate: new Date("2026-07-02") }),
            createDay({ caseSessionIndex: 3, sessionIndex: 3, serviceDate: new Date("2026-07-03") }),
        ] });

        await expect(h.service.upsertSession(context, 4, createDto({ serviceDate: "2026-07-06" }), lock)).resolves.toBeDefined();

        expect(h.upsert).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])("accepts new session 4 when all earlier sessions are submitted (submit=%s)", async (lock) => {
        const h = createHarness({ days: [
            createDay(),
            createDay({ caseSessionIndex: 2, sessionIndex: 2, serviceDate: new Date("2026-07-02") }),
            createDay({ caseSessionIndex: 3, sessionIndex: 3, serviceDate: new Date("2026-07-03") }),
        ] });

        await expect(h.service.upsertSession(context, 4, createDto({ serviceDate: "2026-07-06" }), lock)).resolves.toBeDefined();

        expect(h.upsert).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])("accepts new session 1 when later sessions are already submitted (submit=%s)", async (lock) => {
        const h = createHarness({ days: [
            createDay({ caseSessionIndex: 2, sessionIndex: 2, serviceDate: new Date("2026-07-02") }),
            createDay({ caseSessionIndex: 3, sessionIndex: 3, serviceDate: new Date("2026-07-03") }),
        ] });

        await expect(h.service.upsertSession(context, 1, createDto(), lock)).resolves.toBeDefined();

        expect(h.upsert).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])("accepts new session 2 between submitted sessions 1 and 3 after a delete (submit=%s)", async (lock) => {
        const h = createHarness({ days: [
            createDay(),
            createDay({ caseSessionIndex: 3, sessionIndex: 3, serviceDate: new Date("2026-07-03") }),
        ] });

        await expect(h.service.upsertSession(context, 2, createDto({ serviceDate: "2026-07-02" }), lock)).resolves.toBeDefined();

        expect(h.upsert).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])("counts an unsubmitted draft as not submitted for a new write (submit=%s)", async (lock) => {
        const h = createHarness({ days: [
            createDay(),
            createDay({ caseSessionIndex: 2, sessionIndex: 2, serviceDate: new Date("2026-07-02"), locked: false }),
        ] });

        await expectException(h.service.upsertSession(context, 3, createDto({ serviceDate: "2026-07-03" }), lock), ConflictException, "REQUEST_CONFLICT");

        expect(h.upsert).not.toHaveBeenCalled();
    });

    it.each([4, 5])("re-saves an unsubmitted draft only through the next session (day=%s)", async (sessionIndex) => {
        const serviceDate = sessionIndex === 4 ? "2026-07-06" : "2026-07-07";
        const h = createHarness({ existing: createDay({ caseSessionIndex: sessionIndex, sessionIndex,
            serviceDate: new Date(serviceDate), locked: false }), days: [
            createDay({ caseSessionIndex: 2, sessionIndex: 2, serviceDate: new Date("2026-07-02") }),
            createDay({ caseSessionIndex: 3, sessionIndex: 3, serviceDate: new Date("2026-07-03") }),
        ] });

        const write = h.service.upsertSession(context, sessionIndex, createDto({ serviceDate }), false);
        if (sessionIndex === 4) {
            await expect(write).resolves.toBeDefined();
            expect(h.upsert).toHaveBeenCalledTimes(1);
        } else {
            await expectException(write, ConflictException, "REQUEST_CONFLICT");
            expect(h.upsert).not.toHaveBeenCalled();
        }
    });

    describe.each([
        { submitted: [2, 3], open: [1, 4], refused: [5] },
        { submitted: [3], open: [1, 2, 4], refused: [5] },
        { submitted: [1, 2, 3], open: [4], refused: [5] },
        { submitted: [2], open: [1, 3], refused: [4] },
        { submitted: [2, 4], open: [1, 3, 5], refused: [] },
        { submitted: [], open: [1], refused: [2] },
    ])("every gap plus next with submitted $submitted", ({ submitted, open, refused }) => {
        const dates: Record<number, string> = { 1: "2026-07-01", 2: "2026-07-02", 3: "2026-07-03", 4: "2026-07-06", 5: "2026-07-07" };
        it.each([false, true])("accepts each open session and refuses later sessions (submit=%s)", async (lock) => {
            for (const sessionIndex of [...open, ...refused]) {
                const h = createHarness({ days: submitted.map((index) => createDay({
                    caseSessionIndex: index, sessionIndex: index, serviceDate: new Date(dates[index] ?? ""),
                })) });
                const write = h.service.upsertSession(context, sessionIndex, createDto({ serviceDate: dates[sessionIndex] ?? "" }), lock);
                if (open.includes(sessionIndex)) {
                    await expect(write).resolves.toBeDefined();
                    expect(h.upsert).toHaveBeenCalledTimes(1);
                } else {
                    await expectException(write, ConflictException, "REQUEST_CONFLICT");
                    expect(h.upsert).not.toHaveBeenCalled();
                }
            }
        });
    });

    it("returns TAKEN when a non-monotonic earlier session already uses the selected date", async () => {
        const h = createHarness({ days: [
            createDay({ serviceDate: new Date("2026-07-06") }),
            createDay({ caseSessionIndex: 2, sessionIndex: 2, serviceDate: new Date("2026-07-02") }),
        ] });

        await expectDateFailure(h.service.upsertSession(context, 3, createDto({ serviceDate: "2026-07-06" }), false), "다른 회차가 이미 고른 날이에요.", "TAKEN");

        expect(h.upsert).not.toHaveBeenCalled();
    });

    it.each([null, { invalid: true }])("leaves absent or invalid legacy vector untouched: %j", async (plannedSessions) => {
        const h = createHarness({ transactionRecord: createRecord({ plannedSessions }) });
        await h.service.upsertSession(context, 1, createDto({ serviceDate: "2026-07-02" }), false);
        expect(h.upsert).toHaveBeenCalled();
        expect(h.transactionClient.service_record_case.update).not.toHaveBeenCalled();
    });

    it.each([true, false])("keeps the case version unchanged on content-only edits with the real lifecycle (locked=%s)", async (locked) => {
        const existing = createDay({ locked });
        const record = createRecord({
            version: 7, days: [existing], assignments: [{ schedule: { replaced: false } }],
            plannedSessions: caregiverVector(),
        });
        const h = createHarness({ existing, transactionRecord: record });
        let persistedVersion = 7;
        h.transactionClient.service_record_case.update.mockImplementation(({ data }) => {
            persistedVersion += data.version?.increment ?? 0;
            return Promise.resolve({ ...record, ...data, version: persistedVersion });
        });
        const lifecycle = new ServiceRecordLifecycleService(h.prisma as unknown as PrismaService, createHolidayCalendarStub());
        h.lifecycle.recompute.mockImplementation((id, tx, calendar, options) => lifecycle.recompute(id, tx, calendar, options));
        await h.service.upsertSession(context, 1, createDto({ notes: "내용만 수정" }), locked);
        expect(h.upsert).toHaveBeenCalled();
        expect(h.transactionClient.service_record_case.update).toHaveBeenCalledTimes(1);
        expect(h.transactionClient.service_record_case.update.mock.calls[0]![0].data).not.toHaveProperty("version");
        expect(persistedVersion).toBe(7);
    });

    it("increments the lifecycle version when an existing draft becomes submitted", async () => {
        const h = createHarness({ existing: createDay({ locked: false }) });
        await h.service.upsertSession(context, 1, createDto(), true);
        expect(h.lifecycle.recompute).toHaveBeenCalledWith(CASE_ID, h.transactionClient, expect.anything(), expect.objectContaining({ preserveVersion: false }));
    });

    it("writes an aligned vector for a draft and does not bump version for a content-only draft edit", async () => {
        const h = createHarness({ transactionRecord: createRecord({ plannedSessions: caregiverVector() }) });
        await h.service.upsertSession(context, 1, createDto({ serviceDate: "2026-07-02" }), false);
        expect(h.transactionClient.service_record_case.update).toHaveBeenCalledTimes(1);
        const existing = createDay({ locked: false });
        const edit = createHarness({ existing, transactionRecord: createRecord({ plannedSessions: caregiverVector() }) });
        await edit.service.upsertSession(context, 1, createDto({ notes: "내용" }), false);
        expect(edit.transactionClient.service_record_case.update).not.toHaveBeenCalled();
    });

    it("accepts a submission whose shifted tail crosses into an unsupported holiday year", async () => {
        const holidayCalendar = createHolidayCalendarStub();
        (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(createKrBusinessDayCalendar([], { supportedYears: [2027] }));
        const plannedSessions = caregiverVector(["2027-12-29", "2027-12-30", "2027-12-31"]);
        const h = createHarness({ holidayCalendar, transactionRecord: createRecord({
            startDate: new Date("2027-12-29"), endDate: new Date("2027-12-31"), requiredSessionCount: 3, plannedSessions,
        }) });

        await expect(h.service.upsertSession(context, 1, createDto({ serviceDate: "2027-12-31" }), true))
            .resolves.toMatchObject({ locked: true, serviceDate: new Date("2027-12-31") });
        expect(h.transactionClient.service_record_case.update.mock.calls[0]![0].data.plannedSessions
            .map(({ serviceDate }: { serviceDate: string }) => serviceDate))
            .toEqual(["2027-12-31", "2028-01-01", "2028-01-02"]);
    });

    it.each([false, true])("does not write the vector or increment its version for a new session on its planned date (submit=%s)", async (lock) => {
        const plannedSessions = caregiverVector();
        const previous = createDay();
        const h = createHarness({
            days: [previous],
            transactionRecord: createRecord({ plannedSessions, version: 7 }),
        });
        h.transactionClient.service_record_day.findUnique.mockImplementation(({ where }) =>
            Promise.resolve(where.serviceRecordCaseId_caseSessionIndex.caseSessionIndex === 1 ? previous : null));

        await h.service.upsertSession(context, 2, createDto({ serviceDate: plannedSessions[1]!.serviceDate }), lock);

        expect(h.upsert).toHaveBeenCalledTimes(1);
        expect(h.upsert.mock.calls[0][0].create).toMatchObject({
            caseSessionIndex: 2, serviceDate: new Date(plannedSessions[1]!.serviceDate), locked: lock,
        });
        expect(h.transactionClient.service_record_day.findMany).toHaveBeenCalledTimes(2);
        expect(h.transactionClient.service_record_case.update).not.toHaveBeenCalled();
        expect(h.lifecycle.recompute).toHaveBeenCalledTimes(1);
    });

    it.each([[3, "2026-07-06", gapDetail, "NO_ROOM_FOR_GAP"], [5, "2026-07-06", gapDetail, "NO_ROOM_FOR_GAP"]] as const)(
        "refuses gap collision moving session %s with nothing written", async (index, date, detail, serviceDateReason) => {
            const days = [createDay({ caseSessionIndex: 3, sessionIndex: 3, serviceDate: new Date("2026-07-03") }), createDay({ caseSessionIndex: 5, sessionIndex: 5, serviceDate: new Date("2026-07-07") })];
            const h = createHarness({ existing: days.find((day) => day.caseSessionIndex === index), days, transactionRecord: createRecord({ plannedSessions: caregiverVector() }) });
            await expectDateFailure(h.service.upsertSession(context, index, createDto({ serviceDate: date }), true), detail, serviceDateReason);
            expect(h.upsert).not.toHaveBeenCalled();
            expect(h.editLogCreate).not.toHaveBeenCalled();
            expect(h.transactionClient.service_record_case.update).not.toHaveBeenCalled();
            expect(h.lifecycle.recompute).not.toHaveBeenCalled();
        },
    );
});

describe("ServiceRecordEntryService automatic end-date fit", () => {
    const lastSession = 5;
    const clientId = 100;
    const oldEndDate = "2026-07-30";
    const newEndDate = "2026-07-31";
    const keptAt = new Date("2026-07-30T15:00:00Z");

    function setup(options: {
        clientId?: number | null;
        existing?: ReturnType<typeof createDay>;
        inject?: "fit-only" | "messages-only";
        transactionRecord?: ReturnType<typeof createRecord>;
        days?: ReturnType<typeof createDay>[];
        editRepository?: Pick<IServiceRecordEditRepository, "loadSourceInTransaction">;
    } = {}) {
        const calendar = branchHolidayCalendar();
        const h = createHarness({
            transactionRecord: options.transactionRecord ?? createRecord({ endDate: new Date(oldEndDate) }),
            schedule: {
                id: context.scheduleId, clientId: options.clientId === undefined ? clientId : options.clientId,
                branchId: BRANCH_ID, primaryEmployeeId: context.employeeId, secondaryEmployeeId: null,
                replaced: false, primaryEmployee: { name: "제공자" },
            },
            days: options.days ?? ["2026-07-24", "2026-07-27", "2026-07-28", "2026-07-29"].map((serviceDate, index) =>
                createDay({ id: `day-${index + 1}`, caseSessionIndex: index + 1, serviceDate: new Date(serviceDate) })),
            existing: options.existing,
            holidayCalendar: calendar,
        });
        const fitInTransaction = jest.fn().mockResolvedValue({
            startDate: "2026-07-01", endDate: newEndDate, changed: true, scheduleIds: [10, 11],
        });
        const messages = {
            syncEmployeeAssignmentRulesForSchedule: jest.fn().mockResolvedValue(undefined),
            syncClientRulesForClient: jest.fn().mockResolvedValue(undefined),
        };
        const service = new ServiceRecordEntryService(
            h.prisma as unknown as PrismaService,
            h.tokenService as unknown as ServiceRecordTokenService,
            h.lifecycle as unknown as ServiceRecordLifecycleService,
            calendar,
            options.inject === "messages-only" ? undefined : { fitInTransaction } as unknown as ServiceRecordPeriodMismatchService,
            options.inject === "fit-only" ? undefined : messages as unknown as MessageTriggerService,
            options.editRepository,
        );
        return { ...h, automaticService: service, fitInTransaction, messages, calendar };
    }

    function lockedLastSession(serviceDate: string, periodMismatchKeptAt: Date | null = keptAt) {
        return createDay({ id: "day-5", caseSessionIndex: lastSession, serviceDate: new Date(serviceDate), periodMismatchKeptAt });
    }

    let log: jest.SpyInstance;
    let warn: jest.SpyInstance;
    let error: jest.SpyInstance;
    beforeEach(() => {
        log = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
        warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        error = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    });
    afterEach(() => jest.restoreAllMocks());

    it("fits the late last submit in a separate transaction and syncs rules after that commits", async () => {
        const h = setup();
        const fitTx = { ...h.transactionClient };
        let submitCommitted = false;
        let fitCommitted = false;
        h.prisma.$transaction
            .mockImplementationOnce(async (callback) => {
                const result = await callback(h.transactionClient);
                submitCommitted = true;
                return result;
            })
            .mockImplementationOnce(async (callback) => {
                expect(submitCommitted).toBe(true);
                const result = await callback(fitTx);
                fitCommitted = true;
                return result;
            });
        h.messages.syncEmployeeAssignmentRulesForSchedule.mockImplementation(async () => {
            expect(fitCommitted).toBe(true);
        });
        h.messages.syncClientRulesForClient.mockImplementation(async () => {
            expect(fitCommitted).toBe(true);
        });

        await expect(h.automaticService.upsertSession(context, lastSession, createDto({ serviceDate: newEndDate }), true))
            .resolves.toMatchObject({ sessionIndex: lastSession, serviceDate: new Date(newEndDate), locked: true, clientSignature: SIGNATURE });

        expect(h.prisma.$transaction).toHaveBeenCalledTimes(2);
        expect(h.prisma.$transaction).toHaveBeenNthCalledWith(2, expect.any(Function), { maxWait: 5_000, timeout: 20_000 });
        expect(h.fitInTransaction).toHaveBeenCalledTimes(1);
        const calendar = await (h.calendar.forBranch as jest.Mock).mock.results[0]!.value;
        expect(h.fitInTransaction).toHaveBeenCalledWith(fitTx, { branchId: BRANCH_ID, clientId, caseId: CASE_ID, calendar }, { actor: "provider", extendEndOnly: true });
        expect(h.fitInTransaction.mock.calls[0]![0]).toBe(fitTx);
        expect(h.fitInTransaction.mock.calls[0]![1].calendar).toBe(calendar);
        expect(h.messages.syncEmployeeAssignmentRulesForSchedule.mock.calls).toEqual([[BRANCH_ID, 10, true], [BRANCH_ID, 11, true]]);
        expect(h.messages.syncClientRulesForClient.mock.calls).toEqual([[BRANCH_ID, clientId, false]]);
        expect(h.messages.syncEmployeeAssignmentRulesForSchedule.mock.invocationCallOrder[1])
            .toBeLessThan(h.messages.syncClientRulesForClient.mock.invocationCallOrder[0]!);
        expect(log.mock.calls.filter(([entry]) => typeof entry === "object")).toEqual([[
            { caseId: CASE_ID, oldEndDate, newEndDate },
        ]]);
        expect(warn).not.toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();
    });

    it("preserves the committed submit and skips period writes if authorization changes before fit", async () => {
        const h = setup();
        const recheck = jest.spyOn(h.tokenService, "currentEmployeeForWrite")
            .mockResolvedValueOnce({ name: "제공자" }).mockResolvedValueOnce(null);
        await expect(h.automaticService.upsertSession(context, lastSession, createDto({ serviceDate: newEndDate }), true))
            .resolves.toMatchObject({ sessionIndex: lastSession, locked: true });
        expect(recheck).toHaveBeenCalledTimes(2);
        expect(h.upsert).toHaveBeenCalledTimes(1);
        expect(h.fitInTransaction).not.toHaveBeenCalled();
        expect(h.messages.syncEmployeeAssignmentRulesForSchedule).not.toHaveBeenCalled();
    });

    it.each([
        { edit: "date", existingDate: oldEndDate, notes: undefined, existingKeptAt: keptAt },
        { edit: "content", existingDate: newEndDate, notes: "updated", existingKeptAt: null },
    ])("attempts the fit after a locked $edit edit on an after-end date", async ({ existingDate, notes, existingKeptAt }) => {
        const h = setup({ existing: lockedLastSession(existingDate, existingKeptAt) });
        await expect(h.automaticService.upsertSession(context, lastSession, createDto({ serviceDate: newEndDate, notes }), true))
            .resolves.toMatchObject({ serviceDate: new Date(newEndDate), periodMismatchKeptAt: null });
        expect(h.prisma.$transaction).toHaveBeenCalledTimes(2);
        expect(h.fitInTransaction).toHaveBeenCalledTimes(1);
        expect(h.upsert.mock.invocationCallOrder[0]).toBeLessThan(h.fitInTransaction.mock.invocationCallOrder[0]!);
    });

    it("preserves the keep decision on a content-only edit to a late session", async () => {
        const h = setup({ existing: lockedLastSession(newEndDate) });
        h.fitInTransaction.mockResolvedValue({ startDate: "2026-07-01", endDate: oldEndDate, changed: false, scheduleIds: [] });
        await expect(h.automaticService.upsertSession(context, lastSession, createDto({ serviceDate: newEndDate, notes: "updated" }), true))
            .resolves.toMatchObject({ serviceDate: new Date(newEndDate), periodMismatchKeptAt: keptAt });
        expect(h.prisma.$transaction).toHaveBeenCalledTimes(2);
        expect(h.fitInTransaction).toHaveBeenCalledTimes(1);
        expect(h.messages.syncEmployeeAssignmentRulesForSchedule).not.toHaveBeenCalled();
        expect(h.messages.syncClientRulesForClient).not.toHaveBeenCalled();
    });

    it.each([
        { reason: "a late draft", serviceDate: newEndDate, lock: false },
        { reason: "a submit on the end date", serviceDate: oldEndDate, lock: true },
        { reason: "an unchanged locked edit", serviceDate: newEndDate, lock: true, existing: lockedLastSession(newEndDate) },
        { reason: "a schedule without a client", serviceDate: newEndDate, lock: true, clientId: null },
        { reason: "no injected services", serviceDate: newEndDate, lock: true, useFourArguments: true },
        { reason: "only the fit service injected", serviceDate: newEndDate, lock: true, inject: "fit-only" },
        { reason: "only the message service injected", serviceDate: newEndDate, lock: true, inject: "messages-only" },
    ] as const)("does not attempt the fit for $reason", async (scenario) => {
        const h = setup({
            clientId: "clientId" in scenario ? scenario.clientId : undefined,
            existing: "existing" in scenario ? scenario.existing : undefined,
            inject: "inject" in scenario ? scenario.inject : undefined,
        });
        const service = "useFourArguments" in scenario ? h.service : h.automaticService;
        await expect(service.upsertSession(context, lastSession, createDto({ serviceDate: scenario.serviceDate }), scenario.lock))
            .resolves.toMatchObject({ serviceDate: new Date(scenario.serviceDate), locked: scenario.lock });
        expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(h.fitInTransaction).not.toHaveBeenCalled();
        expect(h.messages.syncClientRulesForClient).not.toHaveBeenCalled();
    });

    describe("realigned plans", () => {
        const dates = [
            "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-30",
            "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07",
        ];
        const submittedIndex = 3;
        const shortenedEnd = "2026-12-07";
        const realignedEnd = "2026-12-16";
        const writtenDay = (serviceDate: string, index: number) => createDay({
            id: `day-${index}`, caseSessionIndex: index, sessionIndex: index, serviceDate: new Date(serviceDate),
        });
        function planSetup(endDate: string, plannedSessions: ReturnType<typeof caregiverVector> | null, existing?: ReturnType<typeof createDay>) {
            const h = setup({
                transactionRecord: createRecord({
                    startDate: new Date(dates[0]!), endDate: new Date(endDate), requiredSessionCount: dates.length, plannedSessions,
                }),
                days: dates.slice(0, submittedIndex - 1).map((serviceDate, index) => writtenDay(serviceDate, index + 1)),
                existing,
                editRepository: { loadSourceInTransaction: jest.fn().mockResolvedValue(null) },
            });
            h.fitInTransaction.mockResolvedValue({ startDate: dates[0], endDate: realignedEnd, changed: true, scheduleIds: [10] });
            return h;
        }

        it.each([
            { endDate: shortenedEnd, expectedTransactions: 2 },
            { endDate: realignedEnd, expectedTransactions: 1 },
        ])("opens $expectedTransactions transaction(s) when a submit realigns the plan to December 16 and the stored end is $endDate", async ({ endDate, expectedTransactions }) => {
            const h = planSetup(endDate, caregiverVector(dates));

            await expect(h.automaticService.upsertSession(context, submittedIndex, createDto({ serviceDate: shortenedEnd }), true))
                .resolves.toMatchObject({ serviceDate: new Date(shortenedEnd), locked: true });

            const planWrite = h.transactionClient.service_record_case.update;
            expect(planWrite).toHaveBeenCalledWith({
                where: { id: CASE_ID, branchId: BRANCH_ID },
                data: expect.objectContaining({ plannedSessions: expect.arrayContaining([
                    expect.objectContaining({ sessionIndex: dates.length, serviceDate: realignedEnd }),
                ]) }),
            });
            expect(h.prisma.$transaction).toHaveBeenCalledTimes(expectedTransactions);
            if (expectedTransactions === 2) {
                expect(h.fitInTransaction).toHaveBeenCalledWith(h.transactionClient,
                    { branchId: BRANCH_ID, clientId, caseId: CASE_ID, calendar: expect.anything() }, { actor: "provider", extendEndOnly: true });
                expect(planWrite.mock.invocationCallOrder[0]).toBeLessThan(h.fitInTransaction.mock.invocationCallOrder[0]!);
            } else {
                expect(h.fitInTransaction).not.toHaveBeenCalled();
            }
        });

        it.each([
            { reason: "a content-only edit", hasPlan: true, contentEdit: true },
            { reason: "a submit without a stored plan", hasPlan: false, contentEdit: false },
        ])("does not fit an in-period date for $reason", async ({ hasPlan, contentEdit }) => {
            const serviceDate = dates[submittedIndex - 1]!;
            const plan = hasPlan ? caregiverVector([...dates.slice(0, -1), realignedEnd]) : null;
            const h = planSetup(shortenedEnd, plan, contentEdit ? writtenDay(serviceDate, submittedIndex) : undefined);
            const notes = contentEdit ? "updated" : undefined;

            await expect(h.automaticService.upsertSession(context, submittedIndex, createDto({ serviceDate, notes }), true))
                .resolves.toMatchObject({ serviceDate: new Date(serviceDate), locked: true, notes: notes ?? null });

            expect(h.transactionClient.service_record_case.update).not.toHaveBeenCalled();
            expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
            expect(h.fitInTransaction).not.toHaveBeenCalled();
        });

        it("fits an in-period submit on its planned date when the plan ends after the stored end", async () => {
            const serviceDate = dates[submittedIndex - 1]!;
            const h = planSetup(shortenedEnd, caregiverVector([...dates.slice(0, -1), realignedEnd]));

            await expect(h.automaticService.upsertSession(context, submittedIndex, createDto({ serviceDate }), true))
                .resolves.toMatchObject({ serviceDate: new Date(serviceDate), locked: true });

            expect(h.transactionClient.service_record_case.update).not.toHaveBeenCalled();
            expect(h.prisma.$transaction).toHaveBeenCalledTimes(2);
            expect(h.fitInTransaction).toHaveBeenCalledTimes(1);
        });
    });

    describe("provider projection through submit and fit", () => {
        const caseId = "33333333-3333-4333-8333-333333333333";
        const writeContext = { ...context, serviceRecordCaseId: caseId };
        const december = (day: number) => `2026-12-${day}`;
        const writtenDates = [11, 14, 15, 16, 17, 18, 21, 22, 23].map(december);
        const vector = (tail: number[]) => caregiverVector([...writtenDates, ...tail.map(december)])
            .map((entry) => ({ ...entry, assignmentId: "assignment-10" }));

        function setupProjection({ end = 29, plannedSessions = null, terminated = false, existingDate, allowSaturdayService = false }: {
            end?: number;
            plannedSessions?: ReturnType<typeof vector> | null;
            terminated?: boolean;
            existingDate?: number;
            allowSaturdayService?: boolean;
        } = {}) {
            const endDate = new Date(december(end));
            const client = {
                id: clientId, startDate: new Date(writtenDates[0]!), endDate, fetalConfirmation: "UNCONFIRMED",
                serviceStatus: terminated ? "terminated" : "active", bookingConfirmedAt: new Date("2026-12-01"),
                allowSaturdayService,
            };
            const record = { ...createRecord({ id: caseId, startDate: client.startDate, requiredSessionCount: 12 }),
                clientId, babyId: null, endDate, plannedSessions };
            const schedule = { id: context.scheduleId, branchId: BRANCH_ID, clientId, primaryEmployeeId: context.employeeId,
                secondaryEmployeeId: null, replaced: false, startDate: client.startDate, endDate,
                primaryEmployee: { name: "제공자" }, client };
            const savedDay = (serviceDate: string, index: number) => createDay({
                id: `day-${index}`, serviceRecordCaseId: caseId, caseSessionIndex: index, sessionIndex: index, serviceDate: new Date(serviceDate),
            });
            const days = writtenDates.map((date, index) => savedDay(date, index + 1));
            const existing = existingDate ? savedDay(december(existingDate), 10) : undefined;
            if (existing) days.push(existing);
            const calendar = branchHolidayCalendar("2026-12-25");
            const h = createHarness({ transactionRecord: record, days, existing, schedule, holidayCalendar: calendar });
            h.prisma.service_record_case.findFirst.mockResolvedValue(record);
            const upsertDay = h.upsert.getMockImplementation()!;
            h.upsert.mockImplementation(async (args) => {
                const row = await upsertDay(args) as ReturnType<typeof createDay>;
                days.splice(row.caseSessionIndex - 1, 1, row);
                return row;
            });
            h.transactionClient.service_record_case.update.mockImplementation(async ({ data }) => Object.assign(record, data));
            const expiresAt = new Date("2027-01-08");
            const token = { expiresAt };
            const fitTx = {
                ...h.transactionClient,
                client: {
                    ...h.transactionClient.client,
                    findFirst: jest.fn().mockResolvedValue(client),
                    updateMany: jest.fn(async ({ data }) => { Object.assign(client, data); return { count: 1 }; }),
                },
                client_baby: { findMany: jest.fn().mockResolvedValue([]) },
                eformsign_doc: { findMany: jest.fn().mockResolvedValue([]) },
                service_record_case: {
                    ...h.transactionClient.service_record_case,
                    findFirst: jest.fn().mockResolvedValue(record),
                    findMany: jest.fn(async ({ where }) => where.id?.not === record.id ? [] : [record]),
                },
                service_record_day: { ...h.transactionClient.service_record_day, findMany: jest.fn(async () => days) },
                employee_schedule: { ...h.transactionClient.employee_schedule, findMany: jest.fn().mockResolvedValue([schedule]),
                    findFirst: jest.fn().mockResolvedValue(null),
                    updateMany: jest.fn(async ({ data }) => { Object.assign(schedule, data); return { count: 1 }; }),
                },
                service_record_token: { ...h.transactionClient.service_record_token,
                    updateMany: jest.fn(async ({ where, data }) => {
                        if (!where.expiresAt || token.expiresAt < where.expiresAt.lt) Object.assign(token, data);
                    }),
                },
            };
            const readSource = jest.fn(async (): Promise<ServiceRecordEditSource> => ({
                caseId, caseVersion: 1, requiredSessionCount: 12, startDate: writtenDates[0]!, endDate: december(end),
                client: { startDate: writtenDates[0]!, endDate: december(end) }, plannedSessions: record.plannedSessions,
                assignments: [{ id: "assignment-10", scheduleId: 10, employeeId: 20, replaced: false,
                    startDate: writtenDates[0]!, endDate: december(end) }],
                sessions: days.map((day) => ({ ...day, serviceDate: day.serviceDate.toISOString().slice(0, 10), ambiguous: false })),
            } as unknown as ServiceRecordEditSource));
            const editRepository = { loadSourceInTransaction: readSource };
            const fit = new ServiceRecordPeriodMismatchService(h.lifecycle as never, editRepository);
            const fitSpy = jest.spyOn(fit, "fitInTransaction");
            const messages = { syncEmployeeAssignmentRulesForSchedule: jest.fn(), syncClientRulesForClient: jest.fn() };
            const service = new ServiceRecordEntryService(h.prisma as never, h.tokenService as never,
                h.lifecycle as never, calendar, fit, messages as never, editRepository);
            h.prisma.$transaction.mockImplementationOnce((work) => work(h.transactionClient))
                .mockImplementationOnce((work) => work(fitTx));
            return { ...h, service, client, record, schedule, token, fitTx, fitSpy, readSource, messages };
        }

        it("extends a vector-null case after session 10 rechains sessions 11 and 12", async () => {
            const h = setupProjection();

            await expect(h.service.upsertSession(writeContext, 10, createDto({ serviceDate: december(28) }), true))
                .resolves.toMatchObject({ locked: true, serviceDate: new Date(december(28)) });

            expect(h.readSource.mock.calls).toEqual([
                [h.transactionClient, BRANCH_ID, { clientId, caseId }], [h.fitTx, BRANCH_ID, { clientId, caseId }],
            ]);
            expect(h.record.plannedSessions).toBeNull();
            expect(h.client.endDate).toEqual(new Date(december(30)));
            expect(h.schedule.endDate).toEqual(new Date(december(30)));
        });

        it("shrinks the stored plan and schedule across Christmas without shortening the token", async () => {
            const h = setupProjection({ end: 30, plannedSessions: vector([28, 29, 30]) });

            await expect(h.service.upsertSession(writeContext, 10, createDto({ serviceDate: december(24) }), true))
                .resolves.toMatchObject({ locked: true });

            expect(h.record.plannedSessions?.slice(9).map(({ serviceDate }) => serviceDate)).toEqual([24, 28, 29].map(december));
            expect([h.record, h.client, h.schedule].map(({ endDate }) => endDate)).toEqual(Array(3).fill(new Date(december(29))));
            expect(h.token.expiresAt).toEqual(new Date("2027-01-08"));
            expect(h.messages.syncEmployeeAssignmentRulesForSchedule).toHaveBeenCalledWith(BRANCH_ID, context.scheduleId, true);
        });

        it.each([
            { replacementStart: 30, expectedEnd: 30, changed: false },
            { replacementStart: 28, expectedEnd: 29, changed: true },
        ])("fits a vector-null submit with a replacement starting December $replacementStart", async ({ replacementStart, expectedEnd, changed }) => {
            const h = setupProjection({ end: 30 });
            const replacement = { ...h.schedule, id: h.schedule.id + 1, startDate: new Date(december(replacementStart)) };
            const schedules = [h.schedule, replacement];
            h.fitTx.employee_schedule.findMany.mockResolvedValue(schedules);
            h.fitTx.employee_schedule.updateMany.mockImplementation(async ({ where, data }) => {
                Object.assign(schedules.find(({ id }) => id === where.id)!, data);
                return { count: 1 };
            });

            await expect(h.service.upsertSession(writeContext, 10, createDto({ serviceDate: december(24) }), true))
                .resolves.toMatchObject({ locked: true, serviceDate: new Date(december(24)) });

            expect(h.fitSpy).toHaveBeenCalledTimes(1);
            await expect(h.fitSpy.mock.results[0]?.value).resolves.toMatchObject({ changed, endDate: december(expectedEnd) });
            expect(h.record.plannedSessions).toBeNull();
            expect([h.record, h.client, ...schedules].map(({ endDate }) => endDate)).toEqual(Array(4).fill(new Date(december(expectedEnd))));
        });

        it("triggers and shrinks a vector-null fit using Saturday service", async () => {
            const h = setupProjection({ allowSaturdayService: true });

            await expect(h.service.upsertSession(writeContext, 10, createDto({ serviceDate: december(24) }), true))
                .resolves.toMatchObject({ locked: true, serviceDate: new Date(december(24)) });

            expect(h.fitSpy).toHaveBeenCalledTimes(1);
            await expect(h.fitSpy.mock.results[0]?.value).resolves.toMatchObject({ changed: true, endDate: december(28) });
            expect([h.record, h.client, h.schedule].map(({ endDate }) => endDate)).toEqual(Array(3).fill(new Date(december(28))));
        });

        it("aligns an off-plan draft only for collisions without fitting the end", async () => {
            const h = setupProjection({ end: 31, plannedSessions: vector([24, 28, 31]) });

            await expect(h.service.upsertSession(writeContext, 10, createDto({ serviceDate: december(28) }), false))
                .resolves.toMatchObject({ locked: false, serviceDate: new Date(december(28)) });

            expect(h.record.plannedSessions?.slice(9).map(({ serviceDate }) => serviceDate)).toEqual([28, 29, 31].map(december));
            expect(h.fitSpy).not.toHaveBeenCalled();
            expect(h.readSource).not.toHaveBeenCalled();
        });

        it("accepts session 10 during a pending termination settle without moving the end", async () => {
            const h = setupProjection({ terminated: true });
            const terminatedAt = "2026-12-28T06:00:00.000Z";
            h.transactionClient.admin_audit_event.findFirst.mockImplementation(async ({ where }) =>
                where.action === CLIENT_TERMINATION_REQUESTED_ACTION ? {
                    id: "press-1", actorUserId: null, createdAt: new Date(terminatedAt),
                    beforePayload: { snapshot: { client: {
                        startDate: "2026-12-11", endDate: "2026-12-29", duration: 12,
                        fullPrice: null, grant: null, actualPrice: null,
                        originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
                    }, schedules: [] }, cases: [] },
                    afterPayload: { terminatedAt, closesAt: "2026-12-28T15:00:00.000Z", stampedScheduleIds: [context.scheduleId],
                        window: { scheduleId: context.scheduleId, employeeIds: [context.employeeId] } },
                } : null);

            await expect(h.service.upsertSession(writeContext, 10, createDto({ serviceDate: december(28) }), true))
                .resolves.toMatchObject({ locked: true });

            await expect(h.fitSpy.mock.results[0]?.value).resolves.toMatchObject({ changed: false, endDate: december(29) });
            expect(h.transactionClient.admin_audit_event.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ correlationId: "press-1" }),
            }));
            expect(h.client.endDate).toEqual(new Date(december(29)));
            expect(h.fitTx.client.updateMany).not.toHaveBeenCalled();
        });

        it("does not fit an in-period content-only locked edit with a different projected end", async () => {
            const h = setupProjection({ end: 30, plannedSessions: vector([24, 28, 29]), existingDate: 24 });

            await expect(h.service.upsertSession(writeContext, 10, createDto({ serviceDate: december(24), notes: "updated" }), true))
                .resolves.toMatchObject({ locked: true, notes: "updated" });

            expect(h.fitSpy).not.toHaveBeenCalled();
        });

        it("uses the schedule projection re-read after the submit commits", async () => {
            const h = setupProjection();
            h.prisma.$transaction.mockReset()
                .mockImplementationOnce((work) => work(h.transactionClient))
                .mockImplementationOnce((work) => {
                    h.record.plannedSessions = vector([28, 29, 31]);
                    return work(h.fitTx);
                });

            await expect(h.service.upsertSession(writeContext, 10, createDto({ serviceDate: december(28) }), true))
                .resolves.toMatchObject({ locked: true });

            expect(h.client.endDate).toEqual(new Date(december(31)));
            expect(h.schedule.endDate).toEqual(new Date(december(31)));
        });
    });

    it.each([newEndDate, oldEndDate])("skips rule syncs when changed is false (result end date %s)", async (endDate) => {
        const h = setup();
        h.fitInTransaction.mockResolvedValue({ startDate: "2026-07-01", endDate, changed: false, scheduleIds: [] });
        await expect(h.automaticService.upsertSession(context, lastSession, createDto({ serviceDate: newEndDate }), true))
            .resolves.toMatchObject({ locked: true });
        expect(h.fitInTransaction).toHaveBeenCalledTimes(1);
        expect(h.messages.syncEmployeeAssignmentRulesForSchedule).not.toHaveBeenCalled();
        expect(h.messages.syncClientRulesForClient).not.toHaveBeenCalled();
        expect(log.mock.calls.filter(([entry]) => typeof entry === "object"))
            .toEqual(endDate === oldEndDate ? [] : [[{ caseId: CASE_ID, oldEndDate, newEndDate }]]);
    });

    const failureWithoutPrototype = () => Object.assign(Object.create(null), { code: "secret detail" });

    it.each([
        {
            kind: "a Prisma error",
            failure: () => new Prisma.PrismaClientKnownRequestError("secret detail", { code: "P2028", clientVersion: "test" }),
            errorName: "PrismaClientKnownRequestError",
            errorCode: "P2028",
        },
        { kind: "a plain Error", failure: () => new Error("secret detail"), errorName: "Error", errorCode: null },
        {
            kind: "an Error with an inherited string code",
            failure: () => {
                const prototype = Object.create(Error.prototype, { code: { value: "secret detail" } });
                return Object.setPrototypeOf(new Error("secret detail"), prototype);
            },
            errorName: "Error",
            errorCode: null,
        },
        {
            kind: "an Error with an own numeric code",
            failure: () => Object.assign(new Error("secret detail"), { code: 42 }),
            errorName: "Error",
            errorCode: null,
        },
        { kind: "a string", failure: () => "secret detail", errorName: "non-error", errorCode: null },
        { kind: "an object without a prototype", failure: failureWithoutPrototype, errorName: "non-error", errorCode: null },
        {
            kind: "a revoked proxy",
            failure: () => {
                const { proxy, revoke } = Proxy.revocable({}, {});
                revoke();
                return proxy;
            },
            errorName: "non-error",
            errorCode: null,
        },
    ])("keeps the saved session when fit fails with $kind", async ({ failure, errorName, errorCode }) => {
        const h = setup();
        h.fitInTransaction.mockRejectedValue(failure());
        await expect(h.automaticService.upsertSession(context, lastSession, createDto({ serviceDate: newEndDate }), true))
            .resolves.toMatchObject({ sessionIndex: lastSession, serviceDate: new Date(newEndDate), locked: true, clientSignature: SIGNATURE });
        expect(h.prisma.$transaction).toHaveBeenCalledTimes(2);
        expect(h.fitInTransaction).toHaveBeenCalledTimes(1);
        expect(h.messages.syncEmployeeAssignmentRulesForSchedule).not.toHaveBeenCalled();
        expect(h.messages.syncClientRulesForClient).not.toHaveBeenCalled();
        expect(error.mock.calls).toEqual([[{ message: "Caregiver period fit failed", caseId: CASE_ID, errorName, errorCode }]]);
        expect(warn).not.toHaveBeenCalled();
        expect(JSON.stringify([log.mock.calls, warn.mock.calls, error.mock.calls])).not.toContain("secret detail");
    });

    it("keeps the saved session and logs one warning when the fit is refused", async () => {
        const h = setup();
        h.fitInTransaction.mockRejectedValue(new ConflictException("secret detail"));
        await expect(h.automaticService.upsertSession(context, lastSession, createDto({ serviceDate: newEndDate }), true))
            .resolves.toMatchObject({ sessionIndex: lastSession, serviceDate: new Date(newEndDate), locked: true, clientSignature: SIGNATURE });
        expect(h.prisma.$transaction).toHaveBeenCalledTimes(2);
        expect(h.fitInTransaction).toHaveBeenCalledTimes(1);
        expect(h.messages.syncEmployeeAssignmentRulesForSchedule).not.toHaveBeenCalled();
        expect(h.messages.syncClientRulesForClient).not.toHaveBeenCalled();
        expect(warn.mock.calls).toEqual([[
            { message: "Caregiver period fit refused", caseId: CASE_ID, status: 409, errorName: "ConflictException", errorCode: null },
        ]]);
        expect(error).not.toHaveBeenCalled();
        expect(JSON.stringify([log.mock.calls, warn.mock.calls, error.mock.calls])).not.toContain("secret detail");
    });

    describe.each([
        {
            kind: "schedule",
            method: "syncEmployeeAssignmentRulesForSchedule",
            details: { message: "Failed to resync assignment trigger rules after caregiver period fit", scheduleId: 10 },
        },
        {
            kind: "client",
            method: "syncClientRulesForClient",
            details: { message: "Failed to resync client trigger rules after caregiver period fit" },
        },
    ] as const)("$kind rule sync", ({ method, details }) => {
        it.each([
            {
                kind: "a Prisma error",
                failure: () => new Prisma.PrismaClientKnownRequestError("secret detail", { code: "P2034", clientVersion: "test" }),
                errorName: "PrismaClientKnownRequestError",
                errorCode: "P2034",
            },
            { kind: "a plain Error", failure: () => new Error("secret detail"), errorName: "Error", errorCode: null },
            { kind: "an object without a prototype", failure: failureWithoutPrototype, errorName: "non-error", errorCode: null },
        ])("keeps the saved session when sync fails with $kind", async ({ failure, errorName, errorCode }) => {
            const h = setup();
            h.messages[method].mockRejectedValueOnce(failure());
            await expect(h.automaticService.upsertSession(context, lastSession, createDto({ serviceDate: newEndDate }), true))
                .resolves.toMatchObject({ sessionIndex: lastSession, serviceDate: new Date(newEndDate), locked: true, clientSignature: SIGNATURE });
            expect(h.messages.syncEmployeeAssignmentRulesForSchedule.mock.calls).toEqual([[BRANCH_ID, 10, true], [BRANCH_ID, 11, true]]);
            expect(h.messages.syncClientRulesForClient.mock.calls).toEqual([[BRANCH_ID, clientId, false]]);
            expect(error.mock.calls).toEqual([[{ ...details, caseId: CASE_ID, errorName, errorCode }]]);
            expect(warn).not.toHaveBeenCalled();
            expect(JSON.stringify([log.mock.calls, warn.mock.calls, error.mock.calls])).not.toContain("secret detail");
        });
    });

    it("does not attempt the fit when the session transaction refuses the date", async () => {
        const h = setup();
        await expect(h.automaticService.upsertSession(context, lastSession, createDto({ serviceDate: "2026-08-10" }), true))
            .rejects.toMatchObject({ response: { serviceDateReason: "OUT_OF_RANGE" } });
        expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(h.fitInTransaction).not.toHaveBeenCalled();
    });

    it("does not attempt the fit when the session transaction fails to commit", async () => {
        const h = setup();
        const failure = new Error("commit failed");
        h.prisma.$transaction.mockImplementationOnce(async (callback) => {
            await callback(h.transactionClient);
            throw failure;
        });
        await expect(h.automaticService.upsertSession(context, lastSession, createDto({ serviceDate: newEndDate }), true)).rejects.toBe(failure);
        expect(h.upsert).toHaveBeenCalledTimes(1);
        expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(h.fitInTransaction).not.toHaveBeenCalled();
    });
});

describe("caregiver deleteSession", () => {
    it("returns 404 without writes when the transaction record belongs to another branch", async () => {
        const h = createHarness({
            existing: createDay(),
            transactionRecord: createRecord({ branchId: "another-branch" }),
        });

        await expect(h.service.deleteSession(context, 1)).rejects.toMatchObject({
            status: 404, response: { code: "RESOURCE_NOT_FOUND" },
        });

        expect(h.transactionClient.service_record_day_archive.create).not.toHaveBeenCalled();
        expect(h.transactionClient.service_record_day.delete).not.toHaveBeenCalled();
    });

    it("locks the deleted session index in the real write-set day query", async () => {
        const sessionIndex = 3;
        const h = createHarness({
            existing: createDay({ sessionIndex, caseSessionIndex: sessionIndex }),
            schedule: { id: 10, clientId: 100, primaryEmployeeId: 20, primaryEmployee: { name: "제공자" } },
        });

        await expect(h.service.deleteSession(context, sessionIndex)).resolves.toEqual({ deleted: true, sessionIndex });

        const dayLockCall = h.transactionClient.$queryRaw.mock.calls.find(([query]) => {
            const sql = (query as { strings: string[] }).strings.join(" ").toLowerCase();
            return sql.includes('"service_record_day"') && sql.includes("for update");
        });
        expect(dayLockCall).toBeDefined();
        const dayLock = dayLockCall![0] as { strings: string[]; values: unknown[] };
        expect(dayLock.strings.join(" ")).toContain('case_session_index" IN');
        expect(dayLock.values).toContain(sessionIndex);
    });

    it.each([true, false])("archives a full row before deletion and recomputes (locked=%s)", async (locked) => {
        const existing = createDay({ locked });
        const h = createHarness({ existing, schedule: { id: 10, clientId: 100, primaryEmployeeId: 20, primaryEmployee: { name: "제공자" } } });
        await expect(h.service.deleteSession(context, 1)).resolves.toEqual({ deleted: true, sessionIndex: 1 });
        const archive = h.transactionClient.service_record_day_archive.create;
        expect(archive).toHaveBeenCalledWith({ data: expect.objectContaining({
            branchId: BRANCH_ID, serviceRecordCaseId: CASE_ID, clientId: 100,
            reason: "caregiver_delete", originalDayId: existing.id, caseSessionIndex: 1,
            serviceDate: SERVICE_DATE, previousStartDate: SERVICE_DATE, newStartDate: SERVICE_DATE,
            archivedByUserId: null, batchId: expect.any(String), payload: JSON.parse(JSON.stringify(existing)),
        }) });
        expect(h.transactionClient.service_record_day.delete).toHaveBeenCalledWith({ where: { id: existing.id, branchId: BRANCH_ID } });
        expect(archive.mock.invocationCallOrder[0]).toBeLessThan(h.transactionClient.service_record_day.delete.mock.invocationCallOrder[0]!);
        expect(h.transactionClient.service_record_day.delete.mock.invocationCallOrder[0]).toBeLessThan(h.lifecycle.recompute.mock.invocationCallOrder[0]!);
        expect(h.lifecycle.recompute).toHaveBeenCalledWith(CASE_ID, h.transactionClient, expect.anything(),
            expect.objectContaining({ beforeClientCompletion: expect.any(Function) }));
        expect(h.transactionClient.service_record_case.update).not.toHaveBeenCalled();
    });

    it.each(["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"])("refuses deletion at %s", async (status) => {
        const h = createHarness({ existing: createDay(), transactionRecord: createRecord({ status }) });
        await expectException(h.service.deleteSession(context, 1), ConflictException, "REQUEST_CONFLICT");
        expect(h.transactionClient.service_record_day_archive.create).not.toHaveBeenCalled();
        expect(h.transactionClient.service_record_day.delete).not.toHaveBeenCalled();
    });

    it.each([
        { replaced: true }, { primaryEmployeeId: 99 }, { clientId: 999 }, { branchId: "another-branch" },
    ])("refuses a changed schedule after the write lock: %j", async (change) => {
        const schedule = { id: 10, clientId: 100, branchId: BRANCH_ID, primaryEmployeeId: 20, primaryEmployee: { name: "제공자" } };
        const h = createHarness({ existing: createDay(), schedule });
        h.transactionClient.employee_schedule.findUnique.mockResolvedValueOnce(schedule).mockResolvedValueOnce({ ...schedule, ...change });
        await expectException(h.service.deleteSession(context, 1), ConflictException, "SERVICE_RECORD_WRITE_TARGET_CHANGED");
        expect(h.transactionClient.service_record_day_archive.create).not.toHaveBeenCalled();
        expect(h.transactionClient.service_record_day.delete).not.toHaveBeenCalled();
    });

    it("uses the archived service date as the new start when the case has no start date", async () => {
        const h = createHarness({ existing: createDay(), transactionRecord: createRecord({ startDate: null }) });
        await h.service.deleteSession(context, 1);
        expect(h.transactionClient.service_record_day_archive.create).toHaveBeenCalledWith({ data: expect.objectContaining({ previousStartDate: null, newStartDate: SERVICE_DATE }) });
    });

    it("returns 404 for a missing record", async () => {
        const h = createHarness();
        await expect(h.service.deleteSession(context, 1)).rejects.toMatchObject({ status: 404, response: { code: "RESOURCE_NOT_FOUND" } });
        expect(h.transactionClient.service_record_day_archive.create).not.toHaveBeenCalled();
    });

    it("rechecks token validity before deletion", async () => {
        const h = createHarness({ existing: createDay(), token: { active: false } });
        await expect(h.service.deleteSession(context, 1)).rejects.toMatchObject({ status: 401 });
        expect(h.transactionClient.service_record_day.delete).not.toHaveBeenCalled();
    });
});
