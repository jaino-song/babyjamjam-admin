import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";

import { EformsignDocumentMirrorService } from "application/services/eformsign-document-mirror.service";
import { AreaTemplateService } from "application/services/area-template.service";
import { AdoptEformsignDocUsecase } from "application/usecases/eformsign-doc/adopt-eformsign-doc.usecase";
import { FetchAllEformsignDocsFromApiUsecase } from "application/usecases/eformsign-doc/fetch-all-eformsign-docs-from-api.usecase";
import { FetchEformsignDocFromApiUsecase } from "application/usecases/eformsign-doc/fetch-eformsign-doc-from-api.usecase";
import {
    EformsignCredentialBoundary,
    type EformsignProviderPrincipal,
} from "application/services/eformsign-credential-boundary.service";
import {
    EFORMSIGN_COMPLETED_STATUS_CODES,
    TERMINAL_STATUS_CODES,
    isFinalContractCompletionStatus,
} from "domain/constants/eformsign-doc-status.constants";
import { EformsignDocumentJobEntity } from "domain/entities/eformsign-document-job.entity";
import {
    EFORMSIGN_DOCUMENT_JOB_REPOSITORY,
    IEformsignDocumentJobRepository,
} from "domain/repositories/eformsign-document-job.repository.interface";
import { normalizeEformsignStatusCode } from "domain/utils/eformsign-status-code";

const CREATION_MATCH_SKEW_MS = 5_000;

export type EformsignDocumentJobReconciliationStatus =
    | "completed"
    | "requires_attention";

export interface EformsignDocumentJobReconciliationResult {
    status: EformsignDocumentJobReconciliationStatus;
    documentId?: string;
    reason?: string;
    recordedAttempts?: number | null;
    /**
     * Set for a completed creation: true only when this run still held the job's
     * lease, so the completion is this run's to act on. Absent for other results.
     */
    completionRecorded?: boolean;
    /**
     * Set by a `requires_attention` result: the row this run moved, or null when
     * the lease was lost and another process owns it. Undefined when nothing was
     * attempted (no lease). Status alone is not proof of a transition.
     */
    transitioned?: EformsignDocumentJobEntity | null;
}

/**
 * Resolves jobs after the provider may have accepted a send but the local
 * browser run did not receive a trustworthy terminal response. This service
 * never submits a provider operation; it only reads and adopts a unique state.
 */
@Injectable()
export class EformsignDocumentJobReconciliationService {
    private readonly logger = new Logger(EformsignDocumentJobReconciliationService.name);

    constructor(
        @Inject(EFORMSIGN_DOCUMENT_JOB_REPOSITORY)
        private readonly repository: IEformsignDocumentJobRepository,
        private readonly credentialBoundary: EformsignCredentialBoundary,
        private readonly fetchAllDocumentsUsecase: FetchAllEformsignDocsFromApiUsecase,
        private readonly fetchDocumentUsecase: FetchEformsignDocFromApiUsecase,
        private readonly adoptEformsignDocUsecase: AdoptEformsignDocUsecase,
        @Optional() private readonly documentMirrorService?: EformsignDocumentMirrorService,
        @Optional() private readonly areaTemplateService?: AreaTemplateService,
    ) {}

    async reconcile(
        job: EformsignDocumentJobEntity,
        principal: EformsignProviderPrincipal,
    ): Promise<EformsignDocumentJobReconciliationResult> {
        try {
            const capability = job.jobType === "create_document"
                ? "contract.adopt"
                : "contract.finalize";
            return await this.credentialBoundary.withCredentials(
                principal,
                capability,
                async ({ accessToken }) => job.jobType === "create_document"
                    ? this.reconcileCreation(job, accessToken, principal)
                    : this.reconcileFinalization(job, accessToken, principal),
            );
        } catch (error) {
            try {
                captureBackendError(error, { handled: true, operation: "document-job-provider-read" });
            } catch { /* Observability must not change job handling. */ }
            this.logger.warn(`Eformsign job ${job.id} reconciliation could not read provider state`);
            return this.requiresAttention(job, "PROVIDER_STATE_UNAVAILABLE");
        }
    }

    private async reconcileCreation(
        job: EformsignDocumentJobEntity,
        accessToken: string,
        principal: EformsignProviderPrincipal,
    ): Promise<EformsignDocumentJobReconciliationResult> {
        const startedAt = (job.startedAt ?? job.createdAt).getTime();
        const now = Date.now();
        let candidates = (await this.fetchAllDocumentsUsecase.execute(accessToken))
            .filter((document) => document.created_date >= startedAt - CREATION_MATCH_SKEW_MS)
            .filter((document) => document.created_date <= now + CREATION_MATCH_SKEW_MS)
            .sort((left, right) => right.created_date - left.created_date);

        const payload = job.payload?.["contractData"];
        const contractData = payload && typeof payload === "object"
            ? payload as { customerName?: unknown; area?: unknown }
            : undefined;
        const customerName = readString(contractData?.customerName);
        const area = readString(contractData?.area);
        if (!customerName) {
            return this.requiresAttention(job, "MISSING_CREATION_RECONCILIATION_HINTS");
        }
        if (this.areaTemplateService && area) {
            const expectedTemplate = await this.areaTemplateService.findByArea(job.branchId, area);
            if (expectedTemplate?.templateId) {
                candidates = candidates.filter((document) => document.template?.id === expectedTemplate.templateId);
            }
        }

        const titleMatches = candidates.filter((document) =>
            document.document_name?.includes(customerName),
        );
        if (titleMatches.length > 0) {
            candidates = titleMatches;
        } else {
            const fieldMatches: typeof candidates = [];
            for (const candidate of candidates.slice(0, 10)) {
                try {
                    const detail = await this.fetchDocumentUsecase.execute(accessToken, candidate.id);
                    const customerField = detail.fields?.find((field) => field.id === "이용자 성명");
                    if (customerField?.value?.trim() === customerName) {
                        fieldMatches.push(candidate);
                    }
                } catch (error) {
                    try {
                        captureBackendError(error, { handled: true, operation: "document-job-provider-detail-read" });
                    } catch { /* Observability must not change job handling. */ }
                    // A failed detail read is insufficient evidence for adoption.
                }
            }
            candidates = fieldMatches;
        }

        if (candidates.length !== 1 || !candidates[0]) {
            return this.requiresAttention(
                job,
                candidates.length === 0
                    ? "PROVIDER_DOCUMENT_NOT_FOUND"
                    : "AMBIGUOUS_PROVIDER_STATE",
            );
        }
        if (job.clientId === null) {
            return this.requiresAttention(job, "MISSING_CLIENT_FOR_ADOPTION");
        }

        const documentId = candidates[0].id;
        try {
            await this.adoptEformsignDocUsecase.execute(job.branchId, {
                documentId,
                clientId: job.clientId,
            }, principal);
        } catch (error) {
            try {
                captureBackendError(error, { handled: true, operation: "document-job-adoption" });
            } catch { /* Observability must not change job handling. */ }
            this.logger.warn(`Eformsign job ${job.id} provider document adoption failed`);
            return this.requiresAttention(job, "ADOPTION_FAILED");
        }

        if (!job.leaseToken) return this.requiresAttention(job, "MISSING_JOB_LEASE");
        const completed = await this.repository.markCompleted(job.id, job.leaseToken, documentId);
        return { status: "completed", documentId, completionRecorded: Boolean(completed) };
    }

    private async reconcileFinalization(
        job: EformsignDocumentJobEntity,
        accessToken: string,
        principal: EformsignProviderPrincipal,
    ): Promise<EformsignDocumentJobReconciliationResult> {
        const documentId = job.documentId ?? readString(job.payload?.["documentId"]);
        if (!documentId) {
            return this.requiresAttention(job, "MISSING_PROVIDER_DOCUMENT_ID");
        }

        const document = await this.fetchDocumentUsecase.execute(accessToken, documentId);
        const statusCode = normalizeEformsignStatusCode(document.current_status?.status_type);
        const isNightlyContract = job.source === "auto_finalize";
        const completed = isNightlyContract
            ? isFinalContractCompletionStatus(statusCode)
            : EFORMSIGN_COMPLETED_STATUS_CODES.has(statusCode);
        if (!completed) {
            const terminalFailure = TERMINAL_STATUS_CODES.has(statusCode)
                && !(isNightlyContract && statusCode === "062");
            return this.requiresAttention(
                job,
                terminalFailure ? "PROVIDER_TERMINAL_FAILURE" : "PROVIDER_STATE_UNFINISHED",
            );
        }

        if (this.documentMirrorService) {
            try {
                await this.documentMirrorService.syncDocument(documentId, principal, {
                    force: true,
                    suppressOutboundAutomation: true,
                    strictCompletionReconciliation: true,
                });
            } catch (error) {
                try {
                    captureBackendError(error, { handled: true, operation: "document-job-completion-mirror" });
                } catch { /* Observability must not change job handling. */ }
                this.logger.warn(`Eformsign job ${job.id} completion mirror failed`);
                return this.requiresAttention(job, "COMPLETION_MIRROR_FAILED");
            }
        }

        if (!job.leaseToken) return this.requiresAttention(job, "MISSING_JOB_LEASE");
        await this.repository.markCompleted(job.id, job.leaseToken, documentId);
        return { status: "completed", documentId };
    }

    private async requiresAttention(
        job: EformsignDocumentJobEntity,
        reason: string,
    ): Promise<EformsignDocumentJobReconciliationResult> {
        if (!job.leaseToken) return { status: "requires_attention", reason: "MISSING_JOB_LEASE" };
        const transitioned = await this.repository.markRequiresAttention(
            job.id,
            job.leaseToken,
            reason,
        );
        return {
            status: "requires_attention",
            reason,
            recordedAttempts: transitioned?.autoFinalizeOutcomeAttempts ?? null,
            transitioned,
        };
    }
}

function readString(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const normalized = value.trim();
    return normalized || undefined;
}
