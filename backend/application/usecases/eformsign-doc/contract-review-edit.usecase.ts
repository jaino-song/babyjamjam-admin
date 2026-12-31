/**
 * "문서 수정": a branch changes a signed contract's values while it waits at the review
 * step. The values are written into the same vendor document and temp-saved, so it stays
 * at the review step (status 001, step type 06) with the customer's signature.
 */
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { ProblemCode, ProblemError } from "@babyjamjam/shared/errors/problem-details";

import { isActionableContractDocument } from "application/policies/contract-action-target.policy";
import {
    CONTRACT_REVIEW_EDIT_FIELDS,
    contractReviewEditWasApplied,
    planContractReviewEdit,
    readContractReviewEditValues,
    type ContractReviewEditValues,
    type VendorFieldWrite,
} from "application/policies/contract-review-edit-fields.policy";
import { ContractClientAssignmentGuardService } from "application/services/contract-client-assignment-guard.service";
import {
    EformsignCredentialBoundary,
    type EformsignProviderPrincipal,
} from "application/services/eformsign-credential-boundary.service";
import { EformsignDocumentMirrorService } from "application/services/eformsign-document-mirror.service";
import {
    EformsignService,
    moveServicePeriodEnd,
    readPrintedContractStartDate,
    staffCompletionEndBeforeStartException,
} from "application/services/eformsign.service";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { selectCurrentContractDocument } from "application/utils/current-contract-document";
import {
    isContractReviewWindowOpen,
    resolveEformsignDocDisplayStatus,
} from "application/utils/eformsign-doc-display-status";
import { configuredServiceRecordTemplateIds } from "application/utils/eformsign-document-kind";
import { sanitizeEformsignErrorMessage } from "application/utils/eformsign-error-message";
import {
    codeOnlyProblemException,
    fieldProblemsException,
    uncertainProblemException,
} from "application/utils/problem-bodies";
import { EFORMSIGN_DOCUMENT_KIND } from "domain/entities/eformsign-doc.entity";
import { CLIENT_REPOSITORY, IClientRepository } from "domain/repositories/client.repository.interface";
import {
    EFORMSIGN_DOC_REPOSITORY,
    IEformsignDocRepository,
} from "domain/repositories/eformsign-doc.repository.interface";
import {
    EFORMSIGN_CLIENT_REPOSITORY,
    IEformsignClientRepository,
    type EformsignApiDocumentResponse,
} from "domain/repositories/eformsign.client.interface";
import { UnsupportedKoreanHolidayYearError } from "domain/utils/business-days";
import { resolveReviewStageStatusCode } from "domain/utils/eformsign-status-code";
import { EformsignHeadlessService } from "infrastructure/automation/eformsign-headless.service";
import { OutboundRecipientBlockedError } from "infrastructure/config/outbound-recipient-policy";
import {
    EFORMSIGN_REVIEW_EDIT_LOCK_HOLDER,
    EformsignOperationAlreadyRunningError,
    EformsignOperationLease,
    EformsignOperationLockService,
    EformsignOperationLockUnavailableError,
} from "infrastructure/locking/eformsign-operation-lock.service";

export interface ContractReviewEditTarget {
    branchId: string;
    documentId: string;
}

export interface ContractReviewEditSnapshot {
    /** The vendor's updated_date: a save based on an older read is refused. */
    revision: number;
    values: ContractReviewEditValues;
}

export interface ContractReviewEditSave extends ContractReviewEditTarget {
    revision: number;
    changes: Readonly<Record<string, unknown>>;
}

/** `not_applicable`: the contract is no longer one whose end date this path may write. */
export type ContractEndDateSyncOutcome = "applied" | "unchanged" | "not_applicable";

/** The vendor's detail read can lag the temp save by a moment. */
const CONFIRM_RETRY_DELAYS_MS = [0, 1_000, 2_000, 4_000] as const;

function refuse(code: ProblemCode): never {
    throw codeOnlyProblemException(code);
}

function invalid(errors: ProblemError[]): never {
    throw fieldProblemsException("VALIDATION_FAILED", errors);
}

/** The save may or may not have reached the document. Never reported as success. */
function unconfirmed(): never {
    throw uncertainProblemException("DISPATCH_UNCERTAIN");
}

function isAtReviewerStep(document: EformsignApiDocumentResponse): boolean {
    const status = document.current_status;
    return resolveReviewStageStatusCode(status?.status_type, status?.step_type) === "070";
}

@Injectable()
export class ContractReviewEditUsecase {
    private readonly logger = new Logger(ContractReviewEditUsecase.name);

    constructor(
        private readonly eformsignService: EformsignService,
        private readonly headlessService: EformsignHeadlessService,
        private readonly credentialBoundary: EformsignCredentialBoundary,
        @Inject(EFORMSIGN_CLIENT_REPOSITORY)
        private readonly eformsignClient: IEformsignClientRepository,
        @Inject(EFORMSIGN_DOC_REPOSITORY)
        private readonly eformsignDocRepository: IEformsignDocRepository,
        private readonly assignmentGuard: ContractClientAssignmentGuardService,
        private readonly operationLock: EformsignOperationLockService,
        private readonly documentMirrorService: EformsignDocumentMirrorService,
        private readonly holidayCalendar: HolidayCalendarService,
        @Inject(CLIENT_REPOSITORY)
        private readonly clientRepository: IClientRepository,
    ) {}

    async read(
        target: ContractReviewEditTarget,
        principal: EformsignProviderPrincipal,
    ): Promise<ContractReviewEditSnapshot> {
        await this.assertEditableTarget(target);
        return this.credentialBoundary.withCredentials(principal, "contract.finalize", async ({ accessToken }) => {
            const live = await this.readReviewStepDocument(accessToken, target.documentId);
            return {
                revision: live.updated_date,
                values: readContractReviewEditValues(live.fields ?? []),
            };
        });
    }

    async save(params: ContractReviewEditSave, principal: EformsignProviderPrincipal): Promise<void> {
        await this.withDocumentLock(params.documentId, (lease) => this.saveLocked(params, principal, lease));
    }

    /**
     * Writes the client's current end date into its signed contract: 계약 종료일 and the end of a
     * two-date 서비스 기간. Unlike 문서 수정 it does not wait for the review window, because a
     * contract is at the vendor's review step from the customer's signature on. Safe to repeat:
     * a document that already holds the date is left alone.
     */
    async syncEndDate(
        target: ContractReviewEditTarget,
        principal: EformsignProviderPrincipal,
    ): Promise<ContractEndDateSyncOutcome> {
        return this.withDocumentLock(target.documentId, (lease) => this.syncEndDateLocked(target, principal, lease));
    }

    private async withDocumentLock<T>(
        documentId: string,
        work: (lease: EformsignOperationLease) => Promise<T>,
    ): Promise<T> {
        try {
            // The finalize key: an edit can never overlap a completion of the same document.
            return await this.operationLock.runExclusive(
                `finalize:${documentId}`,
                work,
                EFORMSIGN_REVIEW_EDIT_LOCK_HOLDER,
            );
        } catch (error) {
            if (error instanceof EformsignOperationAlreadyRunningError) refuse("DOCUMENT_FINALIZE_IN_PROGRESS");
            if (error instanceof EformsignOperationLockUnavailableError) refuse("DOCUMENT_LOCK_UNAVAILABLE");
            throw error;
        }
    }

    private async syncEndDateLocked(
        target: ContractReviewEditTarget,
        principal: EformsignProviderPrincipal,
        lease: EformsignOperationLease,
    ): Promise<ContractEndDateSyncOutcome> {
        const { branchId, documentId } = target;
        const document = await this.eformsignDocRepository.findByDocumentId(branchId, documentId);
        if (!isActionableContractDocument(document, [EFORMSIGN_DOCUMENT_KIND.CONTRACT])) return "not_applicable";
        // Read under the lock, so the newest end date is written however long the job waited.
        const client = await this.clientRepository.findById(branchId, document.clientId);
        if (!client?.endDate) return "not_applicable";
        // The newest contract, as at completion: `client.eDocId` can still name an older one.
        const current = selectCurrentContractDocument(
            await this.eformsignDocRepository.findContractCandidatesByClientId(document.clientId),
            configuredServiceRecordTemplateIds(),
        );
        if (current?.documentId !== documentId) return "not_applicable";
        const endDate = new Date(client.endDate).toISOString().slice(0, 10);

        return this.credentialBoundary.withCredentials(
            principal,
            "contract.finalize",
            async ({ accessToken, refreshToken }) => {
                const live = await this.readLiveDocument(accessToken, documentId);
                if (!isAtReviewerStep(live)) return "not_applicable";

                const start = readPrintedContractStartDate(live);
                if (start !== null && endDate < start) throw staffCompletionEndBeforeStartException();
                const servicePeriod = moveServicePeriodEnd(live, endDate);
                const changes = {
                    ...(readContractReviewEditValues(live.fields ?? []).contractEndDate === undefined
                        ? {} : { contractEndDate: endDate }),
                    ...(servicePeriod === null ? {} : { servicePeriod }),
                };
                const plan = planContractReviewEdit(live.fields ?? [], changes);
                if (!plan.ok) invalid(plan.errors);
                if (plan.writes.length === 0) return "unchanged";
                await this.assertEndDateUsable({ branchId, changes }, plan.writes);
                await this.writeAndConfirm(documentId, plan.writes, { accessToken, refreshToken }, principal, lease);
                return "applied";
            },
        );
    }

    private async saveLocked(
        params: ContractReviewEditSave,
        principal: EformsignProviderPrincipal,
        lease: EformsignOperationLease,
    ): Promise<void> {
        await this.assertEditableTarget(params);
        await this.credentialBoundary.withCredentials(
            principal,
            "contract.finalize",
            async ({ accessToken, refreshToken }) => {
                const live = await this.readReviewStepDocument(accessToken, params.documentId);
                if (live.updated_date !== params.revision) refuse("REQUEST_STALE");

                const plan = planContractReviewEdit(live.fields ?? [], params.changes);
                if (!plan.ok) invalid(plan.errors);
                if (plan.writes.length === 0) {
                    invalid([{ pointer: "/changes", code: "REQUIRED", detail: "no changed value", location: "body" }]);
                }
                await this.assertEndDateUsable(params, plan.writes);
                await this.writeAndConfirm(
                    params.documentId, plan.writes, { accessToken, refreshToken }, principal, lease,
                );
            },
        );
    }

    private async writeAndConfirm(
        documentId: string,
        writes: VendorFieldWrite[],
        { accessToken, refreshToken }: { accessToken: string; refreshToken: string },
        principal: EformsignProviderPrincipal,
        lease: EformsignOperationLease,
    ): Promise<void> {
        const documentOption = await this.buildTempSaveOption(documentId, accessToken, refreshToken, writes);
        if (!lease.isHeld()) refuse("DOCUMENT_LOCK_LOST");

        const result = await this.dispatchTempSave(documentOption, documentId);
        if (!result.saveClicked) refuse("DEPENDENCY_UNAVAILABLE");

        const confirmed = await this.confirmSaved(accessToken, documentId, writes);
        await this.refreshMirror(documentId, principal);
        if (!confirmed) {
            this.logger.warn(`Review edit of ${documentId} could not be confirmed`);
            unconfirmed();
        }
    }

    /**
     * The branch's own live contract, shown to it as 검토 필요. Anything that cannot be
     * established refuses.
     */
    private async assertEditableTarget({ branchId, documentId }: ContractReviewEditTarget): Promise<void> {
        const document = await this.eformsignDocRepository.findByDocumentId(branchId, documentId);
        if (!document) refuse("RESOURCE_NOT_FOUND");
        if (!isActionableContractDocument(document, [EFORMSIGN_DOCUMENT_KIND.CONTRACT])) {
            refuse("REQUEST_CONFLICT");
        }
        const assignment = await this.assignmentGuard.assertAssignedClient(branchId, document.clientId);
        if (document.employeeScheduleId !== null && assignment.scheduleId !== document.employeeScheduleId) {
            refuse("REQUEST_CONFLICT");
        }

        const endDates = await this.eformsignDocRepository.findContractEndDatesByDocumentIds([documentId]);
        const contractEndDate = endDates.get(documentId);
        const displayStatus = resolveEformsignDocDisplayStatus({
            id: documentId,
            isVoided: document.isVoided,
            current_status: {
                status_type: document.statusType,
                step_type: document.stepType,
                step_name: document.stepName,
            },
            ...(contractEndDate ? { contract_end_date: contractEndDate } : {}),
        }, new Date(), await this.holidayCalendar.forBranch(branchId));
        if (displayStatus !== "review") refuse("REQUEST_CONFLICT");
    }

    /**
     * The contract's status is computed from its end date, and that fails for a year without
     * holiday data, so such a date is refused before anything is written.
     */
    private async assertEndDateUsable(
        { branchId, changes }: Pick<ContractReviewEditSave, "branchId" | "changes">,
        writes: readonly VendorFieldWrite[],
    ): Promise<void> {
        const [endYearFieldId] = CONTRACT_REVIEW_EDIT_FIELDS.contractEndDate.ids;
        if (!writes.some(({ id }) => id === endYearFieldId)) return;
        const calendar = await this.holidayCalendar.forBranch(branchId);
        try {
            isContractReviewWindowOpen(String(changes["contractEndDate"]).trim(), new Date(), calendar);
        } catch (error) {
            if (!(error instanceof UnsupportedKoreanHolidayYearError)) throw error;
            invalid([{
                pointer: "/changes/contractEndDate",
                code: "OUT_OF_RANGE",
                detail: "no holiday data for this year",
                location: "body",
            }]);
        }
    }

    private async readLiveDocument(
        accessToken: string,
        documentId: string,
    ): Promise<EformsignApiDocumentResponse> {
        try {
            return await this.eformsignClient.getDocument(accessToken, documentId);
        } catch (error) {
            this.logger.warn(`Review edit read failed for ${documentId}: ${sanitizeEformsignErrorMessage(error)}`);
            return refuse("DEPENDENCY_UNAVAILABLE");
        }
    }

    private async readReviewStepDocument(
        accessToken: string,
        documentId: string,
    ): Promise<EformsignApiDocumentResponse> {
        const live = await this.readLiveDocument(accessToken, documentId);
        if (!isAtReviewerStep(live)) refuse("REQUEST_CONFLICT");
        if (!(live.updated_date > 0)) refuse("UPSTREAM_INVALID_RESPONSE");
        return live;
    }

    private async buildTempSaveOption(
        documentId: string,
        accessToken: string,
        refreshToken: string,
        writes: VendorFieldWrite[],
    ): Promise<Record<string, unknown>> {
        const option = await this.eformsignService.generateStaffCompletionOptions(
            documentId,
            accessToken,
            refreshToken,
        );
        // The viewer toolbar switches of the finalize option are left out: they turn saving
        // off, and the temp save was only verified without them.
        const layout = { lang_code: option.layout.lang_code, zoom: option.layout.zoom };
        return { ...option, layout, prefill: { fields: writes } };
    }

    private async dispatchTempSave(documentOption: Record<string, unknown>, documentId: string) {
        try {
            return await this.headlessService.dispatchReviewTempSave({ documentOption, documentId });
        } catch (error) {
            // Thrown only before the editor opens, so nothing was written.
            if (error instanceof OutboundRecipientBlockedError) refuse("ACCESS_DENIED");
            this.logger.warn(`Review edit could not start for ${documentId}: ${sanitizeEformsignErrorMessage(error)}`);
            return refuse("DEPENDENCY_UNAVAILABLE");
        }
    }

    /** Success only when every written field reads back and the document is still at review. */
    private async confirmSaved(
        accessToken: string,
        documentId: string,
        writes: VendorFieldWrite[],
    ): Promise<boolean> {
        for (const delayMs of CONFIRM_RETRY_DELAYS_MS) {
            if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
            try {
                const live = await this.eformsignClient.getDocument(accessToken, documentId);
                if (isAtReviewerStep(live) && contractReviewEditWasApplied(live.fields ?? [], writes)) return true;
            } catch (error) {
                this.logger.warn(
                    `Review edit read-back failed for ${documentId}: ${sanitizeEformsignErrorMessage(error)}`,
                );
            }
        }
        return false;
    }

    /** The list and preview read the mirror. A refresh failure does not undo the save. */
    private async refreshMirror(documentId: string, principal: EformsignProviderPrincipal): Promise<void> {
        try {
            await this.documentMirrorService.syncDocument(documentId, principal, {
                force: true,
                suppressOutboundAutomation: true,
                strictCompletionReconciliation: true,
                publishChangeReason: "mirror:review-edit",
            });
        } catch (error) {
            this.logger.warn(
                `Review edit mirror refresh failed for ${documentId}: ${sanitizeEformsignErrorMessage(error)}`,
            );
        }
    }
}
