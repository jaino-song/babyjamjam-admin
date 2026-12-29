import { SERVICE_RECORD_BUNDLE_TOKEN_PREFIX } from "@babyjamjam/shared/message/service-record-links";
import { Prisma } from "@prisma/client";

import { MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { SERVICE_RECORD_LINK_RULE_ID, SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY } from "domain/constants/service-record-link-message";
import type { MessageLogEntity } from "domain/entities/message-log.entity";

export const RECORD_LINK_GROUP_LOG_MARKER = "recordLinkGroupVersion";

export function hasSettledRecordLinkCarrierOutcome(log: { providerAcceptanceState: string; status: string }): boolean {
    return ["accepted", "rejected", "reconciled_delivered", "reconciled_not_delivered"].includes(log.providerAcceptanceState)
        || (log.providerAcceptanceState === "legacy" && ["sent", "failed"].includes(log.status));
}

interface LegacyLinkOccurrence {
    branchId: string;
    clientId: number;
    scheduleId: number;
    incarnationId: string;
    employeeId: number;
    phone: string;
}

function recordLinkCredential(text: string): string | null {
    const tokens = new Set(Array.from(text.matchAll(/https?:\/\/[^\s/]+\/service-record\/(efl_[\w-]+)(?=[\s?#]|$)/g), match => match[1]!));
    const [token] = tokens;
    return tokens.size === 1 && token && !token.startsWith(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX) ? token : null;
}

/** An earlier refusal can retain the marker written when its retry outcome was unknown. */
export function hasReconciledLegacyLinkRetry(log: MessageLogEntity, family: readonly MessageLogEntity[]): boolean {
    return log.templateKey === SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY && log.status === "failed"
        && log.providerAcceptanceState === "rejected" && log.variables["retrySafety"] === "uncertain"
        && !Object.prototype.hasOwnProperty.call(log.variables, RECORD_LINK_GROUP_LOG_MARKER)
        && family.some(child => child.variables["retryOfLogId"] === String(log.id)
            && child.templateKey === log.templateKey && child.provider === log.provider && child.branchId === log.branchId
            && child.clientId === log.clientId && child.triggerJobId === log.triggerJobId && child.receiver === log.receiver
            && child.providerAcceptanceState === "reconciled_not_delivered");
}

/** Normalize legacy attempts and their descendants without changing historical evidence. */
export async function readLegacyLinkOccurrence(tx: Prisma.TransactionClient, occurrence: LegacyLinkOccurrence, lock = false) {
    const { branchId, clientId, scheduleId, incarnationId, employeeId, phone } = occurrence;
    const jobs = await tx.$queryRaw<Array<{ id: string; status: string; canceledByUser: boolean }>>(Prisma.sql`
        SELECT id, status, canceled_by_user AS "canceledByUser"
        FROM message_trigger_job
        WHERE branch_id = ${branchId}::uuid AND client_id = ${clientId} AND employee_schedule_id = ${scheduleId}
          AND rule_id = ${SERVICE_RECORD_LINK_RULE_ID} AND template_key = ${MessageTriggerTemplateKey.SERVICE_RECORD_LINK}
          AND recipient_employee_id IS NULL AND NOT (payload ? 'recordLinkGroup')
          AND payload->>'employeeId' = ${String(employeeId)}
          AND COALESCE(payload->>'scheduleId', ${String(scheduleId)}) = ${String(scheduleId)}
          AND COALESCE(payload->>'scheduleIncarnationId', ${incarnationId}) = ${incarnationId}
          AND regexp_replace(COALESCE(recipient_phone, payload->>'recipientPhone'), '[^0-9]', '', 'g') = ${phone}
        ${lock ? Prisma.sql`ORDER BY id FOR UPDATE` : Prisma.empty}
    `);
    const ids = await tx.$queryRaw<Array<{ id: number }>>(Prisma.sql`
        WITH RECURSIVE attempts AS (
            SELECT log.id
            FROM message_log log
            WHERE log.branch_id = ${branchId}::uuid AND log.provider = 'aligo_sms'
              AND log.template_key = ${SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY}
              AND (log.client_id IS NULL OR log.client_id = ${clientId})
              AND regexp_replace(log.receiver, '[^0-9]', '', 'g') = ${phone}
              AND NOT (log.variables ? ${RECORD_LINK_GROUP_LOG_MARKER})
              AND (
                ${jobs.length ? Prisma.sql`log.trigger_job_id IN (${Prisma.join(jobs.map(job => job.id))}) OR` : Prisma.empty}
                (log.trigger_job_id IS NULL AND log.client_id = ${clientId}
                 AND log.variables->>'scheduleId' = ${String(scheduleId)}
                 AND log.variables->>'employeeId' = ${String(employeeId)}
                 AND COALESCE(log.variables->>'scheduleIncarnationId', ${incarnationId}) = ${incarnationId})
              )
            UNION
            SELECT child.id
            FROM message_log child
            JOIN attempts parent ON child.variables->>'retryOfLogId' = parent.id::text
            WHERE child.branch_id = ${branchId}::uuid AND child.provider = 'aligo_sms'
              AND child.template_key = ${SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY}
              AND (child.client_id IS NULL OR child.client_id = ${clientId})
              AND regexp_replace(child.receiver, '[^0-9]', '', 'g') = ${phone}
        )
        ${lock ? Prisma.sql`
            SELECT log.id FROM message_log log JOIN attempts ON attempts.id = log.id ORDER BY log.id FOR UPDATE OF log
        ` : Prisma.sql`SELECT id FROM attempts`}
    `);
    const logs = ids.length ? await tx.message_log.findMany({
        where: { branchId, id: { in: ids.map(({ id }) => id) } },
        select: { id: true, triggerJobId: true, status: true, variables: true, messageBody: true, aligoMid: true,
            providerAcceptanceState: true, providerAcceptedAt: true, providerCallStartedAt: true, carrierResultState: true,
            occurrenceClaimsAccepted: { where: { branchId, state: "accepted" }, take: 1, select: { occurrenceKey: true } } },
    }) : [];
    const reconciledParents = new Set(logs.filter(log => log.providerAcceptanceState === "reconciled_not_delivered")
        .map(log => (log.variables as Prisma.JsonObject | null)?.["retryOfLogId"]));
    const rejected = [];
    const acceptedCredentials = new Set<string>();
    const acceptedJobs = new Set<string>();
    let unresolved = jobs.some(job => job.status === "dispatching");
    for (const log of logs) {
        const variables = log.variables as Prisma.JsonObject | null;
        const safety = variables?.["retrySafety"];
        const accepted = log.providerAcceptedAt || log.occurrenceClaimsAccepted.length > 0
            || log.carrierResultState === "delivered" || ["accepted", "reconciled_delivered"].includes(log.providerAcceptanceState);
        if (accepted || log.status === "sent" || log.carrierResultState === "failed"
            || safety === "partial" || safety === "delivered" || safety === "accepted") {
            const credential = accepted ? recordLinkCredential(log.messageBody) : null;
            if (!credential || safety === "uncertain" || safety === "partial"
                || !["legacy", "accepted", "reconciled_delivered"].includes(log.providerAcceptanceState)
                || Object.prototype.hasOwnProperty.call(variables ?? {}, RECORD_LINK_GROUP_LOG_MARKER)) {
                unresolved = true;
                continue;
            }
            acceptedCredentials.add(credential);
            if (log.triggerJobId) acceptedJobs.add(log.triggerJobId);
        } else if (log.status === "failed" && ["rejected", "reconciled_not_delivered"].includes(log.providerAcceptanceState)) {
            if (safety === "uncertain" && !reconciledParents.has(String(log.id))) {
                unresolved = true;
            }
            rejected.push({ id: log.id, messageBody: log.messageBody, credential: recordLinkCredential(log.messageBody) });
        } else if (log.providerAcceptanceState !== "prepared" || log.providerCallStartedAt || log.aligoMid) {
            // A prepared retry already carries retrySafety=uncertain before its provider call starts.
            unresolved = true;
        }
    }
    const sentJobs = jobs.filter(job => job.status === "sent");
    // Every independent attempt must be resolved before a confirmed scalar URL can be handed over.
    const acceptedCredential = !unresolved && acceptedCredentials.size === 1 && sentJobs.every(job => acceptedJobs.has(job.id))
        ? [...acceptedCredentials][0]! : null;
    const settledRetryParents = new Set(logs.filter(log => ["reconciled_delivered", "reconciled_not_delivered"].includes(log.providerAcceptanceState))
        .map(log => (log.variables as Prisma.JsonObject | null)?.["retryOfLogId"]));
    const settled = !jobs.some(job => ["pending", "processing", "needs_setup", "dispatching"].includes(job.status))
        && logs.every(log => {
            const safety = (log.variables as Prisma.JsonObject | null)?.["retrySafety"];
            if (log.status === "pending" || safety === "partial"
                || (safety === "uncertain" && !settledRetryParents.has(String(log.id)))) return false;
            return hasSettledRecordLinkCarrierOutcome(log)
                || (log.providerAcceptanceState === "prepared" && !log.providerCallStartedAt && !log.providerAcceptedAt && !log.aligoMid);
        });
    return { jobs, blocked: unresolved || sentJobs.length > 0 || acceptedCredentials.size > 0, rejected, acceptedCredential, settled };
}
