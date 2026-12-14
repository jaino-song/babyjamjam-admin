import { randomUUID } from "node:crypto";
import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { AgentAutomationRecordStoreService } from "application/agent/agent-automation-record-store.service";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import {
    CAREGIVER_DATE_WINDOW_DAYS,
    getCompletedClientServiceRecordDueAt,
    getServiceRecordFinalizationDueAt,
} from "domain/constants/service-record-link-message";
import { CLIENT_DATE_AUTOMATION_CHANGED_REASON } from "domain/constants/message-automation-intent";
import { MessageTriggerEventType, MessageTriggerOffsetType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { countableServiceRecordCaseWhere, FINALIZED_SERVICE_RECORD_CASE_STATUSES } from "domain/repositories/client-record-completion";
import { clientRecordCompletionRuleApplies, isManualStatus, SERVICE_STATUS } from "domain/value-objects/service-status.vo";
import {
    appendClientRecordCompletionLatch,
    readClientRecordCompletionLatch,
} from "infrastructure/database/utils/client-service-record-completion-latch";
import { persistReevaluationIntents, writeClientSchedulePeriod } from "./service-record-schedule-realignment.service";

const DAY_MS = 86_400_000;

export function isCountedServiceRecordDay(
    day: { serviceDate: Date; caseSessionIndex: number | null },
    record: { startDate: Date | null; endDate: Date | null },
    required: number,
): boolean {
    const date = Date.parse(day.serviceDate.toISOString().slice(0, 10));
    return (day.caseSessionIndex === null || day.caseSessionIndex <= required)
        && (!record.startDate || date >= record.startDate.getTime() - CAREGIVER_DATE_WINDOW_DAYS * DAY_MS)
        && (!record.endDate || date <= record.endDate.getTime() + CAREGIVER_DATE_WINDOW_DAYS * DAY_MS);
}

/** The caller owns the client write lock. All changes roll back with the submission. */
export async function applyClientServiceRecordCompletion(
    tx: Prisma.TransactionClient,
    scope: { branchId: string; clientId: number },
    appliedAt: Date,
    fence?: AgentAutomationRecordStoreService,
    options: { backfill?: boolean } = {},
): Promise<boolean> {
    if (!tx.admin_audit_event?.findFirst || await readClientRecordCompletionLatch(tx, scope)) return false;

    const { branchId, clientId } = scope;
    const client = await tx.client.findFirst({
        where: { branchId, id: clientId, deletedAt: null },
        select: { startDate: true, endDate: true, serviceStatus: true, bookingConfirmedAt: true },
    });
    if (!client?.startDate || !client.endDate || !client.bookingConfirmedAt
        || isManualStatus(client.serviceStatus) || !clientRecordCompletionRuleApplies(client.endDate)) return false;

    const records = await tx.service_record_case.findMany({
        where: { ...scope, ...countableServiceRecordCaseWhere() },
        select: {
            startDate: true, endDate: true, status: true, finalizedAt: true, completedAt: true, requiredSessionCount: true,
            days: {
                where: { branchId, locked: true, momApproval: "approved" },
                select: { serviceDate: true, caseSessionIndex: true },
            },
        },
    });
    let completedAt: Date | undefined;
    let lastServiceDate: Date | undefined;
    for (const record of records) {
        const { requiredSessionCount: required } = record;
        if (!record.completedAt || required === null || required <= 0
            || (options.backfill && (record.finalizedAt || FINALIZED_SERVICE_RECORD_CASE_STATUSES.some((status) => status === record.status)))) return false;
        const days = record.days.filter((day) => isCountedServiceRecordDay(day, record, required));
        if (days.length !== required) return false;
        if (!completedAt || record.completedAt > completedAt) completedAt = record.completedAt;
        for (const { serviceDate } of days) {
            if (!lastServiceDate || serviceDate > lastServiceDate) lastServiceDate = serviceDate;
        }
    }
    if (!completedAt || !lastServiceDate) return false;

    const originalEndDate = client.endDate;
    const endDate = new Date(lastServiceDate.toISOString().slice(0, 10));
    const schedules = await tx.employee_schedule.findMany({
        where: { ...scope, replaced: false, terminatedAt: null },
        select: { id: true, endDate: true },
        orderBy: { id: "asc" },
    });
    const movedSchedules = schedules.filter((schedule) => schedule.endDate.getTime() !== endDate.getTime());
    const scheduleIds = movedSchedules.map(({ id }) => id);
    if (scheduleIds.length) await fence?.appendScheduleWriteFence(tx, { ...scope, mutationId: randomUUID(), scheduleIds });
    for (const schedule of movedSchedules) await writeClientSchedulePeriod(tx, scope, schedule.id, { endDate });

    const updated = await tx.client.updateMany({
        where: { id: clientId, branchId, deletedAt: null, endDate: originalEndDate, serviceStatus: client.serviceStatus },
        data: { endDate, serviceStatus: SERVICE_STATUS.COMPLETED },
    });
    if (updated.count !== 1) throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));

    const caseOwner = scope;
    await tx.service_record_case.updateMany({
        where: { ...caseOwner, OR: [{ endDate: null }, { endDate: { not: endDate } }] },
        data: { endDate, finalizationDueAt: getServiceRecordFinalizationDueAt(endDate), version: { increment: 1 } },
    });
    if (schedules.length) {
        await tx.service_record_assignment.updateMany({
            where: { branchId, serviceRecordCase: { is: caseOwner },
                scheduleId: { in: schedules.map(({ id }) => id) }, endDate: { not: endDate } },
            data: { endDate },
        });
    }
    const expiresAt = getCompletedClientServiceRecordDueAt(completedAt);
    await tx.service_record_token.updateMany({
        where: {
            branchId, revokedAt: null, expiresAt: { gt: expiresAt },
            OR: [
                { serviceRecordCase: { is: caseOwner } },
                { serviceRecordCaseId: null, schedule: { is: caseOwner } },
            ],
        },
        data: { expiresAt },
    });
    const dispatchAt = options.backfill ? appliedAt : completedAt;
    await appendClientRecordCompletionLatch(tx, scope, originalEndDate, endDate, completedAt, dispatchAt);
    await tx.message_trigger_job.updateMany({
        where: {
            ...scope, status: { in: ["pending", "processing", "needs_setup"] }, canceledByUser: false,
            rule: { is: {
                branchId, eventType: MessageTriggerEventType.SERVICE_END,
                OR: [
                    { offsetType: MessageTriggerOffsetType.BEFORE_DAYS },
                    { templateKey: MessageTriggerTemplateKey.SERVICE_END_REMINDER },
                ],
            } },
        },
        data: {
            status: "canceled", canceledAt: dispatchAt, nextAttemptAt: null, claimToken: null,
            cancelReason: CLIENT_DATE_AUTOMATION_CHANGED_REASON,
        },
    });
    await persistReevaluationIntents(tx, { ...scope, scheduleIds, intentAt: dispatchAt, recordCompletion: true });
    return true;
}
