import type { Prisma } from "@prisma/client";
import { CLIENT_TERMINATION_MESSAGE_CANCEL_REASON, isClientServiceDateMessageRule, TERMINATION_MESSAGE_EVENTS } from "domain/constants/message-automation-policy";
import { MessageTriggerRecipientType } from "domain/constants/message-trigger-catalog";
import { isManualMessageTriggerJob } from "domain/constants/message-trigger-job-ownership";

interface ClientScope {
    branchId: string;
    clientId: number;
}

interface TerminationCoveredJob {
    id: string;
    ruleId: string;
    dedupeKey: string;
    status: string;
    updatedAt: Date;
}

export function isTerminationCoveredJob(
    job: Parameters<typeof isManualMessageTriggerJob>[0] & { employeeScheduleId: number | null; status: string },
    rule: Parameters<typeof isClientServiceDateMessageRule>[0],
): boolean {
    return job.employeeScheduleId === null
        && (job.status === "pending" || job.status === "needs_setup")
        && isClientServiceDateMessageRule(rule)
        && !isManualMessageTriggerJob(job);
}

function terminationCoveredJobWhere(scope: ClientScope): Prisma.message_trigger_jobWhereInput {
    return {
        ...scope,
        employeeScheduleId: null,
        status: { in: ["pending", "needs_setup"] },
        rule: {
            eventType: { in: [...TERMINATION_MESSAGE_EVENTS] },
            recipientType: MessageTriggerRecipientType.CLIENT,
        },
    };
}

export async function selectTerminationCoveredJobsInTransaction(
    tx: Prisma.TransactionClient,
    scope: ClientScope,
): Promise<TerminationCoveredJob[]> {
    const candidates = await tx.message_trigger_job.findMany({
        where: terminationCoveredJobWhere(scope),
        select: { id: true, ruleId: true, dedupeKey: true, status: true, updatedAt: true, templateKey: true },
        orderBy: { id: "asc" },
    });
    return candidates.filter(job => !isManualMessageTriggerJob(job))
        .map(({ id, ruleId, dedupeKey, status, updatedAt }) => ({ id, ruleId, dedupeKey, status, updatedAt }));
}

export async function cancelTerminatedClientAutomaticJobsInTransaction(
    tx: Prisma.TransactionClient,
    scope: ClientScope,
    now: Date,
): Promise<{ canceledJobIds: string[] }> {
    const jobs = await selectTerminationCoveredJobsInTransaction(tx, scope);
    if (!jobs.length) return { canceledJobIds: [] };
    const canceled = await tx.message_trigger_job.updateManyAndReturn({
        where: {
            ...terminationCoveredJobWhere(scope),
            OR: jobs.map(({ id, ruleId, dedupeKey }) => ({ id, ruleId, dedupeKey })),
        },
        data: {
            status: "canceled",
            canceledAt: now,
            nextAttemptAt: null,
            claimToken: null,
            cancelReason: CLIENT_TERMINATION_MESSAGE_CANCEL_REASON,
        },
        select: { id: true },
    });
    return { canceledJobIds: canceled.map(({ id }) => id).sort() };
}
