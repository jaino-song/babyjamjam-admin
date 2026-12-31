import { NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { clientCodeOnlyProblemBody } from "application/usecases/client/client-write-validation";
import { applySessionCut, type SessionCutRule } from "domain/services/client-session-cut";
import { readSessionCutRule } from "infrastructure/database/utils/client-session-cut-rule";

type ClientScope = { branchId: string; clientId: number };
export type SessionCountsByCase = ReadonlyMap<string, number | null>;

export async function readClientCaseSessionCounts(
    db: Pick<Prisma.TransactionClient, "service_record_case">, scope: ClientScope,
): Promise<Map<string, number | null>> {
    const cases = await db.service_record_case.findMany({
        where: scope,
        select: { id: true, requiredSessionCount: true },
    });
    return new Map(cases.map(({ id, requiredSessionCount }) => [id, requiredSessionCount]));
}

function lowestLoweredCount(before: SessionCountsByCase, after: SessionCountsByCase): number | null {
    let lowest: number | null = null;
    for (const [id, count] of after) {
        const previous = before.get(id);
        if (previous != null && count != null && count < previous && (lowest === null || count < lowest)) {
            lowest = count;
        }
    }
    return lowest;
}

export function chooseSessionCutCount(
    before: SessionCountsByCase, after: SessionCountsByCase, rule: SessionCutRule,
): number | null {
    if (rule.kind === "hold") return null;
    const lowest = lowestLoweredCount(before, after);
    if (lowest === null || rule.kind === "today") return lowest;

    let largestRecorded: number | null = null;
    for (const id of rule.recordedCaseIds) {
        const count = after.get(id);
        if (count != null && (largestRecorded === null || count > largestRecorded)) largestRecorded = count;
    }
    return largestRecorded ?? lowest;
}

export async function reconcileClientSessionCut(
    db: Prisma.TransactionClient, scope: ClientScope, before: SessionCountsByCase, rule?: SessionCutRule,
): Promise<boolean> {
    const after = await readClientCaseSessionCounts(db, scope);
    if (lowestLoweredCount(before, after) === null) return false;

    const where = { id: scope.clientId, branchId: scope.branchId };
    const client = await db.client.findFirst({
        where,
        select: {
            serviceStatus: true,
            duration: true, fullPrice: true, grant: true, actualPrice: true,
            originalDuration: true, originalFullPrice: true, originalGrant: true, originalActualPrice: true,
        },
    });
    if (!client) throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));

    const newCount = chooseSessionCutCount(before, after, rule ?? await readSessionCutRule(db, scope, {
        serviceStatus: client.serviceStatus,
    }));
    if (newCount === null) return false;
    const data = applySessionCut(client, newCount);
    if (!data) return false;
    const { count } = await db.client.updateMany({ where, data });
    if (count === 0) throw new NotFoundException(clientCodeOnlyProblemBody("RESOURCE_NOT_FOUND", "고객을 찾을 수 없습니다."));
    return true;
}
