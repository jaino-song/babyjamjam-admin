import type { EformsignDocEntity, EformsignDocumentKind } from "domain/entities/eformsign-doc.entity";
import {
    TERMINAL_STATUS_CODES,
    isReviewerRejectedStatus,
    isRevokeRequestedStatus,
} from "domain/constants/eformsign-doc-status.constants";

export type ActionableContractDocument = EformsignDocEntity & { clientId: number };

/**
 * Whether a branch may still act on a mirrored document at the vendor (complete it, or edit
 * it at the review step). The assigned-client and assignment rules are checked separately.
 */
export function isActionableContractDocument(
    document: EformsignDocEntity | null,
    kinds: readonly EformsignDocumentKind[],
): document is ActionableContractDocument {
    return !(!document
        || !document.id
        || !document.documentKind
        || !kinds.includes(document.documentKind)
        || TERMINAL_STATUS_CODES.has(document.statusType)
        // 071 (a reviewer rejection) is not terminal either (계약-04), but a rejected document
        // is not acted on as if the review had not happened.
        || isReviewerRejectedStatus(document.statusType)
        // 040 is not terminal, but a document whose cancellation was requested is
        // not acted on as if nothing happened.
        || isRevokeRequestedStatus(document.statusType)
        || document.expired
        // A voided (파기) contract is dead: no path may reach the vendor/editor for it.
        || document.isVoided
        || document.clientId === null);
}
