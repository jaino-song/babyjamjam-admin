import type { Prisma } from "@prisma/client";

import { isAutomaticServiceStatusTransitionAllowed } from "domain/value-objects/service-status.vo";
import { loadClientServiceStatus } from "infrastructure/database/utils/client-record-completion.loader";

export type ClientServiceStatusReconcileDb = Pick<Prisma.TransactionClient, "client" | "service_record_case">;
export type ClientServiceStatusReconcileResult = "updated" | "unchanged" | "stale" | "skipped";

/** Brings the stored client.serviceStatus in line with the record-completion rule. */
export async function reconcileClientServiceStatus(
    db: ClientServiceStatusReconcileDb,
    target: { branchId: string; clientId: number },
    now: Date = new Date(),
): Promise<ClientServiceStatusReconcileResult> {
    const { branchId, clientId } = target;
    const client = await db.client.findFirst({
        where: { id: clientId, branchId },
        select: { id: true, deletedAt: true, serviceStatus: true, startDate: true, endDate: true, bookingConfirmedAt: true },
    });
    if (!client || client.deletedAt !== null) return "skipped";

    const current = client.serviceStatus;
    const next = await loadClientServiceStatus(db, branchId, clientId, client, now);
    if (!isAutomaticServiceStatusTransitionAllowed(current, next)) return "unchanged";

    const result = await db.client.updateMany({
        where: {
            id: clientId, branchId, serviceStatus: current, deletedAt: null,
            startDate: client.startDate, endDate: client.endDate, bookingConfirmedAt: client.bookingConfirmedAt,
        },
        data: { serviceStatus: next },
    });

    return result.count === 1 ? "updated" : "stale";
}
