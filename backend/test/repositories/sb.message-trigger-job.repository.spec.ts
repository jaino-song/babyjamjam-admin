import {
    AGENT_SMS_RULE_ID_PREFIX,
    AGENT_SMS_RETRY_DEDUPE_KEY_PREFIX,
    MessageTriggerRecipientType,
    MessageTriggerTemplateKey,
} from "domain/constants/message-trigger-catalog";
import {
    CLIENT_DATA_CHANGED_QUIET_DRAFT_REASON,
    CLIENT_RECIPIENT_PHONE_CHANGED_REASON,
    MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON,
    TRIGGER_JOB_MAX_ATTEMPTS,
    TRIGGER_JOB_RETRY_DELAY_MS,
} from "domain/constants/message-automation-policy";
import { AGENT_AUTOMATION_RECORD_DEDUPE_PREFIX, AGENT_AUTOMATION_RECORD_PAYLOAD_KEY } from "domain/constants/agent-automation-storage";
import { ordinaryAutomationJobWhere } from "application/utils/message-automation-record-sql";
import { MESSAGE_AUTOMATION_INTENT_RULE_ID, MESSAGE_AUTOMATION_INTENT_RETRY_REASON,
    getClientDateAutomationIntentDedupeKey, getScheduleAutomationIntentDedupeKey } from "domain/constants/message-automation-intent";
import {
    SERVICE_RECORD_LINK_RULE_ID,
    SERVICE_RECORD_LINK_RESCHEDULED_REASON,
    SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON,
    SERVICE_RECORD_LINK_ENDED_REASON,
    SERVICE_RECORD_LINK_PRE_BOOKING_REASON,
    SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON,
} from "domain/constants/service-record-link-message";
import {
    MessageTriggerJobEntity,
    MessageTriggerJobPayload,
} from "domain/entities/message-trigger-job.entity";
import { Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { describeReal, assertThrowawayTarget, createIntegrityPrisma, closeIntegrityPrisma, IntegrityPrisma } from "../integrity/helpers/real-db";
import { PrismaService } from "infrastructure/database/prisma.service";
import { protectedReceiptOriginalSql } from "infrastructure/database/repositories/receipt-job-recovery.repository";
import { RECORD_LINK_RECOVERY_REFUSED } from "infrastructure/database/repositories/record-link-recovery.repository";
import { SbMessageTriggerJobRepository, serviceRecordScheduleBlockerSql } from "infrastructure/database/repositories/sb.message-trigger-job.repository";
import { SbMessageLogRepository } from "infrastructure/database/repositories/sb.message-log.repository";
import { MessageLogEntity } from "domain/entities/message-log.entity";
import { buildSmsProviderAcceptanceKey, buildSmsProviderAcceptanceFingerprint } from "application/services/sms-provider-acceptance.service";
import { messageQuietHoldVariables, parseMessageQuietHold } from "domain/message-policy-evaluator";

describe("protectedReceiptOriginalSql", () => {
    it("permits rematerialization after a send-time client phone change", () => {
        const sql = protectedReceiptOriginalSql("job");
        const reasons = sql.text.match(/job\.cancel_reason NOT IN \(([^)]+)\)/)?.[1];
        expect(reasons).toBeDefined();
        const values = reasons!.match(/\$\d+/g)?.map((placeholder) => sql.values[Number(placeholder.slice(1)) - 1]);
        expect(values).toContain(CLIENT_RECIPIENT_PHONE_CHANGED_REASON);
    });
});

describe("serviceRecordScheduleBlockerSql", () => {
    it("allows only the ended-only cancellation alongside existing reclaim reasons", () => {
        const sql = serviceRecordScheduleBlockerSql({
            status: Prisma.sql`blocker.status`,
            cancelReason: Prisma.sql`blocker.cancel_reason`,
            canceledByUser: Prisma.sql`blocker.canceled_by_user`,
        });
        expect(sql.values.filter((value) => value === SERVICE_RECORD_LINK_ENDED_REASON)).toHaveLength(1);
        expect(sql.values).not.toContain(SERVICE_RECORD_LINK_PRE_BOOKING_REASON);
        for (const reason of [
            MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON,
            "Service record access revoked",
            "Service record link reset without resend",
            "Service record link schedule ended or replaced",
        ]) {
            expect(sql.values).not.toContain(reason);
        }
        expect(sql.sql).toContain("NOT IN");
        expect(sql.sql).toContain("IN ('pending', 'processing', 'dispatching', 'sent', 'needs_setup')");
        expect(sql.sql).toContain("= 'failed'");
        expect(sql.sql).toContain("IS DISTINCT FROM");
        expect(sql.sql).toContain("blocker.canceled_by_user = true");
    });
});

describe("MessageTriggerJobEntity", () => {
    const now = new Date("2026-07-09T00:00:00.000Z");

    const createJob = (attempts = 0, nextAttemptAt: Date | null = null) =>
        MessageTriggerJobEntity.reconstitute(
            "job-1",
            "branch-1",
            "rule-1",
            "pending",
            new Date("2026-07-09T01:00:00.000Z"),
            null,
            null,
            null,
            1,
            null,
            MessageTriggerRecipientType.CLIENT,
            "01012345678",
            MessageTriggerTemplateKey.SERVICE_INFO,
            "rule-1:client:1",
            {
                memberId: "1",
                recipientName: "홍길동",
                recipientPhone: "01012345678",
                templateVariables: {},
            },
            new Date("2026-07-08T00:00:00.000Z"),
            new Date("2026-07-08T00:00:00.000Z"),
            attempts,
            nextAttemptAt,
        );

    beforeEach(() => {
        jest.useFakeTimers().setSystemTime(now);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it.each(["pending", "processing", "dispatching"] as const)("marks %s needs_setup without retrying or losing its claim fence", (status) => {
        const job = createJob(2, new Date(now.getTime() + 300_000));
        job.status = status;
        job.claimToken = "claim-a";

        job.markNeedsSetup("필수 정보 누락 (name)");

        expect(job.status).toBe("needs_setup");
        expect(job.cancelReason).toBe("필수 정보 누락 (name)");
        expect(job.attempts).toBe(2);
        expect(job.nextAttemptAt).toBeNull();
        expect(job.claimToken).toBe("claim-a");
        expect(job.updatedAt).toEqual(now);
    });

    it("defer transient increments attempts and terminal-fails at TRIGGER_JOB_MAX_ATTEMPTS", () => {
        const retryJob = createJob(0);
        retryJob.defer("transient", "timeout");

        expect(retryJob.status).toBe("pending");
        expect(retryJob.attempts).toBe(1);
        expect(retryJob.nextAttemptAt).toEqual(new Date(now.getTime() + TRIGGER_JOB_RETRY_DELAY_MS));

        const terminalJob = createJob(TRIGGER_JOB_MAX_ATTEMPTS - 1);
        terminalJob.defer("transient", "timeout");

        expect(terminalJob.status).toBe("failed");
        expect(terminalJob.attempts).toBe(TRIGGER_JOB_MAX_ATTEMPTS);
        expect(terminalJob.cancelReason).toBe("timeout");
    });

    it("markSent clears nextAttemptAt", () => {
        const job = createJob(1, new Date("2026-07-09T00:05:00.000Z"));

        job.markSent();

        expect(job.status).toBe("sent");
        expect(job.nextAttemptAt).toBeNull();
    });

    it("binds processing state to the immutable claim token", () => {
        const job = createJob();

        job.markProcessing("claim-a");

        expect(job.status).toBe("processing");
        expect(job.claimToken).toBe("claim-a");
    });

    it("marks a claimed job dispatching at the provider authorization boundary", () => {
        const job = createJob();
        job.markProcessing("claim-a");

        job.markDispatchAuthorized();

        expect(job.status).toBe("dispatching");
        expect(job.claimToken).toBe("claim-a");
    });
});

describe("SbMessageTriggerJobRepository", () => {
    const now = new Date("2026-07-09T00:00:00.000Z");

    type MockMessageTriggerJobRow = {
        id: string;
        branchId: string | null;
        ruleId: string;
        status: string;
        scheduledFor: Date;
        attempts: number;
        nextAttemptAt: Date | null;
        sentAt: Date | null;
        canceledAt: Date | null;
        cancelReason: string | null;
        clientId: number | null;
        employeeScheduleId: number | null;
        recipientType: string;
        recipientPhone: string | null;
        templateKey: string;
        dedupeKey: string;
        payload: MessageTriggerJobPayload;
        createdAt: Date;
        updatedAt: Date;
        canceledByUser: boolean;
        claimToken: string | null;
    };

    const createMockPrismaMessageTriggerJob = () => ({
        create: jest.fn(),
        update: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
    });

    const baseRow = (): MockMessageTriggerJobRow => ({
        id: "job-1",
        branchId: "branch-1",
        ruleId: "rule-1",
        status: "pending",
        scheduledFor: new Date("2026-07-09T01:00:00.000Z"),
        attempts: 0,
        nextAttemptAt: null,
        sentAt: null,
        canceledAt: null,
        cancelReason: null,
        clientId: 1,
        employeeScheduleId: null,
        recipientType: MessageTriggerRecipientType.CLIENT,
        recipientPhone: "01012345678",
        templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
        dedupeKey: "rule-1:client:1",
        payload: {
            memberId: "1",
            recipientName: "홍길동",
            recipientPhone: "01012345678",
            templateVariables: {},
        },
        createdAt: new Date("2026-07-08T00:00:00.000Z"),
        updatedAt: new Date("2026-07-08T00:00:00.000Z"),
        canceledByUser: false,
        claimToken: null,
    });

    const createRow = (overrides: Partial<MockMessageTriggerJobRow> = {}): MockMessageTriggerJobRow => ({
        ...baseRow(),
        ...overrides,
    });

    describe("service-record link dispatch fence", () => {
        const due = new Date("2026-07-09T03:00:00.000Z");
        const epoch = new Date("2026-07-01T00:00:00.000Z");
        const serviceStart = new Date("2026-07-10T00:00:00.000Z");
        const serviceEnd = new Date("2026-07-19T00:00:00.000Z");
        const createFenceFixture = (successor: boolean) => {
            const payload = { ...baseRow().payload, scheduleId: 10, employeeId: 30, scheduleIncarnationId: "assignment-1" };
            const row = createRow({ ruleId: SERVICE_RECORD_LINK_RULE_ID, templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE, employeeScheduleId: payload.scheduleId,
                dedupeKey: successor ? "record-retry:original" : `${SERVICE_RECORD_LINK_RULE_ID}:schedule:10:primary`,
                payload, scheduledFor: due, status: successor ? "processing" : "pending", claimToken: successor ? "claim-1" : null });
            const job = MessageTriggerJobEntity.reconstitute(row.id, row.branchId, row.ruleId, successor ? "processing" : "pending",
                row.scheduledFor, null, null, null, row.clientId, row.employeeScheduleId, MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                row.recipientPhone, MessageTriggerTemplateKey.SERVICE_RECORD_LINK, row.dedupeKey, payload,
                row.createdAt, row.updatedAt, row.attempts, row.nextAttemptAt, row.claimToken);
            const schedule = { id: payload.scheduleId, incarnationId: payload.scheduleIncarnationId, branchId: row.branchId,
                clientId: row.clientId, primaryEmployeeId: payload.employeeId, replaced: false, terminatedAt: null,
                startDate: serviceStart, endDate: serviceEnd,
                client: { branchId: row.branchId, deletedAt: null, serviceStatus: successor ? "waiting" : "pre_booking",
                    fetalConfirmation: null,
                    startDate: serviceStart, endDate: serviceEnd, bookingConfirmedAt: successor ? epoch : null },
                primaryEmployee: { branchId: row.branchId, deletedAt: null, phone: row.recipientPhone } };
            const tx = {
                $queryRaw: jest.fn().mockResolvedValue([{ approved: true }]),
                employee_schedule: { findFirst: jest.fn().mockResolvedValue(schedule) },
                service_record_case: { findMany: jest.fn().mockResolvedValue([{ id: "case-1" }]) },
                message_log: { findFirst: jest.fn().mockResolvedValue(null) },
                message_trigger_rule_branch_override: { findUnique: jest.fn() },
                message_trigger_job: {
                    findFirst: jest.fn().mockResolvedValue(null).mockResolvedValueOnce({ ...row,
                        originalJobId: successor ? "original" : null, recoveryEpoch: successor ? epoch : null }),
                    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                },
            };
            if (successor) tx.message_trigger_job.findFirst.mockResolvedValueOnce({ scheduledFor: due, payload });
            const repo = new SbMessageTriggerJobRepository({} as PrismaService);
            return { repo, tx, job, row, schedule };
        };

        it.each([
            ["the same enabled epoch", new Date(epoch), "waiting", true],
            ["OFF", null, "waiting", false],
            ["a new epoch after OFF → ON", new Date(epoch.getTime() + 1), "waiting", false],
            ["a terminated customer", epoch, "terminated", false],
        ])("fences a claimed successor immediately before provider dispatch with %s", async (_label, currentEpoch, status, allow) => {
            const { repo, tx, job, row, schedule } = createFenceFixture(true);
            schedule.client.serviceStatus = status;
            tx.message_trigger_rule_branch_override.findUnique.mockResolvedValue({ canceledRetryEnabledAt: currentEpoch, isActive: true });

            expect(await repo.fenceServiceRecordLinkAttempt(tx as never, job, due, "processing")).toEqual(allow
                ? { kind: "allow" } : { kind: "stale", reason: RECORD_LINK_RECOVERY_REFUSED });

            if (allow) {
                expect(tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
            } else {
                expect(tx.message_trigger_job.updateMany).toHaveBeenCalledWith({
                    where: expect.objectContaining({ id: job.id, branchId: row.branchId, status: "processing", claimToken: row.claimToken }),
                    data: expect.objectContaining({ status: "canceled", canceledAt: due, cancelReason: RECORD_LINK_RECOVERY_REFUSED, claimToken: null }),
                });
            }
        });

        it.each([epoch, null])("snapshots recovery epoch %s at the original due attempt", async currentEpoch => {
            const { repo, tx, job, row } = createFenceFixture(false);
            tx.message_trigger_rule_branch_override.findUnique.mockResolvedValue({ canceledRetryEnabledAt: currentEpoch, isActive: true });

            expect(await repo.fenceServiceRecordLinkAttempt(tx as never, job, due, "pending"))
                .toEqual({ kind: "stale", reason: SERVICE_RECORD_LINK_PRE_BOOKING_REASON });

            expect(tx.message_trigger_job.updateMany).toHaveBeenCalledWith({
                where: expect.objectContaining({ id: job.id, branchId: row.branchId, status: "pending", scheduledFor: { lte: due } }),
                data: expect.objectContaining({ status: "canceled", canceledAt: due, cancelReason: SERVICE_RECORD_LINK_PRE_BOOKING_REASON,
                    recoveryReason: "record_link_pre_booking", recoveryEpoch: currentEpoch, firstBlockedAt: due, recoveryState: "awaiting_transition" }),
            });
            const [{ data }] = tx.message_trigger_job.updateMany.mock.calls[0]!;
            expect(data).not.toHaveProperty("scheduledFor");
        });
    });

    it("reads outstanding immutable date intents in the caller transaction without filtering leased retry times", async () => {
        const branchId = "98000000-0000-4000-8000-000000000001";
        const leased = { dedupeKey: getClientDateAutomationIntentDedupeKey(branchId, 7, "confirmation"),
            employeeScheduleId: null, payload: { templateVariables: { intentKind: "client_dates" } }, nextAttemptAt: new Date("2099-01-01Z") };
        const schedule = { ...leased, dedupeKey: `${getScheduleAutomationIntentDedupeKey(branchId, 91)}:dates:confirmation`, employeeScheduleId: 91 };
        const wrongBinding = { ...schedule, dedupeKey: `${getScheduleAutomationIntentDedupeKey(branchId, 92)}:dates:confirmation` };
        const pool = { message_trigger_job: { findMany: jest.fn() } };
        const tx = { message_trigger_job: { findMany: jest.fn<Promise<unknown[]>, [unknown]>().mockResolvedValue([leased, schedule, wrongBinding]) } };
        const repo = new SbMessageTriggerJobRepository(pool as never);
        expect(await repo.findOutstandingDateIntents(branchId, 7, tx as never)).toEqual([leased, schedule]);
        expect(pool.message_trigger_job.findMany).not.toHaveBeenCalled();
        const query = tx.message_trigger_job.findMany.mock.calls[0]![0] as unknown as { where: Record<string, unknown> };
        expect(query.where).toMatchObject({ branchId, clientId: 7, ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID,
            status: "failed", canceledByUser: false, cancelReason: MESSAGE_AUTOMATION_INTENT_RETRY_REASON });
        expect(query.where).not.toHaveProperty("nextAttemptAt");
        expect(query.where).not.toHaveProperty("scheduledFor");
        expect(query.where["OR"]).toEqual([
            { dedupeKey: { startsWith: getClientDateAutomationIntentDedupeKey(branchId, 7, "") },
                payload: { path: ["templateVariables", "intentKind"], equals: "client_dates" } },
            { payload: { path: ["templateVariables", "refreshServiceRecordLink"], equals: "true" } },
        ]);
    });

    it("releases only the exact reversible date-refresh claim and preserves provider/cancellation ownership", async () => {
        const row = baseRow();
        const job = MessageTriggerJobEntity.create({ branchId: row.branchId!, ruleId: row.ruleId, clientId: row.clientId,
            employeeScheduleId: 91, recipientType: MessageTriggerRecipientType.CLIENT, templateKey: MessageTriggerTemplateKey.INFO,
            recipientPhone: row.recipientPhone, scheduledFor: row.scheduledFor, dedupeKey: row.dedupeKey, payload: row.payload });
        Object.assign(job, { id: row.id, claimToken: "exact-claim", status: "processing" });
        const tx = { $queryRaw: jest.fn().mockResolvedValueOnce([{ id: row.id }]).mockResolvedValueOnce([]) };
        const repo = new SbMessageTriggerJobRepository({} as never);
        expect(await repo.releaseProcessingForDateRefresh(job, tx as never)).toBe(true);
        expect(await repo.releaseProcessingForDateRefresh(job, tx as never)).toBe(false);
        const sql = tx.$queryRaw.mock.calls[0]![0] as Prisma.Sql;
        expect(sql.sql).toContain("SET status = CASE WHEN job.cancel_reason IS NOT NULL THEN 'needs_setup' ELSE 'pending' END");
        expect(sql.sql.split("WHERE")[0]).not.toContain("next_attempt_at");
        for (const clause of ["job.branch_id =", "job.client_id =", "job.rule_id =", "job.dedupe_key =",
            "job.employee_schedule_id IS NOT DISTINCT FROM", "job.recipient_type =", "job.template_key =",
            "job.status = 'processing'", "job.claim_token =", "job.canceled_by_user = false", "taskAutomationReference",
            "log.provider_call_started_at IS NOT NULL", "log.provider_accepted_at IS NOT NULL", "log.aligo_mid IS NOT NULL",
            "log.status = 'sent'", "'started', 'accepted', 'uncertain', 'reconciled_delivered'", "processing_deadline_at = NULL",
            "NOT IN ('rejected', 'reconciled_not_delivered')", "'uncertain', 'partial'"]) expect(sql.sql).toContain(clause);
        expect(sql.values).toEqual(expect.arrayContaining([job.id, job.branchId, job.clientId, job.ruleId, job.dedupeKey,
            job.employeeScheduleId, job.recipientType, job.templateKey, job.claimToken, MESSAGE_AUTOMATION_INTENT_RULE_ID]));
        job.claimToken = null;
        expect(await repo.releaseProcessingForDateRefresh(job, tx as never)).toBe(false);
        expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    });


    it.each(["needs_setup", "pending"] as const)("releases a real %s claim using its persisted origin and retains retry timing", async (origin) => {
        const row = createRow({ status: origin, cancelReason: "QA-existing reason", attempts: 2,
            nextAttemptAt: new Date("2026-11-25T02:00:00Z") });
        const retryAt = row.nextAttemptAt;
        const tx = { $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
            if (sql.sql.includes("WITH candidate_job AS MATERIALIZED")) {
                expect(sql.sql).toContain(`job.status = '${origin}'`);
                row.status = "processing"; row.claimToken = "persisted-token";
                if (sql.sql.includes("cancel_reason = NULL")) row.cancelReason = null;
                return [{ id: row.id, claim_token: row.claimToken }];
            }
            // Evaluate the generated assignment against the stored row, not the caller's reason.
            if (row.status !== "processing" || !sql.values.includes(row.claimToken!)) return [];
            row.status = sql.sql.includes("WHEN job.cancel_reason IS NOT NULL THEN 'needs_setup'") && row.cancelReason !== null
                ? "needs_setup" : "pending";
            row.claimToken = null;
            return [{ id: row.id }];
        }) };
        const repo = new SbMessageTriggerJobRepository({} as never);
        const claim = origin === "needs_setup" ? repo.claimNeedsSetupWithRuleFence.bind(repo) : repo.claimPendingWithRuleFence.bind(repo);
        const token = await claim(row.id, row.branchId, tx as never);
        const job = createJob();
        Object.assign(job, { id: row.id, branchId: row.branchId, clientId: row.clientId, ruleId: row.ruleId,
            status: "processing", claimToken: token, cancelReason: origin === "needs_setup" ? null : "QA-transient-reason" });
        // A stale owner cannot change the row; terminal rows also stay unchanged.
        job.claimToken = "wrong-token";
        expect(await repo.releaseProcessingForDateRefresh(job, tx as never)).toBe(false);
        expect(row.status).toBe("processing");
        job.claimToken = token;
        expect(await repo.releaseProcessingForDateRefresh(job, tx as never)).toBe(true);
        expect(row.status).toBe(origin);
        expect(row.cancelReason).toBe(origin === "needs_setup" ? "QA-existing reason" : null);
        expect(row.attempts).toBe(2); expect(row.nextAttemptAt).toBe(retryAt);
        const sql = tx.$queryRaw.mock.calls.at(-1)![0];
        expect(sql.sql).toContain("WHEN job.cancel_reason IS NOT NULL THEN 'needs_setup'");
        expect(sql.sql.split("WHERE")[0]).not.toContain("cancel_reason =");
        expect(sql.sql.split("WHERE")[0]).not.toContain("next_attempt_at");
        row.status = "sent";
        expect(await repo.releaseProcessingForDateRefresh(job, tx as never)).toBe(false);
        expect(row.status).toBe("sent");
    });

    const createJob = () =>
        MessageTriggerJobEntity.create({
            branchId: "branch-1",
            ruleId: "rule-1",
            scheduledFor: new Date("2026-07-09T01:00:00.000Z"),
            clientId: 1,
            recipientType: MessageTriggerRecipientType.CLIENT,
            recipientPhone: "01012345678",
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            dedupeKey: "rule-1:client:1",
            payload: {
                memberId: "1",
                recipientName: "홍길동",
                recipientPhone: "01012345678",
                templateVariables: {},
            },
        });

    it("keeps needs_setup inert to due claims, reclaim, expiry eligibility and upcoming reads", async () => {
        messageTriggerJobModel.findMany.mockResolvedValue([]);
        await repository.findDuePendingSystemScope();
        expect(messageTriggerJobModel.findMany.mock.calls[0][0].where.status).toBe("pending");
        queryRaw.mockResolvedValueOnce([]);
        await repository.findStaleProcessingSystemScope(now);
        expect(getSqlText(queryRaw.mock.calls[0][0])).toContain("job.status IN ('processing', 'dispatching')");
        await repository.findUpcomingPendingByBranch("branch-1");
        expect(messageTriggerJobModel.findMany.mock.calls[1][0].where.status.in).toEqual(["pending", "processing", "dispatching"]);
        messageTriggerJobModel.updateMany.mockResolvedValue({ count: 0 });
        await repository.cancelPendingOlderThan("rule-1", now, "expired");
        expect(messageTriggerJobModel.updateMany.mock.calls[0][0].where.status.in).not.toContain("needs_setup");
        queryRaw.mockResolvedValue([]);
        await repository.claimPendingWithRuleFence("job-1", "branch-1");
        expect(getSqlText(queryRaw.mock.calls.at(-1)![0])).toContain("AND job.status = 'pending'");
        expect(getSqlText(queryRaw.mock.calls.at(-1)![0])).not.toContain("needs_setup");
    });

    it("reschedules only a pending job in the branch whose current send time is over a minute away by the database clock", async () => {
        const target = new Date("2026-07-09T01:00:00.000Z");
        queryRaw.mockResolvedValueOnce([{ id: "job-1" }]).mockResolvedValueOnce([]);

        await expect(repository.rescheduleDebugPending("job-1", "branch-1", target)).resolves.toBe(true);
        await expect(repository.rescheduleDebugPending("job-1", "branch-1", target)).resolves.toBe(false);

        const query = queryRaw.mock.calls[0][0] as Prisma.Sql;
        const sqlText = getSqlText(query);
        expect(sqlText).toContain("status = 'pending'");
        expect(sqlText).toContain("scheduled_for > clock_timestamp() + interval '1 minute'");
        expect(sqlText).toContain("next_attempt_at = NULL");
        expect(sqlText).toContain("RETURNING id");
        expect(query.values).toEqual(expect.arrayContaining(["job-1", "branch-1", target]));
        // Sealed agent-automation jobs and manual jobs must never be moved.
        expect(query.sql).toMatch(/\n\s+AND NOT \(payload \? \?\)\n/);
        expect(query.values).toContain("agentAutomationSeal");
        expect(query.sql).toMatch(/\n\s+AND NOT \(left\(rule_id, \?::integer\) = \? OR left\(dedupe_key, \?::integer\) = \?/);
        expect(query.values).toEqual(expect.arrayContaining([AGENT_SMS_RULE_ID_PREFIX, AGENT_SMS_RETRY_DEDUPE_KEY_PREFIX]));
    });

    it("does not revive or duplicate needs_setup on repeated same-key resync without a source change", async () => {
        const waiting = createRow({ status: "needs_setup", cancelReason: "필수 정보 누락 (name)" });
        messageTriggerJobModel.findUnique.mockImplementation(async () => waiting);
        queryRaw.mockImplementation(async (query: Prisma.Sql) => {
            const conflict = query.sql.split("DO UPDATE SET")[1]!.split("RETURNING")[0]!;
            const statuses = [...conflict.matchAll(/\"status\" (?:IN \(([^)]+)\)|= '([^']+)')/g)]
                .flatMap((match) => match[1] ? match[1].split(",").map((value) => value.trim().replace(/'/g, "")) : [match[2]]);
            if (statuses.includes(waiting.status)) waiting.status = "pending";
            return [];
        });
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const result = await repository.upsertPending(createJob());
            expect(result.id).toBe(waiting.id);
            expect(result.status).toBe("needs_setup");
            expect(result.cancelReason).toBe("필수 정보 누락 (name)");
        }
        expect(messageTriggerJobModel.create).not.toHaveBeenCalled();
    });

    it("includes needs_setup in the immediate client-source refresh lookup", async () => {
        messageTriggerJobModel.findMany.mockResolvedValue([createRow({ status: "needs_setup" })]);
        const jobs = await repository.findPendingByRuleIdsAndClientId(["rule-1"], 1);
        expect(messageTriggerJobModel.findMany.mock.calls[0][0].where.status.in).toContain("needs_setup");
        expect(jobs[0]?.status).toBe("needs_setup");
    });

    it.each(["rule", "dedupe", "payload"])("refuses reserved %s carriers without database access", async (carrier) => {
        const job = createJob();
        if (carrier === "rule") Object.assign(job, { ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID });
        if (carrier === "dedupe") Object.assign(job, { dedupeKey: `${AGENT_AUTOMATION_RECORD_DEDUPE_PREFIX}synthetic` });
        if (carrier === "payload") Object.assign(job.payload, { [AGENT_AUTOMATION_RECORD_PAYLOAD_KEY]: null });
        for (const operation of [() => repository.create(job), () => repository.update(job), () => repository.upsertPending(job)]) {
            await expect(operation()).rejects.toThrow("Internal automation records are not delivery jobs");
        }
        await expect(repository.upsertPendingForRuleGeneration(job, now, false)).resolves.toBeNull();
        await expect(repository.promoteAutomaticSchedulingClaim("marker", now.toISOString(), job)).resolves.toBeNull();
        await expect(repository.claimProviderRejectedForRetry("branch-1", job.id, "version", "snapshot", job, createJob())).resolves.toEqual({ kind: "not_claimable" });
        await expect(repository.claimProviderRejectedForRetry("branch-1", "source", "version", "snapshot", createJob(), job)).resolves.toEqual({ kind: "not_claimable" });
        expect(queryRaw).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
        for (const method of Object.values(messageTriggerJobModel)) expect(method).not.toHaveBeenCalled();
    });

    const targetVersion = (job: MessageTriggerJobEntity, snapshotHash: string): string => createHash("sha256").update(JSON.stringify({
        id: job.id,
        branchId: job.branchId,
        ruleId: job.ruleId,
        status: job.status,
        scheduledFor: job.scheduledFor.toISOString(),
        sentAt: job.sentAt?.toISOString() ?? null,
        canceledAt: job.canceledAt?.toISOString() ?? null,
        cancelReason: job.cancelReason,
        clientId: job.clientId,
        employeeScheduleId: job.employeeScheduleId,
        recipientType: job.recipientType,
        recipientPhone: job.recipientPhone,
        templateKey: job.templateKey,
        payload: job.payload,
        attempts: job.attempts,
        nextAttemptAt: job.nextAttemptAt?.toISOString() ?? null,
        createdAt: job.createdAt.toISOString(),
        updatedAt: job.updatedAt.toISOString(),
        deliverySnapshotHash: snapshotHash,
    })).digest("hex");

    const getSqlText = (value: unknown): string => {
        if (typeof value === "object" && value !== null && "strings" in value) {
            const strings = (value as { strings?: unknown }).strings;
            if (Array.isArray(strings)) {
                return strings.join("");
            }
        }

        return String(value);
    };

    let messageTriggerJobModel: ReturnType<typeof createMockPrismaMessageTriggerJob>;
    let queryRaw: jest.Mock;
    let executeRaw: jest.Mock;
    let prisma: PrismaService;
    let repository: SbMessageTriggerJobRepository;

    beforeEach(() => {
        jest.useFakeTimers().setSystemTime(now);
        messageTriggerJobModel = createMockPrismaMessageTriggerJob();
        queryRaw = jest.fn();
        executeRaw = jest.fn().mockResolvedValue(1);
        prisma = {
            message_trigger_job: messageTriggerJobModel,
            $queryRaw: queryRaw,
            $executeRaw: executeRaw,
            $transaction: jest.fn(),
        } as unknown as PrismaService;
        (prisma.$transaction as jest.Mock).mockImplementation(async (operation: (tx: unknown) => Promise<unknown>) => operation(prisma));
        repository = new SbMessageTriggerJobRepository(prisma);
    });

    afterEach(() => {
        jest.clearAllMocks();
        jest.useRealTimers();
    });

    it("reads a bounded tenant/client/rule review snapshot with terminal rows and explicit cancellation intact", async () => {
        messageTriggerJobModel.findMany.mockResolvedValue([
            createRow({ id: "job-1", status: "sent" }),
            createRow({ id: "job-2", status: "canceled", canceledByUser: true }),
        ]);
        const result = await repository.findForClientAutomationReview("branch-1", 1, ["rule-1"]);
        expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(), branchId: "branch-1", clientId: 1, ruleId: { in: ["rule-1"] } },
            orderBy: { id: "asc" }, take: 501,
        });
        expect(result).toEqual([
            expect.objectContaining({ id: "job-1", status: "sent", canceledByUser: false }),
            expect.objectContaining({ id: "job-2", status: "canceled", canceledByUser: true }),
        ]);
        expect(messageTriggerJobModel.updateMany).not.toHaveBeenCalled();
        expect(messageTriggerJobModel.create).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it("does not broaden an empty rule set into a customer history query", async () => {
        expect(await repository.findForClientAutomationReview("branch-1", 1, [])).toEqual([]);
        expect(messageTriggerJobModel.findMany).not.toHaveBeenCalled();
    });

    it("reads the client's unclaimed DEFER drafts even after a transient attempt, without reading hold metadata", async () => {
        const draft = { branchId: "branch-1", provider: "aligo_sms", providerAcceptanceState: "prepared",
            providerCallStartedAt: null as Date | null, variables: { quietHoursDisposition: "DEFER" } };
        const withDraft = (id: string, overrides: Partial<MockMessageTriggerJobRow> = {}, logs = [draft], deadline: Date | null = null) =>
            ({ ...createRow({ id, ...overrides }), logs, processingDeadlineAt: deadline });
        const rows = [
            withDraft("held", { nextAttemptAt: now }),
            withDraft("retry", { attempts: 1, nextAttemptAt: now }),
            withDraft("no-draft", {}, []),
            withDraft("started", {}, [{ ...draft, providerCallStartedAt: now }]),
            withDraft("claimed", { claimToken: "claim" }),
            withDraft("deadline", {}, [draft], now),
            withDraft("processing", { status: "processing" }),
            withDraft("other-client", { clientId: 2 }),
            withDraft("other-branch", { branchId: "branch-2" }),
            withDraft("other-rule", { ruleId: "rule-2" }),
            withDraft("receipt-child", { dedupeKey: "receipt-retry:parent" }),
            withDraft("occurrence-hold", {}, [{ ...draft, variables: { quietHoursDisposition: "ALLOW" } }]),
            withDraft("other-log-branch", {}, [{ ...draft, branchId: "branch-2" }]),
            withDraft("other-provider", {}, [{ ...draft, provider: "other" }]),
            withDraft("not-prepared", {}, [{ ...draft, providerAcceptanceState: "accepted" }]),
        ];
        messageTriggerJobModel.findMany.mockImplementation(async ({ where }) => rows.filter(row => {
            const logFilter = where.logs?.some;
            return row.branchId === where.branchId && row.clientId === where.clientId && where.ruleId.in.includes(row.ruleId)
                && row.status === where.status && row.claimToken === where.claimToken && row.processingDeadlineAt === where.processingDeadlineAt
                && !row.dedupeKey.startsWith(where.NOT.dedupeKey.startsWith) && row.logs.some(log =>
                    log.branchId === logFilter?.branchId && log.provider === logFilter?.provider
                    && log.providerAcceptanceState === logFilter?.providerAcceptanceState && log.providerCallStartedAt === logFilter?.providerCallStartedAt
                    && log.variables[logFilter?.variables.path[0] as keyof typeof log.variables] === logFilter?.variables.equals);
        }));

        await expect(repository.findQuietHeldClientJobs("branch-1", 1, ["rule-1"])).resolves.toEqual([
            expect.objectContaining({ id: "held", attempts: 0, nextAttemptAt: now }),
            expect.objectContaining({ id: "retry", attempts: 1, nextAttemptAt: now }),
        ]);
        expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith({ where: {
            ...ordinaryAutomationJobWhere(), branchId: "branch-1", clientId: 1, ruleId: { in: ["rule-1"] },
            status: "pending", claimToken: null, processingDeadlineAt: null,
            NOT: { dedupeKey: { startsWith: "receipt-retry:" } },
            logs: { some: { branchId: "branch-1", provider: "aligo_sms", providerAcceptanceState: "prepared", providerCallStartedAt: null,
                variables: { path: ["quietHoursDisposition"], equals: "DEFER" } } },
        } });
        expect(messageTriggerJobModel.updateMany).not.toHaveBeenCalled();
    });

    it("does not look up client holds when no rules can be written", async () => {
        await expect(repository.findQuietHeldClientJobs("branch-1", 1, [])).resolves.toEqual([]);
        expect(messageTriggerJobModel.findMany).not.toHaveBeenCalled();
    });

    // Phase7 C5: query-builder contract only; actual PostgreSQL classifications live under describeReal below.
    it("Phase7 C5 binds only CARE wait templates and a JSON string predecessor before LIMIT", async () => {
        queryRaw.mockResolvedValue([]);
        const selectedAt = new Date("2026-11-05T12:06:00Z");
        await repository.consumeDispatchSlotsAndFindDueJobs([
            { branchId: "33000000-0000-4000-8000-000000000001", automaticEnabled: true, retryEnabled: false, intervalMinutes: 1, pastExpiryHours: 24 },
        ], selectedAt, 100);
        const query = queryRaw.mock.calls[0][0] as Prisma.Sql;
        const sql = getSqlText(query);
        const eligible = sql.slice(sql.indexOf("eligible AS MATERIALIZED"), sql.indexOf("branches AS MATERIALIZED"));
        expect(eligible).toContain("job.attempts = 0");
        expect(eligible).toContain("job.next_attempt_at IS NULL OR job.next_attempt_at <=");
        expect(eligible).toContain("job.status = 'pending' AND job.scheduled_for <=");
        expect(eligible).toContain("jsonb_typeof(job.payload #> '{catchUp,predecessorDedupeKey}') = 'string'");
        expect(eligible).toContain("length(btrim(job.payload #>> '{catchUp,predecessorDedupeKey}',");
        expect(query.values).toEqual(expect.arrayContaining([false, selectedAt, 100,
            "CAREGIVER_SERVICE_START_NOTICE", "CAREGIVER_SERVICE_END_NOTICE"]));
        expect(query.values).not.toContain("SERVICE_INFO");
        const trimCharacters = query.values.find(value => typeof value === "string" && value.includes("\ufeff")) as string;
        expect(trimCharacters).toBeDefined();
        for (let code = 0; code <= 0xffff; code++) {
            const character = String.fromCharCode(code);
            expect(trimCharacters.includes(character)).toBe(character.trim().length === 0);
        }
        expect(sql.indexOf("jsonb_typeof")).toBeLessThan(sql.indexOf("LIMIT"));
    });

    it("Phase7 C6 binds persisted mixed sibling evidence before branch cadence and LIMIT", async () => {
        queryRaw.mockResolvedValue([]); await repository.consumeDispatchSlotsAndFindDueJobs([
            { branchId: "33000000-0000-4000-8000-000000000001", automaticEnabled: true, retryEnabled: false, intervalMinutes: 1 },
        ], new Date("2026-11-05T12:06:00Z"));
        const query = queryRaw.mock.calls[0][0] as Prisma.Sql; const sql = getSqlText(query);
        const eligible = sql.slice(sql.indexOf("eligible AS MATERIALIZED"), sql.indexOf("branches AS MATERIALIZED"));
        expect(eligible).toContain('SELECT 1 FROM "message_trigger_job" AS mixed_care');
        expect(eligible).toContain("mixed_care.branch_id = job.branch_id AND mixed_care.client_id = job.client_id");
        expect(eligible).toContain("mixed_care.employee_schedule_id IS NOT NULL");
        expect(eligible).toContain("mixed_care.recipient_type IN ('PRIMARY_EMPLOYEE', 'SECONDARY_EMPLOYEE')");
        expect(eligible).toContain("mixed_care.payload #> '{catchUp,batchId}' = job.payload #> '{catchUp,batchId}'");
        expect(eligible).toContain("mixed_care.payload #> '{caregiverSourceSnapshot,version}' = '1'::jsonb");
        expect(eligible).toContain("jsonb_typeof(job.payload #> '{catchUp,batchId}') = 'string'");
        expect(eligible).not.toContain("mixed_care.status"); expect(eligible).not.toContain("is_active");
        expect(sql.indexOf("AS mixed_care")).toBeLessThan(sql.indexOf("LIMIT"));
    });

    describe("TIME-1 adapter contracts", () => {
        const policy = [{ branchId: "branch-1", automaticEnabled: true, retryEnabled: false, intervalMinutes: 7 }];
        it("binds selected quiet IDs in eligible WHERE before ranking, branch LIMIT and cadence consumption", async () => {
            const excludedJobIds: readonly string[] = ["quiet-selected", "quiet'); DROP TABLE message_trigger_job; --"];
            queryRaw.mockResolvedValue([]);

            expect(await repository.consumeDispatchSlotsAndFindDueJobs(policy, now, 1, excludedJobIds)).toEqual([]);

            const query = queryRaw.mock.calls[0][0] as Prisma.Sql;
            const sql = getSqlText(query);
            const eligible = sql.slice(sql.indexOf("eligible AS MATERIALIZED"), sql.indexOf("branches AS MATERIALIZED"));
            expect(eligible).toContain("row_number() OVER (PARTITION BY job.branch_id");
            expect(eligible).toMatch(/AND job\.id NOT IN \(\s*,\s*\)/);
            expect(eligible.indexOf("AND job.id NOT IN")).toBeGreaterThan(eligible.indexOf("WHERE job.status = 'pending'"));
            expect(sql.indexOf("AND job.id NOT IN")).toBeLessThan(sql.indexOf("branches AS MATERIALIZED"));
            expect(sql.indexOf("AND job.id NOT IN")).toBeLessThan(sql.indexOf("LIMIT"));
            expect(sql.indexOf("AND job.id NOT IN")).toBeLessThan(sql.indexOf('INSERT INTO "system_setting"'));
            expect(query.values).toEqual(expect.arrayContaining([...excludedJobIds, 1]));
            for (const id of excludedJobIds) expect(sql).not.toContain(id);
            expect(messageTriggerJobModel.findMany).not.toHaveBeenCalled();
        });
        it("preserves legacy three-argument SQL with no exclusion predicate for omitted or empty IDs", async () => {
            queryRaw.mockResolvedValue([]);

            await repository.consumeDispatchSlotsAndFindDueJobs(policy, now, 100);
            await repository.consumeDispatchSlotsAndFindDueJobs(policy, now, 100, []);

            const legacy = queryRaw.mock.calls[0][0] as Prisma.Sql;
            const explicitEmpty = queryRaw.mock.calls[1][0] as Prisma.Sql;
            expect(getSqlText(legacy)).not.toContain("job.id NOT IN");
            expect(getSqlText(explicitEmpty)).toBe(getSqlText(legacy));
            expect(explicitEmpty.values).toEqual(legacy.values);
        });
        it("does not query or consume cadence when selected quiet jobs fill the dispatch limit", async () => {
            expect(await repository.consumeDispatchSlotsAndFindDueJobs(policy, now, 0, ["quiet-selected"])).toEqual([]);
            expect(queryRaw).not.toHaveBeenCalled();
        });
        it("binds eligibility, branch round robin and cadence CAS before the final limit", async () => {
            queryRaw.mockResolvedValue([]);
            expect(await repository.consumeDispatchSlotsAndFindDueJobs(policy, now, 100)).toEqual([]);
            const query = queryRaw.mock.calls[0][0] as Prisma.Sql;
            const sql = getSqlText(query);
            expect(sql.indexOf("policy.automatic_enabled OR")).toBeLessThan(sql.indexOf("LIMIT"));
            expect(sql.indexOf("policy.retry_enabled OR")).toBeLessThan(sql.indexOf("LIMIT"));
            expect(sql).toContain("row_number() OVER (PARTITION BY job.branch_id");
            expect(sql).toContain("ORDER BY eligible.ordinal, branches.last_dispatch_at");
            expect(sql).toContain("ON CONFLICT (key) DO UPDATE");
            expect(sql).toContain("WHERE setting.value::timestamptz <=");
            expect(query.values).toEqual(expect.arrayContaining(["branch-1", true, false, 7, 100, now.toISOString()]));
            expect(sql).not.toContain("branch-1");
            expect(messageTriggerJobModel.findMany).not.toHaveBeenCalled();
        });
        it("does not consume an empty approved branch population", async () => {
            expect(await repository.consumeDispatchSlotsAndFindDueJobs([], now)).toEqual([]);
            expect(queryRaw).not.toHaveBeenCalled();
        });
        it("keeps SQL fair ordering when materializing the selected jobs", async () => {
            queryRaw.mockResolvedValue([{ id: "b" }, { id: "a" }]);
            messageTriggerJobModel.findMany.mockResolvedValue([createRow({ id: "a" }), createRow({ id: "b" })]);
            expect((await repository.consumeDispatchSlotsAndFindDueJobs(policy, now)).map(job => job.id)).toEqual(["b", "a"]);
        });
        it("binds separate branch expiry hours and exposes only the SQL snapshot as non-enumerable metadata", async () => {
            const selectedAt = new Date("2026-11-03T12:00:00.000Z");
            queryRaw.mockResolvedValue([
                { id: "a", expired: true, expiry_anchor: new Date("2026-11-02T12:00:00.000Z"), past_expiry_hours: 24, selected_at: selectedAt },
                { id: "b", expired: false, expiry_anchor: new Date("2026-11-02T11:59:59.999Z"), past_expiry_hours: 48, selected_at: selectedAt },
            ]);
            // A materialization race must not replace the anchor used by SQL.
            messageTriggerJobModel.findMany.mockResolvedValue([
                createRow({ id: "b", scheduledFor: new Date("2026-11-02T11:59:59.999Z") }),
                createRow({ id: "a", scheduledFor: selectedAt }),
            ]);
            const jobs = await repository.consumeDispatchSlotsAndFindDueJobs([
                { branchId: "branch-a", automaticEnabled: true, retryEnabled: false, intervalMinutes: 7, pastExpiryHours: 24 },
                { branchId: "branch-b", automaticEnabled: true, retryEnabled: true, intervalMinutes: 3, pastExpiryHours: 48 },
            ], selectedAt);
            const query = queryRaw.mock.calls[0][0] as Prisma.Sql;
            expect(query.values.slice(0, 10)).toEqual(["branch-a", true, false, 7, 24, "branch-b", true, true, 3, 48]);
            expect(jobs.map(job => job.id)).toEqual(["a", "b"]);
            expect(jobs[0]?.dispatchSelection).toEqual({
                expired: true, anchor: new Date("2026-11-02T12:00:00.000Z"), pastExpiryHours: 24, selectedAt,
            });
            expect(jobs[1]?.dispatchSelection).toEqual({
                expired: false, anchor: new Date("2026-11-02T11:59:59.999Z"), pastExpiryHours: 48, selectedAt,
            });
            expect(jobs[0]?.scheduledFor).toEqual(selectedAt);
            expect(Object.keys(jobs[0]!)).not.toContain("dispatchSelection");
            expect({ ...jobs[0] }).not.toHaveProperty("dispatchSelection");
            expect(JSON.stringify(jobs)).not.toContain("dispatchSelection");
        });
        it("writes the supplied deadline inside the existing claim statement", async () => {
            queryRaw.mockResolvedValue([{ claim_token: "new-token" }]);
            const deadline = new Date("2026-07-09T00:17:00.000Z");
            expect(await repository.claimPendingWithRuleFence("job-1", "branch-1", undefined, deadline)).toBe("new-token");
            expect(queryRaw).toHaveBeenCalledTimes(1);
            const query = queryRaw.mock.calls[0][0] as Prisma.Sql;
            expect(getSqlText(query)).toContain("processing_deadline_at =");
            expect(query.values).toContain(deadline);
        });
        it("CASes status, token, time and deadline while clearing the token in the same update", async () => {
            const job = createJob();
            job.status = "processing"; job.claimToken = "old-owner";
            job.processingDeadlineAt = new Date("2026-07-09T00:20:00.000Z");
            const snapshot = { status: job.status, claimToken: job.claimToken, updatedAt: job.updatedAt, processingDeadlineAt: job.processingDeadlineAt };
            job.defer("transient", "reclaim");
            expect(await repository.reclaimWithClaimFence(job, snapshot)).toBe(true);
            const query = executeRaw.mock.calls[0][0] as Prisma.Sql;
            const sql = getSqlText(query);
            expect(sql).toContain("claim_token = NULL, processing_deadline_at = NULL");
            expect(sql).toContain("AND job.status =");
            expect(sql).toContain("AND job.claim_token IS NOT DISTINCT FROM");
            expect(sql).toContain("AND job.updated_at =");
            expect(sql).toContain("AND job.processing_deadline_at IS NOT DISTINCT FROM");
            expect(query.values).toEqual(expect.arrayContaining(["processing", "old-owner", snapshot.updatedAt, snapshot.processingDeadlineAt]));
            expect(messageTriggerJobModel.updateMany).not.toHaveBeenCalled();
        });
    });

    it("claimPendingWithRuleFence atomically locks the rule and claims the pending job", async () => {
        queryRaw.mockResolvedValueOnce([{ id: "job-1", claim_token: "claim-a" }]);

        await expect(repository.claimPendingWithRuleFence("job-1", "branch-1")).resolves.toBe("claim-a");
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(queryRaw).toHaveBeenCalledTimes(1);
        const sqlText = getSqlText(queryRaw.mock.calls[0][0]).replace(/\s+/g, " ");
        expect(sqlText).toContain("WITH candidate_job AS");
        expect(sqlText).toContain("FOR UPDATE OF rule");
        expect(sqlText).toContain('UPDATE "message_trigger_job" AS job');
        // The database enforces (status <> 'processing' OR claim_token IS NOT NULL);
        // a claim that does not mint a token is rejected and surfaces as a 500.
        expect(sqlText).toContain("claim_token = gen_random_uuid()::text");
        // The minted token is the CAS fence for every later write on this job.
        expect(sqlText).toContain("RETURNING job.id, job.claim_token");
        // The ordinary claim clears the reason, so a `processing` row that carries one can only be a
        // resend claim (the stale-processing reclaim reads that as the resend mark).
        expect(sqlText).toContain("updated_at = date_trunc('milliseconds', now()), processing_deadline_at = , cancel_reason = NULL FROM locked_rule");

        queryRaw.mockReset();
        queryRaw.mockResolvedValueOnce([]);
        await expect(repository.claimPendingWithRuleFence("job-1", "branch-1")).resolves.toBeNull();
        expect(queryRaw).toHaveBeenCalledTimes(1);
    });

    it("claimNeedsSetupWithRuleFence claims only a needs_setup job through the same rule fence, minting a new token and leaving attempts alone", async () => {
        queryRaw.mockResolvedValueOnce([{ id: "job-1", claim_token: "claim-resend" }]);

        await expect(repository.claimNeedsSetupWithRuleFence("job-1", "branch-1")).resolves.toBe("claim-resend");

        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(queryRaw).toHaveBeenCalledTimes(1);
        const sqlText = getSqlText(queryRaw.mock.calls[0][0]).replace(/\s+/g, " ");
        // The status predicate appears in both the candidate read and the guarded update.
        expect(sqlText.match(/AND job\.status = 'needs_setup'/g)).toHaveLength(2);
        expect(sqlText).not.toContain("job.status = 'pending'");
        // Same rule fence as the pending claim.
        expect(sqlText).toContain("WITH candidate_job AS");
        expect(sqlText).toContain("FOR UPDATE OF rule");
        expect(sqlText).toContain("rule.jobs_stale = false");
        expect(sqlText).toContain("rule.is_active = true");
        expect(sqlText).toContain('"message_trigger_rule_branch_override"');
        expect(sqlText).toContain("rule.branch_id IS NULL");
        expect(sqlText).toContain("job.branch_id = ");
        expect(sqlText).not.toContain("job.branch_id IS NULL");
        // A new token is minted and returned; processing is the only status written; attempts are not touched.
        expect(sqlText).toContain("SET status = 'processing', claim_token = gen_random_uuid()::text");
        expect(sqlText).toContain("RETURNING job.id, job.claim_token");
        expect(sqlText).not.toContain("attempts");
        // The setup reason stays on the in-flight row: it is the durable resend mark.
        expect(sqlText).not.toContain("cancel_reason");

        queryRaw.mockReset();
        queryRaw.mockResolvedValueOnce([]);
        await expect(repository.claimNeedsSetupWithRuleFence("job-1", "branch-1")).resolves.toBeNull();
    });

    it("claimPendingWithRuleFence still claims only pending jobs after the shared-claim refactor", async () => {
        queryRaw.mockResolvedValueOnce([]);

        await repository.claimPendingWithRuleFence("job-1", "branch-1");

        const sqlText = getSqlText(queryRaw.mock.calls[0][0]).replace(/\s+/g, " ");
        expect(sqlText.match(/AND job\.status = 'pending'/g)).toHaveLength(2);
        expect(sqlText).not.toContain("needs_setup");
    });

    it("uses the claim token as a CAS so a stale completion cannot overwrite a newer claim", async () => {
        const staleAttempt = createJob();
        staleAttempt.claimToken = "claim-a";
        messageTriggerJobModel.updateMany.mockResolvedValue({ count: 0 });
        messageTriggerJobModel.findUnique.mockResolvedValue(createRow({
            status: "processing",
            claimToken: "claim-b",
        }));

        const result = await repository.update(staleAttempt);

        expect(messageTriggerJobModel.updateMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(), id: staleAttempt.id, claimToken: "claim-a", branchId: "branch-1", status: { in: ["processing", "dispatching"] }, processingDeadlineAt: null },
            data: expect.objectContaining({ claimToken: "claim-a" }),
        });
        expect(messageTriggerJobModel.update).not.toHaveBeenCalled();
        expect(result.claimToken).toBe("claim-b");
    });

    it("claims a branch job through a global rule without widening the job branch fence", async () => {
        queryRaw.mockResolvedValueOnce([{ id: "job-1", claim_token: "claim-b" }]);

        await expect(repository.claimPendingWithRuleFence("job-1", "branch-1")).resolves.toBe("claim-b");

        const sqlText = getSqlText(queryRaw.mock.calls[0][0]).replace(/\s+/g, " ");
        expect(sqlText).toContain("rule.branch_id IS NULL");
        expect(sqlText).toContain("job.branch_id = ");
        expect(sqlText).not.toContain("job.branch_id IS NULL");
    });

    it("hasActiveJobsBefore uses updatedAt as the generation fence when a dedupe row is reactivated", async () => {
        messageTriggerJobModel.findFirst.mockResolvedValueOnce({ id: "job-1" }).mockResolvedValueOnce(null);

        await expect(repository.hasActiveJobsBefore("branch-1", "rule-1", now)).resolves.toBe(true);
        await expect(repository.hasActiveJobsBefore("branch-1", "rule-1", now)).resolves.toBe(false);
        expect(messageTriggerJobModel.findFirst).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                branchId: "branch-1",
                ruleId: "rule-1",
                status: { in: ["pending", "processing", "dispatching"] },
                updatedAt: { lt: now },
            },
            select: { id: true },
        });
    });

    it("hasNewerClientRuleSibling asks the database the complete uncapped question and selects only the id", async () => {
        messageTriggerJobModel.findFirst.mockResolvedValueOnce({ id: "job-2" }).mockResolvedValueOnce(null);
        const params = {
            branchId: "branch-1",
            clientId: 7,
            ruleId: "rule-1",
            recipientType: MessageTriggerRecipientType.CLIENT,
            excludeJobId: "job-1",
            createdAfter: now,
        };

        await expect(repository.hasNewerClientRuleSibling(params)).resolves.toBe(true);
        await expect(repository.hasNewerClientRuleSibling(params)).resolves.toBe(false);
        expect(messageTriggerJobModel.findFirst).toHaveBeenCalledTimes(2);
        expect(messageTriggerJobModel.findFirst).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                branchId: "branch-1",
                clientId: 7,
                ruleId: "rule-1",
                id: { not: "job-1" },
                employeeScheduleId: null,
                recipientType: MessageTriggerRecipientType.CLIENT,
                status: { in: ["pending", "processing", "dispatching", "sent"] },
                createdAt: { gt: now },
            },
            select: { id: true },
        });
        expect(messageTriggerJobModel.findMany).not.toHaveBeenCalled();
    });

    it("findDuePendingSystemScope filters out jobs with future nextAttemptAt and includes null/past", async () => {
        messageTriggerJobModel.findMany.mockResolvedValue([]);

        await repository.findDuePendingSystemScope(25);

        expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                status: "pending",
                scheduledFor: { lte: now },
                OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
            },
            orderBy: [
                { scheduledFor: "asc" },
                { createdAt: "asc" },
            ],
            take: 25,
        });
    });

    it("findUpcomingPendingByBranch keeps future, overdue, processing, and dispatching jobs visible", async () => {
        messageTriggerJobModel.findMany.mockResolvedValue([]);

        await repository.findUpcomingPendingByBranch("branch-1", 25);

        expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                branchId: "branch-1",
                status: { in: ["pending", "processing", "dispatching"] },
            },
            orderBy: { scheduledFor: "asc" },
            take: 25,
        });
    });

    it("findTerminalByBranch returns failed and canceled jobs newest first", async () => {
        messageTriggerJobModel.findMany.mockResolvedValue([]);

        await repository.findTerminalByBranch("branch-1", 25);

        expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                branchId: "branch-1",
                ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
                status: { in: ["failed", "canceled", "needs_setup"] },
            },
            orderBy: { updatedAt: "desc" },
            take: 25,
        });
    });

    it("findRecentUndeliveredByBranch scopes to branch and the failed/canceled since-window, newest first", async () => {
        const since = new Date("2026-07-08T00:00:00.000Z");
        const until = new Date("2026-07-09T00:00:00.000Z");
        messageTriggerJobModel.findMany.mockResolvedValue([
            createRow({
                id: "job-canceled",
                status: "canceled",
                canceledAt: new Date("2026-07-08T12:00:00.000Z"),
                cancelReason: "사용자가 발송을 취소함",
                updatedAt: new Date("2026-07-08T12:00:00.000Z"),
            }),
            createRow({
                id: "job-failed",
                status: "failed",
                cancelReason: "provider rejected",
                updatedAt: new Date("2026-07-08T13:00:00.000Z"),
            }),
        ]);

        const result = await repository.findRecentUndeliveredByBranch("branch-1", since, until, 25);

        // Deliberately scoped with objectContaining (not a canceledByUser
        // guard test — see the dedicated guard test below): branch scoping,
        // the failed/canceled status split, and the per-status since-window
        // (canceledAt for canceled rows, updatedAt for failed rows, since
        // there is no dedicated failedAt column) are what this test covers.
        expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith({
            where: expect.objectContaining({
                branchId: "branch-1",
                ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
                OR: [
                    { status: "canceled", canceledAt: { gte: since, lt: until } },
                    { status: "failed", updatedAt: { gte: since, lt: until } },
                    { status: "needs_setup", updatedAt: { gte: since, lt: until } },
                ],
            }),
            orderBy: { updatedAt: "desc" },
            take: 25,
        });
        expect(result.map((job) => job.status)).toEqual(["canceled", "failed"]);
        expect(result[0]?.cancelReason).toBe("사용자가 발송을 취소함");
        expect(result[1]?.cancelReason).toBe("provider rejected");
    });

    it("findRecentUndeliveredByBranch's guarded WHERE clause excludes a user-canceled row from the digest (canceledByUser guard)", async () => {
        const since = new Date("2026-07-08T00:00:00.000Z");
        const until = new Date("2026-07-09T00:00:00.000Z");
        messageTriggerJobModel.findMany.mockResolvedValue([]);

        await repository.findRecentUndeliveredByBranch("branch-1", since, until, 25);

        // Mutation-sensitive assertion, isolated from the shape test above:
        // a cancel the user pressed themselves must never be reported back
        // to them as a problem, so canceledByUser: false must always be
        // part of the WHERE clause. Deleting or weakening this line in the
        // implementation fails this test (and only this test — the shape
        // test above uses objectContaining and does not assert on this key).
        const [{ where }] = messageTriggerJobModel.findMany.mock.calls[0];
        expect(where.canceledByUser).toBe(false);
    });

    it("countRecentUndeliveredByBranch uses the same guarded half-open window", async () => {
        const since = new Date("2026-07-08T00:00:00.000Z");
        const until = new Date("2026-07-09T00:00:00.000Z");
        messageTriggerJobModel.count.mockResolvedValue(73);

        await expect(
            repository.countRecentUndeliveredByBranch("branch-1", since, until),
        ).resolves.toBe(73);
        expect(messageTriggerJobModel.count).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                branchId: "branch-1",
                ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
                canceledByUser: false,
                OR: [
                    { status: "canceled", canceledAt: { gte: since, lt: until } },
                    { status: "failed", updatedAt: { gte: since, lt: until } },
                    { status: "needs_setup", updatedAt: { gte: since, lt: until } },
                ],
            },
        });
    });

    it("findHistoryByBranch excludes internal intent rows before applying the history limit", async () => {
        messageTriggerJobModel.findMany.mockResolvedValue([]);

        await repository.findHistoryByBranch("branch-1", 25);

        expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                branchId: "branch-1",
                ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
            },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            take: 25,
        });
    });

    it("findHistoryPageByBranch uses current terminal status, UUID ordering, and cutoff log suppression", async () => {
        messageTriggerJobModel.findMany.mockResolvedValue([]);
        const snapshotAt = new Date("2026-07-09T00:00:00.123Z");
        const afterId = "00000000-0000-4000-8000-000000000042";

        await repository.findHistoryPageByBranch("branch-1", {
            snapshotAt,
            after: { source: "job", nativeId: afterId },
            limit: 11,
        });

        expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith({
            where: {
                branchId: "branch-1",
                ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
                status: { in: ["failed", "canceled", "needs_setup"] },
                logs: { none: { branchId: "branch-1", createdAt: { lte: snapshotAt } } },
                createdAt: { lte: snapshotAt },
                AND: [{ id: { lt: afterId } }],
            },
            orderBy: { id: "desc" },
            take: 11,
        });
    });

    describe("findClientHistoryPageByBranch", () => {
        const snapshotAt = new Date("2026-07-09T00:00:00.123Z");
        const afterId = "00000000-0000-4000-8000-000000000042";

        it("keeps the branch-history filters and adds the client, with no raw phone lookup when the client has no phone", async () => {
            messageTriggerJobModel.findMany.mockResolvedValue([]);

            await repository.findClientHistoryPageByBranch(
                "branch-1",
                { clientId: 7, phoneKey: null },
                { snapshotAt, after: { source: "job", nativeId: afterId }, limit: 11 },
            );

            expect(queryRaw).not.toHaveBeenCalled();
            expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith({
                where: {
                    branchId: "branch-1",
                    ruleId: { not: MESSAGE_AUTOMATION_INTENT_RULE_ID },
                    status: { in: ["failed", "canceled", "needs_setup"] },
                    logs: { none: { branchId: "branch-1", createdAt: { lte: snapshotAt } } },
                    createdAt: { lte: snapshotAt },
                    AND: [{ id: { lt: afterId } }, { clientId: 7 }],
                },
                orderBy: { id: "desc" },
                take: 11,
            });
        });

        it("pulls in unowned terminal jobs by normalised phone digits within the branch", async () => {
            queryRaw.mockResolvedValue([{ id: afterId }]);
            messageTriggerJobModel.findMany.mockResolvedValue([]);

            await repository.findClientHistoryPageByBranch(
                "branch-1",
                { clientId: 7, phoneKey: "01012345678" },
                { snapshotAt, after: null, limit: 11 },
            );

            expect(queryRaw).toHaveBeenCalledTimes(1);
            const sqlText = getSqlText(queryRaw.mock.calls[0][0]).replace(/\s+/g, " ");
            expect(sqlText).toContain("job.branch_id = ");
            expect(sqlText).toContain("job.client_id IS NULL");
            expect(sqlText).toContain("job.status IN ('failed', 'canceled', 'needs_setup')");
            expect(sqlText).toContain("COALESCE(job.recipient_phone, job.payload->>'recipientPhone')");
            expect(sqlText).toContain("'[^0-9]'");
            expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    branchId: "branch-1",
                    AND: [{ OR: [{ clientId: 7 }, { clientId: null, id: { in: [afterId] } }] }],
                }),
            }));
        });

        it("applies the continuation cursor and the already-logged exclusion before the phone-id limit", async () => {
            queryRaw.mockResolvedValue([]);
            messageTriggerJobModel.findMany.mockResolvedValue([]);

            await repository.findClientHistoryPageByBranch(
                "branch-1",
                { clientId: 7, phoneKey: "01012345678" },
                { snapshotAt, after: { source: "job", nativeId: afterId }, limit: 11 },
            );

            const sql = queryRaw.mock.calls[0][0] as { strings: string[]; values: unknown[] };
            const text = sql.strings.join("?").replace(/\s+/g, " ");
            expect(text).toContain("AND job.id < ?");
            expect(text).toContain("NOT EXISTS ( SELECT 1 FROM \"message_log\" AS log WHERE log.trigger_job_id = job.id");
            expect(text.indexOf("NOT EXISTS")).toBeLessThan(text.indexOf("LIMIT"));
            expect(sql.values).toContain(afterId);
            expect(sql.values[sql.values.length - 1]).toBe(11);
        });

        describe("an unowned phone match set larger than any fixed cap", () => {
            type FakeJob = ReturnType<typeof createRow> & { logged: boolean };
            const snapshot = new Date("2026-07-09T00:00:00.123Z");
            const phoneKey = "01012345678";

            // Rows stand in for terminal, unowned jobs that already match the client's phone;
            // the fake driver models only the clauses this fix is about (cursor, log exclusion, limit).
            const installFakeDatabase = (database: FakeJob[]) => {
                const byIdDesc = (a: FakeJob, b: FakeJob) => (a.id < b.id ? 1 : -1);
                queryRaw.mockImplementation(async (sql: { strings: string[]; values: unknown[] }) => {
                    const text = sql.strings.join("?");
                    let rows = database.filter((job) => job.clientId === null);
                    if (text.includes("job.id < ?")) {
                        const after = sql.values.find((v) => typeof v === "string" && v.startsWith("job-")) as string;
                        rows = rows.filter((job) => job.id < after);
                    }
                    if (text.includes("NOT EXISTS")) rows = rows.filter((job) => !job.logged);
                    const limit = sql.values[sql.values.length - 1] as number;
                    return rows.sort(byIdDesc).slice(0, limit).map((job) => ({ id: job.id }));
                });
                messageTriggerJobModel.findMany.mockImplementation(async (args: {
                    where: { logs?: unknown; AND: Array<Record<string, unknown>> };
                    take: number;
                }) => {
                    const matches = (job: FakeJob, clause: Record<string, unknown>): boolean => {
                        if ("OR" in clause) return (clause["OR"] as Array<Record<string, unknown>>).some((c) => matches(job, c));
                        if ("id" in clause) {
                            const id = clause["id"] as { lt?: string; in?: string[] };
                            if (id.lt !== undefined) return job.id < id.lt;
                            if (id.in) return id.in.includes(job.id);
                        }
                        if ("clientId" in clause && job.clientId !== clause["clientId"]) return false;
                        return true;
                    };
                    return database
                        .filter((job) => (args.where.logs ? !job.logged : true))
                        .filter((job) => args.where.AND.every((clause) => matches(job, clause)))
                        .sort(byIdDesc)
                        .slice(0, args.take);
                });
            };

            const jobRow = (id: string, logged: boolean): FakeJob => ({
                ...createRow({ id, clientId: null, status: "failed" }),
                logged,
            });

            it("returns the only unlogged job when 2,000 newer jobs already have a log", async () => {
                const logged = Array.from({ length: 2000 }, (_, i) => jobRow(`job-${String(i + 1).padStart(5, "0")}`, true));
                installFakeDatabase([jobRow("job-00000", false), ...logged]);

                const page = await repository.findClientHistoryPageByBranch(
                    "branch-1",
                    { clientId: 7, phoneKey },
                    { snapshotAt: snapshot, after: null, limit: 11 },
                );

                expect(page.map((job) => job.id)).toEqual(["job-00000"]);
            });

            it("walks 2,001 unlogged unowned jobs page by page without dropping the oldest", async () => {
                const all = Array.from({ length: 2001 }, (_, i) => jobRow(`job-${String(i).padStart(5, "0")}`, false));
                installFakeDatabase(all);

                const seen: string[] = [];
                let after: { source: "job"; nativeId: string } | null = null;
                for (let guard = 0; guard < 100; guard += 1) {
                    const rows: MessageTriggerJobEntity[] = await repository.findClientHistoryPageByBranch(
                        "branch-1",
                        { clientId: 7, phoneKey },
                        { snapshotAt: snapshot, after, limit: 51 },
                    );
                    const visible = rows.slice(0, 50);
                    seen.push(...visible.map((job) => job.id));
                    if (rows.length <= 50) break;
                    after = { source: "job", nativeId: visible[visible.length - 1]!.id };
                }

                expect(seen).toHaveLength(2001);
                expect(new Set(seen).size).toBe(2001);
                expect(seen[seen.length - 1]).toBe("job-00000");
            });
        });
    });

    it("upsertPending falls back to findUnique when the guarded update matches no row (sent row stays immutable)", async () => {
        queryRaw.mockResolvedValue([]);
        messageTriggerJobModel.findUnique.mockResolvedValue(createRow({
            status: "sent",
            sentAt: new Date("2026-07-09T00:01:00.000Z"),
            attempts: 2,
        }));

        const result = await repository.upsertPending(createJob());

        expect(queryRaw).toHaveBeenCalledTimes(1);
        const sqlText = getSqlText(queryRaw.mock.calls[0][0]);
        expect(sqlText).toMatch(
            /INSERT INTO "message_trigger_job" \([\s\S]*next_attempt_at,\s*claim_token,\s*updated_at[\s\S]*\)\s*VALUES/,
        );
        // branch_id is the ONLY uuid-cast parameter: rule_id is a text column and system rules
        // use non-uuid ids ("system:service_record_link") — casting it to uuid breaks the insert.
        expect(sqlText.match(/::uuid/g)).toHaveLength(1);
        expect(sqlText).toMatch(/0,\s*NULL,\s*NULL,\s*date_trunc\('milliseconds', clock_timestamp\(\)\)/);
        const normalizedSqlText = sqlText.replace(/\s+/g, " ");
        expect(normalizedSqlText).toContain('ON CONFLICT ("dedupe_key") DO UPDATE SET');
        expect(normalizedSqlText).toContain(
            'AND "message_trigger_job"."status" IN (\'pending\', \'canceled\')',
        );
        expect(messageTriggerJobModel.findUnique).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(), dedupeKey: "rule-1:client:1" },
        });
        expect(result.status).toBe("sent");
        expect(result.attempts).toBe(2);
    });

    it("upsertPending reactivates a canceled same-dedupe row with a DB generation timestamp", async () => {
        const job = createJob();
        const rebuiltAt = new Date("2026-07-09T00:00:00.123Z");
        queryRaw.mockResolvedValueOnce([{
            id: "job-1",
            branch_id: "branch-1",
            rule_id: "rule-1",
            status: "pending",
            scheduled_for: job.scheduledFor,
            attempts: 0,
            next_attempt_at: null,
            sent_at: null,
            canceled_at: null,
            cancel_reason: null,
            client_id: 1,
            employee_schedule_id: null,
            recipient_type: MessageTriggerRecipientType.CLIENT,
            recipient_phone: "01012345678",
            template_key: MessageTriggerTemplateKey.SERVICE_INFO,
            dedupe_key: job.dedupeKey,
            payload: job.payload,
            created_at: new Date("2026-07-01T00:00:00.000Z"),
            updated_at: rebuiltAt,
        }]);

        const result = await repository.upsertPending(job);

        expect(result.status).toBe("pending");
        expect(result.createdAt).toEqual(new Date("2026-07-01T00:00:00.000Z"));
        expect(result.updatedAt).toEqual(rebuiltAt);
        const sqlText = getSqlText(queryRaw.mock.calls[0][0]).replace(/\s+/g, " ");
        expect(sqlText).toContain("date_trunc('milliseconds', clock_timestamp())");
        expect(sqlText).toContain('AND "message_trigger_job"."status" IN (\'pending\', \'canceled\')');
    });

    it("does not resurrect a failed same-dedupe job after its message-log retry path takes ownership", async () => {
        queryRaw.mockResolvedValueOnce([]);
        messageTriggerJobModel.findUnique.mockResolvedValueOnce(createRow({
            status: "failed",
            attempts: 1,
            cancelReason: "provider rejected",
        }));

        const result = await repository.upsertPending(createJob());

        expect(result.status).toBe("failed");
        expect(result.attempts).toBe(1);
        const sqlText = getSqlText(queryRaw.mock.calls[0][0]).replace(/\s+/g, " ");
        expect(sqlText).toContain(
            'AND "message_trigger_job"."status" IN (\'pending\', \'canceled\')',
        );
    });

    it("upsertPending's guarded WHERE clause excludes a user-canceled row from resurrection (resurrection guard)", async () => {
        queryRaw.mockResolvedValueOnce([]);
        messageTriggerJobModel.findUnique.mockResolvedValueOnce(createRow({
            status: "canceled",
            canceledAt: new Date("2026-07-08T12:00:00.000Z"),
            cancelReason: "사용자가 발송을 취소함",
        }));

        const result = await repository.upsertPending(createJob());

        // The guarded UPDATE matches nothing, so the repository falls back to
        // reading the row as-is: it is still canceled, not resurrected to pending.
        expect(result.status).toBe("canceled");

        // Mutation-sensitive assertion: pins the guard's exact text so reverting or
        // weakening the clause fails this test. The rule may refresh pending rows and
        // reactivate internal cancellations, but failed rows belong exclusively to the
        // message-log retry path and must not become a second provider submission.
        const sqlText = getSqlText(queryRaw.mock.calls[0][0]).replace(/\s+/g, " ");
        expect(sqlText).toContain(
            "AND \"message_trigger_job\".\"status\" IN ('pending', 'canceled') "
            + "AND NOT (\"message_trigger_job\".\"status\" = 'canceled' AND \"message_trigger_job\".\"canceled_by_user\" = true)",
        );
    });

    it("promotes only an owned automatic scheduling marker to pending", async () => {
        const job = MessageTriggerJobEntity.create({
            branchId: "branch-1",
            ruleId: SERVICE_RECORD_LINK_RULE_ID,
            scheduledFor: new Date("2026-07-09T01:00:00.000Z"),
            clientId: 1,
            employeeScheduleId: 42,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            recipientPhone: "01012345678",
            templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            dedupeKey: `${SERVICE_RECORD_LINK_RULE_ID}:schedule:42:primary`,
            payload: {
                clientId: 1,
                clientName: "김산모",
                employeeId: 7,
                employeeName: "홍제공",
                memberId: "employee:7",
                recipientName: "홍제공",
                recipientPhone: "01012345678",
                buttonUrl: "https://mobile.test/service-record/efl_token",
                messageBody: "service record link",
                templateVariables: { serviceRecordUrl: "https://mobile.test/service-record/efl_token" },
            },
        });
        // rule lock, blocker scan (none), then the lease UPDATE
        queryRaw.mockResolvedValueOnce([{ id: SERVICE_RECORD_LINK_RULE_ID }]).mockResolvedValueOnce([]).mockResolvedValueOnce([{
            id: "claim-1",
            branch_id: "branch-1",
            rule_id: SERVICE_RECORD_LINK_RULE_ID,
            status: "pending",
            scheduled_for: job.scheduledFor,
            attempts: 0,
            next_attempt_at: null,
            sent_at: null,
            canceled_at: null,
            cancel_reason: null,
            client_id: job.clientId,
            employee_schedule_id: job.employeeScheduleId,
            recipient_type: job.recipientType,
            recipient_phone: job.recipientPhone,
            template_key: job.templateKey,
            dedupe_key: job.dedupeKey,
            payload: job.payload,
            created_at: new Date("2026-07-08T00:00:00.000Z"),
            updated_at: new Date("2026-07-09T00:00:00.123Z"),
        }]);

        const result = await repository.promoteAutomaticSchedulingClaim(
            "claim-1",
            "2026-07-09 00:00:00.123456+00",
            job,
        );

        expect(result).toMatchObject({
            id: "claim-1",
            status: "pending",
            ruleId: SERVICE_RECORD_LINK_RULE_ID,
            employeeScheduleId: 42,
        });
        const sqlText = getSqlText(queryRaw.mock.calls[2][0]).replace(/\s+/g, " ");
        expect(sqlText).toContain('UPDATE "message_trigger_job"');
        expect(sqlText).toContain("SET status = 'pending'");
        expect(sqlText).toContain("status = 'failed'");
        expect(sqlText).toContain("cancel_reason = ");
        expect(sqlText).toContain("canceled_by_user = false");
        expect(sqlText).toContain("updated_at = ");
        expect(sqlText).toContain("RETURNING *");
    });

    it("fails closed when an automatic scheduling claim version is stale", async () => {
        const job = MessageTriggerJobEntity.create({
            branchId: "branch-1",
            ruleId: SERVICE_RECORD_LINK_RULE_ID,
            scheduledFor: new Date("2026-07-09T01:00:00.000Z"),
            clientId: 1,
            employeeScheduleId: 42,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            recipientPhone: "01012345678",
            templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            dedupeKey: `${SERVICE_RECORD_LINK_RULE_ID}:schedule:42:primary`,
            payload: {
                clientId: 1,
                clientName: "김산모",
                employeeId: 7,
                employeeName: "홍제공",
                memberId: "employee:7",
                recipientName: "홍제공",
                recipientPhone: "01012345678",
                templateVariables: {},
            },
        });
        queryRaw.mockResolvedValueOnce([{ id: SERVICE_RECORD_LINK_RULE_ID }]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);

        await expect(repository.promoteAutomaticSchedulingClaim(
            "claim-1",
            "2026-07-09 00:00:00.123456+00",
            job,
        )).resolves.toBeNull();
        expect(messageTriggerJobModel.findUnique).not.toHaveBeenCalled();
        const sqlText = getSqlText(queryRaw.mock.calls[2][0]).replace(/\s+/g, " ");
        expect(sqlText).toContain("updated_at = ");
        expect(sqlText).toContain("dedupe_key = ");
        expect(sqlText).toContain("employee_schedule_id = ");
    });

    it("refuses to promote an automatic scheduling claim when another send appeared after the claim", async () => {
        const job = MessageTriggerJobEntity.create({
            branchId: "branch-1",
            ruleId: SERVICE_RECORD_LINK_RULE_ID,
            scheduledFor: new Date("2026-07-09T01:00:00.000Z"),
            clientId: 1,
            employeeScheduleId: 42,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            recipientPhone: "01012345678",
            templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            dedupeKey: `${SERVICE_RECORD_LINK_RULE_ID}:schedule:42:primary`,
            payload: {
                clientId: 1,
                memberId: "employee:7",
                recipientName: "홍제공",
                recipientPhone: "01012345678",
                templateVariables: {},
            },
        });
        queryRaw.mockResolvedValueOnce([{ id: SERVICE_RECORD_LINK_RULE_ID }]).mockResolvedValueOnce([{ id: "manual-1" }]);

        await expect(repository.promoteAutomaticSchedulingClaim(
            "claim-1",
            "2026-07-09 00:00:00.123456+00",
            job,
        )).resolves.toBeNull();

        // schedule advisory lock -> rule row -> blocker scan, and no lease UPDATE.
        expect(executeRaw).toHaveBeenCalledTimes(1);
        const lockSql = (executeRaw.mock.calls[0][0] as Prisma.Sql);
        expect(lockSql.sql).toContain("pg_advisory_xact_lock");
        expect(lockSql.values).toContain(`message-trigger-job-replace:${SERVICE_RECORD_LINK_RULE_ID}:42`);
        expect(queryRaw).toHaveBeenCalledTimes(2);
        const ruleSql = (queryRaw.mock.calls[0][0] as Prisma.Sql).sql.replace(/\s+/g, " ");
        expect(ruleSql).toContain('FROM "message_trigger_rule"');
        expect(ruleSql).toContain("FOR UPDATE");
        const blockerSql = (queryRaw.mock.calls[1][0] as Prisma.Sql).sql.replace(/\s+/g, " ");
        expect(blockerSql).toContain("blocker.id <> ");
        expect(blockerSql).toContain("'pending', 'processing', 'dispatching', 'sent'");
        expect(blockerSql).toContain("ORDER BY blocker.id FOR UPDATE");
    });

    it("upsertPendingForRuleGeneration locks and verifies the rule before writing the pending job", async () => {
        const job = createJob();
        const expectedUpdatedAt = new Date("2026-07-09T00:00:00.123Z");
        queryRaw
            .mockResolvedValueOnce([{
                id: "rule-1",
                branch_id: "branch-1",
                jobs_stale: false,
                updated_at: expectedUpdatedAt,
            }])
            .mockResolvedValueOnce([{
                id: "job-1",
                branch_id: "branch-1",
                rule_id: "rule-1",
                status: "pending",
                scheduled_for: job.scheduledFor,
                attempts: 0,
                next_attempt_at: null,
                sent_at: null,
                canceled_at: null,
                cancel_reason: null,
                client_id: 1,
                employee_schedule_id: null,
                recipient_type: MessageTriggerRecipientType.CLIENT,
                recipient_phone: job.recipientPhone,
                template_key: MessageTriggerTemplateKey.SERVICE_INFO,
                dedupe_key: job.dedupeKey,
                payload: job.payload,
                created_at: new Date("2026-07-01T00:00:00.000Z"),
                updated_at: expectedUpdatedAt,
            }]);

        const result = await repository.upsertPendingForRuleGeneration(
            job,
            expectedUpdatedAt,
            false,
        );

        expect(result?.status).toBe("pending");
        expect(queryRaw).toHaveBeenCalledTimes(2);
        expect(getSqlText(queryRaw.mock.calls[0][0])).toContain('FROM "message_trigger_rule"');
        expect(getSqlText(queryRaw.mock.calls[0][0])).toContain("FOR UPDATE");
        expect(getSqlText(queryRaw.mock.calls[1][0])).toContain('INSERT INTO "message_trigger_job"');
    });

    it.each([false, true])("keeps approval-canceled jobs inert on both upsert branches (preserveExisting=%s)", async (preserveExisting) => {
        const job = createJob();
        const generation = new Date("2026-07-09T00:00:00.123Z");
        const existing = createRow({ status: "canceled", cancelReason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON, canceledAt: now });
        messageTriggerJobModel.findUnique.mockResolvedValue(existing);
        queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
            if (sql.text.includes('FROM "message_trigger_rule"')) {
                return [{ id: job.ruleId, branch_id: job.branchId, jobs_stale: false, updated_at: generation }];
            }
            if (preserveExisting) {
                expect(sql.text).toContain('ON CONFLICT ("dedupe_key") DO NOTHING');
            } else {
                // The negative predicate must admit unrelated or NULL reasons.
                const fence = sql.text.match(/AND NOT \("message_trigger_job"\."status" = 'canceled' AND "message_trigger_job"\."cancel_reason" IS NOT DISTINCT FROM \$(\d+)\)/);
                expect(sql.values[Number(fence?.[1]) - 1]).toBe(existing.cancelReason);
            }
            return [];
        });

        for (let attempt = 0; attempt < 2; attempt++) {
            const result = await repository.upsertPendingForRuleGeneration(job, generation, false, preserveExisting);
            expect(result).toMatchObject({ id: existing.id, status: "canceled", cancelReason: existing.cancelReason, canceledAt: now });
        }
        expect(queryRaw).toHaveBeenCalledTimes(4);
    });

    it.each([null, "Client data changed"])("leaves %s cancellation recoverable in the replacement upsert", async (cancelReason) => {
        const row = createRow({ status: "canceled", cancelReason });
        queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
            const fence = sql.text.match(/"cancel_reason" IS NOT DISTINCT FROM \$(\d+)/);
            if (fence && row.cancelReason === sql.values[Number(fence[1]) - 1]) return [];
            row.status = "pending";
            row.cancelReason = null;
            return [];
        });
        messageTriggerJobModel.findUnique.mockResolvedValue(row);
        await expect(repository.upsertPending(createJob())).resolves.toMatchObject({ status: "pending", cancelReason: null });
    });

    it.each(["original key", "task retry", "legacy assignment"])("finds a terminal predecessor by %s before inserting a different key", async (mode) => {
        const job = createJob();
        const source = `${job.ruleId}:client:${job.clientId}:${job.recipientType}:`;
        const oldKey = `${source}${job.scheduledFor.toISOString()}`;
        job.dedupeKey = `${source}2026-07-09T02:00:00.000Z`;
        const commitDigest = "a".repeat(64);
        let expected: Prisma.message_trigger_jobWhereInput;
        if (mode === "legacy assignment") {
            job.employeeScheduleId = 10;
            job.payload.employeeId = 30;
            job.dedupeKey = `${job.ruleId}:schedule:10:employee:30:${job.recipientType}`;
            expected = { dedupeKey: { startsWith: source }, payload: { path: ["employeeId"], equals: 30 } };
        } else if (mode === "task retry") {
            job.payload.taskAutomationReference = { version: 1, actionId: "QA-action", taskId: "QA-task", taskRevision: 1,
                authorities: [], coverages: [], commitDigest };
            expected = { payload: { path: ["taskAutomationReference", "commitDigest"], equals: commitDigest } };
        } else {
            job.payload.catchUp = { originalScheduledFor: job.scheduledFor.toISOString(), batchId: "QA-batch", sequence: 1,
                intervalMinutes: 3, predecessorDedupeKey: null };
            expected = { dedupeKey: oldKey, payload: { path: ["catchUp", "originalScheduledFor"], equals: Prisma.AnyNull } };
        }
        const old = createRow({ status: "canceled", cancelReason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON, dedupeKey: oldKey });
        messageTriggerJobModel.findFirst.mockImplementation(async ({ where }: { where: Prisma.message_trigger_jobWhereInput }) => {
            expect(where).toMatchObject({ branchId: job.branchId, ruleId: job.ruleId, clientId: job.clientId, recipientType: job.recipientType,
                employeeScheduleId: job.employeeScheduleId, dedupeKey: { not: job.dedupeKey }, status: "canceled", cancelReason: old.cancelReason });
            expect(where.OR).toContainEqual(expected);
            return old;
        });
        await expect(repository.upsertPending(job)).resolves.toMatchObject({ status: "canceled", cancelReason: old.cancelReason, dedupeKey: oldKey });
        expect(queryRaw).not.toHaveBeenCalled();
    });

    it.each([
        {
            name: "a newer rule generation",
            ruleUpdatedAt: new Date("2026-07-09T00:00:00.124Z"),
            jobsStale: false,
            expectedUpdatedAt: new Date("2026-07-09T00:00:00.123Z"),
            expectedJobsStale: false,
        },
        {
            name: "an unexpected stale state",
            ruleUpdatedAt: new Date("2026-07-09T00:00:00.123Z"),
            jobsStale: true,
            expectedUpdatedAt: new Date("2026-07-09T00:00:00.123Z"),
            expectedJobsStale: false,
        },
    ])("does not write when upsertPendingForRuleGeneration loses $name", async ({
        ruleUpdatedAt,
        jobsStale,
        expectedUpdatedAt,
        expectedJobsStale,
    }) => {
        const job = createJob();
        queryRaw.mockResolvedValueOnce([{
            id: "rule-1",
            branch_id: "branch-1",
            jobs_stale: jobsStale,
            updated_at: ruleUpdatedAt,
        }]);

        await expect(repository.upsertPendingForRuleGeneration(
            job,
            expectedUpdatedAt,
            expectedJobsStale,
        )).resolves.toBeNull();

        expect(queryRaw).toHaveBeenCalledTimes(1);
        expect(messageTriggerJobModel.findUnique).not.toHaveBeenCalled();
    });

    it("cancelPendingForRuleGeneration locks the rule and applies only the requested pending context", async () => {
        const expectedUpdatedAt = new Date("2026-07-09T00:00:00.123Z");
        queryRaw
            .mockResolvedValueOnce([{
                id: "rule-1",
                branch_id: "branch-1",
                jobs_stale: false,
                updated_at: expectedUpdatedAt,
            }])
            .mockResolvedValueOnce([{ id: "job-1" }]);

        await expect(repository.cancelPendingForRuleGeneration(
            "branch-1",
            "rule-1",
            expectedUpdatedAt,
            false,
            "Client data changed",
            { clientId: 1 },
        )).resolves.toBe(1);

        expect(queryRaw).toHaveBeenCalledTimes(2);
        expect(getSqlText(queryRaw.mock.calls[0][0])).toContain('FROM "message_trigger_rule"');
        expect(getSqlText(queryRaw.mock.calls[0][0])).toContain("FOR UPDATE");
        const updateSql = getSqlText(queryRaw.mock.calls[1][0]);
        expect(updateSql).toContain('UPDATE "message_trigger_job"');
        expect(updateSql).toContain("status IN ('pending', 'processing')");
        expect(updateSql).not.toContain("needs_setup");
        expect(updateSql).toContain("client_id =");
        expect(updateSql).toContain("branch_id =");
        expect(updateSql).toContain("date_trunc('milliseconds', clock_timestamp())");
    });

    it.each(["all", "within_window"] as const)("opts into needs_setup supersession with %s", async (needsSetup) => {
        const updatedAt = new Date("2026-07-09T00:00:00.123Z");
        queryRaw.mockResolvedValueOnce([{ id: "rule-1", branch_id: "branch-1", jobs_stale: false, updated_at: updatedAt }])
            .mockResolvedValueOnce([{ id: "job-1" }]);
        await repository.cancelPendingForRuleGeneration("branch-1", "rule-1", updatedAt, false, "rebuild", { needsSetup });
        const sql = getSqlText(queryRaw.mock.calls[1][0]);
        expect(sql).toContain("status IN ('pending', 'processing') OR");
        expect(sql).toContain("status = 'needs_setup'");
        if (needsSetup === "within_window") {
            expect(sql).toContain("scheduled_for >");
            expect(sql).toContain("clock_timestamp()");
            expect(sql).toContain("interval '1 millisecond'");
            expect(queryRaw.mock.calls[1][0].values).toContain(24 * 60 * 60 * 1000);
        } else {
            expect(sql).not.toContain("scheduled_for >");
        }
    });

    it("reports the IDs returned by a stale quiet-hold candidate cancellation when requested", async () => {
        const updatedAt = new Date("2026-07-09T00:00:00.123Z");
        const scope = { clientId: 1, reportCanceledJobIds: true, exceptUnchangedJobs: [
            { id: "kept", recipientPhone: "010-0000-0001", scheduledFor: updatedAt, payload: {} },
            { id: "changed", recipientPhone: "010-0000-0002", scheduledFor: updatedAt, payload: {} },
        ] };
        queryRaw.mockResolvedValueOnce([{ id: "rule-1", branch_id: "branch-1", jobs_stale: false, updated_at: updatedAt }])
            .mockResolvedValueOnce([{ id: "kept" }, { id: "changed" }])
            .mockResolvedValueOnce([{ id: "changed" }, { id: "ordinary" }]);

        await expect(repository.cancelPendingForRuleGeneration(
            "branch-1", "rule-1", updatedAt, false, "Client data changed", scope,
        )).resolves.toEqual(["changed", "ordinary"]);
        expect(queryRaw).toHaveBeenCalledTimes(3);
    });

    it("locks the reviewed job ids in order between the rule lock and the cancel update", async () => {
        const updatedAt = new Date("2026-07-09T00:00:00.123Z");
        const exceptUnchangedJobs = ["job-2", "job-1"].map((id) => ({
            id, recipientPhone: "010-0000-0001", scheduledFor: updatedAt, payload: { recipientName: "Reviewed recipient" },
        }));
        queryRaw.mockResolvedValueOnce([{ id: "rule-1", branch_id: "branch-1", jobs_stale: false, updated_at: updatedAt }])
            .mockResolvedValue([{ id: "canceled-job" }]);

        await expect(repository.cancelPendingForRuleGeneration(
            "branch-1", "rule-1", updatedAt, false, "Client data changed", { clientId: 1, exceptUnchangedJobs },
        )).resolves.toBe(1);

        const statements = queryRaw.mock.calls.map(([statement]) => getSqlText(statement).replace(/\s+/g, " ").trim());
        expect(statements).toEqual([
            expect.stringMatching(/FROM "message_trigger_rule" .*FOR UPDATE$/),
            expect.stringMatching(/^SELECT id FROM "message_trigger_job" WHERE id IN\s*\(\s*,\s*\) ORDER BY id FOR NO KEY UPDATE$/),
            expect.stringMatching(/^UPDATE "message_trigger_job" /),
        ]);
        expect(queryRaw.mock.calls[1][0].values).toEqual(exceptUnchangedJobs.map(({ id }) => id));
    });

    it("adds a cancellation exception only for pending jobs that still match the reviewed state", async () => {
        const updatedAt = new Date("2026-07-09T00:00:00.123Z");
        const scope = { clientId: 1, preserveReceiptRecoveryChild: true, needsSetup: "within_window" } as const;
        const exceptUnchangedJobs = [
            { id: "kept-1", recipientPhone: "010-0000-0001", scheduledFor: new Date("2026-07-10T00:00:00.000Z"),
                payload: { recipientName: "Reviewed recipient" } },
            { id: "kept-2", recipientPhone: null, scheduledFor: new Date("2026-07-11T00:00:00.123Z"),
                payload: { recipientName: "Other reviewed recipient" } },
        ] as const;
        const cyclicPayload: Record<string, Prisma.JsonValue> = {};
        cyclicPayload["self"] = cyclicPayload;
        const unserializableJob = { ...exceptUnchangedJobs[0], id: "malformed-job", payload: cyclicPayload };
        queryRaw.mockResolvedValue([{ id: "canceled-job" }]);
        const cancelAndGetUpdate = async (
            cancellationScope: Parameters<typeof repository.cancelPendingForRuleGeneration>[5],
        ): Promise<Prisma.Sql> => {
            queryRaw.mockClear();
            queryRaw.mockResolvedValueOnce([{ id: "rule-1", branch_id: "branch-1", jobs_stale: false, updated_at: updatedAt }]);
            await expect(repository.cancelPendingForRuleGeneration(
                "branch-1", "rule-1", updatedAt, false, "Client data changed", cancellationScope,
            )).resolves.toBe(1);
            return queryRaw.mock.lastCall?.[0] as Prisma.Sql;
        };

        const withoutExceptions = await cancelAndGetUpdate(scope);
        expect(queryRaw).toHaveBeenCalledTimes(2);
        const withEmptyList = await cancelAndGetUpdate({ ...scope, exceptUnchangedJobs: [] });
        expect(queryRaw).toHaveBeenCalledTimes(2);
        const withExceptions = await cancelAndGetUpdate({ ...scope, exceptUnchangedJobs: [...exceptUnchangedJobs, unserializableJob] });
        const exceptionPredicate = /\s+AND\s+NOT\s*\(\s*id\s*=\s*AND\s+status\s*=\s*'pending'\s+AND\s+recipient_phone\s+IS\s+NOT\s+DISTINCT\s+FROM\s+AND\s+scheduled_for\s*=\s*AND\s+payload\s*=\s*::jsonb\s*\)/g;
        const originalSql = getSqlText(withoutExceptions);
        const exceptionSql = getSqlText(withExceptions);
        const normalizeSql = (sql: string) => sql.replace(/\s+/g, " ").trim();
        expect(originalSql.match(exceptionPredicate)).toBeNull();
        expect(getSqlText(withEmptyList)).toBe(originalSql);
        expect(withEmptyList.values).toEqual(withoutExceptions.values);
        expect(exceptionSql.match(exceptionPredicate) ?? []).toHaveLength(exceptUnchangedJobs.length);
        expect(normalizeSql(exceptionSql.replace(exceptionPredicate, " "))).toBe(normalizeSql(originalSql));
        expect(withExceptions.values).toEqual([
            ...withoutExceptions.values,
            ...exceptUnchangedJobs.flatMap(({ id, recipientPhone, scheduledFor, payload }) =>
                [id, recipientPhone, scheduledFor, JSON.stringify(payload)]),
        ]);
    });

    it.each([
        {
            name: "a delayed R1 generation",
            ruleUpdatedAt: new Date("2026-07-09T00:00:00.124Z"),
            jobsStale: false,
            expectedUpdatedAt: new Date("2026-07-09T00:00:00.123Z"),
            expectedJobsStale: false,
        },
        {
            name: "a rebuilt R2 rule after worker A cleared it",
            ruleUpdatedAt: new Date("2026-07-09T00:00:00.123Z"),
            jobsStale: false,
            expectedUpdatedAt: new Date("2026-07-09T00:00:00.123Z"),
            expectedJobsStale: true,
        },
    ])("cancelPendingForRuleGeneration does not touch jobs for $name", async ({
        ruleUpdatedAt,
        jobsStale,
        expectedUpdatedAt,
        expectedJobsStale,
    }) => {
        queryRaw.mockResolvedValueOnce([{
            id: "rule-1",
            branch_id: "branch-1",
            jobs_stale: jobsStale,
            updated_at: ruleUpdatedAt,
        }]);

        await expect(repository.cancelPendingForRuleGeneration(
            "branch-1",
            "rule-1",
            expectedUpdatedAt,
            expectedJobsStale,
            "stale worker",
        )).resolves.toBeNull();

        expect(queryRaw).toHaveBeenCalledTimes(1);
    });

    it("locks a provider-rejected source and creates one action-bound retry atomically", async () => {
        const source = MessageTriggerJobEntity.reconstitute(
            "job-1",
            "branch-1",
            "rule-1",
            "failed",
            new Date("2026-07-09T01:00:00.000Z"),
            null,
            null,
            "provider rejected",
            1,
            null,
            MessageTriggerRecipientType.CLIENT,
            "01012345678",
            MessageTriggerTemplateKey.SERVICE_INFO,
            "rule-1:client:1",
            {
                memberId: "1",
                recipientName: "홍길동",
                recipientPhone: "01012345678",
                templateVariables: { retrySafety: "provider-rejected" },
            },
            new Date("2026-07-08T00:00:00.000Z"),
            new Date("2026-07-08T01:00:00.000Z"),
            1,
            null,
        );
        const retry = MessageTriggerJobEntity.create({
            branchId: "branch-1",
            ruleId: "rule-1",
            scheduledFor: now,
            clientId: 1,
            recipientType: MessageTriggerRecipientType.CLIENT,
            recipientPhone: "01012345678",
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            dedupeKey: "agent-sms-retry:action-1",
            payload: source.payload,
        });
        const rawSource = {
            id: source.id,
            branch_id: source.branchId,
            rule_id: source.ruleId,
            status: source.status,
            scheduled_for: source.scheduledFor,
            attempts: source.attempts,
            next_attempt_at: source.nextAttemptAt,
            sent_at: source.sentAt,
            canceled_at: source.canceledAt,
            cancel_reason: source.cancelReason,
            client_id: source.clientId,
            employee_schedule_id: source.employeeScheduleId,
            recipient_type: source.recipientType,
            recipient_phone: source.recipientPhone,
            template_key: source.templateKey,
            dedupe_key: source.dedupeKey,
            payload: source.payload,
            created_at: source.createdAt,
            updated_at: source.updatedAt,
        };
        const txJob = createMockPrismaMessageTriggerJob();
        txJob.findUnique.mockResolvedValue(null);
        txJob.create.mockResolvedValue({
            ...createRow({ id: "retry-1", status: "pending", dedupeKey: retry.dedupeKey, payload: retry.payload }),
        });
        const order: string[] = [];
        const transaction = {
            $executeRaw: jest.fn().mockImplementation(async (sql: Prisma.Sql) => { order.push(sql.sql.replace(/\s+/g, " ").trim()); return 0; }),
            $queryRaw: jest.fn().mockResolvedValue([rawSource]),
            message_trigger_job: txJob,
        };
        let transactionOptions: unknown;
        (prisma.$transaction as jest.Mock).mockImplementationOnce(async (operation: (tx: unknown) => Promise<unknown>, options?: unknown) => {
            transactionOptions = options;
            return operation(transaction);
        });

        const snapshotHash = "snapshot-hash";
        await expect(repository.claimProviderRejectedForRetry(
            "branch-1",
            source.id,
            targetVersion(source, snapshotHash),
            snapshotHash,
            source,
            retry,
        )).resolves.toEqual({ kind: "claimed", job: expect.objectContaining({ id: "retry-1" }) });
        // The lock wait is bounded before any lock is taken, and the interactive
        // transaction outlives that bound.
        expect(order).toEqual(["SET LOCAL lock_timeout = '1s'"]);
        expect(transaction.$executeRaw.mock.invocationCallOrder[0]!).toBeLessThan(transaction.$queryRaw.mock.invocationCallOrder[0]!);
        expect(transactionOptions).toEqual({ timeout: 10_000 });
        // Rule row first, then the source job row: rule -> job -> retry INSERT.
        expect(transaction.$queryRaw).toHaveBeenCalledTimes(2);
        const ruleLock = (transaction.$queryRaw.mock.calls[0][0] as Prisma.Sql);
        expect(ruleLock.sql.replace(/\s+/g, " ")).toContain('FROM "message_trigger_rule" WHERE id IN (?) AND deleted_at IS NULL ORDER BY id FOR UPDATE');
        expect(ruleLock.values).toEqual(["rule-1"]);
        expect((transaction.$queryRaw.mock.calls[1][0] as Prisma.Sql).sql).toContain('FROM "message_trigger_job"');
        expect(txJob.create).toHaveBeenCalledTimes(1);
    });

    describe("claimProviderRejectedForRetry lock wait", () => {
        const source = MessageTriggerJobEntity.reconstitute(
            "job-1", "branch-1", "rule-1", "failed",
            new Date("2026-07-09T01:00:00.000Z"), null, null, "provider rejected", 1, null,
            MessageTriggerRecipientType.CLIENT, "01012345678", MessageTriggerTemplateKey.SERVICE_INFO,
            "rule-1:client:1",
            {
                memberId: "1",
                recipientName: "홍길동",
                recipientPhone: "01012345678",
                templateVariables: { retrySafety: "provider-rejected" },
            },
            new Date("2026-07-08T00:00:00.000Z"), new Date("2026-07-08T01:00:00.000Z"), 1, null,
        );
        const retry = MessageTriggerJobEntity.create({
            branchId: "branch-1",
            ruleId: "rule-1",
            scheduledFor: now,
            clientId: 1,
            recipientType: MessageTriggerRecipientType.CLIENT,
            recipientPhone: "01012345678",
            templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
            dedupeKey: "agent-sms-retry:action-lock",
            payload: source.payload,
        });
        const claimWith = async (failure: unknown) => {
            const transaction = {
                $executeRaw: jest.fn().mockResolvedValue(0),
                $queryRaw: jest.fn().mockRejectedValue(failure),
                message_trigger_job: createMockPrismaMessageTriggerJob(),
            };
            (prisma.$transaction as jest.Mock).mockImplementationOnce(async (operation: (tx: unknown) => Promise<unknown>) => operation(transaction));
            return {
                transaction,
                outcome: repository.claimProviderRejectedForRetry(
                    "branch-1", source.id, targetVersion(source, "snapshot-hash"), "snapshot-hash", source, retry,
                ),
            };
        };

        it("answers a lock wait past lock_timeout (P2010 / 55P03) as lock_timeout with nothing written", async () => {
            const failure = new Prisma.PrismaClientKnownRequestError("lock timeout", {
                code: "P2010", clientVersion: "test", meta: { code: "55P03", message: "canceling statement due to lock timeout" },
            });
            const { transaction, outcome } = await claimWith(failure);
            await expect(outcome).resolves.toEqual({ kind: "lock_timeout" });
            expect(transaction.message_trigger_job.create).not.toHaveBeenCalled();
        });

        it("does not turn an interactive-transaction timeout (P2028) into a definite outcome", async () => {
            const failure = new Prisma.PrismaClientKnownRequestError("transaction timeout", { code: "P2028", clientVersion: "test" });
            const { outcome } = await claimWith(failure);
            await expect(outcome).rejects.toBe(failure);
        });

        it("rethrows a P2010 that is not lock_not_available", async () => {
            const failure = new Prisma.PrismaClientKnownRequestError("deadlock", {
                code: "P2010", clientVersion: "test", meta: { code: "40P01" },
            });
            const { outcome } = await claimWith(failure);
            await expect(outcome).rejects.toBe(failure);
        });
    });

    it("findSentByRuleIdAndEmployeeScheduleId queries sent rows for the schedule", async () => {
        messageTriggerJobModel.findMany.mockResolvedValue([
            createRow({
                ruleId: "rule-employee",
                status: "sent",
                employeeScheduleId: 77,
            }),
        ]);

        const result = await repository.findSentByRuleIdAndEmployeeScheduleId("rule-employee", 77);

        expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                ruleId: "rule-employee",
                employeeScheduleId: 77,
                status: "sent",
            },
        });
        expect(result[0]?.status).toBe("sent");
    });

    it("cancelPendingByRuleId issues one batch updateMany with reason", async () => {
        messageTriggerJobModel.updateMany.mockResolvedValue({ count: 3 });

        await expect(repository.cancelPendingByRuleId("rule-1", "rule disabled")).resolves.toBe(3);

        expect(messageTriggerJobModel.updateMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(), ruleId: "rule-1", status: { in: ["pending", "processing"] } },
            data: {
                status: "canceled",
                canceledAt: now,
                cancelReason: "rule disabled",
                claimToken: null,
            },
        });
    });

    it("cancelPendingByClientContext cancels client and assignment jobs in one batch", async () => {
        messageTriggerJobModel.updateMany.mockResolvedValue({ count: 2 });

        await expect(
            repository.cancelPendingByClientContext("branch-1", 42, "Client deleted"),
        ).resolves.toBe(2);

        expect(messageTriggerJobModel.updateMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                branchId: "branch-1",
                status: { in: ["pending", "processing", "needs_setup"] },
                OR: [
                    { clientId: 42 },
                    { employeeSchedule: { is: { clientId: 42 } } },
                ],
            },
            data: {
                status: "canceled",
                canceledAt: now,
                cancelReason: "Client deleted",
                claimToken: null,
            },
        });
    });

    it("cancelOrphanedPending cancels legacy pending jobs whose relations were deleted", async () => {
        messageTriggerJobModel.updateMany.mockResolvedValue({ count: 2 });

        await expect(
            repository.cancelOrphanedPending("Related client or schedule deleted", "branch-1"),
        ).resolves.toBe(2);

        expect(messageTriggerJobModel.updateMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                branchId: "branch-1",
                status: { in: ["pending", "processing", "needs_setup"] },
                clientId: null,
                employeeScheduleId: null,
                NOT: [
                    { ruleId: { startsWith: "agent-sms:" } },
                    { ruleId: { startsWith: "system:manual-sms:" } },
                ],
            },
            data: {
                status: "canceled",
                canceledAt: now,
                cancelReason: "Related client or schedule deleted",
                claimToken: null,
            },
        });
    });

    it("findRecoverableOrphanedClientJobs returns pending and cleanup-canceled client jobs", async () => {
        messageTriggerJobModel.findMany.mockResolvedValue([]);

        await repository.findRecoverableOrphanedClientJobs("branch-1", 25);

        expect(messageTriggerJobModel.findMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                branchId: "branch-1",
                clientId: null,
                employeeScheduleId: null,
                recipientType: MessageTriggerRecipientType.CLIENT,
                NOT: { ruleId: { startsWith: "agent-sms:" } },
                OR: [
                    { status: "pending" },
                    {
                        status: "canceled",
                        cancelReason: {
                            in: ["Client deleted", "Related client or schedule deleted"],
                        },
                    },
                ],
            },
            orderBy: { createdAt: "asc" },
            take: 25,
        });
    });

    it("markOrphanedJobsReconciled records the replacement client", async () => {
        messageTriggerJobModel.updateMany.mockResolvedValue({ count: 2 });

        await expect(
            repository.markOrphanedJobsReconciled(["job-1", "job-2"], 42),
        ).resolves.toBe(2);

        expect(messageTriggerJobModel.updateMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                id: { in: ["job-1", "job-2"] },
                status: "canceled",
                clientId: null,
                employeeScheduleId: null,
            },
            data: {
                cancelReason: "Reconciled to replacement client:42",
            },
        });
    });

    it("cancelPendingOlderThan issues one batch updateMany scoped to old pending jobs", async () => {
        const cutoff = new Date("2026-07-08T00:00:00.000Z");
        messageTriggerJobModel.updateMany.mockResolvedValue({ count: 2 });

        await expect(
            repository.cancelPendingOlderThan("rule-1", cutoff, "승인 전 예정 시각 경과"),
        ).resolves.toBe(2);

        expect(messageTriggerJobModel.updateMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(),
                ruleId: "rule-1",
                status: { in: ["pending", "processing"] },
                scheduledFor: { lt: cutoff },
            },
            data: {
                status: "canceled",
                canceledAt: now,
                cancelReason: "승인 전 예정 시각 경과",
                claimToken: null,
            },
        });
    });

    it("cancelPendingByUser conditionally cancels a job scoped to id, branch, and pending status", async () => {
        messageTriggerJobModel.updateMany
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 });

        await expect(
            repository.cancelPendingByUser("job-1", "branch-1", "사용자가 발송을 취소함"),
        ).resolves.toBe(true);
        // A second call simulates the job no longer being pending (already sent,
        // currently processing, or already canceled) or belonging to another
        // branch: the conditional where clause matches nothing, so the method
        // reports failure instead of pretending success.
        await expect(
            repository.cancelPendingByUser("job-1", "branch-1", "사용자가 발송을 취소함"),
        ).resolves.toBe(false);

        expect(messageTriggerJobModel.updateMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(), id: "job-1", branchId: "branch-1", status: { in: ["pending", "processing"] } },
            data: {
                status: "canceled",
                canceledAt: now,
                cancelReason: "사용자가 발송을 취소함",
                canceledByUser: true,
                nextAttemptAt: null,
                claimToken: null,
            },
        });
    });

    it("cancelFailedServiceRecordLinkJobForPreBooking moves only a failed link job in the branch to a system pre-booking cancel", async () => {
        messageTriggerJobModel.updateMany
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 });

        await expect(repository.cancelFailedServiceRecordLinkJobForPreBooking("job-1", "branch-1")).resolves.toBe(true);
        // No row matched: not failed, another branch, another rule, or a live scheduling lease.
        await expect(repository.cancelFailedServiceRecordLinkJobForPreBooking("job-1", "branch-1")).resolves.toBe(false);

        expect(messageTriggerJobModel.updateMany).toHaveBeenCalledWith({
            where: {
                id: "job-1",
                branchId: "branch-1",
                status: "failed",
                ruleId: SERVICE_RECORD_LINK_RULE_ID,
                NOT: { cancelReason: SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON },
            },
            data: {
                status: "canceled",
                cancelReason: SERVICE_RECORD_LINK_PRE_BOOKING_REASON,
                canceledByUser: false,
                canceledAt: now,
                nextAttemptAt: null,
            },
        });
    });

    it("selects expired snapshot deadlines or legacy updatedAt+10min and preserves exact CAS clocks", async () => {
        queryRaw.mockResolvedValueOnce([]);
        const cutoff = new Date("2026-07-09T00:10:00.000Z");
        expect(await repository.findStaleProcessingSystemScope(cutoff, 10)).toEqual([]);
        const query = queryRaw.mock.calls[0][0] as Prisma.Sql;
        const sql = getSqlText(query);
        expect(sql).toContain("job.status IN ('processing', 'dispatching')");
        expect(sql).toContain("job.processing_deadline_at <=");
        expect(sql).toContain("job.processing_deadline_at IS NULL AND job.updated_at <=");
        expect(sql).toContain("job.updated_at::text AS exact_updated_at");
        expect(sql).toContain("job.processing_deadline_at::text AS exact_deadline");
        expect(query.values).toEqual(expect.arrayContaining([cutoff, new Date("2026-07-09T00:20:00.000Z"), 10]));
    });

    it("findByIdInBranch returns null when the id and branch do not both match", async () => {
        messageTriggerJobModel.findFirst.mockResolvedValueOnce(null);

        await expect(repository.findByIdInBranch("branch-1", "job-1")).resolves.toBeNull();

        expect(messageTriggerJobModel.findFirst).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(), id: "job-1", branchId: "branch-1" },
        });
    });

    it("findByIdInBranch resolves the row when the id and branch both match", async () => {
        messageTriggerJobModel.findFirst.mockResolvedValueOnce(createRow());

        const result = await repository.findByIdInBranch("branch-1", "job-1");

        expect(result?.id).toBe("job-1");
        expect(result?.branchId).toBe("branch-1");
    });

    it("update pins branchId into the claim-token updateMany where clause", async () => {
        const job = createJob();
        job.claimToken = "claim-a";
        messageTriggerJobModel.updateMany.mockResolvedValue({ count: 1 });
        messageTriggerJobModel.findUnique.mockResolvedValue(createRow({ claimToken: "claim-a" }));

        await repository.update(job);

        expect(messageTriggerJobModel.updateMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(), id: job.id, claimToken: "claim-a", branchId: "branch-1", status: { in: ["processing", "dispatching"] }, processingDeadlineAt: null },
            data: expect.any(Object),
        });
        expect(messageTriggerJobModel.findUnique).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(), id: job.id, branchId: "branch-1" },
        });
    });

    it("update pins branchId and excludes terminal rows when there is no claim token", async () => {
        const job = createJob();
        messageTriggerJobModel.updateMany.mockResolvedValue({ count: 1 });
        messageTriggerJobModel.findUnique.mockResolvedValue(createRow());

        await repository.update(job);

        expect(messageTriggerJobModel.updateMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(), id: job.id, branchId: "branch-1", status: { notIn: ["sent", "canceled"] } },
            data: expect.any(Object),
        });
    });

    it("update falls back to an id-only where and warns when the job has no branch", async () => {
        const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const job = createJob();
        job.branchId = null;
        messageTriggerJobModel.updateMany.mockResolvedValue({ count: 1 });
        messageTriggerJobModel.findUnique.mockResolvedValue(createRow({ branchId: null }));

        await repository.update(job);

        expect(messageTriggerJobModel.updateMany).toHaveBeenCalledWith({
            where: { ...ordinaryAutomationJobWhere(), id: job.id, status: { notIn: ["sent", "canceled"] } },
            data: expect.any(Object),
        });
        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining("message_trigger_job_null_branch_write"),
        );
        warnSpy.mockRestore();
    });
});

/**
 * `replacePendingJobsUnlessInFlight` against a small in-memory database that
 * evaluates the repository's real SQL (bound values and operators) and models
 * the row, rule and advisory locks the fence relies on, including lock-order
 * deadlock detection. The same races run against a real PostgreSQL in
 * `sb.message-trigger-job.manual-send-concurrency.spec.ts` (env-gated).
 */
describe("SbMessageTriggerJobRepository.replacePendingJobsUnlessInFlight (modelled row locks)", () => {
    const RULE_ID = SERVICE_RECORD_LINK_RULE_ID;
    const OTHER_RULE_ID = "system:another_rule";
    const SCHEDULE_ID = 10;
    const OTHER_SCHEDULE_ID = 11;
    const CANCEL_REASON = "Service record link rescheduled";
    const LIVE_STATUSES = ["pending", "processing", "dispatching"];

    type FakeRow = {
        id: string;
        status: string;
        ruleId: string;
        scheduleId: number | null;
        dedupeKey: string;
        claimToken: string | null;
        cancelReason: string | null;
        scheduledFor: Date;
        payload: unknown;
    };
    type Predicate = { column: string; op: string; value: unknown };
    type RawQuery = { text: string; values: unknown[] };

    const sqlText = (value: unknown): string => {
        const candidate = value as { strings?: string[]; text?: string };
        return (candidate.text ?? candidate.strings?.join("?") ?? String(value)).replace(/\s+/g, " ").trim();
    };

    /** Column comparisons the selectors bind as `$n`, read from the real rendered SQL. */
    const boundPredicates = (text: string, values: unknown[]): Predicate[] => (
        [...text.matchAll(/\b(rule_id|employee_schedule_id|id)\s*(=|<>)\s*\$(\d+)/g)]
            .map((match) => ({ column: match[1]!, op: match[2]!, value: values[Number(match[3]) - 1] }))
    );

    /**
     * A small in-memory database that evaluates the repository's real SQL
     * (bound values and operators, not fixed fixtures) and models the locking
     * the manual-send fence depends on: exclusive row locks held to transaction
     * end (job rows, rule rows for `FOR UPDATE`), the foreign-key KEY SHARE lock
     * an INSERT takes on the rule row (it conflicts with `FOR UPDATE`),
     * advisory transaction locks, deadlock detection (40P01), and READ COMMITTED
     * re-evaluation of a blocked statement's WHERE clause after the wait.
     */
    class FakeDatabase {
        readonly rows = new Map<string, FakeRow>();
        readonly rules = new Set<string>([RULE_ID, OTHER_RULE_ID]);
        private nextId = 1;
        private readonly locks = new Map<string, object>();
        private readonly keyShares = new Map<string, Set<object>>();
        private readonly waitingOn = new Map<object, object[]>();
        private readonly finished = new Map<object, { promise: Promise<void>; resolve: () => void }>();
        /** Runs while a replacement transaction holds its job row locks, before it writes. */
        afterRowLocks: (() => Promise<void>) | null = null;
        /** Runs while a claim holds the rule and job locks, before it commits. */
        beforeClaimCommit: (() => Promise<void>) | null = null;
        /** Real lock_timeout values are seconds; the model caps a wait at this so tests stay fast. */
        maxLockWaitMs = 25;
        /** `$transaction` options the repository asked for, in call order. */
        readonly transactionOptions: unknown[] = [];
        private readonly lockTimeouts = new WeakMap<object, number>();

        seed(status: string, overrides: Partial<FakeRow> = {}): FakeRow {
            const id = overrides.id ?? `job-${this.nextId++}`;
            const row: FakeRow = {
                id,
                status,
                ruleId: RULE_ID,
                scheduleId: SCHEDULE_ID,
                dedupeKey: `${overrides.ruleId ?? RULE_ID}:schedule:${overrides.scheduleId ?? SCHEDULE_ID}:primary:${id}`,
                claimToken: status === "processing" || status === "dispatching" ? `claim-${id}` : null,
                cancelReason: null,
                scheduledFor: new Date("2026-07-09T01:00:00.000Z"),
                payload: {},
                ...overrides,
            };
            this.rows.set(row.id, row);
            return row;
        }

        live(ruleId = RULE_ID, scheduleId = SCHEDULE_ID): FakeRow[] {
            return [...this.rows.values()].filter((row) => (
                LIVE_STATUSES.includes(row.status) && row.ruleId === ruleId && row.scheduleId === scheduleId
            ));
        }

        private done(owner: object) {
            let entry = this.finished.get(owner);
            if (!entry) {
                let resolve!: () => void;
                const promise = new Promise<void>((settled) => { resolve = settled; });
                entry = { promise, resolve };
                this.finished.set(owner, entry);
            }
            return entry;
        }

        private blockers(key: string, owner: object, mode: "exclusive" | "share"): object[] {
            const found: object[] = [];
            const holder = this.locks.get(key);
            if (holder && holder !== owner) found.push(holder);
            if (mode === "exclusive") {
                for (const sharer of this.keyShares.get(key) ?? []) if (sharer !== owner) found.push(sharer);
            }
            return found;
        }

        private reaches(from: object[], target: object, seen = new Set<object>()): boolean {
            for (const owner of from) {
                if (owner === target) return true;
                if (seen.has(owner)) continue;
                seen.add(owner);
                if (this.reaches(this.waitingOn.get(owner) ?? [], target, seen)) return true;
            }
            return false;
        }

        private async acquire(key: string, owner: object, mode: "exclusive" | "share" = "exclusive"): Promise<void> {
            for (;;) {
                const blockers = this.blockers(key, owner, mode);
                if (blockers.length === 0) break;
                if (this.reaches(blockers, owner)) {
                    this.waitingOn.delete(owner);
                    throw Object.assign(new Error("deadlock detected"), { code: "40P01" });
                }
                this.waitingOn.set(owner, blockers);
                const released = Promise.race(blockers.map((blocker) => this.done(blocker).promise));
                const limit = this.lockTimeouts.get(owner);
                if (limit === undefined) {
                    await released;
                    continue;
                }
                let timer: ReturnType<typeof setTimeout> | undefined;
                const outcome = await Promise.race([
                    released.then(() => "released" as const),
                    new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), Math.min(limit, this.maxLockWaitMs)); }),
                ]);
                clearTimeout(timer);
                if (outcome === "timeout") {
                    this.waitingOn.delete(owner);
                    // The shape Prisma gives a raw statement that PostgreSQL aborts with SQLSTATE 55P03.
                    throw new Prisma.PrismaClientKnownRequestError("canceling statement due to lock timeout", {
                        code: "P2010",
                        clientVersion: "test",
                        meta: { code: "55P03", message: "canceling statement due to lock timeout" },
                    });
                }
            }
            this.waitingOn.delete(owner);
            if (mode === "exclusive") {
                this.locks.set(key, owner);
            } else {
                const sharers = this.keyShares.get(key) ?? new Set<object>();
                sharers.add(owner);
                this.keyShares.set(key, sharers);
            }
        }

        /** A standalone transaction that holds the rule row lock until `commit()` (another writer, e.g. a rule normalization). */
        async holdRuleLock(ruleId = RULE_ID): Promise<{ commit: () => void }> {
            const owner = {};
            await this.acquire(`rule:${ruleId}`, owner);
            return { commit: () => this.releaseAll(owner) };
        }

        /** A standalone transaction that holds one job row lock; `commit(mutate)` applies `mutate` to the row, then releases. */
        async holdJobLock(id: string): Promise<{ commit: (mutate?: (row: FakeRow) => void) => void }> {
            const owner = {};
            await this.acquire(`job:${id}`, owner);
            return {
                commit: (mutate) => {
                    if (mutate) mutate(this.rows.get(id)!);
                    this.releaseAll(owner);
                },
            };
        }

        private releaseAll(owner: object): void {
            for (const [key, holder] of this.locks) if (holder === owner) this.locks.delete(key);
            for (const sharers of this.keyShares.values()) sharers.delete(owner);
            this.waitingOn.delete(owner);
            this.done(owner).resolve();
        }

        private toRaw(row: FakeRow) {
            return {
                id: row.id,
                branch_id: "branch-1",
                rule_id: row.ruleId,
                status: row.status,
                scheduled_for: row.scheduledFor,
                attempts: 0,
                next_attempt_at: null,
                sent_at: null,
                canceled_at: null,
                cancel_reason: row.cancelReason,
                client_id: 20,
                employee_schedule_id: row.scheduleId,
                recipient_type: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
                recipient_phone: "01011112222",
                template_key: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
                dedupe_key: row.dedupeKey,
                payload: row.payload,
                created_at: new Date("2026-07-01T00:00:00.000Z"),
                updated_at: new Date("2026-07-01T00:00:00.000Z"),
                claim_token: row.claimToken,
            };
        }

        /** One statement; `owner` holds any locks it takes until its transaction (or autocommit statement) ends. */
        private async statement(owner: object, query: unknown): Promise<unknown[]> {
            const text = sqlText(query);
            const { values } = query as RawQuery;
            if (text.includes("SET status = 'processing'")) {
                // Dispatcher claim: candidate read, then rule FOR UPDATE, then the job UPDATE.
                expect(text).toContain("AND job.status = 'pending'");
                expect(text).toContain("FOR UPDATE OF rule");
                const id = values.find((value) => typeof value === "string" && this.rows.has(value)) as string;
                const candidate = this.rows.get(id)!;
                if (candidate.status !== "pending") return [];
                await this.acquire(`rule:${candidate.ruleId}`, owner);
                await this.acquire(`job:${id}`, owner);
                const row = this.rows.get(id)!;
                // READ COMMITTED: re-evaluate the WHERE clause on the row's latest version.
                if (row.status !== "pending") return [];
                await this.beforeClaimCommit?.();
                row.status = "processing";
                row.cancelReason = null;
                row.claimToken = `claim-${id}`;
                return [{ id, claim_token: row.claimToken }];
            }
            if (text.includes('FROM "message_trigger_rule"') && text.includes("FOR UPDATE")) {
                const ruleId = boundPredicates(text, values).find((predicate) => predicate.column === "id" && predicate.op === "=")?.value;
                expect(typeof ruleId).toBe("string");
                await this.acquire(`rule:${ruleId as string}`, owner);
                return this.rules.has(ruleId as string) ? [{ id: ruleId }] : [];
            }
            if (text.startsWith("WITH locked AS") && text.includes("SET status = 'canceled'")) {
                // Cancel by rule + schedule: ONE statement that row-locks the cancellable jobs in id order, then updates them.
                expect(text).toContain("ORDER BY id FOR UPDATE");
                expect(text).toContain("AND job.status IN ('pending', 'processing', 'needs_setup')");
                const predicates = boundPredicates(text, values);
                for (const column of ["rule_id", "employee_schedule_id"]) {
                    expect(predicates.some((predicate) => predicate.column === column && predicate.op === "=")).toBe(true);
                }
                const statuses = /status IN \(([^)]*)\)/.exec(text)![1]!
                    .split(",").map((status) => status.trim().replace(/'/g, ""));
                const terminalKey = /dedupe_key = \$(\d+) AND \(status = 'canceled' AND cancel_reason IS NOT DISTINCT FROM \$(\d+)\)/.exec(text);
                const matches = (row: FakeRow) => (statuses.includes(row.status)
                    || (terminalKey && row.status === "canceled" && row.dedupeKey === values[Number(terminalKey[1]) - 1]
                        && row.cancelReason === values[Number(terminalKey[2]) - 1])) && predicates.every((predicate) => (
                    ((predicate.column === "rule_id" ? row.ruleId : row.scheduleId) === predicate.value) === (predicate.op === "=")
                ));
                const reason = values.find((value) => typeof value === "string" && !this.rows.has(value) && value.includes(" ")) as string;
                const locked: FakeRow[] = [];
                for (const candidate of [...this.rows.values()].filter(matches).sort((left, right) => left.id.localeCompare(right.id))) {
                    await this.acquire(`job:${candidate.id}`, owner);
                    locked.push(candidate);
                }
                const canceled: Array<{ id: string }> = [];
                for (const candidate of locked) {
                    // READ COMMITTED: the UPDATE re-checks its own status predicate on the latest row version.
                    const current = this.rows.get(candidate.id)!;
                    if (current.status !== "pending" && current.status !== "processing" && current.status !== "needs_setup") continue;
                    current.status = "canceled";
                    current.cancelReason = reason;
                    current.claimToken = null;
                    canceled.push({ id: current.id });
                }
                return canceled;
            }
            if (text.includes("status = 'dispatching'") && !text.includes("FOR UPDATE") && text.startsWith("SELECT id FROM")) {
                const predicates = boundPredicates(text, values);
                return [...this.rows.values()]
                    .filter((row) => row.status === "dispatching" && predicates.every((predicate) => (
                        ((predicate.column === "rule_id" ? row.ruleId : row.scheduleId) === predicate.value) === (predicate.op === "=")
                    )))
                    .sort((left, right) => left.id.localeCompare(right.id))
                    .map((row) => ({ id: row.id }));
            }
            if (text.includes("FOR UPDATE")) {
                const predicates = boundPredicates(text, values);
                // The selector must scope by rule AND schedule; dropping either would lock foreign rows.
                for (const column of ["rule_id", "employee_schedule_id"]) {
                    expect(predicates.some((predicate) => predicate.column === column && predicate.op === "=")).toBe(true);
                }
                const statuses = /status IN \(([^)]*)\)/.exec(text)![1]!
                    .split(",").map((status) => status.trim().replace(/'/g, ""));
                const columnOf = (row: FakeRow, column: string) => (column === "rule_id" ? row.ruleId : row.scheduleId);
                const terminalKey = /dedupe_key = \$(\d+) AND \(status = 'canceled' AND cancel_reason IS NOT DISTINCT FROM \$(\d+)\)/.exec(text);
                const matches = (row: FakeRow) => (statuses.includes(row.status)
                    || (terminalKey && row.status === "canceled" && row.dedupeKey === values[Number(terminalKey[1]) - 1]
                        && row.cancelReason === values[Number(terminalKey[2]) - 1])) && predicates.every((predicate) => (
                    (columnOf(row, predicate.column) === predicate.value) === (predicate.op === "=")
                ));
                const locked: FakeRow[] = [];
                for (const candidate of [...this.rows.values()].filter(matches).sort((left, right) => left.id.localeCompare(right.id))) {
                    await this.acquire(`job:${candidate.id}`, owner);
                    // Re-check after the lock wait, like PostgreSQL does.
                    const current = this.rows.get(candidate.id)!;
                    if (matches(current)) locked.push(current);
                }
                await this.afterRowLocks?.();
                return locked.map((row) => ({ id: row.id, status: row.status }));
            }
            if (text.includes("SET status = 'canceled'")) {
                expect(text).toContain("AND status IN ('pending', 'needs_setup')");
                const ids = values.filter((value) => typeof value === "string" && this.rows.has(value)) as string[];
                const canceled: Array<{ id: string }> = [];
                for (const id of ids) {
                    const row = this.rows.get(id)!;
                    if (row.status !== "pending" && row.status !== "needs_setup") continue;
                    row.status = "canceled";
                    row.cancelReason = values.find((value) => value === CANCEL_REASON) as string;
                    row.claimToken = null;
                    canceled.push({ id });
                }
                return canceled;
            }
            if (text.includes('INSERT INTO "message_trigger_job"')) {
                const [, ruleId, scheduledFor, , scheduleId, , , , dedupeKey, payload] = values;
                // The foreign key takes a KEY SHARE lock on the rule row, which waits behind a FOR UPDATE holder.
                await this.acquire(`rule:${ruleId as string}`, owner, "share");
                expect(this.rules.has(ruleId as string)).toBe(true);
                const row = this.seed("pending", {
                    id: `new-${this.nextId}`,
                    ruleId: ruleId as string,
                    scheduleId: scheduleId as number,
                    dedupeKey: dedupeKey as string,
                    scheduledFor: scheduledFor as Date,
                    payload: JSON.parse(payload as string),
                });
                return [this.toRaw(row)];
            }
            throw new Error(`Unmodelled statement: ${text}`);
        }

        asPrisma(): PrismaService {
            const transactionClient = (owner: object) => ({
                $executeRaw: async (query: unknown) => {
                    const text = sqlText(query);
                    const timeout = /SET LOCAL lock_timeout = '(\d+)(ms|s)'/.exec(text);
                    if (timeout) {
                        // Must be a literal in the SQL text, not a bound parameter (SET does not take parameters).
                        expect((query as RawQuery).values).toEqual([]);
                        this.lockTimeouts.set(owner, Number(timeout[1]) * (timeout[2] === "s" ? 1000 : 1));
                        return 0;
                    }
                    expect(text).toContain("pg_advisory_xact_lock");
                    await this.acquire(`advisory:${String((query as RawQuery).values[0])}`, owner);
                    return 1;
                },
                $queryRaw: (query: unknown) => this.statement(owner, query),
            });
            return {
                $queryRaw: async (query: unknown) => {
                    const owner = {};
                    try {
                        return await this.statement(owner, query);
                    } finally {
                        this.releaseAll(owner);
                    }
                },
                $transaction: async (work: (transaction: unknown) => Promise<unknown>, options?: unknown) => {
                    this.transactionOptions.push(options);
                    const owner = {};
                    try {
                        return await work(transactionClient(owner));
                    } finally {
                        this.releaseAll(owner);
                    }
                },
            } as unknown as PrismaService;
        }
    }

    const manualJob = (suffix: string) => MessageTriggerJobEntity.create({
        branchId: "branch-1",
        ruleId: RULE_ID,
        scheduledFor: new Date("2026-07-09T02:00:00.000Z"),
        clientId: 20,
        employeeScheduleId: SCHEDULE_ID,
        recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
        recipientPhone: "01011112222",
        templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
        dedupeKey: `${RULE_ID}:schedule:${SCHEDULE_ID}:primary:manual:${suffix}`,
        payload: {
            memberId: "employee:30",
            recipientName: "제공인력",
            recipientPhone: "01011112222",
            templateVariables: {},
        },
    });

    let database: FakeDatabase;
    let repository: SbMessageTriggerJobRepository;

    beforeEach(() => {
        database = new FakeDatabase();
        repository = new SbMessageTriggerJobRepository(database.asPrisma());
    });

    it.each(["dispatching", "processing"])("refuses and writes nothing when a %s job already exists", async (status) => {
        const original = database.seed(status);

        const result = await repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);

        expect(result).toEqual({ kind: "in_flight", inFlightJobIds: [original.id] });
        expect(database.rows.size).toBe(1);
        expect(original.status).toBe(status);
        expect(original.cancelReason).toBeNull();
    });

    it("protects a permission-canceled replacement key and leaves pending siblings untouched", async () => {
        const job = manualJob("a");
        database.seed("canceled", { dedupeKey: job.dedupeKey, cancelReason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON });
        database.seed("pending");
        const before = structuredClone([...database.rows]);
        const afterReplace = jest.fn();

        await expect(repository.replacePendingJobsUnlessInFlight(job, CANCEL_REASON, {}, afterReplace)).resolves.toEqual({ kind: "protected" });
        expect([...database.rows]).toEqual(before);
        expect(afterReplace).not.toHaveBeenCalled();
    });

    it("also refuses when the in-flight job sits next to a pending one, leaving the pending one untouched", async () => {
        const pending = database.seed("pending");
        const dispatching = database.seed("dispatching");

        const result = await repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);

        expect(result).toMatchObject({ kind: "in_flight", inFlightJobIds: [dispatching.id] });
        expect(pending.status).toBe("pending");
        expect(database.rows.size).toBe(2);
    });

    it("cancels pending jobs and enqueues exactly one replacement in the same transaction", async () => {
        const first = database.seed("pending");
        const second = database.seed("pending");
        database.seed("sent");

        const result = await repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);

        expect(result.kind).toBe("replaced");
        if (result.kind !== "replaced") return;
        expect([...result.canceledJobIds].sort()).toEqual([first.id, second.id].sort());
        expect(first).toMatchObject({ status: "canceled", cancelReason: CANCEL_REASON, claimToken: null });
        expect(second.status).toBe("canceled");
        expect(result.job.status).toBe("pending");
        expect(database.live().map((row) => row.id)).toEqual([result.job.id]);
    });

    it("supersedes needs_setup under the schedule fence without treating it as in flight", async () => {
        const waiting = database.seed("needs_setup");
        const result = await repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);
        expect(result.kind).toBe("replaced");
        expect(waiting.status).toBe("canceled");
    });

    it("only looks at this schedule and this rule: other schedules' and other rules' jobs neither block nor get cancelled", async () => {
        const otherScheduleInFlight = database.seed("dispatching", { scheduleId: OTHER_SCHEDULE_ID });
        const otherScheduleProcessing = database.seed("processing", { scheduleId: OTHER_SCHEDULE_ID });
        const otherRulePending = database.seed("pending", { ruleId: OTHER_RULE_ID });
        const own = database.seed("pending");

        const result = await repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);

        expect(result.kind).toBe("replaced");
        if (result.kind !== "replaced") return;
        expect(result.canceledJobIds).toEqual([own.id]);
        expect(own.status).toBe("canceled");
        expect(otherScheduleInFlight.status).toBe("dispatching");
        expect(otherScheduleProcessing.status).toBe("processing");
        expect(otherRulePending).toMatchObject({ status: "pending", cancelReason: null });
        expect(database.live()).toHaveLength(1);
    });

    it("refuses on this schedule's in-flight job and leaves other schedules' pending jobs alone", async () => {
        const own = database.seed("dispatching");
        const otherSchedulePending = database.seed("pending", { scheduleId: OTHER_SCHEDULE_ID });

        const result = await repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);

        expect(result).toEqual({ kind: "in_flight", inFlightJobIds: [own.id] });
        expect(otherSchedulePending.status).toBe("pending");
        expect(database.rows.size).toBe(2);
    });

    it("enqueues the replacement when nothing is live", async () => {
        const result = await repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);

        expect(result.kind).toBe("replaced");
        expect(database.live()).toHaveLength(1);
    });

    it("takes the advisory lock, then the rule row, then row-locks the live jobs, then cancels, then inserts", async () => {
        const calls: string[] = [];
        const inner = database.asPrisma();
        const spied = {
            $transaction: (work: (transaction: unknown) => Promise<unknown>, options?: { timeout?: number }) => inner.$transaction(async (transaction) => {
                const client = transaction as { $queryRaw: (q: unknown) => unknown; $executeRaw: (q: unknown) => unknown };
                return work({
                    $executeRaw: (query: unknown) => { calls.push(sqlText(query)); return client.$executeRaw(query); },
                    $queryRaw: (query: unknown) => { calls.push(sqlText(query)); return client.$queryRaw(query); },
                });
            }, options),
        } as unknown as PrismaService;
        database.seed("pending");

        await new SbMessageTriggerJobRepository(spied).replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);

        expect(calls).toEqual([
            expect.stringContaining("SET LOCAL lock_timeout = '1s'"),
            expect.stringContaining("pg_advisory_xact_lock"),
            expect.stringMatching(/FROM "message_trigger_rule".*FOR UPDATE/),
            expect.stringMatching(/FROM "message_trigger_job".*FOR UPDATE/),
            expect.stringContaining("SET status = 'canceled'"),
            expect.stringContaining('INSERT INTO "message_trigger_job"'),
        ]);
    });

    describe("a dispatcher claim racing the manual replacement", () => {
        it("claim committed first: the replacement is refused and no second job exists", async () => {
            const original = database.seed("pending");

            const claimToken = await repository.claimPendingWithRuleFence(original.id, "branch-1");
            original.status = "dispatching"; // scheduler advanced to the irreversible provider authorization
            const result = await repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);

            expect(claimToken).toBe(`claim-${original.id}`);
            expect(result.kind).toBe("in_flight");
            expect(database.live().map((row) => row.id)).toEqual([original.id]);
            expect(database.rows.size).toBe(1);
        });

        it("claim holds the row lock when the replacement starts: the replacement waits, then refuses", async () => {
            const original = database.seed("pending");
            let claimIsHoldingLock!: () => void;
            const lockHeld = new Promise<void>((resolve) => { claimIsHoldingLock = resolve; });
            let letClaimCommit!: () => void;
            const commitGate = new Promise<void>((resolve) => { letClaimCommit = resolve; });
            database.beforeClaimCommit = async () => { claimIsHoldingLock(); await commitGate; };

            const claim = repository.claimPendingWithRuleFence(original.id, "branch-1");
            await lockHeld;
            const replacement = repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);
            await Promise.resolve();
            letClaimCommit();
            const [claimToken, result] = await Promise.all([claim, replacement]);

            expect(claimToken).not.toBeNull();
            expect(result).toEqual({ kind: "in_flight", inFlightJobIds: [original.id] });
            expect(original.status).toBe("processing");
            expect(database.rows.size).toBe(1);
        });

        it("replacement holds its locks when the claim starts: the claim waits at the rule lock, loses against the canceled row, no deadlock", async () => {
            const original = database.seed("pending");
            let replacementHoldsLocks!: () => void;
            const locksHeld = new Promise<void>((resolve) => { replacementHoldsLocks = resolve; });
            let letReplacementWrite!: () => void;
            const writeGate = new Promise<void>((resolve) => { letReplacementWrite = resolve; });
            database.afterRowLocks = async () => { replacementHoldsLocks(); await writeGate; };

            const replacement = repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);
            await locksHeld;
            const claim = repository.claimPendingWithRuleFence(original.id, "branch-1");
            await Promise.resolve();
            letReplacementWrite();
            const [result, claimToken] = await Promise.all([replacement, claim]);

            expect(result.kind).toBe("replaced");
            expect(claimToken).toBeNull();
            expect(original.status).toBe("canceled");
            expect(database.live()).toHaveLength(1);
            expect(database.live()[0]!.status).toBe("pending");
        });
    });

    it("two concurrent manual sends never leave two live jobs", async () => {
        database.seed("pending");

        const results = await Promise.all([
            repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON),
            repository.replacePendingJobsUnlessInFlight(manualJob("b"), CANCEL_REASON),
        ]);

        expect(results.map((result) => result.kind)).toEqual(["replaced", "replaced"]);
        expect(database.live()).toHaveLength(1);
    });

    it("two concurrent manual sends with nothing live yet still leave exactly one live job", async () => {
        await Promise.all([
            repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON),
            repository.replacePendingJobsUnlessInFlight(manualJob("b"), CANCEL_REASON),
        ]);

        expect(database.live()).toHaveLength(1);
    });

    describe("lock timeout", () => {
        it("asks for a 1s lock_timeout before any lock and a 10s interactive-transaction timeout", async () => {
            await repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);

            expect(database.transactionOptions).toEqual([{ timeout: 10_000 }]);
        });

        it.each([
            ["the rule row lock", () => database.holdRuleLock()],
            ["a live job row lock", async () => database.holdJobLock(database.seed("pending").id)],
        ])("returns lock_timeout and writes nothing when %s is held past lock_timeout", async (_label, hold) => {
            const holder = await hold();
            const before = database.rows.size;

            const result = await repository.replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON);
            holder.commit();

            expect(result).toEqual({ kind: "lock_timeout" });
            expect(database.rows.size).toBe(before);
            expect(database.live().every((row) => row.status === "pending")).toBe(true);
            // Nothing is left locked: the same send now goes through.
            expect((await repository.replacePendingJobsUnlessInFlight(manualJob("b"), CANCEL_REASON)).kind).toBe("replaced");
        });

        it("does not turn other failures into lock_timeout", async () => {
            const failing = {
                $transaction: async () => { throw Object.assign(new Error("deadlock detected"), { code: "40P01" }); },
            } as unknown as PrismaService;
            await expect(new SbMessageTriggerJobRepository(failing).replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON))
                .rejects.toThrow("deadlock detected");

            const otherCode = {
                $transaction: async () => {
                    throw new Prisma.PrismaClientKnownRequestError("other", { code: "P2010", clientVersion: "test", meta: { code: "40P01" } });
                },
            } as unknown as PrismaService;
            await expect(new SbMessageTriggerJobRepository(otherCode).replacePendingJobsUnlessInFlight(manualJob("a"), CANCEL_REASON))
                .rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
        });
    });

    describe("cancelPendingByRuleAndEmployeeSchedule", () => {
        it("cancels this schedule's pending and processing jobs in one statement and reports dispatching ones untouched", async () => {
            const pending = database.seed("pending");
            const waiting = database.seed("needs_setup");
            const processing = database.seed("processing");
            const dispatching = database.seed("dispatching");
            const sent = database.seed("sent");
            const otherSchedule = database.seed("pending", { scheduleId: OTHER_SCHEDULE_ID });
            const otherRule = database.seed("pending", { ruleId: OTHER_RULE_ID });

            const result = await repository.cancelPendingByRuleAndEmployeeSchedule(RULE_ID, SCHEDULE_ID, "Service record access revoked");

            expect([...result.canceledJobIds].sort()).toEqual([pending.id, processing.id, waiting.id].sort());
            expect(waiting).toMatchObject({ status: "canceled", cancelReason: "Service record access revoked", claimToken: null });
            expect(result.inFlightJobIds).toEqual([dispatching.id]);
            expect(pending).toMatchObject({ status: "canceled", cancelReason: "Service record access revoked", claimToken: null });
            expect(processing).toMatchObject({ status: "canceled", cancelReason: "Service record access revoked", claimToken: null });
            expect(dispatching).toMatchObject({ status: "dispatching", cancelReason: null, claimToken: `claim-${dispatching.id}` });
            expect(sent.status).toBe("sent");
            expect(otherSchedule.status).toBe("pending");
            expect(otherRule.status).toBe("pending");
        });

        it("runs as one autocommit statement plus one read: no interactive transaction, no advisory or rule lock, no lock_timeout", async () => {
            database.seed("pending");
            const statements: string[] = [];
            const inner = database.asPrisma();
            const spied = {
                $transaction: jest.fn(),
                $executeRaw: jest.fn(),
                $queryRaw: (query: unknown) => { statements.push(sqlText(query)); return (inner as unknown as { $queryRaw: (q: unknown) => Promise<unknown> }).$queryRaw(query); },
            } as unknown as PrismaService;

            await new SbMessageTriggerJobRepository(spied).cancelPendingByRuleAndEmployeeSchedule(RULE_ID, SCHEDULE_ID, "reason x");

            expect(statements).toHaveLength(2);
            expect(statements[0]).toMatch(/^WITH locked AS .*ORDER BY id FOR UPDATE.*UPDATE "message_trigger_job" AS job SET status = 'canceled'/);
            expect(statements[1]).toContain("status = 'dispatching'");
            expect(statements.join(" ")).not.toContain("message_trigger_rule");
            expect(statements.join(" ")).not.toContain("advisory");
            expect((spied as unknown as { $transaction: jest.Mock }).$transaction).not.toHaveBeenCalled();
            expect((spied as unknown as { $executeRaw: jest.Mock }).$executeRaw).not.toHaveBeenCalled();
        });

        it("a job the dispatcher moves to dispatching while the cancel waits for its row lock is skipped and reported, never overwritten", async () => {
            const job = database.seed("processing");
            const authorization = await database.holdJobLock(job.id);

            const cancel = repository.cancelPendingByRuleAndEmployeeSchedule(RULE_ID, SCHEDULE_ID, "reason x");
            await Promise.resolve();
            authorization.commit((row) => { row.status = "dispatching"; });
            const result = await cancel;

            expect(result).toEqual({ canceledJobIds: [], inFlightJobIds: [job.id] });
            expect(job).toMatchObject({ status: "dispatching", cancelReason: null, claimToken: `claim-${job.id}` });
        });

        it("a claim that holds the locks when the cancel starts: the cancel waits, then cancels the processing job and clears its token", async () => {
            const original = database.seed("pending");
            let claimHoldsLocks!: () => void;
            const locksHeld = new Promise<void>((resolve) => { claimHoldsLocks = resolve; });
            let letClaimCommit!: () => void;
            const commitGate = new Promise<void>((resolve) => { letClaimCommit = resolve; });
            database.beforeClaimCommit = async () => { claimHoldsLocks(); await commitGate; };

            const claim = repository.claimPendingWithRuleFence(original.id, "branch-1");
            await locksHeld;
            const cancel = repository.cancelPendingByRuleAndEmployeeSchedule(RULE_ID, SCHEDULE_ID, "reason x");
            await Promise.resolve();
            letClaimCommit();
            const [claimToken, result] = await Promise.all([claim, cancel]);

            expect(claimToken).not.toBeNull();
            expect(result).toEqual({ canceledJobIds: [original.id], inFlightJobIds: [] });
            expect(original).toMatchObject({ status: "canceled", claimToken: null });
        });

        it("cancel first: the dispatcher claim loses against the canceled row", async () => {
            const original = database.seed("pending");

            await repository.cancelPendingByRuleAndEmployeeSchedule(RULE_ID, SCHEDULE_ID, "reason x");

            expect(await repository.claimPendingWithRuleFence(original.id, "branch-1")).toBeNull();
            expect(original.status).toBe("canceled");
        });

        it("ignores jobs of another schedule or rule even when they are the only ones in flight", async () => {
            database.seed("dispatching", { scheduleId: OTHER_SCHEDULE_ID });
            database.seed("dispatching", { ruleId: OTHER_RULE_ID });

            const result = await repository.cancelPendingByRuleAndEmployeeSchedule(RULE_ID, SCHEDULE_ID, "reason x");

            expect(result).toEqual({ canceledJobIds: [], inFlightJobIds: [] });
        });
    });

    it("refuses a reserved internal record and a job without a schedule scope", async () => {
        const reserved = manualJob("a");
        Object.assign(reserved, { ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID });
        await expect(repository.replacePendingJobsUnlessInFlight(reserved, CANCEL_REASON))
            .rejects.toThrow("Internal automation records are not delivery jobs");

        const unscoped = manualJob("b");
        unscoped.employeeScheduleId = null;
        await expect(repository.replacePendingJobsUnlessInFlight(unscoped, CANCEL_REASON))
            .rejects.toThrow("employee schedule scope");
    });
});

/**
 * Statement-shape checks for the b5 cancel/fence additions. The races those
 * statements close are proven on a real PostgreSQL in
 * `sb.message-trigger-job.manual-send-concurrency.spec.ts` (env-gated).
 */
describe("SbMessageTriggerJobRepository b5 cancel races (statement shape)", () => {
    const RULE_ID = SERVICE_RECORD_LINK_RULE_ID;
    const flat = (value: unknown): string => {
        const candidate = value as { strings?: string[]; text?: string };
        return (candidate.text ?? candidate.strings?.join("?") ?? String(value)).replace(/\s+/g, " ").trim();
    };

    const spyPrisma = (rows: (sql: string) => unknown[] = () => []) => {
        const statements: string[] = [];
        const client = {
            $queryRaw: jest.fn(async (query: unknown) => { statements.push(flat(query)); return rows(flat(query)); }),
            $executeRaw: jest.fn(async (query: unknown) => { statements.push(flat(query)); return 1; }),
        };
        const transaction = jest.fn(async (work: (tx: typeof client) => Promise<unknown>, options?: unknown) => {
            statements.push(`BEGIN ${JSON.stringify(options)}`);
            return work(client);
        });
        return { statements, prisma: { ...client, $transaction: transaction } as unknown as PrismaService, transaction };
    };

    describe("cancelProcessingClaim", () => {
        it("is one status- and token-predicated UPDATE, not a read-then-write", async () => {
            const { statements, prisma, transaction } = spyPrisma(() => [{ id: "job-1" }]);

            await expect(new SbMessageTriggerJobRepository(prisma).cancelProcessingClaim("job-1", "token-1", "Client data changed"))
                .resolves.toBe(true);

            expect(statements).toHaveLength(1);
            expect(statements[0]).toMatch(/^UPDATE "message_trigger_job" SET status = 'canceled'.*claim_token = NULL/);
            expect(statements[0]).toMatch(/AND status = 'processing' AND claim_token = \$\d+ RETURNING id$/);
            expect(transaction).not.toHaveBeenCalled();
        });

        it("reports false when nothing matched (the job moved on)", async () => {
            const { prisma } = spyPrisma(() => []);

            await expect(new SbMessageTriggerJobRepository(prisma).cancelProcessingClaim("job-1", "token-1", "x"))
                .resolves.toBe(false);
        });
    });

    describe("cancelPendingUnderScheduleFence", () => {
        it("takes the schedule advisory lock, then the job locks, then runs afterCancel on the same transaction; no rule lock, no lock_timeout, long limits", async () => {
            const { statements, prisma, transaction } = spyPrisma();
            const afterCancel = jest.fn(async () => { statements.push("AFTER_CANCEL"); });

            const result = await new SbMessageTriggerJobRepository(prisma)
                .cancelPendingUnderScheduleFence(RULE_ID, 10, "Service record access revoked", afterCancel);

            expect(result).toEqual({ canceledJobIds: [], inFlightJobIds: [] });
            expect(statements[0]).toBe('BEGIN {"timeout":30000,"maxWait":30000}');
            expect(statements[1]).toMatch(/^SELECT pg_advisory_xact_lock\(hashtextextended\(\$1, 0\)\)$/);
            expect(statements[2]).toMatch(/^WITH locked AS .*ORDER BY id FOR UPDATE.*UPDATE "message_trigger_job" AS job/);
            expect(statements[3]).toContain("status = 'dispatching'");
            expect(statements[4]).toBe("AFTER_CANCEL");
            expect(afterCancel).toHaveBeenCalledTimes(1);
            expect(statements.join(" ")).not.toContain("message_trigger_rule");
            expect(statements.join(" ")).not.toContain("lock_timeout");
            expect(transaction).toHaveBeenCalledTimes(1);
        });
    });

    describe("link token re-check under the fence", () => {
        const replacement = () => MessageTriggerJobEntity.create({
            branchId: "11111111-1111-4111-8111-111111111111",
            ruleId: RULE_ID,
            scheduledFor: new Date(),
            clientId: 20,
            employeeScheduleId: 10,
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            recipientPhone: "01011112222",
            templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            dedupeKey: `${RULE_ID}:schedule:10:primary:manual:x`,
            payload: { memberId: "employee:30", recipientName: "p", recipientPhone: "01011112222", templateVariables: {} },
        });

        it("a manual replace reads the token AFTER the job locks and writes nothing when it is revoked", async () => {
            const { statements, prisma } = spyPrisma((sql) => sql.includes('FROM "message_trigger_rule"') ? [{ id: RULE_ID }] : []);

            const result = await new SbMessageTriggerJobRepository(prisma)
                .replacePendingJobsUnlessInFlight(replacement(), "r", { requireActiveLinkToken: "efl_x" });

            expect(result).toEqual({ kind: "link_revoked" });
            const jobLock = statements.findIndex((sql) => sql.includes('FROM "message_trigger_job"') && sql.includes("FOR UPDATE"));
            const tokenRead = statements.findIndex((sql) => sql.includes('FROM "service_record_token"'));
            expect(jobLock).toBeGreaterThan(-1);
            expect(tokenRead).toBeGreaterThan(jobLock);
            expect(statements.join(" ")).not.toContain("INSERT INTO");
            expect(statements.join(" ")).not.toContain("SET status = 'canceled'");
        });

        it("without the option no token statement is issued", async () => {
            const { statements, prisma } = spyPrisma(() => []);

            await new SbMessageTriggerJobRepository(prisma).replacePendingJobsUnlessInFlight(replacement(), "r").catch(() => undefined);

            expect(statements.join(" ")).not.toContain("service_record_token");
        });
    });
});

describeReal("TIME-1 real PostgreSQL cadence and reclaim fences", () => {
    let handle: IntegrityPrisma;
    let repository: SbMessageTriggerJobRepository;
    const fixture = `time1-${randomUUID()}`;
    const branches: string[] = [];
    const rules: string[] = [];
    const at21 = new Date("2026-07-09T12:00:00.000Z");
    const key = (branchId: string) => `branch:${branchId}:message_automation:last_dispatch_at`;
    const eligibility = (automaticA = true, retryA = true) => branches.map((branchId, index) => ({
        branchId, automaticEnabled: index === 0 ? automaticA : true,
        retryEnabled: index === 0 ? retryA : true, intervalMinutes: 7,
    }));
    const seed = async (index: number, suffix: string, overrides: Partial<Prisma.message_trigger_jobUncheckedCreateInput> = {}) =>
        handle.raw.message_trigger_job.create({ data: {
            branchId: branches[index]!, ruleId: rules[index]!, status: "pending", scheduledFor: at21,
            recipientType: "CLIENT", templateKey: "SERVICE_INFO", dedupeKey: `${fixture}-${suffix}`,
            payload: { memberId: "time1", recipientName: "Fixture", recipientPhone: "01012345678", templateVariables: {} },
            ...overrides,
        } });
    beforeAll(async () => {
        assertThrowawayTarget();
        handle = await createIntegrityPrisma();
        repository = new SbMessageTriggerJobRepository(handle.service);
        for (const suffix of ["a", "b"]) {
            const branch = await handle.raw.branch.create({ data: { name: "TIME-1 fixture", slug: `${fixture}-${suffix}` } });
            branches.push(branch.id);
            const rule = await handle.raw.message_trigger_rule.create({ data: {
                branchId: branch.id, name: "TIME-1 fixture", eventType: "SERVICE_START", offsetType: "BEFORE_DAYS",
                recipientType: "CLIENT", templateKey: "SERVICE_INFO",
            } });
            rules.push(rule.id);
        }
    });
    afterEach(async () => {
        if (!handle) return;
        await handle.raw.message_trigger_job.deleteMany({ where: { branchId: { in: branches } } });
        await handle.raw.system_setting.deleteMany({ where: { key: { in: branches.map(key) } } });
    });
    afterAll(async () => {
        if (!handle) return;
        try {
            await handle.raw.message_trigger_job.deleteMany({ where: { branchId: { in: branches } } });
            await handle.raw.system_setting.deleteMany({ where: { key: { in: branches.map(key) } } });
            await handle.raw.message_trigger_rule.deleteMany({ where: { id: { in: rules } } });
            await handle.raw.branch.deleteMany({ where: { id: { in: branches } } });
        } finally {
            await closeIntegrityPrisma(handle);
        }
    });

    it("orphan cleanup cancels ordinary live orphans while preserving manual/agent holders, terminal jobs and other branches", async () => {
        const manualRule = await handle.raw.message_trigger_rule.create({ data: {
            id: `system:manual-sms:${branches[0]!}`, branchId: branches[0]!, name: "Manual orphan regression",
            eventType: "CLIENT_CREATED", offsetType: "IMMEDIATE", recipientType: "CLIENT", templateKey: "MANUAL_SMS",
            isActive: false, groupId: null, retryOnFailure: false,
        } });
        rules.push(manualRule.id);
        const agentRule = await handle.raw.message_trigger_rule.create({ data: {
            id: `agent-sms:${fixture}`, branchId: branches[0]!, name: "Agent orphan regression",
            eventType: "CLIENT_CREATED", offsetType: "IMMEDIATE", recipientType: "CLIENT", templateKey: "SERVICE_INFO",
        } });
        rules.push(agentRule.id);
        const manual = await seed(0, "orphan-manual", { ruleId: manualRule.id, templateKey: "MANUAL_SMS",
            recipientType: "PRIMARY_EMPLOYEE", payload: { origin: "ADMIN_DIRECT", employeeId: 8 }, nextAttemptAt: at21 });
        const agent = await seed(0, "orphan-agent", { ruleId: agentRule.id });
        const terminal = await seed(0, "orphan-terminal", { status: "sent" });
        const otherBranch = await seed(1, "orphan-other-branch");
        const orphans = await Promise.all((["pending", "processing", "needs_setup"] as const)
            .map(status => seed(0, `orphan-${status}`, {
                status,
                ...(status === "processing" ? { claimToken: "orphan-processing-owner" } : {}),
            })));

        expect(await repository.cancelOrphanedPending("Related client or schedule deleted", branches[0])).toBe(3);
        for (const row of [manual, agent, terminal, otherBranch]) {
            expect(await handle.raw.message_trigger_job.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
        }
        for (const row of orphans) {
            expect(await handle.raw.message_trigger_job.findUniqueOrThrow({ where: { id: row.id } }))
                .toMatchObject({ status: "canceled", cancelReason: "Related client or schedule deleted", claimToken: null });
        }
        expect(await repository.cancelOrphanedPending("Related client or schedule deleted")).toBe(1);
        expect(await handle.raw.message_trigger_job.findUniqueOrThrow({ where: { id: otherBranch.id } })).toMatchObject({ status: "canceled" });
        for (const row of [manual, agent, terminal]) {
            expect(await handle.raw.message_trigger_job.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
        }
    });

    // Phase7 C6: same existing PostgreSQL guard and outer cleanup; no runtime DB in the worker.
    describe("Phase7 C6 mixed CLIENT SQL wait classification", () => {
        let clients: number[]; let employeeId: number; let scheduleId: number; let careRuleId: string;
        beforeEach(async () => {
            clients = [];
            for (const name of ["C6 target", "C6 other client"]) {
                const client = await handle.raw.client.create({ data: { name, voucherClient: false, branchId: branches[0]! } }); clients.push(client.id);
            }
            const employee = await handle.raw.employee.create({ data: { name: "C6 employee", phone: "01000000011", workArea: [], grade: "fixture", branchId: branches[0]! } }); employeeId = employee.id;
            const schedule = await handle.raw.employee_schedule.create({ data: { branchId: branches[0]!, clientId: clients[0]!, primaryEmployeeId: employeeId,
                workAddress: "synthetic", startDate: new Date("2026-11-05T00:00:00Z"), endDate: new Date("2026-11-20T00:00:00Z") } }); scheduleId = schedule.id;
            const rule = await handle.raw.message_trigger_rule.create({ data: { branchId: branches[0]!, name: "C6 inactive CARE history", isActive: false,
                eventType: "SERVICE_START", offsetType: "SAME_DAY", recipientType: "PRIMARY_EMPLOYEE", templateKey: "CAREGIVER_SERVICE_START_NOTICE" } }); careRuleId = rule.id; rules.push(rule.id);
        });
        afterEach(async () => {
            await handle.raw.message_trigger_job.deleteMany({ where: { branchId: { in: branches } } });
            if (scheduleId) await handle.raw.employee_schedule.deleteMany({ where: { id: scheduleId } });
            if (clients?.length) await handle.raw.client.deleteMany({ where: { id: { in: clients } } });
            if (employeeId) await handle.raw.employee.deleteMany({ where: { id: employeeId } });
        });
        const payload = (batchId: string, predecessor: Prisma.InputJsonValue | null = "preceding-client") => ({ memberId: "c6", recipientName: "Fixture", recipientPhone: "01000000007", templateVariables: {},
            catchUp: { batchId, sequence: 2, intervalMinutes: 3, originalScheduledFor: "2026-11-05T00:00:00.000Z", predecessorDedupeKey: predecessor } });
        const clientWait = (batchId: string) => ({ clientId: clients[0]!, recipientType: "CLIENT", templateKey: "INFO", employeeScheduleId: null,
            scheduledFor: new Date("2026-11-05T12:03:00Z"), nextAttemptAt: new Date("2026-11-05T12:06:00Z"), attempts: 0, payload: payload(batchId) });
        const sibling = (batchId: string) => ({ clientId: clients[0]!, ruleId: careRuleId, employeeScheduleId: scheduleId, recipientType: "PRIMARY_EMPLOYEE", templateKey: "CAREGIVER_SERVICE_START_NOTICE",
            status: "canceled", canceledAt: new Date("2026-11-05T12:03:00Z"), scheduledFor: new Date("2026-11-05T12:09:00Z"),
            payload: { ...payload(batchId), catchUp: { ...payload(batchId).catchUp, sequence: 3 }, caregiverSourceSnapshot: { version: 1 } } });
        it.each([false, true])("admits actual downstream CARE-backed CLIENT wait with retry=%s and preserves failure policy", async retryEnabled => {
            const batch = `client:${clients[0]}:2026-11-05T12:00:00.000Z`;
            const care = await seed(0, `c6-downstream-${retryEnabled}`, sibling(batch));
            const wait = await seed(0, `c6-wait-${retryEnabled}`, clientWait(batch));
            const failureJob = MessageTriggerJobEntity.create({ branchId: branches[0]!, ruleId: rules[0]!, clientId: clients[0]!, recipientType: MessageTriggerRecipientType.CLIENT,
                templateKey: MessageTriggerTemplateKey.INFO, dedupeKey: "actual-failure", scheduledFor: new Date("2026-11-05T12:03:00Z"), payload: { ...payload(batch), catchUp: { ...payload(batch).catchUp, predecessorDedupeKey: "preceding-client" } } }); failureJob.defer("transient", "synthetic failure"); expect(failureJob.attempts).toBe(1);
            const failure = await seed(0, `c6-failure-${retryEnabled}`, { ...clientWait(batch), attempts: failureJob.attempts });
            const policy = [{ branchId: branches[0]!, automaticEnabled: true, retryEnabled, intervalMinutes: 1 }];
            expect(await repository.consumeDispatchSlotsAndFindDueJobs(policy, new Date("2026-11-05T12:05:59.999Z"))).toEqual([]);
            const selected = await repository.consumeDispatchSlotsAndFindDueJobs(policy, new Date("2026-11-05T12:06:00Z"));
            expect(selected.map(row => row.id).sort()).toEqual((retryEnabled ? [wait.id, failure.id] : [wait.id]).sort());
            expect(await handle.raw.message_trigger_job.findUnique({ where: { id: care.id } })).toEqual(care);
            expect(await handle.raw.message_trigger_job.findUnique({ where: { id: wait.id } })).toEqual(wait);
        });
        it("refuses missing/cross-scope/malformed/future mixed evidence with retry OFF", async () => {
            for (const [index, kind] of ["missing", "branch", "client", "batch", "snapshot", "recipient", "template", "schedule", "metadata", "blank", "numeric", "future", "future canonical"].entries()) {
                const batch = `client:${clients[0]}:${new Date(Date.UTC(2026, 10, 5, 11, index)).toISOString()}`;
                const target: Prisma.message_trigger_jobUncheckedCreateInput = { branchId: branches[0]!, ruleId: rules[0]!, dedupeKey: `${fixture}-c6-negative-${kind}`, ...clientWait(batch) };
                const care: Prisma.message_trigger_jobUncheckedCreateInput = { branchId: branches[0]!, dedupeKey: `${fixture}-c6-negative-care-${kind}`, ...sibling(batch) };
                if (kind === "branch") care.branchId = branches[1]!;
                if (kind === "client") care.clientId = clients[1]!;
                if (kind === "batch") care.payload = sibling("different-batch").payload;
                if (kind === "snapshot") care.payload = { ...payload(batch), caregiverSourceSnapshot: { version: "1" } };
                if (kind === "recipient") care.recipientType = "CLIENT";
                if (kind === "template") care.templateKey = "INFO";
                if (kind === "schedule") care.employeeScheduleId = null;
                if (kind === "metadata") target.payload = payload(batch, {});
                if (kind === "blank") target.payload = payload(" \t");
                if (kind === "numeric") target.payload = { ...payload(batch), catchUp: { ...payload(batch).catchUp, batchId: 12 } };
                if (kind === "future") target.nextAttemptAt = new Date("2026-11-05T12:06:00.001Z");
                if (kind === "future canonical") target.scheduledFor = new Date("2026-11-05T12:06:00.001Z");
                if (kind !== "missing") await handle.raw.message_trigger_job.create({ data: care });
                await handle.raw.message_trigger_job.create({ data: target });
            }
            const policy = [{ branchId: branches[0]!, automaticEnabled: true, retryEnabled: false, intervalMinutes: 1 }];
            expect(await repository.consumeDispatchSlotsAndFindDueJobs(policy, new Date("2026-11-05T12:06:00Z"))).toEqual([]);
            expect(await handle.raw.system_setting.findUnique({ where: { key: key(branches[0]!) } })).toBeNull();
        });
    });

    // Phase7 C5 real SQL: Main executes this existing throwaway-DB guard on the committed candidate.
    it.each([false, true])("Phase7 C5 SQL admits due unattempted CARE waits with retry=%s and preserves failure policy", async retryEnabled => {
        const due = new Date("2026-11-05T12:06:00Z");
        const careRule = await handle.raw.message_trigger_rule.create({ data: {
            branchId: branches[0]!, name: "C5 CARE fixture", eventType: "SERVICE_START", offsetType: "SAME_DAY",
            recipientType: "PRIMARY_EMPLOYEE", templateKey: "CAREGIVER_SERVICE_START_NOTICE",
        } });
        rules.push(careRule.id);
        const payload = { memberId: "c5", recipientName: "Fixture", recipientPhone: "01000000011", templateVariables: {},
            catchUp: { batchId: "client:7:2026-11-05T12:00:00.000Z", sequence: 2, intervalMinutes: 3,
                originalScheduledFor: "2026-11-05T00:00:00.000Z", predecessorDedupeKey: `${fixture}-completed-secondary` } };
        const base = { ruleId: careRule.id, scheduledFor: new Date("2026-11-05T12:03:00Z"), nextAttemptAt: due,
            attempts: 0, recipientType: "PRIMARY_EMPLOYEE", templateKey: "CAREGIVER_SERVICE_START_NOTICE", payload };
        const start = await seed(0, `c5-start-${retryEnabled}`, base);
        const end = await seed(0, `c5-end-${retryEnabled}`, { ...base, templateKey: "CAREGIVER_SERVICE_END_NOTICE" });
        const transient = MessageTriggerJobEntity.create({ branchId: branches[0]!, ruleId: careRule.id,
            scheduledFor: new Date("2026-11-05T12:03:00Z"), recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE, dedupeKey: "c5-actual-failure", payload });
        transient.defer("transient", "synthetic provider rejection");
        expect(transient.attempts).toBe(1);
        const failure = await seed(0, `c5-failure-${retryEnabled}`, { ...base, attempts: transient.attempts });
        const policy = [{ branchId: branches[0]!, automaticEnabled: true, retryEnabled, intervalMinutes: 1, pastExpiryHours: 24 }];
        expect(await repository.consumeDispatchSlotsAndFindDueJobs(policy, new Date("2026-11-05T12:05:59.999Z"))).toEqual([]);
        expect(await handle.raw.system_setting.findUnique({ where: { key: key(branches[0]!) } })).toBeNull();
        const selected = await repository.consumeDispatchSlotsAndFindDueJobs(policy, due);
        expect(selected.map(row => row.id).sort()).toEqual((retryEnabled ? [start.id, end.id, failure.id] : [start.id, end.id]).sort());
        expect(await handle.raw.message_trigger_job.findUnique({ where: { id: start.id } })).toMatchObject({
            status: "pending", scheduledFor: new Date("2026-11-05T12:03:00Z"), nextAttemptAt: due, attempts: 0, dedupeKey: start.dedupeKey, payload,
        });
        expect(await handle.raw.message_trigger_job.findUnique({ where: { id: failure.id } })).toMatchObject({ attempts: 1, status: "pending", nextAttemptAt: due });
    });

    it("Phase7 C5 SQL refuses malformed/nonCARE/future/canceled/cross-branch wait exceptions with retry OFF", async () => {
        const due = new Date("2026-11-05T12:06:00Z");
        const careRule = await handle.raw.message_trigger_rule.create({ data: {
            branchId: branches[0]!, name: "C5 negative CARE fixture", eventType: "SERVICE_START", offsetType: "SAME_DAY",
            recipientType: "PRIMARY_EMPLOYEE", templateKey: "CAREGIVER_SERVICE_START_NOTICE",
        } }); rules.push(careRule.id);
        const payload = (predecessorDedupeKey: Prisma.InputJsonValue | null) => ({ memberId: "c5", recipientName: "Fixture", recipientPhone: "01000000011", templateVariables: {},
            catchUp: { batchId: "client:7:2026-11-05T12:00:00.000Z", sequence: 2, intervalMinutes: 3,
                originalScheduledFor: "2026-11-05T00:00:00.000Z", predecessorDedupeKey } });
        const base = { ruleId: careRule.id, scheduledFor: new Date("2026-11-05T12:03:00Z"), nextAttemptAt: due, attempts: 0,
            recipientType: "PRIMARY_EMPLOYEE", templateKey: "CAREGIVER_SERVICE_START_NOTICE", payload: payload("completed-secondary") };
        for (const [index, predecessor] of [12, {}, null, "", " \t\n\r\v\f\u00a0\u3000\ufeff"].entries()) {
            await seed(0, `c5-malformed-${index}`, { ...base, payload: payload(predecessor) });
        }
        await seed(0, "c5-no-metadata", { ...base, payload: {} });
        await seed(0, "c5-client", { ...base, templateKey: "SERVICE_INFO", recipientType: "CLIENT" });
        await seed(0, "c5-future-eligibility", { ...base, nextAttemptAt: new Date("2026-11-05T12:06:00.001Z") });
        await seed(0, "c5-future-canonical", { ...base, scheduledFor: new Date("2026-11-05T12:06:00.001Z") });
        await seed(0, "c5-canceled", { ...base, status: "canceled", canceledAt: due });
        await seed(1, "c5-cross-branch", { ...base, ruleId: rules[1]! });
        const fresh = await seed(0, "c5-fresh-client", { scheduledFor: new Date("2026-11-05T12:03:00Z") });
        const selected = await repository.consumeDispatchSlotsAndFindDueJobs([
            { branchId: branches[0]!, automaticEnabled: true, retryEnabled: false, intervalMinutes: 1, pastExpiryHours: 24 },
        ], due);
        expect(selected.map(row => row.id)).toEqual([fresh.id]);
        expect(await handle.raw.system_setting.findUnique({ where: { key: key(branches[1]!) } })).toBeNull();
    });

    describe("Phase9 selected quiet exclusions before ordinary cadence", () => {
        beforeEach(async () => {
            const id = `system:manual-sms:${branches[0]!}`;
            await handle.raw.message_trigger_rule.upsert({ where: { id }, update: {}, create: {
                id, branchId: branches[0]!, name: "Phase9 quiet cadence fixture", isActive: false,
                eventType: "CLIENT_CREATED", offsetType: "IMMEDIATE", recipientType: "CLIENT", templateKey: "MANUAL_SMS",
            } });
            if (!rules.includes(id)) rules.push(id);
        });
        const seedQuiet = (suffix: string, minutesEarlier: number) => seed(0, suffix, {
            ruleId: `system:manual-sms:${branches[0]!}`, templateKey: "MANUAL_SMS",
            scheduledFor: new Date(at21.getTime() - minutesEarlier * 60_000),
            payload: { origin: "ADMIN_DIRECT", memberId: "time1", recipientName: "Fixture", recipientPhone: "01012345678", templateVariables: {} },
        });

        it.each([0, 1])("excludes older selected quiet rows before limit 1 and consumes only ordinary branch %s cadence", async ordinaryBranch => {
            const first = await seedQuiet("quiet-first", 2);
            const second = await seedQuiet("quiet-second", 1);
            const ordinary = await seed(ordinaryBranch, "ordinary-after-quiet");
            const quiet = await repository.findDueQuietQueueJobs(eligibility(), at21, 2);
            expect(quiet.map(job => job.id)).toEqual([first.id, second.id]);

            const jobs = await repository.consumeDispatchSlotsAndFindDueJobs(eligibility(), at21, 1, quiet.map(job => job.id));

            expect(jobs.map(job => job.id)).toEqual([ordinary.id]);
            expect(await handle.raw.system_setting.findMany({ where: { key: { in: branches.map(key) } }, select: { key: true, value: true } }))
                .toEqual([{ key: key(branches[ordinaryBranch]!), value: at21.toISOString() }]);
            for (const row of [first, second]) {
                expect(await handle.raw.message_trigger_job.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
            }
        });

        it("does not consume ordinary cadence when only an excluded quiet row is due", async () => {
            const row = await seedQuiet("quiet-only", 1);
            const quiet = await repository.findDueQuietQueueJobs(eligibility(), at21, 1);
            expect(quiet.map(job => job.id)).toEqual([row.id]);

            expect(await repository.consumeDispatchSlotsAndFindDueJobs(eligibility(), at21, 1, quiet.map(job => job.id))).toEqual([]);

            expect(await handle.raw.system_setting.findMany({ where: { key: { in: branches.map(key) } } })).toEqual([]);
            expect(await handle.raw.message_trigger_job.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
        });

        it("keeps an unselected quiet candidate eligible for an ordinary slot", async () => {
            const selected = await seedQuiet("quiet-selected", 2);
            const remaining = await seedQuiet("quiet-remaining", 1);
            const quiet = await repository.findDueQuietQueueJobs(eligibility(), at21, 1);
            expect(quiet.map(job => job.id)).toEqual([selected.id]);

            const jobs = await repository.consumeDispatchSlotsAndFindDueJobs(eligibility(), at21, 1, quiet.map(job => job.id));

            expect(jobs.map(job => job.id)).toEqual([remaining.id]);
            expect(await handle.raw.system_setting.findUnique({ where: { key: key(branches[0]!) } }))
                .toMatchObject({ value: at21.toISOString() });
            expect(await handle.raw.system_setting.findUnique({ where: { key: key(branches[1]!) } })).toBeNull();
        });
    });

    it("has one concurrent cadence winner, refuses 21:06:59.999 and admits exactly 21:07", async () => {
        const job = await seed(0, "race");
        const reads = await Promise.all([repository.findDueDispatchBranchIds(at21), repository.findDueDispatchBranchIds(at21)]);
        expect(reads[0]).toContain(branches[0]);
        expect(reads[1]).toContain(branches[0]);
        const results = await Promise.all([
            repository.consumeDispatchSlotsAndFindDueJobs(eligibility(), at21),
            repository.consumeDispatchSlotsAndFindDueJobs(eligibility(), at21),
        ]);
        expect(results.map(rows => rows.length).sort()).toEqual([0, 1]);
        expect(results.flat().map(row => row.id)).toEqual([job.id]);
        expect(await handle.raw.system_setting.findUnique({ where: { key: key(branches[0]!) } }))
            .toMatchObject({ value: "2026-07-09T12:00:00.000Z" });
        expect(await repository.consumeDispatchSlotsAndFindDueJobs(eligibility(), new Date("2026-07-09T12:06:59.999Z"))).toEqual([]);
        expect((await repository.consumeDispatchSlotsAndFindDueJobs(eligibility(), new Date("2026-07-09T12:07:00.000Z"))).map(row => row.id)).toEqual([job.id]);
    });

    it.each(["activation", "retry"] as const)("filters 100 earlier %s-ineligible A rows before LIMIT so B is not starved", async gate => {
        await handle.raw.message_trigger_job.createMany({ data: Array.from({ length: 100 }, (_, index) => ({
            branchId: branches[0]!, ruleId: rules[0]!, status: "pending", scheduledFor: new Date(at21.getTime() - 60_000),
            recipientType: "CLIENT", templateKey: "SERVICE_INFO", dedupeKey: `${fixture}-blocked-${index}`,
            attempts: gate === "retry" ? 1 : 0,
        })) });
        const allowed = await seed(1, "allowed");
        const jobs = await repository.consumeDispatchSlotsAndFindDueJobs(eligibility(gate !== "activation", gate !== "retry"), at21, 100);
        expect(jobs.map(job => job.id)).toEqual([allowed.id]);
        expect(await handle.raw.system_setting.findUnique({ where: { key: key(branches[0]!) } })).toBeNull();
    });

    it("round robins branches before LIMIT when A has 100 earlier due rows", async () => {
        await handle.raw.message_trigger_job.createMany({ data: Array.from({ length: 100 }, (_, index) => ({
            branchId: branches[0]!, ruleId: rules[0]!, scheduledFor: new Date(at21.getTime() - 60_000),
            recipientType: "CLIENT", templateKey: "SERVICE_INFO", dedupeKey: `${fixture}-fair-${index}`,
        })) });
        const b = await seed(1, "fair-b");
        const jobs = await repository.consumeDispatchSlotsAndFindDueJobs(eligibility(), at21, 100);
        expect(jobs).toHaveLength(100);
        expect(jobs.slice(0, 2).map(job => job.branchId).sort()).toEqual([...branches].sort());
        expect(jobs.map(job => job.id)).toContain(b.id);
    });

    it("preserves an existing 21:05 retry due when the dispatch policy changes", async () => {
        const due = new Date("2026-07-09T12:05:00.000Z");
        const row = await seed(0, "old-due", { attempts: 1, nextAttemptAt: due });
        const changedPolicy = eligibility().map(branch => ({ ...branch, intervalMinutes: 1 }));
        expect(await repository.consumeDispatchSlotsAndFindDueJobs(changedPolicy, at21)).toEqual([]);
        expect(await handle.raw.system_setting.findUnique({ where: { key: key(branches[0]!) } })).toBeNull();
        expect((await handle.raw.message_trigger_job.findUnique({ where: { id: row.id } }))?.nextAttemptAt).toEqual(due);
        expect((await repository.consumeDispatchSlotsAndFindDueJobs(changedPolicy, due)).map(job => job.id)).toEqual([row.id]);
        expect((await handle.raw.message_trigger_job.findUnique({ where: { id: row.id } }))?.nextAttemptAt).toEqual(due);
    });

    it("TIME-3 returns expired A24 and B48 rows with independent inclusive SQL cutoffs without stranding them", async () => {
        const selectedAt = new Date("2026-11-03T12:00:00.000Z");
        const aBefore = await seed(0, "a-before24", { scheduledFor: new Date("2026-11-02T12:00:00.001Z") });
        const aExact = await seed(0, "a-exact24", { scheduledFor: new Date("2026-11-02T12:00:00.000Z") });
        const aAfter = await seed(0, "a-after24", { scheduledFor: new Date("2026-11-02T11:59:59.999Z") });
        const bAfter24 = await seed(1, "b-after24", { scheduledFor: new Date("2026-11-02T11:59:59.999Z") });
        const bBefore = await seed(1, "b-before48", { scheduledFor: new Date("2026-11-01T12:00:00.001Z") });
        const bExact = await seed(1, "b-exact48", { scheduledFor: new Date("2026-11-01T12:00:00.000Z") });
        const bAfter = await seed(1, "b-after48", { scheduledFor: new Date("2026-11-01T11:59:59.999Z") });
        const jobs = await repository.consumeDispatchSlotsAndFindDueJobs([
            { branchId: branches[0]!, automaticEnabled: true, retryEnabled: true, intervalMinutes: 1, pastExpiryHours: 24 },
            { branchId: branches[1]!, automaticEnabled: true, retryEnabled: true, intervalMinutes: 1, pastExpiryHours: 48 },
        ], selectedAt, 100);
        expect(jobs).toHaveLength(7);
        for (const [id, expired, anchor, hours] of [
            [aBefore.id, false, "2026-11-02T12:00:00.001Z", 24],
            [aExact.id, true, "2026-11-02T12:00:00.000Z", 24],
            [aAfter.id, true, "2026-11-02T11:59:59.999Z", 24],
            [bAfter24.id, false, "2026-11-02T11:59:59.999Z", 48],
            [bBefore.id, false, "2026-11-01T12:00:00.001Z", 48],
            [bExact.id, true, "2026-11-01T12:00:00.000Z", 48],
            [bAfter.id, true, "2026-11-01T11:59:59.999Z", 48],
        ] as const) {
            const job = jobs.find(candidate => candidate.id === id);
            expect(job).toBeDefined();
            expect(job!.dispatchSelection).toEqual({ expired, anchor: new Date(anchor), pastExpiryHours: hours, selectedAt });
            expect(job!.status).toBe("pending");
            expect(job!.attempts).toBe(0);
            expect(JSON.stringify(job)).not.toContain("dispatchSelection");
            expect(await handle.raw.message_trigger_job.findUnique({ where: { id } })).toMatchObject({
                status: "pending", scheduledFor: new Date(anchor), attempts: 0, claimToken: null,
            });
        }
        expect(await handle.raw.system_setting.findMany({ where: { key: { in: branches.map(key) } }, select: { value: true } }))
            .toEqual([{ value: "2026-11-03T12:00:00.000Z" }, { value: "2026-11-03T12:00:00.000Z" }]);
    });

    it("TIME-3 retains the default24 inclusive SQL decision for legacy eligibility without expiry hours", async () => {
        const row = await seed(0, "default24", { scheduledFor: new Date("2026-11-02T12:00:00.000Z") });
        const jobs = await repository.consumeDispatchSlotsAndFindDueJobs(eligibility(), new Date("2026-11-03T12:00:00.000Z"));
        expect(jobs.map(job => job.id)).toEqual([row.id]);
        expect(jobs[0]?.dispatchSelection).toEqual({
            expired: true, anchor: new Date("2026-11-02T12:00:00.000Z"), pastExpiryHours: 24,
            selectedAt: new Date("2026-11-03T12:00:00.000Z"),
        });
    });

    it("TIME-3 keeps existing pending due and sent occurrences intact when generation-preserving materialization repeats", async () => {
        const pending = await seed(0, "preserved-pending", { scheduledFor: new Date("2026-11-03T12:05:00.000Z") });
        const sent = await seed(1, "preserved-sent", { status: "sent", sentAt: new Date("2026-11-03T11:00:00.000Z"),
            scheduledFor: new Date("2026-11-03T10:00:00.000Z") });
        for (const original of [pending, sent]) {
            const rule = await handle.raw.message_trigger_rule.findUniqueOrThrow({ where: { id: original.ruleId } });
            const replacement = MessageTriggerJobEntity.create({
                branchId: original.branchId!, ruleId: original.ruleId, scheduledFor: new Date("2026-11-03T12:03:00.000Z"),
                recipientType: MessageTriggerRecipientType.CLIENT, templateKey: MessageTriggerTemplateKey.SERVICE_INFO,
                dedupeKey: original.dedupeKey, payload: { memberId: "time3-repeat", recipientName: "Fixture",
                    recipientPhone: "01012345678", templateVariables: {} },
            });
            const result = await repository.upsertPendingForRuleGeneration(replacement, rule.updatedAt, false, true);
            expect(result?.id).toBe(original.id);
            expect(await handle.raw.message_trigger_job.findUnique({ where: { id: original.id } })).toEqual(original);
            expect(await handle.raw.message_trigger_job.count({ where: { dedupeKey: original.dedupeKey } })).toBe(1);
        }
    });

    it("persists a custom claim deadline and leaves that snapshot intact before its exact expiry", async () => {
        const row = await seed(0, "deadline");
        const deadline = new Date(Date.now() + 15 * 60_000);
        expect(typeof await repository.claimPendingWithRuleFence(row.id, branches[0]!, undefined, deadline)).toBe("string");
        expect(await handle.raw.message_trigger_job.findUnique({ where: { id: row.id } })).toMatchObject({ processingDeadlineAt: deadline });
        const before = new Date(deadline.getTime() - 600_000 - 1);
        expect((await repository.findStaleProcessingSystemScope(before)).some(job => job.id === row.id)).toBe(false);
        const atExpiry = new Date(deadline.getTime() - 600_000);
        expect((await repository.findStaleProcessingSystemScope(atExpiry)).map(job => job.id)).toContain(row.id);
        expect(await handle.raw.message_trigger_job.findUnique({ where: { id: row.id } })).toMatchObject({ processingDeadlineAt: deadline });
    });

    const stale = async (suffix: string) => {
        const row = await seed(0, suffix, { status: "processing", claimToken: "old-owner", processingDeadlineAt: null });
        // Exercise legacy now() claims with precision that JS Date cannot retain.
        await handle.raw.$executeRaw(Prisma.sql`UPDATE message_trigger_job SET updated_at = '2026-07-09T11:40:00.123456Z'::timestamptz WHERE id = ${row.id}`);
        const jobs = await repository.findStaleProcessingSystemScope(new Date("2026-07-09T11:50:00.124Z"));
        const job = jobs.find(candidate => candidate.id === row.id)!;
        expect(job).toBeDefined();
        return job;
    };
    const snapshotOf = (job: MessageTriggerJobEntity) => ({
        status: job.status, claimToken: job.claimToken, updatedAt: job.updatedAt, processingDeadlineAt: job.processingDeadlineAt,
    });

    it("reclaims a sub-ms legacy claim with one winner, NULL token, and rejects the old owner's late completion", async () => {
        const job = await stale("reclaim-race");
        const second = (await repository.findStaleProcessingSystemScope(new Date("2026-07-09T11:50:00.124Z"))).find(row => row.id === job.id)!;
        const firstSnapshot = snapshotOf(job), secondSnapshot = snapshotOf(second);
        job.defer("transient", "reclaim", 420_000); second.defer("transient", "reclaim", 420_000);
        const results = await Promise.all([repository.reclaimWithClaimFence(job, firstSnapshot), repository.reclaimWithClaimFence(second, secondSnapshot)]);
        expect(results.sort()).toEqual([false, true]);
        expect(await handle.raw.message_trigger_job.findUnique({ where: { id: job.id } })).toMatchObject({ status: "pending", claimToken: null, attempts: 1 });
        job.markSent();
        const late = await repository.update(job);
        expect(late.status).toBe("pending");
        await handle.raw.message_trigger_job.update({ where: { id: job.id }, data: { status: "sent", claimToken: "old-owner", sentAt: at21 } });
        expect(await repository.reclaimWithClaimFence(second, secondSnapshot)).toBe(false);
        expect((await handle.raw.message_trigger_job.findUnique({ where: { id: job.id } }))?.status).toBe("sent");
        expect((await repository.update(job)).status).toBe("sent");
    });

    it.each(["status", "token", "updatedAt", "deadline"] as const)("rejects reclaim when only the observed %s changed", async field => {
        const job = await stale(`stale-${field}`);
        const snapshot = snapshotOf(job);
        const change = field === "status" ? { status: "sent" }
            : field === "token" ? { claimToken: "new-owner" }
                : field === "deadline" ? { processingDeadlineAt: new Date("2026-07-09T13:00:00.000Z") }
                    : { updatedAt: new Date("2026-07-09T11:40:01.000Z") };
        const assignment = field === "status" ? Prisma.sql`status = 'sent'`
            : field === "token" ? Prisma.sql`claim_token = 'new-owner'`
                : field === "deadline" ? Prisma.sql`processing_deadline_at = '2026-07-09T13:00:00.000Z'::timestamptz`
                    : Prisma.sql`updated_at = '2026-07-09T11:40:01.000Z'::timestamptz`;
        await handle.raw.$executeRaw(Prisma.sql`UPDATE message_trigger_job SET ${assignment} WHERE id = ${job.id}`);
        job.defer("transient", "reclaim");
        expect(await repository.reclaimWithClaimFence(job, snapshot)).toBe(false);
        expect(await handle.raw.message_trigger_job.findUnique({ where: { id: job.id } })).toMatchObject(change);
    });
});

describe("retiring a claimed quiet draft", () => {
    function fixture() {
        const branchId = "20000000-0000-4000-8000-000000000001";
        const scheduledFor = new Date("2026-11-03T13:00:00.000Z");
        const releaseAt = new Date("2026-11-03T23:00:00.000Z");
        const job = Object.assign(MessageTriggerJobEntity.create({
            branchId, scheduledFor, clientId: 7, ruleId: "fixture-rule",
            recipientType: MessageTriggerRecipientType.CLIENT, templateKey: MessageTriggerTemplateKey.CLIENT_GREETING,
            recipientPhone: "01000000011", dedupeKey: "fixture-quiet-retirement",
            payload: { clientId: 7, memberId: "7", recipientName: "synthetic", recipientPhone: "01000000011", templateVariables: {} },
        }), { id: "20000000-0000-4000-8000-000000000002" });
        job.markProcessing("fixture-claim", new Date(Date.now() + 60_000));
        job.nextAttemptAt = releaseAt;
        job.quietHold = { originalScheduledFor: scheduledFor, releaseAt, policyRevision: "fixture-policy", reason: "message_quiet_hours:DEFER" };
        const current = { scheduledFor, nextAttemptAt: releaseAt as Date | null, payload: { ...job.payload } };
        const log = {
            id: 41, status: "pending", attempts: 0, nextRetryAt: null, updatedAt: scheduledFor,
            providerAcceptanceKey: buildSmsProviderAcceptanceKey("automation", `${branchId}:${job.id}`),
            providerAcceptanceFingerprint: "fixture-fingerprint", providerAcceptanceState: "prepared",
            providerCallStartedAt: null, providerAcceptedAt: null, aligoMid: null,
            variables: { ...messageQuietHoldVariables(job.quietHold), name: "synthetic" },
        };
        const tx = {
            $queryRaw: jest.fn().mockResolvedValueOnce([current]).mockResolvedValueOnce([log]),
            message_log: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        };
        const transaction = jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx));
        const repository = new SbMessageTriggerJobRepository({ $transaction: transaction } as never);
        return { job, current, log, tx, transaction, run: () => repository.retireClaimedQuietDraft(job) };
    }

    it("locks the exact current claim and only retires its one proven draft, preserving the DEFER variables", async () => {
        const f = fixture();
        const { job, log } = f;
        expect(await f.run()).toBe("retired");

        expect(f.transaction).toHaveBeenCalledTimes(1);
        const [claimSql, logsSql] = f.tx.$queryRaw.mock.calls.map(([sql]) => sql as Prisma.Sql);
        expect(claimSql!.sql).toMatch(/status = 'processing'\s+AND claim_token = \? AND processing_deadline_at = \?/);
        expect(claimSql!.sql).toContain("FOR UPDATE");
        expect(claimSql!.values.slice(0, 4)).toEqual([job.id, job.branchId, job.claimToken, job.processingDeadlineAt]);
        expect(logsSql!.sql).toContain("provider = 'aligo_sms' ORDER BY id FOR UPDATE");
        expect(logsSql!.values).toEqual([job.branchId, job.id]);
        expect(f.tx.message_log.updateMany).toHaveBeenCalledTimes(1);
        expect(f.tx.message_log.updateMany).toHaveBeenCalledWith({
            where: {
                id: log.id, branchId: job.branchId, triggerJobId: job.id, provider: "aligo_sms", status: "pending",
                attempts: 0, nextRetryAt: null, providerAcceptanceState: "prepared", providerCallStartedAt: null,
                providerAcceptedAt: null, aligoMid: null, updatedAt: log.updatedAt,
                providerAcceptanceKey: log.providerAcceptanceKey, providerAcceptanceFingerprint: log.providerAcceptanceFingerprint,
                variables: { equals: log.variables },
            },
            data: {
                status: "failed", errorMessage: CLIENT_DATA_CHANGED_QUIET_DRAFT_REASON, nextRetryAt: null, triggerJobId: null,
                providerAcceptanceKey: null, providerAcceptanceFingerprint: null, variables: {
                    ...log.variables, supersededTriggerJobId: job.id,
                    supersededProviderAcceptanceKey: log.providerAcceptanceKey,
                    supersededProviderAcceptanceFingerprint: log.providerAcceptanceFingerprint,
                },
            },
        });
    });

    it.each([
        { status: "failed" }, { attempts: 1 }, { nextRetryAt: new Date() },
        { providerAcceptanceState: "started" }, { providerCallStartedAt: new Date() },
        { providerAcceptedAt: new Date() }, { aligoMid: "fixture-mid" }, { providerAcceptanceKey: "another-job" },
        { providerAcceptanceFingerprint: null }, { providerAcceptanceFingerprint: " " },
        { variables: {} }, { variables: { quietHoursDisposition: "DEFER" } },
    ])("does not touch a draft that fails a proof field: %j", async override => {
        const f = fixture();
        Object.assign(f.log, override);
        expect(await f.run()).toBe("protected");
        expect(f.tx.message_log.updateMany).not.toHaveBeenCalled();
    });

    it.each(["partial", "uncertain", "delivered", "manual-provider-rejected"])("protects DEFER with retrySafety %s", async retrySafety => {
        const f = fixture();
        Object.assign(f.log.variables, { retrySafety });
        expect(await f.run()).toBe("protected");
        expect(f.tx.message_log.updateMany).not.toHaveBeenCalled();
    });

    it.each(["none", "second provider log", "no hold", "original time", "stored schedule", "release time", "policy revision",
        "not queued", "release after due time", "other linked log"] as const)("refuses a quiet association with %s", async cause => {
        const f = fixture();
        if (cause === "none" || cause === "second provider log") {
            f.tx.$queryRaw.mockReset().mockResolvedValueOnce([f.current])
                .mockResolvedValueOnce(cause === "none" ? [] : [f.log, { ...f.log, id: f.log.id + 1 }]);
        }
        if (cause === "no hold") f.job.quietHold = undefined;
        if (cause === "original time") Object.assign(f.log.variables, { quietHoursOriginalScheduledFor: "2026-11-03T13:10:00.000Z" });
        if (cause === "stored schedule") f.current.scheduledFor = new Date("2026-11-03T13:10:00.000Z");
        if (cause === "release time") Object.assign(f.log.variables, { quietHoursReleaseAt: "2026-11-03T23:10:00.000Z" });
        if (cause === "policy revision") Object.assign(f.log.variables, { quietHoursPolicyRevision: "new-revision" });
        if (cause === "not queued") f.current.nextAttemptAt = null;
        if (cause === "release after due time") f.current.nextAttemptAt = f.current.scheduledFor;
        if (cause === "other linked log") f.current.payload.existingMessageLogId = 99;

        expect(await f.run()).toBe("protected");
        expect(f.tx.message_log.updateMany).not.toHaveBeenCalled();
    });

    it.each(["status", "claim token", "deadline", "claim not found", "deadline elapsed"] as const)(
        "does not touch the draft after losing the claim: %s", async cause => {
            const f = fixture();
            if (cause === "status") f.job.status = "pending";
            if (cause === "claim token") f.job.claimToken = null;
            if (cause === "deadline") f.job.processingDeadlineAt = null;
            if (cause === "claim not found") f.tx.$queryRaw.mockReset().mockResolvedValue([]);
            if (cause === "deadline elapsed") f.job.processingDeadlineAt = new Date(Date.now() - 1);

            expect(await f.run()).toBe("lost");
            expect(f.tx.message_log.updateMany).not.toHaveBeenCalled();
        },
    );

    it("reports a lost write when the exact draft no longer matches", async () => {
        const f = fixture();
        f.tx.message_log.updateMany.mockResolvedValue({ count: 0 });
        expect(await f.run()).toBe("lost");
        expect(f.tx.message_log.updateMany).toHaveBeenCalledTimes(1);
    });
});

describe("automatic service-record date replacement", () => {
    beforeEach(() => jest.useFakeTimers().setSystemTime(new Date("2027-01-08T00:00:00Z")));
    afterEach(() => jest.useRealTimers());
    const branchId = "99000000-0000-4000-8000-000000000001";
    const key = `${SERVICE_RECORD_LINK_RULE_ID}:schedule:10:primary`;
    const reason = "Service record link rescheduled";
    const snake = (name: string) => name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    const camelRow = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).map(([name, value]) =>
        [name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()), value]));
    function fixture() {
        const replacement = MessageTriggerJobEntity.create({ branchId, ruleId: SERVICE_RECORD_LINK_RULE_ID, clientId: 20,
            employeeScheduleId: 10, scheduledFor: new Date("2027-01-10T03:00:00Z"),
            recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE, recipientPhone: "01000000030",
            templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK, dedupeKey: key,
            payload: { memberId: "employee:30", recipientName: "QA-care", recipientPhone: "01000000030",
                templateVariables: { serviceStartDate: "2027-01-11", serviceEndDate: "2027-01-20" } } });
        const raw = (id: string, dedupeKey = key) => ({ id, branch_id: branchId, rule_id: SERVICE_RECORD_LINK_RULE_ID,
            client_id: 20, employee_schedule_id: 10, dedupe_key: dedupeKey, status: "pending", canceled_by_user: false,
            scheduled_for: new Date("2027-01-09T03:00:00Z"), sent_at: null, canceled_at: null, cancel_reason: null,
            attempts: 0, next_attempt_at: null, claim_token: null, processing_deadline_at: null,
            recipient_type: replacement.recipientType, recipient_phone: replacement.recipientPhone, template_key: replacement.templateKey,
            payload: { ...replacement.payload, templateVariables: { serviceStartDate: "2027-01-10", serviceEndDate: "2027-01-20" } },
            created_at: new Date("2026-11-01Z"), updated_at: new Date("2026-11-01Z") });
        let rows: Array<Record<string, unknown>> = [raw("automatic"), raw("manual", `${key}:manual:00000000-0000-4000-8000-000000000030`),
            { ...raw("other-branch"), branch_id: "other" }, { ...raw("other-schedule"), employee_schedule_id: 11 }];
        const retry = (id: number, triggerJobId: string | null, logBranch = branchId) => ({ id, branch_id: logBranch,
            trigger_job_id: triggerJobId, provider: "aligo_sms", template_key: replacement.templateKey,
            receiver: replacement.recipientPhone, recipient_name: "QA-care", recipient_phone: replacement.recipientPhone,
            client_id: 20, message_body: "Old service dates", variables: { retrySafety: "provider-rejected" },
            status: "failed", attempts: 1, last_attempt_at: new Date(), next_retry_at: new Date(),
            provider_acceptance_key: buildSmsProviderAcceptanceKey("automation", `${logBranch}:${triggerJobId}`),
            provider_acceptance_fingerprint: buildSmsProviderAcceptanceFingerprint({ message: "Old service dates" }),
            provider_acceptance_state: "rejected", provider_call_started_at: null, provider_accepted_at: null, aligo_mid: null,
            created_at: new Date("2026-11-01Z"), updated_at: new Date("2026-11-01Z") });
        let logs: Array<Record<string, unknown>> = [retry(1, "automatic"), retry(2, "manual"), retry(3, null), retry(4, "automatic", "other")];
        const statements: Prisma.Sql[] = [];
        const matches = (row: Record<string, unknown>, where: Record<string, unknown>) => Object.entries(where).every(([name, value]) => {
            const actual = row[snake(name)];
            if (value && typeof value === "object" && "in" in value) return (value.in as unknown[]).includes(actual);
            if (value && typeof value === "object" && "equals" in value) return JSON.stringify(actual) === JSON.stringify(value.equals);
            return value instanceof Date && actual instanceof Date ? actual.getTime() === value.getTime() : actual === value;
        });
        const sqlMatches = (row: Record<string, unknown>, sql: Prisma.Sql) => [...sql.text.matchAll(/\b(branch_id|client_id|rule_id|employee_schedule_id|dedupe_key|trigger_job_id)\s*=\s*\$(\d+)/g)]
            .every((match) => row[match[1]!] === sql.values[Number(match[2]) - 1]);
        const tx = {
            $executeRaw: jest.fn(async (sql: Prisma.Sql) => { statements.push(sql); return 1; }),
            $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
                statements.push(sql);
                if (sql.text.includes('FROM "message_trigger_rule"')) return [{ id: SERVICE_RECORD_LINK_RULE_ID }];
                if (sql.text.includes('FROM "service_record_token"')) return [{ id: "active-token" }];
                if (sql.text.includes('UPDATE "message_trigger_job" AS job')) {
                    // Reflect the bound identity/claim predicates before the ordinary/manual policy expressions.
                    const guards = sql.text.split("AND job.canceled_by_user")[0]!;
                    const bindings = [...guards.matchAll(/job\.(\w+)\s+(?:=|IS NOT DISTINCT FROM)\s*\$(\d+)/g)];
                    const row = rows.find((candidate) => bindings.every(match => candidate[match[1]!] === sql.values[Number(match[2]) - 1])
                        && candidate["status"] === "processing" && candidate["canceled_by_user"] === false);
                    if (!row) return [];
                    // Apply the actual SET list: restoring next_attempt_at = NULL must break the invariant test.
                    const set = sql.text.split("WHERE")[0]!;
                    for (const column of set.matchAll(/\b(\w+)\s*=\s*NULL/g)) row[column[1]!] = null;
                    row["status"] = "pending";
                    return [{ id: row["id"] }];
                }
                if (sql.text.includes('FROM "message_log"')) return logs.filter((row) => sqlMatches(row, sql) && row["provider"] === "aligo_sms")
                    .map((row) => ({ ...camelRow(row), safe: ["pending", "failed"].includes(String(row["status"]))
                        && row["next_retry_at"] !== null && row["provider_accepted_at"] === null && row["aligo_mid"] === null
                        && !["partial", "uncertain", "delivered", "manual-provider-rejected"].includes(String((row["variables"] as Record<string, unknown>)["retrySafety"] ?? ""))
                        && (["rejected", "reconciled_not_delivered"].includes(String(row["provider_acceptance_state"]))
                            || (row["provider_acceptance_state"] === "prepared" && row["provider_call_started_at"] === null)
                            || (row["provider_acceptance_state"] === "legacy" && ["provider-rejected", "reconciled-not-delivered"].includes(String((row["variables"] as Record<string, unknown>)["retrySafety"])))) }));
                if (sql.text.includes('FROM "message_trigger_job" AS blocker')) {
                    const excludedId = sql.text.match(/blocker.id <> \$(\d+)/)!;
                    return rows.filter((row) => sqlMatches(row, sql)
                        && row["id"] !== sql.values[Number(excludedId[1]) - 1]
                        && (["pending", "processing", "dispatching", "sent", "needs_setup"].includes(String(row["status"]))
                            || (row["status"] === "failed" && row["cancel_reason"] !== SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON)
                            || (row["status"] === "canceled" && (row["canceled_by_user"] === true || row["cancel_reason"] === null
                                || !sql.values.slice(-4).includes(row["cancel_reason"])))));
                }
                if (sql.text.includes('SELECT id, status, canceled_by_user')) return rows.filter((row) => sqlMatches(row, sql));
                if (sql.text.includes('INSERT INTO "message_trigger_job"')) {
                    const columns = sql.text.match(/INSERT INTO "message_trigger_job"\s*\(([^)]+)\)/)![1]!.split(",").map((column) => column.trim());
                    const tokens = sql.text.match(/VALUES\s*\(([\s\S]+)\)\s*ON CONFLICT/)![1]!.split(",").map((token) => token.trim());
                    const data = Object.fromEntries(columns.map((column, index) => {
                        const token = tokens[index]!; const param = token.match(/^\$(\d+)/);
                        let value: unknown = param ? sql.values[Number(param[1]) - 1] : token === "'pending'" ? "pending" : token === "0" ? 0 : null;
                        if (column === "payload" && typeof value === "string") value = JSON.parse(value);
                        return [column, value];
                    }));
                    const row = rows.find((candidate) => candidate["dedupe_key"] === data["dedupe_key"] && candidate["branch_id"] === data["branch_id"])!;
                    Object.assign(row, data, { updated_at: new Date() }); return [row];
                }
                throw new Error(`Unexpected SQL: ${sql.text}`);
            }),
            message_trigger_job: { updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                const selected = rows.filter((row) => matches(row, where));
                selected.forEach((row) => Object.entries(data).forEach(([name, value]) => { row[snake(name)] = value; }));
                return { count: selected.length };
            }) },
            message_log: {
                findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => logs.filter(row => matches(row, where)).map(camelRow)),
                findUnique: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
                    const row = logs.find(row => matches(row, where)); return row ? camelRow(row) : null;
                }),
                create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
                    if (logs.some(row => row["provider_acceptance_key"] === data["providerAcceptanceKey"])) throw new Error("duplicate acceptance key");
                    const row = Object.fromEntries(Object.entries({ ...data, id: logs.length + 1 }).map(([name, value]) => [snake(name), value]));
                    logs.push(row); return camelRow(row);
                }),
                updateMany: jest.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                const selected = logs.filter((row) => matches(row, where));
                selected.forEach((row) => Object.entries(data).forEach(([name, value]) => { row[snake(name)] = value; }));
                return { count: selected.length };
            }) },
        };
        const prisma = { $transaction: async (work: (transaction: typeof tx) => Promise<unknown>) => {
            const beforeRows = structuredClone(rows), beforeLogs = structuredClone(logs);
            try { return await work(tx); } catch (error) { rows = beforeRows; logs = beforeLogs; throw error; }
        } };
        const repository = new SbMessageTriggerJobRepository(prisma as never);
        return { tx, repository, replacement, statements, rows: () => rows, logs: () => logs,
            logRepository: new SbMessageLogRepository(prisma as never),
            run: () => repository.replacePendingJobsUnlessInFlight(replacement, reason, { automaticOnly: true, requireActiveLinkToken: "synthetic-active" }) };
    }

    function quietFixture() {
        const f = fixture();
        const hold = { originalScheduledFor: f.rows()[0]!["scheduled_for"] as Date,
            releaseAt: new Date("2027-01-09T21:00:00.000Z"), policyRevision: "policy-r4.2", reason: "message_quiet_hours:DEFER" };
        Object.assign(f.rows()[0]!, { next_attempt_at: hold.releaseAt });
        Object.assign(f.logs()[0]!, { status: "pending", attempts: 0, last_attempt_at: null, next_retry_at: null,
            provider_acceptance_state: "prepared", variables: { templateVersion: "old-template", ...messageQuietHoldVariables(hold) } });
        const job = () => f.repository["toDomain"](camelRow(f.rows()[0]!) as never);
        return { ...f, hold, job };
    }

    it("retires a real bound DEFER without a retry and frees its job-scoped key for the refreshed fingerprint", async () => {
        const f = quietFixture();
        const oldLog = structuredClone(f.logs()[0]!);
        const unrelated = structuredClone({ rows: f.rows().slice(1), logs: f.logs().slice(1) });
        expect(await f.repository.readQuietHold(f.job(), f.tx as never)).toEqual(f.hold);
        const result = await f.run();
        expect(result.kind).toBe("replaced");
        if (result.kind !== "replaced") throw new Error("Expected refreshed reservation");
        expect(result.job.id).toBe("automatic");
        expect(result.job.scheduledFor).toEqual(f.replacement.scheduledFor);
        expect(result.job.payload).toEqual(f.replacement.payload);
        expect(result.job.nextAttemptAt).toBeNull();
        expect(await f.repository.readQuietHold(result.job, f.tx as never)).toBeNull();
        expect(f.logs()).toHaveLength(4);
        expect(f.logs()[0]).toMatchObject({ id: oldLog["id"], status: "failed", error_message: reason,
            trigger_job_id: null, provider_acceptance_key: null, provider_acceptance_fingerprint: null,
            message_body: oldLog["message_body"], created_at: oldLog["created_at"], provider_call_started_at: null,
            variables: { ...(oldLog["variables"] as object), supersededTriggerJobId: "automatic",
                supersededProviderAcceptanceKey: oldLog["provider_acceptance_key"],
                supersededProviderAcceptanceFingerprint: oldLog["provider_acceptance_fingerprint"] } });
        expect({ rows: f.rows().slice(1), logs: f.logs().slice(1) }).toEqual(unrelated);
        const key = buildSmsProviderAcceptanceKey("automation", `${branchId}:${result.job.id}`);
        expect(key).toBe(oldLog["provider_acceptance_key"]);
        const fingerprint = buildSmsProviderAcceptanceFingerprint({ branchId, triggerJobId: result.job.id,
            message: "Updated service dates", scheduledFor: result.job.scheduledFor.toISOString(), variables: result.job.payload.templateVariables });
        const fresh = new MessageLogEntity(0, branchId, "aligo_sms", result.job.templateKey, result.job.id,
            result.job.recipientPhone!, result.job.clientId, "Updated service dates", result.job.payload.templateVariables,
            "pending", null, null, 0, null, null, new Date(), new Date(), "QA-care", result.job.recipientPhone, key, fingerprint, "prepared");
        const prepared = await f.logRepository.prepareProviderAttempt(fresh);
        expect(prepared.id).not.toBe(oldLog["id"]);
        expect(prepared.providerAcceptanceKey).toBe(key);
        expect(prepared.providerAcceptanceFingerprint).toBe(fingerprint);
        expect(prepared.providerAcceptanceFingerprint).not.toBe(oldLog["provider_acceptance_fingerprint"]);
        expect(prepared.messageBody).toBe("Updated service dates");
        expect((await f.logRepository.prepareProviderAttempt(fresh)).id).toBe(prepared.id);
        expect(f.tx.message_log.create).toHaveBeenCalledTimes(1);
    });

    it("retains automatic-send policy gating before selecting quiet queue rows", async () => {
        const query = jest.fn().mockResolvedValue([]);
        const repo = new SbMessageTriggerJobRepository({ $queryRaw: query } as never);
        expect(await repo.findDueQuietQueueJobs([{ branchId, automaticEnabled: false, retryEnabled: true, intervalMinutes: 1 }],
            new Date("2027-01-11T21:00:00Z"))).toEqual([]);
        const sql = query.mock.calls[0]![0] as Prisma.Sql;
        expect(sql.text).toContain("AND (policy.automatic_enabled OR");
        expect(sql.values).toEqual(expect.arrayContaining([branchId, false]));
        expect(sql.text.indexOf("policy.automatic_enabled OR")).toBeLessThan(sql.text.indexOf("LIMIT"));
    });

    it("can retire a reversible hold under an allowed system cancellation", async () => {
        const f = quietFixture();
        Object.assign(f.rows()[0]!, { status: "canceled", cancel_reason: SERVICE_RECORD_LINK_ENDED_REASON });
        Object.assign(f.rows()[1]!, { status: "canceled", cancel_reason: SERVICE_RECORD_LINK_RESCHEDULED_REASON });
        expect((await f.run()).kind).toBe("replaced");
        expect(await f.repository.readQuietHold(f.job(), f.tx as never)).toBeNull();
        expect(f.logs()[0]).toMatchObject({ trigger_job_id: null, provider_acceptance_key: null, error_message: reason });
    });

    it.each([
        { variables: {} },
        { variables: { quietHoursDisposition: "DEFER" } },
        { status: "failed" }, { status: "sent" }, { attempts: 1 },
        { provider_acceptance_state: "uncertain" }, { provider_acceptance_state: "started" },
        { provider_call_started_at: new Date() }, { provider_accepted_at: new Date() }, { aligo_mid: "accepted-mid" },
        { provider_acceptance_key: "unowned-key" }, { provider_acceptance_fingerprint: null },
    ])("protects a non-hold, malformed or irreversible attempt %j", async (override) => {
        const f = quietFixture(); Object.assign(f.logs()[0]!, override);
        const before = structuredClone({ rows: f.rows(), logs: f.logs() });
        expect((await f.run()).kind).toBe("protected");
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
        expect(f.tx.message_log.updateMany).not.toHaveBeenCalled();
    });

    it.each(["partial", "uncertain", "delivered", "manual-provider-rejected"])("protects DEFER marked %s", async (retrySafety) => {
        const f = quietFixture(); (f.logs()[0]!["variables"] as Record<string, unknown>)["retrySafety"] = retrySafety;
        expect((await f.run()).kind).toBe("protected");
        expect(f.tx.message_log.updateMany).not.toHaveBeenCalled();
    });

    it.each(["release", "original", "binding", "claim", "deadline", "duplicate"])("rejects a mismatching quiet association: %s", async (state) => {
        const f = quietFixture(); const row = f.rows()[0]!;
        if (state === "release") row["next_attempt_at"] = new Date(f.hold.releaseAt.getTime() - 1);
        if (state === "original") (f.logs()[0]!["variables"] as Record<string, unknown>)["quietHoursOriginalScheduledFor"] = "2027-01-08T03:00:00.000Z";
        if (state === "binding") (row["payload"] as Record<string, unknown>)["existingMessageLogId"] = 99;
        if (state === "claim") row["claim_token"] = "stale-claim";
        if (state === "deadline") row["processing_deadline_at"] = new Date();
        if (state === "duplicate") f.logs().push({ ...f.logs()[0], id: 9 });
        const before = structuredClone({ rows: f.rows(), logs: f.logs() });
        expect((await f.run()).kind).toBe("protected");
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
    });

    it("reschedules a trigger-deferred quiet hold instead of keeping the old date", async () => {
        const f = quietFixture(); const row = f.rows()[0]!;
        // A trigger-side DEFER before any provider call bumps the job attempts and backoff.
        Object.assign(row, { attempts: 2, next_attempt_at: new Date(f.hold.releaseAt.getTime() + 5 * 60_000) });
        const unrelated = structuredClone({ rows: f.rows().slice(1), logs: f.logs().slice(1) });
        const result = await f.run();
        expect(result.kind).toBe("replaced");
        if (result.kind !== "replaced") throw new Error("Expected refreshed reservation");
        expect(result.job).toMatchObject({ id: "automatic", status: "pending", attempts: 0, nextAttemptAt: null,
            scheduledFor: f.replacement.scheduledFor, payload: f.replacement.payload });
        expect(f.rows()[0]).toMatchObject({ status: "pending", attempts: 0, next_attempt_at: null,
            scheduled_for: f.replacement.scheduledFor, cancel_reason: null });
        expect(f.logs()[0]).toMatchObject({ status: "failed", trigger_job_id: null, provider_acceptance_key: null, error_message: reason });
        expect(await f.repository.readQuietHold(result.job, f.tx as never)).toBeNull();
        expect({ rows: f.rows().slice(1), logs: f.logs().slice(1) }).toEqual(unrelated);
    });

    it("keeps a needs_setup reservation operator-only when its dates change", async () => {
        const f = fixture(); const row = f.rows()[0]!;
        f.logs().splice(0, 1);
        Object.assign(row, { status: "needs_setup", cancel_reason: "Sender profile is not configured", attempts: 1 });
        const unrelated = structuredClone({ rows: f.rows().slice(1), logs: f.logs() });
        const result = await f.run();
        expect(result.kind).toBe("replaced");
        if (result.kind !== "replaced") throw new Error("Expected refreshed reservation");
        expect(result.job).toMatchObject({ id: "automatic", status: "needs_setup", cancelReason: "Sender profile is not configured",
            attempts: 1, nextAttemptAt: null, scheduledFor: f.replacement.scheduledFor, payload: f.replacement.payload });
        expect(f.rows()[0]).toMatchObject({ status: "needs_setup", cancel_reason: "Sender profile is not configured",
            attempts: 1, next_attempt_at: null, claim_token: null, scheduled_for: f.replacement.scheduledFor });
        expect({ rows: f.rows().slice(1), logs: f.logs() }).toEqual(unrelated);
    });

    it("leaves an equivalent quiet reservation unchanged", async () => {
        const f = quietFixture();
        Object.assign(f.replacement, { scheduledFor: f.hold.originalScheduledFor, payload: f.rows()[0]!["payload"] });
        const before = structuredClone({ rows: f.rows(), logs: f.logs() });
        expect((await f.run()).kind).toBe("protected");
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
    });

    it("does not retire manual, unbound or cross-branch DEFER logs", async () => {
        const f = quietFixture(); const old = f.logs()[0]!;
        for (const log of f.logs().slice(1)) Object.assign(log, { status: "pending", next_retry_at: null,
            variables: structuredClone(old["variables"]), provider_acceptance_state: "prepared" });
        // No automatic bound log: none of the other holds may lend it their key.
        old["trigger_job_id"] = null;
        const before = structuredClone(f.logs());
        expect((await f.run()).kind).toBe("replaced");
        expect(f.logs()).toEqual(before);
        expect(f.tx.message_log.updateMany).not.toHaveBeenCalled();
    });

    it("rolls back a retired quiet log and the reservation when the subsequent upsert fails", async () => {
        const f = quietFixture(); const before = structuredClone({ rows: f.rows(), logs: f.logs() });
        const query = f.tx.$queryRaw.getMockImplementation()!;
        f.tx.$queryRaw.mockImplementation(async (sql) => {
            if (sql.text.includes('INSERT INTO "message_trigger_job"')) throw new Error("upsert failed");
            return query(sql);
        });
        await expect(f.run()).rejects.toThrow("upsert failed");
        expect(f.tx.message_log.updateMany).toHaveBeenCalledTimes(1);
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
    });

    it.each(["trigger_job_id", "branch_id", "id", "provider_acceptance_key", "provider_acceptance_fingerprint",
        "provider_acceptance_state", "provider_call_started_at", "updated_at", "variables"])("CAS cannot retire a changed held log (%s)", async (field) => {
        const f = quietFixture(); const before = structuredClone({ rows: f.rows(), logs: f.logs() });
        const update = f.tx.message_log.updateMany.getMockImplementation()!;
        f.tx.message_log.updateMany.mockImplementationOnce(async (args) => {
            f.logs()[0]![field] = field === "id" ? 99 : field === "variables" ? {} : field.endsWith("_at") ? new Date() : "changed";
            return update(args);
        });
        await expect(f.run()).rejects.toThrow("Automatic quiet hold changed while locked");
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
    });

    it.each(["quiet", "backoff"])("releases a reversible processing claim without clearing its durable %s deadline", async (kind) => {
        const f = quietFixture();
        const next = new Date(f.hold.releaseAt.getTime() + (kind === "backoff" ? 300_000 : 0));
        Object.assign(f.rows()[0]!, { status: "processing", claim_token: "current-claim", processing_deadline_at: new Date(), next_attempt_at: next });
        const job = f.job();
        expect(await f.repository.releaseProcessingForDateRefresh(job, f.tx as never)).toBe(true);
        expect(f.rows()[0]).toMatchObject({ status: "pending", claim_token: null, processing_deadline_at: null, next_attempt_at: next });
        expect(await f.repository.readQuietHold(f.job(), f.tx as never)).toEqual(f.hold);
        expect(parseMessageQuietHold(f.logs()[0]!["variables"])).toEqual(f.hold);
        expect(f.job().nextAttemptAt!.getTime()).toBeGreaterThanOrEqual(f.hold.releaseAt.getTime());
        expect(await f.repository.releaseProcessingForDateRefresh(job, f.tx as never)).toBe(false);
    });

    it.each(["claim", "branch", "schedule"])("does not release a stale or mismatching processing claim (%s)", async (state) => {
        const f = quietFixture();
        Object.assign(f.rows()[0]!, { status: "processing", claim_token: "current-claim" });
        const stale = f.job();
        if (state === "claim") stale.claimToken = "stale-claim";
        if (state === "branch") stale.branchId = "other";
        if (state === "schedule") stale.employeeScheduleId = 11;
        const before = structuredClone({ rows: f.rows(), logs: f.logs() });
        expect(await f.repository.releaseProcessingForDateRefresh(stale, f.tx as never)).toBe(false);
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
    });

    it("moves only the exact automatic job and supersedes only its proven retry, preserving a queued manual send and its log", async () => {
        const f = fixture(); const beforeRows = structuredClone(f.rows().slice(1)), beforeLogs = structuredClone(f.logs().slice(1));
        expect((await f.run()).kind).toBe("replaced");
        expect(f.rows()[0]).toMatchObject({ status: "pending", scheduled_for: f.replacement.scheduledFor, payload: f.replacement.payload });
        expect(f.logs()[0]).toMatchObject({ status: "failed", error_message: reason, next_retry_at: null });
        expect(f.rows().slice(1)).toEqual(beforeRows); expect(f.logs().slice(1)).toEqual(beforeLogs);
        const logRead = f.statements.find((sql) => sql.text.includes('FROM "message_log"'))!;
        expect(logRead.text).toMatch(/branch_id = \$\d+::uuid AND trigger_job_id = \$\d+/);
        expect(logRead.text).toContain("provider_acceptance_state IN ('rejected', 'reconciled_not_delivered')");
        const before = structuredClone({ rows: f.rows(), logs: f.logs() });
        expect((await f.run()).kind).toBe("protected");
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
    });

    it.each(["sent", "canceled", "failed", "user-canceled", "processing", "dispatching", "task", "irreversible-log"])("protects %s without touching manual or unrelated work", async (state) => {
        const f = fixture(); const row = f.rows()[0]!;
        if (["sent", "canceled", "failed", "processing", "dispatching"].includes(state)) row["status"] = state;
        if (state === "user-canceled") row["canceled_by_user"] = true;
        if (state === "task") (row["payload"] as Record<string, unknown>)["taskAutomationReference"] = { actionId: "reviewed" };
        if (state === "irreversible-log") f.logs()[0]!["provider_acceptance_state"] = "uncertain";
        const before = structuredClone({ rows: f.rows(), logs: f.logs() });
        expect((await f.run()).kind).toBe(["processing", "dispatching"].includes(state) ? "in_flight" : "protected");
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
    });

    it.each(["pending", "canceled"])("rolls the %s reservation and log writes back together when supersession fails", async (status) => {
        const f = fixture();
        Object.assign(f.rows()[0]!, { status, cancel_reason: status === "canceled" ? SERVICE_RECORD_LINK_ENDED_REASON : null });
        if (status === "canceled") Object.assign(f.rows()[1]!, { status: "canceled", cancel_reason: SERVICE_RECORD_LINK_RESCHEDULED_REASON });
        const before = structuredClone({ rows: f.rows(), logs: f.logs() });
        f.tx.message_log.updateMany.mockRejectedValueOnce(new Error("log write conflict"));
        await expect(f.run()).rejects.toThrow("log write conflict");
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
    });

    it("keeps the link catch-up when an eligible schedule's start moves into the past", async () => {
        jest.setSystemTime(new Date("2027-01-11T00:00:00Z"));
        const f = fixture();
        f.rows()[0]!["scheduled_for"] = new Date("2027-01-12T03:00:00Z");
        const unrelated = structuredClone({ rows: f.rows().slice(1), logs: f.logs().slice(1) });
        expect((await f.run()).kind).toBe("replaced");
        expect(f.rows()[0]).toMatchObject({ status: "pending", scheduled_for: f.replacement.scheduledFor });
        expect(f.logs()[0]).toMatchObject({ error_message: reason, next_retry_at: null });
        expect({ rows: f.rows().slice(1), logs: f.logs().slice(1) }).toEqual(unrelated);
    });

    it.each([
        SERVICE_RECORD_LINK_RESCHEDULED_REASON,
        SERVICE_RECORD_LINK_ENDED_REASON,
        SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON,
    ])("reactivates a system cancellation (%s) even when its time and source are unchanged", async (cancelReason) => {
        const f = fixture(); const row = f.rows()[0]!;
        Object.assign(row, { status: "canceled", cancel_reason: cancelReason,
            scheduled_for: f.replacement.scheduledFor, payload: structuredClone(f.replacement.payload) });
        // An inactive, system-canceled manual row does not block a fresh automatic reservation.
        Object.assign(f.rows()[1]!, { status: "canceled", cancel_reason: SERVICE_RECORD_LINK_RESCHEDULED_REASON });
        // No delivery attempt was made before this system cancellation.
        f.logs().splice(0, 1);
        const unrelated = structuredClone({ rows: f.rows().slice(1), logs: f.logs() });
        expect((await f.run()).kind).toBe("replaced");
        expect(f.rows()[0]).toMatchObject({ status: "pending", cancel_reason: null, canceled_at: null });
        expect({ rows: f.rows().slice(1), logs: f.logs() }).toEqual(unrelated);
        const current = structuredClone({ rows: f.rows(), logs: f.logs() });
        expect((await f.run()).kind).toBe("protected");
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(current);
    });

    it.each([MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON, SERVICE_RECORD_LINK_PRE_BOOKING_REASON])(
        "keeps an automatic link canceled for %s through repeated date reschedules", async cancelReason => {
        const f = fixture();
        Object.assign(f.rows()[0]!, { status: "canceled", cancel_reason: cancelReason });
        const before = structuredClone({ rows: f.rows(), logs: f.logs() });
        for (let attempt = 0; attempt < 2; attempt++) {
            expect((await f.run()).kind).toBe("protected");
        }
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
        expect(f.statements.some((sql) => sql.text.includes('INSERT INTO "message_trigger_job"'))).toBe(false);
    });

    it.each([
        { status: "pending" }, { status: "needs_setup" }, { status: "processing" }, { status: "dispatching" }, { status: "sent" },
        { status: "failed", cancel_reason: null },
        { status: "canceled", cancel_reason: null },
        { status: "canceled", cancel_reason: "Service record access revoked" },
        { status: "canceled", cancel_reason: MESSAGE_SENDER_APPROVAL_REQUIRED_CANCEL_REASON },
        { status: "canceled", cancel_reason: SERVICE_RECORD_LINK_RESCHEDULED_REASON, canceled_by_user: true },
    ])("does not reclaim a system-canceled automatic link when the schedule has a manual blocker %j", async (blocker) => {
        for (const cancelReason of [SERVICE_RECORD_LINK_RESCHEDULED_REASON, SERVICE_RECORD_LINK_ENDED_REASON,
            SERVICE_RECORD_LINK_BRANCH_DISABLED_REASON, SERVICE_RECORD_LINK_PRE_BOOKING_REASON]) {
            const f = fixture();
            Object.assign(f.rows()[0]!, { status: "canceled", cancel_reason: cancelReason });
            Object.assign(f.rows()[1]!, blocker);
            const before = structuredClone({ rows: f.rows(), logs: f.logs() });
            expect((await f.run()).kind).toBe("protected");
            expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
            expect(f.tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
            expect(f.tx.message_log.updateMany).not.toHaveBeenCalled();
            expect(f.statements.some((sql) => sql.text.includes('INSERT INTO "message_trigger_job"'))).toBe(false);
        }
    });

    it("reclaims with only nonblocking or unrelated schedule rows under the existing lock fence", async () => {
        const f = fixture();
        Object.assign(f.rows()[0]!, { status: "canceled", cancel_reason: SERVICE_RECORD_LINK_ENDED_REASON });
        Object.assign(f.rows()[1]!, { status: "failed", cancel_reason: SERVICE_RECORD_LINK_SCHEDULING_RETRY_REASON });
        // Pending rows in another branch, schedule, or rule must remain untouched.
        f.rows().push({ ...structuredClone(f.rows()[1]!), id: "other-rule", rule_id: "other-rule", status: "sent" });
        const unrelated = structuredClone({ rows: f.rows().slice(1), logs: f.logs().slice(1) });
        expect((await f.run()).kind).toBe("replaced");
        expect(f.rows()[0]).toMatchObject({ status: "pending", cancel_reason: null });
        expect({ rows: f.rows().slice(1), logs: f.logs().slice(1) }).toEqual(unrelated);
        const blockerIndex = f.statements.findIndex((sql) => sql.text.includes('FROM "message_trigger_job" AS blocker'));
        expect(blockerIndex).toBeGreaterThan(f.statements.findIndex((sql) => sql.text.includes('FROM "message_trigger_rule"')));
        expect(blockerIndex).toBeLessThan(f.statements.findIndex((sql) => sql.text.includes('FROM "message_log"')));
        const scan = f.statements[blockerIndex]!;
        expect(scan.text).toMatch(/blocker.branch_id = \$\d+::uuid/);
        expect(scan.values).toEqual(expect.arrayContaining([branchId, SERVICE_RECORD_LINK_RULE_ID, 10, "automatic"]));
        expect(scan.text).toContain("ORDER BY blocker.id");
        expect(scan.text).toContain("FOR UPDATE");
        expect(scan.text).not.toContain("dedupe_key =");
        expect(scan.text).not.toContain("client_id =");
    });

    it.each(["Service record access revoked", "Service record link reset without resend", "SERVICE_RECORD_REVISION_SUPERSEDED"])(
        "does not replay historical or operator cancellations (%s)", async (cancelReason) => {
            const f = fixture(); Object.assign(f.rows()[0]!, { status: "canceled", cancel_reason: cancelReason });
            const before = structuredClone({ rows: f.rows(), logs: f.logs() });
            expect((await f.run()).kind).toBe("protected");
            expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
        },
    );

    it.each(["user-canceled", "irreversible-log"])("protects a system cancellation with %s", async (state) => {
        const f = fixture(); Object.assign(f.rows()[0]!, { status: "canceled", cancel_reason: SERVICE_RECORD_LINK_ENDED_REASON });
        if (state === "user-canceled") f.rows()[0]!["canceled_by_user"] = true;
        else f.logs()[0]!["provider_acceptance_state"] = "uncertain";
        const before = structuredClone({ rows: f.rows(), logs: f.logs() });
        expect((await f.run()).kind).toBe("protected");
        expect({ rows: f.rows(), logs: f.logs() }).toEqual(before);
    });
});

describe("locked same-occurrence date refresh", () => {
    const generation = new Date("2026-11-18T00:00:00Z");
    function fixture() {
        const old = Object.assign(MessageTriggerJobEntity.create({ branchId: "branch-1", ruleId: "rule-1", clientId: 7,
            employeeScheduleId: 91, recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE,
            templateKey: MessageTriggerTemplateKey.CAREGIVER_SERVICE_START_NOTICE, recipientPhone: "01000000011",
            dedupeKey: "same-occurrence", scheduledFor: generation,
            payload: { memberId: "7", recipientName: "QA", recipientPhone: "01000000011", templateVariables: { end: "old" } } }),
        { id: "exact-job", canceledByUser: false, attempts: 2, nextAttemptAt: new Date(generation.getTime() + 600_000) });
        const fresh = MessageTriggerJobEntity.create({ ...old, branchId: old.branchId!, payload: { ...old.payload, templateVariables: { end: "new" } } });
        const sqls: Prisma.Sql[] = [];
        const tx = { $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
            sqls.push(sql);
            if (sql.sql.includes('FROM "message_trigger_rule"')) return [{ id: old.ruleId, branch_id: old.branchId, updated_at: generation, jobs_stale: false }];
            const preserve = sql.sql.includes('UPDATE "message_trigger_job" AS job');
            const row = { ...old, payload: fresh.payload, attempts: preserve ? old.attempts : 0, nextAttemptAt: preserve ? old.nextAttemptAt : null };
            return [{ id: row.id, branch_id: row.branchId, rule_id: row.ruleId, status: row.status,
                scheduled_for: row.scheduledFor, sent_at: null, canceled_at: null, cancel_reason: null,
                client_id: row.clientId, employee_schedule_id: row.employeeScheduleId, recipient_type: row.recipientType,
                recipient_phone: row.recipientPhone, template_key: row.templateKey, dedupe_key: row.dedupeKey,
                payload: row.payload, created_at: row.createdAt, updated_at: row.updatedAt, attempts: row.attempts,
                next_attempt_at: row.nextAttemptAt, claim_token: null, processing_deadline_at: null }];
        }) };
        const repo = new SbMessageTriggerJobRepository({} as never);
        return { old, fresh, tx, repo, sqls };
    }
    it("preserves retry state only with exact pending identity, generation and reviewed-row fences", async () => {
        const f = fixture();
        const result = await f.repo.upsertPendingForRuleGeneration(f.fresh, generation, false, false, f.tx as never, f.old);
        expect(result).toMatchObject({ id: f.old.id, attempts: 2, nextAttemptAt: f.old.nextAttemptAt, payload: f.fresh.payload });
        const update = f.sqls[1]!;
        const set = update.sql.split("WHERE")[0]!;
        for (const field of ["attempts", "next_attempt_at", "scheduled_for", "status", "claim_token"]) expect(set).not.toContain(field);
        for (const fence of ["job.id =", "job.branch_id =", "job.rule_id =", "job.client_id IS NOT DISTINCT FROM",
            "job.employee_schedule_id IS NOT DISTINCT FROM", "job.recipient_type =", "job.template_key =", "job.dedupe_key =",
            "job.scheduled_for =", "job.status = 'pending'", "job.canceled_by_user = false", "job.claim_token IS NULL",
            "job.processing_deadline_at IS NULL", "job.updated_at =", "job.payload ="]) expect(update.sql).toContain(fence);
        expect(update.sql).not.toContain("INSERT");
        expect(update.values).toEqual(expect.arrayContaining([f.old.id, f.old.branchId, f.old.ruleId, f.old.dedupeKey, f.old.scheduledFor, f.old.updatedAt]));
    });
    it.each(["key", "time", "rule", "branch", "recipient", "schedule", "client", "template", "canceled", "sent", "processing", "manual", "task", "claim", "deadline", "user"])("refuses %s drift without falling back to ordinary insertion", async drift => {
        const f = fixture();
        if (drift === "key") f.fresh.dedupeKey += "new";
        if (drift === "time") f.fresh.scheduledFor = new Date(generation.getTime() + 1);
        if (drift === "rule") f.old.ruleId += "old";
        if (drift === "branch") f.old.branchId += "old";
        if (drift === "recipient") f.old.recipientType = MessageTriggerRecipientType.CLIENT;
        if (drift === "schedule") f.old.employeeScheduleId = 92;
        if (drift === "client") f.old.clientId = 8;
        if (drift === "template") f.old.templateKey = MessageTriggerTemplateKey.INFO;
        if (["canceled", "sent", "processing"].includes(drift)) f.old.status = drift as "canceled" | "sent" | "processing";
        if (drift === "manual") f.old.ruleId = "manual:qa";
        if (drift === "task") f.old.payload.taskAutomationReference = {} as never;
        if (drift === "claim") f.old.claimToken = "claim";
        if (drift === "deadline") f.old.processingDeadlineAt = generation;
        if (drift === "user") f.old.canceledByUser = true;
        expect(await f.repo.upsertPendingForRuleGeneration(f.fresh, generation, false, false, f.tx as never, f.old)).toBeNull();
        expect(f.sqls).toHaveLength(1);
    });
    it("rejects a changed generation before refreshing and a lost exact-row CAS without fallback", async () => {
        const f = fixture();
        expect(await f.repo.upsertPendingForRuleGeneration(f.fresh, new Date(0), false, false, f.tx as never, f.old)).toBeNull();
        f.tx.$queryRaw.mockImplementationOnce(async () => [{ id: f.old.ruleId, branch_id: f.old.branchId, updated_at: generation, jobs_stale: false }]);
        f.tx.$queryRaw.mockImplementationOnce(async () => []);
        expect(await f.repo.upsertPendingForRuleGeneration(f.fresh, generation, false, false, f.tx as never, f.old)).toBeNull();
    });
    it("keeps ordinary upsert retry reset behavior unchanged", async () => {
        const f = fixture();
        const result = await f.repo.upsertPendingForRuleGeneration(f.fresh, generation, false, false, f.tx as never);
        expect(result).toMatchObject({ attempts: 0, nextAttemptAt: null });
        expect(f.sqls[1]!.sql).toContain('ON CONFLICT ("dedupe_key")');
        expect(f.sqls[1]!.sql).toContain("attempts = 0");
        expect(f.sqls[1]!.sql).toContain("next_attempt_at = NULL");
    });
});
