import { api } from "@/lib/api/client";
import { PUBLIC_BACKEND_BASE_URL } from "@/lib/env";
import {
    CreateEformsignDocRecordRequest,
    EformsignApiListResponse,
    EformsignAuthStatusResponse,
    EformsignContractClientCandidateResponse,
    EformsignDeleteDocumentsResponse,
    EformsignDocClientSummary,
    EformsignDocumentsResponse,
    EformsignReRequestDocumentRequest,
    FinalizeHeadlessResponse,
    HeadlessDispatchResponse,
    VoidContractDocumentResponse,
} from "@babyjamjam/shared/types/eformsign";
import type {
    MessageAutomationPolicyConfigResponse,
    UpdateMessageAutomationPolicyConfigRequest,
    MessageAutomationPolicyPreviewResponse,
    MessageAutomationPolicyConfiguration,
    MessageTriggerRuleGroupList,
    MessageTriggerRuleGroupView,
    CreateMessageTriggerRuleGroupDto,
    UpdateMessageTriggerRuleGroupDto,
    PreviewMessageTriggerRuleGroupDto,
    MessageTriggerRuleGroupPreviewResponse,
    MessageAutomationPastTriggerConfig,
    MessageAutomationPoliciesResponse,
    MessageAutomationPolicy,
    MessageAutomationPolicyRow,
    MessageSettingsPolicyActivation,
    MessageSettingsPolicyId,
    StoredMessageSettingsPolicyId,
    MessageSenderApprovalResponse,
    MessageSenderApprovalStatus,
} from "@babyjamjam/shared/types/message";
import {
    ACCOUNT_LINK_VERSION,
    ACCOUNT_LINK_VERSION_HEADER,
    type ContractReviewEditSavePayload,
    type ContractReviewEditSnapshot,
    type RegisterRequest,
} from "@babyjamjam/shared";
import { isAxiosError } from "axios";

export interface EformsignLinkConfirmation {
    documentId: string;
    documentName: string | null;
    statusType: string;
    statusDetail: string;
    createdDate: string;
    document: { name: string | null; phone: string; birthday: string | null };
    client: { id: number; name: string; phone: string | null; birthday: string | null };
    differences: Array<"name" | "birthday">;
    canConfirm: boolean;
}

export interface ContractDataDto {
  customerName: string;
  customerContact: string;
  customerDOB: string;
  customerAddress: string;
  caretaker1Name: string;
  caretaker1Contact: string;
  type: string;
  days: string;
  area: string;
  contractDuration: string;
  startYear: string;
  startMonth: string;
  startDay: string;
  startDate: string;
  endYear: string;
  endMonth: string;
  endDay: string;
  endDate: string;
  paymentYear: string;
  paymentMonth: string;
  paymentDay: string;
  copaymentReceivedDate?: string;
  fullPrice: string;
  grant: string;
  actualPrice: string;
}

export interface ServiceRecordTemplateIdResponse {
    templateId: string | null;
    templateIds?: string[];
}

export interface ReceiptLinkPreparation {
    clientId: number;
    clientName: string;
    recipientPhone: string;
    documentId: string;
    receiptUrl: string;
    expiresAt: string;
}

export interface ContractAutoFinalizeConfig {
    enabled: boolean;
    graceDays: number;
    maxAttempts: number;
}

export interface ContractAutomationPoliciesResponse {
    autoFinalize: ContractAutoFinalizeConfig;
}

const HEADLESS_DISPATCH_TIMEOUT_MS = 180_000;
const HEADLESS_FINALIZE_TIMEOUT_MS = 180_000;
const MAX_PROVIDER_FINALIZE_STEPS = 3;
const DEFAULT_EFORMSIGN_LIMIT = 100;
const DEFAULT_EFORMSIGN_SKIP = 0;
const MAX_EFORMSIGN_AUTH_5XX_ATTEMPTS = 3;
const EFORMSIGN_AUTH_5XX_BACKOFF_MS = 30_000;
// Review finding: a permanent stop stranded read-only document views for the
// tab lifetime (only contract write actions force-reset). The stop is now a
// cooldown so background auth resumes on its own once the vendor recovers.
const EFORMSIGN_AUTH_STOP_COOLDOWN_MS = 5 * 60_000;

let consecutiveEformsignAuthServerFailures = 0;
let automaticEformsignAuthStoppedUntil = 0;
let nextAutomaticEformsignAuthAttemptAt = 0;

export class EformsignAuthAutoRetryStoppedError extends Error {
    /** Local-only identity token; downstream compares this, never the text. */
    readonly code = "EFORMSIGN_AUTH_AUTORETRY_STOPPED";
    constructor(message: string) {
        super(message);
        this.name = "EformsignAuthAutoRetryStoppedError";
    }
}

function isServerErrorStatus(status?: number): status is number {
    return typeof status === "number" && status >= 500 && status < 600;
}

function resetEformsignAuthFailureState(): void {
    consecutiveEformsignAuthServerFailures = 0;
    automaticEformsignAuthStoppedUntil = 0;
    nextAutomaticEformsignAuthAttemptAt = 0;
}

function assertAutomaticEformsignAuthAllowed(force = false): void {
    if (force) {
        return;
    }

    const now = Date.now();

    if (now < automaticEformsignAuthStoppedUntil) {
        throw new EformsignAuthAutoRetryStoppedError(
            "전자문서 인증 자동 재시도가 반복된 서버 오류로 일시 중지됐어요. 잠시 후 다시 시도해 주세요.",
        );
    }

    if (now < nextAutomaticEformsignAuthAttemptAt) {
        throw new EformsignAuthAutoRetryStoppedError(
            "이전 서버 오류 뒤 대기 시간이 지나지 않아 전자문서 인증을 잠시 기다리고 있어요.",
        );
    }
}

function recordEformsignAuthFailure(error: unknown): void {
    if (!isAxiosError(error) || !isServerErrorStatus(error.response?.status)) {
        return;
    }

    consecutiveEformsignAuthServerFailures += 1;
    nextAutomaticEformsignAuthAttemptAt = Date.now() + EFORMSIGN_AUTH_5XX_BACKOFF_MS;

    if (consecutiveEformsignAuthServerFailures >= MAX_EFORMSIGN_AUTH_5XX_ATTEMPTS) {
        // Pause (not permanently stop) automatic attempts; a later failure
        // after the cooldown re-arms the pause, a success clears everything.
        automaticEformsignAuthStoppedUntil = Date.now() + EFORMSIGN_AUTH_STOP_COOLDOWN_MS;
        consecutiveEformsignAuthServerFailures = MAX_EFORMSIGN_AUTH_5XX_ATTEMPTS - 1;
    }
}

function normalizeDocumentListResponse(
    response: EformsignApiListResponse,
    params?: { limit?: number; skip?: number },
): EformsignDocumentsResponse {
    return {
        documents: response.documents ?? [],
        total_rows: response.total_count ?? response.documents?.length ?? 0,
        limit: params?.limit ?? DEFAULT_EFORMSIGN_LIMIT,
        skip: params?.skip ?? DEFAULT_EFORMSIGN_SKIP,
    };
}

/**
 * Status buckets the backend document list endpoints accept as `statusCategory`.
 * Mirrors `DocumentStatusCategory` in backend/interface/controllers/eformsign.controller.ts.
 */
export type EformsignStatusCategoryParam =
    | "drafting"
    | "in-progress"
    | "completed"
    | "expired"
    | "unknown";

/**
 * Contracts-page section names the backend document list accepts as `section`.
 * When present, the backend resolves the template filter itself (maternity =
 * whitelist of the branch's registered 계약서 templates; service-records = the
 * configured 제공기록지 tiers), so clients never send templateId/templateMatch.
 */
export type EformsignContractsSectionParam = "maternity" | "service-records";
export type EformsignDisplayStatusParam = "signed" | "review" | "rejected_by_reviewer";

export interface GetAllDocumentsParams {
    limit?: number;
    skip?: number;
    /** Server-resolved section filter; overrides templateId/templateMatch on the backend. */
    section?: EformsignContractsSectionParam;
    /** Server-side status bucket filter, applied before the limit/skip slice. */
    statusCategory?: EformsignStatusCategoryParam;
    /** Provider-review display split, applied before the limit/skip slice. */
    displayStatus?: EformsignDisplayStatusParam;
    /** Server-side (chosung-aware) name/title search, applied before the slice. */
    search?: string;
    /** Drops deleted (047/049) documents before the slice. Sent as "true" only when enabled. */
    excludeDeleted?: boolean;
}

/** Raw status signal for one document, as returned by GET /eformsign/documents/status-counts. */
export interface EformsignStatusSignal {
    status_type: string | null;
    step_type: string | null;
    step_name: string | null;
    step_recipient_types: Array<string | null>;
    /** YYYY-MM-DD when known; splits the 서명 완료/검토 필요 counters. */
    contract_end_date?: string | null;
    /** Authoritative display status stamped by the backend at serve time. */
    display_status?: string | null;
}

export interface EformsignStatusCountsResponse {
    documents: EformsignStatusSignal[];
}

/**
 * Serializes document-list params for the Next.js proxy route.
 * Undefined/blank values are omitted so the backend keeps its own defaults, and
 * `excludeDeleted` is sent as the string the backend compares against ("true").
 */
function buildDocumentListParams(
    params?: GetAllDocumentsParams,
): Record<string, string | number> | undefined {
    if (!params) return undefined;

    const query: Record<string, string | number> = {};
    if (params.limit !== undefined) query.limit = params.limit;
    if (params.skip !== undefined) query.skip = params.skip;
    if (params.section) query.section = params.section;
    if (params.statusCategory) query.statusCategory = params.statusCategory;
    if (params.displayStatus) query.displayStatus = params.displayStatus;

    const search = params.search?.trim();
    if (search) query.search = search;
    if (params.excludeDeleted) query.excludeDeleted = "true";

    return query;
}

export interface AuthResponse {
    linkVerificationRequired?: boolean;
    linkChallengeToken?: string;
    emailVerificationRequired?: boolean;
    success: boolean;
    message?: string;
    code?: string;
    hasKakaoAccount?: boolean;
    errors?: string[];
}

export interface EformsignAuthRequestOptions {
    force?: boolean;
}

export interface LoginResponse extends AuthResponse {
    accessToken?: string;
    refreshToken?: string;
    user?: string;
}

// Auth API
export const authApi = {
    kakaoLogin: () => {
        // client=mobile tells the backend to return to the mobile domain (m.staff.*)
        // after the Kakao round-trip; it is carried through the OAuth `state` param.
        window.location.href = `${PUBLIC_BACKEND_BASE_URL}/auth/kakao?client=mobile`;
    },

    // Email authentication
    register: async (params: RegisterRequest): Promise<AuthResponse> => {
        const { data } = await api.post('/auth/register', params, {
            headers: { [ACCOUNT_LINK_VERSION_HEADER]: ACCOUNT_LINK_VERSION },
        });
        return data;
    },

    verifyRegisterLink: async (challengeToken: string, code: string): Promise<AuthResponse & { emailVerificationRequired?: boolean; linked?: boolean }> => {
        const { data } = await api.post('/auth/register/link/verify', { challengeToken, code });
        return data;
    },

    getBranches: async (): Promise<{ id: string; name: string }[]> => {
        const { data } = await api.get('/auth/branches/all');
        return data;
    },

    checkEmailExists: async (email: string): Promise<{ exists: boolean }> => {
        const { data } = await api.get('/auth/check-email', {
            params: { email },
        });
        return {
            exists: data?.exists === true,
        };
    },

    login: async (email: string, password: string): Promise<LoginResponse> => {
        const { data } = await api.post('/auth/login', { email, password });
        return data;
    },

    verifyEmail: async (token: string): Promise<AuthResponse> => {
        const { data } = await api.post('/auth/verify-email', { token });
        return data;
    },

    forgotPassword: async (email: string): Promise<AuthResponse> => {
        const { data } = await api.post('/auth/forgot-password', { email });
        return data;
    },

    resetPassword: async (token: string, newPassword: string): Promise<AuthResponse> => {
        const { data } = await api.post('/auth/reset-password', { token, newPassword });
        return data;
    },

    resendVerification: async (email: string): Promise<AuthResponse> => {
        const { data } = await api.post('/auth/resend-verification', { email });
        return data;
    },

    linkPassword: async (password: string): Promise<AuthResponse> => {
        const { data } = await api.post('/auth/link-password', { password });
        return data;
    },
};

// eformsign APIs
// Note: axios client baseURL is '/api', so paths here should NOT include '/api/' prefix
export const eformsignApi = {
    getLinkConfirmations: async (clientId?: number): Promise<EformsignLinkConfirmation[]> => {
        const { data } = await api.get('/eformsign-docs/link-confirmations', { params: clientId === undefined ? undefined : { clientId } });
        return data;
    },
    generateSignature: async (executionTime: number) => {
        const { data } = await api.post('/generate-signature', { executionTime });
        return data;
    },
    /** @deprecated Provider authentication is server-custodied; this path is a 410 tombstone. */
    // After repeated upstream 5xx responses, background callers back off and then stop
    // retrying until a user-driven flow forces a fresh attempt.
    authenticate: async (
        executionTime: number,
        options?: EformsignAuthRequestOptions,
    ): Promise<{ success: boolean }> => {
        assertAutomaticEformsignAuthAllowed(options?.force === true);

        try {
            const { data } = await api.post('/access-token', { executionTime });
            resetEformsignAuthFailureState();
            return data;
        } catch (error) {
            recordEformsignAuthFailure(error);
            throw error;
        }
    },
    getAuthStatus: async (): Promise<EformsignAuthStatusResponse> => {
        const { data } = await api.get('/eformsign/auth-status');
        return data;
    },
    reRequestDocument: async (
        documentId: string,
        params: EformsignReRequestDocumentRequest
    ): Promise<{ status?: string; code?: string; message?: string }> => {
        const { data } = await api.post(`/eformsign/documents/${documentId}/re-request`, params);
        return data;
    },
    /** @deprecated Browser provider primitives are tombstoned; use dispatchHeadless. */
    generateDocument: async (contractData: ContractDataDto, clientId: number) => {
        const { data } = await api.post('/generate-document', { contractData, clientId });
        return data;
    },
    // BJJ-90: backend-driven creation dispatch. Drives the eformsign iframe gate sequence
    // (mode:"01") via headless Chromium so staff don't see the iframe. Returns ok:false
    // with reason on any failure so the caller can fall back to the legacy iframe modal.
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
        }, {
            timeout: HEADLESS_DISPATCH_TIMEOUT_MS,
        });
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
    /** @deprecated Browser provider primitives are tombstoned; use finalizeHeadless. */
    generateStaffDocument: async (documentId: string, prefillEndDate?: string) => {
        const { data } = await api.post('/generate-staff-document', {
            documentId,
            prefillEndDate,
        });
        return data;
    },
    // BJJ-90: backend-driven finalize. Drives the mode:"02" iframe gate sequence
    // via headless Chromium. Falls back to iframe (generateStaffDocument) on ok:false.
    finalizeHeadless: async (
        documentId: string,
        prefillEndDate?: string,
        progressId?: string,
    ): Promise<FinalizeHeadlessResponse> => {
        let totalDurationMs = 0;
        for (let attempt = 1; attempt <= MAX_PROVIDER_FINALIZE_STEPS; attempt += 1) {
            const { data } = await api.post('/eformsign-docs/finalize-headless', {
                documentId,
                prefillEndDate,
                progressId,
            }, {
                timeout: HEADLESS_FINALIZE_TIMEOUT_MS,
            });
            const result = data as FinalizeHeadlessResponse;
            totalDurationMs += result.durationMs ?? 0;
            if (!result.ok || result.completed !== false) {
                return { ...result, durationMs: totalDurationMs };
            }
        }
        return {
            ok: false,
            // Legacy alias kept for existing reason-based consumers; the
            // additive members below carry the registered code and outcome
            // (BJJ-319 phase 5-4b contract).
            reason: "provider_workflow_incomplete",
            fallbackHint: "manual_check",
            durationMs: totalDurationMs,
            code: "DOCUMENT_FINALIZE_UNCONFIRMED",
            outcome: "UNKNOWN",
            recovery: { action: "CHECK_STATUS", retry: { mode: "NEVER" } },
        };
    },
    // Create eformsign doc record to track document in local DB
    createDocRecord: async (params: CreateEformsignDocRecordRequest) => {
        const { data } = await api.post('/eformsign-docs', params);
        return data;
    },
    getDocumentClientNames: async (): Promise<EformsignDocClientSummary[]> => {
        const { data } = await api.get('/eformsign-docs/client-names');
        return data;
    },
    getServiceRecordTemplateId: async (): Promise<ServiceRecordTemplateIdResponse> => {
        const { data } = await api.get('/eformsign-docs/feedback-template-id');
        return data;
    },
    // Documents APIs - token is read from httpOnly cookie on server
    // Note: eformsign routes use /eformsign prefix to avoid conflict with file storage /documents
    // Unified endpoint - server applies filters BEFORE slicing, so limit/skip paginate
    // the filtered set (see backend eformsign.controller.ts document list handlers).
    getAllDocuments: async (params?: GetAllDocumentsParams): Promise<EformsignDocumentsResponse> => {
        const { data } = await api.get('/eformsign/documents', {
            params: buildDocumentListParams(params),
        });
        return data;
    },
    // Raw per-document status signals with the same pre-slice filters as the list.
    // Used to fold filter-pill counts client-side without fetching full documents.
    getStatusCounts: async (
        params?: Pick<GetAllDocumentsParams, "section" | "search" | "excludeDeleted">,
    ): Promise<EformsignStatusCountsResponse> => {
        const { data } = await api.get('/eformsign/documents/status-counts', {
            params: buildDocumentListParams(params),
        });
        return data;
    },
    /** Values of a document at the review step, read from the document itself. */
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
            { timeout: HEADLESS_FINALIZE_TIMEOUT_MS },
        );
        return data;
    },
    getDocument: async (documentId: string): Promise<EformsignDocumentsResponse["documents"][number]> => {
        const { data } = await api.get(`/eformsign/documents/${documentId}`);
        return data;
    },
    getDocumentClientCandidate: async (
        documentId: string,
    ): Promise<EformsignContractClientCandidateResponse> => {
        const { data } = await api.get(
            `/eformsign/documents/${encodeURIComponent(documentId)}/client-candidate`,
        );
        return data;
    },
    getDocumentDownloadUrl: (documentId: string): string =>
        `/api/eformsign/documents/${encodeURIComponent(documentId)}/download_files?fileType=document`,
    getDocumentReceiptDownloadUrl: (documentId: string): string =>
        `/api/eformsign/documents/${encodeURIComponent(documentId)}/download_files?fileType=document&format=receipt-png`,
    getDocumentPreviewUrl: (documentId: string): string =>
        `/api/eformsign/documents/${encodeURIComponent(documentId)}/download_files?fileType=document`,
    prepareReceiptLink: async (clientId: number): Promise<ReceiptLinkPreparation> => {
        const { data } = await api.post<ReceiptLinkPreparation>('/receipt-links/prepare', { clientId });
        return data;
    },
    sendReceiptLink: async (
        documentId: string,
        expected?: { clientId?: number; recipientPhone?: string },
    ): Promise<{ jobId: string; scheduledFor: string; clientName: string }> => {
        const { data } = await api.post('/receipt-links/send', {
            documentId,
            ...(expected?.clientId !== undefined ? { clientId: expected.clientId } : {}),
            ...(expected?.recipientPhone !== undefined ? { recipientPhone: expected.recipientPhone } : {}),
        });
        return data;
    },
    getInProgressDocuments: async (): Promise<EformsignDocumentsResponse> => {
        const { data } = await api.get<EformsignApiListResponse>('/eformsign/documents/in-progress');
        return normalizeDocumentListResponse(data);
    },
    getCompletedDocuments: async (): Promise<EformsignDocumentsResponse> => {
        const { data } = await api.get<EformsignApiListResponse>('/eformsign/documents/completed');
        return normalizeDocumentListResponse(data);
    },
    getRejectedDocuments: async (): Promise<EformsignDocumentsResponse> => {
        const { data } = await api.get<EformsignApiListResponse>('/eformsign/documents/rejected');
        return normalizeDocumentListResponse(data);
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
    voidDocument: async (documentId: string): Promise<VoidContractDocumentResponse> => {
        const { data } = await api.post<VoidContractDocumentResponse>(`/eformsign/documents/${encodeURIComponent(documentId)}/void`);
        return data;
    },
    // Legacy alias
    getDocuments: async (): Promise<EformsignDocumentsResponse> => {
        const { data } = await api.get('/eformsign/documents');
        return data;
    },
}

export async function withEformsignReauth<T>(fn: () => Promise<T>): Promise<T> {
    // Provider credentials are not browser state. Application-session recovery
    // belongs to the authenticated API client; retrying a retired provider
    // token route here would reintroduce the legacy boundary.
    return fn();
}

export type {
    MessageAutomationPastTriggerConfig,
    MessageAutomationPoliciesResponse,
    MessageAutomationPolicy,
    MessageAutomationPolicyRow,
    MessageSettingsPolicyActivation,
    MessageSettingsPolicyId,
    StoredMessageSettingsPolicyId,
    MessageSenderApprovalResponse,
    MessageSenderApprovalStatus,
};

export interface ClientRegistrationPolicy {
    clientAutoRegistration: boolean;
    greetingOnAutoRegistration: boolean;
}

export type ClientRegistrationPolicyPatch = Partial<ClientRegistrationPolicy>;

export interface NotificationPreferencesResponse {
    emailNotificationsEnabled: boolean;
    updatedAt?: string;
}

export const settingsApi = {
    getMessageAutomationConfig: async (branchId: string): Promise<MessageAutomationPolicyConfigResponse> => {
        const { data } = await api.get('/settings/message-automation-policies/config', { params: { expectedBranchId: branchId } });
        return data;
    },
    updateMessageAutomationConfig: async (request: UpdateMessageAutomationPolicyConfigRequest, branchId: string): Promise<MessageAutomationPolicyConfigResponse> => {
        const { data } = await api.put('/settings/message-automation-policies/config', request, { params: { expectedBranchId: branchId } });
        return data;
    },
    previewMessageAutomationConfig: async (configuration: MessageAutomationPolicyConfiguration, branchId: string, expectedVersion: string | null): Promise<MessageAutomationPolicyPreviewResponse> => {
        const { data } = await api.post('/settings/message-automation-policies/config/preview', { expectedVersion, configuration }, { params: { expectedBranchId: branchId } });
        return data;
    },
    getClientRegistrationPolicy: async (): Promise<ClientRegistrationPolicy> => {
        const { data } = await api.get("/settings/client-registration-policy");
        return data;
    },
    updateClientRegistrationPolicy: async (
        patch: ClientRegistrationPolicyPatch,
    ): Promise<ClientRegistrationPolicy> => {
        const { data } = await api.put("/settings/client-registration-policy", patch);
        return data;
    },
    getMessageSenderApproval: async (): Promise<MessageSenderApprovalResponse> => {
        const { data } = await api.get("/settings/message-sender-approval");
        return data;
    },
    getMessageAutomationPolicies: async (): Promise<MessageAutomationPoliciesResponse> => {
        const { data } = await api.get("/settings/message-automation-policies");
        return data;
    },
    getContractAutomationPolicies: async (): Promise<ContractAutomationPoliciesResponse> => {
        const { data } = await api.get("/settings/contract-automation-policies");
        return data;
    },
    updateContractAutoFinalizeConfig: async (
        config: ContractAutoFinalizeConfig,
    ): Promise<ContractAutoFinalizeConfig> => {
        const { data } = await api.put("/settings/contract-automation-policies/auto-finalize", config);
        return data;
    },
    updateMessageAutomationPastTriggerConfig: async (
        config: MessageAutomationPastTriggerConfig,
    ): Promise<MessageAutomationPastTriggerConfig> => {
        const { data } = await api.put("/settings/message-automation-policies/past-trigger", config);
        return data;
    },
    updateMessageSettingsPolicyActivation: async (
        policyId: StoredMessageSettingsPolicyId,
        enabled: boolean,
    ): Promise<MessageSettingsPolicyActivation> => {
        const { data } = await api.put(
            `/settings/message-policy-activations/${policyId}`,
            { enabled },
        );
        return data;
    },
    requestMessageSenderApproval: async (): Promise<MessageSenderApprovalResponse> => {
        const { data } = await api.post("/settings/message-sender-approval/request", {});
        return data;
    },
    getNotificationPreferences: async (): Promise<NotificationPreferencesResponse> => {
        const { data } = await api.get("/settings/notification-preferences");
        return data;
    },
    updateNotificationPreferences: async (
        emailNotificationsEnabled: boolean,
    ): Promise<NotificationPreferencesResponse> => {
        const { data } = await api.put("/settings/notification-preferences", {
            emailNotificationsEnabled,
        });
        return data;
    },
}

/** Group transport is kept here so mobile branch-scoped orchestration owns its cache. */
export const messageRuleGroupsApi = {
    list: async (branchId: string): Promise<MessageTriggerRuleGroupList> => {
        const { data } = await api.get('/message-trigger-rule-groups', { params: { expectedBranchId: branchId } });
        if (!data || !Array.isArray(data.groups) || !Array.isArray(data.standaloneRules)) throw new Error('자동 전송 규칙을 불러오지 못했습니다.');
        return data;
    },
    create: async (draft: CreateMessageTriggerRuleGroupDto, branchId: string): Promise<MessageTriggerRuleGroupView> => {
        const { data } = await api.post('/message-trigger-rule-groups', draft, { params: { expectedBranchId: branchId } });
        return data;
    },
    update: async (id: string, draft: UpdateMessageTriggerRuleGroupDto, branchId: string): Promise<MessageTriggerRuleGroupView> => {
        const { data } = await api.put(`/message-trigger-rule-groups/${encodeURIComponent(id)}`, draft, { params: { expectedBranchId: branchId } });
        return data;
    },
    remove: async (id: string, expectedVersion: number, branchId: string): Promise<void> => {
        await api.delete(`/message-trigger-rule-groups/${encodeURIComponent(id)}`, { params: { expectedBranchId: branchId }, data: { expectedVersion } });
    },
    preview: async (draft: PreviewMessageTriggerRuleGroupDto, branchId: string): Promise<MessageTriggerRuleGroupPreviewResponse> => {
        const { data } = await api.post('/message-trigger-rule-groups/preview', draft, { params: { expectedBranchId: branchId } });
        return data;
    },
};
