import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { refreshTokenExpiry } from "application/services/service-record-schedule-realignment.service";
import { ServiceRecordTokenService } from "application/services/service-record-token.service";
import { getServiceRecordTokenExpiresAt } from "domain/constants/service-record-link-message";
import { loadClientServiceStatus } from "infrastructure/database/utils/client-record-completion.loader";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";

const branchId = "11111111-1111-1111-1111-111111111111";
const clientId = 17;
const scope = { branchId, clientId };
const at = (day: string) => new Date(`${day}T00:00:00Z`);
const now = new Date("2026-12-11T15:05:00Z");
const expiry = new Date("2026-12-12T15:00:00Z");

function setup({ end = "2026-12-18", session = "2026-12-10", twins = false, priorCompletion = false } = {}) {
    const originalEnd = at(end);
    const schedule = {
        id: 40, ...scope, primaryEmployeeId: 20, secondaryEmployeeId: null, startDate: at("2026-11-20"),
        endDate: originalEnd, replaced: false, terminatedAt: null, primaryEmployee: { id: 20, name: "QA", phone: null },
    };
    const client = {
        id: clientId, branchId, deletedAt: null, startDate: schedule.startDate, endDate: originalEnd, duration: 12,
        fullPrice: "100000", bookingConfirmedAt: at("2026-11-01"), serviceStatus: "active", fetalConfirmation: null,
        employeeSchedules: [schedule],
    };
    const assignment = {
        id: "assignment-1", employeeId: 20, scheduleId: schedule.id, startDate: schedule.startDate, endDate: originalEnd,
        employeeNameSnapshot: "QA", employeePhoneSnapshot: null, schedule,
    };
    const makeCase = (id: string, day: string, completedAt: Date | null) => ({
        id, ...scope, babyId: null, client, startDate: client.startDate, endDate: originalEnd, completedAt,
        requiredSessionCount: 1, status: completedAt ? "READY_TO_FINALIZE" : "IN_PROGRESS",
        momName: "QA", momBirth: "900101", babyName: "QA", babyBirth: "261101", deliveryType: "자연분만", babyWeight: "3.2",
        assignments: [assignment], days: [{ serviceDate: at(day), caseSessionIndex: 1, locked: true, momApproval: "approved" }],
        version: 0, currentRevisionId: null, finalizedAt: null,
    });
    const first = makeCase("case-1", session, priorCompletion ? now : null);
    const second = makeCase("case-2", "2026-12-11", null);
    const cases = twins ? [first, second] : [first];
    let latch: { createdAt: Date; afterPayload: object } | null = null;
    let tokenExpiry = getServiceRecordTokenExpiresAt(originalEnd);
    const tx = {
        // Backfill discovery and write-set locks use distinct tagged SQL statements.
        $queryRaw: jest.fn(async (sql: { strings: string[] }) => sql.strings.join("?").includes("FROM client\n")
            ? [scope]
            : [{ id: clientId }]),
        $executeRaw: jest.fn(),
        admin_audit_event: {
            findFirst: jest.fn(async () => latch),
            findMany: jest.fn(async () => latch ? [{ targetId: String(clientId) }] : []),
            create: jest.fn(async ({ data }) => { latch = data; }),
        },
        client: {
            findFirst: jest.fn(async () => ({ ...client })),
            findUnique: jest.fn(async () => ({ ...client })),
            updateMany: jest.fn(async ({ data }) => { Object.assign(client, data); return { count: 1 }; }),
        },
        client_note: { create: jest.fn() },
        employee_schedule: {
            findMany: jest.fn(async () => [{ ...schedule }]),
            findUnique: jest.fn(async () => ({ ...schedule })),
            updateMany: jest.fn(async ({ data }) => { Object.assign(schedule, data); return { count: 1 }; }),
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
            updateMany: jest.fn(async ({ data }) => { cases.forEach(record => Object.assign(record, data)); }),
        },
        service_record_assignment: {
            findMany: jest.fn(async () => [{ ...assignment }]),
            update: jest.fn(),
            updateMany: jest.fn(async ({ data }) => { Object.assign(assignment, data); }),
        },
        service_record: { findMany: jest.fn(async () => []), updateMany: jest.fn() },
        service_record_token: {
            updateMany: jest.fn(async ({ data }) => {
                if (data.expiresAt) tokenExpiry = data.expiresAt;
                return { count: 1 };
            }),
        },
        service_record_day: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
        eformsign_doc: { updateMany: jest.fn() },
        message_trigger_rule: { upsert: jest.fn(), findUnique: jest.fn().mockResolvedValue({ id: "system:message_automation_intent" }) },
        message_trigger_job: { upsert: jest.fn(), updateMany: jest.fn() },
    };
    const prisma = { ...tx, $transaction: jest.fn(async (work) => work(tx)) };
    const fence = { appendScheduleWriteFence: jest.fn() };
    const messages = { reconcileServiceRecordDateRules: jest.fn(async () => { expect(latch).not.toBeNull(); }) };
    const service = new ServiceRecordLifecycleService(prisma as never, createHolidayCalendarStub(), fence as never, messages as never);
    return { service, client, schedule, assignment, first, second, tx, prisma, fence, messages, tokenExpiry: () => tokenExpiry };
}

describe("client service-record completion", () => {
    beforeEach(() => jest.useFakeTimers().setSystemTime(now));
    afterEach(() => jest.useRealTimers());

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

    it("leaves clients whose original end predates the rule unchanged", async () => {
        const f = setup({ end: "2026-11-30", session: "2026-11-30", priorCompletion: true });
        await expect(f.service.backfillCompletedClients(now)).resolves.toBe(0);
        expect(f.client.endDate).toEqual(at("2026-11-30"));
        expect(f.tokenExpiry()).toEqual(getServiceRecordTokenExpiresAt(at("2026-11-30")));
        expect(f.tx.client.updateMany).not.toHaveBeenCalled();
        expect(f.tx.admin_audit_event.create).not.toHaveBeenCalled();
    });
});
