import { NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { clientCodeOnlyProblemBody } from "application/usecases/client/client-write-validation";
import { applySessionCut } from "domain/services/client-session-cut";

type ClientScope = { branchId: string; clientId: number };
export type SessionCountsByCase = ReadonlyMap<string, number | null>;

export async function readClientCaseSessionCounts(
    db: Prisma.TransactionClient, scope: ClientScope,
): Promise<Map<string, number | null>> {
    const cases = await db.service_record_case.findMany({
        where: scope,
        select: { id: true, requiredSessionCount: true },
    });
    return new Map(cases.map(({ id, requiredSessionCount }) => [id, requiredSessionCount]));
}

export async function reconcileClientSessionCut(
    db: Prisma.TransactionClient, scope: ClientScope, before: SessionCountsByCase,
): Promise<boolean> {
    const after = await readClientCaseSessionCounts(db, scope);
    let newCount: number | null = null;
    for (const [id, count] of after) {
        const previous = before.get(id);
        if (previous != null && count != null && count < previous && (newCount === null || count < newCount)) {
            newCount = count;
        }
    }
    if (newCount === null) return false;

    const where = { id: scope.clientId, branchId: scope.branchId };
    const client = await db.client.findFirst({
        where,
        select: {
            duration: true, fullPrice: true, grant: true, actualPrice: true,
            originalDuration: true, originalFullPrice: true, originalGrant: true, originalActualPrice: true,
        },
    });
    if (!client) throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));

    const data = applySessionCut(client, newCount);
    if (!data) return false;
    const { count } = await db.client.updateMany({ where, data });
    if (count === 0) throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
    return true;
}
