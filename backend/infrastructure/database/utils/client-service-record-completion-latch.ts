import type { Prisma } from "@prisma/client";

// admin_audit_event rows of this action are the completion latch and must never be pruned.
export const CLIENT_RECORD_COMPLETION_ACTION = "client.service_record_completion";

type LatchDb = Partial<Pick<Prisma.TransactionClient, "admin_audit_event">>;
type CompletionScope = { branchId: string; clientId: number };

export async function readClientRecordCompletionLatch(db: LatchDb, { branchId, clientId }: CompletionScope) {
    if (typeof db.admin_audit_event?.findFirst !== "function") return null;
    return db.admin_audit_event.findFirst({
        where: { branchId, action: CLIENT_RECORD_COMPLETION_ACTION, targetType: "client", targetId: String(clientId) },
        select: { createdAt: true, afterPayload: true },
    });
}

export async function loadLatchedClientIds(db: LatchDb, branchId: string, clientIds?: readonly number[]): Promise<number[]> {
    return (await loadLatchedClientTargets(db, branchId, clientIds)).map(Number);
}

export async function loadLatchedClientTargets(db: LatchDb, branchId: string, clientIds?: readonly number[]): Promise<string[]> {
    if (clientIds?.length === 0 || !db.admin_audit_event?.findMany) return [];
    const rows = await db.admin_audit_event.findMany({
        where: {
            branchId, action: CLIENT_RECORD_COMPLETION_ACTION, targetType: "client",
            ...(clientIds ? { targetId: { in: clientIds.map(String) } } : {}),
        },
        select: { targetId: true },
    });
    return rows.flatMap(({ targetId }) => targetId === null ? [] : [targetId]);
}

/** The client row lock makes the lookup and append one operation with the period and token writes. */
export async function appendClientRecordCompletionLatch(
    tx: Prisma.TransactionClient,
    { branchId, clientId }: CompletionScope,
    originalEndDate: Date,
    endDate: Date,
    completedAt: Date,
    appliedAt: Date,
): Promise<void> {
    await tx.admin_audit_event.create({
        data: {
            tenantId: branchId, branchId, action: CLIENT_RECORD_COMPLETION_ACTION, targetType: "client",
            targetId: String(clientId), outcome: "success", source: "service-record", createdAt: appliedAt,
            beforePayload: { endDate: originalEndDate.toISOString() },
            afterPayload: { endDate: endDate.toISOString(), completedAt: completedAt.toISOString() },
        },
    });
}
