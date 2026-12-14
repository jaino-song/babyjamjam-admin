import type { Prisma } from "@prisma/client";

import {
    SERVICE_RECORD_COMPLETION_RULE_START_DATE,
    type ClientCalendarDate,
    type ClientRecordCompletion,
} from "domain/value-objects/service-status.vo";

export const FINALIZED_SERVICE_RECORD_CASE_STATUSES = ["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"] as const;
export const REVIEW_SERVICE_RECORD_CASE_STATUSES = ["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"] as const;

const finalizedStatuses = new Set<string>(FINALIZED_SERVICE_RECORD_CASE_STATUSES);

/** Cases that count for a client's record completion. */
export function countableServiceRecordCaseWhere(): Prisma.service_record_caseWhereInput {
    return {
        status: { notIn: [...REVIEW_SERVICE_RECORD_CASE_STATUSES] },
        OR: [{ babyId: null }, { baby: { is: { active: true } } }],
    };
}

/** Cases that are still open (apply together with the countable filter). */
export function openServiceRecordCaseWhere(): Prisma.service_record_caseWhereInput {
    return { completedAt: null, status: { notIn: [...FINALIZED_SERVICE_RECORD_CASE_STATUSES] } };
}

/** Completion of one client from its countable case rows. */
export function completionOfCountableCases(
    cases: ReadonlyArray<{ completedAt: Date | null; status: string }>,
): ClientRecordCompletion {
    if (cases.length === 0) return "none";

    return cases.some(({ completedAt, status }) => completedAt === null && !finalizedStatuses.has(status))
        ? "incomplete"
        : "complete";
}

/** The extra predicate of the client list's ACTIVE / COMPLETED tab. */
export function clientRecordCompletionTabWhere(
    tab: "active" | "completed",
    branchId: string,
    todayStart: Date,
    ruleStartDate: ClientCalendarDate | null = SERVICE_RECORD_COMPLETION_RULE_START_DATE,
): Prisma.clientWhereInput {
    const countable = countableServiceRecordCaseWhere();
    const branchCountable = { ...countable, branchId };
    const openCountable = { branchId, AND: [countable, openServiceRecordCaseWhere()] };
    const noCase = { serviceRecordCases: { none: branchCountable } };
    const byDates = { endDate: tab === "active" ? { gte: todayStart } : { lt: todayStart } };
    const byRecords = tab === "active"
        ? { serviceRecordCases: { some: openCountable } }
        : { AND: [{ serviceRecordCases: { some: branchCountable } }, { serviceRecordCases: { none: openCountable } }] };

    if (ruleStartDate === null) {
        return { OR: [byRecords, { AND: [noCase, byDates] }] };
    }

    const ruleStart = new Date(`${ruleStartDate}T00:00:00.000Z`);
    return {
        OR: [
            { AND: [{ endDate: { gte: ruleStart } }, byRecords] },
            { AND: [byDates, { OR: [noCase, { endDate: { lt: ruleStart } }] }] },
        ],
    };
}
