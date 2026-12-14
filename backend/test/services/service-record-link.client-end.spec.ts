import type { Prisma } from "@prisma/client";
import { canSendRecordLinkGroup } from "application/services/service-record-link-group-source";
import { MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import {
    SERVICE_RECORD_LINK_ENDED_REASON,
    SERVICE_RECORD_LINK_RULE_ID,
} from "domain/constants/service-record-link-message";
import {
    fenceRecordLinkAttempt,
    RECORD_LINK_RECOVERY_REFUSED,
} from "infrastructure/database/repositories/record-link-recovery.repository";

const now = new Date("2026-12-09T03:00:00.000Z");
const startDate = new Date("2026-11-20T00:00:00.000Z");
const bookingConfirmedAt = new Date("2026-11-01T00:00:00.000Z");
const yesterday = new Date("2026-12-08T00:00:00.000Z");
const today = new Date("2026-12-09T00:00:00.000Z");
const scheduleEnd = new Date("2026-12-20T00:00:00.000Z");

describe("canSendRecordLinkGroup at the client's service end", () => {
    const source = (endDate: Date, serviceStatus = "active", fetalConfirmation = "CONFIRMED", recordCompletion = "none") => ({
        recordCompletion,
        schedule: {
            endDate: scheduleEnd,
            client: { serviceStatus, startDate, endDate, bookingConfirmedAt, fetalConfirmation },
        },
    }) as Parameters<typeof canSendRecordLinkGroup>[0];

    it("refuses automatic sends but allows manual sends after the client ends before the schedule", () => {
        const group = source(yesterday);

        expect(canSendRecordLinkGroup(group, false, now)).toBe(false);
        expect(canSendRecordLinkGroup(group, true, now)).toBe(true);
    });

    it("allows automatic sends through the end date, stopping exactly at next-day midnight in Korea", () => {
        const group = source(today);

        expect(canSendRecordLinkGroup(group, false, now)).toBe(true);
        expect(canSendRecordLinkGroup(group, false, new Date("2026-12-09T14:59:59.999Z"))).toBe(true);
        expect(canSendRecordLinkGroup(group, false, new Date("2026-12-09T15:00:00.000Z"))).toBe(false);
    });

    it("allows automatic sends when the active client and schedule share a future end date", () => {
        expect(canSendRecordLinkGroup(source(scheduleEnd), false, now)).toBe(true);
    });

    it("refuses automatic sends but allows manual sends when records were completed early", () => {
        const group = source(scheduleEnd, "active", "CONFIRMED", "complete");

        expect(canSendRecordLinkGroup(group, false, now)).toBe(false);
        expect(canSendRecordLinkGroup(group, true, now)).toBe(true);
    });

    it("refuses manual and automatic sends for a latched client with a future end date", () => {
        const group = source(scheduleEnd, "active", "CONFIRMED", "latched");

        expect(canSendRecordLinkGroup(group, true, now)).toBe(false);
        expect(canSendRecordLinkGroup(group, false, now)).toBe(false);
    });

    it.each([
        ["terminated client", "terminated", "CONFIRMED"],
        ["unconfirmed fetal confirmation", "active", "UNCONFIRMED"],
    ])("refuses automatic and manual sends for %s", (_label, status, confirmation) => {
        const group = source(scheduleEnd, status, confirmation);

        expect(canSendRecordLinkGroup(group, false, now)).toBe(false);
        expect(canSendRecordLinkGroup(group, true, now)).toBe(false);
    });
});

describe("fenceRecordLinkAttempt at the client's service end", () => {
    const createFenceFixture = (endDate: Date, successor = false) => {
        const stage = successor ? "processing" : "pending";
        const recipientPhone = "010-1111-2222";
        const payload = {
            scheduleId: 10, employeeId: 30, scheduleIncarnationId: "assignment-1", memberId: "member-1",
            recipientName: "테스트 제공인력", recipientPhone, templateVariables: {},
        };
        const job = {
            id: "job-1",
            branchId: "branch-1",
            clientId: 20,
            employeeScheduleId: payload.scheduleId,
            claimToken: successor ? "claim-1" : null,
            dedupeKey: successor ? "record-retry:original" : `${SERVICE_RECORD_LINK_RULE_ID}:schedule:10:primary`,
            recipientPhone,
            ruleId: SERVICE_RECORD_LINK_RULE_ID,
            templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            payload,
        };
        const schedule = {
            id: payload.scheduleId,
            incarnationId: payload.scheduleIncarnationId,
            branchId: job.branchId,
            clientId: job.clientId,
            primaryEmployeeId: payload.employeeId,
            replaced: false,
            terminatedAt: null,
            startDate,
            endDate: scheduleEnd,
            client: { branchId: job.branchId, deletedAt: null, serviceStatus: "active", startDate, endDate,
                bookingConfirmedAt, fetalConfirmation: null },
            primaryEmployee: { branchId: job.branchId, deletedAt: null, phone: job.recipientPhone },
        };
        const row = {
            ...job,
            status: stage,
            scheduledFor: startDate,
            originalJobId: successor ? "original" : null,
            recoveryEpoch: successor ? bookingConfirmedAt : null,
        };
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([{ approved: true }]),
            employee_schedule: { findFirst: jest.fn().mockResolvedValue(schedule) },
            service_record_case: { findMany: jest.fn().mockResolvedValue([{ id: "case-1" }]) },
            message_log: { findFirst: jest.fn().mockResolvedValue(null) },
            message_trigger_rule_branch_override: {
                findUnique: jest.fn().mockResolvedValue({ canceledRetryEnabledAt: bookingConfirmedAt, isActive: true }),
            },
            message_trigger_job: {
                findFirst: jest.fn().mockResolvedValue(null).mockResolvedValueOnce(row),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        if (successor) {
            tx.message_trigger_job.findFirst.mockResolvedValueOnce({ scheduledFor: startDate, payload });
        }
        const attempt = () => fenceRecordLinkAttempt(tx as unknown as Prisma.TransactionClient, job, now, stage);
        return { job, tx, attempt };
    };

    it("cancels a pending automatic link when the client ended yesterday but the schedule is still open", async () => {
        const { attempt, job, tx } = createFenceFixture(yesterday);

        await expect(attempt()).resolves.toEqual({ kind: "stale", reason: SERVICE_RECORD_LINK_ENDED_REASON });
        expect(tx.message_trigger_job.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: job.id, branchId: job.branchId, status: "pending" }),
            data: expect.objectContaining({ status: "canceled", canceledAt: now, cancelReason: SERVICE_RECORD_LINK_ENDED_REASON }),
        });
    });

    it("cancels a pending automatic link when records complete before the end date", async () => {
        const { attempt, job, tx } = createFenceFixture(scheduleEnd);
        tx.service_record_case.findMany.mockResolvedValueOnce([{ clientId: job.clientId, completedAt: now, status: "IN_PROGRESS" }]);

        await expect(attempt()).resolves.toEqual({ kind: "stale", reason: SERVICE_RECORD_LINK_ENDED_REASON });
        expect(tx.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: "canceled", cancelReason: SERVICE_RECORD_LINK_ENDED_REASON }),
        }));
    });

    it("allows a pending automatic link on the client's end date", async () => {
        const { attempt, tx } = createFenceFixture(today);

        await expect(attempt()).resolves.toEqual({ kind: "allow" });
        expect(tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
    });

    it("cancels a pending automatic link exactly at next-day midnight in Korea", async () => {
        const before = createFenceFixture(today);
        const lastMillisecond = new Date("2026-12-09T14:59:59.999Z");
        await expect(fenceRecordLinkAttempt(before.tx as unknown as Prisma.TransactionClient, before.job, lastMillisecond, "pending"))
            .resolves.toEqual({ kind: "allow" });
        expect(before.tx.message_trigger_job.updateMany).not.toHaveBeenCalled();

        const at = createFenceFixture(today);
        const midnight = new Date("2026-12-09T15:00:00.000Z");
        await expect(fenceRecordLinkAttempt(at.tx as unknown as Prisma.TransactionClient, at.job, midnight, "pending"))
            .resolves.toEqual({ kind: "stale", reason: SERVICE_RECORD_LINK_ENDED_REASON });
        expect(at.tx.message_trigger_job.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: at.job.id, branchId: at.job.branchId, status: "pending" }),
            data: expect.objectContaining({ status: "canceled", canceledAt: midnight, cancelReason: SERVICE_RECORD_LINK_ENDED_REASON }),
        });
    });

    it("keeps the existing refusal reason for a claimed recovery successor after the client ends", async () => {
        const { attempt, job, tx } = createFenceFixture(yesterday, true);

        await expect(attempt()).resolves.toEqual({ kind: "stale", reason: RECORD_LINK_RECOVERY_REFUSED });
        expect(tx.message_trigger_rule_branch_override.findUnique).toHaveBeenCalledTimes(1);
        expect(tx.message_trigger_job.updateMany).toHaveBeenCalledWith({
            where: expect.objectContaining({ id: job.id, status: "processing", claimToken: job.claimToken }),
            data: expect.objectContaining({ status: "canceled", cancelReason: RECORD_LINK_RECOVERY_REFUSED }),
        });
    });
});
