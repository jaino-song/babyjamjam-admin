import type { Prisma } from "@prisma/client";

import { completionOfCountableCases, countableServiceRecordCaseWhere } from "domain/repositories/client-record-completion";
import {
    clientRecordCompletionRuleApplies,
    resolveClientServiceState,
    SERVICE_STATUS,
    type ClientRecordCompletion,
    type ClientServiceStateFacts,
    type ServiceStatusType,
} from "domain/value-objects/service-status.vo";

export type ClientRecordCompletionDb = Pick<Prisma.TransactionClient, "service_record_case">;

/** Record completion per client id; an id that is missing from the map means "none". */
export async function loadClientRecordCompletion(
    db: ClientRecordCompletionDb,
    branchId: string,
    clientIds: readonly number[],
): Promise<Map<number, ClientRecordCompletion>> {
    const uniqueClientIds = [...new Set(clientIds)];
    const completionByClientId = new Map<number, ClientRecordCompletion>();
    if (uniqueClientIds.length === 0) return completionByClientId;

    const rows = await db.service_record_case.findMany({
        where: { branchId, clientId: { in: uniqueClientIds }, ...countableServiceRecordCaseWhere() },
        select: { clientId: true, completedAt: true, status: true },
    });

    const casesByClientId = new Map<number, typeof rows>();
    for (const row of rows) {
        if (row.clientId === null) continue;

        const cases = casesByClientId.get(row.clientId);
        if (cases) {
            cases.push(row);
        } else {
            casesByClientId.set(row.clientId, [row]);
        }
    }

    for (const [clientId, cases] of casesByClientId) {
        completionByClientId.set(clientId, completionOfCountableCases(cases));
    }
    return completionByClientId;
}

/** For callers that only need the status, cases can change an in-period client's result. */
export async function loadClientServiceStatus(
    db: ClientRecordCompletionDb,
    branchId: string | null,
    clientId: number,
    facts: ClientServiceStateFacts,
    now = new Date(),
): Promise<ServiceStatusType> {
    const status = resolveClientServiceState(facts, "none", now).status;
    if (!branchId || status !== SERVICE_STATUS.ACTIVE || !clientRecordCompletionRuleApplies(facts.endDate)) {
        return status;
    }

    const completion = (await loadClientRecordCompletion(db, branchId, [clientId])).get(clientId) ?? "none";
    return resolveClientServiceState(facts, completion, now).status;
}
