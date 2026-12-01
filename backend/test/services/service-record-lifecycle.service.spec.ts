import type { StartDateChangeMode } from "@babyjamjam/shared/types/start-date-change";
import { ConflictException, Logger } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import {
    SERVICE_RECORD_CASE_STATUS,
    ServiceRecordLifecycleService,
} from "application/services/service-record-lifecycle.service";
import { INITIAL_TOMBSTONE_EVALUATION_PREFIX } from "application/policies/service-record-initial-finalization.policy";
import {
    getServiceRecordFinalizationDueAt,
} from "domain/constants/service-record-link-message";
import { PrismaService } from "infrastructure/database/prisma.service";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { INITIAL_PROVIDER_SETTLE_MS } from "infrastructure/database/utils/service-record-initial-recovery-sql";
import { KOREAN_HOLIDAY_CALENDAR, KR_BUILTIN_CALENDAR, createKrBusinessDayCalendar } from "domain/utils/business-days";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";
import { SequenceStore } from "../utils/service-record-sequence-store";

function singleCaseRows<T extends object>(value: T | null | undefined) {
    return value ? [{ babyId: null, ...value }] : [];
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

const date = (value: string) => new Date(`${value}T00:00:00.000Z`);
const rawQueryBranchId = "11111111-1111-1111-1111-111111111111";
const rawQueryCaseId = "22222222-2222-2222-2222-222222222222";
const rawQueryDocumentId = "33333333-3333-3333-3333-333333333333";

function lockedSnapshot(overrides: Record<string, unknown> = {}) {
    return {
        id: 7,
        documentId: rawQueryDocumentId,
        branchId: rawQueryBranchId,
        documentKind: "service_record_snapshot",
        revisionId: null,
        snapshotVersion: null,
        statusType: "062",
        detailPayload: { id: "snapshot-062" },
        detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
        detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
        syncStatus: "ready",
        permanentPurgeRequestedAt: null,
        hasCurrentDocumentPdf: true,
        hasCurrentAuditTrailPdf: true,
        ...overrides,
    };
}

function conflictCode(error: unknown): unknown {
    return error instanceof ConflictException ? error.getResponse() : null;
}

async function expectConflict(promise: Promise<unknown>, code: string): Promise<void> {
    try {
        await promise;
        throw new Error("Expected ConflictException");
    } catch (error) {
        expect(error).toBeInstanceOf(ConflictException);
        expect(conflictCode(error)).toMatchObject({ code });
    }
}

describe("ServiceRecordLifecycleService", () => {
    it.each([
        ["pre_booking", date("2026-09-03"), false, false],
        ["waiting", null, false, false],
        ["pre_booking", date("2026-09-03"), true, true],
        ["waiting", date("2026-09-03"), false, true],
        [null, date("2026-09-03"), false, true],
        ["waiting", date("2026-09-03"), false, false, null],
    ])("gates new cases using client status %s, end %s, existing %s", async (serviceStatus, endDate, hasCase, creates, confirmation = undefined) => {
        const record = { id: rawQueryCaseId, branchId: rawQueryBranchId, clientId: 1 };
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1, branchId: rawQueryBranchId, startDate: date("2026-08-10"),
                    endDate, serviceStatus, duration: null, employeeSchedules: [],
                    bookingConfirmedAt: confirmation === null || serviceStatus === "pre_booking" ? null : date("2026-01-01"),
                }),
                updateMany: jest.fn(),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue(hasCase ? [{ babyId: null, ...record }] : []),
                findUnique: jest.fn().mockResolvedValue(hasCase ? record : null),
                create: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockResolvedValue(record),
            },
            service_record_token: { updateMany: jest.fn() },
        };
        const calendar = createHolidayCalendarStub();
        const service = new ServiceRecordLifecycleService(tx as unknown as PrismaService, calendar);
        jest.spyOn(service, "recompute").mockResolvedValue(record as never);
        const result = await service.ensureForClient(1, tx as never);
        expect(result).toEqual(creates ? record : null);
        expect(tx.service_record_case.create).toHaveBeenCalledTimes(creates && !hasCase ? 1 : 0);
        expect(tx.service_record_case.update).toHaveBeenCalledTimes(creates && hasCase ? 1 : 0);
        if (!creates) {
            expect(tx.client.updateMany).not.toHaveBeenCalled();
            expect(calendar.forBranch).not.toHaveBeenCalled();
            expect(tx.service_record_token.updateMany).not.toHaveBeenCalled();
        }
    });

    it("uses the under-lock client reread for the pre_booking case gate", async () => {
        const client = {
            id: 1, branchId: rawQueryBranchId, startDate: date("2026-08-10"),
            endDate: date("2026-09-03"), serviceStatus: "waiting", duration: null, employeeSchedules: [],
            bookingConfirmedAt: date("2026-01-01"),
        };
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
            client: {
                findUnique: jest.fn().mockResolvedValueOnce(client).mockResolvedValue({ ...client, serviceStatus: "pre_booking", bookingConfirmedAt: null }),
                updateMany: jest.fn(),
            },
            service_record_case: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue(null), create: jest.fn(), update: jest.fn() },
            service_record_token: { updateMany: jest.fn() },
        };
        const calendar = createHolidayCalendarStub();
        const service = new ServiceRecordLifecycleService(tx as unknown as PrismaService, calendar);
        jest.spyOn(service, "recompute").mockResolvedValue({ id: rawQueryCaseId } as never);
        await expect(service.ensureForClient(1, tx as never)).resolves.toBeNull();
        expect(tx.client.findUnique).toHaveBeenCalledTimes(2);
        expect(tx.$queryRaw).toHaveBeenCalled();
        expect(tx.service_record_case.create).not.toHaveBeenCalled();
        expect(tx.service_record_case.update).not.toHaveBeenCalled();
        expect(tx.client.updateMany).not.toHaveBeenCalled();
        expect(calendar.forBranch).not.toHaveBeenCalled();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("locks the service start date once service has started", async () => {
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-20"),
                    requiredSessionCount: 10,
                    days: [],
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-20"),
                    requiredSessionCount: 10,
                    days: [],
                }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.validatePeriodChange({
            clientId: 1,
            startDate: date("2026-07-02"),
            now: new Date("2026-07-01T01:00:00.000Z"),
        })).rejects.toMatchObject({ response: {
            code: "SERVICE_RECORD_START_DATE_LOCKED",
            startDateLock: { serviceStarted: true, recordedSessionCount: 0 },
        } });
    });

    describe("explicit start-date change decisions", () => {
        const setup = (count: number, status: string = SERVICE_RECORD_CASE_STATUS.IN_PROGRESS, requiredSessionCount: number | null = 10) => {
            const days: { serviceDate: Date; locked: boolean; caseSessionIndex: number | null; sessionIndex: number | null }[] =
                Array.from({ length: count }, (_, index) => ({
                    serviceDate: date("2026-07-03"), locked: true, caseSessionIndex: index + 1, sessionIndex: index + 1,
                }));
            const record = {
                status, startDate: date("2026-07-01"), endDate: date("2026-07-20"), requiredSessionCount,
                days,
            };
            const db = { service_record_case: { findMany: jest.fn(async () => [record]) } };
            return { record, service: new ServiceRecordLifecycleService(db as unknown as PrismaService, createHolidayCalendarStub()) };
        };
        const change = { clientId: 1, startDate: date("2026-07-02"), now: new Date("2026-07-01T01:00:00Z") };

        it.each([undefined, "CONFIRM_STARTED"] as const)("refuses %s when three sessions exist, including before the stored start", async (mode) => {
            const { service } = setup(3);
            await expect(service.validatePeriodChange({ ...change, startDateChangeMode: mode, now: new Date("2026-06-30T00:00:00Z") }))
                .rejects.toMatchObject({ response: {
                    code: "SERVICE_RECORD_START_DATE_LOCKED",
                    startDateLock: { serviceStarted: false, recordedSessionCount: 3 },
                } });
        });

        it("counts unlocked rows in the start-date lock metadata", async () => {
            const { service, record } = setup(3);
            record.days = record.days.map((day, index) => ({ ...day, locked: index !== 1 }));
            await expect(service.validatePeriodChange(change)).rejects.toMatchObject({ response: {
                code: "SERVICE_RECORD_START_DATE_LOCKED",
                startDateLock: { serviceStarted: true, recordedSessionCount: 3 },
            } });
        });

        it("reports recorded sessions from all siblings when the first started case has none", async () => {
            const { record: first } = setup(0);
            const { record: sibling } = setup(3);
            const db = { service_record_case: { findMany: jest.fn(async () => [first, sibling]) } };
            const service = new ServiceRecordLifecycleService(db as unknown as PrismaService, createHolidayCalendarStub());

            await expect(service.validatePeriodChange(change)).rejects.toMatchObject({ response: {
                code: "SERVICE_RECORD_START_DATE_LOCKED",
                startDateLock: { serviceStarted: true, recordedSessionCount: 3 },
            } });
        });

        it("reports a started sibling even when an unstarted case triggers the lock first", async () => {
            const { record: first } = setup(3);
            const { record: sibling } = setup(0);
            first.startDate = date("2026-07-06");
            const db = { service_record_case: { findMany: jest.fn(async () => [first, sibling]) } };
            const service = new ServiceRecordLifecycleService(db as unknown as PrismaService, createHolidayCalendarStub());

            await expect(service.validatePeriodChange(change)).rejects.toMatchObject({ response: {
                code: "SERVICE_RECORD_START_DATE_LOCKED",
                startDateLock: { serviceStarted: true, recordedSessionCount: 3 },
            } });
        });

        it.each(["CONFIRM_STARTED", "RESTART", "MOVE"] as StartDateChangeMode[])("allows %s for a started case without rows", async (mode) => {
            const { service, record } = setup(0);
            await expect(service.validatePeriodChange({ ...change, startDateChangeMode: mode })).resolves.toEqual({
                mode, previousStartDate: record.startDate, recordedSessionCount: 0,
            });
        });

        it.each(["RESTART", "MOVE"] as const)("allows %s for recorded sessions", async (mode) => {
            const { service, record } = setup(3);
            await expect(service.validatePeriodChange({ ...change, startDateChangeMode: mode })).resolves.toEqual({
                mode, previousStartDate: record.startDate, recordedSessionCount: 3,
            });
        });

        it.each([
            SERVICE_RECORD_CASE_STATUS.COMPLETED,
            SERVICE_RECORD_CASE_STATUS.DOCUMENTS_CREATED,
            SERVICE_RECORD_CASE_STATUS.FINALIZATION_FAILED,
        ])("moves a %s case's start only with MOVE", async (status) => {
            const { service, record } = setup(3, status);
            await expect(service.validatePeriodChange({ ...change, startDateChangeMode: "MOVE" })).resolves.toEqual({
                mode: "MOVE", previousStartDate: record.startDate, recordedSessionCount: 3,
            });
            for (const mode of [undefined, "CONFIRM_STARTED", "RESTART"] as const) {
                await expect(service.validatePeriodChange({ ...change, startDateChangeMode: mode }))
                    .rejects.toMatchObject({ response: {
                        code: "SERVICE_RECORD_START_DATE_LOCKED",
                        startDateLock: { serviceStarted: true, recordedSessionCount: 3, finalized: true },
                    } });
            }
        });

        it("asks a household with a finalized sibling to move every case", async () => {
            const { service, record } = setup(3);
            const sibling = { ...record, status: SERVICE_RECORD_CASE_STATUS.COMPLETED };
            const db = { service_record_case: { findMany: jest.fn(async () => [record, sibling]) } };
            const household = new ServiceRecordLifecycleService(db as unknown as PrismaService, createHolidayCalendarStub());
            await expect(household.validatePeriodChange({ ...change, startDateChangeMode: "RESTART" }))
                .rejects.toMatchObject({ response: { startDateLock: { finalized: true } } });
            await expect(household.validatePeriodChange({ ...change, startDateChangeMode: "MOVE" }))
                .resolves.toMatchObject({ mode: "MOVE", recordedSessionCount: 6 });
        });

        it.each(["CONFIRM_STARTED", "RESTART", "MOVE"] as const)("waits for documents being generated with %s", async (mode) => {
            const { service } = setup(3, SERVICE_RECORD_CASE_STATUS.FINALIZING);
            await expect(service.validatePeriodChange({ ...change, startDateChangeMode: mode }))
                .rejects.toMatchObject({ response: { code: "SERVICE_RECORD_FINALIZED" } });
        });

        it("returns no decision for an unchanged start or a not-yet-started case without rows", async () => {
            const { service } = setup(0);
            await expect(service.validatePeriodChange({ ...change, startDate: date("2026-07-01"), startDateChangeMode: "MOVE" })).resolves.toBeNull();
            await expect(service.validatePeriodChange({ ...change, now: new Date("2026-06-30T14:59:59Z") })).resolves.toBeNull();
            await expect(service.validatePeriodChange({ ...change, now: new Date("2026-06-30T15:00:00Z") })).rejects.toMatchObject({
                response: { startDateLock: { serviceStarted: true, recordedSessionCount: 0 } },
            });
        });

        it.each([
            [{ endDate: null }, "SERVICE_RECORD_END_DATE_REQUIRED"],
            [{ duration: null }, "SERVICE_RECORD_DURATION_REQUIRED"],
            [{ duration: 2 }, "SERVICE_RECORD_DURATION_CANNOT_DECREASE"],
        ] as const)("keeps subsequent period guards with an allowed mode: %s", async (extra, code) => {
            const { service } = setup(3);
            await expect(service.validatePeriodChange({ ...change, ...extra, startDateChangeMode: "MOVE" }))
                .rejects.toMatchObject({ response: { code } });
        });

        it.each(["MOVE", "RESTART"] as const)("allows an earlier end date with %s when all locked rows are within N", async (mode) => {
            const { service, record } = setup(3, SERVICE_RECORD_CASE_STATUS.IN_PROGRESS, 3);
            await expect(service.validatePeriodChange({ ...change, endDate: date("2026-07-02"), startDateChangeMode: mode }))
                .resolves.toEqual({ mode, previousStartDate: record.startDate, recordedSessionCount: 3 });
        });

        it.each([
            { caseSessionIndex: null, sessionIndex: 1 },
            { caseSessionIndex: 10, sessionIndex: 11 },
        ])("allows MOVE using the case session index before its fallback: %j", async ({ caseSessionIndex, sessionIndex }) => {
            const { service, record } = setup(1);
            record.days = record.days.map((day) => ({ ...day, caseSessionIndex, sessionIndex }));
            await expect(service.validatePeriodChange({ ...change, endDate: date("2026-07-02"), startDateChangeMode: "MOVE" }))
                .resolves.toMatchObject({ mode: "MOVE" });
        });

        it.each([
            { requiredSessionCount: 10, caseSessionIndex: 11, sessionIndex: 1 },
            { requiredSessionCount: 10, caseSessionIndex: null, sessionIndex: 11 },
            { requiredSessionCount: 10, caseSessionIndex: null, sessionIndex: null },
            { requiredSessionCount: 0, caseSessionIndex: 1, sessionIndex: 1 },
            { requiredSessionCount: null, caseSessionIndex: 1, sessionIndex: 1 },
        ])("keeps locked rows MOVE will not re-date as out-of-period sessions: %j", async ({ requiredSessionCount, caseSessionIndex, sessionIndex }) => {
            const { service, record } = setup(3, SERVICE_RECORD_CASE_STATUS.IN_PROGRESS, requiredSessionCount);
            record.days = record.days.map((day, index) => index === 0 ? { ...day, caseSessionIndex, sessionIndex } : day);
            const params = { ...change, endDate: date("2026-07-02") };
            await expect(service.validatePeriodChange({ ...params, startDateChangeMode: "MOVE" }))
                .resolves.toEqual({ mode: "MOVE", previousStartDate: record.startDate, recordedSessionCount: 3 });
            await expect(service.validatePeriodChange({ ...params, startDateChangeMode: "RESTART" }))
                .resolves.toEqual({ mode: "RESTART", previousStartDate: record.startDate, recordedSessionCount: 3 });
        });

        it.each([undefined, "MOVE", "RESTART", "CONFIRM_STARTED"] as const)("allows an end date before a locked session with an unchanged start and mode %s", async (mode) => {
            const { service, record } = setup(3);
            await expect(service.validatePeriodChange({
                ...change, startDate: record.startDate, endDate: date("2026-07-02"), startDateChangeMode: mode,
            })).resolves.toBeNull();
        });

        it("allows an end date before a finalized case's locked session and keeps its N", async () => {
            const { service, record } = setup(3, SERVICE_RECORD_CASE_STATUS.COMPLETED);
            await expect(service.validatePeriodChange({
                ...change, startDate: record.startDate, endDate: date("2026-07-02"),
            })).resolves.toBeNull();
            await expect(service.validatePeriodChange({
                ...change, startDate: record.startDate, endDate: date("2026-07-02"), duration: 11,
            })).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_FINALIZED" } });
        });

        it("allows a completed case end-date edit without a duration and refuses changing 10 sessions to 12", async () => {
            const { service } = setup(3, SERVICE_RECORD_CASE_STATUS.COMPLETED, 10);
            const periodChange = { clientId: 1, endDate: date("2026-07-21") };

            await expect(service.validatePeriodChange({ ...periodChange, duration: undefined })).resolves.toBeNull();
            await expect(service.validatePeriodChange({ ...periodChange, duration: 12 }))
                .rejects.toMatchObject({ response: { code: "SERVICE_RECORD_FINALIZED" } });
        });

        it("allows an unchanged end date with a kept locked session after it", async () => {
            const { service, record } = setup(3);
            record.days.push({ serviceDate: date("2026-07-23"), locked: true, caseSessionIndex: 4, sessionIndex: 4 });
            await expect(service.validatePeriodChange({
                clientId: 1, startDate: record.startDate, endDate: date("2026-07-20"), now: change.now,
            })).resolves.toBeNull();
        });

        it("allows increasing duration with an unchanged end date and a kept locked session after it", async () => {
            const { service, record } = setup(3);
            record.days.push({ serviceDate: date("2026-07-23"), locked: true, caseSessionIndex: 4, sessionIndex: 4 });
            await expect(service.validatePeriodChange({
                clientId: 1, startDate: record.startDate, endDate: date("2026-07-20"), duration: 12, now: change.now,
            })).resolves.toBeNull();
        });

        it("allows a changed end date that remains before a kept locked session", async () => {
            const { service, record } = setup(3);
            record.days.push({ serviceDate: date("2026-07-23"), locked: true, caseSessionIndex: 4, sessionIndex: 4 });
            await expect(service.validatePeriodChange({
                clientId: 1, startDate: record.startDate, endDate: date("2026-07-21"), now: change.now,
            })).resolves.toBeNull();
        });

        it("allows changing the end date to the kept locked session date", async () => {
            const { service, record } = setup(3);
            record.days.push({ serviceDate: date("2026-07-23"), locked: true, caseSessionIndex: 4, sessionIndex: 4 });
            await expect(service.validatePeriodChange({
                clientId: 1, startDate: record.startDate, endDate: date("2026-07-23"), now: change.now,
            })).resolves.toBeNull();
        });
    });

    it("allows extending the end date without deleting existing sessions", async () => {
        const rows = [{ serviceDate: date("2026-07-08"), locked: true }];
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-10"),
                    requiredSessionCount: 5,
                    days: rows,
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-10"),
                    requiredSessionCount: 5,
                    days: rows,
                }),
            },
            service_record_day: { deleteMany: jest.fn() },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.validatePeriodChange({
            clientId: 1,
            endDate: date("2026-07-20"),
        })).resolves.toBeNull();
        expect(prisma.service_record_day.deleteMany).not.toHaveBeenCalled();
    });

    it("derives a new case N from the complete business-day period without changing nominal duration", async () => {
        // A brand-new case has no authoritative N yet. Its actual provided
        // session count is derived from the complete supported client period;
        // the nominal voucher duration remains a separate client field.
        const record = { id: "case-1" };
        const prisma = {
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: "branch-1",
                    startDate: date("2026-08-10"),
                    endDate: date("2026-09-03"),
                    duration: 15,
                    serviceStatus: "in_progress",
                    bookingConfirmedAt: date("2026-01-01"),
                    employeeSchedules: [],
                }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([]),
                findUnique: jest.fn().mockResolvedValue(null),
                create: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockResolvedValue(record),
            },
            service_record_token: {
                updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        jest.spyOn(service, "recompute").mockResolvedValue(record as never);

        await service.ensureForClient(1);

        expect(prisma.client.updateMany).not.toHaveBeenCalled();
        expect(prisma.service_record_case.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ requiredSessionCount: 18 }),
        }));
    });

    it("preserves an initialized actual N when a nominal 15-session voucher period is stretched", async () => {
        const record = {
            id: "case-1",
            status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
            requiredSessionCount: 13,
        };
        const prisma = {
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: "branch-1",
                    startDate: date("2026-08-10"),
                    endDate: date("2026-09-03"),
                    duration: 15,
                    serviceStatus: "in_progress",
                    bookingConfirmedAt: date("2026-01-01"),
                    employeeSchedules: [],
                }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue(singleCaseRows(record)),
                findUnique: jest.fn().mockResolvedValue(record),
                create: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockResolvedValue(record),
            },
            service_record_token: {
                updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        jest.spyOn(service, "recompute").mockResolvedValue(record as never);

        await service.ensureForClient(1);

        expect(prisma.client.updateMany).not.toHaveBeenCalled();
        expect(prisma.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ requiredSessionCount: 13 }),
        }));
    });

    it("does not reproject client dates or assignments after finalization has claimed the case", async () => {
        const record = {
            id: "case-finalizing",
            branchId: rawQueryBranchId,
            clientId: 1,
            status: SERVICE_RECORD_CASE_STATUS.FINALIZING,
            requiredSessionCount: 13,
            startDate: date("2026-08-10"),
            endDate: date("2026-09-03"),
            plannedSessions: [{ sessionIndex: 1, serviceDate: "2026-08-10" }],
        };
        const schedule = {
            id: 19,
            branchId: rawQueryBranchId,
            clientId: 1,
            primaryEmployeeId: 20,
            startDate: date("2026-08-11"),
            endDate: date("2026-09-04"),
        };
        const store = new SequenceStore({
            tables: {
                client: [{
                    id: 1,
                    branchId: rawQueryBranchId,
                    startDate: date("2026-08-11"),
                    endDate: date("2026-09-04"),
                    duration: 15,
                    serviceStatus: "in_progress",
                    bookingConfirmedAt: date("2026-01-01"),
                }],
                employee: [{ id: 20, branchId: rawQueryBranchId, name: "제공자", phone: "010-0000-0000" }],
                employee_schedule: [schedule, { ...schedule, id: 21 }],
                service_record_case: [record],
                service_record_assignment: [{
                    branchId: rawQueryBranchId,
                    serviceRecordCaseId: record.id,
                    scheduleId: schedule.id,
                    employeeId: 20,
                    startDate: record.startDate,
                    endDate: record.endDate,
                }],
                service_record_token: [{
                    branchId: rawQueryBranchId,
                    serviceRecordCaseId: record.id,
                    scheduleId: schedule.id,
                    expiresAt: date("2026-09-03"),
                }],
            },
        });
        const before = store.snapshot();
        const service = new ServiceRecordLifecycleService(store as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.ensureForClient(1)).resolves.toMatchObject(record);
        expect(store.snapshot()).toEqual(before);
    });

    it("does not initialize N from a zero-business-day period", async () => {
        const record = { id: "case-weekend", requiredSessionCount: null };
        const prisma = {
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: "branch-1",
                    startDate: date("2026-09-26"),
                    endDate: date("2026-09-27"),
                    duration: null,
                    serviceStatus: "in_progress",
                    bookingConfirmedAt: date("2026-01-01"),
                    employeeSchedules: [],
                }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([]),
                findUnique: jest.fn().mockResolvedValue(null),
                create: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockResolvedValue(record),
            },
            service_record_token: {
                updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        jest.spyOn(service, "recompute").mockResolvedValue(record as never);

        await service.ensureForClient(1);

        expect(prisma.client.updateMany).not.toHaveBeenCalled();
        expect(prisma.service_record_case.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ requiredSessionCount: null }),
        }));
    });

    // A stored N is re-capped only when the client's own period moved: 15 was
    // stored for the longer period 09-03..09-22 that has since been shortened to
    // 09-03..09-08 (four business days).
    it.each([
        [null, null],
        [15, "2026-09-22"],
        [4, "2026-09-08"],
    ] as const)("uses actual remaining days with stored count %s without rewriting voucher duration", async (stored, caseEnd) => {
        const startDate = date("2026-09-03");
        const endDate = date("2026-09-08");
        const store = new SequenceStore({
            tables: {
                client: [{
                    id: 1, branchId: "branch-1", startDate,
                    endDate, duration: 15, serviceStatus: "in_progress",
                    bookingConfirmedAt: date("2026-01-01"),
                }],
                service_record_case: caseEnd === null ? [] : [{
                    id: "case-1", branchId: "branch-1", clientId: 1, status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    requiredSessionCount: stored, startDate, endDate: date(caseEnd), version: 2,
                }],
            },
        });
        const service = new ServiceRecordLifecycleService(store as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.ensureForClient(1)).resolves.toMatchObject({ requiredSessionCount: 4, endDate });
        expect(store.rows("service_record_case")).toEqual([expect.objectContaining({ requiredSessionCount: 4, endDate })]);
        expect(store.one("client", { id: 1 })).toMatchObject({ duration: 15, endDate });
        if (stored === 4) {
            expect(store.one("service_record_case", { id: "case-1" })).toMatchObject({ version: 2 });
        }
        if (stored !== null) {
            const extendedEnd = date("2026-09-09");
            await store.client.update({ where: { id: 1 }, data: { endDate: extendedEnd } });
            await expect(service.ensureForClient(1)).resolves.toMatchObject({ requiredSessionCount: 4, endDate: extendedEnd });
            expect(store.one("service_record_case", { id: "case-1" })).toMatchObject({ requiredSessionCount: 4, endDate: extendedEnd });
        }
    });

    it.each([
        ["waiting", "2026-09-09", 5, SERVICE_RECORD_CASE_STATUS.WAITING_FOR_ASSIGNMENT],
        ["waiting", "2026-09-08", 4, SERVICE_RECORD_CASE_STATUS.WAITING_FOR_ASSIGNMENT],
        ["terminated", "2026-09-08", 4, SERVICE_RECORD_CASE_STATUS.TERMINATED_REVIEW_REQUIRED],
    ] as const)("syncs a terminated case for a %s client ending %s", async (serviceStatus, end, count, status) => {
        const startDate = date("2026-09-03");
        const endDate = date(end);
        const previousEnd = date("2026-09-09");
        const record = {
            id: rawQueryCaseId, branchId: rawQueryBranchId, clientId: 1, babyId: null,
            startDate, endDate: previousEnd, requiredSessionCount: 5,
            status: SERVICE_RECORD_CASE_STATUS.TERMINATED_REVIEW_REQUIRED,
            finalizationDueAt: getServiceRecordFinalizationDueAt(previousEnd),
        };
        const prisma = {
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1, branchId: rawQueryBranchId, startDate, endDate, serviceStatus,
                    bookingConfirmedAt: date("2026-01-01"), employeeSchedules: [],
                }),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([record]),
                findUnique: jest.fn().mockImplementation(async () => ({ ...record, assignments: [], days: [] })),
                update: jest.fn().mockImplementation(async ({ data }) => Object.assign(record, data)),
            },
            service_record_token: { updateMany: jest.fn() },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.ensureAllForClient(1)).resolves.toMatchObject([{
            id: rawQueryCaseId, status, startDate, endDate, requiredSessionCount: count,
            finalizationDueAt: getServiceRecordFinalizationDueAt(endDate),
        }]);
        expect(prisma.service_record_case.update).toHaveBeenLastCalledWith(expect.objectContaining({
            where: { id: rawQueryCaseId, branchId: rawQueryBranchId },
            data: expect.objectContaining({ version: { increment: 1 } }),
        }));
    });

    it("fills a still-null client duration from the actual service period", async () => {
        const record = { id: "case-1" };
        const prisma = {
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: "branch-1",
                    startDate: date("2026-08-03"),
                    endDate: date("2026-08-10"),
                    duration: null,
                    serviceStatus: "in_progress",
                    bookingConfirmedAt: date("2026-01-01"),
                    employeeSchedules: [],
                }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([]),
                findUnique: jest.fn().mockResolvedValue(null),
                create: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockResolvedValue(record),
            },
            service_record_token: {
                updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        jest.spyOn(service, "recompute").mockResolvedValue(record as never);

        await service.ensureForClient(1);

        expect(prisma.client.updateMany).toHaveBeenCalledWith({
            where: { id: 1, branchId: "branch-1", duration: null },
            data: { duration: 6 },
        });
        expect(prisma.service_record_case.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ requiredSessionCount: 6 }),
        }));
    });

    it("keeps finalizationDueAt at end date 20:00 KST while extending the active token's expiresAt by the grace period", async () => {
        // finalizationDueAt drives AWAITING_COMPLETION / auto-finalization
        // timing and must stay pinned to the end date itself; the caregiver
        // link's expiresAt is a separate, later value (end date + grace).
        const record = { id: "case-1" };
        const newEndDate = date("2026-09-09");
        const prisma = {
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: "branch-1",
                    startDate: date("2026-08-10"),
                    endDate: newEndDate,
                    duration: 10,
                    serviceStatus: "in_progress",
                    bookingConfirmedAt: date("2026-01-01"),
                    employeeSchedules: [],
                }),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    endDate: date("2026-09-02"),
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    endDate: date("2026-09-02"),
                }),
                create: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockResolvedValue(record),
            },
            service_record_token: {
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        jest.spyOn(service, "recompute").mockResolvedValue(record as never);

        await service.ensureForClient(1);

        const finalizationDueAt = getServiceRecordFinalizationDueAt(newEndDate);
        const tokenExpiresAt = new Date("2026-09-16T15:00:00.000Z");

        // The two values diverge once the grace period is non-zero.
        expect(finalizationDueAt.getTime()).not.toBe(tokenExpiresAt.getTime());
        expect(finalizationDueAt.toISOString()).toBe("2026-09-09T11:00:00.000Z");
        expect(tokenExpiresAt.toISOString()).toBe("2026-09-16T15:00:00.000Z");

        expect(prisma.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ finalizationDueAt }),
        }));
        expect(prisma.service_record_token.updateMany).toHaveBeenCalledWith({
            where: {
                serviceRecordCaseId: record.id,
                branchId: "branch-1",
                active: true,
                revokedAt: null,
                expiresAt: { lt: tokenExpiresAt },
            },
            data: { expiresAt: tokenExpiresAt },
        });
    });

    it("still raises an already-issued token's expiresAt to the grace value when the end date is unchanged", async () => {
        // Regression test: the expiresAt refresh must not be gated on
        // endDateChanged. A link issued before this grace period existed
        // (or before a later reissue) can be sitting at the old
        // end-date-20:00 KST expiresAt with no end-date change involved —
        // it still needs to be raised to end date + grace.
        const record = { id: "case-1" };
        const endDate = date("2026-09-02");
        const oldExpiresAt = getServiceRecordFinalizationDueAt(endDate);
        const prisma = {
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: "branch-1",
                    startDate: date("2026-08-10"),
                    endDate,
                    duration: 10,
                    serviceStatus: "in_progress",
                    bookingConfirmedAt: date("2026-01-01"),
                    employeeSchedules: [],
                }),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    endDate,
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    endDate,
                }),
                create: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockResolvedValue(record),
            },
            service_record_token: {
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        jest.spyOn(service, "recompute").mockResolvedValue(record as never);

        await service.ensureForClient(1);

        const tokenExpiresAt = new Date("2026-09-09T15:00:00.000Z");
        expect(tokenExpiresAt.getTime()).toBeGreaterThan(oldExpiresAt.getTime());

        expect(prisma.service_record_token.updateMany).toHaveBeenCalledWith({
            where: {
                serviceRecordCaseId: record.id,
                branchId: "branch-1",
                active: true,
                revokedAt: null,
                expiresAt: { lt: tokenExpiresAt },
            },
            data: { expiresAt: tokenExpiresAt },
        });
    });

    it("scopes the expiresAt refresh so a later-reissued token's expiry is never lowered", async () => {
        // A 24h token reissued after a schedule change (resolveExpiry in
        // service-record-link.service.ts) can already sit at an expiresAt
        // later than end date + grace. The updateMany where clause must
        // exclude such tokens via expiresAt: { lt: tokenExpiresAt } — a
        // mocked prisma can't itself evaluate the filter, so this asserts
        // the where-clause shape actually sent to the client.
        const record = { id: "case-1" };
        const endDate = date("2026-09-09");
        const prisma = {
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: "branch-1",
                    startDate: date("2026-08-10"),
                    endDate,
                    duration: 10,
                    serviceStatus: "in_progress",
                    bookingConfirmedAt: date("2026-01-01"),
                    employeeSchedules: [],
                }),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    endDate: date("2026-09-02"),
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    endDate: date("2026-09-02"),
                }),
                create: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockResolvedValue(record),
            },
            service_record_token: {
                updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        jest.spyOn(service, "recompute").mockResolvedValue(record as never);

        await service.ensureForClient(1);

        const tokenExpiresAt = new Date("2026-09-16T15:00:00.000Z");
        expect(prisma.service_record_token.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    serviceRecordCaseId: record.id,
                    active: true,
                    revokedAt: null,
                    expiresAt: { lt: tokenExpiresAt },
                }),
                data: { expiresAt: tokenExpiresAt },
            }),
        );
    });

    it("persists a contract end date and aggregate refresh in one transaction", async () => {
        const transactionClient = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-10"),
                    requiredSessionCount: 5,
                    days: [{ serviceDate: date("2026-07-08"), locked: true }],
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-10"),
                    requiredSessionCount: 5,
                    days: [{ serviceDate: date("2026-07-08"), locked: true }],
                }),
            },
            client: {
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        const ensureSpy = jest.spyOn(service, "ensureAllForClient").mockResolvedValue([]);

        await service.syncEndDateFromContract({
            branchId: "11111111-1111-1111-1111-111111111111",
            clientId: 1,
            endDate: date("2026-07-20"),
        });

        expect(transactionClient.client.updateMany).toHaveBeenCalledWith({
            where: {
                id: 1,
                OR: [
                    { branchId: "11111111-1111-1111-1111-111111111111" },
                    { branchId: null },
                ],
            },
            data: { endDate: date("2026-07-20") },
        });
        // The branch calendar read before the transaction is handed on, so the
        // lifecycle repair never reads one inside the transaction.
        expect(ensureSpy).toHaveBeenCalledWith(1, transactionClient, KR_BUILTIN_CALENDAR);
    });

    it("persists the canonical business-day duration with a contract end-date sync when the client has no duration yet", async () => {
        const transactionClient = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([]),
                findUnique: jest.fn().mockResolvedValue(null),
            },
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    startDate: date("2026-08-03"),
                    duration: null,
                }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        jest.spyOn(service, "ensureAllForClient").mockResolvedValue([]);

        await service.syncEndDateFromContract({
            branchId: rawQueryBranchId,
            clientId: 1,
            endDate: date("2026-08-10"),
        });

        expect(transactionClient.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: { endDate: date("2026-08-10"), duration: 6 },
        }));
    });

    it("does not backfill a nominal duration for an existing case with legacy null duration", async () => {
        const transactionClient = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    id: "case-13",
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-08-10"),
                    endDate: date("2026-08-20"),
                    requiredSessionCount: 13,
                    days: [],
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    id: "case-13",
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-08-10"),
                    endDate: date("2026-08-20"),
                    requiredSessionCount: 13,
                    days: [],
                }),
            },
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    startDate: date("2026-08-10"),
                    duration: null,
                }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        jest.spyOn(service, "ensureAllForClient").mockResolvedValue([]);

        await service.syncEndDateFromContract({
            branchId: rawQueryBranchId,
            clientId: 1,
            endDate: date("2026-09-03"),
        });

        expect(transactionClient.client.updateMany).toHaveBeenCalledWith({
            where: {
                id: 1,
                OR: [
                    { branchId: rawQueryBranchId },
                    { branchId: null },
                ],
            },
            data: { endDate: date("2026-09-03") },
        });
    });

    it("leaves duration untouched when syncing a contract end date and the client already has a stored duration", async () => {
        // duration is authoritative once set: a contract sync must only move
        // endDate, never re-derive and overwrite the contracted count.
        const transactionClient = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([]),
                findUnique: jest.fn().mockResolvedValue(null),
            },
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    startDate: date("2026-08-10"),
                    duration: 15,
                }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        jest.spyOn(service, "ensureAllForClient").mockResolvedValue([]);

        // 2026-09-03 is later than the 15th Korean business day after
        // 2026-08-10 (an 18-business-day span), the same postponement shape
        // that triggers automatic end-date extension in upsertSession.
        await service.syncEndDateFromContract({
            branchId: rawQueryBranchId,
            clientId: 1,
            endDate: date("2026-09-03"),
        });

        expect(transactionClient.client.updateMany).toHaveBeenCalledWith({
            where: {
                id: 1,
                OR: [
                    { branchId: rawQueryBranchId },
                    { branchId: null },
                ],
            },
            data: { endDate: date("2026-09-03") },
        });
    });

    it("locks client-owned rows before the mirror generation fence on the complete transaction surface", async () => {
        const transactionClient = {
            $queryRaw: jest.fn().mockImplementation(async (query: { strings?: string[] }) => {
                const sql = query.strings?.join(" ") ?? "";
                return sql.includes("detail_source_updated_date") ? [] : [{ id: 1 }];
            }),
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: rawQueryBranchId,
                }),
                updateMany: jest.fn(),
            },
            employee_schedule: {
                findMany: jest.fn().mockResolvedValue([{
                    id: 10,
                    primaryEmployeeId: 20,
                    secondaryEmployeeId: null,
                }]),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    id: rawQueryCaseId,
                    branchId: rawQueryBranchId,
                    clientId: 1,
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    id: rawQueryCaseId,
                    branchId: rawQueryBranchId,
                    clientId: 1,
                }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.syncEndDateFromMirroredContract({
            branchId: rawQueryBranchId,
            clientId: 1,
            endDate: date("2026-07-20"),
            documentId: rawQueryDocumentId,
            detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
            detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
        })).resolves.toBe(false);

        const lockTables = transactionClient.$queryRaw.mock.calls
            .map(([query]) => (query as { strings?: string[] }).strings?.join(" ").toLowerCase() ?? "")
            .filter((query) => query.includes("for update"))
            .map((query) => query.match(/from\s+"?([a-z_]+)"?/)?.[1] ?? "unknown");
        expect(lockTables.slice(0, 7)).toEqual([
            "client",
            "employee",
            "service_record_case",
            "employee_schedule",
            "service_record_assignment",
            "service_record_day",
            "eformsign_doc",
        ]);
        expect(transactionClient.client.updateMany).not.toHaveBeenCalled();
    });

    it("does not let a stale mirror version update a client after the parent-row fence loses", async () => {
        const transactionClient = {
            $queryRaw: jest.fn().mockResolvedValue([]),
            client: { updateMany: jest.fn() },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        const ensureSpy = jest.spyOn(service, "ensureAllForClient");

        await expect(service.syncEndDateFromMirroredContract({
            branchId: rawQueryBranchId,
            clientId: 1,
            endDate: date("2026-07-20"),
            documentId: rawQueryDocumentId,
            detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
            detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
        })).resolves.toBe(false);

        expect(transactionClient.$queryRaw).toHaveBeenCalledTimes(1);
        const [fenceQuery] = transactionClient.$queryRaw.mock.calls[0] ?? [];
        const fenceSql = fenceQuery.strings.join(" ");
        expect(fenceSql).toMatch(/branch_id\s*=\s*::uuid/);
        expect(fenceQuery.text).toMatch(/\$\d+::uuid/);
        expect(fenceSql).toContain("permanent_purge_requested_at IS NULL");
        expect(fenceSql).toContain("file_type = 'document'");
        expect(fenceSql).toContain("file_type = 'audit_trail'");
        expect(transactionClient.client.updateMany).not.toHaveBeenCalled();
        expect(ensureSpy).not.toHaveBeenCalled();
    });

    it("does not persist a ready mirror when the client pointer belongs to a newer revision", async () => {
        const currentRevisionId = "77777777-7777-4777-8777-777777777777";
        const transactionClient = {
            $queryRaw: jest.fn().mockImplementation(async (query: { strings?: string[] }) => {
                const sql = query.strings?.join(" ") ?? "";
                if (sql.includes("detail_source_updated_date")) {
                    return [{
                        id: 7,
                        clientId: 1,
                        branchId: rawQueryBranchId,
                        serviceRecordCaseId: rawQueryCaseId,
                        revisionId: null,
                    }];
                }
                if (sql.includes("e_doc_id")) {
                    return [{ id: 1, eDocId: "newer-contract", branchId: rawQueryBranchId }];
                }
                if (sql.includes("current_revision_id")) {
                    return [{
                        id: rawQueryCaseId,
                        branchId: rawQueryBranchId,
                        clientId: 1,
                        currentRevisionId,
                        currentUsableRevisionId: currentRevisionId,
                        currentUsableDocumentVersion: 2,
                    }];
                }
                return [{ id: 7 }];
            }),
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({ id: 7 }),
            },
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: rawQueryBranchId,
                    eDocId: "newer-contract",
                }),
                updateMany: jest.fn(),
            },
            employee_schedule: { findMany: jest.fn().mockResolvedValue([]) },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    id: rawQueryCaseId,
                    branchId: rawQueryBranchId,
                    clientId: 1,
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    id: rawQueryCaseId,
                    branchId: rawQueryBranchId,
                    clientId: 1,
                }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        const persistSpy = jest.spyOn(
            service as unknown as { syncEndDateFromContractInTransaction: jest.Mock },
            "syncEndDateFromContractInTransaction",
        ).mockResolvedValue(undefined);

        await expect(service.syncEndDateFromMirroredContract({
            branchId: rawQueryBranchId,
            clientId: 1,
            endDate: date("2026-08-14"),
            documentId: rawQueryDocumentId,
            detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
            detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
        })).resolves.toBe(false);

        expect(persistSpy).not.toHaveBeenCalled();
        expect(transactionClient.client.updateMany).not.toHaveBeenCalled();
    });

    it("persists a ready mirrored contract only when the current pointer and legacy revision state agree", async () => {
        const transactionClient = {
            $queryRaw: jest.fn().mockImplementation(async (query: { strings?: string[] }) => {
                const sql = query.strings?.join(" ") ?? "";
                if (sql.includes("detail_source_updated_date")) {
                    return [{
                        id: 7,
                        clientId: 1,
                        branchId: rawQueryBranchId,
                        serviceRecordCaseId: rawQueryCaseId,
                        revisionId: null,
                    }];
                }
                if (sql.includes("e_doc_id")) {
                    return [{ id: 1, eDocId: rawQueryDocumentId, branchId: rawQueryBranchId }];
                }
                if (sql.includes("current_revision_id")) {
                    return [{
                        id: rawQueryCaseId,
                        branchId: rawQueryBranchId,
                        clientId: 1,
                        currentRevisionId: null,
                        currentUsableRevisionId: null,
                        currentUsableDocumentVersion: null,
                    }];
                }
                return [{ id: 7 }];
            }),
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({ id: 7 }),
            },
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: rawQueryBranchId,
                    eDocId: rawQueryDocumentId,
                }),
                updateMany: jest.fn(),
            },
            employee_schedule: { findMany: jest.fn().mockResolvedValue([]) },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    id: rawQueryCaseId,
                    branchId: rawQueryBranchId,
                    clientId: 1,
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    id: rawQueryCaseId,
                    branchId: rawQueryBranchId,
                    clientId: 1,
                }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        const persistSpy = jest.spyOn(
            service as unknown as { syncEndDateFromContractInTransaction: jest.Mock },
            "syncEndDateFromContractInTransaction",
        ).mockResolvedValue(undefined);

        await expect(service.syncEndDateFromMirroredContract({
            branchId: rawQueryBranchId,
            clientId: 1,
            endDate: date("2026-08-14"),
            documentId: rawQueryDocumentId,
            detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
            detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
        })).resolves.toBe(true);

        expect(persistSpy).toHaveBeenCalledTimes(1);
    });

    describe("voided contract fence under the document row lock (BJJ-439)", () => {
        /**
         * A complete-lock-surface transaction double (client / employee_schedule / service_record_case
         * delegates plus $queryRaw: `hasCompleteServiceRecordWriteLockSurface` is true). The locked
         * `eformsign_doc` select behaves like PostgreSQL for the `voided_at` predicate: a voided row
         * is returned only when the SQL does not filter it out, so a missing predicate is observable.
         */
        function lockSurfaceTransaction(options: { voided: boolean; mirrored: boolean }) {
            const documentRow = {
                id: 7,
                clientId: 1,
                branchId: rawQueryBranchId,
                serviceRecordCaseId: rawQueryCaseId,
                revisionId: null,
            };
            const $queryRaw = jest.fn().mockImplementation(async (query: { strings?: string[] }) => {
                const sql = query.strings?.join(" ") ?? "";
                if (sql.includes("FROM eformsign_doc") && sql.includes(options.mirrored ? "detail_source_updated_date" : "status_type NOT IN")) {
                    const filteredOut = options.voided && sql.includes("voided_at IS NULL");
                    return filteredOut ? [] : [documentRow];
                }
                if (sql.includes("e_doc_id")) {
                    return [{ id: 1, eDocId: rawQueryDocumentId, branchId: rawQueryBranchId }];
                }
                if (sql.includes("current_revision_id")) {
                    return [{
                        id: rawQueryCaseId,
                        branchId: rawQueryBranchId,
                        clientId: 1,
                        currentRevisionId: null,
                        currentUsableRevisionId: null,
                        currentUsableDocumentVersion: null,
                    }];
                }
                return [{ id: 7 }];
            });
            return {
                $queryRaw,
                eformsign_doc: { findFirst: jest.fn().mockResolvedValue({ id: 7 }) },
                client: {
                    findUnique: jest.fn().mockResolvedValue({ id: 1, branchId: rawQueryBranchId, eDocId: rawQueryDocumentId }),
                    updateMany: jest.fn(),
                },
                employee_schedule: { findMany: jest.fn().mockResolvedValue([]) },
                service_record_case: {
                    findMany: jest.fn().mockResolvedValue([{ babyId: null, id: rawQueryCaseId, branchId: rawQueryBranchId, clientId: 1 }]),
                    findUnique: jest.fn().mockResolvedValue({ id: rawQueryCaseId, branchId: rawQueryBranchId, clientId: 1 }),
                },
            };
        }

        function build(transactionClient: ReturnType<typeof lockSurfaceTransaction>) {
            const prisma = {
                $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                    callback(transactionClient)),
            };
            const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
            const persistSpy = jest.spyOn(
                service as unknown as { syncEndDateFromContractInTransaction: jest.Mock },
                "syncEndDateFromContractInTransaction",
            ).mockResolvedValue(undefined);
            return { service, persistSpy };
        }

        const currentParams = {
            branchId: rawQueryBranchId,
            clientId: 1,
            endDate: date("2026-10-30"),
            documentId: rawQueryDocumentId,
        };
        const mirroredParams = {
            ...currentParams,
            detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
            detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
        };

        it("syncEndDateFromCurrentContract filters voided_at in the locked document select and refuses a voided document", async () => {
            const transactionClient = lockSurfaceTransaction({ voided: true, mirrored: false });
            const { service, persistSpy } = build(transactionClient);

            await expect(service.syncEndDateFromCurrentContract(currentParams)).resolves.toBe(false);

            const documentLock = transactionClient.$queryRaw.mock.calls
                .map(([query]) => (query as { strings: string[] }).strings.join(" "))
                .find((sql) => sql.includes("FROM eformsign_doc") && sql.includes("FOR UPDATE"));
            expect(documentLock).toContain("voided_at IS NULL");
            expect(persistSpy).not.toHaveBeenCalled();
            expect(transactionClient.client.updateMany).not.toHaveBeenCalled();
        });

        it("syncEndDateFromCurrentContract still syncs the end date for a document that is not voided", async () => {
            const transactionClient = lockSurfaceTransaction({ voided: false, mirrored: false });
            const { service, persistSpy } = build(transactionClient);

            await expect(service.syncEndDateFromCurrentContract(currentParams)).resolves.toBe(true);

            expect(persistSpy).toHaveBeenCalledTimes(1);
        });

        it("syncEndDateFromMirroredContract filters voided_at in the locked document select and refuses a voided ready mirror", async () => {
            const transactionClient = lockSurfaceTransaction({ voided: true, mirrored: true });
            const { service, persistSpy } = build(transactionClient);

            await expect(service.syncEndDateFromMirroredContract(mirroredParams)).resolves.toBe(false);

            const documentLock = transactionClient.$queryRaw.mock.calls
                .map(([query]) => (query as { strings: string[] }).strings.join(" "))
                .find((sql) => sql.includes("detail_source_updated_date") && sql.includes("FOR UPDATE"));
            expect(documentLock).toContain("voided_at IS NULL");
            expect(persistSpy).not.toHaveBeenCalled();
            expect(transactionClient.client.updateMany).not.toHaveBeenCalled();
        });

        it("syncEndDateFromMirroredContract still syncs the end date for a ready mirror that is not voided", async () => {
            const transactionClient = lockSurfaceTransaction({ voided: false, mirrored: true });
            const { service, persistSpy } = build(transactionClient);

            await expect(service.syncEndDateFromMirroredContract(mirroredParams)).resolves.toBe(true);

            expect(persistSpy).toHaveBeenCalledTimes(1);
        });
    });

    it("completes a service-record case idempotently when every locked snapshot is in the completed set", async () => {
        const transactionClient = {
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({ serviceRecordCaseId: rawQueryCaseId }),
            },
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ id: rawQueryCaseId }])
                .mockResolvedValueOnce([lockedSnapshot()])
                .mockResolvedValueOnce([{ id: rawQueryCaseId }])
                .mockResolvedValueOnce([lockedSnapshot()]),
            service_record_case: {
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: rawQueryBranchId,
            documentId: rawQueryDocumentId,
            mirrorVersion: {
                detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
            },
        })).resolves.toBe(true);

        expect(transactionClient.$queryRaw).toHaveBeenCalledTimes(2);
        const [caseLockQuery] = transactionClient.$queryRaw.mock.calls[0];
        const [snapshotLockQuery] = transactionClient.$queryRaw.mock.calls[1];
        expect(caseLockQuery.strings.join(" ")).toContain("FROM service_record_case");
        expect(caseLockQuery.text.match(/\$\d+::uuid/g)).toHaveLength(2);
        expect(caseLockQuery.strings.join(" ")).toContain("FOR UPDATE");
        expect(snapshotLockQuery.strings.join(" ")).toContain("ORDER BY id ASC");
        expect(snapshotLockQuery.text.match(/\$\d+::uuid/g)).toHaveLength(2);
        expect(snapshotLockQuery.strings.join(" ")).toContain("FOR UPDATE");
        expect(snapshotLockQuery.strings.join(" ")).toContain("file_type = 'document'");
        expect(snapshotLockQuery.strings.join(" ")).toContain("file_type = 'audit_trail'");
        expect(transactionClient.service_record_case.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ status: SERVICE_RECORD_CASE_STATUS.DOCUMENTS_CREATED }),
            }),
        );

        transactionClient.service_record_case.updateMany.mockResolvedValue({ count: 0 });
        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: rawQueryBranchId,
            documentId: rawQueryDocumentId,
        })).resolves.toBe(false);

        expect(transactionClient.$queryRaw).toHaveBeenCalledTimes(4);
    });

    it("completes a revision-backed case only for its current usable revision and document version", async () => {
        const revisionId = "44444444-4444-4444-8444-444444444444";
        const documentVersion = 3;
        const transactionClient = {
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({
                    serviceRecordCaseId: rawQueryCaseId,
                    revisionId,
                    snapshotVersion: documentVersion,
                }),
            },
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{
                    id: rawQueryCaseId,
                    currentRevisionId: revisionId,
                    currentUsableRevisionId: revisionId,
                    currentUsableDocumentVersion: documentVersion,
                }])
                .mockResolvedValueOnce([lockedSnapshot({
                    revisionId,
                    snapshotVersion: documentVersion,
                })]),
            service_record_case: {
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: rawQueryBranchId,
            documentId: rawQueryDocumentId,
        })).resolves.toBe(true);

        const [caseLockQuery] = transactionClient.$queryRaw.mock.calls[0];
        expect(caseLockQuery.strings.join(" ")).toContain("current_revision_id");
        expect(caseLockQuery.strings.join(" ")).toContain("current_usable_revision_id");
        expect(caseLockQuery.strings.join(" ")).toContain("current_usable_document_version");
        expect(caseLockQuery.strings.join(" ")).not.toContain("form_version");
        const snapshotLockQuery = transactionClient.$queryRaw.mock.calls[1]![0] as unknown as { text: string };
        expect(snapshotLockQuery.text).toContain("newest_state.document_version IS DISTINCT FROM");
        expect(snapshotLockQuery.text).toContain("newer_initial.created_at");
        expect(transactionClient.service_record_case.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    id: rawQueryCaseId,
                    branchId: rawQueryBranchId,
                    status: SERVICE_RECORD_CASE_STATUS.DOCUMENTS_CREATED,
                }),
            }),
        );
    });

    it("ignores an incomplete older revision snapshot while completing the current usable version", async () => {
        const currentRevisionId = "44444444-4444-4444-8444-444444444444";
        const oldRevisionId = "55555555-5555-4555-8555-555555555555";
        const documentVersion = 4;
        const transactionClient = {
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({
                    serviceRecordCaseId: rawQueryCaseId,
                    revisionId: currentRevisionId,
                    snapshotVersion: documentVersion,
                }),
            },
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{
                    id: rawQueryCaseId,
                    currentRevisionId,
                    currentUsableRevisionId: currentRevisionId,
                    currentUsableDocumentVersion: documentVersion,
                }])
                .mockResolvedValueOnce([
                    lockedSnapshot({
                        id: 6,
                        documentId: "old-snapshot",
                        revisionId: oldRevisionId,
                        snapshotVersion: 3,
                        syncStatus: "partial",
                    }),
                    lockedSnapshot({
                        revisionId: currentRevisionId,
                        snapshotVersion: documentVersion,
                    }),
                ]),
            service_record_case: {
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: rawQueryBranchId,
            documentId: rawQueryDocumentId,
        })).resolves.toBe(true);

        expect(transactionClient.service_record_case.updateMany).toHaveBeenCalledTimes(1);
    });

    it("does not mutate the case for a stale revision callback after ownership moved forward", async () => {
        const oldRevisionId = "55555555-5555-4555-8555-555555555555";
        const currentRevisionId = "66666666-6666-4666-8666-666666666666";
        const transactionClient = {
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({
                    serviceRecordCaseId: rawQueryCaseId,
                    revisionId: oldRevisionId,
                    snapshotVersion: 3,
                }),
            },
            $queryRaw: jest.fn().mockResolvedValueOnce([{
                id: rawQueryCaseId,
                currentRevisionId,
                currentUsableRevisionId: currentRevisionId,
                currentUsableDocumentVersion: 4,
            }]),
            service_record_case: { updateMany: jest.fn() },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: rawQueryBranchId,
            documentId: rawQueryDocumentId,
        })).resolves.toBe(false);

        expect(transactionClient.$queryRaw).toHaveBeenCalledTimes(1);
        expect(transactionClient.service_record_case.updateMany).not.toHaveBeenCalled();
    });

    it("does not let a legacy callback complete a case with revision-linked snapshot evidence", async () => {
        const revisionId = "66666666-6666-4666-8666-666666666666";
        const transactionClient = {
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({
                    serviceRecordCaseId: rawQueryCaseId,
                    revisionId: null,
                    snapshotVersion: 3,
                }),
            },
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{
                    id: rawQueryCaseId,
                    currentRevisionId: null,
                    currentUsableRevisionId: null,
                    currentUsableDocumentVersion: null,
                }])
                .mockResolvedValueOnce([
                    lockedSnapshot(),
                    lockedSnapshot({
                        id: 8,
                        documentId: "revision-snapshot",
                        revisionId,
                        snapshotVersion: 3,
                    }),
                ]),
            service_record_case: { updateMany: jest.fn() },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: rawQueryBranchId,
            documentId: rawQueryDocumentId,
        })).resolves.toBe(false);

        expect(transactionClient.service_record_case.updateMany).not.toHaveBeenCalled();
    });

    it("does not lock snapshots when the case is absent or no longer awaits documents", async () => {
        const transactionClient = {
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({ serviceRecordCaseId: "case-1" }),
            },
            $queryRaw: jest.fn().mockResolvedValue([]),
            service_record_case: { updateMany: jest.fn() },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: "branch-1",
            documentId: "snapshot-062",
        })).resolves.toBe(false);

        expect(transactionClient.$queryRaw).toHaveBeenCalledTimes(1);
        expect(transactionClient.service_record_case.updateMany).not.toHaveBeenCalled();
    });

    it("does not include a permanently purged snapshot tombstone in lifecycle readiness", async () => {
        const transactionClient = {
            // purgeContent clears the service-record linkage before its purge
            // intent is cleared, so a tombstone cannot reveal a client through
            // this lifecycle path or affect case completion.
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue(null),
            },
            $queryRaw: jest.fn(),
            service_record_case: { updateMany: jest.fn() },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: "branch-1",
            documentId: "purged-snapshot",
        })).resolves.toBe(false);

        expect(transactionClient.eformsign_doc.findFirst).toHaveBeenCalledWith({
            where: expect.objectContaining({
                branchId: "branch-1",
                documentId: "purged-snapshot",
                documentKind: "service_record_snapshot",
                serviceRecordCaseId: { not: null },
            }),
            select: {
                serviceRecordCaseId: true,
                revisionId: true,
                snapshotVersion: true,
            },
        });
        expect(transactionClient.$queryRaw).not.toHaveBeenCalled();
        expect(transactionClient.service_record_case.updateMany).not.toHaveBeenCalled();
    });

    it("does not mutate a service-record case when the mirror generation fence is stale", async () => {
        const transactionClient = {
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({ serviceRecordCaseId: "case-1" }),
            },
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ id: "case-1" }])
                .mockResolvedValueOnce([lockedSnapshot({
                    detailSourceUpdatedDate: new Date("2026-07-30T01:02:00.000Z"),
                })]),
            service_record_case: { updateMany: jest.fn() },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: "branch-1",
            documentId: "snapshot-062",
            mirrorVersion: {
                detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
            },
        })).resolves.toBe(false);

        expect(transactionClient.$queryRaw).toHaveBeenCalledTimes(2);
        expect(transactionClient.service_record_case.updateMany).not.toHaveBeenCalled();
    });

    it("does not complete a case while a sibling snapshot is partial", async () => {
        const transactionClient = {
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({ serviceRecordCaseId: "case-1" }),
            },
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ id: "case-1" }])
                .mockResolvedValueOnce([
                    lockedSnapshot(),
                    lockedSnapshot({
                        id: 8,
                        documentId: "snapshot-partial",
                        syncStatus: "partial",
                    }),
                ]),
            service_record_case: { updateMany: jest.fn() },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: "branch-1",
            documentId: "snapshot-062",
            mirrorVersion: {
                detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
            },
        })).resolves.toBe(false);

        expect(transactionClient.service_record_case.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        ["missing document PDF", { hasCurrentDocumentPdf: false }],
        ["stale document PDF", { hasCurrentDocumentPdf: false }],
        ["missing audit-trail PDF", { hasCurrentAuditTrailPdf: false }],
        ["stale audit-trail PDF", { hasCurrentAuditTrailPdf: false }],
    ])("does not complete a case with a sibling snapshot that has a %s", async (_label, overrides) => {
        const transactionClient = {
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({ serviceRecordCaseId: "case-1" }),
            },
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ id: "case-1" }])
                .mockResolvedValueOnce([
                    lockedSnapshot(),
                    lockedSnapshot({ id: 8, documentId: "snapshot-sibling", ...overrides }),
                ]),
            service_record_case: { updateMany: jest.fn() },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: "branch-1",
            documentId: "snapshot-062",
            mirrorVersion: {
                detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
            },
        })).resolves.toBe(false);

        expect(transactionClient.service_record_case.updateMany).not.toHaveBeenCalled();
    });

    it("does not mutate a service-record case when a locked snapshot is pending purge", async () => {
        const transactionClient = {
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({ serviceRecordCaseId: "case-1" }),
            },
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([{ id: "case-1" }])
                .mockResolvedValueOnce([lockedSnapshot({
                    permanentPurgeRequestedAt: new Date("2026-07-30T01:02:00.000Z"),
                })]),
            service_record_case: { updateMany: jest.fn() },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.completeServiceRecordSnapshotIfReady({
            branchId: "branch-1",
            documentId: "snapshot-062",
            mirrorVersion: {
                detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
            },
        })).resolves.toBe(false);

        expect(transactionClient.service_record_case.updateMany).not.toHaveBeenCalled();
    });

    it("uses the same deterministic parent-row lock order for concurrent snapshot triggers", async () => {
        const snapshots = [
            lockedSnapshot({ id: 7, documentId: "snapshot-a" }),
            lockedSnapshot({ id: 8, documentId: "snapshot-b" }),
        ];
        const transactionClient = {
            eformsign_doc: {
                findFirst: jest.fn().mockResolvedValue({ serviceRecordCaseId: "case-1" }),
            },
            $queryRaw: jest.fn((query: { strings: string[] }) =>
                query.strings.join(" ").includes("FROM service_record_case")
                    ? Promise.resolve([{ id: "case-1" }])
                    : Promise.resolve(snapshots)),
            service_record_case: {
                updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await Promise.all([
            service.completeServiceRecordSnapshotIfReady({
                branchId: "branch-1",
                documentId: "snapshot-a",
            }),
            service.completeServiceRecordSnapshotIfReady({
                branchId: "branch-1",
                documentId: "snapshot-b",
            }),
        ]);

        expect(transactionClient.$queryRaw).toHaveBeenCalledTimes(4);
        const lockQueries = transactionClient.$queryRaw.mock.calls.map(([query]) => query.strings.join(" "));
        expect(lockQueries.filter((query) => query.includes("FROM service_record_case"))).toHaveLength(2);
        expect(lockQueries.filter((query) => query.includes("ORDER BY id ASC"))).toHaveLength(2);
        expect(lockQueries).toEqual(expect.arrayContaining([
            expect.stringContaining("FROM service_record_case"),
            expect.stringContaining("ORDER BY id ASC"),
        ]));
    });

    it("allows shortening the period while preserving saved rows outside it", async () => {
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-20"),
                    requiredSessionCount: 10,
                    days: [{ serviceDate: date("2026-07-12"), locked: false }],
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-20"),
                    requiredSessionCount: 10,
                    days: [{ serviceDate: date("2026-07-12"), locked: false }],
                }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.validatePeriodChange({
            clientId: 1,
            endDate: date("2026-07-11"),
        })).resolves.toBeNull();
    });

    it("allows shortening the period before a locked service day", async () => {
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-20"),
                    requiredSessionCount: 10,
                    days: [{ serviceDate: date("2026-07-12"), locked: true }],
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-20"),
                    requiredSessionCount: 10,
                    days: [{ serviceDate: date("2026-07-12"), locked: true }],
                }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.validatePeriodChange({ clientId: 1, endDate: date("2026-07-11") })).resolves.toBeNull();
    });

    it("does not allow clearing or reducing the contracted session count after recording starts", async () => {
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-20"),
                    requiredSessionCount: 10,
                    days: [{ serviceDate: date("2026-07-02"), locked: true }],
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-20"),
                    requiredSessionCount: 10,
                    days: [{ serviceDate: date("2026-07-02"), locked: true }],
                }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expectConflict(
            service.validatePeriodChange({ clientId: 1, duration: null }),
            "SERVICE_RECORD_DURATION_REQUIRED",
        );
        await expectConflict(
            service.validatePeriodChange({ clientId: 1, duration: 9 }),
            "SERVICE_RECORD_DURATION_CANNOT_DECREASE",
        );
    });

    it("rejects clearing the end date once sessions exist", async () => {
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-20"),
                    requiredSessionCount: 10,
                    days: [{ serviceDate: date("2026-07-02"), locked: true }],
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                    startDate: date("2026-07-01"),
                    endDate: date("2026-07-20"),
                    requiredSessionCount: 10,
                    days: [{ serviceDate: date("2026-07-02"), locked: true }],
                }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expectConflict(
            service.validatePeriodChange({ clientId: 1, endDate: null }),
            "SERVICE_RECORD_END_DATE_REQUIRED",
        );
    });

    it("allows a finalized record's dates to change but keeps its session count", async () => {
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ babyId: null,
                    status: SERVICE_RECORD_CASE_STATUS.DOCUMENTS_CREATED,
                    startDate: date("2026-09-07"),
                    endDate: date("2026-09-30"),
                    requiredSessionCount: 15,
                    days: [],
                }]),
                findUnique: jest.fn().mockResolvedValue({
                    status: SERVICE_RECORD_CASE_STATUS.DOCUMENTS_CREATED,
                    startDate: date("2026-09-07"),
                    endDate: date("2026-09-30"),
                    requiredSessionCount: 15,
                    days: [],
                }),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await expect(service.validatePeriodChange({ clientId: 1, endDate: date("2026-09-29") })).resolves.toBeNull();
        await expectConflict(
            service.validatePeriodChange({ clientId: 1, endDate: date("2026-09-29"), duration: 16 }),
            "SERVICE_RECORD_FINALIZED",
        );
        await expect(service.validatePeriodChange({
            clientId: 1,
            startDate: date("2026-09-07"),
            endDate: date("2026-09-30"),
            duration: 15,
        })).resolves.toBeNull();
    });

    it("completes four transferred service days while preserving outside rows", async () => {
        jest.useFakeTimers({ now: new Date("2026-09-08T00:00:00.000Z") });
        const record = {
            id: "case-1",
            status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
            startDate: date("2026-09-03"),
            endDate: date("2026-09-08"),
            requiredSessionCount: 4,
            finalizationDueAt: new Date("2026-09-08T11:00:00.000Z"),
            completedAt: null,
            momName: "산모",
            momBirth: "900101",
            babyName: "아기",
            babyBirth: "260701",
            deliveryType: "자연분만",
            babyWeight: "3.2",
            assignments: [{ schedule: { replaced: false } }],
            days: [
                ...["2026-09-03", "2026-09-04", "2026-09-07", "2026-09-08"]
                    .map((serviceDate, index) => ({
                        caseSessionIndex: index + 1,
                        serviceDate: date(serviceDate),
                        locked: true,
                        momApproval: "approved",
                    })),
                {
                    caseSessionIndex: 5,
                    serviceDate: date("2026-09-09"),
                    locked: true,
                    momApproval: "approved",
                },
            ],
        };
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue(singleCaseRows(record)),
                findUnique: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...record, ...data })),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await service.recompute("case-1");

        expect(prisma.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE,
                completedAt: expect.any(Date),
                requiredSessionCount: 4,
            }),
        }));
    });

    it("counts a submitted day at start minus three toward completion", async () => {
        jest.useFakeTimers({ now: new Date("2026-09-08T00:00:00.000Z") });
        const record = {
            id: "case-1",
            status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
            startDate: date("2026-09-03"),
            endDate: date("2026-09-08"),
            requiredSessionCount: 4,
            finalizationDueAt: new Date("2026-09-08T11:00:00.000Z"),
            completedAt: null,
            momName: "산모",
            momBirth: "900101",
            babyName: "아기",
            babyBirth: "260701",
            deliveryType: "자연분만",
            babyWeight: "3.2",
            assignments: [{ schedule: { replaced: false } }],
            days: [
                ...["2026-08-31", "2026-09-04", "2026-09-07", "2026-09-08"]
                    .map((serviceDate, index) => ({
                        caseSessionIndex: index + 1,
                        serviceDate: date(serviceDate),
                        locked: true,
                        momApproval: "approved",
                    })),
                {
                    caseSessionIndex: 5,
                    serviceDate: date("2026-09-09"),
                    locked: true,
                    momApproval: "approved",
                },
            ],
        };
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue(singleCaseRows(record)),
                findUnique: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...record, ...data })),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await service.recompute("case-1");

        expect(prisma.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE,
                completedAt: expect.any(Date),
                requiredSessionCount: 4,
            }),
        }));
    });

    it.each([
        {
            boundary: "start minus seven",
            serviceDates: ["2026-08-27", "2026-09-04", "2026-09-07", "2026-09-08"],
            completes: true,
        },
        {
            boundary: "end plus seven",
            serviceDates: ["2026-09-03", "2026-09-04", "2026-09-07", "2026-09-15"],
            completes: true,
        },
        {
            boundary: "start minus eight",
            serviceDates: ["2026-08-26", "2026-09-04", "2026-09-07", "2026-09-08"],
            completes: false,
        },
        {
            boundary: "end plus eight",
            serviceDates: ["2026-09-03", "2026-09-04", "2026-09-07", "2026-09-16"],
            completes: false,
        },
    ])("a locked, approved day at $boundary yields completion=$completes", async ({ serviceDates, completes }) => {
        jest.useFakeTimers({ now: new Date("2026-09-08T00:00:00.000Z") });
        const record = {
            id: "case-1",
            status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
            startDate: date("2026-09-03"),
            endDate: date("2026-09-08"),
            requiredSessionCount: 4,
            finalizationDueAt: new Date("2026-09-08T11:00:00.000Z"),
            completedAt: null,
            momName: "산모",
            momBirth: "900101",
            babyName: "아기",
            babyBirth: "260701",
            deliveryType: "자연분만",
            babyWeight: "3.2",
            assignments: [{ schedule: { replaced: false } }],
            days: serviceDates.map((serviceDate, index) => ({
                caseSessionIndex: index + 1,
                serviceDate: date(serviceDate),
                locked: true,
                momApproval: "approved",
            })),
        };
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue(singleCaseRows(record)),
                findUnique: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...record, ...data })),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await service.recompute("case-1");

        expect(prisma.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                status: completes
                    ? SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE
                    : SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                completedAt: completes ? expect.any(Date) : null,
                requiredSessionCount: 4,
            }),
        }));
    });

    it("uses the moved future end date before selecting an incomplete lifecycle status", async () => {
        jest.useFakeTimers({ now: new Date("2026-09-08T00:00:00.000Z") });
        const movedEndDate = date("2026-09-20");
        const staleDeadline = new Date("2026-09-01T11:00:00.000Z");
        const record = {
            id: "case-moved-future",
            status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE,
            startDate: date("2026-09-01"),
            endDate: movedEndDate,
            requiredSessionCount: 13,
            finalizationDueAt: staleDeadline,
            completedAt: null,
            momName: null,
            momBirth: null,
            babyName: null,
            babyBirth: null,
            deliveryType: null,
            babyWeight: null,
            assignments: [{ schedule: { replaced: false } }],
            days: [],
        };
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue(singleCaseRows(record)),
                findUnique: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...record, ...data })),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        const result = await service.recompute(record.id);
        const effectiveDeadline = getServiceRecordFinalizationDueAt(movedEndDate);

        expect(result.status).toBe(SERVICE_RECORD_CASE_STATUS.IN_PROGRESS);
        expect(prisma.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                finalizationDueAt: effectiveDeadline,
            }),
        }));
    });

    it("owns a root recompute transaction before deriving a writable status", async () => {
        const staleRecord = {
            id: "case-1",
            branchId: rawQueryBranchId,
            clientId: 1,
            status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
            startDate: date("2026-08-03"),
            endDate: date("2026-08-10"),
            requiredSessionCount: 1,
            finalizationDueAt: new Date("2026-08-10T11:00:00.000Z"),
            completedAt: null,
            momName: null,
            momBirth: null,
            babyName: null,
            babyBirth: null,
            deliveryType: null,
            babyWeight: null,
            assignments: [],
            days: [],
        };
        const freshRecord = {
            ...staleRecord,
            momName: "산모",
            momBirth: "900101",
            babyName: "아기",
            babyBirth: "260701",
            deliveryType: "자연분만",
            babyWeight: "3.2",
            assignments: [{ schedule: { replaced: false } }],
            days: [{
                caseSessionIndex: 1,
                serviceDate: date("2026-08-03"),
                locked: true,
                momApproval: "approved",
            }],
        };
        const transaction = {
            $queryRaw: jest.fn().mockResolvedValue([{ id: rawQueryCaseId }]),
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: rawQueryBranchId,
                }),
            },
            employee: {},
            employee_schedule: {
                findMany: jest.fn().mockResolvedValue([]),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue(singleCaseRows(freshRecord)),
                findUnique: jest.fn().mockResolvedValue(freshRecord),
                update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...freshRecord, ...data })),
            },
            service_record_assignment: {},
            service_record_day: {},
            eformsign_doc: {},
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transaction) => Promise<unknown>) =>
                callback(transaction)),
            service_record_case: {
                findMany: jest.fn().mockResolvedValue(singleCaseRows(staleRecord)),
                findUnique: jest.fn().mockResolvedValue(staleRecord),
                update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...staleRecord, ...data })),
            },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());

        await service.recompute(staleRecord.id);

        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        const lockQueries = transaction.$queryRaw.mock.calls
            .map(([query]) => (query as { strings?: string[] }).strings?.join(" ").toLowerCase() ?? "")
            .filter((query) => query.includes("for update"));
        expect(lockQueries[0]).toContain("from \"client\"");
        expect(transaction.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: SERVICE_RECORD_CASE_STATUS.READY_TO_FINALIZE }),
        }));
        expect(prisma.service_record_case.update).not.toHaveBeenCalled();
    });

    describe("branch calendar", () => {
        it("ensureForClient derives a new case N from the branch calendar, read fresh for the client's branch", async () => {
            // 2026-08-10..09-03 holds 18 business days; the branch closing on 08-12 leaves 17.
            const record = { id: "case-1" };
            const prisma = {
                client: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 1,
                        branchId: "branch-1",
                        startDate: date("2026-08-10"),
                        endDate: date("2026-09-03"),
                        duration: 15,
                        serviceStatus: "in_progress",
                        bookingConfirmedAt: date("2026-01-01"),
                        employeeSchedules: [],
                    }),
                    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                },
                service_record_case: {
                    findMany: jest.fn().mockResolvedValue([]),
                    findUnique: jest.fn().mockResolvedValue(null),
                    create: jest.fn().mockResolvedValue(record),
                    update: jest.fn().mockResolvedValue(record),
                },
                service_record_token: {
                    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
                },
            };
            const holidayCalendar = branchHolidayCalendar("2026-08-12");
            const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, holidayCalendar);
            jest.spyOn(service, "recompute").mockResolvedValue(record as never);

            await service.ensureForClient(1);

            expect(holidayCalendar.forBranch).toHaveBeenCalledWith("branch-1", { fresh: true });
            expect(prisma.service_record_case.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ requiredSessionCount: 17 }),
            }));
        });

        it("syncEndDateFromContract derives the duration from the branch calendar, loaded before the transaction opens", async () => {
            const transactionClient = {
                service_record_case: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue(null) },
                client: {
                    findUnique: jest.fn().mockResolvedValue({ startDate: date("2026-08-03"), duration: null }),
                    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                },
            };
            const prisma = {
                $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                    callback(transactionClient)),
            };
            const holidayCalendar = branchHolidayCalendar("2026-08-05");
            const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, holidayCalendar);
            jest.spyOn(service, "ensureAllForClient").mockResolvedValue([]);

            await service.syncEndDateFromContract({
                branchId: rawQueryBranchId,
                clientId: 1,
                endDate: date("2026-08-10"),
            });

            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(rawQueryBranchId, { fresh: true });
            expect((holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
                .toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]!);
            expect(transactionClient.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: { endDate: date("2026-08-10"), duration: 5 },
            }));
        });

        // Legacy case 2026-09-07..2026-09-29 (15 business days under the built-in
        // calendar; 추석 closes 09-24 and 09-25), stored N = 15.
        const legacyCase = () => ({
            id: "case-1",
            branchId: rawQueryBranchId,
            clientId: 1,
            status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
            startDate: date("2026-09-07"),
            endDate: date("2026-09-29"),
            requiredSessionCount: 15,
            finalizationDueAt: new Date("2026-09-29T11:00:00.000Z"),
            completedAt: null,
            momName: "산모",
            momBirth: "900101",
            babyName: "아기",
            babyBirth: "260701",
            deliveryType: "자연분만",
            babyWeight: "3.2",
            assignments: [{ schedule: { replaced: false } }],
            days: [],
        });

        it("recompute keeps a legacy case's N when only the branch calendar changed (holiday added, then removed)", async () => {
            const record = legacyCase();
            const persisted: Array<number | null> = [];
            const prisma = {
                service_record_case: {
                    findUnique: jest.fn().mockImplementation(async () => ({ ...record })),
                    update: jest.fn().mockImplementation(({ data }) => {
                        Object.assign(record, data);
                        persisted.push(record.requiredSessionCount);
                        return Promise.resolve({ ...record });
                    }),
                },
            };
            // The branch closes on 09-14: the period now holds 14 business days.
            const withHoliday = branchHolidayCalendar("2026-09-14");
            await new ServiceRecordLifecycleService(prisma as unknown as PrismaService, withHoliday)
                .recompute("case-1");
            // The holiday is removed again: the period holds 15 once more.
            const withoutHoliday = branchHolidayCalendar();
            await new ServiceRecordLifecycleService(prisma as unknown as PrismaService, withoutHoliday)
                .recompute("case-1");

            expect(persisted).toEqual([15, 15]);
        });

        it("recompute derives a null legacy N from the branch calendar", async () => {
            const record = { ...legacyCase(), requiredSessionCount: null as number | null };
            const prisma = {
                service_record_case: {
                    findMany: jest.fn().mockResolvedValue(singleCaseRows(record)),
                    findUnique: jest.fn().mockResolvedValue(record),
                    update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...record, ...data })),
                },
            };
            const holidayCalendar = branchHolidayCalendar("2026-09-14");
            await new ServiceRecordLifecycleService(prisma as unknown as PrismaService, holidayCalendar)
                .recompute("case-1");

            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(rawQueryBranchId, { fresh: true });
            expect(prisma.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ requiredSessionCount: 14 }),
            }));
        });

        const ensurePrisma = (clientEnd: string, existing: ReturnType<typeof legacyCase> | null) => {
            const record = { id: "case-1" };
            return {
                client: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 1, branchId: rawQueryBranchId, startDate: date("2026-09-07"),
                        endDate: date(clientEnd), duration: 15, serviceStatus: "in_progress", employeeSchedules: [],
                    }),
                    updateMany: jest.fn(),
                },
                service_record_case: {
                    findMany: jest.fn().mockResolvedValue(singleCaseRows(existing)),
                    findUnique: jest.fn().mockResolvedValue(existing),
                    create: jest.fn().mockResolvedValue(record),
                    update: jest.fn().mockResolvedValue(record),
                },
                service_record_token: { updateMany: jest.fn() },
            };
        };

        it("ensureForClient keeps a legacy case's N when only the branch calendar changed", async () => {
            const { id, branchId, clientId, startDate, endDate, requiredSessionCount, status } = legacyCase();
            const store = new SequenceStore({
                tables: {
                    client: [{ id: clientId, branchId, startDate, endDate, duration: 15, serviceStatus: "in_progress" }],
                    service_record_case: [{ id, branchId, clientId, startDate, endDate, requiredSessionCount, status, version: 2 }],
                },
            });
            const holidayCalendar = branchHolidayCalendar("2026-09-14");
            const service = new ServiceRecordLifecycleService(store as unknown as PrismaService, holidayCalendar);

            await expect(service.ensureForClient(clientId)).resolves.toMatchObject({ id, requiredSessionCount: 15 });
            expect(store.one("service_record_case", { id })).toMatchObject({ requiredSessionCount: 15, startDate, endDate, version: 2 });
        });

        it("ensureForClient caps a legacy case's N by the new period when the end date moves earlier", async () => {
            // 09-07..09-18 is ten business days; the branch closing on 09-14 leaves nine.
            const prisma = ensurePrisma("2026-09-18", legacyCase());
            const holidayCalendar = branchHolidayCalendar("2026-09-14");
            const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, holidayCalendar);
            jest.spyOn(service, "recompute").mockResolvedValue({ id: "case-1" } as never);

            await service.ensureForClient(1);

            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(rawQueryBranchId, { fresh: true });
            expect(prisma.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ requiredSessionCount: 9 }),
            }));
        });

        it("ensureForClient uses a calendar handed in by the caller instead of reading one", async () => {
            const prisma = ensurePrisma("2026-09-18", legacyCase());
            const holidayCalendar = branchHolidayCalendar();
            const handedIn = (await branchHolidayCalendar("2026-09-14").forBranch(rawQueryBranchId)) as never;
            const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, holidayCalendar);
            jest.spyOn(service, "recompute").mockResolvedValue({ id: "case-1" } as never);

            await service.ensureForClient(1, prisma as never, handedIn);

            expect(holidayCalendar.forBranch).not.toHaveBeenCalled();
            expect(prisma.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ requiredSessionCount: 9 }),
            }));
        });

        describe("calendar is read before the owning transaction opens", () => {
            /**
             * Wraps `ensurePrisma` in a root client whose `$transaction` runs the
             * callback against the same tables and flags the window in which the
             * transaction holds its pooled connection. The calendar service reads
             * through the root client, so any forBranch call inside that window
             * would need a second connection.
             */
            const transactional = (
                clientEnd: string,
                existing: ReturnType<typeof legacyCase> | null,
            ) => {
                const base = ensurePrisma(clientEnd, existing);
                const state = { open: false, forBranchWhileOpen: [] as boolean[] };
                const prisma = {
                    ...base,
                    employee_schedule: { findUnique: jest.fn().mockResolvedValue({ clientId: 1 }) },
                    $transaction: jest.fn(async (callback: (tx: typeof base) => Promise<unknown>) => {
                        state.open = true;
                        try {
                            return await callback({ ...base, employee_schedule: { findUnique: jest.fn().mockResolvedValue({ clientId: 1 }) } } as never);
                        } finally {
                            state.open = false;
                        }
                    }),
                };
                const holidayCalendar = branchHolidayCalendar("2026-09-14");
                (holidayCalendar.forBranch as jest.Mock).mockImplementation(async () => {
                    state.forBranchWhileOpen.push(state.open);
                    return createKrBusinessDayCalendar(
                        [...Object.values(KOREAN_HOLIDAY_CALENDAR).flat(), "2026-09-14"],
                        { version: "kr-db-test", supportedYears: Object.keys(KOREAN_HOLIDAY_CALENDAR).map(Number) },
                    );
                });
                const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, holidayCalendar);
                jest.spyOn(service, "recompute").mockResolvedValue({ id: "case-1" } as never);
                return { prisma, holidayCalendar, service, state };
            };

            it("ensureForClient resolves the calendar ahead of its own transaction and persists the same N", async () => {
                // 09-07..09-18 is ten business days; the branch closing on 09-14 leaves nine.
                const { prisma, holidayCalendar, service, state } = transactional("2026-09-18", legacyCase());

                await service.ensureForClient(1);

                expect(holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
                expect(holidayCalendar.forBranch).toHaveBeenCalledWith(rawQueryBranchId, { fresh: true });
                expect(state.forBranchWhileOpen).toEqual([false]);
                expect((holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
                    .toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]!);
                expect(prisma.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ requiredSessionCount: 9 }),
                }));
            });

            it("ensureForClient resolves the calendar ahead of the transaction for a brand-new case", async () => {
                const { holidayCalendar, service, state } = transactional("2026-09-18", null);

                await service.ensureForClient(1);

                expect(holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
                expect(state.forBranchWhileOpen).toEqual([false]);
            });

            it("ensureForSchedule resolves the calendar ahead of its own transaction", async () => {
                const { prisma, holidayCalendar, service, state } = transactional("2026-09-18", legacyCase());

                await service.ensureForSchedule(5);

                expect(holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
                expect(state.forBranchWhileOpen).toEqual([false]);
                expect((holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
                    .toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]!);
            });

            it("ensureForClient reads no calendar at all when the stored N is kept", async () => {
                const { holidayCalendar, service } = transactional("2026-09-29", legacyCase());

                await service.ensureForClient(1);

                expect(holidayCalendar.forBranch).not.toHaveBeenCalled();
            });

            it("ensureForClient warns, naming the call path, when a caller's transaction falls back to reading the calendar inside it", async () => {
                const { prisma, holidayCalendar, service } = transactional("2026-09-18", legacyCase());
                const warn = jest.spyOn((service as unknown as { logger: Logger }).logger, "warn")
                    .mockImplementation(() => undefined);

                await service.ensureForClient(1, prisma as never);

                expect(holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
                expect(warn).toHaveBeenCalledTimes(1);
                expect(warn.mock.calls[0]![0]).toEqual(expect.stringContaining("[CALENDAR_READ_INSIDE_TRANSACTION]"));
                expect(warn.mock.calls[0]![0]).toEqual(expect.stringContaining("clientId=1"));
                expect(warn.mock.calls[0]![0]).toEqual(expect.stringContaining("callPath="));
            });

            it("ensureForClient does not warn when the caller handed the calendar in or none is needed", async () => {
                const handedIn = (await branchHolidayCalendar("2026-09-14").forBranch(rawQueryBranchId)) as never;
                const withCalendar = transactional("2026-09-18", legacyCase());
                const warnWithCalendar = jest.spyOn(
                    (withCalendar.service as unknown as { logger: Logger }).logger,
                    "warn",
                ).mockImplementation(() => undefined);
                const keptCount = transactional("2026-09-29", legacyCase());
                const warnKeptCount = jest.spyOn(
                    (keptCount.service as unknown as { logger: Logger }).logger,
                    "warn",
                ).mockImplementation(() => undefined);

                await withCalendar.service.ensureForClient(1, withCalendar.prisma as never, handedIn);
                await keptCount.service.ensureForClient(1, keptCount.prisma as never);

                expect(warnWithCalendar).not.toHaveBeenCalled();
                expect(warnKeptCount).not.toHaveBeenCalled();
            });

            it("resolveCalendarBeforeTransaction judges the period the caller is about to write", async () => {
                // The client row still has no start date, as it does before the due-date
                // scheduler's transaction copies dueDate into it.
                const { prisma, holidayCalendar, service } = transactional("2026-09-18", null);
                prisma.client.findUnique.mockResolvedValue({
                    id: 1, branchId: rawQueryBranchId, startDate: null,
                    endDate: date("2026-09-18"), employeeSchedules: [],
                });

                await expect(service.resolveCalendarBeforeTransaction(1)).resolves.toBeUndefined();
                expect(holidayCalendar.forBranch).not.toHaveBeenCalled();

                await expect(service.resolveCalendarBeforeTransaction(1, { startDate: date("2026-09-07") }))
                    .resolves.toBeDefined();
                expect(holidayCalendar.forBranch).toHaveBeenCalledWith(rawQueryBranchId, { fresh: true });
            });

            it("ensureForClient reuses a calendar handed in by the caller and reads no other", async () => {
                const { holidayCalendar, service } = transactional("2026-09-18", legacyCase());
                const handedIn = (await branchHolidayCalendar("2026-09-14").forBranch(rawQueryBranchId)) as never;

                await service.ensureForClient(1, undefined, handedIn);

                expect(holidayCalendar.forBranch).not.toHaveBeenCalled();
            });
        });

        it("syncEndDateFromCurrentContract derives the duration from the branch calendar", async () => {
            const transactionClient = {
                service_record_case: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue(null) },
                client: {
                    findUnique: jest.fn().mockResolvedValue({ startDate: date("2026-08-03"), duration: null }),
                    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                },
            };
            const prisma = {
                $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                    callback(transactionClient)),
            };
            const holidayCalendar = branchHolidayCalendar("2026-08-05");
            const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, holidayCalendar);
            jest.spyOn(service, "ensureAllForClient").mockResolvedValue([]);

            await expect(service.syncEndDateFromCurrentContract({
                branchId: rawQueryBranchId,
                clientId: 1,
                endDate: date("2026-08-10"),
                documentId: rawQueryDocumentId,
            })).resolves.toBe(true);

            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(rawQueryBranchId, { fresh: true });
            expect((holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
                .toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]!);
            // 08-03..08-10 holds six business days; the branch closing on 08-05 leaves five.
            expect(transactionClient.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: { endDate: date("2026-08-10"), duration: 5 },
            }));
        });

        it("syncEndDateFromMirroredContract derives the duration from the branch calendar", async () => {
            const transactionClient = {
                $queryRaw: jest.fn().mockResolvedValue([{ id: 1 }]),
                service_record_case: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue(null) },
                client: {
                    findUnique: jest.fn().mockResolvedValue({ startDate: date("2026-08-03"), duration: null }),
                    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                },
            };
            const prisma = {
                $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                    callback(transactionClient)),
            };
            const holidayCalendar = branchHolidayCalendar("2026-08-05");
            const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, holidayCalendar);
            jest.spyOn(service, "ensureAllForClient").mockResolvedValue([]);

            await expect(service.syncEndDateFromMirroredContract({
                branchId: rawQueryBranchId,
                clientId: 1,
                endDate: date("2026-08-10"),
                documentId: rawQueryDocumentId,
                detailSourceUpdatedDate: new Date("2026-07-30T01:00:00.000Z"),
                detailSyncedAt: new Date("2026-07-30T01:01:00.000Z"),
            })).resolves.toBe(true);

            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(rawQueryBranchId, { fresh: true });
            expect((holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
                .toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]!);
            expect(transactionClient.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: { endDate: date("2026-08-10"), duration: 5 },
            }));
        });

        it("a root recompute reads the branch calendar before opening its owning transaction", async () => {
            const record = {
                id: "case-1",
                branchId: rawQueryBranchId,
                clientId: 1,
                status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
                startDate: date("2026-08-03"),
                endDate: date("2026-08-10"),
                requiredSessionCount: null,
                finalizationDueAt: new Date("2026-08-10T11:00:00.000Z"),
                completedAt: null,
                momName: null,
                momBirth: null,
                babyName: null,
                babyBirth: null,
                deliveryType: null,
                babyWeight: null,
                assignments: [],
                days: [],
            };
            const transaction = {
                $queryRaw: jest.fn().mockResolvedValue([{ id: rawQueryCaseId }]),
                client: { findUnique: jest.fn().mockResolvedValue({ id: 1, branchId: rawQueryBranchId }) },
                employee: {},
                employee_schedule: { findMany: jest.fn().mockResolvedValue([]) },
                service_record_case: {
                    findMany: jest.fn().mockResolvedValue(singleCaseRows(record)),
                    findUnique: jest.fn().mockResolvedValue(record),
                    update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...record, ...data })),
                },
                service_record_assignment: {},
                service_record_day: {},
                eformsign_doc: {},
            };
            const prisma = {
                $transaction: jest.fn((callback: (tx: typeof transaction) => Promise<unknown>) =>
                    callback(transaction)),
                service_record_case: { findMany: jest.fn().mockResolvedValue(singleCaseRows(record)), findUnique: jest.fn().mockResolvedValue(record) },
            };
            // 08-03..08-10 holds six business days; the branch closing on 08-05 leaves five.
            const holidayCalendar = branchHolidayCalendar("2026-08-05");
            const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, holidayCalendar);

            await service.recompute(record.id);

            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(rawQueryBranchId, { fresh: true });
            expect((holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
                .toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]!);
            expect(transaction.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ requiredSessionCount: 5 }),
            }));
        });
    });
});

describe("ServiceRecordLifecycleService client service days", () => {
    // 2026-12-14 (Mon)..2026-12-24 (Thu): nine weekdays, ten with Saturday 12-19.
    const START = "2026-12-14";
    const END = "2026-12-24";
    const saturdayOnly = { allowSaturdayService: true, allowSundayService: false, allowHolidayService: false };
    const weekdayOnly = { allowSaturdayService: false, allowSundayService: false, allowHolidayService: false };

    it.each([
        ["a Saturday-enabled client", saturdayOnly, 10],
        ["a default client", weekdayOnly, 9],
    ])("ensureForClient derives a new case N for %s from the client's service days", async (_label, flags, expected) => {
        const record = { id: "case-1" };
        const prisma = {
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1,
                    branchId: rawQueryBranchId,
                    startDate: date(START),
                    endDate: date(END),
                    duration: 10,
                    serviceStatus: "in_progress",
                    bookingConfirmedAt: date("2026-01-01"),
                    employeeSchedules: [],
                    ...flags,
                }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([]),
                findUnique: jest.fn().mockResolvedValue(null),
                create: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockResolvedValue(record),
            },
            service_record_token: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        jest.spyOn(service, "recompute").mockResolvedValue(record as never);

        await service.ensureForClient(1);

        expect(prisma.client.findUnique).toHaveBeenCalledWith(expect.objectContaining({
            select: expect.objectContaining({
                allowSaturdayService: true,
                allowSundayService: true,
                allowHolidayService: true,
            }),
        }));
        expect(prisma.service_record_case.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ requiredSessionCount: expected }),
        }));
    });

    it("ensureForClient applies the client's policy to a branch calendar handed in by the caller", async () => {
        const record = { id: "case-1" };
        const prisma = {
            client: {
                findUnique: jest.fn().mockResolvedValue({
                    id: 1, branchId: rawQueryBranchId, startDate: date(START), endDate: date(END), duration: 10,
                    serviceStatus: "in_progress", bookingConfirmedAt: date("2026-01-01"), employeeSchedules: [],
                    ...saturdayOnly,
                }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([]),
                findUnique: jest.fn().mockResolvedValue(null),
                create: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockResolvedValue(record),
            },
            service_record_token: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        };
        const holidayCalendar = createHolidayCalendarStub();
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, holidayCalendar);
        jest.spyOn(service, "recompute").mockResolvedValue(record as never);

        await service.ensureForClient(1, prisma as never, KR_BUILTIN_CALENDAR);

        expect(holidayCalendar.forBranch).not.toHaveBeenCalled();
        expect(prisma.service_record_case.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ requiredSessionCount: 10 }),
        }));
    });

    it.each([
        ["a Saturday-enabled client", saturdayOnly, 10],
        ["a default client", weekdayOnly, 9],
    ])("syncEndDateFromContract derives the duration for %s from the locked client's policy", async (_label, flags, expected) => {
        const transactionClient = {
            service_record_case: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue(null) },
            client: {
                findUnique: jest.fn().mockResolvedValue({ startDate: date(START), duration: null, ...flags }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const prisma = {
            $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
                callback(transactionClient)),
        };
        const service = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, createHolidayCalendarStub());
        const ensure = jest.spyOn(service, "ensureAllForClient").mockResolvedValue([]);

        await service.syncEndDateFromContract({ branchId: rawQueryBranchId, clientId: 1, endDate: date(END) });

        expect(transactionClient.client.findUnique).toHaveBeenCalledWith(expect.objectContaining({
            select: expect.objectContaining({ allowSaturdayService: true }),
        }));
        expect(transactionClient.client.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: { endDate: date(END), duration: expected },
        }));
        // The calendar handed on carries the same policy.
        const handedOn = ensure.mock.calls[0]![2]!;
        expect(handedOn.isBusinessDay("2026-12-19")).toBe(expected === 10);
    });

    it.each([
        ["a Saturday-enabled client", { client: saturdayOnly }, 10],
        ["a default client", { client: weekdayOnly }, 9],
        ["a case without a client row", { client: null }, 9],
    ])("recompute derives a null legacy N for %s from the client's service days", async (_label, clientPart, expected) => {
        const record = {
            id: "case-1",
            branchId: rawQueryBranchId,
            clientId: 1,
            status: SERVICE_RECORD_CASE_STATUS.IN_PROGRESS,
            startDate: date(START),
            endDate: date(END),
            requiredSessionCount: null as number | null,
            finalizationDueAt: new Date("2026-12-24T11:00:00.000Z"),
            completedAt: null,
            momName: "산모",
            momBirth: "900101",
            babyName: "아기",
            babyBirth: "260701",
            deliveryType: "자연분만",
            babyWeight: "3.2",
            assignments: [{ schedule: { replaced: false } }],
            days: [],
            ...clientPart,
        };
        const prisma = {
            service_record_case: {
                findMany: jest.fn().mockResolvedValue(singleCaseRows(record)),
                findUnique: jest.fn().mockResolvedValue(record),
                update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...record, ...data })),
            },
        };

        await new ServiceRecordLifecycleService(
            prisma as unknown as PrismaService,
            createHolidayCalendarStub(),
        ).recompute("case-1");

        expect(prisma.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ requiredSessionCount: expected }),
        }));
    });
});

describe("INITIAL chunk terminal outcome", () => {
    const revisionId = "44444444-4444-4444-8444-444444444444";
    function setup(options: {
        status?: string; step?: string; error?: string | null; documentStatus?: string;
        voidedAt?: Date | null; unlinked?: boolean; cas?: number; scope?: unknown; siblingTombstone?: boolean; superseded?: boolean;
        tombstoneSettled?: boolean;
    } = {}) {
        const state = {
            id: "state-1", generation: "generation-1", version: 2,
            workflowScope: options.scope ?? { generationKind: "INITIAL_FINALIZATION", requestKey: `service-record-initial-finalization:${revisionId}` },
            status: options.status ?? "processing", step: options.step ?? "documents_created", lastErrorCode: options.error ?? null,
        };
        const tx = {
            $queryRaw: jest.fn<Promise<unknown[]>, [Prisma.Sql]>()
                .mockResolvedValueOnce([{ caseId: rawQueryCaseId, revisionId, snapshotVersion: 3 }])
                .mockResolvedValueOnce([{ id: rawQueryCaseId, clientId: 7, version: 4, currentRevisionId: revisionId }])
                .mockResolvedValueOnce(options.superseded ? [] : [state])
                .mockResolvedValueOnce([
                    { documentId: rawQueryDocumentId, chunkIndex: 1, chunkCount: 2 },
                    { documentId: options.unlinked ? null : "sibling", chunkIndex: 2, chunkCount: 2 },
                ])
                .mockResolvedValueOnce([{ documentId: rawQueryDocumentId, statusType: options.documentStatus ?? "049", voidedAt: options.voidedAt ?? null,
                    tombstoneEvaluated: false, tombstoneSettled: options.tombstoneSettled ?? true },
                    ...(options.siblingTombstone ? [{ documentId: "sibling", statusType: "049", voidedAt: null,
                        tombstoneEvaluated: false, tombstoneSettled: options.tombstoneSettled ?? true }] : [])]),
            $executeRaw: jest.fn().mockImplementation(async (query: { strings: string[]; values: unknown[] }) => {
                if (options.cas === 0) return 0;
                if (query.strings.join("").includes("UPDATE service_record_revision_document_state")) {
                    state.status = "failed";
                    state.lastErrorCode = query.values[0] as string;
                }
                return 1;
            }),
        };
        const prisma = { $transaction: jest.fn((callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) };
        return { tx, prisma, state, service: new ServiceRecordLifecycleService(prisma as never, createHolidayCalendarStub()) };
    }
    const evaluate = (f: ReturnType<typeof setup>, deletedStatusBeforePurge?: string) => f.service.evaluateInitialSnapshotTerminalOutcome({
        branchId: rawQueryBranchId, documentId: rawQueryDocumentId,
        deletedDocuments: deletedStatusBeforePurge === undefined ? undefined : [{ documentId: rawQueryDocumentId, statusType: deletedStatusBeforePurge }],
    });
    const codes = (f: ReturnType<typeof setup>) => f.tx.$executeRaw.mock.calls.flatMap(([query]) =>
        query.values.includes(INITIAL_TOMBSTONE_EVALUATION_PREFIX) ? [] : [query.values[0]]);

    it("leaves a superseded INITIAL version untouched", async () => {
        const f = setup({ superseded: true });
        await expect(evaluate(f, "070")).resolves.toBe(false);
        const query = f.tx.$queryRaw.mock.calls[2]![0] as unknown as { text: string };
        expect(query.text).toContain("newer_initial.created_at");
        expect(f.tx.$executeRaw).not.toHaveBeenCalled();
    });
    it("fails an in-progress chunk after purge using captured status and clears case readiness", async () => {
        const f = setup();
        await expect(evaluate(f, "070")).resolves.toBe(true);
        expect(codes(f)).toEqual(["SERVICE_RECORD_REVISION_DOCUMENT_REJECTED", "SERVICE_RECORD_REVISION_DOCUMENT_REJECTED"]);
        const sql = f.tx.$executeRaw.mock.calls[1]![0].strings.join("");
        expect(sql).toContain("status = 'FINALIZATION_FAILED'");
        expect(sql).toContain("next_attempt_at = NULL");
        expect(sql).toContain("current_usable_revision_id = NULL");
        const documentSql = f.tx.$queryRaw.mock.calls[4]![0].strings.join("");
        expect(documentSql).toContain("chunk.revision_id = ");
        expect(documentSql).toContain("doc.branch_id = chunk.branch_id");
        expect(documentSql).toContain("doc.revision_id = chunk.revision_id");
        expect(documentSql).toContain("doc.revision_id IS NULL AND lower(btrim(doc.status_type");
        expect(f.tx.$executeRaw.mock.calls[2]![0].values).toContain(INITIAL_TOMBSTONE_EVALUATION_PREFIX);
    });
    it.each(["dispatch_authorized", "creating"])("defers a purged in-progress chunk while the state step is %s", async step => {
        const f = setup({ step });
        await expect(evaluate(f, "070")).resolves.toBe(false);
        expect(f.tx.$executeRaw).not.toHaveBeenCalled();
    });
    it("keeps a fully completed state completed even when a completed chunk is deleted", async () => {
        const f = setup({ status: "completed", step: "completed" });
        await expect(evaluate(f, "003")).resolves.toBe(false);
        expect(f.tx.$executeRaw).not.toHaveBeenCalled();
    });
    it.each(["processing", "manual_review", "failed"])("prioritizes captured completed deletion over %s, including missing chunks and absence proof", async status => {
        const f = setup({ status, error: status === "failed" ? "SERVICE_RECORD_INITIAL_PARTIAL_DISPATCH" : "JOB_CANCELLED_AFTER_DISPATCH", unlinked: true });
        await expect(evaluate(f, "003")).resolves.toBe(true);
        expect(codes(f)[0]).toBe("SERVICE_RECORD_INITIAL_COMPLETED_DOCUMENT_DELETED");
    });
    it("keeps completed-deletion evidence when another in-progress sibling is deleted", async () => {
        const f = setup({ status: "failed", error: "SERVICE_RECORD_INITIAL_COMPLETED_DOCUMENT_DELETED" });
        await expect(evaluate(f, "070")).resolves.toBe(false);
        expect(f.tx.$executeRaw).not.toHaveBeenCalled();
    });
    it("fails a post-dispatch cancellation only when every chunk is linked", async () => {
        const f = setup({ status: "manual_review", error: "JOB_CANCELLED_AFTER_DISPATCH" });
        await expect(evaluate(f, "070")).resolves.toBe(true);
        expect(codes(f)[0]).toBe("SERVICE_RECORD_REVISION_DOCUMENT_REJECTED");
    });
    it.each([{ unlinked: true, error: "JOB_CANCELLED_AFTER_DISPATCH" }, { error: "OTHER" }])("leaves unresolved manual review for U4 %#", async options => {
        const f = setup({ status: "manual_review", ...options });
        await expect(evaluate(f, "070")).resolves.toBe(false);
        expect(f.tx.$executeRaw).not.toHaveBeenCalled();
    });
    it("heals an uncaptured tombstone conservatively", async () => {
        const f = setup();
        await expect(evaluate(f)).resolves.toBe(true);
        expect(codes(f)[0]).toBe("SERVICE_RECORD_INITIAL_DELETED_STATUS_UNKNOWN");
    });
    it.each([
        { statusBeforePurge: "003", expectedCode: "SERVICE_RECORD_INITIAL_COMPLETED_DOCUMENT_DELETED" },
        { statusBeforePurge: undefined, expectedCode: "SERVICE_RECORD_INITIAL_DELETED_STATUS_UNKNOWN" },
        { statusBeforePurge: "070", expectedCode: "SERVICE_RECORD_REVISION_DOCUMENT_REJECTED" },
    ])("evaluates a deferred purge of a failed INITIAL with vendor status $statusBeforePurge", async ({ statusBeforePurge, expectedCode }) => {
        const originalCode = "SERVICE_RECORD_REVISION_DOCUMENT_REJECTED";
        const f = setup({ status: "failed", error: originalCode, documentStatus: " Doc_Delete " });
        await expect(evaluate(f, statusBeforePurge)).resolves.toBe(true);
        expect(f.state.lastErrorCode).toBe(expectedCode);
        if (expectedCode === originalCode) {
            expect(f.tx.$executeRaw).toHaveBeenCalledTimes(1);
            expect(f.tx.$executeRaw.mock.calls[0]![0].values).toContain(INITIAL_TOMBSTONE_EVALUATION_PREFIX);
        }
    });
    it.each(["049", "999"])("records unknown deletion without marking the tombstone evaluated for captured status %s", async statusBeforePurge => {
        const f = setup({ status: "failed", step: "failed", error: "SERVICE_RECORD_REVISION_DOCUMENT_REJECTED" });
        const expectedCode = "SERVICE_RECORD_INITIAL_DELETED_STATUS_UNKNOWN";

        await expect(evaluate(f, statusBeforePurge)).resolves.toBe(true);

        expect(f.state.lastErrorCode).toBe(expectedCode);
        expect(codes(f)).toEqual([expectedCode, expectedCode]);
        expect(f.tx.$executeRaw).toHaveBeenCalledTimes(2);
    });
    it("does not mark an unknown deleted sibling ready when a rejection is evaluated first", async () => {
        const f = setup({ documentStatus: "031", siblingTombstone: true });
        await expect(evaluate(f)).resolves.toBe(true);
        expect(codes(f)[0]).toBe("SERVICE_RECORD_INITIAL_DELETED_STATUS_UNKNOWN");
    });
    it.each(["070", "003"])("uses all captured batch deletion statuses when the sibling was %s", async statusType => {
        const f = setup({ siblingTombstone: true });
        await expect(f.service.evaluateInitialSnapshotTerminalOutcome({ branchId: rawQueryBranchId, documentId: rawQueryDocumentId,
            deletedDocuments: [{ documentId: rawQueryDocumentId, statusType: "070" }, { documentId: "sibling", statusType }],
        })).resolves.toBe(true);
        expect(codes(f)[0]).toBe(statusType === "003" ? "SERVICE_RECORD_INITIAL_COMPLETED_DOCUMENT_DELETED" : "SERVICE_RECORD_REVISION_DOCUMENT_REJECTED");
    });
    it.each([
        { documentStatus: "031", expected: "SERVICE_RECORD_REVISION_DOCUMENT_REJECTED" },
        { documentStatus: " DOC_REJECT_OUTSIDER ", expected: "SERVICE_RECORD_REVISION_DOCUMENT_REJECTED" },
        { documentStatus: "31", expected: "SERVICE_RECORD_REVISION_DOCUMENT_REJECTED" },
        { documentStatus: "070", voidedAt: new Date(), expected: "SERVICE_RECORD_REVISION_DOCUMENT_VOIDED" },
    ])("evaluates provider rejection/void independently of purge intent %#", async ({ expected, ...options }) => {
        const f = setup(options);
        await expect(evaluate(f)).resolves.toBe(true);
        expect(codes(f)[0]).toBe(expected);
    });
    it("ignores live or completed provider documents and non-INITIAL scopes", async () => {
        for (const options of [{ documentStatus: "070" }, { documentStatus: "003" }, { scope: { generationKind: "REVISION_SNAPSHOT" } }]) {
            const f = setup(options);
            await expect(evaluate(f)).resolves.toBe(false);
            expect(f.tx.$executeRaw).not.toHaveBeenCalled();
        }
    });
    it("does not rewrite a failed state when evaluated again", async () => {
        const f = setup();
        await expect(evaluate(f, "070")).resolves.toBe(true);
        f.tx.$queryRaw.mockResolvedValueOnce([{ caseId: rawQueryCaseId, revisionId, snapshotVersion: 3 }])
            .mockResolvedValueOnce([{ id: rawQueryCaseId, clientId: 7, version: 5, currentRevisionId: revisionId }])
            .mockResolvedValueOnce([f.state])
            .mockResolvedValueOnce([{ documentId: rawQueryDocumentId, chunkIndex: 1, chunkCount: 1 }])
            .mockResolvedValueOnce([{ documentId: rawQueryDocumentId, statusType: "049", voidedAt: null, tombstoneEvaluated: true }]);
        await expect(evaluate(f, "070")).resolves.toBe(false);
        expect(f.tx.$executeRaw).toHaveBeenCalledTimes(3);
    });
    it("throws on CAS loss and locks case, state, chunk then document", async () => {
        const f = setup({ cas: 0 });
        await expect(evaluate(f, "070")).rejects.toBeInstanceOf(ConflictException);
        const locks = f.tx.$queryRaw.mock.calls.map(([q]) => (q as { strings: string[] }).strings.join(" "));
        expect(locks[0]).not.toContain("FOR UPDATE");
        expect(locks[1]).toContain("FROM service_record_case");
        expect(locks[2]).toContain("FROM service_record_revision_document_state");
        expect(locks[3]).toContain("FROM service_record_snapshot_chunk");
        expect(locks[4]).toContain("FOR UPDATE OF doc");
    });
    it("sweeps terminal/tombstoned INITIAL candidates without inventing pre-delete status and respects its lease", async () => {
        const prisma = { $queryRaw: jest.fn().mockResolvedValue([
            { branchId: rawQueryBranchId, documentId: "old-tombstone" },
            { branchId: rawQueryBranchId, documentId: "other-terminal" },
        ]) };
        const service = new ServiceRecordLifecycleService(prisma as never, createHolidayCalendarStub());
        const evaluate = jest.spyOn(service, "evaluateInitialSnapshotTerminalOutcome").mockResolvedValue(true);
        const shouldContinue = jest.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
        await expect(service.healInitialSnapshotTerminalOutcomes({ branchId: rawQueryBranchId, shouldContinue })).resolves.toBe(1);
        expect(evaluate.mock.calls).toEqual([[{ branchId: rawQueryBranchId, documentId: "old-tombstone", fromSweep: true }]]);
        const query = prisma.$queryRaw.mock.calls[0]![0] as { strings: string[]; values: unknown[] };
        expect(query.strings.join("?")).toContain("doc.updated_date <= now() - (?::int * interval '1 millisecond')");
        expect(query.values).toContain(INITIAL_PROVIDER_SETTLE_MS);
        expect(query.strings.join(" ")).toContain("state.status IN ('processing', 'manual_review')");
        expect(query.strings.join(" ")).toContain("state.status = 'failed' AND state.last_error_code IN");
        expect(query.strings.join(" ")).toContain("chunk.last_error = ");
        expect(query.values).toContain(INITIAL_TOMBSTONE_EVALUATION_PREFIX);
        expect(query.values).toEqual(expect.arrayContaining(["049", "49", "doc_delete", "doc_reject_outsider"]));
        expect(query.strings.join(" ")).toContain("owner.current_revision_id = chunk.revision_id");
    });
    it.each([
        { status: "processing", settled: false, expectedHealed: false },
        { status: "processing", settled: true, expectedHealed: true },
        { status: "failed", settled: false, expectedHealed: false },
        { status: "failed", settled: true, expectedHealed: true },
    ])("rechecks a tombstone discovered by the sweep with $status and settled=$settled", async ({ status, settled, expectedHealed }) => {
        const f = setup({
            status, tombstoneSettled: settled,
            error: status === "failed" ? "SERVICE_RECORD_REVISION_DOCUMENT_REJECTED" : undefined,
        });
        const healed = await f.service.evaluateInitialSnapshotTerminalOutcome({
            branchId: rawQueryBranchId, documentId: rawQueryDocumentId, fromSweep: true,
        });

        const [query] = f.tx.$queryRaw.mock.calls[4]!;
        expect(query.sql).toMatch(/doc\.updated_date <= now\(\) - \(\?::int \* interval '1 millisecond'\)\s+AS "tombstoneSettled"/);
        expect(query.values).toContain(INITIAL_PROVIDER_SETTLE_MS);
        expect(healed).toBe(expectedHealed);
        expect(f.tx.$executeRaw).toHaveBeenCalledTimes(expectedHealed ? 2 : 0);
    });
    it("evaluates a just-deleted INITIAL tombstone immediately after the controller commits", async () => {
        const f = setup({ tombstoneSettled: false });

        await expect(evaluate(f, "070")).resolves.toBe(true);

        const [query] = f.tx.$queryRaw.mock.calls[4]!;
        expect(query.sql).toMatch(/\btrue\s+AS "tombstoneSettled"/);
        expect(query.sql).not.toMatch(/doc\.updated_date\s*<=\s*now\(\)/);
        expect(query.values).not.toContain(INITIAL_PROVIDER_SETTLE_MS);
        expect(f.state.lastErrorCode).toBe("SERVICE_RECORD_REVISION_DOCUMENT_REJECTED");
        expect(f.tx.$executeRaw).toHaveBeenCalledTimes(3);
    });
    it("defers a terminal sibling while a young tombstone awaits the post-commit evaluator", async () => {
        const f = setup({ documentStatus: "031", siblingTombstone: true, tombstoneSettled: false });
        await expect(f.service.evaluateInitialSnapshotTerminalOutcome({
            branchId: rawQueryBranchId, documentId: rawQueryDocumentId, fromSweep: true,
        })).resolves.toBe(false);
        expect(f.tx.$executeRaw).not.toHaveBeenCalled();
    });
});

describe("INITIAL completion-only pointer promotion", () => {
    const revisionId = "44444444-4444-4444-8444-444444444444";
    function setup(options: { state?: Record<string, unknown>; noState?: boolean; snapshotStatus?: string; pointerCas?: number; stateCas?: number } = {}) {
        const state = { id: "state-1", generation: "generation-1", version: 2,
            workflowScope: { generationKind: "INITIAL_FINALIZATION", requestKey: `service-record-initial-finalization:${revisionId}` },
            status: "processing", step: "documents_created", ...options.state };
        const tx = {
            eformsign_doc: { findFirst: jest.fn().mockResolvedValue({ serviceRecordCaseId: rawQueryCaseId, revisionId, snapshotVersion: 3 }) },
            $queryRaw: jest.fn().mockResolvedValueOnce([{ id: rawQueryCaseId, clientId: 7, version: 4,
                currentRevisionId: revisionId, currentUsableRevisionId: null, currentUsableDocumentVersion: null }])
                .mockResolvedValueOnce(options.noState ? [] : [state])
                .mockResolvedValueOnce([lockedSnapshot({ revisionId, snapshotVersion: 3, statusType: options.snapshotStatus ?? "003" })]),
            $executeRaw: jest.fn().mockResolvedValueOnce(options.pointerCas ?? 1).mockResolvedValueOnce(options.stateCas ?? 1),
            service_record_case: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        };
        const prisma = { $transaction: jest.fn((callback: (client: typeof tx) => Promise<unknown>) => callback(tx)) };
        return { tx, service: new ServiceRecordLifecycleService(prisma as never, createHolidayCalendarStub()) };
    }
    const complete = (f: ReturnType<typeof setup>) => f.service.completeServiceRecordSnapshotIfReady({ branchId: rawQueryBranchId, documentId: rawQueryDocumentId });
    it("atomically moves the usable pointer and completes state/case after all documents complete", async () => {
        const f = setup();
        await expect(complete(f)).resolves.toBe(true);
        const sql = f.tx.$executeRaw.mock.calls.map(([value]) => (value as { strings: string[] }).strings.join(" "));
        expect(sql[0]).toContain("SET current_usable_revision_id"); expect(sql[0]).toContain("version = version + 1");
        expect(sql[1]).toContain("status = 'completed', step = 'completed'");
        expect((f.tx.$queryRaw.mock.calls[1][0] as { strings: string[] }).strings.join(" ")).toContain("FOR UPDATE");
        expect(f.tx.service_record_case.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "COMPLETED" }) }));
    });
    it.each([
        { noState: true }, { state: { step: "dispatch_authorized" } }, { state: { status: "waiting_for_completion" } },
        { state: { workflowScope: { generationKind: "REVISION_SNAPSHOT" } } }, { snapshotStatus: "070" },
    ])("does not complete an unready INITIAL or an unpromoted REVISION_SNAPSHOT %#", async (options) => {
        const f = setup(options);
        await expect(complete(f)).resolves.toBe(false);
        expect(f.tx.$executeRaw).not.toHaveBeenCalled(); expect(f.tx.service_record_case.updateMany).not.toHaveBeenCalled();
    });
    it.each([{ pointerCas: 0 }, { stateCas: 0 }])("throws on a lost completion CAS %#", async (options) => {
        const f = setup(options);
        await expect(complete(f)).rejects.toBeInstanceOf(ConflictException);
        expect(f.tx.service_record_case.updateMany).not.toHaveBeenCalled();
    });
});

describe("ServiceRecordLifecycleService.syncFinalizedPeriods", () => {
    const branchId = "11111111-1111-4111-8111-111111111111";
    const setup = (status: string = SERVICE_RECORD_CASE_STATUS.COMPLETED) => {
        const assignment = {
            id: "assignment-1", startDate: date("2026-07-01"), endDate: date("2026-07-20"),
            schedule: { startDate: date("2026-07-01"), endDate: date("2026-07-16") },
        };
        const record = {
            id: "case-1", status, startDate: date("2026-07-01"), endDate: date("2026-07-20"), assignments: [assignment],
        };
        const tx = {
            client: { findFirst: jest.fn(async () => ({ startDate: date("2026-07-01"), endDate: date("2026-07-16") })) },
            service_record_case: {
                findMany: jest.fn(async ({ where }: { where: { status: { in: string[] } } }) =>
                    where.status.in.includes(record.status) ? [record] : []),
                update: jest.fn(async () => record),
            },
            service_record_assignment: { update: jest.fn(async () => assignment) },
            service_record_token: { updateMany: jest.fn(async () => ({ count: 0 })) },
        };
        const service = new ServiceRecordLifecycleService({} as unknown as PrismaService, createHolidayCalendarStub());
        return { tx, service };
    };

    it("moves a completed case, its assignments and its links to the client's new end date and keeps its status and N", async () => {
        const { tx, service } = setup();
        await service.syncFinalizedPeriods(1, tx as unknown as Prisma.TransactionClient, branchId);
        expect(tx.service_record_assignment.update).toHaveBeenCalledWith({
            where: { id: "assignment-1", branchId, serviceRecordCaseId: "case-1" },
            data: { startDate: date("2026-07-01"), endDate: date("2026-07-16") },
        });
        expect(tx.service_record_case.update).toHaveBeenCalledWith({
            where: { id: "case-1", branchId },
            data: {
                startDate: date("2026-07-01"),
                endDate: date("2026-07-16"),
                finalizationDueAt: expect.any(Date),
                version: { increment: 1 },
            },
        });
        expect(tx.service_record_token.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ branchId, serviceRecordCaseId: "case-1", active: true, revokedAt: null }),
        }));
    });

    it("leaves a case whose documents are still being generated alone", async () => {
        const { tx, service } = setup(SERVICE_RECORD_CASE_STATUS.FINALIZING);
        await service.syncFinalizedPeriods(1, tx as unknown as Prisma.TransactionClient, branchId);
        expect(tx.service_record_case.update).not.toHaveBeenCalled();
        expect(tx.service_record_assignment.update).not.toHaveBeenCalled();
    });
});
