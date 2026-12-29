import { BadRequestException, ConflictException, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { assertAuthorityPointerWrite, AuthorityConflictError, discoverAuthorityClientIds } from "infrastructure/database/utils/eformsign-contract-authority";
import { Prisma } from "@prisma/client";

import { MessageTriggerService } from "application/services/message-trigger.service";
import { codeOnlyProblemBody, problemBody } from "application/utils/problem-bodies";
import { NotificationService } from "application/services/notification.service";
import { persistClientMessageAutomationIntent, persistScheduleMessageAutomationIntent } from "application/services/message-automation-intent-writer";
import { fulfillClientMessageAutomationIntent } from "application/services/client-message-automation-intent-fulfiller";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { compareEformsignClientIdentity } from "application/utils/eformsign-client-identity";
import { SystemSettingService } from "application/services/system-setting.service";
import {
    EformsignContractClientCandidate,
    extractEformsignContractClientCandidate,
    formatNormalizedKoreanPhone,
    toEformsignDocumentDetail,
} from "application/utils/eformsign-contract-client-candidate";
import {
    assertRequiredPhone,
    assertValidPhone,
    extractPhoneCandidates,
    invalidPhoneFieldMessage,
    InvalidPhoneError,
    normalizePhone,
} from "application/utils/normalize-phone";
import {
    configuredServiceRecordTemplateIds,
    isServiceRecordEformsignDocument,
} from "application/utils/eformsign-document-kind";
import { EFORMSIGN_DOCUMENT_KIND } from "domain/entities/eformsign-doc.entity";
import { DEFAULT_EMPLOYEE_GRADE } from "domain/constants/employee-grade.constants";
import {
    AUTO_REGISTRATION_ELIGIBLE_STATUS_CODES,
    isEformsignAutoLinkEligibleStatus,
} from "domain/constants/eformsign-auto-link-status";
import { EformsignApiDocumentResponse } from "domain/repositories/eformsign.client.interface";
import { normalizeClientPricing } from "domain/services/client-pricing";
import { computeServiceStatus } from "domain/value-objects/service-status.vo";
import {
    assertClientDurationMatchesDates,
    deriveClientDuration,
} from "application/usecases/client/client-write-validation";
import {
    assertNoActiveEmployeeScheduleOverlap,
    EMPLOYEE_SCHEDULE_OVERLAP_CODE,
    lockClientForScheduleWrite,
    lockEmployeesForScheduleWrite,
} from "application/policies/employee-schedule-invariants.policy";
import {
    lockServiceRecordWriteSet,
} from "application/policies/service-record-write-lock.policy";
import { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import { observePreBookingRecordLinkAssignment } from "infrastructure/database/repositories/record-link-recovery.repository";
import { PrismaService } from "infrastructure/database/prisma.service";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import type { KrBusinessDayCalendar } from "domain/utils/business-days";
import { isReviewerTempSave } from "domain/utils/eformsign-status-code";

/** A reviewer-step temp save (001/06) registers like the review request (070). */
function isAutoRegistrationEligible(document: { statusType: string; stepType: string | null | undefined }): boolean {
    return AUTO_REGISTRATION_ELIGIBLE_STATUS_CODES.has(document.statusType)
        || isReviewerTempSave(document.statusType, document.stepType);
}

/**
 * The schedule invariant policy signals a double-booking with a
 * ConflictException whose payload carries EMPLOYEE_SCHEDULE_OVERLAP_CODE.
 * Only that shape is recoverable here; anything else propagates.
 */
function isEmployeeScheduleOverlapError(error: unknown): boolean {
    if (!(error instanceof ConflictException)) return false;
    const response = error.getResponse();
    return typeof response === "object"
        && response !== null
        && (response as { code?: unknown }).code === EMPLOYEE_SCHEDULE_OVERLAP_CODE;
}

const PHONE_LOOKUP_SUFFIX_LENGTH = 4;
const MAX_TRANSACTION_ATTEMPTS = 3;

/**
 * A generation/ownership fence failure must abort the owning transaction so
 * client, schedule, case, and document writes cannot commit from a stale
 * mirror snapshot. The outer retry wrapper maps this rollback sentinel back to
 * the public mirror_not_ready result.
 */
class MirrorGenerationConflict extends Error {
    readonly code = "MIRROR_GENERATION_CONFLICT" as const;

    constructor() {
        super("Mirrored document generation changed while linking");
        this.name = "MirrorGenerationConflict";
    }
}

function isMirrorGenerationConflict(error: unknown): error is MirrorGenerationConflict {
    return error instanceof MirrorGenerationConflict;
}

/**
 * The document turned out to be voided (파기) only after the transaction had
 * already written a client row. Rolling the transaction back keeps that client
 * (and its schedule) from committing; the outer wrapper maps it to `skipped`.
 */
class VoidedDocumentRollback extends Error {
    constructor() {
        super("Mirrored document is voided");
        this.name = "VoidedDocumentRollback";
    }
}

export type LinkMirroredEformsignDocResult =
    | "created"
    | "linked"
    | "already_linked"
    | "ambiguous"
    | "no_match"
    | "no_branch"
    | "disabled"
    | "not_completed"
    | "mirror_not_ready"
    | "needs_confirmation"
    | "skipped";

export interface LinkMirroredEformsignDocOptions {
    /**
     * Initial historical imports still link/create clients, but must not enqueue
     * greeting or catch-up message jobs for records that predate the cutover.
     */
    suppressOutboundAutomation?: boolean;
    /**
     * The mirror generation is not ready yet. Only let an already registered
     * client claim the document; never create a client from this attempt.
     */
    linkExistingOnly?: boolean;
    /**
     * Client-originated partial-document linking supplies its owning client
     * and branch explicitly. This avoids treating an unscoped branchless
     * mirror as eligible for every branch with the same phone.
     */
    existingClientId?: number;
    existingClientBranchId?: string;
}

/**
 * Internal fence carried by the mirror reconciler. Callers that do not originate
 * from a durable mirror reconciliation deliberately omit it to retain their
 * existing direct-webhook behavior.
 */
export interface ExpectedEformsignMirrorGeneration {
    detailSourceUpdatedDate: Date;
    detailSyncedAt: Date;
    readiness?: "complete" | "detail";
}

interface TransactionResult {
    status: LinkMirroredEformsignDocResult;
    matchedClientBranchId?: string;
    matchedClientId?: number;
    createdClientId?: number;
    createdBranchId?: string;
    createdScheduleId?: number;
}

const ASSIGNMENT_REQUIRED_NOTIFICATION_TYPE = "eformsign_assignment_required";
const LINK_CONFIRMATION_REQUIRED_NOTIFICATION_TYPE = "eformsign_link_confirmation_required";

/**
 * Reconciles a locally mirrored contract with its client.
 *
 * Existing clients can claim an unassigned document because their branch already
 * supplies the tenant boundary. A new client is created from the first durable
 * document state when its document has an owning branch and that branch policy
 * explicitly allows automatic registration. Temporary saves and terminal-
 * negative documents never create clients.
 */
@Injectable()
export class LinkMirroredEformsignDocByPhoneUsecase {
    private readonly logger = new Logger(LinkMirroredEformsignDocByPhoneUsecase.name);

    constructor(
        private readonly prisma: PrismaService,
        private readonly configService: ConfigService,
        private readonly systemSettingService: SystemSettingService,
        private readonly holidayCalendar: HolidayCalendarService,
        @Optional()
        private readonly messageTriggerService?: MessageTriggerService,
        @Optional()
        private readonly serviceRecordLifecycleService?: ServiceRecordLifecycleService,
        @Optional()
        private readonly notificationService?: NotificationService,
        @Optional() private readonly messageAutomationBranchLock?: MessageAutomationBranchLockService,
    ) {}

    async execute(
        documentId: string,
        options: LinkMirroredEformsignDocOptions = {},
        expectedMirrorGeneration?: ExpectedEformsignMirrorGeneration,
    ): Promise<LinkMirroredEformsignDocResult> {
        const document = await this.prisma.eformsign_doc.findUnique({
            where: { documentId },
            select: {
                id: true,
                documentId: true,
                documentKind: true,
                serviceRecordCaseId: true,
                revisionId: true,
                templateId: true,
                templateName: true,
                stepRecipientSms: true,
                customerPhone: true,
                detailPayload: true,
                statusType: true,
                stepType: true,
                branchId: true,
                clientId: true,
                createdDate: true,
                voidedAt: true,
            },
        });
        if (!document) {
            return "no_match";
        }
        if (this.isServiceRecord(document)) {
            return "skipped";
        }
        // A voided (파기) contract is dead: it is never linked to or re-assigned
        // to a client, never auto-registers one and never moves a client's
        // contract pointer. Its status and mirror detail are kept by the mirror
        // service; this usecase only owns the client side, so it does nothing.
        if (document.voidedAt) {
            return "skipped";
        }
        if (
            (options.existingClientId !== undefined)
            !== (options.existingClientBranchId !== undefined)
        ) {
            return "ambiguous";
        }
        const assignedClientId = document.clientId;
        if (assignedClientId !== null) {
            if (
                options.existingClientId !== undefined
                && options.existingClientId !== assignedClientId
            ) {
                return "ambiguous";
            }
            if (
                options.existingClientBranchId !== undefined
                && options.existingClientBranchId !== document.branchId
            ) {
                return "ambiguous";
            }
            const result = await this.repairAssignedDocument({
                id: document.id,
                documentId: document.documentId,
                branchId: document.branchId,
                clientId: assignedClientId,
                serviceRecordCaseId: document.serviceRecordCaseId,
                revisionId: document.revisionId,
                createdDate: document.createdDate,
                voidedAt: document.voidedAt,
            }, expectedMirrorGeneration, !options.linkExistingOnly);
            if (result !== "mirror_not_ready" && result !== "skipped" && !options.linkExistingOnly) {
                const postLinkApplied = await this.applyPostLinkEffects({
                    documentId,
                    clientId: assignedClientId,
                    branchId: document.branchId,
                    expectedMirrorGeneration,
                });
                if (!postLinkApplied) return "mirror_not_ready";
            }
            return result;
        }

        const detail = toEformsignDocumentDetail(document.detailPayload);
        const candidate = detail
            ? extractEformsignContractClientCandidate(detail)
            : null;
        const phone = document.customerPhone
            ?? candidate?.phone
            ?? singleLegacyPhone(document.stepRecipientSms, detail !== null);
        if (!phone) {
            return "no_match";
        }
        try {
            assertValidPhone(phone);
        } catch (error) {
            if (error instanceof InvalidPhoneError) {
                throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                    pointer: "/phone",
                    code: "INVALID_FORMAT",
                    detail: invalidPhoneFieldMessage("계약서의 고객 연락처"),
                    location: "body",
                }));
            }
            throw error;
        }

        if (
            candidate?.startDate
            && candidate.endDate
            && candidate.startDate > candidate.endDate
        ) {
            this.logger.warn(
                `[EFORMSIGN_CLIENT_INVALID_PERIOD] 문서 ${documentId}의 서비스 시작일이 종료일보다 늦어 자동등록을 건너뜁니다.`,
            );
            return "skipped";
        }

        // A branchless mirror may still be authorized for one destination
        // branch by its template (or by the known creator's membership). Keep
        // that tenant boundary for existing-client lookup even when the
        // destination branch has auto-registration disabled. Without this
        // discovery fence a same-phone client in any branch could claim a
        // global mirror before the template branch is considered.
        const existingClientId = options.existingClientId;
        const existingClientBranchId = options.existingClientBranchId
            ?? document.branchId
            ?? await this.resolveExistingClientBranch(
                detail,
                document.templateId,
                document.createdDate,
            );
        const creationBranchId = options.linkExistingOnly
            ? null
            : isAutoRegistrationEligible(document)
                && candidate?.phone === phone
                ? await this.resolveAutoRegistrationBranch(
                    document.branchId,
                    detail,
                    document.templateId,
                    document.createdDate,
                    existingClientBranchId,
                )
                : null;
        const canCreate = creationBranchId !== null;
        const suppressGreetingSms =
            options.suppressOutboundAutomation
            || (
                canCreate
                    ? !await this.systemSettingService
                        .getGreetingOnAutoRegistrationEnabled(creationBranchId)
                    : true
            );

        const result = await this.runTransactionWithRetry({
            documentId,
            phone,
            canCreate,
            creationBranchId,
            suppressGreetingSms,
            applyMessageAutomation: !options.suppressOutboundAutomation,
            intentAt: new Date(),
            expectedMirrorGeneration,
            initializeLifecycle: !options.linkExistingOnly,
            existingClientBranchId,
            existingClientId,
            observedSourceBranchId: document.branchId,
        });
        if (
            result.status === "created"
            && result.createdClientId !== undefined
            && result.createdBranchId !== undefined
        ) {
            const postLinkApplied = await this.applyPostLinkEffects({
                documentId,
                clientId: result.createdClientId,
                branchId: result.createdBranchId,
                expectedMirrorGeneration,
                creation: {
                    branchId: result.createdBranchId,
                    suppressGreetingSms,
                    suppressOutboundAutomation: Boolean(options.suppressOutboundAutomation),
                },
            });
            if (!postLinkApplied) return "mirror_not_ready";
            // Historical imports must not page staff for old unassigned clients.
            if (result.createdScheduleId === undefined && !options.suppressOutboundAutomation) {
                await this.notifyAssignmentRequired(
                    result.createdBranchId,
                    documentId,
                    result.createdClientId,
                );
            }
        }
        if (
            result.status === "needs_confirmation"
            && result.matchedClientBranchId !== undefined
            && result.matchedClientId !== undefined
            && !options.suppressOutboundAutomation
        ) {
            await this.notifyLinkConfirmationRequired(
                result.matchedClientBranchId,
                documentId,
                result.matchedClientId,
            );
        }
        return result.status;
    }

    /**
     * An auto-registered client without an initial assignment (caretaker
     * unmatched, or the contract carried no service dates) is invisible work —
     * tell the branch staff once per document so someone can pick it up.
     */
    private async notifyAssignmentRequired(
        branchId: string,
        documentId: string,
        clientId: number,
    ): Promise<void> {
        if (!this.notificationService) return;
        try {
            const client = await this.prisma.client.findUnique({
                where: { id: clientId },
                select: { name: true },
            });
            const clientName = client?.name?.trim() || "미확인";
            const result = await this.notificationService.sendToBranchUsers(
                branchId,
                "제공인력 지정 필요",
                `${clientName} 산모님의 제공인력 지정이 필요합니다.`,
                {
                    type: ASSIGNMENT_REQUIRED_NOTIFICATION_TYPE,
                    documentId,
                    clientId,
                    url: `/clients?id=${clientId}`,
                },
                {
                    dedupe: {
                        type: ASSIGNMENT_REQUIRED_NOTIFICATION_TYPE,
                        documentId,
                    },
                },
            );
            this.logger.log(
                `Assignment-required notification for document ${documentId}: ${result.sent} sent, ${result.failed} failed`,
            );
        } catch (error) {
            this.logger.warn(
                `Failed to send assignment-required notification for document ${documentId}: `
                + (error instanceof Error ? error.name : "UnknownError"),
            );
        }
    }

    private async notifyLinkConfirmationRequired(
        branchId: string,
        documentId: string,
        clientId: number,
    ): Promise<void> {
        if (!this.notificationService) return;
        try {
            const result = await this.notificationService.sendToBranchUsers(
                branchId,
                "계약서 연결 확인 필요",
                "전화번호가 같은 고객이 있지만 이름 또는 생년월일이 달라 계약서를 자동으로 연결하지 않았습니다.",
                {
                    type: LINK_CONFIRMATION_REQUIRED_NOTIFICATION_TYPE,
                    documentId,
                    clientId,
                    url: `/clients?id=${clientId}`,
                },
                { dedupe: { type: LINK_CONFIRMATION_REQUIRED_NOTIFICATION_TYPE, documentId } },
            );
            this.logger.log(
                `Link-confirmation-required notification for document ${documentId}: ${result.sent} sent, ${result.failed} failed`,
            );
        } catch (error) {
            this.logger.warn(
                `Failed to send link-confirmation-required notification for document ${documentId}: `
                + (error instanceof Error ? error.name : "UnknownError"),
            );
        }
    }

    private async applyPostLinkEffects(params: {
        documentId: string;
        clientId: number;
        branchId?: string | null;
        expectedMirrorGeneration?: ExpectedEformsignMirrorGeneration;
        creation?: {
            branchId: string;
            suppressGreetingSms: boolean;
            suppressOutboundAutomation: boolean;
        };
    }): Promise<boolean> {
        if (!params.expectedMirrorGeneration) {
            if (params.creation && !params.creation.suppressOutboundAutomation) {
                await this.applyClientCreationAutomation(
                    params.creation.branchId,
                    params.clientId,
                    params.creation.suppressGreetingSms,
                );
            }
            return true;
        }

        return this.prisma.$transaction(async (transaction) => {
            // The first claim fence observes the source branch (which may be
            // NULL for a global mirror). After that claim commits, this
            // post-link check must fence the document's destination branch.
            // Resolve it from the now-linked client when the caller retained
            // the original branchless discovery snapshot.
            let destinationBranchId = params.branchId ?? null;
            if (!destinationBranchId) {
                const client = await transaction.client.findUnique({
                    where: { id: params.clientId },
                    select: { branchId: true },
                });
                destinationBranchId = client?.branchId ?? null;
            }
            if (!destinationBranchId) return false;
            if (!await this.lockExpectedMirrorGeneration(
                transaction,
                params.documentId,
                params.expectedMirrorGeneration,
                destinationBranchId,
            )) {
                return false;
            }
            // The generation fence locks the document row, but a concurrent
            // claimant can still replace its client pointer after the first
            // claim transaction commits. Re-read both sides while that row is
            // held so completion effects never run for a different client.
            const linkedDocument = await transaction.eformsign_doc.findUnique({
                where: { documentId: params.documentId },
                select: { branchId: true, clientId: true },
            });
            const linkedClient = await transaction.client.findUnique({
                where: { id: params.clientId },
                select: { id: true, branchId: true },
            });
            if (
                !linkedDocument
                || linkedDocument.clientId !== params.clientId
                || linkedDocument.branchId !== destinationBranchId
                || !linkedClient
                || linkedClient.branchId !== destinationBranchId
            ) {
                return false;
            }
            if (params.creation && !params.creation.suppressOutboundAutomation) {
                await this.applyClientCreationAutomation(
                    params.creation.branchId,
                    params.clientId,
                    params.creation.suppressGreetingSms,
                );
            }
            return true;
        });
    }

    private async runTransactionWithRetry(params: {
        documentId: string;
        phone: string;
        canCreate: boolean;
        creationBranchId: string | null;
        suppressGreetingSms: boolean;
        applyMessageAutomation: boolean;
        intentAt: Date;
        expectedMirrorGeneration?: ExpectedEformsignMirrorGeneration;
        observedSourceBranchId?: string | null;
        initializeLifecycle: boolean;
        existingClientBranchId: string | null;
        existingClientId?: number;
    }): Promise<TransactionResult> {
        let lastError: unknown;
        // SAVED computation: the derived duration (and the new case's N) is
        // persisted on a client created for `creationBranchId`, the only branch
        // this transaction may create in. Read the calendar before the
        // serializable transaction opens, never inside it (a second pooled
        // connection held while the advisory and row locks are taken).
        const creationCalendar = params.canCreate && params.creationBranchId
            ? await this.holidayCalendar.forBranch(params.creationBranchId, { fresh: true })
            : null;
        // Phone matching runs under the advisory lock, so without an explicit
        // client id only its authorized branch is known before the transaction.
        const existingClientCalendar = params.initializeLifecycle && this.serviceRecordLifecycleService
            ? params.existingClientId !== undefined
                ? await this.serviceRecordLifecycleService.resolveCalendarBeforeTransaction(params.existingClientId)
                : params.existingClientBranchId
                    ? params.existingClientBranchId === params.creationBranchId && creationCalendar
                        ? creationCalendar
                        : await this.holidayCalendar.forBranch(params.existingClientBranchId, { fresh: true })
                    : undefined
            : undefined;
        for (let attempt = 1; attempt <= MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
            try {
                return await this.prisma.$transaction(
                    async (transaction) => {
                        await transaction.$executeRaw`
                            SELECT pg_advisory_xact_lock(
                                hashtextextended(
                                    ${`eformsign-client:${params.phone}`},
                                    0
                                )
                            )
                        `;

                        const completeLockSurface = this.hasCompleteServiceRecordWriteLockSurface(transaction);

                        const document = await transaction.eformsign_doc.findUnique({
                            where: { documentId: params.documentId },
                            select: {
                                id: true,
                                documentId: true,
                                documentKind: true,
                                serviceRecordCaseId: true,
                                revisionId: true,
                                templateId: true,
                                templateName: true,
                                stepRecipientSms: true,
                                customerPhone: true,
                                detailPayload: true,
                                statusType: true,
                                stepType: true,
                                branchId: true,
                                clientId: true,
                                createdDate: true,
                                voidedAt: true,
                            },
                        });
                        if (!document) return { status: "no_match" };
                        if (this.isServiceRecord(document)) return { status: "skipped" };
                        if (document.voidedAt) return { status: "skipped" };
                        if (document.clientId !== null) return { status: "already_linked" };

                        // A serializable retry must retain the original
                        // branch observation. If a concurrent claimant moved
                        // a branchless mirror (or changed its owning branch)
                        // while this attempt was waiting, do not recalculate
                        // tenant policy from the new row and accidentally
                        // return disabled/created. The original generation
                        // fence is stale; fail closed and let reconciliation
                        // retry against the new snapshot.
                        if (
                            params.expectedMirrorGeneration
                            && params.observedSourceBranchId !== undefined
                            && document.branchId !== params.observedSourceBranchId
                        ) {
                            throw new MirrorGenerationConflict();
                        }

                        // For a complete Prisma transaction the document is
                        // only discovered above. Client/schedule/case ids are
                        // collected and locked before the generation fence.
                        // Every pointer path takes the authority fence first.

                        const detail = toEformsignDocumentDetail(document.detailPayload);
                        const candidate = detail
                            ? extractEformsignContractClientCandidate(detail)
                            : null;
                        const currentPhone = document.customerPhone
                            ?? candidate?.phone
                            ?? singleLegacyPhone(document.stepRecipientSms, detail !== null);
                        if (!currentPhone || currentPhone !== params.phone) {
                            return { status: "no_match" };
                        }
                        try {
                            assertRequiredPhone(currentPhone);
                        } catch (error) {
                            if (error instanceof InvalidPhoneError) {
                                throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                                    pointer: "/phone",
                                    code: "INVALID_FORMAT",
                                    detail: invalidPhoneFieldMessage("계약서의 고객 연락처"),
                                    location: "body",
                                }));
                            }
                            throw error;
                        }

                        const phoneSuffix = params.phone.slice(-PHONE_LOOKUP_SUFFIX_LENGTH);
                        const existingClientBranchId = document.branchId
                            ?? params.existingClientBranchId;
                        const clients = existingClientBranchId
                            ? await transaction.client.findMany({
                                where: {
                                    ...(params.existingClientId === undefined
                                        ? {}
                                        : { id: params.existingClientId }),
                                    phone: { not: null },
                                    deletedAt: null,
                                    branchId: existingClientBranchId,
                                    OR: [{ phone: { endsWith: phoneSuffix } }],
                                },
                                select: {
                                    id: true,
                                    branchId: true,
                                    phone: true,
                                    eDocId: true,
                                    name: true,
                                    birthday: true,
                                },
                            })
                            : [];
                        const matches = clients.filter((client) =>
                            client.branchId !== null
                            && normalizePhone(client.phone) === params.phone,
                        );
                        if (matches.length > 1) {
                            return { status: "ambiguous" };
                        }
                        if (matches.length === 1) {
                            if (detail === null) return { status: "mirror_not_ready" };
                            const differences = compareEformsignClientIdentity(candidate, matches[0]!, new Date());
                            if (differences.length > 0) {
                                this.logger.log({
                                    event: "eformsign_link_confirmation_required",
                                    fields: differences,
                                });
                                return {
                                    status: "needs_confirmation",
                                    matchedClientBranchId: matches[0]!.branchId ?? undefined,
                                    matchedClientId: matches[0]!.id,
                                };
                            }
                            // 계약-05: the identity matches, but a document is linked
                            // automatically only in an allowed status. This is the point
                            // both the lock-surface and the plain path pass through; the
                            // lock-surface path re-checks the status re-read under the lock.
                            if (!isEformsignAutoLinkEligibleStatus(document.statusType, document.stepType)) {
                                return { status: "not_completed" };
                            }
                            const matched = matches[0]!;
                            const lockedPointerClientIds = await this.lockPointerClients(transaction, {
                                branchId: existingClientBranchId,
                                documentId: document.documentId,
                                clientId: matched.id,
                            });
                            if (!lockedPointerClientIds) return { status: "ambiguous" };
                            if (completeLockSurface) {
                                // `client.e_doc_id` is unique, so a different client that still points
                                // at this unassigned document would make the pointer write fail with
                                // P2002. Lock those clients together with the matched one, in id
                                // order, before any other lock (project-wide order: client rows
                                // first); they are re-validated once the document is locked.
                                const locked = await this.lockClientOwnedServiceRecordWrites(transaction, {
                                    branchId: existingClientBranchId,
                                    clientId: matched.id,
                                    documentRowId: document.id,
                                });
                                if (!locked) return { status: "ambiguous" };
                                if (!await this.lockExpectedMirrorGeneration(
                                    transaction,
                                    params.documentId,
                                    params.expectedMirrorGeneration,
                                    locked.branchId,
                                    document.branchId,
                                )) {
                                    throw new MirrorGenerationConflict();
                                }
                                const current = await transaction.eformsign_doc.findUnique({
                                    where: { documentId: params.documentId },
                                    select: {
                                        id: true,
                                        documentId: true,
                                        documentKind: true,
                                        serviceRecordCaseId: true,
                                        revisionId: true,
                                        branchId: true,
                                        clientId: true,
                                        createdDate: true,
                                        statusType: true,
                                        stepType: true,
                                        voidedAt: true,
                                    },
                                });
                                if (
                                    !current
                                    || current.id !== document.id
                                    || current.branchId !== document.branchId
                                    || current.clientId !== null
                                ) {
                                    throw new MirrorGenerationConflict();
                                }
                                // The status may have moved to a non-linkable one between
                                // the unlocked read and the document lock: nothing written.
                                if (!isEformsignAutoLinkEligibleStatus(current.statusType, current.stepType)) {
                                    return { status: "not_completed" };
                                }
                                const currentPointerClientIds = await this.findOtherPointerClientIds(transaction, {
                                    branchId: locked.branchId,
                                    documentId: document.documentId,
                                    clientId: matched.id,
                                });
                                if (currentPointerClientIds.some((id) => !lockedPointerClientIds.has(id))) {
                                    // A pointer client appeared after the unlocked read; locking it
                                    // now would invert the lock order and writing it unlocked is not
                                    // allowed. Start over from the reconciler.
                                    throw new MirrorGenerationConflict();
                                }
                                const linked = await this.linkExistingClient(
                                    transaction,
                                    current,
                                    locked.client,
                                    [...lockedPointerClientIds],
                                );
                                if (
                                    params.initializeLifecycle
                                    && (linked === "linked" || linked === "already_linked")
                                ) {
                                    await this.ensureServiceRecordLifecycle(
                                        matched.id, transaction, true, existingClientCalendar,
                                    );
                                }
                                return { status: linked };
                            }
                            if (!await this.lockExpectedMirrorGeneration(transaction, params.documentId, params.expectedMirrorGeneration, existingClientBranchId, document.branchId)) throw new MirrorGenerationConflict();
                            const linked = await this.linkExistingClient(
                                transaction,
                                document,
                                matches[0]!,
                                [...lockedPointerClientIds],
                            );
                            if (
                                params.initializeLifecycle
                                && (linked === "linked" || linked === "already_linked")
                            ) {
                                await this.ensureServiceRecordLifecycle(
                                    matches[0]!.id,
                                    transaction,
                                    true,
                                    existingClientCalendar,
                                );
                            }
                            return { status: linked };
                        }

                        // A branchless document with an independently
                        // authorized destination still has a tenant scope even
                        // when that branch has auto-registration disabled. Use
                        // it for the policy result (disabled), while keeping
                        // params.creationBranchId as the separate permission
                        // bit that controls whether creation may proceed.
                        const creationBranchId = document.branchId
                            ?? params.creationBranchId
                            ?? params.existingClientBranchId;
                        if (!creationBranchId) {
                            return { status: "no_branch" };
                        }
                        if (!isAutoRegistrationEligible(document)) {
                            return { status: "not_completed" };
                        }
                        if (!candidate || candidate.phone !== params.phone) {
                            return { status: "no_match" };
                        }
                        assertRequiredPhone(candidate.phone);
                        if (
                            !params.canCreate
                            || params.creationBranchId !== creationBranchId
                        ) {
                            return { status: "disabled" };
                        }

                        // duration is authoritative once the payload supplies
                        // one; the date-derived count is only a fallback for
                        // the completed contracts whose payload has none.
                        let duration = candidate.duration;
                        // SAVED computation: the derived duration is persisted
                        // on the client created below, for the branch it is
                        // created in. The create gate above guarantees that
                        // branch is params.creationBranchId, whose calendar was
                        // loaded before the transaction; the in-transaction
                        // read is only a fallback.
                        const calendar = creationCalendar
                            ?? await this.holidayCalendar.forBranch(creationBranchId, { fresh: true });
                        try {
                            const derivedDuration = deriveClientDuration(
                                candidate.startDate,
                                candidate.endDate,
                                calendar,
                            );
                            if (candidate.duration !== null && candidate.duration !== undefined) {
                                assertClientDurationMatchesDates(candidate.duration, derivedDuration);
                            } else if (derivedDuration !== null) {
                                duration = derivedDuration;
                            }
                        } catch (error) {
                            if (error instanceof BadRequestException) {
                                this.logger.warn(
                                    `[EFORMSIGN_CLIENT_INVALID_DURATION] 문서 ${params.documentId}의 서비스 기간이 `
                                    + "회차 수보다 짧아 한국 영업일 계산을 충족하지 못해 자동등록을 건너뜁니다.",
                                );
                                return { status: "skipped" };
                            }
                            throw error;
                        }

                        const pricing = normalizeClientPricing({
                            voucherClient: candidate.voucherClient,
                            type: candidate.type,
                            fullPrice: candidate.fullPrice,
                            grant: candidate.grant,
                            actualPrice: candidate.actualPrice,
                        });
                        const areaId = params.creationBranchId
                            ? await this.resolveTemplateAreaId(
                                transaction,
                                params.creationBranchId,
                                document.templateName,
                            )
                            : null;
                        await this.messageAutomationBranchLock?.runExclusive(creationBranchId, async () => undefined, transaction);
                        const authorityOwners = await discoverAuthorityClientIds(transaction, creationBranchId, [document.documentId]);
                        if (authorityOwners.length) await assertAuthorityPointerWrite(transaction, { branchId: creationBranchId, clientIds: authorityOwners, documentIds: [document.documentId] });
                        if (!completeLockSurface && !await this.lockExpectedMirrorGeneration(transaction, params.documentId, params.expectedMirrorGeneration, creationBranchId, document.branchId)) throw new MirrorGenerationConflict();
                        const client = await transaction.client.create({
                            data: {
                                name: candidate.name,
                                address: candidate.address,
                                phone: formatNormalizedKoreanPhone(candidate.phone),
                                phoneNormalized: normalizePhone(candidate.phone),
                                suppressGreetingSms: params.suppressGreetingSms,
                                type: pricing.type,
                                duration,
                                fullPrice: pricing.fullPrice,
                                grant: pricing.grant,
                                actualPrice: pricing.actualPrice,
                                startDate: candidate.startDate,
                                endDate: candidate.endDate,
                                careCenter: candidate.careCenter,
                                voucherClient: candidate.voucherClient,
                                birthday: candidate.birthday,
                                dueDate: candidate.dueDate,
                                serviceStatus: computeServiceStatus(
                                    null,
                                    candidate.startDate,
                                    candidate.endDate,
                                    null,
                                ),
                                bookingConfirmedAt: null,
                                breastPump: candidate.breastPump,
                                eDocId: document.documentId,
                                branchId: creationBranchId,
                                areaId,
                            },
                            select: { id: true },
                        });
                        await assertAuthorityPointerWrite(transaction, { branchId: creationBranchId, clientIds: [client.id, ...authorityOwners], documentIds: [document.documentId] });
                        const scheduleId = await this.assignInitialScheduleFromContract(
                            transaction,
                            {
                                branchId: creationBranchId,
                                clientId: client.id,
                                candidate,
                            },
                        );
                        if (scheduleId !== null && this.messageAutomationBranchLock) {
                            await observePreBookingRecordLinkAssignment(transaction, creationBranchId, scheduleId);
                        }
                        if (params.initializeLifecycle) {
                            await this.ensureServiceRecordLifecycle(client.id, transaction, true, calendar);
                        }
                        if (completeLockSurface) {
                            await lockServiceRecordWriteSet(transaction, {
                                branchId: creationBranchId,
                                clientId: client.id,
                                scheduleIds: scheduleId === null ? [] : [scheduleId],
                                expectedScheduleIds: scheduleId === null ? [] : [scheduleId],
                                documentIds: [document.id],
                            });
                            if (!await this.lockExpectedMirrorGeneration(
                                transaction,
                                params.documentId,
                                params.expectedMirrorGeneration,
                                creationBranchId,
                                document.branchId,
                            )) {
                                throw new MirrorGenerationConflict();
                            }
                            const currentDocument = await transaction.eformsign_doc.findUnique({
                                where: { documentId: params.documentId },
                                select: {
                                    id: true,
                                    branchId: true,
                                    clientId: true,
                                    voidedAt: true,
                                },
                            });
                            if (
                                !currentDocument
                                || currentDocument.id !== document.id
                                || currentDocument.branchId !== document.branchId
                                || currentDocument.clientId !== null
                            ) {
                                throw new MirrorGenerationConflict();
                            }
                            // Voided while this attempt held no lock on the row: the client
                            // and schedule created above must not commit.
                            if (currentDocument.voidedAt) {
                                throw new VoidedDocumentRollback();
                            }
                        }
                        const claimed = await transaction.eformsign_doc.updateMany({
                            where: {
                                id: document.id,
                                branchId: document.branchId,
                                clientId: null,
                            },
                            data: {
                                branchId: creationBranchId,
                                clientId: client.id,
                                autoRegisteredClient: true,
                                documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT,
                                customerPhone: candidate.phone,
                            },
                        });
                        if (claimed.count !== 1) {
                            throw new Error(
                                `Eformsign document ${document.documentId} was claimed concurrently`,
                            );
                        }
                        if (params.applyMessageAutomation) {
                            await persistClientMessageAutomationIntent(transaction, {
                                branchId: creationBranchId,
                                clientId: client.id,
                                includePast: true,
                                suppressGreeting: params.suppressGreetingSms,
                                intentAt: params.intentAt,
                            });
                            if (scheduleId !== null) {
                                // The 5-minute reconciliation cron fulfils this intent:
                                // assignment SMS rules + service-record link scheduling.
                                await persistScheduleMessageAutomationIntent(transaction, {
                                    branchId: creationBranchId,
                                    clientId: client.id,
                                    scheduleId,
                                    includePast: true,
                                    intentAt: params.intentAt,
                                });
                            }
                        }
                        return {
                            status: "created",
                            createdClientId: client.id,
                            createdBranchId: creationBranchId,
                            createdScheduleId: scheduleId ?? undefined,
                        };
                    },
                    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
                );
            } catch (error) {
                if (isMirrorGenerationConflict(error)) {
                    return { status: "mirror_not_ready" };
                }
                if (error instanceof VoidedDocumentRollback) {
                    return { status: "skipped" };
                }
                lastError = error;
                if (!isRetryableTransactionError(error) || attempt === MAX_TRANSACTION_ATTEMPTS) {
                    throw error;
                }
            }
        }
        throw lastError;
    }

    /**
     * The contract template name carries the district (e.g. "인천 아이미래로
     * 남동구 계약서" → 남동구). Match it against the branch's (or global)
     * area names; an unmatched template keeps the previous behaviour of
     * registering the client without an area.
     */
    private async resolveTemplateAreaId(
        transaction: Prisma.TransactionClient,
        branchId: string,
        templateName: string | null,
    ): Promise<string | null> {
        const normalizedTemplateName = templateName?.trim() ?? "";
        if (!normalizedTemplateName) return null;
        const areas = await transaction.area.findMany({
            where: { OR: [{ branchId }, { branchId: null }] },
            select: { id: true, koreanName: true, branchId: true },
        });
        const matches = areas
            .map((area) => ({ area, koreanName: area.koreanName.trim() }))
            .filter(({ koreanName }) => koreanName.length > 0 && normalizedTemplateName.includes(koreanName))
            .sort((left, right) => {
                const branchScore = (entry: typeof left) => (entry.area.branchId === branchId ? 0 : 1);
                return branchScore(left) - branchScore(right)
                    || right.koreanName.length - left.koreanName.length;
            });
        return matches[0]?.area.id ?? null;
    }

    /**
     * Assigns the caretakers named in the contract (제공인력 1·2) to the newly
     * created client. A provider is reused when its phone matches exactly one
     * branch employee (falling back to a unique exact name match); otherwise a
     * minimal employee is created from the name + phone the contract provides.
     * Without both service dates no assignment is made — employee_schedule
     * requires them and inventing dates could misplace the service.
     */
    private async assignInitialScheduleFromContract(
        transaction: Prisma.TransactionClient,
        params: {
            branchId: string;
            clientId: number;
            candidate: EformsignContractClientCandidate;
        },
    ): Promise<number | null> {
        const { startDate, endDate } = params.candidate;
        if (!startDate || !endDate) return null;

        // The client row is the stable serialization point for all assignment
        // writes. It is already inserted by the owning transaction, but take
        // the same lock explicitly before discovering/creating employees.
        const completeLockSurface = this.hasCompleteServiceRecordWriteLockSurface(transaction);
        if (completeLockSurface) {
            const clientLocked = await lockClientForScheduleWrite(
                transaction,
                params.branchId,
                params.clientId,
            );
            if (!clientLocked) {
                throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
            }
        }

        const primaryEmployeeId = await this.resolveOrCreateEmployee(
            transaction,
            params.branchId,
            {
                name: params.candidate.primaryProviderName,
                phone: params.candidate.primaryProviderPhone,
            },
        );
        if (primaryEmployeeId === null) return null;

        let secondaryEmployeeId = await this.resolveOrCreateEmployee(
            transaction,
            params.branchId,
            {
                name: params.candidate.secondaryProviderName,
                phone: params.candidate.secondaryProviderPhone,
            },
        );
        if (secondaryEmployeeId === primaryEmployeeId) secondaryEmployeeId = null;

        // Automatic assignment is subject to the same no-double-booking
        // invariant as every manual create/update/replacement path: lock the
        // employees, then reject an overlapping active schedule. A conflict
        // skips the assignment instead of failing the whole auto-registration
        // — the client is still created, and the ambiguity is left to an
        // operator, exactly as an ambiguous provider match already is.
        if (completeLockSurface) {
            await lockServiceRecordWriteSet(transaction, {
                branchId: params.branchId,
                clientId: params.clientId,
                employeeIds: [primaryEmployeeId, secondaryEmployeeId],
            });
        } else {
            await lockEmployeesForScheduleWrite(
                transaction,
                params.branchId,
                [primaryEmployeeId, secondaryEmployeeId],
            );
        }
        try {
            await assertNoActiveEmployeeScheduleOverlap(transaction, {
                branchId: params.branchId,
                clientId: params.clientId,
                primaryEmployeeId,
                secondaryEmployeeId,
                startDate,
                endDate,
                replaced: false,
            });
        } catch (error) {
            if (!isEmployeeScheduleOverlapError(error)) throw error;
            this.logger.warn(
                `[EFORMSIGN_SCHEDULE_OVERLAP] 지점 ${params.branchId}에서 제공인력 `
                + `${primaryEmployeeId}${secondaryEmployeeId === null ? "" : `·${secondaryEmployeeId}`}`
                + `의 기존 배정과 기간이 겹쳐 계약서 자동 배정을 건너뜁니다.`,
            );
            return null;
        }

        const schedule = await transaction.employee_schedule.create({
            data: {
                primaryEmployeeId,
                secondaryEmployeeId,
                workAddress: params.candidate.address ?? "",
                startDate,
                endDate,
                clientId: params.clientId,
                branchId: params.branchId,
            },
            select: { id: true },
        });
        return schedule.id;
    }

    /**
     * Discover and lock every row owned by a client in the common writer
     * order. The discovery happens before waiting on the client row; the
     * policy rereads schedules after that lock and rejects a changed target
     * set before any document/client write can occur.
     *
     * The narrow capability check exists only for the existing unit doubles,
     * which intentionally model the document/client seam without the full
     * service-record tables. A real Prisma transaction always exposes all of
     * these delegates and therefore always takes the complete path.
     */
    private async lockClientOwnedServiceRecordWrites(
        transaction: Prisma.TransactionClient,
        params: {
            branchId: string | null;
            clientId: number;
            documentRowId?: number;
        },
    ): Promise<{
        branchId: string;
        client: { id: number; branchId: string | null; eDocId: string | null };
        schedules: Array<{
            id: number;
            primaryEmployeeId: number;
            secondaryEmployeeId: number | null;
        }>;
        caseId: string | null;
    } | null> {
        if (!this.hasCompleteServiceRecordWriteLockSurface(transaction)) return null;

        const initialClient = await transaction.client.findUnique({
            where: { id: params.clientId },
            select: { id: true, branchId: true, eDocId: true },
        });
        if (!initialClient?.branchId) return null;
        if (params.branchId && params.branchId !== initialClient.branchId) {
            return null;
        }
        const branchId = initialClient.branchId;
        const initialSchedules = await transaction.employee_schedule.findMany({
            where: { branchId, clientId: params.clientId },
            select: {
                id: true,
                primaryEmployeeId: true,
                secondaryEmployeeId: true,
            },
            orderBy: { id: "asc" },
        });
        await lockServiceRecordWriteSet(transaction, {
            branchId,
            clientId: params.clientId,
            expectedScheduleIds: initialSchedules.map((schedule) => schedule.id),
            scheduleIds: initialSchedules.map((schedule) => schedule.id),
            employeeIds: initialSchedules.flatMap((schedule) => [
                schedule.primaryEmployeeId,
                schedule.secondaryEmployeeId,
            ]),
            documentIds: params.documentRowId === undefined ? [] : [params.documentRowId],
        });

        const rereadClient = await transaction.client.findUnique({
            where: { id: params.clientId },
            select: { id: true, branchId: true, eDocId: true },
        });
        if (!rereadClient || rereadClient.branchId !== branchId) {
            throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
        }
        const cases = await transaction.service_record_case.findMany({
            where: { branchId, clientId: params.clientId }, select: { id: true },
        });
        return {
            branchId,
            client: rereadClient,
            schedules: initialSchedules,
            caseId: cases.length === 1 ? cases[0]!.id : null,
        };
    }

    private hasCompleteServiceRecordWriteLockSurface(
        transaction: Prisma.TransactionClient,
    ): boolean {
        const scheduleDelegate = transaction.employee_schedule as unknown as {
            findMany?: unknown;
        };
        const caseDelegate = transaction.service_record_case as unknown as {
            findUnique?: unknown;
        };
        return typeof transaction.$queryRaw === "function"
            && typeof scheduleDelegate.findMany === "function"
            && typeof caseDelegate.findUnique === "function";
    }

    private async resolveOrCreateEmployee(
        transaction: Prisma.TransactionClient,
        branchId: string,
        provider: { name: string | null; phone: string | null },
    ): Promise<number | null> {
        const phone = provider.phone === null ? null : normalizePhone(provider.phone);
        if (!phone) return null;
        const employees = await transaction.employee.findMany({
            where: {
                branchId,
                deletedAt: null,
                openToNextWork: true,
            },
            select: { id: true, name: true, phone: true },
        });
        const phoneMatches = employees.filter(
            (employee) => normalizePhone(employee.phone) === phone,
        );
        if (phoneMatches.length === 1) return phoneMatches[0]!.id;
        if (phoneMatches.length > 1) {
            this.logger.warn(
                `[EFORMSIGN_EMPLOYEE_AMBIGUOUS_PHONE] 지점 ${branchId}에서 전화번호가 겹치는 제공인력이 `
                + `${phoneMatches.length}명이라 계약서 자동 배정을 건너뜁니다.`,
            );
            return null;
        }

        const providerName = provider.name?.trim() ?? "";
        if (providerName) {
            const nameMatches = employees.filter(
                (employee) => employee.name.trim() === providerName,
            );
            if (nameMatches.length === 1) return nameMatches[0]!.id;
        }

        if (!providerName) return null;
        // A unique-constraint loss means a concurrent registration created the
        // same employee first; the serializable retry re-runs the lookup and
        // takes the existing row.
        const created = await transaction.employee.create({
            data: {
                name: providerName,
                phone: formatNormalizedKoreanPhone(phone),
                // The uniqueness constraint and every phone lookup operate on
                // phone_normalized. Leaving it null would make this row invisible
                // to findByPhone and exempt from duplicate enforcement.
                phoneNormalized: phone,
                workArea: ["미지정"],
                grade: DEFAULT_EMPLOYEE_GRADE,
                openToNextWork: true,
                branchId,
            },
            select: { id: true },
        });
        return created.id;
    }

    private repairAssignedDocument(document: {
        id: number;
        documentId: string;
        branchId: string | null;
        clientId: number;
        serviceRecordCaseId: string | null;
        revisionId: string | null;
        createdDate: Date;
        voidedAt: Date | null;
    }, expectedMirrorGeneration?: ExpectedEformsignMirrorGeneration, initializeLifecycle = true): Promise<LinkMirroredEformsignDocResult> {
        return this.prisma.$transaction(async (transaction) => {
            const lockedPointerClientIds = await this.lockPointerClients(transaction, {
                branchId: document.branchId, documentId: document.documentId, clientId: document.clientId,
            });
            if (!lockedPointerClientIds) return "ambiguous";
            if (this.hasCompleteServiceRecordWriteLockSurface(transaction)) {
                // Another client pointing at this document would make writing the owner's
                // pointer fail with P2002 (unique `eDocId`). Lock those clients together with
                // the owner, ascending, before any other lock; re-validated after the
                // document lock below.
                const locked = await this.lockClientOwnedServiceRecordWrites(transaction, {
                    branchId: document.branchId,
                    clientId: document.clientId,
                    documentRowId: document.id,
                });
                if (!locked) return "ambiguous";
                if (!await this.lockExpectedMirrorGeneration(
                    transaction,
                    document.documentId,
                    expectedMirrorGeneration,
                    locked.branchId,
                    document.branchId,
                )) {
                    return "mirror_not_ready";
                }
                const current = await transaction.eformsign_doc.findUnique({
                    where: { documentId: document.documentId },
                    select: {
                        id: true,
                        documentId: true,
                        documentKind: true,
                        serviceRecordCaseId: true,
                        revisionId: true,
                        branchId: true,
                        clientId: true,
                        createdDate: true,
                        voidedAt: true,
                    },
                });
                if (
                    !current
                    || current.id !== document.id
                    || current.branchId !== locked.branchId
                    || (current.clientId !== null && current.clientId !== document.clientId)
                ) {
                    return "ambiguous";
                }
                // Voided under the document lock: nothing is written for the client.
                if (current.voidedAt) return "skipped";
                const currentPointerClientIds = await this.findOtherPointerClientIds(transaction, {
                    branchId: locked.branchId,
                    documentId: document.documentId,
                    clientId: document.clientId,
                });
                if (currentPointerClientIds.some((id) => !lockedPointerClientIds.has(id))) {
                    // A pointer client appeared after the unlocked read: writing it would be
                    // unlocked, locking it now inverts the order. Fail closed, nothing written.
                    return "mirror_not_ready";
                }
                const linked = await this.linkExistingClient(
                    transaction,
                    current,
                    locked.client,
                    [...lockedPointerClientIds],
                );
                if (
                    initializeLifecycle
                    && (linked === "linked" || linked === "already_linked")
                ) {
                    await this.ensureServiceRecordLifecycle(document.clientId, transaction, true);
                }
                return linked;
            }

            // Narrow document-only unit doubles retain the historical fence
            // seam; production transactions always take the complete path.
            if (!await this.lockExpectedMirrorGeneration(
                transaction,
                document.documentId,
                expectedMirrorGeneration,
                document.branchId,
            )) {
                return "mirror_not_ready";
            }
            const client = await transaction.client.findUnique({
                where: { id: document.clientId },
                select: {
                    id: true,
                    branchId: true,
                    eDocId: true,
                },
            });
            if (
                !client
                || client.branchId === null
                || (
                    document.branchId !== null
                    && document.branchId !== client.branchId
                )
            ) {
                return "ambiguous";
            }
            const linked = await this.linkExistingClient(transaction, document, client, [...lockedPointerClientIds]);
            if (
                initializeLifecycle
                && (linked === "linked" || linked === "already_linked")
            ) {
                await this.ensureServiceRecordLifecycle(document.clientId, transaction, true);
            }
            return linked;
        });
    }

    /**
     * Other clients (same branch) whose `eDocId` points at the document. Read without a lock; it
     * only chooses which client rows to lock and is re-read once the locks are held.
     */
    private async findOtherPointerClientIds(
        transaction: Prisma.TransactionClient,
        params: { branchId: string | null; documentId: string; clientId: number },
    ): Promise<number[]> {
        if (!params.branchId) return [];
        const rows = await transaction.$queryRaw<Array<{ id: number }> | undefined>(Prisma.sql`
            SELECT pointer_client.id
            FROM client AS pointer_client
            WHERE pointer_client.e_doc_id = ${params.documentId}
              AND pointer_client.branch_id = ${params.branchId}::uuid
              AND pointer_client.id <> ${params.clientId}
        `);
        return (rows ?? []).map((row) => row.id);
    }

    /**
     * Locks the other clients pointing at the document. The matched client's own row is taken by
     * the service-record write set that follows, so it is locked here too only to keep every
     * client row of the link in one ascending-id acquisition.
     */
    private async lockPointerClients(
        transaction: Prisma.TransactionClient,
        params: { branchId: string | null; documentId: string; clientId: number },
    ): Promise<Set<number> | null> {
        const peek = await transaction.client.findUnique({ where: { id: params.clientId }, select: { branchId: true, eDocId: true } });
        const branchId = params.branchId ?? peek?.branchId;
        if (!peek?.branchId || !branchId || peek.branchId !== branchId) return null;
        const pointerClientIds = await this.findOtherPointerClientIds(transaction, { ...params, branchId });
        const documentIds = [params.documentId, peek.eDocId].filter((id): id is string => typeof id === "string");
        const owners = await discoverAuthorityClientIds(transaction, branchId, documentIds);
        const clientIdsToLock = Array.from(new Set([params.clientId, ...pointerClientIds, ...owners]))
            .sort((left, right) => left - right);
        await transaction.$queryRaw(Prisma.sql`
            SELECT id
            FROM client
            WHERE id IN (${Prisma.join(clientIdsToLock)})
              AND branch_id = ${branchId}::uuid
            ORDER BY id
            FOR UPDATE
        `);
        const current = await transaction.client.findUnique({ where: { id: params.clientId }, select: { branchId: true, eDocId: true } });
        if (!current || current.branchId !== peek.branchId || current.eDocId !== peek.eDocId) throw new AuthorityConflictError();
        await assertAuthorityPointerWrite(transaction, { branchId, clientIds: clientIdsToLock, documentIds });
        return new Set([...pointerClientIds, ...owners].filter(id => id !== params.clientId));
    }

    private async lockExpectedMirrorGeneration(
        transaction: Prisma.TransactionClient,
        documentId: string,
        expectedMirrorGeneration?: ExpectedEformsignMirrorGeneration,
        branchId?: string | null,
        observedSourceBranchId?: string | null,
    ): Promise<boolean> {
        if (!expectedMirrorGeneration) return true;
        const sourceBranchId = observedSourceBranchId === undefined
            ? branchId
            : observedSourceBranchId;
        const sourceBranchFence = sourceBranchId === undefined
            ? Prisma.empty
            : sourceBranchId === null
                ? Prisma.sql`AND doc.branch_id IS NULL`
                : Prisma.sql`AND doc.branch_id = ${sourceBranchId}::uuid`;
        const readinessFence = expectedMirrorGeneration.readiness === "detail"
            ? Prisma.sql`AND doc.detail_payload IS NOT NULL`
            : Prisma.sql`
                AND doc.sync_status = 'ready'
                AND EXISTS (
                    SELECT 1
                    FROM eformsign_doc_file AS document_file
                    WHERE document_file.eformsign_doc_id = doc.id
                      AND document_file.file_type = 'document'
                      AND document_file.source_updated_date = doc.detail_source_updated_date
                )
                AND EXISTS (
                    SELECT 1
                    FROM eformsign_doc_file AS audit_trail_file
                    WHERE audit_trail_file.eformsign_doc_id = doc.id
                      AND audit_trail_file.file_type = 'audit_trail'
                      AND audit_trail_file.source_updated_date = doc.detail_source_updated_date
                )
            `;
        const locked = await transaction.$queryRaw<Array<{ id: number }>>(Prisma.sql`
            SELECT doc.id
            FROM eformsign_doc AS doc
            WHERE doc.document_id = ${documentId}
              ${sourceBranchFence}
              AND doc.detail_source_updated_date = ${expectedMirrorGeneration.detailSourceUpdatedDate}
              AND doc.detail_synced_at = ${expectedMirrorGeneration.detailSyncedAt}
              AND doc.permanent_purge_requested_at IS NULL
              ${readinessFence}
            FOR UPDATE
        `);
        return locked.length === 1;
    }

    private async linkExistingClient(
        transaction: Prisma.TransactionClient,
        document: {
            id: number;
            documentId: string;
            branchId: string | null;
            clientId: number | null;
            serviceRecordCaseId: string | null;
            revisionId: string | null;
            createdDate: Date;
            /** Required so no caller can reach the writes below without reading the void state. */
            voidedAt: Date | null;
        },
        client: {
            id: number;
            branchId: string | null;
            eDocId: string | null;
        },
        lockedOtherPointerClientIds: readonly number[] = [],
    ): Promise<"linked" | "already_linked" | "ambiguous" | "skipped"> {
        // Last fence before the document assignment, the other-pointer clear and
        // the `client.eDocId` write: a voided (파기) contract never becomes a
        // client's current contract.
        if (document.voidedAt) {
            return "skipped";
        }
        const clientBranchId = client.branchId;
        if (!clientBranchId) {
            return "ambiguous";
        }

        // A ready mirror is not automatically the current contract. The
        // complete production transaction has already acquired the common
        // client/case/document locks; reread the pointer and revision state
        // here before assigning the row or replacing client.eDocId.
        if (
            this.hasCompleteServiceRecordWriteLockSurface(transaction)
            && !await this.isCurrentContractWriteTarget(transaction, document, client)
        ) {
            return "ambiguous";
        }

        const wasAlreadyLinked =
            document.branchId === clientBranchId
            && document.clientId === client.id
            && client.eDocId === document.documentId;
        const claimed = await transaction.eformsign_doc.updateMany({
            where: {
                id: document.id,
                AND: [
                    {
                        OR: [
                            { branchId: document.branchId },
                            { branchId: null },
                        ],
                    },
                    {
                        OR: [
                            { clientId: null },
                            { clientId: client.id },
                        ],
                    },
                ],
            },
            data: {
                branchId: clientBranchId,
                clientId: client.id,
                documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT,
            },
        });
        if (claimed.count === 0) {
            return "ambiguous";
        }

        // Unique `eDocId`: the document now belongs to this client, so no other (locked)
        // client may keep pointing at it - whether or not this client also takes the
        // pointer below (it keeps a newer contract's pointer otherwise).
        if (lockedOtherPointerClientIds.length > 0) {
            await transaction.client.updateMany({
                where: {
                    id: { in: [...lockedOtherPointerClientIds] },
                    branchId: clientBranchId,
                    eDocId: document.documentId,
                },
                data: { eDocId: null },
            });
        }

        let shouldPointToMirroredDocument = client.eDocId === null
            || client.eDocId === document.documentId;
        if (!shouldPointToMirroredDocument && client.eDocId) {
            const currentDocument = await transaction.eformsign_doc.findUnique({
                where: { documentId: client.eDocId },
                select: {
                    createdDate: true,
                    revisionId: true,
                    serviceRecordCaseId: true,
                    branchId: true,
                    clientId: true,
                },
            });
            const candidateRevisionId = document.revisionId;
            const pointedRevisionId = currentDocument?.revisionId ?? null;
            const revisionSupersedesCreatedDate = candidateRevisionId !== null
                && candidateRevisionId !== undefined
                && pointedRevisionId !== candidateRevisionId;
            shouldPointToMirroredDocument =
                currentDocument === null
                || revisionSupersedesCreatedDate
                || document.createdDate >= currentDocument.createdDate;
        }
        // D3: a voided contract newer than this document means the client has no live
        // contract, so an older document must not take the pointer (revision candidates
        // included). Only the pointer is skipped; the claim above and the return value
        // are unchanged. Runs on every lock surface, not only the complete one.
        if (
            shouldPointToMirroredDocument
            && client.eDocId !== document.documentId
            && await this.hasNewerVoidedContract(transaction, client.id, document)
        ) {
            shouldPointToMirroredDocument = false;
        }
        if (shouldPointToMirroredDocument) {
            const pointed = await transaction.client.updateMany({
                where: {
                    id: client.id,
                    branchId: clientBranchId,
                    eDocId: client.eDocId,
                },
                data: { eDocId: document.documentId },
            });
            if (pointed.count !== 1) throw new AuthorityConflictError();
        }
        return wasAlreadyLinked ? "already_linked" : "linked";
    }

    /**
     * Whether this client owns a voided contract document newer than `document` ("newer" =
     * later created date, larger id on a tie). Status and purge flags are deliberately
     * ignored: a voided unsigned contract is cancelled in eformsign and later commonly
     * mirrored as deleted, and must keep blocking.
     */
    private async hasNewerVoidedContract(
        transaction: Prisma.TransactionClient,
        clientId: number,
        document: { id: number; createdDate: Date },
    ): Promise<boolean> {
        const blocker = await transaction.eformsign_doc.findFirst({
            where: {
                clientId,
                voidedAt: { not: null },
                AND: [
                    {
                        OR: [
                            { documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT },
                            { documentKind: null },
                        ],
                    },
                    {
                        OR: [
                            { createdDate: { gt: document.createdDate } },
                            { createdDate: document.createdDate, id: { gt: document.id } },
                        ],
                    },
                ],
            },
            select: { id: true },
        });
        return blocker !== null;
    }

    private async isCurrentContractWriteTarget(
        transaction: Prisma.TransactionClient,
        document: {
            id: number;
            documentId: string;
            branchId: string | null;
            clientId: number | null;
            serviceRecordCaseId: string | null;
            revisionId: string | null;
        },
        client: {
            id: number;
            branchId: string | null;
            eDocId: string | null;
        },
    ): Promise<boolean> {
        if (!client.branchId) return false;
        const currentDocument = await transaction.eformsign_doc.findUnique({
            where: { documentId: document.documentId },
            select: {
                id: true,
                documentId: true,
                branchId: true,
                clientId: true,
                serviceRecordCaseId: true,
                revisionId: true,
            },
        });
        if (
            !currentDocument
            || currentDocument.id !== document.id
            || currentDocument.documentId !== document.documentId
            || (
                currentDocument.branchId !== null
                && currentDocument.branchId !== client.branchId
            )
            || (
                currentDocument.clientId !== null
                && currentDocument.clientId !== client.id
            )
        ) return false;

        const cases = await transaction.service_record_case.findMany({
            where: { branchId: client.branchId, clientId: client.id },
            select: {
                id: true,
                branchId: true,
                clientId: true,
                currentRevisionId: true,
                currentUsableRevisionId: true,
                currentUsableDocumentVersion: true,
            },
        });
        if (cases.length > 1) {
            return (currentDocument.serviceRecordCaseId ?? null) === null && (currentDocument.revisionId ?? null) === null
                && cases.every((record) => record.currentRevisionId === null
                    && record.currentUsableRevisionId === null && record.currentUsableDocumentVersion === null);
        }
        const [ownerCase] = cases;
        if (!ownerCase) {
            return (currentDocument.revisionId ?? null) === null
                && (currentDocument.serviceRecordCaseId ?? null) === null;
        }
        if (
            ownerCase.branchId !== client.branchId
            || ownerCase.clientId !== client.id
            || (
                currentDocument.serviceRecordCaseId !== null
                && ownerCase.id !== currentDocument.serviceRecordCaseId
            )
        ) return false;
        const currentRevisionId = currentDocument.revisionId ?? null;
        if (currentRevisionId === null) {
            return (ownerCase.currentRevisionId ?? null) === null
                && (ownerCase.currentUsableRevisionId ?? null) === null
                && (ownerCase.currentUsableDocumentVersion ?? null) === null;
        }
        return ownerCase.id === currentDocument.serviceRecordCaseId
            && ownerCase.currentRevisionId === currentRevisionId;
    }

    private isServiceRecord(document: {
        documentKind: string | null;
        serviceRecordCaseId: string | null;
        templateId: string | null;
    }): boolean {
        // An explicitly classified contract may carry the owning service
        // record case for revision scope. The explicit kind is authoritative;
        // retain the broad case-id fallback only for legacy/unknown rows.
        if (document.documentKind === EFORMSIGN_DOCUMENT_KIND.CONTRACT) {
            return false;
        }
        return isServiceRecordEformsignDocument(
            document,
            configuredServiceRecordTemplateIds(this.configService),
        );
    }

    private async resolveAutoRegistrationBranch(
        documentBranchId: string | null,
        detail: EformsignApiDocumentResponse | null,
        templateId: string | null,
        documentCreatedDate: Date,
        existingClientBranchId?: string | null,
    ): Promise<string | null> {
        if (documentBranchId) {
            return await this.systemSettingService
                .getClientAutoRegistrationEnabled(documentBranchId)
                ? documentBranchId
                : null;
        }

        // Reuse a branch that was independently authorized for an existing
        // client. This preserves template/creator tenant selection while still
        // requiring the normal auto-registration policy for creation.
        if (existingClientBranchId) {
            return await this.systemSettingService
                .getClientAutoRegistrationEnabled(existingClientBranchId)
                ? existingClientBranchId
                : null;
        }

        // A document authored inside eformsign arrives with no branch, and its creator
        // account may belong to none — which is the empty candidate set below, and the
        // reason auto-registration never fired for these. A contract template belongs to
        // exactly one branch, so it answers what the creator cannot. Documents older than
        // the mapping's effectiveFrom fall through unchanged: the sweep reprocesses every
        // active document, and without that bound adding a mapping would auto-register the
        // whole backlog on the next pass.
        const templateBranch = templateId === null
            ? null
            : await this.systemSettingService.getEformsignTemplateBranch(templateId);
        if (templateBranch && documentCreatedDate >= templateBranch.effectiveFrom) {
            return await this.systemSettingService
                .getClientAutoRegistrationEnabled(templateBranch.branchId)
                ? templateBranch.branchId
                : null;
        }

        const creatorEmail = detail?.creator?.id?.trim();
        if (creatorEmail) {
            const creator = await this.prisma.user.findFirst({
                where: {
                    email: {
                        equals: creatorEmail,
                        mode: "insensitive",
                    },
                },
                select: {
                    adminBranches: {
                        where: {
                            isActive: true,
                        },
                        select: { id: true },
                    },
                    userBranches: {
                        where: {
                            branch: {
                                isActive: true,
                            },
                        },
                        select: {
                            branch: {
                                select: { id: true },
                            },
                        },
                    },
                },
            });
            if (creator) {
                const creatorBranchIds = [
                    ...creator.adminBranches.map((branch) => branch.id),
                    ...creator.userBranches.map(({ branch }) => branch.id),
                ];
                // A known creator establishes the tenant candidate set, including
                // the empty set. Never fall through to an unrelated global branch.
                return this.singleEnabledBranch(creatorBranchIds);
            }
        }

        const activeBranches = await this.prisma.branch.findMany({
            where: {
                isActive: true,
            },
            select: { id: true },
        });
        return this.singleEnabledBranch(
            activeBranches.map((branch) => branch.id),
        );
    }

    /**
     * Resolve only a branch that can authorize an existing-client claim. A
     * branchless document without a unique template or creator owner is left
     * unscoped; existing-client lookup must never fall back to every branch.
     */
    private async resolveExistingClientBranch(
        detail: EformsignApiDocumentResponse | null,
        templateId: string | null,
        documentCreatedDate: Date,
    ): Promise<string | null> {
        const templateBranch = templateId === null
            ? null
            : await this.systemSettingService.getEformsignTemplateBranch(templateId);
        if (templateBranch && documentCreatedDate >= templateBranch.effectiveFrom) {
            return templateBranch.branchId;
        }

        const creatorEmail = detail?.creator?.id?.trim();
        if (!creatorEmail) return null;
        const creator = await this.prisma.user.findFirst({
            where: {
                email: {
                    equals: creatorEmail,
                    mode: "insensitive",
                },
            },
            select: {
                adminBranches: {
                    where: { isActive: true },
                    select: { id: true },
                },
                userBranches: {
                    where: {
                        branch: {
                            isActive: true,
                        },
                    },
                    select: {
                        branch: {
                            select: { id: true },
                        },
                    },
                },
            },
        });
        if (!creator) return null;
        const branchIds = [
            ...creator.adminBranches.map((branch) => branch.id),
            ...creator.userBranches.map(({ branch }) => branch.id),
        ];
        const uniqueBranchIds = [...new Set(branchIds)];
        return uniqueBranchIds.length === 1 ? uniqueBranchIds[0]! : null;
    }

    private async singleEnabledBranch(
        candidateBranchIds: string[],
    ): Promise<string | null> {
        const enabledBranchIds: string[] = [];
        for (const branchId of new Set(candidateBranchIds)) {
            if (
                await this.systemSettingService
                    .getClientAutoRegistrationEnabled(branchId)
            ) {
                enabledBranchIds.push(branchId);
                if (enabledBranchIds.length > 1) {
                    return null;
                }
            }
        }
        return enabledBranchIds[0] ?? null;
    }

    private async ensureServiceRecordLifecycle(
        clientId: number,
        transaction?: Prisma.TransactionClient,
        rethrow = false,
        calendar?: KrBusinessDayCalendar,
    ): Promise<void> {
        if (!this.serviceRecordLifecycleService) return;
        try {
            if (transaction) {
                await this.serviceRecordLifecycleService.ensureAllForClient(clientId, transaction, calendar);
            } else {
                await this.serviceRecordLifecycleService.ensureAllForClient(clientId);
            }
        } catch (error) {
            const errorType = error instanceof Error ? error.name : "UnknownError";
            this.logger.error(
                `[EFORMSIGN_CLIENT_LIFECYCLE_FAILED] 고객 ${clientId} 제공기록지 라이프사이클 동기화 실패 (${errorType})`,
            );
            if (rethrow) throw error;
        }
    }

    private async applyClientCreationAutomation(
        branchId: string,
        clientId: number,
        suppressGreetingSms: boolean,
    ): Promise<void> {
        if (!this.messageTriggerService) return;
        try {
            await fulfillClientMessageAutomationIntent({
                prisma: this.prisma,
                triggerService: this.messageTriggerService,
                branchId,
                clientId,
                includePast: true,
                suppressGreeting: suppressGreetingSms,
            });
        } catch (error) {
            const errorType = error instanceof Error ? error.name : "UnknownError";
            this.logger.error(
                `[EFORMSIGN_CLIENT_AUTOMATION_FAILED] 고객 ${clientId} 후속 자동화 실패 (${errorType})`,
            );
        }
    }

}

function singleLegacyPhone(value: string, hasDetail: boolean): string | null {
    if (hasDetail) return null;
    const phones = extractPhoneCandidates(value);
    return phones.length === 1 ? phones[0]! : null;
}

function isRetryableTransactionError(error: unknown): boolean {
    if (typeof error !== "object" || error === null || !("code" in error)) {
        return false;
    }
    if (error.code === "P2002" || error.code === "P2034") {
        return true;
    }
    // PostgreSQL serializable conflicts raised by a raw query are wrapped by
    // Prisma as P2010 with the native SQLSTATE in meta.code.
    return error.code === "P2010"
        && typeof (error as { meta?: unknown }).meta === "object"
        && (error as { meta?: { code?: unknown } }).meta?.code === "40001";
}
