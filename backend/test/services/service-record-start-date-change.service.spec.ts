import type { StartDateChangeMode } from "@babyjamjam/shared/types/start-date-change";
import type { ServiceRecordPlannedSession } from "@babyjamjam/shared/utils/service-record-schedule";
import { ServiceRecordStartDateChangeService } from "application/services/service-record-start-date-change.service";
import { ServiceRecordFinalizationService } from "application/services/service-record-finalization.service";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import {
    persistClientMessageAutomationIntent,
    persistScheduleMessageAutomationIntent,
} from "application/services/message-automation-intent-writer";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";

jest.mock("application/services/message-automation-intent-writer", () => ({
    persistClientMessageAutomationIntent: jest.fn().mockResolvedValue(undefined),
    persistScheduleMessageAutomationIntent: jest.fn().mockResolvedValue(undefined),
}));

const branchId = "11111111-1111-4111-8111-111111111111";
const caseId = "22222222-2222-4222-8222-222222222222";
const clientId = 1;
const date = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
const oldDates = ["2026-12-14", "2026-12-16", "2026-12-18"];
const newDates = ["2026-12-21", "2026-12-22", "2026-12-23"];
const slidDates = ["2026-12-21", "2026-12-23", "2026-12-28"];
const weekdaysOnly = { allowSaturdayService: false, allowSundayService: false, allowHolidayService: false };
const oldVector = (): ServiceRecordPlannedSession[] => oldDates.map((serviceDate, index) => ({
    sessionIndex: index + 1, serviceDate, originalDate: serviceDate,
    assignmentId: index === 0 ? "a1" : "a2", scheduleId: index === 0 ? 11 : 12,
    employeeId: index === 0 ? 7 : 8, provenanceVersion: index === 0 ? "original-v1" : "handover-v2",
}));

function world(options: {
    count?: number; total?: number | null; planned?: ServiceRecordPlannedSession[] | null;
    saturday?: boolean; previousSaturday?: boolean;
} = {}) {
    const record = {
        id: caseId, branchId, clientId, startDate: date(oldDates[0]!) as Date | null, endDate: date(oldDates[2]!),
        status: "IN_PROGRESS",
        finalizationDueAt: new Date("2026-12-18T11:00:00Z"),
        requiredSessionCount: options.total === undefined ? 3 : options.total,
        plannedSessions: options.planned === undefined ? oldVector() : options.planned,
        version: 5, currentRevisionId: null as string | null,
    };
    const records = [record];
    const client = {
        id: clientId, branchId, startDate: date(newDates[0]!), endDate: date("2026-12-31"),
        allowSaturdayService: options.saturday ?? false, allowSundayService: false, allowHolidayService: false,
    };
    const schedules = [
        { id: 12, branchId, clientId, replaced: false, terminatedAt: null as Date | null, startDate: date(oldDates[1]!), endDate: date(oldDates[2]!) },
        { id: 11, branchId, clientId, replaced: true, terminatedAt: null as Date | null, startDate: date(oldDates[0]!), endDate: date(oldDates[0]!) },
        { id: 10, branchId, clientId, replaced: true, terminatedAt: date("2026-12-11"), startDate: date("2026-12-10"), endDate: date("2026-12-11") },
    ];
    const assignments = schedules.map((schedule) => ({
        id: `a${schedule.id - 10}`, scheduleId: schedule.id, branchId, serviceRecordCaseId: caseId,
        startDate: schedule.startDate, endDate: schedule.endDate,
    }));
    const days = Array.from({ length: options.count ?? 3 }, (_, index) => ({
        id: `day-${index + 1}`, branchId, serviceRecordCaseId: caseId, clientId,
        caseSessionIndex: index + 1 as number | null, sessionIndex: index + 1,
        scheduleId: (index === 0 ? 11 : 12) as number | null, employeeId: index === 0 ? 7 : 8,
        employeeNameSnapshot: index === 0 ? "First caregiver" : "Second caregiver", formVersion: 3,
        serviceDate: date(oldDates[index] ?? "2026-12-24"),
        answers: { nested: { fed: true }, amount: index + 1 }, etcService: "care", notes: "note",
        paymentConfirmed: true, momApproval: "approved", clientSignature: `signature-${index}`,
        periodMismatchKeptAt: null as Date | null,
        clientSignedAt: date("2026-12-18"), locked: index < 2, submittedAt: index < 2 ? date("2026-12-18") : null,
        createdAt: date("2026-12-14"), updatedAt: date("2026-12-18"),
    }));
    const archive: unknown[] = [];
    const tx = {
        client: {
            findFirst: jest.fn().mockResolvedValue(client),
            updateMany: jest.fn(async ({ data }: { data: Partial<typeof client> }) => { Object.assign(client, data); return { count: 1 }; }),
        },
        service_record_case: {
            findMany: jest.fn().mockResolvedValue(records),
            update: jest.fn(async ({ where, data }: {
                where: { id: string };
                data: Partial<Omit<typeof record, "version">> & { version?: { increment: number } };
            }) => {
                const target = records.find(({ id }) => id === where.id)!;
                const { version, ...values } = data;
                Object.assign(target, values);
                target.version += version?.increment ?? 0;
                return target;
            }),
        },
        service_record_day: {
            findMany: jest.fn().mockResolvedValue(days),
            deleteMany: jest.fn(async () => { days.splice(0); return { count: 3 }; }),
            updateMany: jest.fn(async ({ where, data }: {
                where: Partial<Pick<(typeof days)[number], "id" | "branchId" | "serviceRecordCaseId" | "locked">>;
                data: { serviceDate: Date };
            }) => {
                const matching = days.filter((day) => Object.entries(where)
                    .every(([key, value]) => day[key as keyof typeof where] === value));
                matching.forEach((day) => Object.assign(day, data));
                return { count: matching.length };
            }),
        },
        service_record_day_archive: {
            createMany: jest.fn(async ({ data }: { data: unknown[] }) => { archive.push(...data); return { count: data.length }; }),
        },
        employee_schedule: {
            findMany: jest.fn().mockResolvedValue(schedules),
            updateMany: jest.fn(async ({ where, data }: { where: { id: number }; data: { startDate: Date; endDate: Date } }) => {
                Object.assign(schedules.find((row) => row.id === where.id)!, data);
                return { count: 1 };
            }),
        },
        service_record_assignment: {
            findMany: jest.fn(async ({ where }: { where: { serviceRecordCaseId: string } }) =>
                assignments.filter(({ serviceRecordCaseId }) => serviceRecordCaseId === where.serviceRecordCaseId)),
            updateMany: jest.fn(async ({ where, data }: { where: { id: string }; data: { startDate: Date; endDate: Date } }) => {
                Object.assign(assignments.find((row) => row.id === where.id)!, data);
                return { count: 1 };
            }),
        },
        service_record_token: { updateMany: jest.fn() },
        message_trigger_rule: { upsert: jest.fn() },
        message_trigger_job: { upsert: jest.fn() },
    };
    const fence = { appendScheduleWriteFence: jest.fn() };
    const service = new ServiceRecordStartDateChangeService(fence as never);
    const apply = (mode: StartDateChangeMode, start = newDates[0]!, actorUserId?: string) => service.applyInTransaction(tx as never, {
        branchId, clientId, decision: { mode, previousStartDate: date(oldDates[0]!), recordedSessionCount: days.length },
        datePolicy: "slide",
        newStartDate: date(start), actorUserId, calendar: KR_BUILTIN_CALENDAR,
        previousServiceDays: { ...weekdaysOnly, allowSaturdayService: options.previousSaturday ?? false },
    });
    return { tx, service, apply, record, records, client, schedules, assignments, days, archive, fence };
}

function setOldSessionDates(w: ReturnType<typeof world>, dates: string[]): void {
    w.record.startDate = date(dates[0]!);
    w.record.endDate = date(dates[dates.length - 1]!);
    for (const [index, serviceDate] of dates.entries()) {
        const entry = w.record.plannedSessions?.[index];
        if (entry) Object.assign(entry, { serviceDate, originalDate: serviceDate });
        const day = w.days[index];
        if (day) day.serviceDate = date(serviceDate);
    }
}

describe("ServiceRecordStartDateChangeService", () => {
    beforeEach(() => jest.clearAllMocks());

    it("validates corrected periods before any schedule or client write", async () => {
        const w = world({ count: 0 });
        const failure = new Error("corrected schedule overlap");
        const validateCorrectedPeriods = jest.fn().mockRejectedValue(failure);
        const previousStartDate = w.record.startDate;

        await expect(w.service.applyInTransaction(w.tx as never, {
            branchId, clientId, newStartDate: date(newDates[0]!), calendar: KR_BUILTIN_CALENDAR,
            datePolicy: "consecutive", previousServiceDays: weekdaysOnly,
            decision: { mode: "CONFIRM_STARTED", previousStartDate, recordedSessionCount: 0 },
            validateCorrectedPeriods,
        })).rejects.toBe(failure);

        expect(validateCorrectedPeriods).toHaveBeenCalledTimes(1);
        expect(validateCorrectedPeriods).toHaveBeenCalledWith([
            { scheduleId: 11, startDate: date(newDates[0]!), endDate: date(newDates[0]!) },
            { scheduleId: 12, startDate: date(newDates[1]!), endDate: date(newDates[2]!) },
        ]);
        expect(w.tx.client.updateMany).not.toHaveBeenCalled();
        expect(w.tx.employee_schedule.updateMany).not.toHaveBeenCalled();
        expect(w.fence.appendScheduleWriteFence).not.toHaveBeenCalled();
    });

    it("awaits the validator before allocationSave.beforePeriodWrite", async () => {
        const w = world({ count: 0 });
        let validated = false;
        const validateCorrectedPeriods = jest.fn(async () => {
            await Promise.resolve();
            validated = true;
        });
        const beforePeriodWrite = jest.fn(async () => {
            expect(validated).toBe(true);
        });

        await w.service.applyInTransaction(w.tx as never, {
            branchId, clientId, newStartDate: date(newDates[0]!), calendar: KR_BUILTIN_CALENDAR,
            datePolicy: "consecutive", previousServiceDays: weekdaysOnly,
            decision: { mode: "CONFIRM_STARTED", previousStartDate: w.record.startDate, recordedSessionCount: 0 },
            validateCorrectedPeriods,
            allocationSave: { clientPeriod: w.client, beforePeriodWrite, collectReevaluationSchedules: jest.fn() },
        });

        expect(validateCorrectedPeriods.mock.invocationCallOrder[0])
            .toBeLessThan(beforePeriodWrite.mock.invocationCallOrder[0]!);
    });

    it("passes the merged period to the validator when two household cases share one schedule", async () => {
        const w = world({ count: 0 });
        const siblingCaseId = "33333333-3333-4333-8333-333333333333";
        const siblingAssignment = { ...w.assignments[0]!, id: "sibling-a2", serviceRecordCaseId: siblingCaseId };
        w.assignments.push(siblingAssignment);
        w.records.push({
            ...w.record, id: siblingCaseId, requiredSessionCount: 2,
            plannedSessions: oldVector().slice(1).map((entry, index) => ({
                ...entry, sessionIndex: index + 1, assignmentId: siblingAssignment.id,
            })),
        });
        const validateCorrectedPeriods = jest.fn().mockResolvedValue(undefined);
        const sharedPeriod = { startDate: date(newDates[0]!), endDate: date(newDates[2]!) };

        await w.service.applyInTransaction(w.tx as never, {
            branchId, clientId, newStartDate: date(newDates[0]!), calendar: KR_BUILTIN_CALENDAR,
            datePolicy: "consecutive", previousServiceDays: weekdaysOnly,
            decision: {
                mode: "CONFIRM_STARTED", previousStartDate: w.record.startDate, recordedSessionCount: 0,
                cases: w.records.map(({ id, startDate }) => ({ caseId: id, previousStartDate: startDate, recordedSessionCount: 0 })),
            },
            validateCorrectedPeriods,
        });

        expect(validateCorrectedPeriods).toHaveBeenCalledTimes(1);
        expect(validateCorrectedPeriods).toHaveBeenCalledWith([
            { scheduleId: 11, startDate: date(newDates[0]!), endDate: date(newDates[0]!) },
            { scheduleId: 12, ...sharedPeriod },
        ]);
        expect(w.tx.employee_schedule.updateMany).toHaveBeenCalledWith({
            where: { id: 12, branchId, clientId }, data: sharedPeriod,
        });
    });

    it("slides the existing gaps without a validator", async () => {
        const w = world({ count: 0 });

        await w.apply("CONFIRM_STARTED");

        expect(w.tx.client.updateMany).toHaveBeenCalledWith({
            where: { id: clientId, branchId }, data: { endDate: date(slidDates[2]!) },
        });
        expect(w.tx.employee_schedule.updateMany.mock.calls).toEqual([
            [{ where: { id: 11, branchId, clientId }, data: { startDate: date(newDates[0]!), endDate: date(newDates[0]!) } }],
            [{ where: { id: 12, branchId, clientId }, data: { startDate: date(slidDates[1]!), endDate: date(slidDates[2]!) } }],
        ]);
    });

    it("keeps rest gaps on a start-date edit even when a validator is passed", async () => {
        const w = world();
        const validateCorrectedPeriods = jest.fn().mockResolvedValue(undefined);

        await w.service.applyInTransaction(w.tx as never, {
            branchId, clientId, newStartDate: date(newDates[0]!), calendar: KR_BUILTIN_CALENDAR,
            datePolicy: "slide", previousServiceDays: weekdaysOnly,
            decision: { mode: "MOVE", previousStartDate: w.record.startDate, recordedSessionCount: w.days.length },
            validateCorrectedPeriods,
        });

        expect(w.days.map((day) => day.serviceDate)).toEqual(slidDates.map(date));
        expect(validateCorrectedPeriods).toHaveBeenCalledTimes(1);
    });

    it("re-dates on consecutive business days for an end-date SLIDE", async () => {
        const w = world({ count: 0 });

        await w.service.applyInTransaction(w.tx as never, {
            branchId, clientId, newStartDate: date("2026-12-18"), calendar: KR_BUILTIN_CALENDAR,
            datePolicy: "consecutive", previousServiceDays: weekdaysOnly,
            decision: { mode: "CONFIRM_STARTED", previousStartDate: w.record.startDate, recordedSessionCount: 0 },
        });

        expect(w.record.plannedSessions?.map((entry) => entry.serviceDate))
            .toEqual(["2026-12-18", "2026-12-21", "2026-12-22"]);
    });

    it("refuses to move any case when a confirmed sibling is missing", async () => {
        const w = world();
        const missingCaseId = "33333333-3333-4333-8333-333333333333";
        const previousStartDate = w.record.startDate;

        await expect(w.service.applyInTransaction(w.tx as never, {
            branchId, clientId, newStartDate: date(newDates[0]!), calendar: KR_BUILTIN_CALENDAR,
            datePolicy: "slide", previousServiceDays: weekdaysOnly,
            decision: {
                mode: "MOVE", previousStartDate, recordedSessionCount: w.days.length,
                cases: [
                    { caseId, previousStartDate, recordedSessionCount: w.days.length },
                    { caseId: missingCaseId, previousStartDate, recordedSessionCount: 0 },
                ],
            },
        })).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" } });

        expect(w.tx.service_record_case.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { branchId, clientId, id: { in: [caseId, missingCaseId] } },
        }));
        expect(w.tx.service_record_day_archive.createMany).not.toHaveBeenCalled();
        expect(w.tx.service_record_case.update).not.toHaveBeenCalled();
        expect(w.tx.client.updateMany).not.toHaveBeenCalled();
        expect(w.tx.employee_schedule.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        ["shorter case first", true],
        ["longer case first", false],
    ] as const)("merges sibling periods for the same schedule with the %s", async (_label, siblingFirst) => {
        const w = world({ count: 0 });
        const siblingCaseId = siblingFirst ? "21111111-1111-4111-8111-111111111111" : "33333333-3333-4333-8333-333333333333";
        const siblingAssignment = { ...w.assignments[0]!, id: "sibling-a2", serviceRecordCaseId: siblingCaseId };
        const sibling = {
            ...w.record, id: siblingCaseId, startDate: date(oldDates[1]!), requiredSessionCount: 2,
            plannedSessions: oldVector().slice(1).map((entry, index) => ({
                ...entry, sessionIndex: index + 1, assignmentId: siblingAssignment.id,
            })),
        };
        w.assignments.push(siblingAssignment);
        if (siblingFirst) w.records.unshift(sibling);
        else w.records.push(sibling);

        const result = await w.service.applyInTransaction(w.tx as never, {
            branchId, clientId, newStartDate: date(newDates[0]!), calendar: KR_BUILTIN_CALENDAR,
            datePolicy: "slide", previousServiceDays: weekdaysOnly,
            decision: {
                mode: "CONFIRM_STARTED", previousStartDate: w.record.startDate, recordedSessionCount: 0,
                cases: w.records.map(({ id, startDate }) => ({ caseId: id, previousStartDate: startDate, recordedSessionCount: 0 })),
            },
        });

        expect(result).toEqual({
            restoreRequiredSessionCount: null,
            restoreByCase: new Map([[caseId, 3], [siblingCaseId, 2]]),
        });
        expect(w.tx.employee_schedule.updateMany.mock.calls.filter(([{ where }]) => where.id === 12)).toEqual([[
            { where: { id: 12, branchId, clientId }, data: { startDate: date(slidDates[0]!), endDate: date(slidDates[2]!) } },
        ]]);
        expect(w.assignments[0]).toMatchObject({ startDate: date(slidDates[1]!), endDate: date(slidDates[2]!) });
        expect(siblingAssignment).toMatchObject({ startDate: date(slidDates[0]!), endDate: date(slidDates[1]!) });
        expect(w.client.endDate).toEqual(date(slidDates[2]!));
    });

    it("MOVE clears confirmation for changed dates and keeps it for unchanged dates", async () => {
        const w = world();
        const keptAt = date("2026-12-10");
        w.days.forEach((day) => { day.periodMismatchKeptAt = keptAt; });
        // Moving the start from Sunday to Monday leaves the first row in place.
        // Christmas still takes a slot because the second row was recorded on it.
        setOldSessionDates(w, ["2026-12-21", "2026-12-25", "2026-12-28"]);
        w.record.startDate = date("2026-12-20");
        await w.apply("MOVE");
        expect(w.days[0]!.periodMismatchKeptAt).toBe(keptAt);
        expect(w.days[1]!.periodMismatchKeptAt).toBeNull();
        expect(w.days[2]!.periodMismatchKeptAt).toBeNull();
        expect(w.tx.service_record_day.updateMany.mock.calls[0]![0].data).not.toHaveProperty("periodMismatchKeptAt");
    });

    it("slides a completed case with a rest-day gap, including documents due time and signed sessions", async () => {
        const w = world();
        w.record.status = "COMPLETED";
        w.record.plannedSessions![1]!.originalDate = "2026-12-15";
        w.days[0]!.clientSignedAt = new Date("2026-12-14T05:30:00Z");
        const original = structuredClone(w.days);
        const originalVector = structuredClone(w.record.plannedSessions);
        const shifted = ["2026-12-15", "2026-12-17", "2026-12-21"];
        await w.apply("MOVE", shifted[0]);

        expect(w.days.map(({ serviceDate, clientSignedAt, submittedAt }) => ({ serviceDate, clientSignedAt, submittedAt }))).toEqual([
            { serviceDate: date(shifted[0]!), clientSignedAt: new Date("2026-12-15T05:30:00Z"), submittedAt: date("2026-12-19") },
            { serviceDate: date(shifted[1]!), clientSignedAt: date("2026-12-19"), submittedAt: date("2026-12-19") },
            { serviceDate: date(shifted[2]!), clientSignedAt: date("2026-12-21"), submittedAt: null },
        ]);
        const originals = ["2026-12-15", "2026-12-16", "2026-12-21"];
        expect(w.record.plannedSessions).toEqual(originalVector?.map((entry, index) => ({
            ...entry, serviceDate: shifted[index], originalDate: originals[index],
        })));
        expect(w.record).toMatchObject({
            status: "COMPLETED", requiredSessionCount: 3, startDate: date(shifted[0]!), endDate: date(shifted[2]!),
            finalizationDueAt: new Date("2026-12-21T11:00:00Z"),
        });
        expect(w.client.endDate).toEqual(w.record.endDate);
        const firstPeriod = { startDate: date(shifted[0]!), endDate: date(shifted[0]!) };
        const lastPeriod = { startDate: date(shifted[1]!), endDate: date(shifted[2]!) };
        expect(w.assignments).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: "a1", ...firstPeriod }), expect.objectContaining({ id: "a2", ...lastPeriod }),
        ]));
        expect(w.schedules).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 11, ...firstPeriod }), expect.objectContaining({ id: 12, ...lastPeriod }),
        ]));
        expect(w.tx.service_record_day.deleteMany).not.toHaveBeenCalled();
        const archived = w.tx.service_record_day_archive.createMany.mock.calls[0]![0].data as Array<Record<string, unknown>>;
        expect(archived.map((row) => row["payload"])).toEqual(original.map((day) => JSON.parse(JSON.stringify(day))));
    });

    it("moves sessions across the Christmas holiday and weekend by their old positions", async () => {
        const w = world();
        await w.apply("MOVE", "2026-12-23");
        expect(w.days.map((day) => day.serviceDate)).toEqual(["2026-12-23", "2026-12-28", "2026-12-30"].map(date));
    });

    it.each([
        { previousSaturday: true, saturday: false, start: "2026-12-07",
            old: ["2026-12-04", "2026-12-05", "2026-12-07"], shifted: ["2026-12-07", "2026-12-08", "2026-12-09"] },
        { previousSaturday: false, saturday: true, start: "2026-12-11",
            old: ["2026-12-04", "2026-12-07", "2026-12-08"], shifted: ["2026-12-11", "2026-12-12", "2026-12-14"] },
    ])("moves consecutive sessions when Saturday service changes from $previousSaturday to $saturday", async ({
        previousSaturday, saturday, start, old, shifted,
    }) => {
        const w = world({ previousSaturday, saturday });
        setOldSessionDates(w, old);

        await expect(w.apply("MOVE", start)).resolves.toEqual({ restoreRequiredSessionCount: 3 });
        expect(w.days.map((day) => day.serviceDate)).toEqual(shifted.map(date));
        expect(w.record.plannedSessions?.map((entry) => entry.serviceDate)).toEqual(shifted);
        expect(w.record.endDate).toEqual(date(shifted[2]!));
        expect(w.client.endDate).toEqual(w.record.endDate);
        const period = { startDate: date(shifted[1]!), endDate: w.record.endDate };
        expect(w.schedules[0]).toMatchObject(period);
        expect(w.assignments[0]).toMatchObject(period);
    });

    it("moves a case end after the last session and extends only the last session's owners", async () => {
        const w = world();
        w.record.endDate = date("2026-12-22");
        await w.apply("MOVE");

        expect(w.days[2]!.serviceDate).toEqual(date("2026-12-28"));
        expect(w.record.endDate).toEqual(date("2026-12-30"));
        expect(w.client.endDate).toEqual(w.record.endDate);
        expect(w.assignments[0]!.endDate).toEqual(w.client.endDate);
        expect(w.schedules[0]!.endDate).toEqual(w.client.endDate);
        expect(w.assignments[1]!.endDate).toEqual(date("2026-12-21"));
        expect(w.schedules[1]!.endDate).toEqual(date("2026-12-21"));
        expect(w.tx.service_record_case.update.mock.calls[0]![0].data).not.toHaveProperty("finalizationDueAt");
    });

    it("gives a recorded non-service day its own slot and replaces the planned date", async () => {
        const w = world();
        setOldSessionDates(w, ["2026-12-04", "2026-12-08", "2026-12-09"]);
        w.days[1]!.serviceDate = date("2026-12-05");
        w.days[2]!.serviceDate = date("2026-12-08");
        await w.apply("MOVE", "2026-12-11");

        const shifted = ["2026-12-11", "2026-12-14", "2026-12-16"];
        expect(w.days.map((day) => day.serviceDate)).toEqual(shifted.map(date));
        expect(w.record.plannedSessions?.map((entry) => entry.serviceDate)).toEqual(shifted);
    });

    it("uses the confirmed previous start for a missing case start and shifts pre-start rows by calendar days", async () => {
        const w = world();
        setOldSessionDates(w, ["2026-12-12", "2026-12-16", "2026-12-18"]);
        w.record.startDate = null;

        await w.apply("MOVE");

        const shifted = ["2026-12-19", "2026-12-23", "2026-12-28"];
        expect(w.days.map((day) => day.serviceDate)).toEqual(shifted.map(date));
        expect(w.record.plannedSessions?.map((entry) => entry.serviceDate)).toEqual(shifted);
    });

    it("moves sessions to consecutive service days when slid dates would be out of order", async () => {
        const w = world();
        w.record.status = "COMPLETED";
        w.record.endDate = date("2026-12-22");
        w.days[0]!.serviceDate = date("2026-12-17");
        w.days[2]!.serviceDate = date(newDates[2]!);
        const keptAt = date("2026-12-10");
        w.days.forEach((day) => { day.periodMismatchKeptAt = keptAt; });

        await expect(w.apply("MOVE")).resolves.toEqual({ restoreRequiredSessionCount: 3 });

        const endDate = date(newDates[2]!);
        expect(w.days.map((day) => day.serviceDate)).toEqual(newDates.map(date));
        expect(w.record.plannedSessions).toEqual(oldVector().map((entry, index) => ({
            ...entry, serviceDate: newDates[index], originalDate: newDates[index],
        })));
        expect(w.record).toMatchObject({ endDate, finalizationDueAt: new Date("2026-12-23T11:00:00Z") });
        expect(w.client.endDate).toEqual(endDate);
        expect(w.assignments[0]).toMatchObject({ startDate: date(newDates[1]!), endDate });
        expect(w.schedules[0]).toMatchObject({ startDate: date(newDates[1]!), endDate });
        expect(w.days[0]).toMatchObject({
            clientSignedAt: date("2026-12-22"), submittedAt: date("2026-12-22"), periodMismatchKeptAt: null,
        });
        expect(w.days[2]!.periodMismatchKeptAt).toBe(keptAt);
    });

    it("moves recorded sessions to consecutive service days when both previous starts are missing", async () => {
        const w = world();
        w.record.startDate = null;

        await expect(w.service.applyInTransaction(w.tx as never, {
            branchId, clientId, newStartDate: date(newDates[0]!), calendar: KR_BUILTIN_CALENDAR,
            datePolicy: "slide", previousServiceDays: weekdaysOnly,
            decision: { mode: "MOVE", previousStartDate: null, recordedSessionCount: w.days.length },
        })).resolves.toEqual({ restoreRequiredSessionCount: 3 });

        expect(w.days.map((day) => day.serviceDate)).toEqual(newDates.map(date));
        expect(w.record.plannedSessions?.map((entry) => entry.serviceDate)).toEqual(newDates);
        expect(w.record.endDate).toEqual(date(newDates[2]!));
    });

    it("uses consecutive dates only for the sibling that cannot slide and keeps the later household end", async () => {
        const w = world();
        const siblingCaseId = "33333333-3333-4333-8333-333333333333";
        const sibling = {
            ...w.record, id: siblingCaseId, startDate: null,
            plannedSessions: oldVector().map((entry) => ({ ...entry, assignmentId: `sibling-${entry.assignmentId}` })),
        };
        w.records.push(sibling);
        const siblingDays = w.days.map((day) => ({ ...day, id: `sibling-${day.id}`, serviceRecordCaseId: siblingCaseId }));
        w.days.push(...siblingDays);
        w.tx.service_record_day.findMany.mockImplementation(async ({ where }) =>
            w.days.filter((day) => day.serviceRecordCaseId === where.serviceRecordCaseId));
        const siblingAssignment = { ...w.assignments[0]!, id: "sibling-a2", serviceRecordCaseId: siblingCaseId };
        w.assignments.push(siblingAssignment, { ...w.assignments[1]!, id: "sibling-a1", serviceRecordCaseId: siblingCaseId });

        await expect(w.service.applyInTransaction(w.tx as never, {
            branchId, clientId, newStartDate: date(newDates[0]!), calendar: KR_BUILTIN_CALENDAR,
            datePolicy: "slide", previousServiceDays: weekdaysOnly,
            decision: {
                mode: "MOVE", previousStartDate: w.record.startDate, recordedSessionCount: w.days.length,
                cases: w.records.map(({ id, startDate }) => ({ caseId: id, previousStartDate: startDate, recordedSessionCount: 3 })),
            },
        })).resolves.toEqual({
            restoreRequiredSessionCount: null,
            restoreByCase: new Map([[caseId, 3], [siblingCaseId, 3]]),
        });

        expect(w.days.slice(0, 3).map((day) => day.serviceDate)).toEqual(slidDates.map(date));
        expect(siblingDays.map((day) => day.serviceDate)).toEqual(newDates.map(date));
        expect(w.record.endDate).toEqual(date(slidDates[2]!));
        expect(sibling.endDate).toEqual(date(newDates[2]!));
        expect(siblingAssignment.endDate).toEqual(sibling.endDate);
        expect(w.client.endDate).toEqual(w.record.endDate);
    });

    it("falls back for the whole case when the calendar cannot slide an out-of-range recorded day", async () => {
        const w = world({ count: 4 });
        const extra = structuredClone(w.days[3]);
        const calendar = {
            ...KR_BUILTIN_CALENDAR,
            calcEndDateBusinessDays: (start: string, position: number) =>
                position === 9 ? "" : KR_BUILTIN_CALENDAR.calcEndDateBusinessDays(start, position),
        };

        await expect(w.service.applyInTransaction(w.tx as never, {
            branchId, clientId, newStartDate: date(newDates[0]!), calendar,
            datePolicy: "slide", previousServiceDays: weekdaysOnly,
            decision: { mode: "MOVE", previousStartDate: w.record.startDate, recordedSessionCount: w.days.length },
        })).resolves.toEqual({ restoreRequiredSessionCount: 3 });

        expect(w.days.slice(0, 3).map((day) => day.serviceDate)).toEqual(newDates.map(date));
        expect(w.days[3]).toEqual(extra);
        expect(w.tx.service_record_day.updateMany).toHaveBeenCalledTimes(3);
        expect(w.record.plannedSessions?.map((entry) => entry.serviceDate)).toEqual(newDates);
        expect(w.record.endDate).toEqual(date(newDates[2]!));
    });

    it("CONFIRM_STARTED slides a planned rest-day gap without recorded sessions", async () => {
        const w = world({ count: 0 });
        await w.apply("CONFIRM_STARTED", "2026-12-15");

        expect(w.record.plannedSessions?.map((entry) => entry.serviceDate)).toEqual(["2026-12-15", "2026-12-17", "2026-12-21"]);
        expect(w.record.endDate).toEqual(date("2026-12-21"));
        expect(w.client.endDate).toEqual(w.record.endDate);
        expect(w.tx.service_record_day.updateMany).not.toHaveBeenCalled();
    });

    it("RESTART archives every full row in one batch before deleting, then resets dates and keeps N", async () => {
        const w = world();
        const original = structuredClone(w.days);
        await expect(w.apply("RESTART", newDates[0], "acting-user")).resolves.toEqual({ restoreRequiredSessionCount: 3 });
        expect(w.archive).toHaveLength(3);
        const archived = w.tx.service_record_day_archive.createMany.mock.calls[0]![0].data as Array<Record<string, unknown>>;
        expect(new Set(archived.map((row) => row["batchId"])).size).toBe(1);
        archived.forEach((row, index) => expect(row).toEqual(expect.objectContaining({
            branchId, serviceRecordCaseId: caseId, clientId, reason: "RESTART", originalDayId: original[index]!.id,
            caseSessionIndex: index + 1, serviceDate: original[index]!.serviceDate,
            previousStartDate: date(oldDates[0]!), newStartDate: date(newDates[0]!), archivedByUserId: "acting-user",
            payload: JSON.parse(JSON.stringify(original[index])),
        })));
        expect(w.tx.service_record_day_archive.createMany.mock.invocationCallOrder[0])
            .toBeLessThan(w.tx.service_record_day.deleteMany.mock.invocationCallOrder[0]!);
        expect(w.days).toHaveLength(0);
        expect(w.record).toMatchObject({ startDate: date(newDates[0]!), endDate: date(newDates[2]!), requiredSessionCount: 3, version: 6 });
        expect(w.client.endDate).toEqual(w.record.endDate);
        expect(w.record.plannedSessions).toEqual(newDates.map((serviceDate, index) => ({
            ...oldVector()[1], sessionIndex: index + 1, serviceDate, originalDate: serviceDate,
        })));
        expect(w.assignments.find((row) => row.id === "a1")).toMatchObject({ startDate: date(oldDates[0]!), endDate: date(oldDates[0]!) });
        expect(w.schedules[0]).toMatchObject({ startDate: date(newDates[0]!), endDate: date(newDates[2]!) });
        expect(w.tx.employee_schedule.updateMany).toHaveBeenCalledTimes(1);
    });

    it("MOVE keeps locked answers/signatures, caregiver provenance and pauses and records each owner's period", async () => {
        const w = world();
        const original = structuredClone(w.days);
        await w.apply("MOVE");
        expect(w.days.filter((day) => day.locked)).toEqual([
            { ...original[0], serviceDate: date(slidDates[0]!) },
            { ...original[1], serviceDate: date(slidDates[1]!) },
        ]);
        expect(w.days).toEqual(original.map((day, index) => ({ ...day, serviceDate: date(slidDates[index]!) })));
        expect(w.record.plannedSessions).toEqual(oldVector().map((entry, index) => ({
            ...entry, serviceDate: slidDates[index], originalDate: slidDates[index],
        })));
        expect(w.archive).toHaveLength(3);
        expect(w.archive).toEqual(expect.arrayContaining([expect.objectContaining({ reason: "MOVE", archivedByUserId: null })]));
        expect(w.tx.service_record_day.deleteMany).not.toHaveBeenCalled();
        expect(w.tx.service_record_day_archive.createMany.mock.invocationCallOrder[0])
            .toBeLessThan(w.tx.service_record_day.updateMany.mock.invocationCallOrder[0]!);
        expect(w.assignments.find((row) => row.id === "a1")).toMatchObject({ startDate: date(newDates[0]!), endDate: date(newDates[0]!) });
        expect(w.assignments.find((row) => row.id === "a2")).toMatchObject({ startDate: date(slidDates[1]!), endDate: date(slidDates[2]!) });
        expect(w.schedules.find((row) => row.id === 11)).toMatchObject({ startDate: date(newDates[0]!), endDate: date(newDates[0]!) });
        expect(w.schedules.find((row) => row.id === 12)).toMatchObject({ startDate: date(slidDates[1]!), endDate: date(slidDates[2]!) });
        expect(w.tx.employee_schedule.findMany).toHaveBeenCalledTimes(1); // no overlap query / refusal
        expect(w.fence.appendScheduleWriteFence).toHaveBeenCalledTimes(2);
        expect(w.fence.appendScheduleWriteFence).toHaveBeenCalledWith(w.tx, expect.objectContaining({ branchId, clientId, scheduleIds: [11] }));
        expect(persistClientMessageAutomationIntent).toHaveBeenCalledWith(w.tx, expect.objectContaining({ branchId, clientId }));
        expect(persistScheduleMessageAutomationIntent).toHaveBeenCalledTimes(2);
        expect(w.record.requiredSessionCount).toBe(3);
        expect(w.client.endDate).toEqual(date(slidDates[2]!));
    });

    it.each(["CONFIRM_STARTED", "RESTART", "MOVE"] as const)("%s succeeds without rows using a stored vector", async (mode) => {
        const w = world({ count: 0 });
        await w.apply(mode);
        const expectedDates = mode === "RESTART" ? newDates : slidDates;
        expect(w.record.plannedSessions?.map((entry) => entry.serviceDate)).toEqual(expectedDates);
        expect(w.record.requiredSessionCount).toBe(3);
        expect(w.record.endDate).toEqual(date(expectedDates[2]!));
        expect(w.tx.service_record_day_archive.createMany).not.toHaveBeenCalled();
        expect(w.tx.service_record_day.updateMany).not.toHaveBeenCalled();
    });

    it.each([false, true])("uses the newly written Saturday flag (%s), including a non-service start", async (saturday) => {
        const w = world({ count: 0, saturday });
        await w.apply("CONFIRM_STARTED", "2026-12-19");
        expect(w.record.plannedSessions?.map((entry) => entry.serviceDate)).toEqual(saturday
            ? ["2026-12-19", "2026-12-22", "2026-12-24"] : slidDates);
    });

    it("CONFIRM_STARTED leaves rows unchanged if called directly", async () => {
        const w = world();
        const original = structuredClone(w.days);
        await w.apply("CONFIRM_STARTED");
        expect(w.days).toEqual(original);
        expect(w.tx.service_record_day.updateMany).not.toHaveBeenCalled();
        expect(w.tx.service_record_day.deleteMany).not.toHaveBeenCalled();
    });

    it("MOVE with no vector uses row ownership and legacy sessionIndex, and also moves out-of-range rows", async () => {
        const w = world({ planned: null, count: 4 });
        w.days[0]!.caseSessionIndex = null;
        const extra = structuredClone(w.days[3]);
        await w.apply("MOVE");
        expect(w.days[0]!.serviceDate).toEqual(date(newDates[0]!));
        expect(w.days[3]).toEqual({ ...extra, serviceDate: date("2027-01-04") });
        expect(w.archive).toHaveLength(4);
        expect(w.record.plannedSessions).toBeNull();
        expect(w.assignments.find((row) => row.id === "a2")).toMatchObject({ startDate: date(slidDates[1]!), endDate: date(slidDates[2]!) });
    });

    it.each([
        { scenario: "one active caregiver", owners: [12, 12], activeStart: "2026-12-21", historicalEnd: null },
        { scenario: "a caregiver handover", owners: [11, 12], activeStart: "2026-12-23", historicalEnd: "2026-12-21" },
        { scenario: "only historical written rows", owners: [11, 11], activeStart: "2026-12-24", historicalEnd: "2026-12-23" },
    ])("legacy MOVE preserves a rest gap and includes unwritten sessions through N with $scenario", async ({ owners, activeStart, historicalEnd }) => {
        const w = world({ planned: null, total: 4, count: 2 });
        w.days.forEach((day, index) => { day.scheduleId = owners[index]!; });
        w.days[1]!.caseSessionIndex = null; // Legacy rows still use sessionIndex.
        const original = structuredClone(w.days);
        const endDate = date(slidDates[2]!);

        await expect(w.apply("MOVE")).resolves.toEqual({ restoreRequiredSessionCount: 4 });

        expect(w.days).toEqual(original.map((day, index) => ({ ...day, serviceDate: date(slidDates[index]!) })));
        expect(w.archive).toHaveLength(2);
        expect(w.record).toMatchObject({ requiredSessionCount: 4, plannedSessions: null, endDate });
        expect(w.client.endDate).toEqual(endDate);
        expect(w.schedules.find((row) => row.id === 12)).toMatchObject({ startDate: date(activeStart), endDate });
        expect(w.assignments.find((row) => row.id === "a2")).toMatchObject({ startDate: date(activeStart), endDate });
        if (historicalEnd) {
            const period = { startDate: date(newDates[0]!), endDate: date(historicalEnd) };
            expect(w.schedules.find((row) => row.id === 11)).toMatchObject(period);
            expect(w.assignments.find((row) => row.id === "a1")).toMatchObject(period);
        } else {
            expect(w.tx.employee_schedule.updateMany).toHaveBeenCalledTimes(1);
            expect(w.tx.service_record_assignment.updateMany).toHaveBeenCalledTimes(1);
        }
        expect(w.schedules.find((row) => row.id === 10)).toMatchObject({
            startDate: date("2026-12-10"), endDate: date("2026-12-11"),
        });
        expect(w.fence.appendScheduleWriteFence).toHaveBeenCalledWith(w.tx, expect.objectContaining({
            branchId, clientId, scheduleIds: [12],
        }));
        expect(persistScheduleMessageAutomationIntent).toHaveBeenCalledWith(w.tx, expect.objectContaining({
            branchId, scheduleId: 12,
        }));
    });

    it("legacy MOVE assigns unwritten gaps to the active caregiver without taking written sessions", async () => {
        const w = world({ planned: null, total: 4, count: 2 });
        w.days[1]!.caseSessionIndex = 3;

        await w.apply("MOVE");

        expect(w.days.map((day) => day.serviceDate)).toEqual([date("2026-12-21"), date("2026-12-23")]);
        expect(w.schedules.find((row) => row.id === 12)).toMatchObject({
            startDate: date("2026-12-22"), endDate: date("2026-12-28"),
        });
        expect(w.assignments.find((row) => row.id === "a2")).toMatchObject({
            startDate: date("2026-12-22"), endDate: date("2026-12-28"),
        });
        expect(w.assignments.find((row) => row.id === "a1")).toMatchObject({
            startDate: date("2026-12-21"), endDate: date("2026-12-21"),
        });
    });

    it.each(["MOVE", "CONFIRM_STARTED", "RESTART"] as const)("%s falls back to the active schedule when no owner evidence exists", async (mode) => {
        const w = world({ planned: null, count: 0 });
        await w.apply(mode);
        const expectedEnd = mode === "RESTART" ? newDates[2]! : slidDates[2]!;
        expect(w.schedules[0]).toMatchObject({ startDate: date(newDates[0]!), endDate: date(expectedEnd) });
        expect(w.tx.employee_schedule.updateMany).toHaveBeenCalledTimes(1);
        expect(w.tx.service_record_assignment.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: "a2", branchId, serviceRecordCaseId: caseId },
        }));
        expect(w.record.plannedSessions).toBeNull();
    });

    it("RESTART copies the highest-index provenance if the active assignment owns no stored entry", async () => {
        const planned = oldVector().map((entry) => ({ ...entry, assignmentId: "a1", scheduleId: 11, employeeId: 7 }));
        planned[2]!.provenanceVersion = "last-provenance";
        const w = world({ planned });
        await w.apply("RESTART");
        expect(w.record.plannedSessions?.every((entry) => entry.provenanceVersion === "last-provenance" && entry.assignmentId === "a1")).toBe(true);
        expect(w.schedules[0]).toMatchObject({ startDate: date(newDates[0]!), endDate: date(newDates[2]!) });
    });

    it("MOVE slides earlier for terminated/replaced owners and keeps an unowned period", async () => {
        const w = world();
        w.schedules[0]!.terminatedAt = date("2026-12-18");
        const unowned = structuredClone(w.schedules[2]);
        await w.apply("MOVE", "2026-12-07");
        expect(w.days.map((day) => day.serviceDate)).toEqual(["2026-12-07", "2026-12-09", "2026-12-11"].map(date));
        expect(w.schedules[0]).toMatchObject({ startDate: date("2026-12-09"), endDate: date("2026-12-11") });
        expect(w.schedules[1]).toMatchObject({ startDate: date("2026-12-07"), endDate: date("2026-12-07") });
        expect(w.schedules[2]).toEqual(unowned);
        expect(w.tx.service_record_token.updateMany).toHaveBeenCalledWith({
            where: { branchId, serviceRecordCaseId: caseId, active: true, revokedAt: null },
            data: { expiresAt: new Date("2026-12-18T15:00:00.000Z") },
        });
    });

    it("fails the transaction before row mutation if archive insert fails", async () => {
        const w = world();
        const failure = new Error("archive unavailable");
        w.tx.service_record_day_archive.createMany.mockRejectedValueOnce(failure);
        await expect(w.apply("RESTART")).rejects.toBe(failure);
        expect(w.tx.service_record_day.deleteMany).not.toHaveBeenCalled();
        expect(w.tx.service_record_day.updateMany).not.toHaveBeenCalled();
        expect(w.tx.service_record_case.update).not.toHaveBeenCalled();
    });

    it.each(["RESTART", "MOVE"] as const)("refuses %s with rows and no stored N", async (mode) => {
        const w = world({ total: null, planned: null });
        await expect(w.apply(mode)).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_DURATION_REQUIRED" } });
        expect(w.tx.service_record_day.deleteMany).not.toHaveBeenCalled();
        expect(w.tx.service_record_day.updateMany).not.toHaveBeenCalled();
    });

    it("allows confirmation with no rows, no vector and no stored N without inventing a count", async () => {
        const w = world({ total: null, planned: null, count: 0 });
        await expect(w.apply("CONFIRM_STARTED")).resolves.toEqual({ restoreRequiredSessionCount: null });
        expect(w.record).toMatchObject({ startDate: date(newDates[0]!), requiredSessionCount: null, plannedSessions: null });
    });

    it("refuses a non-null malformed vector instead of inventing provenance", async () => {
        const w = world({ planned: [{ sessionIndex: 1 } as ServiceRecordPlannedSession] });
        await expect(w.apply("MOVE")).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_PLANNED_DATE_UNAVAILABLE" } });
        expect(w.tx.service_record_case.update).not.toHaveBeenCalled();
    });

    it.each(["MOVE", "RESTART"] as const)("%s with currentRevisionId succeeds; finalization blocks an incomplete source and creates no stale revision document", async (mode) => {
        const w = world();
        const original = structuredClone(w.days);
        w.record.currentRevisionId = "existing-admin-revision";
        await w.apply(mode);
        if (mode === "RESTART") {
            expect(w.archive).toEqual(original.map((day) => expect.objectContaining({
                reason: "RESTART", originalDayId: day.id, payload: JSON.parse(JSON.stringify(day)),
            })));
            expect(w.tx.service_record_day_archive.createMany.mock.invocationCallOrder[0])
                .toBeLessThan(w.tx.service_record_day.deleteMany.mock.invocationCallOrder[0]!);
            expect(w.days).toHaveLength(0);
        }
        expect(w.record.currentRevisionId).toBe("existing-admin-revision");
        const source = {
            ...w.record, status: "READY_TO_FINALIZE", branchName: "Branch", days: w.days, assignments: w.assignments,
            client: w.client, finalizationAttempts: 0, nextAttemptAt: null,
            momName: "Mom", momBirth: "900101", babyName: "Baby", babyBirth: "261201", deliveryType: "natural", babyWeight: "3.2",
        };
        const tx = {
            system_setting: { findUnique: async ({ where: { key } }: { where: { key: string } }) => {
                if (key !== "service_record_in_house_cutoff_at") throw new Error("Unexpected system setting read");
                return null;
            } },
            service_record_case: {
            findUnique: jest.fn(async (args: { select?: { branch?: unknown } }) => args.select?.branch ? { ...source, branch: { name: "Branch" } } : source),
            updateMany: jest.fn(),
        } };
        const prisma = { $transaction: jest.fn(async (cb: (db: typeof tx) => Promise<unknown>) => cb(tx)) };
        const lifecycle = { recompute: jest.fn() };
        const createSnapshot = { executeCase: jest.fn() };
        const jobs = { findByRequestKeyInTransaction: jest.fn(), enqueueInTransaction: jest.fn() };
        const finalization = new ServiceRecordFinalizationService(prisma as never, lifecycle as unknown as ServiceRecordLifecycleService,
            createSnapshot as never, createHolidayCalendarStub(), jobs as never);
        const claim = finalization as unknown as { claimFinalizationCase: (id: string, branch: string, now: Date) => Promise<unknown> };
        await expect(claim.claimFinalizationCase(caseId, branchId, date("2027-01-04")))
            .resolves.toMatchObject({ claimed: false, blockedGeneration: true });
        expect(lifecycle.recompute).toHaveBeenCalled();
        expect(jobs.findByRequestKeyInTransaction).not.toHaveBeenCalled();
        expect(jobs.enqueueInTransaction).not.toHaveBeenCalled();
        expect(createSnapshot.executeCase).not.toHaveBeenCalled();
    });

    it("also blocks direct document generation after MOVE when every revised session is signed", async () => {
        const w = world();
        w.record.currentRevisionId = "existing-admin-revision";
        for (const day of w.days) {
            day.locked = true;
            day.submittedAt = date("2026-12-18");
        }
        await w.apply("MOVE");
        const source = {
            ...w.record, status: "READY_TO_FINALIZE", branchName: "Branch", formVersion: 3,
            days: w.days, assignments: w.assignments.map((assignment) => ({
                ...assignment, employeeId: assignment.scheduleId === 11 ? 7 : 8, employeeNameSnapshot: "Caregiver",
            })), client: w.client, finalizationAttempts: 0, nextAttemptAt: null,
            momName: "Mom", momBirth: "900101", babyName: "Baby", babyBirth: "261201", deliveryType: "natural", babyWeight: "3.2",
        };
        const tx = {
            system_setting: { findUnique: async ({ where: { key } }: { where: { key: string } }) => {
                if (key !== "service_record_in_house_cutoff_at") throw new Error("Unexpected system setting read");
                return null;
            } },
            // This isolated tx has no persisted job storage.
            eformsign_document_job: { findMany: jest.fn().mockResolvedValue([]) },
            service_record_case: {
                findUnique: jest.fn(async (args: { select?: { branch?: unknown } }) => args.select?.branch ? { ...source, branch: { name: "Branch" } } : source),
                updateMany: jest.fn(),
            },
            service_record_revision: { findUnique: jest.fn().mockResolvedValue({
                id: w.record.currentRevisionId, revisionNumber: 1, payload: { plannedSessions: oldVector() },
            }) },
        };
        const prisma = { $transaction: jest.fn(async (cb: (db: typeof tx) => Promise<unknown>) => cb(tx)) };
        const snapshot = { executeCase: jest.fn() };
        const jobs = {
            findByRequestKeyInTransaction: jest.fn().mockResolvedValue(null),
            enqueueInTransaction: jest.fn().mockResolvedValue({ existing: false, job: { id: "frozen-job", status: "queued" } }),
        };
        const editRepository = {
            createRevisionDocumentStateInTransaction: jest.fn().mockResolvedValue({ id: "state-1", documentVersion: 3 }),
            allocateServiceRecordRevisionDocumentVersionInTransaction: jest.fn().mockResolvedValue(3),
        };
        const finalization = new ServiceRecordFinalizationService(prisma as never, { recompute: jest.fn() } as never,
            snapshot as never, createHolidayCalendarStub(), jobs as never, editRepository as never);
        const claim = finalization as unknown as { claimFinalizationCase: (id: string, branch: string, now: Date) => Promise<unknown> };
        await expect(claim.claimFinalizationCase(caseId, branchId, date("2027-01-04")))
            .resolves.toMatchObject({ claimed: false, blockedGeneration: true });
        // Existing finalization only persists an unverified/manual-review generation. It never sends a document here.
        expect(jobs.enqueueInTransaction).toHaveBeenCalledWith(tx, expect.objectContaining({ payload: expect.objectContaining({
            manualReviewRequired: true, context: expect.objectContaining({ documentSyncStatus: "capability_unverified" }),
        }) }));
        expect(editRepository.createRevisionDocumentStateInTransaction).toHaveBeenCalledWith({ tx }, expect.objectContaining({
            step: "capability_unverified", status: "capability_unverified",
        }));
        expect(snapshot.executeCase).not.toHaveBeenCalled();
        expect(tx.service_record_case.updateMany).not.toHaveBeenCalled();
    });

});
