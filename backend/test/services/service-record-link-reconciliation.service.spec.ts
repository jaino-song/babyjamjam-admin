import { Logger } from "@nestjs/common";
import { ServiceRecordLinkReconciliationService } from "application/services/service-record-link-reconciliation.service";
import {
    SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON,
    SERVICE_RECORD_LINK_ENDED_REASON,
    SERVICE_RECORD_LINK_PRE_BOOKING_REASON,
    SERVICE_RECORD_LINK_RESCHEDULED_REASON,
    SERVICE_RECORD_LINK_RULE_ID,
    SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON,
} from "domain/constants/service-record-link-message";
import { MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON } from "domain/constants/message-automation-policy";
import { PrismaService } from "infrastructure/database/prisma.service";
import * as sentry from "infrastructure/observability/service-record-sentry";
import { createSchedulerLeaseMock } from "../utils/mocks/scheduler-lease.mock";
import { matchesWhere } from "../utils/prisma-where-evaluator";

describe("ServiceRecordLinkReconciliationService", () => {
    const referenceDateBeforeKstMidnight = new Date("2026-12-09T14:59:59.000Z");
    const scanDay = new Date("2026-12-09T00:00:00.000Z");

    const createPrisma = () => ({
        branch: {
            findMany: jest.fn().mockResolvedValue([{ id: "branch-1" }]),
        },
        message_trigger_job: {
            findMany: jest.fn(),
        },
    });

    const createMarker = (scheduleId: number, phone: string) => ({
        id: `marker-${scheduleId}`,
        employeeSchedule: {
            id: scheduleId,
            primaryEmployee: { phone },
        },
    });

    const createEndedCancellation = (scheduleId: number, clientEndDate: Date | null) => ({
        id: `marker-${scheduleId}`,
        status: "canceled",
        cancelReason: SERVICE_RECORD_LINK_ENDED_REASON,
        employeeSchedule: {
            id: scheduleId,
            branchId: "branch-1",
            replaced: false,
            terminatedAt: null,
            endDate: new Date("2026-12-11T00:00:00.000Z"),
            client: { endDate: clientEndDate },
            messageTriggerJobs: [],
            primaryEmployee: { phone: "010-1111-2222" },
        },
    });

    const findMarkers = (rows: ReturnType<typeof createEndedCancellation>[]) => async ({
        where, take, cursor, skip = 0,
    }: {
        where: { employeeSchedule: unknown };
        take: number;
        cursor?: { id: string };
        skip?: number;
    }) => {
        const matches = rows.filter((row) => matchesWhere(row, { employeeSchedule: where.employeeSchedule }));
        const start = (cursor ? matches.findIndex((row) => row.id === cursor.id) : 0) + skip;
        return matches.slice(start, start + take);
    };

    const createLinkService = () => ({
        scheduleForServiceStart: jest.fn().mockResolvedValue(true),
        sweepRecovery: jest.fn().mockResolvedValue(0),
    });

    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    it.each([
        { sweepFails: true, reconcileFails: false, count: 2 },
        { sweepFails: false, reconcileFails: true, count: 3 },
        { sweepFails: true, reconcileFails: true, count: 0 },
    ])("isolates sweep=$sweepFails and reconciliation=$reconcileFails failures", async ({ sweepFails, reconcileFails, count }) => {
        jest.useFakeTimers();
        const link = createLinkService();
        const service = new ServiceRecordLinkReconciliationService(createPrisma() as never, link as never, createSchedulerLeaseMock());
        const capture = jest.spyOn(sentry, "captureServiceRecordError").mockImplementation(() => undefined);
        const log = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
        const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const sweepError = Object.assign(new Error("connection lost"), { code: "P1001" });
        const reconcileError = new Error("reconciliation failed");
        link.sweepRecovery.mockResolvedValue(3);
        if (sweepFails) link.sweepRecovery.mockRejectedValueOnce(sweepError);
        const reconcile = jest.spyOn(service, "reconcileMissingJobs").mockResolvedValue(2);
        if (reconcileFails) reconcile.mockRejectedValueOnce(reconcileError);

        await expect(service.repairMissingJobs()).resolves.toBeUndefined();
        expect(link.sweepRecovery).toHaveBeenCalledTimes(1);
        expect(reconcile).toHaveBeenCalledTimes(1);
        expect(link.sweepRecovery.mock.invocationCallOrder[0]).toBeLessThan(reconcile.mock.invocationCallOrder[0]!);
        expect(capture.mock.calls.map(([error]) => error)).toEqual([
            ...(sweepFails ? [sweepError] : []),
            ...(reconcileFails ? [reconcileError] : []),
        ]);
        if (reconcileFails) expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("reconcileMissingJobs"), expect.any(String));
        if (count) expect(log).toHaveBeenCalledWith(`[Service Record Link Repair] Recreated ${count} missing message jobs`);
        else expect(log).not.toHaveBeenCalled();

        await expect(service.repairMissingJobs()).resolves.toBeUndefined();
        expect(link.sweepRecovery).toHaveBeenCalledTimes(sweepFails ? 1 : 2);
        expect(reconcile).toHaveBeenCalledTimes(sweepFails ? 1 : 2);
        if (sweepFails) {
            jest.advanceTimersByTime(5 * 60 * 1000);
            await expect(service.repairMissingJobs()).resolves.toBeUndefined();
            expect(link.sweepRecovery).toHaveBeenCalledTimes(2);
            expect(reconcile).toHaveBeenCalledTimes(2);
        }
    });

    it("repairs only durable retry markers and safe internal cancellations", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        prisma.message_trigger_job.findMany.mockResolvedValue([
            createMarker(10, "010-1111-2222"),
            createMarker(11, ""),
            createMarker(12, "02-1234-5678"),
            createMarker(13, "01099998888"),
        ]);
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService,
            linkService as never,
            createSchedulerLeaseMock(),
        );

        await expect(
            service.reconcileMissingJobs(new Date("2026-08-20T02:00:00.000Z")),
        ).resolves.toBe(2);

        expect(prisma.branch.findMany).toHaveBeenCalledWith({
            where: { smsSenderApprovalStatus: "approved" },
            select: { id: true },
        });
        expect(prisma.message_trigger_job.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                branchId: { in: ["branch-1"] },
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                dedupeKey: { not: { contains: ":manual:" } },
                canceledByUser: false,
                OR: [
                    {
                        status: "failed",
                        cancelReason: SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON,
                        nextAttemptAt: { lte: new Date("2026-08-20T02:00:00.000Z") },
                    },
                    {
                        status: "canceled",
                        cancelReason: {
                            in: [
                                SERVICE_RECORD_LINK_RESCHEDULED_REASON,
                                SERVICE_RECORD_LINK_ENDED_REASON,
                            ],
                        },
                    },
                ],
                employeeSchedule: expect.objectContaining({
                    is: expect.objectContaining({
                        branchId: { in: ["branch-1"] },
                        replaced: false,
                        endDate: { gte: new Date("2026-08-20T00:00:00.000Z") },
                    }),
                }),
            }),
            orderBy: [
                { nextAttemptAt: "asc" },
                { updatedAt: "asc" },
                { id: "asc" },
            ],
            take: 100,
        }));
        expect(linkService.scheduleForServiceStart.mock.calls).toEqual([
            [10],
            [13],
        ]);
    });

    it("offers an ended-cancelled job again once its schedule is back in the window, and no other reason", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        prisma.message_trigger_job.findMany.mockResolvedValue([]);
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService,
            linkService as never,
            createSchedulerLeaseMock(),
        );

        await service.reconcileMissingJobs(new Date("2026-08-20T02:00:00.000Z"));

        // findMany is mocked, so the query arguments are what this test can assert.
        const where = prisma.message_trigger_job.findMany.mock.calls[0]?.[0].where;
        const candidateReasons: string[] = where.OR[1].cancelReason.in;
        const blockerClauses = where.employeeSchedule.is.messageTriggerJobs.none.OR;
        expect(blockerClauses[0].status.in).toContain("needs_setup");
        const canceledBlocker = blockerClauses.find(
            (clause: { status: string }) => clause.status === "canceled",
        );
        const nonBlockerReasons: string[] = canceledBlocker.OR[2].cancelReason.notIn;

        for (const reasons of [candidateReasons, nonBlockerReasons]) {
            expect(reasons).toContain(SERVICE_RECORD_LINK_ENDED_REASON);
            expect(reasons).toContain(SERVICE_RECORD_LINK_RESCHEDULED_REASON);
            expect(reasons).not.toContain(MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON);
            // Left out on purpose: bulk rows that would eat the per-run attempt limit.
            expect(reasons).not.toContain(SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON);
            expect(reasons).not.toContain(SERVICE_RECORD_LINK_PRE_BOOKING_REASON);
            // Replaced / terminated / revoked schedules must stay blockers.
            expect(reasons).not.toContain("Service record access revoked");
            expect(reasons).not.toContain("Service record link schedule ended or replaced");
        }
    });

    it("repairs an eligible marker on the first run even behind 100 ended clients", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        const eligibleScheduleId = 101;
        const yesterday = new Date("2026-12-08T00:00:00.000Z");
        const tomorrow = new Date("2026-12-10T00:00:00.000Z");
        const markers = [
            ...Array.from({ length: 100 }, (_, index) => createEndedCancellation(index + 1, yesterday)),
            createEndedCancellation(eligibleScheduleId, tomorrow),
        ];
        prisma.message_trigger_job.findMany.mockImplementation(findMarkers(markers));
        linkService.scheduleForServiceStart.mockImplementation(async (id: number) => id === eligibleScheduleId);
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService, linkService as never, createSchedulerLeaseMock(),
        );

        await expect(service.reconcileMissingJobs(referenceDateBeforeKstMidnight)).resolves.toBe(1);
        expect(linkService.scheduleForServiceStart.mock.calls).toEqual([[eligibleScheduleId]]);
    });

    it.each([
        { condition: "ends today in KST", endDate: scanDay },
        { condition: "has no end date", endDate: null },
    ])("repairs a marker whose client $condition", async ({ endDate }) => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        const scheduleId = 10;
        prisma.message_trigger_job.findMany.mockImplementation(findMarkers([createEndedCancellation(scheduleId, endDate)]));
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService, linkService as never, createSchedulerLeaseMock(),
        );

        await expect(service.reconcileMissingJobs(referenceDateBeforeKstMidnight)).resolves.toBe(1);
        expect(linkService.scheduleForServiceStart.mock.calls).toEqual([[scheduleId]]);
    });

    it("uses the same KST day for the schedule and client end-date filters", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        prisma.message_trigger_job.findMany.mockResolvedValue([]);
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService, linkService as never, createSchedulerLeaseMock(),
        );

        await service.reconcileMissingJobs(referenceDateBeforeKstMidnight);

        const scheduleWhere = prisma.message_trigger_job.findMany.mock.calls[0]?.[0].where.employeeSchedule.is;
        expect({ endDate: scheduleWhere.endDate, client: scheduleWhere.client }).toStrictEqual({
            endDate: { gte: scanDay },
            client: { is: { OR: [{ endDate: null }, { endDate: { gte: scanDay } }] } },
        });
    });

    it("retries a failed late-registration marker through the end date, not after it", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        const markers = [
            { ...createMarker(10, "01011112222"), startDate: new Date("2026-11-01T00:00:00.000Z"), endDate: new Date("2026-11-06T00:00:00.000Z") },
            { ...createMarker(11, "01033334444"), startDate: new Date("2026-11-01T00:00:00.000Z"), endDate: new Date("2026-11-05T00:00:00.000Z") },
        ];
        prisma.message_trigger_job.findMany.mockImplementation(async ({ where }: {
            where: { employeeSchedule: { is: { startDate?: { gte: Date }; endDate?: { gte: Date } } } };
        }) => {
            const bound = where.employeeSchedule.is;
            return markers.filter((marker) => (
                (!bound.startDate || marker.startDate >= bound.startDate.gte)
                && (!bound.endDate || marker.endDate >= bound.endDate.gte)
            ));
        });
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService, linkService as never, createSchedulerLeaseMock(),
        );
        // UTC is still November 5, but KST has crossed into November 6.
        expect(await service.reconcileMissingJobs(new Date("2026-11-05T15:00:00.000Z"))).toBe(1);
        expect(linkService.scheduleForServiceStart.mock.calls).toEqual([[10]]);
    });

    it("does not infer opt-in from a schedule that has no trigger job", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        prisma.message_trigger_job.findMany.mockResolvedValue([]);
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService,
            linkService as never,
            createSchedulerLeaseMock(),
        );

        await expect(service.reconcileMissingJobs()).resolves.toBe(0);

        const where = prisma.message_trigger_job.findMany.mock.calls[0]?.[0].where;
        expect(where.employeeSchedule.is.messageTriggerJobs.none).toBeDefined();
        expect(linkService.scheduleForServiceStart).not.toHaveBeenCalled();
    });

    it("never repairs an approval-canceled marker, including on repeated runs after approval", async () => {
        const prisma = createPrisma();
        prisma.branch.findMany.mockResolvedValue([]);
        const linkService = createLinkService();
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService,
            linkService as never,
            createSchedulerLeaseMock(),
        );

        await expect(service.reconcileMissingJobs()).resolves.toBe(0);

        expect(prisma.message_trigger_job.findMany).not.toHaveBeenCalled();

        prisma.branch.findMany.mockResolvedValue([{ id: "branch-1" }]);
        prisma.message_trigger_job.findMany.mockImplementation(async ({ where }) => {
            const reason = MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON;
            const reclaimable: string[] = where.OR[1].cancelReason.in;
            const nonblocking: string[] = where.employeeSchedule.is.messageTriggerJobs.none.OR[2].OR[2].cancelReason.notIn;
            if (!nonblocking.includes(reason)) return [];
            return reclaimable.includes(reason) ? [createMarker(10, "01011112222")] : [];
        });
        for (let attempt = 0; attempt < 2; attempt++) {
            await expect(service.reconcileMissingJobs()).resolves.toBe(0);
        }
        expect(prisma.message_trigger_job.findMany).toHaveBeenCalledTimes(2);
        expect(linkService.scheduleForServiceStart).not.toHaveBeenCalled();
    });

    it("continues with the remaining schedules when one repair attempt fails", async () => {
        const prisma = createPrisma();
        prisma.message_trigger_job.findMany.mockResolvedValue([
            createMarker(10, "01011112222"),
            createMarker(11, "01033334444"),
        ]);
        const linkService = {
            scheduleForServiceStart: jest.fn()
                .mockRejectedValueOnce(new Error("token unavailable"))
                .mockResolvedValueOnce(true),
        };
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService,
            linkService as never,
            createSchedulerLeaseMock(),
        );

        await expect(
            service.reconcileMissingJobs(new Date("2026-08-20T02:00:00.000Z")),
        ).resolves.toBe(1);
        expect(linkService.scheduleForServiceStart.mock.calls).toEqual([
            [10],
            [11],
        ]);
    });

    it("paginates past 100 invalid phones so a later valid marker is not starved", async () => {
        const prisma = createPrisma();
        const firstPage = Array.from({ length: 100 }, (_, index) => createMarker(index + 1, "invalid"));
        prisma.message_trigger_job.findMany
            .mockResolvedValueOnce(firstPage)
            .mockResolvedValueOnce([createMarker(101, "010-9999-8888")]);
        const linkService = createLinkService();
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService,
            linkService as never,
            createSchedulerLeaseMock(),
        );

        await expect(service.reconcileMissingJobs()).resolves.toBe(1);

        expect(prisma.message_trigger_job.findMany).toHaveBeenCalledTimes(2);
        expect(prisma.message_trigger_job.findMany.mock.calls[1]?.[0]).toEqual(
            expect.objectContaining({ cursor: { id: "marker-100" }, skip: 1 }),
        );
        expect(linkService.scheduleForServiceStart).toHaveBeenCalledWith(101);
    });

    it("attempts a later due marker after the first 100 valid markers back off", async () => {
        const prisma = createPrisma();
        const firstReferenceDate = new Date("2026-08-20T02:00:00.000Z");
        const markerState = Array.from({ length: 201 }, (_, index) => ({
            scheduleId: index + 1,
            nextAttemptAt: firstReferenceDate,
            updatedAt: new Date(firstReferenceDate.getTime() + index),
        }));
        const attemptedScheduleIds: number[] = [];
        let referenceDate = firstReferenceDate;

        prisma.message_trigger_job.findMany.mockImplementation(async (query) => {
            const dueAt = query.where.OR[0].nextAttemptAt.lte as Date;
            return markerState
                .filter((marker) => marker.nextAttemptAt.getTime() <= dueAt.getTime())
                .sort((left, right) => (
                    left.nextAttemptAt.getTime() - right.nextAttemptAt.getTime()
                    || left.updatedAt.getTime() - right.updatedAt.getTime()
                    || left.scheduleId - right.scheduleId
                ))
                .slice(0, 100)
                .map((marker) => createMarker(marker.scheduleId, "01011112222"));
        });
        const linkService = {
            scheduleForServiceStart: jest.fn().mockImplementation(async (scheduleId: number) => {
                attemptedScheduleIds.push(scheduleId);
                const marker = markerState.find((candidate) => candidate.scheduleId === scheduleId);
                if (marker) {
                    marker.nextAttemptAt = new Date(referenceDate.getTime() + 10 * 60 * 1000);
                    marker.updatedAt = new Date(referenceDate.getTime());
                }
                throw new Error("token unavailable");
            }),
        };
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService,
            linkService as never,
            createSchedulerLeaseMock(),
        );

        for (const currentReferenceDate of [
            firstReferenceDate,
            new Date("2026-08-20T02:05:00.000Z"),
            new Date("2026-08-20T02:10:00.000Z"),
        ]) {
            referenceDate = currentReferenceDate;
            await expect(service.reconcileMissingJobs(currentReferenceDate)).resolves.toBe(0);
        }

        expect(attemptedScheduleIds.slice(0, 100)).toEqual(
            Array.from({ length: 100 }, (_, index) => index + 1),
        );
        expect(attemptedScheduleIds.slice(100, 200)).toEqual(
            Array.from({ length: 100 }, (_, index) => index + 101),
        );
        expect(attemptedScheduleIds[200]).toBe(201);
    });

    it("does not count a marker that another instance already claimed", async () => {
        const prisma = createPrisma();
        prisma.message_trigger_job.findMany.mockResolvedValue([
            createMarker(10, "01011112222"),
        ]);
        const linkService = {
            scheduleForServiceStart: jest.fn().mockResolvedValue(false),
        };
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService,
            linkService as never,
            createSchedulerLeaseMock(),
        );

        await expect(service.reconcileMissingJobs()).resolves.toBe(0);
    });

    it("skips the run when the scheduler lease is not held", async () => {
        const prisma = createPrisma();
        const linkService = createLinkService();
        const service = new ServiceRecordLinkReconciliationService(
            prisma as unknown as PrismaService,
            linkService as never,
            createSchedulerLeaseMock(false),
        );

        await service.repairMissingJobs();

        expect(linkService.sweepRecovery).not.toHaveBeenCalled();
        expect(prisma.branch.findMany).not.toHaveBeenCalled();
    });
});
