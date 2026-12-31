import { Prisma } from "@prisma/client";
import { AdminServiceRecordService } from "application/services/admin-service-record.service";
import {
    DATE_EDITABLE_FINALIZED_STATUSES,
    IMMUTABLE_FINALIZATION_STATUSES,
    ServiceRecordLifecycleService,
} from "application/services/service-record-lifecycle.service";
import { isOutOfPeriodDay, ServiceRecordPeriodMismatchService } from "application/services/service-record-period-mismatch.service";
import {
    persistClientMessageAutomationIntent,
    persistScheduleMessageAutomationIntent,
} from "application/services/message-automation-intent-writer";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import type { IServiceRecordEditRepository, ServiceRecordEditSource } from "domain/repositories/service-record-edit.repository.interface";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";

jest.mock("application/services/message-automation-intent-writer", () => ({
    persistClientMessageAutomationIntent: jest.fn().mockResolvedValue(undefined),
    persistScheduleMessageAutomationIntent: jest.fn().mockResolvedValue(undefined),
}));

const branchId = "11111111-1111-4111-8111-111111111111";
const otherBranch = "22222222-2222-4222-8222-222222222222";
const caseId = "33333333-3333-4333-8333-333333333333";
const siblingId = "44444444-4444-4444-8444-444444444444";
const clientId = 42;
const date = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const clone = <T>(row: T): T => {
    if (row instanceof Date) return new Date(row.getTime()) as T;
    if (Array.isArray(row)) return row.map(clone) as T;
    if (row && typeof row === "object") return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, clone(value)])) as T;
    return row;
};
const day = (index: number, iso: string, overrides: Record<string, unknown> = {}) => ({
    id: `day-${index}`, branchId, serviceRecordCaseId: caseId, caseSessionIndex: index as number | null,
    sessionIndex: index + 10, locked: true, serviceDate: date(iso), periodMismatchKeptAt: null as Date | null,
    submittedAt: null as Date | null,
    scheduleId: 10, notes: "keep notes", ...overrides,
});
const plannedVector = (...dates: string[]) => dates.map((serviceDate, index) => ({
    sessionIndex: index + 1, serviceDate, originalDate: serviceDate,
    assignmentId: "assignment-10", scheduleId: 10, employeeId: 7, provenanceVersion: "revision-1",
}));
const plannedEnd = "2026-11-23";
const laterPlan = () => plannedVector("2026-11-09", "2026-11-10", "2026-11-11", "2026-11-16", plannedEnd);

function world(days = [day(1, "2026-11-06")]) {
    const order: string[] = [];
    const record = {
        id: caseId, branchId, clientId, babyId: null as string | null, status: "IN_PROGRESS", requiredSessionCount: 5 as number | null,
        startDate: date("2026-11-09") as Date | null, endDate: date("2026-11-13") as Date | null,
        finalizationDueAt: new Date("2026-11-13T11:00:00.000Z"), version: 3, assignments: [],
        plannedSessions: null as Prisma.JsonValue | null, currentRevisionId: null,
        currentUsableRevisionId: null, currentUsableDocumentVersion: null, completedAt: null as Date | null,
    };
    const records = [record];
    const babies: Array<{ id: string; ordinal: number; active: boolean; branchId: string; clientId: number }> = [];
    const client = {
        id: clientId, branchId, deletedAt: null, startDate: date("2026-11-09"), endDate: date("2026-11-13"),
        serviceStatus: "in_progress", bookingConfirmedAt: date("2026-11-01"), fetalConfirmation: "UNCONFIRMED",
        allowSaturdayService: false, allowSundayService: false, allowHolidayService: false,
    };
    const schedules = [{
        id: 10, branchId, clientId, primaryEmployeeId: 7, secondaryEmployeeId: null,
        startDate: date("2026-11-09"), endDate: date("2026-11-13"), replaced: false, terminatedAt: null,
    }];
    const tokens = [{ branchId, serviceRecordCaseId: caseId, active: true, revokedAt: null,
        expiresAt: date("2026-11-01") }];
    const whereMatches = (where: Record<string, unknown>, row: Record<string, unknown>): boolean =>
        Object.entries(where).every(([key, value]) => {
            if (key === "OR" && Array.isArray(value)) return value.some((condition) => whereMatches(condition, row));
            if (key === "AND" && Array.isArray(value)) return value.every((condition) => whereMatches(condition, row));
            if (value && typeof value === "object" && "in" in value) return (value.in as unknown[]).includes(row[key]);
            if (value && typeof value === "object" && "notIn" in value) return !(value.notIn as unknown[]).includes(row[key]);
            if (value && typeof value === "object" && "not" in value) return row[key] !== value.not;
            if (value && typeof value === "object" && "lt" in value) {
                return row[key] instanceof Date && (row[key] as Date).getTime() < (value.lt as Date).getTime();
            }
            if (key === "client" && value && typeof value === "object") {
                return row["clientId"] === clientId && whereMatches(value as Record<string, unknown>, client);
            }
            if (key === "serviceRecordCase" && value && typeof value === "object") {
                return records.some((record) => record.id === row["serviceRecordCaseId"]
                    && whereMatches(value as Record<string, unknown>, record));
            }
            if (key === "schedule" && value && typeof value === "object") {
                return schedules.some((schedule) => schedule.id === row["scheduleId"]
                    && whereMatches(value as Record<string, unknown>, schedule));
            }
            return row[key] === value;
        });
    const tx = {
        admin_audit_event: { findFirst: jest.fn().mockResolvedValue(null) },
        eformsign_doc: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
            const text = sql.strings.join("");
            const table = text.match(/FROM "([^"]+)"/)?.[1] ?? "unknown";
            order.push(`lock:${table}`);
            if (table === "service_record_case") return records.filter(({ id }) => id === sql.values[0]).map(({ id }) => ({ id }));
            return [{ id: clientId }];
        }),
        client: {
            findFirst: jest.fn(async ({ where }) => whereMatches(where, client) ? clone(client) : null),
            updateMany: jest.fn(async ({ data }) => { order.push("client"); Object.assign(client, data); return { count: 1 }; }),
        },
        client_baby: { findMany: jest.fn(async ({ where }) => clone(babies.filter((row) => whereMatches(where, row)))) },
        service_record_case: {
            findMany: jest.fn(async ({ where, take }) => clone(records.filter((row) => whereMatches(where, row)).slice(0, take))),
            findFirst: jest.fn(async ({ where }) => clone(records.find((row) => whereMatches(where, row)) ?? null)),
            findUnique: jest.fn(async () => clone(record)),
            update: jest.fn(async ({ where, data }) => {
                order.push("case");
                const target = records.find((row) => whereMatches(where, row));
                if (!target) throw new Error("Unknown case in fixture");
                const { version, ...fields } = data;
                Object.assign(target, fields);
                if (version) target.version += version.increment;
                return clone(target);
            }),
        },
        employee_schedule: {
            findMany: jest.fn(async () => clone(schedules)),
            findFirst: jest.fn().mockImplementation(async () => { order.push("overlap"); return null; }),
            updateMany: jest.fn(async ({ where, data }) => {
                order.push("schedule");
                schedules.filter((row) => whereMatches(where, row)).forEach((row) => Object.assign(row, data));
                return { count: 1 };
            }),
        },
        service_record_day: {
            findMany: jest.fn(async ({ where }) => clone(days.filter((row) => whereMatches(where, row)))),
            updateMany: jest.fn(async ({ where, data }) => {
                order.push("day");
                const matching = days.filter((row) => whereMatches(where, row));
                matching.forEach((row) => Object.assign(row, data));
                return { count: matching.length };
            }),
        },
        service_record_token: { updateMany: jest.fn(async ({ where, data }) => {
            const matching = tokens.filter((row) => whereMatches(where, row));
            matching.forEach((row) => Object.assign(row, data));
            return { count: matching.length };
        }) },
        message_trigger_rule: { upsert: jest.fn() }, message_trigger_job: { upsert: jest.fn() },
    };
    const recap = (row: typeof record) => {
        // Simulate legacy recapping; the endpoint must restore the original N.
        row.startDate = client.startDate;
        row.endDate = client.endDate;
        row.requiredSessionCount = 9;
        return clone(row);
    };
    const lifecycle = {
        ensureForClient: jest.fn(async () => {
            order.push("ensure");
            return IMMUTABLE_FINALIZATION_STATUSES.has(record.status) ? clone(record) : recap(record);
        }),
        ensureAllForClient: jest.fn(async () => {
            order.push("ensureAll");
            if (babies.length > 1 && record.babyId === null) return [clone(record)];
            return records.filter(({ babyId }) => babies.some(({ id, active }) => active && id === babyId))
                .map((row) => IMMUTABLE_FINALIZATION_STATUSES.has(row.status) || row.status === "MIGRATION_REVIEW_REQUIRED"
                    ? clone(row) : recap(row));
        }),
        recompute: jest.fn().mockResolvedValue(undefined),
        syncFinalizedPeriods: jest.fn(async () => { order.push("syncFinalized"); }),
    };
    const fence = { appendScheduleWriteFence: jest.fn(async () => { order.push("fence"); }) };
    const editRepository = { loadSourceInTransaction: jest.fn<Promise<ServiceRecordEditSource | null>,
        Parameters<IServiceRecordEditRepository["loadSourceInTransaction"]>>().mockResolvedValue(null) };
    const service = new ServiceRecordPeriodMismatchService(lifecycle as never, editRepository, fence as never);
    const params = { branchId, clientId, calendar: KR_BUILTIN_CALENDAR };
    const keep = (sessionIndexes = [1], branch = branchId) => service.keepInTransaction(tx as never, { ...params, branchId: branch, sessionIndexes });
    const fit = (branch = branchId) => service.fitInTransaction(tx as never, { ...params, branchId: branch }, { actor: "admin" });
    const triggers = {
        syncEmployeeAssignmentRulesForSchedule: jest.fn().mockImplementation(async () => { order.push("syncSchedule"); }),
        syncClientRulesForClient: jest.fn().mockImplementation(async () => { order.push("syncClient"); }),
    };
    const prisma = { $transaction: jest.fn(async (callback) => {
        const result = await callback(tx);
        order.push("commit");
        return result;
    }) };
    const holidayCalendar = createHolidayCalendarStub();
    const admin = new AdminServiceRecordService(prisma as never, {} as never, triggers as never, holidayCalendar, undefined, undefined, service);
    return { tokens, record, records, babies, client, days, schedules, tx, service, keep, fit, order, lifecycle, fence, admin, prisma, triggers, holidayCalendar, editRepository };
}

function household(days: ReturnType<typeof day>[], { unbound = false } = {}) {
    const w = world(days);
    w.client.fetalConfirmation = "CONFIRMED";
    w.babies.push({ id: "baby-1", ordinal: 1, active: true, branchId, clientId },
        { id: "baby-2", ordinal: 2, active: true, branchId, clientId });
    const sibling = { ...clone(w.record), id: siblingId, babyId: "baby-1", requiredSessionCount: 3 };
    if (!unbound) {
        w.record.babyId = "baby-2";
        w.records.unshift(sibling);
        w.tokens.push({ ...clone(w.tokens[0]!), serviceRecordCaseId: siblingId });
    }
    return { ...w, sibling };
}

const noWrites = (w: ReturnType<typeof world>) => {
    expect(w.tx.service_record_day.updateMany).not.toHaveBeenCalled();
    expect(w.tx.client.updateMany).not.toHaveBeenCalled();
    expect(w.tx.employee_schedule.updateMany).not.toHaveBeenCalled();
    expect(w.tx.service_record_case.update).not.toHaveBeenCalled();
    expect(w.tx.service_record_token.updateMany).not.toHaveBeenCalled();
    expect(w.fence.appendScheduleWriteFence).not.toHaveBeenCalled();
    expect(w.lifecycle.ensureForClient).not.toHaveBeenCalled();
    expect(persistClientMessageAutomationIntent).not.toHaveBeenCalled();
};

describe("ServiceRecordPeriodMismatchService", () => {
    beforeEach(() => jest.clearAllMocks());

    describe("provider projection fit", () => {
        function setup(twins = true) {
            const w = household([]);
            if (!twins) {
                w.records.shift();
                w.babies.length = 0;
                w.record.babyId = null;
                w.client.fetalConfirmation = "UNCONFIRMED";
            }
            const startDate = "2026-12-23";
            const endDate = "2026-12-30";
            for (const row of [w.client, ...w.records, ...w.schedules]) {
                row.startDate = date(startDate);
                row.endDate = date(endDate);
            }
            w.record.requiredSessionCount = 3;
            w.record.plannedSessions = plannedVector(startDate, "2026-12-24", "2026-12-29");
            w.sibling.plannedSessions = plannedVector(startDate, "2026-12-24", endDate);
            w.editRepository.loadSourceInTransaction.mockImplementation(async (_tx, _branch, target) => {
                const row = w.records.find(({ id }) => id === target.caseId)!;
                w.order.push(`readSource:${row.id}`);
                return {
                    caseId: row.id, caseVersion: row.version, startDate, endDate,
                    requiredSessionCount: row.requiredSessionCount, plannedSessions: row.plannedSessions,
                    client: { startDate, endDate },
                    sessions: w.days.filter(({ serviceRecordCaseId }) => serviceRecordCaseId === row.id)
                        .map((day) => ({ ...day, sessionIndex: day.caseSessionIndex, serviceDate: day.serviceDate.toISOString().slice(0, 10) })),
                    assignments: [{ id: "assignment-10", scheduleId: 10, employeeId: 7, startDate, endDate, replaced: false }],
                } as unknown as ServiceRecordEditSource;
            });
            const fit = () => w.service.fitInTransaction(w.tx as never, { branchId, clientId, caseId, calendar: KR_BUILTIN_CALENDAR },
                { actor: "provider", extendEndOnly: true });
            return { ...w, fit };
        }

        it("uses the later of the two locked twin projections", async () => {
            const w = setup();
            await expect(w.fit()).resolves.toMatchObject({ endDate: "2026-12-30", changed: false });
            expect(w.editRepository.loadSourceInTransaction.mock.calls).toEqual([
                [w.tx, branchId, { clientId, caseId }], [w.tx, branchId, { clientId, caseId: siblingId }],
            ]);
            expect(w.order.lastIndexOf("lock:service_record_case")).toBeLessThan(w.order.indexOf(`readSource:${caseId}`));
            noWrites(w);
        });

        it("uses a finalized twin's stored end as the floor without reprojecting it", async () => {
            const w = setup();
            w.sibling.status = "COMPLETED";
            w.sibling.endDate = date("2026-12-31");

            await expect(w.fit()).resolves.toMatchObject({ endDate: "2026-12-31", changed: true, scheduleIds: [10] });
            expect(w.editRepository.loadSourceInTransaction.mock.calls).toEqual([[w.tx, branchId, { clientId, caseId }]]);
            expect(w.client.endDate).toEqual(date("2026-12-31"));
        });

        it("uses a retired finalized twin's stored end in a singleton fit", async () => {
            const w = setup();
            w.babies[0]!.active = false;
            w.sibling.status = "COMPLETED";
            w.sibling.endDate = date("2026-12-31");

            await expect(w.fit()).resolves.toMatchObject({ endDate: "2026-12-31", changed: true, scheduleIds: [10] });

            expect(w.editRepository.loadSourceInTransaction.mock.calls).toEqual([[w.tx, branchId, { clientId, caseId }]]);
            expect(w.client.endDate).toEqual(date("2026-12-31"));
            expect(w.lifecycle.ensureAllForClient).not.toHaveBeenCalled();
        });

        it("extends for a late submit when the participant's projection is blocked", async () => {
            const w = setup(false);
            w.days.push(day(3, "2026-12-31", { employeeId: 7 }));

            await expect(w.fit()).resolves.toMatchObject({ endDate: "2026-12-31", changed: true, scheduleIds: [10] });
            expect(w.client.endDate).toEqual(date("2026-12-31"));
        });

        it("keeps the stored end when one twin's projection is blocked", async () => {
            const w = setup();
            w.record.plannedSessions = plannedVector("2026-12-23", "2026-12-24", "2026-12-28");
            w.sibling.plannedSessions = [];

            await expect(w.fit()).resolves.toMatchObject({ endDate: "2026-12-30", changed: false });
            noWrites(w);
        });

        it("shrinks the client, twin cases and schedule when both projections agree", async () => {
            const w = setup();
            w.sibling.plannedSessions = w.record.plannedSessions;
            w.tokens.forEach((token) => { token.expiresAt = date("2027-01-08"); });

            await expect(w.fit()).resolves.toMatchObject({ endDate: "2026-12-29", changed: true, scheduleIds: [10] });
            expect([w.client, ...w.records, ...w.schedules].map(({ endDate }) => endDate))
                .toEqual(Array(4).fill(date("2026-12-29")));
            expect(w.tokens.map(({ expiresAt }) => expiresAt)).toEqual(Array(2).fill(date("2027-01-08")));
        });

        it("does not write a provider projection that ends before the client start date", async () => {
            const w = setup(false);
            w.record.requiredSessionCount = 1;
            w.record.plannedSessions = plannedVector("2026-12-22");
            w.days.push(day(1, "2026-12-22", { employeeId: 7 }));
            w.schedules[0]!.endDate = date("2026-12-29");

            await expect(w.fit()).resolves.toEqual({
                startDate: "2026-12-23", endDate: "2026-12-30", changed: false, scheduleIds: [],
            });
            noWrites(w);
        });

        it("shrinks a provider projection that ends on the client start date", async () => {
            const w = setup(false);
            w.record.requiredSessionCount = 1;
            w.record.plannedSessions = plannedVector("2026-12-23");
            w.days.push(day(1, "2026-12-23", { employeeId: 7 }));

            await expect(w.fit()).resolves.toEqual({
                startDate: "2026-12-23", endDate: "2026-12-23", changed: true, scheduleIds: [10],
            });
            expect([w.client, w.record, ...w.schedules].map(({ endDate }) => endDate))
                .toEqual(Array(3).fill(date("2026-12-23")));
        });

        it("lets an admin fit the client to a case period earlier than the client's stored start", async () => {
            const w = setup(false);
            w.client.startDate = date("2026-12-31");
            w.client.endDate = date("2027-01-08");
            w.days.push(day(1, "2026-12-22"));

            await expect(w.service.fitInTransaction(w.tx as never, { branchId, clientId, caseId, calendar: KR_BUILTIN_CALENDAR },
                { actor: "admin" })).resolves.toEqual({
                startDate: "2026-12-22", endDate: "2026-12-30", changed: true, scheduleIds: [],
            });
            expect(w.client).toMatchObject({ startDate: date("2026-12-22"), endDate: date("2026-12-30") });
        });

        it.each([
            { state: "a locked session", locked: true, endDate: "2026-12-30", changed: false },
            { state: "only a draft", locked: false, endDate: "2026-12-29", changed: true },
        ])("fits when the migration-review twin has $state on the stored end", async ({ locked, endDate, changed }) => {
            const w = setup();
            w.sibling.status = "MIGRATION_REVIEW_REQUIRED";
            w.days.push(day(3, "2026-12-30", { serviceRecordCaseId: siblingId, locked }));

            await expect(w.fit()).resolves.toMatchObject({ endDate, changed });

            expect(w.editRepository.loadSourceInTransaction.mock.calls).toEqual([[w.tx, branchId, { clientId, caseId }]]);
            expect(w.lifecycle.ensureForClient).not.toHaveBeenCalled();
            expect([w.record, w.client, ...w.schedules].map((row) => row.endDate)).toEqual(Array(3).fill(date(endDate)));
        });

        it.each([
            { state: "locked", locked: true, submittedAt: null },
            { state: "submitted but unlocked", locked: false, submittedAt: date("2026-12-30") },
        ])("keeps the singleton end for a $state session of a retired baby", async ({ locked, submittedAt }) => {
            const w = setup();
            w.babies[0]!.active = false;
            w.days.push(day(3, "2026-12-30", { serviceRecordCaseId: siblingId, locked, submittedAt }));

            await expect(w.fit()).resolves.toMatchObject({ endDate: "2026-12-30", changed: false });

            expect(w.tx.service_record_case.findMany).not.toHaveBeenCalledWith(expect.objectContaining({
                select: expect.objectContaining({ plannedSessions: true }),
            }));
            expect(w.editRepository.loadSourceInTransaction.mock.calls).toEqual([[w.tx, branchId, { clientId, caseId }]]);
            noWrites(w);
        });

        it.each([
            { state: "locked", locked: true, submittedAt: null, endDate: "2026-12-30", changed: false },
            { state: "submitted but unlocked", locked: false, submittedAt: date("2026-12-30"), endDate: "2026-12-30", changed: false },
            { state: "a draft", locked: false, submittedAt: null, endDate: "2026-12-28", changed: true },
        ])("fits when a schedule's legacy session without a case id is $state", async ({ locked, submittedAt, endDate, changed }) => {
            const w = setup(false);
            w.record.plannedSessions = plannedVector("2026-12-23", "2026-12-24", "2026-12-28");
            w.days.push(day(3, "2026-12-30", { serviceRecordCaseId: null, caseSessionIndex: null, locked, submittedAt }));

            await expect(w.fit()).resolves.toMatchObject({ endDate, changed });
            expect([w.record, w.client, ...w.schedules].map((row) => row.endDate)).toEqual(Array(3).fill(date(endDate)));
        });

        it.each([
            { decision: "kept", periodMismatchKeptAt: date("2027-01-01"), endDate: "2026-12-30", changed: false },
            { decision: "unkept", periodMismatchKeptAt: null, endDate: "2026-12-31", changed: true },
        ])("fits the household with a $decision late session on the sibling", async ({ periodMismatchKeptAt, endDate, changed }) => {
            const w = setup();
            w.sibling.plannedSessions = null;
            w.days.push(day(3, "2026-12-31", { serviceRecordCaseId: siblingId, employeeId: 7, periodMismatchKeptAt }));

            await expect(w.fit()).resolves.toMatchObject({ endDate, changed });

            expect([w.client, ...w.records, ...w.schedules].map((row) => row.endDate)).toEqual(Array(4).fill(date(endDate)));
        });

        it("does not shrink a projection after an early target session is kept", async () => {
            const w = setup(false);
            w.record.plannedSessions = null;
            w.days.push(day(1, "2026-12-22", { employeeId: 7, periodMismatchKeptAt: date("2026-12-23") }));

            await expect(w.fit()).resolves.toMatchObject({ endDate: "2026-12-30", changed: false });

            noWrites(w);
        });

        it("keeps the admin fit end without reading the shorter projection", async () => {
            const w = setup(false);

            await expect(w.service.fitInTransaction(w.tx as never, { branchId, clientId, caseId, calendar: KR_BUILTIN_CALENDAR },
                { actor: "admin" })).resolves.toMatchObject({ endDate: "2026-12-30", changed: false });

            expect(w.editRepository.loadSourceInTransaction).not.toHaveBeenCalled();
            noWrites(w);
        });
    });

    it("provider fit does no writes when the locked client is terminated", async () => {
        const w = world([day(5, "2026-11-16")]);
        w.tx.client.findFirst.mockResolvedValueOnce({ ...w.client });
        w.client.serviceStatus = "terminated";
        const original = clone({ record: w.record, client: w.client, schedules: w.schedules });

        await expect(w.service.fitInTransaction(w.tx as never, { branchId, clientId, caseId, calendar: KR_BUILTIN_CALENDAR },
            { actor: "provider", extendEndOnly: true })).resolves.toEqual({
            startDate: "2026-11-09", endDate: "2026-11-13", changed: false, scheduleIds: [],
        });
        noWrites(w);
        expect(w.lifecycle.recompute).not.toHaveBeenCalled();
        expect(persistScheduleMessageAutomationIntent).not.toHaveBeenCalled();
        expect({ record: w.record, client: w.client, schedules: w.schedules }).toEqual(original);
    });

    it("admin fit still corrects a terminated client's period", async () => {
        const w = world();
        w.client.serviceStatus = "terminated";

        await expect(w.fit()).resolves.toMatchObject({ changed: true, startDate: "2026-11-06" });
        expect(w.fence.appendScheduleWriteFence).toHaveBeenCalled();
        expect(w.tx.client.updateMany).toHaveBeenCalled();
        expect(w.client.serviceStatus).toBe("terminated");
    });

    it("writes completed when fitting the period after all records are submitted", async () => {
        const completedAt = new Date("2026-12-08T03:00:00Z");
        const w = world([day(1, "2026-12-08")]);
        const originalPeriod = { startDate: date("2026-12-09"), endDate: date("2026-12-20") };
        Object.assign(w.record, originalPeriod, { completedAt, requiredSessionCount: 1 });
        Object.assign(w.client, originalPeriod, { serviceStatus: "active" });
        Object.assign(w.schedules[0]!, originalPeriod);
        jest.useFakeTimers({ now: new Date("2026-12-10T03:00:00Z") });
        try {
            await expect(w.fit()).resolves.toMatchObject({ changed: true, startDate: "2026-12-08", endDate: "2026-12-20" });
        } finally {
            jest.useRealTimers();
        }

        expect(w.tx.client.updateMany).toHaveBeenCalledWith({
            where: { id: clientId, branchId },
            data: { startDate: date("2026-12-08"), endDate: date("2026-12-20"), serviceStatus: "completed" },
        });
    });

    it("keeps overview indexes, scopes the write and preserves the first timestamp on retry", async () => {
        const w = world();
        await expect(w.keep()).resolves.toEqual({ keptSessionIndexes: [1] });
        const first = w.days[0]!.periodMismatchKeptAt;
        expect(first).toBeInstanceOf(Date);
        await w.keep();
        expect(w.days[0]!.periodMismatchKeptAt).toBe(first);
        expect(w.tx.service_record_day.updateMany).toHaveBeenCalledWith({
            where: { branchId, serviceRecordCaseId: caseId, id: { in: ["day-1"] }, periodMismatchKeptAt: null },
            data: { periodMismatchKeptAt: expect.any(Date) },
        });
        expect(w.tx.client.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        day(1, "2026-11-09"), day(1, "2026-11-13"),
        day(1, "2026-11-06", { locked: false }), day(0, "2026-11-06"), day(6, "2026-11-06"),
    ])("rejects an ineligible day atomically: %j", async (row) => {
        const w = world([row]);
        await expect(w.keep([row.caseSessionIndex!])).rejects.toMatchObject({ response: {
            code: "VALIDATION_FAILED", errors: [expect.objectContaining({ pointer: "/sessionIndexes" })],
        } });
        noWrites(w);
    });

    it.each([[], [1, 1], [1, 2], [0], [1.5]])("validates every requested index before writing: %j", async (...indexes) => {
        const w = world();
        await expect(w.keep(indexes)).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
        noWrites(w);
    });

    it("uses sessionIndex for a legacy null case index", async () => {
        const w = world([day(1, "2026-11-06", { caseSessionIndex: null, sessionIndex: 3 })]);
        await expect(w.keep([3])).resolves.toEqual({ keptSessionIndexes: [3] });
    });

    it.each(["2026-11-02", "2026-11-20"])("flags a session 7 days outside the period: %s", async (iso) => {
        const row = day(1, iso);
        const w = world([row]);
        expect(isOutOfPeriodDay(row, w.record, 5)).toBe(true);
        await expect(w.keep()).resolves.toEqual({ keptSessionIndexes: [1] });
    });

    it.each(["2026-11-01", "2026-11-21", "2026-12-21"])("does not flag a session 8 or more days outside the period: %s", async (iso) => {
        const row = day(1, iso);
        const w = world([row]);
        expect(isOutOfPeriodDay(row, w.record, 5)).toBe(false);
        await expect(w.keep()).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
        noWrites(w);
    });

    it.each(["keep", "fit"] as const)("returns 404 for another branch or missing case on %s", async (method) => {
        const w = world();
        await expect(method === "keep" ? w.keep([1], otherBranch) : w.fit(otherBranch))
            .rejects.toMatchObject({ response: { code: "RESOURCE_NOT_FOUND" } });
        w.tx.service_record_case.findFirst.mockResolvedValue(null);
        await expect(method === "keep" ? w.keep() : w.fit()).rejects.toMatchObject({ response: { code: "RESOURCE_NOT_FOUND" } });
        noWrites(w);
    });

    it.each(["keep", "fit"] as const)("returns 409 without writes if the locked target changes on %s", async (method) => {
        for (const target of ["case-missing", "case-replaced", "client-missing"] as const) {
            const w = world();
            if (target === "client-missing") {
                w.tx.client.findFirst.mockResolvedValueOnce(clone(w.client)).mockResolvedValueOnce(clone(w.client))
                    .mockResolvedValueOnce(null);
            } else {
                w.tx.service_record_case.findFirst.mockResolvedValueOnce(clone(w.record))
                    .mockResolvedValueOnce(target === "case-missing" ? null : { ...clone(w.record), id: "replacement-case" });
            }
            await expect(method === "keep" ? w.keep() : w.fit()).rejects.toMatchObject({
                status: 409, response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" },
            });
            noWrites(w);
            expect(w.lifecycle.recompute).not.toHaveBeenCalled();
            expect(persistScheduleMessageAutomationIntent).not.toHaveBeenCalled();
        }
    });

    it("refuses both writes while the documents are being generated", async () => {
        const w = world();
        w.record.status = "FINALIZING";
        await expect(w.keep()).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_FINALIZED" } });
        await expect(w.fit()).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_FINALIZED" } });
        noWrites(w);
    });

    it.each([...IMMUTABLE_FINALIZATION_STATUSES])("still refuses a provider fit on an immutable %s case", async (status) => {
        const w = world([day(5, "2026-11-16")]);
        w.record.status = status;
        await expect(w.service.fitInTransaction(w.tx as never, {
            branchId, clientId, caseId, calendar: KR_BUILTIN_CALENDAR,
        }, { actor: "provider", extendEndOnly: true }))
            .rejects.toMatchObject({ response: { code: "SERVICE_RECORD_FINALIZED" } });
        noWrites(w);
    });

    it.each([...DATE_EDITABLE_FINALIZED_STATUSES])("lets an admin keep or fit the period of a %s case", async (status) => {
        const kept = world();
        kept.record.status = status;
        await expect(kept.admin.keepPeriodMismatch(branchId, clientId, [1])).resolves.toEqual({ keptSessionIndexes: [1] });
        expect(kept.record.status).toBe(status);

        const fitted = world();
        fitted.record.status = status;
        await expect(fitted.admin.fitPeriodMismatch(branchId, clientId)).resolves.toEqual({ startDate: "2026-11-06", endDate: "2026-11-13" });
        expect(fitted.client).toMatchObject({ startDate: date("2026-11-06"), endDate: date("2026-11-13") });
        expect(fitted.record).toMatchObject({
            status, startDate: date("2026-11-06"), endDate: date("2026-11-13"), requiredSessionCount: 5,
        });
        // Lifecycle sync skips a finalized case, so its assignments follow the widened schedule here.
        expect(fitted.lifecycle.syncFinalizedPeriods).toHaveBeenCalledWith(clientId, fitted.tx, branchId);
        expect(fitted.order.indexOf("ensure")).toBeLessThan(fitted.order.indexOf("syncFinalized"));
    });

    it("recomputes finalizationDueAt and bumps version when an admin fits a non-household DOCUMENTS_CREATED case", async () => {
        const w = world([day(5, "2026-11-16")]);
        w.record.status = "DOCUMENTS_CREATED";
        const { startDate, endDate, version } = w.record;
        const lifecycle = new ServiceRecordLifecycleService(w.prisma as never, w.holidayCalendar);
        const periodsSeenBySync: Array<{ startDate: Date | null; endDate: Date | null }> = [];
        w.lifecycle.syncFinalizedPeriods.mockImplementationOnce(async () => {
            periodsSeenBySync.push({ startDate: w.record.startDate, endDate: w.record.endDate });
            await lifecycle.syncFinalizedPeriods(clientId, w.tx as never, branchId);
        });

        await expect(w.admin.fitPeriodMismatch(branchId, clientId)).resolves.toEqual({ startDate: "2026-11-09", endDate: "2026-11-16" });

        expect(periodsSeenBySync).toEqual([{ startDate, endDate }]);
        expect(w.record).toMatchObject({
            endDate: date("2026-11-16"), finalizationDueAt: new Date("2026-11-16T11:00:00.000Z"), version: version + 1,
        });
    });

    it("does not run the finalized sync for a case that is still open", async () => {
        const w = world();
        await w.fit();
        expect(w.lifecycle.syncFinalizedPeriods).not.toHaveBeenCalled();
    });

    it.each([
        [[day(1, "2026-11-06")], "2026-11-06", "2026-11-13", "2026-11-20T15:00:00.000Z"],
        [[day(5, "2026-11-16")], "2026-11-09", "2026-11-16", "2026-11-23T15:00:00.000Z"],
        [[day(1, "2026-11-06"), day(5, "2026-11-16")], "2026-11-06", "2026-11-16", "2026-11-23T15:00:00.000Z"],
    ] as const)("widens only the necessary boundaries without moving a session", async (rows, startDate, endDate, expectedExpiry) => {
        const w = world([...rows]);
        w.record.plannedSessions = [{ sessionIndex: 1, serviceDate: "2026-11-09" }];
        const beforeDays = clone(w.days);
        const beforePlan = clone(w.record.plannedSessions);
        await expect(w.fit()).resolves.toMatchObject({ startDate, endDate, changed: true });
        expect(w.client).toMatchObject({ startDate: date(startDate), endDate: date(endDate) });
        expect(w.record).toMatchObject({ startDate: date(startDate), endDate: date(endDate), requiredSessionCount: 5 });
        expect(w.schedules[0]).toMatchObject({ startDate: date(startDate), endDate: date(endDate) });
        expect(w.days).toEqual(beforeDays);
        expect(w.record.plannedSessions).toEqual(beforePlan);
        expect(w.tx.service_record_day.updateMany).not.toHaveBeenCalled();
        expect(w.lifecycle.recompute).toHaveBeenCalledWith(caseId, w.tx, expect.anything(), expect.objectContaining({ onFirstCompletion: expect.any(Function) }));
        expect(w.tx.service_record_token.updateMany).toHaveBeenCalledWith({
            where: { branchId, serviceRecordCaseId: caseId, active: true, revokedAt: null,
                expiresAt: { lt: new Date(expectedExpiry) } },
            data: { expiresAt: new Date(expectedExpiry) },
        });
        expect(persistClientMessageAutomationIntent).toHaveBeenCalledWith(w.tx, expect.objectContaining({ branchId, clientId }));
        expect(persistScheduleMessageAutomationIntent).toHaveBeenCalledWith(w.tx, expect.objectContaining({ branchId, clientId, scheduleId: 10 }));
    });

    it("keeps index 6 beyond the five-day period when the authoritative N is 7", async () => {
        const w = world([day(6, "2026-11-16")]);
        w.record.requiredSessionCount = 7;
        await expect(w.keep([6])).resolves.toEqual({ keptSessionIndexes: [6] });
    });

    it("fits index 6 beyond the five-day period when the authoritative N is 7", async () => {
        const w = world([day(6, "2026-11-16")]);
        w.record.requiredSessionCount = 7;
        await expect(w.fit()).resolves.toMatchObject({ endDate: "2026-11-16", changed: true });
        expect(w.record.requiredSessionCount).toBe(7);
        expect(w.client.endDate).toEqual(date("2026-11-16"));
    });

    it("keeps a reissued token's later expiry on a start-only fit", async () => {
        const w = world();
        const reissuedExpiry = date("2026-11-30");
        w.tokens[0]!.expiresAt = reissuedExpiry;
        await expect(w.fit()).resolves.toMatchObject({ startDate: "2026-11-06", endDate: "2026-11-13", changed: true });
        expect(w.tokens[0]!.expiresAt).toEqual(reissuedExpiry);
    });

    it("raises an earlier token expiry when fit widens the end", async () => {
        const w = world([day(5, "2026-11-16")]);
        await w.fit();
        expect(w.tokens[0]!.expiresAt).toEqual(new Date("2026-11-23T15:00:00.000Z"));
    });

    it("fits unkept dates only; a farther kept date is ignored", async () => {
        const kept = date("2026-11-01");
        const w = world([day(1, "2026-11-02", { periodMismatchKeptAt: kept }), day(2, "2026-11-06")]);
        await expect(w.fit()).resolves.toMatchObject({ startDate: "2026-11-06" });
        expect(w.days[0]!.periodMismatchKeptAt).toEqual(kept);
    });

    it.each([[], [day(1, "2026-11-09")], [day(1, "2026-11-06", { periodMismatchKeptAt: date("2026-11-01") })]])
        ("performs no writes or trigger work without an unkept mismatch: %j", async (...rows) => {
            const w = world(rows);
            await expect(w.admin.fitPeriodMismatch(branchId, clientId)).resolves.toEqual({ startDate: "2026-11-09", endDate: "2026-11-13" });
            noWrites(w);
            expect(w.triggers.syncClientRulesForClient).not.toHaveBeenCalled();
        });

    it("opens the admin fit transaction with an explicit budget", async () => {
        const w = world();
        await w.admin.fitPeriodMismatch(branchId, clientId);
        expect(w.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 5_000, timeout: 20_000 });
    });

    it.each(["startDate", "endDate"] as const)("treats missing %s as no out-of-period sessions", async (field) => {
        const w = world(); w.record[field] = null;
        await w.fit(); noWrites(w);
        await expect(w.keep()).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
    });

    it("preserves legacy N after lifecycle recapping", async () => {
        const w = world();
        await w.fit();
        expect(w.record.requiredSessionCount).toBe(5);
        expect(w.lifecycle.recompute).toHaveBeenCalledTimes(1);
    });

    it("does not cut the client when fitting restores a temporarily lowered legacy count", async () => {
        const w = world([day(6, "2026-11-16")]);
        w.record.requiredSessionCount = 7;
        Object.assign(w.client, {
            duration: 7, fullPrice: "700000", grant: "0", actualPrice: "700000",
            originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
        });
        w.lifecycle.ensureForClient.mockImplementationOnce(async () => w.tx.service_record_case.update({
            where: { id: caseId, branchId },
            data: { startDate: w.client.startDate, endDate: w.client.endDate, requiredSessionCount: 6 },
        }));

        await expect(w.fit()).resolves.toMatchObject({ endDate: "2026-11-16", changed: true });

        expect(w.record.requiredSessionCount).toBe(7);
        expect(w.tx.client.updateMany).toHaveBeenCalledTimes(1);
        expect(w.client).toMatchObject({
            duration: 7, fullPrice: "700000", grant: "0", actualPrice: "700000",
            originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
        });
    });

    it("reuses overview's derived total when legacy N is null", async () => {
        const w = world([day(5, "2026-11-16"), day(6, "2026-11-17")]);
        w.record.requiredSessionCount = null;
        await expect(w.keep([6])).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
        await expect(w.fit()).resolves.toMatchObject({ endDate: "2026-11-16" });
        expect(w.record.requiredSessionCount).toBe(5);
    });

    it("keeps the replacement caregiver's later start when fitting the outgoing caregiver's early date", async () => {
        const w = world();
        w.schedules[0]!.replaced = true;
        w.schedules[0]!.endDate = date("2026-11-10");
        w.schedules.push({ ...w.schedules[0]!, id: 11, replaced: false, primaryEmployeeId: 8, startDate: date("2026-11-10"), endDate: date("2026-11-13") });
        await w.fit();
        expect(w.schedules[0]!.startDate).toEqual(date("2026-11-06"));
        expect(w.schedules[1]!.startDate).toEqual(date("2026-11-10"));
        expect(w.schedules[0]!.endDate).toEqual(date("2026-11-10"));
        expect(w.lifecycle.ensureForClient).toHaveBeenCalledWith(clientId, w.tx, expect.anything(), expect.any(Function), { deferSessionCut: true });
    });

    it("copies the shared lock, overlap, fence, writes, lifecycle order, then syncs only after commit", async () => {
        const w = world();
        await w.admin.fitPeriodMismatch(branchId, clientId);
        expect(w.order).toEqual([
            "lock:client", "lock:employee", "lock:service_record_case", "lock:employee_schedule",
            "lock:service_record_assignment", "lock:service_record_day", "overlap", "fence", "schedule", "client",
            "ensure", "case", "case", "commit", "syncSchedule", "syncClient",
        ]);
        expect(w.triggers.syncEmployeeAssignmentRulesForSchedule).toHaveBeenCalledWith(branchId, 10, true);
        expect(w.triggers.syncClientRulesForClient).toHaveBeenCalledWith(branchId, clientId, false);
        expect(w.holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
    });

    it("surfaces the existing overlap conflict before any writes or sync", async () => {
        const w = world();
        w.tx.employee_schedule.findFirst.mockResolvedValue({ id: 999 } as never);
        await expect(w.admin.fitPeriodMismatch(branchId, clientId)).rejects.toMatchObject({ response: { code: "EMPLOYEE_SCHEDULE_OVERLAP" } });
        noWrites(w);
        expect(w.triggers.syncClientRulesForClient).not.toHaveBeenCalled();
    });

    it("does not sync when a transaction fails to commit", async () => {
        const w = world();
        w.prisma.$transaction.mockRejectedValue(new Error("commit failed"));
        await expect(w.admin.fitPeriodMismatch(branchId, clientId)).rejects.toThrow("commit failed");
        expect(w.triggers.syncClientRulesForClient).not.toHaveBeenCalled();
    });

    it("opens keep in the admin transaction with a fresh branch calendar", async () => {
        const w = world();
        await expect(w.admin.keepPeriodMismatch(branchId, clientId, [1])).resolves.toEqual({ keptSessionIndexes: [1] });
        expect(w.prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(w.holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
    });

    describe("extendEndOnly", () => {
        const fit = (w: ReturnType<typeof world>, extendEndOnly: boolean) => w.service.fitInTransaction(
            w.tx as never,
            { branchId, clientId, caseId, calendar: KR_BUILTIN_CALENDAR },
            { actor: extendEndOnly ? "provider" : "admin", extendEndOnly },
        );

        it("leaves a latched client unchanged when a late day would otherwise extend the period", async () => {
            const w = world([day(5, "2026-11-16")]);
            w.tx.admin_audit_event.findFirst.mockResolvedValue({ createdAt: new Date("2026-11-13") });

            await expect(fit(w, true)).resolves.toEqual({
                startDate: "2026-11-09", endDate: "2026-11-13", changed: false, scheduleIds: [],
            });
            noWrites(w);
            expect(w.tx.service_record_token.updateMany).not.toHaveBeenCalled();
        });

        it.each([true, false])("fits a single case with both mismatches (extendEndOnly=%s)", async (extendEndOnly) => {
            const w = world([day(1, "2026-11-06"), day(5, "2026-11-16")]);
            w.client.startDate = date("2026-11-10");
            w.schedules[0]!.startDate = date("2026-11-10");
            w.schedules.push({ ...w.schedules[0]!, id: 11, startDate: date("2026-11-11"), endDate: date("2026-11-12") });
            const expectedStart = extendEndOnly ? "2026-11-09" : "2026-11-06";
            const expectedClientStart = extendEndOnly ? "2026-11-10" : expectedStart;
            const beforeDays = clone(w.days);

            await expect(fit(w, extendEndOnly)).resolves.toEqual({
                startDate: expectedStart, endDate: "2026-11-16", changed: true, scheduleIds: [10],
            });
            expect(w.record).toMatchObject({ startDate: date(expectedStart), endDate: date("2026-11-16"), requiredSessionCount: 5 });
            expect(w.client).toMatchObject({ startDate: date(expectedClientStart), endDate: date("2026-11-16") });
            expect(w.schedules).toMatchObject([
                { startDate: date(expectedClientStart), endDate: date("2026-11-16") },
                { startDate: date("2026-11-11"), endDate: date("2026-11-12") },
            ]);
            expect(w.days).toEqual(beforeDays);
        });

        it.each([
            { oldHouseholdEnd: "2026-11-13", newHouseholdEnd: "2026-11-16", scheduleIds: [10] },
            { oldHouseholdEnd: "2026-11-20", newHouseholdEnd: "2026-11-20", scheduleIds: [] },
        ])("recomputes from the new case end when the client and schedule ended on $oldHouseholdEnd", async ({ oldHouseholdEnd, newHouseholdEnd, scheduleIds }) => {
            const w = world([day(5, "2026-11-16")]);
            w.client.endDate = date(oldHouseholdEnd);
            w.schedules[0]!.endDate = date(oldHouseholdEnd);
            w.lifecycle.recompute.mockImplementation(async () => {
                expect(w.record.endDate).toEqual(date("2026-11-16"));
                w.order.push("recompute");
            });

            await expect(fit(w, true)).resolves.toEqual({
                startDate: "2026-11-09", endDate: "2026-11-16", changed: true, scheduleIds,
            });
            expect(w.record.endDate).toEqual(date("2026-11-16"));
            expect(w.client.endDate).toEqual(date(newHouseholdEnd));
            expect(w.schedules[0]!.endDate).toEqual(date(newHouseholdEnd));
            expect(w.lifecycle.recompute).toHaveBeenCalledTimes(1);
            expect(w.lifecycle.recompute).toHaveBeenCalledWith(caseId, w.tx, expect.anything(), expect.objectContaining({ onFirstCompletion: expect.any(Function) }));
            expect(w.order.at(-1)).toBe("recompute");
        });

        it.each([
            { reason: "a before-start session", session: day(1, "2026-11-06") },
            { reason: "a kept after-end session", session: day(5, "2026-11-16", { periodMismatchKeptAt: date("2026-11-17") }) },
        ])("leaves the period unchanged with $reason", async ({ session }) => {
            const w = world([session]);
            await expect(fit(w, true)).resolves.toEqual({
                startDate: "2026-11-09", endDate: "2026-11-13", changed: false, scheduleIds: [],
            });
            noWrites(w);
            expect(w.lifecycle.recompute).not.toHaveBeenCalled();
            expect(persistScheduleMessageAutomationIntent).not.toHaveBeenCalled();
        });

        it("extends a case that has an end date and no start date", async () => {
            const w = world([day(5, "2026-11-16")]);
            w.record.startDate = null;
            await expect(fit(w, true)).resolves.toMatchObject({ startDate: null, endDate: "2026-11-16" });
            expect(w.record.startDate).toBeNull();
            expect(w.client.startDate).toEqual(date("2026-11-09"));
            expect(w.schedules[0]!.startDate).toEqual(date("2026-11-09"));
        });
    });

    describe("planned end candidates", () => {
        const fit = (w: ReturnType<typeof world>, extendEndOnly = false) => w.service.fitInTransaction(
            w.tx as never, { branchId, clientId, caseId, calendar: KR_BUILTIN_CALENDAR }, { actor: extendEndOnly ? "provider" : "admin", extendEndOnly },
        );
        const lateDate = "2026-11-16";
        const unchanged = { startDate: "2026-11-09", endDate: "2026-11-13", changed: false, scheduleIds: [] };
        const extended = { ...unchanged, endDate: plannedEnd, changed: true, scheduleIds: [10] };

        describe.each([true, false])("extendEndOnly=%s", (extendEndOnly) => {
            it("ends at the last planned date instead of an earlier late submitted date", async () => {
                const w = world([day(4, lateDate)]);
                w.record.plannedSessions = laterPlan();
                const expiry = new Date("2026-11-30T15:00:00.000Z");

                await expect(fit(w, extendEndOnly)).resolves.toEqual(extended);

                const endDate = date(plannedEnd);
                expect(w.client.endDate).toEqual(endDate);
                expect(w.schedules[0]!.endDate).toEqual(endDate);
                expect(w.tx.service_record_case.update).toHaveBeenCalledWith({
                    where: { id: caseId, branchId }, data: expect.objectContaining({ endDate }),
                });
                expect(w.tx.service_record_case.update).toHaveBeenCalledWith({
                    where: { id: caseId, branchId }, data: { requiredSessionCount: 5 },
                });
                expect(w.record.requiredSessionCount).toBe(5);
                expect(w.tx.service_record_token.updateMany).toHaveBeenCalledWith({
                    where: { branchId, serviceRecordCaseId: caseId, active: true, revokedAt: null, expiresAt: { lt: expiry } },
                    data: { expiresAt: expiry },
                });
                expect(w.tokens[0]!.expiresAt).toEqual(expiry);
            });

            it("extends to the last planned date without a submitted mismatch", async () => {
                const w = world([day(1, "2026-11-09")]);
                w.record.plannedSessions = laterPlan();

                await expect(fit(w, extendEndOnly)).resolves.toEqual(extended);
            });
        });

        describe.each([
            { lastDate: "2026-11-13", reason: "on the stored end" },
            { lastDate: "2026-11-12", reason: "before the stored end" },
        ])("a plan ending $reason", ({ lastDate }) => {
            const plan = plannedVector("2026-11-06", "2026-11-09", "2026-11-10", "2026-11-11", lastDate);

            it("does not trigger writes without a late submit", async () => {
                const w = world([]);
                w.record.plannedSessions = plan;

                await expect(fit(w)).resolves.toEqual(unchanged);
                noWrites(w);
            });

            it("leaves the late submitted date as the new end", async () => {
                const w = world([day(5, lateDate)]);
                w.record.plannedSessions = plan;

                await expect(fit(w)).resolves.toEqual({ ...extended, endDate: lateDate });
            });
        });

        it.each([
            { reason: "an incomplete vector", plannedSessions: plannedVector("2026-11-09", "2026-11-10", lateDate, plannedEnd), requiredSessionCount: 5 },
            { reason: "no stored plan", plannedSessions: null, requiredSessionCount: 5 },
            { reason: "a null session count", plannedSessions: laterPlan(), requiredSessionCount: null },
        ])("does not fit a record with $reason", async ({ plannedSessions, requiredSessionCount }) => {
            const w = world([]);
            Object.assign(w.record, { plannedSessions, requiredSessionCount });

            await expect(fit(w)).resolves.toEqual(unchanged);
            noWrites(w);
        });

        it("does not widen the start on a manual fit even when the first planned session is earlier", async () => {
            const w = world([]);
            w.record.plannedSessions = plannedVector("2026-11-06", "2026-11-10", "2026-11-11", lateDate, plannedEnd);

            await expect(fit(w)).resolves.toEqual(extended);
            for (const owner of [w.record, w.client, w.schedules[0]!]) {
                expect(owner.startDate).toEqual(date("2026-11-09"));
            }
        });

        it("uses the plan when a new late submit follows a keep decision", async () => {
            const kept = day(5, "2026-11-18", { periodMismatchKeptAt: date("2026-11-19") });
            const w = world([kept, day(4, lateDate)]);
            w.record.plannedSessions = laterPlan();

            await expect(fit(w, true)).resolves.toEqual(extended);
            expect(w.days[0]?.periodMismatchKeptAt).toEqual(date("2026-11-19"));
            expect(w.tx.service_record_day.updateMany).not.toHaveBeenCalled();
        });
    });

    describe("household period fit", () => {
        const fit = (w: ReturnType<typeof world>, extendEndOnly = false) => w.service.fitInTransaction(
            w.tx as never, { branchId, clientId, caseId, calendar: KR_BUILTIN_CALENDAR }, { actor: extendEndOnly ? "provider" : "admin", extendEndOnly },
        );
        const expectPeriod = (w: ReturnType<typeof world>, startDate: string, endDate: string) => {
            const period = { startDate: date(startDate), endDate: date(endDate) };
            expect(w.client).toMatchObject(period);
            expect(w.schedules[0]).toMatchObject(period);
            expect(w.tx.service_record_case.update).toHaveBeenCalledWith({
                where: { id: caseId, branchId }, data: expect.objectContaining(period),
            });
        };
        const expectUnchanged = async (w: ReturnType<typeof household>, extendEndOnly = false) => {
            await expect(fit(w, extendEndOnly)).resolves.toEqual({
                startDate: w.record.startDate?.toISOString().slice(0, 10) ?? null,
                endDate: w.record.endDate?.toISOString().slice(0, 10) ?? null,
                changed: false, scheduleIds: [],
            });
            noWrites(w);
            expect(w.lifecycle.ensureAllForClient).not.toHaveBeenCalled();
            expect(w.lifecycle.recompute).not.toHaveBeenCalled();
            expect(persistScheduleMessageAutomationIntent).not.toHaveBeenCalled();
        };

        it.each([false, true])("fits to a synced sibling's last planned session (extendEndOnly=%s)", async (extendEndOnly) => {
            const w = household([day(5, "2026-11-16")]);
            w.sibling.plannedSessions = plannedVector("2026-11-09", "2026-11-10", plannedEnd);

            await expect(fit(w, extendEndOnly)).resolves.toEqual({
                startDate: "2026-11-09", endDate: plannedEnd, changed: true, scheduleIds: [10],
            });
            expectPeriod(w, "2026-11-09", plannedEnd);
            expect(w.sibling.endDate).toEqual(date(plannedEnd));
        });

        it.each([
            { reason: "an immutable status", status: "FINALIZING", endDate: date("2026-11-13") },
            { reason: "no stored end", status: "IN_PROGRESS", endDate: null },
        ])("does not count a sibling's plan with $reason", async ({ status, endDate }) => {
            const w = household([]);
            Object.assign(w.sibling, { status, endDate, plannedSessions: plannedVector("2026-11-09", "2026-11-10", plannedEnd) });

            await expectUnchanged(w);
        });

        it.each([false, true])("fits to a sibling's later locked session (extendEndOnly=%s)", async (extendEndOnly) => {
            const w = household([day(5, "2026-11-16"), day(3, "2026-11-18", { serviceRecordCaseId: siblingId })]);
            await expect(fit(w, extendEndOnly)).resolves.toEqual({
                startDate: "2026-11-09", endDate: "2026-11-18", changed: true, scheduleIds: [10],
            });
            expectPeriod(w, "2026-11-09", "2026-11-18");
        });

        it.each([
            { reason: "already kept", siblingDay: day(3, "2026-11-18", { periodMismatchKeptAt: date("2026-11-19") }) },
            { reason: "after the seven-day limit", siblingDay: day(3, "2026-11-21") },
            { reason: "only within the target's seven-day limit", siblingDay: day(3, "2026-11-19"), siblingEnd: "2026-11-10" },
            { reason: "above the sibling's own session total", siblingDay: day(4, "2026-11-18") },
        ])("ignores a sibling session that is $reason", async ({ siblingDay, siblingEnd }) => {
            const w = household([day(5, "2026-11-16"), { ...siblingDay, serviceRecordCaseId: siblingId }]);
            if (siblingEnd) w.sibling.endDate = date(siblingEnd);
            await expect(fit(w)).resolves.toEqual({
                startDate: "2026-11-09", endDate: "2026-11-16", changed: true, scheduleIds: [10],
            });
            expectPeriod(w, "2026-11-09", "2026-11-16");
        });

        it.each([
            { extendEndOnly: false, startDate: "2026-11-06" },
            { extendEndOnly: true, startDate: "2026-11-09" },
        ])("uses a sibling's early session only on a manual fit (extendEndOnly=$extendEndOnly)", async ({ extendEndOnly, startDate }) => {
            const w = household([day(5, "2026-11-16"), day(1, "2026-11-06", { serviceRecordCaseId: siblingId })]);
            await expect(fit(w, extendEndOnly)).resolves.toEqual({
                startDate, endDate: "2026-11-16", changed: true, scheduleIds: [10],
            });
            expectPeriod(w, startDate, "2026-11-16");
        });

        it("does nothing on an end-only fit when only a sibling has an early session", async () => {
            await expectUnchanged(household([day(1, "2026-11-06", { serviceRecordCaseId: siblingId })]), true);
        });

        it("fits the household when only a sibling has a mismatch", async () => {
            const w = household([day(5, "2026-11-13"), day(3, "2026-11-18", { serviceRecordCaseId: siblingId })]);
            await expect(fit(w)).resolves.toEqual({
                startDate: "2026-11-09", endDate: "2026-11-18", changed: true, scheduleIds: [10],
            });
            expectPeriod(w, "2026-11-09", "2026-11-18");
        });

        it("does nothing when neither record has a mismatch", async () => {
            await expectUnchanged(household([day(5, "2026-11-13"), day(3, "2026-11-13", { serviceRecordCaseId: siblingId })]));
        });

        it.each([
            { field: "startDate", extendEndOnly: false },
            { field: "endDate", extendEndOnly: false },
            { field: "endDate", extendEndOnly: true },
        ] as const)("does not use a sibling's mismatch if the target lacks $field (extendEndOnly=$extendEndOnly)", async ({ field, extendEndOnly }) => {
            const w = household([day(3, "2026-11-18", { serviceRecordCaseId: siblingId })]);
            w.record[field] = null;
            await expectUnchanged(w, extendEndOnly);
        });

        it("selects the same authoritative session-count fields for siblings as for the target", async () => {
            const w = household([day(5, "2026-11-16")]);
            await fit(w);
            expect(w.tx.service_record_case.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: { branchId, clientId },
                select: expect.objectContaining({
                    requiredSessionCount: true, currentRevisionId: true, currentUsableRevisionId: true,
                    currentUsableDocumentVersion: true, plannedSessions: true,
                }),
            }));
        });

        it.each([false, true])("fits both records after a late session (extendEndOnly=%s)", async (extendEndOnly) => {
            const w = household([
                day(5, "2026-11-16"), day(3, "2026-11-13", { serviceRecordCaseId: siblingId }),
                ...(extendEndOnly ? [day(1, "2026-11-06")] : []),
            ]);
            const beforeDays = clone(w.days);
            const expiry = new Date("2026-11-23T15:00:00.000Z");
            const laterExpiry = date("2026-11-30");
            w.tokens.push({ ...w.tokens[1]!, expiresAt: laterExpiry });

            await expect(fit(w, extendEndOnly)).resolves.toEqual({
                startDate: "2026-11-09", endDate: "2026-11-16", changed: true, scheduleIds: [10],
            });
            expectPeriod(w, "2026-11-09", "2026-11-16");
            const caseLocks = w.tx.$queryRaw.mock.calls.map(([sql]) => sql)
                .filter((sql) => sql.strings.join("").includes('FROM "service_record_case"'));
            expect(caseLocks.map(({ values }) => values[0])).toEqual([caseId, siblingId]);
            expect(w.order.indexOf("overlap")).toBeLessThan(w.order.indexOf("fence"));
            expect(w.order.indexOf("fence")).toBeLessThan(w.order.indexOf("schedule"));
            expect(w.fence.appendScheduleWriteFence).toHaveBeenCalledWith(w.tx, expect.objectContaining({ branchId, clientId, scheduleIds: [10] }));
            expect(w.lifecycle.ensureForClient).not.toHaveBeenCalled();
            expect(w.lifecycle.ensureAllForClient).toHaveBeenCalledTimes(1);
            expect(w.lifecycle.ensureAllForClient).toHaveBeenCalledWith(clientId, w.tx, expect.anything(), undefined, expect.any(Function), { deferSessionCut: true });
            expect(w.tx.client.updateMany.mock.invocationCallOrder[0]).toBeLessThan(w.lifecycle.ensureAllForClient.mock.invocationCallOrder[0]!);
            for (const [id, requiredSessionCount] of [[caseId, 5], [siblingId, 3]] as const) {
                expect(w.tx.service_record_case.update).toHaveBeenCalledWith({
                    where: { id, branchId }, data: expect.objectContaining({ requiredSessionCount }),
                });
                expect(w.tx.service_record_token.updateMany).toHaveBeenCalledWith({
                    where: { branchId, serviceRecordCaseId: id, active: true, revokedAt: null, expiresAt: { lt: expiry } },
                    data: { expiresAt: expiry },
                });
            }
            expect(w.tokens.map(({ expiresAt }) => expiresAt)).toEqual([expiry, expiry, laterExpiry]);
            expect(w.days).toEqual(beforeDays);
            expect(w.tx.service_record_day.updateMany).not.toHaveBeenCalled();
            expect(persistClientMessageAutomationIntent).toHaveBeenCalledWith(w.tx, expect.objectContaining({ branchId, clientId }));
            expect(persistScheduleMessageAutomationIntent).toHaveBeenCalledWith(w.tx, expect.objectContaining({ branchId, clientId, scheduleId: 10 }));
        });

        it("widens the start for an early session on a manual fit", async () => {
            const w = household([day(1, "2026-11-06")]);
            await expect(fit(w)).resolves.toEqual({
                startDate: "2026-11-06", endDate: "2026-11-13", changed: true, scheduleIds: [10],
            });
            expectPeriod(w, "2026-11-06", "2026-11-13");
        });

        it("preserves an existing earlier sibling start on an end-only fit", async () => {
            const w = household([day(1, "2026-11-04"), day(5, "2026-11-16")]);
            w.sibling.startDate = date("2026-11-06");
            await expect(fit(w, true)).resolves.toEqual({
                startDate: "2026-11-06", endDate: "2026-11-16", changed: true, scheduleIds: [10],
            });
            expectPeriod(w, "2026-11-06", "2026-11-16");
        });

        it.each(["FINALIZING", "MIGRATION_REVIEW_REQUIRED"])("does not fit a sibling in %s", async (status) => {
            const w = household([day(5, "2026-11-16"), day(3, "2026-11-19", { serviceRecordCaseId: siblingId })]);
            Object.assign(w.sibling, { status, startDate: date("2026-11-05"), endDate: date("2026-11-18") });
            await expect(fit(w)).resolves.toEqual({
                startDate: "2026-11-09", endDate: "2026-11-16", changed: true, scheduleIds: [10],
            });
            expect(w.tx.service_record_case.update).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: siblingId, branchId } }));
            expect(w.tx.service_record_token.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ serviceRecordCaseId: siblingId }),
            }));
        });

        it.each([
            { laterOwner: "sibling", scheduleIds: [10] }, { laterOwner: "client", scheduleIds: [] },
        ])("keeps the later end date of the $laterOwner", async ({ laterOwner, scheduleIds }) => {
            const w = household([day(5, "2026-11-16")]);
            if (laterOwner === "sibling") w.sibling.endDate = date("2026-11-20");
            else w.client.endDate = w.schedules[0]!.endDate = date("2026-11-20");
            await expect(fit(w)).resolves.toEqual({
                startDate: "2026-11-09", endDate: "2026-11-20", changed: true, scheduleIds,
            });
            expectPeriod(w, "2026-11-09", "2026-11-20");
        });

        it("fits an unbound target with two active babies even when lifecycle skips it", async () => {
            const w = household([day(5, "2026-11-16")], { unbound: true });
            await expect(fit(w)).resolves.toEqual({
                startDate: "2026-11-09", endDate: "2026-11-16", changed: true, scheduleIds: [10],
            });
            expectPeriod(w, "2026-11-09", "2026-11-16");
            expect(w.lifecycle.ensureAllForClient).toHaveBeenCalledTimes(1);
            expect(w.lifecycle.ensureForClient).not.toHaveBeenCalled();
            expect(w.tx.service_record_case.update).toHaveBeenCalledWith({
                where: { id: caseId, branchId }, data: expect.objectContaining({ requiredSessionCount: 5, version: { increment: 1 } }),
            });
        });

        it("updates the deadline and version directly when household lifecycle skips a finalized target", async () => {
            const w = household([day(5, "2026-11-16")]);
            w.record.status = "DOCUMENTS_CREATED";
            const { version } = w.record;

            await expect(fit(w)).resolves.toMatchObject({ endDate: "2026-11-16", changed: true });

            expect(w.record).toMatchObject({
                endDate: date("2026-11-16"), finalizationDueAt: new Date("2026-11-16T11:00:00.000Z"), version: version + 1,
            });
        });
    });
});
