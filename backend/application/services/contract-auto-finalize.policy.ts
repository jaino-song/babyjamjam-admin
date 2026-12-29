/**
 * Selection policy for the daily contract auto-finalize run, kept pure so the
 * date boundaries — the part of this feature most likely to be wrong — are unit
 * tested without a scheduler or a database in the frame.
 */

import { DEFAULT_CONTRACT_AUTO_FINALIZE_CONFIG } from "domain/entities/system-setting.entity";
import type { ReviewStageContract } from "domain/repositories/eformsign-doc.repository.interface";
import { clientRecordCompletionRuleApplies } from "domain/value-objects/service-status.vo";

/** Initial attempt plus two retries, per the approved design. */
export const CONTRACT_AUTO_FINALIZE_MAX_ATTEMPTS = 3;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(value: string | null | undefined): value is string {
    return typeof value === "string" && ISO_DATE_PATTERN.test(value);
}

/**
 * The end date the contract is judged by and completed with. The client record is the source of
 * the service period (계약-02) and can move after the contract was signed, so the client's end date
 * wins on the client's current contract. An older contract of the same client, or one without a
 * linked client, keeps its own date. A contract whose own date cannot be read stays unresolved:
 * it is left for manual handling.
 */
export function resolveAutoFinalizeEndDate(
    contract: Pick<ReviewStageContract, "contractEndDate">
        & Partial<Pick<ReviewStageContract, "clientEndDate" | "isCurrentContract">>,
): string | null {
    if (!isValidIsoDate(contract.contractEndDate)) return null;
    return contract.isCurrentContract && isValidIsoDate(contract.clientEndDate)
        ? contract.clientEndDate
        : contract.contractEndDate;
}

export type AutoFinalizeVerdict =
    | { eligible: true }
    | {
        eligible: false;
        reason: "expired" | "no-end-date" | "end-date-not-passed" | "before-activation" | "attempts-exhausted" | "client-record-incomplete";
    };

/**
 * A contract is due at the 17:00 KST run on its end date (the client's final end
 * date, see `resolveAutoFinalizeEndDate`). Contracts missed by a
 * delayed or unavailable scheduler remain eligible on later runs, while the
 * activation date fences out the pre-launch backlog permanently. A client whose
 * service record is still open (and who is under the record-completion rule)
 * holds the contract at the review step until the record completes.
 */
export function evaluateAutoFinalize(
    contract: Pick<ReviewStageContract, "contractEndDate" | "autoFinalizeAttempts" | "expired">
        & Partial<Pick<ReviewStageContract, "clientEndDate" | "clientRecordCompletion" | "isCurrentContract">>,
    context: { sinceDate: string; todayKst: string; graceDays?: number; maxAttempts?: number },
): AutoFinalizeVerdict {
    if (contract.expired) {
        return { eligible: false, reason: "expired" };
    }
    const maxAttempts = context.maxAttempts ?? CONTRACT_AUTO_FINALIZE_MAX_ATTEMPTS;
    if (contract.autoFinalizeAttempts >= maxAttempts) {
        return { eligible: false, reason: "attempts-exhausted" };
    }
    const endDate = resolveAutoFinalizeEndDate(contract);
    if (endDate === null) {
        return { eligible: false, reason: "no-end-date" };
    }
    if (endDate < context.sinceDate) {
        return { eligible: false, reason: "before-activation" };
    }
    const dueDate = addCalendarDays(endDate, context.graceDays ?? DEFAULT_CONTRACT_AUTO_FINALIZE_CONFIG.graceDays);
    if (dueDate > context.todayKst) {
        return { eligible: false, reason: "end-date-not-passed" };
    }
    // While the client's service record is open the client is not 완료, so the
    // contract stays at the review step. Not an attempt and not a failure: the
    // contract is evaluated again on the next run.
    if (
        contract.clientRecordCompletion === "incomplete"
        && isValidIsoDate(contract.clientEndDate)
        && clientRecordCompletionRuleApplies(new Date(`${contract.clientEndDate}T00:00:00.000Z`))
    ) {
        return { eligible: false, reason: "client-record-incomplete" };
    }
    return { eligible: true };
}

function addCalendarDays(date: string, days: number): string {
    const result = new Date(`${date}T00:00:00.000Z`);
    result.setUTCDate(result.getUTCDate() + days);
    return result.toISOString().slice(0, 10);
}
