import { Prisma } from "@prisma/client";
import { MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON } from "domain/constants/message-automation-policy";
import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { allowsLegacyServiceRecordLink } from "application/services/service-record-legacy-link-target";
import { ServiceRecordLinkGroupService } from "application/services/service-record-link-group.service";
import { ServiceRecordLinkService } from "application/services/service-record-link.service";
import {
    SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON,
    SERVICE_RECORD_LINK_RESCHEDULED_REASON,
    SERVICE_RECORD_LINK_ENDED_REASON,
    SERVICE_RECORD_LINK_PRE_BOOKING_REASON,
    SERVICE_RECORD_LINK_RULE_ID,
    SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY,
    SERVICE_RECORD_LINK_SMS_TITLE,
    getServiceRecordLinkScheduledFor,
} from "domain/constants/service-record-link-message";
import {
    MessageTriggerEventType,
    MessageTriggerOffsetType,
    MessageTriggerRecipientType,
    MessageTriggerTemplateKey,
} from "domain/constants/message-trigger-catalog";
import { MessageLogEntity } from "domain/entities/message-log.entity";
import { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import { IMessageLogRepository } from "domain/repositories/message-log.repository.interface";
import { IMessageTriggerJobRepository } from "domain/repositories/message-trigger-job.repository.interface";
import { IMessageTriggerRuleBranchOverrideRepository } from "domain/repositories/message-trigger-rule-branch-override.repository.interface";
import { PrismaService } from "infrastructure/database/prisma.service";
import { CLIENT_TERMINATION_REQUESTED_ACTION } from "infrastructure/database/utils/client-termination-latch";
import { SbMessageTriggerJobRepository } from "infrastructure/database/repositories/sb.message-trigger-job.repository";
import { createAgentAutomationTaskCommitReference } from "application/agent/agent-automation-storage.schema";
import { EntityChangeEventBus, type EntityChangedEvent } from "application/services/entity-change-event-bus.service";
import { ServiceRecordLinkReconciliationService } from "application/services/service-record-link-reconciliation.service";
import { handleEntityModelOperation } from "infrastructure/database/entity-change.extension";
import { createSchedulerLeaseMock } from "../utils/mocks/scheduler-lease.mock";

describe("ServiceRecordLinkService", () => {
    beforeEach(() => {
        jest.useFakeTimers().setSystemTime(new Date("2026-07-01T00:00:00.000Z"));
    });
    afterEach(() => jest.useRealTimers());
    /** Stands in for the interactive transaction the repository's schedule fence hands to its callback. */
    const FENCE_TRANSACTION = { fence: "transaction" };
    /** Stand-in for the interactive transaction the repository hands its in-transaction hook. */
    const REPLACEMENT_TRANSACTION = { name: "replacement-transaction" };
    const createPrisma = () => {
        const prisma = {
            admin_audit_event: { findFirst: jest.fn().mockResolvedValue(null) },
            $executeRaw: jest.fn().mockResolvedValue(1),
            $queryRaw: jest.fn().mockResolvedValue([{
                id: "claim-1",
                claim_version: "2026-07-09 00:00:00.123456+00",
            }]),
            $transaction: jest.fn(),
            employee_schedule: {
                findUnique: jest.fn(),
                findFirst: jest.fn(),
                findMany: jest.fn().mockResolvedValue([]),
            },
            service_record_case: { findMany: jest.fn().mockResolvedValue([]) },
            message_trigger_job: {
                findUnique: jest.fn().mockResolvedValue(null),
                updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
            message_trigger_rule: {
                upsert: jest.fn().mockResolvedValue(undefined),
                findUnique: jest.fn().mockResolvedValue({ branchId: null, isActive: true }),
            },
            message_trigger_rule_branch_override: {
                findUnique: jest.fn().mockResolvedValue(null),
            },
            system_template: {
                findUnique: jest.fn().mockResolvedValue({ customVariables: [] }),
            },
        };
        prisma.$transaction.mockImplementation(async (work: (transaction: typeof prisma) => unknown) => (
            work(prisma)
        ));
        return prisma;
    };
    const createAutomationActivationService = () => ({
        getTriggerDispatchEnabled: jest.fn().mockResolvedValue(true),
    });
    const createBranchLock = (prisma: unknown) => ({
        runExclusive: jest.fn().mockImplementation(async (
            _branchId: string,
            work: (transaction: unknown) => Promise<unknown>,
        ) => work(prisma)),
    });
    const createTokenService = () => ({
        issueLink: jest.fn().mockResolvedValue({ linkToken: "efl_token" }),
        reuseActiveLink: jest.fn().mockResolvedValue(null),
        prepareLink: jest.fn().mockResolvedValue({ linkToken: "efl_prepared" }),
        activatePreparedLink: jest.fn().mockResolvedValue(true),
        revokeForSchedule: jest.fn().mockResolvedValue(undefined),
        extendExpiryForSchedule: jest.fn().mockResolvedValue(undefined),
    });
    const createConfigService = () => ({
        get: jest.fn((key: string, fallback?: string) => (
            key === "MOBILE_SERVICE_RECORD_BASE_URL" ? "https://mobile.test/" : fallback
        )),
    });
    const createJobRepository = () => ({
        cancelPendingByRuleAndEmployeeSchedule: jest.fn().mockResolvedValue({ canceledJobIds: [], inFlightJobIds: [] }),
        cancelPendingUnderScheduleFence: jest.fn().mockImplementation(async (
            _ruleId: string,
            _scheduleId: number,
            _reason: string,
            afterCancel?: (transaction: unknown) => Promise<void>,
        ) => {
            if (afterCancel) await afterCancel(FENCE_TRANSACTION);
            return { canceledJobIds: [], inFlightJobIds: [] };
        }),
        update: jest.fn(),
        promoteAutomaticSchedulingClaim: jest.fn().mockImplementation(async (
            _markerId: string,
            _expectedClaimVersion: string,
            job: MessageTriggerJobEntity,
        ) => {
            Object.defineProperty(job, "id", { value: "job-1" });
            return job;
        }),
        upsertPending: jest.fn().mockImplementation(async (job: MessageTriggerJobEntity) => {
            Object.defineProperty(job, "id", { value: "job-1" });
            return job;
        }),
        replacePendingJobsUnlessInFlight: jest.fn().mockImplementation(async (
            job: MessageTriggerJobEntity,
            _reason: string,
            _options?: unknown,
            afterReplace?: (transaction: unknown) => Promise<void>,
        ) => {
            Object.defineProperty(job, "id", { value: "job-1" });
            await afterReplace?.(REPLACEMENT_TRANSACTION);
            return { kind: "replaced", job, canceledJobIds: [] };
        }),
    });
    const createLogRepository = () => ({
        save: jest.fn().mockImplementation(async (log: MessageLogEntity) => log),
        update: jest.fn().mockImplementation(async (log: MessageLogEntity) => log),
        findRetryableServiceRecordSmsByScheduleId: jest.fn().mockResolvedValue([]),
    });
    /** Default: no branch override present, matching pre-feature behaviour (global rule always governs). */
    const createOverrideRepository = () => ({
        findOne: jest.fn().mockResolvedValue(null),
        findAllByBranch: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockImplementation(async (branchId: string, ruleId: string, isActive: boolean) => (
            { branchId, ruleId, isActive }
        )),
        cancelJobsForBranchRule: jest.fn().mockResolvedValue(undefined),
    });
    const createSchedule = (overrides: Record<string, unknown> = {}) => ({
        id: 10,
        branchId: "branch-1",
        clientId: 20,
        startDate: new Date("2026-07-03T00:00:00.000Z"),
        endDate: new Date("2026-07-12T00:00:00.000Z"),
        replaced: false,
        primaryEmployee: {
            id: 30,
            name: "홍제공",
            phone: "010-1111-2222",
            birthday: "900101",
        },
        client: {
            id: 20,
            name: "김산모",
            serviceStatus: "waiting",
            fetalConfirmation: null,
            bookingConfirmedAt: new Date("2026-07-01T00:00:00Z"),
            startDate: new Date("2026-07-03T00:00:00.000Z"),
            endDate: new Date("2026-07-12T00:00:00.000Z"),
        },
        ...overrides,
    });

    const completionFixture = () => {
        const now = new Date("2026-12-09T03:00:00Z");
        const startDate = new Date("2026-12-01");
        const endDate = new Date("2026-12-20");
        const schedule = createSchedule({
            startDate, endDate,
            client: { ...createSchedule().client, startDate, endDate, serviceStatus: "active" },
        });
        const record = { id: "case-1", clientId: schedule.clientId, status: "IN_PROGRESS", completedAt: now };
        return { now, schedule, record };
    };

    it.each([
        ["selected null", { fetalConfirmation: null }, ["case-1"], true],
        ["explicit UNCONFIRMED", { fetalConfirmation: "UNCONFIRMED" }, ["case-1"], true],
        ["explicit undefined", { fetalConfirmation: undefined }, ["case-1"], false],
        ["corrupt confirmation", { fetalConfirmation: "invalid" }, ["case-1"], false],
        ["ambiguous history", { fetalConfirmation: "UNCONFIRMED" }, ["case-1", "case-2"], false],
    ] as const)("checks legacy link eligibility for %s", async (_label, client, ids, allowed) => {
        const prisma = createPrisma();
        prisma.service_record_case.findMany.mockResolvedValue(ids.map(id => ({ id })));
        const schedule = { id: 10, branchId: "branch-1", clientId: 20, primaryEmployeeId: 30, client };

        await expect(allowsLegacyServiceRecordLink(
            prisma as unknown as Prisma.TransactionClient,
            schedule as Parameters<typeof allowsLegacyServiceRecordLink>[1],
        )).resolves.toBe(allowed);
    });

    it("declines legacy link eligibility when the client projection is incomplete", async () => {
        const tx = createPrisma() as unknown as Prisma.TransactionClient;
        const schedule = { id: 10, branchId: "branch-1", clientId: 20, primaryEmployeeId: 30 };

        // @ts-expect-error The Prisma projection must include the client relation.
        await expect(allowsLegacyServiceRecordLink(tx, schedule)).resolves.toBe(false);
        // @ts-expect-error The client relation must include the confirmation field.
        await expect(allowsLegacyServiceRecordLink(tx, { ...schedule, client: {} })).resolves.toBe(false);
    });

    describe("pre-booking recovery", () => {
        const originalEpoch = new Date("2026-06-28T03:00:00.000Z");
        const newEpoch = new Date("2026-06-29T03:00:00.000Z");
        const assignment = (schedule = createSchedule()) => {
            return { ...schedule, primaryEmployeeId: schedule.primaryEmployee.id, incarnationId: "assignment-1",
                client: { ...schedule.client, branchId: schedule.branchId },
                primaryEmployee: { ...schedule.primaryEmployee, branchId: schedule.branchId } };
        };
        const createRecoveryFixture = () => {
            const tokens = createTokenService();
            const prisma = {
                ...createPrisma(),
                client: { findFirst: jest.fn() },
                message_log: { findFirst: jest.fn().mockResolvedValue(null) },
                message_trigger_job: {
                    findFirst: jest.fn().mockResolvedValue(null),
                    update: jest.fn().mockResolvedValue(undefined),
                    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
                    create: jest.fn(),
                },
            };
            const service = new ServiceRecordLinkService(prisma as never, tokens as never, createConfigService() as never,
                createJobRepository() as never, createLogRepository() as never, createOverrideRepository() as never,
                undefined, undefined, createBranchLock(prisma) as never, createAutomationActivationService() as never);
            return { service, prisma, tokens };
        };

        it.each([
            ["the same enabled epoch", new Date(originalEpoch), true],
            ["OFF", null, false],
            ["a new epoch after OFF → ON", newEpoch, false],
        ])("rechecks %s at admission and preserves the original due time", async (_label, currentEpoch, eligible) => {
            const { service, prisma, tokens } = createRecoveryFixture();
            const schedule = assignment();
            const scheduledFor = getServiceRecordLinkScheduledFor(schedule.startDate);
            schedule.startDate = new Date("2026-07-02T00:00:00.000Z");
            prisma.$queryRaw.mockResolvedValueOnce([{ id: "original", branch_id: schedule.branchId }])
                .mockResolvedValueOnce([{ approved: true }]);
            prisma.employee_schedule.findFirst.mockResolvedValue(schedule);
            prisma.message_trigger_job.findFirst.mockResolvedValueOnce({ id: "original", recoveryEpoch: originalEpoch,
                employeeScheduleId: schedule.id, clientId: schedule.clientId, scheduledFor,
                payload: { scheduleId: schedule.id, employeeId: schedule.primaryEmployeeId, scheduleIncarnationId: schedule.incarnationId } });
            prisma.message_trigger_rule_branch_override.findUnique.mockResolvedValue({ canceledRetryEnabledAt: currentEpoch, isActive: true });

            expect(await service.sweepRecovery()).toBe(0);

            expect(prisma.message_trigger_job.update).toHaveBeenCalledTimes(1);
            expect(prisma.message_trigger_job.update).toHaveBeenCalledWith({
                where: { id: "original", branchId: schedule.branchId },
                data: eligible ? { nextCheckAt: scheduledFor } : { recoveryState: "ineligible_terminal", nextCheckAt: null },
            });
            expect(prisma.message_trigger_job.create).not.toHaveBeenCalled();
            expect(tokens.issueLink).not.toHaveBeenCalled();
            expect(tokens.prepareLink).not.toHaveBeenCalled();
        });

        it("makes a pending recovery terminal when all records are submitted", async () => {
            const { now, schedule: base, record } = completionFixture();
            jest.setSystemTime(now);
            const schedule = assignment(base);
            const scheduledFor = getServiceRecordLinkScheduledFor(schedule.startDate);
            schedule.startDate = new Date("2026-12-10");
            const { service, prisma } = createRecoveryFixture();
            prisma.$queryRaw.mockResolvedValueOnce([{ id: "original", branch_id: schedule.branchId }])
                .mockResolvedValueOnce([{ approved: true }]);
            prisma.employee_schedule.findFirst.mockResolvedValue(schedule);
            prisma.service_record_case.findMany.mockResolvedValue([record]);
            prisma.message_trigger_job.findFirst.mockResolvedValueOnce({
                id: "original", recoveryEpoch: originalEpoch, employeeScheduleId: schedule.id, clientId: schedule.clientId, scheduledFor,
                payload: { scheduleId: schedule.id, employeeId: schedule.primaryEmployeeId, scheduleIncarnationId: schedule.incarnationId },
            });
            prisma.message_trigger_rule_branch_override.findUnique.mockResolvedValue({ canceledRetryEnabledAt: originalEpoch, isActive: true });

            await expect(service.sweepRecovery()).resolves.toBe(0);

            expect(prisma.message_trigger_job.update).toHaveBeenCalledWith({
                where: { id: "original", branchId: schedule.branchId },
                data: { recoveryState: "ineligible_terminal", nextCheckAt: null },
            });
            expect(prisma.message_trigger_job.create).not.toHaveBeenCalled();
        });

        it("records a terminal pre-booking exit when all records are submitted", async () => {
            const { now, schedule: base, record } = completionFixture();
            jest.setSystemTime(now);
            const schedule = assignment(base);
            const { service, prisma } = createRecoveryFixture();
            prisma.client.findFirst.mockResolvedValue(schedule.client);
            prisma.employee_schedule.findMany.mockResolvedValue([schedule] as never);
            prisma.service_record_case.findMany.mockResolvedValue([record]);
            prisma.message_trigger_job.findFirst.mockResolvedValueOnce({ id: "original" });

            await service.recordClientTransitionInTransaction(prisma as never, schedule.branchId, schedule.clientId,
                { ...schedule.client, serviceStatus: "pre_booking", bookingConfirmedAt: null });

            expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledTimes(1);
            expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith({
                where: expect.objectContaining({
                    branchId: schedule.branchId, clientId: schedule.clientId, recoveryState: "awaiting_transition",
                }),
                data: { recoveryState: "ineligible_terminal", recoveryTransitionStatus: "completed" },
            });
        });

        it.each([
            ["waiting", "2026-07-01T00:00:00Z", "waiting", true],
            ["active", "2026-07-04T00:00:00Z", "waiting", true],
            ["completed", "2026-07-13T00:00:00Z", "waiting", false],
            ["terminated", "2026-07-01T00:00:00Z", "terminated", false],
            ["replacement_requested", "2026-07-01T00:00:00Z", "replacement_requested", false],
        ])("persists an observed exit to %s in the customer write transaction", async (status, time, storedStatus, eligible) => {
            const now = new Date(time);
            jest.setSystemTime(now);
            const { service, prisma } = createRecoveryFixture();
            const schedule = assignment();
            prisma.client.findFirst.mockResolvedValue({ ...schedule.client, serviceStatus: storedStatus });
            prisma.employee_schedule.findMany.mockResolvedValue([schedule] as never);
            prisma.message_trigger_job.findFirst.mockResolvedValueOnce({ id: "original" });

            await service.recordClientTransitionInTransaction(prisma as never, schedule.branchId, schedule.clientId,
                { ...schedule.client, bookingConfirmedAt: null });

            const enrollment = { recoveryEpoch: { not: null }, employeeSchedule: { is: {
                branchId: schedule.branchId, clientId: schedule.clientId, replaced: false, terminatedAt: null,
            } } };
            const where = { branchId: schedule.branchId, clientId: schedule.clientId, status: "canceled",
                cancelReason: SERVICE_RECORD_LINK_PRE_BOOKING_REASON, canceledByUser: false,
                recoveryReason: "record_link_pre_booking", recoveryState: "awaiting_transition" };
            expect(prisma.message_trigger_job.updateMany).toHaveBeenNthCalledWith(1, {
                where: expect.objectContaining({ ...where, ...(eligible ? { NOT: enrollment } : {}) }),
                data: { recoveryState: "ineligible_terminal", recoveryTransitionStatus: status },
            });
            expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledTimes(eligible ? 2 : 1);
            if (eligible) {
                expect(prisma.message_trigger_job.updateMany).toHaveBeenNthCalledWith(2, {
                    where: expect.objectContaining({ ...where, ...enrollment }),
                    data: { recoveryState: "eligible", recoveryTransitionStatus: status, nextCheckAt: now },
                });
            }
        });
    });

    it("routes a date change through automatic-only replacement under current source locks", async () => {
        const prisma = createPrisma(), jobs = createJobRepository(), logs = createLogRepository(), tokens = createTokenService();
        const schedule = createSchedule({ primaryEmployeeId: 30 });
        prisma.employee_schedule.findUnique.mockResolvedValue(schedule);
        prisma.employee_schedule.findFirst.mockResolvedValue(schedule);
        prisma.employee_schedule.findMany.mockResolvedValue([schedule] as never);
        prisma.message_trigger_job.findUnique.mockResolvedValue({ id: "automatic", branchId: "branch-1", clientId: 20,
            employeeScheduleId: 10, status: "pending" } as never);
        const lock = createBranchLock(prisma);
        const service = new ServiceRecordLinkService(prisma as never, tokens as never, createConfigService() as never,
            jobs as never, logs as never, createOverrideRepository() as never, undefined, undefined, lock as never,
            createAutomationActivationService() as never);
        expect(await service.scheduleForServiceStart(10, { rescheduleAutomatic: true, branchId: "branch-1" })).toBe(true);
        expect(jobs.replacePendingJobsUnlessInFlight).toHaveBeenCalledWith(expect.objectContaining({
            dedupeKey: `${SERVICE_RECORD_LINK_RULE_ID}:schedule:10:primary`, branchId: "branch-1", employeeScheduleId: 10,
        }), SERVICE_RECORD_LINK_RESCHEDULED_REASON, { automaticOnly: true, requireActiveLinkToken: "efl_token", transaction: prisma });
        expect(jobs.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
        expect(logs.findRetryableServiceRecordSmsByScheduleId).not.toHaveBeenCalled();
        expect(prisma.employee_schedule.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 10, branchId: "branch-1", clientId: 20 } }));
        jobs.replacePendingJobsUnlessInFlight.mockResolvedValueOnce({ kind: "in_flight", inFlightJobIds: ["automatic"] } as never);
        await expect(service.scheduleForServiceStart(10, { rescheduleAutomatic: true, branchId: "branch-1" })).rejects.toBeInstanceOf(ConflictException);
    });

    it.each(["pending", "canceled"])("reconciles an eligible past start with an existing %s automatic link", async (status) => {
        const prisma = createPrisma(), jobs = createJobRepository(), tokens = createTokenService();
        const schedule = createSchedule({ primaryEmployeeId: 30, startDate: new Date("2026-06-30T00:00:00Z") });
        prisma.employee_schedule.findUnique.mockResolvedValue(schedule);
        prisma.employee_schedule.findFirst.mockResolvedValue(schedule);
        prisma.message_trigger_job.findUnique.mockResolvedValue({ id: "automatic", branchId: "branch-1", clientId: 20,
            employeeScheduleId: 10, status, cancelReason: status === "canceled" ? SERVICE_RECORD_LINK_ENDED_REASON : null } as never);
        const service = new ServiceRecordLinkService(prisma as never, tokens as never, createConfigService() as never,
            jobs as never, createLogRepository() as never, createOverrideRepository() as never, undefined, undefined,
            createBranchLock(prisma) as never, createAutomationActivationService() as never);
        expect(await service.scheduleForServiceStart(10, { rescheduleAutomatic: true, branchId: "branch-1" })).toBe(true);
        expect(jobs.replacePendingJobsUnlessInFlight).toHaveBeenCalledWith(expect.objectContaining({
            scheduledFor: new Date("2026-06-29T03:00:00Z"),
            dedupeKey: `${SERVICE_RECORD_LINK_RULE_ID}:schedule:10:primary`,
        }), SERVICE_RECORD_LINK_RESCHEDULED_REASON, expect.objectContaining({ automaticOnly: true, transaction: prisma }));
        expect(jobs.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
    });

    it.each(["ended", "pre_booking", "terminated"])("keeps an existing automatic link canceled while the schedule is %s", async (state) => {
        const prisma = createPrisma(), jobs = createJobRepository(), tokens = createTokenService();
        const schedule = createSchedule({ primaryEmployeeId: 30, startDate: new Date("2026-06-20T00:00:00Z"),
            ...(state === "ended" ? { endDate: new Date("2026-06-30T00:00:00Z") } : {}),
            ...(state === "terminated" ? { terminatedAt: new Date("2026-06-30T00:00:00Z") } : {}),
        });
        if (state === "pre_booking") Object.assign(schedule.client, { serviceStatus: "pre_booking", bookingConfirmedAt: null });
        prisma.employee_schedule.findUnique.mockResolvedValue(schedule);
        prisma.message_trigger_job.findUnique.mockResolvedValue({ id: "automatic", branchId: "branch-1", clientId: 20,
            employeeScheduleId: 10, status: "canceled", cancelReason: SERVICE_RECORD_LINK_ENDED_REASON } as never);
        const service = new ServiceRecordLinkService(prisma as never, tokens as never, createConfigService() as never,
            jobs as never, createLogRepository() as never, createOverrideRepository() as never, undefined, undefined,
            createBranchLock(prisma) as never, createAutomationActivationService() as never);
        expect(await service.scheduleForServiceStart(10, { rescheduleAutomatic: true, branchId: "branch-1" })).toBe(false);
        expect(tokens.issueLink).not.toHaveBeenCalled();
        expect(jobs.replacePendingJobsUnlessInFlight).not.toHaveBeenCalled();
        expect(jobs.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
    });

    it("rejects a date-link request for another branch before token or queue writes", async () => {
        const prisma = createPrisma(), jobs = createJobRepository(), tokens = createTokenService();
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
        const service = new ServiceRecordLinkService(prisma as never, tokens as never, createConfigService() as never,
            jobs as never, createLogRepository() as never, createOverrideRepository() as never, undefined, undefined,
            createBranchLock(prisma) as never, createAutomationActivationService() as never);
        await expect(service.scheduleForServiceStart(10, { rescheduleAutomatic: true, branchId: "other" })).rejects.toBeInstanceOf(ConflictException);
        expect(tokens.issueLink).not.toHaveBeenCalled(); expect(jobs.replacePendingJobsUnlessInFlight).not.toHaveBeenCalled();
    });

    it("does not enqueue an automatic link when all records are submitted", async () => {
        const { now, schedule, record } = completionFixture();
        jest.setSystemTime(now);
        const prisma = createPrisma();
        const tokens = createTokenService();
        const jobs = createJobRepository();
        const service = new ServiceRecordLinkService(prisma as never, tokens as never, createConfigService() as never,
            jobs as never, createLogRepository() as never, createOverrideRepository() as never,
            undefined, undefined, createBranchLock(prisma) as never, createAutomationActivationService() as never);
        prisma.employee_schedule.findUnique.mockResolvedValue(schedule);
        prisma.service_record_case.findMany.mockResolvedValue([record]);

        await expect(service.scheduleForServiceStart(schedule.id)).resolves.toBe(false);

        expect(jobs.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
        expect(jobs.upsertPending).not.toHaveBeenCalled();
    });

    it.each([
        ["pre_booking", new Date("2026-07-12T00:00:00.000Z"), false],
        ["waiting", null, false],
        ["waiting", new Date("2026-07-12T00:00:00.000Z"), true],
        ["waiting", new Date("2026-07-12T00:00:00.000Z"), false, null],
    ])("gates automatic pre_booking links for status %s and client end %s", async (serviceStatus, endDate, eligible, confirmation = undefined) => {
        const prisma = createPrisma();
        const tokens = createTokenService();
        const jobs = createJobRepository();
        const logs = createLogRepository();
        const lifecycle = { ensureForClient: jest.fn().mockResolvedValue(null) };
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService, tokens as never,
            createConfigService() as unknown as ConfigService,
            jobs as unknown as IMessageTriggerJobRepository,
            logs as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined, lifecycle as never, createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule({
            client: { ...createSchedule().client, serviceStatus, endDate,
                bookingConfirmedAt: confirmation === null || serviceStatus === "pre_booking" ? null : new Date("2026-07-01T00:00:00Z") },
        }));
        const logger = (service as unknown as { logger: { error: (message: string) => void } }).logger;
        const errorLog = jest.spyOn(logger, "error");
        expect(await service.scheduleForServiceStart(10)).toBe(eligible);
        expect(jobs.promoteAutomaticSchedulingClaim).toHaveBeenCalledTimes(eligible ? 1 : 0);
        if (!eligible) {
            expect(prisma.$queryRaw).not.toHaveBeenCalled();
            expect(tokens.issueLink).not.toHaveBeenCalled();
            expect(tokens.activatePreparedLink).not.toHaveBeenCalled();
            expect(lifecycle.ensureForClient).not.toHaveBeenCalled();
            expect(logs.save).not.toHaveBeenCalled();
            expect(errorLog).not.toHaveBeenCalled();
            expect(jobs.upsertPending).not.toHaveBeenCalled();
        }
    });

    it.each([
        ["sendNow", "pre_booking", false],
        ["prepareLink", "pre_booking", false],
        ["resetLink", "pre_booking", false],
        ["sendNow", "waiting", true],
        ["prepareLink", "waiting", true],
        ["resetLink", "waiting", true],
    ] as const)("%s refuses effective pre_booking (%s, missing end %s) before any write", async (entry, serviceStatus, missingEnd) => {
        const prisma = createPrisma();
        const tokens = createTokenService();
        const jobs = createJobRepository();
        const logs = createLogRepository();
        const lifecycle = { ensureForClient: jest.fn().mockResolvedValue(null) };
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService, tokens as never,
            createConfigService() as unknown as ConfigService,
            jobs as unknown as IMessageTriggerJobRepository,
            logs as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined, lifecycle as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule({
            client: { ...createSchedule().client, serviceStatus,
                bookingConfirmedAt: serviceStatus === "pre_booking" ? null : new Date("2026-07-01T00:00:00Z"),
                endDate: missingEnd ? null : createSchedule().client.endDate },
        }));
        const result = entry === "sendNow" ? service.sendNow(10, "efl_prepared") : service[entry](10);
        await expect(result).rejects.toMatchObject({
            response: {
                code: "VALIDATION_FAILED",
                errors: expect.arrayContaining([expect.objectContaining({
                    pointer: "/scheduleId", code: "INVALID_VALUE",
                    detail: "예약 전 고객에게는 제공기록지 링크를 보낼 수 없습니다",
                })]),
            },
        });
        if (entry !== "sendNow") {
            expect(prisma.employee_schedule.findUnique).toHaveBeenCalledWith({
                where: { id: 10 },
                include: { primaryEmployee: true,
                    client: { select: { serviceStatus: true, startDate: true, endDate: true, bookingConfirmedAt: true, fetalConfirmation: true } } },
            });
        }
        expect(prisma.message_trigger_rule.upsert).not.toHaveBeenCalled();
        expect(prisma.$executeRaw).not.toHaveBeenCalled();
        expect(prisma.$queryRaw).not.toHaveBeenCalled();
        expect(lifecycle.ensureForClient).not.toHaveBeenCalled();
        for (const mock of Object.values(tokens)) expect(mock).not.toHaveBeenCalled();
        for (const mock of Object.values(jobs)) expect(mock).not.toHaveBeenCalled();
        for (const mock of Object.values(logs)) expect(mock).not.toHaveBeenCalled();
    });

    it("issues a token expiring at end + 8 midnight and schedules SMS for previous-day noon KST", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined,
            undefined,
            createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await service.scheduleForServiceStart(10);

        expect(tokenService.issueLink).toHaveBeenCalledWith({
            branchId: "branch-1",
            scheduleId: 10,
            employeeId: 30,
            expectedPhone: "010-1111-2222",
            expiresAt: new Date("2026-07-19T15:00:00.000Z"),
        });
        const job = jobRepository.promoteAutomaticSchedulingClaim.mock.calls[0]?.[2] as MessageTriggerJobEntity;
        expect(job.ruleId).toBe(SERVICE_RECORD_LINK_RULE_ID);
        expect(job.dedupeKey).toBe(`${SERVICE_RECORD_LINK_RULE_ID}:schedule:10:primary`);
        expect(job.templateKey).toBe(MessageTriggerTemplateKey.SERVICE_RECORD_LINK);
        expect(job.recipientType).toBe(MessageTriggerRecipientType.PRIMARY_EMPLOYEE);
        expect(job.scheduledFor).toEqual(new Date("2026-07-02T12:00:00+09:00"));
        expect(job.payload.messageBody).toContain("https://mobile.test/service-record/efl_token");
        expect(job.payload.messageBody).toContain("휴대폰 번호로 본인확인");
        expect(job.payload.templateVariables).toEqual(expect.objectContaining({
            clientName: "김산모",
            employeeName: "홍제공",
            serviceRecordUrl: "https://mobile.test/service-record/efl_token",
        }));
    });

    it.each([
        ["late registration", {}, true],
        ["end date today", { endDate: new Date("2026-11-02T00:00:00.000Z") }, true],
        ["end date passed", { endDate: new Date("2026-11-01T00:00:00.000Z") }, false],
        ["terminated schedule", { terminatedAt: new Date() }, false],
        ["replaced schedule", { replaced: true }, false],
        ["completed client", { client: { id: 20, name: "김산모", serviceStatus: "completed", fetalConfirmation: null } }, false],
        ["terminated client", { client: { id: 20, name: "김산모", serviceStatus: "terminated", fetalConfirmation: null } }, false],
    ])("gates automatic scheduling for %s", async (_name, overrides, eligible) => {
        jest.setSystemTime(new Date("2026-11-02T06:00:00.000Z"));
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService, tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined, undefined, createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        const schedule = createSchedule({
            startDate: new Date("2026-11-03T00:00:00.000Z"),
            endDate: new Date("2026-11-14T00:00:00.000Z"), ...overrides,
        });
        prisma.employee_schedule.findUnique.mockResolvedValue({
            ...schedule,
            client: "client" in overrides ? overrides.client : { ...schedule.client, endDate: schedule.endDate },
        });
        expect(await service.scheduleForServiceStart(10)).toBe(eligible);
        if (eligible) {
            const job = jobRepository.promoteAutomaticSchedulingClaim.mock.calls[0]?.[2] as MessageTriggerJobEntity;
            expect(job.scheduledFor).toEqual(new Date("2026-11-02T03:00:00.000Z"));
            expect(job.scheduledFor.getTime()).toBeLessThanOrEqual(Date.now());
            // The existing SQL claim's blocker represents the already pending current-link job.
            prisma.$queryRaw.mockResolvedValueOnce([]);
            expect(await service.scheduleForServiceStart(10)).toBe(false);
            expect(jobRepository.promoteAutomaticSchedulingClaim).toHaveBeenCalledTimes(1);
        } else {
            expect(prisma.$queryRaw).not.toHaveBeenCalled();
            expect(tokenService.issueLink).not.toHaveBeenCalled();
            expect(jobRepository.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
        }
    });

    it("refuses automatic scheduling exactly at next-day midnight service end", async () => {
        jest.setSystemTime(new Date("2026-11-14T15:00:00.000Z"));
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService, tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined, undefined, createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule({
            startDate: new Date("2026-11-03T00:00:00.000Z"),
            endDate: new Date("2026-11-14T00:00:00.000Z"),
        }));

        expect(await service.scheduleForServiceStart(10)).toBe(false);
        expect(prisma.$queryRaw).not.toHaveBeenCalled();
        expect(tokenService.issueLink).not.toHaveBeenCalled();
        expect(jobRepository.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
    });

    it("refuses automatic issue after the client's end date but still allows a manual send", async () => {
        jest.setSystemTime(new Date("2026-12-09T03:00:00.000Z"));
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService, tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined, undefined, createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        const startDate = new Date("2026-11-20T00:00:00.000Z");
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule({
            startDate,
            endDate: new Date("2026-12-20T00:00:00.000Z"),
            client: {
                ...createSchedule().client,
                serviceStatus: "active",
                startDate,
                endDate: new Date("2026-12-08T00:00:00.000Z"),
                bookingConfirmedAt: new Date("2026-11-01T00:00:00.000Z"),
            },
        }));

        await expect(service["issueServiceRecordLinkJob"](10, {
            scheduledFor: null, recordMissingPhoneFailure: true, isManualSend: false,
        })).resolves.toMatchObject({ jobEnqueued: false, jobId: null });
        expect(prisma.$queryRaw).not.toHaveBeenCalled();
        expect(tokenService.issueLink).not.toHaveBeenCalled();
        expect(jobRepository.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
        expect(jobRepository.replacePendingJobsUnlessInFlight).not.toHaveBeenCalled();

        await expect(service.sendNow(10)).resolves.toEqual({ jobId: "job-1", scheduledFor: new Date() });
        expect(tokenService.issueLink).toHaveBeenCalledTimes(1);
        expect(jobRepository.replacePendingJobsUnlessInFlight).toHaveBeenCalledTimes(1);
    });

    describe("expiry at the end + 8 midnight boundary", () => {
        // Schedule end date 2026-07-12 (KST) -> normal expiry 2026-07-19T15:00:00.000Z.
        const NORMAL_EXPIRY = new Date("2026-07-19T15:00:00.000Z");
        const buildBoundaryService = () => {
            const prisma = createPrisma();
            const tokenService = createTokenService();
            const jobRepository = createJobRepository();
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService, tokenService as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                createLogRepository() as unknown as IMessageLogRepository,
                createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
                undefined, undefined, createBranchLock(prisma) as never,
                createAutomationActivationService() as never,
            );
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
            return { service, tokenService };
        };

        it("late reissue at exactly the expiry instant gets a fresh 24-hour token, not the dead one", async () => {
            jest.setSystemTime(NORMAL_EXPIRY);
            const { service, tokenService } = buildBoundaryService();

            await service.sendNow(10);

            const issuedExpiry = tokenService.issueLink.mock.calls[0]?.[0].expiresAt as Date;
            expect(issuedExpiry).toEqual(new Date("2026-07-20T15:00:00.000Z"));
        });

        it("late reissue one millisecond before the expiry keeps the normal expiry", async () => {
            jest.setSystemTime(new Date(NORMAL_EXPIRY.getTime() - 1));
            const { service, tokenService } = buildBoundaryService();

            await service.sendNow(10);

            expect(tokenService.issueLink.mock.calls[0]?.[0].expiresAt).toEqual(NORMAL_EXPIRY);
        });

        it("automatic scheduling one millisecond before service ends issues the end + 8 expiry", async () => {
            jest.setSystemTime(new Date("2026-07-12T14:59:59.999Z"));
            const { service, tokenService } = buildBoundaryService();

            expect(await service.scheduleForServiceStart(10)).toBe(true);

            expect(tokenService.issueLink.mock.calls[0]?.[0].expiresAt).toEqual(NORMAL_EXPIRY);
        });
    });

    it("extends the stored token expiry to midnight on extended end + 8", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService, tokenService as never,
            createConfigService() as unknown as ConfigService,
            createJobRepository() as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        await service.extendExpiryForEndDate(10, new Date("2026-11-17T00:00:00.000Z"));
        expect(tokenService.extendExpiryForSchedule).toHaveBeenCalledWith(10, new Date("2026-11-24T15:00:00.000Z"));
    });

    it("keeps expiry extension and revoke available when the pre_booking lifecycle returns null", async () => {
        const prisma = createPrisma();
        const tokens = createTokenService();
        const lifecycle = { ensureForSchedule: jest.fn().mockResolvedValue(null) };
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService, tokens as never,
            createConfigService() as unknown as ConfigService,
            createJobRepository() as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined, lifecycle as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule({
            client: { ...createSchedule().client, serviceStatus: "pre_booking", bookingConfirmedAt: null },
        }));
        await expect(service.extendExpiryForEndDate(10, new Date("2026-11-17"))).resolves.toBeUndefined();
        await expect(service.revoke(10)).resolves.toBeUndefined();
        expect(lifecycle.ensureForSchedule).toHaveBeenCalledWith(10);
        expect(tokens.extendExpiryForSchedule).toHaveBeenCalledWith(10, new Date("2026-11-24T15:00:00.000Z"));
        expect(tokens.revokeForSchedule).toHaveBeenCalledWith(10, FENCE_TRANSACTION);
    });

    describe("pending client termination", () => {
        const branchId = "11111111-1111-4111-8111-111111111111";
        const terminatedAt = "2026-12-10T06:00:00.000Z";
        const closesAt = "2026-12-10T15:00:00.000Z";
        const selection = { employeeId: 30, members: [{ caseId: "case-1", assignmentVersion: 1, preparedLinkToken: "prepared" }] };

        function fixture(fetalConfirmation: "CONFIRMED" | null = null) {
            jest.setSystemTime(new Date("2026-12-10T14:00:00.000Z"));
            const terminated = {
                ...createSchedule(),
                branchId,
                primaryEmployeeId: 30,
                terminatedAt: new Date(terminatedAt),
                client: { ...createSchedule().client, serviceStatus: "terminated", fetalConfirmation },
            };
            const startDate = new Date("2026-12-01");
            const endDate = new Date("2026-12-15");
            const live = {
                ...createSchedule(), branchId, id: 11, clientId: 21, terminatedAt: null,
                startDate, endDate, primaryEmployeeId: 30, secondaryEmployeeId: null, incarnationId: "live-assignment",
                client: { ...createSchedule().client, branchId, id: 21, startDate, endDate,
                    deletedAt: null, serviceStatus: "in_progress", fetalConfirmation: "CONFIRMED" },
            };
            const caseWrite = jest.fn();
            const clientWrite = jest.fn();
            const base = createPrisma();
            const prisma = {
                ...base,
                client: { update: clientWrite, findFirst: jest.fn().mockResolvedValue(terminated.client) },
                client_baby: { findMany: jest.fn().mockResolvedValue([{ id: "baby-1", ordinal: 1, active: true }]) },
                service_record_case: { update: caseWrite,
                    findMany: jest.fn().mockResolvedValue([{ id: "case-1", clientId: live.clientId, babyId: "baby-1",
                        endDate, completedAt: null, status: "IN_PROGRESS" }]) },
                service_record_baby_assignment: {
                    count: jest.fn().mockResolvedValue(1),
                    findMany: jest.fn().mockResolvedValue([{ babyId: "baby-1", employeeId: 30, version: 1,
                        employee: { ...live.primaryEmployee, smsAutomationEnabled: true } }]),
                },
                service_record_token: { findMany: jest.fn().mockImplementation(async ({ where }) =>
                    where.NOT ? [] : [{ id: "token-1", linkTokenHash: selection.members[0]!.preparedLinkToken }]), updateMany: jest.fn() },
                service_record_link_bundle: { findMany: jest.fn().mockResolvedValue([]) },
                message_trigger_job: { ...base.message_trigger_job, findMany: jest.fn().mockResolvedValue([]),
                    create: jest.fn().mockResolvedValue({ id: "group-job" }) },
                service_record_job_member: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
            };
            prisma.$transaction.mockImplementation(async (work) => work(prisma));
            prisma.$queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
                const statement = sql.strings.join("");
                if (statement.includes('FROM "client"')) return [{ id: live.clientId }];
                if (statement.includes('FROM "service_record_case"')) return [{ id: "case-1" }];
                return [];
            });
            prisma.employee_schedule.findUnique.mockResolvedValue(terminated);
            prisma.employee_schedule.findFirst.mockImplementation(async ({ where }) =>
                [terminated, live].find(row => row.branchId === where.branchId
                    && (where.id === undefined || row.id === where.id)
                    && (where.clientId === undefined || row.clientId === where.clientId)
                    && (where.terminatedAt === undefined || where.terminatedAt === row.terminatedAt)) ?? null);
            prisma.employee_schedule.findMany.mockResolvedValue([live]);
            prisma.message_trigger_rule.findUnique.mockResolvedValue(null);
            prisma.admin_audit_event.findFirst.mockImplementation(async ({ where }) => {
                if (where.action !== CLIENT_TERMINATION_REQUESTED_ACTION || where.targetId !== String(terminated.clientId)) return null;
                return {
                    id: "press-1", actorUserId: null, createdAt: new Date(terminatedAt),
                    beforePayload: { snapshot: { client: {
                        startDate: null, endDate: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
                        originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
                    }, schedules: [] }, cases: [] },
                    afterPayload: { terminatedAt, closesAt, stampedScheduleIds: [terminated.id],
                        window: { scheduleId: terminated.id, employeeIds: [30] } },
                };
            });
            const tokens = createTokenService();
            const jobs = createJobRepository();
            const logs = createLogRepository();
            const branchLock = createBranchLock(prisma);
            const lifecycle = { ensureForClient: jest.fn(), resolveCalendarBeforeTransaction: jest.fn() };
            const config = createConfigService();
            const activation = createAutomationActivationService();
            const templates = { getByKeyForBranch: jest.fn().mockResolvedValue({ content: "{{serviceRecordUrl}}" }) };
            const groups = new ServiceRecordLinkGroupService(prisma as never, branchLock as never, tokens as never,
                templates as never, config as never, activation as never, {} as never);
            const groupSend = jest.spyOn(groups, "send");
            const service = new ServiceRecordLinkService(
                prisma as never, tokens as never, config as never, jobs as never, logs as never,
                createOverrideRepository() as never, undefined, lifecycle as never, branchLock as never,
                activation as never, groups,
            );
            return { service, prisma, terminated, live, caseWrite, clientWrite, tokens, jobs, logs, branchLock, lifecycle, groupSend };
        }

        it.each([
            ["prepareLink", null],
            ["sendNow", null],
            ["resetLink", null],
            ["resetLink", "CONFIRMED"],
            ["sendGroupNow", "CONFIRMED"],
        ] as const)("refuses %s (fetal confirmation %s) before any write", async (entry, confirmation) => {
            const { service, prisma, terminated, caseWrite, clientWrite, tokens, jobs, logs, branchLock, lifecycle, groupSend } =
                fixture(confirmation);
            const result = entry === "sendGroupNow"
                ? service.sendGroupNow(terminated.branchId, terminated.id, selection, "staff-1")
                : service[entry](terminated.id);
            await expect(result).rejects.toMatchObject({
                status: 409, response: { code: "REQUEST_CONFLICT", reason: "client_termination_pending" },
            });
            expect(prisma.admin_audit_event.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ action: CLIENT_TERMINATION_REQUESTED_ACTION,
                    branchId: terminated.branchId, targetId: String(terminated.clientId) }),
            }));
            for (const write of [
                caseWrite, clientWrite, prisma.$executeRaw, prisma.$queryRaw, prisma.message_trigger_rule.upsert,
                prisma.message_trigger_job.updateMany, prisma.message_trigger_job.create, prisma.service_record_job_member.createMany,
                prisma.service_record_token.updateMany, lifecycle.ensureForClient, lifecycle.resolveCalendarBeforeTransaction,
                branchLock.runExclusive, groupSend, logs.save, logs.update, ...Object.values(tokens), ...Object.values(jobs),
            ]) expect(write).not.toHaveBeenCalled();
        });

        it("still queues a group send for another client's live schedule when the system rule is absent", async () => {
            const { service, prisma, live, groupSend } = fixture();
            await expect(service.sendGroupNow(live.branchId, live.id, selection, "staff-1"))
                .resolves.toEqual({ jobId: "group-job", scheduledFor: new Date(), created: true });
            expect(groupSend).toHaveBeenCalledWith(live.branchId, live.id, selection, "staff-1");
            expect(prisma.message_trigger_job.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ clientId: live.clientId, employeeScheduleId: live.id, recipientEmployeeId: 30 }),
            }));
            expect(prisma.message_trigger_rule.upsert).toHaveBeenCalledTimes(1);
            expect(prisma.admin_audit_event.findFirst).not.toHaveBeenCalled();
        });
    });

    it.each(["completed", "terminated"])("preserves manual late reissue for a %s client", async (serviceStatus) => {
        jest.setSystemTime(new Date("2026-11-15T00:00:00.000Z"));
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService, tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule({
            endDate: new Date("2026-11-14T00:00:00.000Z"), terminatedAt: new Date(),
            client: { ...createSchedule().client, serviceStatus },
        }));
        expect(await service.sendNow(10)).toMatchObject({ jobId: "job-1", scheduledFor: new Date() });
        expect(tokenService.issueLink).toHaveBeenCalledWith(expect.objectContaining({
            expiresAt: new Date("2026-11-21T15:00:00.000Z"),
        }));
        expect(jobRepository.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
    });

    it("refuses manual reissue before issuing a token for a latched client", async () => {
        const prisma = createPrisma();
        const findFirst = jest.fn().mockResolvedValue({ createdAt: new Date("2026-12-11") });
        Object.assign(prisma, { admin_audit_event: { findFirst } });
        const schedule = createSchedule();
        prisma.employee_schedule.findUnique.mockResolvedValue(schedule);
        const tokens = createTokenService();
        const jobs = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService, tokens as never, createConfigService() as unknown as ConfigService,
            jobs as unknown as IMessageTriggerJobRepository, createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );

        await expect(service.sendNow(10)).rejects.toMatchObject({ response: { code: "REQUEST_CONFLICT" } });

        expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
            branchId: schedule.branchId, targetId: String(schedule.clientId), action: "client.service_record_completion",
        }) }));
        expect(tokens.issueLink).not.toHaveBeenCalled();
        expect(jobs.replacePendingJobsUnlessInFlight).not.toHaveBeenCalled();
    });

    it("preserves the task commit reference on an automatic service-record link job", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined,
            undefined,
            createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
        const taskAutomationReference = createAgentAutomationTaskCommitReference({
            actionId: "70000000-0000-4000-8000-000000000024",
            taskId: "70000000-0000-4000-8000-000000000025",
            taskRevision: 6,
            authorities: [{
                id: "70000000-0000-4000-8000-000000000021",
                recordDigest: "c".repeat(64),
                scopeDigest: "d".repeat(64),
            }],
            coverages: [],
        });

        await service.scheduleForServiceStart(10, { taskAutomationReference });

        const job = jobRepository.promoteAutomaticSchedulingClaim.mock.calls[0]?.[2] as MessageTriggerJobEntity;
        expect(job.payload.taskAutomationReference).toEqual(taskAutomationReference);
    });

    it("sendNow grants a 24-hour late token and atomically replaces pending jobs with an immediate one", async () => {
        jest.setSystemTime(new Date("2026-07-20T00:00:00.000Z"));
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        const before = Date.now();
        const result = await service.sendNow(10);
        const after = Date.now();

        expect(tokenService.reuseActiveLink).toHaveBeenCalledWith(expect.objectContaining({
            branchId: "branch-1",
            scheduleId: 10,
            employeeId: 30,
            expectedPhone: "010-1111-2222",
        }));
        const issuedExpiry = tokenService.issueLink.mock.calls[0]?.[0].expiresAt as Date;
        expect(issuedExpiry.getTime()).toBeGreaterThanOrEqual(before + 24 * 60 * 60 * 1000);
        expect(issuedExpiry.getTime()).toBeLessThanOrEqual(after + 24 * 60 * 60 * 1000);
        const job = jobRepository.replacePendingJobsUnlessInFlight.mock.calls[0]?.[0] as MessageTriggerJobEntity;
        expect(job.scheduledFor.getTime()).toBeGreaterThanOrEqual(before);
        expect(job.scheduledFor.getTime()).toBeLessThanOrEqual(after);
        expect(result.scheduledFor).toBe(job.scheduledFor);
        expect(result.jobId).toBe("job-1");
        expect(job.dedupeKey).toMatch(
            new RegExp(`^${SERVICE_RECORD_LINK_RULE_ID}:schedule:10:primary:manual:[0-9a-f-]{36}$`),
        );
        expect(job.payload.buttonUrl).toBe("https://mobile.test/service-record/efl_token");
    });

    it("sendNow reuses the active URL while creating a unique UUID dedupe key for each message", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        tokenService.reuseActiveLink.mockResolvedValue({ linkToken: "efl_existing" });
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await service.sendNow(10);
        await service.sendNow(10);

        const firstJob = jobRepository.replacePendingJobsUnlessInFlight.mock.calls[0]?.[0] as MessageTriggerJobEntity;
        const secondJob = jobRepository.replacePendingJobsUnlessInFlight.mock.calls[1]?.[0] as MessageTriggerJobEntity;
        expect(firstJob.dedupeKey).not.toBe(secondJob.dedupeKey);
        expect(firstJob.dedupeKey).toMatch(
            new RegExp(`^${SERVICE_RECORD_LINK_RULE_ID}:schedule:10:primary:manual:[0-9a-f-]{36}$`),
        );
        expect(firstJob.dedupeKey).not.toContain("efl_existing");
        expect(secondJob.dedupeKey).not.toContain("efl_existing");
        expect(firstJob.payload.buttonUrl).toBe("https://mobile.test/service-record/efl_existing");
        expect(secondJob.payload.buttonUrl).toBe("https://mobile.test/service-record/efl_existing");
        expect(tokenService.issueLink).not.toHaveBeenCalled();
    });

    it("prepares a link only for the assigned provider phone", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const logRepository = createLogRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            logRepository as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.prepareLink(10, "010-0000-6621")).rejects.toMatchObject({
            response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" },
        });
        expect(tokenService.prepareLink).not.toHaveBeenCalled();
        expect(tokenService.reuseActiveLink).not.toHaveBeenCalled();
        const result = await service.prepareLink(10, "01011112222");

        expect(tokenService.reuseActiveLink).toHaveBeenCalledWith(expect.objectContaining({
            branchId: "branch-1",
            scheduleId: 10,
            employeeId: 30,
            expectedPhone: "010-1111-2222",
        }), { includeLocked: false });
        expect(tokenService.prepareLink).toHaveBeenCalledWith(expect.objectContaining({
            branchId: "branch-1",
            scheduleId: 10,
            employeeId: 30,
            expectedPhone: "010-1111-2222",
        }));
        expect(result).toEqual({
            serviceRecordUrl: "https://mobile.test/service-record/efl_prepared",
            preparedLinkToken: "efl_prepared",
            expiresAt: expect.any(Date),
        });
        expect(prisma.message_trigger_rule.upsert).not.toHaveBeenCalled();
        expect(jobRepository.cancelPendingByRuleAndEmployeeSchedule).not.toHaveBeenCalled();
        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
        expect(logRepository.findRetryableServiceRecordSmsByScheduleId).not.toHaveBeenCalled();
    });

    it("prepareLink returns the current active URL instead of preparing a replacement token", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        tokenService.reuseActiveLink.mockResolvedValue({ linkToken: "efl_existing" });
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            createJobRepository() as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.prepareLink(10)).resolves.toEqual({
            serviceRecordUrl: "https://mobile.test/service-record/efl_existing",
            preparedLinkToken: "efl_existing",
            expiresAt: expect.any(Date),
        });
        expect(tokenService.prepareLink).not.toHaveBeenCalled();
    });

    it("resetLink issues a fresh active URL without enqueueing an SMS", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const logRepository = createLogRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            logRepository as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.resetLink(10)).resolves.toEqual({
            serviceRecordUrl: "https://mobile.test/service-record/efl_token",
            expiresAt: expect.any(Date),
        });

        expect(tokenService.issueLink).toHaveBeenCalledWith(expect.objectContaining({
            branchId: "branch-1",
            scheduleId: 10,
            employeeId: 30,
            expectedPhone: "010-1111-2222",
        }));
        expect(tokenService.reuseActiveLink).not.toHaveBeenCalled();
        expect(tokenService.prepareLink).not.toHaveBeenCalled();
        expect(tokenService.activatePreparedLink).not.toHaveBeenCalled();
        expect(prisma.message_trigger_rule.upsert).not.toHaveBeenCalled();
        expect(jobRepository.cancelPendingUnderScheduleFence).toHaveBeenCalledWith(
            SERVICE_RECORD_LINK_RULE_ID,
            10,
            "Service record link reset without resend",
            undefined,
        );
        expect(jobRepository.cancelPendingByRuleAndEmployeeSchedule).not.toHaveBeenCalled();
        // The fresh link is issued after the fence's transaction has committed.
        expect(jobRepository.cancelPendingUnderScheduleFence.mock.invocationCallOrder[0]).toBeLessThan(
            tokenService.issueLink.mock.invocationCallOrder[0]!,
        );
        expect(logRepository.findRetryableServiceRecordSmsByScheduleId).toHaveBeenCalledWith(10, undefined);
        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
    });

    it("sendNow refuses another receiver and normalizes the assigned verification phone", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.sendNow(10, "efl_prepared", "01000006621")).rejects.toMatchObject({
            response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" },
        });
        expect(tokenService.activatePreparedLink).not.toHaveBeenCalled();
        expect(jobRepository.replacePendingJobsUnlessInFlight).not.toHaveBeenCalled();

        await service.sendNow(10, "efl_prepared", "010-1111-2222");

        expect(tokenService.activatePreparedLink).toHaveBeenCalledWith(expect.objectContaining({
            linkToken: "efl_prepared",
            branchId: "branch-1",
            scheduleId: 10,
            employeeId: 30,
            expectedPhone: "010-1111-2222",
        }));
        expect(tokenService.issueLink).not.toHaveBeenCalled();
        const job = jobRepository.replacePendingJobsUnlessInFlight.mock.calls[0]?.[0] as MessageTriggerJobEntity;
        expect(job.recipientPhone).toBe("01011112222");
        expect(job.payload.recipientPhone).toBe("01011112222");
        expect(job.payload.buttonUrl).toBe("https://mobile.test/service-record/efl_prepared");
        expect(job.payload.messageBody).toContain("https://mobile.test/service-record/efl_prepared");
    });

    it("rejects an expired or mismatched prepared link instead of silently minting another URL", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        tokenService.activatePreparedLink.mockResolvedValue(false);
        const jobRepository = createJobRepository();
        const logRepository = createLogRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            logRepository as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.sendNow(10, "efl_invalid")).rejects.toBeInstanceOf(BadRequestException);
        expect(tokenService.issueLink).not.toHaveBeenCalled();
        expect(jobRepository.cancelPendingByRuleAndEmployeeSchedule).not.toHaveBeenCalled();
        expect(jobRepository.update).not.toHaveBeenCalled();
        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
        expect(logRepository.findRetryableServiceRecordSmsByScheduleId).not.toHaveBeenCalled();
        expect(logRepository.update).not.toHaveBeenCalled();
    });

    it("provisions the fixed system rule before issuing a service-record token", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            createJobRepository() as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
        // The fixed rule does not exist yet, so it is created.
        prisma.message_trigger_rule.findUnique.mockResolvedValue(null);

        await service.sendNow(10);

        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
        expect(prisma.system_template.findUnique).toHaveBeenCalledWith({
            where: { templateKey: "SERVICE_RECORD_LINK" },
            select: { customVariables: true },
        });
        expect(prisma.message_trigger_rule.findUnique).toHaveBeenCalledWith({
            where: { id: SERVICE_RECORD_LINK_RULE_ID, deletedAt: null },
            select: { id: true },
        });
        expect(prisma.message_trigger_rule.upsert).toHaveBeenCalledWith({
            where: { id: SERVICE_RECORD_LINK_RULE_ID },
            create: {
                id: SERVICE_RECORD_LINK_RULE_ID,
                branchId: null,
                name: SERVICE_RECORD_LINK_SMS_TITLE,
                isActive: true,
                eventType: MessageTriggerEventType.SERVICE_START,
                offsetType: MessageTriggerOffsetType.SAME_DAY,
                offsetDays: 0,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
                isDefault: false,
                jobsStale: false,
            },
            update: {},
        });
        expect(prisma.message_trigger_rule.upsert.mock.invocationCallOrder[0]).toBeLessThan(
            tokenService.issueLink.mock.invocationCallOrder[0]!,
        );
    });

    describe("fixed system rule provisioning vs the realtime hint", () => {
        const buildAutomaticService = (prisma: ReturnType<typeof createPrisma>) => new ServiceRecordLinkService(
            prisma as unknown as PrismaService, createTokenService() as never,
            createConfigService() as unknown as ConfigService,
            createJobRepository() as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined, undefined, createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        /** A rule table whose `upsert` goes through the real entity-change handler, as in production. */
        const attachStatefulRuleStore = (prisma: ReturnType<typeof createPrisma>, exists: boolean) => {
            const bus = new EntityChangeEventBus();
            const events: EntityChangedEvent[] = [];
            bus.events$.subscribe((event) => events.push(event));
            const state = { exists };
            prisma.message_trigger_rule.findUnique.mockImplementation(async () => (
                state.exists ? { id: SERVICE_RECORD_LINK_RULE_ID, branchId: null, isActive: true } : null
            ));
            prisma.message_trigger_rule.upsert.mockImplementation((args: unknown) => handleEntityModelOperation({
                model: "message_trigger_rule",
                operation: "upsert",
                args,
                query: async () => {
                    state.exists = true;
                    return { id: SERVICE_RECORD_LINK_RULE_ID, branchId: null };
                },
            }, bus));
            return { events, state };
        };
        const completedClientSchedule = () => createSchedule({
            startDate: new Date("2026-11-03T00:00:00.000Z"),
            endDate: new Date("2026-11-14T00:00:00.000Z"),
            client: { id: 20, name: "김산모", serviceStatus: "completed", fetalConfirmation: null },
        });

        beforeEach(() => {
            jest.setSystemTime(new Date("2026-11-02T06:00:00.000Z"));
        });

        it("rule already exists: no write at all, so no realtime emission", async () => {
            const prisma = createPrisma();
            const { events } = attachStatefulRuleStore(prisma, true);
            const service = buildAutomaticService(prisma);
            prisma.employee_schedule.findUnique.mockResolvedValue(completedClientSchedule());

            expect(await service.scheduleForServiceStart(10)).toBe(false);
            jest.advanceTimersByTime(1000);

            expect(prisma.message_trigger_rule.upsert).not.toHaveBeenCalled();
            expect(events).toEqual([]);
        });

        it("rule absent: created exactly once, and the creation is the only `message` broadcast", async () => {
            const prisma = createPrisma();
            const { events } = attachStatefulRuleStore(prisma, false);
            const service = buildAutomaticService(prisma);
            prisma.employee_schedule.findUnique.mockResolvedValue(completedClientSchedule());

            await service.scheduleForServiceStart(10);
            await service.scheduleForServiceStart(10);
            jest.advanceTimersByTime(1000);

            expect(prisma.message_trigger_rule.upsert).toHaveBeenCalledTimes(1);
            expect(events).toEqual([{ branchId: null, entities: ["message"] }]);
        });

        it("repeated reconciliation over refused candidates emits no `message` after the first creation", async () => {
            const prisma = createPrisma();
            const { events } = attachStatefulRuleStore(prisma, false);
            const linkService = buildAutomaticService(prisma);
            prisma.employee_schedule.findUnique.mockResolvedValue(completedClientSchedule());
            const reconcilerPrisma = {
                branch: { findMany: jest.fn().mockResolvedValue([{ id: "branch-1" }]) },
                message_trigger_job: {
                    // One page of 100 candidates, then the end of the list.
                    findMany: jest.fn().mockImplementation(async (args: { cursor?: unknown }) => (
                        args.cursor
                            ? []
                            : Array.from({ length: 100 }, (_, i) => ({
                                id: `marker-${i}`,
                                employeeSchedule: { id: 10, primaryEmployee: { phone: "010-1111-2222" } },
                            }))
                    )),
                },
            };
            const reconciler = new ServiceRecordLinkReconciliationService(
                reconcilerPrisma as unknown as PrismaService,
                linkService,
                createSchedulerLeaseMock(),
            );

            await expect(reconciler.reconcileMissingJobs(new Date())).resolves.toBe(0);
            jest.advanceTimersByTime(1000);
            expect(events).toEqual([{ branchId: null, entities: ["message"] }]);
            events.length = 0;

            for (let cycle = 0; cycle < 2; cycle += 1) {
                await expect(reconciler.reconcileMissingJobs(new Date())).resolves.toBe(0);
                jest.advanceTimersByTime(1000);
            }

            expect(prisma.message_trigger_rule.upsert).toHaveBeenCalledTimes(1);
            expect(events).toEqual([]);
        });
    });

    it("refuses to activate the fixed rule when a required template variable has no automatic source", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        prisma.system_template.findUnique.mockResolvedValue({
            customVariables: [
                { key: "reservationCode", label: "예약번호", required: true },
            ],
        });
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.sendNow(10)).rejects.toMatchObject({
            response: {
                unsupportedVariables: ["reservationCode"],
            },
        });

        expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
        expect(prisma.message_trigger_rule.upsert).not.toHaveBeenCalled();
        expect(tokenService.reuseActiveLink).not.toHaveBeenCalled();
        expect(tokenService.issueLink).not.toHaveBeenCalled();
        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
    });

    it("claims the durable automatic retry marker before issuing a token", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            createJobRepository() as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined,
            undefined,
            createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.scheduleForServiceStart(10)).resolves.toBe(true);

        expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
        expect(prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
            tokenService.issueLink.mock.invocationCallOrder[0]!,
        );
        const sql = prisma.$queryRaw.mock.calls[0]?.[0] as { strings: readonly string[] };
        expect(sql.strings.join("?")).toContain('ON CONFLICT ("dedupe_key") DO UPDATE');
        expect(sql.strings.join("?")).toContain("WHERE NOT EXISTS");
        expect(sql.strings.join("?")).toContain("RETURNING id, updated_at::text AS claim_version");
        expect(sql.strings.join("?")).toContain("blocker.\"status\" IN ('pending', 'processing', 'dispatching', 'sent', 'needs_setup')");
        expect(sql.strings.join("?")).toContain('"canceled_by_user" = false');
    });

    it.each([MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON, SERVICE_RECORD_LINK_ENDED_REASON])(
        "honors the base record-link claim and blocker allow-lists for %s while keeping new schedules eligible", async (reason) => {
            const prisma = createPrisma();
            const tokens = createTokenService();
            const jobs = createJobRepository();
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService, tokens as never, createConfigService() as unknown as ConfigService, jobs as never,
                createLogRepository() as never, createOverrideRepository() as never, undefined, undefined,
                createBranchLock(prisma) as never, createAutomationActivationService() as never,
            );
            prisma.employee_schedule.findUnique.mockImplementation(async ({ where }) => createSchedule({ id: where.id }));
            prisma.$queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
                const boundValues = (params: string) => [...params.matchAll(/\$(\d+)/g)].map((param) => sql.values[Number(param[1]) - 1]);
                const blocker = /blocker\."cancel_reason" NOT IN \(([^)]+)\)/.exec(sql.text);
                const reclaim = /"message_trigger_job"\."cancel_reason" IN \(([^)]+)\)/.exec(sql.text);
                expect(blocker).not.toBeNull();
                expect(reclaim).not.toBeNull();
                const expected = reason === SERVICE_RECORD_LINK_ENDED_REASON;
                expect(boundValues(blocker![1]!)).toEqual(expect.arrayContaining([SERVICE_RECORD_LINK_ENDED_REASON]));
                expect(boundValues(reclaim![1]!)).toEqual(expect.arrayContaining([SERVICE_RECORD_LINK_ENDED_REASON]));
                expect(boundValues(blocker![1]!).includes(reason)).toBe(expected);
                expect(boundValues(reclaim![1]!).includes(reason)).toBe(expected);
                const sameSchedule = sql.values.includes("system:service_record_link:schedule:10:primary");
                if (sameSchedule && (!boundValues(blocker![1]!).includes(reason) || !boundValues(reclaim![1]!).includes(reason))) return [];
                return [{ id: "claim-1", claim_version: "2026-07-09 00:00:00.123456+00" }];
            });
            const reclaimable = reason === SERVICE_RECORD_LINK_ENDED_REASON;
            await expect(service.scheduleForServiceStart(10)).resolves.toBe(reclaimable);
            expect(jobs.promoteAutomaticSchedulingClaim).toHaveBeenCalledTimes(reclaimable ? 1 : 0);
            expect(tokens.issueLink).toHaveBeenCalledTimes(reclaimable ? 1 : 0);
            jobs.promoteAutomaticSchedulingClaim.mockClear();

            await expect(service.scheduleForServiceStart(11)).resolves.toBe(true);
            expect(jobs.promoteAutomaticSchedulingClaim).toHaveBeenCalledTimes(1);
            expect(jobs.promoteAutomaticSchedulingClaim.mock.calls[0]?.[2]).toMatchObject({ employeeScheduleId: 11, status: "pending" });
        },
    );

    it("promotes the owned automatic marker instead of generic failed-row upsert", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined,
            undefined,
            createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.scheduleForServiceStart(10)).resolves.toBe(true);

        expect(jobRepository.promoteAutomaticSchedulingClaim).toHaveBeenCalledWith(
            "claim-1",
            "2026-07-09 00:00:00.123456+00",
            expect.objectContaining({
                status: "pending",
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                employeeScheduleId: 10,
            }),
            expect.any(Object),
            // The promotion re-checks, under the fence, the link it is about to enqueue.
            { requireActiveLinkToken: "efl_token" },
        );
        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
    });

    it("fails closed when the automatic marker is lost before promotion", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        jobRepository.promoteAutomaticSchedulingClaim.mockResolvedValue(null);
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined,
            undefined,
            createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.scheduleForServiceStart(10)).resolves.toBe(false);

        expect(tokenService.issueLink).toHaveBeenCalled();
        expect(jobRepository.promoteAutomaticSchedulingClaim).toHaveBeenCalledTimes(1);
        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
        expect(prisma.message_trigger_job.updateMany).not.toHaveBeenCalled();
    });

    it("does not issue another token when another instance owns the automatic claim", async () => {
        const prisma = createPrisma();
        prisma.$queryRaw.mockResolvedValue([]);
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined,
            undefined,
            createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.scheduleForServiceStart(10)).resolves.toBe(false);

        expect(tokenService.reuseActiveLink).not.toHaveBeenCalled();
        expect(tokenService.issueLink).not.toHaveBeenCalled();
        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
        expect(prisma.message_trigger_job.updateMany).not.toHaveBeenCalled();
    });

    it("backs off the retry marker when automatic token issuance fails", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        tokenService.issueLink.mockRejectedValue(new Error("token unavailable"));
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined,
            undefined,
            createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
        await expect(service.scheduleForServiceStart(10)).rejects.toThrow("token unavailable");

        expect(jobRepository.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
        expect(prisma.message_trigger_job.updateMany).not.toHaveBeenCalled();
        const releaseSql = prisma.$executeRaw.mock.calls
            .map((call: unknown[]) => call[0] as { strings?: readonly string[] })
            .find((sql) => sql.strings?.join("?").includes("next_attempt_at"));
        expect(releaseSql).toBeDefined();
        expect(releaseSql?.strings?.join("?")).toContain('UPDATE "message_trigger_job"');
        expect(releaseSql?.strings?.join("?")).toContain("next_attempt_at");
        expect(releaseSql?.strings?.join("?")).toContain("interval '1 millisecond'");
        expect(releaseSql?.strings?.join("?")).toContain("updated_at = ?::timestamptz");
        expect(releaseSql?.strings?.join("?")).toContain("canceled_by_user = false");
    });

    describe("cancel fence: a job the dispatcher already moved to dispatching", () => {
        const IN_FLIGHT = { canceledJobIds: [], inFlightJobIds: ["dispatching-job"] };
        const build = (jobRepository: ReturnType<typeof createJobRepository>, withBranchLock = false) => {
            const prisma = createPrisma();
            const tokenService = createTokenService();
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                tokenService as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                createLogRepository() as unknown as IMessageLogRepository,
                createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
                ...(withBranchLock
                    ? [undefined, undefined, createBranchLock(prisma) as never, createAutomationActivationService() as never] as const
                    : []),
            );
            return { service, prisma, tokenService };
        };

        it("revoke still revokes the token (inside the fence, on its transaction), keeps the dispatching job and does not throw", async () => {
            const jobRepository = createJobRepository();
            jobRepository.cancelPendingUnderScheduleFence.mockImplementation(async (
                _ruleId: string,
                _scheduleId: number,
                _reason: string,
                afterCancel?: (transaction: unknown) => Promise<void>,
            ) => {
                if (afterCancel) await afterCancel(FENCE_TRANSACTION);
                return IN_FLIGHT;
            });
            const { service, tokenService } = build(jobRepository);

            await expect(service.revoke(10)).resolves.toBeUndefined();

            // The token is revoked with the fence's own transaction, never through
            // a method that opens another one while the fence is held.
            expect(tokenService.revokeForSchedule).toHaveBeenCalledWith(10, FENCE_TRANSACTION);
            expect(jobRepository.update).not.toHaveBeenCalled();
        });

        it("resetLink still issues the fresh link, keeps the dispatching job and does not throw", async () => {
            const jobRepository = createJobRepository();
            jobRepository.cancelPendingUnderScheduleFence.mockResolvedValue(IN_FLIGHT);
            const { service, tokenService } = build(jobRepository);

            await expect(service.resetLink(10)).resolves.toEqual({
                serviceRecordUrl: "https://mobile.test/service-record/efl_token",
                expiresAt: expect.any(Date),
            });

            expect(tokenService.issueLink).toHaveBeenCalledTimes(1);
            expect(jobRepository.update).not.toHaveBeenCalled();
        });

        it("the automatic path never cancels or supersedes anything before its fenced promotion", async () => {
            const jobRepository = createJobRepository();
            const logRepository = createLogRepository();
            const prisma = createPrisma();
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                createTokenService() as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                logRepository as unknown as IMessageLogRepository,
                createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
                undefined,
                undefined,
                createBranchLock(prisma) as never,
                createAutomationActivationService() as never,
            );

            await expect(service.scheduleForServiceStart(10)).resolves.toBe(true);

            // A pending/processing job seen here appeared after the claim, so it is
            // a newer (manual) send: cancelling it would lose it (F2).
            expect(jobRepository.cancelPendingByRuleAndEmployeeSchedule).not.toHaveBeenCalled();
            expect(logRepository.findRetryableServiceRecordSmsByScheduleId).not.toHaveBeenCalled();
            expect(logRepository.update).not.toHaveBeenCalled();
            expect(jobRepository.promoteAutomaticSchedulingClaim).toHaveBeenCalledTimes(1);
        });

        it("the automatic path promotes nothing and releases its claim when the fenced promotion refuses behind a newer send", async () => {
            const jobRepository = createJobRepository();
            jobRepository.promoteAutomaticSchedulingClaim.mockResolvedValue(null);
            const { service, prisma } = build(jobRepository, true);

            await expect(service.scheduleForServiceStart(10)).resolves.toBe(false);

            expect(jobRepository.cancelPendingByRuleAndEmployeeSchedule).not.toHaveBeenCalled();
            expect(jobRepository.upsertPending).not.toHaveBeenCalled();
            expect(jobRepository.update).not.toHaveBeenCalled();
            const releaseSql = prisma.$executeRaw.mock.calls
                .map((call: unknown[]) => call[0] as { strings?: readonly string[] })
                .find((sql) => sql.strings?.join("?").includes("next_attempt_at"));
            expect(releaseSql).toBeDefined();
        });

        it("a manual send whose replacement hit the lock timeout answers the same 409 as an in-flight job", async () => {
            const jobRepository = createJobRepository();
            jobRepository.replacePendingJobsUnlessInFlight.mockResolvedValue({ kind: "lock_timeout" });
            const logRepository = createLogRepository();
            const prisma = createPrisma();
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                createTokenService() as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                logRepository as unknown as IMessageLogRepository,
                createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            );

            await expect(service.sendNow(10)).rejects.toBeInstanceOf(ConflictException);
            await expect(service.sendNow(10)).rejects.toMatchObject({
                response: expect.objectContaining({ code: "REQUEST_CONFLICT" }),
            });
            expect(logRepository.findRetryableServiceRecordSmsByScheduleId).not.toHaveBeenCalled();
        });

        it("a manual send whose link was revoked while it was prepared answers the same 409 and asks for the link check", async () => {
            const jobRepository = createJobRepository();
            jobRepository.replacePendingJobsUnlessInFlight.mockResolvedValue({ kind: "link_revoked" });
            const logRepository = createLogRepository();
            const prisma = createPrisma();
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                createTokenService() as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                logRepository as unknown as IMessageLogRepository,
                createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            );

            await expect(service.sendNow(10)).rejects.toMatchObject({
                response: expect.objectContaining({ code: "REQUEST_CONFLICT" }),
            });
            expect(jobRepository.replacePendingJobsUnlessInFlight).toHaveBeenCalledWith(
                expect.anything(),
                expect.any(String),
                { requireActiveLinkToken: "efl_token" },
                expect.any(Function),
            );
            expect(logRepository.findRetryableServiceRecordSmsByScheduleId).not.toHaveBeenCalled();
        });

        it("an automatic run whose promotion refused (revoked link) reports no job enqueued", async () => {
            const jobRepository = createJobRepository();
            jobRepository.promoteAutomaticSchedulingClaim.mockResolvedValue(null);
            const prisma = createPrisma();
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                createTokenService() as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                createLogRepository() as unknown as IMessageLogRepository,
                createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
                undefined,
                undefined,
                createBranchLock(prisma) as never,
                createAutomationActivationService() as never,
            );

            await expect(service.scheduleForServiceStart(10)).resolves.toBe(false);
            expect(jobRepository.promoteAutomaticSchedulingClaim).toHaveBeenCalledWith(
                "claim-1",
                expect.any(String),
                expect.anything(),
                expect.anything(),
                { requireActiveLinkToken: "efl_token" },
            );
        });
    });

    it("supersedes retryable stale SMS logs once the replacement job is enqueued", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const logRepository = createLogRepository();
        const staleLog = MessageLogEntity.reconstitute(
            77,
            "branch-1",
            "aligo_sms",
            SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY,
            "job-1",
            "01011112222",
            20,
            "old link",
            {},
            "failed",
            null,
            "temporary failure",
            1,
            new Date("2026-07-03T06:00:00.000Z"),
            new Date("2026-07-03T06:05:00.000Z"),
            new Date("2026-07-03T06:00:00.000Z"),
            new Date("2026-07-03T06:00:00.000Z"),
        );
        logRepository.findRetryableServiceRecordSmsByScheduleId.mockResolvedValue([staleLog]);
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            logRepository as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await service.sendNow(10);

        expect(logRepository.findRetryableServiceRecordSmsByScheduleId).toHaveBeenCalledWith(10, REPLACEMENT_TRANSACTION);
        expect(staleLog.nextRetryAt).toBeNull();
        expect(staleLog.errorMessage).toBe("Service record link rescheduled");
        expect(logRepository.update).toHaveBeenCalledWith(staleLog, REPLACEMENT_TRANSACTION);
        // Superseding happens inside the replacement's transaction, after the job
        // is inserted, so a refused (in-flight) manual send leaves retryable logs
        // untouched and a failed supersession rolls the replacement back.
        expect(logRepository.update.mock.invocationCallOrder[0]).toBeGreaterThan(
            jobRepository.replacePendingJobsUnlessInFlight.mock.invocationCallOrder[0]!,
        );
    });

    describe("manual send: retry-log supersession shares the replacement transaction (F3)", () => {
        const buildSend = (jobRepository: ReturnType<typeof createJobRepository>, logRepository: ReturnType<typeof createLogRepository>) => {
            const prisma = createPrisma();
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
            return new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                createTokenService() as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                logRepository as unknown as IMessageLogRepository,
                createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            );
        };
        const staleLog = () => ({ markRetrySuperseded: jest.fn() });

        it("looks up and supersedes the logs through the transaction the replacement runs in", async () => {
            const jobRepository = createJobRepository();
            const logRepository = createLogRepository();
            const log = staleLog();
            logRepository.findRetryableServiceRecordSmsByScheduleId.mockResolvedValue([log]);

            await buildSend(jobRepository, logRepository).sendNow(10);

            expect(logRepository.findRetryableServiceRecordSmsByScheduleId).toHaveBeenCalledWith(10, REPLACEMENT_TRANSACTION);
            expect(log.markRetrySuperseded).toHaveBeenCalledWith("Service record link rescheduled");
            expect(logRepository.update).toHaveBeenCalledWith(log, REPLACEMENT_TRANSACTION);
        });

        it("a supersession failure fails the whole send inside the replacement, never after it", async () => {
            const jobRepository = createJobRepository();
            const logRepository = createLogRepository();
            logRepository.findRetryableServiceRecordSmsByScheduleId.mockResolvedValue([staleLog()]);
            logRepository.update.mockRejectedValue(new Error("log update failed"));
            // A repository that really runs the hook inside its transaction: the
            // hook's failure rolls the replacement back, so no job is committed.
            let committed = false;
            jobRepository.replacePendingJobsUnlessInFlight.mockImplementation(async (
                job: MessageTriggerJobEntity,
                _reason: string,
                _options?: unknown,
                afterReplace?: (transaction: unknown) => Promise<void>,
            ) => {
                await afterReplace?.(REPLACEMENT_TRANSACTION);
                committed = true;
                return { kind: "replaced", job, canceledJobIds: [] };
            });

            await expect(buildSend(jobRepository, logRepository).sendNow(10)).rejects.toThrow("log update failed");

            expect(committed).toBe(false);
            expect(jobRepository.replacePendingJobsUnlessInFlight).toHaveBeenCalledTimes(1);
            expect(logRepository.update).toHaveBeenCalledTimes(1);
        });

        it("makes no log write of its own after the replacement returns", async () => {
            const jobRepository = createJobRepository();
            const logRepository = createLogRepository();
            logRepository.findRetryableServiceRecordSmsByScheduleId.mockResolvedValue([staleLog()]);
            // Replacement that does not run the hook (e.g. nothing to supersede is
            // the repository's concern); the service must not repeat the work outside.
            jobRepository.replacePendingJobsUnlessInFlight.mockImplementation(async (job: MessageTriggerJobEntity) => {
                Object.defineProperty(job, "id", { value: "job-1" });
                return { kind: "replaced", job, canceledJobIds: [] };
            });

            await expect(buildSend(jobRepository, logRepository).sendNow(10)).resolves.toMatchObject({ jobId: "job-1" });

            expect(logRepository.findRetryableServiceRecordSmsByScheduleId).not.toHaveBeenCalled();
            expect(logRepository.update).not.toHaveBeenCalled();
        });
    });

    describe("manual send in-flight fence", () => {
        const buildService = (jobRepository: ReturnType<typeof createJobRepository>, logRepository = createLogRepository()) => {
            const prisma = createPrisma();
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                createTokenService() as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                logRepository as unknown as IMessageLogRepository,
                createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            );
            return { service, prisma };
        };

        it("refuses with a 409 and enqueues nothing when the dispatcher already claimed a job", async () => {
            const jobRepository = createJobRepository();
            jobRepository.replacePendingJobsUnlessInFlight.mockResolvedValue({
                kind: "in_flight",
                inFlightJobIds: ["automatic-job"],
            });
            const logRepository = createLogRepository();
            const { service } = buildService(jobRepository, logRepository);

            await expect(service.sendNow(10)).rejects.toBeInstanceOf(ConflictException);
            await expect(service.sendNow(10)).rejects.toMatchObject({
                response: expect.objectContaining({ code: "REQUEST_CONFLICT" }),
            });
            expect(jobRepository.upsertPending).not.toHaveBeenCalled();
            // No unconditional pre-cancel outside the atomic repository call.
            expect(jobRepository.cancelPendingByRuleAndEmployeeSchedule).not.toHaveBeenCalled();
            expect(jobRepository.update).not.toHaveBeenCalled();
            // A refused send must not supersede retryable logs either.
            expect(logRepository.findRetryableServiceRecordSmsByScheduleId).not.toHaveBeenCalled();
        });

        /**
         * Real service + real repository over a database boundary that evaluates
         * the repository's real SQL: bound values and operators decide which rows
         * a statement sees, so a selector that picks the wrong schedule or rule
         * changes the outcome (a fixed fixture would hide that).
         */
        type FakeJob = { id: string; status: string; ruleId: string; scheduleId: number };
        const OTHER_RULE_ID = "system:another_rule";
        const buildWithRealRepository = (initialRows: FakeJob[]) => {
            const rows = new Map(initialRows.map((row) => [row.id, { ...row }]));
            const statements: string[] = [];
            const lockedRules: string[] = [];
            const prisma = createPrisma();
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());
            const rawJobRow = (row: FakeJob) => ({
                id: row.id, branch_id: "branch-1", rule_id: row.ruleId, status: row.status,
                scheduled_for: new Date(), attempts: 0, next_attempt_at: null, sent_at: null,
                canceled_at: null, cancel_reason: null, client_id: 20, employee_schedule_id: row.scheduleId,
                recipient_type: MessageTriggerRecipientType.PRIMARY_EMPLOYEE, recipient_phone: "01011112222",
                template_key: MessageTriggerTemplateKey.SERVICE_RECORD_LINK, dedupe_key: `manual-${row.id}`,
                payload: {}, created_at: new Date(), updated_at: new Date(), claim_token: null,
            });
            const render = (query: { text: string; values: unknown[] }) => {
                const text = query.text.replace(/\s+/g, " ");
                statements.push(text);
                return { text, values: query.values };
            };
            const comparisons = (text: string, values: unknown[]) => (
                [...text.matchAll(/\b(rule_id|employee_schedule_id|id)\s*(=|<>)\s*\$(\d+)/g)]
                    .map((match) => ({ column: match[1]!, equal: match[2] === "=", value: values[Number(match[3]) - 1] }))
            );
            const transaction = {
                $executeRaw: jest.fn().mockImplementation(async (query) => { render(query); return 1; }),
                $queryRaw: jest.fn().mockImplementation(async (query) => {
                    const { text, values } = render(query);
                    if (text.includes('FROM "message_trigger_rule"') && text.includes("FOR UPDATE")) {
                        const ruleId = comparisons(text, values).find((entry) => entry.column === "id" && entry.equal)?.value as string;
                        lockedRules.push(ruleId);
                        return ruleId === SERVICE_RECORD_LINK_RULE_ID ? [{ id: ruleId }] : [];
                    }
                    if (text.includes("FOR UPDATE")) {
                        const predicates = comparisons(text, values);
                        const statuses = /status IN \(([^)]*)\)/.exec(text)![1]!.split(",").map((status) => status.trim().replace(/'/g, ""));
                        return [...rows.values()]
                            .filter((row) => statuses.includes(row.status) && predicates.every((predicate) => (
                                ((predicate.column === "rule_id" ? row.ruleId : row.scheduleId) === predicate.value) === predicate.equal
                            )))
                            .map(({ id, status }) => ({ id, status }));
                    }
                    if (text.includes("SET status = 'canceled'")) {
                        const canceled: Array<{ id: string }> = [];
                        for (const value of values) {
                            const row = typeof value === "string" ? rows.get(value) : undefined;
                            if (row && row.status === "pending") {
                                row.status = "canceled";
                                canceled.push({ id: row.id });
                            }
                        }
                        return canceled;
                    }
                    const inserted: FakeJob = { id: "new-manual", status: "pending", ruleId: values[1] as string, scheduleId: values[4] as number };
                    rows.set(inserted.id, inserted);
                    return [rawJobRow(inserted)];
                }),
            };
            const databaseBoundary = {
                $transaction: jest.fn().mockImplementation(async (work: (tx: unknown) => unknown) => work(transaction)),
                message_trigger_job: { update: jest.fn(), updateMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
            };
            const repository = new SbMessageTriggerJobRepository(databaseBoundary as unknown as PrismaService);
            const logRepository = createLogRepository();
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                createTokenService() as never,
                createConfigService() as unknown as ConfigService,
                repository,
                logRepository as unknown as IMessageLogRepository,
                createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            );
            return { service, statements, lockedRules, rows, databaseBoundary, logRepository };
        };
        const ownJob = (id: string, status: string): FakeJob => ({ id, status, ruleId: SERVICE_RECORD_LINK_RULE_ID, scheduleId: 10 });

        it("real repository: a job the scheduler advanced to dispatching blocks the manual send before any write", async () => {
            const { service, statements, lockedRules, rows, databaseBoundary, logRepository } = buildWithRealRepository([
                ownJob("automatic-in-flight", "dispatching"),
            ]);

            await expect(service.sendNow(10)).rejects.toBeInstanceOf(ConflictException);

            // lock_timeout, advisory lock, rule lock, job lock + read only: no cancel, no insert, no unconditional by-id update
            expect(statements).toHaveLength(4);
            expect(statements[0]).toContain("SET LOCAL lock_timeout");
            expect(statements[1]).toContain("pg_advisory_xact_lock");
            expect(statements[2]).toContain('FROM "message_trigger_rule"');
            expect(statements[3]).toContain('FROM "message_trigger_job"');
            expect(lockedRules).toEqual([SERVICE_RECORD_LINK_RULE_ID]);
            expect([...rows.keys()]).toEqual(["automatic-in-flight"]);
            expect(rows.get("automatic-in-flight")!.status).toBe("dispatching");
            expect(databaseBoundary.message_trigger_job.update).not.toHaveBeenCalled();
            expect(databaseBoundary.message_trigger_job.updateMany).not.toHaveBeenCalled();
            expect(logRepository.findRetryableServiceRecordSmsByScheduleId).not.toHaveBeenCalled();
        });

        it("real repository: only pending jobs -> cancelled and exactly one new job inserted", async () => {
            const { service, statements, rows } = buildWithRealRepository([ownJob("old-pending", "pending")]);

            const result = await service.sendNow(10);

            expect(result.jobId).toBe("new-manual");
            expect(statements.filter((text) => text.includes("INSERT INTO"))).toHaveLength(1);
            expect(statements.filter((text) => text.includes("SET status = 'canceled'"))).toHaveLength(1);
            expect(statements.findIndex((text) => text.includes("SET status = 'canceled'")))
                .toBeLessThan(statements.findIndex((text) => text.includes("INSERT INTO")));
            expect(rows.get("old-pending")!.status).toBe("canceled");
            expect([...rows.values()].filter((row) => row.status === "pending").map((row) => row.id)).toEqual(["new-manual"]);
        });

        it("real repository: another schedule's in-flight job and another rule's pending job neither block nor get cancelled", async () => {
            const { service, rows } = buildWithRealRepository([
                { id: "other-schedule-in-flight", status: "dispatching", ruleId: SERVICE_RECORD_LINK_RULE_ID, scheduleId: 11 },
                { id: "other-rule-pending", status: "pending", ruleId: OTHER_RULE_ID, scheduleId: 10 },
                ownJob("own-pending", "pending"),
            ]);

            const result = await service.sendNow(10);

            expect(result.jobId).toBe("new-manual");
            expect(rows.get("own-pending")!.status).toBe("canceled");
            expect(rows.get("other-schedule-in-flight")!.status).toBe("dispatching");
            expect(rows.get("other-rule-pending")!.status).toBe("pending");
        });

        it("real repository: this schedule's in-flight job still blocks when unrelated pending jobs exist", async () => {
            const { service, rows } = buildWithRealRepository([
                ownJob("own-in-flight", "processing"),
                { id: "other-schedule-pending", status: "pending", ruleId: SERVICE_RECORD_LINK_RULE_ID, scheduleId: 11 },
            ]);

            await expect(service.sendNow(10)).rejects.toBeInstanceOf(ConflictException);

            expect(rows.get("other-schedule-pending")!.status).toBe("pending");
            expect(rows.size).toBe(2);
        });

        it("hands the repository the whole replacement so cancel and enqueue are one atomic step", async () => {
            const jobRepository = createJobRepository();
            const { service } = buildService(jobRepository);

            const result = await service.sendNow(10);

            expect(result.jobId).toBe("job-1");
            expect(jobRepository.replacePendingJobsUnlessInFlight).toHaveBeenCalledTimes(1);
            const [job, reason] = jobRepository.replacePendingJobsUnlessInFlight.mock.calls[0] as [MessageTriggerJobEntity, string];
            expect(job.employeeScheduleId).toBe(10);
            expect(job.ruleId).toBe(SERVICE_RECORD_LINK_RULE_ID);
            expect(job.status).toBe("pending");
            expect(reason).toBe(SERVICE_RECORD_LINK_RESCHEDULED_REASON);
            expect(jobRepository.update).not.toHaveBeenCalled();
            expect(jobRepository.upsertPending).not.toHaveBeenCalled();
        });
    });

    it("records a failed history row when provider phone is missing", async () => {
        const prisma = createPrisma();
        const logRepository = createLogRepository();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            createTokenService() as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            logRepository as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined,
            undefined,
            createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule({
            primaryEmployee: {
                id: 30,
                name: "홍제공",
                phone: "",
                birthday: "900101",
            },
        }));

        await service.scheduleForServiceStart(10);

        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
        const savedLog = logRepository.save.mock.calls[0]?.[0] as MessageLogEntity;
        expect(savedLog.templateKey).toBe(SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY);
        expect(savedLog.status).toBe("failed");
        expect(savedLog.nextRetryAt).toBeNull();
        expect(savedLog.errorMessage).toBe("제공인력 전화번호 누락");
    });

    it("sendNow throws and does not write a permanent failure log when provider phone is missing", async () => {
        const prisma = createPrisma();
        const logRepository = createLogRepository();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            createTokenService() as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            logRepository as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule({
            primaryEmployee: {
                id: 30,
                name: "홍제공",
                phone: "",
                birthday: "900101",
            },
        }));

        await expect(service.sendNow(10)).rejects.toBeInstanceOf(BadRequestException);

        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
        expect(logRepository.save).not.toHaveBeenCalled();
    });

    it("requires a registered authentication phone even when the request supplies a number", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService, tokenService as never, createConfigService() as unknown as ConfigService,
            createJobRepository() as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule({ primaryEmployee: { id: 30, name: "홍제공", phone: "", birthday: "900101" } }));
        await expect(service.prepareLink(10, "01000006621")).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.prepareLink(10, "01000006621")).rejects.toMatchObject({ response: { code: "INVALID_PROVIDER_PHONE" } });
        await expect(service.sendNow(10, undefined, "01000006621")).rejects.toBeInstanceOf(BadRequestException);
        expect(tokenService.prepareLink).not.toHaveBeenCalled();
        expect(tokenService.issueLink).not.toHaveBeenCalled();
    });

    it("rejects an invalid manual recipient phone instead of falling back to the stored phone", async () => {
        const prisma = createPrisma();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            createTokenService() as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.sendNow(10, undefined, "010-12")).rejects.toBeInstanceOf(
            BadRequestException,
        );

        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
    });

    it("rejects resend for a replaced provider assignment", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule({ replaced: true }));

        await expect(service.sendNow(10)).rejects.toBeInstanceOf(NotFoundException);
        await expect(service.prepareLink(10)).rejects.toBeInstanceOf(NotFoundException);
        await expect(service.prepareLink(10)).rejects.toMatchObject({ response: { code: "RESOURCE_NOT_FOUND" } });
        expect(tokenService.reuseActiveLink).not.toHaveBeenCalled();
        expect(tokenService.issueLink).not.toHaveBeenCalled();
        expect(tokenService.prepareLink).not.toHaveBeenCalled();
        expect(jobRepository.upsertPending).not.toHaveBeenCalled();
    });

    it("surfaces scheduling errors so the caller can arrange a retry", async () => {
        const prisma = createPrisma();
        const tokenService = createTokenService();
        tokenService.issueLink.mockRejectedValue(new Error("token unavailable"));
        const service = new ServiceRecordLinkService(
            prisma as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            createJobRepository() as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
            undefined,
            undefined,
            createBranchLock(prisma) as never,
            createAutomationActivationService() as never,
        );
        prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

        await expect(service.scheduleForServiceStart(10)).rejects.toThrow("token unavailable");
    });

    it("extends an existing token to midnight KST on end + 8", async () => {
        const tokenService = createTokenService();
        const service = new ServiceRecordLinkService(
            createPrisma() as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            createJobRepository() as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );

        await service.extendExpiryForEndDate(10, new Date("2026-07-12T00:00:00.000Z"));

        expect(tokenService.extendExpiryForSchedule).toHaveBeenCalledWith(
            10,
            new Date("2026-07-19T15:00:00.000Z"),
        );
    });

    it("revokes an existing token and pending jobs", async () => {
        const tokenService = createTokenService();
        const jobRepository = createJobRepository();
        const service = new ServiceRecordLinkService(
            createPrisma() as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            jobRepository as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );

        await service.revoke(10);

        expect(tokenService.revokeForSchedule).toHaveBeenCalledWith(10, FENCE_TRANSACTION);
        expect(jobRepository.cancelPendingUnderScheduleFence).toHaveBeenCalledWith(
            SERVICE_RECORD_LINK_RULE_ID,
            10,
            "Service record access revoked",
            expect.any(Function),
        );
        expect(jobRepository.cancelPendingByRuleAndEmployeeSchedule).not.toHaveBeenCalled();
    });

    it("rethrows token revocation failures", async () => {
        const tokenService = createTokenService();
        const error = new Error("token revoke failed");
        tokenService.revokeForSchedule.mockRejectedValue(error);
        const service = new ServiceRecordLinkService(
            createPrisma() as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            createJobRepository() as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );

        await expect(service.revoke(10)).rejects.toBe(error);
    });

    it("rethrows token expiry extension failures", async () => {
        const tokenService = createTokenService();
        const error = new Error("token extension failed");
        tokenService.extendExpiryForSchedule.mockRejectedValue(error);
        const service = new ServiceRecordLinkService(
            createPrisma() as unknown as PrismaService,
            tokenService as never,
            createConfigService() as unknown as ConfigService,
            createJobRepository() as unknown as IMessageTriggerJobRepository,
            createLogRepository() as unknown as IMessageLogRepository,
            createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
        );

        await expect(
            service.extendExpiryForEndDate(10, new Date("2026-07-12T00:00:00.000Z")),
        ).rejects.toBe(error);
    });

    describe("branch activation override gate", () => {
        it("blocks the automatic scheduling path the repair sweep calls (service-record-link-reconciliation.service.ts:196) when the branch has opted out", async () => {
            const prisma = createPrisma();
            const tokenService = createTokenService();
            const jobRepository = createJobRepository();
            const overrideRepository = createOverrideRepository();
            overrideRepository.findOne.mockResolvedValue({
                branchId: "branch-1",
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                isActive: false,
            });
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                tokenService as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                createLogRepository() as unknown as IMessageLogRepository,
                overrideRepository as unknown as IMessageTriggerRuleBranchOverrideRepository,
                undefined,
                undefined,
                createBranchLock(prisma) as never,
                createAutomationActivationService() as never,
            );
            prisma.message_trigger_rule_branch_override.findUnique.mockImplementation(() => overrideRepository.findOne("branch-1", SERVICE_RECORD_LINK_RULE_ID));
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

            await expect(service.scheduleForServiceStart(10)).resolves.toBe(false);

            expect(prisma.$queryRaw).not.toHaveBeenCalled();
            expect(jobRepository.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
            expect(jobRepository.upsertPending).not.toHaveBeenCalled();
            expect(tokenService.issueLink).not.toHaveBeenCalled();
        });

        it("opting back in after an opt-out lets a later automatic trigger enqueue a job again, and keeps the disabled-branch cancel reason registered in both raw-SQL allow-lists that guard against a permanent blocker", async () => {
            const prisma = createPrisma();
            const tokenService = createTokenService();
            const jobRepository = createJobRepository();
            const overrideRepository = createOverrideRepository();
            overrideRepository.findOne.mockResolvedValue({
                branchId: "branch-1",
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                isActive: false,
            });
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                tokenService as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                createLogRepository() as unknown as IMessageLogRepository,
                overrideRepository as unknown as IMessageTriggerRuleBranchOverrideRepository,
                undefined,
                undefined,
                createBranchLock(prisma) as never,
                createAutomationActivationService() as never,
            );
            prisma.message_trigger_rule_branch_override.findUnique.mockImplementation(() => overrideRepository.findOne("branch-1", SERVICE_RECORD_LINK_RULE_ID));
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

            // 1. Opted out: no job enqueued.
            await expect(service.scheduleForServiceStart(10)).resolves.toBe(false);
            expect(jobRepository.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();

            // 2. Opt back in.
            overrideRepository.findOne.mockResolvedValue({
                branchId: "branch-1",
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                isActive: true,
            });

            // 3. A legitimate later trigger must be able to enqueue again.
            await expect(service.scheduleForServiceStart(10)).resolves.toBe(true);
            expect(jobRepository.promoteAutomaticSchedulingClaim).toHaveBeenCalledTimes(1);
            expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);

            // claimAutomaticScheduling's raw SQL hardcodes the branch-disabled reason in two
            // allow-lists: the `WHERE NOT EXISTS ... blocker` clause and the
            // `ON CONFLICT ... DO UPDATE ... WHERE` reclaim clause. If a future edit drops the
            // reason from either, a branch-disabled cancellation becomes a permanent blocker —
            // that schedule/rule pair could never be scheduled again, silently. Guard both.
            const sql = prisma.$queryRaw.mock.calls[0]?.[0] as { values: readonly unknown[] };
            const occurrences = sql.values.filter(
                (value) => value === SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON,
            );
            expect(occurrences).toHaveLength(2);
            expect(sql.values.filter((value) => value === SERVICE_RECORD_LINK_ENDED_REASON)).toHaveLength(2);
            // A pre-booking cancellation stays terminal at both ordinary scheduling fences.
            expect(sql.values).not.toContain(SERVICE_RECORD_LINK_PRE_BOOKING_REASON);
            for (const reason of [
                "Service record access revoked",
                "Service record link reset without resend",
                "Service record link schedule ended or replaced",
            ]) {
                expect(sql.values).not.toContain(reason);
            }
        });

        it("still allows a manual send for an opted-out branch (manual sends bypass the automatic-scheduling gate entirely)", async () => {
            const prisma = createPrisma();
            const tokenService = createTokenService();
            const jobRepository = createJobRepository();
            const overrideRepository = createOverrideRepository();
            overrideRepository.findOne.mockResolvedValue({
                branchId: "branch-1",
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                isActive: false,
            });
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                tokenService as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                createLogRepository() as unknown as IMessageLogRepository,
                overrideRepository as unknown as IMessageTriggerRuleBranchOverrideRepository,
            );
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

            const result = await service.sendNow(10);

            expect(result.jobId).toBe("job-1");
            expect(jobRepository.replacePendingJobsUnlessInFlight).toHaveBeenCalledTimes(1);
            expect(jobRepository.upsertPending).not.toHaveBeenCalled();
            expect(overrideRepository.findOne).not.toHaveBeenCalled();
        });

        it("a global kill switch (rule.isActive: false) still blocks automatic scheduling even when the branch override is isActive: true", async () => {
            const prisma = createPrisma();
            // No admin endpoint can produce this state directly on the fixed system rule; seed it
            // at the prisma/repository level, as only an operator touching the DB directly could.
            prisma.message_trigger_rule.findUnique.mockResolvedValue({ isActive: false });
            const tokenService = createTokenService();
            const jobRepository = createJobRepository();
            const overrideRepository = createOverrideRepository();
            overrideRepository.findOne.mockResolvedValue({
                branchId: "branch-1",
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                isActive: true,
            });
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                tokenService as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                createLogRepository() as unknown as IMessageLogRepository,
                overrideRepository as unknown as IMessageTriggerRuleBranchOverrideRepository,
                undefined,
                undefined,
                createBranchLock(prisma) as never,
                createAutomationActivationService() as never,
            );
            prisma.message_trigger_rule_branch_override.findUnique.mockImplementation(() => overrideRepository.findOne("branch-1", SERVICE_RECORD_LINK_RULE_ID));
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

            await expect(service.scheduleForServiceStart(10)).resolves.toBe(false);

            expect(jobRepository.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
            expect(prisma.$queryRaw).not.toHaveBeenCalled();
        });

        it("fails closed when an automatic claim has a branch lock but no activation fence", async () => {
            const prisma = createPrisma();
            const tokenService = createTokenService();
            const jobRepository = createJobRepository();
            const branchLock = {
                runExclusive: jest.fn(async (
                    _branchId: string,
                    work: (transaction: typeof prisma) => Promise<unknown>,
                ) => work(prisma)),
            };
            const service = new ServiceRecordLinkService(
                prisma as unknown as PrismaService,
                tokenService as never,
                createConfigService() as unknown as ConfigService,
                jobRepository as unknown as IMessageTriggerJobRepository,
                createLogRepository() as unknown as IMessageLogRepository,
                createOverrideRepository() as unknown as IMessageTriggerRuleBranchOverrideRepository,
                undefined,
                undefined,
                branchLock as never,
            );
            prisma.employee_schedule.findUnique.mockResolvedValue(createSchedule());

            await expect(service.scheduleForServiceStart(10)).rejects.toBeInstanceOf(ServiceUnavailableException);

            expect(prisma.$queryRaw).not.toHaveBeenCalled();
            expect(jobRepository.promoteAutomaticSchedulingClaim).not.toHaveBeenCalled();
            expect(jobRepository.upsertPending).not.toHaveBeenCalled();
            expect(tokenService.issueLink).not.toHaveBeenCalled();
        });
    });
});
