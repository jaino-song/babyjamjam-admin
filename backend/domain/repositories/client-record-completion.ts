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

/**
 * The record facts of the "기록 미완료" list tab: the end date has passed (and falls under the
 * completion rule) while at least one countable case of this branch is still open. The tab adds the
 * client facts (booking, start date, stored status, completion latch); the `completed` tab excludes
 * these rows. Written once so the tab, the summary count and the `completed` exclusion cannot drift.
 */
export function clientRecordIncompleteWhere(
    branchId: string,
    todayStart: Date,
    ruleStartDate: ClientCalendarDate | null = SERVICE_RECORD_COMPLETION_RULE_START_DATE,
): Prisma.clientWhereInput {
    const openCountable = { branchId, AND: [countableServiceRecordCaseWhere(), openServiceRecordCaseWhere()] };

    return {
        endDate: {
            lt: todayStart,
            ...(ruleStartDate === null ? {} : { gte: new Date(`${ruleStartDate}T00:00:00.000Z`) }),
        },
        serviceRecordCases: { some: openCountable },
    };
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
    const completedByRecords: Prisma.clientWhereInput = {
        ...(ruleStartDate === null ? {} : { endDate: { gte: new Date(`${ruleStartDate}T00:00:00.000Z`) } }),
        AND: [
            { serviceRecordCases: { some: branchCountable } },
            { serviceRecordCases: { none: openCountable } },
        ],
    };

    return tab === "active"
        ? { endDate: { gte: todayStart }, NOT: completedByRecords }
        : {
            OR: [{ endDate: { lt: todayStart } }, completedByRecords],
            // Past end with an open record is 기록 미완료, not 완료.
            NOT: clientRecordIncompleteWhere(branchId, todayStart, ruleStartDate),
        };
}
