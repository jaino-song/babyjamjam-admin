import type {
    ServiceRecordEditDocumentScope,
    ServiceRecordEditSignatureMetadata,
    ServiceRecordEditConfirmDocumentStatus,
    ServiceRecordEditConfirmResponse,
    ServiceRecordEditHouseholdRecordRef,
    ServiceRecordRevisionDispatchContext,
    ServiceRecordRevisionDocumentOperation,
    ServiceRecordRevisionDocumentStatus,
    ServiceRecordRevisionDocumentState as SharedServiceRecordRevisionDocumentState,
    ServiceRecordRevisionDocumentSummary as SharedRevisionDocumentSummary,
    ServiceRecordRevisionHistoryResponse as SharedRevisionHistoryResponse,
} from "@babyjamjam/shared/types/service-record";
import type { InitialNoProviderDocumentProjection } from "domain/constants/service-record-initial-no-provider-document";
import type { SessionCutRule } from "domain/services/client-session-cut";
import type { Prisma } from "@prisma/client";
import type { HolidayCalendarReadData } from "./holiday-calendar.repository.interface";

/** JSON value shape kept in the domain boundary so this port does not import Prisma. */
export type ServiceRecordEditJsonValue =
    | string
    | number
    | boolean
    | null
    | ServiceRecordEditJsonValue[]
    | { [key: string]: ServiceRecordEditJsonValue };

export type ServiceRecordEditJsonObject = {
    [key: string]: ServiceRecordEditJsonValue;
};

/** Storage-facing state is shared with adapter workers without importing Prisma. */
export type ServiceRecordRevisionDocumentState = SharedServiceRecordRevisionDocumentState;

export interface ServiceRecordRevisionDocumentSummary extends SharedRevisionDocumentSummary {
    noProviderDocumentConfirmable?: InitialNoProviderDocumentProjection;
}

export interface ServiceRecordRevisionHistoryResponse extends SharedRevisionHistoryResponse {
    revisions: Array<Omit<SharedRevisionHistoryResponse["revisions"][number], "documents"> & {
        documents: ServiceRecordRevisionDocumentSummary[];
    }>;
}

/** Immutable source rows captured for a draft in one repeatable-read snapshot. */
export interface ServiceRecordEditSourceDay {
    id: string;
    branchId: string;
    sourceRowId: string;
    scheduleId: number | null;
    sessionIndex: number;
    rawCaseSessionIndex: number | null;
    rawSessionIndex: number;
    ambiguous: boolean;
    serviceDate: string;
    answers: ServiceRecordEditJsonValue;
    etcService: string | null;
    notes: string | null;
    paymentConfirmed: boolean;
    momApproval: string | null;
    clientSignature: string | null;
    clientSignedAt: string | null;
    locked: boolean;
    submittedAt: string | null;
    employeeId: number | null;
    employeeNameSnapshot: string | null;
    formVersion: number;
}

export interface ServiceRecordEditSourceAssignment {
    id: string | null;
    branchId: string | null;
    serviceRecordCaseId: string | null;
    scheduleId: number | null;
    employeeId: number | null;
    startDate: string;
    endDate: string;
    replaced: boolean;
    employeeName: string | null;
    scheduleStartDate: string;
    scheduleEndDate: string;
    scheduleTerminatedAt: string | null;
    primaryEmployeeId: number | null;
    secondaryEmployeeId: number | null;
    primaryEmployeeName: string | null;
}

/**
 * Case lifecycle values observed while the confirm transaction owns the
 * aggregate.  These timestamps are evidence for dispatch/finalization policy;
 * they are never derived from submitted day counts or client status.
 */
export interface ServiceRecordEditCaseLifecycle {
    status: string;
    completedAt: string | null;
    finalizationDueAt: string | null;
    finalizationStartedAt: string | null;
    finalizedAt: string | null;
    documentsCompletedAt: string | null;
}

export interface ServiceRecordEditSource {
    /** Household terms and schedules are shared by multiple cases or expected babies. */
    sharedHousehold?: boolean;
    caseId: string;
    caseVersion: number;
    formVersion: number;
    /** Server-observed branch name frozen with revision document inputs. */
    branchName?: string | null;
    caseLifecycle: ServiceRecordEditCaseLifecycle;
    requiredSessionCount: number | null;
    startDate: string | null;
    endDate: string | null;
    header: {
        momName: string | null;
        momBirth: string | null;
        babyName: string | null;
        babyBirth: string | null;
        deliveryType: string | null;
        babyWeight: string | null;
    };
    sessions: ServiceRecordEditSourceDay[];
    assignments: ServiceRecordEditSourceAssignment[];
    plannedSessions: ServiceRecordEditJsonValue | null;
    /** Server-observed signature timestamps/treatment; signature bytes stay in source day rows. */
    signatureMetadata?: ServiceRecordEditSignatureMetadata;
    /** Branch-scoped local document/revision scope captured with the source snapshot. */
    documentScope?: ServiceRecordEditDocumentScope;
    client: {
        id: number;
        branchId: string | null;
        name: string;
        duration: number | null;
        startDate: string | null;
        endDate: string | null;
        serviceStatus: string | null;
        /** Which non-weekday days the client accepts service on; absent means false. */
        allowSaturdayService?: boolean | null;
        allowSundayService?: boolean | null;
        allowHolidayService?: boolean | null;
    };
}

/**
 * Source rows passed only to the confirm planner's fact-capture policy.  This
 * is deliberately separate from ServiceRecordEditSource so provider detail
 * JSON never becomes part of the editor GET/draft DTO.  Every field is an
 * observed database value; nullable metadata remains nullable evidence.
 */
export interface ServiceRecordEditRevisionFactsDocument {
    documentId: string | null;
    branchId?: string | null;
    clientId?: number | null;
    documentVersion?: number | null;
    templateId?: string | null;
    templateVersion?: string | null;
    mirrorGeneration?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    receivedDate?: string | null;
    receivedAmount?: string | number | null;
    statusType?: string | number | null;
    stepType?: string | number | null;
    stepIndex?: string | number | null;
    stepName?: string | null;
    stepRecipientType?: string | number | null;
    stepRecipientName?: string | null;
    stepRecipientSms?: string | null;
    detailPayload: ServiceRecordEditJsonValue | null;
    stage?: "provider_review" | "provider_participant" | "signature_pending" | "completed" | "unsupported" | null;
    workflowScope?: Record<string, string | number | boolean | null> | null;
    participant?: {
        id?: string | null;
        name?: string | null;
        phone?: string | null;
    } | null;
    allowedFieldIds?: readonly string[] | null;
    fields?: ServiceRecordEditJsonValue;
}

export interface ServiceRecordEditRevisionFactsReceiptToken {
    id: string;
    eformsignDocId: number;
    branchId: string | null;
    clientId: number | null;
    active: boolean;
    revokedAt: Date | string | null;
}

export interface ServiceRecordEditRevisionFactsSource {
    /** The contract document the contract-revision planning reads (the `client.eDocId` pointer). */
    document: ServiceRecordEditRevisionFactsDocument | null;
    /** Receipt tokens observed on the contract documents named by the scope (the stable links). Undefined means the token observation failed; [] is an observed empty set. */
    receiptTokens?: readonly ServiceRecordEditRevisionFactsReceiptToken[];
    /**
     * The document the receipt refresh reads its facts from: the client's CURRENT contract
     * (the same rule as the client summary and the automatic receipt path), not the possibly
     * lagging `client.eDocId` pointer. `null` means the current contract could not be resolved,
     * so receipt facts are unavailable and the operation fails closed. Omitted means "same as
     * `document`".
     */
    receiptDocument?: ServiceRecordEditRevisionFactsDocument | null;
}

export type ServiceRecordEditDraftStatus = "ACTIVE" | "DISCARDED" | "CONFIRMED";

export interface ServiceRecordEditDraft {
    id: string;
    branchId: string;
    serviceRecordCaseId: string;
    createdByUserId: string;
    updatedByUserId: string;
    discardedByUserId: string | null;
    sourceCaseVersion: number;
    sourceFingerprint: string;
    sourceSnapshot: ServiceRecordEditJsonValue;
    changes: ServiceRecordEditJsonValue;
    draftVersion: number;
    status: ServiceRecordEditDraftStatus;
    createdAt: Date;
    updatedAt: Date;
    discardedAt: Date | null;
    confirmedByUserId: string | null;
    confirmedAt: Date | null;
    confirmationIdempotencyKey: string | null;
    confirmationFingerprint: string | null;
    confirmationResponse: ServiceRecordEditJsonValue | null;
}

export interface ServiceRecordRevision {
    id: string;
    branchId: string;
    serviceRecordCaseId: string;
    revisionNumber: number;
    confirmedByUserId: string;
    confirmedAt: Date;
    payload: ServiceRecordEditJsonValue;
    plannedSessions: ServiceRecordEditJsonValue;
    provenance: ServiceRecordEditJsonValue;
    formVersionAtConfirm: number;
    snapshotReference: string | null;
}

/** Server-owned immutable operation input captured for one revision. */
export interface CreateServiceRecordRevisionDocumentStateInput {
    branchId: string;
    clientId: number;
    serviceRecordCaseId: string;
    revisionId: string;
    operation: ServiceRecordRevisionDocumentOperation;
    generation: string;
    immutableInput: ServiceRecordEditJsonValue;
    inputFingerprint: string;
    documentVersion?: number | null;
    sourceDocumentId?: string | null;
    targetDocumentId?: string | null;
    templateId?: string | null;
    templateVersion?: string | null;
    workflowScope?: ServiceRecordEditJsonValue | null;
    mirrorGeneration?: string | null;
    outputProof?: ServiceRecordEditJsonValue | null;
    step?: string;
    status?: ServiceRecordRevisionDocumentStatus;
    attempts?: number;
    nextAttemptAt?: Date | null;
    lastErrorCode?: string | null;
}

/** Compare-and-swap transition for mutable operation progress. */
export interface AdvanceServiceRecordRevisionDocumentStateInput {
    branchId: string;
    clientId: number;
    stateId: string;
    expectedGeneration: string;
    expectedVersion: number;
    step: string;
    status: ServiceRecordRevisionDocumentStatus;
    attempts?: number;
    nextAttemptAt?: Date | null;
    lastErrorCode?: string | null;
    documentVersion?: number | null;
    expectedDocumentVersion?: number | null;
    sourceDocumentId?: string | null;
    targetDocumentId?: string | null;
    expectedTargetDocumentId?: string | null;
    templateId?: string | null;
    templateVersion?: string | null;
    workflowScope?: ServiceRecordEditJsonValue | null;
    mirrorGeneration?: string | null;
    expectedMirrorGeneration?: string | null;
    outputProof?: ServiceRecordEditJsonValue | null;
}

/** A retry only reopens the existing generation; it never allocates a revision. */
export interface RetryServiceRecordRevisionDocumentInput {
    branchId: string;
    clientId: number;
    revisionId: string;
    stateId: string;
    expectedGeneration: string;
    /**
     * Public administrator retries enqueue the existing operation job. The
     * contract/receipt services use the same CAS as an internal resume step;
     * they must not require the editor dispatch context or create a second
     * job while continuing from their persisted immutable snapshot.
     */
    enqueueJob?: boolean;
}

/**
 * Allocate the immutable snapshot version for one revision generation. The
 * caller supplies the state generation and the version it observed; the
 * repository allocates under the common case lock and returns the persisted
 * value so renderer retries never recompute it from live rows.
 */
export interface AllocateServiceRecordRevisionDocumentVersionInput {
    branchId: string;
    clientId: number;
    serviceRecordCaseId: string;
    revisionId: string;
    documentStateId: string;
    generation: string;
    expectedDocumentVersion: number | null;
}

/**
 * Promote a fully rendered revision snapshot in one owning transaction. The
 * repository verifies the persisted chunk/document set instead of trusting
 * the renderer's supplied identifiers before advancing current usable
 * pointers and operation state.
 */
export interface PromoteServiceRecordRevisionSnapshotInput {
    branchId: string;
    clientId: number;
    serviceRecordCaseId: string;
    revisionId: string;
    revisionNumber: number;
    documentStateId: string;
    generation: string;
    documentVersion: number;
    chunkCount: number;
    documentIds: string[];
}

export interface CreateServiceRecordEditDraftInput {
    branchId: string;
    serviceRecordCaseId: string;
    actorUserId: string;
    sourceCaseVersion: number;
    expectedSourceCaseVersion?: number;
    sourceFingerprint: string;
    sourceSnapshot: ServiceRecordEditJsonValue;
    changes?: ServiceRecordEditJsonValue;
}

export interface UpdateServiceRecordEditDraftInput {
    branchId: string;
    serviceRecordCaseId: string;
    draftId: string;
    expectedDraftVersion: number;
    actorUserId: string;
    changes: ServiceRecordEditJsonValue;
}

export interface DiscardServiceRecordEditDraftInput {
    branchId: string;
    serviceRecordCaseId: string;
    draftId: string;
    expectedDraftVersion: number;
    actorUserId: string;
}

export interface AppendServiceRecordRevisionInput {
    branchId: string;
    serviceRecordCaseId: string;
    actorUserId: string;
    payload: ServiceRecordEditJsonValue;
    beforeSnapshot?: ServiceRecordEditJsonValue | null;
    plannedSessions: ServiceRecordEditJsonValue;
    provenance: ServiceRecordEditJsonValue;
    formVersionAtConfirm: number;
    snapshotReference?: string | null;
}

/**
 * Why a household record takes no part in a household-wide confirm.
 * `superseded_by_unbound`: the fit syncs the household's unbound record instead of this one.
 */
export type ServiceRecordEditHouseholdExclusionReason = "finalized" | "migration_review" | "inactive_baby" | "superseded_by_unbound";

export interface ServiceRecordEditHouseholdParticipant {
    source: ServiceRecordEditSource;
    revisionFactsSource?: ServiceRecordEditRevisionFactsSource;
}

/** The other records of the edited record's household, read with the same readers as `source`. */
export interface ServiceRecordEditHouseholdSnapshot {
    /** False when the edited record itself is excluded; the confirm then plans as a single record. */
    editedParticipates: boolean;
    soleRecord?: true;
    /** Every other participating record, in case id order. */
    participants: ServiceRecordEditHouseholdParticipant[];
    nonParticipants: Array<ServiceRecordEditHouseholdRecordRef & { reason: ServiceRecordEditHouseholdExclusionReason }>;
}

export interface ServiceRecordEditConfirmSnapshot {
    draft: ServiceRecordEditDraft;
    source: ServiceRecordEditSource;
    /** Private locked document/token evidence for revision operation planning. */
    revisionFactsSource?: ServiceRecordEditRevisionFactsSource;
    /** Absent for a single-record client and on the owner-JSON path. */
    household?: ServiceRecordEditHouseholdSnapshot;
}

export interface ServiceRecordEditConfirmSessionUpdate {
    sourceRowId: string;
    serviceDate: string;
    answers: ServiceRecordEditJsonValue;
    etcService: string | null;
    notes: string | null;
    paymentConfirmed: boolean;
}

/**
 * An administrator-authored row for a planned slot that has no provider
 * submission yet.  The id is generated by the server while the locked source
 * is being turned into a confirmation plan; provider-owned fields stay empty
 * until the public entry flow writes a real submission.
 */
export interface ServiceRecordEditConfirmNewSession {
    sourceRowId: string;
    sessionIndex: number;
    serviceDate: string;
    originalDate: string;
    assignmentId: string;
    provenanceVersion: string;
    answers: ServiceRecordEditJsonValue;
    etcService: string | null;
    notes: string | null;
    paymentConfirmed: boolean;
    momApproval: null;
    clientSignature: null;
    clientSignedAt: null;
    locked: false;
    submittedAt: null;
    scheduleId: number;
    employeeId: number;
    employeeNameSnapshot: string;
    formVersion: number;
}

export interface ServiceRecordEditConfirmAssignmentUpdate {
    assignmentId: string | null;
    scheduleId: number | null;
    startDate: string;
    endDate: string;
    /**
     * True when service_record_assignment and employee_schedule do not both
     * already hold `startDate`/`endDate`. Only then are the dates written, to
     * both tables, so they are re-synced to the computed value; when false
     * neither table is touched. The entry is emitted either way so message
     * automation is re-evaluated. A missing flag is treated as true.
     */
    datesChanged?: boolean;
}

export interface ServiceRecordEditConfirmDocumentJobPlan {
    requestKey: string;
    activeKey: string;
    payload: Record<string, unknown>;
    payloadFingerprint: string;
    documentId?: string | null;
}

/**
 * A confirmation may need to leave an independent contract or receipt
 * operation marker alongside the service-record revision.  The marker is
 * immutable input plus a safe readiness state; provider work is owned by the
 * operation service and is never started from this plan.
 */
export interface ServiceRecordEditConfirmOperationPlan {
    operation: Exclude<ServiceRecordRevisionDocumentOperation, "record_snapshot">;
    immutableInput: ServiceRecordEditJsonValue;
    status: ServiceRecordRevisionDocumentStatus;
    step: string;
    lastErrorCode?: string | null;
    documentVersion?: number | null;
    sourceDocumentId?: string | null;
    targetDocumentId?: string | null;
    templateId?: string | null;
    templateVersion?: string | null;
    workflowScope?: ServiceRecordEditJsonValue | null;
    mirrorGeneration?: string | null;
}

/** The per-record part of a confirm plan, applied to one sibling. Period and assignment dates come from the household plan. */
export type ServiceRecordEditConfirmCasePlan = Pick<
    ServiceRecordEditConfirmPlan,
    | "caseId" | "formVersion" | "requiredSessionCount" | "plannedSessions" | "sessions" | "newSessions"
    | "revision" | "dispatchContext" | "documentStatus" | "documentJob" | "contractOperation" | "receiptOperation"
>;

export interface ServiceRecordEditConfirmHouseholdSchedule {
    scheduleId: number;
    startDate: string;
    endDate: string;
    /** False when the schedule already holds these dates; listed anyway so automation is re-evaluated. */
    datesChanged: boolean;
}

export interface ServiceRecordEditConfirmHouseholdAssignment {
    assignmentId: string;
    scheduleId: number;
    startDate: string;
    endDate: string;
    datesChanged: boolean;
}

export interface ServiceRecordEditConfirmHouseholdParticipant {
    caseId: string;
    fingerprint: string;
    startDate: string;
    endDate: string;
    /** ISO instant; absent keeps the stored deadline. */
    finalizationDueAt?: string;
    assignments: ServiceRecordEditConfirmHouseholdAssignment[];
    /** A sibling's derived vector, stored because its start moves and it has no stored plan. */
    materializedPlannedSessions?: ServiceRecordEditJsonValue;
    /** Session, revision and document writes of a sibling whose sessions move. */
    casePlan?: ServiceRecordEditConfirmCasePlan;
}

/** The only writer of client, schedule and assignment dates when present. */
export interface ServiceRecordEditConfirmHouseholdPlan {
    startDate: string;
    endDate: string;
    /** False when the client row already holds this period. */
    clientDatesChanged: boolean;
    schedules: ServiceRecordEditConfirmHouseholdSchedule[];
    /** Every participating record, the edited one included; its period equals the plan's `startDate`/`endDate`. */
    participants: ServiceRecordEditConfirmHouseholdParticipant[];
}

/**
 * A fully server-derived write plan. The repository computes no business
 * values from user input; it only applies this plan after taking the common
 * ownership locks and rereading the draft/source.
 */
export interface ServiceRecordEditConfirmPlan {
    status: "confirmed" | "no_changes";
    sourceFingerprint: string;
    caseId: string;
    clientId: number;
    formVersion: number;
    requiredSessionCount: number | null;
    startDate: string | null;
    endDate: string | null;
    header: ServiceRecordEditSource["header"];
    plannedSessions: ServiceRecordEditJsonValue | null;
    sessions: ServiceRecordEditConfirmSessionUpdate[];
    newSessions: ServiceRecordEditConfirmNewSession[];
    assignments: ServiceRecordEditConfirmAssignmentUpdate[];
    revision: AppendServiceRecordRevisionInput | null;
    dispatchContext: ServiceRecordRevisionDispatchContext | null;
    documentStatus: ServiceRecordEditConfirmDocumentStatus;
    documentJob: ServiceRecordEditConfirmDocumentJobPlan | null;
    /** Independent period/token operations; omitted only for legacy plans. */
    contractOperation?: ServiceRecordEditConfirmOperationPlan | null;
    receiptOperation?: ServiceRecordEditConfirmOperationPlan | null;
    /**
     * New client service-day toggles, set only when the draft carries toggles that
     * differ from the stored ones. Written whatever the plan status: a toggle-only
     * change is not a "change" (no revision, no document) but must still be saved.
     */
    clientServiceDays?: { saturday: boolean; sunday: boolean; holiday: boolean };
    /**
     * Set only with `clientServiceDays` on a `no_changes` plan whose case has no stored
     * `plannedSessions` (a legacy case whose dates are derived on read): the selected dates equal
     * the old projection, but the new toggles would re-project them differently, so the vector is
     * stored as-is. A narrow write — the case vector, version and end dates; never a revision,
     * a document or a start-date change.
     */
    materializedPlannedSessions?: { plannedSessions: ServiceRecordEditJsonValue; endDate: string | null };
    /**
     * When the case must be due for finalization, as an ISO instant. Set by a resume
     * replan or an end-date change; immutable finalized cases retain their stored deadline.
     */
    finalizationDueAt?: string;
    /**
     * `raise_only` keeps an active link token's later expiry: the confirm may only extend it.
     * It applies to a `no_changes` plan too (with `endDate`): the raise still runs in the confirm
     * transaction, without a revision. Absent keeps the unconditional write every other change
     * kind uses, and a `no_changes` plan without it writes no token.
     */
    tokenExpiryMode?: "raise_only";
    /** Set only when the household part fires. */
    household?: ServiceRecordEditConfirmHouseholdPlan;
}

export const SERVICE_RECORD_EDIT_CONFIRM_STAGES = [
    "draft-found",
    "source-loaded",
    "source-locked",
    "draft-locked",
    "source-reloaded",
    "facts-loaded",
    "plan-prepared",
    "rows-written",
    "documents-prepared",
    "finished",
] as const;

export type ServiceRecordEditConfirmStage = (typeof SERVICE_RECORD_EDIT_CONFIRM_STAGES)[number];

export interface ServiceRecordEditConfirmInput {
    branchId: string;
    draftId: string;
    expectedDraftVersion: number;
    previewId: string;
    idempotencyKey: string;
    requestFingerprint: string;
    actorUserId: string;
    /**
     * Configured service-record template ids, needed to apply the shared "current contract" rule
     * when capturing receipt facts. Omitted means none are configured.
     */
    serviceRecordTemplateIds?: readonly string[];
    onStage?: (stage: ServiceRecordEditConfirmStage) => void;
    prepare: (snapshot: ServiceRecordEditConfirmSnapshot) =>
        | ServiceRecordEditConfirmPlan
        | Promise<ServiceRecordEditConfirmPlan>;
}

export interface ServiceRecordOwnerWritePrincipal {
    branchId: string;
    userId: string;
    sessionId: string;
    tokenVersion: number;
}

export interface ServiceRecordOwnerJsonConfirmInput {
    principal: ServiceRecordOwnerWritePrincipal;
    clientId: number;
    caseId: string;
    idempotencyKey: string;
    requestFingerprint: string;
    targets: ReadonlyArray<{ op: "edit" | "fill"; sessionIndex: number; serviceDate: string }>;
    serviceRecordTemplateIds: readonly string[];
    prepareDraft: (source: ServiceRecordEditSource) => Pick<
        CreateServiceRecordEditDraftInput, "sourceCaseVersion" | "sourceFingerprint" | "sourceSnapshot" | "changes"
    >;
    prepare: (snapshot: ServiceRecordEditConfirmSnapshot, calendar: HolidayCalendarReadData) => {
        plan: ServiceRecordEditConfirmPlan;
        /** Required for missing-row fills on a case with a null stored vector. */
        verifyInsertedProjection?: (sourceAfterInserts: ServiceRecordEditSource) => void;
    };
}

export interface ServiceRecordEditTransactionContext {
    readonly tx: Prisma.TransactionClient;
}

export interface ClientEndDateChangeFacts {
    client: {
        startDate: string | null;
        endDate: string | null;
        duration: number | null;
        fullPrice: string | null;
        grant: string | null;
        actualPrice: string | null;
        originalDuration: number | null;
        originalFullPrice: string | null;
        originalGrant: string | null;
        originalActualPrice: string | null;
        allowSaturdayService: boolean;
        allowSundayService: boolean;
        allowHolidayService: boolean;
        fetalConfirmation: string | null;
    };
    liveSchedule: { scheduleId: number; startDate: string; endDate: string } | null;
    cases: Array<{
        caseId: string;
        status: string;
        version: number;
        babyId: string | null;
        documentsBlockTrim: boolean;
        submittedDates: string[];
        sessionDates: string[];
    }>;
    babies: Array<{ id: string; active: boolean }>;
    hasArchivedSubmission: boolean;
}

export interface ClientTerminationFacts {
    client: Omit<ClientEndDateChangeFacts["client"], "fetalConfirmation"> & { serviceStatus: string | null };
    hasLiveSchedule: boolean;
    cases: Array<{
        caseId: string;
        status: string;
        version: number;
        babyId: string | null;
        requiredSessionCount: number | null;
        finalizedAt: string | null;
        documentsBlockTrim: boolean;
        hasCurrentRevision: boolean;
        rows: Array<{ sessionIndex: number; serviceDate: string; submitted: boolean }>;
    }>;
    babies: ClientEndDateChangeFacts["babies"];
}

export type ClientTerminationPreviewMarker =
    | {
        kind: "pending";
        actorUserId: string | null;
        cases: Array<{ id: string; status: string }>;
        terminatedAt: Date;
        recordWindowClosesAt: Date | null;
        snapshotComparison: { changed: boolean; differences: string[] } | null;
    }
    | {
        kind: "settled" | "skipped";
        resolvedAt: Date;
        reason: string | null;
        beforePayload: unknown;
        afterPayload: unknown;
    };

export interface IServiceRecordEditRepository {
    /** Return the one active draft, creating it atomically when absent. */
    createOrResumeDraft(input: CreateServiceRecordEditDraftInput): Promise<ServiceRecordEditDraft>;
    /**
     * Validate the draft start and look up the branch-scoped case's ACTIVE draft under the case
     * lock. Returns the existing draft regardless of who created it, or null when none exists.
     */
    findActiveDraftForStart(input: CreateServiceRecordEditDraftInput): Promise<ServiceRecordEditDraft | null>;
    /**
     * Create the case's draft only when no ACTIVE draft exists, deciding that under the same case
     * lock as `createOrResumeDraft`. Returns null (and creates nothing) when one exists, including
     * one a concurrent writer just created. Any returned draft was created by this call.
     */
    createDraftIfNoneActive(input: CreateServiceRecordEditDraftInput): Promise<ServiceRecordEditDraft | null>;
    findActiveDraft(branchId: string, serviceRecordCaseId: string): Promise<ServiceRecordEditDraft | null>;
    findDraft(branchId: string, serviceRecordCaseId: string, draftId: string): Promise<ServiceRecordEditDraft | null>;
    /** Find a draft by id without exposing whether another branch owns it. */
    findDraftById(branchId: string, draftId: string): Promise<ServiceRecordEditDraft | null>;
    /**
     * Read-only: the stored confirmation response of the CONFIRMED draft that `confirmedByUserId`
     * confirmed with `idempotencyKey` in this branch, or null. Never confirms or mutates anything.
     */
    findConfirmedDraftByIdempotencyKey(
        branchId: string,
        confirmedByUserId: string,
        idempotencyKey: string,
    ): Promise<{ confirmationResponse: ServiceRecordEditJsonValue | null } | null>;
    /**
     * Read-only: the snapshot the confirm hands its `prepare` callback (draft, branch-owned source,
     * private revision facts), loaded with the same readers but without taking the confirm's locks
     * or writing anything. Null when the draft or its case is not in the branch.
     */
    loadConfirmSnapshot(
        branchId: string,
        draftId: string,
        serviceRecordTemplateIds?: readonly string[],
    ): Promise<ServiceRecordEditConfirmSnapshot | null>;
    /** Capture a draft and its branch-owned source in one repeatable-read operation. */
    loadDraftWithSource(
        branchId: string,
        draftId: string,
    ): Promise<{ draft: ServiceRecordEditDraft; source: ServiceRecordEditSource; household?: ServiceRecordEditHouseholdSnapshot } | null>;
    /** Capture the branch-owned case, client, sessions, and assignments atomically. */
    loadSource(
        branchId: string,
        target: { clientId?: number; caseId?: string; writable?: boolean },
    ): Promise<ServiceRecordEditSource | null>;
    loadSourceInTransaction(
        tx: Prisma.TransactionClient,
        branchId: string,
        target: { clientId?: number; caseId?: string; writable?: boolean },
    ): Promise<ServiceRecordEditSource | null>;
    loadClientEndDateChangeFacts(
        tx: Prisma.TransactionClient | null,
        branchId: string,
        clientId: number,
    ): Promise<ClientEndDateChangeFacts | null>;
    loadClientTerminationFacts(
        tx: Prisma.TransactionClient | null,
        branchId: string,
        clientId: number,
    ): Promise<ClientTerminationFacts | null>;
    loadClientTerminationPreviewMarker(branchId: string, clientId: number): Promise<ClientTerminationPreviewMarker | null>;
    loadSessionCutRule(
        branchId: string, clientId: number, options: { requestedEndDate: string | null },
    ): Promise<{ rule: SessionCutRule; counts: Map<string, number | null> }>;
    /** Compare-and-swap a draft's changes and increment its version. */
    updateDraft(input: UpdateServiceRecordEditDraftInput): Promise<ServiceRecordEditDraft>;
    /** Compare-and-swap the active draft to a terminal discarded state. */
    discardDraft(input: DiscardServiceRecordEditDraftInput): Promise<ServiceRecordEditDraft>;
    /** Append an immutable revision, allocating the next case-local number under a row lock. */
    appendRevision(input: AppendServiceRecordRevisionInput): Promise<ServiceRecordRevision>;
    appendEndDateTrimRevisionInTransaction(tx: Prisma.TransactionClient, input: {
        branchId: string;
        clientId: number;
        serviceRecordCaseId: string;
        expectedRevisionId: string;
        requiredSessionCount: number;
        actorUserId: string;
        endDate: string;
        previousEndDate: string | null;
    }): Promise<{ status: "appended"; revisionId: string; revisionNumber: number } | { status: "blocked" } | { status: "unreadable" }>;
    /** Read branch/client-scoped revision history and safe operation summaries. */
    /** Includes the advisory regeneration blocker for the current INITIAL generation. */
    listRevisionHistory(branchId: string, clientId: number, caseId?: string): Promise<ServiceRecordRevisionHistoryResponse | null>;
    /** Read immutable content only inside the owning branch and client. */
    findRevisionForChanges(branchId: string, clientId: number, revisionId: string, caseId?: string): Promise<
        Pick<ServiceRecordRevision, "id" | "revisionNumber" | "confirmedAt" | "formVersionAtConfirm" | "payload" | "plannedSessions">
        & { beforeSnapshot: ServiceRecordEditJsonValue | null }
        | null
    >;
    /**
     * Read only branch/client-scoped revisions with a before-snapshot; never drafts.
     * The payload is reduced to startDate, endDate, header and sessions.
     * Sessions carry clientSignatureFingerprint instead of clientSignature.
     */
    listRevisionsForChanges(branchId: string, clientId: number, caseId?: string): Promise<Array<
        Pick<ServiceRecordRevision, "id" | "revisionNumber" | "confirmedAt" | "formVersionAtConfirm" | "payload" | "plannedSessions">
        & { beforeSnapshot: ServiceRecordEditJsonValue | null }
    >>;
    /** Read one caregiver edit of a submitted day only inside the owning branch and client. */
    findCaregiverEditForChanges(branchId: string, clientId: number, editId: string, caseId?: string): Promise<{
        id: string;
        editedAt: Date;
        employeeNameSnapshot: string;
        caseSessionIndex: number;
        before: ServiceRecordEditJsonValue;
        after: ServiceRecordEditJsonValue;
    } | null>;
    /** Read one mutable operation row by all server-owned scope keys. */
    findRevisionDocumentState(
        branchId: string,
        clientId: number,
        revisionId: string,
        stateId: string,
    ): Promise<ServiceRecordRevisionDocumentState | null>;
    /**
     * Read one operation state by branch/revision/state identity.  The
     * repository resolves the owning client from the locked case/revision
     * joins; callers never supply a client value that could widen tenant
     * scope.
     */
    findRevisionDocumentStateForBranch(
        branchId: string,
        revisionId: string,
        stateId: string,
        context?: ServiceRecordEditTransactionContext,
    ): Promise<ServiceRecordRevisionDocumentState | null>;
    /** Create a generation-bound operation state. The unique operation/generation constraints are authoritative. */
    createRevisionDocumentState(
        input: CreateServiceRecordRevisionDocumentStateInput,
    ): Promise<ServiceRecordRevisionDocumentState>;
    /** Same insert boundary for callers that already own the confirm transaction. */
    createRevisionDocumentStateInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: CreateServiceRecordRevisionDocumentStateInput,
    ): Promise<ServiceRecordRevisionDocumentState>;
    /** Advance mutable progress only when generation and version still match. */
    advanceRevisionDocumentState(
        input: AdvanceServiceRecordRevisionDocumentStateInput,
    ): Promise<ServiceRecordRevisionDocumentState | null>;
    /** Same CAS boundary on an existing caller-owned transaction. */
    advanceRevisionDocumentStateInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: AdvanceServiceRecordRevisionDocumentStateInput,
    ): Promise<ServiceRecordRevisionDocumentState | null>;
    /** Reopen a failed/manual operation without changing revision or generation identity. */
    retryRevisionDocumentState(
        input: RetryServiceRecordRevisionDocumentInput,
    ): Promise<ServiceRecordRevisionDocumentState | null>;
    /** Same retry CAS boundary on an existing caller-owned transaction. */
    retryRevisionDocumentStateInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: RetryServiceRecordRevisionDocumentInput,
    ): Promise<ServiceRecordRevisionDocumentState | null>;
    /** Allocate/replay one case-local snapshot version under the common lock. */
    allocateServiceRecordRevisionDocumentVersion(
        input: AllocateServiceRecordRevisionDocumentVersionInput,
    ): Promise<number>;
    /** Same allocator boundary for a caller-owned transaction. */
    allocateServiceRecordRevisionDocumentVersionInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: AllocateServiceRecordRevisionDocumentVersionInput,
    ): Promise<number>;
    /** Record initial creation while retaining the completion-only usable pointer. */
    recordInitialFinalizationDocumentsCreated(input: PromoteServiceRecordRevisionSnapshotInput): Promise<boolean>;
    recordInitialFinalizationDocumentsCreatedInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: PromoteServiceRecordRevisionSnapshotInput,
        precondition?: "cancelled_after_dispatch",
    ): Promise<boolean>;
    /** Promote a complete chunk/document set and advance usable pointers atomically. */
    promoteServiceRecordRevisionSnapshot(
        input: PromoteServiceRecordRevisionSnapshotInput,
    ): Promise<boolean>;
    /** Same promotion boundary for a caller-owned transaction. */
    promoteServiceRecordRevisionSnapshotInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: PromoteServiceRecordRevisionSnapshotInput,
    ): Promise<boolean>;
    /**
     * Confirm one active draft atomically. The repository owns the typed
     * Prisma transaction and invokes `prepare` only after the common lock
     * order and fresh source reread have completed.
     */
    confirmDraft(input: ServiceRecordEditConfirmInput): Promise<ServiceRecordEditConfirmResponse>;
    confirmOwnerJson(input: ServiceRecordOwnerJsonConfirmInput): Promise<{
        confirmed: ServiceRecordEditConfirmResponse;
        replayed: boolean;
    }>;
}

export const SERVICE_RECORD_EDIT_REPOSITORY = "SERVICE_RECORD_EDIT_REPOSITORY";
