import { enqueueContractEndDateSync } from "infrastructure/database/utils/enqueue-contract-end-date-sync";
import {
    revokeRecordBundleMembers, setRecordBundleMemberExpiry,
} from "application/policies/service-record-link-bundle.policy";
import { successfulMissingSessionAuditScope } from "domain/repositories/service-record-insertion-audit";
import { readClientRecordCompletionLatch } from "../utils/client-service-record-completion-latch";
import { readSessionCutRule } from "../utils/client-session-cut-rule";
import { readLatestTerminationState, readTerminationSnapshotSource } from "../utils/client-termination-latch";
import { resolveAdminServiceRecordTarget } from "application/services/admin-service-record-target";
import { readClientCaseSessionCounts } from "application/services/client-session-cut";
import { ConflictException, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";

import { buildTerminationSnapshot, compareTerminationSnapshot } from "application/policies/client-termination-snapshot.policy";
import {
    assertNoActiveEmployeeScheduleOverlap,
    CLIENT_LIVE_SCHEDULE_ORDER,
    clientLiveScheduleWhere,
} from "application/policies/employee-schedule-invariants.policy";
import {
    INITIAL_FINALIZATION_REQUEST_PREFIX,
    initialFinalizationStateSql,
    initialRegenerationReadiness,
    type InitialRegenerationReadiness,
    isInitialFinalizationWorkflowScopeForRevision,
    newestInitialFinalizationStateSql,
    releaseTerminalInitialFinalizationKey,
} from "application/policies/service-record-initial-finalization.policy";
import { trimServiceRecordRevision } from "application/policies/service-record-revision-trim.policy";
import {
    IMMUTABLE_FINALIZATION_STATUSES,
    SERVICE_RECORD_CASE_STATUS,
    ServiceRecordLifecycleService,
} from "application/services/service-record-lifecycle.service";

import {
    ServiceRecordEditConflictError,
    ServiceRecordEditDraftConflictError,
    ServiceRecordEditNotFoundError,
    ServiceRecordOwnerWriteAccessDeniedError,
    ServiceRecordRevisionOperationUnresolvedError,
    SERVICE_RECORD_BORN_STUCK_ERROR_CODES,
} from "domain/errors/service-record-edit.error";
import {
    EFORMSIGN_COMPLETED_STATUS_CODES,
    EFORMSIGN_IN_PROGRESS_STATUS_CODES,
    TERMINAL_STATUS_CODES,
    isRevokeRequestedStatus,
} from "domain/constants/eformsign-doc-status.constants";
import { normalizeEformsignStatusCode } from "domain/utils/eformsign-status-code";
import { getServiceRecordTokenExpiresAt } from "domain/constants/service-record-link-message";
import { RECEIPT_LINK_KIND } from "domain/repositories/receipt-link-token.repository.interface";
import {
    type AppendServiceRecordRevisionInput,
    type ClientEndDateChangeFacts,
    type ClientTerminationFacts,
    type ClientTerminationPreviewMarker,
    type ServiceRecordEditConfirmInput,
    type ServiceRecordEditConfirmStage,
    type ServiceRecordEditConfirmPlan,
    type ServiceRecordEditConfirmCasePlan,
    type ServiceRecordEditConfirmOperationPlan,
    type ServiceRecordEditConfirmNewSession,
    type ServiceRecordEditConfirmSnapshot,
    type ServiceRecordEditHouseholdSnapshot,
    type ServiceRecordOwnerJsonConfirmInput,
    type ServiceRecordOwnerWritePrincipal,
    type CreateServiceRecordEditDraftInput,
    type DiscardServiceRecordEditDraftInput,
    type IServiceRecordEditRepository,
    type ServiceRecordEditDraft,
    type ServiceRecordEditJsonValue,
    type ServiceRecordEditSource,
    type ServiceRecordEditSourceAssignment,
    type ServiceRecordEditSourceDay,
    type ServiceRecordEditRevisionFactsSource,
    type ServiceRecordEditRevisionFactsDocument,
    type ServiceRecordEditRevisionFactsReceiptToken,
    type ServiceRecordRevision,
    type ServiceRecordRevisionDocumentState,
    type ServiceRecordRevisionHistoryResponse,
    type CreateServiceRecordRevisionDocumentStateInput,
    type AdvanceServiceRecordRevisionDocumentStateInput,
    type RetryServiceRecordRevisionDocumentInput,
    type AllocateServiceRecordRevisionDocumentVersionInput,
    type PromoteServiceRecordRevisionSnapshotInput,
    type ServiceRecordEditTransactionContext,
    type UpdateServiceRecordEditDraftInput,
} from "domain/repositories/service-record-edit.repository.interface";
import {
    CONTRACT_END_DATE_SYNC_REQUEST_PREFIX,
    DISPATCH_AUTHORIZED_PROGRESS_STEP,
} from "domain/entities/eformsign-document-job.entity";
import { noProviderDocumentConfirmable } from "infrastructure/database/utils/service-record-initial-no-provider-document-projection";
import { PrismaService } from "infrastructure/database/prisma.service";
import { initialFinalizationSupersessionMarkerSql } from "infrastructure/database/utils/service-record-initial-recovery-sql";
import { readHolidayCalendarRows } from "./sb.holiday-calendar.repository";
import { sha256CanonicalJson } from "application/services/eformsign-document-job.service";
import { selectCurrentContractDocument } from "application/utils/current-contract-document";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import { readServiceRecordCutoff } from "application/services/service-record-cutoff";
import { loadClientServiceStatus } from "infrastructure/database/utils/client-record-completion.loader";
import {
    persistClientDateMessageAutomationIntent,
    persistScheduleMessageAutomationIntent,
} from "application/services/message-automation-intent-writer";
import {
    SERVICE_RECORD_REVISION_DOCUMENT_OPERATIONS,
    SERVICE_RECORD_REVISION_DOCUMENT_STATUSES,
} from "@babyjamjam/shared/types/service-record";
import type {
    ServiceRecordEditContractStage,
    ServiceRecordEditDocumentChunk,
    ServiceRecordEditDocumentScope,
    ServiceRecordEditSignatureMetadata,
    ServiceRecordEditConfirmResponse,
    ServiceRecordRevisionDispatchContext,
    ServiceRecordRevisionDocumentOperation,
    ServiceRecordRevisionDocumentStatus,
    ServiceRecordRevisionOperationJobPayload,
} from "@babyjamjam/shared/types/service-record";

type DraftRow = Prisma.service_record_edit_draftGetPayload<Record<string, never>>;
type RevisionRow = Prisma.service_record_revisionGetPayload<Record<string, never>>;
type RevisionChangeRow = {
    id: string;
    revisionNumber: number;
    confirmedAt: Date;
    formVersionAtConfirm: number;
    payload: Prisma.JsonValue;
    plannedSessions: Prisma.JsonValue;
    beforeSnapshot: Prisma.JsonValue | null;
};
type RevisionClient = Prisma.TransactionClient;
type DraftClient = Pick<PrismaService, "service_record_edit_draft">;
type ConfirmCaseTarget = {
    branchId: string;
    source: ServiceRecordEditSource;
    plan: ServiceRecordEditConfirmCasePlan;
    contentOnly: boolean;
};

function assertSiblingCasePlan(
    branchId: string,
    edited: ServiceRecordEditSource,
    stored: ServiceRecordEditSource,
    participant: NonNullable<ServiceRecordEditConfirmPlan["household"]>["participants"][number],
    plan: ServiceRecordEditConfirmCasePlan,
): void {
    const storedDayIds = new Set(stored.sessions.map(({ sourceRowId }) => sourceRowId));
    const activeKey = `service-record-revision:${stored.caseId}`;
    const { dispatchContext, documentJob, revision } = plan;
    if (stored.caseId === edited.caseId || plan.caseId !== participant.caseId
        || plan.requiredSessionCount !== stored.requiredSessionCount || plan.formVersion !== stored.formVersion
        || plan.sessions.length !== stored.sessions.length
        || !plan.sessions.every(({ sourceRowId }) => storedDayIds.delete(sourceRowId))
        || plan.newSessions.length !== 0
        || !revision || revision.serviceRecordCaseId !== stored.caseId || revision.branchId !== branchId
        || !Array.isArray(plan.plannedSessions) || plan.plannedSessions.length !== stored.requiredSessionCount
        || !documentJob || documentJob.activeKey !== activeKey || !documentJob.requestKey.startsWith(`${activeKey}:`)
        || (dispatchContext && (dispatchContext.serviceRecordCaseId !== stored.caseId
            || dispatchContext.clientId !== edited.client.id || dispatchContext.branchId !== branchId))
        || plan.contractOperation?.status !== "not_required" || plan.receiptOperation?.status !== "not_required"
        || participant.materializedPlannedSessions !== undefined) {
        throw new ServiceRecordEditConflictError("Confirmation plan does not match the locked source");
    }
}

const ADMIN_CONFIRM_MAX_WAIT_MS = 5_000;
const ADMIN_CONFIRM_TIMEOUT_MS = 20_000;
// The provider documents already exist when this runs, so a timeout is not
// retried: the job goes to manual review. It can wait on the client lock held
// by the finalization claim and re-reads the full immutable input.
const DOCUMENTS_CREATED_MAX_WAIT_MS = 5_000;
const DOCUMENTS_CREATED_TIMEOUT_MS = 20_000;

function isUniqueConstraintError(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError
        ? error.code === "P2002"
        : typeof error === "object"
            && error !== null
            && "code" in error
            && (error as { code?: unknown }).code === "P2002";
}

function toPrismaJson(value: ServiceRecordEditJsonValue): Prisma.InputJsonValue {
    // The editor contract stores JSON objects/arrays. The cast keeps the port
    // Prisma-free while allowing the adapter to pass its recursive value type
    // to Prisma's generated input type.
    return value as unknown as Prisma.InputJsonValue;
}

function toDomainJson(value: Prisma.JsonValue): ServiceRecordEditJsonValue {
    if (value === null) return null;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
    if (Array.isArray(value)) return value.map((item) => toDomainJson(item));
    return Object.fromEntries(
        Object.entries(value).map(([key, item]) => {
            if (item === undefined) throw new Error("Unexpected undefined JSON value");
            return [key, toDomainJson(item)];
        }),
    );
}

function signatureMetadata(
    sessions: Array<Omit<ServiceRecordEditSourceDay, "ambiguous">>,
): ServiceRecordEditSignatureMetadata {
    return {
        treatment: "preserve_existing",
        evidence: "observed",
        sessions: sessions
            .map((session) => ({
                sessionIndex: session.sessionIndex,
                hasSignature: Boolean(session.clientSignature),
                signedAt: session.clientSignedAt,
                submittedAt: session.submittedAt,
            }))
            .sort((left, right) => left.sessionIndex - right.sessionIndex),
    };
}

type DocumentScopeRecord = {
    id: string;
    formVersion: number;
    currentRevisionId: string | null;
    currentUsableRevisionId: string | null;
    currentUsableDocumentVersion: number | null;
};

type DocumentScopeClient = {
    id: number;
    eDocId: string | null;
};

type DocumentScopeRow = {
    id: number;
    documentId: string;
    branchId: string | null;
    documentKind: string | null;
    statusType: string;
    clientId: number | null;
    serviceRecordCaseId: string | null;
    employeeScheduleId: number | null;
    snapshotVersion: number | null;
    snapshotChunkIndex: number | null;
    stepName: string;
    updatedDate: Date;
    createdDate: Date;
    receiptLinkTokens?: Array<{
        id: string;
        eformsignDocId: number | null;
        clientId: number | null;
        branchId: string;
        active: boolean;
        revokedAt: Date | null;
    }>;
};

function contractStage(document: DocumentScopeRow): Exclude<ServiceRecordEditContractStage, null> {
    const status = normalizeEformsignStatusCode(document.statusType);
    if (EFORMSIGN_COMPLETED_STATUS_CODES.has(status)) {
        return "completed";
    }
    // 040/045 (revoke requested) are live, non-terminal documents: eformsign can still refuse
    // the request or the signer can carry on, so they are in progress, not rejected.
    if (isRevokeRequestedStatus(status)) {
        return "in_progress";
    }
    // Every code the domain reads as an ending that is not completion — rejected, revoked
    // (042/090) and deleted (047/049/099) alike.
    if (TERMINAL_STATUS_CODES.has(status)) {
        return "rejected";
    }
    // 041 (a refused revoke) is in this set: the document continues exactly like 060.
    if (EFORMSIGN_IN_PROGRESS_STATUS_CODES.has(status)) {
        return "in_progress";
    }
    return "unknown";
}

type RevisionScopeRow = {
    id: string;
    revisionNumber: number;
    formVersionAtConfirm: number;
};

function unverifiedDocumentScope(formVersion: number | null): ServiceRecordEditDocumentScope {
    return {
        evidence: "unverified",
        serviceRecordSnapshot: {
            documentIds: [],
            snapshotVersion: null,
            chunks: [],
        },
        currentRevision: {
            id: null,
            revisionNumber: null,
            formVersion: null,
        },
        form: { version: formVersion },
        contract: {
            currentDocumentId: null,
            stage: null,
        },
        receipt: {
            evidence: "unverified",
            eformsignDocId: null,
            tokenIds: [],
            sourceDocumentId: null,
        },
    };
}

async function loadDocumentScope(
    tx: Prisma.TransactionClient,
    branchId: string,
    record: DocumentScopeRecord,
    client: DocumentScopeClient,
    legacyScheduleIds: number[],
): Promise<ServiceRecordEditDocumentScope> {
    const fallback = unverifiedDocumentScope(record.formVersion);
    const documentDelegate = tx.eformsign_doc;
    const revisionDelegate = tx.service_record_revision;
    if (
        typeof documentDelegate?.findMany !== "function"
        || typeof revisionDelegate?.findMany !== "function"
    ) {
        return fallback;
    }

    let documents: DocumentScopeRow[];
    let revisions: RevisionScopeRow[];
    try {
        [documents, revisions] = await Promise.all([
            documentDelegate.findMany({
                where: {
                    branchId,
                    OR: [
                        { documentKind: "service_record_snapshot", serviceRecordCaseId: record.id },
                        ...(legacyScheduleIds.length > 0
                            ? [{ documentKind: "service_record_snapshot", serviceRecordCaseId: null, employeeScheduleId: { in: legacyScheduleIds } }]
                            : []),
                        { documentKind: "contract", clientId: client.id },
                    ],
                },
                select: {
                    id: true,
                    documentId: true,
                    branchId: true,
                    documentKind: true,
                    statusType: true,
                    clientId: true,
                    serviceRecordCaseId: true,
                    employeeScheduleId: true,
                    snapshotVersion: true,
                    snapshotChunkIndex: true,
                    stepName: true,
                    updatedDate: true,
                    createdDate: true,
                    receiptLinkTokens: {
                        where: { kind: RECEIPT_LINK_KIND.CONTRACT },
                        select: {
                            id: true,
                            eformsignDocId: true,
                            clientId: true,
                            branchId: true,
                            active: true,
                            revokedAt: true,
                        },
                    },
                },
                orderBy: [
                    { updatedDate: "desc" },
                    { createdDate: "desc" },
                    { documentId: "asc" },
                ],
            }) as Promise<DocumentScopeRow[]>,
            revisionDelegate.findMany({
                where: {
                    branchId,
                    serviceRecordCaseId: record.id,
                    ...(record.currentRevisionId || record.currentUsableRevisionId
                        ? { id: { in: [record.currentRevisionId, record.currentUsableRevisionId].filter((id): id is string => id !== null) } }
                        : { id: { in: [] } }),
                },
                select: {
                    id: true,
                    revisionNumber: true,
                    formVersionAtConfirm: true,
                },
            }) as Promise<RevisionScopeRow[]>,
        ]);
    } catch {
        return fallback;
    }

    const snapshots = documents.filter((document) => (
        document.documentKind === "service_record_snapshot"
        && (document.clientId === client.id || document.clientId === null)
        && (
            document.serviceRecordCaseId === record.id
            || (document.serviceRecordCaseId === null && document.employeeScheduleId !== null
                && legacyScheduleIds.includes(document.employeeScheduleId))
        )
    ));
    const snapshotChunks: ServiceRecordEditDocumentChunk[] = snapshots
        .map((document) => ({
            documentId: document.documentId,
            snapshotVersion: document.snapshotVersion,
            snapshotChunkIndex: document.snapshotChunkIndex,
        }))
        .sort((left, right) => (
            (left.snapshotVersion ?? 0) - (right.snapshotVersion ?? 0)
            || (left.snapshotChunkIndex ?? 0) - (right.snapshotChunkIndex ?? 0)
            || left.documentId.localeCompare(right.documentId)
        ));
    const snapshotVersions = snapshots
        .map((document) => document.snapshotVersion)
        .filter((version): version is number => Number.isInteger(version));
    const currentRevision = revisions.find((revision) => revision.id === record.currentRevisionId)
        ?? revisions.find((revision) => revision.id === record.currentUsableRevisionId);
    const contractDocs = documents.filter((document) => (
        document.documentKind === "contract" && document.clientId === client.id
    ));
    const exactContract = client.eDocId
        ? contractDocs.find((document) => document.documentId === client.eDocId)
        : undefined;
    const currentContract = exactContract ?? (client.eDocId == null && contractDocs.length === 1 ? contractDocs[0] : undefined);
    const contractIsUnverified = Boolean(
        (client.eDocId && !exactContract)
        || (!client.eDocId && contractDocs.length > 1),
    );
    const receiptTokens = contractDocs
        .flatMap((document) => document.receiptLinkTokens ?? [])
        .filter((token) => (
            token.branchId === branchId
            && token.clientId === client.id
            && token.eformsignDocId !== null
            && token.active
            && token.revokedAt === null
        ));
    const receiptDocument = receiptTokens.length > 0
        ? documents.find((document) => document.id === receiptTokens[0]!.eformsignDocId)
        : undefined;

    return {
        evidence: contractIsUnverified ? "unverified" : "observed",
        serviceRecordSnapshot: {
            documentIds: [...new Set(snapshots.map((document) => document.documentId))].sort(),
            snapshotVersion: snapshotVersions.length > 0 ? Math.max(...snapshotVersions) : record.currentUsableDocumentVersion,
            chunks: snapshotChunks,
        },
        currentRevision: {
            id: currentRevision?.id ?? record.currentRevisionId ?? record.currentUsableRevisionId,
            revisionNumber: currentRevision?.revisionNumber ?? null,
            formVersion: currentRevision?.formVersionAtConfirm ?? null,
        },
        form: { version: record.formVersion },
        contract: {
            currentDocumentId: currentContract?.documentId ?? null,
            stage: currentContract ? contractStage(currentContract) : null,
        },
        receipt: {
            evidence: receiptTokens.length === 0
                ? "observed"
                : receiptDocument?.clientId === client.id && receiptDocument.branchId === branchId
                    ? "observed"
                    : "unverified",
            eformsignDocId: receiptTokens[0]?.eformsignDocId ?? null,
            tokenIds: [...new Set(receiptTokens.map((token) => token.id))].sort(),
            sourceDocumentId: receiptDocument?.documentId ?? null,
        },
    };
}

/**
 * Load the exact contract document and branch/client-owned receipt tokens for
 * the confirm planner.  The public source projection intentionally omits
 * provider detail payloads; this private snapshot is passed only through the
 * repository's confirm callback and is never returned by editor GET/PATCH.
 * A missing pointer is authoritative only when the preceding scoped lookup
 * observed it.  Query failures therefore leave token evidence undefined so
 * the operation planner cannot misclassify an unknown source as not-required.
 *
 * Two documents are read, for two different jobs:
 *
 * - `document` feeds contract-revision planning, which WRITES to eformsign. It keeps
 *   following the `client.eDocId`-pinned contract exactly as before.
 * - `receiptDocument` feeds the receipt refresh. It is the client's CURRENT contract by the
 *   same rule the client summary and the automatic receipt path use
 *   (`selectCurrentContractDocument` over candidates ranked by the database), because a
 *   receipt must be rebuilt from the contract the screen shows. `client.eDocId` can lag a
 *   re-issued contract, so it must not decide which document a receipt is rebuilt from. The
 *   receipt tokens keep whatever document they are attached to (the stable link); only the
 *   source of the receipt facts follows the current contract. If the current contract cannot be
 *   resolved to a branch/client-owned contract row, `receiptDocument` is `null` and the receipt
 *   operation fails closed instead of falling back to the pointer's document.
 */
export async function loadRevisionFactsSource(
    tx: Prisma.TransactionClient,
    branchId: string,
    source: ServiceRecordEditSource,
    serviceRecordTemplateIds: ReadonlySet<string> = new Set(),
): Promise<ServiceRecordEditRevisionFactsSource> {
    const contractDocumentId = source.documentScope?.contract.currentDocumentId ?? null;
    const tokenDocumentId = source.documentScope?.receipt?.sourceDocumentId ?? null;
    // A receipt token can outlive a cleared client.eDocId pointer.  When the
    // contract pointer is absent, the branch/client-owned receipt document is
    // still the authoritative source for the contract facts (unchanged).  Prefer
    // the explicit contract pointer when both are present; never search by
    // phone or across branches.
    const factsDocumentId = contractDocumentId ?? tokenDocumentId;
    const observedEmptyTokens = source.documentScope?.receipt?.evidence === "observed"
        && (source.documentScope.receipt?.tokenIds.length ?? 0) === 0;
    if (contractDocumentId === null && tokenDocumentId === null) {
        return {
            document: null,
            ...(observedEmptyTokens ? { receiptTokens: [] } : {}),
        };
    }

    try {
        // Only when receipt tokens exist: rank the client's contract candidates with the
        // shared rule.  The scope query above orders differently (updatedDate first), so the
        // candidates are re-queried here in database order (createdDate desc, id desc) and the
        // result is never re-sorted in JS.  The candidate rows are already locked by
        // lockClientOwnedContractDocuments, so this check and the later write see one state.
        let currentContractDocumentId: string | null = null;
        if (tokenDocumentId !== null) {
            const candidates = await tx.eformsign_doc.findMany({
                where: {
                    clientId: source.client.id,
                    serviceRecordCaseId: null,
                    OR: [
                        { documentKind: "contract" },
                        { documentKind: null },
                    ],
                },
                orderBy: [
                    { createdDate: "desc" },
                    { id: "desc" },
                ],
                select: {
                    id: true,
                    documentId: true,
                    documentKind: true,
                    serviceRecordCaseId: true,
                    templateId: true,
                    voidedAt: true,
                },
            });
            const current = selectCurrentContractDocument(
                candidates,
                serviceRecordTemplateIds,
            );
            currentContractDocumentId = current && current.voidedAt == null ? current.documentId : null;
        }
        // Token observations come from the documents the scope already named plus the current
        // contract; with the pointer in sync that is the same single document as before.
        const documentIds = [...new Set(
            [contractDocumentId, tokenDocumentId, currentContractDocumentId]
                .filter((id): id is string => typeof id === "string" && id.length > 0),
        )];
        const documents = await tx.eformsign_doc.findMany({
            where: {
                branchId,
                documentKind: "contract",
                clientId: source.client.id,
                documentId: { in: documentIds },
            },
            select: {
                documentId: true,
                branchId: true,
                clientId: true,
                snapshotVersion: true,
                templateId: true,
                statusType: true,
                stepType: true,
                stepIndex: true,
                stepName: true,
                stepRecipientType: true,
                stepRecipientName: true,
                stepRecipientSms: true,
                detailPayload: true,
                receiptLinkTokens: {
                    where: { kind: RECEIPT_LINK_KIND.CONTRACT },
                    select: {
                        id: true,
                        eformsignDocId: true,
                        branchId: true,
                        clientId: true,
                        active: true,
                        revokedAt: true,
                    },
                },
            },
        });
        type FactsRow = (typeof documents)[number];
        const toFactsDocument = (row: FactsRow): ServiceRecordEditRevisionFactsDocument => ({
            documentId: row.documentId,
            branchId: row.branchId,
            clientId: row.clientId,
            documentVersion: row.snapshotVersion,
            templateId: row.templateId,
            statusType: row.statusType,
            stepType: row.stepType,
            stepIndex: row.stepIndex,
            stepName: row.stepName,
            stepRecipientType: row.stepRecipientType,
            stepRecipientName: row.stepRecipientName,
            stepRecipientSms: row.stepRecipientSms,
            detailPayload: row.detailPayload === null
                ? null
                : toDomainJson(row.detailPayload),
        });
        const toFactsTokens = (row: FactsRow): ServiceRecordEditRevisionFactsReceiptToken[] => row.receiptLinkTokens
            .flatMap((token) => token.eformsignDocId === null ? [] : [{
                id: token.id,
                eformsignDocId: token.eformsignDocId,
                branchId: token.branchId,
                clientId: token.clientId,
                active: token.active,
                revokedAt: token.revokedAt,
            }]);

        const contractRow = factsDocumentId === null
            ? null
            : documents.find((candidate) => candidate.documentId === factsDocumentId) ?? null;
        const document = contractRow === null ? null : toFactsDocument(contractRow);

        const receiptTokens = documents.flatMap(toFactsTokens);
        if (tokenDocumentId === null) {
            // No receipt token was observed: nothing to refresh, receipt facts mirror the
            // contract document (and yield no receipt input without tokens).
            return { document, receiptTokens };
        }

        // The receipt facts come from the client's current contract.  When that row is not a
        // branch/client-owned contract we can read (or there is no current contract at all),
        // fail closed: never fall back to the eDocId-pinned document for the receipt.
        const currentRow = currentContractDocumentId === null
            ? null
            : documents.find((candidate) => candidate.documentId === currentContractDocumentId) ?? null;
        if (currentRow === null) return { document, receiptTokens, receiptDocument: null };
        return {
            document,
            receiptTokens,
            receiptDocument: currentRow === contractRow ? document : toFactsDocument(currentRow),
        };
    } catch {
        return { document: null, receiptTokens: undefined };
    }
}

function dateOnly(value: Date | null | undefined): string | null {
    return value ? value.toISOString().slice(0, 10) : null;
}

function instant(value: Date | null | undefined): string | null {
    return value ? value.toISOString() : null;
}

function toDraft(row: DraftRow): ServiceRecordEditDraft {
    return {
        id: row.id,
        branchId: row.branchId,
        serviceRecordCaseId: row.serviceRecordCaseId,
        createdByUserId: row.createdByUserId,
        updatedByUserId: row.updatedByUserId,
        discardedByUserId: row.discardedByUserId,
        sourceCaseVersion: row.sourceCaseVersion,
        sourceFingerprint: row.sourceFingerprint,
        sourceSnapshot: row.sourceSnapshot as unknown as ServiceRecordEditJsonValue,
        changes: row.changes as unknown as ServiceRecordEditJsonValue,
        draftVersion: row.draftVersion,
        status: row.status as ServiceRecordEditDraft["status"],
        createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    discardedAt: row.discardedAt,
    confirmedByUserId: row.confirmedByUserId ?? null,
    confirmedAt: row.confirmedAt ?? null,
    confirmationIdempotencyKey: row.confirmationIdempotencyKey ?? null,
    confirmationFingerprint: row.confirmationFingerprint ?? null,
    confirmationResponse: row.confirmationResponse === null
        ? null
        : row.confirmationResponse as unknown as ServiceRecordEditJsonValue,
};
}

function toRevision(row: RevisionRow): ServiceRecordRevision {
    return {
        id: row.id,
        branchId: row.branchId,
        serviceRecordCaseId: row.serviceRecordCaseId,
        revisionNumber: row.revisionNumber,
        confirmedByUserId: row.confirmedByUserId,
        confirmedAt: row.confirmedAt,
        payload: row.payload as unknown as ServiceRecordEditJsonValue,
        plannedSessions: row.plannedSessions as unknown as ServiceRecordEditJsonValue,
        provenance: row.provenance as unknown as ServiceRecordEditJsonValue,
        formVersionAtConfirm: row.formVersionAtConfirm,
        snapshotReference: row.snapshotReference,
    };
}

function dateValue(value: string | null): Date | null {
    if (value === null) return null;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function canonicalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
                .sort(([left], [right]) => left.localeCompare(right))
                .map(([key, nested]) => [key, canonicalize(nested)]),
        );
    }
    return value;
}

function jsonFingerprint(value: unknown): string {
    return sha256CanonicalJson(value);
}

function sameSortedNumbers(left: number[], right: number[]): boolean {
    const a = [...new Set(left)].sort((x, y) => x - y);
    const b = [...new Set(right)].sort((x, y) => x - y);
    return a.length === b.length && a.every((value, index) => value === b[index]);
}

function confirmEmployeeIds(source: ServiceRecordEditSource): number[] {
    return [...new Set(source.assignments.flatMap((assignment) => [
        assignment.employeeId, assignment.primaryEmployeeId, assignment.secondaryEmployeeId,
    ]).filter((id): id is number => id !== null))].sort((left, right) => left - right);
}

function confirmScheduleIds(source: ServiceRecordEditSource): number[] {
    return source.assignments.map((assignment) => assignment.scheduleId).filter((id): id is number => id !== null);
}

function ownerJsonDraftId(scope: string): string {
    // A namespaced UUIDv8 keeps receipts separate from the editor's UUIDv4 draft IDs and caller keys.
    const hash = createHash("sha256").update(scope).digest();
    hash[6] = (hash[6]! & 0x0f) | 0x80;
    hash[8] = (hash[8]! & 0x3f) | 0x80;
    const hex = hash.subarray(0, 16).toString("hex");
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

type OptionalQueryTransaction = Prisma.TransactionClient & {
    $queryRaw?: <T = unknown>(query: Prisma.Sql) => Promise<T>;
    $executeRaw?: (query: Prisma.Sql) => Promise<number>;
};

type RevisionDocumentStateRow = {
    id: string;
    branchId: string;
    clientId: number;
    serviceRecordCaseId: string;
    revisionId: string;
    operation: string;
    generation: string;
    immutableInput: unknown;
    inputFingerprint: string;
    documentVersion: number | null;
    sourceDocumentId: string | null;
    targetDocumentId: string | null;
    templateId: string | null;
    templateVersion: string | null;
    workflowScope: unknown;
    mirrorGeneration: string | null;
    outputProof: unknown;
    step: string;
    status: string;
    attempts: number;
    nextAttemptAt: Date | string | null;
    lastErrorCode: string | null;
    version: number;
    createdAt: Date | string;
    updatedAt: Date | string;
};

function revisionDocumentOperation(value: string): ServiceRecordRevisionDocumentOperation {
    if (!(SERVICE_RECORD_REVISION_DOCUMENT_OPERATIONS as readonly string[]).includes(value)) {
        throw new ServiceRecordEditConflictError("Unknown revision document operation");
    }
    return value as ServiceRecordRevisionDocumentOperation;
}

function revisionDocumentStatus(value: string): ServiceRecordRevisionDocumentStatus {
    if (!(SERVICE_RECORD_REVISION_DOCUMENT_STATUSES as readonly string[]).includes(value)) {
        throw new ServiceRecordEditConflictError("Unknown revision document status");
    }
    return value as ServiceRecordRevisionDocumentStatus;
}

function jsonObjectOrConflict(value: unknown, field: string): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new ServiceRecordEditConflictError(`Revision document ${field} is invalid`);
    }
    return value as Record<string, unknown>;
}

function stateDate(value: Date | string | null): string | null {
    if (value === null) return null;
    const parsed = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(parsed.getTime())) {
        throw new ServiceRecordEditConflictError("Revision document timestamp is invalid");
    }
    return parsed.toISOString();
}

function toRevisionDocumentState(row: RevisionDocumentStateRow): ServiceRecordRevisionDocumentState {
    const immutableInput = jsonObjectOrConflict(row.immutableInput, "immutable input");
    const inputFingerprint = row.inputFingerprint.trim();
    stateFingerprint(inputFingerprint);
    if (jsonFingerprint(immutableInput) !== inputFingerprint.toLowerCase()) {
        throw new ServiceRecordEditConflictError("Revision document fingerprint does not match immutable input");
    }
    return {
        id: row.id,
        branchId: row.branchId,
        clientId: row.clientId,
        serviceRecordCaseId: row.serviceRecordCaseId,
        revisionId: row.revisionId,
        operation: revisionDocumentOperation(row.operation),
        generation: row.generation,
        immutableInput,
        inputFingerprint,
        documentVersion: row.documentVersion,
        sourceDocumentId: row.sourceDocumentId,
        targetDocumentId: row.targetDocumentId,
        templateId: row.templateId,
        templateVersion: row.templateVersion,
        workflowScope: row.workflowScope === null
            ? null
            : jsonObjectOrConflict(row.workflowScope, "workflow scope"),
        mirrorGeneration: row.mirrorGeneration,
        outputProof: row.outputProof === null
            ? null
            : jsonObjectOrConflict(row.outputProof, "output proof"),
        step: row.step,
        status: revisionDocumentStatus(row.status),
        attempts: row.attempts,
        nextAttemptAt: stateDate(row.nextAttemptAt),
        lastErrorCode: row.lastErrorCode,
        version: row.version,
        createdAt: stateDate(row.createdAt) ?? "",
        updatedAt: stateDate(row.updatedAt) ?? "",
    };
}

function stateFingerprint(value: string): void {
    if (!/^[0-9a-f]{64}$/i.test(value)) {
        throw new ServiceRecordEditConflictError("Revision document fingerprint is invalid");
    }
}

function assertStateInput(input: CreateServiceRecordRevisionDocumentStateInput): void {
    if (!UUID_PATTERN.test(input.branchId)
        || !UUID_PATTERN.test(input.serviceRecordCaseId)
        || !UUID_PATTERN.test(input.revisionId)
        || !Number.isInteger(input.clientId)
        || input.clientId < 1) {
        throw new ServiceRecordEditConflictError("Revision document ownership is invalid");
    }
    if (!input.generation || input.generation.length > 128) {
        throw new ServiceRecordEditConflictError("Revision document generation is invalid");
    }
    stateFingerprint(input.inputFingerprint);
    if (jsonFingerprint(input.immutableInput) !== input.inputFingerprint.toLowerCase()) {
        throw new ServiceRecordEditConflictError("Revision document fingerprint does not match immutable input");
    }
    revisionDocumentOperation(input.operation);
    revisionDocumentStatus(input.status ?? "pending");
    if (!input.immutableInput || typeof input.immutableInput !== "object" || Array.isArray(input.immutableInput)) {
        throw new ServiceRecordEditConflictError("Revision document immutable input is invalid");
    }
}

function assertUuid(value: string, field: string): void {
    if (!UUID_PATTERN.test(value)) {
        throw new ServiceRecordEditConflictError(`Revision document ${field} is invalid`);
    }
}

function assertClientId(value: number): void {
    if (!Number.isInteger(value) || value < 1) {
        throw new ServiceRecordEditConflictError("Revision document client is invalid");
    }
}

function jsonSql(value: ServiceRecordEditJsonValue | null | undefined): Prisma.Sql {
    if (value === undefined || value === null) return Prisma.sql`NULL`;
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
        throw new ServiceRecordEditConflictError("Revision document JSON input is invalid");
    }
    return Prisma.sql`${serialized}::jsonb`;
}

function nullableSql(value: string | null | undefined): Prisma.Sql {
    if (value === undefined || value === null) return Prisma.sql`NULL`;
    return Prisma.sql`${value}`;
}

function nullableDateSql(value: Date | null | undefined): Prisma.Sql {
    if (value === undefined || value === null) return Prisma.sql`NULL`;
    if (Number.isNaN(value.getTime())) {
        throw new ServiceRecordEditConflictError("Revision document retry timestamp is invalid");
    }
    return Prisma.sql`${value}`;
}

function canRetryRevisionDocumentState(row: Pick<RevisionDocumentStateRow, "status" | "step">): boolean {
    return (row.status === "failed" || row.status === "manual_review")
        && !["creating", "sent", "reconciling", "unknown"].includes(row.step);
}

type RevisionSnapshotRetryJobScope = {
    requestKey: string;
    activeKey: string;
};

type RevisionSnapshotRetryJobRow = {
    id: string;
    branchId: string;
    clientId: number | null;
    documentId: string | null;
    jobType: string;
    source: string;
    status: string;
    requestKey: string;
    activeKey: string | null;
    payload: unknown;
    payloadFingerprint: string | null;
    progressStep: string | null;
};

// Terminal re-queue guard: `dispatch_authorized` is blocked too. It is not send
// evidence, but a crash mid-click can leave it on a row that reached
// requires_attention through stale recovery, so re-queueing stays conservative.
const REVISION_SNAPSHOT_RETRY_BLOCKED_PROGRESS_STEPS = [
    "creating",
    "sent",
    DISPATCH_AUTHORIZED_PROGRESS_STEP,
    "reconciling",
    "unknown",
] as const;

function revisionSnapshotRetryJobScope(
    state: ServiceRecordRevisionDocumentState,
): RevisionSnapshotRetryJobScope | null {
    const workflowScope = state.workflowScope;
    if (!workflowScope || typeof workflowScope !== "object" || Array.isArray(workflowScope)) {
        return null;
    }
    const requestKey = workflowScope["requestKey"];
    const activeKey = workflowScope["activeKey"];
    if (typeof requestKey !== "string"
        || requestKey.trim().length === 0
        || requestKey.length > 255
        || typeof activeKey !== "string"
        || activeKey.trim().length === 0
        || activeKey.length > 255) {
        return null;
    }
    return { requestKey, activeKey };
}

function revisionSnapshotRetryJobPayload(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const payload = value as Record<string, unknown>;
    return payload["kind"] === "service_record_revision" ? payload : null;
}

function assertRevisionSnapshotRetryJob(
    state: ServiceRecordRevisionDocumentState,
    scope: RevisionSnapshotRetryJobScope,
    job: RevisionSnapshotRetryJobRow,
): void {
    if (job.branchId !== state.branchId
        || job.clientId !== state.clientId
        || job.requestKey !== scope.requestKey
        || job.jobType !== "create_document"
        || job.source !== "staff"
        || job.documentId !== null
        || (job.activeKey !== null && job.activeKey !== scope.activeKey)
        || (job.status !== "failed" && job.status !== "requires_attention")
        || (job.progressStep !== null
            && REVISION_SNAPSHOT_RETRY_BLOCKED_PROGRESS_STEPS.includes(
                job.progressStep as (typeof REVISION_SNAPSHOT_RETRY_BLOCKED_PROGRESS_STEPS)[number],
            ))) {
        throw new ServiceRecordEditConflictError("Revision snapshot job is not safely retryable");
    }

    if (job.progressStep !== null && typeof job.progressStep !== "string") {
        throw new ServiceRecordEditConflictError("Revision snapshot job progress is invalid");
    }
    const payload = revisionSnapshotRetryJobPayload(job.payload);
    if (!payload) {
        throw new ServiceRecordEditConflictError("Revision snapshot job payload is invalid");
    }
    let jobPayloadFingerprint: string;
    try {
        jobPayloadFingerprint = jsonFingerprint(job.payload);
    } catch {
        throw new ServiceRecordEditConflictError("Revision snapshot job payload is invalid");
    }
    if (typeof job.payloadFingerprint !== "string"
        || job.payloadFingerprint.toLowerCase() !== jobPayloadFingerprint) {
        throw new ServiceRecordEditConflictError("Revision snapshot job fingerprint does not match payload");
    }

    if (payload["revisionId"] !== state.revisionId
        || payload["generation"] !== state.generation
        || payload["documentStateId"] !== state.id
        || payload["documentVersion"] !== state.documentVersion
        || typeof payload["payloadFingerprint"] !== "string"
        || (payload["payloadFingerprint"] as string).toLowerCase() !== state.inputFingerprint.toLowerCase()) {
        throw new ServiceRecordEditConflictError("Revision snapshot job payload does not match state");
    }

    const immutablePayload = payload["immutablePayload"];
    if (!immutablePayload || typeof immutablePayload !== "object" || Array.isArray(immutablePayload)) {
        throw new ServiceRecordEditConflictError("Revision snapshot job immutable payload is invalid");
    }
    let immutableFingerprint: string;
    try {
        immutableFingerprint = jsonFingerprint(immutablePayload);
    } catch {
        throw new ServiceRecordEditConflictError("Revision snapshot job immutable payload is invalid");
    }
    if (immutableFingerprint !== state.inputFingerprint.toLowerCase()) {
        throw new ServiceRecordEditConflictError("Revision snapshot job immutable payload does not match state");
    }
}

async function rawStateQuery<T>(
    client: Prisma.TransactionClient | PrismaService,
    query: Prisma.Sql,
): Promise<T> {
    const queryClient = client as unknown as {
        $queryRaw?: <R = unknown>(statement: Prisma.Sql) => Promise<R>;
    };
    if (typeof queryClient.$queryRaw !== "function") {
        throw new ServiceRecordEditConflictError("Revision document state storage is unavailable");
    }
    return queryClient.$queryRaw<T>(query);
}

/**
 * Raw write whose rows nobody reads. It must go through `$executeRaw` rather than `$queryRaw`:
 * the entity-change extension decides "did this write change anything" from the affected count,
 * and a `$queryRaw` without `RETURNING` always yields `[]`, which it treats as a no-op and so
 * never emits the realtime hint.
 */
async function rawStateExecute(
    client: Prisma.TransactionClient | PrismaService,
    query: Prisma.Sql,
): Promise<number> {
    const executeClient = client as unknown as {
        $executeRaw?: (statement: Prisma.Sql) => Promise<number>;
    };
    if (typeof executeClient.$executeRaw !== "function") {
        throw new ServiceRecordEditConflictError("Revision document state storage is unavailable");
    }
    return executeClient.$executeRaw(query);
}

const revisionDocumentStateColumns = Prisma.sql`
    id,
    branch_id AS "branchId",
    client_id AS "clientId",
    service_record_case_id AS "serviceRecordCaseId",
    revision_id AS "revisionId",
    operation,
    generation,
    immutable_input AS "immutableInput",
    input_fingerprint AS "inputFingerprint",
    document_version AS "documentVersion",
    source_document_id AS "sourceDocumentId",
    target_document_id AS "targetDocumentId",
    template_id AS "templateId",
    template_version AS "templateVersion",
    workflow_scope AS "workflowScope",
    mirror_generation AS "mirrorGeneration",
    output_proof AS "outputProof",
    step,
    status,
    attempts,
    next_attempt_at AS "nextAttemptAt",
    last_error_code AS "lastErrorCode",
    version,
    created_at AS "createdAt",
    updated_at AS "updatedAt"
`;

// `selectRevisionDocumentState` joins the state row to its owning case and
// revision.  Both joined tables expose an `id`, `version`, and timestamps;
// qualify every selected state column so PostgreSQL cannot resolve a field to
// the wrong owner.  Inserts/updates use the unqualified fragment above in
// their RETURNING clauses because those statements have one target table.
const revisionDocumentStateSelectColumns = Prisma.sql`
    state.id,
    state.branch_id AS "branchId",
    state.client_id AS "clientId",
    state.service_record_case_id AS "serviceRecordCaseId",
    state.revision_id AS "revisionId",
    state.operation,
    state.generation,
    state.immutable_input AS "immutableInput",
    state.input_fingerprint AS "inputFingerprint",
    state.document_version AS "documentVersion",
    state.source_document_id AS "sourceDocumentId",
    state.target_document_id AS "targetDocumentId",
    state.template_id AS "templateId",
    state.template_version AS "templateVersion",
    state.workflow_scope AS "workflowScope",
    state.mirror_generation AS "mirrorGeneration",
    state.output_proof AS "outputProof",
    state.step,
    state.status,
    state.attempts,
    state.next_attempt_at AS "nextAttemptAt",
    state.last_error_code AS "lastErrorCode",
    state.version,
    state.created_at AS "createdAt",
    state.updated_at AS "updatedAt"
`;

async function selectRevisionDocumentState(
    client: Prisma.TransactionClient | PrismaService,
    scope: {
        branchId: string;
        clientId: number;
        serviceRecordCaseId?: string;
        revisionId?: string;
        stateId?: string;
        generation?: string;
        forUpdate?: boolean;
    },
): Promise<RevisionDocumentStateRow[]> {
    const lock = scope.forUpdate ? Prisma.sql` FOR UPDATE` : Prisma.empty;
    return rawStateQuery<RevisionDocumentStateRow[]>(client, Prisma.sql`
        SELECT ${revisionDocumentStateSelectColumns}
        FROM "service_record_revision_document_state" AS state
        INNER JOIN "service_record_case" AS owner_case
            ON owner_case.branch_id = state.branch_id
           AND owner_case.id = state.service_record_case_id
           AND owner_case.client_id = state.client_id
        INNER JOIN "service_record_revision" AS owner_revision
            ON owner_revision.branch_id = state.branch_id
           AND owner_revision.service_record_case_id = state.service_record_case_id
           AND owner_revision.id = state.revision_id
        WHERE state.branch_id = ${scope.branchId}::uuid
          AND state.client_id = ${scope.clientId}
          ${scope.serviceRecordCaseId === undefined ? Prisma.empty : Prisma.sql`AND state.service_record_case_id = ${scope.serviceRecordCaseId}::uuid`}
          ${scope.revisionId === undefined ? Prisma.empty : Prisma.sql`AND state.revision_id = ${scope.revisionId}::uuid`}
          ${scope.stateId === undefined ? Prisma.empty : Prisma.sql`AND state.id = ${scope.stateId}::uuid`}
          ${scope.generation === undefined ? Prisma.empty : Prisma.sql`AND state.generation = ${scope.generation}`}
        ORDER BY state.created_at ASC, state.id ASC${lock}
    `);
}

/**
 * Resolve the owner from the branch-scoped case/revision joins instead of
 * accepting a caller-provided client id. The retry endpoint uses this read
 * before its client-scoped CAS, so an identifier from another branch or
 * revision simply produces no row.
 */
async function selectRevisionDocumentStateForBranch(
    client: Prisma.TransactionClient | PrismaService,
    scope: {
        branchId: string;
        revisionId: string;
        stateId: string;
    },
): Promise<RevisionDocumentStateRow[]> {
    return rawStateQuery<RevisionDocumentStateRow[]>(client, Prisma.sql`
        SELECT ${revisionDocumentStateSelectColumns}
        FROM "service_record_revision_document_state" AS state
        INNER JOIN "service_record_case" AS owner_case
            ON owner_case.branch_id = state.branch_id
           AND owner_case.id = state.service_record_case_id
           AND owner_case.client_id = state.client_id
        INNER JOIN "service_record_revision" AS owner_revision
            ON owner_revision.branch_id = state.branch_id
           AND owner_revision.service_record_case_id = state.service_record_case_id
           AND owner_revision.id = state.revision_id
        WHERE state.branch_id = ${scope.branchId}::uuid
          AND state.revision_id = ${scope.revisionId}::uuid
          AND state.id = ${scope.stateId}::uuid
        LIMIT 1
    `);
}

type RevisionGenerationCaseRow = {
    id: string;
    status: string;
    formVersion: number;
    currentRevisionId: string | null;
    currentUsableRevisionId: string | null;
    currentUsableDocumentVersion: number | null;
};

type RevisionSnapshotChunkJoinRow = {
    id: string;
    revisionId: string | null;
    snapshotVersion: number;
    chunkIndex: number;
    chunkCount: number;
    status: string;
    documentId: string | null;
    storedDocumentId: string | null;
    documentRevisionId: string | null;
    documentBranchId: string | null;
    documentClientId: number | null;
    documentCaseId: string | null;
    documentKind: string | null;
    documentStatusType: string;
    documentSnapshotVersion: number | null;
    documentSnapshotChunkIndex: number | null;
};

function assertRevisionVersionInput(
    input: AllocateServiceRecordRevisionDocumentVersionInput,
): void {
    assertUuid(input.branchId, "branch");
    assertClientId(input.clientId);
    assertUuid(input.serviceRecordCaseId, "case");
    assertUuid(input.revisionId, "revision");
    assertUuid(input.documentStateId, "state");
    if (!input.generation || input.generation.length > 128) {
        throw new ServiceRecordEditConflictError("Revision document generation is invalid");
    }
    if (input.expectedDocumentVersion !== null
        && (!Number.isInteger(input.expectedDocumentVersion) || input.expectedDocumentVersion < 1)) {
        throw new ServiceRecordEditConflictError("Revision document version expectation is invalid");
    }
}

function assertRevisionPromotionInput(input: PromoteServiceRecordRevisionSnapshotInput): void {
    assertUuid(input.branchId, "branch");
    assertClientId(input.clientId);
    assertUuid(input.serviceRecordCaseId, "case");
    assertUuid(input.revisionId, "revision");
    assertUuid(input.documentStateId, "state");
    if (!input.generation || input.generation.length > 128) {
        throw new ServiceRecordEditConflictError("Revision document generation is invalid");
    }
    if (!Number.isInteger(input.revisionNumber) || input.revisionNumber < 1
        || !Number.isInteger(input.documentVersion) || input.documentVersion < 1
        || !Number.isInteger(input.chunkCount) || input.chunkCount < 1
        || !Array.isArray(input.documentIds)
        || input.documentIds.length !== input.chunkCount
        || input.documentIds.some((id) => typeof id !== "string" || id.trim().length === 0)
        || new Set(input.documentIds).size !== input.documentIds.length) {
        throw new ServiceRecordEditConflictError("Revision snapshot promotion input is invalid");
    }
}

/**
 * Acquire the same owner lock order used by confirmation before allocating or
 * promoting a revision snapshot. Discovery is read-only; all writes and
 * authoritative rereads happen after the client/employee/case locks.
 */
async function lockRevisionDocumentTargets(
    tx: Prisma.TransactionClient,
    input: {
        branchId: string;
        clientId: number;
        serviceRecordCaseId: string;
        documentStateId: string;
        generation: string;
    },
    initial = false,
): Promise<void> {
    const transaction = tx as OptionalQueryTransaction;
    if (typeof transaction.$queryRaw !== "function") return;

    const discovered = await transaction.$queryRaw<Array<{
        employeeId: number | null;
        scheduleId: number | null;
    }>>(Prisma.sql`
        SELECT employee_id AS "employeeId", schedule_id AS "scheduleId"
        FROM "service_record_assignment"
        WHERE branch_id = ${input.branchId}::uuid
          AND service_record_case_id = ${input.serviceRecordCaseId}::uuid
        UNION
        SELECT employee_id AS "employeeId", schedule_id AS "scheduleId"
        FROM "service_record_day"
        WHERE branch_id = ${input.branchId}::uuid
          AND service_record_case_id = ${input.serviceRecordCaseId}::uuid
    `);
    await lockRowsByBranchAndIds(tx, "client", "client", input.branchId, [input.clientId], false);
    const employeeIds = [...new Set(
        discovered
            .map((row) => row.employeeId)
            .filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0),
    )].sort((left, right) => left - right);
    await lockRowsByBranchAndIds(tx, "employee", "employee", input.branchId, employeeIds, false);
    await lockRowsByBranchAndIds(tx, "service_record_case", "service_record_case", input.branchId, [input.serviceRecordCaseId], true);
    if (initial) {
        await lockRowsByBranchAndIds(tx, "service_record_revision_document_state", "service_record_revision_document_state", input.branchId, [input.documentStateId], true);
    }
    const scheduleIds = [...new Set(
        discovered
            .map((row) => row.scheduleId)
            .filter((id): id is number => typeof id === "number" && Number.isInteger(id) && id > 0),
    )].sort((left, right) => left - right);
    await lockRowsByBranchAndIds(tx, "employee_schedule", "employee_schedule", input.branchId, scheduleIds, false);
    await lockCaseChildren(tx, input.branchId, input.serviceRecordCaseId, "service_record_assignment", "service_record_assignment", "service_record_case_id");
    await lockCaseChildren(tx, input.branchId, input.serviceRecordCaseId, "service_record_day", "service_record_day", "service_record_case_id");
    await lockCaseChildren(tx, input.branchId, input.serviceRecordCaseId, "eformsign_doc", "eformsign_doc", "service_record_case_id");
    await lockCaseChildren(tx, input.branchId, input.serviceRecordCaseId, "service_record_snapshot_chunk", "service_record_snapshot_chunk", "service_record_case_id");
    await lockCaseChildren(tx, input.branchId, input.serviceRecordCaseId, "service_record_revision", "service_record_revision", "service_record_case_id");
    if (!initial) {
        await lockRowsByBranchAndIds(tx, "service_record_revision_document_state", "service_record_revision_document_state", input.branchId, [input.documentStateId], true);
    }
    await transaction.$queryRaw(Prisma.sql`
        SELECT job.id
        FROM "eformsign_document_job" AS job
        WHERE job.branch_id = ${input.branchId}::uuid
          AND job.client_id = ${input.clientId}
          AND (
              job.payload->>'documentStateId' = ${input.documentStateId}
              OR job.payload->>'generation' = ${input.generation}
          )
        FOR UPDATE
    `);
}

async function selectRevisionGenerationCase(
    tx: Prisma.TransactionClient,
    input: { branchId: string; clientId: number; serviceRecordCaseId: string },
): Promise<RevisionGenerationCaseRow | null> {
    const rows = await rawStateQuery<RevisionGenerationCaseRow[]>(tx, Prisma.sql`
        SELECT
            id,
            status,
            form_version AS "formVersion",
            current_revision_id AS "currentRevisionId",
            current_usable_revision_id AS "currentUsableRevisionId",
            current_usable_document_version AS "currentUsableDocumentVersion"
        FROM "service_record_case"
        WHERE branch_id = ${input.branchId}::uuid
          AND client_id = ${input.clientId}
          AND id = ${input.serviceRecordCaseId}::uuid
        FOR UPDATE
    `);
    return rows[0] ?? null;
}

async function selectRevisionSnapshotChunks(
    tx: Prisma.TransactionClient,
    input: {
        branchId: string;
        clientId: number;
        serviceRecordCaseId: string;
        revisionId: string;
        documentVersion: number;
    },
): Promise<RevisionSnapshotChunkJoinRow[]> {
    return rawStateQuery<RevisionSnapshotChunkJoinRow[]>(tx, Prisma.sql`
        SELECT
            chunk.id,
            chunk.revision_id AS "revisionId",
            chunk.snapshot_version AS "snapshotVersion",
            chunk.chunk_index AS "chunkIndex",
            chunk.chunk_count AS "chunkCount",
            chunk.status,
            chunk.document_id AS "documentId",
            doc.document_id AS "storedDocumentId",
            doc.revision_id AS "documentRevisionId",
            doc.branch_id AS "documentBranchId",
            doc.client_id AS "documentClientId",
            doc.service_record_case_id AS "documentCaseId",
            doc.document_kind AS "documentKind",
            doc.status_type AS "documentStatusType",
            doc.snapshot_version AS "documentSnapshotVersion",
            doc.snapshot_chunk_index AS "documentSnapshotChunkIndex"
        FROM "service_record_snapshot_chunk" AS chunk
        INNER JOIN "eformsign_doc" AS doc
            ON doc.document_id = chunk.document_id
        WHERE chunk.branch_id = ${input.branchId}::uuid
          AND chunk.service_record_case_id = ${input.serviceRecordCaseId}::uuid
          AND chunk.revision_id = ${input.revisionId}::uuid
          AND chunk.snapshot_version = ${input.documentVersion}
          AND chunk.document_id IS NOT NULL
        ORDER BY chunk.chunk_index ASC
        FOR UPDATE OF chunk, doc
    `);
}

async function persistRevisionJobDocumentVersion(
    tx: Prisma.TransactionClient,
    input: {
        branchId: string;
        clientId: number;
        documentStateId: string;
        generation: string;
    },
    documentVersion: number,
): Promise<void> {
    const jobs = await rawStateQuery<Array<{
        id: string;
        payload: unknown;
    }>>(tx, Prisma.sql`
        SELECT id, payload
        FROM "eformsign_document_job"
        WHERE branch_id = ${input.branchId}::uuid
          AND client_id = ${input.clientId}
          AND (
              payload->>'documentStateId' = ${input.documentStateId}
              OR payload->>'generation' = ${input.generation}
          )
        FOR UPDATE
    `);
    for (const job of jobs) {
        if (job.payload === null) continue;
        if (!job.payload || typeof job.payload !== "object" || Array.isArray(job.payload)) {
            throw new ServiceRecordEditConflictError("Revision document job payload is invalid");
        }
        const payload = job.payload as Record<string, unknown>;
        const existing = payload["documentVersion"];
        if (existing !== undefined && existing !== null) {
            if (typeof existing !== "number" || !Number.isInteger(existing) || existing !== documentVersion) {
                throw new ServiceRecordEditConflictError("Revision document job version does not match state");
            }
            continue;
        }
        const nextPayload = { ...payload, documentVersion };
        const nextFingerprint = jsonFingerprint(nextPayload);
        await rawStateExecute(tx, Prisma.sql`
            UPDATE "eformsign_document_job"
            SET payload = ${jsonSql(nextPayload as unknown as ServiceRecordEditJsonValue)},
                payload_fingerprint = ${nextFingerprint},
                updated_at = now()
            WHERE id = ${job.id}::uuid
              AND branch_id = ${input.branchId}::uuid
              AND client_id = ${input.clientId}
        `);
    }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

async function lockRowsByBranchAndIds(
    tx: Prisma.TransactionClient,
    table: string,
    delegateName: string,
    branchId: string,
    ids: Array<string | number>,
    uuidIds: boolean,
): Promise<void> {
    if (ids.length === 0) return;
    const transaction = tx as OptionalQueryTransaction;
    if (typeof transaction.$queryRaw === "function") {
        const values = Prisma.join(ids.map((id) => uuidIds
            ? Prisma.sql`${String(id)}::uuid`
            : Prisma.sql`${id}`));
        await transaction.$queryRaw(Prisma.sql`
            SELECT id
            FROM ${Prisma.raw(table)}
            WHERE branch_id = ${branchId}::uuid
              AND id IN (${values})
            ORDER BY id ASC
            FOR UPDATE
        `);
        return;
    }
    const delegate = (tx as unknown as Record<string, { findMany?: (args: unknown) => Promise<unknown> }>)[delegateName];
    if (typeof delegate?.findMany === "function") {
        await delegate.findMany({
            where: { branchId, id: { in: ids } },
            select: { id: true },
        });
    }
}

async function lockCaseChildren(
    tx: Prisma.TransactionClient,
    branchId: string,
    caseId: string,
    table: string,
    delegateName: string,
    caseColumn: string,
): Promise<void> {
    const transaction = tx as OptionalQueryTransaction;
    if (typeof transaction.$queryRaw === "function") {
        await transaction.$queryRaw(Prisma.sql`
            SELECT id
            FROM ${Prisma.raw(table)}
            WHERE branch_id = ${branchId}::uuid
              AND ${Prisma.raw(caseColumn)} = ${caseId}::uuid
            ORDER BY id ASC
            FOR UPDATE
        `);
        return;
    }
    const delegate = (tx as unknown as Record<string, { findMany?: (args: unknown) => Promise<unknown> }>)[delegateName];
    if (typeof delegate?.findMany === "function") {
        await delegate.findMany({
            where: { branchId, [caseColumn === "service_record_case_id" ? "serviceRecordCaseId" : caseColumn]: caseId },
            select: { id: true },
        });
    }
}

function isNonEmptyFutureContent(session: ServiceRecordEditConfirmNewSession): boolean {
    const hasAnswers = Array.isArray(session.answers)
        ? session.answers.length > 0
        : Boolean(session.answers && typeof session.answers === "object" && Object.keys(session.answers).length > 0);
    return hasAnswers
        || (typeof session.etcService === "string" && session.etcService.trim().length > 0)
        || (typeof session.notes === "string" && session.notes.trim().length > 0)
        || session.paymentConfirmed === true;
}

function assertFutureSessionPlan(
    plan: Pick<ServiceRecordEditConfirmPlan, "status" | "newSessions">,
    source: ServiceRecordEditSource,
): void {
    if (plan.newSessions.length === 0) return;
    if (plan.status !== "confirmed") {
        throw new ServiceRecordEditConflictError("Future sessions require a confirmed plan");
    }
    const required = source.requiredSessionCount;
    if (typeof required !== "number" || !Number.isInteger(required) || required < 1 || !source.client.branchId) {
        throw new ServiceRecordEditConflictError("Future session provenance is unavailable");
    }

    const existingIndexes = new Set(source.sessions.map((session) => session.sessionIndex));
    const seenIndexes = new Set<number>();
    for (const session of plan.newSessions) {
        const assignment = source.assignments.find((candidate) => candidate.id === session.assignmentId);
        const canonicalEmployeeName = assignment?.employeeName ?? assignment?.primaryEmployeeName;
        const date = dateValue(session.serviceDate);
        const originalDate = dateValue(session.originalDate);
        if (
            !UUID_PATTERN.test(session.sourceRowId)
            || !Number.isInteger(session.sessionIndex)
            || session.sessionIndex < 1
            || session.sessionIndex > required
            || existingIndexes.has(session.sessionIndex)
            || seenIndexes.has(session.sessionIndex)
            || !DATE_ONLY_PATTERN.test(session.serviceDate)
            || !date
            || !DATE_ONLY_PATTERN.test(session.originalDate)
            || !originalDate
            || !assignment
            || assignment.branchId !== source.client.branchId
            || assignment.serviceRecordCaseId !== source.caseId
            || assignment.id !== session.assignmentId
            || assignment.scheduleId !== session.scheduleId
            || assignment.employeeId !== session.employeeId
            || !Number.isInteger(session.scheduleId)
            || session.scheduleId < 1
            || !Number.isInteger(session.employeeId)
            || session.employeeId < 1
            || !canonicalEmployeeName
            || session.employeeNameSnapshot !== canonicalEmployeeName
            || typeof session.provenanceVersion !== "string"
            || session.provenanceVersion.length === 0
            || !Number.isInteger(session.formVersion)
            || session.formVersion < 1
            || session.locked !== false
            || session.momApproval !== null
            || session.clientSignature !== null
            || session.clientSignedAt !== null
            || session.submittedAt !== null
            || !isNonEmptyFutureContent(session)
        ) {
            throw new ServiceRecordEditConflictError("Future session provenance is unavailable");
        }
        seenIndexes.add(session.sessionIndex);
    }
}

function isRevisionDocumentJobPayload(value: unknown): boolean {
    let parsed = value;
    if (typeof value === "string") {
        try {
            parsed = JSON.parse(value) as unknown;
        } catch {
            return false;
        }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const kind = (parsed as Record<string, unknown>)["kind"];
    return kind === "service_record_revision"
        || kind === "service_record_revision_operations";
}

function isServiceRecordRevisionGenerationPayload(value: unknown, requestKey?: unknown): boolean {
    const normalizedRequestKey = typeof requestKey === "string" ? requestKey : null;
    const excludedRequestKey = normalizedRequestKey !== null && (
        normalizedRequestKey.startsWith("service-record-revision-operations:")
        || normalizedRequestKey.startsWith("create:")
        || normalizedRequestKey.startsWith("finalize:")
    );
    if (excludedRequestKey) return false;
    if (normalizedRequestKey !== null && (
        normalizedRequestKey.startsWith("service-record-revision:")
        || normalizedRequestKey.startsWith(INITIAL_FINALIZATION_REQUEST_PREFIX)
    )) {
        return true;
    }

    let parsed = value;
    if (typeof value === "string") {
        try {
            parsed = JSON.parse(value) as unknown;
        } catch {
            return false;
        }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    return (parsed as Record<string, unknown>)["kind"] === "service_record_revision";
}

type DocumentJobSupersessionScope = "all" | "revision_generation";

function documentJobSupersessionPredicate(
    scope: DocumentJobSupersessionScope,
): Prisma.Sql {
    if (scope === "revision_generation") {
        return Prisma.sql`
            (
                COALESCE(job.request_key, '') NOT LIKE 'service-record-revision-operations:%'
                AND COALESCE(job.request_key, '') NOT LIKE 'create:%'
                AND COALESCE(job.request_key, '') NOT LIKE 'finalize:%'
                AND (
                    job.payload->>'kind' = 'service_record_revision'
                    OR COALESCE(job.request_key, '') LIKE 'service-record-revision:%'
                    OR ${initialFinalizationSupersessionMarkerSql}
                )
            )
        `;
    }
    // An end date still waiting to reach the contract is not made stale by a new revision:
    // it reads the client's date when it runs, and a confirm that keeps the date would not
    // queue it again.
    return Prisma.sql`COALESCE(job.request_key, '') NOT LIKE ${`${CONTRACT_END_DATE_SYNC_REQUEST_PREFIX}%`}`;
}

/**
 * A historical eformsign job may have lost its client_id when the provider
 * finalization path was enqueued.  Such a row is owned only when its document
 * still proves the same branch/client pair and the client's canonical e_doc_id
 * points at that exact document.  Keeping the pointer check in this predicate
 * prevents a stale document owner (or a document from another branch) from
 * broadening confirmation's job fence.
 *
 * Queries using this fragment must alias eformsign_document_job as `job`.
 */
function eformsignDocumentJobOwnershipPredicate(
    branchId: string,
    clientId: number,
): Prisma.Sql {
    return Prisma.sql`
        (
            (
                job.branch_id = ${branchId}::uuid
                AND job.client_id = ${clientId}
            )
            OR (
                job.branch_id = ${branchId}::uuid
                AND job.client_id IS NULL
                AND job.document_id IS NOT NULL
                AND EXISTS (
                    SELECT 1
                    FROM "eformsign_doc" AS owner_doc
                    INNER JOIN "client" AS owner_client
                        ON owner_client.id = ${clientId}
                       AND owner_client.branch_id = ${branchId}::uuid
                       AND owner_client.e_doc_id = owner_doc.document_id
                    WHERE owner_doc.document_id = job.document_id
                      AND owner_doc.branch_id = ${branchId}::uuid
                      AND owner_doc.client_id = ${clientId}
                )
            )
        )
    `;
}

type BlockingRevisionDocumentStateRow = {
    id: string;
    revisionId: string;
    workflowScope: Prisma.JsonValue;
    operation: string;
    status: string;
    step: string;
    lastErrorCode: string | null;
};

type SiblingRevisionDocumentCheck = {
    unresolved: { row: BlockingRevisionDocumentStateRow; reason: string | null } | null;
    readyRevisionIds: string[];
};

function operationRevisionDispatchContext(
    state: ServiceRecordRevisionDocumentState,
): ServiceRecordRevisionDispatchContext | null {
    const immutableInput = state.immutableInput;
    if (!immutableInput || typeof immutableInput !== "object" || Array.isArray(immutableInput)) return null;
    const revision = immutableInput["revision"];
    if (!revision || typeof revision !== "object" || Array.isArray(revision)) return null;
    const immutable = immutableInput as Record<string, unknown>;
    const source = revision as Record<string, unknown>;
    const businessFingerprint = immutable["businessFingerprint"] ?? source["businessFingerprint"];
    const requiredSessionCount = source["requiredSessionCount"];
    const plannedSessions = source["plannedSessions"];
    const formVersion = source["formVersion"];
    const lifecycle = source["caseLifecycle"];
    if (typeof businessFingerprint !== "string" || !/^[0-9a-f]{64}$/i.test(businessFingerprint)) return null;
    if (requiredSessionCount !== null
        && (typeof requiredSessionCount !== "number" || !Number.isInteger(requiredSessionCount) || requiredSessionCount < 1)) {
        return null;
    }
    if (!Array.isArray(plannedSessions)) return null;
    const plannedSessionDates = plannedSessions
        .map((entry): { sessionIndex: number; serviceDate: string } | null => {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
            const row = entry as Record<string, unknown>;
            return typeof row["sessionIndex"] === "number"
                && Number.isInteger(row["sessionIndex"])
                && typeof row["serviceDate"] === "string"
                && /^\d{4}-\d{2}-\d{2}$/.test(row["serviceDate"])
                ? { sessionIndex: row["sessionIndex"], serviceDate: row["serviceDate"] }
                : null;
        });
    if (plannedSessionDates.some((entry) => entry === null)) return null;
    const normalizedDates = plannedSessionDates as Array<{ sessionIndex: number; serviceDate: string }>;
    normalizedDates.sort((left, right) => left.sessionIndex - right.sessionIndex);
    const expectedCount = requiredSessionCount === null ? 0 : requiredSessionCount;
    if (normalizedDates.length !== expectedCount
        || normalizedDates.some((entry, index) => entry.sessionIndex !== index + 1)) {
        return null;
    }
    const lifecycleRecord = lifecycle && typeof lifecycle === "object" && !Array.isArray(lifecycle)
        ? lifecycle as Record<string, unknown>
        : null;
    if (!lifecycleRecord
        || typeof lifecycleRecord["status"] !== "string"
        || typeof formVersion !== "number"
        || !Number.isInteger(formVersion)
        || formVersion < 1) {
        return null;
    }
    const documentSyncStatus: ServiceRecordRevisionDispatchContext["documentSyncStatus"] =
        source["completeness"] === "partial" ? "waiting_for_completion" : "capability_unverified";
    return {
        branchId: state.branchId,
        clientId: state.clientId,
        serviceRecordCaseId: state.serviceRecordCaseId,
        revisionId: state.revisionId,
        revisionNumber: null,
        businessFingerprint,
        plannedSessionCount: requiredSessionCount as number | null,
        plannedSessionDates: normalizedDates,
        documentSyncStatus,
        lifecycleStatus: lifecycleRecord["status"],
        formVersion,
    };
}

export async function assertNoBlockingRevisionDocumentStates(
    tx: Prisma.TransactionClient,
    input: { branchId: string; clientId: number; serviceRecordCaseId: string },
): Promise<void> {
    await checkRevisionDocumentStatesForConfirm(tx, input);
}

/**
 * A new confirmation may proceed only after the current revision's external
 * operation markers have reached a terminal outcome.  The partial record
 * state `waiting_for_completion` is deliberately excluded: it represents
 * retained editor history and has no executable provider job yet.  The case
 * row is already held by the common confirmation lock sequence, so this
 * scoped query is both the fresh read and the state-row lock before writes.
 *
 * Also excluded: a state born in `manual_review` because its provider facts
 * were unavailable at confirm time (see SERVICE_RECORD_BORN_STUCK_ERROR_CODES).
 * It has no provider job and no target document, so it cannot duplicate a
 * send; blocking on it would make the record uneditable forever.
 */
async function lockBlockingRevisionDocumentStates(
    tx: Prisma.TransactionClient,
    input: { branchId: string; clientId: number; serviceRecordCaseId: string },
    { lock = true }: { lock?: boolean } = {},
): Promise<BlockingRevisionDocumentStateRow[]> {
    const transaction = tx as OptionalQueryTransaction;
    if (typeof transaction.$queryRaw !== "function") return [];
    return transaction.$queryRaw<BlockingRevisionDocumentStateRow[]>(Prisma.sql`
        SELECT
            state.id,
            state.revision_id AS "revisionId",
            state.workflow_scope AS "workflowScope",
            state.operation,
            state.status,
            state.step,
            state.last_error_code AS "lastErrorCode"
        FROM "service_record_revision_document_state" AS state
        INNER JOIN "service_record_case" AS owner_case
            ON owner_case.branch_id = state.branch_id
           AND owner_case.client_id = state.client_id
           AND owner_case.id = state.service_record_case_id
           AND owner_case.current_revision_id = state.revision_id
        WHERE owner_case.branch_id = ${input.branchId}::uuid
          AND owner_case.client_id = ${input.clientId}
          AND owner_case.id = ${input.serviceRecordCaseId}::uuid
          AND (NOT ${initialFinalizationStateSql("state")} OR ${newestInitialFinalizationStateSql("state")})
          AND NOT (
                state.status = 'completed'
                OR (NOT ${initialFinalizationStateSql("state")} AND (
                    state.status = 'not_required'
                    OR (state.operation = 'record_snapshot' AND state.status = 'waiting_for_completion')
                    OR (
                        state.status = 'manual_review'
                        AND COALESCE(state.last_error_code IN (${Prisma.join([...SERVICE_RECORD_BORN_STUCK_ERROR_CODES])}), FALSE)
                        AND state.target_document_id IS NULL
                    )
                ))
          )
        ORDER BY state.created_at ASC, state.id ASC
        ${lock ? Prisma.sql`FOR UPDATE OF state` : Prisma.empty}
    `);
}

export async function clientDateChangeDocumentsBlockTrim(
    db: Prisma.TransactionClient,
    scope: { branchId: string; clientId: number },
    { id, currentRevisionId, currentUsableRevisionId, currentUsableDocumentVersion }: Pick<
        Prisma.service_record_caseGetPayload<object>,
        "id" | "currentRevisionId" | "currentUsableRevisionId" | "currentUsableDocumentVersion"
    >,
): Promise<boolean> {
    if (currentUsableRevisionId !== null || currentUsableDocumentVersion !== null) return true;
    if (currentRevisionId === null) return false;
    const states = await lockBlockingRevisionDocumentStates(db, { ...scope, serviceRecordCaseId: id }, { lock: false });
    return states.length > 0;
}

function unresolvedRevisionDocumentState(row: BlockingRevisionDocumentStateRow, reason: string | null) {
    const detail = reason ?? `${row.operation}:${row.step}`;
    return new ServiceRecordRevisionOperationUnresolvedError(
        `A revision document operation is unresolved (${row.operation}:${row.status}:${detail})`,
        row.operation, row.status, reason,
    );
}

async function resolveBlockingRevisionDocumentStates(
    tx: Prisma.TransactionClient,
    caseId: string,
    rows: BlockingRevisionDocumentStateRow[],
): Promise<boolean> {
    let terminalInitialReady = false;
    for (const blocking of rows) {
        let reason = blocking.lastErrorCode;
        if (blocking.operation === "record_snapshot"
            && isInitialFinalizationWorkflowScopeForRevision(blocking.workflowScope, blocking.revisionId)) {
            const readiness = await releaseTerminalInitialFinalizationKey(tx, caseId, blocking.revisionId);
            if (readiness.ready) {
                terminalInitialReady = true;
                continue;
            }
            reason = readiness.reason;
        }
        throw unresolvedRevisionDocumentState(blocking, reason);
    }
    return terminalInitialReady;
}

async function checkRevisionDocumentStatesForConfirm(
    tx: Prisma.TransactionClient,
    input: { branchId: string; clientId: number; serviceRecordCaseId: string },
): Promise<boolean> {
    const rows = await lockBlockingRevisionDocumentStates(tx, input);
    return resolveBlockingRevisionDocumentStates(tx, input.serviceRecordCaseId, rows);
}

async function inspectSiblingRevisionDocumentStates(
    tx: Prisma.TransactionClient,
    caseId: string,
    rows: BlockingRevisionDocumentStateRow[],
): Promise<SiblingRevisionDocumentCheck> {
    const readyRevisionIds: string[] = [];
    for (const row of rows) {
        let reason = row.lastErrorCode;
        if (row.operation === "record_snapshot"
            && isInitialFinalizationWorkflowScopeForRevision(row.workflowScope, row.revisionId)) {
            const readiness = await initialRegenerationReadiness(tx, caseId, row.revisionId);
            if (readiness.ready) {
                readyRevisionIds.push(row.revisionId);
                continue;
            }
            reason = readiness.reason;
        }
        return { unresolved: { row, reason }, readyRevisionIds };
    }
    return { unresolved: null, readyRevisionIds };
}

/**
 * Lock the client's contract documents before locking document jobs.  Case-linked
 * service-record snapshot documents are locked by lockCaseChildren; this closes the historical
 * contract-document gap without locking arbitrary branch documents.
 *
 * The set is the client's canonical `e_doc_id` document PLUS every branch/client contract
 * candidate (`service_record_case_id IS NULL`, kind contract or legacy NULL).  The receipt
 * refresh reads its facts from the client's CURRENT contract, which can be a newer document
 * than the (possibly lagging) `e_doc_id` pointer; that document must be locked for the same
 * reason the pointer's document always was.  Rows are locked in `id` order so overlapping
 * transactions cannot invert the order.
 *
 * Lock order across the paths that take both a client row and document rows: client row FIRST,
 * document rows after it, for every path that cooperates with this one -
 *  - confirmation (here): client -> ... -> these documents (`id` order) -> draft -> revisions;
 *  - receipt promotion (`SbReceiptLinkTokenRepository`): client -> case -> revision -> state ->
 *    the client's documents (`id` order) -> receipt tokens;
 *  - `SbEformsignDocRepository.linkClientIfActive`: client row(s) (`id` order) -> the document ->
 *    case rows; it used to take the document first, which deadlocked with this lock;
 *  - receipt-link issue (`createOrRefreshContractLink`): client row -> token insert (key-share on
 *    the document row it references).
 *  - permanent purge (`purgeContent`) and the phone based link in `ClientService`
 *    (`linkContractDocumentsByPhone`): each reads the document owners and the clients pointing at
 *    the documents WITHOUT a lock, locks those client rows in `id` order, then the document rows,
 *    then re-reads them and starts over if one was not locked;
 *  - `isCurrentContractDocument`: the same, for the document's owner only.
 * Every listed path therefore takes the client rows first and the document rows in `id` order.
 * Case/revision rows are not in one fixed place relative to the documents (promotion takes them
 * before the documents, `linkClientIfActive` after); what keeps them deadlock-free is that every
 * such path already holds the client row.
 */
export async function lockClientOwnedContractDocuments(
    tx: Prisma.TransactionClient,
    branchId: string,
    clientId: number,
): Promise<void> {
    const transaction = tx as OptionalQueryTransaction;
    if (typeof transaction.$queryRaw === "function") {
        await transaction.$queryRaw(Prisma.sql`
            SELECT owner_doc.id
            FROM "eformsign_doc" AS owner_doc
            WHERE owner_doc.branch_id = ${branchId}::uuid
              AND owner_doc.client_id = ${clientId}
              AND (
                    EXISTS (
                        SELECT 1
                        FROM "client" AS owner_client
                        WHERE owner_client.id = ${clientId}
                          AND owner_client.branch_id = ${branchId}::uuid
                          AND owner_client.e_doc_id = owner_doc.document_id
                    )
                    OR (
                        owner_doc.service_record_case_id IS NULL
                        AND (owner_doc.document_kind = 'contract' OR owner_doc.document_kind IS NULL)
                    )
              )
            ORDER BY owner_doc.id
            FOR UPDATE OF owner_doc
        `);
        return;
    }

    // The production transaction always exposes $queryRaw.  Keep the
    // delegate fallback narrow for repository unit doubles and non-raw test
    // clients; no client/document row is treated as owned when its pointer is
    // unavailable.
    const delegates = tx as unknown as {
        client?: { findFirst?: (args: unknown) => Promise<{ eDocId?: string | null } | null> };
        eformsign_doc?: { findMany?: (args: unknown) => Promise<unknown> };
    };
    if (typeof delegates.client?.findFirst !== "function"
        || typeof delegates.eformsign_doc?.findMany !== "function") {
        return;
    }
    const owner = await delegates.client.findFirst({
        where: { id: clientId, branchId },
        select: { eDocId: true },
    });
    if (!owner?.eDocId) return;
    await delegates.eformsign_doc.findMany({
        where: {
            branchId,
            clientId,
            documentId: owner.eDocId,
        },
        select: { id: true },
    });
}

async function findClientOwnedLegacyDocumentIds(
    tx: Prisma.TransactionClient,
    branchId: string,
    clientId: number,
): Promise<string[]> {
    const delegates = tx as unknown as {
        client?: { findFirst?: (args: unknown) => Promise<{ eDocId?: string | null } | null> };
        eformsign_doc?: { findMany?: (args: unknown) => Promise<Array<{ documentId?: string }>> };
    };
    if (typeof delegates.client?.findFirst !== "function"
        || typeof delegates.eformsign_doc?.findMany !== "function") {
        return [];
    }
    const owner = await delegates.client.findFirst({
        where: { id: clientId, branchId },
        select: { eDocId: true },
    });
    if (!owner?.eDocId) return [];
    const documents = await delegates.eformsign_doc.findMany({
        where: {
            branchId,
            clientId,
            documentId: owner.eDocId,
        },
        select: { documentId: true },
    });
    return documents
        .map((document) => document.documentId)
        .filter((documentId): documentId is string => typeof documentId === "string");
}

/**
 * Moves the case's active link tokens to the expiry for `endDate`. `raise_only` keeps a token whose
 * stored expiry is already later: it never shortens a link a caregiver may still be using.
 */
async function writeActiveTokenExpiry(
    tx: Prisma.TransactionClient,
    branchId: string,
    clientId: number,
    serviceRecordCaseId: string,
    endDate: string,
    mode: ServiceRecordEditConfirmPlan["tokenExpiryMode"],
): Promise<void> {
    if (await readClientRecordCompletionLatch(tx, { branchId, clientId })) return;
    const expiresAt = getServiceRecordTokenExpiresAt(dateValue(endDate)!);
    await tx.service_record_token.updateMany({
        where: {
            branchId,
            serviceRecordCaseId,
            active: true,
            revokedAt: null,
            ...(mode === "raise_only" ? { expiresAt: { lt: expiresAt } } : {}),
        },
        data: { expiresAt },
    });
    await setRecordBundleMemberExpiry(tx, {
        branchId, clientId, caseId: serviceRecordCaseId,
        ...(mode === "raise_only" ? { expiresAt: { lt: expiresAt } } : {}),
    }, expiresAt);
}

function jsonValueForConfirmation(response: ServiceRecordEditConfirmResponse): ServiceRecordEditJsonValue {
    return response as unknown as ServiceRecordEditJsonValue;
}

function parseConfirmationResponse(value: ServiceRecordEditJsonValue | null): ServiceRecordEditConfirmResponse | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (
        (record["status"] !== "confirmed" && record["status"] !== "no_changes")
        || typeof record["caseId"] !== "string"
        || typeof record["clientId"] !== "number"
        || typeof record["draftId"] !== "string"
        || typeof record["draftVersion"] !== "number"
        || typeof record["caseVersion"] !== "number"
        || (record["revisionId"] !== null && typeof record["revisionId"] !== "string")
        || (record["revisionNumber"] !== null && typeof record["revisionNumber"] !== "number")
        || typeof record["documentStatus"] !== "string"
        || typeof record["confirmedAt"] !== "string"
    ) return null;
    return record as unknown as ServiceRecordEditConfirmResponse;
}

/**
 * Prisma adapter for the editor's durable draft and revision records.
 *
 * Every lookup that can be reached with an externally supplied identifier is
 * pinned by both branch and case. A case ownership check happens before draft
 * creation and revision append, so a valid case id from another branch cannot
 * be used to probe or attach a row. Draft writes use a version predicate; the
 * database therefore accepts exactly one winner when two administrators save
 * at the same time.
 */
@Injectable()
export class ServiceRecordEditRepository implements IServiceRecordEditRepository {
    constructor(private readonly prisma: PrismaService) {}

    async createOrResumeDraft(input: CreateServiceRecordEditDraftInput): Promise<ServiceRecordEditDraft> {
        // Lock the parent case for the complete ownership-check/read/create
        // sequence. A concurrent branch reassignment therefore cannot make the
        // draft's branch snapshot disagree with the case that was checked.
        try {
            return await this.prisma.$transaction(async (tx) => {
                await this.lockAndCheckDraftStart(tx, input);

                const existing = await this.findActiveDraftWithClient(tx, input.branchId, input.serviceRecordCaseId);
                if (existing) return existing;

                const created = await tx.service_record_edit_draft.create({
                    data: {
                        branchId: input.branchId,
                        serviceRecordCaseId: input.serviceRecordCaseId,
                        createdByUserId: input.actorUserId,
                        updatedByUserId: input.actorUserId,
                        sourceCaseVersion: input.sourceCaseVersion,
                        sourceFingerprint: input.sourceFingerprint,
                        sourceSnapshot: toPrismaJson(input.sourceSnapshot),
                        changes: toPrismaJson(input.changes ?? {}),
                        draftVersion: 1,
                        status: "ACTIVE",
                    },
                });
                return toDraft(created);
            });
        } catch (error) {
            // A unique violation aborts the transaction, so the loser must
            // resume on the root client after rollback. (The parent-case lock
            // normally serializes this path; the index remains the final guard
            // for writers that do not use this adapter.)
            if (!isUniqueConstraintError(error)) throw error;
            const concurrent = await this.findActiveDraftForStart(input);
            if (!concurrent) throw error;
            return concurrent;
        }
    }

    async findActiveDraftForStart(input: CreateServiceRecordEditDraftInput): Promise<ServiceRecordEditDraft | null> {
        return this.prisma.$transaction(async (tx) => {
            await this.lockAndCheckDraftStart(tx, input);
            return this.findActiveDraftWithClient(tx, input.branchId, input.serviceRecordCaseId);
        });
    }

    async createDraftIfNoneActive(input: CreateServiceRecordEditDraftInput): Promise<ServiceRecordEditDraft | null> {
        // Same case lock and ownership check as createOrResumeDraft; the difference is that an
        // existing ACTIVE draft is never handed back, so the caller owns exactly what it created.
        try {
            return await this.prisma.$transaction(async (tx) => {
                await this.lockAndCheckDraftStart(tx, input);

                const existing = await this.findActiveDraftWithClient(tx, input.branchId, input.serviceRecordCaseId);
                if (existing) return null;

                const created = await tx.service_record_edit_draft.create({
                    data: {
                        branchId: input.branchId,
                        serviceRecordCaseId: input.serviceRecordCaseId,
                        createdByUserId: input.actorUserId,
                        updatedByUserId: input.actorUserId,
                        sourceCaseVersion: input.sourceCaseVersion,
                        sourceFingerprint: input.sourceFingerprint,
                        sourceSnapshot: toPrismaJson(input.sourceSnapshot),
                        changes: toPrismaJson(input.changes ?? {}),
                        draftVersion: 1,
                        status: "ACTIVE",
                    },
                });
                return toDraft(created);
            });
        } catch (error) {
            // Someone else created the active draft concurrently: it is theirs, not ours.
            if (isUniqueConstraintError(error)) return null;
            throw error;
        }
    }

    async findActiveDraft(branchId: string, serviceRecordCaseId: string): Promise<ServiceRecordEditDraft | null> {
        return this.findActiveDraftWithClient(this.prisma, branchId, serviceRecordCaseId);
    }

    private async findActiveDraftWithClient(
        client: DraftClient,
        branchId: string,
        serviceRecordCaseId: string,
    ): Promise<ServiceRecordEditDraft | null> {
        const row = await client.service_record_edit_draft.findFirst({
            where: {
                branchId,
                serviceRecordCaseId,
                status: "ACTIVE",
            },
            orderBy: { updatedAt: "desc" },
        });
        return row ? toDraft(row) : null;
    }

    async findDraft(
        branchId: string,
        serviceRecordCaseId: string,
        draftId: string,
    ): Promise<ServiceRecordEditDraft | null> {
        return this.findDraftWithClient(this.prisma, branchId, serviceRecordCaseId, draftId);
    }

    private async findDraftWithClient(
        client: DraftClient,
        branchId: string,
        serviceRecordCaseId: string,
        draftId: string,
    ): Promise<ServiceRecordEditDraft | null> {
        const row = await client.service_record_edit_draft.findFirst({
            where: {
                id: draftId,
                branchId,
                serviceRecordCaseId,
            },
        });
        return row ? toDraft(row) : null;
    }

    async findDraftById(branchId: string, draftId: string): Promise<ServiceRecordEditDraft | null> {
        const row = await this.prisma.service_record_edit_draft.findFirst({
            where: { id: draftId, branchId },
        });
        return row ? toDraft(row) : null;
    }

    async findConfirmedDraftByIdempotencyKey(
        branchId: string,
        confirmedByUserId: string,
        idempotencyKey: string,
    ): Promise<{ confirmationResponse: ServiceRecordEditJsonValue | null } | null> {
        const row = await this.prisma.service_record_edit_draft.findFirst({
            where: { branchId, confirmedByUserId, confirmationIdempotencyKey: idempotencyKey, status: "CONFIRMED" },
            select: { confirmationResponse: true },
        });
        if (!row) return null;
        return {
            confirmationResponse: row.confirmationResponse === null
                ? null
                : row.confirmationResponse as unknown as ServiceRecordEditJsonValue,
        };
    }

    private async findDraftByIdWithClient(
        client: DraftClient,
        branchId: string,
        draftId: string,
    ): Promise<ServiceRecordEditDraft | null> {
        const row = await client.service_record_edit_draft.findFirst({
            where: { id: draftId, branchId },
        });
        return row ? toDraft(row) : null;
    }

    async loadConfirmSnapshot(
        branchId: string,
        draftId: string,
        serviceRecordTemplateIds: readonly string[] = [],
    ): Promise<ServiceRecordEditConfirmSnapshot | null> {
        // The reads of confirmDraftWithClient (draft, source for the draft's case, revision facts),
        // in one repeatable-read snapshot and with none of its locks or writes.
        return this.prisma.$transaction(async (tx) => {
            const draft = await this.findDraftByIdWithClient(tx, branchId, draftId);
            if (!draft) return null;
            const source = await this.loadSourceWithClient(tx, branchId, { caseId: draft.serviceRecordCaseId, writable: true });
            if (!source) return null;
            const revisionFactsSource = await loadRevisionFactsSource(tx, branchId, source, new Set(serviceRecordTemplateIds));
            const household = await this.loadHouseholdSnapshot(tx, branchId, source);
            return { draft, source, revisionFactsSource, ...(household ? { household } : {}) };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    }

    async loadDraftWithSource(
        branchId: string,
        draftId: string,
    ): Promise<{ draft: ServiceRecordEditDraft; source: ServiceRecordEditSource; household?: ServiceRecordEditHouseholdSnapshot } | null> {
        return this.prisma.$transaction(async (tx) => {
            const draft = await this.findDraftByIdWithClient(tx, branchId, draftId);
            if (!draft) return null;
            const source = await this.loadSourceWithClient(tx, branchId, { caseId: draft.serviceRecordCaseId, writable: true });
            if (!source) return null;
            const household = await this.loadHouseholdSnapshot(tx, branchId, source);
            return { draft, source, ...(household ? { household } : {}) };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    }

    private async loadHouseholdSnapshot(
        tx: Prisma.TransactionClient,
        branchId: string,
        source: ServiceRecordEditSource,
    ): Promise<ServiceRecordEditHouseholdSnapshot | undefined> {
        if (source.sharedHousehold !== true) return undefined;
        const clientId = source.client.id;
        const client = await tx.client.findFirst({
            where: { id: clientId, branchId },
            select: { fetalConfirmation: true },
        });
        if (!client) return undefined;

        const { records, syncRecords, unbound } = await this.householdSyncRecords(
            tx, { branchId, clientId }, client.fetalConfirmation === "CONFIRMED",
        );
        const syncRecordIds = new Set(syncRecords.map(({ id }) => id));
        if (records.length < 2) return { editedParticipates: false, soleRecord: true, participants: [], nonParticipants: [] };
        if (!syncRecordIds.has(source.caseId)) return { editedParticipates: false, participants: [], nonParticipants: [] };

        const participants: ServiceRecordEditHouseholdSnapshot["participants"] = [];
        for (const { id } of syncRecords) {
            if (id === source.caseId) continue;
            const sibling = await this.loadSourceWithClient(tx, branchId, { caseId: id, writable: true });
            if (!sibling) return undefined;
            participants.push({ source: sibling });
        }
        const nonParticipants: ServiceRecordEditHouseholdSnapshot["nonParticipants"] = records
            .filter(({ id }) => !syncRecordIds.has(id))
            .map(({ id, babyName, status }) => ({
                caseId: id,
                babyName,
                reason: IMMUTABLE_FINALIZATION_STATUSES.has(status) ? "finalized"
                    : status === SERVICE_RECORD_CASE_STATUS.MIGRATION_REVIEW_REQUIRED ? "migration_review"
                    : unbound ? "superseded_by_unbound" : "inactive_baby",
            }));
        return { editedParticipates: true, participants, nonParticipants };
    }

    // Mirrors ServiceRecordPeriodMismatchService.householdSyncRecords.
    private async householdSyncRecords(tx: Prisma.TransactionClient, scope: { branchId: string; clientId: number }, confirmed: boolean) {
        const records = await tx.service_record_case.findMany({
            where: scope,
            select: { id: true, babyId: true, status: true, babyName: true },
            orderBy: { id: "asc" },
        });
        const babies = confirmed
            ? await tx.client_baby.findMany({ where: { ...scope, active: true }, select: { id: true } })
            : [];
        const unbound = records.find(({ babyId }) => babyId === null);

        if ((unbound && babies.length > 1) || (babies.length === 0 && (confirmed || records.some(({ babyId }) => babyId !== null)))) {
            return { records, syncRecords: [], unbound };
        }
        const activeBabyIds = new Set(babies.map(({ id }) => id));
        const syncRecords = records.filter(({ id, babyId, status }) =>
            !IMMUTABLE_FINALIZATION_STATUSES.has(status) && status !== SERVICE_RECORD_CASE_STATUS.MIGRATION_REVIEW_REQUIRED
            && (unbound ? id === unbound.id : babyId !== null && activeBabyIds.has(babyId)));
        return { records, syncRecords, unbound };
    }

    async loadSource(
        branchId: string,
        target: { clientId?: number; caseId?: string; writable?: boolean },
    ): Promise<ServiceRecordEditSource | null> {
        return this.prisma.$transaction(
            (tx) => this.loadSourceWithClient(tx, branchId, target),
            { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
        );
    }

    loadSourceInTransaction(
        tx: Prisma.TransactionClient,
        branchId: string,
        target: { clientId?: number; caseId?: string; writable?: boolean },
    ): Promise<ServiceRecordEditSource | null> {
        return this.loadSourceWithClient(tx, branchId, target);
    }

    async loadClientEndDateChangeFacts(
        tx: Prisma.TransactionClient | null,
        branchId: string,
        clientId: number,
    ): Promise<ClientEndDateChangeFacts | null> {
        const db = tx ?? this.prisma;
        const scope = { branchId, clientId };
        const client = await db.client.findFirst({
            where: { id: clientId, branchId, deletedAt: null },
            select: {
                startDate: true, endDate: true, duration: true, fetalConfirmation: true,
                fullPrice: true, grant: true, actualPrice: true,
                originalDuration: true, originalFullPrice: true, originalGrant: true, originalActualPrice: true,
                allowSaturdayService: true, allowSundayService: true, allowHolidayService: true,
            },
        });
        if (!client) return null;

        const [cases, babies, liveSchedule] = await Promise.all([
            db.service_record_case.findMany({
                where: { ...scope, client: { branchId, deletedAt: null } },
                orderBy: [{ createdAt: "asc" }, { id: "asc" }],
                select: {
                    id: true, status: true, version: true, babyId: true,
                    currentRevisionId: true, currentUsableRevisionId: true, currentUsableDocumentVersion: true,
                    days: {
                        where: { branchId },
                        orderBy: { serviceDate: "asc" },
                        select: { serviceDate: true, locked: true },
                    },
                },
            }),
            db.client_baby.findMany({
                where: scope,
                select: { id: true, active: true },
                orderBy: { ordinal: "asc" },
            }),
            db.employee_schedule.findFirst({
                where: clientLiveScheduleWhere(scope),
                orderBy: CLIENT_LIVE_SCHEDULE_ORDER,
                select: { id: true, startDate: true, endDate: true },
            }),
        ]);
        const hasArchivedSubmission = cases.length > 0 && (await db.service_record_day_archive.findFirst({
            where: {
                ...scope,
                serviceRecordCaseId: { in: cases.map(({ id }) => id) },
                payload: { path: ["locked"], equals: true },
            },
            select: { id: true },
        })) !== null;
        return {
            client: {
                startDate: dateOnly(client.startDate),
                endDate: dateOnly(client.endDate),
                duration: client.duration,
                fullPrice: client.fullPrice,
                grant: client.grant,
                actualPrice: client.actualPrice,
                originalDuration: client.originalDuration,
                originalFullPrice: client.originalFullPrice,
                originalGrant: client.originalGrant,
                originalActualPrice: client.originalActualPrice,
                fetalConfirmation: client.fetalConfirmation,
                allowSaturdayService: client.allowSaturdayService ?? false,
                allowSundayService: client.allowSundayService ?? false,
                allowHolidayService: client.allowHolidayService ?? false,
            },
            liveSchedule: liveSchedule ? {
                scheduleId: liveSchedule.id,
                startDate: liveSchedule.startDate.toISOString().slice(0, 10),
                endDate: liveSchedule.endDate.toISOString().slice(0, 10),
            } : null,
            cases: await Promise.all(cases.map(async (entry) => ({
                caseId: entry.id, status: entry.status, version: entry.version, babyId: entry.babyId,
                documentsBlockTrim: await clientDateChangeDocumentsBlockTrim(db, scope, entry),
                submittedDates: entry.days.flatMap(({ serviceDate, locked }) => locked ? dateOnly(serviceDate) ?? [] : []),
                sessionDates: entry.days.flatMap(({ serviceDate }) => dateOnly(serviceDate) ?? []),
            }))),
            babies,
            hasArchivedSubmission,
        };
    }

    async loadClientTerminationFacts(
        tx: Prisma.TransactionClient | null,
        branchId: string,
        clientId: number,
    ): Promise<ClientTerminationFacts | null> {
        const db = tx ?? this.prisma;
        const scope = { branchId, clientId };
        const liveClient = { branchId, deletedAt: null };
        const client = await db.client.findFirst({
            where: { ...liveClient, id: clientId },
            select: {
                serviceStatus: true, startDate: true, endDate: true, duration: true,
                fullPrice: true, grant: true, actualPrice: true,
                originalDuration: true, originalFullPrice: true, originalGrant: true, originalActualPrice: true,
                allowSaturdayService: true, allowSundayService: true, allowHolidayService: true,
            },
        });
        if (!client) return null;

        const [cases, babies, liveSchedule] = await Promise.all([
            db.service_record_case.findMany({
                where: { ...scope, client: liveClient },
                orderBy: [{ createdAt: "asc" }, { id: "asc" }],
                select: {
                    id: true, status: true, version: true, babyId: true, requiredSessionCount: true, finalizedAt: true,
                    currentRevisionId: true, currentUsableRevisionId: true, currentUsableDocumentVersion: true,
                    days: {
                        where: { branchId },
                        orderBy: [{ caseSessionIndex: "asc" }, { sessionIndex: "asc" }, { id: "asc" }],
                        select: { caseSessionIndex: true, sessionIndex: true, serviceDate: true, locked: true },
                    },
                },
            }),
            db.client_baby.findMany({
                where: scope,
                select: { id: true, active: true },
                orderBy: { ordinal: "asc" },
            }),
            db.employee_schedule.findFirst({
                where: { ...clientLiveScheduleWhere(scope), client: liveClient },
                orderBy: CLIENT_LIVE_SCHEDULE_ORDER,
                select: { id: true },
            }),
        ]);
        return {
            client: {
                ...client,
                startDate: dateOnly(client.startDate),
                endDate: dateOnly(client.endDate),
                allowSaturdayService: client.allowSaturdayService ?? false,
                allowSundayService: client.allowSundayService ?? false,
                allowHolidayService: client.allowHolidayService ?? false,
            },
            hasLiveSchedule: liveSchedule !== null,
            cases: await Promise.all(cases.map(async (entry) => ({
                caseId: entry.id, status: entry.status, version: entry.version, babyId: entry.babyId,
                requiredSessionCount: entry.requiredSessionCount,
                finalizedAt: instant(entry.finalizedAt),
                documentsBlockTrim: await clientDateChangeDocumentsBlockTrim(db, scope, entry),
                hasCurrentRevision: entry.currentRevisionId !== null,
                rows: entry.days.map(({ caseSessionIndex, sessionIndex, serviceDate, locked }) => ({
                    sessionIndex: caseSessionIndex ?? sessionIndex,
                    serviceDate: serviceDate.toISOString().slice(0, 10),
                    submitted: locked,
                })),
            }))),
            babies,
        };
    }

    async loadSessionCutRule(branchId: string, clientId: number, { requestedEndDate }: { requestedEndDate: string | null }) {
        const scope = { branchId, clientId };
        const client = await this.prisma.client.findFirst({
            where: { id: clientId, branchId, deletedAt: null },
            select: { serviceStatus: true },
        });
        const rule = await readSessionCutRule(this.prisma, scope, {
            serviceStatus: client?.serviceStatus ?? null, requestedEndDate,
        });
        const counts = await readClientCaseSessionCounts(this.prisma, scope);
        return { rule, counts };
    }

    async loadClientTerminationPreviewMarker(branchId: string, clientId: number): Promise<ClientTerminationPreviewMarker | null> {
        const scope = { branchId, clientId };
        const state = await readLatestTerminationState(this.prisma, scope);
        if (!state) return null;
        const { requested, resolution } = state;
        if (resolution) {
            return {
                kind: resolution.kind, reason: resolution.reason, resolvedAt: resolution.createdAt,
                beforePayload: resolution.beforePayload, afterPayload: resolution.afterPayload,
            };
        }
        const current = await readTerminationSnapshotSource(this.prisma, scope);
        return {
            kind: "pending",
            actorUserId: requested.actorUserId,
            cases: requested.cases,
            terminatedAt: requested.terminatedAt,
            recordWindowClosesAt: requested.window ? requested.closesAt : null,
            snapshotComparison: current
                ? compareTerminationSnapshot(requested.snapshot, buildTerminationSnapshot(current.client, current.schedules))
                : null,
        };
    }

    private async loadSourceWithClient(
        tx: Prisma.TransactionClient,
        branchId: string,
        target: { clientId?: number; caseId?: string; writable?: boolean },
    ): Promise<ServiceRecordEditSource | null> {
        if (target.clientId === undefined && target.caseId === undefined) return null;
        const selected = target.clientId === undefined ? null : await resolveAdminServiceRecordTarget(
            tx,
            { branchId, clientId: target.clientId, caseId: target.caseId },
            target.writable ? "write" : "read",
        );
        const caseId = selected?.caseId ?? target.caseId;
        if (!caseId) return null;

        const record = await tx.service_record_case.findFirst({
            where: {
                branchId,
                id: caseId,
                ...(target.clientId !== undefined ? { clientId: target.clientId } : {}),
                client: { branchId, deletedAt: null },
                ...(target.writable ? { OR: [{ babyId: null }, { baby: { active: true } }] } : {}),
            },
            select: {
                id: true,
                branch: { select: { name: true } },
                clientId: true,
                version: true,
                babyId: true,
                formVersion: true,
                status: true,
                completedAt: true,
                finalizationDueAt: true,
                finalizationStartedAt: true,
                finalizedAt: true,
                documentsCompletedAt: true,
                currentRevisionId: true,
                currentUsableRevisionId: true,
                currentUsableDocumentVersion: true,
                requiredSessionCount: true,
                startDate: true,
                endDate: true,
                momName: true,
                momBirth: true,
                babyName: true,
                babyBirth: true,
                deliveryType: true,
                babyWeight: true,
                plannedSessions: true,
                days: {
                    orderBy: [
                        { caseSessionIndex: "asc" },
                        { sessionIndex: "asc" },
                        { id: "asc" },
                    ],
                    select: {
                        id: true,
                        branchId: true,
                        scheduleId: true,
                        caseSessionIndex: true,
                        sessionIndex: true,
                        employeeNameSnapshot: true,
                        formVersion: true,
                        serviceDate: true,
                        answers: true,
                        etcService: true,
                        notes: true,
                        paymentConfirmed: true,
                        momApproval: true,
                        clientSignature: true,
                        clientSignedAt: true,
                        locked: true,
                        submittedAt: true,
                        employeeId: true,
                    },
                },
            },
        });
        if (!record || record.clientId === null) return null;
        const clientId = record.clientId;

        const client = await tx.client.findFirst({
            where: { id: record.clientId, branchId },
            select: {
                id: true,
                branchId: true,
                name: true,
                duration: true,
                startDate: true,
                endDate: true,
                serviceStatus: true,
                eDocId: true,
                allowSaturdayService: true,
                allowSundayService: true,
                allowHolidayService: true,
            },
        });
        if (!client) return null;

        const schedules = await tx.employee_schedule.findMany({
            where: { branchId, clientId, primaryEmployee: { branchId } },
            orderBy: { id: "asc" },
            select: {
                id: true,
                branchId: true,
                startDate: true,
                endDate: true,
                replaced: true,
                terminatedAt: true,
                primaryEmployeeId: true,
                secondaryEmployeeId: true,
                primaryEmployee: { select: { name: true } },
            },
        });
        const caseAssignments = await tx.service_record_assignment.findMany({
            where: { branchId, serviceRecordCaseId: caseId, scheduleId: { in: schedules.map(({ id }) => id) } },
        });
        const assignmentsBySchedule = new Map(caseAssignments.map((assignment) => [assignment.scheduleId, assignment]));

        const rawSessions = record.days.map((day) => ({
            id: day.id,
            branchId: day.branchId,
            sourceRowId: day.id,
            scheduleId: day.scheduleId,
            sessionIndex: day.caseSessionIndex ?? day.sessionIndex,
            rawCaseSessionIndex: day.caseSessionIndex,
            rawSessionIndex: day.sessionIndex,
            serviceDate: dateOnly(day.serviceDate) ?? "",
            answers: toDomainJson(day.answers),
            etcService: day.etcService,
            notes: day.notes,
            paymentConfirmed: day.paymentConfirmed,
            momApproval: day.momApproval,
            clientSignature: day.clientSignature,
            clientSignedAt: instant(day.clientSignedAt),
            locked: day.locked,
            submittedAt: instant(day.submittedAt),
            employeeId: day.employeeId,
            employeeNameSnapshot: day.employeeNameSnapshot,
            formVersion: day.formVersion,
        } satisfies Omit<ServiceRecordEditSourceDay, "ambiguous">));
        const sessionIndexCounts = new Map<number, number>();
        for (const session of rawSessions) {
            sessionIndexCounts.set(session.sessionIndex, (sessionIndexCounts.get(session.sessionIndex) ?? 0) + 1);
        }
        const sessions: ServiceRecordEditSourceDay[] = rawSessions.map((session) => ({
            ...session,
            ambiguous: (sessionIndexCounts.get(session.sessionIndex) ?? 0) > 1,
        }));

        const assignments: ServiceRecordEditSourceAssignment[] = schedules.map((schedule) => {
            const assignment = assignmentsBySchedule.get(schedule.id);
            return {
                id: assignment?.id ?? null,
                branchId: assignment?.branchId ?? schedule.branchId ?? null,
                serviceRecordCaseId: assignment?.serviceRecordCaseId ?? null,
                scheduleId: schedule.id,
                employeeId: assignment?.employeeId ?? schedule.primaryEmployeeId,
                startDate: dateOnly(assignment?.startDate ?? schedule.startDate) ?? "",
                endDate: dateOnly(assignment?.endDate ?? schedule.endDate) ?? "",
                replaced: schedule.replaced,
                employeeName: assignment?.employeeNameSnapshot ?? schedule.primaryEmployee.name,
                scheduleStartDate: dateOnly(schedule.startDate) ?? "",
                scheduleEndDate: dateOnly(schedule.endDate) ?? "",
                scheduleTerminatedAt: instant(schedule.terminatedAt),
                primaryEmployeeId: schedule.primaryEmployeeId,
                secondaryEmployeeId: schedule.secondaryEmployeeId ?? null,
                primaryEmployeeName: schedule.primaryEmployee.name,
            };
        });

        const implicit = !target.caseId && selected ? selected
            : await resolveAdminServiceRecordTarget(tx, { branchId, clientId }, "overview");
        const sharedHousehold = implicit?.caseId !== record.id;
        const legacy = !sharedHousehold && record.babyId === null;
        const sourceSignatureMetadata = signatureMetadata(rawSessions);
        const documentScope = await loadDocumentScope(tx, branchId, record, client,
            legacy ? schedules.map(({ id }) => id) : []);

        return {
            caseId: record.id,
            ...(sharedHousehold ? { sharedHousehold: true } : {}),
            caseVersion: record.version,
            formVersion: record.formVersion,
            branchName: record.branch?.name ?? null,
            caseLifecycle: {
                status: record.status,
                completedAt: instant(record.completedAt),
                finalizationDueAt: instant(record.finalizationDueAt),
                finalizationStartedAt: instant(record.finalizationStartedAt),
                finalizedAt: instant(record.finalizedAt),
                documentsCompletedAt: instant(record.documentsCompletedAt),
            },
            requiredSessionCount: record.requiredSessionCount,
            startDate: dateOnly(record.startDate),
            endDate: dateOnly(record.endDate),
            header: {
                momName: record.momName,
                momBirth: record.momBirth,
                babyName: record.babyName,
                babyBirth: record.babyBirth,
                deliveryType: record.deliveryType,
                babyWeight: record.babyWeight,
            },
            sessions,
            assignments,
            plannedSessions: record.plannedSessions === null ? null : toDomainJson(record.plannedSessions),
            signatureMetadata: sourceSignatureMetadata,
            documentScope,
            client: {
                id: client.id,
                branchId: client.branchId,
                name: client.name,
                duration: client.duration,
                startDate: dateOnly(client.startDate),
                endDate: dateOnly(client.endDate),
                serviceStatus: client.serviceStatus,
                allowSaturdayService: client.allowSaturdayService ?? false,
                allowSundayService: client.allowSundayService ?? false,
                allowHolidayService: client.allowHolidayService ?? false,
            },
        };
    }

    async updateDraft(input: UpdateServiceRecordEditDraftInput): Promise<ServiceRecordEditDraft> {
        // Keep the CAS write and response read in one transaction. The update
        // lock is held through the read, so a later writer cannot cause this
        // response to acknowledge another actor's changes.
        return this.prisma.$transaction(async (tx) => {
            const current = await this.findDraftWithClient(tx, input.branchId, input.serviceRecordCaseId, input.draftId);
            if (!current) throw new ServiceRecordEditNotFoundError();
            if (current.status !== "ACTIVE") {
                throw new ServiceRecordEditDraftConflictError("The service-record draft is no longer active");
            }

            const updated = await tx.service_record_edit_draft.updateMany({
                where: {
                    id: input.draftId,
                    branchId: input.branchId,
                    serviceRecordCaseId: input.serviceRecordCaseId,
                    status: "ACTIVE",
                    serviceRecordCase: {
                        branchId: input.branchId,
                        AND: [
                            { OR: [{ clientId: null }, { client: { branchId: input.branchId, deletedAt: null } }] },
                            { OR: [{ babyId: null }, { baby: { active: true } }] },
                        ],
                    },
                    draftVersion: input.expectedDraftVersion,
                },
                data: {
                    changes: toPrismaJson(input.changes),
                    draftVersion: { increment: 1 },
                    updatedByUserId: input.actorUserId,
                },
            });
            if (updated.count !== 1) {
                throw new ServiceRecordEditDraftConflictError();
            }

            const persisted = await this.findDraftWithClient(tx, input.branchId, input.serviceRecordCaseId, input.draftId);
            if (!persisted) throw new ServiceRecordEditNotFoundError();
            return persisted;
        });
    }

    async discardDraft(input: DiscardServiceRecordEditDraftInput): Promise<ServiceRecordEditDraft> {
        return this.prisma.$transaction(async (tx) => {
            const current = await this.findDraftWithClient(tx, input.branchId, input.serviceRecordCaseId, input.draftId);
            if (!current) throw new ServiceRecordEditNotFoundError();
            if (current.status !== "ACTIVE") {
                throw new ServiceRecordEditDraftConflictError("The service-record draft is already closed");
            }

            const discardedAt = new Date();
            const updated = await tx.service_record_edit_draft.updateMany({
                where: {
                    id: input.draftId,
                    branchId: input.branchId,
                    serviceRecordCaseId: input.serviceRecordCaseId,
                    status: "ACTIVE",
                    serviceRecordCase: {
                        branchId: input.branchId,
                        AND: [
                            { OR: [{ clientId: null }, { client: { branchId: input.branchId, deletedAt: null } }] },
                            { OR: [{ babyId: null }, { baby: { active: true } }] },
                        ],
                    },
                    draftVersion: input.expectedDraftVersion,
                },
                data: {
                    status: "DISCARDED",
                    discardedAt,
                    discardedByUserId: input.actorUserId,
                    updatedByUserId: input.actorUserId,
                    draftVersion: { increment: 1 },
                },
            });
            if (updated.count !== 1) {
                throw new ServiceRecordEditDraftConflictError();
            }

            const persisted = await this.findDraftWithClient(tx, input.branchId, input.serviceRecordCaseId, input.draftId);
            if (!persisted) throw new ServiceRecordEditNotFoundError();
            return persisted;
        });
    }

    async appendRevision(
        input: AppendServiceRecordRevisionInput,
    ): Promise<ServiceRecordRevision> {
        return this.prisma.$transaction((tx) => this.appendRevisionWithClient(tx, input));
    }

    async appendEndDateTrimRevisionInTransaction(
        tx: Prisma.TransactionClient,
        { branchId, clientId, serviceRecordCaseId, expectedRevisionId, requiredSessionCount, actorUserId, endDate, previousEndDate }:
            Parameters<IServiceRecordEditRepository["appendEndDateTrimRevisionInTransaction"]>[1],
    ): ReturnType<IServiceRecordEditRepository["appendEndDateTrimRevisionInTransaction"]> {
        await lockCaseChildren(tx, branchId, serviceRecordCaseId, "service_record_revision", "service_record_revision", "service_record_case_id");
        const blockingStates = await lockBlockingRevisionDocumentStates(tx, { branchId, clientId, serviceRecordCaseId });
        if (blockingStates.length > 0) return { status: "blocked" };

        const current = await tx.service_record_revision.findFirst({
            where: { id: expectedRevisionId, branchId, serviceRecordCaseId },
            select: { payload: true, plannedSessions: true, provenance: true, formVersionAtConfirm: true },
        });
        if (!current) return { status: "blocked" };

        const trimmed = trimServiceRecordRevision({
            payload: toDomainJson(current.payload),
            plannedSessions: toDomainJson(current.plannedSessions),
            requiredSessionCount,
            endDate,
            previousEndDate,
        });
        if (!trimmed) return { status: "unreadable" };

        const revision = await this.appendRevisionWithClient(tx, {
            branchId, serviceRecordCaseId, actorUserId, ...trimmed,
            provenance: toDomainJson(current.provenance),
            formVersionAtConfirm: current.formVersionAtConfirm,
            snapshotReference: null,
        });
        return { status: "appended", revisionId: revision.id, revisionNumber: revision.revisionNumber };
    }

    private async appendRevisionWithClient(
        client: RevisionClient,
        input: AppendServiceRecordRevisionInput,
    ): Promise<ServiceRecordRevision> {
        // Lock and scope the parent first. This both validates ownership and
        // serializes revision-number allocation without touching case content.
        const ownedCase = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT id
            FROM service_record_case
            WHERE id = ${input.serviceRecordCaseId}::uuid
              AND branch_id = ${input.branchId}::uuid
            FOR UPDATE
        `);
        if (ownedCase.length !== 1) {
            throw new ServiceRecordEditNotFoundError();
        }

        const latest = await client.service_record_revision.findFirst({
            where: {
                branchId: input.branchId,
                serviceRecordCaseId: input.serviceRecordCaseId,
            },
            orderBy: { revisionNumber: "desc" },
            select: { revisionNumber: true },
        });
        const revisionNumber = (latest?.revisionNumber ?? 0) + 1;
        if (!Number.isInteger(revisionNumber) || revisionNumber < 1) {
            throw new ServiceRecordEditConflictError("Revision number must be a positive integer");
        }

        try {
            const created = await client.service_record_revision.create({
                data: {
                    branchId: input.branchId,
                    serviceRecordCaseId: input.serviceRecordCaseId,
                    revisionNumber,
                    confirmedByUserId: input.actorUserId,
                    payload: toPrismaJson(input.payload),
                    beforeSnapshot: input.beforeSnapshot == null ? Prisma.DbNull : toPrismaJson(input.beforeSnapshot),
                    plannedSessions: toPrismaJson(input.plannedSessions),
                    provenance: toPrismaJson(input.provenance),
                    formVersionAtConfirm: input.formVersionAtConfirm,
                    snapshotReference: input.snapshotReference ?? null,
                },
            });
            return toRevision(created);
        } catch (error) {
            if (isUniqueConstraintError(error)) {
                throw new ServiceRecordEditConflictError("The revision number is already recorded");
            }
            throw error;
        }
    }

    async findRevisionForChanges(branchId: string, clientId: number, revisionId: string, caseId?: string) {
        assertUuid(branchId, "branch");
        assertClientId(clientId);
        // Do not send malformed identifiers to PostgreSQL's uuid cast (or the
        // conflict-oriented write validator). All unavailable revisions are 404.
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(revisionId)) return null;
        const revision = await this.prisma.service_record_revision.findFirst({
            where: { id: revisionId, branchId, serviceRecordCase: { branchId, clientId, ...(caseId ? { id: caseId } : {}) } },
            select: {
                id: true,
                revisionNumber: true,
                confirmedAt: true,
                formVersionAtConfirm: true,
                payload: true,
                plannedSessions: true,
                beforeSnapshot: true,
            },
        });
        return revision ? {
            ...revision,
            payload: toDomainJson(revision.payload),
            plannedSessions: toDomainJson(revision.plannedSessions),
            beforeSnapshot: toDomainJson(revision.beforeSnapshot),
        } : null;
    }

    /**
     * Read only branch/client-scoped revisions with a before-snapshot.
     * The payload is reduced to startDate, endDate, header and sessions.
     * Sessions carry clientSignatureFingerprint instead of clientSignature.
     */
    async listRevisionsForChanges(branchId: string, clientId: number, caseId?: string) {
        assertUuid(branchId, "branch");
        assertClientId(clientId);
        const revisions = await this.prisma.$queryRaw<RevisionChangeRow[]>(Prisma.sql`
            SELECT r.id AS "id",
                   r.revision_number AS "revisionNumber",
                   r.confirmed_at AS "confirmedAt",
                   r.form_version_at_confirm AS "formVersionAtConfirm",
                   jsonb_build_object(
                     'startDate', r.payload->'startDate',
                     'endDate',   r.payload->'endDate',
                     'header',    r.payload->'header',
                     'sessions', CASE WHEN jsonb_typeof(r.payload->'sessions') = 'array' THEN COALESCE((
                         SELECT jsonb_agg(
                                  CASE WHEN jsonb_typeof(e.s) = 'object' THEN
                                    (e.s - 'clientSignature') || jsonb_build_object('clientSignatureFingerprint',
                                      CASE WHEN jsonb_typeof(e.s->'clientSignature') = 'string' AND e.s->>'clientSignature' <> ''
                                           THEN encode(sha256(convert_to(e.s->>'clientSignature', 'UTF8')), 'hex') END)
                                  ELSE NULL END
                                  ORDER BY e.ord)
                         FROM jsonb_array_elements(r.payload->'sessions') WITH ORDINALITY AS e(s, ord)
                       ), '[]'::jsonb) ELSE '[]'::jsonb END
                   ) AS "payload",
                   r.planned_sessions AS "plannedSessions",
                   r.before_snapshot AS "beforeSnapshot"
            FROM "service_record_revision" AS r
            INNER JOIN "service_record_case" AS c
              ON c.branch_id = r.branch_id AND c.id = r.service_record_case_id
            WHERE r.branch_id = ${branchId}::uuid
              AND c.branch_id = ${branchId}::uuid
              AND c.client_id = ${clientId}
              ${caseId ? Prisma.sql`AND c.id = ${caseId}::uuid` : Prisma.empty}
              AND r.before_snapshot IS NOT NULL
            ORDER BY r.revision_number ASC
        `);
        return revisions.map((revision) => ({
            ...revision,
            payload: toDomainJson(revision.payload),
            plannedSessions: toDomainJson(revision.plannedSessions),
            beforeSnapshot: toDomainJson(revision.beforeSnapshot),
        }));
    }

    async findCaregiverEditForChanges(branchId: string, clientId: number, editId: string, caseId?: string) {
        assertUuid(branchId, "branch");
        assertClientId(clientId);
        // Same 404 contract as revisions: a malformed id never reaches the uuid cast.
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(editId)) return null;
        const edit = await this.prisma.service_record_day_edit_log.findFirst({
            where: { id: editId, branchId, serviceRecordCase: { branchId, clientId, ...(caseId ? { id: caseId } : {}) } },
            select: {
                id: true,
                editedAt: true,
                employeeNameSnapshot: true,
                caseSessionIndex: true,
                before: true,
                after: true,
            },
        });
        return edit ? {
            ...edit,
            before: toDomainJson(edit.before),
            after: toDomainJson(edit.after),
        } : null;
    }

    async listRevisionHistory(
        branchId: string,
        clientId: number,
        caseId?: string,
    ): Promise<ServiceRecordRevisionHistoryResponse | null> {
        assertUuid(branchId, "branch");
        assertClientId(clientId);
        return this.prisma.$transaction(
            (tx) => this.listRevisionHistoryWithClient(tx, branchId, clientId, caseId),
            { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
        );
    }

    private async listRevisionHistoryWithClient(
        tx: Prisma.TransactionClient,
        branchId: string,
        clientId: number,
        caseId?: string,
    ): Promise<ServiceRecordRevisionHistoryResponse | null> {
        const cases = await rawStateQuery<Array<{
            caseId: string;
            caseVersion: number;
            currentRevisionId: string | null;
            currentUsableRevisionId: string | null;
        }>>(tx, Prisma.sql`
            SELECT
                id AS "caseId",
                version AS "caseVersion",
                current_revision_id AS "currentRevisionId",
                current_usable_revision_id AS "currentUsableRevisionId"
            FROM "service_record_case"
            WHERE branch_id = ${branchId}::uuid
              AND client_id = ${clientId}
              ${caseId ? Prisma.sql`AND id = ${caseId}::uuid` : Prisma.empty}
            LIMIT 2
        `);
        const ownerCase = cases[0];
        if (!ownerCase || cases.length !== 1) return null;

        const revisions = await rawStateQuery<Array<{
            id: string;
            revisionNumber: number;
            confirmedAt: Date | string;
        }>>(tx, Prisma.sql`
            SELECT
                id,
                revision_number AS "revisionNumber",
                confirmed_at AS "confirmedAt"
            FROM "service_record_revision"
            WHERE branch_id = ${branchId}::uuid
              AND service_record_case_id = ${ownerCase.caseId}::uuid
            ORDER BY revision_number DESC, id DESC
        `);
        // Caregiver edits of submitted days (not revisions). Identity only: the
        // before/after payloads are fetched per edit through the changes route.
        const caregiverEdits = await rawStateQuery<Array<{
            id: string;
            editedAt: Date | string;
            sessionIndex: number;
            employeeName: string;
        }>>(tx, Prisma.sql`
            SELECT
                id,
                edited_at AS "editedAt",
                case_session_index AS "sessionIndex",
                employee_name_snapshot AS "employeeName"
            FROM "service_record_day_edit_log"
            WHERE branch_id = ${branchId}::uuid
              AND service_record_case_id = ${ownerCase.caseId}::uuid
            ORDER BY edited_at DESC, id DESC
        `);
        const states = await selectRevisionDocumentState(tx, {
            branchId,
            clientId,
            serviceRecordCaseId: ownerCase.caseId,
        });
        const documentsByRevision = new Map<string, ServiceRecordRevisionDocumentState[]>();
        for (const row of states) {
            const state = toRevisionDocumentState(row);
            const existing = documentsByRevision.get(state.revisionId) ?? [];
            existing.push(state);
            documentsByRevision.set(state.revisionId, existing);
        }

        let initialReadiness: InitialRegenerationReadiness | undefined;
        if (ownerCase.currentRevisionId && states.some(state => state.revisionId === ownerCase.currentRevisionId
            && state.operation === "record_snapshot" && state.status === "failed"
            && isInitialFinalizationWorkflowScopeForRevision(state.workflowScope, state.revisionId))) {
            initialReadiness = await initialRegenerationReadiness(tx, ownerCase.caseId, ownerCase.currentRevisionId, { lock: false });
        }
        const readyInitialStateId = initialReadiness?.ready ? initialReadiness.state.id : null;

        const confirmable = ownerCase.currentRevisionId && states.some(state => state.status === "manual_review")
            ? await noProviderDocumentConfirmable(tx, branchId, ownerCase.caseId) : [];
        const attestableByState = new Map(confirmable.map(projection => [projection.stateId, projection]));
        return {
            caseId: ownerCase.caseId,
            caseVersion: ownerCase.caseVersion,
            currentRevisionId: ownerCase.currentRevisionId,
            currentUsableRevisionId: ownerCase.currentUsableRevisionId,
            revisions: revisions.map((revision) => ({
                id: revision.id,
                revisionNumber: revision.revisionNumber,
                confirmedAt: stateDate(revision.confirmedAt) ?? "",
                isCurrent: revision.id === ownerCase.currentRevisionId,
                documents: (documentsByRevision.get(revision.id) ?? [])
                    .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
                    .map((state) => ({
                        id: state.id,
                        operation: state.operation,
                        generation: state.generation,
                        status: state.status,
                        documentVersion: state.documentVersion,
                        canRetry: state.operation === "record_snapshot"
                            && isInitialFinalizationWorkflowScopeForRevision(state.workflowScope, state.revisionId)
                            ? state.id === readyInitialStateId : canRetryRevisionDocumentState(state),
                        reasonCode: state.lastErrorCode,
                        ...(state.status === "failed" && initialReadiness?.ready === false && initialReadiness.state?.id === state.id
                            ? { regenerationBlockedReason: initialReadiness.reason } : {}),
                        ...(attestableByState.has(state.id) ? { noProviderDocumentConfirmable: attestableByState.get(state.id) } : {}),
                    })),
            })),
            caregiverEdits: caregiverEdits.map((edit) => ({
                id: edit.id,
                editedAt: stateDate(edit.editedAt) ?? "",
                sessionIndex: edit.sessionIndex,
                employeeName: edit.employeeName,
            })),
        };
    }

    async findRevisionDocumentState(
        branchId: string,
        clientId: number,
        revisionId: string,
        stateId: string,
    ): Promise<ServiceRecordRevisionDocumentState | null> {
        assertUuid(branchId, "branch");
        assertClientId(clientId);
        assertUuid(revisionId, "revision");
        assertUuid(stateId, "state");
        const rows = await selectRevisionDocumentState(this.prisma, {
            branchId,
            clientId,
            revisionId,
            stateId,
        });
        const row = rows[0];
        return row ? toRevisionDocumentState(row) : null;
    }

    async findRevisionDocumentStateForBranch(
        branchId: string,
        revisionId: string,
        stateId: string,
        context?: ServiceRecordEditTransactionContext,
    ): Promise<ServiceRecordRevisionDocumentState | null> {
        assertUuid(branchId, "branch");
        assertUuid(revisionId, "revision");
        assertUuid(stateId, "state");
        const rows = await selectRevisionDocumentStateForBranch(context?.tx ?? this.prisma, {
            branchId,
            revisionId,
            stateId,
        });
        const row = rows[0];
        return row ? toRevisionDocumentState(row) : null;
    }

    async createRevisionDocumentState(
        input: CreateServiceRecordRevisionDocumentStateInput,
    ): Promise<ServiceRecordRevisionDocumentState> {
        assertStateInput(input);
        return this.prisma.$transaction((tx) => this.createRevisionDocumentStateInTransaction({ tx }, input));
    }

    async createRevisionDocumentStateInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: CreateServiceRecordRevisionDocumentStateInput,
    ): Promise<ServiceRecordRevisionDocumentState> {
        assertStateInput(input);
        const status = input.status ?? "pending";
        const rows = await rawStateQuery<RevisionDocumentStateRow[]>(context.tx, Prisma.sql`
            INSERT INTO "service_record_revision_document_state" (
                branch_id,
                client_id,
                service_record_case_id,
                revision_id,
                operation,
                generation,
                immutable_input,
                input_fingerprint,
                document_version,
                source_document_id,
                target_document_id,
                template_id,
                template_version,
                workflow_scope,
                mirror_generation,
                output_proof,
                step,
                status,
                attempts,
                next_attempt_at,
                last_error_code
            ) VALUES (
                ${input.branchId}::uuid,
                ${input.clientId},
                ${input.serviceRecordCaseId}::uuid,
                ${input.revisionId}::uuid,
                ${input.operation},
                ${input.generation},
                ${jsonSql(input.immutableInput)},
                ${input.inputFingerprint},
                ${input.documentVersion ?? null},
                ${input.sourceDocumentId ?? null},
                ${input.targetDocumentId ?? null},
                ${input.templateId ?? null},
                ${input.templateVersion ?? null},
                ${jsonSql(input.workflowScope)},
                ${input.mirrorGeneration ?? null},
                ${jsonSql(input.outputProof)},
                ${input.step ?? "pending"},
                ${status},
                ${input.attempts ?? 0},
                ${input.nextAttemptAt ?? null},
                ${input.lastErrorCode ?? null}
            )
            ON CONFLICT DO NOTHING
            RETURNING ${revisionDocumentStateColumns}
        `);
        const row = rows[0];
        if (row) return toRevisionDocumentState(row);

        // A repeated generation is idempotent only when every server-owned
        // identity value matches.  The unique generation constraint also
        // protects against a different branch/client attempting to reuse it;
        // the scoped read deliberately returns no row for that case.
        const existingRows = await selectRevisionDocumentState(context.tx, {
            branchId: input.branchId,
            clientId: input.clientId,
            revisionId: input.revisionId,
            generation: input.generation,
        });
        const existing = existingRows[0];
        if (!existing) {
            throw new ServiceRecordEditConflictError("Revision document generation is already owned");
        }
        const existingState = toRevisionDocumentState(existing);
        if (existingState.serviceRecordCaseId !== input.serviceRecordCaseId
            || existingState.operation !== input.operation
            || existingState.inputFingerprint !== input.inputFingerprint.toLowerCase()
            || JSON.stringify(canonicalize(existingState.immutableInput))
                !== JSON.stringify(canonicalize(input.immutableInput))) {
            throw new ServiceRecordEditConflictError("Revision document generation was reused with different input");
        }
        return existingState;
    }

    async advanceRevisionDocumentState(
        input: AdvanceServiceRecordRevisionDocumentStateInput,
    ): Promise<ServiceRecordRevisionDocumentState | null> {
        assertUuid(input.branchId, "branch");
        assertClientId(input.clientId);
        assertUuid(input.stateId, "state");
        if (!input.expectedGeneration || !Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
            throw new ServiceRecordEditConflictError("Revision document CAS input is invalid");
        }
        revisionDocumentStatus(input.status);
        if (!input.step || input.step.length > 80) {
            throw new ServiceRecordEditConflictError("Revision document step is invalid");
        }
        return this.prisma.$transaction((tx) => this.advanceRevisionDocumentStateInTransaction({ tx }, input));
    }

    async advanceRevisionDocumentStateInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: AdvanceServiceRecordRevisionDocumentStateInput,
    ): Promise<ServiceRecordRevisionDocumentState | null> {
        assertUuid(input.branchId, "branch");
        assertClientId(input.clientId);
        assertUuid(input.stateId, "state");
        if (!input.expectedGeneration || !Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
            throw new ServiceRecordEditConflictError("Revision document CAS input is invalid");
        }
        revisionDocumentStatus(input.status);
        if (!input.step || input.step.length > 80) {
            throw new ServiceRecordEditConflictError("Revision document step is invalid");
        }
        const rows = await selectRevisionDocumentState(context.tx, {
            branchId: input.branchId,
            clientId: input.clientId,
            stateId: input.stateId,
            generation: input.expectedGeneration,
            forUpdate: true,
        });
        const currentRow = rows[0];
        if (!currentRow || currentRow.version !== input.expectedVersion) return null;
        const current = toRevisionDocumentState(currentRow);

        const assertImmutableMatch = (
            supplied: unknown,
            existing: unknown,
            field: string,
        ): void => {
            if (supplied === undefined) return;
            if (JSON.stringify(canonicalize(supplied)) !== JSON.stringify(canonicalize(existing))) {
                throw new ServiceRecordEditConflictError(`Revision document ${field} is immutable`);
            }
        };
        assertImmutableMatch(input.sourceDocumentId, current.sourceDocumentId, "source document");
        assertImmutableMatch(input.templateId, current.templateId, "template");
        assertImmutableMatch(input.templateVersion, current.templateVersion, "template version");
        assertImmutableMatch(input.workflowScope, current.workflowScope, "workflow scope");

        if (input.expectedDocumentVersion !== undefined
            && current.documentVersion !== input.expectedDocumentVersion) return null;
        if (input.expectedTargetDocumentId !== undefined
            && current.targetDocumentId !== input.expectedTargetDocumentId) return null;
        if (input.expectedMirrorGeneration !== undefined
            && current.mirrorGeneration !== input.expectedMirrorGeneration) return null;

        const nextDocumentVersion = input.documentVersion === undefined
            ? current.documentVersion
            : input.documentVersion;
        if (input.documentVersion !== undefined
            && current.documentVersion !== null
            && input.documentVersion !== current.documentVersion) {
            throw new ServiceRecordEditConflictError("Revision document version is immutable");
        }
        const nextTargetDocumentId = input.targetDocumentId === undefined
            ? current.targetDocumentId
            : input.targetDocumentId;
        if (input.targetDocumentId !== undefined
            && current.targetDocumentId !== null
            && input.targetDocumentId !== current.targetDocumentId) {
            throw new ServiceRecordEditConflictError("Revision document target is immutable");
        }
        const nextMirrorGeneration = input.mirrorGeneration === undefined
            ? current.mirrorGeneration
            : input.mirrorGeneration;
        if (input.mirrorGeneration !== undefined
            && current.mirrorGeneration !== null
            && input.mirrorGeneration !== current.mirrorGeneration) {
            throw new ServiceRecordEditConflictError("Revision document mirror generation is immutable");
        }
        const nextOutputProof = input.outputProof === undefined
            ? current.outputProof
            : input.outputProof;
        if (input.outputProof !== undefined
            && current.outputProof !== null
            && JSON.stringify(canonicalize(input.outputProof))
                !== JSON.stringify(canonicalize(current.outputProof))) {
            throw new ServiceRecordEditConflictError("Revision document output proof is immutable");
        }
        const attempts = input.attempts ?? current.attempts;
        if (!Number.isInteger(attempts) || attempts < current.attempts) {
            throw new ServiceRecordEditConflictError("Revision document attempts cannot move backwards");
        }
        const nextAttemptAtSql = input.nextAttemptAt === undefined
            ? Prisma.sql`next_attempt_at`
            : input.nextAttemptAt === null
                ? Prisma.sql`NULL`
                : nullableDateSql(input.nextAttemptAt);
        const lastErrorSql = input.lastErrorCode === undefined
            ? Prisma.sql`last_error_code`
            : nullableSql(input.lastErrorCode);
        const documentVersionSql = nextDocumentVersion === null
            ? Prisma.sql`NULL`
            : Prisma.sql`${nextDocumentVersion}`;
        const targetDocumentIdSql = nextTargetDocumentId === null
            ? Prisma.sql`NULL`
            : Prisma.sql`${nextTargetDocumentId}`;
        const mirrorGenerationSql = nextMirrorGeneration === null
            ? Prisma.sql`NULL`
            : Prisma.sql`${nextMirrorGeneration}`;
        const outputProofSql = nextOutputProof === null
            ? Prisma.sql`NULL`
            : jsonSql(nextOutputProof as unknown as ServiceRecordEditJsonValue);
        const updated = await rawStateQuery<RevisionDocumentStateRow[]>(context.tx, Prisma.sql`
            UPDATE "service_record_revision_document_state"
            SET step = ${input.step},
                status = ${input.status},
                attempts = ${attempts},
                next_attempt_at = ${nextAttemptAtSql},
                last_error_code = ${lastErrorSql},
                document_version = ${documentVersionSql},
                target_document_id = ${targetDocumentIdSql},
                mirror_generation = ${mirrorGenerationSql},
                output_proof = ${outputProofSql},
                version = version + 1,
                updated_at = now()
            WHERE id = ${input.stateId}::uuid
              AND branch_id = ${input.branchId}::uuid
              AND client_id = ${input.clientId}
              AND generation = ${input.expectedGeneration}
              AND version = ${input.expectedVersion}
            RETURNING ${revisionDocumentStateColumns}
        `);
        const row = updated[0];
        return row ? toRevisionDocumentState(row) : null;
    }

    async retryRevisionDocumentState(
        input: RetryServiceRecordRevisionDocumentInput,
    ): Promise<ServiceRecordRevisionDocumentState | null> {
        assertUuid(input.branchId, "branch");
        assertClientId(input.clientId);
        assertUuid(input.revisionId, "revision");
        assertUuid(input.stateId, "state");
        if (!input.expectedGeneration) {
            throw new ServiceRecordEditConflictError("Revision document generation is required");
        }
        return this.prisma.$transaction((tx) => this.retryRevisionDocumentStateInTransaction({ tx }, input));
    }

    async retryRevisionDocumentStateInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: RetryServiceRecordRevisionDocumentInput,
    ): Promise<ServiceRecordRevisionDocumentState | null> {
        assertUuid(input.branchId, "branch");
        assertClientId(input.clientId);
        assertUuid(input.revisionId, "revision");
        assertUuid(input.stateId, "state");
        if (!input.expectedGeneration) {
            throw new ServiceRecordEditConflictError("Revision document generation is required");
        }
        const enqueueJob = input.enqueueJob !== false;

        // Discover the owning case before taking the mutable state lock.  The
        // common writer order is case first, then document state; retrying a
        // provider-bound operation must follow that order as well so a stale
        // operation cannot strand itself in `pending` while another revision
        // becomes current. Internal contract/receipt resumes set
        // `enqueueJob: false`: they continue from the already-persisted
        // immutable snapshot and deliberately do not use the editor's job
        // dispatch context.
        const discoveredRows = await selectRevisionDocumentStateForBranch(context.tx, {
            branchId: input.branchId,
            revisionId: input.revisionId,
            stateId: input.stateId,
        });
        const discoveredRow = discoveredRows[0];
        if (!discoveredRow) return null;
        const isAuxiliaryOperation = discoveredRow.operation === "contract_period"
            || discoveredRow.operation === "receipt_refresh";
        const requiresOwnerCaseLock = enqueueJob
            && (isAuxiliaryOperation || discoveredRow.operation === "record_snapshot");
        if (requiresOwnerCaseLock) {
            const ownerCase = await selectRevisionGenerationCase(context.tx, {
                branchId: input.branchId,
                clientId: input.clientId,
                serviceRecordCaseId: discoveredRow.serviceRecordCaseId,
            });
            if (!ownerCase || ownerCase.currentRevisionId !== input.revisionId) {
                throw new ServiceRecordEditConflictError("Revision document revision is no longer current");
            }
        }

        const rows = await selectRevisionDocumentState(context.tx, {
            branchId: input.branchId,
            clientId: input.clientId,
            serviceRecordCaseId: discoveredRow.serviceRecordCaseId,
            revisionId: input.revisionId,
            stateId: input.stateId,
            generation: input.expectedGeneration,
            forUpdate: true,
        });
        const currentRow = rows[0];
        if (!currentRow) return null;
        const current = toRevisionDocumentState(currentRow);
        if (!canRetryRevisionDocumentState(currentRow)) return current;
        if (enqueueJob && isAuxiliaryOperation && !operationRevisionDispatchContext(current)) {
            // Validate all server-owned dispatch inputs before changing the
            // status.  A malformed legacy state must remain inspectable and
            // retryable according to its prior status rather than becoming a
            // pending row with no job or coordinator context.
            throw new ServiceRecordEditConflictError("Revision operation dispatch context is unavailable");
        }

        const snapshotRetryJob = enqueueJob && current.operation === "record_snapshot"
            ? await this.lockAndValidateRevisionSnapshotRetryJob(context.tx, current)
            : null;

        const updated = await rawStateQuery<RevisionDocumentStateRow[]>(context.tx, Prisma.sql`
            UPDATE "service_record_revision_document_state"
            SET step = 'retry_requested',
                status = 'pending',
                attempts = attempts + 1,
                next_attempt_at = NULL,
                last_error_code = NULL,
                version = version + 1,
                updated_at = now()
            WHERE id = ${input.stateId}::uuid
              AND branch_id = ${input.branchId}::uuid
              AND client_id = ${input.clientId}
              AND revision_id = ${input.revisionId}::uuid
              AND generation = ${input.expectedGeneration}
              AND version = ${current.version}
              AND status IN ('failed', 'manual_review')
              AND step NOT IN ('creating', 'sent', 'reconciling', 'unknown')
            RETURNING ${revisionDocumentStateColumns}
        `);
        const row = updated[0];
        const retried = row ? toRevisionDocumentState(row) : null;
        if (enqueueJob && retried
            && (retried.operation === "contract_period" || retried.operation === "receipt_refresh")) {
            const dispatchContext = operationRevisionDispatchContext(retried);
            if (!dispatchContext) {
                throw new ServiceRecordEditConflictError("Revision operation dispatch context is unavailable");
            }
            await this.enqueueRevisionOperationJob(
                context.tx,
                {
                    branchId: retried.branchId,
                    clientId: retried.clientId,
                },
                dispatchContext,
                { revisionId: retried.revisionId, revisionNumber: dispatchContext.revisionNumber },
                [{ operation: retried.operation, state: retried }],
            );
        }
        if (enqueueJob && retried && snapshotRetryJob) {
            const requeued = await rawStateQuery<Array<{ id: string }>>(context.tx, Prisma.sql`
                UPDATE "eformsign_document_job"
                SET status = 'queued',
                    active_key = ${snapshotRetryJob.scope.activeKey},
                    progress_step = 'queued',
                    next_attempt_at = now(),
                    last_error_code = NULL,
                    completed_at = NULL,
                    heartbeat_at = NULL,
                    lease_token = NULL,
                    updated_at = now()
                WHERE id = ${snapshotRetryJob.jobId}::uuid
                  AND branch_id = ${retried.branchId}::uuid
                  AND client_id = ${retried.clientId}
                  AND request_key = ${snapshotRetryJob.scope.requestKey}
                  AND document_id IS NULL
                  AND status IN ('failed', 'requires_attention')
                  AND COALESCE(progress_step, '') NOT IN (
                      'creating', 'sent', ${DISPATCH_AUTHORIZED_PROGRESS_STEP}, 'reconciling', 'unknown'
                  )
                RETURNING id
            `);
            if (requeued.length !== 1) {
                // Keep the state and job transition atomic.  A concurrent
                // worker or reconciliation update must not leave a pending
                // state without its original durable snapshot job.
                throw new ServiceRecordEditConflictError("Revision snapshot job changed before retry");
            }
        }
        return retried ?? current;
    }

    private async lockAndValidateRevisionSnapshotRetryJob(
        tx: Prisma.TransactionClient,
        state: ServiceRecordRevisionDocumentState,
    ): Promise<{ jobId: string; scope: RevisionSnapshotRetryJobScope }> {
        const scope = revisionSnapshotRetryJobScope(state);
        if (!scope || state.documentVersion === null
            || !Number.isInteger(state.documentVersion) || state.documentVersion < 1) {
            throw new ServiceRecordEditConflictError("Revision snapshot retry scope is unavailable");
        }

        const jobs = await rawStateQuery<RevisionSnapshotRetryJobRow[]>(tx, Prisma.sql`
            SELECT
                job.id,
                job.branch_id AS "branchId",
                job.client_id AS "clientId",
                job.document_id AS "documentId",
                job.job_type AS "jobType",
                job.source,
                job.status,
                job.request_key AS "requestKey",
                job.active_key AS "activeKey",
                job.payload,
                job.payload_fingerprint AS "payloadFingerprint",
                job.progress_step AS "progressStep"
            FROM "eformsign_document_job" AS job
            WHERE job.branch_id = ${state.branchId}::uuid
              AND job.client_id = ${state.clientId}
              AND job.request_key = ${scope.requestKey}
            FOR UPDATE
        `);
        const job = jobs[0];
        if (!job) {
            throw new ServiceRecordEditConflictError("Revision snapshot job is unavailable for retry");
        }
        assertRevisionSnapshotRetryJob(state, scope, job);
        return { jobId: job.id, scope };
    }

    async allocateServiceRecordRevisionDocumentVersion(
        input: AllocateServiceRecordRevisionDocumentVersionInput,
    ): Promise<number> {
        assertRevisionVersionInput(input);
        return this.prisma.$transaction((tx) => (
            this.allocateServiceRecordRevisionDocumentVersionInTransaction({ tx }, input)
        ));
    }

    async allocateServiceRecordRevisionDocumentVersionInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: AllocateServiceRecordRevisionDocumentVersionInput,
    ): Promise<number> {
        assertRevisionVersionInput(input);
        await lockRevisionDocumentTargets(context.tx, input);

        const ownerCase = await selectRevisionGenerationCase(context.tx, input);
        if (!ownerCase || ownerCase.currentRevisionId !== input.revisionId) {
            throw new ServiceRecordEditConflictError("Revision document case ownership changed");
        }
        const stateRows = await selectRevisionDocumentState(context.tx, {
            branchId: input.branchId,
            clientId: input.clientId,
            serviceRecordCaseId: input.serviceRecordCaseId,
            revisionId: input.revisionId,
            stateId: input.documentStateId,
            generation: input.generation,
            forUpdate: true,
        });
        const stateRow = stateRows[0];
        if (!stateRow || stateRow.operation !== "record_snapshot") {
            throw new ServiceRecordEditConflictError("Revision document state is unavailable");
        }
        const current = toRevisionDocumentState(stateRow);
        // A null expectation means the caller has not observed an allocation
        // yet.  Another transaction may have won while this one waited; that
        // is an idempotent replay of the same state generation.  A concrete
        // expectation remains a strict CAS guard.
        if (input.expectedDocumentVersion !== null
            && current.documentVersion !== input.expectedDocumentVersion) {
            throw new ServiceRecordEditConflictError("Revision document version changed while allocation was waiting");
        }
        if (current.documentVersion !== null) {
            await persistRevisionJobDocumentVersion(context.tx, input, current.documentVersion);
            return current.documentVersion;
        }

        const maxRows = await rawStateQuery<Array<{ maxVersion: number | bigint | null }>>(context.tx, Prisma.sql`
            SELECT GREATEST(
                COALESCE((
                    SELECT MAX(snapshot_version)
                    FROM "service_record_snapshot_chunk"
                    WHERE branch_id = ${input.branchId}::uuid
                      AND service_record_case_id = ${input.serviceRecordCaseId}::uuid
                ), 0),
                COALESCE((
                    SELECT MAX(snapshot_version)
                    FROM "eformsign_doc"
                    WHERE service_record_case_id = ${input.serviceRecordCaseId}::uuid
                      AND (branch_id = ${input.branchId}::uuid OR branch_id IS NULL)
                      AND document_kind = 'service_record_snapshot'
                ), 0),
                COALESCE((
                    SELECT MAX(document_version)
                    FROM "service_record_revision_document_state"
                    WHERE branch_id = ${input.branchId}::uuid
                      AND service_record_case_id = ${input.serviceRecordCaseId}::uuid
                      AND operation = 'record_snapshot'
                ), 0),
                COALESCE(${ownerCase.currentUsableDocumentVersion}, 0)
            ) AS "maxVersion"
        `);
        const rawMaxVersion = maxRows[0]?.maxVersion;
        const maxVersion = rawMaxVersion === null || rawMaxVersion === undefined
            ? 0
            : typeof rawMaxVersion === "bigint"
                ? Number(rawMaxVersion)
                : rawMaxVersion;
        if (!Number.isSafeInteger(maxVersion) || maxVersion < 0 || maxVersion >= 2_147_483_647) {
            throw new ServiceRecordEditConflictError("Revision document version cannot be allocated");
        }
        const nextVersion = maxVersion > 0 ? maxVersion + 1 : ownerCase.formVersion;
        if (!Number.isInteger(nextVersion) || nextVersion < 1 || nextVersion > 2_147_483_647) {
            throw new ServiceRecordEditConflictError("Revision document form version is invalid");
        }
        const updatedRows = await rawStateQuery<RevisionDocumentStateRow[]>(context.tx, Prisma.sql`
            UPDATE "service_record_revision_document_state"
            SET document_version = ${nextVersion},
                version = version + 1,
                updated_at = now()
            WHERE id = ${input.documentStateId}::uuid
              AND branch_id = ${input.branchId}::uuid
              AND client_id = ${input.clientId}
              AND service_record_case_id = ${input.serviceRecordCaseId}::uuid
              AND revision_id = ${input.revisionId}::uuid
              AND generation = ${input.generation}
              AND version = ${current.version}
              AND document_version IS NULL
            RETURNING ${revisionDocumentStateColumns}
        `);
        const updated = updatedRows[0];
        if (!updated) {
            throw new ServiceRecordEditConflictError("Revision document version allocation was lost");
        }
        await persistRevisionJobDocumentVersion(context.tx, input, nextVersion);
        return nextVersion;
    }

    async recordInitialFinalizationDocumentsCreated(
        input: PromoteServiceRecordRevisionSnapshotInput,
    ): Promise<boolean> {
        assertRevisionPromotionInput(input);
        return this.prisma.$transaction(
            (tx) => this.recordInitialFinalizationDocumentsCreatedInTransaction({ tx }, input),
            { maxWait: DOCUMENTS_CREATED_MAX_WAIT_MS, timeout: DOCUMENTS_CREATED_TIMEOUT_MS },
        );
    }

    async recordInitialFinalizationDocumentsCreatedInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: PromoteServiceRecordRevisionSnapshotInput,
        precondition?: "cancelled_after_dispatch",
    ): Promise<boolean> {
        assertRevisionPromotionInput(input);
        // Recovery already owns case -> state -> chunk/doc locks. Do not acquire
        // client/employee locks here, which would invert the lifecycle lock order.
        if (!precondition) await lockRevisionDocumentTargets(context.tx, input, true);
        const ownerCase = await selectRevisionGenerationCase(context.tx, input);
        if (!ownerCase || ownerCase.currentRevisionId !== input.revisionId
            || !["READY_TO_FINALIZE", "FINALIZATION_FAILED", "FINALIZING", "DOCUMENTS_CREATED"].includes(ownerCase.status)) {
            return false;
        }
        const stateRows = await selectRevisionDocumentState(context.tx, {
            branchId: input.branchId, clientId: input.clientId, serviceRecordCaseId: input.serviceRecordCaseId,
            revisionId: input.revisionId, stateId: input.documentStateId, generation: input.generation, forUpdate: true,
        });
        const state = stateRows[0];
        if (!state || state.operation !== "record_snapshot") return false;
        const current = toRevisionDocumentState(state);
        if (current.documentVersion !== input.documentVersion
            || !isInitialFinalizationWorkflowScopeForRevision(current.workflowScope, input.revisionId)) return false;
        const replay = current.status === "processing" && current.step === "documents_created"
            && ownerCase.status === "DOCUMENTS_CREATED";
        if (precondition === "cancelled_after_dispatch") {
            if (current.status !== "manual_review" || current.lastErrorCode !== "JOB_CANCELLED_AFTER_DISPATCH"
                || !["READY_TO_FINALIZE", "FINALIZATION_FAILED"].includes(ownerCase.status)) return false;
        } else if (!replay && (current.status !== "processing" || current.step !== "dispatch_authorized"
            || ownerCase.status === "DOCUMENTS_CREATED")) return false;
        const rows = await selectRevisionSnapshotChunks(context.tx, input);
        if (rows.length !== input.chunkCount) return false;
        const persistedIds = new Set<string>();
        const indexes = new Set<number>();
        for (const row of rows) {
            const tombstone = row.documentStatusType === "049" && row.documentClientId === null
                && row.documentCaseId === null && row.documentKind === null
                && row.documentSnapshotVersion === null && row.documentSnapshotChunkIndex === null;
            if (
                row.revisionId !== input.revisionId
                || row.snapshotVersion !== input.documentVersion
                || row.status !== "CREATED"
                || row.chunkCount !== input.chunkCount
                || !Number.isInteger(row.chunkIndex)
                || row.chunkIndex < 1
                || row.chunkIndex > input.chunkCount
                || indexes.has(row.chunkIndex)
                || !row.documentId
                || !row.storedDocumentId
                || row.documentId !== row.storedDocumentId
                || (row.documentRevisionId !== input.revisionId
                    && !(tombstone && row.documentRevisionId === null))
                || row.documentBranchId !== input.branchId
                || (!tombstone && (row.documentClientId !== input.clientId
                    || row.documentCaseId !== input.serviceRecordCaseId
                    || row.documentKind !== "service_record_snapshot"
                    || row.documentSnapshotVersion !== input.documentVersion
                    || row.documentSnapshotChunkIndex !== row.chunkIndex))
            ) return false;
            indexes.add(row.chunkIndex);
            persistedIds.add(row.documentId);
        }
        if (indexes.size !== input.chunkCount || persistedIds.size !== input.chunkCount) return false;
        const suppliedIds = new Set(input.documentIds);
        if (suppliedIds.size !== persistedIds.size || [...suppliedIds].some((id) => !persistedIds.has(id))) {
            return false;
        }

        if (replay) {
            for (const documentId of persistedIds) {
                await ServiceRecordLifecycleService.evaluateInitialSnapshotTerminalOutcomeInTransaction({ branchId: input.branchId, documentId }, context.tx);
            }
            return true;
        }
        const stateUpdated = await rawStateExecute(context.tx, Prisma.sql`
            UPDATE "service_record_revision_document_state"
            SET status = 'processing', step = 'documents_created', last_error_code = NULL,
                version = version + 1, updated_at = now()
            WHERE id = ${input.documentStateId}::uuid AND generation = ${input.generation}
              AND version = ${current.version}
        `);
        if (stateUpdated !== 1) throw new ServiceRecordEditConflictError("Initial documents-created state CAS lost");
        const caseUpdated = await rawStateExecute(context.tx, Prisma.sql`
            UPDATE "service_record_case"
            SET status = 'DOCUMENTS_CREATED', finalized_at = COALESCE(finalized_at, now()), next_attempt_at = NULL,
                last_error = NULL, version = version + 1, updated_at = now()
            WHERE id = ${input.serviceRecordCaseId}::uuid AND branch_id = ${input.branchId}::uuid
              AND client_id = ${input.clientId} AND current_revision_id = ${input.revisionId}::uuid
              AND status IN ('READY_TO_FINALIZE', 'FINALIZATION_FAILED', 'FINALIZING')
        `);
        if (caseUpdated !== 1) throw new ServiceRecordEditConflictError("Initial documents-created case CAS lost");
        await rawStateExecute(context.tx, Prisma.sql`
            UPDATE "service_record_token" SET active = false, revoked_at = now()
            WHERE service_record_case_id = ${input.serviceRecordCaseId}::uuid AND active = true
        `);
        await revokeRecordBundleMembers(context.tx, {
            branchId: input.branchId, caseId: input.serviceRecordCaseId,
        }, new Date());
        for (const documentId of persistedIds) {
            await ServiceRecordLifecycleService.evaluateInitialSnapshotTerminalOutcomeInTransaction({ branchId: input.branchId, documentId }, context.tx);
        }
        return true;
    }

    async promoteServiceRecordRevisionSnapshot(
        input: PromoteServiceRecordRevisionSnapshotInput,
    ): Promise<boolean> {
        assertRevisionPromotionInput(input);
        return this.prisma.$transaction((tx) => (
            this.promoteServiceRecordRevisionSnapshotInTransaction({ tx }, input)
        ));
    }

    async promoteServiceRecordRevisionSnapshotInTransaction(
        context: ServiceRecordEditTransactionContext,
        input: PromoteServiceRecordRevisionSnapshotInput,
    ): Promise<boolean> {
        assertRevisionPromotionInput(input);
        await lockRevisionDocumentTargets(context.tx, input);

        const ownerCase = await selectRevisionGenerationCase(context.tx, input);
        if (!ownerCase || ownerCase.currentRevisionId !== input.revisionId) return false;
        if (ownerCase.currentUsableRevisionId === input.revisionId) {
            if (ownerCase.currentUsableDocumentVersion !== null
                && ownerCase.currentUsableDocumentVersion !== input.documentVersion) return false;
        } else if (ownerCase.currentUsableRevisionId !== null) {
            // A newer current revision may replace an older usable revision,
            // but it cannot move the pointer backwards.  The case row is
            // already locked, so this comparison is the authoritative CAS
            // against the observed predecessor generation.
            if (ownerCase.currentUsableDocumentVersion === null
                || input.documentVersion <= ownerCase.currentUsableDocumentVersion) return false;
        } else if (ownerCase.currentUsableDocumentVersion !== null) {
            return false;
        }

        const revisionRows = await rawStateQuery<Array<{ revisionNumber: number }>>(context.tx, Prisma.sql`
            SELECT revision_number AS "revisionNumber"
            FROM "service_record_revision"
            WHERE branch_id = ${input.branchId}::uuid
              AND service_record_case_id = ${input.serviceRecordCaseId}::uuid
              AND id = ${input.revisionId}::uuid
            FOR UPDATE
        `);
        if (revisionRows[0]?.revisionNumber !== input.revisionNumber) return false;

        const stateRows = await selectRevisionDocumentState(context.tx, {
            branchId: input.branchId,
            clientId: input.clientId,
            serviceRecordCaseId: input.serviceRecordCaseId,
            revisionId: input.revisionId,
            stateId: input.documentStateId,
            generation: input.generation,
            forUpdate: true,
        });
        const stateRow = stateRows[0];
        if (!stateRow || stateRow.operation !== "record_snapshot") return false;
        const current = toRevisionDocumentState(stateRow);
        if (current.documentVersion !== input.documentVersion) return false;
        if (current.status === "completed") {
            return ownerCase.currentUsableRevisionId === input.revisionId
                && ownerCase.currentUsableDocumentVersion === input.documentVersion;
        }
        if (!(current.status === "pending"
            || current.status === "processing"
            || current.status === "capability_unverified")) return false;

        const rows = await selectRevisionSnapshotChunks(context.tx, input);
        if (rows.length !== input.chunkCount) return false;
        const persistedIds = new Set<string>();
        const indexes = new Set<number>();
        for (const row of rows) {
            if (
                row.revisionId !== input.revisionId
                || row.snapshotVersion !== input.documentVersion
                || row.status !== "CREATED"
                || row.chunkCount !== input.chunkCount
                || !Number.isInteger(row.chunkIndex)
                || row.chunkIndex < 1
                || row.chunkIndex > input.chunkCount
                || indexes.has(row.chunkIndex)
                || !row.documentId
                || !row.storedDocumentId
                || row.documentId !== row.storedDocumentId
                || row.documentRevisionId !== input.revisionId
                || row.documentBranchId !== input.branchId
                || row.documentClientId !== input.clientId
                || row.documentCaseId !== input.serviceRecordCaseId
                || row.documentKind !== "service_record_snapshot"
                || !["003", "012", "022", "032", "050", "062", "072", "092"]
                    .includes(normalizeEformsignStatusCode(row.documentStatusType))
                || row.documentSnapshotVersion !== input.documentVersion
                || row.documentSnapshotChunkIndex !== row.chunkIndex
            ) return false;
            indexes.add(row.chunkIndex);
            persistedIds.add(row.documentId);
        }
        if (indexes.size !== input.chunkCount || persistedIds.size !== input.chunkCount) return false;
        const suppliedIds = new Set(input.documentIds);
        if (suppliedIds.size !== persistedIds.size || [...suppliedIds].some((id) => !persistedIds.has(id))) {
            return false;
        }

        const pointerRows = await rawStateQuery<Array<{ id: string }>>(context.tx, Prisma.sql`
            UPDATE "service_record_case"
            SET current_usable_revision_id = ${input.revisionId}::uuid,
                current_usable_document_version = ${input.documentVersion},
                updated_at = now()
            WHERE branch_id = ${input.branchId}::uuid
              AND client_id = ${input.clientId}
              AND id = ${input.serviceRecordCaseId}::uuid
              AND current_revision_id = ${input.revisionId}::uuid
              AND (
                    current_usable_revision_id IS NULL
                    OR (
                        current_usable_revision_id = ${input.revisionId}::uuid
                        AND current_usable_document_version = ${input.documentVersion}
                    )
                    OR (
                        current_usable_revision_id IS NOT NULL
                        AND current_usable_revision_id <> ${input.revisionId}::uuid
                        AND current_usable_document_version IS NOT NULL
                        AND current_usable_document_version < ${input.documentVersion}
                    )
              )
            RETURNING id
        `);
        if (pointerRows.length !== 1) return false;

        const stateUpdated = await rawStateQuery<RevisionDocumentStateRow[]>(context.tx, Prisma.sql`
            UPDATE "service_record_revision_document_state"
            SET step = 'completed',
                status = 'completed',
                next_attempt_at = NULL,
                last_error_code = NULL,
                version = version + 1,
                updated_at = now()
            WHERE id = ${input.documentStateId}::uuid
              AND branch_id = ${input.branchId}::uuid
              AND client_id = ${input.clientId}
              AND service_record_case_id = ${input.serviceRecordCaseId}::uuid
              AND revision_id = ${input.revisionId}::uuid
              AND generation = ${input.generation}
              AND version = ${current.version}
              AND document_version = ${input.documentVersion}
            RETURNING ${revisionDocumentStateColumns}
        `);
        if (stateUpdated.length !== 1) {
            throw new ServiceRecordEditConflictError("Revision snapshot promotion lost its state CAS");
        }
        return true;
    }

    async confirmDraft(input: ServiceRecordEditConfirmInput): Promise<ServiceRecordEditConfirmResponse> {
        return this.prisma.$transaction((tx) => this.confirmDraftWithClient(tx, input), {
            maxWait: ADMIN_CONFIRM_MAX_WAIT_MS,
            timeout: ADMIN_CONFIRM_TIMEOUT_MS,
        });
    }

    async confirmOwnerJson(input: ServiceRecordOwnerJsonConfirmInput) {
        const { principal, clientId, caseId, idempotencyKey, requestFingerprint } = input;
        const { branchId, userId } = principal;
        const scope = JSON.stringify(["owner-service-record-json-v1", branchId, userId, idempotencyKey]);
        const draftId = ownerJsonDraftId(scope);
        const target = { clientId, caseId };
        try {
            return await this.prisma.$transaction(async (tx) => {
                await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`);
                const saved = await this.findDraftByIdWithClient(tx, branchId, draftId);
                let replay: ServiceRecordEditConfirmResponse | null = null;
                if (saved) {
                    replay = parseConfirmationResponse(saved.confirmationResponse);
                    if (saved.status !== "CONFIRMED" || saved.confirmedByUserId !== userId
                        || saved.confirmationIdempotencyKey !== draftId || saved.confirmationFingerprint !== requestFingerprint
                        || saved.serviceRecordCaseId !== caseId || replay?.status !== "confirmed"
                        || replay.caseId !== caseId || replay.clientId !== clientId || replay.draftId !== draftId) {
                        throw new ServiceRecordEditConflictError("The idempotency key was reused with different input");
                    }
                }

                const discovered = await this.loadSourceWithClient(tx, branchId, target);
                if (!discovered) throw new ServiceRecordEditNotFoundError();
                await this.lockConfirmSourceTargets(tx, branchId, discovered);
                const source = await this.loadSourceWithClient(tx, branchId, target);
                if (!source) throw new ServiceRecordEditNotFoundError();
                if (!sameSortedNumbers(confirmScheduleIds(discovered), confirmScheduleIds(source))
                    || !sameSortedNumbers(confirmEmployeeIds(discovered), confirmEmployeeIds(source))) {
                    throw new ServiceRecordEditConflictError("Service-record ownership changed while waiting for locks");
                }
                await this.lockOwnerJsonPrincipal(tx, principal);

                if (replay) return { confirmed: replay, replayed: true };

                if (await this.findActiveDraftWithClient(tx, branchId, caseId)) {
                    throw new ServiceRecordEditDraftConflictError("The service-record case has an active draft");
                }
                const activeEmployeeIds = await this.assertOwnerJsonDayScope(tx, source, principal, input.targets);
                const projectedFill = source.plannedSessions === null && input.targets.some(({ op, sessionIndex }) =>
                    op === "fill" && !source.sessions.some((day) => day.sessionIndex === sessionIndex));
                const draft = input.prepareDraft(source);
                await tx.service_record_edit_draft.create({
                    data: {
                        id: draftId,
                        branchId,
                        serviceRecordCaseId: caseId,
                        createdByUserId: userId,
                        updatedByUserId: userId,
                        sourceCaseVersion: draft.sourceCaseVersion,
                        sourceFingerprint: draft.sourceFingerprint,
                        sourceSnapshot: toPrismaJson(draft.sourceSnapshot),
                        changes: toPrismaJson(draft.changes ?? {}),
                        draftVersion: 1,
                        status: "ACTIVE",
                    },
                });
                const projectionCheck: { run?: () => Promise<void> } = {};
                const confirmed = await this.confirmDraftWithClient(tx, {
                    branchId,
                    draftId,
                    expectedDraftVersion: 1,
                    idempotencyKey: draftId,
                    requestFingerprint,
                    actorUserId: userId,
                    serviceRecordTemplateIds: input.serviceRecordTemplateIds,
                    prepare: async (snapshot) => {
                        const revisionQuery = { where: { id: 1 }, select: { revision: true } } as const;
                        const revision = (await tx.holiday_calendar_revision.findUnique(revisionQuery))?.revision ?? null;
                        if (projectedFill && revision === null) {
                            throw new ServiceRecordEditConflictError("The holiday calendar revision is unavailable");
                        }
                        const rows = await readHolidayCalendarRows(tx, branchId);
                        if (!projectedFill) {
                            const current = (await tx.holiday_calendar_revision.findUnique(revisionQuery))?.revision ?? null;
                            if (current !== revision) {
                                throw new ServiceRecordEditConflictError("The holiday calendar changed while being read");
                            }
                        }
                        const { plan, verifyInsertedProjection } = input.prepare(snapshot, { ...rows, revision: Number(revision ?? 0n) });
                        if (projectedFill) {
                            if (!verifyInsertedProjection || plan.newSessions.some((session) => !activeEmployeeIds.has(session.employeeId))) {
                                throw new ServiceRecordEditConflictError("The projected fill could not be verified");
                            }
                            projectionCheck.run = async () => {
                                const updated = await this.loadSourceWithClient(tx, branchId, target);
                                if (!updated) throw new ServiceRecordEditConflictError("The service-record source changed");
                                verifyInsertedProjection(updated);
                                // The existing revision row fences calendar writers through commit.
                                // NOWAIT keeps the editor's lock order free of new wait edges.
                                const current = await tx.$queryRaw<Array<{ revision: bigint }>>(Prisma.sql`
                                    SELECT revision FROM "holiday_calendar_revision" WHERE id = 1 FOR SHARE NOWAIT
                                `);
                                if (current[0]?.revision !== revision) {
                                    throw new ServiceRecordEditConflictError("The holiday calendar changed during the projected fill");
                                }
                            };
                        }
                        return plan;
                    },
                }, source);
                await projectionCheck.run?.();
                // The shared row locks fence mutable auth state through commit.
                // Check the time-dependent session expiry again after the writes.
                await this.lockOwnerJsonPrincipal(tx, principal);
                return { confirmed, replayed: false };
            }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        } catch (error) {
            if (isUniqueConstraintError(error) || (error instanceof Prisma.PrismaClientKnownRequestError
                && (error.code === "P2034" || (error.code === "P2010" && error.meta?.["code"] === "55P03")))) {
                throw new ServiceRecordEditConflictError("A concurrent write changed the service-record target");
            }
            throw error;
        }
    }

    private async lockOwnerJsonPrincipal(tx: Prisma.TransactionClient, principal: ServiceRecordOwnerWritePrincipal) {
        // These auth rows are outside the editor's lock hierarchy. NOWAIT avoids
        // adding a wait edge to a branch or session update coupled to another write.
        const active = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT s.id
            FROM "auth_session" s
            JOIN "user" u ON u.id = s.user_id
            JOIN "branch" b ON b.id = s.selected_branch_id
            WHERE s.id = ${principal.sessionId}::uuid
              AND u.id = ${principal.userId}::uuid
              AND b.id = ${principal.branchId}::uuid
              AND b.is_active = true AND u.role = 'owner'
              AND u.token_version = ${principal.tokenVersion}
              AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
            FOR SHARE OF s, u, b NOWAIT
        `);
        if (active.length !== 1) throw new ServiceRecordOwnerWriteAccessDeniedError();
    }

    private async assertOwnerJsonDayScope(
        tx: Prisma.TransactionClient,
        source: ServiceRecordEditSource,
        { branchId }: ServiceRecordOwnerWritePrincipal,
        targets: ServiceRecordOwnerJsonConfirmInput["targets"],
    ): Promise<ReadonlySet<number>> {
        const scheduleIds = confirmScheduleIds(source);
        const employeeIds = confirmEmployeeIds(source);
        if (!scheduleIds.length || !employeeIds.length) throw new ServiceRecordEditConflictError();
        const employees = await tx.employee.findMany({
            where: { branchId, id: { in: employeeIds } },
            select: { id: true, deletedAt: true },
        });
        if (employees.length !== employeeIds.length) throw new ServiceRecordEditConflictError();

        // A legacy day can still hang off a locked schedule rather than this
        // case. It must not be mistaken for an empty slot or a second record.
        const indexes = targets.map(({ sessionIndex }) => sessionIndex);
        const dates = targets.map(({ serviceDate }) => Prisma.sql`${serviceDate}::date`);
        const fills = targets.filter(({ op }) => op === "fill").map(({ sessionIndex }) => sessionIndex);
        const collisions = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT id FROM "service_record_day"
            WHERE (service_record_case_id IS DISTINCT FROM ${source.caseId}::uuid
                AND schedule_id IN (${Prisma.join(scheduleIds)})
                AND (service_date IN (${Prisma.join(dates)}) OR session_index IN (${Prisma.join(indexes)})))
            ${fills.length ? Prisma.sql`OR (service_record_case_id = ${source.caseId}::uuid
                AND case_session_index IN (${Prisma.join(fills)}) AND period_mismatch_kept_at IS NOT NULL)` : Prisma.empty}
            LIMIT 1
        `);
        if (collisions.length) throw new ServiceRecordEditConflictError("A legacy service-record row conflicts with a target");
        return new Set(employees.filter((employee) => employee.deletedAt === null).map((employee) => employee.id));
    }

    private async confirmDraftWithClient(
        tx: Prisma.TransactionClient,
        input: Omit<ServiceRecordEditConfirmInput, "previewId">,
        lockedSource?: ServiceRecordEditSource,
    ): Promise<ServiceRecordEditConfirmResponse> {
        const reportStage = (stage: ServiceRecordEditConfirmStage) => {
            try {
                input.onStage?.(stage);
            } catch {
                // Diagnostics must not interrupt confirmation.
            }
        };
        const contentOnly = lockedSource !== undefined;
        // Discovery is branch-scoped and intentionally happens before the
        // common lock sequence. A confirmed row can replay without reading
        // mutable case/provider state at all.
        const discovered = await this.findDraftByIdWithClient(tx, input.branchId, input.draftId);
        if (!discovered) throw new ServiceRecordEditNotFoundError();
        reportStage("draft-found");
        if (discovered.status === "CONFIRMED") {
            if (discovered.confirmationIdempotencyKey !== input.idempotencyKey) {
                throw new ServiceRecordEditDraftConflictError("The service-record draft is already confirmed");
            }
            if (discovered.confirmationFingerprint !== input.requestFingerprint) {
                throw new ServiceRecordEditDraftConflictError("The confirmation idempotency key was reused with different input");
            }
            const replay = parseConfirmationResponse(discovered.confirmationResponse);
            if (!replay) throw new ServiceRecordEditConflictError("The stored confirmation result is invalid");
            return replay;
        }
        if (discovered.status !== "ACTIVE") {
            throw new ServiceRecordEditDraftConflictError("The service-record draft is already closed");
        }

        const discoveredSource = lockedSource ?? await this.loadSourceWithClient(
            tx,
            input.branchId,
            { caseId: discovered.serviceRecordCaseId, writable: true },
        );
        if (!discoveredSource) throw new ServiceRecordEditNotFoundError();
        reportStage("source-loaded");
        const householdLockSet = !contentOnly && discoveredSource.sharedHousehold === true
            ? await this.discoverHouseholdLockSet(tx, input.branchId, discoveredSource.client.id)
            : undefined;
        if (!contentOnly) await this.lockConfirmSourceTargets(tx, input.branchId, discoveredSource, householdLockSet);
        reportStage("source-locked");
        const { terminalInitialReady, siblings: siblingDocumentChecks } = await this.lockConfirmDraftTargets(
            tx, input.branchId, discoveredSource, input.draftId, householdLockSet,
        );
        reportStage("draft-locked");
        const cutoff = await readServiceRecordCutoff(tx);
        const createdAtByCaseId = cutoff ? new Map((await tx.$queryRaw<Array<{ id: string; createdAt: Date }>>(Prisma.sql`
            SELECT id, created_at AS "createdAt"
            FROM service_record_case
            WHERE id = ANY(${householdLockSet?.caseIds ?? [discoveredSource.caseId]}::uuid[])
        `)).map(({ id, createdAt }) => [id, createdAt])) : null;
        const isNewCase = (caseId: string) => {
            if (!cutoff) return false;
            const createdAt = createdAtByCaseId?.get(caseId);
            if (!createdAt) throw new ServiceRecordEditConflictError();
            return createdAt >= cutoff;
        };

        // The parent/case/employee locks serialize all cooperating writers.
        // Re-read every business row after those locks and reject a writer
        // that changed ownership while it was waiting instead of acquiring a
        // second, potentially inverted lock set.
        const draft = await this.findDraftByIdWithClient(tx, input.branchId, input.draftId);
        if (!draft) throw new ServiceRecordEditNotFoundError();
        if (draft.status !== "ACTIVE") {
            if (
                draft.status === "CONFIRMED"
                && draft.confirmationIdempotencyKey === input.idempotencyKey
                && draft.confirmationFingerprint === input.requestFingerprint
            ) {
                const replay = parseConfirmationResponse(draft.confirmationResponse);
                if (replay) return replay;
            }
            throw new ServiceRecordEditDraftConflictError("The service-record draft is already closed");
        }
        if (draft.draftVersion !== input.expectedDraftVersion) {
            throw new ServiceRecordEditDraftConflictError();
        }
        const source = lockedSource ?? await this.loadSourceWithClient(tx, input.branchId, { caseId: draft.serviceRecordCaseId, writable: true });
        if (!source) throw new ServiceRecordEditNotFoundError();
        reportStage("source-reloaded");
        const ownershipChanged = "Service-record ownership changed while confirmation was waiting";
        if (
            source.client.id !== discoveredSource.client.id
            || source.caseId !== discoveredSource.caseId
            || !sameSortedNumbers(
                source.assignments.map((assignment) => assignment.scheduleId).filter((id): id is number => id !== null),
                discoveredSource.assignments.map((assignment) => assignment.scheduleId).filter((id): id is number => id !== null),
            )
            || !sameSortedNumbers(
                source.assignments.map((assignment) => assignment.employeeId).filter((id): id is number => id !== null),
                discoveredSource.assignments.map((assignment) => assignment.employeeId).filter((id): id is number => id !== null),
            )
        ) {
            throw new ServiceRecordEditConflictError(ownershipChanged);
        }
        if (!contentOnly) {
            if ((source.sharedHousehold === true) !== (discoveredSource.sharedHousehold === true)) {
                throw new ServiceRecordEditConflictError(ownershipChanged);
            }
            if (householdLockSet) {
                const { caseIds, employeeIds } = await this.discoverHouseholdLockSet(tx, input.branchId, source.client.id);
                if (caseIds.length !== householdLockSet.caseIds.length
                    || caseIds.some((id, index) => id !== householdLockSet.caseIds[index])
                    || !sameSortedNumbers(employeeIds, householdLockSet.employeeIds)) {
                    throw new ServiceRecordEditConflictError(ownershipChanged);
                }
            }
        }
        const household = contentOnly ? undefined : await this.loadHouseholdSnapshot(tx, input.branchId, source);

        // Provider/document facts are captured after the common document locks
        // and the fresh source reread.  They stay private to the confirm
        // planner; public editor/draft projections never expose detail JSON or
        // receipt token metadata.  A failed observation remains explicitly
        // unknown so auxiliary operations fail closed.
        const revisionFactsSource = await loadRevisionFactsSource(
            tx,
            input.branchId,
            source,
            new Set(input.serviceRecordTemplateIds ?? []),
        );
        reportStage("facts-loaded");
        const snapshot: ServiceRecordEditConfirmSnapshot = {
            draft,
            source,
            revisionFactsSource,
            ...(household ? { household } : {}),
        };
        const plan = await input.prepare(snapshot);
        reportStage("plan-prepared");
        if (plan.caseId !== source.caseId || plan.clientId !== source.client.id) {
            throw new ServiceRecordEditConflictError("Confirmation plan does not match the locked source");
        }
        if (!/^[0-9a-f]{64}$/i.test(plan.sourceFingerprint)) {
            throw new ServiceRecordEditConflictError("Confirmation plan source fingerprint is invalid");
        }
        if (contentOnly && (plan.status !== "confirmed" || !plan.revision || plan.clientServiceDays
            || plan.materializedPlannedSessions || plan.finalizationDueAt || plan.tokenExpiryMode || plan.household)) {
            throw new ServiceRecordEditConflictError("Owner JSON confirmation requires a content-only revision");
        } else if (plan.household) {
            const lockedParticipantIds = household?.editedParticipates === true
                ? [source.caseId, ...household.participants.map(({ source: sibling }) => sibling.caseId)].sort()
                : [];
            const plannedParticipantIds = plan.household.participants.map(({ caseId }) => caseId).sort();
            const lockedScheduleIds = new Set(confirmScheduleIds(source));
            if (household?.editedParticipates !== true
                || plan.status !== "confirmed"
                || plannedParticipantIds.length !== lockedParticipantIds.length
                || plannedParticipantIds.some((id, index) => id !== lockedParticipantIds[index])
                || plan.household.schedules.some(({ scheduleId }) => !lockedScheduleIds.has(scheduleId))) {
                throw new ServiceRecordEditConflictError("Confirmation plan does not match the locked source");
            }
        }
        assertFutureSessionPlan(plan, source);
        const participants = plan.household
            ? [...plan.household.participants].sort((a, b) => a.caseId.localeCompare(b.caseId)).map((participant) => {
                const stored = participant.caseId === source.caseId ? source
                    : snapshot.household?.participants.find(({ source: sibling }) => sibling.caseId === participant.caseId)?.source;
                if (!stored) throw new ServiceRecordEditConflictError();
                return { participant, stored };
            })
            : [];
        const siblingTargets = new Map<string, ConfirmCaseTarget>();
        for (const { participant, stored } of participants) {
            if (!participant.casePlan) continue;
            assertSiblingCasePlan(input.branchId, source, stored, participant, participant.casePlan);
            siblingTargets.set(stored.caseId, { branchId: input.branchId, source: stored, plan: participant.casePlan, contentOnly });
        }
        for (const caseId of siblingTargets.keys()) {
            const unresolved = siblingDocumentChecks.get(caseId)?.unresolved;
            if (unresolved) throw unresolvedRevisionDocumentState(unresolved.row, unresolved.reason);
        }
        const readySiblingInitials = new Set<string>();
        for (const caseId of siblingTargets.keys()) {
            for (const revisionId of siblingDocumentChecks.get(caseId)?.readyRevisionIds ?? []) {
                // Readiness has already taken these row locks, before the client job lock.
                const readiness = await releaseTerminalInitialFinalizationKey(tx, caseId, revisionId);
                if (readiness.ready) readySiblingInitials.add(caseId);
            }
        }

        const now = new Date();
        let revision: ServiceRecordRevision | null = null;
        let caseVersion = source.caseVersion;
        const documentStatus = plan.status === "no_changes" || isNewCase(source.caseId) ? "not_required" : plan.documentStatus;
        const contractEndDateScope = {
            branchId: input.branchId, clientId: source.client.id, previousEndDate: source.client.endDate,
        };
        if (plan.clientServiceDays) {
            // The toggles are a client setting, not part of the service record: a
            // toggle-only save has no revision or document, so this write sits
            // outside the confirmed branch (still inside this transaction).
            await tx.client.updateMany({
                where: { id: source.client.id, branchId: input.branchId },
                data: {
                    allowSaturdayService: plan.clientServiceDays.saturday,
                    allowSundayService: plan.clientServiceDays.sunday,
                    allowHolidayService: plan.clientServiceDays.holiday,
                },
            });
            if (plan.materializedPlannedSessions && plan.status === "no_changes") {
                // A legacy case derives its dates on read, so the new toggles would re-project
                // the dates the admin kept. Store that vector, and move the stored end dates to
                // its last date where they differ. No revision, document or start-date change.
                const materialized = plan.materializedPlannedSessions;
                const latched = await readClientRecordCompletionLatch(tx, { branchId: input.branchId, clientId: source.client.id });
                const materializedEnd = latched ? null : dateValue(materialized.endDate);
                const materializedCase = await tx.service_record_case.update({
                    where: { id: source.caseId },
                    data: {
                        plannedSessions: toPrismaJson(materialized.plannedSessions),
                        ...(materializedEnd && materialized.endDate !== source.endDate
                            ? {
                                endDate: materializedEnd,
                                ...(plan.finalizationDueAt ? { finalizationDueAt: new Date(plan.finalizationDueAt) } : {}),
                            }
                            : {}),
                        version: { increment: 1 },
                    },
                    select: { version: true },
                });
                caseVersion = materializedCase.version;
                if (materializedEnd) {
                    const caseEndMoves = materialized.endDate !== source.endDate;
                    const clientEndMoves = materialized.endDate !== source.client.endDate;
                    if (clientEndMoves) {
                        await tx.client.updateMany({
                            where: { id: source.client.id, branchId: input.branchId },
                            data: { endDate: materializedEnd },
                        });
                        await enqueueContractEndDateSync(tx, contractEndDateScope);
                    }
                    // Reset the link expiry only when an end date really moves. A toggle that keeps
                    // the dates must not lower a link that was re-sent later and already expires
                    // further out (never claw a later-reissued token back).
                    if (caseEndMoves || clientEndMoves) {
                        const expiresAt = getServiceRecordTokenExpiresAt(materializedEnd);
                        await tx.service_record_token.updateMany({
                            where: {
                                branchId: input.branchId,
                                serviceRecordCaseId: source.caseId,
                                active: true,
                                revokedAt: null,
                                expiresAt: { not: expiresAt },
                            },
                            data: { expiresAt },
                        });
                        await setRecordBundleMemberExpiry(tx, {
                            branchId: input.branchId, clientId: source.client.id, caseId: source.caseId,
                            expiresAt: { not: expiresAt },
                        }, expiresAt);
                    }
                }
            }
        }
        if (plan.status === "no_changes" && plan.tokenExpiryMode === "raise_only" && plan.endDate) {
            // A resume replan can find every date, owner and due time already right while the incoming
            // caregiver's link still expires on the old end date. The raise is idempotent (it only
            // matches a token that expires earlier) and is not a business change: no revision, no
            // document, no case version bump. It shares this transaction with the draft closure.
            await writeActiveTokenExpiry(tx, input.branchId, source.client.id, source.caseId, plan.endDate, "raise_only");
        }
        const siblings: NonNullable<ServiceRecordEditConfirmResponse["siblings"]> = [];
        if (plan.status === "confirmed") {
            const householdPlan = plan.household;
            type Period = { startDate: string; endDate: string };
            const overlaps = (a: Period, b: Period) => a.startDate <= b.endDate && b.startDate <= a.endDate;
            for (const { participant, stored } of participants) {
                const storedAssignments = new Map(stored.assignments.map((row) => [row.id, row]));
                const rows = participant.assignments.map((after) => {
                    const before = storedAssignments.get(after.assignmentId);
                    if (!before) throw new ServiceRecordEditConflictError();
                    return { before, after };
                });
                const newlyOverlaps = rows.some((left, index) => rows.slice(index + 1).some((right) =>
                    overlaps(left.after, right.after) && !overlaps(left.before, right.before)));
                if (newlyOverlaps) {
                    throw new ConflictException({
                        ...codeOnlyProblemBody("REQUEST_CONFLICT"),
                        blockingReasons: [{
                            code: "HOUSEHOLD_SIBLING_BLOCKED",
                            message: "A record of this household cannot follow this change",
                            ...(stored.caseId !== source.caseId ? { record: { caseId: stored.caseId, babyName: stored.header.babyName } } : {}),
                        }],
                    });
                }
            }
            const target: ConfirmCaseTarget = { branchId: input.branchId, source, plan, contentOnly };
            const siblingWrites: Array<{ target: ConfirmCaseTarget; revision: ServiceRecordRevision | null; caseVersion: number }> = [];
            ({ revision, caseVersion } = await this.applyCasePlanRevision(tx, target, {
                period: { startDate: plan.startDate, endDate: plan.endDate },
                header: plan.header,
                finalizationDueAt: plan.finalizationDueAt,
                terminalInitialReady,
                now,
            }));

            if (householdPlan) {
                const scheduleWrites = householdPlan.schedules.filter(({ datesChanged }) => datesChanged)
                    .sort((a, b) => a.scheduleId - b.scheduleId)
                    .map(({ scheduleId, startDate, endDate }) => ({
                        scheduleId, startDate: dateValue(startDate)!, endDate: dateValue(endDate)!,
                    }));
                for (const { scheduleId, startDate, endDate } of scheduleWrites) {
                    const written = await tx.employee_schedule.updateMany({
                        where: { id: scheduleId, branchId: input.branchId, clientId: source.client.id },
                        data: { startDate, endDate },
                    });
                    if (written.count !== 1) throw new ServiceRecordEditConflictError();
                }
                // Compare against every other schedule's planned period, not its old dates.
                for (const { scheduleId, startDate, endDate } of scheduleWrites) {
                    const schedule = source.assignments.find((row) => row.scheduleId === scheduleId);
                    if (!schedule || schedule.primaryEmployeeId === null) throw new ServiceRecordEditConflictError();
                    await assertNoActiveEmployeeScheduleOverlap(tx, {
                        branchId: input.branchId,
                        clientId: source.client.id,
                        primaryEmployeeId: schedule.primaryEmployeeId,
                        secondaryEmployeeId: schedule.secondaryEmployeeId,
                        startDate,
                        endDate,
                        replaced: schedule.replaced,
                        excludeScheduleId: scheduleId,
                    });
                }
                if (householdPlan.clientDatesChanged) {
                    const where = { id: source.client.id, branchId: input.branchId };
                    const client = await tx.client.findFirst({ where, select: { serviceStatus: true, bookingConfirmedAt: true } });
                    if (!client) throw new ServiceRecordEditConflictError();
                    const startDate = dateValue(householdPlan.startDate);
                    const endDate = dateValue(householdPlan.endDate);
                    const written = await tx.client.updateMany({
                        where,
                        data: {
                            startDate,
                            endDate,
                            serviceStatus: await loadClientServiceStatus(tx, input.branchId, source.client.id, {
                                ...client, startDate, endDate,
                            }, now),
                        },
                    });
                    if (written.count !== 1) throw new ServiceRecordEditConflictError();
                    if (householdPlan.endDate !== source.client.endDate) {
                        await enqueueContractEndDateSync(tx, contractEndDateScope);
                    }
                }
                for (const { participant, stored } of participants) {
                    if (stored.caseId === source.caseId) continue;
                    const { caseId, startDate, endDate, finalizationDueAt, materializedPlannedSessions } = participant;
                    const siblingTarget = siblingTargets.get(caseId);
                    if (siblingTarget) {
                        const written = await this.applyCasePlanRevision(tx, siblingTarget, {
                            period: participant,
                            finalizationDueAt,
                            terminalInitialReady: readySiblingInitials.has(caseId),
                            now,
                        });
                        siblingWrites.push({ target: siblingTarget, ...written });
                        siblings.push({
                            caseId,
                            caseVersion: written.caseVersion,
                            revisionId: written.revision?.id ?? null,
                            revisionNumber: written.revision?.revisionNumber ?? null,
                            documentStatus: isNewCase(caseId) ? "not_required" : siblingTarget.plan.documentStatus,
                        });
                        continue;
                    }
                    if (startDate === stored.startDate && endDate === stored.endDate && materializedPlannedSessions === undefined) continue;
                    const written = await tx.service_record_case.updateMany({
                        where: { id: caseId, branchId: input.branchId, clientId: source.client.id, version: stored.caseVersion },
                        data: {
                            startDate: dateValue(startDate),
                            endDate: dateValue(endDate),
                            ...(finalizationDueAt !== undefined ? { finalizationDueAt: new Date(finalizationDueAt) } : {}),
                            ...(materializedPlannedSessions !== undefined ? {
                                plannedSessions: materializedPlannedSessions === null ? Prisma.JsonNull : toPrismaJson(materializedPlannedSessions),
                            } : {}),
                            version: { increment: 1 },
                        },
                    });
                    if (written.count !== 1) throw new ServiceRecordEditConflictError();
                    siblings.push({ caseId, caseVersion: stored.caseVersion + 1, revisionId: null, revisionNumber: null, documentStatus: "not_required" });
                }
            }
            if (!contentOnly && !source.sharedHousehold) {
                await tx.client.updateMany({
                    where: { id: source.client.id, branchId: input.branchId },
                    data: {
                        startDate: dateValue(plan.startDate),
                        endDate: dateValue(plan.endDate),
                    },
                });
                if (plan.endDate !== source.client.endDate) {
                    await enqueueContractEndDateSync(tx, contractEndDateScope);
                }
            }
            await this.applyCasePlanDays(tx, target);
            for (const { target } of siblingWrites) await this.applyCasePlanDays(tx, target);
            for (const { participant } of participants) {
                for (const { assignmentId, startDate, endDate, datesChanged } of participant.assignments) {
                    if (!datesChanged) continue;
                    const written = await tx.service_record_assignment.updateMany({
                        where: { id: assignmentId, branchId: input.branchId, serviceRecordCaseId: participant.caseId },
                        data: { startDate: dateValue(startDate)!, endDate: dateValue(endDate)! },
                    });
                    if (written.count !== 1) throw new ServiceRecordEditConflictError();
                }
            }
            for (const assignment of householdPlan ? [] : plan.assignments) {
                // An assignment whose two tables already hold the computed dates is emitted for
                // message automation only; otherwise both tables are re-synced to those dates.
                if (contentOnly || assignment.datesChanged === false) continue;
                if (assignment.assignmentId) {
                    await tx.service_record_assignment.updateMany({
                        where: { id: assignment.assignmentId, branchId: input.branchId, serviceRecordCaseId: source.caseId },
                        data: {
                            ...(dateValue(assignment.startDate) ? { startDate: dateValue(assignment.startDate)! } : {}),
                            ...(dateValue(assignment.endDate) ? { endDate: dateValue(assignment.endDate)! } : {}),
                        },
                    });
                }
                if (assignment.scheduleId !== null && !source.sharedHousehold) {
                    await tx.employee_schedule.updateMany({
                        where: { id: assignment.scheduleId, branchId: input.branchId },
                        data: {
                            ...(dateValue(assignment.startDate) ? { startDate: dateValue(assignment.startDate)! } : {}),
                            ...(dateValue(assignment.endDate) ? { endDate: dateValue(assignment.endDate)! } : {}),
                        },
                    });
                }
            }
            if (!contentOnly && plan.endDate) {
                await writeActiveTokenExpiry(tx, input.branchId, source.client.id, source.caseId, plan.endDate, plan.tokenExpiryMode);
            }
            if (householdPlan) {
                for (const { participant, stored } of participants) {
                    if (stored.caseId !== source.caseId && participant.endDate !== stored.endDate) {
                        await writeActiveTokenExpiry(tx, input.branchId, source.client.id, stored.caseId, householdPlan.endDate, plan.tokenExpiryMode);
                    }
                }
            }
            reportStage("rows-written");
            const jobs = [plan.documentJob, ...siblingWrites.map(({ target }) => target.plan.documentJob)]
                .filter((job) => job != null);
            if (jobs.length > 0) {
                // The planner emits an explicit boolean.  Only an observed
                // `false` is safe to narrow: malformed/legacy plans retain
                // the historical broad fence rather than silently leaving
                // unrelated work active.
                const supersessionScope = jobs.some(({ payload }) => payload["periodChanged"] !== false)
                    ? "all"
                    : "revision_generation";
                await this.invalidateSupersededJobs(
                    tx,
                    input.branchId,
                    source.caseId,
                    source.client.id,
                    supersessionScope,
                );
            }
            await this.applyCasePlanDocuments(tx, target, { revision, caseVersion, actorUserId: input.actorUserId, isNewCase: isNewCase(source.caseId) });
            for (const { target, revision, caseVersion } of siblingWrites) {
                await this.applyCasePlanDocuments(tx, target, {
                    revision, caseVersion, actorUserId: input.actorUserId, isNewCase: isNewCase(target.source.caseId),
                });
            }
            reportStage("documents-prepared");
        }

        if (!contentOnly && (!source.sharedHousehold || plan.household)) {
            await this.persistReevaluationIntents(tx, input.branchId, source, plan, `${input.draftId}:${draft.draftVersion}`, now);
        }

        const response: ServiceRecordEditConfirmResponse = {
            status: plan.status,
            caseId: source.caseId,
            clientId: source.client.id,
            draftId: input.draftId,
            draftVersion: draft.draftVersion + 1,
            caseVersion,
            revisionId: revision?.id ?? null,
            revisionNumber: revision?.revisionNumber ?? null,
            documentStatus,
            confirmedAt: now.toISOString(),
            ...(siblings.length > 0 ? { siblings } : {}),
        };
        const persisted = await tx.service_record_edit_draft.updateMany({
            where: {
                id: input.draftId,
                branchId: input.branchId,
                serviceRecordCaseId: source.caseId,
                status: "ACTIVE",
                draftVersion: input.expectedDraftVersion,
            },
            data: {
                status: "CONFIRMED",
                confirmedByUserId: input.actorUserId,
                confirmedAt: now,
                confirmationIdempotencyKey: input.idempotencyKey,
                confirmationFingerprint: input.requestFingerprint,
                confirmationResponse: toPrismaJson(jsonValueForConfirmation(response)),
                updatedByUserId: input.actorUserId,
                draftVersion: { increment: 1 },
            },
        });
        if (persisted.count !== 1) throw new ServiceRecordEditDraftConflictError();
        reportStage("finished");
        return response;
    }

    private async applyCasePlanRevision(
        tx: Prisma.TransactionClient,
        target: ConfirmCaseTarget,
        { period, header, finalizationDueAt, terminalInitialReady, now }: {
            period: Pick<ServiceRecordEditConfirmPlan, "startDate" | "endDate">;
            header?: ServiceRecordEditSource["header"];
            finalizationDueAt?: string;
            terminalInitialReady: boolean;
            now: Date;
        },
    ): Promise<{ revision: ServiceRecordRevision | null; caseVersion: number }> {
        const { branchId, source, plan, contentOnly } = target;
        const revision = plan.revision ? await this.appendRevisionWithClient(tx, plan.revision) : null;
        const caseUpdate = await tx.service_record_case.update({
            where: {
                id: source.caseId,
                ...(contentOnly ? { branchId, clientId: source.client.id, version: source.caseVersion } : {}),
            },
            data: {
                ...(!contentOnly ? {
                    startDate: dateValue(period.startDate),
                    endDate: dateValue(period.endDate),
                    requiredSessionCount: plan.requiredSessionCount,
                    plannedSessions: plan.plannedSessions === null ? Prisma.JsonNull : toPrismaJson(plan.plannedSessions),
                    ...(header ? {
                        momName: header.momName,
                        momBirth: header.momBirth,
                        babyName: header.babyName,
                        babyBirth: header.babyBirth,
                        deliveryType: header.deliveryType,
                        babyWeight: header.babyWeight,
                    } : {}),
                    ...(finalizationDueAt ? { finalizationDueAt: new Date(finalizationDueAt) } : {}),
                } : {}),
                ...(revision ? { currentRevisionId: revision.id } : {}),
                // Terminal INITIAL failures have no retry time. Make the new revision due
                // for the scheduler in the same write that installs it.
                ...(revision && terminalInitialReady && source.caseLifecycle.status === "FINALIZATION_FAILED"
                    ? { nextAttemptAt: now }
                    : {}),
                version: { increment: 1 },
            },
            select: { version: true },
        });
        return { revision, caseVersion: caseUpdate.version };
    }

    private async applyCasePlanDays(tx: Prisma.TransactionClient, target: ConfirmCaseTarget): Promise<void> {
        const { branchId, source, plan, contentOnly } = target;
        for (const session of plan.sessions) {
            const written = await tx.service_record_day.updateMany({
                where: { id: session.sourceRowId, branchId, serviceRecordCaseId: source.caseId },
                data: {
                    ...(!contentOnly ? {
                        serviceDate: dateValue(session.serviceDate) ?? undefined,
                        ...(session.serviceDate && source.sessions.find((row) => row.sourceRowId === session.sourceRowId)?.serviceDate !== session.serviceDate
                            ? { periodMismatchKeptAt: null } : {}),
                        paymentConfirmed: session.paymentConfirmed,
                    } : {}),
                    answers: toPrismaJson(session.answers),
                    etcService: session.etcService,
                    notes: session.notes,
                },
            });
            if (written.count !== 1) throw new ServiceRecordEditConflictError();
        }
        for (const session of plan.newSessions) {
            const serviceDate = dateValue(session.serviceDate);
            if (!serviceDate) {
                throw new ServiceRecordEditConflictError("Future session service date is invalid");
            }
            await tx.service_record_day.create({
                data: {
                    id: session.sourceRowId,
                    branchId,
                    scheduleId: session.scheduleId,
                    serviceRecordCaseId: source.caseId,
                    caseSessionIndex: session.sessionIndex,
                    employeeId: session.employeeId,
                    employeeNameSnapshot: session.employeeNameSnapshot,
                    formVersion: session.formVersion,
                    sessionIndex: session.sessionIndex,
                    serviceDate,
                    answers: toPrismaJson(session.answers),
                    etcService: session.etcService,
                    notes: session.notes,
                    paymentConfirmed: session.paymentConfirmed,
                    momApproval: null,
                    clientSignature: null,
                    clientSignedAt: null,
                    locked: false,
                    submittedAt: null,
                },
            });
        }
    }

    private async applyCasePlanDocuments(
        tx: Prisma.TransactionClient,
        target: ConfirmCaseTarget,
        { revision, caseVersion, actorUserId, isNewCase }: {
            revision: ServiceRecordRevision | null;
            caseVersion: number;
            actorUserId: ServiceRecordEditConfirmInput["actorUserId"];
            isNewCase: boolean;
        },
    ): Promise<void> {
        const { branchId, source, plan } = target;
        if (!isNewCase && revision && plan.documentJob && plan.dispatchContext) {
            const generation = randomUUID();
            const documentState = await this.createRevisionDocumentStateInTransaction({ tx }, {
                branchId,
                clientId: source.client.id,
                serviceRecordCaseId: source.caseId,
                revisionId: revision.id,
                operation: "record_snapshot",
                generation,
                immutableInput: revision.payload,
                inputFingerprint: jsonFingerprint(revision.payload),
                workflowScope: {
                    requestKey: plan.documentJob.requestKey,
                    activeKey: plan.documentJob.activeKey,
                    caseVersion,
                    formVersion: source.formVersion,
                },
                step: plan.documentStatus === "waiting_for_completion"
                    ? "waiting_for_completion"
                    : "capability_unverified",
                status: plan.documentStatus === "waiting_for_completion"
                    ? "waiting_for_completion"
                    : "capability_unverified",
                lastErrorCode: plan.documentStatus === "waiting_for_completion"
                    ? "SERVICE_RECORD_REVISION_WAITING_FOR_COMPLETION"
                    : "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED",
            });
            const documentVersion = plan.documentJob.payload["completeness"] === "partial"
                ? null
                : await this.allocateServiceRecordRevisionDocumentVersionInTransaction({ tx }, {
                    branchId,
                    clientId: source.client.id,
                    serviceRecordCaseId: source.caseId,
                    revisionId: revision.id,
                    documentStateId: documentState.id,
                    generation,
                    expectedDocumentVersion: null,
                });
            // Partial revisions are intentionally retained as waiting
            // operation state. They have no provider job to claim until
            // all N sessions are genuinely submitted; a queued partial
            // job would otherwise be mistaken for an executable provider
            // intent by older workers.
            if (plan.documentJob.payload["completeness"] !== "partial") {
                await this.enqueueRevisionJob(
                    tx,
                    { branchId: target.branchId, actorUserId },
                    { ...target.plan, clientId: target.source.client.id },
                    revision,
                    caseVersion,
                    generation,
                    documentState.id,
                    documentVersion!,
                );
            }
        }

        // Contract-period and receipt-refresh readiness is independent of
        // the record renderer.  Persist each operation's server-derived
        // marker in this same confirmation transaction, including an
        // explicit `not_required` row when no owned document/token exists.
        // Provider services consume these rows later; no external work is
        // started from the confirmation transaction.
        const auxiliaryOperations = [plan.contractOperation, plan.receiptOperation]
            .filter((operation): operation is ServiceRecordEditConfirmOperationPlan => operation !== null
                && operation !== undefined);
        const persistedAuxiliaryStates: Array<{
            operation: ServiceRecordEditConfirmOperationPlan["operation"];
            state: ServiceRecordRevisionDocumentState;
        }> = [];
        for (const operation of auxiliaryOperations) {
            if (!revision) {
                throw new ServiceRecordEditConflictError("Revision operation state requires a persisted revision");
            }
            const state = await this.createRevisionDocumentStateInTransaction({ tx }, {
                branchId,
                clientId: source.client.id,
                serviceRecordCaseId: source.caseId,
                revisionId: revision.id,
                operation: operation.operation,
                generation: randomUUID(),
                immutableInput: operation.immutableInput,
                inputFingerprint: jsonFingerprint(operation.immutableInput),
                documentVersion: operation.documentVersion ?? null,
                sourceDocumentId: operation.sourceDocumentId ?? null,
                targetDocumentId: operation.targetDocumentId ?? null,
                templateId: operation.templateId ?? null,
                templateVersion: operation.templateVersion ?? null,
                workflowScope: operation.workflowScope ?? null,
                mirrorGeneration: operation.mirrorGeneration ?? null,
                step: operation.step,
                status: operation.status,
                lastErrorCode: operation.lastErrorCode ?? null,
            });
            persistedAuxiliaryStates.push({ operation: operation.operation, state });
        }
        if (revision && plan.dispatchContext) {
            const queuedStates = persistedAuxiliaryStates.filter(({ state }) => state.status === "pending");
            if (queuedStates.length > 0) {
                await this.enqueueRevisionOperationJob(
                    tx,
                    {
                        branchId,
                        clientId: source.client.id,
                        actorUserId,
                    },
                    plan.dispatchContext,
                    {
                        revisionId: revision.id,
                        revisionNumber: revision.revisionNumber,
                    },
                    queuedStates,
                );
            }
        }
    }

    /**
     * Date changes leave an independent durable marker
     * for the existing automation reconciler to recalculate future jobs. The
     * marker is written in this transaction so any later failure rolls it back
     * with the case, day, revision, and draft writes.
     */
    private async persistReevaluationIntents(
        tx: Prisma.TransactionClient,
        branchId: string,
        source: ServiceRecordEditSource,
        plan: ServiceRecordEditConfirmPlan,
        confirmation: string,
        intentAt: Date,
    ): Promise<void> {
        const householdPlan = plan.household;
        const startDate = householdPlan ? householdPlan.startDate
            : plan.status === "confirmed" ? plan.startDate : source.client.startDate;
        const endDate = householdPlan ? householdPlan.endDate
            : plan.status === "confirmed" ? plan.endDate
            : plan.clientServiceDays && plan.materializedPlannedSessions?.endDate
                ? plan.materializedPlannedSessions.endDate : source.client.endDate;
        const scheduleIds = householdPlan ? householdPlan.schedules.filter(({ datesChanged }) => datesChanged)
            .map(({ scheduleId }) => scheduleId).sort((a, b) => a - b)
            : plan.status === "confirmed" ? [...new Set(plan.assignments.filter((assignment) => {
            if (assignment.datesChanged === false || assignment.scheduleId === null) return false;
            const before = source.assignments.find((row) => row.scheduleId === assignment.scheduleId);
            return (dateValue(assignment.startDate) !== null && assignment.startDate !== before?.scheduleStartDate)
                || (dateValue(assignment.endDate) !== null && assignment.endDate !== before?.scheduleEndDate);
        }).map((assignment) => assignment.scheduleId!))].sort((a, b) => a - b) : [];
        const dateScope = { startDate: startDate !== source.client.startDate, endDate: endDate !== source.client.endDate, scheduleIds };
        if (!dateScope.startDate && !dateScope.endDate && !scheduleIds.length) return;
        const clientId = source.client.id;
        const transaction = tx as unknown as {
            message_trigger_rule?: { findUnique?: unknown };
            message_trigger_job?: { upsert?: unknown };
        };
        // Narrow unit doubles used by older repository tests do not expose the
        // message delegates. A real Prisma transaction always does, and the
        // production path therefore remains durable and atomic.
        if (
            typeof transaction.message_trigger_rule?.findUnique !== "function"
            || typeof transaction.message_trigger_job?.upsert !== "function"
        ) {
            return;
        }
        await persistClientDateMessageAutomationIntent(tx, {
            branchId, clientId, confirmation, dateScope, intentAt,
        });
        for (const scheduleId of scheduleIds) {
            await persistScheduleMessageAutomationIntent(tx, {
                branchId,
                clientId,
                scheduleId,
                refreshServiceRecordLink: true,
                confirmation,
                includePast: false,
                intentAt,
            });
        }
    }

    private async discoverHouseholdLockSet(
        tx: Prisma.TransactionClient,
        branchId: string,
        clientId: number,
    ): Promise<{ caseIds: string[]; employeeIds: number[] }> {
        const cases = await tx.service_record_case.findMany({
            where: { branchId, clientId },
            select: { id: true },
            orderBy: { id: "asc" },
        });
        const caseIds = cases.map(({ id }) => id);
        const assignments = await tx.service_record_assignment.findMany({
            where: { branchId, serviceRecordCaseId: { in: caseIds } },
            select: { employeeId: true },
        });
        const employeeIds = [...new Set(assignments.map(({ employeeId }) => employeeId)
            .filter((id): id is number => id !== null))].sort((left, right) => left - right);
        return { caseIds, employeeIds };
    }

    private async lockConfirmSourceTargets(
        tx: Prisma.TransactionClient,
        branchId: string,
        source: ServiceRecordEditSource,
        household?: { caseIds: string[]; employeeIds: number[] },
    ): Promise<void> {
        // Common order: client -> sorted employees -> sorted cases -> schedules
        // -> case children by table -> contract documents -> draft -> revisions/operation/jobs.
        await lockRowsByBranchAndIds(tx, "client", "client", branchId, [source.client.id], false);
        const sourceEmployeeIds = confirmEmployeeIds(source);
        const employeeIds = household
            ? [...new Set([...sourceEmployeeIds, ...household.employeeIds])].sort((left, right) => left - right)
            : sourceEmployeeIds;
        const caseIds = household?.caseIds ?? [source.caseId];
        await lockRowsByBranchAndIds(tx, "employee", "employee", branchId, employeeIds, false);
        await lockRowsByBranchAndIds(tx, "service_record_case", "service_record_case", branchId, caseIds, true);

        const scheduleIds = confirmScheduleIds(source).sort((left, right) => left - right);
        await lockRowsByBranchAndIds(tx, "employee_schedule", "employee_schedule", branchId, [...new Set(scheduleIds)], false);
        for (const table of ["service_record_assignment", "service_record_day", "eformsign_doc"]) {
            for (const caseId of caseIds) {
                await lockCaseChildren(tx, branchId, caseId, table, table, "service_record_case_id");
            }
        }
        await lockClientOwnedContractDocuments(tx, branchId, source.client.id);
    }

    private async lockConfirmDraftTargets(
        tx: Prisma.TransactionClient,
        branchId: string,
        source: ServiceRecordEditSource,
        draftId: string,
        household?: { caseIds: string[]; employeeIds: number[] },
    ): Promise<{ terminalInitialReady: boolean; siblings: Map<string, SiblingRevisionDocumentCheck> }> {
        await lockRowsByBranchAndIds(tx, "service_record_edit_draft", "service_record_edit_draft", branchId, [draftId], true);
        for (const caseId of household?.caseIds ?? [source.caseId]) {
            await lockCaseChildren(tx, branchId, caseId, "service_record_revision", "service_record_revision", "service_record_case_id");
        }
        // Operation state is a document child and must be locked before jobs
        // in the common order. Only the current revision blocks a new
        // confirmation; retained partial record history is explicitly safe.
        const owner = { branchId, clientId: source.client.id };
        const siblings = new Map<string, SiblingRevisionDocumentCheck>();
        let terminalInitialReady: boolean;
        if (household) {
            const lockedStates = new Map<string, BlockingRevisionDocumentStateRow[]>();
            for (const caseId of [...new Set([...household.caseIds, source.caseId])].sort()) {
                lockedStates.set(caseId, await lockBlockingRevisionDocumentStates(tx, { ...owner, serviceRecordCaseId: caseId }));
            }
            terminalInitialReady = await resolveBlockingRevisionDocumentStates(tx, source.caseId, lockedStates.get(source.caseId) ?? []);
            for (const [caseId, rows] of lockedStates) {
                if (caseId === source.caseId) continue;
                // Readiness locks chunks and provider documents. Do it before the
                // client job lock, but defer key release until the plan names this sibling.
                siblings.set(caseId, await inspectSiblingRevisionDocumentStates(tx, caseId, rows));
            }
        } else {
            terminalInitialReady = await checkRevisionDocumentStatesForConfirm(tx, { ...owner, serviceRecordCaseId: source.caseId });
        }

        const transaction = tx as OptionalQueryTransaction;
        if (typeof transaction.$queryRaw === "function") {
            await transaction.$queryRaw(Prisma.sql`
                SELECT job.id
                FROM "eformsign_document_job" AS job
                WHERE ${eformsignDocumentJobOwnershipPredicate(branchId, source.client.id)}
                FOR UPDATE
            `);
        } else {
            const jobs = tx as unknown as {
                eformsign_document_job?: { findMany?: (args: unknown) => Promise<unknown> };
            };
            const ownedDocumentIds = await findClientOwnedLegacyDocumentIds(tx, branchId, source.client.id);
            await jobs.eformsign_document_job?.findMany?.({
                where: {
                    OR: [
                        { branchId, clientId: source.client.id },
                        ...(ownedDocumentIds.length > 0
                            ? [{ branchId, clientId: null, documentId: { in: ownedDocumentIds } }]
                            : []),
                    ],
                },
                select: { id: true },
            });
        }
        return { terminalInitialReady, siblings };
    }

    private async invalidateSupersededJobs(
        tx: Prisma.TransactionClient,
        branchId: string,
        caseId: string,
        clientId: number,
        scope: DocumentJobSupersessionScope = "all",
    ): Promise<void> {
        // Legacy create/finalize jobs do not carry a case id in their payload.
        // lockConfirmDraftTargets already locked every eformsign job owned by this
        // branch/client, so use that durable ownership fence instead of a
        // payload-only case predicate that would let an active provider job
        // race confirmation. `caseId` remains part of the private seam for
        // callers/tests and the parent case is already locked above.
        void caseId;
        const transaction = tx as OptionalQueryTransaction;
        if (typeof transaction.$queryRaw === "function") {
            // Once a provider worker has crossed its irreversible boundary,
            // confirmation must not mark that work stale in the same
            // transaction.  The row lock makes the decision deterministic
            // against a worker that is claiming at the same time; the caller
            // receives a conflict and the draft/case writes roll back.
            const inFlightDocuments = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                SELECT job.id
                FROM "eformsign_document_job" AS job
                WHERE ${eformsignDocumentJobOwnershipPredicate(branchId, clientId)}
                  AND job.job_type IN ('create_document', 'finalize_document')
                  AND job.status IN ('processing', 'reconciling')
                  AND job.progress_step IN ('creating', 'sent', ${DISPATCH_AUTHORIZED_PROGRESS_STEP})
                  AND ${documentJobSupersessionPredicate(scope)}
                FOR UPDATE OF job
            `);
            if (inFlightDocuments.length > 0) {
                throw new ServiceRecordEditConflictError(
                    "A service-record document dispatch is already irreversible",
                );
            }
            await rawStateExecute(transaction, Prisma.sql`
                UPDATE "eformsign_document_job" AS job
                SET status = 'failed',
                    last_error_code = 'SERVICE_RECORD_REVISION_SUPERSEDED',
                    active_key = NULL,
                    payload = CASE
                        WHEN jsonb_typeof(job.payload) = 'object'
                            AND (
                                job.payload->>'kind' = 'service_record_revision'
                                OR job.payload->>'kind' = 'service_record_revision_operations'
                            ) THEN job.payload
                        ELSE NULL
                    END,
                    heartbeat_at = NULL,
                    lease_token = NULL,
                    completed_at = now(),
                    updated_at = now()
                WHERE ${eformsignDocumentJobOwnershipPredicate(branchId, clientId)}
                  AND job.job_type IN ('create_document', 'finalize_document')
                  AND job.status IN ('queued', 'processing', 'reconciling')
                  AND ${documentJobSupersessionPredicate(scope)}
            `);
            return;
        }
        const fallback = tx as unknown as {
            eformsign_document_job?: {
                findMany?: (args: unknown) => Promise<Array<{
                    id?: string;
                    progressStep?: string;
                    status?: string;
                    requestKey?: string;
                    payload?: unknown;
                }>>;
                updateMany?: (args: unknown) => Promise<unknown>;
            };
        };
        const ownedDocumentIds = await findClientOwnedLegacyDocumentIds(tx, branchId, clientId);
        const ownedDocumentPredicate = [
            { branchId, clientId },
            ...(ownedDocumentIds.length > 0
                ? [{ branchId, clientId: null, documentId: { in: ownedDocumentIds } }]
                : []),
        ];
        const inFlightDocuments = await fallback.eformsign_document_job?.findMany?.({
            where: {
                OR: ownedDocumentPredicate,
                jobType: { in: ["create_document", "finalize_document"] },
                status: { in: ["processing", "reconciling"] },
                progressStep: { in: ["creating", "sent", DISPATCH_AUTHORIZED_PROGRESS_STEP] },
            },
            select: { id: true, status: true, progressStep: true, requestKey: true, payload: true },
        }) ?? [];
        const scopedInFlightDocuments = scope === "revision_generation"
            ? inFlightDocuments.filter((document) => isServiceRecordRevisionGenerationPayload(
                document.payload,
                document.requestKey,
            ))
            : inFlightDocuments;
        if (scopedInFlightDocuments.length > 0) {
            throw new ServiceRecordEditConflictError(
                "A service-record document dispatch is already irreversible",
            );
        }
        const cancellableDocuments = await fallback.eformsign_document_job?.findMany?.({
            where: {
                OR: ownedDocumentPredicate,
                jobType: { in: ["create_document", "finalize_document"] },
                status: { in: ["queued", "processing", "reconciling"] },
            },
            select: { id: true, requestKey: true, payload: true },
        }) ?? [];
        const revisionDocumentIds = cancellableDocuments
            .filter((document): document is { id: string; requestKey?: string; payload?: unknown } => (
                typeof document.id === "string"
                && (scope === "revision_generation"
                    ? isServiceRecordRevisionGenerationPayload(document.payload, document.requestKey)
                    : isRevisionDocumentJobPayload(document.payload))
            ))
            .map((document) => document.id);
        const legacyDocumentIds = scope === "revision_generation"
            ? []
            : cancellableDocuments
                .filter((document): document is { id: string; requestKey?: string; payload?: unknown } => (
                    typeof document.id === "string"
                    && !isRevisionDocumentJobPayload(document.payload)
                ))
                .map((document) => document.id);
        const cancellationData = {
            status: "failed",
            lastErrorCode: "SERVICE_RECORD_REVISION_SUPERSEDED",
            activeKey: null,
            heartbeatAt: null,
            leaseToken: null,
            completedAt: new Date(),
        };
        if (revisionDocumentIds.length > 0) {
            await fallback.eformsign_document_job?.updateMany?.({
                where: { id: { in: revisionDocumentIds } },
                data: cancellationData,
            });
        }
        if (legacyDocumentIds.length > 0) {
            await fallback.eformsign_document_job?.updateMany?.({
                where: { id: { in: legacyDocumentIds } },
                data: { ...cancellationData, payload: null },
            });
        }
    }

    private async enqueueRevisionJob(
        tx: Prisma.TransactionClient,
        input: Pick<ServiceRecordEditConfirmInput, "branchId" | "actorUserId">,
        plan: Pick<ServiceRecordEditConfirmPlan, "clientId" | "documentJob" | "dispatchContext">,
        revision: ServiceRecordRevision,
        caseVersion: number,
        generation: string,
        documentStateId: string,
        documentVersion: number,
    ): Promise<void> {
        if (!plan.documentJob || !plan.dispatchContext) return;
        const context = {
            ...plan.dispatchContext,
            revisionId: revision.id,
            revisionNumber: revision.revisionNumber,
        } satisfies ServiceRecordRevisionDispatchContext;
        const payload = {
            ...plan.documentJob.payload,
            revisionId: revision.id,
            revisionNumber: revision.revisionNumber,
            caseVersion,
            generation,
            documentStateId,
            documentVersion,
            context,
        };
        const payloadFingerprint = jsonFingerprint(payload);
        const transaction = tx as OptionalQueryTransaction;
        if (typeof transaction.$queryRaw === "function") {
            const inserted = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                INSERT INTO "eformsign_document_job" (
                    branch_id, client_id, job_type, source, status, request_key,
                    active_key, payload, payload_fingerprint, created_by_user_id
                ) VALUES (
                    ${input.branchId}::uuid, ${plan.clientId}, 'create_document', 'staff', 'queued',
                    ${plan.documentJob.requestKey}, ${plan.documentJob.activeKey},
                    ${JSON.stringify(payload)}::jsonb, ${payloadFingerprint}, ${input.actorUserId}::uuid
                )
                ON CONFLICT DO NOTHING
                RETURNING id
            `);
            if (inserted.length > 0) return;
            const existing = await transaction.$queryRaw<Array<{ id: string; request_key: string; payload_fingerprint: string | null }>>(Prisma.sql`
                SELECT id, request_key, payload_fingerprint
                FROM "eformsign_document_job"
                WHERE request_key = ${plan.documentJob.requestKey}
                   OR active_key = ${plan.documentJob.activeKey}
                ORDER BY CASE WHEN request_key = ${plan.documentJob.requestKey} THEN 0 ELSE 1 END
                LIMIT 1
            `);
            if (!existing[0]
                || existing[0].request_key !== plan.documentJob.requestKey
                || existing[0].payload_fingerprint !== payloadFingerprint) {
                throw new ServiceRecordEditConflictError("The revision document job key was reused with different input");
            }
            return;
        }
        const delegate = tx.eformsign_document_job;
        const existing = await delegate.findFirst({
            where: {
                OR: [
                    { requestKey: plan.documentJob.requestKey },
                    { activeKey: plan.documentJob.activeKey },
                ],
            },
        });
        if (existing) {
            if (existing.requestKey !== plan.documentJob.requestKey
                || existing.payloadFingerprint !== payloadFingerprint) {
                throw new ServiceRecordEditConflictError("The revision document job key was reused with different input");
            }
            return;
        }
        await delegate.create({
            data: {
                branchId: input.branchId,
                clientId: plan.clientId,
                documentId: null,
                jobType: "create_document",
                source: "staff",
                status: "queued",
                requestKey: plan.documentJob.requestKey,
                activeKey: plan.documentJob.activeKey,
                payload: payload as unknown as Prisma.InputJsonValue,
                payloadFingerprint,
                createdByUserId: input.actorUserId,
            },
        });
    }

    /**
     * Queue one existing-job route for provider-independent contract/receipt
     * operations. Only states that are actually pending are included; manual
     * review and not-required markers remain durable state without an
     * executable provider job. State IDs/generations are the sole operation
     * references, so a worker must reload immutable input before processing.
     */
    private async enqueueRevisionOperationJob(
        tx: Prisma.TransactionClient,
        owner: { branchId: string; clientId: number; actorUserId?: string | null },
        dispatchContext: ServiceRecordRevisionDispatchContext,
        revision: { revisionId: string; revisionNumber: number | null },
        states: Array<{
            operation: ServiceRecordEditConfirmOperationPlan["operation"];
            state: ServiceRecordRevisionDocumentState;
        }>,
    ): Promise<void> {
        const operations: ServiceRecordRevisionOperationJobPayload["operations"] = {};
        for (const { operation, state } of states) {
            if (operation === "contract_period") {
                operations.contract = { documentStateId: state.id, generation: state.generation };
            } else if (operation === "receipt_refresh") {
                operations.receipt = { documentStateId: state.id, expectedGeneration: state.generation };
            }
        }
        if (!operations.contract && !operations.receipt) return;
        const context = {
            ...dispatchContext,
            revisionId: revision.revisionId,
            revisionNumber: revision.revisionNumber,
        } satisfies ServiceRecordRevisionDispatchContext;
        const payload = {
            kind: "service_record_revision_operations",
            context,
            operations,
        } satisfies ServiceRecordRevisionOperationJobPayload;
        const payloadFingerprint = jsonFingerprint(payload as unknown as ServiceRecordEditJsonValue);
        const operationKey = Object.keys(operations).sort().join("+");
        const requestKey = `service-record-revision-operations:${revision.revisionId}:${operationKey}`;
        const activeKey = `service-record-revision-operations:${dispatchContext.serviceRecordCaseId}:${operationKey}`;
        const transaction = tx as OptionalQueryTransaction;
        if (typeof transaction.$queryRaw === "function") {
            const inserted = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                INSERT INTO "eformsign_document_job" (
                    branch_id, client_id, job_type, source, status, request_key,
                    active_key, payload, payload_fingerprint, created_by_user_id
                ) VALUES (
                    ${owner.branchId}::uuid, ${owner.clientId}, 'create_document', 'staff', 'queued',
                    ${requestKey}, ${activeKey}, ${JSON.stringify(payload)}::jsonb,
                    ${payloadFingerprint}, ${owner.actorUserId ?? null}::uuid
                )
                ON CONFLICT DO NOTHING
                RETURNING id
            `);
            if (inserted.length > 0) return;
            const existing = await transaction.$queryRaw<Array<{
                id: string;
                branch_id: string;
                client_id: number | null;
                request_key: string;
                active_key: string | null;
                payload_fingerprint: string | null;
                status: string;
            }>>(Prisma.sql`
                SELECT id, branch_id, client_id, request_key, active_key,
                       payload_fingerprint, status
                FROM "eformsign_document_job"
                WHERE request_key = ${requestKey}
                   OR active_key = ${activeKey}
                ORDER BY CASE WHEN request_key = ${requestKey} THEN 0 ELSE 1 END
                LIMIT 1
            `);
            if (!existing[0]
                || existing[0].branch_id !== owner.branchId
                || existing[0].client_id !== owner.clientId
                || existing[0].request_key !== requestKey
                || existing[0].payload_fingerprint !== payloadFingerprint) {
                throw new ServiceRecordEditConflictError(
                    "The revision operation job key was reused with different input",
                );
            }
            if (existing[0].status === "failed" || existing[0].status === "requires_attention") {
                await rawStateExecute(transaction, Prisma.sql`
                    UPDATE "eformsign_document_job"
                    SET status = 'queued',
                        active_key = ${activeKey},
                        progress_step = 'queued',
                        next_attempt_at = now(),
                        last_error_code = NULL,
                        completed_at = NULL,
                        heartbeat_at = NULL,
                        lease_token = NULL,
                        updated_at = now()
                    WHERE id = ${existing[0].id}::uuid
                      AND branch_id = ${owner.branchId}::uuid
                      AND client_id = ${owner.clientId}
                      AND status IN ('failed', 'requires_attention')
                `);
            }
            return;
        }

        const delegate = tx.eformsign_document_job;
        const existing = await delegate.findFirst({
            where: { OR: [{ requestKey }, { activeKey }] },
        });
        if (existing) {
            if (existing.requestKey !== requestKey || existing.payloadFingerprint !== payloadFingerprint) {
                throw new ServiceRecordEditConflictError(
                    "The revision operation job key was reused with different input",
                );
            }
            if (existing.status === "failed" || existing.status === "requires_attention") {
                await delegate.updateMany({
                    where: {
                        id: existing.id,
                        branchId: owner.branchId,
                        clientId: owner.clientId,
                        status: { in: ["failed", "requires_attention"] },
                    },
                    data: {
                        status: "queued",
                        activeKey,
                        progressStep: "queued",
                        nextAttemptAt: new Date(),
                        lastErrorCode: null,
                        completedAt: null,
                        heartbeatAt: null,
                        leaseToken: null,
                    },
                });
            }
            return;
        }
        await delegate.create({
            data: {
                branchId: owner.branchId,
                clientId: dispatchContext.clientId,
                documentId: null,
                jobType: "create_document",
                source: "staff",
                status: "queued",
                requestKey,
                activeKey,
                payload: payload as unknown as Prisma.InputJsonValue,
                payloadFingerprint,
                createdByUserId: owner.actorUserId ?? null,
            },
        });
    }

    private async lockAndCheckDraftStart(
        client: Prisma.TransactionClient,
        input: CreateServiceRecordEditDraftInput,
    ): Promise<void> {
        const { branchId, serviceRecordCaseId, expectedSourceCaseVersion, sourceCaseVersion } = input;
        const rows = await client.$queryRaw<Array<{ version: number }>>(Prisma.sql`
            SELECT version
            FROM service_record_case
            WHERE id = ${serviceRecordCaseId}::uuid
              AND branch_id = ${branchId}::uuid
              AND NOT EXISTS (SELECT 1 FROM client
                  WHERE client.id = service_record_case.client_id AND client.deleted_at IS NOT NULL)
              AND (baby_id IS NULL OR EXISTS (SELECT 1 FROM client_baby
                  WHERE client_baby.id = service_record_case.baby_id AND client_baby.active))
            FOR UPDATE
        `);
        const [record] = rows;
        if (!record) throw new ServiceRecordEditNotFoundError();

        if (expectedSourceCaseVersion !== undefined) {
            if (record.version === expectedSourceCaseVersion && sourceCaseVersion === expectedSourceCaseVersion) return;
        } else {
            // Read history in a new statement after the lock wait, so a newly
            // committed insertion is visible even to an older waiting request.
            const insertions = await client.admin_audit_event.count({
                where: successfulMissingSessionAuditScope(branchId, serviceRecordCaseId),
            });
            if (insertions === 0) return;
        }
        throw new ServiceRecordEditConflictError("The service-record draft start needs the current source case version");
    }
}
