import { api } from "@/lib/api/client";

import { ContractDataDto } from '@/backend/application/dto/contract.dto';
import {
    EformsignApiListResponse,
    EformsignContractClientCandidateResponse,
    CreateEformsignDocRecordRequest,
    EformsignAuthStatusResponse,
    EformsignDeleteDocumentsResponse,
    EformsignDocClientSummary,
    EformsignDocumentsResponse,
    EformsignReRequestDocumentRequest,
    HeadlessDispatchResponse,
    HeadlessFinalizeResponse,
    VoidContractDocumentResponse,
} from '@babyjamjam/shared/types/eformsign';
import type { EformsignStatusCountsResponse } from "@/lib/eformsign/types";
import {
    manualRecoveryJobIdSchema, matchesManualRecoveryClaim, openManualRecoveryResponseSchema,
    verifyManualRecoveryRequestSchema, verifyManualRecoveryResponseSchema,
    type OpenManualRecoveryResponse, type VerifyManualRecoveryResponse,
} from "@/lib/eformsign/manual-recovery-contract";

import {
    INITIAL_CONFIRM_CLIENT_CONFIG,
    initialNoProviderDocumentProjectionSchema,
    initialRegenerationProjectionSchema,
    type InitialDocumentTarget,
    type InitialNoProviderDocumentProjection,
    type InitialRegenerationProjection,
} from "@/lib/eformsign/initial-document-recovery-contract";

export interface InitialDocumentRecoveryProjections {
    initialRegenerations?: InitialRegenerationProjection[];
    noProviderDocumentConfirmable?: InitialNoProviderDocumentProjection[];
}

function normalizeInitialDocumentRecovery<T extends InitialDocumentRecoveryProjections>(data: T): T {
    for (const [field, schema] of [
        ["initialRegenerations", initialRegenerationProjectionSchema],
        ["noProviderDocumentConfirmable", initialNoProviderDocumentProjectionSchema],
    ] as const) {
        const value = data[field];
        if (value === undefined) continue;
        const parsed = schema.array().safeParse(value);
        data = { ...data, [field]: parsed.success ? parsed.data : [] };
    }
    return data;
}

/**
 * Headless dispatch/finalize run a real browser against eformsign, so they blow
 * far past the 30s default on `api`. The three hops must stay ordered — backend
 * budget (≈160s worst case) < Next.js proxy (170s) < this — so the browser
 * always ends up holding the backend's own verdict (which carries
 * `fallbackHint`) instead of aborting first on an outcome it can't classify.
 */
const HEADLESS_DISPATCH_CLIENT_TIMEOUT_MS = 180_000;
// Existing interceptor guard: these authority mutations must never replay after a 401.
const MANUAL_RECOVERY_REQUEST_CONFIG = { timeout: HEADLESS_DISPATCH_CLIENT_TIMEOUT_MS, _retry: true } as const;
const MAX_PROVIDER_FINALIZE_STEPS = 3;

const DEFAULT_EFORMSIGN_LIMIT = 100;
const DEFAULT_EFORMSIGN_SKIP = 0;

export type EformsignDocumentJobType = "create_document" | "finalize_document";
export type EformsignDocumentJobSource = "staff" | "auto_finalize";
export type EformsignDocumentJobStatus =
    | "queued"
    | "processing"
    | "reconciling"
    | "completed"
    | "failed"
    | "requires_attention";

export type EformsignDocumentJobRecoveryKind = "manual_send" | "verify_result";
export type EformsignDocumentJobDocumentKind = "service_contract" | "service_record" | "unknown";
export type EformsignDocumentJobDisplayOperation = "generate" | "review" | "end_date_sync" | "unknown";
export const EFORMSIGN_DOCUMENT_JOB_FAILURE_REASON_CODES = [
    "PROVIDER_STATE_UNAVAILABLE",
    "PRE_SEND_RETRY_EXHAUSTED",
    "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED",
    "SERVICE_RECORD_REVISION_MANUAL_REVIEW_REQUIRED",
    "SERVICE_RECORD_INITIAL_FINALIZATION_STATE_NOT_READY",
    "SERVICE_RECORD_INITIAL_FINALIZATION_SCOPE_CHANGED",
    "JOB_TARGET_NOT_OWNED_BY_BRANCH",
    "RECOVERY_PAYLOAD_EXPIRED",
] as const;
export type EformsignDocumentJobFailureReasonCode = (typeof EFORMSIGN_DOCUMENT_JOB_FAILURE_REASON_CODES)[number];

export interface EformsignDocumentJobSummary extends InitialDocumentRecoveryProjections {
    activeCount: number;
    /** 종류와 기간에 관계없이 모든 `requires_attention` 작업 수. 취소된 작업은 제외한다. */
    requiresAttentionCount: number;
    /** `completed_at`이 최근 7일 이내인 계약 `failed` 작업 수. `superseded`도 포함하며 취소된 작업은 제외한다. */
    failedCount: number;
    /**
     * `completed_at`이 최근 7일 이내인 계약 `failed` 작업(`superseded`, `cancelled` 제외)과
     * 기간 제한 없는 모든 계약 `requires_attention` 작업 수. 취소된 작업은 제외한다.
     */
    unresolvedCount: number;
    /** Ids of those unresolved jobs, newest first, at most 50. */
    unresolvedJobIds: string[];
    failureHistory?: {
        head: string;
        liveJobOrdinals: Record<string, string>;
    };
}

/** Fields intentionally exposed by the backend's safe job response DTO. */
export interface ContractNonDeliveryConfirmation {
    intentId: string;
    attemptCount: number;
}

export interface EformsignDocumentJobResponse {
    /** Optional while older servers do not supply the additive display projection. */
    documentKind?: EformsignDocumentJobDocumentKind;
    displayOperation?: EformsignDocumentJobDisplayOperation;
    failureReasonCode?: EformsignDocumentJobFailureReasonCode | null;
    jobId: string;
    jobType: EformsignDocumentJobType;
    source: EformsignDocumentJobSource;
    status: EformsignDocumentJobStatus;
    clientId: number | null;
    documentId: string | null;
    /** "manual_in_progress" while a staff member holds the manual-recovery claim. */
    progressStep: string | null;
    progressDetail?: string | null;
    attempts: number;
    nextAttemptAt: string;
    startedAt: string | null;
    completedAt: string | null;
    createdAt: string;
    updatedAt: string;
    clientName: string | null;
    recoveryKind: EformsignDocumentJobRecoveryKind | null;
    /** Optional only for older servers; absence never proves an unbound create. */
    recoveryPresentation?: "iframe" | "legacy" | null;
    /** Missing on older servers; only explicit true permits cancellation. */
    cancellable?: boolean;
    retryable?: boolean;
    nonDeliveryConfirmation?: ContractNonDeliveryConfirmation;
    lastErrorCode: string | null;
}

export interface EformsignDocumentJobList extends InitialDocumentRecoveryProjections {
    active: EformsignDocumentJobResponse[];
    requiresAttention: EformsignDocumentJobResponse[];
    recent: EformsignDocumentJobResponse[];
}

export interface EnqueueEformsignDocumentJobResponse {
    jobId: string;
    status: EformsignDocumentJobStatus;
    existing: boolean;
}

export interface CreateEformsignDocumentJobRequest {
    requestKey: string;
    clientId: number;
    contractData: ContractDataDto;
    /** Unsigned contract the server cancels after the new one is sent (re-issue). */
    supersedeDocumentId?: string;
}

export interface FinalizeEformsignDocumentJobRequest {
    requestKey: string;
    documentId: string;
    prefillEndDate?: string;
}

/** 200 from POST /eformsign-docs/jobs/:jobId/recovery. Holds a 10-minute claim for the caller. */
export interface ClaimEformsignDocumentJobRecoveryResponse {
    job: EformsignDocumentJobResponse;
    recoveryKind: EformsignDocumentJobRecoveryKind | null;
    /** Original create/finalize job payload; only for manual_send, otherwise null. */
    payload: Record<string, unknown> | null;
    claimExpiresAt: string | null;
}

/** 200 from POST /eformsign-docs/jobs/:jobId/resolve. */
export interface ResolveEformsignDocumentJobResponse {
    job: EformsignDocumentJobResponse;
    alreadyResolved: boolean;
}

export interface RetryEformsignDocumentJobResponse {
    jobId: string;
    status: EformsignDocumentJobStatus;
}

/** 200 from POST /eformsign-docs/jobs/:jobId/cancel. */
export interface CancelEformsignDocumentJobResponse {
    jobId: string;
    outcome: "cancelled" | "already_cancelled";
}

/**
 * Error bodies of the recovery/resolve routes: 404 RESOURCE_NOT_FOUND,
 * 409 MANUAL_RECOVERY_CLAIMED (expiresAt), 409 JOB_NOT_RECOVERABLE (status),
 * 410 RECOVERY_PAYLOAD_EXPIRED (claimExpiresAt), 403 without contract.dispatch, 401.
 */
export interface EformsignDocumentJobRecoveryErrorBody {
    code?: string;
    expiresAt?: string;
    claimExpiresAt?: string;
    status?: EformsignDocumentJobStatus;
}

export interface ReceiptLinkPreparation {
    clientId: number;
    clientName: string;
    recipientPhone: string;
    documentId: string;
    receiptUrl: string;
    expiresAt: string;
}

export interface EformsignLinkConfirmation {
    documentId: string;
    documentName: string | null;
    statusType: string;
    statusDetail: string;
    createdDate: string;
    /** `phone` is digits only; `birthday` is YYYY-MM-DD or null. */
    document: { name: string | null; phone: string; birthday: string | null };
    client: { id: number; name: string; phone: string | null; birthday: string | null };
    /** Never empty. */
    differences: Array<"name" | "birthday">;
    /** False when the caller's role may not adopt a document (branch `user`). */
    canConfirm: boolean;
}

export interface LocalEformsignDocRecord {
    id?: number;
    documentId: string;
    createdDate: string;
    updatedDate: string;
    statusType: string;
    statusDetail: string;
    stepType: string;
    stepIndex: string;
    stepName: string;
    stepRecipientType: string;
    stepRecipientName: string;
    stepRecipientSms: string;
    expiredDate: string;
    expired: boolean;
    clientId: number;
    documentKind: "contract" | "service_record_snapshot" | null;
    employeeScheduleId: number | null;
    templateId: string | null;
    /** YYYY-MM-DD, attached for provider-review docs; splits 서명 완료 vs 검토 필요. */
    contractEndDate?: string | null;
    /** Authoritative display status stamped by the backend at serve time. */
    displayStatus?: string | null;
    /** ISO timestamp when the contract was voided (계약 파기); null/absent when it was not. */
    voidedAt?: string | null;
    /** Name of the user who voided it; null when unresolved (the UI shows 알 수 없음). */
    voidedByName?: string | null;
    /** Sent by the server for the contract card's 문서 보기 preview. */
    documentName?: string | null;
    documentNumber?: string | null;
    templateName?: string | null;
}

export function normalizeDocumentListResponse(
    response: EformsignApiListResponse,
    params?: { limit?: number; skip?: number },
): EformsignDocumentsResponse {
    return {
        documents: response.documents ?? [],
        total_rows: response.total_rows ?? response.total_count ?? response.documents?.length ?? 0,
        limit: params?.limit ?? DEFAULT_EFORMSIGN_LIMIT,
        skip: params?.skip ?? DEFAULT_EFORMSIGN_SKIP,
    };
}

export type ContractReviewEditKey =
    | "serviceCost"
    | "governmentSupport"
    | "selfPayment"
    | "servicePeriod"
    | "contractStartDate"
    | "contractEndDate"
    | "selfPaymentReceiptDate"
    | "provider1Name"
    | "provider1Contact"
    | "provider2Name"
    | "provider2Contact"
    | "provider2ChangeDate";

/** Only the fields the document actually has are present. */
export type ContractReviewEditValues = Partial<Record<ContractReviewEditKey, string>>;

export interface ContractReviewEditSnapshot {
    revision: number;
    values: ContractReviewEditValues;
}

export interface ContractReviewEditSavePayload {
    revision: number;
    changes: ContractReviewEditValues;
}

// eformsign APIs
// Note: axios client baseURL is '/api', so paths here should NOT include '/api/' prefix
export const eformsignApi = {
    generateSignature: async (executionTime: number) => {
        const { data } = await api.post('/generate-signature', { executionTime });
        return data;
    },
    /** @deprecated Provider authentication is server-custodied; this path is a 410 tombstone. */
    authenticate: async (executionTime: number): Promise<{ success: boolean }> => {
        const { data } = await api.post('/access-token', { executionTime });
        return data;
    },
    getAuthStatus: async (): Promise<EformsignAuthStatusResponse> => {
        const { data } = await api.get('/eformsign/auth-status');
        return data;
    },
    refreshAccessToken: async (executionTime: number) => {
        const { data } = await api.post('/refresh-access-token', { executionTime });
        return data;
    },
    reRequestDocument: async (
        documentId: string,
        params: EformsignReRequestDocumentRequest
    ): Promise<{ status?: string; code?: string; message?: string }> => {
        const { data } = await api.post(`/eformsign/documents/${documentId}/re-request`, params);
        return data;
    },
    getDocument: async (documentId: string) => {
        const { data } = await api.get(`/eformsign/documents/${documentId}`);
        return data;
    },
    getDocumentClientCandidate: async (documentId: string) => {
        const { data } = await api.get(
            `/eformsign/documents/${encodeURIComponent(documentId)}/client-candidate`
        );
        return data as EformsignContractClientCandidateResponse;
    },
    // Receipt = page 7 rendered by the same backend PNG rasterizer as message receipt links.
    // Browser-navigable BFF URL (full /api path, used as href/download — NOT via the axios client).
    getDocumentReceiptDownloadUrl: (documentId: string): string =>
        `/api/eformsign/documents/${encodeURIComponent(documentId)}/download_files?fileType=document&format=receipt-png`,
    // Prepares a stable receipt URL and authoritative recipient identity without queuing a send.
    prepareReceiptLink: async (clientId: number): Promise<ReceiptLinkPreparation> => {
        const { data } = await api.post(`/receipt-links/prepare`, { clientId });
        return data as ReceiptLinkPreparation;
    },
    // Queues a "서비스 종료 안내" SMS carrying a fresh receipt link for the document's client.
    // Optional identity pins let the backend reject a selection that changed after preparation.
    sendReceiptLink: async (
        documentId: string,
        expected?: { clientId?: number; recipientPhone?: string },
    ) => {
        const { data } = await api.post(`/receipt-links/send`, {
            documentId,
            ...(expected?.clientId !== undefined ? { clientId: expected.clientId } : {}),
            ...(expected?.recipientPhone !== undefined ? { recipientPhone: expected.recipientPhone } : {}),
        });
        return data as { jobId: string; scheduledFor: string; clientName: string };
    },
    getLocalDocumentRecord: async (documentId: string) => {
        const { data } = await api.get(`/eformsign-docs/document-id`, {
            params: { documentId },
        });
        return data as { clientId?: number | null } | null;
    },
    generateDocument: async (contractData: ContractDataDto, clientId: number) => {
        const { data } = await api.post('/generate-document', { contractData, clientId });
        return data;
    },
    /** @deprecated Browser provider primitives are tombstoned; use finalizeHeadless. */
    generateStaffDocument: async (documentId: string, prefillEndDate?: string) => {
        const { data } = await api.post('/generate-staff-document', {
            documentId,
            prefillEndDate,
        });
        return data;
    },
    // Create eformsign doc record to track document in local DB
    createDocRecord: async (params: CreateEformsignDocRecordRequest) => {
        const { data } = await api.post('/eformsign-docs', params);
        return data;
    },
    getDocumentJobSummary: async (): Promise<EformsignDocumentJobSummary> => {
        const { data } = await api.get<EformsignDocumentJobSummary>('/eformsign-docs/jobs/summary');
        return normalizeInitialDocumentRecovery(data);
    },
    getDocumentJobs: async (): Promise<EformsignDocumentJobList> => {
        const { data } = await api.get<EformsignDocumentJobList>('/eformsign-docs/jobs');
        return normalizeInitialDocumentRecovery(data);
    },
    enqueueDocumentCreation: async (
        params: CreateEformsignDocumentJobRequest,
    ): Promise<EnqueueEformsignDocumentJobResponse> => {
        const { data } = await api.post<EnqueueEformsignDocumentJobResponse>(
            '/eformsign-docs/jobs/creation',
            params,
        );
        return data;
    },
    enqueueDocumentFinalization: async (
        params: FinalizeEformsignDocumentJobRequest,
    ): Promise<EnqueueEformsignDocumentJobResponse> => {
        const { data } = await api.post<EnqueueEformsignDocumentJobResponse>(
            '/eformsign-docs/jobs/finalization',
            params,
        );
        return data;
    },
    claimDocumentJobRecovery: async (jobId: string): Promise<ClaimEformsignDocumentJobRecoveryResponse> => {
        const { data } = await api.post<ClaimEformsignDocumentJobRecoveryResponse>(
            `/eformsign-docs/jobs/${encodeURIComponent(jobId)}/recovery`,
        );
        return data;
    },
    openDocumentJobRecovery: async (jobId: string): Promise<OpenManualRecoveryResponse> => {
        manualRecoveryJobIdSchema.parse(jobId);
        const { data } = await api.post<unknown>(`/eformsign-docs/jobs/${encodeURIComponent(jobId)}/recovery/open`, undefined, MANUAL_RECOVERY_REQUEST_CONFIG);
        const result = openManualRecoveryResponseSchema.safeParse(data);
        if (!result.success || !matchesManualRecoveryClaim(result.data, jobId)) throw new Error('RECOVERY_UNAVAILABLE');
        return result.data;
    },
    verifyDocumentJobRecovery: async (jobId: string, claimEpoch: string): Promise<VerifyManualRecoveryResponse> => {
        manualRecoveryJobIdSchema.parse(jobId);
        const body = verifyManualRecoveryRequestSchema.parse({ claimEpoch });
        const { data } = await api.post<unknown>(`/eformsign-docs/jobs/${encodeURIComponent(jobId)}/recovery/verify`, body, MANUAL_RECOVERY_REQUEST_CONFIG);
        const result = verifyManualRecoveryResponseSchema.safeParse(data);
        if (!result.success || !matchesManualRecoveryClaim(result.data, jobId, body.claimEpoch)) throw new Error('RECOVERY_UNAVAILABLE');
        return result.data;
    },
    resolveDocumentJob: async (jobId: string): Promise<ResolveEformsignDocumentJobResponse> => {
        const { data } = await api.post<ResolveEformsignDocumentJobResponse>(
            `/eformsign-docs/jobs/${encodeURIComponent(jobId)}/resolve`,
        );
        return data;
    },
    retryDocumentJob: async (jobId: string): Promise<RetryEformsignDocumentJobResponse> => {
        const { data } = await api.post<RetryEformsignDocumentJobResponse>(
            `/eformsign-docs/jobs/${encodeURIComponent(jobId)}/retry`,
        );
        return data;
    },
    confirmContractNonDelivery: async (jobId: string, confirmation: ContractNonDeliveryConfirmation): Promise<void> => {
        await api.post(`/eformsign-docs/dispatch-intents/${encodeURIComponent(confirmation.intentId)}/reconcile`, {
            jobId, attemptCount: confirmation.attemptCount,
        });
    },
    cancelDocumentJob: async (jobId: string): Promise<CancelEformsignDocumentJobResponse> => {
        const { data } = await api.post<CancelEformsignDocumentJobResponse>(
            `/eformsign-docs/jobs/${encodeURIComponent(jobId)}/cancel`,
        );
        return data;
    },
    regenerateInitialDocument: async (target: InitialDocumentTarget): Promise<void> => {
        await api.post("/eformsign-docs/jobs/regenerate-initial", target);
    },
    confirmInitialNoProviderDocument: async (target: InitialDocumentTarget): Promise<void> => {
        await api.post("/eformsign-docs/jobs/confirm-no-provider-document", target, INITIAL_CONFIRM_CLIENT_CONFIG);
    },
    // Documents APIs - token is read from httpOnly cookie on server
    // Note: eformsign routes use /eformsign prefix to avoid conflict with file storage /documents
    // Unified endpoint - fetches all documents in single request (more efficient)
    // section: backend resolves the template filter server-side; overrides templateId/templateMatch.
    getAllDocuments: async (params?: { limit?: number; skip?: number; type?: string | null; section?: "maternity" | "service-records"; templateId?: string; templateMatch?: "include" | "exclude"; search?: string; excludeDeleted?: boolean }): Promise<EformsignDocumentsResponse> => {
        const { data } = await api.get('/eformsign/documents', { params });
        return data;
    },
    getInProgressDocuments: async (params?: { limit?: number; skip?: number; section?: "maternity" | "service-records"; templateId?: string; templateMatch?: "include" | "exclude"; search?: string }): Promise<EformsignDocumentsResponse> => {
        const { data } = await api.get<EformsignApiListResponse>('/eformsign/documents/in-progress', { params });
        return normalizeDocumentListResponse(data, params);
    },
    getCompletedDocuments: async (params?: { limit?: number; skip?: number; section?: "maternity" | "service-records"; templateId?: string; templateMatch?: "include" | "exclude"; search?: string }): Promise<EformsignDocumentsResponse> => {
        const { data } = await api.get<EformsignApiListResponse>('/eformsign/documents/completed', { params });
        return normalizeDocumentListResponse(data, params);
    },
    getExpiredDocuments: async (params?: { limit?: number; skip?: number; section?: "maternity" | "service-records"; templateId?: string; templateMatch?: "include" | "exclude"; search?: string }): Promise<EformsignDocumentsResponse> => {
        const { data } = await api.get<EformsignApiListResponse>('/eformsign/documents/expired', { params });
        return normalizeDocumentListResponse(data, params);
    },
    // A delete cancels the document at eformsign and purges the local copy. There is no
    // permanence choice any more, so is_permanent is no longer sent.
    deleteDocuments: async (
        documentIds: string[]
    ): Promise<EformsignDeleteDocumentsResponse> => {
        const { data } = await api.delete('/eformsign/documents', {
            data: { document_ids: documentIds },
        });
        return data;
    },
    deleteDocument: async (
        documentId: string
    ): Promise<EformsignDeleteDocumentsResponse> => {
        return eformsignApi.deleteDocuments([documentId]);
    },
    // Cancels a contract a re-issue replaced. The server refuses a signed contract
    // and refuses until the client is linked to the replacement.
    supersedeDocument: async (documentId: string, clientId: number): Promise<void> => {
        await api.post(`/eformsign/documents/${encodeURIComponent(documentId)}/supersede`, { clientId });
    },
    /** Current values of a signed contract that waits for review, read from eformsign. */
    getContractReviewEdit: async (documentId: string) => {
        const { data } = await api.get<ContractReviewEditSnapshot>(
            `/eformsign-docs/${encodeURIComponent(documentId)}/review-edit`,
        );
        return data;
    },

    /** Writes only the changed values; the server temp-saves and reads the document back. */
    saveContractReviewEdit: async (documentId: string, payload: ContractReviewEditSavePayload) => {
        const { data } = await api.post<{ ok: true }>(
            `/eformsign-docs/${encodeURIComponent(documentId)}/review-edit`,
            payload,
            { timeout: HEADLESS_DISPATCH_CLIENT_TIMEOUT_MS },
        );
        return data;
    },

    // 계약 파기 (BJJ-439). Sends no body; the server cancels an unsigned document's signing
    // link first. A failure with no response leaves the outcome uncertain.
    voidContractDocument: async (documentId: string): Promise<VoidContractDocumentResponse> => {
        const { data } = await api.post<VoidContractDocumentResponse>(
            `/eformsign/documents/${encodeURIComponent(documentId)}/void`,
        );
        return data;
    },
    // Legacy alias
    getDocuments: async (): Promise<EformsignDocumentsResponse> => {
        const { data } = await api.get('/eformsign/documents');
        return data;
    },
    /**
     * BJJ-90: backend-driven creation dispatch. Drives the iframe gate
     * sequence (mode:"01") via headless Chromium so staff don't see the
     * iframe. Returns ok=false on any failure — the caller falls back to
     * the existing iframe modal.
     */
    dispatchHeadless: async (
        contractData: ContractDataDto,
        clientId: number,
        progressId?: string,
        force?: boolean,
    ): Promise<Omit<HeadlessDispatchResponse, "fallbackHint"> & { remoteDocumentId?: string; existingDocumentId?: string; fallbackHint?: "iframe" | "adopt" | "manual_check" | "adopt-or-manual" }> => {
        const { data } = await api.post('/eformsign-docs/dispatch-headless', {
            contractData,
            clientId,
            progressId,
            force,
        }, { timeout: HEADLESS_DISPATCH_CLIENT_TIMEOUT_MS });
        return data;
    },
    adoptDocument: async (
        documentId: string,
        clientId?: number,
    ): Promise<{
        id?: number;
        documentId: string;
        warnings?: Array<"client_link_failed" | "mirror_sync_failed">;
    }> => {
        const { data } = await api.post('/eformsign-docs/adopt', { documentId, clientId });
        return data;
    },
    /**
     * BJJ-90: backend-driven staff finalize (mode:"02"). Same fallback
     * contract — ok=false instructs the caller to open the iframe modal.
     */
    finalizeHeadless: async (
        documentId: string,
        prefillEndDate?: string,
        progressId?: string,
    ): Promise<HeadlessFinalizeResponse> => {
        let totalDurationMs = 0;
        for (let attempt = 1; attempt <= MAX_PROVIDER_FINALIZE_STEPS; attempt += 1) {
            const { data } = await api.post('/eformsign-docs/finalize-headless', {
                documentId,
                prefillEndDate,
                progressId,
            }, { timeout: HEADLESS_DISPATCH_CLIENT_TIMEOUT_MS });
            const result = data as HeadlessFinalizeResponse;
            totalDurationMs += result.durationMs ?? 0;
            if (!result.ok || result.completed !== false) {
                return { ...result, durationMs: totalDurationMs };
            }
        }
        return {
            ok: false,
            reason: "provider_workflow_incomplete",
            fallbackHint: "manual_check",
            durationMs: totalDurationMs,
        };
    },
    getDocumentClientNames: async (): Promise<EformsignDocClientSummary[]> => {
        const { data } = await api.get('/eformsign-docs/client-names');
        return data;
    },
    getDocumentsByClientId: async (clientId: number): Promise<LocalEformsignDocRecord[]> => {
        const { data } = await api.get('/eformsign-docs/client', {
            params: { clientId },
        });
        return data;
    },
    /**
     * Contracts whose signer phone matches a client but whose name or birthday differs.
     * Omitting clientId lists all pending entries in the caller's branch.
     * They are not linked automatically; a person confirms them (S3 / 계약-05).
     */
    getLinkConfirmations: async (clientId?: number): Promise<EformsignLinkConfirmation[]> => {
        const { data } = await api.get('/eformsign-docs/link-confirmations', {
            ...(clientId === undefined ? {} : { params: { clientId } }),
        });
        return data;
    },
    // 전체 탭 StatsBar 카운터용 원시 신호. 토큰은 프록시가 서버에서 주입.
    getDocumentStatusCounts: async (): Promise<EformsignStatusCountsResponse> => {
        const { data } = await api.get('/eformsign/documents/status-counts');
        return data;
    },
}

export async function withEformsignReauth<T>(fn: () => Promise<T>): Promise<T> {
    // Provider credentials are not browser state.  Application-session
    // recovery belongs to the authenticated API client; retrying a retired
    // provider-token route here would only reintroduce the legacy boundary.
    return fn();
}
