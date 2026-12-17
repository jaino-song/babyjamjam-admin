import { trimCaseAtDate, type ClientEndDateChangeCase, type TrimCase } from "./client-end-date-change.policy";

export interface TerminationSettlementCase extends Pick<
    ClientEndDateChangeCase, "caseId" | "requiredSessionCount" | "planned" | "blockingReasons" | "rows"
> {
    statusBeforePress: string;
    retired: boolean;
    finalizing: boolean;
    finalized: boolean;
    documentsBlockTrim: boolean;
    hasCurrentRevision: boolean;
}

export interface TerminationSettlementInput {
    client: { startDate: string | null; endDate: string | null; duration: number | null };
    actorIsUuid: boolean;
    cases: TerminationSettlementCase[];
}

export type CaseSettlementResult =
    | (TrimCase & { result: "TRIMMED"; date: string })
    | (TrimCase & { result: "UNCHANGED"; date: string })
    | { caseId: string; before: number | null; result: "KEPT"; reason: string }
    | { caseId: string; before: number | null; result: "NOT_COUNTED" };

export interface TerminationSettlementPlan {
    outcome: "RETRY_FINALIZING" | "NO_RECORD" | "BEFORE_START" | "SETTLE";
    lastRecordDate: string | null;
    endDate: string | null;
    cases: CaseSettlementResult[];
    clientCount: number | null;
}

function latestCaseRecordDate(entry: TerminationSettlementCase): string | null {
    let latest: string | null = null;
    for (const row of entry.rows) {
        if ((row.submitted || entry.finalized) && (latest === null || row.serviceDate > latest)) {
            latest = row.serviceDate;
        }
    }
    return latest;
}

function settleCase(entry: TerminationSettlementCase, date: string | null, actorIsUuid: boolean): CaseSettlementResult {
    const { caseId, requiredSessionCount: before } = entry;
    const kept = (reason: string): CaseSettlementResult => ({ caseId, before, result: "KEPT", reason });

    if (entry.retired || date === null) return { caseId, before, result: "NOT_COUNTED" };
    if (entry.finalized) return kept("FINALIZED");
    if (before === null) return kept("NO_COUNT");

    const trim = trimCaseAtDate(entry, date, before);
    if (trim.kind === "blocked_projection") return kept("BLOCKED_PROJECTION");
    if (trim.kind === "conflict") return kept(trim.code);
    if (trim.case.removedSessionIndexes.length === 0) return { ...trim.case, result: "UNCHANGED", date };

    if (entry.statusBeforePress === "MIGRATION_REVIEW_REQUIRED") return kept("MIGRATION_REVIEW");
    if (entry.documentsBlockTrim) return kept("SIGNED_DOCUMENT");
    if (entry.hasCurrentRevision && !actorIsUuid) return kept("NO_ACTOR");
    return { ...trim.case, result: "TRIMMED", date };
}

export function planTerminationSettlement({ client, actorIsUuid, cases }: TerminationSettlementInput): TerminationSettlementPlan {
    const noSettlement = { endDate: null, cases: [], clientCount: null };
    if (cases.some((entry) => entry.finalizing)) {
        return { ...noSettlement, outcome: "RETRY_FINALIZING", lastRecordDate: null };
    }

    const datedCases = cases.map((entry) => ({ entry, date: latestCaseRecordDate(entry) }));
    let lastRecordDate: string | null = null;
    for (const { date } of datedCases) {
        if (date !== null && (lastRecordDate === null || date > lastRecordDate)) lastRecordDate = date;
    }
    if (lastRecordDate === null) return { ...noSettlement, outcome: "NO_RECORD", lastRecordDate };
    if (client.startDate !== null && lastRecordDate < client.startDate) {
        return { ...noSettlement, outcome: "BEFORE_START", lastRecordDate };
    }

    const results = datedCases.map(({ entry, date }) => settleCase(entry, date, actorIsUuid));
    let clientCount: number | null = null;
    for (const entry of results) {
        if (entry.result === "NOT_COUNTED") continue;
        const billedCount = entry.result === "TRIMMED" ? entry.after : entry.before;
        if (billedCount !== null && (clientCount === null || billedCount > clientCount)) clientCount = billedCount;
    }

    return { outcome: "SETTLE", lastRecordDate, endDate: lastRecordDate, cases: results, clientCount };
}
