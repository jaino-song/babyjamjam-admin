import type { MessageTriggerJobStatus } from "./message";
export type ServiceRecordLinkStatus = "none" | "scheduled" | "sending" | "sent" | "failed" | "canceled";
export type ServiceRecordTokenState = "active" | "expired" | "revoked" | null;
export interface ServiceRecordToken {
    issuedAt: string;
    verifiedAt: string | null;
    expiresAt: string;
    state: ServiceRecordTokenState;
    /** True when the link is past its date but stays valid until the record is complete. */
    validUntilRecordComplete?: boolean;
}
export interface ServiceRecordLink {
    status: ServiceRecordLinkStatus;
    scheduledFor: string | null;
    sentCount: number;
    lastSentAt: string | null;
    token: ServiceRecordToken | null;
}
export interface ServiceRecordHeader {
    momName: string | null;
    momBirth: string | null;
    babyName: string | null;
    babyBirth: string | null;
    deliveryType: string | null;
    babyWeight: string | null;
    createdAt: string;
    updatedAt: string;
}
export interface ServiceRecordSession {
    periodMismatchKeptAt?: string | null;
    sessionIndex: number;
    serviceDate: string;
    locked: boolean;
    submittedAt: string | null;
    updatedAt: string;
    answers: Record<string, unknown>;
    etcService: string | null;
    notes: string | null;
    paymentConfirmed: boolean;
    hasMomApproval: boolean;
    employeeId?: number | null;
    employeeName?: string | null;
    formVersion?: number;
}
/** Assignment provenance for one authoritative planned service session. */
export interface ServiceRecordPlannedSessionProvenance {
    assignmentId: string;
    scheduleId: number;
    employeeId: number;
    provenanceVersion: string;
}
/** Complete planned-session entry shared by the editor and later confirm flow. */
export interface ServiceRecordPlannedSession extends ServiceRecordPlannedSessionProvenance {
    sessionIndex: number;
    serviceDate: string;
    originalDate: string;
}
export interface ServiceRecordEditPreviewBlockingReason {
    code: string;
    message: string;
    sessionIndex?: number;
    assignmentId?: string;
    /** The household record this reason is about; absent for reasons about the edited record. */
    record?: ServiceRecordEditHouseholdRecordRef;
}
export type ServiceRecordEditEvidence = "observed" | "unverified";
/**
 * Metadata-only treatment for signatures already captured on a service day.
 * The signature payload itself never crosses the preview contract; later
 * confirmation preserves the stored signature and submission timestamps while
 * allowing the displayed service date to change.
 */
export type ServiceRecordEditSignatureTreatment = "preserve_existing" | "manual_review";
export interface ServiceRecordEditSignatureSessionMetadata {
    sessionIndex: number;
    hasSignature: boolean;
    signedAt: string | null;
    submittedAt: string | null;
}
export interface ServiceRecordEditSignatureMetadata {
    treatment: ServiceRecordEditSignatureTreatment;
    evidence: ServiceRecordEditEvidence;
    sessions: ServiceRecordEditSignatureSessionMetadata[];
}
export interface ServiceRecordEditDocumentChunk {
    documentId: string;
    snapshotVersion: number | null;
    snapshotChunkIndex: number | null;
}
export interface ServiceRecordEditDocumentScope {
    evidence: ServiceRecordEditEvidence;
    serviceRecordSnapshot: {
        documentIds: string[];
        snapshotVersion: number | null;
        chunks: ServiceRecordEditDocumentChunk[];
    };
    currentRevision: {
        id: string | null;
        revisionNumber: number | null;
        formVersion: number | null;
    };
    form: {
        version: number | null;
    };
    contract: {
        currentDocumentId: string | null;
        stage: ServiceRecordEditContractStage;
    };
    /**
     * Server-observed receipt-link ownership.  The editor only needs the
     * identity evidence to decide whether a refresh intent is required; PDF
     * fields and token secrets remain behind the receipt operation service.
     */
    receipt?: {
        evidence: ServiceRecordEditEvidence;
        eformsignDocId: number | null;
        tokenIds: string[];
        sourceDocumentId: string | null;
    };
}
export type ServiceRecordEditContractStage = "completed" | "rejected" | "in_progress" | "unknown" | null;
/** Full planned vector exposed by the read-only editor endpoint. */
export interface ServiceRecordScheduleProjection {
    entries: ServiceRecordPlannedSession[];
    blockingReasons: ServiceRecordEditPreviewBlockingReason[];
}
export interface ServiceRecordEditPreviewAssignmentRange {
    assignmentId: string;
    scheduleId: number;
    employeeId: number;
    startDate: string;
    endDate: string;
    provenanceVersion: string;
}
export interface ServiceRecordEditPreviewContentChanges {
    headerChanged: boolean;
    changedSessionIndexes: number[];
}
export interface ServiceRecordEditPreviewVector {
    startDate: string | null;
    endDate: string | null;
    sessions: ServiceRecordPlannedSession[];
}
export interface ServiceRecordEditPreviewImpactedAssignment {
    assignmentId: string;
    employeeName: string | null;
    startDate: string | null;
    endDate: string | null;
}
export interface ServiceRecordEditPreviewPeriod {
    before: {
        startDate: string | null;
        endDate: string | null;
    };
    after: {
        startDate: string;
        endDate: string;
    };
}
export interface ServiceRecordEditPreviewAssignmentPeriod {
    assignmentId: string;
    employeeName: string | null;
    before: ServiceRecordEditPreviewPeriod["after"];
    after: ServiceRecordEditPreviewPeriod["after"];
}
/** Which non-weekday days a client accepts service on (mirrors `ServiceDayPolicy`). */
export interface ServiceRecordEditServiceDays {
    saturday: boolean;
    sunday: boolean;
    holiday: boolean;
}
/**
 * Whole-set schedule replacement sent with a draft update: exactly one date per
 * session (strictly ascending, unique) plus the client's service-day toggles.
 */
export interface ServiceRecordEditSchedule {
    serviceDays: ServiceRecordEditServiceDays;
    dates: string[];
}
export interface ServiceRecordEditPreviewServiceDays {
    /** The client's stored toggles. */
    before: ServiceRecordEditServiceDays;
    /** The toggles that confirming this draft would store. */
    after: ServiceRecordEditServiceDays;
}
/** One baby's record of a household. `babyName` is the record header's value; the UI owns the fallback label. */
export interface ServiceRecordEditHouseholdRecordRef {
    caseId: string;
    babyName: string | null;
}
export interface ServiceRecordEditPreviewHouseholdSchedule {
    scheduleId: number;
    employeeName: string | null;
    before: ServiceRecordEditPreviewPeriod["after"];
    after: ServiceRecordEditPreviewPeriod["after"];
}
export interface ServiceRecordEditPreviewHouseholdSession {
    sessionIndex: number;
    before: string;
    after: string;
}
export interface ServiceRecordEditPreviewHouseholdRecord {
    record: ServiceRecordEditHouseholdRecordRef;
    /** True for the record the draft edits. */
    edited: boolean;
    /** Server fingerprint of this record's rows; part of the preview identity. */
    fingerprint: string;
    period: ServiceRecordEditPreviewPeriod;
    assignmentPeriods: ServiceRecordEditPreviewAssignmentPeriod[];
    /** True when confirming stores this record's currently derived session dates as its plan. */
    storesPlan: boolean;
    /** Sessions of this record that move with the edited record's. */
    sessions?: ServiceRecordEditPreviewHouseholdSession[];
    /** Signed or submitted sessions among `sessions`; their signatures are kept. */
    signedSessions?: ServiceRecordEditSignatureSessionMetadata[];
    removedSessionIndexes?: number[];
    sessionCount?: ServiceRecordSessionCountChange;
}
/** Everything a confirm writes outside the edited record's own sessions. */
export interface ServiceRecordEditPreviewHousehold {
    client: ServiceRecordEditPreviewPeriod;
    schedules: ServiceRecordEditPreviewHouseholdSchedule[];
    /** Every participating record, the edited one included. */
    records: ServiceRecordEditPreviewHouseholdRecord[];
}
/**
 * Server-owned preview contract. The identifier is bound to every value that
 * a later atomic confirm will recheck; clients cannot supply provenance or
 * authority fields as part of a preview request.
 */
export interface ServiceRecordEditPreviewResponse {
    previewId: string;
    draftId: string;
    draftVersion: number;
    sourceCaseVersion: number;
    sourceFingerprint: string;
    requiredSessionCount: number | null;
    calendarVersion: string;
    /** Absent on previews produced before service-day toggles existed. */
    serviceDays?: ServiceRecordEditPreviewServiceDays;
    before: ServiceRecordEditPreviewVector;
    after: ServiceRecordEditPreviewVector;
    provenance: ServiceRecordEditPreviewAssignmentRange[];
    contentChanges: ServiceRecordEditPreviewContentChanges;
    impactedAssignments: string[];
    /** Display details for `impactedAssignments`, in the same order. */
    impactedAssignmentDetails?: ServiceRecordEditPreviewImpactedAssignment[];
    period?: ServiceRecordEditPreviewPeriod;
    assignmentPeriods?: ServiceRecordEditPreviewAssignmentPeriod[];
    /** Present only when confirming also writes the client, shared schedules or other records. Hashed, unlike `period`. */
    household?: ServiceRecordEditPreviewHousehold;
    blockingReasons: ServiceRecordEditPreviewBlockingReason[];
    signatureMetadata: ServiceRecordEditSignatureMetadata;
    documentScope: ServiceRecordEditDocumentScope;
}
/**
 * The durable result returned by the administrator's atomic confirm action.
 * Every field is server-owned and is persisted with the draft's idempotency
 * record so a retry can replay the exact same response.
 */
export type ServiceRecordEditConfirmStatus = "confirmed" | "no_changes";
export type ServiceRecordEditConfirmDocumentStatus = "not_required" | "waiting_for_completion" | "capability_unverified" | "pending";
export interface ServiceRecordEditConfirmSiblingResult {
    caseId: string;
    caseVersion: number;
    revisionId: string | null;
    revisionNumber: number | null;
    documentStatus: ServiceRecordEditConfirmDocumentStatus;
}
export interface ServiceRecordEditConfirmResponse {
    status: ServiceRecordEditConfirmStatus;
    caseId: string;
    clientId: number;
    draftId: string;
    draftVersion: number;
    caseVersion: number;
    revisionId: string | null;
    revisionNumber: number | null;
    documentStatus: ServiceRecordEditConfirmDocumentStatus;
    confirmedAt: string;
    /** Other household records this confirm wrote; absent when it wrote none. */
    siblings?: ServiceRecordEditConfirmSiblingResult[];
}
/**
 * Revision identity and business snapshot consumed by provider adapters.
 * This context contains no credentials or provider response data. A worker
 * must authorize the context again under its owning transaction before any
 * irreversible dispatch.
 */
export interface ServiceRecordRevisionDispatchContext {
    branchId: string;
    clientId: number;
    serviceRecordCaseId: string;
    revisionId: string | null;
    revisionNumber: number | null;
    businessFingerprint: string;
    plannedSessionCount: number | null;
    plannedSessionDates: Array<{
        sessionIndex: number;
        serviceDate: string;
    }>;
    documentSyncStatus: ServiceRecordRevisionDocumentSyncStatus;
    lifecycleStatus: string;
    formVersion: number;
}
/**
 * Existing eformsign job payload for the two non-renderer revision
 * operations. The state IDs and generations are server-pinned; workers must
 * resolve their immutable inputs from those rows under the owning lock.
 */
export interface ServiceRecordRevisionOperationJobPayload {
    kind: "service_record_revision_operations";
    context: ServiceRecordRevisionDispatchContext;
    operations: {
        contract?: {
            documentStateId: string;
            generation: string;
        };
        receipt?: {
            documentStateId: string;
            expectedGeneration: string;
        };
    };
}
/** Durable document-generation states understood by dispatch adapters. */
export type ServiceRecordRevisionDocumentSyncStatus = "not_required" | "pending" | "waiting_for_completion" | "capability_unverified" | "completed" | "failed" | "unknown";
export type ServiceRecordDispatchAuthorizationKind = "allow" | "stale" | "lost";
export interface ServiceRecordDispatchAuthorizationResult {
    kind: ServiceRecordDispatchAuthorizationKind;
    reason?: string;
}
/** Immutable generation input captured by a later finalization boundary. */
export interface ServiceRecordRevisionGenerationInput extends ServiceRecordRevisionDispatchContext {
    generationKind: "REVISION_SNAPSHOT" | "INITIAL_FINALIZATION";
    /** Mutable operation-state row that owns this generation's CAS. */
    documentStateId: string;
    /** Core allocates and persists this fixed case-local version before rendering. */
    documentVersion: number;
    snapshotReference: string;
    generation: string;
    /** Immutable complete input captured under the finalization lock. */
    immutablePayload: Record<string, unknown>;
    payloadFingerprint: string;
    completeness: "complete";
}
/** The three independently progressing document operations for a revision. */
export declare const SERVICE_RECORD_REVISION_DOCUMENT_OPERATIONS: readonly ["record_snapshot", "contract_period", "receipt_refresh"];
export type ServiceRecordRevisionDocumentOperation = (typeof SERVICE_RECORD_REVISION_DOCUMENT_OPERATIONS)[number];
/** Public state vocabulary shared by history, retry, and worker consumers. */
export declare const SERVICE_RECORD_REVISION_DOCUMENT_STATUSES: readonly ["not_required", "waiting_for_completion", "waiting_for_signature", "capability_unverified", "manual_review", "pending", "processing", "unknown", "failed", "completed"];
export type ServiceRecordRevisionDocumentStatus = (typeof SERVICE_RECORD_REVISION_DOCUMENT_STATUSES)[number];
/**
 * Safe document state presented by the revision history endpoint. Immutable
 * input, fingerprints, provider responses, and credentials stay behind the
 * server repository boundary.
 */
export interface ServiceRecordRevisionDocumentSummary {
    id: string;
    operation: ServiceRecordRevisionDocumentOperation;
    generation: string;
    status: ServiceRecordRevisionDocumentStatus;
    documentVersion: number | null;
    canRetry: boolean;
    reasonCode: string | null;
    /** Current INITIAL readiness guidance, when regeneration is blocked. */
    regenerationBlockedReason?: string;
    noProviderDocumentConfirmable?: {
        stateId: string;
        revisionId: string;
        generation: string;
        suffix: string;
        unlinkedChunkOrdinals: string[];
    };
}
export interface ServiceRecordRevisionHistoryEntry {
    id: string;
    revisionNumber: number;
    confirmedAt: string;
    isCurrent: boolean;
    documents: ServiceRecordRevisionDocumentSummary[];
}
/**
 * One caregiver edit of an already-submitted day (제공인력 수정). Not a
 * revision: the list carries identity only, never the before/after payloads.
 */
export interface ServiceRecordCaregiverEditSummary {
    id: string;
    editedAt: string;
    /** Case-level 1-based index, the same meaning as a revision session change's sessionIndex. */
    sessionIndex: number;
    employeeName: string;
}
export interface ServiceRecordRevisionHistoryResponse {
    caseId: string;
    caseVersion: number;
    currentRevisionId: string | null;
    currentUsableRevisionId: string | null;
    revisions: ServiceRecordRevisionHistoryEntry[];
    caregiverEdits: ServiceRecordCaregiverEditSummary[];
}
export type ServiceRecordRevisionChangeValue = string | number | boolean | null | string[];
export interface ServiceRecordRevisionFieldChange {
    /** "period.startDate" | "period.endDate" | "header.<key>" | "session.serviceDate"
     *  | "session.answers.<key>" | "session.etcService" | "session.notes"
     *  | "session.paymentConfirmed" | "session.employee" | "session.clientSignature" */
    path: string;
    before: ServiceRecordRevisionChangeValue;
    after: ServiceRecordRevisionChangeValue;
}
export interface ServiceRecordRevisionSessionChange {
    sessionIndex: number;
    kind: "added" | "removed" | "changed";
    serviceDateBefore: string | null;
    serviceDateAfter: string | null;
    changes: ServiceRecordRevisionFieldChange[];
}
export interface ServiceRecordRevisionChangesResponse {
    revisionId: string;
    revisionNumber: number;
    confirmedAt: string;
    formVersion: number;
    beforeAvailable: boolean;
    basicInfo: ServiceRecordRevisionFieldChange[];
    sessions: ServiceRecordRevisionSessionChange[];
}
export interface ServiceRecordCaregiverEditChangesResponse {
    editId: string;
    editedAt: string;
    employeeName: string;
    /** Always present; `changes` is empty when nothing differs. kind is "changed". */
    session: ServiceRecordRevisionSessionChange;
}
export interface ServiceRecordRevisionDocumentRetryRequest {
    expectedGeneration: string;
}
/**
 * Branch-scoped durable operation state. This is a storage-facing shape used
 * by backend adapters as well as a serializable reference for focused tests;
 * `immutableInput` is never returned by the public history DTO.
 */
export interface ServiceRecordRevisionDocumentState {
    id: string;
    branchId: string;
    clientId: number;
    serviceRecordCaseId: string;
    revisionId: string;
    operation: ServiceRecordRevisionDocumentOperation;
    generation: string;
    immutableInput: Record<string, unknown>;
    inputFingerprint: string;
    documentVersion: number | null;
    sourceDocumentId: string | null;
    targetDocumentId: string | null;
    templateId: string | null;
    templateVersion: string | null;
    workflowScope: Record<string, unknown> | null;
    mirrorGeneration: string | null;
    /** Server-produced semantic proof metadata; never provider credentials or raw bytes. */
    outputProof: Record<string, unknown> | null;
    step: string;
    status: ServiceRecordRevisionDocumentStatus;
    attempts: number;
    nextAttemptAt: string | null;
    lastErrorCode: string | null;
    version: number;
    createdAt: string;
    updatedAt: string;
}
export interface SignatureDocStatus {
    documentId: string;
    /**
     * eformsign status code (`eformsign_doc.statusType`, e.g. "050"). Tone and
     * label come from this code; `statusDetail` is display text only. Optional
     * so a client talking to a backend that predates the field still renders.
     */
    statusType?: string | null;
    statusDetail: string;
    stepName: string;
    createdDate: string;
    updatedDate: string;
    snapshotVersion?: number | null;
    snapshotChunkIndex?: number | null;
    employeeScheduleId?: number | null;
}
export interface ServiceRecordCase {
    id: string;
    status: string;
    startDate: string | null;
    endDate: string | null;
    plannedEndDate?: string | null;
    totalSessions: number;
    completedAt: string | null;
    finalizationDueAt: string | null;
    finalizedAt: string | null;
    documentsCompletedAt: string | null;
    lastError: string | null;
    header: ServiceRecordHeader | null;
    sessions: ServiceRecordSession[];
    signatureDocs: SignatureDocStatus[];
}
export interface ServiceRecordAssignment {
    scheduleId: number;
    startDate: string;
    endDate: string;
    replaced: boolean;
    employee: {
        id: number;
        name: string;
        phone: string;
    };
    link: ServiceRecordLink;
    header: ServiceRecordHeader | null;
    totalSessions: number;
    sessions: ServiceRecordSession[];
    signatureDoc: SignatureDocStatus | null;
}
export interface ServiceRecordLinkAssignment {
    scheduleId: number;
    employeeId: number;
    assignmentVersion: number;
}
export interface AdminServiceRecordCaseSummary {
    caseId: string;
    babyId: string | null;
    rank: number | null;
    babyCount: number | null;
    babyName?: string | null;
    legacyName: string | null;
    retired: boolean;
    status: string;
    assignees: {
        id: number;
        name: string;
    }[];
    linkAssignments?: ServiceRecordLinkAssignment[];
    totalSessions: number;
    submittedSessions: number;
}
export interface ServiceRecordOverview {
    legacyLinkAssignment?: {
        scheduleId: number;
        employeeId: number;
    } | null;
    cases?: AdminServiceRecordCaseSummary[];
    record?: ServiceRecordCase | null;
    assignments: ServiceRecordAssignment[];
    /** Editor-only latest confirmation for each session reported by the revision changes policy. */
    adminEditConfirmedAtBySession?: {
        sessionIndex: number;
        confirmedAt: string;
    }[];
    scheduleProjection?: ServiceRecordScheduleProjection;
}
export interface SendServiceRecordLinkResponse {
    ok: boolean;
    jobId: string;
    /** Includes `dispatching`, which the backend sets while a claimed job is delivering. */
    status: MessageTriggerJobStatus;
    scheduledFor: string;
}
export interface LegacyResetServiceRecordLinkResponse {
    kind?: "legacy";
    serviceRecordUrl: string;
    expiresAt: string;
}
export interface LegacyPrepareServiceRecordLinkResponse extends LegacyResetServiceRecordLinkResponse {
    preparedLinkToken: string;
    previewContent?: string;
}
export interface ResetServiceRecordLinkMember extends ServiceRecordLinkTarget {
    babyId: string;
    activeRank: number;
    serviceRecordUrl: string;
    expiresAt: string;
}
export interface PreparedServiceRecordLinkMember extends ResetServiceRecordLinkMember {
    preparedLinkToken: string;
}
interface GroupServiceRecordLinkResponse<Member> {
    kind: "group";
    employeeId: number;
    members: Member[];
}
type IndividualServiceRecordLinkGroupResponse<Member> = GroupServiceRecordLinkResponse<Member> & {
    version?: 1;
};
/** Issued for at least two targets. Members are in ascending active-rank order. */
export type BundleServiceRecordLinkResponse<Member extends ResetServiceRecordLinkMember> = GroupServiceRecordLinkResponse<Member> & {
    version: 2;
    /** UUID of the bundle issuance. */
    bundleId: string;
    /** The same URL appears in every member for consumers that render the target list. */
    serviceRecordUrl: string;
};
export type PrepareServiceRecordLinkResponse = LegacyPrepareServiceRecordLinkResponse | ((IndividualServiceRecordLinkGroupResponse<PreparedServiceRecordLinkMember> | BundleServiceRecordLinkResponse<PreparedServiceRecordLinkMember>) & {
    householdBabyCount: number;
    previewContent: string;
    /** In v2 the button targets the same URL as the message body. */
    buttonUrl: string | null;
});
export type ResetServiceRecordLinkResponse = LegacyResetServiceRecordLinkResponse | IndividualServiceRecordLinkGroupResponse<ResetServiceRecordLinkMember> | BundleServiceRecordLinkResponse<ResetServiceRecordLinkMember>;
export type PrepareServiceRecordLinkRequest = {
    caseId?: string;
    recipientPhone?: string;
} | {
    employeeId: number;
    caseIds: string[];
    recipientPhone?: string;
};
export interface ServiceRecordLinkTarget {
    caseId: string;
    assignmentVersion: number;
}
/** UUID bundle and case IDs, with the assignment version captured when issued. */
export interface ServiceRecordLinkBundleMemberKey extends ServiceRecordLinkTarget {
    bundleId: string;
}
export interface RecordLinkGroupSnapshotV1 {
    version: 1;
    sourceHash: string;
    members: Array<{
        caseId: string;
        tokenId: string;
    }>;
    previewHash?: string;
    /** IDs of staff presses this job serves, including IDs carried over from jobs it replaced. */
    requestIds?: string[];
}
/** Private dispatch snapshot. Resolve against current server state before sending. */
export interface RecordLinkGroupSnapshotV2 {
    version: 2;
    bundleId: ServiceRecordLinkBundleMemberKey["bundleId"];
    /** Digest binding the current source to both the access scope and occurrence. */
    sourceHash: string;
    /** Full issued access scope, keyed by the parent bundleId and each caseId. */
    accessMembers: ServiceRecordLinkTarget[];
    /** Occurrence members only. A nonempty subset of accessMembers, possibly just one newly due case. */
    members: ServiceRecordLinkTarget[];
    /** For manual delivery, bind the confirmed target scope and rendered preview. */
    previewHash?: string;
    requestIds?: string[];
}
export type RecordLinkGroupSnapshot = RecordLinkGroupSnapshotV1 | RecordLinkGroupSnapshotV2;
type PreparedServiceRecordLinkTarget = ServiceRecordLinkTarget & {
    preparedLinkToken: string;
};
export type SendServiceRecordLinkRequest = {
    caseId?: string;
    preparedLinkToken?: string;
    recipientPhone?: string;
} | {
    /** Omitted for existing callers. Version 2 submits the same bundle token for every target. */
    version?: 1 | 2;
    employeeId: number;
    members: PreparedServiceRecordLinkTarget[];
    recipientPhone?: string;
    requestId?: string;
};
export type ResetServiceRecordLinkRequest = {
    caseId?: string;
} | {
    employeeId: number;
    members: ServiceRecordLinkTarget[];
};
/** Carries the issued path token for the bundle cases list, detail and mutations. Bound to the verified session. */
export declare const SERVICE_RECORD_LINK_HEADER = "X-Service-Record-Link";
/** Required for bundle detail and mutations. The server verifies membership for each request. */
export declare const SERVICE_RECORD_CASE_ID_HEADER = "X-Service-Record-Case-Id";
export interface ServiceRecordLinkCaseSummary extends ServiceRecordLinkTarget {
    /** One-based active-baby ordinal within the household. */
    rank: number;
    displayName: string;
    progress: {
        submittedSessions: number;
        totalSessions: number;
    };
    status: "writable" | "read_only" | "completed";
    /** Only dates with one unambiguous writable session. Korea calendar date (YYYY-MM-DD). */
    sameDateContinuations: Array<{
        serviceDate: string;
        next: {
            kind: "header";
        } | {
            kind: "session";
            sessionIndex: number;
        };
    }>;
}
/** GET /service-record/cases, after session and link binding have been verified. */
export interface ServiceRecordLinkCasesResponse {
    /** Stable per issuance, non-secret local draft namespace. Never use a link or session credential. */
    draftScopeId: string;
    /** Currently authorized cases, ordered by rank. */
    cases: ServiceRecordLinkCaseSummary[];
}
export declare const CLIENT_END_DATE_CHANGE_KINDS: readonly ["NONE", "SLIDE", "TRIM", "EXTEND", "REFUSED"];
export type ClientEndDateChangeKind = (typeof CLIENT_END_DATE_CHANGE_KINDS)[number];
export declare const CLIENT_END_DATE_CHANGE_DECISION_KINDS: readonly ["SLIDE", "TRIM", "EXTEND"];
export type ClientEndDateChangeDecisionKind = (typeof CLIENT_END_DATE_CHANGE_DECISION_KINDS)[number];
export declare function isClientEndDateChangeDecisionKind(value: unknown): value is ClientEndDateChangeDecisionKind;
/** Sent with a client update to confirm what the preview showed. */
export interface ClientEndDateChangeDecision {
    kind: ClientEndDateChangeDecisionKind;
    decisionKey: string;
}
export interface ServiceRecordSessionCountChange {
    before: number;
    after: number;
}
/** What the preview window reads: the wizard's preview without its draft identity, plus removed sessions. */
export type ServiceRecordEditPreviewView = Omit<ServiceRecordEditPreviewResponse, "previewId" | "draftId" | "draftVersion" | "sourceCaseVersion" | "sourceFingerprint" | "calendarVersion" | "provenance"> & {
    /** Session indexes present in `before` and removed by the change, ascending. */
    removedSessionIndexes?: number[];
    sessionCount?: ServiceRecordSessionCountChange;
};
export interface ClientEndDateChangePeriod {
    before: {
        startDate: string | null;
        endDate: string | null;
    };
    after: {
        startDate: string | null;
        endDate: string | null;
    };
}
/** Answer of the client end-date change preview. */
export interface ClientEndDateChangePreview {
    kind: ClientEndDateChangeKind;
    /** Null for NONE and REFUSED. */
    decisionKey: string | null;
    period: ClientEndDateChangePeriod;
    /** The client's session count before the change (SLIDE and EXTEND keep it; TRIM's before and after are in `preview.sessionCount`). Null for NONE and REFUSED. */
    sessionCount: number | null;
    /** Set only for REFUSED: the problem code and its localized text. */
    refusal: {
        code: string;
        title: string;
        detail: string;
    } | null;
    /** Set for TRIM and EXTEND; may be set for REFUSED when the window shows blocking reasons. */
    preview: ServiceRecordEditPreviewView | null;
    /** Set for a TRIM that will cut the client's days and amounts; null or absent otherwise. */
    sessionCut?: {
        duration: {
            before: number;
            after: number;
        };
        fullPrice: {
            before: string | null;
            after: string | null;
        };
        grant: {
            before: string | null;
            after: string | null;
        };
        actualPrice: {
            before: string | null;
            after: string | null;
        };
    } | null;
}
interface ClientTerminationEstimate {
    /** Calendar date in Korea. */
    terminatedOn: string;
    /** ISO timestamp for the end of the record window. */
    recordWindowClosesAt: string | null;
    endDate: {
        before: string | null;
        estimate: string | null;
        basis: "RETRY_FINALIZING" | "NO_RECORD" | "BEFORE_START" | "SETTLE";
    };
    sessionCount: {
        before: number | null;
        estimate: number | null;
    };
    sessionCut: NonNullable<ClientEndDateChangePreview["sessionCut"]> | null;
    cases: Array<{
        caseId: string;
        result: "TRIMMED" | "UNCHANGED" | "KEPT" | "NOT_COUNTED";
        before: number | null;
        after: number | null;
        reason: string | null;
    }>;
}
/** Answer of the client termination preview. */
export type ClientTerminationPreview = (ClientTerminationEstimate & {
    state: "estimate";
}) | (ClientTerminationEstimate & {
    state: "pending";
    editedAfterPress: boolean;
    differences: string[];
}) | {
    state: "settled";
    resolvedAt: string;
    details: unknown;
} | {
    state: "skipped";
    resolvedAt: string;
    reason: string | null;
    details: unknown;
} | {
    state: "legacy";
};
export {};
