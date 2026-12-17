import type { Prisma } from "@prisma/client";
import { buildTerminationSnapshot, compareTerminationSnapshot } from "application/policies/client-termination-snapshot.policy";
import { TODAY_SESSION_CUT_RULE, type SessionCutRule } from "domain/services/client-session-cut";
import { readLatestTerminationState, readTerminationSnapshotSource, type TerminationScope } from "./client-termination-latch";

type SessionCutRuleDb = Pick<Prisma.TransactionClient, "admin_audit_event" | "client" | "employee_schedule" | "service_record_case">;

export async function readSessionCutRule(
    db: SessionCutRuleDb,
    scope: TerminationScope,
    { serviceStatus, requestedEndDate }: { serviceStatus: string | null; requestedEndDate?: string | null },
): Promise<SessionCutRule> {
    if (serviceStatus !== "terminated") return TODAY_SESSION_CUT_RULE;

    const state = await readLatestTerminationState(db, scope);
    if (!state || state.resolution?.kind === "skipped") return TODAY_SESSION_CUT_RULE;
    if (state.resolution?.kind === "settled") {
        const recordedCases = await db.service_record_case.findMany({
            where: {
                ...scope,
                days: { some: { branchId: scope.branchId, locked: true } },
                OR: [{ babyId: null }, { baby: { is: { ...scope, active: true } } }],
            },
            select: { id: true },
        });
        return { kind: "settled", recordedCaseIds: new Set(recordedCases.map(({ id }) => id)) };
    }

    const source = await readTerminationSnapshotSource(db, scope);
    if (!source) return TODAY_SESSION_CUT_RULE;
    const current = buildTerminationSnapshot(source.client, source.schedules);
    if (requestedEndDate !== undefined) current.client.endDate = requestedEndDate;
    return compareTerminationSnapshot(state.requested.snapshot, current).changed
        ? TODAY_SESSION_CUT_RULE
        : { kind: "hold" };
}
