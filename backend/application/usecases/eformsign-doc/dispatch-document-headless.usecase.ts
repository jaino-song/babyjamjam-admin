import { CONTRACT_GATE_IDLE_BEFORE_CLICK } from "domain/repositories/eformsign-contract-recovery.repository.interface";
import { ConflictException, HttpException, Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { PROBLEM_CATALOG } from "@babyjamjam/shared/errors/problem-details";
import type { ProblemCode, ProblemOutcome, ProblemRecovery } from "@babyjamjam/shared/errors/problem-details";
import { assertEformsignPhone } from "infrastructure/config/eformsign-recipient-policy";
import { OutboundRecipientBlockedError } from "infrastructure/config/outbound-recipient-policy";
import { createHash } from "node:crypto";
import { ContractDataDto } from "application/dto/contract.dto";
import { parseContractCopaymentReceivedDate } from "application/utils/contract-copayment-date";
import { EformsignService } from "application/services/eformsign.service";
import {
    EformsignTemplateWorkflowError,
    EformsignTemplateWorkflowUnavailableError,
    parseEformsignTemplateWorkflow,
    type EformsignTemplateWorkflow,
} from "application/utils/eformsign-template-workflow";
import { EformsignHeadlessService } from "infrastructure/automation/eformsign-headless.service";
import { AreaTemplateService } from "application/services/area-template.service";
import { CLIENT_REPOSITORY, IClientRepository } from "domain/repositories/client.repository.interface";
import { EFORMSIGN_DOC_REPOSITORY, IEformsignDocRepository } from "domain/repositories/eformsign-doc.repository.interface";
import { EFORMSIGN_CLIENT_REPOSITORY, IEformsignClientRepository } from "domain/repositories/eformsign.client.interface";
import { EFORMSIGN_DOCUMENT_KIND } from "domain/entities/eformsign-doc.entity";
import {
    EFORMSIGN_COMPLETED_STATUS_CODES,
    EFORMSIGN_REJECTED_STATUS_CODES,
    EFORMSIGN_REVOKE_REQUESTED_STATUS_DETAIL,
    TERMINAL_STATUS_CODES,
    isReviewerRejectedStatus,
    isRevokeRequestedStatus,
} from "domain/constants/eformsign-doc-status.constants";
import {
    EformsignCredentialBoundary,
    type EformsignProviderPrincipal,
} from "application/services/eformsign-credential-boundary.service";
import { CreateEformsignDocUsecase } from "./create-eformsign-doc.usecase";
import { FetchEformsignDocFromApiUsecase } from "./fetch-eformsign-doc-from-api.usecase";
import { FetchAllEformsignDocsFromApiUsecase } from "./fetch-all-eformsign-docs-from-api.usecase";
import { EformsignHeadlessProgressService } from "application/services/eformsign-headless-progress.service";
import type { EformsignHeadlessProgressStep } from "application/services/eformsign-headless-progress.service";
import { ContractClientAssignmentGuardService } from "application/services/contract-client-assignment-guard.service";
import { EformsignDispatchBoundaryService } from "application/services/eformsign-dispatch-boundary.service";
import { eformsignExpiryDateFromRemainingDays } from "domain/utils/eformsign-expiry-date";
import { sanitizeEformsignErrorMessage } from "application/utils/eformsign-error-message";
import { ContractRecoveryError, type ContractWorkerContext } from "domain/repositories/eformsign-contract-recovery.repository.interface";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import { assertRequiredPhone, InvalidPhoneError } from "application/utils/normalize-phone";
import {
    EformsignOperationAlreadyRunningError,
    EformsignOperationLease,
    EformsignOperationLockService,
    EformsignOperationLockUnavailableError,
} from "infrastructure/locking/eformsign-operation-lock.service";

const DEFAULT_DOCUMENT_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
const CREATED_DOCUMENT_RETRY_DELAYS_MS = [0, 500, 1_000, 2_000, 4_000, 8_000] as const;
// Leave 40s beneath the 170s proxy ceiling for the final status read and local
// persistence after a remote document has been identified.
const HEADLESS_CREATE_RECONCILIATION_DEADLINE_MS = 130_000;
const CREATED_DOCUMENT_DETAIL_READ_TIMEOUT_MS = 5_000;
const DISPATCH_CONFLICT_MANUAL_REVIEW_REASON = "dispatch_conflict_manual_review_required";

class CreatedDocumentReconciliationDeadlineError extends Error {}

const REGISTERED_PROBLEM_CODES: ReadonlySet<string> = new Set(Object.keys(PROBLEM_CATALOG));

/**
 * BJJ-319 phase 5-4a additive contract. The legacy `reason` token stays the
 * compatibility alias; these are its registered problem-code counterparts with
 * the business outcome and recovery guidance. `recovery.retry.mode` is always
 * "NEVER": the dispatch protocol recovers through status checks, adoption and
 * manual verification (EM-RETRY-06), never through an automatic re-send.
 */
const RECOVERY_NONE: ProblemRecovery = Object.freeze({ action: "NONE", retry: { mode: "NEVER" } } as const);
const RECOVERY_CHECK_STATUS: ProblemRecovery = Object.freeze({ action: "CHECK_STATUS", retry: { mode: "NEVER" } } as const);

const DISPATCH_REASON_PROBLEMS: Readonly<Record<string, {
    code: ProblemCode;
    outcome: ProblemOutcome;
    recovery: ProblemRecovery;
}>> = Object.freeze({
    invalid_customer_phone: { code: "INVALID_CUSTOMER_PHONE", outcome: "NOT_APPLIED", recovery: RECOVERY_NONE },
    invalid_provider_phone: { code: "INVALID_PROVIDER_PHONE", outcome: "NOT_APPLIED", recovery: RECOVERY_NONE },
    operation_in_progress: { code: "DOCUMENT_DISPATCH_IN_PROGRESS", outcome: "NOT_APPLIED", recovery: RECOVERY_NONE },
    operation_lock_unavailable: { code: "DOCUMENT_LOCK_UNAVAILABLE", outcome: "NOT_APPLIED", recovery: RECOVERY_NONE },
    operation_lock_lost: { code: "DOCUMENT_LOCK_LOST", outcome: "NOT_APPLIED", recovery: RECOVERY_NONE },
    duplicate_pending_document: { code: "DUPLICATE_PENDING_DOCUMENT", outcome: "NOT_APPLIED", recovery: RECOVERY_NONE },
    dispatch_already_accepted: { code: "DISPATCH_ALREADY_ACCEPTED", outcome: "UNKNOWN", recovery: RECOVERY_CHECK_STATUS },
    dispatch_uncertain_manual_reconciliation_required: { code: "DISPATCH_UNCERTAIN", outcome: "UNKNOWN", recovery: RECOVERY_CHECK_STATUS },
    remote_unconfirmed: { code: "REMOTE_DOCUMENT_UNCONFIRMED", outcome: "UNKNOWN", recovery: RECOVERY_CHECK_STATUS },
    local_persist_failed: { code: "DOCUMENT_LOCAL_PERSIST_FAILED", outcome: "PARTIALLY_APPLIED", recovery: RECOVERY_CHECK_STATUS },
});

/**
 * The additive failure fields for a dispatch `reason`. Known reason tokens map
 * 1:1 to their registered code; a reason that already IS a registered problem
 * code (guard rejections surfaced by the catch) keeps its own code; anything
 * else is a sanitized provider/infra failure covered by the catch-all code.
 */
function dispatchProblemFields(reason: string): {
    code: ProblemCode;
    outcome: ProblemOutcome;
    recovery: ProblemRecovery;
} {
    const mapped = DISPATCH_REASON_PROBLEMS[reason];
    if (mapped) return mapped;
    if (REGISTERED_PROBLEM_CODES.has(reason)) {
        return { code: reason as ProblemCode, outcome: "NOT_APPLIED", recovery: RECOVERY_NONE };
    }
    return { code: "DOCUMENT_DISPATCH_FAILED", outcome: "NOT_APPLIED", recovery: RECOVERY_NONE };
}

/**
 * Guard rejections arrive as registered problem bodies; their public code is
 * the stable dispatch reason the headless UI maps to its own copy. Everything
 * else keeps the sanitized error message.
 */
function registeredProblemCode(error: unknown): ProblemCode | undefined {
    if (!(error instanceof HttpException)) return undefined;
    const response = error.getResponse();
    if (typeof response !== "object" || response === null) return undefined;
    const code = (response as { code?: unknown }).code;
    return typeof code === "string" && REGISTERED_PROBLEM_CODES.has(code)
        ? code as ProblemCode
        : undefined;
}

function invalidContractPhoneField(contractData: ContractDataDto): string | null {
    const phoneFields: Array<[string, unknown]> = [
        ["customerContact", contractData.customerContact],
        ["caretaker1Contact", contractData.caretaker1Contact],
        ["issuerPhone", contractData.issuerPhone],
    ];
    for (const [field, value] of phoneFields) {
        // Missing optional/internal fields are handled by the existing flow;
        // a supplied value must still be a canonicalizable Korean phone.
        if (value === undefined || value === null) continue;
        if (typeof value !== "string" || value.trim().length === 0) return field;
        try {
            assertRequiredPhone(value);
        } catch (error) {
            if (error instanceof InvalidPhoneError) return field;
            throw error;
        }
    }
    return null;
}

export interface DispatchHeadlessParams {
    contractData: ContractDataDto;
    clientId: number;
    progressId?: string;
    force?: boolean;
    /** Set only by the synchronous creation controller. */
    saveCopaymentReceivedDate?: boolean;
    beforeGateClick?: () => Promise<void>;
    onProgress?: (step: EformsignHeadlessProgressStep) => void | Promise<void>;
}

export interface DispatchHeadlessSuccess {
    ok: true;
    documentId: string;
    durationMs: number;
}

export interface DispatchHeadlessFailure {
    ok: false;
    reason: string;
    fallbackHint?: "iframe" | "adopt" | "manual_check" | "adopt-or-manual";
    durationMs: number;
    failedStep?: EformsignHeadlessProgressStep;
    remoteDocumentId?: string;
    existingDocumentId?: string;
    idleCreationReleased?: true;
    dispatchIntentId?: string;
    /**
     * BJJ-319 phase 5-4a additive contract: every field above stays
     * byte-identical; these classify the same failure with the registered
     * problem code, the business outcome, and the recovery guidance.
     */
    code: ProblemCode;
    outcome: ProblemOutcome;
    recovery: ProblemRecovery;
}

export type DispatchHeadlessResult = DispatchHeadlessSuccess | DispatchHeadlessFailure;

interface CreatedDocumentStatus {
    statusType: string;
    statusDetail: string;
    stepType: string;
    stepIndex: string;
    stepName: string;
    expiredDate: Date;
    templateName?: string;
}

/**
 * Backend-driven creation flow:
 *   1. Build the SDK option payload (same as the iframe path).
 *   2. Hand it to EformsignHeadlessService, which loads the SDK in a hidden
 *      Chromium and walks the iframe gate sequence.
 *   3. On success, persist a doc record. On failure, return a fallback hint
 *      so the frontend can re-open the iframe modal.
 */
@Injectable()
export class DispatchDocumentHeadlessUsecase {
    private readonly logger = new Logger(DispatchDocumentHeadlessUsecase.name);

    constructor(
        private readonly eformsignService: EformsignService,
        private readonly headlessService: EformsignHeadlessService,
        private readonly areaTemplateService: AreaTemplateService,
        private readonly credentialBoundary: EformsignCredentialBoundary,
        private readonly createEformsignDocUsecase: CreateEformsignDocUsecase,
        private readonly fetchEformsignDocFromApiUsecase: FetchEformsignDocFromApiUsecase,
        private readonly progressService: EformsignHeadlessProgressService,
        @Inject(CLIENT_REPOSITORY) private readonly clientRepository: IClientRepository,
        private readonly assignmentGuard: ContractClientAssignmentGuardService,
        @Inject(EFORMSIGN_DOC_REPOSITORY) private readonly eformsignDocRepository: IEformsignDocRepository,
        private readonly fetchAllEformsignDocsFromApiUsecase: FetchAllEformsignDocsFromApiUsecase,
        @Inject(EFORMSIGN_CLIENT_REPOSITORY) private readonly eformsignClient: IEformsignClientRepository,
        @Optional() private readonly operationLock?: EformsignOperationLockService,
        @Optional() private readonly dispatchBoundary?: EformsignDispatchBoundaryService,
    ) {}

    async execute(
        branchId: string,
        params: DispatchHeadlessParams,
        principal: EformsignProviderPrincipal,
        worker?: ContractWorkerContext,
    ): Promise<DispatchHeadlessResult> {
        const explicitDate = parseContractCopaymentReceivedDate(params.contractData);
        const dateToSave = params.saveCopaymentReceivedDate && !worker ? explicitDate : undefined;
        if (dateToSave && !this.dispatchBoundary) throw new ContractRecoveryError("RECOVERY_UNAVAILABLE", 503);
        const invalidPhoneField = invalidContractPhoneField(params.contractData);
        if (invalidPhoneField) {
            const invalidPhoneReason = invalidPhoneField === "customerContact"
                ? "invalid_customer_phone"
                : "invalid_provider_phone";
            return {
                ok: false,
                reason: invalidPhoneReason,
                fallbackHint: "manual_check",
                durationMs: 0,
                ...dispatchProblemFields(invalidPhoneReason),
            };
        }
        if (!this.operationLock) {
            return this.executeUnlocked(branchId, params, principal, undefined, worker, dateToSave);
        }
        const start = Date.now();
        try {
            return await this.operationLock.runExclusive(
                `create:${branchId}:${params.clientId}`,
                (lease) => this.executeUnlocked(branchId, params, principal, lease, worker, dateToSave),
            );
        } catch (error) {
            if (error instanceof EformsignOperationAlreadyRunningError) {
                return {
                    ok: false,
                    reason: "operation_in_progress",
                    fallbackHint: "manual_check",
                    durationMs: Date.now() - start,
                    ...dispatchProblemFields("operation_in_progress"),
                };
            }
            if (error instanceof EformsignOperationLockUnavailableError) {
                this.logger.error(sanitizeEformsignErrorMessage(error));
                return {
                    ok: false,
                    reason: "operation_lock_unavailable",
                    fallbackHint: "manual_check",
                    durationMs: Date.now() - start,
                    ...dispatchProblemFields("operation_lock_unavailable"),
                };
            }
            throw error;
        }
    }

    private async executeUnlocked(
        branchId: string,
        params: DispatchHeadlessParams,
        principal: EformsignProviderPrincipal,
        lease?: EformsignOperationLease,
        worker?: ContractWorkerContext,
        dateToSave?: Date,
    ): Promise<DispatchHeadlessResult> {
        const start = Date.now();
        let latestProgressStep: EformsignHeadlessProgressStep | undefined;
        let dispatchIntent: Awaited<ReturnType<EformsignDispatchBoundaryService["claim"]>>["intent"] | undefined;
            try {
            if (!this.dispatchBoundary || (worker && (principal.source !== "worker" || principal.branchId !== branchId))) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
            const assignment = await this.assignmentGuard.assertLiveAssignedProvider(
                branchId,
                params.clientId,
                params.contractData.caretaker1Contact,
            );
            assertEformsignPhone(params.contractData.customerContact);
            return await this.credentialBoundary.withCredentials(
                principal,
                "contract.dispatch",
                async ({ accessToken, refreshToken }) => {

            let templateId: string | undefined;
            let templateName: string | null = null;
            if (params.contractData.area) {
                const areaTemplate = await this.areaTemplateService.findByArea(branchId, params.contractData.area);
                templateId = areaTemplate?.templateId;
                templateName = areaTemplate?.templateName ?? null;
            }

            const localDocuments = await this.eformsignDocRepository.findByClientId(branchId, params.clientId);
            const latestLocalDocument = [...localDocuments]
                .sort((left, right) => right.createdDate.getTime() - left.createdDate.getTime())[0];
            if (!params.force) {
                const duplicate = localDocuments
                    .find((document) => (
                        document.templateId === (templateId ?? null)
                        // A voided (파기) contract is dead: a new one may be sent right after a void.
                        && !document.isVoided
                        && !TERMINAL_STATUS_CODES.has(document.statusType)
                        && start - document.createdDate.getTime() >= 0
                        && start - document.createdDate.getTime() <= DUPLICATE_WINDOW_MS
                    ));
                if (duplicate) {
                    return {
                        ok: false,
                        reason: "duplicate_pending_document",
                        existingDocumentId: duplicate.documentId,
                        durationMs: Date.now() - start,
                        ...dispatchProblemFields("duplicate_pending_document"),
                    };
                }
            }

            const effectiveTemplateId = this.eformsignService.resolveEffectiveTemplateId(templateId);
            let workflow: EformsignTemplateWorkflow;
            try {
                const workflowConfig = await this.eformsignClient.getTemplateWorkflowConfig(
                    accessToken,
                    effectiveTemplateId,
                );
                workflow = parseEformsignTemplateWorkflow(workflowConfig, effectiveTemplateId);
            } catch (error) {
                if (error instanceof EformsignTemplateWorkflowError) throw error;
                throw new EformsignTemplateWorkflowUnavailableError();
            }

            if (this.dispatchBoundary) {
                const generation = latestLocalDocument?.documentId ?? (params.force ? "force-initial" : "initial");
                const fingerprint = createHash("sha256")
                    .update(JSON.stringify({ contractData: params.contractData, templateId, generation }))
                    .digest("hex");
                let claim: Awaited<ReturnType<EformsignDispatchBoundaryService["claim"]>>;
                try {
                    claim = await this.dispatchBoundary.claimContract({
                        branchId,
                        clientId: params.clientId,
                        localDocumentId: latestLocalDocument?.id ?? null,
                        assignmentId: assignment?.scheduleId ?? null,
                        templateId: templateId ?? null,
                        action: "create",
                        generation,
                        fingerprint,
                    }, worker, {
                        contractData: params.contractData, force: params.force, workflow,
                        ...(dateToSave ? { copaymentReceivedDateToSave: dateToSave } : {}),
                    });
                } catch (error) {
                    if (error instanceof ConflictException) {
                        this.progressService.emit(
                            params.progressId,
                            "failed",
                            DISPATCH_CONFLICT_MANUAL_REVIEW_REASON,
                            latestProgressStep,
                        );
                        return {
                            ok: false,
                            reason: DISPATCH_CONFLICT_MANUAL_REVIEW_REASON,
                            fallbackHint: "manual_check",
                            durationMs: Date.now() - start,
                            failedStep: latestProgressStep,
                            ...dispatchProblemFields(DISPATCH_CONFLICT_MANUAL_REVIEW_REASON),
                        };
                    }
                    throw error;
                }
                if (claim.disposition === "already_accepted") {
                    return {
                        ok: false,
                        reason: "dispatch_already_accepted",
                        remoteDocumentId: claim.intent.providerDocumentId ?? undefined,
                        fallbackHint: "adopt-or-manual",
                        dispatchIntentId: claim.intent.id,
                        durationMs: Date.now() - start,
                        ...dispatchProblemFields("dispatch_already_accepted"),
                    };
                }
                if (claim.disposition === "uncertain") {
                    return {
                        ok: false,
                        reason: "dispatch_uncertain_manual_reconciliation_required",
                        remoteDocumentId: claim.intent.providerDocumentId ?? undefined,
                        fallbackHint: "manual_check",
                        dispatchIntentId: claim.intent.id,
                        durationMs: Date.now() - start,
                        ...dispatchProblemFields("dispatch_uncertain_manual_reconciliation_required"),
                    };
                }
                dispatchIntent = claim.intent;
            }

            const documentOption = this.eformsignService.generateDispatchOptions(
                params.contractData,
                accessToken,
                refreshToken,
                effectiveTemplateId,
                workflow,
            ) as Record<string, unknown>;
            const documentName = (
                documentOption["prefill"] as { document_name?: unknown } | undefined
            )?.document_name;

            if (lease && !lease.isHeld()) {
                if (dispatchIntent) {
                    if (worker) await this.dispatchBoundary?.markUncertain(dispatchIntent, "contract_creation_unverified").catch(() => undefined);
                    else await this.dispatchBoundary?.releaseBeforeSend(dispatchIntent, "operation_lock_lost").catch(() => undefined);
                }
                return {
                    ok: false,
                    reason: "operation_lock_lost",
                    fallbackHint: "manual_check",
                    dispatchIntentId: dispatchIntent?.id,
                    durationMs: Date.now() - start,
                    ...dispatchProblemFields("operation_lock_lost"),
                };
            }

            const result = await this.headlessService.dispatchCreation({
                documentOption,
                ...(worker ? { beforeGateClick: async () => {
                    if (lease && !lease.isHeld()) throw new Error("operation_lock_lost");
                    await params.beforeGateClick?.();
                } } : {}),
                onProgress: async (step) => {
                    latestProgressStep = step;
                    await params.onProgress?.(step);
                    this.progressService.emit(params.progressId, step);
                },
            });

            // The gate runner emits "creating" whenever either top-level or popup
            // 전송 may have submitted. Some templates submit directly from the
            // top-level button, so neither send action is safe to retry. A failure
            // at or after "creating" means eformsign may already hold the
            // document and only the SDK callback went missing. Those runs must not
            // report fallbackHint:"iframe" — that reopens the editor and a second
            // contract goes out. Only a failure that never reached the send button
            // is safe to retry in the iframe.
            const sendWasAttempted = latestProgressStep === "creating" || latestProgressStep === "sent";
            const resultReason = result.ok ? undefined : sanitizeEformsignErrorMessage(result.reason);

            if (worker && (!result.ok || !result.documentId)) {
                if (!result.ok && result.noSendProof === CONTRACT_GATE_IDLE_BEFORE_CLICK
                    && !result.documentId && dispatchIntent && this.dispatchBoundary && (!lease || lease.isHeld())) {
                    await this.dispatchBoundary.releaseIdleContractCreation(worker, dispatchIntent);
                    this.progressService.emit(params.progressId, "failed", resultReason, latestProgressStep);
                    return { ok: false, reason: "contract_gate_timeout", idleCreationReleased: true,
                        durationMs: result.durationMs, ...dispatchProblemFields(resultReason!) };
                }
                if (dispatchIntent) await this.dispatchBoundary?.markUncertain(dispatchIntent, "contract_creation_unverified", result.documentId).catch(() => undefined);
                return { ok: false, reason: "remote_unconfirmed", remoteDocumentId: result.documentId, fallbackHint: "manual_check",
                    dispatchIntentId: dispatchIntent?.id, durationMs: result.durationMs, ...dispatchProblemFields("remote_unconfirmed") };
            }

            if (!result.ok && !sendWasAttempted) {
                if (dispatchIntent) {
                    await this.dispatchBoundary?.releaseBeforeSend(dispatchIntent, resultReason!).catch(() => undefined);
                }
                this.progressService.emit(params.progressId, "failed", resultReason, latestProgressStep);
                return {
                    ok: false,
                    reason: resultReason!,
                    fallbackHint: "iframe",
                    dispatchIntentId: dispatchIntent?.id,
                    durationMs: result.durationMs,
                    failedStep: latestProgressStep,
                    ...dispatchProblemFields(resultReason!),
                };
            }

            if (dispatchIntent && this.dispatchBoundary) {
                try {
                    if (result.ok && result.documentId) {
                        await this.dispatchBoundary.markAccepted(dispatchIntent, result.documentId, result);
                    } else if (result.ok) {
                        await this.dispatchBoundary.markUncertain(
                            dispatchIntent,
                            "provider_success_without_document_id",
                        );
                    } else {
                        await this.dispatchBoundary.markUncertain(
                            dispatchIntent,
                            result.reason,
                            result.documentId,
                        );
                    }
                } catch (error) {
                    // The started claim is the safety boundary even if the provider-result
                    // write itself fails. Retrying must remain blocked for reconciliation.
                    this.logger.error(`Failed to persist eformsign dispatch outcome: ${error}`);
                }
            }
            // A post-send failure falls through to the same reconciliation as a run
            // that finished without a document_id: look the document up remotely,
            // adopt it if it exists, and otherwise surface "confirm before retrying"
            // instead of silently reopening the editor.

            // The SDK success callback (`__eformsignSuccess.document_id`) is
            // the primary source of the new document id — mode:"01" payloads
            // don't carry one. If it is missing, reconcile against the vendor
            // list before deciding whether any retry is safe.
            const reconciliation = result.documentId || worker ? undefined : await this.reconcileCreatedDocument(
                accessToken,
                params.contractData.customerName,
                templateId,
                start,
                start + HEADLESS_CREATE_RECONCILIATION_DEADLINE_MS,
            );
            const documentId = result.documentId ?? reconciliation?.documentId;
            if (!documentId) {
                this.logger.warn("Headless creation finished without a document_id and remote reconciliation was inconclusive.");
                this.progressService.emit(
                    params.progressId,
                    "failed",
                    "remote_unconfirmed",
                    latestProgressStep,
                );
                return {
                    ok: false,
                    reason: "remote_unconfirmed",
                    fallbackHint: reconciliation?.available === false ? "adopt-or-manual" : "manual_check",
                    dispatchIntentId: dispatchIntent?.id,
                    durationMs: result.durationMs,
                    failedStep: latestProgressStep,
                    ...dispatchProblemFields("remote_unconfirmed"),
                };
            }

            // A successful remote reconciliation is the authoritative provider
            // receipt when the SDK callback omitted its document id. Promote the
            // durable claim only after that lookup, never merely because local
            // persistence later succeeds.
            if (dispatchIntent && reconciliation?.documentId) {
                await this.dispatchBoundary?.markAccepted(
                    dispatchIntent,
                    reconciliation.documentId,
                    { source: "remote_reconciliation" },
                ).catch((error) => {
                    this.logger.error(`Failed to persist reconciled eformsign dispatch outcome: ${error}`);
                });
            }

            if (params.clientId && documentId && !worker) {
                const client = await this.clientRepository.findById(branchId, params.clientId).catch(() => null);
                const createdDocumentStatus = await this.resolveCreatedDocumentStatus(
                    accessToken,
                    documentId,
                    templateId,
                );
                try {
                    await this.createEformsignDocUsecase.execute(branchId, {
                    documentId,
                    documentName: typeof documentName === "string" ? documentName : null,
                    clientId: params.clientId,
                    statusType: createdDocumentStatus.statusType,
                    statusDetail: createdDocumentStatus.statusDetail,
                    stepType: createdDocumentStatus.stepType,
                    stepIndex: createdDocumentStatus.stepIndex,
                    stepName: createdDocumentStatus.stepName,
                    stepRecipientType: "01",
                    stepRecipientName: params.contractData.customerName,
                    stepRecipientSms: params.contractData.customerContact || client?.phone || "",
                    expiredDate: createdDocumentStatus.expiredDate,
                    linkToClient: true,
                    documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT,
                    templateId: templateId ?? null,
                    templateName: createdDocumentStatus.templateName ?? templateName,
                    customerName: params.contractData.customerName,
                    });
                } catch (error) {
                    this.logger.error(
                        `Failed to persist doc record for ${documentId}: ${sanitizeEformsignErrorMessage(error)}`,
                    );
                    return {
                        ok: false,
                        reason: "local_persist_failed",
                        remoteDocumentId: documentId,
                        fallbackHint: "adopt",
                        dispatchIntentId: dispatchIntent?.id,
                        durationMs: result.durationMs,
                        failedStep: latestProgressStep,
                        ...dispatchProblemFields("local_persist_failed"),
                    };
                }
            }

                    return {
                        ok: true,
                        documentId,
                        durationMs: result.durationMs,
                    };
                },
            );
        } catch (error) {
            if (error instanceof EformsignTemplateWorkflowError || error instanceof EformsignTemplateWorkflowUnavailableError) {
                const reason = error.reason;
                this.progressService.emit(params.progressId, "failed", reason, latestProgressStep);
                return {
                    ok: false,
                    reason,
                    fallbackHint: "manual_check",
                    dispatchIntentId: dispatchIntent?.id,
                    durationMs: Date.now() - start,
                    failedStep: latestProgressStep,
                    ...dispatchProblemFields(reason),
                };
            }
            const reason = registeredProblemCode(error)
                ?? sanitizeEformsignErrorMessage(error || "unknown headless dispatch error");
            if (dispatchIntent) {
                if (worker || (!(error instanceof OutboundRecipientBlockedError)
                    && (latestProgressStep === "creating" || latestProgressStep === "sent"))) {
                    await this.dispatchBoundary?.markUncertain(dispatchIntent, worker ? "contract_creation_unverified" : reason).catch((persistError) => {
                        this.logger.error(`Failed to persist uncertain eformsign dispatch outcome: ${sanitizeEformsignErrorMessage(persistError)}`);
                    });
                } else {
                    await this.dispatchBoundary?.releaseBeforeSend(dispatchIntent, reason).catch(() => undefined);
                }
            }
            this.logger.error(`DispatchDocumentHeadlessUsecase failed: ${reason}`);
            this.progressService.emit(params.progressId, "failed", reason, latestProgressStep);
            return {
                ok: false,
                reason,
                fallbackHint: worker || error instanceof OutboundRecipientBlockedError ? "manual_check" : "iframe",
                dispatchIntentId: dispatchIntent?.id,
                durationMs: Date.now() - start,
                failedStep: latestProgressStep,
                ...dispatchProblemFields(reason),
            };
        }
    }

    private async reconcileCreatedDocument(
        accessToken: string,
        customerName: string,
        templateId: string | undefined,
        startedAt: number,
        deadlineAt: number,
    ): Promise<{ available: boolean; documentId?: string }> {
        let completedRemoteRead = false;
        const normalizedCustomerName = customerName.trim();
        for (const delayMs of CREATED_DOCUMENT_RETRY_DELAYS_MS) {
            if (Date.now() >= deadlineAt) break;
            if (delayMs > 0) {
                if (Date.now() + delayMs >= deadlineAt) break;
                await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
            }
            try {
                const candidates = (await this.withDeadline(
                    () => this.fetchAllEformsignDocsFromApiUsecase.execute(accessToken),
                    deadlineAt,
                ))
                    .filter((document) => document.created_date >= startedAt - 5_000)
                    .filter((document) => !templateId || document.template?.id === templateId)
                    .sort((left, right) => right.created_date - left.created_date);
                completedRemoteRead = true;

                if (!normalizedCustomerName) {
                    const candidate = candidates[0];
                    if (candidates.length === 1 && candidate) {
                        return { available: true, documentId: candidate.id };
                    }
                    if (candidates.length > 1) {
                        return { available: true };
                    }
                    continue;
                }

                // Some templates generate a fixed title and reject the caller's document_name,
                // so the customer name is not necessarily present in list_document. Keep the
                // cheap title match for templates that do include it, then disambiguate fixed-
                // title candidates by the actual `이용자 성명` field from document detail.
                const titleMatches = candidates.filter((document) =>
                    document.document_name?.includes(normalizedCustomerName),
                );
                if (titleMatches.length === 1) {
                    return { available: true, documentId: titleMatches[0]!.id };
                }
                if (titleMatches.length > 1) {
                    return { available: true };
                }

                const fieldMatches: string[] = [];
                let detailReadFailed = false;
                for (const candidate of candidates.slice(0, 10)) {
                    if (Date.now() >= deadlineAt) break;
                    try {
                        const detail = await this.withDeadline(
                            () => this.fetchEformsignDocFromApiUsecase.execute(accessToken, candidate.id),
                            Math.min(
                                deadlineAt,
                                Date.now() + CREATED_DOCUMENT_DETAIL_READ_TIMEOUT_MS,
                            ),
                        );
                        const customerField = detail.fields?.find((field) => field.id === "이용자 성명");
                        if (customerField?.value?.trim() === normalizedCustomerName) {
                            fieldMatches.push(candidate.id);
                        }
                    } catch (error) {
                        detailReadFailed = true;
                        const reason = sanitizeEformsignErrorMessage(error);
                        this.logger.warn(`Remote creation candidate ${candidate.id} could not be inspected: ${reason}`);
                    }
                }
                if (fieldMatches.length === 1) {
                    return { available: true, documentId: fieldMatches[0] };
                }
                if (fieldMatches.length > 1 || (candidates.length > 0 && !detailReadFailed)) {
                    return { available: true };
                }
            } catch (error) {
                if (error instanceof CreatedDocumentReconciliationDeadlineError) {
                    this.logger.warn("Remote creation reconciliation reached its operation deadline.");
                    break;
                }
                const reason = sanitizeEformsignErrorMessage(error);
                this.logger.warn(`Remote reconciliation is unavailable: ${reason}`);
            }
        }
        return { available: completedRemoteRead };
    }

    private async withDeadline<T>(operation: () => Promise<T>, deadlineAt: number): Promise<T> {
        const remainingMs = deadlineAt - Date.now();
        if (remainingMs <= 0) {
            throw new CreatedDocumentReconciliationDeadlineError();
        }

        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                operation(),
                new Promise<T>((_resolve, reject) => {
                    timeout = setTimeout(
                        () => reject(new CreatedDocumentReconciliationDeadlineError()),
                        remainingMs,
                    );
                }),
            ]);
        } finally {
            if (timeout) clearTimeout(timeout);
        }
    }

    private async resolveCreatedDocumentStatus(
        accessToken: string,
        documentId: string,
        expectedTemplateId?: string,
    ): Promise<CreatedDocumentStatus> {
        const fallback = this.initialSignRequestStatus();
        try {
            const document = await this.fetchEformsignDocFromApiUsecase.execute(accessToken, documentId);
            const actualTemplateId = document.template?.id?.trim();
            if (expectedTemplateId && actualTemplateId && actualTemplateId !== expectedTemplateId) {
                this.logger.warn(
                    `Created document ${documentId} used template ${actualTemplateId}, expected ${expectedTemplateId}.`,
                );
            }

            const currentStatus = document.current_status;
            const statusType = this.normalizeStatusCode(currentStatus?.status_type);
            return {
                statusType,
                statusDetail: this.statusDetail(statusType, currentStatus?.step_name),
                stepType: currentStatus?.step_type?.trim() || fallback.stepType,
                stepIndex: currentStatus?.step_index?.trim() || fallback.stepIndex,
                stepName: currentStatus?.step_name?.trim() || fallback.stepName,
                expiredDate: eformsignExpiryDateFromRemainingDays(
                    currentStatus?.expired_date,
                    Date.now(),
                ),
                templateName: document.template?.name?.trim() || undefined,
            };
        } catch (error) {
            const reason = sanitizeEformsignErrorMessage(error || "unknown error");
            this.logger.warn(
                `Failed to fetch created eformsign document ${documentId} status; using initial sign-request status. ${reason}`,
            );
            return fallback;
        }
    }

    private initialSignRequestStatus(): CreatedDocumentStatus {
        return {
            statusType: "060",
            statusDetail: "서명 요청됨",
            stepType: "01",
            stepIndex: "1",
            stepName: "서명 요청",
            expiredDate: new Date(Date.now() + DEFAULT_DOCUMENT_EXPIRY_MS),
        };
    }

    private normalizeStatusCode(statusType: string | null | undefined): string {
        return statusType?.trim().padStart(3, "0") || "000";
    }

    private statusDetail(statusType: string, stepName: string | null | undefined): string {
        if (EFORMSIGN_COMPLETED_STATUS_CODES.has(statusType)) {
            return "완료";
        }
        // Same text the webhook writes for 040/045 — a revoke REQUEST is not a rejection.
        if (isRevokeRequestedStatus(statusType)) {
            return EFORMSIGN_REVOKE_REQUESTED_STATUS_DETAIL;
        }
        // 071 left the rejected set (계약-04: not terminal) but the detail written for it stays "거부".
        if (EFORMSIGN_REJECTED_STATUS_CODES.has(statusType) || isReviewerRejectedStatus(statusType)) {
            return "거부";
        }
        return stepName?.trim() || "진행중";
    }

}
