import { ClientDueDateSchedulerService } from "application/services/client-due-date-scheduler.service";
import { ClientAutomationSourceChangedError, MessageTriggerService } from "application/services/message-trigger.service";
import { MessageAutomationIntentService } from "application/services/message-automation-intent.service";
import { PrismaService } from "infrastructure/database/prisma.service";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import { Logger } from "@nestjs/common";
import { createSchedulerLeaseMock } from "../utils/mocks/scheduler-lease.mock";
import { createLifecycleTransactionProbe } from "../utils/lifecycle-transaction-probe";

jest.mock("infrastructure/observability/service-record-sentry", () => ({
    captureBackendError: jest.fn(),
}));

describe("ClientDueDateSchedulerService", () => {
    const createMockPrismaService = () => ({
        service_record_case: { findMany: jest.fn().mockResolvedValue([]) },
        client: {
            findMany: jest.fn().mockResolvedValue([]),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
    });
    const createMockTriggerService = () => ({
        syncClientRulesForClient: jest.fn().mockResolvedValue(undefined),
    });

    let service: ClientDueDateSchedulerService;
    let prismaService: ReturnType<typeof createMockPrismaService>;
    let triggerService: ReturnType<typeof createMockTriggerService>;

    beforeEach(() => {
        prismaService = createMockPrismaService();
        triggerService = createMockTriggerService();
        service = new ClientDueDateSchedulerService(
            prismaService as unknown as PrismaService,
            createSchedulerLeaseMock(),
            triggerService as unknown as MessageTriggerService,
        );
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    it("keeps a completed status when copying a start date for a client with submitted records", async () => {
        const today = new Date("2026-12-09");
        const snapshot = { serviceStatus: "completed", endDate: new Date("2026-12-20"), bookingConfirmedAt: new Date("2026-12-01") };
        prismaService.client.findMany.mockResolvedValue([{ id: 7, branchId: "branch-1", dueDate: today, ...snapshot }]);
        prismaService.service_record_case.findMany.mockResolvedValue([
            { clientId: 7, completedAt: today, status: "READY_TO_FINALIZE" },
        ]);

        await expect(service.copyUpcomingDueDatesToStartDates(today)).resolves.toBe(1);

        expect(prismaService.client.updateMany).toHaveBeenCalledWith({
            where: { id: 7, dueDate: today, startDate: null, ...snapshot },
            data: { startDate: today, serviceStatus: "completed" },
        });
    });

    it("D1 skips a terminated client before reading the calendar or opening a transaction", async () => {
        const today = new Date("2026-12-01");
        const { prisma, lifecycle, state, branchId } = createLifecycleTransactionProbe();
        const calendar = jest.spyOn(lifecycle, "resolveCalendarBeforeTransaction");
        prisma.client.findMany.mockResolvedValue([{
            id: 1, branchId, dueDate: new Date("2026-12-04"), startDate: null, serviceStatus: "terminated",
        }]);
        const scheduler = new ClientDueDateSchedulerService(
            prisma as unknown as PrismaService, createSchedulerLeaseMock(), undefined, lifecycle,
        );

        await expect(scheduler.copyUpcomingDueDatesToStartDates(today)).resolves.toBe(0);
        expect(prisma.client.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: {
                deletedAt: null, startDate: null,
                dueDate: { gte: today, lte: new Date("2026-12-08") },
                OR: [{ serviceStatus: null }, { serviceStatus: { not: "terminated" } }],
            },
        }));
        expect(calendar).not.toHaveBeenCalled();
        expect(state.forBranchWhileOpen).toEqual([]);
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.client.updateMany).not.toHaveBeenCalled();
    });

    describe.each([false, true])("status recomputation (transactional=%s)", (transactional) => {
        const today = new Date("2026-06-12T00:00:00.000Z");
        const endDate = new Date("2026-06-19T00:00:00.000Z");
        const confirmedAt = new Date("2026-06-01T00:00:00.000Z");

        it.each([
            ["waiting", confirmedAt, "active"],
            ["replacement_requested", confirmedAt, "replacement_requested"],
            ["pre_booking", null, "pre_booking"],
        ])("recomputes %s with confirmation=%s to %s", async (stored, bookingConfirmedAt, expected) => {
            const snapshot = { serviceStatus: stored, endDate, bookingConfirmedAt };
            prismaService.client.findMany.mockResolvedValue([{
                id: 7, branchId: "branch-1", dueDate: today, ...snapshot,
            }]);
            const intent = {
                persistClientIntent: jest.fn(), fulfillClientIntent: jest.fn(),
            };
            const prisma = {
                ...prismaService,
                $transaction: jest.fn(async (work: (tx: typeof prismaService) => Promise<unknown>) => work(prismaService)),
            };
            const scheduler = new ClientDueDateSchedulerService(
                prisma as unknown as PrismaService,
                createSchedulerLeaseMock(),
                undefined,
                undefined,
                transactional ? intent as unknown as MessageAutomationIntentService : undefined,
            );

            await expect(scheduler.copyUpcomingDueDatesToStartDates(today)).resolves.toBe(1);

            expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                where: { id: 7, dueDate: today, startDate: null, ...snapshot },
                data: { startDate: today, serviceStatus: expected },
            });
            expect(prisma.$transaction).toHaveBeenCalledTimes(transactional ? 1 : 0);
        });

        it("skips all side effects when the status-input compare-and-set loses", async () => {
            prismaService.client.findMany.mockResolvedValue([{
                id: 7, branchId: "branch-1", dueDate: today,
                serviceStatus: "waiting", endDate, bookingConfirmedAt: confirmedAt,
            }]);
            prismaService.client.updateMany.mockResolvedValue({ count: 0 });
            const intent = { persistClientIntent: jest.fn(), fulfillClientIntent: jest.fn() };
            const prisma = {
                ...prismaService,
                $transaction: jest.fn(async (work: (tx: typeof prismaService) => Promise<unknown>) => work(prismaService)),
            };
            const scheduler = new ClientDueDateSchedulerService(
                prisma as unknown as PrismaService,
                createSchedulerLeaseMock(),
                triggerService as unknown as MessageTriggerService,
                undefined,
                transactional ? intent as unknown as MessageAutomationIntentService : undefined,
            );

            await expect(scheduler.copyUpcomingDueDatesToStartDates(today)).resolves.toBe(0);

            expect(prismaService.client.updateMany).toHaveBeenCalledWith({
                where: {
                    id: 7, dueDate: today, startDate: null,
                    serviceStatus: "waiting", endDate, bookingConfirmedAt: confirmedAt,
                },
                data: { startDate: today, serviceStatus: "active" },
            });
            expect(intent.persistClientIntent).not.toHaveBeenCalled();
            expect(intent.fulfillClientIntent).not.toHaveBeenCalled();
            expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        });
    });

    it("copies dueDate into startDate for clients within the catch-up window and without a startDate", async () => {
        prismaService.client.findMany.mockResolvedValue([
            { id: 7, branchId: "11111111-1111-1111-1111-111111111111", dueDate: new Date("2026-06-19T00:00:00.000Z") },
            { id: 8, branchId: "22222222-2222-2222-2222-222222222222", dueDate: new Date("2026-06-19T00:00:00.000Z") },
        ]);

        const count = await service.copyUpcomingDueDatesToStartDates(
            new Date("2026-06-12T00:00:00.000Z"),
        );

        expect(count).toBe(2);
        expect(prismaService.client.findMany).toHaveBeenCalledWith({
            where: {
                deletedAt: null,
                dueDate: {
                    gte: new Date("2026-06-12T00:00:00.000Z"),
                    lte: new Date("2026-06-19T00:00:00.000Z"),
                },
                startDate: null,
                OR: [{ serviceStatus: null }, { serviceStatus: { not: "terminated" } }],
            },
            select: { id: true, branchId: true, dueDate: true, serviceStatus: true, endDate: true, bookingConfirmedAt: true },
        });
        expect(prismaService.client.updateMany).toHaveBeenCalledTimes(2);
        expect(prismaService.client.updateMany).toHaveBeenCalledWith({
            where: {
                id: 7,
                dueDate: new Date("2026-06-19T00:00:00.000Z"),
                startDate: null,
                serviceStatus: undefined, endDate: undefined, bookingConfirmedAt: undefined,
            },
            data: { startDate: new Date("2026-06-19T00:00:00.000Z"), serviceStatus: "pre_booking" },
        });
    });

    it("uses the current calendar date in Korea when calculating the catch-up window", async () => {
        prismaService.client.findMany.mockResolvedValue([
            { id: 7, branchId: "11111111-1111-1111-1111-111111111111", dueDate: new Date("2026-06-20T00:00:00.000Z") },
        ]);

        await service.copyUpcomingDueDatesToStartDates(
            new Date("2026-06-12T15:30:00.000Z"),
        );

        expect(prismaService.client.findMany).toHaveBeenCalledWith({
            where: {
                deletedAt: null,
                dueDate: {
                    gte: new Date("2026-06-13T00:00:00.000Z"),
                    lte: new Date("2026-06-20T00:00:00.000Z"),
                },
                startDate: null,
                OR: [{ serviceStatus: null }, { serviceStatus: { not: "terminated" } }],
            },
            select: { id: true, branchId: true, dueDate: true, serviceStatus: true, endDate: true, bookingConfirmedAt: true },
        });
        expect(prismaService.client.updateMany).toHaveBeenCalledWith({
            where: {
                id: 7,
                dueDate: new Date("2026-06-20T00:00:00.000Z"),
                startDate: null,
                serviceStatus: undefined, endDate: undefined, bookingConfirmedAt: undefined,
            },
            data: { startDate: new Date("2026-06-20T00:00:00.000Z"), serviceStatus: "pre_booking" },
        });
    });

    it("copies a dueDate that was missed on a previous day (catch-up)", async () => {
        // dueDate = kstToday + 3 days, startDate null: previously never matched because
        // it wasn't exactly kstToday + 7, but the catch-up window now covers it.
        prismaService.client.findMany.mockResolvedValue([
            { id: 9, branchId: "33333333-3333-3333-3333-333333333333", dueDate: new Date("2026-06-15T00:00:00.000Z") },
        ]);

        const count = await service.copyUpcomingDueDatesToStartDates(
            new Date("2026-06-12T00:00:00.000Z"),
        );

        expect(count).toBe(1);
        expect(prismaService.client.updateMany).toHaveBeenCalledWith({
            where: {
                id: 9,
                dueDate: new Date("2026-06-15T00:00:00.000Z"),
                startDate: null,
                serviceStatus: undefined, endDate: undefined, bookingConfirmedAt: undefined,
            },
            data: { startDate: new Date("2026-06-15T00:00:00.000Z"), serviceStatus: "pre_booking" },
        });
        expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(
            "33333333-3333-3333-3333-333333333333",
            9,
            false,
        );
    });

    it("does not touch clients whose dueDate is before today", async () => {
        // findMany's `gte: kstToday` filter is expected to exclude these rows at the
        // database layer; assert the query excludes them and no client is processed
        // when the mock (correctly) returns none for an out-of-range dueDate.
        prismaService.client.findMany.mockResolvedValue([]);

        const count = await service.copyUpcomingDueDatesToStartDates(
            new Date("2026-06-12T00:00:00.000Z"),
        );

        expect(count).toBe(0);
        expect(prismaService.client.findMany).toHaveBeenCalledWith({
            where: {
                deletedAt: null,
                dueDate: {
                    gte: new Date("2026-06-12T00:00:00.000Z"),
                    lte: new Date("2026-06-19T00:00:00.000Z"),
                },
                startDate: null,
                OR: [{ serviceStatus: null }, { serviceStatus: { not: "terminated" } }],
            },
            select: { id: true, branchId: true, dueDate: true, serviceStatus: true, endDate: true, bookingConfirmedAt: true },
        });
        expect(prismaService.client.updateMany).not.toHaveBeenCalled();
        expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
    });

    it("does not touch clients that already have a startDate", async () => {
        // findMany's `startDate: null` filter excludes these rows at the database
        // layer; assert the query still requires startDate: null.
        prismaService.client.findMany.mockResolvedValue([]);

        const count = await service.copyUpcomingDueDatesToStartDates(
            new Date("2026-06-12T00:00:00.000Z"),
        );

        expect(count).toBe(0);
        expect(prismaService.client.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ startDate: null }),
            }),
        );
        expect(prismaService.client.updateMany).not.toHaveBeenCalled();
    });

    it("syncs client trigger rules after a startDate is copied", async () => {
        prismaService.client.findMany.mockResolvedValue([
            { id: 7, branchId: "11111111-1111-1111-1111-111111111111", dueDate: new Date("2026-06-19T00:00:00.000Z") },
        ]);

        await service.copyUpcomingDueDatesToStartDates(
            new Date("2026-06-12T00:00:00.000Z"),
        );

        expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(
            "11111111-1111-1111-1111-111111111111",
            7,
            false,
        );
    });

    it("does not sync trigger rules when the startDate was not updated", async () => {
        prismaService.client.findMany.mockResolvedValue([
            { id: 7, branchId: "11111111-1111-1111-1111-111111111111", dueDate: new Date("2026-06-19T00:00:00.000Z") },
        ]);
        prismaService.client.updateMany.mockResolvedValue({ count: 0 });

        await service.copyUpcomingDueDatesToStartDates(
            new Date("2026-06-12T00:00:00.000Z"),
        );

        expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
    });

    it("does not require the trigger service for the date copy", async () => {
        const serviceWithoutTriggers = new ClientDueDateSchedulerService(
            prismaService as unknown as PrismaService,
            createSchedulerLeaseMock(),
        );
        prismaService.client.findMany.mockResolvedValue([
            { id: 7, branchId: "11111111-1111-1111-1111-111111111111", dueDate: new Date("2026-06-19T00:00:00.000Z") },
        ]);

        await expect(
            serviceWithoutTriggers.copyUpcomingDueDatesToStartDates(
                new Date("2026-06-12T00:00:00.000Z"),
            ),
        ).resolves.toBe(1);

        expect(prismaService.client.updateMany).toHaveBeenCalledWith({
            where: {
                id: 7,
                dueDate: new Date("2026-06-19T00:00:00.000Z"),
                startDate: null,
                serviceStatus: undefined, endDate: undefined, bookingConfirmedAt: undefined,
            },
            data: { startDate: new Date("2026-06-19T00:00:00.000Z"), serviceStatus: "pre_booking" },
        });
    });

    it("persists and fulfills a retryable automation intent in the startDate transaction", async () => {
        const txClient = {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        };
        const transactionalPrisma = {
            client: {
                findMany: jest.fn().mockResolvedValue([
                    {
                        id: 17,
                        branchId: "11111111-1111-1111-1111-111111111111",
                        dueDate: new Date("2026-06-19T00:00:00.000Z"),
                    },
                ]),
            },
            $transaction: jest.fn().mockImplementation(async (work: (tx: { client: typeof txClient }) => Promise<unknown>) =>
                work({ client: txClient })),
        };
        const intentService = {
            persistClientIntent: jest.fn().mockResolvedValue(undefined),
            fulfillClientIntent: jest.fn().mockRejectedValue(new Error("trigger sync failed")),
        };
        const intentAwareService = new ClientDueDateSchedulerService(
            transactionalPrisma as unknown as PrismaService,
            createSchedulerLeaseMock(),
            undefined,
            undefined,
            intentService as unknown as MessageAutomationIntentService,
        );

        await expect(
            intentAwareService.copyUpcomingDueDatesToStartDates(
                new Date("2026-06-12T00:00:00.000Z"),
            ),
        ).resolves.toBe(1);

        expect(transactionalPrisma.$transaction).toHaveBeenCalledTimes(1);
        expect(txClient.updateMany).toHaveBeenCalledWith({
            where: {
                id: 17,
                dueDate: new Date("2026-06-19T00:00:00.000Z"),
                startDate: null,
                serviceStatus: undefined, endDate: undefined, bookingConfirmedAt: undefined,
            },
            data: { startDate: new Date("2026-06-19T00:00:00.000Z"), serviceStatus: "pre_booking" },
        });
        expect(intentService.persistClientIntent).toHaveBeenCalledWith(
            { client: txClient },
            {
                branchId: "11111111-1111-1111-1111-111111111111",
                clientId: 17,
                includePast: false,
                suppressGreeting: false,
                intentAt: new Date("2026-06-19T00:00:00.000Z"),
            },
        );
        expect(intentService.fulfillClientIntent).toHaveBeenCalledWith({
            branchId: "11111111-1111-1111-1111-111111111111",
            clientId: 17,
            includePast: false,
            suppressGreeting: false,
        });
    });

    it.each([
        [new ClientAutomationSourceChangedError(), false],
        [new Error("trigger sync failed"), true],
    ] as const)("warns for a source change and reports other fulfilment failures (%s)", async (error, report) => {
        const dueDate = new Date("2026-06-19T00:00:00.000Z");
        prismaService.client.findMany.mockResolvedValue([{ id: 17, branchId: "branch-1", dueDate }]);
        const intent = { persistClientIntent: jest.fn(), fulfillClientIntent: jest.fn().mockRejectedValue(error) };
        const prisma = {
            ...prismaService,
            $transaction: async (work: (tx: typeof prismaService) => Promise<unknown>) => work(prismaService),
        };
        const scheduler = new ClientDueDateSchedulerService(
            prisma as unknown as PrismaService,
            createSchedulerLeaseMock(),
            undefined,
            undefined,
            intent as unknown as MessageAutomationIntentService,
        );
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const logError = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        try {
            await expect(scheduler.copyUpcomingDueDatesToStartDates(dueDate)).resolves.toBe(1);
            expect(intent.fulfillClientIntent).toHaveBeenCalledTimes(1);
            expect(captureBackendError).toHaveBeenCalledTimes(report ? 1 : 0);
            if (report) {
                expect(captureBackendError).toHaveBeenCalledWith(error, {
                    handled: true, operation: "client-due-date-scheduler:sync-rules",
                });
                expect(logError).toHaveBeenCalledTimes(1);
                expect(warn).not.toHaveBeenCalled();
            } else {
                expect(warn).toHaveBeenCalledWith(expect.stringContaining(error.message));
                expect(logError).not.toHaveBeenCalled();
            }
        } finally {
            warn.mockRestore();
            logError.mockRestore();
        }
    });

    it("skips the run when the scheduler lease is not held", async () => {
        const serviceWithoutLease = new ClientDueDateSchedulerService(
            prismaService as unknown as PrismaService,
            createSchedulerLeaseMock(false),
            triggerService as unknown as MessageTriggerService,
        );

        await serviceWithoutLease.syncUpcomingDueDatesToStartDates();

        expect(prismaService.client.findMany).not.toHaveBeenCalled();
    });

    it("stops when the lease is lost mid-run", async () => {
        const schedulerLease = createSchedulerLeaseMock(false);
        schedulerLease.holdsLease.mockReturnValueOnce(true).mockReturnValueOnce(true);
        const serviceWithLostLease = new ClientDueDateSchedulerService(
            prismaService as unknown as PrismaService,
            schedulerLease,
            triggerService as unknown as MessageTriggerService,
        );
        prismaService.client.findMany.mockResolvedValue([
            { id: 7, branchId: "11111111-1111-1111-1111-111111111111", dueDate: new Date("2026-06-19T00:00:00.000Z") },
            { id: 8, branchId: "22222222-2222-2222-2222-222222222222", dueDate: new Date("2026-06-19T00:00:00.000Z") },
        ]);

        await serviceWithLostLease.syncUpcomingDueDatesToStartDates();

        expect(prismaService.client.updateMany).toHaveBeenCalledTimes(1);
        expect(prismaService.client.updateMany).toHaveBeenCalledWith({
            where: {
                id: 7,
                dueDate: new Date("2026-06-19T00:00:00.000Z"),
                startDate: null,
                serviceStatus: undefined, endDate: undefined, bookingConfirmedAt: undefined,
            },
            data: { startDate: new Date("2026-06-19T00:00:00.000Z"), serviceStatus: "pre_booking" },
        });
    });

    it("reads the branch calendar before the owning transaction opens and hands it to the lifecycle sync", async () => {
        // The lifecycle sync reads the calendar through the root client; reading it from
        // inside this transaction would hold one pooled connection while waiting for a second.
        const probe = createLifecycleTransactionProbe({ clientId: 7 });
        probe.tables.client.findMany.mockResolvedValue([
            { id: 7, branchId: probe.branchId, dueDate: new Date("2026-09-07T00:00:00.000Z") },
        ]);
        const lifecycleScheduler = new ClientDueDateSchedulerService(
            probe.prisma as unknown as PrismaService,
            createSchedulerLeaseMock(),
            undefined,
            probe.lifecycle,
        );

        const count = await lifecycleScheduler.copyUpcomingDueDatesToStartDates(
            new Date("2026-09-01T00:00:00.000Z"),
        );

        expect(count).toBe(1);
        expect(probe.holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
        expect(probe.state.forBranchWhileOpen).toEqual([false]);
        expect((probe.holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
            .toBeLessThan(probe.prisma.$transaction.mock.invocationCallOrder[0]!);
        expect(probe.tables.service_record_case.create).toHaveBeenCalledWith(expect.objectContaining({
            // 09-07..09-18 is ten business days; the branch closing on 09-14 leaves nine.
            data: expect.objectContaining({ requiredSessionCount: 9 }),
        }));
    });
});
