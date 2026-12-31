import { ConflictException, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { EMPLOYEE_SCHEDULE_OVERLAP_CODE } from "application/policies/employee-schedule-invariants.policy";
import { applyClientServiceRecordCompletion, isClientCompletionBeforeStart } from "application/services/service-record-client-completion.service";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { refreshTokenExpiry } from "application/services/service-record-schedule-realignment.service";
import { ServiceRecordTokenService } from "application/services/service-record-token.service";
import { getServiceRecordTokenExpiresAt } from "domain/constants/service-record-link-message";
import { loadClientServiceStatus } from "infrastructure/database/utils/client-record-completion.loader";
import { captureServiceRecordError } from "infrastructure/observability/service-record-sentry";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";
import { matchesWhere } from "../utils/prisma-where-evaluator";

jest.mock("infrastructure/observability/service-record-sentry", () => ({
    captureServiceRecordError: jest.fn(),
}));

const branchId = "11111111-1111-1111-1111-111111111111";
const clientId = 17;
const scope = { branchId, clientId };
const at = (day: string) => new Date(`${day}T00:00:00Z`);
const now = new Date("2026-12-11T15:05:00Z");
const expiry = new Date("2026-12-12T15:00:00Z");

function setup({ end = "2026-12-18", session = "2026-12-10", twins = false, priorCompletion = false } = {}, id = clientId) {
    const scope = { branchId, clientId: id };
    const originalEnd = at(end);
    const schedule = {
        id: 40, ...scope, primaryEmployeeId: 20, secondaryEmployeeId: null, startDate: at("2026-11-20"),
        endDate: originalEnd, replaced: false, terminatedAt: null, primaryEmployee: { id: 20, name: "QA", phone: null },
    };
    const client = {
        id, branchId, deletedAt: null, startDate: schedule.startDate, endDate: originalEnd, duration: 12,
        fullPrice: "100000", bookingConfirmedAt: at("2026-11-01"), serviceStatus: "active", fetalConfirmation: null,
        employeeSchedules: [schedule],
    };
    const assignment = {
        id: "assignment-1", employeeId: 20, scheduleId: schedule.id, startDate: schedule.startDate, endDate: originalEnd,
        employeeNameSnapshot: "QA", employeePhoneSnapshot: null, schedule,
    };
    const makeCase = (id: string, day: string, completedAt: Date | null) => ({
        id, ...scope, babyId: null, client, startDate: client.startDate, endDate: originalEnd, completedAt,
        requiredSessionCount: 1 as number | null, status: completedAt ? "READY_TO_FINALIZE" : "IN_PROGRESS",
        momName: "QA", momBirth: "900101", babyName: "QA", babyBirth: "261101", deliveryType: "자연분만", babyWeight: "3.2",
        assignments: [assignment], days: [{ serviceDate: at(day), caseSessionIndex: 1, locked: true, momApproval: "approved" }],
        version: 0, currentRevisionId: null, finalizedAt: null,
    });
    const first = makeCase("case-1", session, priorCompletion ? now : null);
    const second = makeCase("case-2", "2026-12-11", null);
    const cases = twins ? [first, second] : [first];
    const assignments = [{ ...assignment, branchId, serviceRecordCase: first }];
    const reminderRule = { branchId, eventType: "SERVICE_END", offsetType: "BEFORE_DAYS" };
    const reminders = ["pending", "needs_setup", "processing"].map(status => ({
        ...scope, status, claimToken: status === "processing" ? "active-claim" : null, canceledByUser: false, rule: reminderRule,
    }));
    let latch: { createdAt: Date; afterPayload: object } | null = null;
    let tokenExpiry = getServiceRecordTokenExpiresAt(originalEnd);
    const tx = {
        // Backfill discovery and write-set locks use distinct tagged SQL statements.
        $queryRaw: jest.fn(async (sql: Prisma.Sql) => sql.strings.join("?").includes("FROM client\n")
            ? [scope]
            : [{ id }]),
        $executeRaw: jest.fn(),
        admin_audit_event: {
            findFirst: jest.fn(async () => latch),
            findMany: jest.fn(async () => latch ? [{ targetId: String(id) }] : []),
            create: jest.fn(async ({ data }) => { latch = data; }),
        },
        client: {
            findFirst: jest.fn(async () => ({ ...client })),
            findUnique: jest.fn(async () => ({ ...client })),
            updateMany: jest.fn(async ({ data }) => { Object.assign(client, data); return { count: 1 }; }),
        },
        client_note: { create: jest.fn() },
        employee_schedule: {
            findMany: jest.fn(async ({ where }) => client.employeeSchedules.filter(row => matchesWhere(row, where))),
            findFirst: jest.fn(async ({ where }) => client.employeeSchedules.find(row => matchesWhere(row, where)) ?? null),
            findUnique: jest.fn(async () => ({ ...schedule })),
            updateMany: jest.fn(async ({ where, data }) => {
                const rows = client.employeeSchedules.filter(row => matchesWhere(row, where));
                rows.forEach(row => Object.assign(row, data));
                return { count: rows.length };
            }),
        },
        service_record_case: {
            findFirst: jest.fn(async () => ({ ...first })),
            findUnique: jest.fn(async ({ where }) => ({ ...cases.find(({ id }) => id === where.id)! })),
            findMany: jest.fn(async () => cases.map(record => ({ ...record }))),
            update: jest.fn(async ({ where, data }) => {
                const record = cases.find(({ id }) => id === where.id)!;
                Object.assign(record, data);
                return { ...record };
            }),
            updateMany: jest.fn(async ({ where, data }) => {
                cases.filter(row => matchesWhere(row, where)).forEach(record => Object.assign(record, data));
            }),
        },
        service_record_assignment: {
            findMany: jest.fn(async () => [{ ...assignment }]),
            update: jest.fn(),
            updateMany: jest.fn(async ({ where, data }) => {
                assignments.filter(row => matchesWhere(row, where)).forEach(row => Object.assign(row, data));
            }),
        },
        service_record: { findMany: jest.fn(async () => []), updateMany: jest.fn() },
        service_record_token: {
            updateMany: jest.fn(async ({ data }) => {
                if (data.expiresAt) tokenExpiry = data.expiresAt;
                return { count: 1 };
            }),
        },
        service_record_day: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
        eformsign_doc: { updateMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        message_trigger_rule: { upsert: jest.fn(), findUnique: jest.fn().mockResolvedValue({ id: "system:message_automation_intent" }) },
        message_trigger_job: { upsert: jest.fn(), updateMany: jest.fn(async ({ where, data }) => {
            reminders.filter(row => matchesWhere(row, where)).forEach(row => Object.assign(row, data));
        }) },
    };
    const prisma = {
        ...tx,
        $queryRaw: jest.fn(async (sql: Prisma.Sql) => tx.$queryRaw(sql)),
        $transaction: jest.fn(async (work) => work(tx)),
    };
    const fence = { appendScheduleWriteFence: jest.fn() };
    const messages = { reconcileServiceRecordDateRules: jest.fn(async () => { expect(latch).not.toBeNull(); }) };
    const service = new ServiceRecordLifecycleService(prisma as never, createHolidayCalendarStub(), fence as never, messages as never);
    return { service, client, schedule, assignment: assignments[0]!, assignments, reminders, first, second, tx, prisma, fence, messages,
        tokenExpiry: () => tokenExpiry };
}

describe("client service-record completion", () => {
    beforeEach(() => {
        jest.useFakeTimers().setSystemTime(now);
        jest.mocked(captureServiceRecordError).mockClear();
    });
    afterEach(() => jest.useRealTimers());

    it("skips client completion on submission when the last counted day is before the client start date", async () => {
        const f = setup({ session: "2026-11-18" });
        const record = await f.service.recompute(f.first.id, f.tx as never);
        const originalEnd = at("2026-12-18");

        expect(f.client.endDate).toEqual(originalEnd);
        expect(f.schedule.endDate).toEqual(originalEnd);
        expect(f.assignment.endDate).toEqual(originalEnd);
        expect(record.endDate).toEqual(originalEnd);
        expect(f.first.completedAt).toEqual(now);
        expect(f.tx.admin_audit_event.create).not.toHaveBeenCalled();
        expect(f.tokenExpiry()).toEqual(getServiceRecordTokenExpiresAt(originalEnd));
        expect(f.tx.employee_schedule.updateMany).not.toHaveBeenCalled();
        expect(f.tx.service_record_case.updateMany).not.toHaveBeenCalled();
        expect(f.tx.service_record_assignment.updateMany).not.toHaveBeenCalled();
        expect(f.tx.service_record_token.updateMany).not.toHaveBeenCalled();
        expect(f.tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
        expect(f.tx.message_trigger_job.upsert).not.toHaveBeenCalled();
        expect(f.fence.appendScheduleWriteFence).not.toHaveBeenCalled();
        expect(f.tx.client.updateMany.mock.calls.some(([{ data }]) => "endDate" in data)).toBe(false);
    });

    it("warns once when submission completion is skipped before the client start date", async () => {
        const f = setup({ session: "2026-11-18" });
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        try {
            await f.service.recompute(f.first.id, f.tx as never);

            expect(warn.mock.calls).toStrictEqual([[{
                message: "Completion skipped: last counted record is before the client start date",
                clientId,
                errorCode: "BEFORE_START",
            }]]);
        } finally {
            warn.mockRestore();
        }
    });

    it("skips completion and message reconciliation on root recompute before the client start date", async () => {
        const f = setup({ session: "2026-11-18" });
        await f.service.recompute(f.first.id);

        expect(f.messages.reconcileServiceRecordDateRules).not.toHaveBeenCalled();
        expect(f.client.endDate).toEqual(at("2026-12-18"));
        expect(f.tx.admin_audit_event.create).not.toHaveBeenCalled();
    });

    it("returns false before beforeWrite when the last counted day precedes the client start date", async () => {
        const f = setup({ session: "2026-11-18", priorCompletion: true });
        const beforeWrite = jest.fn();

        await expect(applyClientServiceRecordCompletion(f.tx as never, scope, now, f.fence as never, { beforeWrite }))
            .resolves.toBe(false);
        expect(beforeWrite).not.toHaveBeenCalled();
        expect(f.tx.client.updateMany).not.toHaveBeenCalled();
        expect(f.tx.admin_audit_event.create).not.toHaveBeenCalled();
    });

    it("completes when the last counted day is on the client start date", async () => {
        const f = setup({ session: "2026-11-20" });
        await f.service.recompute(f.first.id, f.tx as never);

        expect(f.client.endDate).toEqual(at("2026-11-20"));
        expect(f.client.serviceStatus).toBe("completed");
        expect(f.tx.admin_audit_event.create).toHaveBeenCalledTimes(1);
    });

    it("detects only count-complete records before the start date without writing or warning", async () => {
        const before = setup({ session: "2026-11-18", priorCompletion: true });
        const onStart = setup({ session: "2026-11-20", priorCompletion: true });
        const missingDay = setup({ session: "2026-11-18", priorCompletion: true });
        missingDay.first.requiredSessionCount = 2;
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        try {
            await expect(isClientCompletionBeforeStart(before.tx as never, scope)).resolves.toBe(true);
            await expect(isClientCompletionBeforeStart(onStart.tx as never, scope)).resolves.toBe(false);
            await expect(isClientCompletionBeforeStart(missingDay.tx as never, scope)).resolves.toBe(false);

            for (const { tx, fence } of [before, onStart, missingDay]) {
                expect(tx.admin_audit_event.create).not.toHaveBeenCalled();
                expect(tx.client.updateMany).not.toHaveBeenCalled();
                expect(tx.employee_schedule.updateMany).not.toHaveBeenCalled();
                expect(tx.service_record_case.updateMany).not.toHaveBeenCalled();
                expect(tx.service_record_assignment.updateMany).not.toHaveBeenCalled();
                expect(tx.service_record_token.updateMany).not.toHaveBeenCalled();
                expect(tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
                expect(tx.message_trigger_job.upsert).not.toHaveBeenCalled();
                expect(fence.appendScheduleWriteFence).not.toHaveBeenCalled();
            }
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    it("repeatedly skips backfill before the client start date without a BEFORE_START warning", async () => {
        const f = setup({ session: "2026-11-18", priorCompletion: true });
        const backfillAt = new Date("2026-12-14T05:00:00Z");
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        try {
            await expect(f.service.backfillCompletedClients(backfillAt)).resolves.toBe(0);
            await expect(f.service.backfillCompletedClients(backfillAt)).resolves.toBe(0);

            expect(f.client.endDate).toEqual(at("2026-12-18"));
            expect(f.tx.client.updateMany).not.toHaveBeenCalled();
            expect(f.tx.admin_audit_event.create).not.toHaveBeenCalled();
            expect(f.messages.reconcileServiceRecordDateRules).not.toHaveBeenCalled();
            expect(captureServiceRecordError).not.toHaveBeenCalled();
            expect(warn).not.toHaveBeenCalledWith(expect.objectContaining({ errorCode: "BEFORE_START" }));
        } finally {
            warn.mockRestore();
        }
    });

    it("preserves the existing rule that the last counted day across all cases decides completion", async () => {
        const f = setup({ session: "2026-11-18", twins: true });
        await f.service.recompute(f.first.id, f.tx as never);
        await f.service.recompute(f.second.id, f.tx as never);

        expect(f.client.endDate).toEqual(at("2026-12-11"));
        expect(f.client.serviceStatus).toBe("completed");
        expect(f.tx.admin_audit_event.create).toHaveBeenCalledTimes(1);
    });

    it.each(["2026-12-18", "2026-12-06"])("sets the period to the last counted day from an original end of %s", async (end) => {
        const f = setup({ end });
        const record = await f.service.recompute(f.first.id, f.tx as never);
        expect(f.client.endDate).toEqual(at("2026-12-10"));
        expect(f.schedule.endDate).toEqual(f.client.endDate);
        expect(f.assignment.endDate).toEqual(f.client.endDate);
        expect(record.endDate).toEqual(f.client.endDate);
        expect(record.requiredSessionCount).toBe(1);
        expect(f.client.duration).toBe(12);
        expect(f.client.fullPrice).toBe("100000");
        expect(f.first.days[0]?.serviceDate).toEqual(at("2026-12-10"));
        expect(f.client.serviceStatus).toBe("completed");
        expect(f.tokenExpiry()).toEqual(expiry);
        expect(f.tx.admin_audit_event.create).toHaveBeenCalledWith({ data: expect.objectContaining({
            beforePayload: { endDate: at(end).toISOString() },
            afterPayload: { endDate: f.client.endDate.toISOString(), completedAt: now.toISOString() },
        }) });
        expect(f.fence.appendScheduleWriteFence).toHaveBeenCalledWith(f.tx, expect.objectContaining({ ...scope, scheduleIds: [40] }));
        expect(f.tx.client_note.create).not.toHaveBeenCalled();
        expect(f.tx.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ branchId, clientId, rule: { is: {
                branchId, eventType: "SERVICE_END", OR: [{ offsetType: "BEFORE_DAYS" }, { templateKey: "SERVICE_END_REMINDER" }],
            } } }),
            data: expect.objectContaining({ status: "canceled", canceledAt: now }),
        }));
        expect(f.tx.message_trigger_job.upsert).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ dedupeKey: expect.stringContaining(":dates:service-record-completion") }),
        }));
    });

    it("waits for the last countable sibling and preserves end+8 while incomplete", async () => {
        const f = setup({ twins: true });
        await f.service.recompute(f.first.id, f.tx as never);
        expect(f.first.completedAt).toEqual(now);
        expect(f.second.completedAt).toBeNull();
        expect(f.client.serviceStatus).toBe("active");
        expect(f.tokenExpiry()).toEqual(getServiceRecordTokenExpiresAt(at("2026-12-18")));
        expect(f.tx.admin_audit_event.create).not.toHaveBeenCalled();

        await f.service.recompute(f.second.id, f.tx as never);
        expect(f.first.endDate).toEqual(at("2026-12-11"));
        expect(f.second.endDate).toEqual(f.first.endDate);
        expect(f.client.endDate).toEqual(f.first.endDate);
        expect(f.tokenExpiry()).toEqual(expiry);
        expect(f.client.serviceStatus).toBe("completed");
    });

    it("moves only the schedule and assignment ending on the original client end date", async () => {
        const f = setup();
        const earlier = { ...f.schedule, id: 39, endDate: at("2026-12-05") };
        f.schedule.startDate = at("2026-12-06");
        f.assignment.startDate = f.schedule.startDate;
        f.client.employeeSchedules.unshift(earlier);
        const earlierAssignment = { ...f.assignment, id: "assignment-earlier", scheduleId: earlier.id, schedule: earlier,
            startDate: earlier.startDate, endDate: earlier.endDate };
        f.assignments.unshift(earlierAssignment);

        await f.service.recompute(f.first.id, f.tx as never);

        expect([earlier.endDate, f.schedule.endDate]).toEqual([at("2026-12-05"), at("2026-12-10")]);
        expect([earlierAssignment.endDate, f.assignment.endDate]).toEqual([at("2026-12-05"), at("2026-12-10")]);
        expect(f.fence.appendScheduleWriteFence).toHaveBeenCalledWith(f.tx, expect.objectContaining({ scheduleIds: [40] }));
    });

    it("completes and latches even when extending the schedule would overlap an active schedule", async () => {
        const f = setup({ end: "2026-12-06" });
        const later = { ...f.schedule, id: 41, startDate: at("2026-12-07"), endDate: at("2026-12-18") };
        f.client.employeeSchedules.push(later);
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        try {
            await f.service.recompute(f.first.id, f.tx as never);

            expect(f.client).toMatchObject({ endDate: at("2026-12-10"), serviceStatus: "completed" });
            expect(f.tx.admin_audit_event.create).toHaveBeenCalledTimes(1);
            expect(f.tokenExpiry()).toEqual(expiry);
            expect(f.schedule.endDate).toEqual(at("2026-12-06"));
            expect(f.assignment.endDate).toEqual(at("2026-12-06"));
            expect(f.tx.employee_schedule.updateMany).not.toHaveBeenCalled();
            expect(f.tx.service_record_assignment.updateMany).not.toHaveBeenCalled();
            expect(f.fence.appendScheduleWriteFence).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith(expect.objectContaining({ scheduleId: 40, errorCode: EMPLOYEE_SCHEDULE_OVERLAP_CODE }));
        } finally {
            warn.mockRestore();
        }
    });

    it("cancels pending and needs-setup reminders while preserving a claimed reminder", async () => {
        const f = setup();
        const claimed = { ...f.reminders[2]! };

        await f.service.recompute(f.first.id, f.tx as never);

        expect(f.reminders.map(({ status }) => status)).toEqual(["canceled", "canceled", "processing"]);
        expect(f.reminders[2]).toEqual(claimed);
    });

    it.each(["FINALIZING", "MIGRATION_REVIEW_REQUIRED", "TERMINATED_REVIEW_REQUIRED"])(
        "keeps the period of a twin's sibling in %s", async (status) => {
            const f = setup({ twins: true });
            Object.assign(f.second, { status, completedAt: now });
            const siblingBefore = { ...f.second };

            await f.service.recompute(f.first.id, f.tx as never);

            expect(f.client.serviceStatus).toBe("completed");
            expect(f.first.endDate).toEqual(f.client.endDate);
            expect(f.client.endDate).not.toEqual(siblingBefore.endDate);
            expect(f.second).toEqual(siblingBefore);
        },
    );

    it("syncs a latched finalized case to the admin period without writing token expiry", async () => {
        const f = setup();
        await f.service.recompute(f.first.id, f.tx as never);
        f.first.status = "DOCUMENTS_CREATED";
        f.client.endDate = at("2026-12-22");
        f.tx.service_record_token.updateMany.mockClear();

        await f.service.syncFinalizedPeriods(clientId, f.tx as never, branchId);

        expect(f.first.endDate).toEqual(f.client.endDate);
        expect(f.tx.service_record_token.updateMany).not.toHaveBeenCalled();
        expect(f.tokenExpiry()).toEqual(expiry);
    });

    it("keeps N on a latched legacy case when syncing an admin date change", async () => {
        const f = setup({ session: "2026-11-20" });
        f.first.requiredSessionCount = 3;
        f.first.days.push(
            { serviceDate: at("2026-11-23"), caseSessionIndex: 2, locked: true, momApproval: "approved" },
            { serviceDate: at("2026-11-24"), caseSessionIndex: 3, locked: true, momApproval: "approved" },
        );
        await f.service.recompute(f.first.id, f.tx as never);
        expect(f.first.currentRevisionId).toBeNull();
        expect(f.first.endDate).toEqual(at("2026-11-24"));
        f.client.endDate = at("2026-11-23");

        await f.service.ensureAllForClient(clientId, f.tx as never, await createHolidayCalendarStub().forBranch(branchId));

        expect(f.first.endDate).toEqual(f.client.endDate);
        expect(f.first.requiredSessionCount).toBe(3);
    });

    it("keeps the latch below the start gate after edits, recompute and expiry refreshes", async () => {
        const f = setup({ session: "2026-11-30" });
        await f.service.recompute(f.first.id, f.tx as never);
        f.first.days[0]!.locked = false;
        f.first.days[0]!.serviceDate = at("2026-12-02");
        await f.service.recompute(f.first.id, f.tx as never);

        expect(f.first.completedAt).toEqual(now);
        expect(f.client.endDate).toEqual(at("2026-11-30"));
        expect(await loadClientServiceStatus(f.tx as never, branchId, clientId, { ...f.client, endDate: at("2026-12-22") }, now))
            .toBe("completed");
        f.tx.service_record_token.updateMany.mockClear();
        await f.service.ensureAllForClient(clientId, f.tx as never, await createHolidayCalendarStub().forBranch(branchId));
        await refreshTokenExpiry(f.tx as never, branchId, f.first.id, at("2026-12-22"), { raiseOnly: true });
        await refreshTokenExpiry(f.tx as never, branchId, f.first.id, at("2026-12-22"));
        const tokens = new ServiceRecordTokenService(f.prisma as never);
        await tokens.extendExpiryForSchedule(f.schedule.id, at("2026-12-30"), f.tx as never);
        await tokens.extendExpiryForCase(f.first.id, at("2026-12-30"), f.tx as never);
        expect(f.tx.service_record_token.updateMany.mock.calls.every(([args]) => !args.data.expiresAt)).toBe(true);
        expect(f.tokenExpiry()).toEqual(expiry);
    });

    it("dispatches the completion path after a root recompute commits", async () => {
        const f = setup();
        await f.service.recompute(f.first.id);
        expect(f.messages.reconcileServiceRecordDateRules).toHaveBeenCalledWith(branchId, clientId, {
            startDate: false, endDate: true, scheduleIds: [], recordCompletion: true,
        });
    });

    it("rejects root recompute when the client end date changes before the completion write", async () => {
        const f = setup();
        const originalEnd = f.client.endDate;
        f.tx.client.updateMany.mockImplementationOnce(async () => {
            f.client.endDate = at("2026-12-22");
            return { count: 0 };
        });

        const recompute = f.service.recompute(f.first.id);

        await expect(recompute).rejects.toBeInstanceOf(ConflictException);
        await expect(recompute).rejects.toMatchObject({
            status: 409,
            response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" },
        });
        expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(f.tx.client.updateMany).toHaveBeenCalledTimes(1);
        expect(f.tx.client.updateMany).toHaveBeenCalledWith({
            where: { id: clientId, branchId, deletedAt: null, endDate: originalEnd, serviceStatus: "active" },
            data: { endDate: at("2026-12-10"), serviceStatus: "completed" },
        });

        // The case recompute and schedule period write precede the client write in the transaction.
        const [clientWrite] = f.tx.client.updateMany.mock.invocationCallOrder;
        expect(f.tx.employee_schedule.updateMany).toHaveBeenCalledTimes(1);
        expect(f.tx.employee_schedule.updateMany.mock.invocationCallOrder[0]).toBeLessThan(clientWrite!);
        expect(f.tx.service_record_case.update).toHaveBeenCalledTimes(1);
        expect(f.tx.service_record_case.update.mock.invocationCallOrder[0]).toBeLessThan(clientWrite!);
        expect(f.tx.service_record_case.updateMany).not.toHaveBeenCalled();
        expect(f.tx.service_record_assignment.updateMany).not.toHaveBeenCalled();
        expect(f.tx.service_record_token.updateMany).not.toHaveBeenCalled();
        expect(f.tx.admin_audit_event.create).not.toHaveBeenCalled();
        expect(f.tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
        expect(f.tx.message_trigger_job.upsert).not.toHaveBeenCalled();
        expect(f.messages.reconcileServiceRecordDateRules).not.toHaveBeenCalled();
    });

    it("backfills once using the existing completion instant and dispatches at backfill time", async () => {
        const f = setup({ priorCompletion: true });
        const backfillAt = new Date("2026-12-14T05:00:00Z");
        await expect(f.service.backfillCompletedClients(backfillAt)).resolves.toBe(1);
        await expect(f.service.backfillCompletedClients(backfillAt)).resolves.toBe(0);
        expect(f.client.endDate).toEqual(at("2026-12-10"));
        expect(f.tokenExpiry()).toEqual(expiry);
        expect(f.tx.client.updateMany).toHaveBeenCalledTimes(1);
        expect(f.tx.admin_audit_event.create).toHaveBeenCalledTimes(1);
        expect(f.tx.admin_audit_event.create).toHaveBeenCalledWith({ data: expect.objectContaining({ createdAt: backfillAt }) });
        expect(f.messages.reconcileServiceRecordDateRules).toHaveBeenCalledTimes(1);
    });

    it("backfills the next client after a completion write conflict and retries the failed client later", async () => {
        const failed = setup({ end: "2026-12-10", priorCompletion: true }, 16);
        const valid = setup({ priorCompletion: true });
        const failedScope = { branchId, clientId: failed.client.id };
        valid.prisma.$queryRaw.mockResolvedValueOnce([failedScope, scope]).mockResolvedValueOnce([failedScope]);
        valid.prisma.$transaction.mockImplementationOnce(async (work) => work(failed.tx));
        failed.tx.client.updateMany.mockResolvedValueOnce({ count: 0 });
        const log = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

        try {
            await expect(valid.service.backfillCompletedClients(now)).resolves.toBe(1);

            expect(failed.client.serviceStatus).toBe("active");
            expect(failed.tx.admin_audit_event.create).not.toHaveBeenCalled();
            expect(valid.client.serviceStatus).toBe("completed");
            expect(valid.tx.admin_audit_event.create).toHaveBeenCalledWith({
                data: expect.objectContaining({ targetId: String(clientId) }),
            });
            expect(valid.messages.reconcileServiceRecordDateRules).toHaveBeenCalledTimes(1);
            expect(valid.messages.reconcileServiceRecordDateRules).toHaveBeenCalledWith(branchId, clientId,
                expect.objectContaining({ recordCompletion: true }));
            expect(log.mock.calls).toEqual([[{
                event: "service_record_completion_backfill_failed",
                ...failedScope,
                errorName: "ConflictException",
            }]]);
            expect(captureServiceRecordError).toHaveBeenCalledWith(expect.any(ConflictException), {
                operation: "auto-finalize", handled: true, clientId: failedScope.clientId, statusCode: 409,
            });

            valid.prisma.$transaction.mockImplementationOnce(async (work) => work(failed.tx));
            await expect(valid.service.backfillCompletedClients(now)).resolves.toBe(1);
            expect(failed.tx.admin_audit_event.create).toHaveBeenCalledWith({
                data: expect.objectContaining({ targetId: String(failed.client.id) }),
            });
        } finally {
            log.mockRestore();
        }
    });

    it("captures an unexpected backfill failure and still completes the next client", async () => {
        const f = setup({ priorCompletion: true });
        const failedScope = { branchId, clientId: 16 };
        const failure = new TypeError("Unexpected completion failure");
        f.prisma.$queryRaw.mockResolvedValueOnce([failedScope, scope]);
        f.prisma.$transaction.mockRejectedValueOnce(failure);
        const log = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

        try {
            await expect(f.service.backfillCompletedClients(now)).resolves.toBe(1);
            expect(captureServiceRecordError).toHaveBeenCalledTimes(1);
            expect(captureServiceRecordError).toHaveBeenCalledWith(failure, {
                operation: "auto-finalize", handled: true, clientId: failedScope.clientId,
            });
            expect(log.mock.calls).toEqual([[{
                event: "service_record_completion_backfill_failed",
                ...failedScope,
                errorName: "TypeError",
            }]]);
            expect(f.client.serviceStatus).toBe("completed");
            expect(f.messages.reconcileServiceRecordDateRules).toHaveBeenCalledWith(branchId, clientId,
                expect.objectContaining({ recordCompletion: true }));
        } finally {
            log.mockRestore();
        }
    });

    it("aborts the backfill when the transaction cannot connect to the database", async () => {
        const f = setup({ priorCompletion: true });
        const error = new Prisma.PrismaClientKnownRequestError("Database unavailable", {
            code: "P1001", clientVersion: "test",
        });
        f.prisma.$queryRaw.mockResolvedValueOnce([{ branchId, clientId: 16 }, scope]);
        f.prisma.$transaction.mockRejectedValueOnce(error);

        await expect(f.service.backfillCompletedClients(now)).rejects.toBe(error);
        expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it("pages past more rejected clients than the batch size to reach a valid completion", async () => {
        const f = setup({ priorCompletion: true });
        const rejectedIds = [11, 12, 13];
        const candidateIds = [...rejectedIds, clientId];
        let lockedClientId: number;
        f.prisma.$queryRaw.mockImplementation(async (sql) => {
            const cursorIndex = sql.strings.findIndex(part => part.includes("client.id >"));
            const afterId = cursorIndex === -1 ? 0 : Number(sql.values[cursorIndex]);
            return candidateIds.filter(id => id > afterId).slice(0, Number(sql.values.at(-1)))
                .map(id => ({ branchId, clientId: id }));
        });
        f.tx.$queryRaw.mockImplementation(async (sql) => {
            if (sql.strings.join("?").includes('FROM "client"')) lockedClientId = Number(sql.values[0]);
            return [{ id: clientId }];
        });
        f.tx.service_record_case.findMany.mockImplementation(async () => [{
            ...f.first,
            requiredSessionCount: lockedClientId === 12 ? null : lockedClientId === clientId ? 1 : 2,
        }]);

        expect(await f.service.backfillCompletedClients(now, 2)).toBe(1);

        expect(f.prisma.$transaction).toHaveBeenCalledTimes(4);
        expect(f.tx.admin_audit_event.create).toHaveBeenCalledTimes(1);
        expect(f.tx.admin_audit_event.create).toHaveBeenCalledWith({ data: expect.objectContaining({ targetId: String(clientId) }) });
        expect(f.messages.reconcileServiceRecordDateRules).toHaveBeenCalledTimes(1);
    });

    it("leaves clients whose original end predates the rule unchanged", async () => {
        const f = setup({ end: "2026-11-30", session: "2026-11-30", priorCompletion: true });
        await expect(f.service.backfillCompletedClients(now)).resolves.toBe(0);
        expect(f.client.endDate).toEqual(at("2026-11-30"));
        expect(f.tokenExpiry()).toEqual(getServiceRecordTokenExpiresAt(at("2026-11-30")));
        expect(f.tx.client.updateMany).not.toHaveBeenCalled();
        expect(f.tx.admin_audit_event.create).not.toHaveBeenCalled();
    });
});
