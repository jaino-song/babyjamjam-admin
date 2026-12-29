import {
    FINALIZED_SERVICE_RECORD_CASE_STATUSES,
    REVIEW_SERVICE_RECORD_CASE_STATUSES,
} from "domain/repositories/client-record-completion";
import { clientRecordCompletionRuleApplies } from "domain/value-objects/service-status.vo";

/** The state of a token's record case and client that decides whether the link outlives `expires_at`. */
export interface ServiceRecordTokenLifeFacts {
    case: {
        status: string;
        completedAt: Date | null;
        finalizedAt: Date | null;
        babyId: string | null;
        /** Whether the case's baby is active; ignored for a case with no baby. */
        babyActive: boolean;
    };
    clientEndDate: Date | null;
    clientTerminated: boolean;
}

const finalizedCaseStatuses = new Set<string>(FINALIZED_SERVICE_RECORD_CASE_STATUSES);
const reviewCaseStatuses = new Set<string>(REVIEW_SERVICE_RECORD_CASE_STATUSES);

/** Facts of one case row and its client, as read from the database. */
export function serviceRecordTokenLifeFacts(
    record: {
        status: string;
        completedAt: Date | null;
        finalizedAt: Date | null;
        babyId: string | null;
        baby?: { active: boolean } | null;
    },
    client: { endDate: Date | null; serviceStatus: string | null } | null | undefined,
): ServiceRecordTokenLifeFacts {
    return {
        case: {
            status: record.status,
            completedAt: record.completedAt,
            finalizedAt: record.finalizedAt,
            babyId: record.babyId,
            babyActive: record.baby?.active === true,
        },
        clientEndDate: client?.endDate ?? null,
        clientTerminated: client?.serviceStatus === "terminated",
    };
}

/**
 * Is this token past its life? A token lives until `expiresAt`, and beyond it
 * for as long as its record case is open and countable (the meaning of
 * `openServiceRecordCaseWhere` with `countableServiceRecordCaseWhere`), the
 * client is under the record-completion rule and the client is not
 * terminated. Without facts the plain `expiresAt` comparison applies. Every
 * other refusal (inactive, revoked, locked, replaced schedule, phone
 * verification, date window) is checked elsewhere and is not touched here.
 */
export function isServiceRecordTokenPastLife(
    token: { expiresAt: Date },
    facts: ServiceRecordTokenLifeFacts | null | undefined,
    now: number = Date.now(),
): boolean {
    if (token.expiresAt.getTime() > now) return false;
    return !keepsServiceRecordTokenAlive(facts);
}

/** True when the record rule, not the clock, keeps a token alive. */
export function keepsServiceRecordTokenAlive(facts: ServiceRecordTokenLifeFacts | null | undefined): boolean {
    if (!facts || facts.clientTerminated || !clientRecordCompletionRuleApplies(facts.clientEndDate)) return false;
    const { status, completedAt, finalizedAt, babyId, babyActive } = facts.case;
    return !reviewCaseStatuses.has(status) && (babyId === null || babyActive)
        && completedAt === null && finalizedAt === null && !finalizedCaseStatuses.has(status);
}
