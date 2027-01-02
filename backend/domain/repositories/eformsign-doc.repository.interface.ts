import { EformsignDocEntity } from "domain/entities/eformsign-doc.entity";
import type { Prisma } from "@prisma/client";
import type { ClientRecordCompletion } from "domain/value-objects/service-status.vo";

export interface EformsignLinkConfirmationCandidate {
    documentId: string;
    documentName: string | null;
    statusType: string;
    stepType: string;
    statusDetail: string;
    createdDate: Date;
    branchId: string | null;
    clientId: number | null;
    permanentPurgeRequestedAt: Date | null;
    documentKind: string | null;
    serviceRecordCaseId: string | null;
    templateId: string | null;
    customerName: string | null;
    customerPhone: string | null;
    stepRecipientSms: string;
    detailPayload: Prisma.JsonValue | null;
}

export interface EformsignDocClientSummary {
    documentId: string;
    clientId: number | null;
    clientName: string;
    clientPhone: string | null;
    providerName: string | null;
    /**
     * End date (YYYY-MM-DD) of the linked client, only when this document is the client's current
     * contract. Null for every other document: an older contract covers an earlier period.
     */
    clientEndDate: string | null;
}

export interface EformsignDocDisplayFields {
    documentId: string;
    customerName: string | null;
}

export interface EformsignDocUnscopedResult {
    document: EformsignDocEntity;
    branchId: string | null;
}

/**
 * The plain columns the completion heal classifies a row by. Read without reconstructing
 * the entity, so a legacy row the entity invariants reject is still classifiable.
 */
export interface EformsignCompletionHealMetadata {
    branchId: string | null;
    documentKind: string | null;
    templateId: string | null;
    permanentPurgeRequestedAt: Date | null;
}

export interface EformsignVoidCandidate {
    documentId: string;
    clientId: number | null;
    documentKind: string | null;
    serviceRecordCaseId: string | null;
    statusType: string;
    stepType: string;
    stepName: string;
    voidedAt: Date | null;
    permanentPurgeRequestedAt: Date | null;
}

/**
 * Projection for `contracts.recent` — a contract-or-unclassified document (never a
 * service-record snapshot), newest updated first, with the client name resolved by
 * a join so callers never need a follow-up per-row lookup.
 */
export interface RecentEformsignDocRow {
    documentId: string;
    documentName: string | null;
    clientId: number | null;
    clientName: string | null;
    statusType: string;
    statusDetail: string;
    stepType: string;
    stepName: string;
    updatedDate: Date;
    expired: boolean;
    isVoided: boolean;
}

/**
 * The plain row set the "current contract" rule judges (see
 * `selectCurrentContractDocument`): exactly the fields it reads, no entity mapping.
 */
export interface EformsignContractCandidateRow {
    id: number;
    documentId: string;
    branchId: string | null;
    clientId: number | null;
    documentKind: string | null;
    serviceRecordCaseId: string | null;
    templateId: string | null;
    createdDate: Date;
    statusType: string;
    stepType: string;
    stepName: string;
    permanentPurgeRequestedAt: Date | null;
    voidedAt: Date | null;
}

export class EformsignDocMappingError extends Error {
    readonly originalError: unknown;

    constructor(documentId: string, originalError: unknown) {
        super(`Failed to map eformsign document ${documentId}`);
        this.name = EformsignDocMappingError.name;
        this.originalError = originalError;
    }
}

export class EformsignDocOwnershipConflictError extends Error {
    constructor(documentId: string) {
        super(`Eformsign document ${documentId} belongs to another branch`);
        this.name = EformsignDocOwnershipConflictError.name;
    }
}

/**
 * The row is still ours to write, but it already holds state at least as new as the
 * event we were given. Distinct from an ownership conflict because the caller must do
 * nothing at all here — retrying as branch-owned would apply a stale event.
 */
export class EformsignDocStaleUpdateError extends Error {
    constructor(documentId: string) {
        super(`Eformsign document ${documentId} already holds newer state`);
        this.name = EformsignDocStaleUpdateError.name;
    }
}

export interface EformsignDocCompletionClaimParams {
    documentId: string;
    statusType: string;
    statusDetail: string;
    /**
     * Step kind/index from the mirrored document. When absent the atomic completion update
     * leaves the stored columns untouched -- re-sending a value read earlier would race a
     * newer step write and overwrite it.
     */
    stepType?: string;
    stepIndex?: string;
    /**
     * The mirrored current step's name. The workflow's name is not a step name, so when the
     * caller has no mirrored step name it is omitted and the stored one is left alone.
     */
    stepName?: string;
    expired: boolean;
    sourceUpdatedDate?: Date;
    documentName?: string;
    templateName?: string;
}

export type EformsignDocCompletionClaimResult = "claimed" | "duplicate" | "missing" | "stale";

export interface EformsignDocConditionalUpdateResult {
    document: EformsignDocEntity;
    applied: boolean;
}

/**
 * The caller built its entity from a row it read earlier, so a step column the source did
 * not actually supply holds that earlier value. Writing it back would overwrite a newer
 * step the mirror/backfill stored in between and still pass the timestamp guard. Set a flag
 * false to leave that column out of the UPDATE; the default (true) writes the entity's value.
 */
export interface EformsignDocStepWriteOptions {
    /**
     * Set false to withhold clientId, documentKind, employeeScheduleId and templateId
     * from a stale entity's write. Defaults to writing; only the update* methods honour it.
     */
    updateOwnershipIdentity?: boolean;
    updateStepType?: boolean;
    updateStepIndex?: boolean;
    /**
     * The step's display name. A webhook carries only the workflow's name, not the current
     * step's, so a caller without the mirrored `current_status.step_name` sets this false
     * rather than overwrite the stored step name with the workflow name.
     */
    updateStepName?: boolean;
    /**
     * The recipient the current step is addressed to (`stepRecipientType`/`Name`/`Sms`).
     * No status webhook carries it; an entity rebuilt from an earlier read holds the old
     * value, which would revert a newer one the mirror stored in between.
     */
    updateStepRecipient?: boolean;
    /** Same reasoning as `updateStepRecipient`: no status webhook carries a document number. */
    updateDocumentNumber?: boolean;
    /**
     * A caller working from a source without `expired_date` only has a fallback guess (a list
     * response) or the value it read earlier (a webhook). Set false rather than overwrite a
     * real stored expiry with it.
     */
    updateExpiredDate?: boolean;
    updateExpired?: boolean;
    /**
     * Compare-and-set on the status the caller read: the UPDATE matches only while the row
     * still holds this `statusType`. A caller whose terminal fence ran against an earlier
     * read (an action event, which writes the mirror's code but not its detail or expiry)
     * would otherwise land on a row another writer has since moved to a terminal status.
     * When it no longer matches nothing is written and the result is `applied: false`.
     */
    expectedStatusType?: string;
    /**
     * The list endpoint carries no status detail, so a caller working from it only has a
     * value derived from the step name. Set false there: a new row still needs something,
     * but overwriting a stored detail — "만료", "거부" — with the derived one loses it.
     * An action event likewise carries no status detail, only the fact that something
     * happened, and must not replace "만료" with "서명 페이지 열림".
     */
    updateStatusDetail?: boolean;
}

export interface UpsertUnassignedEformsignDocOptions extends EformsignDocStepWriteOptions {
    allowAssignedUpdate?: boolean;
    updateListDisplayFields?: boolean;
    /**
     * Atomically withdraw a completed list projection before detail/PDF mirroring starts.
     * The mirror service republishes it only after both required PDFs reach ready.
     */
    markMirrorPending?: boolean;
    /**
     * The event reports no status at all (a document action on a mirrored row), so the
     * status code is not its to write either; the mirror has already projected it.
     */
    updateStatusType?: boolean;
    /**
     * Creation time is the list's sort key, and rows written by the create and adopt paths
     * carry the moment we wrote them rather than the moment eformsign created the
     * document — a contract adopted today sorts as today's. Reconciling from a response
     * that actually carries `created_date` repairs that; a caller that had to invent one
     * sets this false rather than replacing a stored value with its own guess.
     */
    updateCreatedDate?: boolean;
}

export interface UpsertEformsignDocByDocumentIdOptions {
    /** Atomically accept only an unlinked row or one already owned by this client. */
    expectedOwnerClientId?: number;
    /**
     * Adoption may assign branch/client ownership to a row whose detail/PDF
     * generation is already ready. Keep that existing vendor projection intact
     * until the mirror service has fetched and fenced the replacement generation.
     * A newly inserted row still receives the complete projection and starts pending.
     */
    preserveExistingMirrorProjection?: boolean;
}

/**
 * A maternity contract waiting for the provider at the review request (070) or
 * the provider confirm step (060), with the auto-finalize bookkeeping the nightly
 * scheduler and the dashboard both read.
 * `contractEndDate` is parsed from the mirrored detail payload (YYYY-MM-DD) and
 * null when the stored detail carries no recoverable end date.
 */
export interface ReviewStageContract {
    documentId: string;
    branchId: string | null;
    customerName: string | null;
    contractEndDate: string | null;
    /** eformsign's own document expiry flag, mirrored in the expired column. */
    expired: boolean;
    autoFinalizeAttempts: number;
    autoFinalizeLastAttemptAt: Date | null;
    autoFinalizeLastError: string | null;
    /** End date (YYYY-MM-DD) of the linked client; null when the contract has no linked client or the client has none. */
    clientEndDate: string | null;
    /**
     * Service-record completion of the linked client ("none" when there is no
     * linked client or no countable in-house record case). Read together with
     * `clientEndDate` to decide whether the record-completion rule applies.
     */
    clientRecordCompletion: ClientRecordCompletion;
    /**
     * Whether this is the linked client's current contract (고객-05). `clientEndDate` describes
     * this contract's service period only when it is.
     */
    isCurrentContract: boolean;
}

/** The fields the client list needs to judge a linked document; never its payload or contacts. */
export interface ClientDocumentStateRow {
    documentId: string;
    clientId: number;
    statusType: string;
    stepType: string;
    stepName: string;
    documentKind: string | null;
    serviceRecordCaseId: string | null;
    templateId: string | null;
    permanentPurgeRequestedAt: Date | null;
    voidedAt: Date | null;
}

export interface IEformsignDocRepository {
    /** Unlinked contract-or-unclassified documents owned by the branch. */
    findLinkConfirmationCandidates(branchId: string, normalizedPhone?: string): Promise<EformsignLinkConfirmationCandidate[]>;
    findById(branchid: string, id: number): Promise<EformsignDocEntity | null>;
    findByDocumentId(branchid: string, documentId: string): Promise<EformsignDocEntity | null>;
    /** Ownership-only lookup used to retry an already pending permanent purge. */
    findByDocumentIdIncludingPurgePending(
        branchid: string,
        documentId: string,
    ): Promise<EformsignDocEntity | null>;
    findByDocumentIdUnscoped(documentId: string): Promise<EformsignDocUnscopedResult | null>;
    findBranchIdByDocumentId(documentId: string): Promise<string | null>;
    /**
     * Narrow column read for the stored-detail completion heal's eligibility decision.
     * Never builds an `EformsignDocEntity`, so it cannot throw on a legacy row that
     * violates an entity invariant. Null when no row exists; purge-requested rows are
     * returned (with `permanentPurgeRequestedAt` set) for the caller to refuse.
     */
    findCompletionHealMetadata(documentId: string): Promise<EformsignCompletionHealMetadata | null>;
    claimCompletionStatus(
        branchid: string,
        params: EformsignDocCompletionClaimParams,
    ): Promise<EformsignDocCompletionClaimResult>;
    findByClientId(branchid: string, clientId: number): Promise<EformsignDocEntity[]>;
    /**
     * Every contract-or-unclassified, non-service-record row linked to the client, INCLUDING
     * purge-requested ones and regardless of artifact sync state — the same row set the client
     * summary judges. Ordered `createdDate desc, id desc` by the database (full microsecond
     * precision): pass it straight to `selectCurrentContractDocument`, which keeps that order. Unlike
     * `findByClientId` it must not drop purge-requested rows, or a purge-requested newest
     * contract would silently fall back to an older one.
     */
    findContractCandidatesByClientId(clientId: number): Promise<EformsignContractCandidateRow[]>;
    /**
     * Every document linked to a live client of the branch, INCLUDING voided and purge-requested
     * rows so `selectCurrentContractDocument` can judge the newest contract. Ordered
     * `createdDate desc, id desc` by the database.
     */
    findClientDocumentStateRows(branchid: string): Promise<ClientDocumentStateRow[]>;
    /**
     * The `take` most recently updated contract-or-unclassified documents for the
     * branch (never a service-record snapshot, never a permanently-purged or
     * locally-deleted row), with the client name joined in. Ordering, kind, and
     * deletion filters are applied in the query, not in memory.
     */
    findRecentContracts(branchid: string, take: number): Promise<RecentEformsignDocRow[]>;
    findAll(branchid: string): Promise<EformsignDocEntity[]>;
    /**
     * Rows safe to expose through the local-only mirror list. Completed documents stay
     * hidden until their detail and required PDFs reach the ready generation.
     */
    findAllVisibleInMirror(branchid: string): Promise<EformsignDocEntity[]>;
    /**
     * Every document the headquarters list may show: ours plus the ones no branch has
     * claimed. Deliberately not "all rows minus other branches" done in memory — that is
     * the same rule, but expressed where the database can apply it.
     */
    findAllForHeadquarters(branchid: string): Promise<EformsignDocEntity[]>;
    /**
     * Headquarters equivalent of `findAllVisibleInMirror`, including unclaimed rows but
     * applying the same completed-ready publication gate.
     */
    findAllVisibleInMirrorForHeadquarters(branchid: string): Promise<EformsignDocEntity[]>;
    findDocumentIdsForOtherBranches(branchid: string): Promise<string[]>;
    findDisplayFieldsByDocumentIds(
        branchid: string,
        documentIds: string[],
    ): Promise<EformsignDocDisplayFields[]>;
    findClientNamesByBranch(branchid: string): Promise<EformsignDocClientSummary[]>;
    /**
     * Contract end dates (YYYY-MM-DD) parsed from the mirrored detail payloads of the
     * given documents. Documents without a stored detail or a recoverable end date are
     * simply absent from the map.
     */
    findContractEndDatesByDocumentIds(documentIds: string[]): Promise<Map<string, string>>;

    findVoidedByNames(userIds: string[]): Promise<Map<string, string | null>>;
    /**
     * Unscoped pool of contracts waiting for the provider at the review request
     * (070) or provider confirm step (060). Excludes the customer's signing step.
     * A document id narrows the pool to that contract, empty when it is not in it.
     */
    findReviewStageContracts(documentId?: string): Promise<ReviewStageContract[]>;
    /**
     * Records one failed auto-finalize attempt and returns the new attempt count,
     * so the caller can tell exactly when the retry budget was exhausted.
     */
    recordAutoFinalizeFailure(documentId: string, error: string): Promise<number>;
    create(branchid: string, doc: EformsignDocEntity): Promise<EformsignDocEntity>;
    findVoidCandidate(branchid: string, documentId: string): Promise<EformsignVoidCandidate | null>;
    markVoided(branchid: string, documentId: string, voidedAt: Date, voidedBy: string): Promise<boolean>;
    update(
        branchid: string,
        doc: EformsignDocEntity,
        options?: EformsignDocStepWriteOptions,
    ): Promise<EformsignDocEntity>;
    /**
     * Same unguarded write as `update` (no source-timestamp predicate), but reports whether
     * the UPDATE matched. A write pinned by `expectedStatusType` that finds the row moved
     * returns the current document with `applied: false`.
     */
    updateWithOutcome(
        branchid: string,
        doc: EformsignDocEntity,
        options?: EformsignDocStepWriteOptions,
    ): Promise<EformsignDocConditionalUpdateResult>;
    /** Atomically applies a vendor projection only when its generation is strictly newer. */
    updateIfSourceNewer(
        branchid: string,
        doc: EformsignDocEntity,
        options?: EformsignDocStepWriteOptions,
    ): Promise<EformsignDocConditionalUpdateResult>;
    /**
     * Atomically assigns the live document to the client and updates the client's
     * contract pointer. Returns false when the document was purged/deleted or the
     * client disappeared before the transaction obtained the document row lock.
     */
    linkClientIfActive(
        branchid: string,
        documentId: string,
        clientId: number,
    ): Promise<boolean>;
    /**
     * Re-reads the completed contract's ownership fence while holding the
     * document/client/case rows. A false result means the webhook belongs to
     * an older document or revision and may update only its historical row.
     */
    isCurrentContractDocument(
        branchid: string,
        documentId: string,
    ): Promise<boolean>;
    upsertByDocumentId(
        branchid: string,
        doc: EformsignDocEntity,
        options?: UpsertEformsignDocByDocumentIdOptions,
    ): Promise<EformsignDocEntity>;
    upsertUnassignedByDocumentId(
        doc: EformsignDocEntity,
        options?: UpsertUnassignedEformsignDocOptions,
    ): Promise<EformsignDocEntity>;
    delete(branchid: string, id: number): Promise<void>;
    deleteByDocumentId(branchid: string, documentId: string): Promise<void>;
}

export const EFORMSIGN_DOC_REPOSITORY = "EFORMSIGN_DOC_REPOSITORY";
