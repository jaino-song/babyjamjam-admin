"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CLIENT_END_DATE_CHANGE_DECISION_KINDS = exports.CLIENT_END_DATE_CHANGE_KINDS = exports.SERVICE_RECORD_CASE_ID_HEADER = exports.SERVICE_RECORD_LINK_HEADER = exports.SERVICE_RECORD_REVISION_DOCUMENT_STATUSES = exports.SERVICE_RECORD_REVISION_DOCUMENT_OPERATIONS = void 0;
exports.isClientEndDateChangeDecisionKind = isClientEndDateChangeDecisionKind;
/** The three independently progressing document operations for a revision. */
exports.SERVICE_RECORD_REVISION_DOCUMENT_OPERATIONS = [
    "record_snapshot",
    "contract_period",
    "receipt_refresh",
];
/** Public state vocabulary shared by history, retry, and worker consumers. */
exports.SERVICE_RECORD_REVISION_DOCUMENT_STATUSES = [
    "not_required",
    "waiting_for_completion",
    "waiting_for_signature",
    "capability_unverified",
    "manual_review",
    "pending",
    "processing",
    "unknown",
    "failed",
    "completed",
];
/** Carries the issued path token for the bundle cases list, detail and mutations. Bound to the verified session. */
exports.SERVICE_RECORD_LINK_HEADER = "X-Service-Record-Link";
/** Required for bundle detail and mutations. The server verifies membership for each request. */
exports.SERVICE_RECORD_CASE_ID_HEADER = "X-Service-Record-Case-Id";
exports.CLIENT_END_DATE_CHANGE_KINDS = ["NONE", "SLIDE", "TRIM", "EXTEND", "REFUSED"];
exports.CLIENT_END_DATE_CHANGE_DECISION_KINDS = ["SLIDE", "TRIM", "EXTEND"];
function isClientEndDateChangeDecisionKind(value) {
    return exports.CLIENT_END_DATE_CHANGE_DECISION_KINDS.some((kind) => kind === value);
}
