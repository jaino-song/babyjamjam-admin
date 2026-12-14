import { persistClientDateMessageAutomationIntent, persistClientMessageAutomationIntent, persistScheduleMessageAutomationIntent } from "application/services/message-automation-intent-writer";
import { MessageAutomationIntentService } from "application/services/message-automation-intent.service";
import {
    getEmployeeAutomationIntentDedupeKey,
    getClientDateAutomationIntentDedupeKey,
    MESSAGE_AUTOMATION_INTENT_INVALID_REASON,
    MESSAGE_AUTOMATION_INTENT_RETRY_REASON,
    MESSAGE_AUTOMATION_INTENT_RULE_ID,
} from "domain/constants/message-automation-intent";
import { MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { createAgentAutomationTaskCommitReference } from "application/agent/agent-automation-storage.schema";
import { createSchedulerLeaseMock } from "../utils/mocks/scheduler-lease.mock";
import { isEntityChangeHintsSuppressed } from "infrastructure/database/entity-change-suppression";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import { ClientAutomationSourceChangedError } from "application/services/message-trigger.service";
import { Logger } from "@nestjs/common";

jest.mock("infrastructure/observability/service-record-sentry", () => ({
    captureBackendError: jest.fn(),
}));

describe("MessageAutomationIntentService", () => {
    const clientPayload = { templateVariables: { intentKind: "client", includePast: "true", suppressGreeting: "false" } };
    const setup = (schedulerLease: ReturnType<typeof createSchedulerLeaseMock> = createSchedulerLeaseMock()) => {
        const prisma = {
            $queryRaw: jest.fn().mockResolvedValue([{
                id: "intent-1",
                scheduled_for: new Date("2026-08-20T01:02:03.000Z"),
                updated_at: new Date("2026-08-20T01:02:04.000Z"),
                payload: clientPayload,
                claim_token: "claim-token-1",
            }]),
            branch: {
                findUnique: jest.fn().mockResolvedValue({
                    smsSenderApprovalStatus: "approved",
                }),
            },
            employee: {
                findFirst: jest.fn().mockResolvedValue({ id: 31, deletedAt: null }),
            },
            message_trigger_job: {
                findMany: jest.fn().mockResolvedValue([]),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            $transaction: jest.fn(),
        };
        const triggerService = {
            reconcileServiceRecordDateRules: jest.fn().mockResolvedValue(undefined),
            ensureDefaultRulesForBranch: jest.fn().mockResolvedValue(undefined),
            syncClientRulesForClient: jest.fn().mockResolvedValue(undefined),
            syncEmployeeAssignmentRulesForSchedule: jest.fn().mockResolvedValue(undefined),
            syncEmployeeAssignmentRulesForEmployee: jest.fn().mockResolvedValue(true),
        };
        const serviceRecordLinkService = {
            scheduleForServiceStart: jest.fn().mockResolvedValue(true),
        };
        const transaction = {
            message_trigger_rule: {
                findUnique: jest.fn().mockResolvedValue(null),
                createManyAndReturn: jest.fn().mockResolvedValue([{ id: "marker", branchId: null }]),
            },
            message_trigger_job: {
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                upsert: jest.fn().mockResolvedValue(undefined),
            },
        };
        prisma.$transaction.mockImplementation(
            async (operation: (tx: typeof transaction) => Promise<unknown>) => operation(transaction),
        );
        return {
            prisma,
            triggerService,
            serviceRecordLinkService,
            transaction,
            schedulerLease,
            service: new MessageAutomationIntentService(
                prisma as never,
                triggerService as never,
                serviceRecordLinkService as never,
                schedulerLease,
            ),
        };
    };

    it("stores a client intent as a failed internal job in the supplied transaction", async () => {
        const { service, transaction } = setup();
        const intentAt = new Date("2026-08-20T01:02:03.000Z");

        await service.persistClientIntent(transaction as never, {
            branchId: "branch-1",
            clientId: 31,
            includePast: true,
            suppressGreeting: true,
            intentAt,
        });

        expect(transaction.message_trigger_rule.createManyAndReturn).toHaveBeenCalledWith(expect.objectContaining({
            data: [expect.objectContaining({ id: MESSAGE_AUTOMATION_INTENT_RULE_ID })],
            skipDuplicates: true,
        }));
        expect(transaction.message_trigger_job.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                // Branch-pinned so the tenant extension accepts it under enforce.
                where: expect.objectContaining({ branchId: "branch-1" }),
                update: expect.objectContaining({ claimToken: null, attempts: 0, nextAttemptAt: intentAt }),
                create: expect.objectContaining({
                    branchId: "branch-1",
                    clientId: 31,
                    status: "failed",
                    cancelReason: MESSAGE_AUTOMATION_INTENT_RETRY_REASON,
                    scheduledFor: intentAt,
                    nextAttemptAt: intentAt,
                }),
            }),
        );
    });

    it("carries only a digest-only task commit reference into the durable intent", async () => {
        const { service, transaction } = setup();
        const taskAutomationReference = createAgentAutomationTaskCommitReference({
            actionId: "70000000-0000-4000-8000-000000000004",
            taskId: "70000000-0000-4000-8000-000000000005",
            taskRevision: 4,
            authorities: [{
                id: "70000000-0000-4000-8000-000000000001",
                recordDigest: "a".repeat(64),
                scopeDigest: "b".repeat(64),
            }],
            coverages: [],
        });

        await service.persistClientIntent(transaction as never, {
            branchId: "branch-1",
            clientId: 31,
            includePast: true,
            suppressGreeting: false,
            intentAt: new Date("2026-08-20T01:02:03.000Z"),
            taskOrigin: true,
            taskAutomationReference,
        });

        const call = transaction.message_trigger_job.upsert.mock.calls.at(-1)?.[0] as {
            create: { payload: Record<string, unknown> };
        };
        expect(call.create.payload["taskAutomationReference"]).toEqual(taskAutomationReference);
        expect(JSON.stringify(call.create.payload["taskAutomationReference"])).not.toMatch(/010|recipientPhone|messageBody/);
    });

    it("stores an employee profile refresh intent with a branch-scoped dedupe key and JSON employee id", async () => {
        const { service, transaction } = setup();
        const intentAt = new Date("2026-08-20T01:02:03.000Z");

        await service.persistEmployeeProfileRefreshIntent(transaction as never, {
            branchId: "branch-1",
            employeeId: 31,
            intentAt,
        });

        expect(transaction.message_trigger_job.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { dedupeKey: getEmployeeAutomationIntentDedupeKey("branch-1", 31), branchId: "branch-1" },
                create: expect.objectContaining({
                    branchId: "branch-1",
                    clientId: null,
                    employeeScheduleId: null,
                    dedupeKey: getEmployeeAutomationIntentDedupeKey("branch-1", 31),
                    status: "failed",
                    cancelReason: MESSAGE_AUTOMATION_INTENT_RETRY_REASON,
                    scheduledFor: intentAt,
                    nextAttemptAt: intentAt,
                    payload: expect.objectContaining({
                        employeeId: 31,
                        templateVariables: expect.objectContaining({ intentKind: "employee" }),
                    }),
                }),
            }),
        );
    });

    it("coalesces repeated employee refresh failures through the same durable upsert key", async () => {
        const { service, transaction } = setup();
        const firstIntentAt = new Date("2026-08-20T01:02:03.000Z");
        const secondIntentAt = new Date("2026-08-20T01:04:03.000Z");

        await service.persistEmployeeProfileRefreshIntent(transaction as never, {
            branchId: "branch-1",
            employeeId: 31,
            intentAt: firstIntentAt,
        });
        await service.persistEmployeeProfileRefreshIntent(transaction as never, {
            branchId: "branch-1",
            employeeId: 31,
            intentAt: secondIntentAt,
        });

        expect(transaction.message_trigger_job.upsert).toHaveBeenCalledTimes(2);
        expect(transaction.message_trigger_job.upsert.mock.calls[0]?.[0].where).toEqual({
            dedupeKey: getEmployeeAutomationIntentDedupeKey("branch-1", 31),
            branchId: "branch-1",
        });
        expect(transaction.message_trigger_job.upsert.mock.calls[1]?.[0].where).toEqual({
            dedupeKey: getEmployeeAutomationIntentDedupeKey("branch-1", 31),
            branchId: "branch-1",
        });
        expect(transaction.message_trigger_job.upsert.mock.calls[1]?.[0].update).toEqual(
            expect.objectContaining({
                scheduledFor: secondIntentAt,
                nextAttemptAt: secondIntentAt,
                attempts: 0,
                status: "failed",
            }),
        );
    });

    it("runs an employee refresh intent through reconciliation and deletes it only after success", async () => {
        const { service, prisma, triggerService } = setup();
        const scheduledFor = new Date("2026-08-20T01:02:03.000Z");
        const updatedAt = new Date("2026-08-20T01:02:04.000Z");
        prisma.message_trigger_job.findMany.mockResolvedValue([{
            id: "employee-intent",
            branchId: "branch-1",
            clientId: null,
            employeeScheduleId: null,
            scheduledFor,
            updatedAt,
            payload: {
                employeeId: 31,
                templateVariables: { intentKind: "employee" },
            },
        }]);
        prisma.$queryRaw.mockResolvedValue([{
            id: "employee-intent",
            scheduled_for: scheduledFor,
            updated_at: updatedAt,
        }]);

        await expect(service.reconcilePendingIntents(new Date("2026-08-20T01:05:00.000Z"))).resolves.toBe(1);

        expect(prisma.employee.findFirst).toHaveBeenCalledWith({
            where: { id: 31, branchId: "branch-1" },
            select: { id: true, deletedAt: true },
        });
        expect(triggerService.syncEmployeeAssignmentRulesForEmployee)
            .toHaveBeenCalledWith("branch-1", 31);
        expect(prisma.message_trigger_job.deleteMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ id: "employee-intent" }) }),
        );
    });

    it("keeps an employee refresh intent retryable when generation fails", async () => {
        const { service, prisma, triggerService } = setup();
        triggerService.syncEmployeeAssignmentRulesForEmployee.mockRejectedValue(
            new Error("employee assignment refresh unavailable"),
        );

        await expect(service.fulfillEmployeeProfileRefreshIntent({
            branchId: "branch-1",
            employeeId: 31,
        })).rejects.toThrow("employee assignment refresh unavailable");

        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ id: "intent-1" }),
                data: { nextAttemptAt: expect.any(Date) },
            }),
        );
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
    });

    it("keeps an employee refresh intent retryable when generation reports a stale result", async () => {
        const { service, prisma, triggerService } = setup();
        triggerService.syncEmployeeAssignmentRulesForEmployee.mockResolvedValue(false);

        await expect(service.fulfillEmployeeProfileRefreshIntent({
            branchId: "branch-1",
            employeeId: 31,
        })).resolves.toBe(false);

        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ id: "intent-1" }),
                data: { nextAttemptAt: expect.any(Date) },
            }),
        );
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
    });

    it.each([
        ["missing", null],
        ["deleted", { id: 31, deletedAt: new Date("2026-08-20T01:03:00.000Z") }],
    ])("discards a %s employee refresh intent as terminal", async (_label, employee) => {
        const { service, prisma, triggerService } = setup();
        prisma.employee.findFirst.mockResolvedValue(employee);

        await expect(service.fulfillEmployeeProfileRefreshIntent({
            branchId: "branch-1",
            employeeId: 31,
        })).resolves.toBe(true);

        expect(triggerService.syncEmployeeAssignmentRulesForEmployee).not.toHaveBeenCalled();
        expect(prisma.message_trigger_job.deleteMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ id: "intent-1" }) }),
        );
        expect(prisma.message_trigger_job.updateMany).not.toHaveBeenCalled();
    });

    it("keeps employee intent lookup and refresh branch-scoped", async () => {
        const { service, prisma, triggerService } = setup();

        await expect(service.fulfillEmployeeProfileRefreshIntent({
            branchId: "branch-2",
            employeeId: 31,
        })).resolves.toBe(true);

        expect(prisma.employee.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 31, branchId: "branch-2" },
        }));
        expect(triggerService.syncEmployeeAssignmentRulesForEmployee)
            .toHaveBeenCalledWith("branch-2", 31);
    });

    it("cancels pending schedule jobs in the update transaction before replacing their generation", async () => {
        const { service, transaction } = setup();
        const intentAt = new Date("2026-08-20T01:02:03.000Z");

        await service.persistScheduleIntent(transaction as never, {
            branchId: "branch-1",
            clientId: 31,
            scheduleId: 72,
            includePast: true,
            intentAt,
            replaceExisting: true,
        });

        expect(transaction.message_trigger_job.updateMany).toHaveBeenCalledWith({
            where: {
                branchId: "branch-1",
                employeeScheduleId: 72,
                templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
                status: "pending",
                canceledByUser: false,
            },
            data: {
                status: "canceled",
                canceledAt: intentAt,
                cancelReason: "Employee assignment changed",
                nextAttemptAt: null,
            },
        });
        expect(transaction.message_trigger_job.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                create: expect.objectContaining({
                    payload: expect.objectContaining({
                        templateVariables: expect.objectContaining({ replaceExisting: "true" }),
                    }),
                }),
            }),
        );
    });

    it("releases a claim when sender approval is revoked after the atomic claim", async () => {
        const { service, prisma, triggerService } = setup();
        prisma.branch.findUnique.mockResolvedValue({ smsSenderApprovalStatus: "pending" });

        await expect(service.fulfillClientIntent({
            branchId: "branch-1",
            clientId: 31,
            includePast: true,
            suppressGreeting: false,
        })).resolves.toBe(false);

        expect(triggerService.ensureDefaultRulesForBranch).not.toHaveBeenCalled();
        expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ id: "intent-1" }),
                data: {
                    attempts: 0,
                    nextAttemptAt: expect.any(Date),
                },
            }),
        );
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
    });

    it("does not provision branch defaults when fulfilling a task-origin intent", async () => {
        const { service, prisma, triggerService } = setup();
        const taskAutomationReference = createAgentAutomationTaskCommitReference({
            actionId: "70000000-0000-4000-8000-000000000004",
            taskId: "70000000-0000-4000-8000-000000000005",
            taskRevision: 1,
            authorities: [{ id: "70000000-0000-4000-8000-000000000001", recordDigest: "a".repeat(64), scopeDigest: "b".repeat(64) }],
            coverages: [],
        });
        prisma.$queryRaw.mockResolvedValue([{
            id: "intent-1",
            scheduled_for: new Date("2026-08-20T01:02:03.000Z"),
            updated_at: new Date("2026-08-20T01:02:04.000Z"),
            payload: {
                templateVariables: { ...clientPayload.templateVariables, taskOrigin: "true" },
                taskAutomationReference,
            },
            claim_token: "claim-token-1",
        }]);

        await expect(service.fulfillClientIntent({
            branchId: "branch-1",
            clientId: 31,
            includePast: true,
            suppressGreeting: false,
            taskOrigin: true,
            taskAutomationReference,
        })).resolves.toBe(true);

        expect(triggerService.ensureDefaultRulesForBranch).not.toHaveBeenCalled();
        expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(
            "branch-1",
            31,
            true,
            false,
            expect.objectContaining({ preserveExisting: true, taskAutomationReference }),
        );
    });

    it("atomically defers an unapproved due intent so it cannot starve the reconciliation batch", async () => {
        const { service, prisma, triggerService } = setup();
        prisma.$queryRaw.mockResolvedValue([]);

        await expect(service.fulfillClientIntent({
            branchId: "branch-1",
            clientId: 31,
            includePast: true,
            suppressGreeting: false,
        })).resolves.toBe(false);

        expect(triggerService.ensureDefaultRulesForBranch).not.toHaveBeenCalled();
        expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        expect(prisma.branch.findUnique).not.toHaveBeenCalled();
        expect(prisma.message_trigger_job.updateMany).not.toHaveBeenCalled();

        const claimQuery = prisma.$queryRaw.mock.calls[0]?.[0] as {
            strings?: readonly string[];
            values?: readonly unknown[];
        };
        const claimSql = claimQuery.strings?.join("?") ?? "";
        expect(claimSql).toContain("LEFT JOIN \"branch\"");
        expect(claimSql).toContain("FOR UPDATE OF job SKIP LOCKED");
        expect(claimSql).toContain("next_attempt_at = CASE");
        expect(claimSql).toContain("ELSE 0");
        expect(claimSql).toContain("WHERE is_approved");
        expect(claimQuery.values).toContain(5 * 60 * 1000);
    });

    it("rebases again when approval is restored after a claimed intent was released", async () => {
        const { service, prisma, triggerService } = setup();
        const revokedClaimAt = new Date("2026-08-20T01:02:03.000Z");
        const restoredClaimAt = new Date("2026-08-22T01:02:03.000Z");
        prisma.$queryRaw
            .mockResolvedValueOnce([{
                id: "intent-1",
                scheduled_for: revokedClaimAt,
                updated_at: revokedClaimAt,
                payload: clientPayload,
                claim_token: "claim-token-1",
            }])
            .mockResolvedValueOnce([{
                id: "intent-1",
                scheduled_for: restoredClaimAt,
                updated_at: restoredClaimAt,
                payload: clientPayload,
                claim_token: "claim-token-2",
            }]);
        prisma.branch.findUnique
            .mockResolvedValueOnce({ smsSenderApprovalStatus: "pending" })
            .mockResolvedValue({ smsSenderApprovalStatus: "approved" });
        const params = {
            branchId: "branch-1",
            clientId: 31,
            includePast: true,
            suppressGreeting: false,
        };

        await expect(service.fulfillClientIntent(params)).resolves.toBe(false);
        await expect(service.fulfillClientIntent(params)).resolves.toBe(true);

        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                data: {
                    attempts: 0,
                    nextAttemptAt: expect.any(Date),
                },
            }),
        );
        expect(triggerService.syncClientRulesForClient).toHaveBeenCalledTimes(1);
        expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(
            "branch-1",
            31,
            true,
            false,
            {
                stableBatchAt: restoredClaimAt,
                preserveExisting: true,
            },
        );
    });

    it("releases a client intent when zero-job rule generation fails", async () => {
        const { service, prisma, triggerService } = setup();
        triggerService.syncClientRulesForClient.mockRejectedValue(new Error("sync unavailable"));

        await expect(service.fulfillClientIntent({
            branchId: "branch-1",
            clientId: 31,
            includePast: true,
            suppressGreeting: false,
        })).rejects.toThrow("sync unavailable");

        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ id: "intent-1" }) }),
        );
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
    });

    it.each([
        [new ClientAutomationSourceChangedError(), false],
        [new Error("sync unavailable"), true],
    ] as const)("warns on a retry failure and reports it only if unexpected (%s)", async (error, report) => {
        const { service, prisma, triggerService } = setup();
        const payload = { templateVariables: { intentKind: "client", includePast: "false", suppressGreeting: "false" } };
        const scheduledFor = new Date("2026-08-20T01:02:03.000Z");
        prisma.message_trigger_job.findMany.mockResolvedValue([{
            id: "intent-1", branchId: "branch-1", clientId: 31, employeeScheduleId: null,
            scheduledFor, updatedAt: scheduledFor, payload,
        }]);
        prisma.$queryRaw.mockResolvedValue([{
            id: "intent-1", scheduled_for: scheduledFor, payload, claim_token: "claim-token-1",
        }]);
        triggerService.syncClientRulesForClient.mockRejectedValueOnce(error);
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        jest.mocked(captureBackendError).mockClear();
        try {
            await expect(service.reconcilePendingIntents()).resolves.toBe(0);
            expect(warn).toHaveBeenCalledWith(expect.stringContaining(error.message));
            expect(captureBackendError).toHaveBeenCalledTimes(report ? 1 : 0);
            if (report) expect(captureBackendError).toHaveBeenCalledWith(error, {
                handled: true, operation: "message-automation-intent:retry",
            });
            expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({ id: "intent-1", claimToken: "claim-token-1" }),
                data: { nextAttemptAt: expect.any(Date) },
            }));
            expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    it("rebases a client intent delayed beyond 24 hours to its first approved claim", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-08-22T01:02:03.000Z"));
        try {
            const { service, prisma, triggerService, transaction } = setup();
            const persistedWhileApprovalPendingAt = new Date("2026-08-20T01:02:03.000Z");
            const firstApprovedClaimAt = new Date("2026-08-22T01:02:03.000Z");
            prisma.$queryRaw.mockResolvedValue([{
                id: "intent-1",
                scheduled_for: firstApprovedClaimAt,
                updated_at: firstApprovedClaimAt,
                payload: clientPayload,
                claim_token: "claim-token-1",
            }]);

            await service.persistClientIntent(transaction as never, {
                branchId: "branch-1",
                clientId: 31,
                includePast: true,
                suppressGreeting: false,
                intentAt: persistedWhileApprovalPendingAt,
            });

            await expect(service.fulfillClientIntent({
                branchId: "branch-1",
                clientId: 31,
                includePast: true,
                suppressGreeting: false,
            })).resolves.toBe(true);

            expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(
                "branch-1",
                31,
                true,
                false,
                {
                    stableBatchAt: firstApprovedClaimAt,
                    preserveExisting: true,
                },
            );
            const claimQuery = prisma.$queryRaw.mock.calls[0]?.[0] as {
                strings?: readonly string[];
            };
            const claimSql = claimQuery.strings?.join("?") ?? "";
            expect(claimSql).toContain("sms_sender_approval_status");
            expect(claimSql).toContain("scheduled_for = CASE");
            expect(claimSql).toContain("job.attempts = 0");
            expect(firstApprovedClaimAt.getTime() - persistedWhileApprovalPendingAt.getTime())
                .toBeGreaterThan(24 * 60 * 60 * 1000);
        } finally {
            jest.useRealTimers();
        }
    });

    it("reuses the same stable generation after intent deletion fails", async () => {
        const { service, prisma, triggerService } = setup();
        prisma.message_trigger_job.deleteMany
            .mockRejectedValueOnce(new Error("delete unavailable"))
            .mockResolvedValueOnce({ count: 1 });

        const params = {
            branchId: "branch-1",
            clientId: 31,
            includePast: true,
            suppressGreeting: false,
        };
        await expect(service.fulfillClientIntent(params)).rejects.toThrow("delete unavailable");
        await expect(service.fulfillClientIntent(params)).resolves.toBe(true);

        expect(triggerService.syncClientRulesForClient).toHaveBeenCalledTimes(2);
        expect(triggerService.syncClientRulesForClient.mock.calls[1]).toEqual(
            triggerService.syncClientRulesForClient.mock.calls[0],
        );
        expect(triggerService.syncClientRulesForClient).toHaveBeenLastCalledWith(
            "branch-1",
            31,
            true,
            false,
            {
                stableBatchAt: new Date("2026-08-20T01:02:03.000Z"),
                preserveExisting: true,
            },
        );
        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledTimes(1);
        expect(prisma.message_trigger_job.updateMany.mock.calls[0]?.[0].data).toEqual({
            nextAttemptAt: expect.any(Date),
        });
    });

    it("allows only one concurrent worker to fulfill a client intent", async () => {
        const { service, prisma, triggerService } = setup();
        prisma.$queryRaw
            .mockResolvedValueOnce([{
                id: "intent-1",
                scheduled_for: new Date("2026-08-20T01:02:03.000Z"),
                updated_at: new Date("2026-08-20T01:02:04.000Z"),
                payload: clientPayload,
                claim_token: "claim-token-1",
            }])
            .mockResolvedValueOnce([]);
        const params = {
            branchId: "branch-1",
            clientId: 31,
            includePast: true,
            suppressGreeting: false,
        };

        await expect(Promise.all([
            service.fulfillClientIntent(params),
            service.fulfillClientIntent(params),
        ])).resolves.toEqual([true, false]);

        expect(triggerService.syncClientRulesForClient).toHaveBeenCalledTimes(1);
        expect(prisma.message_trigger_job.deleteMany).toHaveBeenCalledTimes(1);
    });

    it("releases a schedule intent when service-record scheduling fails before its own marker", async () => {
        const { service, prisma, triggerService, serviceRecordLinkService } = setup();
        serviceRecordLinkService.scheduleForServiceStart.mockRejectedValue(
            new Error("preflight unavailable"),
        );

        await expect(service.fulfillScheduleIntent({
            branchId: "branch-1",
            scheduleId: 72,
            includePast: true,
        })).rejects.toThrow("preflight unavailable");

        expect(triggerService.syncEmployeeAssignmentRulesForSchedule).toHaveBeenCalledWith(
            "branch-1",
            72,
            true,
            { preserveExisting: true },
        );
        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ id: "intent-1" }) }),
        );
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
    });

    it("rebuilds schedule jobs after an update instead of preserving the previous generation", async () => {
        const { service, triggerService, prisma, serviceRecordLinkService } = setup();

        await expect(service.fulfillScheduleIntent({
            branchId: "branch-1",
            scheduleId: 72,
            includePast: true,
            replaceExisting: true,
        })).resolves.toBe(true);

        expect(triggerService.syncEmployeeAssignmentRulesForSchedule).toHaveBeenCalledWith(
            "branch-1",
            72,
            true,
            { preserveExisting: false },
        );
        expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(72);
        expect(prisma.message_trigger_job.deleteMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ id: "intent-1" }) }),
        );
    });

    it("carries a task commit reference into both schedule and service-record link successors", async () => {
        const { service, triggerService, serviceRecordLinkService } = setup();
        const taskAutomationReference = createAgentAutomationTaskCommitReference({
            actionId: "70000000-0000-4000-8000-000000000014",
            taskId: "70000000-0000-4000-8000-000000000015",
            taskRevision: 5,
            authorities: [{
                id: "70000000-0000-4000-8000-000000000011",
                recordDigest: "a".repeat(64),
                scopeDigest: "b".repeat(64),
            }],
            coverages: [],
        });

        await expect(service.fulfillScheduleIntent({
            branchId: "branch-1",
            scheduleId: 72,
            includePast: true,
            taskOrigin: true,
            taskAutomationReference,
        })).resolves.toBe(true);

        expect(triggerService.syncEmployeeAssignmentRulesForSchedule).toHaveBeenCalledWith(
            "branch-1",
            72,
            true,
            {
                preserveExisting: true,
                taskOrigin: true,
                taskAutomationReference,
            },
        );
        expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(
            72,
            { taskAutomationReference },
        );
    });

    it("retains a schedule intent when job generation reports a retryable result", async () => {
        const { service, prisma, triggerService, serviceRecordLinkService } = setup();
        triggerService.syncEmployeeAssignmentRulesForSchedule.mockResolvedValue(false);

        await expect(service.fulfillScheduleIntent({
            branchId: "branch-1",
            scheduleId: 72,
            includePast: true,
            replaceExisting: true,
        })).resolves.toBe(false);

        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ id: "intent-1" }),
                data: { nextAttemptAt: expect.any(Date) },
            }),
        );
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
        expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
    });

    it("does not generate schedule jobs while sender approval is absent", async () => {
        const { service, prisma, triggerService, serviceRecordLinkService } = setup();
        prisma.branch.findUnique.mockResolvedValue({ smsSenderApprovalStatus: "pending" });

        await expect(service.fulfillScheduleIntent({
            branchId: "branch-1",
            scheduleId: 72,
            includePast: true,
            replaceExisting: true,
        })).resolves.toBe(false);

        expect(triggerService.syncEmployeeAssignmentRulesForSchedule).not.toHaveBeenCalled();
        expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
    });

    it("retains the schedule intent when job generation fails so reconciliation can retry it", async () => {
        const { service, prisma, triggerService } = setup();
        triggerService.syncEmployeeAssignmentRulesForSchedule.mockRejectedValue(
            new Error("schedule sync unavailable"),
        );

        await expect(service.fulfillScheduleIntent({
            branchId: "branch-1",
            scheduleId: 72,
            includePast: true,
            replaceExisting: true,
        })).rejects.toThrow("schedule sync unavailable");

        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ id: "intent-1" }) }),
        );
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
    });

    it("does not let an older post-commit caller claim a newer replacement marker", async () => {
        const { service, prisma, triggerService, serviceRecordLinkService } = setup();
        const olderIntentAt = new Date("2026-08-20T01:02:03.000Z");
        const newerIntentAt = new Date("2026-08-20T01:02:05.000Z");
        const newerClaimedAt = new Date("2026-08-20T01:02:06.000Z");
        prisma.$queryRaw
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([{
                id: "intent-1",
                scheduled_for: newerIntentAt,
                updated_at: newerClaimedAt,
            }]);

        await expect(service.fulfillScheduleIntent({
            branchId: "branch-1",
            scheduleId: 72,
            includePast: true,
            intentAt: olderIntentAt,
        })).resolves.toBe(false);
        await expect(service.fulfillScheduleIntent({
            branchId: "branch-1",
            scheduleId: 72,
            includePast: true,
            replaceExisting: true,
            intentAt: newerIntentAt,
        })).resolves.toBe(true);

        expect(triggerService.syncEmployeeAssignmentRulesForSchedule).toHaveBeenCalledTimes(1);
        expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledTimes(1);
        const staleClaimQuery = prisma.$queryRaw.mock.calls[0]?.[0] as {
            strings?: readonly string[];
            values?: readonly unknown[];
        };
        expect(staleClaimQuery.strings?.join("?")).toContain("scheduled_for =");
        expect(staleClaimQuery.values).toContain(olderIntentAt);
    });

    it("does not delete a replacement marker when it is persisted during an older claim", async () => {
        const { service, prisma, triggerService, transaction } = setup();
        const olderIntentAt = new Date("2026-08-20T01:02:03.000Z");
        const olderClaimVersion = new Date("2026-08-20T01:02:04.000Z");
        const newerIntentAt = new Date("2026-08-20T01:02:05.000Z");
        const newerClaimVersion = new Date("2026-08-20T01:02:06.000Z");
        let replacementPersisted = false;
        let finishOlderSync: (() => void) | undefined;
        let olderSyncStarted: (() => void) | undefined;
        const olderSyncReady = new Promise<void>((resolve) => {
            olderSyncStarted = resolve;
        });
        triggerService.syncEmployeeAssignmentRulesForSchedule.mockImplementationOnce(
            () => {
                olderSyncStarted?.();
                return new Promise<void>((resolve) => {
                    finishOlderSync = resolve;
                });
            },
        );
        prisma.$queryRaw
            .mockResolvedValueOnce([{
                id: "intent-1",
                scheduled_for: olderIntentAt,
                updated_at: olderClaimVersion,
            }])
            .mockResolvedValueOnce([{
                id: "intent-1",
                scheduled_for: newerIntentAt,
                updated_at: newerClaimVersion,
            }]);
        transaction.message_trigger_job.upsert.mockImplementation(async () => {
            replacementPersisted = true;
        });
        prisma.message_trigger_job.deleteMany.mockImplementation(async (query) => {
            const where = query.where as { scheduledFor?: Date };
            return {
                count: replacementPersisted && where.scheduledFor?.getTime() === olderIntentAt.getTime()
                    ? 0
                    : 1,
            };
        });

        const olderFulfillment = service.fulfillScheduleIntent({
            branchId: "branch-1",
            scheduleId: 72,
            includePast: true,
            replaceExisting: true,
            intentAt: olderIntentAt,
        });
        await olderSyncReady;
        await service.persistScheduleIntent(transaction as never, {
            branchId: "branch-1",
            clientId: 31,
            scheduleId: 72,
            includePast: true,
            intentAt: newerIntentAt,
            replaceExisting: true,
        });
        finishOlderSync?.();

        await expect(olderFulfillment).resolves.toBe(false);
        expect(prisma.message_trigger_job.deleteMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    id: "intent-1",
                    scheduledFor: olderIntentAt,
                    updatedAt: olderClaimVersion,
                }),
            }),
        );
        await expect(service.fulfillScheduleIntent({
            branchId: "branch-1",
            scheduleId: 72,
            includePast: true,
            replaceExisting: true,
            intentAt: newerIntentAt,
        })).resolves.toBe(true);
    });

    it("reconciles both durable intent kinds and removes them only after successful generation", async () => {
        const {
            service,
            prisma,
            triggerService,
            serviceRecordLinkService,
        } = setup();
        prisma.message_trigger_job.findMany.mockResolvedValue([
            {
                id: "client-intent",
                branchId: "branch-1",
                clientId: 31,
                employeeScheduleId: null,
                scheduledFor: new Date("2026-08-20T01:02:03.000Z"),
                updatedAt: new Date("2026-08-20T01:02:04.000Z"),
                payload: {
                    templateVariables: {
                        intentKind: "client",
                        includePast: "true",
                        suppressGreeting: "true",
                    },
                },
            },
            {
                id: "schedule-intent",
                branchId: "branch-1",
                clientId: 31,
                employeeScheduleId: 72,
                scheduledFor: new Date("2026-08-20T01:02:03.000Z"),
                updatedAt: new Date("2026-08-20T01:02:04.000Z"),
                payload: {
                    templateVariables: {
                        intentKind: "schedule",
                        includePast: "true",
                        suppressGreeting: "false",
                        replaceExisting: "true",
                    },
                },
            },
        ]);
        prisma.$queryRaw
            .mockResolvedValueOnce([{
                id: "client-intent",
                scheduled_for: new Date("2026-08-20T01:02:03.000Z"),
                updated_at: new Date("2026-08-20T01:02:04.000Z"),
                payload: { templateVariables: { ...clientPayload.templateVariables, suppressGreeting: "true" } },
                claim_token: "claim-token-1",
            }])
            .mockResolvedValueOnce([{
                id: "schedule-intent",
                scheduled_for: new Date("2026-08-20T01:02:03.000Z"),
                updated_at: new Date("2026-08-20T01:02:04.000Z"),
            }]);

        await expect(service.reconcilePendingIntents(
            new Date("2026-08-20T01:05:00.000Z"),
        )).resolves.toBe(2);

        expect(triggerService.syncClientRulesForClient)
            .toHaveBeenCalledWith(
                "branch-1",
                31,
                true,
                true,
                {
                    stableBatchAt: new Date("2026-08-20T01:02:03.000Z"),
                    preserveExisting: true,
                },
            );
        expect(triggerService.syncEmployeeAssignmentRulesForSchedule)
            .toHaveBeenCalledWith(
                "branch-1",
                72,
                true,
                { preserveExisting: false },
            );
        expect(serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(72);
        expect(prisma.message_trigger_job.deleteMany).toHaveBeenCalledTimes(2);
    });

    it("removes orphaned markers and quarantines malformed markers so they cannot starve the queue", async () => {
        const { service, prisma } = setup();
        prisma.message_trigger_job.findMany.mockResolvedValue([
            {
                id: "orphan-intent",
                branchId: "branch-1",
                clientId: 31,
                employeeScheduleId: null,
                scheduledFor: new Date("2026-08-20T01:02:03.000Z"),
                updatedAt: new Date("2026-08-20T01:02:04.000Z"),
                payload: {
                    templateVariables: {
                        intentKind: "schedule",
                        includePast: "true",
                    },
                },
            },
            {
                id: "malformed-intent",
                branchId: "branch-1",
                clientId: 31,
                employeeScheduleId: null,
                scheduledFor: new Date("2026-08-20T01:02:03.000Z"),
                updatedAt: new Date("2026-08-20T01:02:04.000Z"),
                payload: {
                    templateVariables: {
                        intentKind: "unexpected",
                    },
                },
            },
        ]);

        await expect(service.reconcilePendingIntents()).resolves.toBe(0);

        expect(prisma.message_trigger_job.deleteMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: "orphan-intent" }),
        });
        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: "malformed-intent" }),
            data: {
                cancelReason: MESSAGE_AUTOMATION_INTENT_INVALID_REASON,
                nextAttemptAt: null,
            },
        });
        expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it("quarantines task-origin intents whose commit reference is missing", async () => {
        const { service, prisma, triggerService } = setup();
        prisma.message_trigger_job.findMany.mockResolvedValue([{
            id: "task-intent-missing-reference",
            branchId: "branch-1",
            clientId: 31,
            employeeScheduleId: null,
            scheduledFor: new Date("2026-08-20T01:02:03.000Z"),
            updatedAt: new Date("2026-08-20T01:02:04.000Z"),
            payload: { templateVariables: {
                intentKind: "client",
                includePast: "true",
                suppressGreeting: "false",
                taskOrigin: "true",
            } },
        }]);
        await expect(service.reconcilePendingIntents(new Date("2026-08-20T01:05:00.000Z"))).resolves.toBe(0);
        expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: "task-intent-missing-reference" }),
            data: { cancelReason: MESSAGE_AUTOMATION_INTENT_INVALID_REASON, nextAttemptAt: null },
        }));
    });

    it("quarantines an ordinary intent that carries a task commit reference", async () => {
        const { service, prisma, triggerService } = setup();
        const taskAutomationReference = createAgentAutomationTaskCommitReference({
            actionId: "70000000-0000-4000-8000-000000000014",
            taskId: "70000000-0000-4000-8000-000000000015",
            taskRevision: 4,
            authorities: [{
                id: "70000000-0000-4000-8000-000000000011",
                recordDigest: "a".repeat(64),
                scopeDigest: "b".repeat(64),
            }],
            coverages: [],
        });
        prisma.message_trigger_job.findMany.mockResolvedValue([{
            id: "ordinary-intent-with-task-reference",
            branchId: "branch-1",
            clientId: 31,
            employeeScheduleId: null,
            scheduledFor: new Date("2026-08-20T01:02:03.000Z"),
            updatedAt: new Date("2026-08-20T01:02:04.000Z"),
            payload: {
                taskAutomationReference,
                templateVariables: {
                    intentKind: "client",
                    includePast: "true",
                    suppressGreeting: "false",
                },
            },
        }]);

        await expect(service.reconcilePendingIntents(new Date("2026-08-20T01:05:00.000Z"))).resolves.toBe(0);
        expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: "ordinary-intent-with-task-reference" }),
            data: { cancelReason: MESSAGE_AUTOMATION_INTENT_INVALID_REASON, nextAttemptAt: null },
        }));
    });

    it("skips the run when the scheduler lease is not held", async () => {
        const { service, prisma } = setup(createSchedulerLeaseMock(false));

        await expect(service.reconcilePendingIntents()).resolves.toBe(0);

        expect(prisma.message_trigger_job.findMany).not.toHaveBeenCalled();
    });

    describe("recovery-marker rule write", () => {
        const persist = (service: MessageAutomationIntentService, transaction: unknown) =>
            service.persistClientIntent(transaction as never, {
                branchId: "branch-1",
                clientId: 31,
                includePast: true,
                suppressGreeting: true,
                intentAt: new Date("2026-08-20T01:02:03.000Z"),
            });

        it("does not write the marker rule when it already exists, but still stores the intent", async () => {
            const { service, transaction } = setup();
            transaction.message_trigger_rule.findUnique.mockResolvedValue({ id: MESSAGE_AUTOMATION_INTENT_RULE_ID });

            await persist(service, transaction);

            expect(transaction.message_trigger_rule.findUnique).toHaveBeenCalledWith({
                where: { id: MESSAGE_AUTOMATION_INTENT_RULE_ID, deletedAt: null },
                select: { id: true },
            });
            expect(transaction.message_trigger_rule.createManyAndReturn).not.toHaveBeenCalled();
            expect(transaction.message_trigger_job.upsert).toHaveBeenCalledTimes(1);
        });

        it("writes the marker rule exactly once when it is missing", async () => {
            const { service, transaction } = setup();
            transaction.message_trigger_rule.findUnique.mockResolvedValue(null);

            await persist(service, transaction);

            expect(transaction.message_trigger_rule.createManyAndReturn).toHaveBeenCalledTimes(1);
            expect(transaction.message_trigger_rule.createManyAndReturn).toHaveBeenCalledWith({
                data: [expect.objectContaining({ id: MESSAGE_AUTOMATION_INTENT_RULE_ID, branchId: null, isActive: false })],
                // `branchId` must stay selected: the realtime hint reads the inserted row's null branch to broadcast.
                select: { id: true, branchId: true },
                skipDuplicates: true,
            });
            expect(transaction.message_trigger_job.upsert).toHaveBeenCalledTimes(1);
        });

        it("treats a lost marker creation race (no rows returned) as success and still stores the intent", async () => {
            const { service, transaction } = setup();
            transaction.message_trigger_rule.findUnique.mockResolvedValue(null);
            transaction.message_trigger_rule.createManyAndReturn.mockResolvedValue([]);

            await persist(service, transaction);

            expect(transaction.message_trigger_job.upsert).toHaveBeenCalledTimes(1);
        });
    });

    describe("realtime hint suppression", () => {
        it("suppresses the hint for the lease claim (claimIntent) but not for the status-changing delete", async () => {
            const { service, prisma } = setup();
            const observed: Record<string, boolean> = {};
            prisma.$queryRaw.mockImplementation(async () => {
                observed["claim"] = isEntityChangeHintsSuppressed();
                return [{
                    id: "intent-1",
                    scheduled_for: new Date("2026-08-20T01:02:03.000Z"),
                    updated_at: new Date("2026-08-20T01:02:04.000Z"),
                }];
            });
            // A status-changing write of the same service: deleting the fulfilled intent.
            prisma.message_trigger_job.deleteMany.mockImplementation(async () => {
                observed["delete"] = isEntityChangeHintsSuppressed();
                return { count: 1 };
            });
            await expect(service.fulfillEmployeeProfileRefreshIntent({ branchId: "branch-1", employeeId: 31 })).resolves.toBe(true);
            expect(observed).toEqual({ claim: true, delete: false });
        });

        it("suppresses the lease release (releaseIntent) after a failure but not a delete", async () => {
            const { service, prisma, triggerService } = setup();
            triggerService.syncEmployeeAssignmentRulesForEmployee.mockRejectedValue(new Error("unavailable"));
            const observed: string[] = [];
            prisma.message_trigger_job.updateMany.mockImplementation(async () => {
                observed.push(`release:${isEntityChangeHintsSuppressed()}`);
                return { count: 1 };
            });
            prisma.message_trigger_job.deleteMany.mockImplementation(async () => {
                observed.push(`delete:${isEntityChangeHintsSuppressed()}`);
                return { count: 1 };
            });
            await expect(service.fulfillEmployeeProfileRefreshIntent({ branchId: "branch-1", employeeId: 31 }))
                .rejects.toThrow("unavailable");
            expect(observed).toEqual(["release:true"]);

            observed.length = 0;
            triggerService.syncEmployeeAssignmentRulesForEmployee.mockResolvedValue(true);
            await expect(service.fulfillEmployeeProfileRefreshIntent({ branchId: "branch-1", employeeId: 31 })).resolves.toBe(true);
            expect(observed).toEqual(["delete:false"]);
        });

        it("still announces the quarantine of a malformed intent and the removal of an orphan", async () => {
            const { service, prisma } = setup();
            const version = {
                branchId: "branch-1", clientId: 31, employeeScheduleId: null,
                scheduledFor: new Date("2026-08-20T01:02:03.000Z"), updatedAt: new Date("2026-08-20T01:02:04.000Z"),
            };
            prisma.message_trigger_job.findMany.mockResolvedValue([
                { ...version, id: "orphan-intent", payload: { templateVariables: { intentKind: "schedule", includePast: "true" } } },
                { ...version, id: "malformed-intent", payload: { templateVariables: { intentKind: "unexpected" } } },
            ]);
            const observed: string[] = [];
            prisma.message_trigger_job.updateMany.mockImplementation(async () => {
                observed.push(`quarantine:${isEntityChangeHintsSuppressed()}`); return { count: 1 };
            });
            prisma.message_trigger_job.deleteMany.mockImplementation(async () => {
                observed.push(`discard:${isEntityChangeHintsSuppressed()}`); return { count: 1 };
            });
            await service.reconcilePendingIntents();
            expect(observed).toEqual(["discard:false", "quarantine:false"]);
        });
    });
    it("consumes independently keyed date candidates without calling the generic cancellation path", async () => {
        const f = setup();
        const intentAt = new Date("2026-08-20T01:02:03Z");
        const dateScope = { startDate: false, endDate: true, scheduleIds: [55] };
        const dedupeKey = getClientDateAutomationIntentDedupeKey("branch-1", 31, "confirm-1");
        f.prisma.message_trigger_job.findMany.mockResolvedValue([{ id: "intent-1", branchId: "branch-1", clientId: 31,
            employeeScheduleId: null, dedupeKey, scheduledFor: intentAt, updatedAt: intentAt,
            payload: { templateVariables: { intentKind: "client_dates", dateScope: JSON.stringify(dateScope) } } }] as never);
        expect(await f.service.reconcilePendingIntents()).toBe(1);
        expect(f.triggerService.reconcileServiceRecordDateRules).toHaveBeenCalledWith("branch-1", 31, dateScope);
        expect(f.triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        expect(f.prisma.message_trigger_job.deleteMany).toHaveBeenCalledWith({ where: expect.objectContaining({
            id: "intent-1", scheduledFor: intentAt, updatedAt: new Date("2026-08-20T01:02:04Z"),
        }) });
    });

    it("releases a processing conflict for retry without deleting the immutable date work", async () => {
        const f = setup(); const conflict = new Error("processing reservation");
        f.triggerService.reconcileServiceRecordDateRules.mockRejectedValueOnce(conflict);
        const params = { branchId: "branch-1", clientId: 31, dedupeKey: getClientDateAutomationIntentDedupeKey("branch-1", 31, "c1"),
            intentAt: new Date("2026-08-20T01:02:03Z"), dateScope: { startDate: false, endDate: true, scheduleIds: [] } };
        await expect(f.service.fulfillClientDateIntent(params)).rejects.toBe(conflict);
        expect(f.prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
        expect(f.prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
            id: "intent-1", scheduledFor: params.intentAt, updatedAt: new Date("2026-08-20T01:02:04Z"),
        }), data: { nextAttemptAt: expect.any(Date) } }));
        await expect(f.service.fulfillClientDateIntent(params)).resolves.toBe(true);
    });

    it("retains a completion date intent deferred by the sender approval check and fulfills it on retry", async () => {
        const f = setup();
        f.triggerService.reconcileServiceRecordDateRules.mockResolvedValueOnce(false);
        const params = {
            branchId: "branch-1", clientId: 31, dedupeKey: getClientDateAutomationIntentDedupeKey("branch-1", 31, "completion"),
            intentAt: new Date("2026-08-20T01:02:03Z"), dateScope: { startDate: false, endDate: true, scheduleIds: [], recordCompletion: true as const },
        };

        await expect(f.service.fulfillClientDateIntent(params)).resolves.toBe(false);
        expect(f.prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
        expect(f.prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: "intent-1" }),
            data: { nextAttemptAt: expect.any(Date) },
        }));

        await expect(f.service.fulfillClientDateIntent(params)).resolves.toBe(true);
        expect(f.prisma.message_trigger_job.deleteMany).toHaveBeenCalledTimes(1);
    });

    it.each(["failure", "stale-completion"])("does not alter a newer confirmation, lease or generic task marker after %s", async (outcome) => {
        const f = setup();
        type Row = { id: string; dedupeKey: string; scheduledFor: Date; updatedAt: Date; payload: unknown; nextAttemptAt?: Date };
        const rows = new Map<string, Row>(); let clock = 0;
        const writer = { message_trigger_rule: f.transaction.message_trigger_rule,
            message_trigger_job: { upsert: jest.fn(async ({ create, update }: { create: Omit<Row, "id" | "updatedAt">; update: Partial<Row> }) => {
                const row = rows.get(create.dedupeKey);
                if (row) { Object.assign(row, update); return row; }
                const inserted = { ...create, id: `id-${rows.size}`, updatedAt: new Date(++clock) }; rows.set(create.dedupeKey, inserted); return inserted;
            }) } };
        const dateScope = { startDate: false, endDate: true, scheduleIds: [] };
        const intentAt = new Date("2026-08-20T01:02:03Z");
        const write = (confirmation: string) => persistClientDateMessageAutomationIntent(writer as never, {
            branchId: "branch-1", clientId: 31, confirmation, dateScope, intentAt,
        });
        await write("c1");
        const firstKey = getClientDateAutomationIntentDedupeKey("branch-1", 31, "c1");
        f.prisma.$queryRaw.mockImplementation(async (sql: { values: unknown[] }) => {
            const key = sql.values.find((value) => typeof value === "string" && rows.has(value)) as string;
            const row = rows.get(key)!; row.updatedAt = new Date(++clock);
            return [{ id: row.id, scheduled_for: row.scheduledFor, updated_at: row.updatedAt }];
        });
        const match = (where: { id: string; scheduledFor: Date; updatedAt: Date }) => [...rows.values()].find((row) =>
            row.id === where.id && row.scheduledFor.getTime() === where.scheduledFor.getTime() && row.updatedAt.getTime() === where.updatedAt.getTime());
        f.prisma.message_trigger_job.deleteMany.mockImplementation(async ({ where }) => {
            const row = match(where); if (!row) return { count: 0 }; rows.delete(row.dedupeKey); return { count: 1 };
        });
        f.prisma.message_trigger_job.updateMany.mockImplementation(async ({ where, data }) => {
            const row = match(where); if (!row) return { count: 0 }; Object.assign(row, data); return { count: 1 };
        });
        let resolve: () => void = () => undefined;
        const pause = new Promise<void>((done) => { resolve = done; });
        f.triggerService.reconcileServiceRecordDateRules.mockImplementationOnce(async () => { await pause; if (outcome === "failure") throw new Error("write conflict"); });
        const consuming = f.service.fulfillClientDateIntent({ branchId: "branch-1", clientId: 31, dedupeKey: firstKey, intentAt, dateScope });
        // The consumer is parked after its claim. A second confirmation and a generic task write coexist.
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        await write("c2");
        await persistClientMessageAutomationIntent(writer as never, { branchId: "branch-1", clientId: 31,
            includePast: true, suppressGreeting: false, taskOrigin: true, intentAt,
            taskAutomationReference: createAgentAutomationTaskCommitReference({
                actionId: "70000000-0000-4000-8000-000000000004", taskId: "70000000-0000-4000-8000-000000000005", taskRevision: 4,
                authorities: [{ id: "70000000-0000-4000-8000-000000000001", recordDigest: "a".repeat(64), scopeDigest: "b".repeat(64) }], coverages: [],
            }) });
        // A second real consumer claims the expired lease while the first owner is still running.
        let finishNewOwner: () => void = () => undefined;
        const newOwnerPause = new Promise<void>((done) => { finishNewOwner = done; });
        f.triggerService.reconcileServiceRecordDateRules.mockImplementationOnce(async () => newOwnerPause);
        const newOwner = f.service.fulfillClientDateIntent({ branchId: "branch-1", clientId: 31, dedupeKey: firstKey, intentAt, dateScope });
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        const before = structuredClone([...rows.values()]);
        await write("c1"); // Immutable upsert cannot replace that lease or payload.
        expect(writer.message_trigger_job.upsert).toHaveBeenLastCalledWith(expect.objectContaining({ update: {} }));
        expect([...rows.values()]).toEqual(before);
        resolve();
        if (outcome === "failure") await expect(consuming).rejects.toThrow("write conflict");
        else await expect(consuming).resolves.toBe(false);
        expect([...rows.values()]).toEqual(before);
        expect(rows.size).toBe(3);
        finishNewOwner();
        expect(await newOwner).toBe(true);
        expect(rows.has(firstKey)).toBe(false);
        expect(rows.size).toBe(2);
    });

    it("keeps date schedule markers independent and retries unresolved automatic link replacement", async () => {
        const f = setup(); const intentAt = new Date("2026-08-20T01:02:03Z");
        await persistScheduleMessageAutomationIntent(f.transaction as never, { branchId: "branch-1", clientId: 31, scheduleId: 55,
            includePast: false, intentAt, confirmation: "c1", refreshServiceRecordLink: true });
        expect(f.transaction.message_trigger_job.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: {},
            create: expect.objectContaining({ dedupeKey: expect.stringContaining(":schedule:55:dates:c1") }) }));
        f.serviceRecordLinkService.scheduleForServiceStart.mockRejectedValueOnce(new Error("link replacement conflict"));
        const params = { branchId: "branch-1", scheduleId: 55, includePast: false, refreshServiceRecordLink: true,
            intentKey: "system:message_automation_intent:branch:branch-1:schedule:55:dates:c1", intentAt };
        await expect(f.service.fulfillScheduleIntent(params)).rejects.toThrow("link replacement conflict");
        expect(f.prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
        expect(f.prisma.message_trigger_job.updateMany).toHaveBeenCalled();
        await expect(f.service.fulfillScheduleIntent(params)).resolves.toBe(true);
        expect(f.triggerService.syncEmployeeAssignmentRulesForSchedule).not.toHaveBeenCalled();
        expect(f.serviceRecordLinkService.scheduleForServiceStart).toHaveBeenCalledWith(55, { branchId: "branch-1", rescheduleAutomatic: true });
    });

});
