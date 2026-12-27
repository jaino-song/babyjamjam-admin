import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { AdminServiceRecordService } from "application/services/admin-service-record.service";
import { recordLinkHash } from "application/services/service-record-link-group-source";
import { serviceRecordSignatureFingerprint } from "application/utils/service-record-signature-fingerprint";
import { MESSAGE_AUTOMATION_PARENT_DISABLED_REASON } from "application/services/message-automation-activation.service";
import { MessageTriggerService } from "application/services/message-trigger.service";
import { ServiceRecordLinkService } from "application/services/service-record-link.service";
import {
    SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON,
    SERVICE_RECORD_LINK_RULE_ID,
    SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY,
} from "domain/constants/service-record-link-message";
import { EFORMSIGN_DOCUMENT_KIND } from "domain/entities/eformsign-doc.entity";
import type { IServiceRecordEditRepository } from "domain/repositories/service-record-edit.repository.interface";
import { KOREAN_HOLIDAY_CALENDAR, createKrBusinessDayCalendar } from "domain/utils/business-days";
import { PrismaService } from "infrastructure/database/prisma.service";
import { AdminServiceRecordMissingSessionRepository } from "infrastructure/database/repositories/admin-service-record-missing-session.repository";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";

describe("AdminServiceRecordService", () => {
    const branchId = "11111111-1111-4111-8111-111111111111";
    const caseId = "22222222-2222-4222-8222-222222222222";
    const persistedCase = { id: caseId, babyId: null, days: [], status: "IN_PROGRESS", requiredSessionCount: 0 };
    const createPrisma = () => {
        const findCase = jest.fn().mockResolvedValue(null);
        return {
            $transaction: jest.fn(async (run: (tx: { $queryRaw: jest.Mock }) => Promise<unknown>) => run({
                $queryRaw: jest.fn().mockResolvedValue([{ id: "case-1", status: "failed", version: 3 }]),
            })),
            client: { findFirst: jest.fn().mockResolvedValue({ id: 100, fetalConfirmation: null }) },
            service_record_case: {
                findFirst: findCase,
                findMany: jest.fn(async () => {
                    const row = await findCase();
                    return row ? [{ babyId: null, _count: { days: 0 }, ...row }] : [];
                }),
            },
            client_baby: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
            service_record_baby_assignment: { findMany: jest.fn().mockResolvedValue([]) },
            service_record_assignment: { findMany: jest.fn().mockResolvedValue([]) },
            service_record: { findMany: jest.fn().mockResolvedValue([]) },
            service_record_day: { findFirst: jest.fn().mockResolvedValue(null) },
            employee_schedule: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
            message_trigger_job: { findMany: jest.fn().mockResolvedValue([]) },
            message_log: { findMany: jest.fn().mockResolvedValue([]) },
            eformsign_doc: { findMany: jest.fn().mockResolvedValue([]) },
        };
    };

    const createLinkService = () => ({
        prepareLink: jest.fn().mockResolvedValue({
            serviceRecordUrl: "https://mobile.test/service-record/efl_prepared",
            preparedLinkToken: "efl_prepared",
            expiresAt: new Date("2026-07-13T01:00:00.000Z"),
        }),
        sendNow: jest.fn().mockResolvedValue({
            scheduledFor: new Date("2026-07-03T01:00:00.000Z"),
            jobId: "job-manual",
        }),
        resetLink: jest.fn().mockResolvedValue({
            serviceRecordUrl: "https://mobile.test/service-record/efl_reset",
            expiresAt: new Date("2026-07-13T01:00:00.000Z"),
        }),
    });
    const createTriggerService = () => ({
        dispatchPendingJobNow: jest.fn().mockResolvedValue({
            id: "job-manual",
            status: "sent",
        }),
    });

    const createSchedule = (id: number, startDate: string) => ({
        id,
        branchId,
        clientId: 100,
        startDate: new Date(startDate),
        endDate: new Date("2026-07-12T00:00:00.000Z"),
        replaced: false,
        primaryEmployee: {
            id: 30 + id,
            name: `제공${id}`,
            phone: `010-0000-000${id}`,
        },
        client: {
            id: 100,
            name: "김산모",
            duration: 5,
            startDate: new Date("2026-07-01T00:00:00.000Z"),
            endDate: new Date("2026-07-07T00:00:00.000Z"),
        },
        serviceRecord: null,
        serviceRecordDays: [],
        serviceRecordTokens: [],
    });

    describe("latest unbound submitted service date in the overview", () => {
        const firstBaby = { id: "baby-1", ordinal: 1, active: true };
        const secondBaby = { id: "baby-2", ordinal: 2, active: true };
        const activeCase = { ...persistedCase, babyId: firstBaby.id, _count: { days: 0 } };
        const retiredCase = { ...activeCase, id: "retired-case", babyId: secondBaby.id };

        function setup() {
            const prisma = createPrisma();
            const service = new AdminServiceRecordService(
                prisma as never, createLinkService() as never, createTriggerService() as never, createHolidayCalendarStub(),
            );
            return { prisma, service };
        }

        it.each([
            [new Date("2026-07-20T00:00:00.000Z"), "2026-07-20"],
            [null, null],
        ])("returns %s as a date-only value in the twins summary", async (serviceDate, expected) => {
            const { prisma, service } = setup();
            prisma.client_baby.findMany.mockResolvedValue([firstBaby, secondBaby]);
            prisma.service_record_case.findMany.mockResolvedValue([activeCase]);
            prisma.service_record_day.findFirst.mockResolvedValue(serviceDate ? { serviceDate } : null);

            const overview = await service.getClientOverview(branchId, 100);

            expect(overview).toMatchObject({
                cases: [{ caseId, submittedSessions: 0 }],
                record: null,
                assignments: [],
                latestUnboundSubmittedServiceDate: expected,
            });
            expect(prisma.service_record_day.findFirst).toHaveBeenCalledTimes(1);
            expect(prisma.service_record_day.findFirst).toHaveBeenCalledWith({
                where: {
                    branchId,
                    locked: true,
                    serviceRecordCaseId: null,
                    schedule: {
                        branchId,
                        clientId: 100,
                        client: { branchId, deletedAt: null },
                        primaryEmployee: { branchId },
                    },
                },
                orderBy: { serviceDate: "desc" },
                select: { serviceDate: true },
            });
            expect(prisma.employee_schedule.findMany).not.toHaveBeenCalled();
        });

        it("supplies the date when the only case is retired and the overview returns a summary", async () => {
            const { prisma, service } = setup();
            prisma.client_baby.findMany.mockResolvedValue([{ ...secondBaby, active: false }]);
            prisma.service_record_case.findMany.mockResolvedValue([retiredCase]);
            prisma.service_record_day.findFirst.mockResolvedValue({ serviceDate: new Date("2026-07-20") });

            await expect(service.getClientOverview(branchId, 100)).resolves.toMatchObject({
                cases: [{ caseId: retiredCase.id, retired: true }],
                record: null,
                assignments: [],
                latestUnboundSubmittedServiceDate: "2026-07-20",
            });
        });

        function setupWithAutoSelectedCase() {
            const { prisma, service } = setup();
            prisma.client_baby.findMany.mockResolvedValue([firstBaby]);
            prisma.service_record_case.findMany
                .mockResolvedValueOnce([activeCase, retiredCase])
                .mockResolvedValueOnce([activeCase])
                .mockResolvedValue([activeCase, retiredCase]);
            prisma.service_record_case.findFirst.mockResolvedValue(activeCase);
            return { prisma, service };
        }

        it("supplies the date when one of multiple cases is selected automatically", async () => {
            const { prisma, service } = setupWithAutoSelectedCase();
            prisma.service_record_day.findFirst.mockResolvedValue({ serviceDate: new Date("2026-07-20") });

            const overview = await service.getClientOverview(branchId, 100);

            expect(overview).toMatchObject({
                cases: [{ caseId, retired: false }, { caseId: retiredCase.id, retired: true }],
                record: { id: caseId, sessions: [] },
                assignments: [],
                latestUnboundSubmittedServiceDate: "2026-07-20",
            });
            expect(prisma.employee_schedule.findMany).toHaveBeenCalledWith(expect.objectContaining({
                include: expect.objectContaining({
                    serviceRecordDays: { where: { branchId, OR: [{ serviceRecordCaseId: caseId }] }, orderBy: { sessionIndex: "asc" } },
                }),
            }));
            expect(prisma.service_record_day.findFirst).toHaveBeenCalledTimes(1);
        });

        it("omits the date on a specific case overview", async () => {
            const { prisma, service } = setup();
            prisma.client_baby.findMany.mockResolvedValue([firstBaby, secondBaby]);
            prisma.service_record_case.findMany.mockResolvedValue([activeCase]);
            prisma.service_record_case.findFirst.mockResolvedValue(activeCase);

            expect(await service.getClientOverview(branchId, 100, caseId)).not.toHaveProperty("latestUnboundSubmittedServiceDate");
            expect(prisma.service_record_day.findFirst).not.toHaveBeenCalled();
        });

        it("omits the date on the editor path with signatures", async () => {
            const { prisma, service } = setupWithAutoSelectedCase();

            expect(await service.getClientEditor(branchId, 100)).not.toHaveProperty("latestUnboundSubmittedServiceDate");
            expect(prisma.service_record_day.findFirst).not.toHaveBeenCalled();
        });

        it("skips the lookup when the client is missing, deleted or outside the branch", async () => {
            const { prisma, service } = setup();
            prisma.client.findFirst.mockResolvedValue(null);

            const overview = await service.getClientOverview(branchId, 100);

            expect(overview).toEqual({ record: null, assignments: [], legacyLinkAssignment: null });
            expect(prisma.client.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: 100, branchId, deletedAt: null },
            }));
            expect(prisma.service_record_day.findFirst).not.toHaveBeenCalled();
        });

        it("skips the lookup when the automatically selected case can no longer be loaded", async () => {
            const { prisma, service } = setupWithAutoSelectedCase();
            prisma.service_record_case.findFirst.mockResolvedValue(null);

            await expect(service.getClientOverview(branchId, 100)).rejects.toMatchObject({ status: 404 });
            expect(prisma.service_record_day.findFirst).not.toHaveBeenCalled();
        });
    });

    describe("case summary baby names", () => {
        const first = { ...persistedCase, babyId: "baby-first", babyName: " 이아기 ", _count: { days: 0 } };
        const second = { ...first, id: "33333333-3333-4333-8333-333333333333", babyId: "baby-second", babyName: "이애기" };
        const retired = { ...first, id: "retired-case", babyId: "baby-retired", babyName: "보관 이름" };
        const legacy = { ...first, id: "legacy-case", babyId: null, babyName: "기존 이름" };
        const caseRows = [second, retired, first, legacy];

        function setup(fetalConfirmation: string, activeCount = 2) {
            const prisma = createPrisma();
            prisma.client.findFirst.mockResolvedValue({ id: 100, fetalConfirmation });
            prisma.client_baby.findMany.mockResolvedValue([
                { id: retired.babyId, ordinal: 1, active: false },
                { id: first.babyId, ordinal: 2, active: true },
                { id: second.babyId, ordinal: 4, active: activeCount === 2 },
            ]);
            const service = new AdminServiceRecordService(
                prisma as never, createLinkService() as never, createTriggerService() as never, createHolidayCalendarStub(),
            );
            return { service, prisma };
        }

        it("lists each active child's own persisted name by active rank in an ambiguous overview", async () => {
            const { service, prisma } = setup("CONFIRMED");
            prisma.service_record_case.findMany.mockResolvedValueOnce([second, first]).mockResolvedValueOnce(caseRows);
            const overview = await service.getClientOverview(branchId, 100);

            expect(overview.record).toBeNull();
            expect(overview.assignments).toEqual([]);
            expect(overview.cases).toMatchObject([
                { caseId: first.id, babyId: first.babyId, rank: 1, babyCount: 2, babyName: "이아기" },
                { caseId: second.id, babyId: second.babyId, rank: 2, babyCount: 2, babyName: "이애기" },
                { caseId: retired.id, rank: null, retired: true },
                { caseId: legacy.id, rank: null, legacyName: "기존 이름" },
            ]);
            expect(overview.cases?.[2]).not.toHaveProperty("babyName");
            expect(overview.cases?.[3]).not.toHaveProperty("babyName");
            expect(prisma.service_record_case.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
                where: { branchId, clientId: 100, client: { branchId, deletedAt: null } },
            }));
        });

        it("keeps the editor's selected record and the summary names bound to their case IDs", async () => {
            const { service, prisma } = setup("CONFIRMED");
            prisma.service_record_case.findMany.mockResolvedValueOnce([second]).mockResolvedValueOnce(caseRows);
            prisma.service_record_case.findFirst.mockResolvedValue(second);

            const editor = await service.getClientEditor(branchId, 100, second.id);

            expect(editor.record).toMatchObject({ id: second.id, header: { babyName: "이애기" } });
            expect(editor.cases?.find(({ caseId }) => caseId === first.id)).toHaveProperty("babyName", "이아기");
            expect(editor.cases?.find(({ caseId }) => caseId === second.id)).toHaveProperty("babyName", "이애기");
        });

        it.each([
            ["UNCONFIRMED", 2, null], ["CONFIRMED", 1, 1],
        ])("omits the summary name for %s with %s active babies", async (confirmation, activeCount, babyCount) => {
            const { service, prisma } = setup(confirmation, activeCount);
            prisma.service_record_case.findMany.mockResolvedValue([first]);
            prisma.service_record_case.findFirst.mockResolvedValue(first);

            const { cases } = await service.getClientOverview(branchId, 100);

            expect(cases).toMatchObject([{ caseId: first.id, rank: 1, babyCount }]);
            expect(cases?.[0]).not.toHaveProperty("babyName");
        });
    });

    describe("planned end date in the overview", () => {
        const plannedVector = (...dates: string[]) => dates.map((serviceDate, index) => ({
            sessionIndex: index + 1, serviceDate, originalDate: serviceDate,
            assignmentId: "assignment-10", scheduleId: 10, employeeId: 7, provenanceVersion: "revision-1",
        }));
        const storedEnd = "2026-12-07";
        const plannedEnd = "2026-12-16";
        const extendedPlan = plannedVector("2026-12-04", plannedEnd);

        async function loadOverview(plannedSessions: ReturnType<typeof plannedVector> | null, requiredSessionCount: number | null) {
            const prisma = createPrisma();
            prisma.service_record_case.findFirst.mockResolvedValue({
                ...persistedCase,
                startDate: new Date("2026-12-01"),
                endDate: new Date(storedEnd),
                plannedSessions,
                requiredSessionCount,
            });
            const service = new AdminServiceRecordService(prisma as never, createLinkService() as never, createTriggerService() as never, createHolidayCalendarStub());
            return service.getClientOverview(branchId, 100);
        }

        it("names the last trusted planned date even beyond the seven-day window", async () => {
            const overview = await loadOverview(extendedPlan, 2);
            expect(overview.record).toHaveProperty("plannedEndDate", plannedEnd);
        });

        it.each([
            { reason: "a plan ending on the stored end", plannedSessions: plannedVector("2026-12-04", storedEnd), requiredSessionCount: 2 },
            { reason: "no stored plan", plannedSessions: null, requiredSessionCount: 2 },
            { reason: "an incomplete vector", plannedSessions: extendedPlan, requiredSessionCount: 3 },
            { reason: "no required session count", plannedSessions: extendedPlan, requiredSessionCount: null },
        ])("returns a null planned end for $reason", async ({ plannedSessions, requiredSessionCount }) => {
            const { record } = await loadOverview(plannedSessions, requiredSessionCount);
            expect(record?.plannedEndDate).toBeNull();
        });
    });

    it.each([null, new Date("2026-11-09T06:00:00.000Z")])("includes the ISO keep timestamp in overview sessions: %s", async (keptAt) => {
        const prisma = createPrisma();
        const session = {
            caseSessionIndex: 1, sessionIndex: 11, serviceDate: new Date("2026-07-01"), locked: true,
            submittedAt: new Date("2026-07-01"), updatedAt: new Date("2026-07-01"),
            answers: {}, etcService: null, notes: null, paymentConfirmed: true, momApproval: "approved",
            employeeId: 31, employeeNameSnapshot: "Provider", formVersion: 1, periodMismatchKeptAt: keptAt,
        };
        const schedule = { ...createSchedule(1, "2026-07-01"), serviceRecordDays: [session] };
        prisma.employee_schedule.findMany.mockResolvedValue([schedule]);
        prisma.message_trigger_job.findMany.mockResolvedValue([]);
        prisma.message_log.findMany.mockResolvedValue([]);
        prisma.service_record_case.findFirst.mockResolvedValue({
            id: "case-1", status: "IN_PROGRESS", startDate: schedule.startDate, endDate: schedule.endDate,
            requiredSessionCount: 5, days: [session],
        });
        const service = new AdminServiceRecordService(prisma as never, createLinkService() as never, createTriggerService() as never, createHolidayCalendarStub());
        const overview = await service.getClientOverview(branchId, 100);
        expect(overview.record?.sessions[0]).toMatchObject({ sessionIndex: 1, periodMismatchKeptAt: keptAt?.toISOString() ?? null });
        expect(overview.assignments[0]?.sessions[0]).toMatchObject({ sessionIndex: 1, periodMismatchKeptAt: keptAt?.toISOString() ?? null });
    });

    it.each([
        ["2026-07-12T14:59:59.999Z", "active"],
        ["2026-07-12T15:00:00.000Z", "expired"],
    ])("reports token state at the next-day midnight boundary %s", async (now, state) => {
        jest.useFakeTimers().setSystemTime(new Date(now));
        try {
            const prisma = createPrisma();
            const schedule = createSchedule(1, "2026-07-01");
            Object.assign(schedule, { serviceRecordTokens: [{
                createdAt: new Date("2026-07-01T00:00:00.000Z"),
                verifiedAt: null, revokedAt: null, active: true,
                expiresAt: new Date("2026-07-12T15:00:00.000Z"),
            }] });
            prisma.employee_schedule.findMany.mockResolvedValue([schedule]);
            prisma.message_trigger_job.findMany.mockResolvedValue([]);
            prisma.message_log.findMany.mockResolvedValue([]);
            const service = new AdminServiceRecordService(
                prisma as unknown as PrismaService,
                createLinkService() as unknown as ServiceRecordLinkService,
                createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
            );
            const overview = await service.getClientOverview(branchId, 100);
            expect(overview.assignments[0]?.link.token?.state).toBe(state);
        } finally {
            jest.useRealTimers();
        }
    });

    describe("link state while the record is open", () => {
        const lapsedNow = "2026-12-20T00:00:00.000Z";
        const caseOpen = {
            id: "case-1", status: "IN_PROGRESS", completedAt: null, finalizedAt: null, babyId: null,
            startDate: new Date("2026-12-01T00:00:00.000Z"), endDate: new Date("2026-12-10T00:00:00.000Z"),
            requiredSessionCount: 5, days: [],
        };
        const tokenRow = {
            createdAt: new Date("2026-12-01T00:00:00.000Z"), verifiedAt: null as Date | null, revokedAt: null as Date | null, active: true,
            lockedAt: null as Date | null, failedAttempts: 0,
            serviceRecordCaseId: "case-1" as string | null, expiresAt: new Date("2026-12-18T15:00:00.000Z"),
        };

        beforeEach(() => jest.useFakeTimers().setSystemTime(new Date(lapsedNow)));
        afterEach(() => jest.useRealTimers());

        async function tokenOf(
            { token = {}, record = {}, client = {} }: {
                token?: Partial<typeof tokenRow>; record?: Record<string, unknown>; client?: Record<string, unknown>;
            },
        ) {
            const prisma = createPrisma();
            const schedule = createSchedule(1, "2026-12-01");
            Object.assign(schedule, {
                client: { ...schedule.client, endDate: new Date("2026-12-10T00:00:00.000Z"), serviceStatus: "in_progress", ...client },
                serviceRecordTokens: [{ ...tokenRow, ...token }],
            });
            prisma.employee_schedule.findMany.mockResolvedValue([schedule]);
            prisma.service_record_case.findFirst.mockResolvedValue({ ...caseOpen, ...record });
            const service = new AdminServiceRecordService(
                prisma as unknown as PrismaService,
                createLinkService() as unknown as ServiceRecordLinkService,
                createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
            );
            const overview = await service.getClientOverview(branchId, 100);
            return overview.assignments[0]?.link.token;
        }

        it("reports a lapsed link of an open case as active and flags it as valid until the record is complete", async () => {
            await expect(tokenOf({})).resolves.toMatchObject({ state: "active", validUntilRecordComplete: true });
        });

        it("shows a lapsed bundle member's lifetime only for the current assignment version", async () => {
            const prisma = createPrisma();
            const schedule = createSchedule(1, "2026-12-01");
            const baby = { id: "baby-1", active: true };
            const employee = { ...schedule.primaryEmployee, branchId, deletedAt: null };
            const owner = { babyId: baby.id, scheduleId: schedule.id, version: 1, endedAt: null, employee, teamSlot: { active: true } };
            const bundleMember = { assignmentVersion: 1, expiresAt: tokenRow.expiresAt };
            prisma.client.findFirst.mockResolvedValue({ id: 100, fetalConfirmation: "CONFIRMED", serviceStatus: "in_progress" });
            prisma.client_baby.findMany.mockResolvedValue([baby, { id: "baby-2", active: true }]);
            prisma.service_record_case.findFirst.mockResolvedValue({ ...caseOpen, id: caseId, babyId: baby.id });
            prisma.service_record_baby_assignment.findMany.mockResolvedValue([owner]);
            prisma.employee_schedule.findFirst.mockResolvedValue({ id: schedule.id, primaryEmployee: employee });
            prisma.employee_schedule.findMany.mockResolvedValue([{
                ...schedule,
                incarnationId: "current-schedule",
                client: { ...schedule.client, endDate: caseOpen.endDate, serviceStatus: "in_progress" },
                recordLinkBundles: [{
                    ...tokenRow, scheduleIncarnationId: "current-schedule", employeeId: employee.id,
                    expectedPhoneHash: recordLinkHash(employee.phone.replace(/\D/g, "")), members: [bundleMember],
                }],
            }]);
            const service = new AdminServiceRecordService(
                prisma as never, createLinkService() as never, createTriggerService() as never, createHolidayCalendarStub(),
            );
            const overview = () => service.getClientOverview(branchId, 100, caseId);
            expect((await overview()).assignments[0]?.link.token).toMatchObject({ state: "active", validUntilRecordComplete: true });

            owner.version++;
            expect((await overview()).assignments[0]?.link.token).toBeNull();
        });

        it("reports an older link with no case id of a single-case client the same way", async () => {
            await expect(tokenOf({ token: { serviceRecordCaseId: null } }))
                .resolves.toMatchObject({ state: "active", validUntilRecordComplete: true });
        });

        it("does not flag a link whose clock has not run out", async () => {
            await expect(tokenOf({ token: { expiresAt: new Date("2026-12-30T00:00:00.000Z") } }))
                .resolves.toMatchObject({ state: "active", validUntilRecordComplete: false });
        });

        it.each<[string, Parameters<typeof tokenOf>[0], string]>([
            ["the case is complete", { record: { completedAt: new Date("2026-12-19T00:00:00.000Z") } }, "expired"],
            ["the case is finalized", { record: { status: "DOCUMENTS_CREATED" } }, "expired"],
            ["the case is held for review", { record: { status: "TERMINATED_REVIEW_REQUIRED" } }, "expired"],
            ["the client is terminated", { client: { serviceStatus: "terminated" } }, "expired"],
            ["the client's end date is before the rule start", { client: { endDate: new Date("2026-11-30T00:00:00.000Z") } }, "expired"],
            ["the token is revoked", { token: { revokedAt: new Date("2026-12-10T00:00:00.000Z") } }, "revoked"],
            ["the token is inactive", { token: { active: false } }, "revoked"],
            ["the token is locked", { token: { lockedAt: new Date("2026-12-10T00:00:00.000Z") } }, "active"],
            ["the phone-check attempts are spent", { token: { failedAttempts: 5 } }, "active"],
        ])("does not flag the link when %s", async (_label, input, state) => {
            await expect(tokenOf(input)).resolves.toMatchObject({ state, validUntilRecordComplete: false });
        });
    });

    // A stored N is shown as is (the lifecycle ensure path caps it when the
    // period itself changes); only a case with no stored N derives it from the period.
    it.each([
        ["2026-09-03", "2026-09-08", 15, 15],
        ["2026-08-10", "2026-09-03", 15, 15],
        ["2026-09-03", "2026-09-09", 4, 4],
        ["2026-09-03", "2026-09-08", null, 4],
    ])("shows the stored count over the service period %s to %s (stored %s)", async (start, end, stored, expected) => {
        const prisma = createPrisma();
        prisma.service_record_case.findFirst.mockResolvedValue({
            id: "case-1",
            status: "IN_PROGRESS",
            startDate: new Date(start),
            endDate: new Date(end),
            requiredSessionCount: stored,
            completedAt: null,
            finalizationDueAt: new Date("2026-08-10T11:00:00.000Z"),
            finalizedAt: null,
            documentsCompletedAt: null,
            lastError: null,
            momName: null,
            momBirth: null,
            babyName: null,
            babyBirth: null,
            deliveryType: null,
            babyWeight: null,
            createdAt: new Date("2026-08-01T00:00:00.000Z"),
            updatedAt: new Date("2026-08-03T00:00:00.000Z"),
            days: [],
        } as never);
        prisma.employee_schedule.findMany.mockResolvedValue([]);

        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            createLinkService() as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );

        const overview = await service.getClientOverview(branchId, 100);

        expect(overview.record?.totalSessions).toBe(expected);
    });

    it("uses four actual days for assignments while preserving the 15-day voucher", async () => {
        const prisma = createPrisma();
        const schedule = createSchedule(1, "2026-09-03");
        schedule.endDate = new Date("2026-09-08");
        Object.assign(schedule.client, {
            startDate: schedule.startDate, endDate: schedule.endDate, duration: 15,
        });
        prisma.employee_schedule.findMany.mockResolvedValue([schedule]);
        prisma.message_trigger_job.findMany.mockResolvedValue([]);
        prisma.message_log.findMany.mockResolvedValue([]);
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            createLinkService() as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );
        const overview = await service.getClientOverview(branchId, 100);
        expect(overview.assignments[0]?.totalSessions).toBe(4);
        expect(schedule.client.duration).toBe(15);
    });

    it("counts overview totals against the branch calendar", async () => {
        const prisma = createPrisma();
        const schedule = createSchedule(1, "2026-09-03");
        schedule.endDate = new Date("2026-09-08");
        Object.assign(schedule.client, {
            startDate: schedule.startDate, endDate: schedule.endDate, duration: 15,
        });
        prisma.employee_schedule.findMany.mockResolvedValue([schedule]);
        prisma.message_trigger_job.findMany.mockResolvedValue([]);
        prisma.message_log.findMany.mockResolvedValue([]);
        prisma.service_record_case.findFirst.mockResolvedValue({
            id: "case-1",
            status: "IN_PROGRESS",
            startDate: new Date("2026-09-03"),
            endDate: new Date("2026-09-08"),
            requiredSessionCount: null,
            completedAt: null,
            finalizationDueAt: null,
            finalizedAt: null,
            documentsCompletedAt: null,
            lastError: null,
            momName: null,
            momBirth: null,
            babyName: null,
            babyBirth: null,
            deliveryType: null,
            babyWeight: null,
            createdAt: new Date("2026-08-01T00:00:00.000Z"),
            updatedAt: new Date("2026-08-03T00:00:00.000Z"),
            days: [],
        } as never);
        // The branch also closes Monday 2026-09-07.
        const branchCalendar = createKrBusinessDayCalendar(
            [...KOREAN_HOLIDAY_CALENDAR[2026]!, "2026-09-07"],
            { version: "kr-db-branch-a", supportedYears: [2026] },
        );
        const holidayCalendar = createHolidayCalendarStub();
        (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(branchCalendar);
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            createLinkService() as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService, holidayCalendar,
        );

        const overview = await service.getClientOverview(branchId, 100);

        expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId);
        expect(overview.record?.totalSessions).toBe(3);
        expect(overview.assignments[0]?.totalSessions).toBe(3);
    });

    it("asserts branch-owned client access before reading the editor overview", async () => {
        const prisma = createPrisma();
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            createLinkService() as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );
        prisma.client.findFirst.mockResolvedValue({ id: 100 });
        prisma.service_record_case.findFirst.mockResolvedValue(null);
        prisma.employee_schedule.findMany.mockResolvedValue([]);

        await expect(service.getClientEditor(branchId, 100)).resolves.toEqual({
            cases: [],
            legacyLinkAssignment: null,
            serviceDays: { saturday: false, sunday: false, holiday: false },
            record: null,
            assignments: [],
            scheduleProjection: {
                entries: [],
                blockingReasons: [{
                    code: "EDITOR_PROJECTION_UNAVAILABLE",
                    message: "서비스 예정 회차 근거를 확인할 수 없습니다.",
                }],
            },
        });

        expect(prisma.client.findFirst).toHaveBeenCalledWith({
            where: { id: 100, branchId, deletedAt: null },
            select: { fetalConfirmation: true, serviceStatus: true, allowSaturdayService: true, allowSundayService: true, allowHolidayService: true },
        });
        expect(prisma.service_record_case.findMany).toHaveBeenCalled();
        expect(prisma.employee_schedule.findMany).toHaveBeenCalled();
    });

    describe("getClientEditor admin edit confirmations", () => {
        type Revision = NonNullable<Awaited<ReturnType<IServiceRecordEditRepository["findRevisionForChanges"]>>>;
        const t1 = "2026-11-01T01:00:00.000Z";
        const t2 = "2026-11-02T01:00:00.000Z";
        const t3 = "2026-11-03T01:00:00.000Z";

        function createEditor(revisions: Revision[] = [], withProjection = true, withRepository = true) {
            const prisma = createPrisma();
            prisma.client.findFirst.mockResolvedValue({ id: 100 });
            const repository = {
                loadSource: jest.fn().mockResolvedValue(null),
                listRevisionsForChanges: jest.fn().mockResolvedValue(revisions),
            };
            const readAuditEvents = jest.fn().mockResolvedValue([]);
            const service = new AdminServiceRecordService(
                prisma as never, createLinkService() as never, createTriggerService() as never,
                createHolidayCalendarStub(), undefined, withRepository ? repository as never : undefined,
                undefined, undefined, undefined, undefined, undefined,
                { readAuditEvents } as unknown as AdminServiceRecordMissingSessionRepository,
            );
            prisma.service_record_case.findFirst.mockResolvedValue({ ...persistedCase, version: 5 });
            if (!withProjection) jest.spyOn(
                service as unknown as { loadScheduleProjection: () => Promise<unknown> }, "loadScheduleProjection",
            ).mockResolvedValueOnce(undefined);
            return { service, repository, prisma, readAuditEvents };
        }

        function revisionFixture(): Revision[] {
            const before = [1, 2, 3, 4].map((sessionIndex) => ({
                sessionIndex, serviceDate: `2026-11-0${sessionIndex}`, answers: {}, notes: null,
            }));
            const after1 = before.map((session) => ({
                ...session,
                ...(session.sessionIndex === 1 ? { answers: { care: "done" } } : {}),
                ...(session.sessionIndex === 3 ? { serviceDate: "2026-11-05" } : {}),
            }));
            const after2 = after1.map((session) => ({
                ...session, ...(session.sessionIndex === 3 ? { notes: "admin correction" } : {}),
            }));
            const plansBefore = [
                { sessionIndex: 5, serviceDate: "2026-11-06" },
                { sessionIndex: 6, serviceDate: "2026-11-09" },
            ];
            const plansAfter = [
                { sessionIndex: 5, serviceDate: "2026-11-09" },
                { sessionIndex: 6, serviceDate: "2026-11-10" },
            ];
            return [
                {
                    id: "revision-1", revisionNumber: 1, confirmedAt: new Date(t1), formVersionAtConfirm: 1,
                    beforeSnapshot: { sessions: before }, payload: { sessions: after1 }, plannedSessions: [],
                },
                {
                    id: "revision-2", revisionNumber: 2, confirmedAt: new Date(t2), formVersionAtConfirm: 1,
                    beforeSnapshot: { sessions: after1 }, payload: { sessions: after2 }, plannedSessions: [],
                },
                {
                    id: "revision-3", revisionNumber: 3, confirmedAt: new Date(t3), formVersionAtConfirm: 1,
                    beforeSnapshot: { sessions: after2, plannedSessions: plansBefore },
                    payload: { sessions: after2 }, plannedSessions: plansAfter,
                },
                {
                    id: "legacy", revisionNumber: 4, confirmedAt: new Date("2026-11-04T01:00:00.000Z"),
                    formVersionAtConfirm: 1, beforeSnapshot: null, payload: { sessions: before }, plannedSessions: [],
                },
                {
                    id: "header-only", revisionNumber: 5, confirmedAt: new Date("2026-11-05T01:00:00.000Z"),
                    formVersionAtConfirm: 1,
                    beforeSnapshot: { header: { momName: "Before" }, sessions: after2, plannedSessions: plansAfter },
                    payload: { header: { momName: "After" }, sessions: after2 }, plannedSessions: plansAfter,
                },
            ];
        }

        it.each([true, false])("returns latest confirmations including planned-only followers (projection: %s)", async (withProjection) => {
            const { service, repository } = createEditor(revisionFixture(), withProjection);
            const editor = await service.getClientEditor(branchId, 100);
            expect(editor.adminEditConfirmedAtBySession).toEqual([
                { sessionIndex: 1, confirmedAt: t1 },
                { sessionIndex: 3, confirmedAt: t2 },
                { sessionIndex: 5, confirmedAt: t3 },
                { sessionIndex: 6, confirmedAt: t3 },
            ]);
            expect(repository.listRevisionsForChanges).toHaveBeenCalledTimes(1);
            expect(repository.listRevisionsForChanges).toHaveBeenCalledWith(branchId, 100, caseId);
        });

        it("keeps the edit badge on its original date when a missing-session insertion commits during the editor read", async () => {
            const serviceDate = "2026-12-16";
            const confirmedAt = "2026-12-23T01:00:00.000Z";
            const session = { sessionIndex: 7, serviceDate };
            const { service, repository, prisma, readAuditEvents } = createEditor([{
                id: "revision-1", revisionNumber: 1, confirmedAt: new Date(confirmedAt), formVersionAtConfirm: 1,
                beforeSnapshot: { sessions: [session] },
                payload: { sessions: [{ ...session, notes: "admin correction" }] },
                plannedSessions: [],
            }]);
            const day = (sessionIndex: number, date: string, locked = true) => ({
                caseSessionIndex: sessionIndex, sessionIndex, serviceDate: new Date(date), locked,
            });
            let record = {
                ...persistedCase, version: 5, days: [day(7, serviceDate), day(8, "2026-12-17")],
            };
            prisma.service_record_case.findFirst.mockImplementation(async () => record);
            const insertion = {
                id: "insert-1", createdAt: new Date("2026-12-24T01:00:00.000Z"), actorUserId: null,
                beforePayload: { revisionNumber: 1 },
                afterPayload: {
                    serviceDate: "2026-12-15", sessionIndex: 7,
                    moves: [{ serviceDate, from: 7, to: 8 }, { serviceDate: "2026-12-17", from: 8, to: 9 }],
                },
            };
            readAuditEvents.mockResolvedValue([insertion]).mockImplementationOnce(async () => {
                record = {
                    ...record, version: 6, days: [day(7, "2026-12-15", false), day(8, serviceDate), day(9, "2026-12-17")],
                };
                return [insertion];
            });

            const editor = await service.getClientEditor(branchId, 100, caseId);
            expect(editor.adminEditConfirmedAtBySession).toEqual([{ sessionIndex: 8, confirmedAt }]);
            expect(editor.record?.sessions.find(({ sessionIndex }) => sessionIndex === 8))
                .toMatchObject({ serviceDate: new Date(serviceDate), locked: true });
            expect(editor.record?.sessions[0]).toMatchObject({
                sessionIndex: 7, serviceDate: new Date("2026-12-15"), locked: false,
            });
            await expect(service.getClientEditor(branchId, 100, caseId)).resolves.toEqual(editor);
            expect(repository.listRevisionsForChanges.mock.calls).toEqual(Array(3).fill([branchId, 100, caseId]));
            expect(readAuditEvents.mock.calls).toEqual(Array(3).fill([branchId, caseId]));
            expect(prisma.service_record_case.findFirst).toHaveBeenLastCalledWith({
                where: { id: caseId, branchId, clientId: 100, client: { branchId, deletedAt: null } },
                select: { version: true },
            });
        });

        it("returns a conflict if both editor reads encounter a concurrent case update", async () => {
            const { service, prisma, readAuditEvents } = createEditor();
            let version = 5;
            prisma.service_record_case.findFirst.mockImplementation(async () => ({ ...persistedCase, version }));
            readAuditEvents.mockImplementation(async () => {
                version += 1;
                return [];
            });

            await expect(service.getClientEditor(branchId, 100, caseId)).rejects.toMatchObject({
                status: 409, response: expect.objectContaining({ code: "REQUEST_CONFLICT" }),
            });
            expect(readAuditEvents).toHaveBeenCalledTimes(2);
        });

        it("uses projected fingerprints to include only sessions whose signature changed", async () => {
            const fingerprint = serviceRecordSignatureFingerprint("data:image/png;base64,original");
            const before = [1, 2].map((sessionIndex) => ({ sessionIndex, clientSignatureFingerprint: fingerprint }));
            const { service } = createEditor([{
                id: "projected-revision", revisionNumber: 1, confirmedAt: new Date(t1), formVersionAtConfirm: 1,
                beforeSnapshot: { sessions: before },
                payload: { sessions: [before[0]!, { sessionIndex: 2, clientSignatureFingerprint: serviceRecordSignatureFingerprint("data:image/png;base64,replaced") }] },
                plannedSessions: [],
            }]);
            expect((await service.getClientEditor(branchId, 100)).adminEditConfirmedAtBySession).toEqual([
                { sessionIndex: 2, confirmedAt: t1 },
            ]);
        });

        it("returns an empty list when there are no revisions", async () => {
            const { service } = createEditor();
            expect((await service.getClientEditor(branchId, 100)).adminEditConfirmedAtBySession).toEqual([]);
        });

        it("omits confirmations without throwing when the edit repository is unbound", async () => {
            const { service, repository } = createEditor([], false, false);
            expect(await service.getClientEditor(branchId, 100)).not.toHaveProperty("adminEditConfirmedAtBySession");
            expect(repository.listRevisionsForChanges).not.toHaveBeenCalled();
        });

        it("does not read revisions before rejecting a foreign client", async () => {
            const { service, repository, prisma, readAuditEvents } = createEditor();
            // The branch-owned client lookup must precede every history read.
            prisma.client.findFirst.mockResolvedValue(null);
            await expect(service.getClientEditor("foreign-branch", 100)).rejects.toBeInstanceOf(NotFoundException);
            expect(repository.listRevisionsForChanges).not.toHaveBeenCalled();
            expect(readAuditEvents).not.toHaveBeenCalled();
        });
    });

    it("adds the canonical all-session projection to the regular overview for unwritten slots", async () => {
        const prisma = createPrisma();
        const assignmentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        const source = {
            caseId: "case-1",
            caseVersion: 7,
            formVersion: 3,
            requiredSessionCount: 3,
            startDate: "2026-09-01",
            endDate: "2026-09-03",
            header: {
                momName: null,
                momBirth: null,
                babyName: null,
                babyBirth: null,
                deliveryType: null,
                babyWeight: null,
            },
            sessions: [],
            assignments: [{
                id: assignmentId,
                branchId,
                serviceRecordCaseId: "case-1",
                scheduleId: 55,
                employeeId: 9,
                startDate: "2026-09-01",
                endDate: "2026-09-03",
                replaced: false,
                employeeName: "제공자",
                scheduleStartDate: "2026-09-01",
                scheduleEndDate: "2026-09-03",
                scheduleTerminatedAt: null,
                primaryEmployeeId: 9,
                secondaryEmployeeId: null,
                primaryEmployeeName: "제공자",
            }],
            plannedSessions: ["2026-09-01", "2026-09-02", "2026-09-03"].map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId,
                scheduleId: 55,
                employeeId: 9,
                provenanceVersion: "case-7",
            })),
            client: {
                id: 100,
                branchId,
                name: "김산모",
                duration: 15,
                startDate: "2026-09-01",
                endDate: "2026-09-03",
                serviceStatus: "in_progress",
            },
        };
        prisma.client.findFirst.mockResolvedValue({ id: 100 });
        prisma.service_record_case.findFirst.mockResolvedValue(persistedCase);
        prisma.employee_schedule.findMany.mockResolvedValue([]);
        const editRepository = { loadSource: jest.fn().mockResolvedValue(source) };
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            createLinkService() as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService,
            createHolidayCalendarStub(), undefined,
            editRepository as never,
        );

        const overview = await service.getClientOverview(branchId, 100);

        expect(overview.scheduleProjection?.blockingReasons).toEqual([]);
        expect(overview.scheduleProjection?.entries.map((entry) => entry.serviceDate)).toEqual([
            "2026-09-01", "2026-09-02", "2026-09-03",
        ]);
        expect(overview.scheduleProjection?.entries[2]).toEqual(expect.objectContaining({
            sessionIndex: 3,
            originalDate: "2026-09-03",
            assignmentId,
            scheduleId: 55,
            employeeId: 9,
        }));
        expect(editRepository.loadSource).toHaveBeenCalledWith(branchId, { clientId: 100, caseId });
        expect(overview).not.toHaveProperty("adminEditConfirmedAtBySession");
    });

    describe("client service days", () => {
        // A legacy case (no persisted vector) is projected from the calendar: counting from Fri 2026-09-04,
        // Saturday 09-05 is a service day only for a client that offers Saturday service.
        const legacySource = () => {
            const assignmentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
            return {
                caseId: "case-1",
                caseVersion: 7,
                formVersion: 3,
                requiredSessionCount: 3,
                startDate: "2026-09-04",
                endDate: "2026-09-08",
                header: { momName: null, momBirth: null, babyName: null, babyBirth: null, deliveryType: null, babyWeight: null },
                sessions: [],
                assignments: [{
                    id: assignmentId,
                    branchId,
                    serviceRecordCaseId: "case-1",
                    scheduleId: 55,
                    employeeId: 9,
                    startDate: "2026-09-04",
                    endDate: "2026-09-10",
                    replaced: false,
                    employeeName: "제공자",
                    scheduleStartDate: "2026-09-04",
                    scheduleEndDate: "2026-09-10",
                    scheduleTerminatedAt: null,
                    primaryEmployeeId: 9,
                    secondaryEmployeeId: null,
                    primaryEmployeeName: "제공자",
                }],
                plannedSessions: null,
                client: {
                    id: 100,
                    branchId,
                    name: "김산모",
                    duration: 15,
                    startDate: "2026-09-04",
                    endDate: "2026-09-08",
                    serviceStatus: "in_progress",
                },
            };
        };

        function serviceFor(flags: Record<string, boolean | null>, withRepository = true) {
            const prisma = createPrisma();
            prisma.client.findFirst.mockResolvedValue({ id: 100, ...flags });
            prisma.service_record_case.findFirst.mockResolvedValue(persistedCase);
            // No schedules at all: the schedules' client include cannot carry the flags.
            prisma.employee_schedule.findMany.mockResolvedValue([]);
            const editRepository = {
                loadSource: jest.fn().mockResolvedValue(legacySource()),
                listRevisionsForChanges: jest.fn().mockResolvedValue([]),
            };
            const service = new AdminServiceRecordService(
                prisma as unknown as PrismaService,
                createLinkService() as unknown as ServiceRecordLinkService,
                createTriggerService() as unknown as MessageTriggerService,
                createHolidayCalendarStub(), undefined,
                withRepository ? editRepository as never : undefined,
            );
            return { service, prisma };
        }

        it("returns the toggles and projects the editor on the client's own calendar, even without schedules", async () => {
            const saturday = serviceFor({ allowSaturdayService: true, allowSundayService: false, allowHolidayService: false });
            const editor = await saturday.service.getClientEditor(branchId, 100);
            expect(editor.serviceDays).toEqual({ saturday: true, sunday: false, holiday: false });
            expect(editor.assignments).toEqual([]);
            expect(editor.scheduleProjection?.blockingReasons).toEqual([]);
            expect(editor.scheduleProjection?.entries.map((entry) => entry.serviceDate)).toEqual([
                "2026-09-04", "2026-09-05", "2026-09-07",
            ]);
            expect(saturday.prisma.client.findFirst).toHaveBeenCalledWith({
                where: { id: 100, branchId, deletedAt: null },
                select: { fetalConfirmation: true, serviceStatus: true, allowSaturdayService: true, allowSundayService: true, allowHolidayService: true },
            });

            const weekdaysOnly = serviceFor({ allowSaturdayService: false, allowSundayService: false, allowHolidayService: false });
            const plain = await weekdaysOnly.service.getClientEditor(branchId, 100);
            expect(plain.serviceDays).toEqual({ saturday: false, sunday: false, holiday: false });
            expect(plain.scheduleProjection?.entries.map((entry) => entry.serviceDate)).toEqual([
                "2026-09-04", "2026-09-07", "2026-09-08",
            ]);
        });

        it("carries the toggles on the regular overview and treats a null flag as off", async () => {
            const { service } = serviceFor({ allowSaturdayService: null, allowSundayService: true, allowHolidayService: null });
            const overview = await service.getClientOverview(branchId, 100);
            expect(overview.serviceDays).toEqual({ saturday: false, sunday: true, holiday: false });
        });

        it("keeps the toggles when the editor falls back without an edit repository", async () => {
            const { service } = serviceFor({ allowSaturdayService: true, allowSundayService: false, allowHolidayService: false }, false);
            const editor = await service.getClientEditor(branchId, 100);
            expect(editor.serviceDays).toEqual({ saturday: true, sunday: false, holiday: false });
            expect(editor.scheduleProjection?.blockingReasons).toEqual([
                expect.objectContaining({ code: "EDITOR_PROJECTION_UNAVAILABLE" }),
            ]);
        });

        it("omits the toggles when the client row cannot be read", async () => {
            const prisma = createPrisma();
            prisma.client.findFirst.mockResolvedValue(null);
            prisma.employee_schedule.findMany.mockResolvedValue([]);
            const service = new AdminServiceRecordService(
                prisma as unknown as PrismaService,
                createLinkService() as unknown as ServiceRecordLinkService,
                createTriggerService() as unknown as MessageTriggerService,
                createHolidayCalendarStub(),
            );
            const overview = await service.getClientOverview(branchId, 100);
            expect(overview.serviceDays).toBeUndefined();
        });
    });

    it("keeps unsupported-year legacy cases viewable while blocking the canonical projection", async () => {
        const prisma = createPrisma();
        prisma.client.findFirst.mockResolvedValue({ id: 100 });
        prisma.service_record_case.findFirst.mockResolvedValue({
            id: "case-unsupported",
            status: "IN_PROGRESS",
            startDate: new Date("2028-01-03T00:00:00.000Z"),
            endDate: new Date("2028-01-05T00:00:00.000Z"),
            requiredSessionCount: null,
            completedAt: null,
            finalizationDueAt: null,
            finalizedAt: null,
            documentsCompletedAt: null,
            lastError: null,
            momName: "산모",
            momBirth: null,
            babyName: null,
            babyBirth: null,
            deliveryType: null,
            babyWeight: null,
            createdAt: new Date("2028-01-03T00:00:00.000Z"),
            updatedAt: new Date("2028-01-03T00:00:00.000Z"),
            days: [{
                sessionIndex: 1,
                caseSessionIndex: 1,
                serviceDate: new Date("2028-01-03T00:00:00.000Z"),
                locked: false,
                submittedAt: null,
                updatedAt: new Date("2028-01-03T00:00:00.000Z"),
                answers: {},
                etcService: null,
                notes: null,
                paymentConfirmed: false,
                momApproval: null,
                clientSignature: null,
                clientSignedAt: null,
                employeeId: null,
                employeeNameSnapshot: null,
                formVersion: 1,
            }],
        } as never);
        prisma.employee_schedule.findMany.mockResolvedValue([]);
        const editRepository = {
            listRevisionsForChanges: jest.fn().mockResolvedValue([]),
            loadSource: jest.fn().mockResolvedValue({
                caseId: "case-unsupported",
                caseVersion: 1,
                formVersion: 1,
                requiredSessionCount: null,
                startDate: "2028-01-03",
                endDate: "2028-01-05",
                header: {
                    momName: "산모",
                    momBirth: null,
                    babyName: null,
                    babyBirth: null,
                    deliveryType: null,
                    babyWeight: null,
                },
                sessions: [],
                assignments: [],
                plannedSessions: null,
                client: {
                    id: 100,
                    branchId,
                    name: "김산모",
                    duration: null,
                    startDate: "2028-01-03",
                    endDate: "2028-01-05",
                    serviceStatus: "in_progress",
                },
            }),
        };
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            createLinkService() as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService,
            createHolidayCalendarStub(), undefined,
            editRepository as never,
        );

        const overview = await service.getClientEditor(branchId, 100);

        expect(overview.record?.totalSessions).toBe(0);
        expect(overview.record?.sessions).toHaveLength(1);
        expect(overview.scheduleProjection?.entries).toEqual([]);
        expect(overview.scheduleProjection?.blockingReasons).toEqual(expect.arrayContaining([
            expect.objectContaining({
                code: "INVALID_SESSION_COUNT",
                message: "서비스 제공 회차 수가 설정되지 않았습니다.",
            }),
        ]));
    });

    it("returns not found for a foreign or missing client without reading records or invoking mutations", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        const triggerService = createTriggerService();
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            linkService as unknown as ServiceRecordLinkService,
            triggerService as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );
        prisma.client.findFirst.mockResolvedValue(null);

        const rejection = service.getClientEditor(branchId, 404);
        await expect(rejection).rejects.toBeInstanceOf(NotFoundException);
        await expect(rejection).rejects.toMatchObject({
            status: 404,
            response: expect.objectContaining({
                code: "RESOURCE_NOT_FOUND",
                outcome: "NOT_APPLIED",
                recovery: { action: "NONE", retry: { mode: "NEVER" } },
            }),
        });

        expect(prisma.client.findFirst).toHaveBeenCalledWith({
            where: { id: 404, branchId, deletedAt: null },
            select: { fetalConfirmation: true, serviceStatus: true, allowSaturdayService: true, allowSundayService: true, allowHolidayService: true },
        });
        expect(prisma.service_record_case.findFirst).not.toHaveBeenCalled();
        expect(prisma.employee_schedule.findMany).not.toHaveBeenCalled();
        expect(linkService.prepareLink).not.toHaveBeenCalled();
        expect(linkService.sendNow).not.toHaveBeenCalled();
        expect(triggerService.dispatchPendingJobNow).not.toHaveBeenCalled();
    });

    it("only includes stored signature material on the owner/admin editor projection", async () => {
        const prisma = createPrisma();
        const session = {
            sessionIndex: 1,
            caseSessionIndex: 1,
            serviceDate: new Date("2026-07-01T00:00:00.000Z"),
            locked: true,
            submittedAt: new Date("2026-07-01T01:00:00.000Z"),
            updatedAt: new Date("2026-07-01T01:00:00.000Z"),
            answers: {},
            etcService: null,
            notes: null,
            paymentConfirmed: true,
            momApproval: "approved",
            clientSignature: "data:image/png;base64,stored",
            clientSignedAt: new Date("2026-07-01T01:00:00.000Z"),
            employeeId: null,
            employeeNameSnapshot: null,
            formVersion: 1,
        };
        prisma.service_record_case.findFirst.mockResolvedValue({
            id: "case-1",
            status: "COMPLETED",
            startDate: new Date("2026-07-01T00:00:00.000Z"),
            endDate: new Date("2026-07-01T00:00:00.000Z"),
            requiredSessionCount: 1,
            completedAt: null,
            finalizationDueAt: null,
            finalizedAt: new Date("2026-07-02T00:00:00.000Z"),
            documentsCompletedAt: null,
            lastError: null,
            momName: null,
            momBirth: null,
            babyName: null,
            babyBirth: null,
            deliveryType: null,
            babyWeight: null,
            createdAt: new Date("2026-07-01T00:00:00.000Z"),
            updatedAt: new Date("2026-07-01T00:00:00.000Z"),
            days: [session],
        } as never);
        prisma.employee_schedule.findMany.mockResolvedValue([]);
        prisma.client.findFirst.mockResolvedValue({ id: 100 });

        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            createLinkService() as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );

        const overview = await service.getClientOverview(branchId, 100);
        expect(overview.record?.sessions[0]).not.toHaveProperty("clientSignature");
        expect(overview.record?.sessions[0]).not.toHaveProperty("clientSignedAt");

        const editor = await service.getClientEditor(branchId, 100);
        expect(editor.record?.sessions[0]).toEqual(expect.objectContaining({
            clientSignature: "data:image/png;base64,stored",
            clientSignedAt: session.clientSignedAt,
        }));
    });

    it("derives link status for none, scheduled, sent, and failed assignments", async () => {
        const prisma = createPrisma();
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            createLinkService() as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );
        prisma.employee_schedule.findMany.mockResolvedValue([
            createSchedule(1, "2026-07-04T00:00:00.000Z"),
            createSchedule(2, "2026-07-03T00:00:00.000Z"),
            createSchedule(3, "2026-07-02T00:00:00.000Z"),
            createSchedule(4, "2026-07-01T00:00:00.000Z"),
        ]);
        prisma.message_trigger_job.findMany.mockResolvedValue([
            {
                id: "job-4",
                branchId,
                employeeScheduleId: 4,
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                status: "sent",
                scheduledFor: new Date("2026-07-01T06:00:00.000Z"),
                createdAt: new Date("2026-06-30T00:00:00.000Z"),
            },
            {
                id: "job-3",
                branchId,
                employeeScheduleId: 3,
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                status: "sent",
                scheduledFor: new Date("2026-07-02T06:00:00.000Z"),
                createdAt: new Date("2026-07-01T00:00:00.000Z"),
            },
            {
                id: "job-2",
                branchId,
                employeeScheduleId: 2,
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                status: "pending",
                scheduledFor: new Date("2026-07-03T06:00:00.000Z"),
                createdAt: new Date("2026-07-02T00:00:00.000Z"),
            },
        ]);
        prisma.message_log.findMany.mockResolvedValue([
            {
                id: 400,
                branchId,
                templateKey: SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY,
                triggerJobId: "job-4",
                clientId: 100,
                status: "failed",
                lastAttemptAt: new Date("2026-07-01T06:05:00.000Z"),
                createdAt: new Date("2026-07-01T06:00:00.000Z"),
            },
            {
                id: 300,
                branchId,
                templateKey: SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY,
                triggerJobId: "job-3",
                clientId: 100,
                status: "sent",
                lastAttemptAt: new Date("2026-07-02T06:05:00.000Z"),
                createdAt: new Date("2026-07-02T06:00:00.000Z"),
            },
        ]);
        prisma.eformsign_doc.findMany.mockResolvedValue([
            {
                employeeScheduleId: 3,
                documentId: "service-record-doc-3",
                statusType: "050",
                statusDetail: "완료",
                stepName: "제공기록지 서명",
                createdDate: new Date("2026-07-02T07:00:00.000Z"),
                updatedDate: new Date("2026-07-02T07:10:00.000Z"),
                snapshotVersion: null,
                snapshotChunkIndex: null,
            },
            {
                employeeScheduleId: 3,
                documentId: "service-record-doc-3-old",
                statusType: "060",
                statusDetail: "대기",
                stepName: "제공기록지 서명",
                createdDate: new Date("2026-07-01T07:00:00.000Z"),
                updatedDate: new Date("2026-07-01T07:10:00.000Z"),
                snapshotVersion: null,
                snapshotChunkIndex: null,
            },
        ]);

        const overview = await service.getClientOverview(branchId, 100);
        expect(prisma.employee_schedule.findMany).toHaveBeenCalledWith(expect.objectContaining({
            include: expect.objectContaining({
                serviceRecordTokens: {
                    where: {
                        branchId,
                        AND: [
                            { OR: [{ serviceRecordCaseId: null }] },
                            { OR: [{ active: true }, { revokedAt: { not: null } }] },
                        ],
                    },
                    orderBy: { createdAt: "desc" },
                },
            }),
        }));
        expect(overview).not.toHaveProperty("latestUnboundSubmittedServiceDate");
        expect(prisma.service_record_day.findFirst).not.toHaveBeenCalled();
        const statuses = new Map(overview.assignments.map((assignment) => [
            assignment.scheduleId,
            assignment.link.status,
        ]));

        expect(statuses.get(1)).toBe("none");
        expect(statuses.get(2)).toBe("scheduled");
        expect(statuses.get(3)).toBe("sent");
        expect(statuses.get(4)).toBe("failed");
        expect(overview.assignments.find((assignment) => assignment.scheduleId === 2)?.link.scheduledFor).toEqual(
            new Date("2026-07-03T06:00:00.000Z"),
        );
        expect(overview.assignments.find((assignment) => assignment.scheduleId === 3)?.link.lastSentAt).toEqual(
            new Date("2026-07-02T06:05:00.000Z"),
        );
        expect(prisma.eformsign_doc.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                branchId,
                documentKind: EFORMSIGN_DOCUMENT_KIND.SERVICE_RECORD_SNAPSHOT,
                OR: [{ serviceRecordCaseId: null, employeeScheduleId: { in: [1, 2, 3, 4] } }],
            }),
        }));
        expect(overview.assignments.find((assignment) => assignment.scheduleId === 1)?.signatureDoc).toBeNull();
        expect(overview.assignments.find((assignment) => assignment.scheduleId === 3)?.signatureDoc).toEqual({
            documentId: "service-record-doc-3",
            statusType: "050",
            statusDetail: "완료",
            stepName: "제공기록지 서명",
            createdDate: new Date("2026-07-02T07:00:00.000Z"),
            updatedDate: new Date("2026-07-02T07:10:00.000Z"),
            snapshotVersion: null,
            snapshotChunkIndex: null,
            employeeScheduleId: 3,
        });
    });

    describe("link status follows the newest attempt", () => {
        const at = (iso: string) => new Date(`2026-07-0${iso}:00.000Z`);
        const job = (id: string, status: string, updatedAt: Date, extra: Record<string, unknown> = {}) => ({
            id,
            branchId,
            employeeScheduleId: 1,
            ruleId: SERVICE_RECORD_LINK_RULE_ID,
            status,
            scheduledFor: updatedAt,
            createdAt: updatedAt,
            updatedAt,
            ...extra,
        });
        const log = (id: number, triggerJobId: string, status: string, when: Date) => ({
            id,
            branchId,
            templateKey: SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY,
            triggerJobId,
            clientId: 100,
            status,
            lastAttemptAt: when,
            createdAt: when,
        });
        const linkFor = async (jobs: unknown[], logs: unknown[]) => {
            const prisma = createPrisma();
            const service = new AdminServiceRecordService(
                prisma as unknown as PrismaService,
                createLinkService() as unknown as ServiceRecordLinkService,
                createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
            );
            prisma.employee_schedule.findMany.mockResolvedValue([createSchedule(1, "2026-07-04T00:00:00.000Z")]);
            // Deliberately not sorted newest-first: derivation must not depend on query order.
            prisma.message_trigger_job.findMany.mockResolvedValue(jobs);
            prisma.message_log.findMany.mockResolvedValue(logs);
            const overview = await service.getClientOverview(branchId, 100);
            return overview.assignments[0]!.link;
        };

        it("shows failed when a newer resend failed after an older success", async () => {
            const link = await linkFor(
                [job("job-old", "sent", at("1T06:00")), job("job-new", "failed", at("3T06:00"))],
                [log(1, "job-old", "sent", at("1T06:00")), log(2, "job-new", "failed", at("3T06:00"))],
            );
            expect(link.status).toBe("failed");
            expect(link.sentCount).toBe(1);
            expect(link.lastSentAt).toEqual(at("1T06:00"));
        });

        it("shows failed when the carrier check failed the log of a job that is still sent", async () => {
            // The job went "sent" at 06:01; the carrier check flipped its own log to
            // "failed" 35 minutes later. The job must not outrank its own failed log.
            const link = await linkFor(
                [job("job-1", "sent", at("1T06:01"))],
                [{
                    ...log(1, "job-1", "failed", at("1T06:00")),
                    carrierResultState: "failed",
                    carrierCheckedAt: at("1T06:35"),
                }],
            );
            expect(link.status).toBe("failed");
            expect(link.sentCount).toBe(0);
        });

        it("lets a newer unrelated pending job outrank a carrier-failed log", async () => {
            // Job A sent at T0 and its log failed the carrier check at T0+30m. Job B was
            // created at T0+10m — an unrelated newer attempt — so the link is scheduled.
            const link = await linkFor(
                [
                    job("job-a", "sent", at("1T06:00")),
                    job("job-b", "pending", at("1T06:10"), { scheduledFor: at("9T06:00"), createdAt: at("1T06:10") }),
                ],
                [{
                    ...log(1, "job-a", "failed", at("1T06:00")),
                    carrierResultState: "failed",
                    carrierCheckedAt: at("1T06:30"),
                }],
            );
            expect(link.status).toBe("scheduled");
            expect(link.scheduledFor).toEqual(at("9T06:00"));
        });

        it("keeps a carrier-failed log ahead of an unrelated job that is older than it", async () => {
            const link = await linkFor(
                [
                    job("job-a", "sent", at("1T06:00")),
                    job("job-b", "canceled", at("1T05:00")),
                ],
                [{
                    ...log(1, "job-a", "failed", at("1T06:00")),
                    carrierResultState: "failed",
                    carrierCheckedAt: at("1T06:30"),
                }],
            );
            expect(link.status).toBe("failed");
        });

        it("keeps sent when the carrier check delivered the log", async () => {
            const link = await linkFor(
                [job("job-1", "sent", at("1T06:01"))],
                [{
                    ...log(1, "job-1", "sent", at("1T06:00")),
                    carrierResultState: "delivered",
                    carrierCheckedAt: at("1T06:35"),
                }],
            );
            expect(link.status).toBe("sent");
            expect(link.sentCount).toBe(1);
        });

        it("shows sent when a newer resend succeeded after a carrier-failed log", async () => {
            const link = await linkFor(
                [job("job-old", "sent", at("1T06:01")), job("job-new", "sent", at("2T06:00"))],
                [
                    {
                        ...log(1, "job-old", "failed", at("1T06:00")),
                        carrierResultState: "failed",
                        carrierCheckedAt: at("1T06:35"),
                    },
                    log(2, "job-new", "sent", at("2T06:00")),
                ],
            );
            expect(link.status).toBe("sent");
            expect(link.sentCount).toBe(1);
        });

        it("shows failed for a job that failed during preparation and wrote no log", async () => {
            const link = await linkFor([job("job-1", "failed", at("3T06:00"))], []);
            expect(link.status).toBe("failed");
        });

        it("shows failed for a preparation failure that is newer than an old success", async () => {
            const link = await linkFor(
                [job("job-old", "sent", at("1T06:00")), job("job-new", "failed", at("3T06:00"))],
                [log(1, "job-old", "sent", at("1T06:00"))],
            );
            expect(link.status).toBe("failed");
            expect(link.sentCount).toBe(1);
        });

        it.each(["processing", "dispatching"])("shows sending while the newest job is %s", async (status) => {
            const link = await linkFor(
                [job("job-old", "sent", at("1T06:00")), job("job-new", status, at("3T06:00"))],
                [log(1, "job-old", "sent", at("1T06:00"))],
            );
            expect(link.status).toBe("sending");
            expect(link.scheduledFor).toBeNull();
            expect(link.sentCount).toBe(1);
        });

        it("keeps a retried job scheduled even though its earlier attempt logged a failure", async () => {
            const link = await linkFor(
                [
                    job("job-old", "sent", at("1T06:00")),
                    job("job-retry", "pending", at("3T07:00"), { scheduledFor: at("9T06:00"), createdAt: at("2T06:00") }),
                ],
                [log(1, "job-old", "sent", at("1T06:00")), log(2, "job-retry", "failed", at("3T06:00"))],
            );
            expect(link.status).toBe("scheduled");
            expect(link.scheduledFor).toEqual(at("9T06:00"));
        });

        it("keeps a retried job sending even though its earlier attempt logged a failure", async () => {
            const link = await linkFor(
                [job("job-retry", "dispatching", at("3T07:00"))],
                [log(2, "job-retry", "failed", at("3T06:00"))],
            );
            expect(link.status).toBe("sending");
        });

        it.each([
            ["pending", "scheduled"],
            ["processing", "sending"],
            ["dispatching", "sending"],
        ])(
            "keeps an in-flight %s job as %s even when its own failure log is newer than the job row",
            async (jobStatus, expected) => {
                const link = await linkFor(
                    [job("job-retry", jobStatus, at("3T06:00"), { scheduledFor: at("9T06:00") })],
                    [log(2, "job-retry", "failed", at("3T07:00"))],
                );
                expect(link.status).toBe(expected);
                expect(link.scheduledFor).toEqual(expected === "scheduled" ? at("9T06:00") : null);
            },
        );

        it("orders an unrelated newer failure log chronologically against an in-flight job", async () => {
            const link = await linkFor(
                [job("job-other", "failed", at("2T06:00")), job("job-inflight", "processing", at("3T06:00"))],
                [log(2, "job-other", "failed", at("3T07:00"))],
            );
            expect(link.status).toBe("failed");
        });

        it("orders an unrelated older failure log chronologically against an in-flight job", async () => {
            const link = await linkFor(
                [job("job-other", "failed", at("2T06:00")), job("job-inflight", "processing", at("3T06:00"))],
                [log(2, "job-other", "failed", at("3T05:00"))],
            );
            expect(link.status).toBe("sending");
        });

        it("shows sent when the newest attempt succeeded after an older failure", async () => {
            const link = await linkFor(
                [job("job-old", "failed", at("1T06:00")), job("job-new", "sent", at("3T06:00"))],
                [log(1, "job-old", "failed", at("1T06:00")), log(2, "job-new", "sent", at("3T06:00"))],
            );
            expect(link.status).toBe("sent");
            expect(link.lastSentAt).toEqual(at("3T06:00"));
        });

        it("shows canceled when nothing was ever sent", async () => {
            expect((await linkFor([job("job-1", "canceled", at("3T06:00"))], [])).status).toBe("canceled");
        });

        it("shows canceled when a newer resend was canceled after an older success", async () => {
            const link = await linkFor(
                [
                    job("job-old", "sent", at("1T06:00")),
                    job("job-new", "canceled", at("3T06:00"), { canceledByUser: true }),
                ],
                [log(1, "job-old", "sent", at("1T06:00"))],
            );
            expect(link.status).toBe("canceled");
            expect(link.sentCount).toBe(1);
            expect(link.lastSentAt).toEqual(at("1T06:00"));
        });

        describe("canceled scheduling lease (automation deactivation cleanup)", () => {
            const leaseReason = SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON;
            // Jul 1 lease created (createdAt) -> Jul 4 deactivation cancels it (updatedAt bumped).
            const canceledLease = (extra: Record<string, unknown> = {}) => job(
                "job-lease",
                "canceled",
                at("4T06:00"),
                { createdAt: at("1T06:00"), cancelReason: leaseReason, canceledByUser: false, ...extra },
            );

            it("shows sent when deactivation canceled a never-sent lease after a newer manual success", async () => {
                const link = await linkFor(
                    [canceledLease(), job("job-manual", "sent", at("3T06:00"))],
                    [log(1, "job-manual", "sent", at("3T06:00"))],
                );
                expect(link.status).toBe("sent");
                expect(link.sentCount).toBe(1);
                expect(link.lastSentAt).toEqual(at("3T06:00"));
            });

            it("still shows canceled for a lease cancel with no success after the lease", async () => {
                expect((await linkFor([canceledLease()], [])).status).toBe("canceled");
                const olderSuccess = await linkFor(
                    [job("job-old", "sent", new Date("2026-06-20T06:00:00.000Z")), canceledLease()],
                    [log(1, "job-old", "sent", new Date("2026-06-20T06:00:00.000Z"))],
                );
                expect(olderSuccess.status).toBe("canceled");
            });

            it("does not hide a genuine resend cancellation that shares no lease marker", async () => {
                const link = await linkFor(
                    [
                        job("job-manual", "sent", at("3T06:00")),
                        canceledLease({ cancelReason: MESSAGE_AUTOMATION_PARENT_DISABLED_REASON }),
                    ],
                    [log(1, "job-manual", "sent", at("3T06:00"))],
                );
                expect(link.status).toBe("canceled");
            });
        });

        it("shows sent when a canceled job is older than a later success", async () => {
            const link = await linkFor(
                [job("job-old", "canceled", at("1T06:00")), job("job-new", "sent", at("3T06:00"))],
                [log(1, "job-new", "sent", at("3T06:00"))],
            );
            expect(link.status).toBe("sent");
        });

        it("shows none when there is no job and no log", async () => {
            expect((await linkFor([], [])).status).toBe("none");
        });
    });

    it("attributes phone-missing failure logs only to their own assignment", async () => {
        const prisma = createPrisma();
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            createLinkService() as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );
        prisma.employee_schedule.findMany.mockResolvedValue([
            createSchedule(1, "2026-07-04T00:00:00.000Z"),
            createSchedule(2, "2026-07-03T00:00:00.000Z"),
        ]);
        prisma.message_trigger_job.findMany.mockResolvedValue([]);
        prisma.message_log.findMany.mockResolvedValue([
            {
                id: 500,
                branchId,
                templateKey: SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY,
                triggerJobId: null,
                clientId: 100,
                status: "failed",
                variables: { scheduleId: "1" },
                lastAttemptAt: null,
                createdAt: new Date("2026-07-01T06:00:00.000Z"),
            },
        ]);

        const overview = await service.getClientOverview(branchId, 100);
        const statuses = new Map(overview.assignments.map((assignment) => [
            assignment.scheduleId,
            assignment.link.status,
        ]));

        expect(statuses.get(1)).toBe("failed");
        expect(statuses.get(2)).toBe("none");
    });

    it("keeps overview available when service-record signature doc columns are not migrated yet", async () => {
        const prisma = createPrisma();
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            createLinkService() as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );
        prisma.employee_schedule.findMany.mockResolvedValue([
            createSchedule(1, "2026-07-04T00:00:00.000Z"),
        ]);
        prisma.message_trigger_job.findMany.mockResolvedValue([]);
        prisma.message_log.findMany.mockResolvedValue([]);
        prisma.eformsign_doc.findMany.mockRejectedValue(
            Object.assign(new Error("[PrismaException] Code: P2022, Field: N/A"), { code: "P2022" }),
        );

        const overview = await service.getClientOverview(branchId, 100);

        expect(overview.assignments).toHaveLength(1);
        expect(overview.assignments[0]?.signatureDoc).toBeNull();
    });

    it("throws NotFoundException and does not send when schedule belongs to another branch", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            linkService as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );
        prisma.employee_schedule.findFirst.mockResolvedValue(null);

        const rejection = service.sendLinkNow(branchId, 10);
        await expect(rejection).rejects.toBeInstanceOf(NotFoundException);
        await expect(rejection).rejects.toMatchObject({
            status: 404,
            response: expect.objectContaining({ code: "RESOURCE_NOT_FOUND" }),
        });

        expect(linkService.sendNow).not.toHaveBeenCalled();
    });

    it("prepares a link only after checking that the schedule belongs to the tenant branch", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            linkService as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );
        prisma.employee_schedule.findFirst.mockResolvedValue({ id: 10, clientId: 100 });

        const result = await service.prepareLink(branchId, 10, "01000006621");

        expect(prisma.employee_schedule.findFirst).toHaveBeenCalledWith({
            where: { id: 10, branchId, client: { branchId, deletedAt: null } },
            select: { id: true, clientId: true },
        });
        expect(linkService.prepareLink).toHaveBeenCalledWith(10, "01000006621");
        expect(result.preparedLinkToken).toBe("efl_prepared");
    });

    it("passes the prepared token through the tenant-checked send path", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        const triggerService = createTriggerService();
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            linkService as unknown as ServiceRecordLinkService,
            triggerService as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );
        prisma.employee_schedule.findFirst.mockResolvedValue({ id: 10, clientId: 100 });

        await expect(
            service.sendLinkNow(branchId, 10, "efl_prepared", "01000006621"),
        ).resolves.toEqual({
            ok: true,
            jobId: "job-manual",
            status: "sent",
            scheduledFor: new Date("2026-07-03T01:00:00.000Z"),
        });

        expect(linkService.sendNow).toHaveBeenCalledWith(10, "efl_prepared", "01000006621");
        expect(triggerService.dispatchPendingJobNow).toHaveBeenCalledWith("job-manual", {
            expectedBranchId: branchId,
        });
    });

    it("resets a link after tenant validation without dispatching a message", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        const triggerService = createTriggerService();
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            linkService as unknown as ServiceRecordLinkService,
            triggerService as unknown as MessageTriggerService, createHolidayCalendarStub(),
        );
        prisma.employee_schedule.findFirst.mockResolvedValue({ id: 10, clientId: 100 });

        await expect(service.resetLink(branchId, 10)).resolves.toEqual({
            kind: "legacy",
            serviceRecordUrl: "https://mobile.test/service-record/efl_reset",
            expiresAt: new Date("2026-07-13T01:00:00.000Z"),
        });

        expect(linkService.resetLink).toHaveBeenCalledWith(10);
        expect(linkService.sendNow).not.toHaveBeenCalled();
        expect(triggerService.dispatchPendingJobNow).not.toHaveBeenCalled();
    });

    it("requires an authenticated admin actor for reissue and emits a redacted security event", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        const securityEventService = { emit: jest.fn() };
        const service = new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            linkService as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService,
            createHolidayCalendarStub(), securityEventService as never,
        );
        prisma.employee_schedule.findFirst.mockResolvedValue({ id: 10, clientId: 100 });

        const rejection = service.resetLink(branchId, 10);
        await expect(rejection).rejects.toBeInstanceOf(ForbiddenException);
        await expect(rejection).rejects.toMatchObject({
            status: 403,
            response: expect.objectContaining({
                code: "ACCESS_DENIED",
                outcome: "NOT_APPLIED",
                recovery: { action: "NONE", retry: { mode: "NEVER" } },
            }),
        });
        expect(linkService.resetLink).not.toHaveBeenCalled();

        await expect(service.resetLink(branchId, 10, {
            userId: "admin-1",
            globalRole: "admin",
            branchRole: "admin",
        })).resolves.toEqual({
            kind: "legacy",
            serviceRecordUrl: "https://mobile.test/service-record/efl_reset",
            expiresAt: new Date("2026-07-13T01:00:00.000Z"),
        });
        expect(securityEventService.emit).toHaveBeenCalledWith({
            outcome: "link_reissued",
            actorUserId: "admin-1",
            branchId,
            scheduleId: 10,
        });
    });

    describe("revision endpoints bind rejections to the registered problem contract", () => {
        const buildService = (
            prisma: ReturnType<typeof createPrisma>,
            editRepository?: Record<string, jest.Mock>,
        ) => new AdminServiceRecordService(
            prisma as unknown as PrismaService,
            createLinkService() as unknown as ServiceRecordLinkService,
            createTriggerService() as unknown as MessageTriggerService,
            createHolidayCalendarStub(), undefined,
            editRepository as never,
        );

        const expectProblemBody = async (
            rejection: Promise<unknown>,
            status: number,
            code: string,
        ) => {
            await expect(rejection).rejects.toMatchObject({
                status,
                response: expect.objectContaining({
                    code,
                    outcome: "NOT_APPLIED",
                    recovery: { action: "NONE", retry: { mode: "NEVER" } },
                }),
            });
        };

        it("returns a registered not-found body when the revision case is missing", async () => {
            const prisma = createPrisma();
            prisma.client.findFirst.mockResolvedValue({ id: 100 });
            prisma.service_record_case.findFirst.mockResolvedValue(persistedCase);
            const editRepository = { listRevisionHistory: jest.fn().mockResolvedValue(null) };
            const service = buildService(prisma, editRepository);

            await expectProblemBody(
                service.getRevisionHistory(branchId, 100),
                404,
                "RESOURCE_NOT_FOUND",
            );
            expect(editRepository.listRevisionHistory).toHaveBeenCalledWith(branchId, 100, caseId);
        });

        it("returns a registered conflict body when the edit repository is not bound", async () => {
            const prisma = createPrisma();
            prisma.client.findFirst.mockResolvedValue({ id: 100 });
            prisma.service_record_case.findFirst.mockResolvedValue(persistedCase);
            const service = buildService(prisma);

            await expectProblemBody(
                service.getRevisionHistory(branchId, 100),
                409,
                "REQUEST_CONFLICT",
            );
        });

        it("maps a stale retry generation to the registered write-target-changed code", async () => {
            const prisma = createPrisma();
            const editRepository = {
                findRevisionDocumentStateForBranch: jest.fn().mockResolvedValue({
                    generation: "current-generation",
                }),
                retryRevisionDocumentStateInTransaction: jest.fn(),
            };
            const service = buildService(prisma, editRepository);

            await expectProblemBody(
                service.retryRevisionDocument(branchId, "revision-1", "state-1", "expected-generation", "admin-1"),
                409,
                "SERVICE_RECORD_WRITE_TARGET_CHANGED",
            );
            expect(editRepository.retryRevisionDocumentStateInTransaction).not.toHaveBeenCalled();
        });

        it("maps an invalid retry generation to a registered conflict body", async () => {
            const prisma = createPrisma();
            const editRepository = {
                findRevisionDocumentStateForBranch: jest.fn(),
                retryRevisionDocumentStateInTransaction: jest.fn(),
            };
            const service = buildService(prisma, editRepository);

            await expectProblemBody(
                service.retryRevisionDocument(branchId, "revision-1", "state-1", "", "admin-1"),
                409,
                "REQUEST_CONFLICT",
            );
            expect(editRepository.findRevisionDocumentStateForBranch).not.toHaveBeenCalled();
        });

        it("maps a lost retry race to a registered conflict body", async () => {
            const prisma = createPrisma();
            const editRepository = {
                findRevisionDocumentStateForBranch: jest.fn().mockResolvedValue({
                    generation: "current-generation",
                }),
                retryRevisionDocumentStateInTransaction: jest.fn().mockResolvedValue(null),
            };
            const service = buildService(prisma, editRepository);

            await expectProblemBody(
                service.retryRevisionDocument(branchId, "revision-1", "state-1", "current-generation", "admin-1"),
                409,
                "REQUEST_CONFLICT",
            );
        });

        it("returns a registered not-found body when the retry target document is missing", async () => {
            const prisma = createPrisma();
            const editRepository = {
                findRevisionDocumentStateForBranch: jest.fn().mockResolvedValue(null),
                retryRevisionDocumentStateInTransaction: jest.fn(),
            };
            const service = buildService(prisma, editRepository);

            await expectProblemBody(
                service.retryRevisionDocument(branchId, "revision-1", "state-1", "expected-generation", "admin-1"),
                404,
                "RESOURCE_NOT_FOUND",
            );
            expect(editRepository.retryRevisionDocumentStateInTransaction).not.toHaveBeenCalled();
        });

        it("keeps ConflictException as the rejection type for revision conflicts", async () => {
            const prisma = createPrisma();
            const editRepository = {
                findRevisionDocumentStateForBranch: jest.fn().mockResolvedValue({
                    generation: "current-generation",
                }),
                retryRevisionDocumentStateInTransaction: jest.fn().mockResolvedValue(null),
            };
            const service = buildService(prisma, editRepository);

            await expect(service.retryRevisionDocument(
                branchId,
                "revision-1",
                "state-1",
                "current-generation",
                "admin-1",
            )).rejects.toBeInstanceOf(ConflictException);
        });
    });
});
