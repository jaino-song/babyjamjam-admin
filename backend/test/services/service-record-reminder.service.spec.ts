import { Logger } from "@nestjs/common";
import { MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import {
    SERVICE_RECORD_MISSED_DATES_RULE_ID,
    SERVICE_RECORD_REMINDER_RULE_ID,
    serviceRecordMissedDatesDedupeKey,
    serviceRecordReminderDedupeKey,
} from "domain/constants/service-record-reminder-message";
import type { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import { KR_BUILTIN_CALENDAR, UnsupportedKoreanHolidayYearError } from "domain/utils/business-days";
import { ServiceRecordReminderRuleService } from "application/services/service-record-reminder-rule.service";
import { ServiceRecordReminderService, ServiceRecordReminderUnitReader } from "application/services/service-record-reminder.service";
import * as sentry from "infrastructure/observability/service-record-sentry";
import {
    addBaby, addCase, addClient, addEmployee, addOwner, addSchedule, addSubmittedDay, caseUuid, createReminderDb,
    emptyReminderTables, REMINDER_BRANCH_ID, utc, type ReminderTables, type Row,
} from "../fixtures/service-record-reminder-db.fixture";

// Thursday 2026-12-10 is the missed day; the run is on Friday 2026-12-11.
const RUN_0905 = new Date("2026-12-11T00:05:00.000Z");
const CASE = caseUuid(1);
const BABY_1 = "b0000000-0000-4000-8000-000000000001";
const BABY_2 = "b0000000-0000-4000-8000-000000000002";

type StoredJob = { job: MessageTriggerJobEntity; status: string };

function setup(options: { ruleOff?: string[]; parentOn?: boolean; calendarFor?: (policy: { sunday: boolean }) => unknown } = {}) {
    const tables: ReminderTables = emptyReminderTables();
    const db = createReminderDb(tables);
    const stored = new Map<string, StoredJob>();
    const jobs = {
        insertPendingIfAbsent: jest.fn(async (job: MessageTriggerJobEntity) => {
            const existing = stored.get(job.dedupeKey);
            if (existing) return { created: false, job: existing.job };
            stored.set(job.dedupeKey, { job, status: "pending" });
            return { created: true, job };
        }),
    };
    const ruleRows = new Map<string, Row>([
        [SERVICE_RECORD_REMINDER_RULE_ID, { id: SERVICE_RECORD_REMINDER_RULE_ID, branchId: null, isActive: true }],
        [SERVICE_RECORD_MISSED_DATES_RULE_ID, { id: SERVICE_RECORD_MISSED_DATES_RULE_ID, branchId: null, isActive: true }],
    ]);
    const rulePrisma = {
        message_trigger_rule: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ruleRows.get(where.id) ?? null) },
        message_trigger_rule_branch_override: {
            findUnique: jest.fn(async ({ where }: { where: { branchId_ruleId: { ruleId: string } } }) =>
                options.ruleOff?.includes(where.branchId_ruleId.ruleId) ? { isActive: false } : null),
        },
    };
    const rules = new ServiceRecordReminderRuleService(
        rulePrisma as never,
        {} as never,
        { getTriggerDispatchEnabled: jest.fn().mockResolvedValue(options.parentOn ?? true) } as never,
    );
    const calendar = options.calendarFor
        ? new Proxy(KR_BUILTIN_CALENDAR, {
            get: (target, property, receiver) => property === "withServiceDays"
                ? (policy: { sunday: boolean }) => options.calendarFor!(policy)
                : Reflect.get(target, property, receiver),
        })
        : KR_BUILTIN_CALENDAR;
    const reader = new ServiceRecordReminderUnitReader(db as never, { forBranch: jest.fn().mockResolvedValue(calendar) } as never);
    const branches = { findAllActive: jest.fn().mockResolvedValue([{ id: REMINDER_BRANCH_ID, name: "서울지점" }]) };
    const service = new ServiceRecordReminderService(branches as never, jobs as never, rules, reader);

    // One active client with a primary caregiver (9), a secondary caregiver (12) and one open case.
    addEmployee(tables);
    addEmployee(tables, { id: 12, name: "박보조", phone: "01099998888" });
    addClient(tables);
    addSchedule(tables);
    addCase(tables, CASE);
    return { tables, jobs, stored, service, rules };
}

const jobsOf = (stored: Map<string, StoredJob>) => [...stored.values()].map(({ job }) => job);

describe("ServiceRecordReminderService.run", () => {
    beforeEach(() => {
        jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        jest.spyOn(sentry, "captureBackendError").mockImplementation(() => undefined);
    });
    afterEach(() => jest.restoreAllMocks());

    describe("reminder A: one job for yesterday's missed day", () => {
        it("creates one job with the brief's fields for a missed service day", async () => {
            const { service, stored } = setup();

            const result = await service.run(RUN_0905);

            expect(result).toMatchObject({ today: "2026-12-11", created: 1, alreadyExisted: 0, errors: [] });
            const [job] = jobsOf(stored);
            expect(job).toMatchObject({
                branchId: REMINDER_BRANCH_ID,
                ruleId: SERVICE_RECORD_REMINDER_RULE_ID,
                templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_REMINDER,
                clientId: 10,
                employeeScheduleId: 55,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                recipientPhone: "01012345678",
                status: "pending",
            });
            expect(job!.payload).toMatchObject({
                clientId: 10, clientName: "김산모", employeeId: 9, employeeName: "이관리", scheduleId: 55,
                recipientName: "이관리", recipientPhone: "01012345678",
                templateVariables: {
                    branchName: "서울지점", employeeName: "이관리", clientName: "김산모", missedDate: "12월 10일(목)",
                    reminderKind: "missed_day", reminderDate: "2026-12-10",
                },
            });
        });

        it("uses the exact dedupe key of the builder", async () => {
            const { service, stored } = setup();
            await service.run(RUN_0905);
            expect([...stored.keys()]).toEqual([
                serviceRecordReminderDedupeKey({ clientId: 10, scheduleId: 55, employeeId: 9, date: "2026-12-10" }),
            ]);
            expect([...stored.keys()][0]).toBe(
                "system:service_record_reminder:client:10:schedule:55:employee:9:date:2026-12-10",
            );
        });

        it("never sets recipientEmployeeId and never puts a recordLinkGroup in the payload", async () => {
            const { service, stored } = setup();
            await service.run(RUN_0905);
            const [job] = jobsOf(stored);
            expect(job as unknown as Row).not.toHaveProperty("recipientEmployeeId");
            expect(job!.payload).not.toHaveProperty("recordLinkGroup");
            expect(job!.payload).not.toHaveProperty("recipientEmployeeId");
        });

        it("creates nothing when the day has a submitted record", async () => {
            const { service, tables, stored } = setup();
            addSubmittedDay(tables, CASE, "2026-12-10");
            await service.run(RUN_0905);
            expect(stored.size).toBe(0);
        });

        it("counts a record that was never submitted as missing", async () => {
            const { service, tables, stored } = setup();
            addSubmittedDay(tables, CASE, "2026-12-10", { submittedAt: null });
            await service.run(RUN_0905);
            expect(stored.size).toBe(1);
        });

        it.each([
            ["a Saturday (12/12)", "2026-12-13T00:05:00.000Z"],
            ["a Sunday (12/13)", "2026-12-14T00:05:00.000Z"],
            ["a public holiday (Christmas, 12/25)", "2026-12-26T00:05:00.000Z"],
        ])("creates nothing when yesterday was %s, not a service day of this client", async (_name, now) => {
            const { service, stored } = setup();
            await service.run(new Date(now));
            expect(stored.size).toBe(0);
        });

        it("counts a Saturday for a client who is served on Saturdays", async () => {
            const { service, tables, stored } = setup();
            tables["client"]![0]!["allowSaturdayService"] = true;
            await service.run(new Date("2026-12-13T00:05:00.000Z"));
            const [job] = jobsOf(stored);
            expect(job!.payload.templateVariables["reminderDate"]).toBe("2026-12-12");
            expect(job!.payload.templateVariables["missedDate"]).toBe("12월 12일(토)");
        });

        it("creates nothing for a day outside the case period", async () => {
            const { service, tables, stored } = setup();
            tables["service_record_case"]![0]!["endDate"] = utc("2026-12-09");
            await service.run(RUN_0905);
            expect(stored.size).toBe(0);
        });

        it("creates nothing for a day outside the assignment range", async () => {
            const { service, tables, stored } = setup();
            tables["employee_schedule"]![0]!["startDate"] = utc("2026-12-11");
            await service.run(RUN_0905);
            expect(stored.size).toBe(0);
        });

        it("creates nothing when the required number of submitted days is already reached", async () => {
            const { service, tables, stored } = setup();
            tables["service_record_case"]![0]!["requiredSessionCount"] = 1;
            addSubmittedDay(tables, CASE, "2026-12-03");
            await service.run(RUN_0905);
            expect(stored.size).toBe(0);
        });

        it("evaluates a case with no baby yet like any other", async () => {
            const { service, tables, stored } = setup();
            expect(tables["service_record_case"]![0]!["babyId"]).toBeNull();
            await service.run(RUN_0905);
            expect(stored.size).toBe(1);
        });

        it("does not create a reminder for a day older than yesterday", async () => {
            const { service, tables, stored } = setup();
            addSubmittedDay(tables, CASE, "2026-12-10");
            // 12/09 (the day before yesterday) has no record, yesterday has one.
            await service.run(RUN_0905);
            expect(stored.size).toBe(0);
        });

        it("creates nothing when today is the client's end date (reminder B takes over)", async () => {
            const { service, tables, stored } = setup();
            tables["client"]![0]!["endDate"] = utc("2026-12-11");
            await service.run(RUN_0905);
            expect([...stored.values()].map(({ job }) => job.ruleId)).toEqual([SERVICE_RECORD_MISSED_DATES_RULE_ID]);
        });
    });

    describe("units: who gets the reminder", () => {
        function twins(setupResult: ReturnType<typeof setup>, ownerOf2: number) {
            const { tables } = setupResult;
            tables["service_record_case"]!.length = 0;
            tables["service_record_assignment"]!.length = 0;
            addBaby(tables, BABY_1, 1);
            addBaby(tables, BABY_2, 2);
            addCase(tables, caseUuid(1), { babyId: BABY_1 });
            addCase(tables, caseUuid(2), { babyId: BABY_2 });
            addOwner(tables, BABY_1, 9);
            addOwner(tables, BABY_2, ownerOf2);
        }

        it("twins with one caregiver, one baby's day missing: one job", async () => {
            const ctx = setup();
            twins(ctx, 9);
            addSubmittedDay(ctx.tables, caseUuid(1), "2026-12-10");
            await ctx.service.run(RUN_0905);
            const created = jobsOf(ctx.stored);
            expect(created).toHaveLength(1);
            expect(created[0]).toMatchObject({ recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE });
            expect(created[0]!.payload.employeeId).toBe(9);
        });

        it("twins with a caregiver each: only the caregiver of the missing case gets one, with the right recipient type", async () => {
            const ctx = setup();
            ctx.tables["employee_schedule"]![0]!["secondaryEmployeeId"] = 12;
            twins(ctx, 12);
            addSubmittedDay(ctx.tables, caseUuid(1), "2026-12-10");
            await ctx.service.run(RUN_0905);
            const created = jobsOf(ctx.stored);
            expect(created).toHaveLength(1);
            expect(created[0]).toMatchObject({
                recipientType: MessageTriggerRecipientType.SECONDARY_EMPLOYEE, recipientPhone: "01099998888",
            });
            expect(created[0]!.payload).toMatchObject({ employeeId: 12, employeeName: "박보조" });
        });

        it("twins with a caregiver each, both missing: one job per caregiver", async () => {
            const ctx = setup();
            ctx.tables["employee_schedule"]![0]!["secondaryEmployeeId"] = 12;
            twins(ctx, 12);
            await ctx.service.run(RUN_0905);
            expect(jobsOf(ctx.stored).map((job) => job.recipientType).sort()).toEqual(
                [MessageTriggerRecipientType.PRIMARY_EMPLOYEE, MessageTriggerRecipientType.SECONDARY_EMPLOYEE].sort(),
            );
        });

        it("a baby case with no owner caregiver belongs to nobody and creates nothing", async () => {
            const ctx = setup();
            twins(ctx, 9);
            ctx.tables["service_record_baby_assignment"]!.length = 0;
            await ctx.service.run(RUN_0905);
            expect(ctx.stored.size).toBe(0);
        });

        it("a baby owner who is neither the primary nor the secondary caregiver gets nothing", async () => {
            const ctx = setup();
            addEmployee(ctx.tables, { id: 77, name: "다른사람", phone: "01077776666" });
            twins(ctx, 77);
            addSubmittedDay(ctx.tables, caseUuid(1), "2026-12-10");
            await ctx.service.run(RUN_0905);
            expect(ctx.stored.size).toBe(0);
        });

        it("replaced assignment: nothing for the former caregiver; the current caregiver only for days of their own assignment", async () => {
            const ctx = setup();
            // The old assignment (55) was replaced on 12/10; the new one (56) belongs to caregiver 12 from 12/10.
            ctx.tables["employee_schedule"]![0]!["replaced"] = true;
            addSchedule(ctx.tables, { id: 56, startDate: utc("2026-12-10"), primaryEmployeeId: 12 });
            ctx.tables["service_record_assignment"]!.push({
                id: "a-56", branchId: REMINDER_BRANCH_ID, scheduleId: 56, serviceRecordCaseId: CASE,
                startDate: utc("2026-12-10"), endDate: utc("2026-12-31"),
            });
            await ctx.service.run(RUN_0905);
            const created = jobsOf(ctx.stored);
            expect(created).toHaveLength(1);
            expect(created[0]).toMatchObject({ employeeScheduleId: 56, recipientPhone: "01099998888" });
            expect(created[0]!.payload.employeeId).toBe(12);
        });

        it("the current caregiver gets no reminder for a day before their assignment started", async () => {
            const ctx = setup();
            ctx.tables["employee_schedule"]![0]!["replaced"] = true;
            addSchedule(ctx.tables, { id: 56, startDate: utc("2026-12-11"), primaryEmployeeId: 12 });
            ctx.tables["service_record_assignment"]!.push({
                id: "a-56", branchId: REMINDER_BRANCH_ID, scheduleId: 56, serviceRecordCaseId: CASE,
                startDate: utc("2026-12-11"), endDate: utc("2026-12-31"),
            });
            await ctx.service.run(RUN_0905);
            expect(ctx.stored.size).toBe(0);
        });

        it.each([
            ["the caregiver's automatic SMS is off", (tables: ReminderTables) => { tables["employee"]![0]!["smsAutomationEnabled"] = false; }],
            ["the caregiver has no phone", (tables: ReminderTables) => { tables["employee"]![0]!["phone"] = null; }],
            ["the caregiver's phone is not a mobile number", (tables: ReminderTables) => { tables["employee"]![0]!["phone"] = "0212345678"; }],
            ["the caregiver is deleted", (tables: ReminderTables) => { tables["employee"]![0]!["deletedAt"] = new Date("2026-12-05T00:00:00.000Z"); }],
            ["the client is terminated", (tables: ReminderTables) => { tables["client"]![0]!["serviceStatus"] = "terminated"; }],
            ["the client is deleted", (tables: ReminderTables) => { tables["client"]![0]!["deletedAt"] = new Date("2026-12-05T00:00:00.000Z"); }],
            ["the client is not yet booked", (tables: ReminderTables) => { tables["client"]![0]!["bookingConfirmedAt"] = null; }],
            ["the assignment is terminated", (tables: ReminderTables) => { tables["employee_schedule"]![0]!["terminatedAt"] = new Date("2026-12-09T00:00:00.000Z"); }],
            ["the case is completed", (tables: ReminderTables) => { tables["service_record_case"]![0]!["completedAt"] = new Date("2026-12-09T00:00:00.000Z"); }],
            ["the case is finalized", (tables: ReminderTables) => { tables["service_record_case"]![0]!["status"] = "COMPLETED"; }],
        ])("creates nothing when %s", async (_name, mutate) => {
            const ctx = setup();
            mutate(ctx.tables);
            await ctx.service.run(RUN_0905);
            expect(ctx.stored.size).toBe(0);
        });

        it("creates nothing when the branch has switched the rule off, but still creates the other reminder", async () => {
            const ctx = setup({ ruleOff: [SERVICE_RECORD_REMINDER_RULE_ID] });
            await ctx.service.run(RUN_0905);
            expect(ctx.stored.size).toBe(0);

            const ctxEnd = setup({ ruleOff: [SERVICE_RECORD_REMINDER_RULE_ID] });
            ctxEnd.tables["client"]![0]!["endDate"] = utc("2026-12-11");
            await ctxEnd.service.run(RUN_0905);
            expect(jobsOf(ctxEnd.stored).map((job) => job.ruleId)).toEqual([SERVICE_RECORD_MISSED_DATES_RULE_ID]);
        });

        it("creates nothing when the branch's automation switch is off", async () => {
            const ctx = setup({ parentOn: false });
            await ctx.service.run(RUN_0905);
            expect(ctx.stored.size).toBe(0);
        });
    });

    describe("reminder B: the list at the end date", () => {
        function endsToday(ctx: ReturnType<typeof setup>, submitted: string[]) {
            ctx.tables["client"]![0]!["endDate"] = utc("2026-12-11");
            for (const date of submitted) addSubmittedDay(ctx.tables, CASE, date);
        }

        it("yesterday missed and today the end date: B only, no A, with the missed dates in date order joined by a comma", async () => {
            const ctx = setup();
            endsToday(ctx, ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"]);

            await ctx.service.run(RUN_0905);

            const created = jobsOf(ctx.stored);
            expect(created).toHaveLength(1);
            expect(created[0]).toMatchObject({
                ruleId: SERVICE_RECORD_MISSED_DATES_RULE_ID,
                templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_MISSED_DATES,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                employeeScheduleId: 55,
                dedupeKey: serviceRecordMissedDatesDedupeKey({ clientId: 10, scheduleId: 55, employeeId: 9, endDate: "2026-12-11" }),
            });
            expect(created[0]!.dedupeKey).toBe(
                "system:service_record_missed_dates:client:10:schedule:55:employee:9:end:2026-12-11",
            );
            expect(created[0]!.payload.templateVariables).toMatchObject({
                branchName: "서울지점", employeeName: "이관리", clientName: "김산모",
                missedDates: "12월 9일(수), 12월 10일(목)", reminderKind: "missed_dates", reminderDate: "2026-12-11",
            });
        });

        it("the end date with no missed day creates nothing", async () => {
            const ctx = setup();
            endsToday(ctx, ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
            await ctx.service.run(RUN_0905);
            expect(ctx.stored.size).toBe(0);
        });

        it("a day that is not the end date creates no B", async () => {
            const ctx = setup();
            await ctx.service.run(RUN_0905);
            expect(jobsOf(ctx.stored).map((job) => job.ruleId)).toEqual([SERVICE_RECORD_REMINDER_RULE_ID]);
        });
    });

    describe("idempotence and timing", () => {
        it("a second run the same morning creates nothing", async () => {
            const { service, stored, jobs } = setup();
            const first = await service.run(RUN_0905);
            const second = await service.run(new Date("2026-12-11T00:15:00.000Z"));
            expect(first.created).toBe(1);
            expect(second).toMatchObject({ created: 0, alreadyExisted: 1 });
            expect(stored.size).toBe(1);
            expect(jobs.insertPendingIfAbsent).toHaveBeenCalledTimes(2);
        });

        it.each(["pending", "canceled", "sent"])("leaves an existing %s job exactly as it was", async (status) => {
            const { service, stored } = setup();
            await service.run(RUN_0905);
            const [key, entry] = [...stored.entries()][0]!;
            entry.status = status;
            const before = structuredClone(entry.job.payload);
            const sameObject = entry.job;

            await service.run(new Date("2026-12-11T01:00:00.000Z"));

            expect(stored.size).toBe(1);
            expect(stored.get(key)!.job).toBe(sameObject);
            expect(stored.get(key)!.status).toBe(status);
            expect(stored.get(key)!.job.payload).toEqual(before);
        });

        it.each([
            ["a run before 09:00 is held to 09:00", "2026-12-10T23:59:00.000Z", "2026-12-11T00:00:00.000Z"],
            ["a run at 09:05 is scheduled at the time of the run", "2026-12-11T00:05:00.000Z", "2026-12-11T00:05:00.000Z"],
            ["a run at 10:10 is scheduled at 10:10, not at 09:00", "2026-12-11T01:10:00.000Z", "2026-12-11T01:10:00.000Z"],
        ])("%s", async (_name, now, expected) => {
            const { service, stored } = setup();
            await service.run(new Date(now));
            const [job] = jobsOf(stored);
            expect(job!.scheduledFor.toISOString()).toBe(expected);
        });
    });

    describe("failures", () => {
        it("one client's failure is reported and does not stop the run for the others", async () => {
            const ctx = setup({
                calendarFor: (policy) => policy.sunday
                    ? { isBusinessDay: () => { throw new UnsupportedKoreanHolidayYearError(2030); } }
                    : KR_BUILTIN_CALENDAR,
            });
            // A second client whose calendar cannot answer, with its own assignment and case.
            addClient(ctx.tables, { id: 20, name: "이산모", allowSundayService: true });
            addSchedule(ctx.tables, { id: 66, clientId: 20 });
            addCase(ctx.tables, caseUuid(9), { clientId: 20 }, 66);

            const result = await ctx.service.run(RUN_0905);

            expect(result.created).toBe(1);
            expect(jobsOf(ctx.stored)[0]).toMatchObject({ clientId: 10 });
            expect(result.errors).toHaveLength(1);
            expect(result.errors[0]).toMatchObject({ branchId: REMINDER_BRANCH_ID, clientId: 20, scheduleId: 66 });
            expect(sentry.captureBackendError).toHaveBeenCalledWith(
                expect.any(UnsupportedKoreanHolidayYearError), { handled: true, operation: "service-record-reminder:run" },
            );
        });

        it("a failing branch does not stop the other branches", async () => {
            const ctx = setup();
            const branches = ctx.service as unknown as { branches: { findAllActive: jest.Mock } };
            branches.branches.findAllActive.mockResolvedValue([
                { id: "22222222-2222-4222-8222-222222222222", name: "다른지점" },
                { id: REMINDER_BRANCH_ID, name: "서울지점" },
            ]);
            const rules = (ctx.service as unknown as { rules: ServiceRecordReminderRuleService }).rules;
            const original = rules.isRuleEnabledForBranch.bind(rules);
            jest.spyOn(rules, "isRuleEnabledForBranch").mockImplementation(async (branchId, ruleId) => {
                if (branchId.startsWith("2222")) throw new Error("branch settings unavailable");
                return original(branchId, ruleId);
            });

            const result = await ctx.service.run(RUN_0905);

            expect(result.created).toBe(1);
            expect(result.errors).toHaveLength(1);
            expect(result.errors[0]).toMatchObject({ branchId: "22222222-2222-4222-8222-222222222222" });
        });

        it("reads each branch with a bounded number of queries, not one per client", async () => {
            const ctx = setup();
            for (let id = 100; id < 120; id += 1) {
                addClient(ctx.tables, { id });
                addSchedule(ctx.tables, { id: id + 1000, clientId: id });
                addCase(ctx.tables, caseUuid(id), { clientId: id }, id + 1000);
            }
            const db = (ctx.service as unknown as { reader: { prisma: Record<string, { findMany: jest.Mock }> } }).reader.prisma;

            await ctx.service.run(RUN_0905);

            const reads = Object.values(db).reduce((sum, model) => sum + model.findMany.mock.calls.length, 0);
            expect(reads).toBeLessThanOrEqual(10);
        });
    });
});
